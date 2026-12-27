// Whether a change can be shown to a person honestly: what is too big to look
// through, or made so that it can't be read in reasonable time, isn't shown in part
// and accepted whole. The connector tells the agent before it proposes; the view says
// it to the person, whatever put the proposal there.

import { oddIn } from "./characters";
import type { DiffLine } from "./lineDiff";
import { PIECE_SIZES } from "./markdownEvents";

/** The most lines a change may put in and take out together: more than anyone reads
 * before pressing a button. */
export const MOST_LINES = 5000;
/** The longest line it may put in, in characters: about five pages of a book. (A
 * picture pasted into the text as a `data:` address is one line.) */
export const LONGEST_LINE = 10_000;
/** The most lines it may put characters in that nobody sees, or that turn text
 * around: each gets words of its own. */
export const MOST_ODD = 200;
/** The most sites it may lead to that the page didn't have: each is told by name. */
export const MOST_SITES = 200;

export type NotShowable =
  | { kind: "tooBig"; lines: number }
  | { kind: "longLine"; line: number; characters: number }
  | { kind: "tooOdd"; lines: number }
  | { kind: "tooManySites"; sites: number }
  /** Its Markdown takes too long to read (`isTangled`). */
  | { kind: "tangled" };

/** Why a change can't be shown honestly, or null. `texts`: those that are read
 * for their links. */
export function whyNotShowable(difference: readonly DiffLine[], texts: readonly string[]): NotShowable | null {
  // (Lines that only look the same are one thing to know as long as they are
  // together, a whole page's line ends, say; here and there, each is a place to look.)
  let [shows, places, changed] = [0, 0, 0];
  difference.forEach((line, i) => {
    if (line.kind === "same") return;
    changed++;
    if (!line.alike) shows++;
    else if (i === 0 || !difference[i - 1].alike) places++;
  });
  if (shows + places > MOST_LINES) return { kind: "tooBig", lines: places > 0 ? changed : shows };
  const added = difference.filter((line) => line.kind === "added");
  const long = added.find((line) => line.text.length > LONGEST_LINE);
  if (long) return { kind: "longLine", line: long.after!, characters: long.text.length };
  const odd = hiddenIn(difference).length;
  if (odd > MOST_ODD) return { kind: "tooOdd", lines: odd };
  return texts.some(isTangled) ? { kind: "tangled" } : null;
}

/** The lines a change puts characters in that nobody sees or that turn text around,
 * and which (`U+202E`). Of a line that looks as it did, those it didn't have. (A space
 * of another kind isn't one of them: French and prices are written with it.) */
export function hiddenIn(difference: readonly DiffLine[]): { line: number; characters: string[] }[] {
  // (A byte order mark may start the file.)
  const codes = ({ text, before, after }: DiffLine) =>
    oddIn((after ?? before) === 1 && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
      .filter(({ kind }) => kind !== "space")
      .map(({ code }) => code);
  return difference.flatMap((line, i) => {
    if (line.kind !== "added") return [];
    const had = line.alike ? difference[i - 1].text : null;
    const characters = codes(line).filter((code) => had === null || times(line.text, code) > times(had, code));
    return characters.length > 0 ? [{ line: line.after!, characters }] : [];
  });
}
const times = (text: string, code: string) => text.split(String.fromCodePoint(parseInt(code.slice(2), 16))).length;

/** How much a text may ask of the Markdown reader: the square of the brackets, tags
 * and marks of emphasis in each stretch it can't cut, added up. (Measured 2026-12-22, in Node:
 * this many take about a second and a half. The reader cuts a page at blank lines
 * and a paragraph between words, where no bracket is open; markdownEvents.ts.) */
const MOST_WORK = 100_000_000;

/** A tag, or an address in angle brackets. */
const TAG = /<(?:\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?|[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>]+)>/y;

/** Whether reading `text` for its links would hold everything up: micromark goes
 * over all the brackets above for each bracket (`[a]` a hundred thousand times takes
 * minutes, on the thread a window draws on). Goes over the text once. */
export const isTangled = (text: string): boolean => takesMoreThan(MOST_WORK, text);

/** The same for a limit of one's own: the square of the marks in one piece of the page. */
export function takesMoreThan(most: number, text: string): boolean {
  let [work, marks, open, blank] = [0, 0, 0, true];
  // Every `~` looks for the one it closes among all those in its part of the page.
  let [tildes, part] = [0, 0];
  const cutPart = (at: number) => {
    work += tildes * tildes;
    [tildes, part] = [0, at];
  };
  let [inCode, likeTag, address] = [false, false, 0];
  // (It cuts a long line at a space only when there is no tab in it.)
  let [tab, lineEnd] = [text.indexOf("\t"), -1];
  const cut = () => {
    work += marks * marks;
    [marks, open, inCode, likeTag, address] = [0, 0, false, false, 0];
  };
  const isShut = () => open === 0 && address === 0 && !inCode && !likeTag;
  for (let i = 0; i < text.length; i++) {
    if (i > lineEnd) {
      lineEnd = text.indexOf("\n", i);
      if (lineEnd < 0) lineEnd = text.length;
      if (tab >= 0 && tab < i) tab = text.indexOf("\t", i);
    }
    const c = text.charCodeAt(i);
    if (c === 0x3c /* < */) {
      marks++;
      // A tag goes as one. What only starts like one is looked at again and again,
      // to the end of its paragraph.
      TAG.lastIndex = i;
      const tag = TAG.exec(text);
      if (tag) i += tag[0].length - 1;
      else if (/[A-Za-z/!?]/.test(text[i + 1] ?? "")) likeTag = true;
      blank = false;
      continue;
    }
    if (c === 0x5b /* [ */) {
      marks++;
      open++;
    } else if (c === 0x5d /* ] */) {
      marks++;
      if (open > 0) open--;
      // (`](` waits for its `)`.)
      if (text.charCodeAt(i + 1) === 0x28) address++;
    } else if (c === 0x29 /* ) */) {
      if (address > 0) address--;
    } else if (c === 0x60 /* ` */) {
      marks++;
      if (text.charCodeAt(i + 1) !== 0x60) inCode = !inCode;
    } else if (c === 0x2a /* * */ || c === 0x5f /* _ */) {
      // (A run of them is one.)
      if (text.charCodeAt(i - 1) !== c) marks++;
    } else if (c === 0x7e /* ~ */) tildes++;
    else if (c === 0x0a) {
      if (blank || i - part > PIECE_SIZES.part) cutPart(i);
      if (blank || isShut()) cut();
      blank = true;
      continue;
    } else if (c === 0x20 && isShut() && (tab < 0 || tab > lineEnd)) cut();
    if (c !== 0x20 && c !== 0x09 && c !== 0x0d) blank = false;
    if (work > most || marks * marks > most) return true;
  }
  cut();
  cutPart(text.length);
  return work > most;
}
