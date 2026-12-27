// Finding Obsidian syntax in a file's inline content by where it is in the
// SOURCE.
//
// remark's tree has lost how text was written: `\[\[x]]` and `[[x]]` give
// the same text node, and so do `&#37;` and `%`. Syntax remark doesn't know
// (wikilinks, `^[…]` footnotes, escapes that must stay as written) is
// therefore found here by matching every text node against the file's bytes:
// only a bare (unescaped) character can start or end syntax, and nothing in
// code, HTML, a link URL, an autolink or an earlier replacement can.
//
// - inlineRun lists the inline content of one paragraph, heading or table
//   cell as units, one per character (see InlineUnit), plus a string with one
//   character per unit for regexes. Nodes GFM adds without a source position
//   (a URL it finds in text, `a.www.x.y`) are placed first (placeUnpositioned).
// - replaceUnits puts a node in place of a range of units, splitting text
//   nodes at its edges.
// - remarkInlineSyntax builds a remark plugin from a `find` and a `replace`.
//
// A replacement must start and end in the same parent: `*a [[b* c]]` (a
// match that crosses the edge of emphasis or a link) is left as it is, and
// so is a match over several lines of a quote or list item that can't be
// written back without their prefixes (see rawOf).

import type { RemarkStep } from "./types";

export type MdPoint = { line: number; column: number; offset?: number };

export type MdNode = {
  type: string;
  children?: MdNode[];
  value?: string;
  position?: { start: MdPoint; end: MdPoint };
  [key: string]: unknown;
};

/** One character of inline content, matched against the source. */
export interface InlineUnit {
  /**
   * - `bare`: a character of a text node as written; only these start or end
   *   syntax. A hard line break is a bare `\n` too.
   * - `escaped`: a backslash escape (`\#`) or a character reference
   *   (`&#37;`, `&nbsp;`) in a text node.
   * - `opaque`: anything else, as one unit: code, HTML, an image, an
   *   autolink (`<…>` or a bare URL), a node an earlier syntax put in, or the
   *   markup of emphasis and links (`*`, `](url)`).
   */
  kind: "bare" | "escaped" | "opaque";
  /** What it stands for: the character(s), or for an opaque unit its source. */
  ch: string;
  /** How the source writes it. */
  raw: string;
  /** Where `raw` starts in the source. */
  offset: number;
}

export interface InlineRun {
  /** The whole text the tree was parsed from. */
  source: string;
  /** The paragraph, heading or table cell. */
  block: MdNode;
  /** Its ancestors, the root first. */
  ancestors: MdNode[];
  /** Its inline content in order. Container prefixes (`> `, list indents) between lines aren't units. */
  units: InlineUnit[];
  /** One character per unit: a bare unit's character, U+FFFC for any other unit. */
  text: string;
}

/** Units [start, end) of a run. */
export interface UnitRange {
  start: number;
  end: number;
}

export interface InlineMatch extends UnitRange {
  run: InlineRun;
  /** What to write back: the matched source, without the quote or list prefixes of later lines (see rawOf). */
  raw: string;
}

export interface InlineSyntax {
  /** Finds the syntax in one block. Ranges must be in order and must not overlap. */
  find: (run: InlineRun) => Iterable<UnitRange>;
  /** The node that takes a match's place, or null to leave the match as it is. */
  replace: (match: InlineMatch) => MdNode | null;
}

/** What a character reference (`&…;`) stands for, or null when it isn't one. */
export type DecodeReference = (reference: string) => string | null;

const INLINE_BLOCKS = new Set(["paragraph", "heading", "tableCell"]);
// Blocks inside these get a prefix on every line, which the serializer adds
// again; an opaque unit that spans lines there holds such a prefix.
const PREFIXED_CONTAINERS = new Set(["blockquote", "listItem", "footnoteDefinition"]);
// A later line that starts like this could start a block (heading, quote,
// list, rule, fence, HTML, table) once its indentation is gone.
const BLOCK_START = /\n[ \t]*[#>*+\-=_`~<|0-9]/;
const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const CHARACTER_REFERENCE = /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});/y;

const startOf = (node: MdNode) => node.position?.start.offset;
const endOf = (node: MdNode) => node.position?.end.offset;

/** Calls `visit` for every paragraph, heading and table cell, with its ancestors. */
export function forEachInlineBlock(tree: MdNode, visit: (block: MdNode, ancestors: MdNode[]) => void) {
  const walk = (node: MdNode, ancestors: MdNode[]) => {
    if (INLINE_BLOCKS.has(node.type)) return visit(node, ancestors);
    const inner = [...ancestors, node];
    // A copy: `visit` may replace children.
    for (const child of [...(node.children ?? [])]) walk(child, inner);
  };
  walk(tree, []);
}

