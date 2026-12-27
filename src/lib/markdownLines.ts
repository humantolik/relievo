// How each line of a page looks, by its Markdown: which kind of block it is in, what
// that stands in, and the text a reader sees of it, each stretch with its place in the
// line. For drawing a proposed change line by line in the page's own look
// (proposalPage.ts), where the file's lines have to stay recognizable: the editor's
// own tree has no lines.
//
// Nothing here is live. A picture is words, a link a place that is told, HTML is text.
// What isn't in any run of a line is a sign of the writing (`**`, `#`, `- `): the
// letters among those are told apart, so that nothing with words in it goes unseen.

import { decodeString } from "micromark-util-decode-string";
import { linesOf } from "./lineDiff";
import { eventPieces } from "./markdownEvents";
import { splitMarkdownFile } from "./markdownFile";

export type Mark = "strong" | "emphasis" | "strike" | "code" | "link" | "mark" | "note" | "html";

/** A stretch of a line, drawn as one. */
export interface Run {
  /** Its place in the line, in characters. */
  from: number;
  to: number;
  text: string;
  marks: readonly Mark[];
  /** Which cell of its table's row it is in, from 0. */
  cell?: number;
  /** Where the link before it leads, or a picture, by its words or name. */
  of?: "address" | "picture";
}

export type LineKind =
  | "blank"
  | "text"
  | "heading"
  /** A callout's first line, without its marker. */
  | "title"
  | "row"
  | "code"
  | "math"
  | "html"
  | "rule"
  | "definition"
  | "settings"
  /** A line of signs that is no part of what is read: a code fence, a table's
   * `| --- |`, the line under a heading. `runs`: a fence's language. */
  | "signs";

/** What a line stands in, from the outside in. */
export interface Inside {
  kind: "quote" | "callout" | "item";
  /** One and the same quote, callout or item has one, on all its lines. */
  id: number;
  /** Of a callout: `card`, and its colour, one of the palette's. */
  type?: string;
  colour?: string;
}

export interface LineLook {
  kind: LineKind;
  /** The first line of its block. */
  starts: boolean;
  inside: readonly Inside[];
  runs: readonly Run[];
  /** A heading's level; a table's columns. */
  level?: number;
  /** In a table's first row. */
  head?: true;
  /** The item it starts: `•`, `3.`, and the character in a task's box. */
  item?: { mark: string; task?: string };
  /** Signs with letters in them that aren't told by the look: a callout's marker that
   * isn't one of the app's. */
  odd?: readonly Run[];
}

const COLOURS = new Set(["blue", "green", "amber", "red", "purple", "gray"]);
const CALLOUT = /^\[!([^\]|]*)(?:\|([^\]]*))?\][+-]?[ \t]*/;
const KNOWN = /^\[!(?:card|toggle|block|columns|col|gallery)(?:\|(?:blue|green|amber|red|purple|gray))?\]/;
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico|heic)$/i;

/** Blocks that are shown as they are written. */
const RAW: Partial<Record<string, LineKind>> = { htmlFlow: "html", mathBlock: "math", definition: "definition" };
const CODE = new Set(["codeFenced", "codeIndented"]);
/** Tokens whose text isn't what is read there. */
const APART = new Set(["resource", "reference", "codeFencedFence", "gfmFootnoteDefinitionLabel", "definitionMarker", "taskListCheck", "gfmFootnoteCall", "literalAutolink", "autolink", "wikilink"]);
const MARKS: Partial<Record<string, Mark>> = { strong: "strong", emphasis: "emphasis", strikethrough: "strike", codeText: "code", link: "link" };

