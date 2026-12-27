// What the connector's tools read in a page's Markdown: headings and their
// sections. Headings come from the app's own parse
// (markdownEvents.ts: micromark with GFM, wikilinks and math blocks), so a `#` line in a code block, a math block or a callout is no
// heading.

import { eventPieces } from "../../src/lib/markdownEvents.ts";
import { splitMarkdownFile } from "../../src/lib/markdownFile.ts";

/** A heading of the page itself (not one inside a callout, quote or list). */
export interface Heading {
  level: number;
  /** Its text as written (Markdown), trimmed. */
  text: string;
  /** Its first line, 1-based, in the whole file (frontmatter counted). */
  line: number;
  /** Where its first line starts and where its last line ends (before the line break), in the file. */
  start: number;
  end: number;
}

/** Where the body (after the BOM and frontmatter) starts in the file. */
function bodyStart(text: string): number {
  const { bom, frontmatter } = splitMarkdownFile(text);
  return bom.length + frontmatter.length;
}

const linesBefore = (text: string, offset: number) => {
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) n++;
  return n;
};

const CONTAINERS = new Set(["blockQuote", "listOrdered", "listUnordered"]);

/** The page's own headings, in order. */
export function headingsOf(text: string): Heading[] {
  const bodyAt = bodyStart(text);
  const headings: Heading[] = [];
  let [line, counted] = [1, 0];
  /** The line of a place in the file; each is asked after the one before. */
  const lineOf = (offset: number) => {
    for (let i = text.indexOf("\n", counted); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) line++;
    counted = offset;
    return line;
  };
  for (const { at, events } of eventPieces(text.slice(bodyAt))) {
    // (A piece ends between blocks, so nothing is open from one to the next.)
    const start = bodyAt + at;
    let depth = 0;
    let open: { level: number; text: string; start: number; line: number } | null = null;
    for (const [kind, token] of events) {
      if (CONTAINERS.has(token.type)) depth += kind === "enter" ? 1 : -1;
      if (depth > 0) continue;
      const [from, to] = [start + token.start.offset, start + token.end.offset];
      if (token.type === "atxHeading" || token.type === "setextHeading") {
        if (kind === "enter") open = { level: 0, text: "", start: from, line: lineOf(from) };
        else if (open) {
          headings.push({ ...open, end: to });
          open = null;
        }
      } else if (open && kind === "enter") {
        if (token.type === "atxHeadingSequence") open.level = to - from;
        else if (token.type === "setextHeadingLineSequence") open.level = text[from] === "=" ? 1 : 2;
        else if (token.type === "atxHeadingText" || token.type === "setextHeadingText") open.text = text.slice(from, to).trim();
      }
    }
  }
  return headings;
}

/** The heading `wanted` names: its text as written (a leading `#`s and space
 * are left out), else ignoring letter case; refused (a message) when none or
 * several match. */
export function findHeading(text: string, wanted: string): Heading | string {
  const all = headingsOf(text);
  const name = wanted.replace(/^\s*#{1,6}\s+/, "").trim();
  let found = all.filter((h) => h.text === name);
  if (found.length === 0) found = all.filter((h) => h.text.toLowerCase() === name.toLowerCase());
  if (found.length === 1) return found[0];
  const list = all.slice(0, 40).map((h) => `"${h.text}" (line ${h.line})`).join(", ");
  return found.length > 1
    ? `${found.length} headings are "${name}", on lines ${found.map((h) => h.line).join(", ")}. Read from one of them with from_line.`
    : `The page has no heading "${name}". ${all.length > 0 ? `Its headings: ${list}.` : "It has no headings: read it without section."}`;
}

/** A heading's section: from its first line to the next heading of its level
 * or higher (its subsections included), as file offsets. */
export function sectionOf(text: string, heading: Heading): { start: number; end: number; lastLine: number } {
  const after = headingsOf(text).find((h) => h.start > heading.start && h.level <= heading.level);
  const end = after ? after.start : text.length;
  return { start: heading.start, end, lastLine: linesBefore(text, Math.max(heading.start, end - 1)) + 1 };
}
