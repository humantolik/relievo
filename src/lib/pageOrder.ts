// FORMAT "Frontmatter keys", `order` (gap 14): the manual order of a page's
// children, kept in the parent page's `order:` list, and the order of the
// top-level pages in `.notebook-root.md` at the workspace root, a file that
// holds only that frontmatter. Pure functions on the text of either file.
//
// - Entries are child names without `.md` (a page's file name, or a folder
//   without a page by its name), read as strings whatever their quoting
//   (`- 2024` is the name "2024"). They match by NFC name, then ignoring
//   letter case; an exact match wins wherever it is in the list, and an entry
//   that names one child isn't another's that differs in letter case, also
//   when a rename or a move looks for its entry.
// - Listed children come first, in the list's order; the rest follow by the
//   title they show, alphabetically (compareTitles). Names with no child are
//   skipped and kept in the file.
// - An `order:` that isn't a list of names (another tool's, or YAML that
//   can't be read) is ignored and never rewritten, and manual reordering
//   isn't available there (writeOrder refuses it).
// - Writing goes through frontmatter.ts: only the `order:` lines change. A
//   reorder writes every child; a rename changes its entry in place, a move
//   away removes it, and a folder joining a page leaves one entry, all only in
//   an existing list. In an existing list every entry keeps its comments and
//   spelling, and comments of one that goes stay; where that can't be done the
//   edit is refused. Delete leaves the list alone, so a restore puts the page
//   back in place.
//
// Children of a folder without a page are sorted alphabetically: there is
// no page to hold their order.

import { nameKey } from "./fileNames";
import { readFrontmatter, setFrontmatterKey, setListEntries, type EditRefusal, type ListEntry } from "./frontmatter";

const latin = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const ukrainian = new Intl.Collator("uk", { numeric: true, sensitivity: "base" });

/** Runs of Cyrillic text and of everything else. A combining mark goes with
 * the letter before it (`Й` in NFD, a stress mark on a vowel); the collators
 * read NFD as NFC. */
function scriptRuns(text: string): { cyrillic: boolean; text: string }[] {
  const runs: { cyrillic: boolean; text: string }[] = [];
  for (const c of text) {
    const last = runs.at(-1);
    const cyrillic = /\p{M}/u.test(c) && last ? last.cyrillic : /\p{Script=Cyrillic}/u.test(c);
    if (last && last.cyrillic === cyrillic) last.text += c;
    else runs.push({ cyrillic, text: c });
  }
  return runs;
}

/**
 * How the sidebar sorts titles: as the default collation does (numbers
 * naturally, letter case and accents ignored, Latin before Cyrillic), with
 * Cyrillic in the Ukrainian order, so Ґ follows Г and Ї follows І. (The
 * Ukrainian collation alone would put all Cyrillic before Latin, and
 * Intl.Collator can't be told otherwise.)
 */
export function compareTitles(a: string, b: string): number {
  const left = scriptRuns(a);
  const right = scriptRuns(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    if (x.cyrillic !== y.cyrillic) return x.cyrillic ? 1 : -1;
    const order = (x.cyrillic ? ukrainian : latin).compare(x.text, y.text);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/** What a parent page's (or `.notebook-root.md`'s) `order:` says. */
export type Order =
  /** No `order:` (or no file): alphabetical, and a reorder makes a list. */
  | { kind: "none" }
  | { kind: "list"; entries: readonly string[] }
  /** An `order:` that isn't a list of names, or YAML that can't be read:
   * alphabetical, never rewritten, no manual reordering. */
  | { kind: "unusable" };

const NONE: Order = { kind: "none" };
const UNUSABLE: Order = { kind: "unusable" };

/** The order in `text`: a whole page, its frontmatter block alone (the
 * sidebar's listing), or `.notebook-root.md`; null for a file that isn't there. */
export function readOrder(text: string | null | undefined): Order {
  if (!text) return NONE;
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind === "none") return NONE;
  if (frontmatter.kind !== "settings") return UNUSABLE;
  if (!frontmatter.settings.has("order")) return NONE;
  const value = frontmatter.settings.get("order");
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) return UNUSABLE;
  return { kind: "list", entries: value as string[] };
}

/** For each entry, the index of the name it matches, or -1: an exact (NFC)
 * match first, then one ignoring letter case; each name at most once. */
function matchEntries(entries: readonly string[], names: readonly string[]): number[] {
  const matched = entries.map(() => -1);
  const taken = new Set<number>();
  const pass = (key: (name: string) => string) => {
    const byKey = new Map<string, number[]>();
    names.forEach((name, i) => {
      if (taken.has(i)) return;
      const k = key(name);
      byKey.set(k, [...(byKey.get(k) ?? []), i]);
    });
    entries.forEach((entry, e) => {
      if (matched[e] !== -1) return;
      const free = (byKey.get(key(entry)) ?? []).find((i) => !taken.has(i));
      if (free === undefined) return;
      matched[e] = free;
      taken.add(free);
    });
  };
  pass((name) => name.normalize("NFC"));
  pass(nameKey);
  return matched;
}

/**
 * `children` in the order the sidebar shows: those `order` lists first, in
 * its order, then the rest by `titleOf` (ties by `tieOf`, by default the
 * name). `nameOf` gives a child's name as listed: a page's file name without
 * `.md`, or a folder's.
 */
