// Splits a page file into the parts the editor must not touch (BOM,
// frontmatter, front matter in another format) and the body it edits, and
// puts them back together on save in the file's own style (line endings,
// final newline).

import { alignKeys } from "./align";

export interface MarkdownFile {
  /** "﻿" if the file starts with a byte order mark, else "". */
  bom: string;
  /**
   * Raw frontmatter exactly as on disk: the `---` fences, the YAML between
   * them and any blank lines after the closing fence. "" if there is none.
   */
  frontmatter: string;
  /** Everything after the frontmatter, exactly as on disk. */
  body: string;
  /** The line ending most lines of the file have: that of new ones. (`\r` alone: a file from an old Mac.) */
  eol: "\n" | "\r\n" | "\r";
  /** Whether the body ended with a line ending (an empty body counts as yes). */
  finalNewline: boolean;
  /**
   * Front matter in another format at the very start of a file without
   * YAML frontmatter: Hugo's TOML between `+++` lines, or a JSON object,
   * with the blank lines after it, exactly as on disk; "" if there is none.
   * It stays the start of `body`: Obsidian reads it as text, so links in it
   * are found and rewritten like the rest. But the editor never gets it
   * (`editorMarkdown` leaves it out, `composeMarkdownFile` puts it back byte
   * for byte): it would escape `[`, drop indentation and rewrite JSON
   * (gap 56).
   */
  foreign: string;
}

// Opening fence, optional YAML lines, closing fence; then blank lines.
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

// Hugo's TOML: a `+++` line, then everything up to the next line that starts
// with `+++` (frontmatter.ts FOREIGN), that line, and the blank lines after.
const TOML = /^\+\+\+[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\+\+\+[^\r\n]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;
const LINE_ENDING = /\r\n|\n|\r/g;
const BLANK_LINES = /^[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

/** A JSON object at the start of `text` that ends its line, with the line
 * break and blank lines after it; "" if `text` doesn't start with one. */
function jsonBlock(text: string): string {
  if (!/^\{[ \t\r\n]*["}]/.test(text)) return "";
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth > 0) continue;
      const object = text.slice(0, i + 1);
      const after = BLANK_LINES.exec(text.slice(i + 1))?.[0];
      if (after === undefined) return "";
      try {
        const value: unknown = JSON.parse(object);
        return value !== null && typeof value === "object" && !Array.isArray(value) ? object + after : "";
      } catch {
        return "";
      }
    }
  }
  return "";
}

export function splitMarkdownFile(text: string): MarkdownFile {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const rest = text.slice(bom.length);
  const frontmatter = FRONTMATTER.exec(rest)?.[0] ?? "";
  const body = rest.slice(frontmatter.length);
  const foreign = frontmatter ? "" : (TOML.exec(body)?.[0] ?? jsonBlock(body));
  const count = { "\r\n": 0, "\n": 0, "\r": 0 };
  for (const ending of text.match(LINE_ENDING) ?? []) count[ending as keyof typeof count]++;
  return {
    bom,
    frontmatter,
    body,
    eol: count["\r"] > count["\n"] + count["\r\n"] ? "\r" : count["\r\n"] > count["\n"] ? "\r\n" : "\n",
    finalNewline: body === "" || /[\r\n]$/.test(body),
    foreign,
  };
}

/** The body as the editor should receive it (LF line endings), without
 * front matter in another format. */
export function editorMarkdown(file: MarkdownFile): string {
  return file.body.slice(file.foreign.length).replace(LINE_ENDING, "\n");
}

/** `body` (LF line endings) with every line it still has ending as in `file`, which
 * mixes them, and a new or changed one as the line whose place it took, or as most do. */
function withOwnEndings(file: MarkdownFile, body: string): string {
  const was = file.body.slice(file.foreign.length);
  const endings = was.match(LINE_ENDING) ?? [];
  if (endings.every((ending) => ending === file.eol)) return body.replace(/\n/g, file.eol);
  const lines = body.split("\n");
  const before = was.split(LINE_ENDING);
  const found = alignKeys(lines, before);
  const kept = new Set(found);
  // Lines that were moved: the one below the last one's, or the first such line left.
  const left = new Map<string, number[]>();
  before.forEach((line, j) => line.trim() && !kept.has(j) && left.set(line, [...(left.get(line) ?? []), j]));
  lines.forEach((line, i) => {
    const places = found[i] < 0 ? left.get(line) : undefined;
    if (!places?.length) return;
    const next = places.indexOf(i > 0 ? found[i - 1] + 1 : 0);
    [found[i]] = places.splice(Math.max(next, 0), 1);
    kept.add(found[i]);
  });
  let above = -1;
  return lines
    .map((line, i) => {
      if (i === lines.length - 1) return line;
      above = found[i] >= 0 ? found[i] : above + 1;
      return line + ((found[i] >= 0 || !kept.has(above) ? endings[above] : undefined) ?? file.eol);
    })
    .join("");
}

/**
 * Builds the file text for an edited body. `markdown` is the editor's
 * output (LF line endings); the BOM and frontmatter are reused byte for
 * byte, and the body gets the file's line endings and final-newline habit.
 */
export function composeMarkdownFile(file: MarkdownFile, markdown: string): string {
  let body = markdown.replace(LINE_ENDING, "\n");
  if (!file.finalNewline) body = body.replace(/\n+$/, "");
  body = withOwnEndings(file, body);
  const before = file.frontmatter + file.foreign;
  if (before === "") {
    // A first line that would start front matter (a JSON object, a `+++` with
    // another one further down, `---`) would be gone from the page when it is
    // opened again: with an empty line above it, it is text to every program.
    const taken = /^[-+{]/.test(body) && splitMarkdownFile(body);
    return file.bom + (taken && (taken.frontmatter || taken.foreign) ? file.eol : "") + body;
  }
  // A file that ended right at the closing fence needs a line break before
  // new text, or the fence would be glued to it.
  const separator = body !== "" && !/[\r\n]$/.test(before) ? file.eol : "";
  return file.bom + before + separator + body;
}
