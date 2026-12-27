// The pages that link to some pages, for the search's condition "links to …".
// The app has one resolver for every link (linkResolver.ts), and it is asked
// here too: Rust only names the pages that may (`pages_linking`), and each of
// those is read and its links resolved as a click would.

import type { OpenPage, PageRead, TextAsk, TextHit, TextResults } from "./api";
import type { WorkspaceIndex } from "./linkResolver";
import { linksInto } from "./linkRewrite";
import { fileNameOf } from "./pageTitle";
import type { PanelAsk, PanelQuery } from "./searchPlan";

export interface LinkSource {
  /** The pages that may link to a page named one of these. */
  naming(names: string[]): Promise<string[]>;
  read(paths: string[]): Promise<PageRead[]>;
  index: WorkspaceIndex;
  /** The open page's text while it has edits that aren't saved. */
  open: OpenPage | null;
  /** The answer is still waited for. */
  wanted?: () => boolean;
}

/** How long the window's thread is kept at a time: a page that everything links
 * to takes seconds in a big notebook. */
const SLICE_MS = 12;
/** How many pages are read at once: their text comes as one answer. */
const READ = 100;
const breathe = () => new Promise((r) => setTimeout(r, 0));

/** The pages that link to one of `targets`, each with the line of its first
 * link there, as its file has it ("" for one in its settings). What was found
 * before the answer stopped being waited for, when it did. */
export async function linkingPages(targets: readonly string[], { naming, read, index, open, wanted = () => true }: LinkSource): Promise<Map<string, string>> {
  const may = await naming([...new Set(targets.map(fileNameOf))]);
  const found = new Map<string, string>();
  let pages: PageRead[] = [];
  let since = performance.now();
  for (const [i, path] of may.entries()) {
    if (i % READ === 0) {
      if (!wanted()) return found;
      pages = await read(may.slice(i, i + READ));
      since = performance.now();
    } else if (performance.now() - since > SLICE_MS) {
      await breathe();
      if (!wanted()) return found;
      since = performance.now();
    }
    const page = pages[i % READ];
    const text = path === open?.path ? open.text : "text" in page ? page.text : null;
    if (text === null) continue;
    // Each by itself: a page's links to the others count when it is one of them.
    const links = targets.filter((target) => target !== path).flatMap((target) => linksInto(text, path, index, [target]));
    if (links.length === 0) continue;
    const at = Math.min(...links.flatMap(({ range }) => (range ? [range.start] : [])));
    found.set(path, Number.isFinite(at) ? lineAt(text, at) : "");
  }
  return found;
}

/** What links where, kept while more is typed after "links to …". */
export class LinksKept {
  #last: { key: string; index: WorkspaceIndex; at: number; found: Map<string, string> } | null = null;

  async linking(targets: readonly string[], source: LinkSource): Promise<Map<string, string>> {
    const key = JSON.stringify([targets, source.open]);
    const last = this.#last;
    if (last && last.key === key && last.index === source.index && Date.now() - last.at < KEPT_MS) return last.found;
    const found = await linkingPages(targets, source);
    if (source.wanted?.() ?? true) this.#last = { key, index: source.index, at: Date.now(), found };
    return found;
  }
}

/** A link made by another program shows after this at the latest. */
const KEPT_MS = 5_000;

/** Runs a search of the panel: the pages that link where it asks are found
 * first, and each shows the line of its link when no words are looked for. */
export async function searchWithLinks(ask: PanelAsk, source: LinkSource, kept: LinksKept, search: (ask: TextAsk) => Promise<TextResults>): Promise<TextResults> {
  const all = [...ask.queries, ...(ask.instead ?? [])];
  if (!all.some(({ links }) => links)) return search(ask);
  const linking = new Map<string, Map<string, string>>();
  for (const targets of all.flatMap(({ links }) => links ?? [])) {
    if (!linking.has(targets.join("\n"))) linking.set(targets.join("\n"), await kept.linking(targets, source));
  }
  const linkingTo = (links: PanelQuery["links"] = []) => links.map((targets) => linking.get(targets.join("\n"))!);
  const resolved = ({ links, ...query }: PanelQuery) => {
    const [first, ...others] = linkingTo(links);
    return first ? { ...query, among: [...first.keys()].filter((path) => others.every((found) => found.has(path))) } : query;
  };
  const results = await search({ ...ask, queries: ask.queries.map(resolved), ...(ask.instead ? { instead: ask.instead.map(resolved) } : {}) });
  const lined = (hits: TextHit[], query: PanelQuery | undefined) => {
    const [first] = linkingTo(query?.links);
    return first ? hits.map((hit) => (hit.line === "" && !hit.found ? { ...hit, line: first.get(hit.path) ?? "" } : hit)) : hits;
  };
  const { instead } = results;
  return {
    ...results,
    hits: lined(results.hits, ask.queries[results.used]),
    ...(instead ? { instead: { ...instead, hits: lined(instead.hits, ask.instead?.[instead.used]) } } : {}),
  };
}

function lineAt(text: string, at: number): string {
  const start = Math.max(text.lastIndexOf("\n", at - 1), text.lastIndexOf("\r", at - 1)) + 1;
  const end = /[\r\n]/.exec(text.slice(at));
  return text.slice(start, end ? at + end.index : undefined).trim();
}
