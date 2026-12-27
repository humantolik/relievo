// What the `[[` page picker offers (src/editor/pagePicker.ts) and what the
// search panel finds by name (src/ui/SearchPanel.tsx), and how what the person
// types narrows it. Pure functions over the sidebar's listing: nothing reads
// the disk.
//
// The pages are the sidebar's (pageTree.ts's shownPages): hidden entries
// (`.trash/` among them) and everything inside an `_assets` folder are left
// out, as FORMAT "Workspace" and "Pages" ask of page pickers. Each shows its
// display title (pageTitle.ts); the link the picker writes uses its path.
//
// Matching ignores what the search in the text ignores (searchText.ts: letter
// case, accents, є/е, ґ/г, the apostrophe's form), so `cafe` finds `Café`,
// `ЗВІТ` finds `Звіт`, and `й` finds `и` (and the other way round). Among equal
// matches the one spelled exactly as typed comes first. What is typed may match
// the title or the page's path (`client brief` finds `Projects/Client
// A/Brief.md`), as one piece, as words in order, as the beginnings of words in
// any order, or, in the picker, as letters in order with gaps (`brf` finds
// `Brief`). A match in the title always comes before a match in the path only.
//
// The panel looks through a whole notebook, so it is stricter (findPages), but
// when nothing has the name it tries what the other keyboard layout would have
// typed, and a slip of one letter (similarPages).

import { compareTitles } from "./pageOrder";
import { displayTitle, fileNameOf } from "./pageTitle";
import { shownPages, type TreeEntry } from "./pageTree";
import { findWord, fold, foldWithMap, foundOn, loosened, partsOf, queryWords, slipped, wordRanges, wrongLayout, type SearchWord, type TextPart } from "./searchText";
import { twinMarks } from "./twins";

/** A text as the search compares it. */
interface Searchable {
  /** Folded (searchText.ts). */
  folded: string;
  /** Composed and lowercased: for "spelled exactly as typed". */
  lower: string;
}

export interface PickablePage {
  /** Workspace-relative, as listed (the link is written from it). */
  path: string;
  /** What the page shows as its title (pageTitle.ts). */
  title: string;
  /** Beside the title, when another page of its folder shows the same one (twins.ts). */
  mark?: string;
  /** The folder it is in, workspace-relative ("" at the top level). */
  folder: string;
  /** A shortcut out of the notebook (leadsOut): the search leaves it out. */
  leadsOut?: true;
  readonly search: { title: Searchable; path: Searchable };
}

