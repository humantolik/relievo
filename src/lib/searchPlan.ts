// What one search of the panel asks, worked out from what is typed: how it is
// read (searchQuery.ts), which pages have it in their names, and what the text
// search in Rust is asked, all of it at once so a key costs one look at the
// files. Pure functions; the panel (ui/SearchPanel.tsx) shows what comes of it.
//
// The words are always looked for as they were typed, too: in the names first
// of all, and in the text after what the conditions find. And when no page
// answers all of it, the same is asked without a part of it (`Instead`).

import type { TextAsk, TextQuery } from "./api";
import type { Thing } from "./pageFacts";
import { findPages, pagesByForms, type PickablePage } from "./pageSearch";
import { describeCondition, literalQuery, looserText, readQuery, type Condition, type Place, type Places, type Reading, type Span } from "./searchQuery";
import { fold, queryWords, wrongLayout } from "./searchText";

/** A query as the panel asks it: links are resolved on the way (linkingPages.ts). */
export interface PanelQuery extends TextQuery {
  /** The page links to one of each list's pages. */
  links?: readonly (readonly string[])[];
}

export interface PanelAsk extends Omit<TextAsk, "queries" | "also" | "instead"> {
  queries: readonly PanelQuery[];
  also?: PanelQuery;
  instead?: readonly PanelQuery[];
}

/** What is typed without a part of it, for when no page answers all of it. */
export interface Instead {
  reading: Reading;
  /** Its words are without their endings. */
  forms: boolean;
  /** Says what was left out. */
  title: string;
  /** The pages with the words in their name (`found`), where that is all there is
   * to know: no date or the like is still asked for. */
  names: readonly { page: PickablePage; found: string }[];
}

export interface Notebook {
  pages: readonly PickablePage[];
  places: Places;
  /** How much each page is used (usedPages.ts). */
  uses: ReadonlyMap<string, number>;
}

export interface Plan {
  typed: string;
  /** How it is read, for each of the ask's queries; the first is what counts
   * until the answer says which was used. */
  readings: readonly Reading[];
  ask: Omit<PanelAsk, "limit">;
  /** The pages whose name has what was typed, as it was typed (or as the other
   * keyboard layout would have it: `used`). */
  names: { used: string; pages: readonly PickablePage[] };
  /** Those that have the words left beside the conditions. `known`: only places
   * are asked for, so they are all right; else the answer says which are. */
  within: { pages: readonly PickablePage[]; known: boolean };
  /** The query that asks for other forms of the words, for when nothing has
   * them as they were typed: which it is, and the pages with one in their name.
   * Beside conditions the answer says which of those are right. */
  looser: { query: number; pages: readonly { page: PickablePage; found: string }[] } | null;
  /** Nothing but places is asked for: what is in them is listed. */
  listing: readonly Place[];
  /** The words themselves, for marking what `ask.also` finds. */
  literal: string | null;
  /** For each of `ask.instead`. */
  instead: readonly Instead[];
  /** Which of the readings they leave a part out of. */
  insteadOf: number;
}

/** The moments that both have. */
function both(a: Span, b: Span): Span | null {
  const from = Math.max(a.from ?? -Infinity, b.from ?? -Infinity);
  const to = Math.min(a.to ?? Infinity, b.to ?? Infinity);
  return from >= to ? null : { from: Number.isFinite(from) ? from : null, to: Number.isFinite(to) ? to : null };
}

/** The moments that every condition allows, each in any of its spans; when there
 * are none ("вчора і сьогодні"), those that any allows. */
function together(conditions: readonly (readonly Span[])[]): Span[] {
  const all = conditions.slice(1).reduce<Span[]>((left, spans) => left.flatMap((a) => spans.flatMap((b) => both(a, b) ?? [])), [...(conditions[0] ?? [])]);
  return all.length > 0 ? all : conditions.flat();
}

const isKind =
  <K extends Condition["kind"]>(kind: K) =>
  (condition: Condition): condition is Extract<Condition, { kind: K }> =>
    condition.kind === kind;

/** All that is in a place, and its own page. */
const pathsIn = ({ folder, node }: Place): string[] => [`${folder}/`, ...(node.pagePath === null ? [] : [node.pagePath])];
const insideOf = (conditions: readonly Condition[]): string[][] => conditions.filter(isKind("in")).map(({ places }) => places.flatMap(pathsIn));