export function sortByOrder<T>(
  children: readonly T[],
  order: Order,
  nameOf: (child: T) => string,
  titleOf: (child: T) => string,
  tieOf: (child: T) => string = nameOf,
): T[] {
  const names = children.map(nameOf);
  const rank = new Map<number, number>();
  if (order.kind === "list") {
    matchEntries(order.entries, names).forEach((child, entry) => {
      // Each child matches one entry at most: where its name first stands.
      if (child !== -1) rank.set(child, entry);
    });
  }
  const indexes = children.map((_, i) => i);
  return indexes
    .sort((a, b) => {
      const [ra, rb] = [rank.get(a), rank.get(b)];
      if (ra !== undefined || rb !== undefined) return ra === undefined ? 1 : rb === undefined ? -1 : ra - rb;
      return compareTitles(titleOf(children[a]), titleOf(children[b])) || compareTitles(tieOf(children[a]), tieOf(children[b]));
    })
    .map((i) => children[i]);
}

/** The text with a new `order:`, or why nothing may be written: "unusable"
 * for an order that isn't a list of names (or YAML that can't be read), the
 * one-key editor's refusals otherwise. */
export type OrderEdit = { ok: true; text: string } | { ok: false; reason: "unusable" | EditRefusal };

function written(text: string, entries: readonly ListEntry[]): OrderEdit {
  const edit = setListEntries(text, "order", entries);
  return edit.ok ? edit : { ok: false, reason: edit.reason };
}

/**
 * Writes the manual order of all children: `names` in their new order. An
 * entry keeps its spelling; a name the list held with no child stays right
 * after the child listed before it (first, when none was). `text` is the
 * parent page's, or `.notebook-root.md`'s ("" when it doesn't exist yet: it
 * becomes a file of frontmatter only).
 */
export function writeOrder(text: string, names: readonly string[]): OrderEdit {
  const order = readOrder(text);
  if (order.kind === "unusable") return { ok: false, reason: "unusable" };
  if (order.kind === "none") {
    const edit = setFrontmatterKey(text, "order", names);
    return edit.ok ? edit : { ok: false, reason: edit.reason };
  }
  const matched = matchEntries(order.entries, names);
  const own = new Map<number, number>(); // by child, its entry
  const after = new Map<number, number[]>(); // by child, the entries with no child after it
  const first: number[] = [];
  let previous = -1;
  order.entries.forEach((_entry, e) => {
    const child = matched[e];
    if (child !== -1) {
      own.set(child, e);
      previous = child;
    } else if (previous === -1) first.push(e);
    else after.set(previous, [...(after.get(previous) ?? []), e]);
  });
  const next: ListEntry[] = [...first];
  names.forEach((name, i) => next.push(own.get(i) ?? name, ...(after.get(i) ?? [])));
  return written(text, next);
}

/** `names` with `moved` right before `before`, or last when that is null. */
export function movedBefore(names: readonly string[], moved: string, before: string | null): string[] {
  if (moved === before) return [...names];
  const rest = names.filter((name) => name !== moved);
  const at = before === null ? rest.length : rest.indexOf(before);
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

/** The entry for the child `name` among the children `rows` (its letter-case
 * twins on a case-sensitive disk among them), as sortByOrder matches them, or -1. */
function entryFor(entries: readonly string[], name: string, rows: readonly string[]): number {
  const all = rows.includes(name) ? rows : [name, ...rows];
  return matchEntries(entries, all).indexOf(all.indexOf(name));
}

/** A child renamed from `from` to `to`: its entry changes in place, in an
 * existing list only. Another entry that names `to` and has no child goes, so
 * the name isn't listed twice. `rows`: the children of the
 * level, as the sidebar lists them before it sorts. */
export function renameInOrder(text: string, from: string, to: string, rows: readonly string[] = []): OrderEdit {
  const order = readOrder(text);
  if (order.kind !== "list") return { ok: true, text };
  const at = entryFor(order.entries, from, rows);
  if (at === -1) return { ok: true, text };
  const matched = matchEntries(order.entries, rows);
  const others = order.entries.map((entry, e) => matched[e] === -1 && nameKey(entry) === nameKey(to));
  return written(
    text,
    order.entries.flatMap((_, e): ListEntry[] => (e === at ? [{ item: e, value: to }] : others[e] ? [] : [e])),
  );
}

/** A folder without a page joined the page next to it: one row now. The page's
 * entry stays where it is, and the folder's goes; a page with no entry takes
 * the folder's place. In an existing list only. */
export function joinInOrder(text: string, folder: string, page: string, rows: readonly string[] = []): OrderEdit {
  const order = readOrder(text);
  if (order.kind !== "list") return { ok: true, text };
  return entryFor(order.entries, page, rows) === -1 ? renameInOrder(text, folder, page, rows) : removeFromOrder(text, folder, rows);
}

/** A child that moved to another parent leaves this list (an existing one only). */
export function removeFromOrder(text: string, name: string, rows: readonly string[] = []): OrderEdit {
  const order = readOrder(text);
  if (order.kind !== "list") return { ok: true, text };
  const at = entryFor(order.entries, name, rows);
  if (at === -1) return { ok: true, text };
  return written(
    text,
    order.entries.flatMap((_, e) => (e === at ? [] : [e])),
  );
}