/** Every line of `text`, as `linesOf` cuts it. */
export function looksOf(text: string): LineLook[] {
  const lines = linesOf(text);
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length);
  const lineAt = (at: number) => {
    let [low, high] = [0, lines.length];
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (starts[mid] <= at) low = mid;
      else high = mid;
    }
    return low;
  };
  const said = (i: number) => lines[i].replace(/\r?\n$/, "").replace(/\r$/, "");
  const looks: LineLook[] = lines.map(() => ({ kind: "blank", starts: true, inside: [], runs: [] }));
  const whole = (i: number, from = 0): Run[] => (said(i).length > from ? [{ from, to: said(i).length, text: said(i).slice(from), marks: [] }] : []);

  const { bom, frontmatter, body } = splitMarkdownFile(text);
  const head = bom.length + frontmatter.length;
  for (let i = 0; i < lines.length && starts[i] < head; i++) looks[i] = { kind: "settings", starts: i === 0, inside: [], runs: whole(i) };

  let ids = 0;
  const stack: Inside[] = [];
  const now = () => stack.slice();
  for (const { at, events } of eventPieces(body)) {
    const base = head + at;
    const marks: Mark[] = [];
    /** What isn't read as text: in it, how deep; a picture. */
    let apart = 0;
    let picture: { start: number; alt: string; to: string; title: string } | null = null;
    let link: { to: string } | null = null;
    let [cell, columns] = [0, 0];
    let inHead = false;
    let raw = false;
    const place = (start: number, end: number) => {
      const i = lineAt(start);
      return { i, from: start - starts[i], to: Math.min(end - starts[i], said(i).length) };
    };
    const add = (start: number, end: number, shown: string, more: Partial<Run> = {}) => {
      const { i, from, to } = place(start, end);
      if (to <= from) return;
      const look = looks[i];
      (look.runs as Run[]).push({ from, to, text: shown, marks: [...new Set(marks)], ...(look.kind === "row" ? { cell: Math.max(0, cell - 1) } : {}), ...more });
    };
    const block = (kind: LineKind, start: number, end: number, more: Partial<LineLook> = {}) => {
      const [first, last] = [lineAt(start), lineAt(Math.max(start, end - 1))];
      for (let i = first; i <= last; i++) {
        const { item } = looks[i];
        looks[i] = { kind, starts: i === first, inside: now(), runs: [], ...(item && i === first ? { item } : {}), ...more };
      }
      return [first, last];
    };
    for (const [phase, token] of events) {
      const [start, end] = [base + token.start.offset, base + token.end.offset];
      const { type } = token;
      const source = () => text.slice(start, end);
      if (phase === "enter") {
        if (type === "blockQuote") {
          const first = said(lineAt(start)).slice(start - starts[lineAt(start)]).replace(/^>[ \t]?/, "");
          const callout = CALLOUT.exec(first);
          const colour = callout?.[2]?.trim();
          stack.push(callout ? { kind: "callout", id: ++ids, type: callout[1].toLowerCase(), ...(colour && COLOURS.has(colour) ? { colour } : {}) } : { kind: "quote", id: ++ids });
        } else if (type === "listOrdered" || type === "listUnordered") stack.push({ kind: "item", id: ++ids });
        else if (type === "listItemPrefix") {
          stack[stack.length - 1] = { kind: "item", id: ++ids };
          const mark = /\d+[.)]/.exec(source())?.[0] ?? "•";
          const [i] = block("text", start, start + 1);
          looks[i].item = { mark };
        } else if (type === "gfmFootnoteDefinition") {
          stack.push({ kind: "item", id: ++ids });
          const [i] = block("text", start, start + 1);
          looks[i].item = { mark: /^\[\^([^\]]*)\]/.exec(source())?.[1] ?? "" };
        } else if (type === "paragraph") block("text", start, end);
        else if (type === "atxHeading") block("heading", start, end, { level: /^#*/.exec(source())![0].length });
        else if (type === "setextHeading") block("heading", start, end, { level: /\n[ \t>]*-+[ \t]*$/.test(source()) ? 2 : 1 });
        else if (type === "setextHeadingLine" || type === "tableDelimiterRow") {
          block("signs", start, end);
          apart++;
        } else if (type === "thematicBreak") block("rule", start, end);
        else if (CODE.has(type)) block("code", start, end);
        else if (type === "codeFencedFence") block("signs", start, end);
        else if (type === "codeFencedFenceInfo" || type === "codeFencedFenceMeta") add(start, end, source());
        else if (type === "codeFlowValue") add(start, end, source());
        else if (type === "tableHead") inHead = true;
        else if (type === "table") columns = 0;
        else if (type === "tableRow") {
          cell = 0;
          block("row", start, end, inHead ? { head: true } : {});
        } else if (type === "tableHeader" || type === "tableData") cell++;
        if (RAW[type]) {
          const [first, last] = block(RAW[type]!, start, end);
          for (let i = first; i <= last; i++) (looks[i].runs as Run[]).push(...whole(i, i === first ? start - starts[i] : 0));
          raw = true;
        }
        if (raw) continue;
        if (MARKS[type] && !picture) marks.push(MARKS[type]!);
        if (type === "image" && !picture) picture = { start, alt: "", to: "", title: "" };
        else if (type === "link" && !picture) link = { to: "" };
        else if (type === "labelText" && picture && !picture.alt) picture.alt = decodeString(source()).replace(/\s+/g, " ");
        else if ((type === "resourceDestinationString" || type === "referenceString") && (picture ?? link)) (picture ?? link)!.to = type === "referenceString" ? source() : decodeString(source());
        else if (type === "resourceTitleString" && picture) picture.title = decodeString(source()).replace(/\s+/g, " ");
        else if (picture || apart > 0) {
          // (Nothing of it is read as text.)
        } else if (type === "data" || type === "codeTextData" || type === "characterEscapeValue") add(start, end, source());
        else if (type === "characterReference") add(start, end, decodeString(source()));
        else if (type === "htmlTextData") add(start, end, source(), { marks: ["html"] });
        else if (type === "literalAutolink") add(start, end, source(), { marks: [...marks, "link"] });
        else if (type === "autolink") add(start, end, source().slice(1, -1), { marks: [...marks, "link"] });
        else if (type === "gfmFootnoteCall") add(start, end, source().slice(2, -1), { marks: ["note"] });
        else if (type === "wikilink") {
          const [, embed, target, alias] = /^(!?)\[\[([^|]*)(?:\|([\s\S]*))?\]\]$/.exec(source()) ?? ["", "", source(), undefined];
          const isPicture = embed !== "" && PICTURE.test(target.split("#")[0].trim());
          const cut = alias === undefined ? end : end - alias.length - 3;
          if (isPicture) add(start, end, alias ? `${target}, ${alias}` : target, { of: "picture" });
          else if (alias === undefined) add(start, end, target, { marks: [...marks, "link"] });
          else {
            add(cut, end, alias, { marks: [...marks, "link"] });
            add(start, cut, target, { of: "address", marks: [] });
          }
        }
        if (APART.has(type)) apart++;
        continue;
      }
      // --- exit
      if (type === "blockQuote" || type === "listOrdered" || type === "listUnordered" || type === "gfmFootnoteDefinition") stack.pop();
      else if (type === "tableHead") inHead = false;
      else if (type === "tableRow") columns = Math.max(columns, cell);
      else if (type === "table") for (let i = lineAt(start); i <= lineAt(end - 1); i++) if (looks[i].kind === "row") looks[i].level = columns;
      if (type === "setextHeadingLine" || type === "tableDelimiterRow") apart--;
      if (RAW[type]) raw = false;
      if (raw) continue;
      if (MARKS[type] && !picture) marks.pop();
      if (type === "image" && picture && picture.start === start) {
        const { alt, to, title } = picture;
        picture = null;
        // (With its title, a credit say, which nothing else tells.)
        add(start, end, `${[alt, to].filter(Boolean).join(", ")}${title ? ` "${title}"` : ""}`, { of: "picture" });
      } else if (type === "resource" && link && !picture) {
        // (With its title, which nothing else tells.)
        add(start, end, source().slice(1, -1).trim(), { of: "address", marks: [] });
      } else if (type === "reference" && link && !picture) add(start, end, source(), { of: "address", marks: [] });
      else if (type === "link") link = null;
      if (APART.has(type)) apart--;
    }
  }

  looks.forEach((look, i) => finish(look, said(i)));
  return looks;
}

