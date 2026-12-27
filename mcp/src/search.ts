// Full-text search for the connector: simple and correct, read from every
// page each time. What counts as the same letters, and what of a file is its
// text, is the app's own rule (src/lib/searchText.ts): what ⌘K finds for some
// words an agent finds too, and a block's marker is no word here either. More
// loosely than there, since an agent can't look and try again as quickly: a
// word is found anywhere in another one, compatibility forms are unfolded
// (NFKD: `ﬁ` is `fi`, `²` is `2`), and `ß` is `ss`. Runs of spaces and line
// breaks count as one space.

import { fold as foldLetters, queryWords as wordsOf } from "../../src/lib/searchText.ts";

/** `text` folded for matching, with where each folded character came from. */
export interface Folded {
  text: string;
  /** For each UTF-16 unit of `text`: the offset in the original where the
   * character it came from starts, and one more entry for the end. */
  from: number[];
}

/** The app's folding, and once more after what NFKD unfolds. */
const foldMore = (text: string) => foldLetters(foldLetters(text).normalize("NFKD")).replace(/ß/g, "ss");

/** What each character met so far folds to: a text has few different ones. */
const known = new Map<string, string>();

function foldChar(char: string): string {
  let folded = known.get(char);
  if (folded === undefined) known.set(char, (folded = foldMore(char).replace(/\n/g, " ")));
  return folded;
}

export function fold(text: string): Folded {
  let out = "";
  const from: number[] = [];
  let offset = 0;
  for (const char of text) {
    const here = offset;
    offset += char.length;
    for (const unit of foldChar(char)) {
      if (unit === " " && out.endsWith(" ")) continue;
      out += unit;
      for (let i = 0; i < unit.length; i++) from.push(here);
    }
  }
  from.push(offset);
  return { text: out, from };
}

/** `fold(text).text`, in one go: several times quicker, and without a place kept for
 * every character. */
export const foldAll = (text: string) => foldMore(text).replace(/[ \n]+/g, " ");

/** The words of a query, folded, as the app takes a query apart; none for one that is
 * only spaces. */
export const queryWords = (query: string) =>
  wordsOf(query)
    .flatMap(({ text, phrase }) => phrase?.words ?? [text])
    .flatMap((word) => fold(word).text.split(" "))
    .filter((word) => word !== "");

/** All of a query as one, without the quotes that ask ⌘K for words side by side: here
 * those come first anyway. */
const asOne = (query: string) => fold(query.replace(/["«»“”„]/g, " ")).text.trim();

/** The most a query may ask for: each word is looked for in every page. */
export const MOST_WORDS = 12;

export interface PageMatch {
  /** How many of the query's words the page has, and whether that is all. */
  words: number;
  all: boolean;
  /** Where: the words together in the title (3), in the text (2), or anywhere. */
  rank: number;
  /** How many of the words are in its name. */
  inName: number;
  /** How many times the words together (or the first one there) are in the text. */
  count: number;
  /** The text around the first place, or its beginning. */
  snippet: string;
}

/** A page is folded this much at a time, in characters: a long one costs time, and
 * no more memory than a short one. */
const PIECE = 64 * 1024;

/** The pieces of `text`, cut before spaces where there are any; each goes on for
 * `over` characters into the next, so that nothing across a cut is missed. */
function* piecesOf(text: string, over: number, size: number): Generator<{ at: number; end: number; text: string }> {
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + size);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > at + size / 2) end = space;
      else if (/[\uDC00-\uDFFF]/.test(text[end])) end++;
    }
    let to = Math.min(text.length, end + over);
    if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to])) to++;
    yield { at, end, text: text.slice(at, to) };
    at = end;
  }
}

/** How a page with `title`, at `place` (its path), with `text` (what is searched of
 * its file, `searchableText`) has the words of `query`; null when it has none. */
export function matchPage(title: string, place: string, text: string, query: string, around = 80, size = PIECE): PageMatch | null {
  const words = [...new Set(queryWords(query))];
  const phrase = asOne(query);
  const [name, path] = [foldAll(title), foldAll(place)];
  // (A folded word can be shorter than it was: its marks go.)
  const over = 4 * phrase.length + 64;
  const inBody = new Set<string>();
  for (const piece of piecesOf(text, over, size)) {
    const folded = foldAll(piece.text);
    for (const word of [phrase, ...words]) if (!inBody.has(word) && folded.includes(word)) inBody.add(word);
    if (inBody.size === new Set([phrase, ...words]).size) break;
  }
  const inPage = words.filter((w) => name.includes(w) || path.includes(w) || inBody.has(w));
  if (inPage.length === 0) return null;
  const rank = name.includes(phrase) ? 3 : inBody.has(phrase) ? 2 : words.every((w) => name.includes(w)) ? 2 : 1;
  const base = { words: inPage.length, all: inPage.length === words.length, rank, inName: words.filter((w) => name.includes(w)).length };
  const needle = inBody.has(phrase) ? phrase : (words.find((w) => inBody.has(w)) ?? null);
  if (needle === null) return { ...base, count: 0, snippet: snippetOf(text, 0, 0, 2 * around) };
  let count = 0;
  let snippet: string | null = null;
  // Where the last one found ends: one that lies across a cut is counted once.
  let past = 0;
  for (const piece of piecesOf(text, over, size)) {
    if (!foldAll(piece.text).includes(needle)) continue;
    const { text: folded, from } = fold(piece.text);
    for (let at = folded.indexOf(needle); at >= 0; ) {
      // (What starts past the piece's own end is the next one's.)
      if (piece.at + from[at] >= piece.end) break;
      if (piece.at + from[at] < past) {
        at = folded.indexOf(needle, at + 1);
        continue;
      }
      count++;
      past = piece.at + from[at + needle.length];
      snippet ??= snippetOf(text, piece.at + from[at], past, around);
      at = folded.indexOf(needle, at + needle.length);
    }
  }
  return { ...base, count, snippet: snippet ?? snippetOf(text, 0, 0, 2 * around) };
}

/** The original text around `start`..`end`, on one line, cut at word ends where it can. */
function snippetOf(text: string, start: number, end: number, around: number): string {
  let from = Math.max(0, start - around);
  let to = Math.min(text.length, end + around);
  if (from > 0) {
    const space = text.slice(from, start).search(/\s/);
    if (space >= 0) from += space + 1;
  }
  if (to < text.length) {
    const tail = text.slice(end, to);
    const space = Math.max(tail.lastIndexOf(" "), tail.lastIndexOf("\n"));
    if (space > 0) to = end + space;
  }
  // Never split a surrogate pair.
  if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from])) from--;
  if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to])) to++;
  const middle = text.slice(from, to).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${middle}${to < text.length ? "…" : ""}`;
}
