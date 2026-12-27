// What of a page the search's conditions ask about ("with open tasks", "з
// фото"), its open tasks, the heading a line stands under, and whether a page
// may link to another. Read from the file line by line, not as Markdown: it is asked of
// every page of the notebook. Pure functions.
//
// Rust has the same rules for the app (src-tauri/src/page_facts.rs); these are
// for the tests and the headless app. test/contract/search-text.json holds them
// for both ("holds", "tasks", "headings", "links"). Change them there first.

import { bodyLines, fileLines, withoutMarkers, type BodyLine } from "./pageLines.ts";
import { fold } from "./searchText.ts";

export type Thing = "openTasks" | "tasks" | "pictures" | "table";

/** What is in a task's box, and what is after it on its line. */
const TASK = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\[([^])\](?:[ \t]+([^ \t][^]*)|[ \t]*$)/u;
/** A line that isn't a paragraph's next one: an item, a heading, a rule or the line under a heading. */
const ANEW = /^(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|#{1,6}(?:[ \t]|$)|(?:=+|-+|(?:[-*_][ \t]*){3,})[ \t]*$)/;
const IMAGE = /\.(?:png|jpg|jpeg|gif|webp|svg|bmp|tif|tiff|heic|heif|avif|ico)$/;
/** Where a web address in an image's place is a video or a post (lib/embeds.ts). */
const EMBEDS = new Set(
  ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be"].concat(
    ["twitter.com", "www.twitter.com", "mobile.twitter.com", "x.com", "www.x.com"],
  ),
);

const SPACE = /\p{White_Space}/u;
const asciiLower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const upTo = (text: string, ends: RegExp) => text.slice(0, ends.exec(text)?.index ?? text.length);