/** What the Markdown reader doesn't know of: a callout's marker, a task's box with any
 * character in it, `==marked==` text. */
function finish(look: LineLook, line: string) {
  const runs = [...look.runs].sort((a, b) => a.from - b.from);
  const callout = look.inside.at(-1);
  const first = runs[0]?.from ?? line.length;
  if (callout?.kind === "callout" && look.kind === "text" && look.starts) {
    const at = line.lastIndexOf("[!", first + 1);
    const marker = at < 0 ? null : CALLOUT.exec(line.slice(at));
    if (marker) {
      look.kind = "title";
      const to = at + marker[0].length;
      if (!KNOWN.test(marker[0])) look.odd = [{ from: at, to, text: marker[0].trim(), marks: [] }];
      look.runs = cutBefore(runs, to);
      return;
    }
  }
  if (look.item && look.kind === "text") {
    const box = /^(\ufeff?(?:[ \t>]|[-*+] |\d+[.)] )*)\[(.)\](?=[ \t]|$)[ \t]*/u.exec(line);
    if (box && box[1].length <= first) {
      look.item.task = box[2];
      look.runs = cutBefore(runs, box[0].length);
      return;
    }
  }
  look.runs = look.kind === "text" || look.kind === "row" || look.kind === "heading" ? runs.flatMap(marked) : runs;
}

const cutBefore = (runs: readonly Run[], at: number): Run[] =>
  runs.filter((run) => run.to > at).map((run) => (run.from < at && run.text.length === run.to - run.from ? { ...run, from: at, text: run.text.slice(at - run.from) } : run)).flatMap(marked);

/** `==so==` is marked. */
function marked(run: Run): Run[] {
  if (run.of || run.marks.includes("code") || run.text.length !== run.to - run.from || !run.text.includes("==")) return [run];
  const out: Run[] = [];
  let from = 0;
  const add = (a: number, b: number, more: Mark[] = []) => b > a && out.push({ ...run, from: run.from + a, to: run.from + b, text: run.text.slice(a, b), marks: [...run.marks, ...more] });
  for (const { index, 0: whole } of run.text.matchAll(/==(?=\S)[^=]*[^=\s]==/g)) {
    add(from, index);
    add(index + 2, index + whole.length - 2, ["mark"]);
    from = index + whole.length;
  }
  add(from, run.text.length);
  return out;
}
