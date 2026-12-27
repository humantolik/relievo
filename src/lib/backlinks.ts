// "What links here": the pages that link to a page, each with the lines that do.
// Whether a link leads to it is asked of the resolver a click, a rename and the
// delete question go by (linkRewrite.ts `linksInto`), never of another one, so what
// is listed here is what a rename would follow (test/backlinks.test.ts holds it to
// the delete question and to the independent oracle).

import { linksInto, nameFinder } from "./linkRewrite";
import type { WorkspaceIndex } from "./linkResolver";
import { firstLine } from "./pagePreview";
import { compareTitles } from "./pageOrder";

export interface Backlink {
  /** The page that links, and its title. */
  page: string;
  title: string;
  /** Its lines that hold such a link, in order, each once. */
  lines: BacklinkLine[];
}

export interface BacklinkLine {
  /** As it reads on the page; a property's name. */
  shown: string;
  /** As the file has it, to find it there; null for a property. */
  line: string | null;
}

/** The most a line shows. */
const LONGEST = 160;

/** How long it works before it lets the window have its turn: a page called
 * "План" may be named in thousands of pages, and each is parsed. */
const SLICE_MS = 8;

/** What is looked for, and where. `pages`: those that may link to `target`
 * (pages_naming); `titles`: the notebook's pages as the sidebar has them, by path
 * (no other page is listed). */
export interface BacklinkSearch {
  target: string;
  index: WorkspaceIndex;
  pages: readonly { path: string; text: string }[];
  titles: ReadonlyMap<string, string>;
}

/** What links to the page at `target`; its links to itself aren't listed. `rest`:
 * asked now and then, between two pages, answers once the window had its turn,
 * false when nobody waits for this any more: the answer is null then. */
export async function backlinksTo({ target, index, pages, titles }: BacklinkSearch, rest: () => Promise<boolean>): Promise<Backlink[] | null> {
  const found: (Backlink | null)[] = [];
  const names = nameFinder([lastSegment(target)]);
  let since = performance.now();
  for (const page of pages) {
    if (performance.now() - since > SLICE_MS) {
      if (!(await rest())) return null;
      since = performance.now();
    }
    found.push(names(page.text) ? linksOf(page, target, index, titles) : null);
  }
  return sorted(found);
}

/** The same in one go, for the worker (planners.ts): a page of megabytes takes
 * seconds, and there is no turn for the window in the middle of one. */
export function findBacklinks({ target, index, pages, titles }: BacklinkSearch): Backlink[] {
  const names = nameFinder([lastSegment(target)]);
  return sorted(pages.map((page) => (names(page.text) ? linksOf(page, target, index, titles) : null)));
}

const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const sorted = (found: readonly (Backlink | null)[]) =>
  found.filter((link) => link !== null).sort((a, b) => compareTitles(a.title, b.title) || compareTitles(a.page, b.page));

/** The lines of one page that lead to `target`, if any. */
function linksOf({ path, text }: { path: string; text: string }, target: string, index: WorkspaceIndex, titles: ReadonlyMap<string, string>): Backlink | null {
  const title = titles.get(path);
  if (title === undefined) return null;
  const lines = new Map<string, BacklinkLine>();
  for (const { range, key } of linksInto(text, path, index, [target])) {
    if (!range) {
      lines.set(`:${key}`, { shown: key ?? "", line: null });
      continue;
    }
    const line = lineAround(text, range.start, range.end);
    lines.set(line, { shown: shownLine(line), line });
  }
  return lines.size > 0 ? { page: path, title, lines: [...lines.values()] } : null;
}

/** The line of `text` from before `start` to after `end`, whatever its lines end with. */
function lineAround(text: string, start: number, end: number): string {
  const isEnd = (at: number) => text[at] === "\n" || text[at] === "\r";
  while (start > 0 && !isEnd(start - 1)) start--;
  while (end < text.length && !isEnd(end)) end++;
  return text.slice(start, end).trim();
}

/** A line as it reads on the page: without its Markdown, a table's row as its
 * cells. A definition (`[a]: ./B.md`) reads as nothing, so it is shown as written. */
function shownLine(line: string): string {
  const row = /^\|.*\|$/.test(line) ? line.slice(1, -1).replace(/\s*(?<!\\)\|\s*/g, " · ") : line;
  return firstLine(row, LONGEST) || line.slice(0, LONGEST);
}