/** The escape or character reference at `i`, if the source has one there. */
function escapeAt(source: string, i: number, decode: DecodeReference): Omit<InlineUnit, "offset"> | null {
  if (source[i] === "\\" && ASCII_PUNCTUATION.test(source[i + 1] ?? "")) {
    return { kind: "escaped", ch: source[i + 1], raw: source.slice(i, i + 2) };
  }
  if (source[i] === "&") {
    CHARACTER_REFERENCE.lastIndex = i;
    const raw = CHARACTER_REFERENCE.exec(source)?.[0];
    const ch = raw ? decode(raw) : null;
    if (raw && ch) return { kind: "escaped", ch, raw };
  }
  return null;
}

/**
 * A text node's characters matched with its source, or null if they can't
 * be. Source characters that aren't in the value (container prefixes,
 * indentation remark dropped) are skipped.
 */
function textUnits(source: string, node: MdNode, decode: DecodeReference): InlineUnit[] | null {
  const value = node.value ?? "";
  const from = startOf(node);
  const to = endOf(node);
  if (from === undefined || to === undefined) return null;
  const units: InlineUnit[] = [];
  // Written exactly as it reads: every character is bare.
  if (source.slice(from, to) === value) {
    for (let j = 0; j < value.length; j++) units.push({ kind: "bare", ch: value[j], raw: value[j], offset: from + j });
    return units;
  }
  let i = from;
  for (let j = 0; j < value.length; ) {
    if (i >= to) return null;
    const escape = escapeAt(source, i, decode);
    if (escape && value.startsWith(escape.ch, j)) {
      units.push({ ...escape, offset: i });
      i += escape.raw.length;
      j += escape.ch.length;
    } else if (source[i] === value[j] || (source[i] === "\0" && value[j] === "\uFFFD")) {
      // (CommonMark reads U+0000 as U+FFFD.)
      units.push({ kind: "bare", ch: value[j], raw: source[i], offset: i });
      i++;
      j++;
    } else {
      i++;
    }
  }
  return units;
}

/**
 * Where text `value` ends when written from `from` on, before `to`, or -1:
 * its characters, escapes and references in order, and nothing else but
 * the spaces and container prefixes remark drops around a line ending.
 */
function textEnd(source: string, value: string, from: number, to: number, decode: DecodeReference): number {
  let i = from;
  for (let j = 0; j < value.length; ) {
    if (i >= to) return -1;
    const escape = escapeAt(source, i, decode);
    if (escape && value.startsWith(escape.ch, j)) {
      i += escape.raw.length;
      j += escape.ch.length;
    } else if (source[i] === value[j] || (source[i] === "\0" && value[j] === "�")) {
      i++;
      j++;
    } else if ((value[j - 1] === "\n" && /[ \t>]/.test(source[i])) || (value[j] === "\n" && /[ \t]/.test(source[i]))) {
      i++;
    } else {
      return -1;
    }
  }
  // What starts the next line (`> `) isn't part of what comes next either.
  while (value.endsWith("\n") && i < to && /[ \t>]/.test(source[i])) i++;
  return i;
}

/**
 * Where the nodes of a run are written from `from` on, before `to`: text by
 * its characters, a link (one made from a URL in text) by its text, which is
 * its source. Both may have escapes and references there: GFM finds a URL in
 * the text they stand for, so `https\://x.y` (how a typed URL is saved) and
 * `www.x.y/&amp;z` are links too. Null when they don't match the source there.
 */
function placeRun(source: string, run: MdNode[], from: number, to: number, decode: DecodeReference) {
  const placed: [MdNode, number, number][] = [];
  let at = from;
  for (const node of run) {
    const start = at;
    if (node.type === "text") {
      at = textEnd(source, node.value ?? "", at, to, decode);
      if (at < 0) return null;
      placed.push([node, start, at]);
    } else if (node.type === "link" && node.children?.length && node.children.every((c) => c.type === "text" && !c.position)) {
      for (const child of node.children) {
        const childStart = at;
        at = textEnd(source, child.value ?? "", at, to, decode);
        if (at < 0 || at === childStart) return null;
        placed.push([child, childStart, at]);
      }
      placed.push([node, start, at]);
    } else {
      return null;
    }
  }
  return { placed, end: at };
}

