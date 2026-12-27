// The line the search panel shows of a page it found by its text: the file's
// line as it reads on the page (without the Markdown around the words), short
// enough for a row, with what was found marked. Pure functions.

import type { TextHit } from "./api";
import { firstLine } from "./pagePreview";
import { markedParts, queryWords, wordRanges, type SearchWord, type TextPart } from "./searchText";

/** How many characters come before the first word found: the row is one line,
 * so what was found must be near its start. */
const BEFORE = 40;
/** No row shows more. */
const LONGEST = 240;

/** A picture, by its caption. */
const PICTURE = /!\[([^\][]*?)(?:\|\d+(?:x\d+)?)?\]\([^)]*\)/g;
/** Nothing but pictures without a caption, in a block or not. */
const BARE_PICTURES = /^[\s>]*(?:!\[(?:\|\d+(?:x\d+)?)?\]\([^)]*\)\s*)+$/;
/** An embedded one, by its file's name. */
const EMBEDDED = /!\[\[([^\]|#]+)[^\]]*\]\]/g;
/** What a cut leaves of a link that began before it: `text](…)`. */
const LINK_END = /^([^\][]*)\]\([^\s)]*\)?/;
/** A table's bars: read alone, its row is a paragraph with bars in it. */
const ROW = /^\s*\|.*\|\s*$/;
/** The marks a line starts with, when it can't be read as Markdown by itself. */
const LEADING = /^(?:\s*(?:[>#|]+|[-*+]|\d+[.)]|\[.\]))+\s+/;

const oneSpace = (text: string) => text.replace(/\s+/g, " ").trim();
const holds = (text: string, words: readonly SearchWord[]) => wordRanges(text, words).length > 0;

/** The line as it reads on the page, or, when what was found isn't in that (a
 * link's address, say), as the file has it. */
function readable(line: string, words: readonly SearchWord[]): string {
  const written = oneSpace(line);
  let source = line.replace(PICTURE, "$1").replace(EMBEDDED, "$1").replace(LINK_END, "$1");
  if (ROW.test(source)) source = source.trim().slice(1, -1).replace(/\s*(?<!\\)\|\s*/g, " · ");
  const plain = oneSpace(firstLine(source, Infinity));
  // (Without words, the line is shown for what it is: a task, a table.)
  if (words.length === 0 ? plain !== "" : holds(plain, words)) return plain;
  const bare = written.replace(LEADING, "");
  return holds(bare, words) ? bare : written;
}

/** A heading, or the title of a block, as it reads on the page. */
export const plainHeading = (heading: string): string => oneSpace(firstLine(`# ${heading}`, LONGEST)) || heading;

/** The line of `hit` that answers `query`, in pieces, those found marked. */
export function excerpt(hit: TextHit, query: string): TextPart[] {
  const words = queryWords(hit.found ?? query);
  const text = hit.settings ? oneSpace(hit.line) : readable(hit.line, words);
  if (words.length === 0 && (!/[\p{L}\p{N}]/u.test(text) || BARE_PICTURES.test(hit.line))) return [{ text: hit.line.includes("![") ? "A picture without a caption" : text, marked: false }];
  const first = Math.min(...wordRanges(text, words).map(([from]) => from));
  let start = 0;
  if (Number.isFinite(first) && first > BEFORE) {
    const space = text.indexOf(" ", first - BEFORE);
    start = space >= 0 && space < first ? space + 1 : first;
  }
  const shown = text.slice(start, start + LONGEST);
  const parts = markedParts(shown, words);
  if (start > 0 || hit.cutStart) parts.unshift({ text: "…", marked: false });
  if (start + LONGEST < text.length || hit.cutEnd) parts.push({ text: "…", marked: false });
  return parts;
}
