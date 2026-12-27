// What the search takes for the same word: how a text is folded before it is
// compared, what is looked for in what is typed, which line of a page answers
// it best, and what is marked. Pure functions, used for page names
// (pageSearch.ts), for find on the page (editor/pageFind.ts) and for what the
// search panel marks. The pages' text is searched in Rust by the same rules
// (src-tauri/src/search_text.rs); test/contract/search-text.json holds them
// for both. Change them there first.

import { bodyLines, fileLines } from "./pageLines.ts";

/** Apostrophes a text may hold in place of the one a keyboard types (`п’ять`). */
const APOSTROPHE = /[’‘ʼ`´′]/;
const MARK = /\p{M}/u;
/** Not seen, and never typed: soft hyphen, zero-width space, word joiner, BOM. */
const INVISIBLE = /[\u00ad\u200b\u2060\ufeff]/;
const SPACE = /\p{White_Space}/u;
const LETTER = /[\p{Alphabetic}\p{N}]/u;

/** What each character met so far folds to: a page's text has few different ones. */
const known = new Map<string, string>();

/** One character of a decomposed text, folded ("" for one that doesn't count). */
function foldChar(char: string): string {
  let folded = known.get(char);
  if (folded === undefined) known.set(char, (folded = foldNew(char)));
  return folded;
}

function foldNew(char: string): string {
  if (char === "\n") return char;
  if (MARK.test(char) || INVISIBLE.test(char)) return "";
  if (SPACE.test(char)) return " ";
  if (APOSTROPHE.test(char)) return "'";
  const lower = char.toLowerCase();
  if (lower === "є") return "е";
  if (lower === "ґ") return "г";
  return lower === "ς" ? "σ" : lower;
}

const PLAIN = /^[a-z0-9 \n.,:;!?'"()\-]*$/;

/** A text as it is compared: letter case, accents, є/е, ґ/г, the apostrophe's
 * form and invisible characters don't count, every space is one kind. */
export function fold(text: string): string {
  if (PLAIN.test(text)) return text;
  let folded = "";
  for (const char of text.normalize("NFD")) folded += foldChar(char);
  return folded;
}

/** Whether two texts have the very same letters: letter case, how an accent is
 * written, the apostrophe's form and the kind of space don't count, and nothing else
 * is let go. What is replaced has to be what was typed, not a word like it. */
export function sameLetters(a: string, b: string): boolean {
  const letters = (text: string) => Array.from(text.normalize("NFC"), (char) => (INVISIBLE.test(char) ? "" : APOSTROPHE.test(char) ? "'" : SPACE.test(char) ? " " : char.toLowerCase())).join("");
  return letters(a) === letters(b);
}

/** `text` folded, and where each folded character comes from: `at[i]` is the
 * place in `text` of what made `folded[i]`, `at[folded.length]` its end. */
export interface Folded {
  folded: string;
  at: number[];
}

export function foldWithMap(text: string): Folded {
  let folded = "";
  const at: number[] = [];
  let from = 0;
  for (const char of text) {
    for (const part of char.normalize("NFD")) {
      const made = foldChar(part);
      for (let i = 0; i < made.length; i++) at.push(from);
      folded += made;
    }
    from += char.length;
  }
  at.push(text.length);
  return { folded, at };
}

/** One thing looked for: a word, found by its beginning; a sign (`🎉`, `→`),
 * found anywhere; or a phrase, what was in quotes. */
export interface SearchWord {
  /** Folded. */
  text: string;
  sign: boolean;
  phrase?: Phrase;
  /** Another way a word is looked for: with an ending (`form`); or, when no page
   * has it at a word's beginning, anywhere in a word, or as the beginning of one
   * but for a slip of a letter. */
  loose?: Loose;
}

export type Loose = "form" | "middle" | "slip";

export interface Phrase {
  words: readonly string[];
  /** The signs before the first word, between two, and after the last. */
  gaps: readonly string[];
  /** Its quote isn't closed yet: the last word may go on. */
  open: boolean;
}

/** What closes a quote, by what opens it. */
const QUOTES: Record<string, string> = { '"': '"', "«": "»", "“": "”", "„": "“”" };

const WORDS = /[\p{Alphabetic}\p{N}]+(?:'[\p{Alphabetic}\p{N}]+)*/gu;
const NOT_ASCII = /[^\x00-\x7f]/;

/** What is in quotes, folded, as a phrase; null when it holds no word. */
function phraseOf(text: string, open: boolean): Phrase | null {
  const words = Array.from(text.matchAll(WORDS), (match) => ({ word: match[0], at: match.index }));
  if (words.length === 0) return null;
  const ends = [0, ...words.map(({ word, at }) => at + word.length)];
  return { words: words.map(({ word }) => word), gaps: ends.map((end, i) => text.slice(end, words[i]?.at ?? text.length)), open };
}

/** What is looked for, from what is typed. */
export function queryWords(query: string): SearchWord[] {
  const folded = fold(query);
  const found: SearchWord[] = [];
  const add = (text: string, sign: boolean, phrase?: Phrase) => {
    if (!found.some((word) => word.text === text && (word.phrase === undefined) === (phrase === undefined))) found.push({ text, sign, ...(phrase ? { phrase } : {}) });
  };
  for (let at = 0; at < folded.length; ) {
    if (/\s/.test(folded[at])) {
      at++;
      continue;
    }
    const closes = QUOTES[folded[at]];
    if (closes !== undefined) {
      let end = at + 1;
      while (end < folded.length && !closes.includes(folded[end])) end++;
      const text = folded.slice(at + 1, end).replace(/\s+/g, " ").trim();
      const phrase = phraseOf(text, end === folded.length);
      if (phrase) add(text, false, phrase);
      else if (text !== "") add(text, true);
      at = end + 1;
      continue;
    }
    const piece = /^\S+/.exec(folded.slice(at))![0];
    const words = piece.match(WORDS);
    if (words) for (const word of words) add(word, false);
    else if (NOT_ASCII.test(piece)) add(piece, true);
    at += piece.length;
  }
  const whole = folded.trim();
  if (found.length === 0 && whole !== "") add(whole, true);
  return found;
}

/** The character that ends at `at` in `text`, whole when it is a surrogate pair. */
function charBefore(text: string, at: number): string {
  if (at <= 0) return "";
  const low = text.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff && at > 1 ? text.slice(at - 2, at) : text[at - 1];
}
const charAt = (text: string, at: number) => (at < text.length ? String.fromCodePoint(text.codePointAt(at)!) : "");
const isLetter = (char: string) => char !== "" && LETTER.test(char);

/** Whether a word goes on at `at`: a letter, or an apostrophe with a letter after it. */
const goesOn = (text: string, at: number) => isLetter(charAt(text, at)) || (text[at] === "'" && isLetter(charAt(text, at + 1)));

/** Where `word` is next in `text` (folded) from `from` on: a word where a
 * word starts, a sign anywhere; -1 when nowhere. */
export const findWord = (text: string, word: SearchWord, from = 0): number => placeOf(text, word, from)?.[0] ?? -1;

/** Where the word that goes on at `at` ends. */
function wordEnd(text: string, at: number): number {
  while (goesOn(text, at)) at += charAt(text, at).length;
  return at;
}

/** Where the word that `at` is in starts. */
function wordStart(text: string, at: number): number {
  for (;;) {
    const before = charBefore(text, at);
    if (isLetter(before)) at -= before.length;
    else if (before === "'" && isLetter(charAt(text, at)) && isLetter(charBefore(text, at - 1))) at--;
    else return at;
  }
}

/** Where `word` is next in `text` from `from` on, and where that ends. Found
 * loosely, it is the whole word it is in. */
function placeOf(text: string, word: SearchWord, from: number): [number, number] | null {
  if (word.loose === "slip") {
    for (const match of text.slice(from).matchAll(WORDS)) {
      if (hasSlip(word.text, match[0])) return [from + match.index, from + match.index + match[0].length];
    }
    return null;
  }
  const first = word.phrase?.words[0] ?? word.text;
  for (let at = text.indexOf(first, from); at >= 0; at = text.indexOf(first, at + 1)) {
    if (word.loose === "middle") return [wordStart(text, at), wordEnd(text, at + first.length)];
    if (!word.sign && isLetter(charBefore(text, at))) continue;
    if (word.loose === "form") {
      const end = wordEnd(text, at + first.length);
      if (lengthOf(text.slice(at + first.length, end)) <= ENDING) return [at, end];
      continue;
    }
    if (!word.phrase) return [at, at + first.length];
    const place = phraseAt(text, word.phrase, at);
    if (place) return place;
  }
  return null;
}

/** Where `signs` end in `gap`, each after the one before it; -1 when they
 * aren't all there. Spaces around them don't count. */
function signsIn(signs: string, gap: string): number {
  let at = 0;
  for (const sign of signs) {
    const next = gap.indexOf(sign, at);
    if (next < 0) return -1;
    at = next + sign.length;
  }
  return at;
}

/** Where the phrase is whose first word is at `at`, or null. */
function phraseAt(text: string, { words, gaps, open }: Phrase, at: number): [number, number] | null {
  let start = at;
  const lead = gaps[0].trim();
  if (lead !== "") {
    // The nearest signs before it, from the last one back.
    for (const sign of Array.from(lead).reverse()) {
      let before = charBefore(text, start);
      while (before !== sign) {
        if (isLetter(before) || before === "\n" || before === "") return null;
        start -= before.length;
        before = charBefore(text, start);
      }
      start -= before.length;
    }
  }
  let end = at;
  for (const [i, word] of words.entries()) {
    if (i > 0) {
      const next = gapEnd(text, end);
      if (signsIn(gaps[i], text.slice(end, next)) < 0) return null;
      end = next;
    }
    if (!text.startsWith(word, end)) return null;
    end += word.length;
    if (goesOn(text, end) && !(open && i === words.length - 1)) return null;
  }
  const after = signsIn(gaps[words.length].trim(), text.slice(end, gapEnd(text, end)));
  return after < 0 ? null : [start, end + after];
}

/** Where the signs from `at` on end: at a word, or with the line. */
function gapEnd(text: string, at: number): number {
  while (at < text.length && text[at] !== "\n" && !isLetter(charAt(text, at))) at += charAt(text, at).length;
  return at;
}

/** Whether `typed` is a beginning of `word` but for one slip: another letter,
 * one too many, one left out, or two swapped. Both folded. */
export function slipped(typed: string, word: string): boolean {
  let at = 0;
  while (at < typed.length && typed[at] === word[at]) at++;
  return (
    word.startsWith(typed.slice(at + 1), at + 1) ||
    word.startsWith(typed.slice(at + 1), at) ||
    word.startsWith(typed.slice(at), at + 1) ||
    (typed[at] === word[at + 1] && typed[at + 1] === word[at] && word.startsWith(typed.slice(at + 2), at + 2))
  );
}

/** A shorter word begins too many others with a letter changed. */
const SLIP_FROM = 4;
/** How much longer than what is asked a word may be to be a form of it, or to
 * have a slip in it. */
const ENDING = 3;
const DIGIT = /\p{N}/u;
const lengthOf = (text: string) => Array.from(text).length;
const hasSlip = (typed: string, word: string) => lengthOf(word) <= lengthOf(typed) + ENDING && slipped(typed, word);

/** `word` looked for more loosely, or null when it can't be. */
export function loosened(word: SearchWord, loose: Loose): SearchWord | null {
  if (word.sign || word.phrase) return null;
  if (loose === "form") return { ...word, loose };
  if (loose === "middle" ? lengthOf(word.text) < 2 : lengthOf(word.text) < SLIP_FROM || DIGIT.test(word.text)) return null;
  return { ...word, loose };
}

/** What `words` found on a folded line, as a query for marking it: a word that
 * was found loosely is the one that is there. */
export function foundOn(line: string, words: readonly SearchWord[]): string {
  const said = words.map((word) => {
    if (word.phrase) return `"${word.text}"`;
    if (!word.loose) return word.text;
    const place = placeOf(line, word, 0);
    return place && line.slice(...place);
  });
  return said.filter(Boolean).join(" ");
}

/** Whether a word on the line that has the slip is as long as it, but for a letter. */
function nearlyWhole(line: string, word: SearchWord): boolean {
  for (let place = placeOf(line, word, 0); place; place = placeOf(line, word, place[1])) {
    if (Math.abs(lengthOf(line.slice(...place)) - lengthOf(word.text)) <= 1) return true;
  }
  return false;
}

/** How well a folded line answers `words`: how many of them it has, and its
 * rank (4 one after another, each whole; 3 one after another; 2 all of them;
 * 1 some; 0 none). */
export function rankLine(line: string, words: readonly SearchWord[]): { rank: number; has: number } {
  const has = words.filter((word) => findWord(line, word) >= 0).length;
  if (has === 0) return { rank: 0, has };
  if (has < words.length) return { rank: 1, has };
  if (words.some((word) => word.sign || word.phrase || word.loose)) {
    if (words.length > 1) return { rank: 2, has };
    return { rank: words[0].loose === "slip" && !nearlyWhole(line, words[0]) ? 3 : 4, has };
  }
  let rank = 2;
  for (let start = findWord(line, words[0]); start >= 0; start = findWord(line, words[0], start + 1)) {
    let at = start;
    let whole = true;
    const follow = words.every((word, i) => {
      if (i > 0) while (at < line.length && !isLetter(charAt(line, at))) at += charAt(line, at).length;
      if (!line.startsWith(word.text, at)) return false;
      const end = wordEnd(line, at + word.text.length);
      whole &&= end === at + word.text.length;
      at = end;
      return true;
    });
    if (follow && whole) return { rank: 4, has };
    if (follow) rank = 3;
  }
  return { rank, has };
}

/** What of a file is searched, line for line (searchableText). */
export interface SearchableText {
  text: string;
  /** How many of its lines are the page's settings (its frontmatter). */
  settings: number;
}

/** The line that answers `words` best, or null when the text doesn't have
 * them all. Of equal lines, one in the text before one in the settings, then
 * the first. */
export function bestLine({ text, settings }: SearchableText, words: readonly SearchWord[]): { line: number; rank: number } | null {
  const whole = fold(text);
  if (words.length === 0 || words.some((word) => findWord(whole, word) < 0)) return null;
  let best: { line: number; score: number; rank: number } | null = null;
  whole.split("\n").forEach((folded, line) => {
    const { rank, has } = rankLine(folded, words);
    const score = (rank * 1000 + has) * 2 + (line >= settings ? 1 : 0);
    if (rank > 0 && (best === null || score > best.score)) best = { line, score, rank };
  });
  return best && { line: (best as { line: number }).line, rank: (best as { rank: number }).rank };
}

/** The settings the app keeps for itself (FORMAT "Frontmatter keys"): names of
 * other pages, paths and looks, not what the page says. */
const OWN_KEYS = new Set(["order", "cover", "cover-y", "icon", "width", "view", "group-by"]);
/** Where a link leads inside the notebook, after its `](`: a path that says it
 * is relative, or one to a page. As it is written, up to a space or a bracket,
 * or in `<…>`. */
const inside = (char: string) => String.raw`(?:\.\.?/${char}*|(?!mailto:)(?!${char}*://)${char}*\.md(?:#${char}*)?)`;
const BARE = String.raw`[^\p{White_Space}()<>]`;
const INSIDE_LINK = new RegExp(String.raw`\]\((?:<${inside("[^>\n]")}>|${inside(BARE)}(?!${BARE}))`, "giu");

/** The marker of a callout block or an Obsidian callout (editor/callouts/marker.ts)
 * at the start of a quoted line: the page shows a box in its place, so neither
 * its type nor its colour is a word of the page. */
const MARKER = /^([ \t>*+\-\d.)]*>[ \t]*)\[![^\]]+\][+-]?(?=\p{White_Space}|$)/u;

const onlyLetters = (text: string) => Array.from(fold(text)).filter(isLetter).join("");

/** A page without either has no code in fences. */
const HAS_CODE = /`{3}|~{3}/;

/** A file's text as it is searched, with the same lines: without the page's
 * own settings, a `title:` that says what its file name (`name`, without
 * `.md`) says, and, but in a code block, where links inside the notebook lead
 * (the names of folders and pages, in every page that links there) and the
 * markers of blocks. */
export function searchableText(name: string, file: string): SearchableText {
  const { lines, settings } = fileLines(file);
  // (Code is read as it is written: a link in it leads nowhere, and is words.)
  const code = new Set<number>();
  if (HAS_CODE.test(file)) for (const at of bodyLines(file)) if (at.code) code.add(at.line);
  let own = false;
  const kept = lines.map((line, i) => {
    if (i < settings) {
      if (i === 0 || i === settings - 1) return "";
      if (!/^(?:[\s#\-\]]|$)/.test(line)) {
        const key = line.slice(0, line.indexOf(":") < 0 ? line.length : line.indexOf(":")).trim();
        const title = key === "title" ? onlyLetters(line.slice(line.indexOf(":") + 1)) : null;
        own = OWN_KEYS.has(key) || (title !== null && (title === onlyLetters(name) || title === onlyLetters(name.replace(/ \(\d+\)$/, ""))));
      }
      if (own) return "";
    }
    if (code.has(i)) return line;
    return (i < settings ? line : line.replace(MARKER, "$1")).replace(INSIDE_LINK, "](");
  });
  return { text: kept.join("\n"), settings };
}

/** A piece of a text, marked or not. */
export interface TextPart {
  text: string;
  marked: boolean;
}

/** `ranges` of `text` marked: in order, joined where they touch. */
export function partsOf(text: string, ranges: readonly (readonly [number, number])[]): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    if (to <= at) continue;
    const start = Math.max(from, at);
    if (start > at) parts.push({ text: text.slice(at, start), marked: false });
    parts.push({ text: text.slice(start, to), marked: true });
    at = to;
  }
  if (at < text.length) parts.push({ text: text.slice(at), marked: false });
  return parts;
}

/** Where `words` are in `text`, each as [start, end]. */
export function wordRanges(text: string, words: readonly SearchWord[]): [number, number][] {
  const { folded, at } = foldWithMap(text);
  const ranges: [number, number][] = [];
  for (const word of words) {
    for (let place = placeOf(folded, word, 0); place; place = placeOf(folded, word, place[1])) {
      ranges.push([at[place[0]], at[place[1]]]);
    }
  }
  return ranges;
}

/** `text` with every place `words` are found in it marked. */
export const markedParts = (text: string, words: readonly SearchWord[]): TextPart[] => partsOf(text, wordRanges(text, words));

// The keyboard layouts, key by key as macOS has them (read with UCKeyTranslate,
// 2026-12-22). The Mac has two Ukrainian layouts: "Ukrainian - PC", which most
// people use, as on every other computer, and the older "Ukrainian", where s
// types и, b types і, and ґ and the apostrophe are on other keys.
const US = "`qwertyuiop[]\\asdfghjkl;'zxcvbnm,.~QWERTYUIOP{}|ASDFGHJKL:\"ZXCVBNM<>";
const UKRAINIAN = [
  "ґйцукенгшщзхїʼфівапролджєячсмитьбюҐЙЦУКЕНГШЩЗХЇ₴ФІВАПРОЛДЖЄЯЧСМИТЬБЮ",
  "'йцукенгшщзхїґфивапролджєячсмітьбю~ЙЦУКЕНГШЩЗХЇҐФИВАПРОЛДЖЄЯЧСМІТЬБЮ",
];

const typedAs = (text: string, from: string, to: string) =>
  Array.from(text, (char) => {
    const at = from.indexOf(char);
    return at < 0 ? char : to[at];
  }).join("");

/** What was meant if `typed` was typed with the other keyboard layout on
 * (`ghbdsn` is `привіт`, `руддщ` is `hello`), one for each Ukrainian layout
 * that gives another text; none when it has no letters of either. */
export function wrongLayout(typed: string): string[] {
  const text = typed.normalize("NFC");
  const cyrillic = /\p{Script=Cyrillic}/u.test(text);
  if (!cyrillic && !/[a-z]/i.test(text)) return [];
  const meant = UKRAINIAN.map((layout) => (cyrillic ? typedAs(text, layout.replaceAll(/['~]/g, "\0"), US) : typedAs(text, US, layout)));
  return meant.filter((other, i) => other !== text && meant.indexOf(other) === i);
}