/**
 * Gives source positions to the nodes GFM's autolink transform makes after
 * the parse, without any: a URL it finds in text that the parser didn't
 * link (`a.www.x.y`, `-www.x.y`) becomes a link between two text nodes, none
 * of them placed. Each run of such siblings is matched with the source
 * between its placed neighbors, from the first place it matches (after the
 * parent's markup, `#`, `*` or `|`, when it comes first) to where the next
 * sibling starts, or anywhere before the parent's end. Where that fails, the
 * nodes stay without a position (and inlineRun gives up).
 */
export function placeUnpositioned(source: string, parent: MdNode, decode: DecodeReference) {
  const kids = parent.children ?? [];
  const parentStart = startOf(parent);
  const parentEnd = endOf(parent);
  if (parentStart === undefined || parentEnd === undefined) return;
  for (let i = 0; i < kids.length; ) {
    if (startOf(kids[i]) !== undefined && endOf(kids[i]) !== undefined) {
      placeUnpositioned(source, kids[i++], decode);
      continue;
    }
    let j = i;
    while (j < kids.length && (startOf(kids[j]) === undefined || endOf(kids[j]) === undefined)) j++;
    const from = i > 0 ? endOf(kids[i - 1])! : parentStart;
    const to = j < kids.length ? startOf(kids[j])! : parentEnd;
    for (let at = from; at < to; at++) {
      const found = placeRun(source, kids.slice(i, j), at, to, decode);
      if (!found || (j < kids.length && !/^[ \t>]*$/.test(source.slice(found.end, to)))) continue;
      for (const [node, start, end] of found.placed) node.position = positionOf(source, start, end);
      break;
    }
    i = j;
  }
}

/**
 * The inline content of a paragraph, heading or table cell as units, or
 * null when it can't be matched with the source (a node without a position
 * that placeUnpositioned can't place, text that doesn't match its bytes);
 * such a block is best left alone.
 */
export function inlineRun(
  source: string,
  block: MdNode,
  ancestors: MdNode[],
  decode: DecodeReference,
): InlineRun | null {
  placeUnpositioned(source, block, decode);
  const units: InlineUnit[] = [];
  const opaque = (from: number, to: number) => {
    if (to > from) units.push({ kind: "opaque", ch: source.slice(from, to), raw: source.slice(from, to), offset: from });
  };
  const visit = (node: MdNode): boolean => {
    const from = startOf(node);
    const to = endOf(node);
    if (from === undefined || to === undefined) return false;
    if (node.type === "text") {
      const text = textUnits(source, node, decode);
      if (text) units.push(...text);
      return text !== null;
    }
    if (node.type === "break") {
      units.push({ kind: "bare", ch: "\n", raw: source.slice(from, to), offset: from });
    } else if (!node.children?.length || (node.type === "link" && source[from] !== "[")) {
      // (An autolink, `<…>` or a bare URL, is its URL: nothing in it is syntax.)
      opaque(from, to);
    } else {
      // Markup before the first child and after the last (`*`, `[`,
      // `](url)`); between children there is only a line's prefix.
      opaque(from, startOf(node.children[0]) ?? from);
      if (!node.children.every(visit)) return false;
      opaque(endOf(node.children[node.children.length - 1]) ?? to, to);
    }
    return true;
  };
  if (!(block.children ?? []).every(visit)) return null;
  const text = units.map((u) => (u.kind === "bare" ? u.ch : "\uFFFC")).join("");
  return { source, block, ancestors, units, text };
}

const lineStarts = { source: "", starts: [0] };

/** A unist point for an offset in `source`. */
function pointAt(source: string, offset: number): MdPoint {
  if (lineStarts.source !== source) {
    const starts = [0];
    for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) starts.push(i + 1);
    Object.assign(lineStarts, { source, starts });
  }
  const { starts } = lineStarts;
  let line = 0;
  for (let step = 1 << 30; step > 0; step >>= 1) {
    if (line + step < starts.length && starts[line + step] <= offset) line += step;
  }
  return { line: line + 1, column: offset - starts[line] + 1, offset };
}

const positionOf = (source: string, from: number, to: number) => ({
  start: pointAt(source, from),
  end: pointAt(source, to),
});

/** The part of a text node from source offset `from` to `to`, as a text node. */
function sliceText(run: InlineRun, from: number, to: number): MdNode {
  const value = run.units
    .filter((u) => u.kind !== "opaque" && u.offset >= from && u.offset < to)
    .map((u) => u.ch)
    .join("");
  return { type: "text", value, position: positionOf(run.source, from, to) };
}