/** What Rust is asked for a reading. */
export function queryOf({ text, conditions }: Reading): PanelQuery {
  const changed = together(conditions.filter(isKind("changed")).map(({ spans }) => spans));
  const created = together(conditions.filter(isKind("created")).map(({ spans }) => spans));
  const has = [...new Set(conditions.filter(isKind("has")).map(({ thing }): Thing => thing))];
  const inside = insideOf(conditions);
  const links = conditions.filter(isKind("links")).map(({ pages }) => pages.map(({ path }) => path));
  return {
    text,
    ...(changed.length > 0 ? { changed } : {}),
    ...(created.length > 0 ? { created } : {}),
    ...(has.length > 0 ? { has } : {}),
    ...(inside.length > 0 ? { inside } : {}),
    ...(links.length > 0 ? { links } : {}),
  };
}

/** The places that are in one of every condition's: of "у Клієнтах в архіві",
 * the archive that is in Клієнти. */
function inAll(conditions: readonly (readonly Place[])[]): Place[] {
  const within = (a: Place, b: Place) => a.folder === b.folder || a.folder.startsWith(`${b.folder}/`);
  const all = [...new Map(conditions.flat().map((place) => [place.folder, place])).values()];
  return all.filter((place) => conditions.every((places) => places.some((other) => within(place, other))));
}

const isIn = (path: string, inside: readonly (readonly string[])[]) =>
  inside.every((places) => places.some((place) => (place.endsWith("/") ? path.startsWith(place) : path === place)));

const titled = (pages: readonly PickablePage[], typed: string) => {
  const said = fold(typed.trim());
  return pages.filter((page) => !page.leadsOut && page.search.title.folded.includes(said));
};

const NOBODY: Plan["names"] = { used: "", pages: [] };

/** Which condition is let go first: a day is said of many things that aren't the
 * file's date ("сьогодні зателефонувати"), a place by its name of few. */
const SURE: Record<Condition["kind"], number> = { changed: 0, created: 0, has: 1, links: 2, in: 3 };

/** Finds pages in `inside` by their names, once for each question: the same is
 * asked beside the conditions and without them, and it is the most of a plan. */
function inNames({ pages, uses }: Notebook) {
  const once = <T>(find: (there: readonly PickablePage[], text: string) => T) => {
    const known = new Map<string, T>();
    return (inside: readonly (readonly string[])[], text: string): T => {
      const key = JSON.stringify([inside, text]);
      if (!known.has(key)) known.set(key, find(inside.length === 0 ? pages : pages.filter((page) => isIn(page.path, inside)), text));
      return known.get(key)!;
    };
  };
  return { named: once((there, text) => findPages(there, text, uses)), byForms: once((there, text) => pagesByForms(there, text, uses)) };
}

/** `reading` without a part of it, the smallest first: without each of its
 * conditions, with one alone, with none; and the conditions without the words. Of
 * a date alone, the pages changed (or made) last. */
function withoutAPart(reading: Reading, find: ReturnType<typeof inNames>): Instead[] {
  const { text, conditions } = reading;
  if (conditions.length === 0) return [];
  const words = queryWords(text).length > 0;
  const found: Instead[] = [];
  const add = (kept: readonly Condition[], text: string, title: string, names: Instead["names"] = [], forms = false) =>
    found.push({ reading: { ...reading, text, conditions: kept }, forms, title, names });
  const keeping = (kept: readonly Condition[]) => {
    const gone = conditions.filter((condition) => !kept.includes(condition));
    const title = `Without ${gone.map((condition) => `“${describeCondition(condition)}”`).join(" and ")}`;
    if (!words) return void (kept.length > 0 && add(kept, "", title));
    if (!kept.every(isKind("in"))) return void add(kept, text, title);
    const inside = insideOf(kept);
    const { used, pages } = find.named(inside, text);
    add(kept, text, title, pages.map((page) => ({ page, found: used })));
    const loose = kept.length > 0 || pages.length > 0 ? null : looserText(text);
    if (loose !== null) add(kept, loose, `${title}, other forms of the words`, find.byForms(inside, loose), true);
  };
  const leastSure = [...conditions].sort((a, b) => SURE[a.kind] - SURE[b.kind]);
  if (conditions.length > 1) for (const one of leastSure) keeping(conditions.filter((condition) => condition !== one));
  if (conditions.length > 2) for (const one of [...leastSure].reverse()) keeping([one]);
  keeping([]);
  const date = leastSure[0];
  if (words) add(conditions, "", `Without “${text}”`);
  else if (date.kind === "changed" || date.kind === "created") {
    add([{ ...date, spans: [{ from: null, to: null }] }], "", `${date.kind === "changed" ? "Changed" : "Created"} last`);
  }
  return found;
}

