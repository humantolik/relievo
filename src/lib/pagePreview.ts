// What a subpage card shows of the page it points to (FORMAT "Subpage cards"):
// its icon, from `icon:`, and its first lines of text with Obsidian syntax taken
// off (wikilinks by their alias, embeds and images skipped, callout markers and
// `%%` comments removed). And a page's cover. Display only, from the page's text:
// pure functions.
//
// The lines are read with the same parser as the link rewriter, so code,
// escapes and link destinations aren't taken for syntax. Blocks that aren't
// lines of text (code, math, HTML, definitions, dividers) are skipped.

import { decodeString } from "micromark-util-decode-string";
import { wikilinkParts } from "../editor/syntax/wikilinks";
import { isEmoji } from "./emoji";
import { ONE_WIKILINK, readFrontmatter } from "./frontmatter";
import { IMAGE_FILE } from "./linkRewrite";
import { resolvePlainPath, resolveWikilink, type Resolution, type WorkspaceIndex } from "./linkResolver";
import { eventPieces } from "./markdownEvents";
import { editorMarkdown, splitMarkdownFile } from "./markdownFile";
import { displayTitle, fileNameOf } from "./pageTitle";

export type PageIcon = { kind: "emoji"; text: string } | { kind: "image"; path: string };

export interface PagePreview {
  icon: PageIcon | null;
  /** The page's first lines, as many as a card shows. */
  lines: readonly string[];
  /** The page's cover, when it has one: a card shows it in place of the lines. */
  cover?: PageCover;
}

/** The longest first line kept: more can't show on a card anyway. */
const MAX_LINE = 200;

/** Whole tokens with nothing to show: a link's destination, an image with its
 * alt text, a fence's info string, a definition. */
const SKIPPED = new Set(["codeFenced", "definition", "gfmFootnoteCall", "gfmFootnoteDefinition", "image", "mathBlock", "reference", "resource"]);
/** What ends a line of text. */
const LINE_ENDS = new Set(["atxHeading", "paragraph", "setextHeading", "tableRow"]);
/** Text that is shown as it is, and in which syntax can start (`bare`). */
const BARE_TEXT = new Set(["autolinkEmail", "autolinkProtocol", "data", "literalAutolink"]);

const CALLOUT_MARKER = /^\s*\[![^\]\n]*\][+-]?/;
const TASK_BOX = /^\s*\[[^\]\n]\](?=\s)/;
const INLINE_FOOTNOTE = /\^\[[^\]]*\]/g;
const HIGHLIGHT = /==(?=\S)(.*?\S)==/g;
const BLOCK_ID = /(?:^|\s)\^[A-Za-z0-9-]+\s*$/;

/** Text of one line, in pieces: `bare` is what the parser read as plain text
 * (with wikilink labels), the rest (code, escapes) is shown as it is. */
interface Piece {
  text: string;
  bare: boolean;
}

/** The pieces with `%%` comments taken out; `open` says whether a comment
 * was open before them, and comes back as it is after them. */
function withoutComments(pieces: readonly Piece[], open: boolean): { pieces: Piece[]; open: boolean } {
  const kept: Piece[] = [];
  for (const piece of pieces) {
    if (!piece.bare) {
      if (!open) kept.push(piece);
      continue;
    }
    let rest = piece.text;
    while (rest !== "") {
      const at = rest.indexOf("%%");
      if (!open) kept.push({ text: at < 0 ? rest : rest.slice(0, at), bare: true });
      if (at < 0) break;
      open = !open;
      rest = rest.slice(at + 2);
    }
  }
  return { pieces: kept, open };
}