function splice(run: InlineRun, parent: MdNode, from: number, to: number, node: MdNode): boolean {
  const kids = parent.children ?? [];
  const i = kids.findIndex((c) => startOf(c)! <= from && from < endOf(c)!);
  const j = kids.findIndex((c) => startOf(c)! < to && to <= endOf(c)!);
  if (i < 0 || j < i) return false;
  const [first, last] = [kids[i], kids[j]];
  const inner = first.children;
  if (i === j && inner?.length && from >= startOf(inner[0])! && to <= endOf(inner[inner.length - 1])!) {
    return splice(run, first, from, to, node);
  }
  // Only a text node can be cut; a match that starts or ends inside other
  // markup crosses its edge.
  if ((from > startOf(first)! && first.type !== "text") || (to < endOf(last)! && last.type !== "text")) return false;
  // A text node can start on a later line's indentation, which holds no
  // units: an empty slice is left out (ProseMirror refuses empty text).
  const nonEmpty = (text: MdNode) => (text.value ? [text] : []);
  const before = from > startOf(first)! ? nonEmpty(sliceText(run, startOf(first)!, from)) : [];
  const after = to < endOf(last)! ? nonEmpty(sliceText(run, to, endOf(last)!)) : [];
  kids.splice(i, j - i + 1, ...before, node, ...after);
  return true;
}

/**
 * The source of units [start, end) as it is to be written back, or null
 * when it can't be. At the top level that is the source itself. Inside a
 * quote or list the later lines lose their prefix, which the serializer
 * adds again; that can't be done when an opaque unit (code, HTML) spans
 * lines, and isn't safe when a later line, without its indentation, would
 * start a block.
 */
export function rawOf(run: InlineRun, start: number, end: number): string | null {
  const units = run.units.slice(start, end);
  if (!units.length) return null;
  const last = units[units.length - 1];
  if (!run.ancestors.some((a) => PREFIXED_CONTAINERS.has(a.type))) {
    return run.source.slice(units[0].offset, last.offset + last.raw.length);
  }
  if (units.some((u) => u.kind === "opaque" && u.raw.includes("\n"))) return null;
  const raw = units.map((u) => u.raw).join("");
  return BLOCK_START.test(raw) ? null : raw;
}

/**
 * Puts `node` in place of units [start, end) of a run, splitting text nodes
 * at the edges; the node gets the source position of the units. False when
 * it can't: the range crosses the edge of emphasis or a link, or its source
 * can't be written back (see rawOf). Then nothing changed. The run's units
 * stay valid for ranges before `start`, so several matches are replaced
 * from the last one back.
 */
export function replaceUnits(run: InlineRun, start: number, end: number, node: MdNode): boolean {
  if (rawOf(run, start, end) === null) return false;
  const from = run.units[start].offset;
  const last = run.units[end - 1];
  const to = last.offset + last.raw.length;
  node.position = positionOf(run.source, from, to);
  return splice(run, run.block, from, to, node);
}

type Parser = { parse: (text: string) => unknown };

/** Reads character references with the processor's own parser (cached). */
export function referenceDecoder(processor: Parser): DecodeReference {
  const cache = new Map<string, string | null>();
  return (reference) => {
    let value = cache.get(reference);
    if (value === undefined) {
      // Letters around it, so a reference to whitespace isn't trimmed away.
      const probe = `a${reference}b`;
      const text = (processor.parse(probe) as MdNode).children?.[0]?.children?.[0]?.value;
      const decoded = text !== undefined && text !== probe && text.startsWith("a") && text.endsWith("b");
      value = decoded ? text.slice(1, -1) || null : null;
      cache.set(reference, value);
    }
    return value;
  };
}

/**
 * A remark plugin that replaces `syntax` in every paragraph, heading and
 * table cell. It needs the source, so it only works where the tree is
 * parsed from a string (Milkdown's parser, `processor.runSync(tree, text)`).
 */
export function remarkInlineSyntax(syntax: InlineSyntax): RemarkStep {
  return function (this: Parser) {
    const decode = referenceDecoder(this);
    return (tree: MdNode, file: { value?: unknown }) => {
      if (typeof file.value !== "string") return;
      const source = file.value;
      forEachInlineBlock(tree, (block, ancestors) => {
        const run = inlineRun(source, block, ancestors, decode);
        if (!run) return;
        const ranges: UnitRange[] = [];
        for (const range of syntax.find(run)) {
          const after = ranges.length ? ranges[ranges.length - 1].end : 0;
          if (range.start >= after && range.end > range.start && range.end <= run.units.length) ranges.push(range);
        }
        for (const { start, end } of ranges.reverse()) {
          const raw = rawOf(run, start, end);
          const node = raw === null ? null : syntax.replace({ start, end, run, raw });
          if (node) replaceUnits(run, start, end, node);
        }
      });
    };
  };
}