/** `text` without its code spans. */
function withoutCode(text: string): string {
  if (!text.includes("`")) return text;
  let kept = "";
  for (let at = 0; at < text.length; ) {
    if (text[at] !== "`") {
      kept += text[at++];
      continue;
    }
    const run = /^`+/.exec(text.slice(at))![0];
    let close = at + run.length;
    for (;;) {
      close = text.indexOf("`", close);
      if (close < 0) break;
      const next = /^`+/.exec(text.slice(close))![0];
      if (next.length === run.length) break;
      close += next.length;
    }
    if (close < 0) kept += run;
    at = close < 0 ? at + run.length : close + run.length;
  }
  return kept;
}

/** Where a link leads whose `](` ends at `at`: in `<…>`, or up to a space or the
 * bracket that closes it. */
function destinationAt(text: string, at: number): string {
  const after = text.slice(at).replace(/^\p{White_Space}+/u, "");
  const angled = after.startsWith("<") ? after.indexOf(">") : -1;
  if (angled > 0) return after.slice(1, angled);
  let open = 0;
  let end = 0;
  for (; end < after.length && !SPACE.test(after[end]); end++) {
    if (after[end] === "\\" && end + 1 < after.length) end++;
    else if (after[end] === "(") open++;
    else if (after[end] === ")" && open-- === 0) break;
  }
  return after.slice(0, end);
}

function isPicture(destination: string): boolean {
  const lower = asciiLower(destination);
  if (lower.startsWith("data:image/")) return true;
  const web = /^https?:\/\//.exec(lower);
  if (web) return !EMBEDS.has(upTo(lower.slice(web[0].length), /[/?#]/));
  return !lower.includes("://") && IMAGE.test(upTo(lower, /[?#]/));
}

function hasPicture(line: string): boolean {
  if (!line.includes("![") && !line.includes("<")) return false;
  const text = withoutCode(line);
  for (let at = text.indexOf("!["); at >= 0; at = text.indexOf("![", at + 2)) {
    if (text[at - 1] === "\\") continue;
    if (text[at + 2] === "[") {
      const end = text.indexOf("]]", at + 3);
      if (end >= 0 && IMAGE.test(asciiLower(upTo(text.slice(at + 3, end), /[|#]/).replace(/^[ \t]+|[ \t]+$/g, "")))) return true;
      continue;
    }
    const close = text.indexOf("]", at + 2);
    if (close >= 0 && text[close + 1] === "(" && isPicture(destinationAt(text, close + 2))) return true;
  }
  const lower = asciiLower(text);
  const image = lower.indexOf("<img ");
  return image >= 0 && lower.includes("src=", image);
}

/** `|---|:-:|`: the row under a table's first. */
function isDelimiter(rest: string): boolean {
  const row = rest.replace(/[ \t]+$/, "");
  if (!row.includes("|") || !row.includes("-")) return false;
  const cells = row.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.every((cell) => /^[ \t]*:?-+:?[ \t]*$/.test(cell));
}

/** A task's words, with the line of its box and what is in it. */
interface Task {
  line: number;
  mark: string;
  words: string;
}

/** Reads the tasks from a page's lines, given to it in order: the one whose words
 * are on this line. One in an HTML comment, or in an example (code by its indent), is
 * none. What is an example inside an item isn't told apart: whoever writes to a task's
 * line asks the Markdown reader first (editor/pageManager.ts, `markTask`). */
function taskReader(): (at: BodyLine) => Task | null {
  /** A box with nothing after it on its line: the words may start on the next. */
  let box: { line: number; depth: number; mark: string } | null = null;
  /** By depth, whether a list is still open there: what is indented belongs to it. */
  const lists: boolean[] = [];
  /** An HTML comment that goes on, and how far in its lines must be. */
  let comment: { depth: number; indent: number } | null = null;
  let afterBlank = true;
  return (at) => {
    const above = box;
    box = null;
    const wasBlank = afterBlank;
    afterBlank = at.rest === "";
    lists.length = Math.min(lists.length, at.depth + 1);
    // (The space after a `>` is the quote's.)
    const indent = at.depth > 0 ? Math.max(0, at.indent - 1) : at.indent;
    if (comment && (at.depth < comment.depth || (at.rest !== "" && indent < comment.indent))) comment = null;
    if (comment) {
      if (at.rest.includes("-->")) comment = null;
      return null;
    }
    if (at.rest === "") return null;
    const inList = lists[at.depth] ?? false;
    if (indent >= 4 && !inList) return null;
    const inside = withoutMarkers(at.rest);
    const isItem = inside !== at.rest || /^(?:[-*+]|\d{1,9}[.)])$/.test(at.rest);
    if (isItem) lists[at.depth] = true;
    else if (indent < 2 && (wasBlank || /^#{1,6}(?:[ \t]|$)/.test(at.rest))) lists[at.depth] = false;
    if (at.code) return null;
    if (inside.startsWith("<!--")) {
      if (!inside.includes("-->")) comment = { depth: at.depth, indent: isItem || (inList && indent >= 2) ? 2 : 0 };
      return null;
    }
    if (above && above.depth === at.depth && !ANEW.test(at.rest)) return { line: above.line, mark: above.mark, words: at.rest };
    const [, mark, words] = TASK.exec(at.rest) ?? [];
    if (mark === undefined) return null;
    if (words !== undefined) return { line: at.line, mark, words };
    box = { line: at.line, depth: at.depth, mark };
    return null;
  };
}

/** Whether a task with this in its box is still to be done. */
const isOpen = (mark: string) => mark === " " || mark === "/";

/** What a page has, and the first line that shows it. */
export function holds(file: string): Partial<Record<Thing, number>> {
  const found: Partial<Record<Thing, number>> = {};
  let before: BodyLine | null = null;
  const taskOn = taskReader();
  for (const at of bodyLines(file)) {
    const task = taskOn(at);
    if (task) found.tasks ??= task.line;
    if (task && isOpen(task.mark)) found.openTasks ??= task.line;
    if (at.code) {
      before = null;
      continue;
    }
    if (found.pictures === undefined && hasPicture(at.rest)) found.pictures = at.line;
    if (before && before.depth === at.depth && before.rest.includes("|") && isDelimiter(at.rest)) found.table ??= before.line;
    before = at;
  }
  return found;
}

/** A task as the list of them has it. */
export interface OpenTask {
  /** The line of the file its box is on, from 0. */
  line: number;
  /** Its words as they read on the page. */
  text: string;
  /** What is in its box: a space or `/` when it is still to be done. */
  mark: string;
}

/** The page's tasks, in the order of the file. One without words isn't listed. */
function* tasksOf(file: string): Generator<OpenTask> {
  const taskOn = taskReader();
  for (const at of bodyLines(file)) {
    const task = taskOn(at);
    const text = task ? plain(task.words) : "";
    if (task && text !== "") yield { line: task.line, text, mark: task.mark };
  }
}

/** Those still to be done. */
export const openTasks = (file: string): OpenTask[] => Array.from(tasksOf(file)).filter(({ mark }) => isOpen(mark));

/** Which of the page's tasks, done ones too, a listed one is: how many before it read
 * the same (`alike`) or begin the same, and how many do in all. Null: none is on its
 * line any more. `isTask`: the Markdown reader's word on each. */
export function placeAmongAlike(file: string, { line, text }: OpenTask, isTask: (task: OpenTask) => boolean): { alike: readonly [nth: number, of: number]; begin: readonly [nth: number, of: number] } | null {
  const tasks = Array.from(tasksOf(file)).filter(isTask);
  if (!tasks.some((task) => task.line === line && task.text === text)) return null;
  const among = (is: (words: string) => boolean) => {
    const found = tasks.filter((task) => is(task.text));
    return [found.findIndex((task) => task.line === line), found.length] as const;
  };
  return { alike: among((words) => words === text), begin: among((words) => words.startsWith(text)) };
}

/** What comes before the character in a task's box, on its line. */
const TO_BOX = /^\ufeff?[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[(?=[ /x]\])/;

/** `file` with `to` in the box of `task`: that one character changes and nothing else
 * does. Null when its very line isn't that task any more. */
export function remarked(file: string, task: OpenTask, to: string): string | null {
  if (!Array.from(tasksOf(file)).some(({ line, text, mark }) => line === task.line && text === task.text && mark === task.mark)) return null;
  let start = 0;
  const ends = /\r\n|\r|\n/g;
  for (let line = 0; line < task.line; line++) {
    if (!ends.exec(file)) return null;
    start = ends.lastIndex;
  }
  const before = TO_BOX.exec(file.slice(start));
  if (!before) return null;
  const at = start + before[0].length;
  return `${file.slice(0, at)}${to}${file.slice(at + 1)}`;
}

/** No task's words are kept longer: a row shows fewer. */
const MOST_LETTERS = 300;
const LETTER = /[\p{Alphabetic}\p{N}]/u;
const ESCAPED = /[!-/:-@[-`{-~]/;

/** A character of a line, and whether it may be a sign of emphasis. */
type Letter = readonly [character: string, isSign: boolean];

/** A line's words as they read on the page: links and wikilinks by their words, a
 * picture by its caption, without the signs of emphasis, code and escapes. The rarer
 * Markdown stays as it is written: links by reference, footnotes, `<addresses>`,
 * tags, character references. */
function plain(line: string): string {
  const text = withoutEmphasis(lettersOf(Array.from(line))).split(/\p{White_Space}+/u).filter(Boolean).join(" ");
  return Array.from(text).slice(0, MOST_LETTERS).join("").replace(/\p{White_Space}+$/u, "");
}

/** How many of `sign` are at `at`. */
function runOf(text: readonly string[], at: number, sign: string): number {
  let end = at;
  while (text[end] === sign) end++;
  return end - at;
}

/** A link in a link in a link… is read no deeper: what is further in stays as it is
 * written. */
const DEEPEST_LINK = 20;

/** The characters `text` shows. `depth`: how many links it is in. */
function lettersOf(text: readonly string[], depth = 0): Letter[] {
  const words: Letter[] = [];
  const add = (shown: Iterable<string>) => {
    for (const c of shown) words.push([c, false]);
  };
  for (let at = 0; at < text.length; ) {
    const c = text[at];
    if (c === "\\" && at + 1 < text.length && ESCAPED.test(text[at + 1])) {
      add(text[at + 1]);
      at += 2;
      continue;
    }
    if (c === "`") {
      const run = runOf(text, at, c);
      const end = codeEnd(text, at + run, run);
      add(end < 0 ? text.slice(at, at + run) : text.slice(at + run, end));
      at = end < 0 ? at + run : end + run;
      continue;
    }
    const wiki = wikilinkAt(text, at);
    const link = wiki || depth === DEEPEST_LINK ? null : linkAt(text, at);
    if (wiki) add(wiki.label);
    else if (link) for (const letter of lettersOf(link.words, depth + 1)) words.push(letter);
    else words.push([c, /[*_~=]/.test(c)]);
    at = (wiki ?? link)?.end ?? at + 1;
  }
  return words;
}

/** Where the code span ends that `run` of `` ` `` began just before `at`; -1: nowhere. */
function codeEnd(text: readonly string[], at: number, run: number): number {
  while (at < text.length) {
    const length = runOf(text, at, "`");
    if (length === run) return at;
    at += Math.max(1, length);
  }
  return -1;
}

/** What the wikilink at `at` is called on the page, and where it ends
 * (editor/syntax/wikilinks.ts, `wikilinkParts`). */
function wikilinkAt(text: readonly string[], at: number): { label: string; end: number } | null {
  const embed = text[at] === "!";
  const from = at + (embed ? 3 : 2);
  if (text[from - 2] !== "[" || text[from - 1] !== "[") return null;
  let end = from;
  while (end < text.length && !(text[end] === "]" && text[end + 1] === "]")) end++;
  if (end === from || end >= text.length) return null;
  const inside = text.slice(from, end).join("");
  const bar = inside.indexOf("|");
  const link = bar < 0 ? inside : inside.slice(0, bar).replace(/\\$/, "");
  const called = bar < 0 ? "" : inside.slice(bar + 1);
  return { label: (!embed && called) || link.split("#").filter(Boolean).join(" > ") || inside, end: end + 2 };
}

/** The words of the link, or the caption of the picture, at `at`, and where it ends. */
function linkAt(text: readonly string[], at: number): { words: readonly string[]; end: number } | null {
  const picture = text[at] === "!";
  const from = at + (picture ? 2 : 1);
  if (text[from - 1] !== "[") return null;
  let close = from;
  for (let open = 0; !(text[close] === "]" && open === 0); close++) {
    if (close >= text.length) return null;
    if (text[close] === "\\") close++;
    else if (text[close] === "[") open++;
    else if (text[close] === "]") open--;
  }
  if (text[close + 1] !== "(") return null;
  const end = linkEnd(text, close + 2);
  if (end < 0) return null;
  const words = text.slice(from, close);
  return { words: picture ? Array.from(words.join("").replace(/\|\d+(?:x\d+)?$/, "")) : words, end: end + 1 };
}

/** Where the bracket is that closes a link whose destination, and title, start at
 * `at`; -1: it is no link. */
function linkEnd(text: readonly string[], at: number): number {
  const wordsAt = (from: number) => {
    while (from < text.length && SPACE.test(text[from])) from++;
    return from;
  };
  at = wordsAt(at);
  if (text[at] === "<") {
    at = text.indexOf(">", at) + 1;
    if (at === 0) return -1;
  } else {
    for (let open = 0; !SPACE.test(text[at] ?? "") && !(text[at] === ")" && open === 0); at++) {
      if (at >= text.length) return -1;
      if (text[at] === "\\") at++;
      else if (text[at] === "(") open++;
      else if (text[at] === ")") open--;
    }
  }
  at = wordsAt(at);
  const quote = text[at];
  if (quote === '"' || quote === "'") {
    for (at++; text[at] !== quote; at += text[at] === "\\" ? 2 : 1) if (at >= text.length) return -1;
    at = wordsAt(at + 1);
  }
  return text[at] === ")" ? at : -1;
}

/** `words` without the signs that are emphasis: a run after a space, or before one,
 * opens or closes nothing, `_` inside a word is a letter of it, and `~` and `=` come
 * in twos. */
function withoutEmphasis(words: readonly Letter[]): string {
  const gone = new Set<number>();
  /** From where to where the signs are that wait for others to close them. */
  const waiting: { from: number; to: number }[] = [];
  for (let at = 0; at < words.length; ) {
    const [sign, isSign] = words[at];
    if (!isSign) {
      at++;
      continue;
    }
    let end = at;
    while (words[end]?.[1] && words[end][0] === sign) end++;
    const isText = (c: string | undefined) => c !== undefined && !SPACE.test(c);
    const isLetter = (c: string | undefined) => sign === "_" && c !== undefined && LETTER.test(c);
    const [before, after] = [words[at - 1]?.[0], words[end]?.[0]];
    const fits = !/[~=]/.test(sign) || end - at === 2;
    if (fits && isText(before) && !isLetter(after)) {
      while (at < end) {
        const nth = waiting.map(({ from }) => words[from][0]).lastIndexOf(sign);
        if (nth < 0) break;
        const { from, to } = waiting[nth];
        const both = Math.min(to - from, end - at);
        for (let i = 0; i < both; i++) gone.add(to - 1 - i).add(at + i);
        at += both;
        waiting.length = nth;
        if (to - both > from) waiting.push({ from, to: to - both });
      }
    }
    if (at < end && fits && isText(after) && !isLetter(before)) waiting.push({ from: at, to: end });
    at = end;
  }
  return words.flatMap(([c], i) => (gone.has(i) ? [] : [c])).join("");
}

/** The heading or block title line `line` stands under, as it is written. */
export function headingOver(file: string, line: number): string | null {
  const over: { depth: number; text: string }[] = [];
  for (const at of bodyLines(file, line)) {
    while (over.length > 0 && over.at(-1)!.depth > at.depth) over.pop();
    const marks = at.code || at.indent > (at.depth > 0 ? 4 : 3) ? null : /^#{1,6}(?=[ \t]|$)/.exec(at.rest);
    if (at.line === line) return (!marks && over.at(-1)?.text) || null;
    const title = at.code || at.depth === 0 ? null : /^\[![^\]]+\][+-]?(?=\p{White_Space}|$)/u.exec(at.rest);
    // (A block without a title, a column or a photo grid, is under what the page has above it.)
    if (!marks && !(title && /[^ \t]/.test(at.rest.slice(title[0].length)))) continue;
    while (over.length > 0 && over.at(-1)!.depth >= at.depth) over.pop();
    let text = at.rest.slice((marks ?? title)![0].length).replace(/^[ \t]+|[ \t]+$/g, "");
    if (marks) text = /^#+$/.test(text) ? "" : text.replace(/[ \t]+#+$/, "");
    over.push({ depth: at.depth, text });
  }
  return null;
}

const REFERENCES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&lt;": "<", "&gt;": ">" };
/** A character reference by number, and any that is left. */
const NUMBERED = /&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi;
const UNREAD = /&[a-z0-9]+;/i;
const character = (code: number) => (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "\ufffd");
/** What a link's text names, but for its %-escapes: without escapes and references. */
const unescaped = (text: string) =>
  text.replace(NUMBERED, (_, hex?: string, digits?: string) => character(hex === undefined ? Number(digits) : parseInt(hex, 16))).replace(/\\([!-/:-@[-`{-~])/g, "$1").replace(/&(?:amp|quot|lt|gt);/g, (reference) => REFERENCES[reference]);
const withoutPercent = (text: string) => text.replace(/(?:%[0-9a-f]{2})+/gi, (bytes) => new TextDecoder().decode(Uint8Array.from(bytes.slice(1).split("%"), (hex) => parseInt(hex, 16))));

/** Whether a page may link to the page named `name` (its file's name, without
 * `.md`): never "no" when it does. linkResolver.ts has the last word. */
export function mayLinkTo(file: string, name: string): boolean {
  const wanted = fold(name);
  // (One with a reference this doesn't read, or a letter as an escape, may name anything.)
  const has = (text: string) => {
    const written = unescaped(text);
    const plain = withoutPercent(written);
    // (`%ab` may be three characters of a name, in a wikilink always.)
    return UNREAD.test(plain) || /\\[xuU]/.test(text) || fold(plain).includes(wanted) || (written.includes("%") && fold(written).includes(wanted));
  };
  let goesOn = false;
  const { lines, settings } = fileLines(file);
  return lines.some((line, at) => {
    // A tag may be on several lines, and a destination on the one after.
    const isPicture = at < settings && /^(?:cover|icon):/.test(line);
    const all = goesOn || isPicture || /\[\[|\]:|href|src/i.test(line);
    goesOn = /(?:\]\(|\]:|=|href|src)[ \t]*$/i.test(line);
    if (all) return has(line);
    for (let at = line.indexOf("]("); at >= 0; at = line.indexOf("](", at + 2)) {
      const destination = destinationAt(line, at + 2);
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(destination) && has(destination)) return true;
    }
    return false;
  });
}