/** Apostrophes a name may hold in place of the one a keyboard types (`п’ять`). */
const APOSTROPHES = /[’ʼ‘`´′]/g;

const oneSpace = (text: string) => text.replace(/\s+/g, " ");
const lower = (text: string) => oneSpace(text.normalize("NFC").toLowerCase().replace(APOSTROPHES, "'"));
const searchable = (text: string): Searchable => ({ folded: oneSpace(fold(text)), lower: lower(text) });

/** Whether a page is a shortcut (TreeEntry.shortcut) to something that isn't
 * part of the notebook: what the app doesn't read, or a hidden entry (a page in
 * `.trash/`, say). It has a row, but no search finds it (fsops.rs, too). */
const leadsOut = ({ shortcut }: TreeEntry) => shortcut === null || (shortcut?.split("/").some((part) => part.startsWith(".")) ?? false);

/** A page, or a folder without one, by its path, to be found by its name. */
export const pickable = (path: string, title: string, mark?: string): PickablePage => ({
  path,
  title,
  ...(mark !== undefined && { mark }),
  folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
  search: { title: searchable(title), path: searchable(path.replace(/\.md$/i, "")) },
});

/** The workspace's pages, as a picker offers and the panel searches them, in
 * no order: sorting a big notebook's titles takes longer than all the rest. */
export function notebookPages(entries: TreeEntry[]): PickablePage[] {
  const pages = shownPages(entries).map((entry): PickablePage => {
    const { name, path, frontmatter } = entry;
    return { ...pickable(path, displayTitle(name.slice(0, -3), frontmatter ?? "")), ...(leadsOut(entry) ? { leadsOut: true as const } : {}) };
  });
  const folders = new Map<string, PickablePage[]>();
  for (const page of pages) folders.get(page.folder)?.push(page) ?? folders.set(page.folder, [page]);
  for (const inOne of folders.values()) for (const [page, mark] of twinMarks(inOne, ({ path }) => fileNameOf(path))) page.mark = mark;
  return pages;
}

/** The workspace's pages a picker offers, by title (as the sidebar sorts). */
export const pickablePages = (entries: TreeEntry[]): PickablePage[] => notebookPages(entries).sort(byTitle);

/** By title as the sidebar sorts, then by path (`Day` before `Day (2)`). */
export const byTitle = (a: PickablePage, b: PickablePage) => {
  const [one, other] = [a.path.replace(/\.md$/i, ""), b.path.replace(/\.md$/i, "")];
  return compareTitles(a.title, b.title) || (one < other ? -1 : one > other ? 1 : 0);
};

/** How well a query matches one text; higher is better, field by field. */
interface Match {
  /** 7 title from its start, 6 title from a word's start, 5 anywhere in the
   * title, 4 the query's words in the title, 3 in the path (one piece or
   * words), 2 letters in order in the title, 1 in the path. */
  tier: number;
  /** Within a tier: spelled exactly as typed. */
  exact: boolean;
  /** Within a tier: for letters in order, how many follow each other or start
   * a word; for words, whether they are in the order typed (0) or not (-1); for
   * the path, where one piece starts (3 start, 2 word, 1 anywhere). */
  quality: number;
  /** How much the page is used (usedPages.ts); 0 when that isn't asked. */
  used: number;
  /** Where the match starts; earlier is better. */
  index: number;
  /** The matched text's length; shorter is better. */
  length: number;
}

interface Query {
  text: Searchable;
  words: string[];
  /** Its words of letters and digits, found by their beginning in any order. */
  beginnings: SearchWord[];
  /** The folded query without spaces, for letters in order. */
  letters: string;
  /** Something is in quotes: only what has all of it as it is counts. */
  exactly: boolean;
}

const queryOf = (typed: string): Query => {
  const text = searchable(typed.trim());
  const beginnings = queryWords(typed);
  return { text, words: text.folded.split(" "), beginnings, letters: text.folded.replace(/ /g, ""), exactly: beginnings.some((word) => word.phrase) };
};

const SEPARATOR = /[\s\-_/.,;:()[\]{}'"«»!?&+=#]/;
const startsWord = (text: string, at: number) => at === 0 || SEPARATOR.test(text[at - 1]);

/** Where each word is found in `text`, in order, or null. */
function wordsInOrder(words: readonly string[], text: string): number | null {
  let from = 0;
  let first = -1;
  for (const word of words) {
    const at = text.indexOf(word, from);
    if (at < 0) return null;
    if (first < 0) first = at;
    from = at + word.length;
  }
  return first;
}

/** The query's letters in order in `text`, taking each at the earliest place:
 * the first letter's index and how many follow the one before or start a word. */
function lettersInOrder(letters: string, text: string): { index: number; quality: number } | null {
  let at = -1;
  let first = -1;
  let quality = 0;
  for (const letter of letters) {
    const next = text.indexOf(letter, at + 1);
    if (next < 0) return null;
    if (first < 0) first = next;
    if (next === at + 1 || startsWord(text, next)) quality++;
    at = next;
  }
  return { index: first, quality };
}

/** One piece, words in order, or letters in order: 3, 2 or 1 (null: none). */
function find(query: Query, text: Searchable): { kind: 3 | 2 | 1; place: number; index: number; quality: number } | null {
  if (query.exactly) {
    const places = query.beginnings.map((word) => findWord(text.folded, word));
    return places.every((at) => at >= 0) ? { kind: 2, place: 0, index: Math.min(...places), quality: 0 } : null;
  }
  const at = text.folded.indexOf(query.text.folded);
  if (at >= 0) return { kind: 3, place: at === 0 ? 3 : startsWord(text.folded, at) ? 2 : 1, index: at, quality: 0 };
  if (query.words.length > 1) {
    const first = wordsInOrder(query.words, text.folded);
    if (first !== null) return { kind: 2, place: 0, index: first, quality: 0 };
  }
  if (query.beginnings.length > 1) {
    const places = query.beginnings.map((word) => findWord(text.folded, word));
    if (places.every((at) => at >= 0)) return { kind: 2, place: -1, index: Math.min(...places), quality: 0 };
  }
  const letters = lettersInOrder(query.letters, text.folded);
  return letters && { kind: 1, place: 0, ...letters };
}

function match(query: Query, page: PickablePage, used: number): Match | null {
  const exact = (text: Searchable) => text.lower.includes(query.text.lower);
  const title = find(query, page.search.title);
  if (title && title.kind > 1) {
    const tier = title.kind === 3 ? 4 + title.place : 4;
    const quality = title.kind === 2 ? title.place : 0;
    return { tier, exact: exact(page.search.title), quality, used, index: title.index, length: page.title.length };
  }
  const path = find(query, page.search.path);
  const length = page.search.path.folded.length;
  if (path && path.kind > 1) return { tier: 3, exact: exact(page.search.path), quality: path.place, used, index: path.index, length };
  if (title) return { tier: 2, exact: false, quality: title.quality, used, index: title.index, length: page.title.length };
  if (path) return { tier: 1, exact: false, quality: path.quality, used, index: path.index, length };
  return null;
}

function compareMatches(a: Match, b: Match): number {
  return b.tier - a.tier || Number(b.exact) - Number(a.exact) || b.quality - a.quality || b.used - a.used || a.index - b.index || a.length - b.length;
}

/** The pages `typed` finds, best first, at most `limit`. With nothing typed,
 * every page, by title. */
export function searchPages(pages: readonly PickablePage[], typed: string, limit = 50): PickablePage[] {
  if (typed.trim() === "") return pages.slice(0, limit);
  return matching(pages, queryOf(typed), () => true).slice(0, limit);
}

/** The pages `query` matches as `accept` allows, best first. */
function matching(pages: readonly PickablePage[], query: Query, accept: (page: PickablePage, match: Match) => boolean, uses?: ReadonlyMap<string, number>): PickablePage[] {
  const found: { page: PickablePage; match: Match }[] = [];
  for (const page of pages) {
    const m = match(query, page, uses?.get(page.path) ?? 0);
    if (m && accept(page, m)) found.push({ page, match: m });
  }
  found.sort((a, b) => compareMatches(a.match, b.match) || byTitle(a.page, b.page));
  return found.map((f) => f.page);
}

/**
 * The pages the search panel finds by name, best first, all of them, and what
 * found them: `typed`, or when that finds nothing, what the other keyboard
 * layout would have typed. Letters with gaps between them don't count (in a
 * big notebook they match nearly every page), and a folder's name finds its
 * pages only along with a word of their own title, or typed as a path (`/`).
 * `uses`: how much each page is used; of equal matches the one used more comes
 * first.
 */
export function findPages(pages: readonly PickablePage[], typed: string, uses?: ReadonlyMap<string, number>): { used: string; pages: PickablePage[] } {
  for (const used of [typed, ...wrongLayout(typed)]) {
    if (used.trim() === "") continue;
    const query = queryOf(used);
    const inPath = used.includes("/");
    const found = matching(
      pages,
      query,
      (page, { tier }) =>
        !page.leadsOut && (tier > 3 || (tier === 3 && (inPath || query.beginnings.some((word) => findWord(page.search.title.folded, word) >= 0)))),
      uses,
    );
    if (found.length > 0) return { used, pages: found };
  }
  return { used: typed, pages: [] };
}

/** The pages whose title has a form of each of the words `text`, which are
 * without their endings, and what of it has them (searchText.ts, `form`). */
export function pagesByForms(pages: readonly PickablePage[], text: string, uses?: ReadonlyMap<string, number>): { page: PickablePage; found: string }[] {
  const words = queryWords(text).map((word) => loosened(word, "form") ?? word);
  const has = (page: PickablePage) => !page.leadsOut && words.length > 0 && words.every((word) => findWord(page.search.title.folded, word) >= 0);
  const used = (page: PickablePage) => uses?.get(page.path) ?? 0;
  return pages
    .filter(has)
    .sort((a, b) => used(b) - used(a) || a.title.length - b.title.length || byTitle(a, b))
    .map((page) => ({ page, found: foundOn(page.search.title.folded, words) }));
}

/** The shortest word a slip is looked for in. One this short must be nearly all
 * of the title's word: two letters right of three begin too many words. */
const SLIP_FROM = 3;

/** The pages whose title has what is typed but for one slip of a letter,
 * the closest in length first. For when nothing has the name itself. */
export function similarPages(pages: readonly PickablePage[], typed: string): PickablePage[] {
  const words = queryWords(typed);
  if (words.length === 0 || words.some((word) => word.sign || word.phrase)) return [];
  const length = fold(typed.trim()).length;
  const found = pages.filter((page) => {
    if (page.leadsOut) return false;
    const missing = words.filter((word) => findWord(page.search.title.folded, word) < 0);
    // (A number with another digit is another number.)
    if (missing.length !== 1 || missing[0].text.length < SLIP_FROM || /\p{N}/u.test(missing[0].text)) return false;
    const { text } = missing[0];
    return queryWords(page.title).some((word) => slipped(text, word.text) && (text.length > SLIP_FROM || word.text.length <= text.length + 1));
  });
  const distance = (page: PickablePage) => Math.abs(page.search.title.folded.length - length);
  return found.sort((a, b) => distance(a) - distance(b) || byTitle(a, b));
}

/** A page's title with what `query` found in it marked: the whole query where
 * the title has it in one piece, else its words. */
export function markedTitle(title: string, query: string): TextPart[] {
  const whole = fold(query.trim());
  const { folded, at } = foldWithMap(title);
  const start = whole === "" ? -1 : folded.indexOf(whole);
  return partsOf(title, start >= 0 ? [[at[start], at[start + whole.length]]] : wordRanges(title, queryWords(query)));
}