/** A line's pieces as one text, its inline syntax taken off. */
function lineText(pieces: readonly Piece[], where: { inQuote: boolean; inList: boolean }): string {
  // Neighboring bare pieces are one text (the marks between them are gone).
  const joined: Piece[] = [];
  for (const piece of pieces) {
    const last = joined.at(-1);
    if (last?.bare && piece.bare) last.text += piece.text;
    else joined.push({ ...piece });
  }
  joined.forEach((piece, i) => {
    if (!piece.bare) return;
    if (i === 0 && where.inQuote) piece.text = piece.text.replace(CALLOUT_MARKER, "");
    if (i === 0 && where.inList) piece.text = piece.text.replace(TASK_BOX, "");
    piece.text = piece.text.replace(INLINE_FOOTNOTE, "").replace(HIGHLIGHT, "$1");
    if (i === joined.length - 1) piece.text = piece.text.replace(BLOCK_ID, "");
  });
  return joined
    .map((piece) => piece.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function* eventsOf(body: string) {
  for (const { events } of eventPieces(body)) yield* events;
}

/** How much of a page is read for its first line, when there is one in it. */
const HEAD = 64_000;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:.*$/gm;

/** The first line of text of a page (its whole text), or ""; at most `max`
 * characters of it. A long page isn't read whole for it: its start, and the
 * link definitions after that. */
export function firstLine(text: string, max = MAX_LINE): string {
  const body = editorMarkdown(splitMarkdownFile(text));
  if (body.length <= HEAD) return lineIn(body, max);
  const definitions = body.slice(HEAD).match(DEFINITION) ?? [];
  return lineIn(`${body.slice(0, HEAD)}\n\n${definitions.join("\n")}`, max) || lineIn(body, max);
}

function lineIn(body: string, max: number): string {
  for (const { text } of linesIn(body)) return text.slice(0, max);
  return "";
}

/** How many lines a card shows. */
const CARD_LINES = 3;
/** So much of a page nearly always has them, and a card is read while the person may
 * be writing: a quote of 700 KB takes 5 ms so, and 45 with firstLine's 64 KB. */
const CARD_HEAD = 4_000;

/** Things that stand in one line of a card. */
const APART = " · ";
const sameName = (a: string, b: string) => a.normalize("NFC").trim().toLowerCase() === b.normalize("NFC").trim().toLowerCase();

/** The first lines of text of a page (its whole text), for a card, which has `name` over
 * them: a first line that only says that again is left out. A list's items stand in one
 * line, a table is what its columns are called, a task has its box. More than its start
 * is read only when that has no text at all. */
export function firstLines(text: string, name = ""): string[] {
  const body = editorMarkdown(splitMarkdownFile(text));
  const definitions = body.length > CARD_HEAD ? (body.slice(CARD_HEAD).match(DEFINITION) ?? []) : [];
  let lines: string[] = [];
  for (const head of [CARD_HEAD, HEAD]) {
    lines = [];
    // (Up to a line's end: what is cut through reads as something else.)
    const start = body.lastIndexOf("\n", head) > 0 ? body.lastIndexOf("\n", head) : head;
    let first = true;
    let items = false;
    for (const { text, mark, row } of linesIn(body.length <= head ? body : `${body.slice(0, start)}\n\n${definitions.join("\n")}`, APART)) {
      const shown = text.slice(0, MAX_LINE);
      const isItem = /^(?:•|\d+\.)$/.test(mark);
      if (row > 0 || (first && sameName(shown, name))) {
        first = false;
        continue;
      }
      first = false;
      if (isItem && items && lines.at(-1)!.length < MAX_LINE) lines[lines.length - 1] += `${APART}${shown}`;
      else if (lines.length === CARD_LINES) return lines;
      else lines.push(mark === "" || isItem ? shown : `${mark} ${shown}`);
      items = isItem;
    }
    if (lines.length > 0 || body.length <= head) break;
  }
  return lines;
}

/** At most `letters` of a line, whole words of it, and a sign that there is more. (A word
 * longer than half of that is cut all the same.) */
export function beginning(line: string, letters: number): string {
  const all = Array.from(line);
  if (all.length <= letters) return line;
  const cut = all.slice(0, letters - 1).join("");
  const words = /\s/.test(all[letters - 1]) ? cut : cut.replace(/\s+\S*$/, "");
  return `${(Array.from(words).length < letters / 2 ? cut : words).replace(/[\s.,:;·–—-]+$/, "")}…`;
}

/** What of a page's first lines goes into `rows` rows of a card, about `letters` in each:
 * the last that has room ends with its beginning. */
export function fitted(lines: readonly string[], letters: number, rows: number): string[] {
  const shown: string[] = [];
  let left = rows;
  for (const line of lines) {
    if (left === 0) break;
    const takes = Math.ceil(Array.from(line).length / letters);
    shown.push(beginning(line, left * letters));
    left = Math.max(0, left - takes);
  }
  return shown;
}

/** A line of text, and what stands before it in a list. */
interface Line {
  text: string;
  mark: string;
  /** Which row of its table it is; -1 for a line of text. */
  row: number;
}

/** The lines of a page's body that hold any text; `cell`: what stands between two cells of
 * a row. */
function* linesIn(body: string, cell = " "): Generator<Line> {
  let pieces: Piece[] = [];
  /** What the item just begun shows before its first line. */
  let item = "";
  let comment = false;
  let skipping: unknown = null;
  let quotes = 0;
  let lists = 0;
  let row = -1;

  /** The line collected so far, when it holds any text. */
  const endLine = (): Line | null => {
    const shown = withoutComments(pieces, comment);
    comment = shown.open;
    // (A box the parser doesn't know, `[/]`: its text, maybe in pieces.)
    const task = item === "" ? null : TASK_BOX.exec(shown.pieces.map((piece) => (piece.bare ? piece.text : "\0")).join(""));
    const mark = !task ? item : /\[x\]/i.test(task[0]) ? "✓" : "○";
    const text = lineText(shown.pieces, { inQuote: quotes > 0, inList: lists > 0 });
    pieces = [];
    item = "";
    return text === "" ? null : { text, mark, row };
  };

  for (const [kind, token, context] of eventsOf(body)) {
    if (skipping !== null) {
      if (kind === "exit" && token === skipping) skipping = null;
      continue;
    }
    const type = token.type;
    if (kind === "exit") {
      if (type === "blockQuote") quotes--;
      else if (type === "listOrdered" || type === "listUnordered") lists--;
      else if (type === "table") row = -1;
      else if (LINE_ENDS.has(type)) {
        const line = endLine();
        if (line) yield line;
        if (type === "tableRow") row++;
      }
      continue;
    }
    if (SKIPPED.has(type)) {
      skipping = token;
    } else if (type === "table") {
      row = 0;
    } else if (type === "blockQuote") {
      quotes++;
    } else if (type === "listOrdered" || type === "listUnordered") {
      lists++;
    } else if (type === "listItemPrefix") {
      item = "•";
    } else if (type === "listItemValue") {
      item = `${context.sliceSerialize(token)}.`;
    } else if (type === "taskListCheckValueChecked" || type === "taskListCheckValueUnchecked") {
      item = type === "taskListCheckValueChecked" ? "✓" : "○";
    } else if (BARE_TEXT.has(type)) {
      pieces.push({ text: context.sliceSerialize(token), bare: true });
    } else if (type === "codeTextData") {
      pieces.push({ text: context.sliceSerialize(token), bare: false });
    } else if (type === "characterEscape" || type === "characterReference") {
      pieces.push({ text: decodeString(context.sliceSerialize(token)), bare: false });
      skipping = token;
    } else if (type === "wikilink") {
      const parts = wikilinkParts(context.sliceSerialize(token));
      if (!parts.embed) pieces.push({ text: parts.label, bare: true });
    } else if (type === "tableData" || type === "tableHeader") {
      if (pieces.length > 0) pieces.push({ text: cell, bare: true });
    } else if (type === "lineEnding" || type === "hardBreakEscape" || type === "hardBreakTrailing") {
      const line = endLine();
      if (line) yield line;
    }
  }
  const last = endLine();
  if (last) yield last;
}

/**
 * The icon the page at `path` shows, from `icon:` in its text: an emoji, or an
 * image in the workspace (a plain path relative to the page, or Obsidian's
 * `"[[…]]"` form). A website isn't fetched for a card, and a value that is
 * neither gives no icon.
 */
export function pageIcon(text: string, path: string, index: WorkspaceIndex): PageIcon | null {
  const frontmatter = readFrontmatter(text);
  const value = frontmatter.kind === "settings" ? frontmatter.settings.get("icon") : null;
  if (typeof value !== "string" || value === "") return null;
  if (isEmoji(value)) return { kind: "emoji", text: value };
  const image = pictureAt(value, path, index);
  return image === null ? null : { kind: "image", path: image };
}

/** The picture of the notebook a value of `icon:` or `cover:` names: by a plain path
 * from the page, or in Obsidian's `"[[…]]"` form; null when there is none. */
function pictureAt(value: string, path: string, index: WorkspaceIndex): string | null {
  const found: Resolution = ONE_WIKILINK.test(value)
    ? resolveWikilink(index, path, wikilinkParts(value).target)
    : resolvePlainPath(index, path, value);
  return found.status === "found" && !found.isFolder && IMAGE_FILE.test(found.path) ? found.path : null;
}

/** A page's cover (FORMAT `cover`): a picture of the notebook, or one from the web,
 * shown as the pictures on a page are. `y`: what of it stays in sight, in % from its
 * top (`cover-y`). */
export type PageCover = ({ kind: "image"; path: string } | { kind: "web"; url: string }) & { y: number };

/**
 * The cover the page at `path` shows, from `cover:` and `cover-y:` in its text. One
 * that isn't in the notebook gives none, and so does a value that can't be a
 * picture; a `cover-y` that is no number is the middle.
 */
export function pageCover(text: string, path: string, index: WorkspaceIndex): PageCover | null {
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind !== "settings") return null;
  const value = frontmatter.settings.get("cover");
  if (typeof value !== "string" || value === "") return null;
  const wanted = frontmatter.settings.get("cover-y");
  const percent = typeof wanted === "string" && /^\s*-?\d+(\.\d+)?\s*%?\s*$/.test(wanted) ? Number.parseFloat(wanted) : 50;
  const y = Math.min(100, Math.max(0, percent));
  if (/^https?:\/\//i.test(value)) return { kind: "web", url: value, y };
  const image = pictureAt(value, path, index);
  return image === null ? null : { kind: "image", path: image, y };
}

/** What a card shows of the page at `path`, from its text. */
export function pagePreview(text: string, path: string, index: WorkspaceIndex): PagePreview {
  const cover = pageCover(text, path, index);
  const name = displayTitle(fileNameOf(path), splitMarkdownFile(text).frontmatter);
  return { icon: pageIcon(text, path, index), lines: firstLines(text, name), ...(cover ? { cover } : {}) };
}