/** Works out what to ask for `typed`. */
export function planSearch(typed: string, notebook: Notebook, now: Date): Plan {
  const { pages, places, uses } = notebook;
  if (typed.trim() === "") {
    const reading = { typed, text: "", conditions: [] };
    return { typed, readings: [reading], ask: { queries: [{ text: "" }] }, names: NOBODY, within: { pages: [], known: true }, looser: null, listing: [], literal: null, instead: [], insteadOf: 0 };
  }
  const reading = readQuery(typed, places, now);
  const { text, conditions } = reading;
  // What is right in a place is listed: by name only a title counts then that
  // has the `/` itself.
  const isPath = conditions.some((condition) => condition.kind === "in" && condition.path);
  const names = isPath && text === "" ? { used: typed, pages: titled(pages, typed) } : findPages(pages, typed, uses);
  const onlyPlaces = conditions.every(isKind("in"));
  const listing = conditions.length > 0 && onlyPlaces && text === "" ? inAll(conditions.filter(isKind("in")).map(({ places }) => places)) : [];
  const inside = insideOf(conditions);
  const find = inNames(notebook);

  let within: readonly PickablePage[] = [];
  if (conditions.length > 0 && text !== "") {
    const literal = new Set(names.pages);
    within = find.named(inside, text).pages.filter((page) => !literal.has(page));
    // In a place, what is right in it comes before what is deeper.
    const depth = (page: PickablePage) => page.path.split("/").length;
    if (onlyPlaces) within = [...within].sort((a, b) => depth(a) - depth(b));
  }
  const named = names.pages.length > 0 || within.length > 0;

  const readings: Reading[] = listing.length > 0 ? [] : [reading];
  // The other keyboard layout is tried when nothing says this one was meant: no
  // condition, and no name that has it as it was typed.
  if (conditions.length === 0 && !(names.pages.length > 0 && names.used === typed)) {
    readings.push(...wrongLayout(typed).map((meant) => readQuery(meant, places, now)));
  }
  const loose = named || listing.length > 0 ? null : looserText(text);
  if (loose !== null) readings.push({ ...reading, text: loose });
  const forms = loose === null ? [] : find.byForms(inside, loose);
  const toCheck = onlyPlaces ? [] : [...within, ...forms.map(({ page }) => page)];

  // (What is in a place is there to be seen, also when that is nothing.)
  const insteadOf = Math.max(0, readings.findIndex(({ conditions }) => conditions.length > 0));
  const instead = readings.length === 0 ? [] : withoutAPart(readings[insteadOf], find);

  const literal = literalQuery(reading);
  // Beside a path something is asked for in it; a path alone may be none.
  const path = isPath && conditions.length > 1 ? insideOf(conditions.filter((condition) => condition.kind === "in" && condition.path)) : [];
  return {
    typed,
    readings: readings.length > 0 ? readings : [reading],
    ask: {
      queries: readings.map((asked, i) => ({ ...queryOf(asked), ...(loose !== null && i === readings.length - 1 ? { forms: true } : {}) })),
      ...(literal === null ? {} : { also: { text: literal, ...(path.length > 0 ? { inside: path } : {}) } }),
      ...(instead.length > 0 ? { instead: instead.map(({ reading, forms }) => ({ ...queryOf(reading), ...(forms ? { forms } : {}) })) } : {}),
      ...(toCheck.length > 0 ? { named: toCheck.map(({ path }) => path) } : {}),
      near: !named,
    },
    names,
    within: { pages: within, known: onlyPlaces },
    looser: loose === null ? null : { query: readings.length - 1, pages: forms },
    listing,
    literal,
    instead,
    insteadOf,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A moment as a row says it: "Today at 14:05", "Dec 14 at 09:30". */
export function momentText(at: number, now: Date): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const daysAgo = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).toDateString() === d.toDateString();
  if (daysAgo(0)) return `Today at ${time}`;
  if (daysAgo(1)) return `Yesterday at ${time}`;
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? `${day} at ${time}` : `${day}, ${d.getFullYear()}`;
}
