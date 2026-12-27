// A page's file line by line, not as Markdown: its settings, how deep in quotes a line
// is, and which lines are code. For the search (searchText.ts, pageFacts.ts), which asks
// it of every page. Rust has the same in src-tauri/src/search_text.rs (`file_lines`) and
// page_facts.rs (`each_line`); test/contract/search-text.json holds both. Pure functions.

const FENCE = /^---[ \t]*$/;

/** A file's lines, whatever ends them, and how many of them are the page's
 * settings (its frontmatter). */
export function fileLines(file: string): { lines: string[]; settings: number } {
  const lines = file.replace(/^\ufeff/, "").split(/\r\n|\r|\n/);
  const end = FENCE.test(lines[0]) ? lines.findIndex((line, i) => i > 0 && FENCE.test(line)) : -1;
  return { lines, settings: end > 0 ? end + 1 : 0 };
}

export interface BodyLine {
  line: number;
  /** How many `>` it starts with. */
  depth: number;
  /** The spaces after them, a tab as four. */
  indent: number;
  /** The rest of it. */
  rest: string;
  /** In a fenced code block, its fences included. */
  code: boolean;
}

const LIST = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** `rest` without the markers of the list items it starts. */
export function withoutMarkers(rest: string): string {
  for (let marker = LIST.exec(rest); marker; marker = LIST.exec(rest)) rest = rest.slice(marker[0].length);
  return rest;
}

function unquoted(line: string): Pick<BodyLine, "depth" | "indent" | "rest"> {
  let depth = 0;
  let indent = 0;
  let at = 0;
  for (; at < line.length; at++) {
    if (line[at] === " ") indent++;
    else if (line[at] === "\t") indent += 4;
    else if (line[at] === ">") [depth, indent] = [depth + 1, 0];
    else break;
  }
  return { depth, indent, rest: line.slice(at) };
}

/** A file's lines after its settings, up to `last`. */
export function* bodyLines(file: string, last = Infinity): Generator<BodyLine> {
  const { lines, settings } = fileLines(file);
  let fence: { mark: string; depth: number } | null = null;
  for (let line = settings; line < lines.length && line <= last; line++) {
    const read = unquoted(lines[line]);
    // A quote's end is the end of the code in it.
    if (fence && read.depth < fence.depth) fence = null;
    if (fence) {
      yield { line, ...read, code: true };
      const closes = /^(`+|~+)[ \t]*$/.exec(read.rest)?.[1];
      if (closes && closes[0] === fence.mark[0] && closes.length >= fence.mark.length) fence = null;
      continue;
    }
    const inside = withoutMarkers(read.rest);
    const opens = /^(`{3,}|~{3,})/.exec(inside)?.[1];
    if (opens && !(opens[0] === "`" && inside.slice(opens.length).includes("`"))) fence = { mark: opens, depth: read.depth };
    yield { line, ...read, code: fence !== null };
  }
}
