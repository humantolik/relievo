// Obsidian math, `$…$`, `$$…$$` and `$$` blocks, kept exactly as written
// (gap 28). There is no renderer yet: math is shown as its source, in
// monospace. Crepe's LaTeX feature stays off (it reads `$5 … $10` as math).
//
// Inline math follows Obsidian's (Pandoc's) rules: the opening `$` is
// followed by a non-space, the closing one follows a non-space and isn't
// followed by a digit, so `$5 and $10` stays text; `$$…$$` closes at the
// next `$$`. Only bare `$` count (`\$` is a dollar inside or outside math),
// and math can't cross a blank line. Each one becomes a verbatim node of
// kind `math`, so `\{`, `\\`, `_` and `*` inside are written back as they
// were. Typing the closing `$` makes the same node. Text that would read as
// math once saved (`$x$` after Backspace undid the typed math, or pasted as
// HTML) is saved with that math's opening `$` escaped (see "Dollars left in
// text").
//
// A math block is a line `$$` (at the start of a block, indented by up to
// three spaces; it doesn't break a paragraph), the lines after it, up to a
// line that ends in a bare `$$`, a blank line or the end of the quote or
// list item it is in. Its lines are never read as Markdown, so `- x`, `> y`
// and `# z` inside stay math. A lazy line (without the quote's `>` or the
// item's indent) is in the block where it would continue a paragraph, as
// Obsidian reads it (see nextLine); it is written back with the prefix. In
// the remark tree it is `{ type: "mathBlock", value }`, in the editor a
// code-like block `math_block` holding all its lines, `$$` and the first
// line's indent included, and it is written back as its lines. Any other
// `$$` on a line of its own (`$$x`, or right after text) is inline math in a
// paragraph. A block that starts a list item stays there as inline math too
// (the editor's list items start with a paragraph).
//
// A block with the next block right below its closing line (`$$` over
// `text`) stays that way: the block remembers it (`tight`, like a callout
// marker), and a join rule writes no blank line there while its last line
// still closes it.

import { remarkStringifyOptionsCtx, SerializerReady, serializerCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { Fragment, Mark, type NodeType, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { newlineInCode } from "@milkdown/kit/prose/commands";
import { $inputRule, $nodeSchema, $useKeymap } from "@milkdown/kit/utils";
import { remarkInlineSyntax, type InlineRun, type InlineUnit, type MdNode, type UnitRange } from "./inline";
import {
  addExtension,
  codes,
  markdownLineEnding,
  markdownSpace,
  type Code,
  type Construct,
  type Effects,
  type State,
  type Token,
  type TokenizeContext,
} from "./micromark";
import type { Join, RemarkProcessor, Syntax } from "./types";
import { verbatim, verbatimSchema } from "./verbatim";

// --- Inline math --------------------------------------------------------------

/** Each `$…$` and `$$…$$` in a run, by Obsidian's rules (see the top of the file). */
export function findMath({ units }: Pick<InlineRun, "units">): UnitRange[] {
  const found: UnitRange[] = [];
  const is = (k: number, ch: string) => units[k]?.kind === "bare" && units[k].ch === ch;
  const space = (k: number) => k < 0 || (units[k]?.kind === "bare" && /^\s+$/.test(units[k].ch));
  const blankLine = (k: number) => is(k, "\n") && (is(k + 1, "\n") || (is(k + 1, "\r") && is(k + 2, "\n")));
  /** The first k ≥ from where `closes` holds, not across a blank line. */
  const find = (from: number, closes: (k: number) => boolean) => {
    for (let k = from; k < units.length && !blankLine(k); k++) if (closes(k)) return k;
    return -1;
  };
  for (let k = 0; k < units.length; ) {
    if (is(k, "$") && is(k + 1, "$")) {
      const close = find(k + 2, (c) => is(c, "$") && is(c + 1, "$"));
      if (close >= 0) found.push({ start: k, end: close + 2 });
      k = close >= 0 ? close + 2 : k + 2;
    } else if (is(k, "$")) {
      const closes = (c: number) => c > k + 1 && is(c, "$") && !space(c - 1) && !/^[0-9]$/.test(units[c + 1]?.ch ?? "");
      const close = k + 1 < units.length && !space(k + 1) ? find(k + 1, closes) : -1;
      if (close >= 0) found.push({ start: k, end: close + 1 });
      k = close >= 0 ? close + 1 : k + 1;
    } else {
      k++;
    }
  }
  return found;
}

export const remarkInlineMath = remarkInlineSyntax({
  find: findMath,
  replace: ({ raw }) => verbatim("math", raw),
});

/**
 * Typing a `$` that closes inline math (by the same rules, over the text
 * before it in the block) makes the math one verbatim node. Only text and
 * kept pieces with the same marks; anything else stays as typed.
 */
export const typedMath = $inputRule(
  (ctx) =>
    new InputRule(
      /\$$/,
      (state, _match, _start, end) => {
        const type = verbatimSchema.type(ctx);
        const $end = state.doc.resolve(end);
        // The block's content before the caret, then the typed `$`: runs of
        // text, and atoms (a kept piece's source; null for anything else).
        const nodes: { node: ProseNode; pos: number }[] = [];
        const pieces: { pos: number; text?: string; source?: string | null }[] = [];
        const addText = (pos: number, text: string) => {
          const before = pieces.at(-1);
          if (before?.text !== undefined && before.pos + before.text.length === pos) before.text += text;
          else pieces.push({ pos, text });
        };
        $end.parent.nodesBetween(0, $end.parentOffset, (node, offset) => {
          const pos = $end.start() + offset;
          nodes.push({ node, pos });
          if (node.isText) addText(pos, node.text!.slice(0, end - pos));
          else pieces.push({ pos, source: node.type === type ? (node.attrs.source as string) : null });
          return false;
        });
        addText(end, "$");
        // As units: a backslash before punctuation escapes it, as in a file.
        const units: InlineUnit[] = [];
        for (const { pos, text, source } of pieces) {
          if (text === undefined) {
            units.push({ kind: "opaque", ch: source ?? "￼", raw: source ?? "", offset: source == null ? -1 : pos });
            continue;
          }
          for (let i = 0; i < text.length; i++) {
            const escaped = text[i] === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "");
            const raw = escaped ? text.slice(i, i + 2) : text[i];
            units.push({ kind: escaped ? "escaped" : "bare", ch: raw[raw.length - 1], raw, offset: pos + i });
            if (escaped) i++;
          }
        }
        const last = findMath({ units }).at(-1);
        if (!last || last.end !== units.length) return null;
        const inside = units.slice(last.start, -1);
        const start = units[last.start].offset;
        const marks = state.doc.nodeAt(start)?.marks ?? Mark.none;
        const plain =
          inside.every((u) => u.offset >= 0) &&
          nodes.every(({ node, pos }) => pos + node.nodeSize <= start || Mark.sameSet(node.marks, marks));
        if (!plain) return null;
        const source = units.slice(last.start).map((u) => u.raw).join("");
        return state.tr.replaceWith(start, end, type.create({ kind: "math", source }, undefined, marks));
      },
      { inCodeMark: false },
    ),
);

// --- Dollars left in text ------------------------------------------------------
//
// Text can hold what a reopen would read as math: `$x$` left as text when
// Backspace undid the typed math, pasted as HTML, typed around bold
// (`$a **b** c$`) or in front of math (`$a ` before `$x$`). On save, the
// `$` that would open it is written `\$` (a kept escape, as if typed so).
// The units of each block are what a reopen reads (inlineRun), and findMath
// runs over them as remarkInlineSyntax would: a span it couldn't make math
// (across the edge of emphasis or a link, or over lines of a quote or list
// it can't write back, see rawOf) is left alone, unless it takes the dollars
// of math the block has. Plain `$5 and $10` gets no backslash. A paragraph whose
// first line is `$$` alone would be a math block, and is escaped too.

/**
 * The units to escape, each a bare `$` with an `offset` ≥ 0, so that
 * findMath over `units` finds the block's own math (`math`) and nothing a
 * reopen would turn into other math: a span `replaceable` says it would, or
 * any span over the dollars of `math`. A span's opening `$` is escaped if it
 * can be, else its closing one; a `$` right before math that runs into it
 * (`$` and `$x$` read as `$$x$`) is escaped too.
 */
export function dollarsToEscape(
  units: InlineUnit[],
  math: UnitRange[],
  replaceable: (span: UnitRange) => boolean,
): number[] {
  const current = [...units];
  const escaped: number[] = [];
  const is = (k: number, ch: string) => current[k]?.kind === "bare" && current[k].ch === ch;
  const escapable = (k: number) => is(k, "$") && current[k].offset >= 0;
  const same = (a: UnitRange, b: UnitRange) => a.start === b.start && a.end === b.end;
  const pick = (span: UnitRange) => {
    if (math.some((m) => same(m, span))) return -1;
    const overlaps = math.some((m) => m.start < span.end && span.start < m.end);
    if (!overlaps && !replaceable(span)) return -1;
    const close = is(span.start + 1, "$") ? span.end - 2 : span.end - 1;
    return escapable(span.start) ? span.start : escapable(close) ? close : -1;
  };
  for (;;) {
    const spans = findMath({ units: current });
    const missing = math.filter((m) => !spans.some((span) => same(m, span)));
    const k = [...spans.map(pick), ...missing.map((m) => (escapable(m.start - 1) ? m.start - 1 : -1))].find((i) => i >= 0);
    if (k === undefined) return escaped.sort((a, b) => a - b);
    current[k] = { ...current[k], kind: "escaped" };
    escaped.push(k);
  }
}

// Containers whose lines get a prefix (inline.ts, rawOf), and what can't
// start a later line of a match there.
const PREFIXED = new Set(["blockquote", "list_item", "footnote_definition"]);
const LINE_START = /^[#>*+\-=_`~<|0-9]$/;
// Kept pieces a reopen reads before math (index.ts, ORDER): opaque to it.
const READ_BEFORE_MATH = new Set(["task", "callout"]);
const ESCAPE_OR_REFERENCE = /\\[!-/:-@[-`{-~]|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});/y;

/** Whether `source` has a `$` that can close math (an escaped one too). */
export const closingDollar = (source: string) => /\S\$(?![0-9])/.test(source);

/**
 * Whether a reopen reads an atom before math, as one opaque piece: a task
 * box or a callout marker, or a wikilink the parser reads first, one with
 * no `$` inside that could close math and no bare `^` right before it
 * (wikilinks.ts, parsedFirstAgain). Other kept pieces read as their source.
 */
function readBeforeMath(node: ProseNode, previous: ProseNode | null, verbatim: NodeType): boolean {
  if (node.type === verbatim) return READ_BEFORE_MATH.has(node.attrs.kind as string);
  const afterCaret = previous?.isText === true && previous.text!.endsWith("^");
  return node.type.name === "wikilink" && !closingDollar(node.attrs.source as string) && !afterCaret;
}

/** A unit, and the index of the block's child it is in. */
type BlockUnit = InlineUnit & { child: number };

/**
 * For each child of a textblock, whether a reopen reads it as part of one
 * opaque piece: code, a bare URL, or a link written `<url>` (its text alone
 * is its URL: mdast-util-to-markdown's formatLinkAsAutolink).
 */
function opaquePieces(block: ProseNode): boolean[] {
  const opaque: boolean[] = [];
  const code = (node: ProseNode) => node.marks.some((m) => m.type.spec.code === true);
  for (let i = 0; i < block.childCount; ) {
    const first = block.child(i);
    const link = first.marks.find((m) => m.type.name === "link");
    let j = i + 1;
    while (link && j < block.childCount && link.isInSet(block.child(j).marks)) j++;
    const nodes = Array.from({ length: j - i }, (_, k) => block.child(i + k));
    const { href, title, literal } = (link?.attrs ?? {}) as { href?: string; title?: string; literal?: boolean };
    const text = nodes.map((node) => node.textContent).join("");
    const autolink =
      !!href &&
      !title &&
      nodes.every((node) => node.isText && Mark.sameSet(node.marks, first.marks)) &&
      (href === text || href === `mailto:${text}`) &&
      /^[a-z][a-z+.-]+:/i.test(href) &&
      !/[\0- <>\u007F]/.test(href);
    for (const node of nodes) opaque.push(literal === true || autolink || code(node));
    i = j;
  }
  return opaque;
}

/**
 * The `$` characters (document positions) of a textblock to escape. Its
 * units are what a reopen reads: text, a kept piece's source, opaque units
 * for pieces read before math (readBeforeMath), code, bare URLs, other
 * atoms and the markup where marks change.
 * `offset` is the document position of a text character, -1 otherwise.
 */
function strayDollars(block: ProseNode, start: number, prefixed: boolean, verbatim: NodeType): number[] {
  const units: BlockUnit[] = [];
  const math: UnitRange[] = [];
  const opaque = (raw: string, child: number) => units.push({ kind: "opaque", ch: "￼", raw, offset: -1, child });
  const pieces = opaquePieces(block);
  let marks: readonly Mark[] = Mark.none;
  block.forEach((node, offset, child) => {
    if (!Mark.sameSet(node.marks, marks)) opaque("", child);
    marks = node.marks;
    const source = node.attrs.source;
    if (pieces[child]) {
      opaque(node.textContent, child);
    } else if (node.isText) {
      const text = node.text!;
      for (let i = 0; i < text.length; i++) {
        units.push({ kind: "bare", ch: text[i], raw: text[i], offset: start + offset + i, child });
      }
    } else if (node.type.name === "hardbreak") {
      units.push({ kind: "bare", ch: "\n", raw: "\n", offset: -1, child });
    } else if (typeof source === "string" && !readBeforeMath(node, child ? block.child(child - 1) : null, verbatim)) {
      const from = units.length;
      for (let i = 0; i < source.length; ) {
        ESCAPE_OR_REFERENCE.lastIndex = i;
        const raw = ESCAPE_OR_REFERENCE.exec(source)?.[0] ?? source[i];
        units.push({ kind: raw.length > 1 ? "escaped" : "bare", ch: raw, raw, offset: -1, child });
        i += raw.length;
      }
      // (Math kept from an indented block starts with its indent.)
      const indent = source.length - source.trimStart().length;
      if (node.type === verbatim && node.attrs.kind === "math") math.push({ start: from + indent, end: units.length });
    } else {
      opaque(node.textContent || String(node.attrs.value ?? ""), child);
    }
  });
  if (marks.length) opaque("", block.childCount - 1);
  const isBare = (k: number, ch: string) => units[k]?.kind === "bare" && units[k].ch === ch;
  if (block.type.name === "paragraph" && isBare(0, "$") && isBare(1, "$") && units[0].offset >= 0) {
    let end = 2;
    while (isBare(end, " ") || isBare(end, "\t")) end++;
    if (end === units.length || isBare(end, "\n")) units[0] = { ...units[0], kind: "escaped" };
  }
  const opening = units[0]?.kind === "escaped" && units[0].ch === "$" && units[0].raw === "$" ? [units[0].offset] : [];

  /** As remarkInlineSyntax: in one parent (the same marks all along), and written back as one piece. */
  const replaceable = ({ start, end }: UnitRange) => {
    const [first, last] = [units[start].child, units[end - 1].child];
    const outer = block.child(first).marks;
    if (!Mark.sameSet(outer, block.child(last).marks)) return false;
    for (let c = first; c <= last; c++) if (outer.some((m) => !m.isInSet(block.child(c).marks))) return false;
    if (!prefixed) return true;
    for (let k = start; k < end; k++) {
      if (units[k].kind === "opaque" && units[k].raw.includes("\n")) return false;
      if (units[k].kind !== "bare" || units[k].ch !== "\n") continue;
      let n = k + 1;
      while (n < end && units[n].kind === "bare" && /^[ \t]$/.test(units[n].ch)) n++;
      if (n < end && (units[n].kind === "opaque" || LINE_START.test(units[n].ch))) return false;
    }
    return true;
  };
  return [...opening, ...dollarsToEscape(units, math, replaceable).map((k) => units[k].offset)];
}

/** `doc` with every `$` that would read as math written as a kept escape, `\$`. */
export function escapeStrayDollars(doc: ProseNode, verbatim: NodeType): ProseNode {
  const rebuild = (node: ProseNode, start: number, prefixed: boolean): ProseNode => {
    if (node.isTextblock) {
      if (node.type.spec.code) return node;
      let dollars = false;
      node.forEach((child) => (dollars ||= child.isText && child.text!.includes("$")));
      const at = dollars ? new Set(strayDollars(node, start, prefixed, verbatim)) : new Set<number>();
      if (!at.size) return node;
      const children: ProseNode[] = [];
      node.forEach((child, offset) => {
        const text = child.isText ? child.text! : "";
        let from = 0;
        for (let i = 0; i < text.length; i++) {
          if (!at.has(start + offset + i)) continue;
          if (i > from) children.push(child.cut(from, i));
          children.push(verbatim.create({ kind: "escape", source: "\\$" }, undefined, child.marks));
          from = i + 1;
        }
        if (!from) children.push(child);
        else if (from < text.length) children.push(child.cut(from));
      });
      return node.copy(Fragment.fromArray(children));
    }
    const inner = prefixed || PREFIXED.has(node.type.name);
    const children: ProseNode[] = [];
    let changed = false;
    node.forEach((child, offset) => {
      const next = child.isLeaf ? child : rebuild(child, start + offset + 1, inner);
      changed ||= next !== child;
      children.push(next);
    });
    return changed ? node.copy(Fragment.fromArray(children)) : node;
  };
  return rebuild(doc, 0, false);
}

/** Every serialization (saving, copying as Markdown) goes through escapeStrayDollars. */
const escapeStrayDollarsOnSave: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(SerializerReady);
  const stock = ctx.get(serializerCtx);
  const verbatim = verbatimSchema.type(ctx);
  ctx.set(serializerCtx, (doc) => stock(escapeStrayDollars(doc, verbatim)));
  return () => ctx.set(serializerCtx, stock);
};

// --- Math blocks ------------------------------------------------------------------

/**
 * The rest of a math block's line ends in a bare `$$` (then only spaces):
 * tracked one code at a time.
 */
function closingTracker() {
  let run = 0; // `$` at the end so far
  let spaceAfter = false; // spaces after them
  let backslashes = 0; // `\` right before the current code
  let escapedRun = false; // the run's first `$` is escaped
  return {
    next(code: Code) {
      if (code === codes.dollarSign) {
        if (run === 0 || spaceAfter) {
          run = 0;
          escapedRun = backslashes % 2 === 1;
        }
        run++;
        spaceAfter = false;
      } else if (markdownSpace(code)) {
        spaceAfter = run > 0;
        if (!spaceAfter) run = 0;
      } else {
        run = 0;
        spaceAfter = false;
      }
      backslashes = code === codes.backslash ? backslashes + 1 : 0;
    },
    get closes() {
      return run - (escapedRun ? 1 : 0) >= 2;
    },
  };
}

/**
 * A line ending, then a line of the same block that isn't blank. A lazy
 * line (without the prefix of the quote or list item the block is in)
 * belongs to it where it would continue a paragraph, as the rest of the
 * paragraph the math is in for Obsidian and for remark (the comparator):
 * unless it is indented four columns, nothing that could interrupt a
 * paragraph (a heading, a divider, a fence…) may start there.
 */
const nextLine: Construct = {
  partial: true,
  tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    const self = this;
    let lazy = false;
    let indent = 0;
    const content = (code: Code) => {
      if (code === null || markdownLineEnding(code)) return nok(code);
      return lazy && indent < 4 ? effects.interrupt(self.parser.constructs.flow, nok, ok)(code) : ok(code);
    };
    const space = (code: Code): State | undefined => {
      if (markdownSpace(code)) {
        // (A tab comes as one code per column.)
        effects.consume(code);
        indent++;
        return space;
      }
      effects.exit("linePrefix");
      return content(code);
    };
    return (code) => {
      if (!markdownLineEnding(code)) return nok(code);
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      return (code: Code) => {
        lazy = self.parser.lazy[self.now().line] === true;
        if (!markdownSpace(code)) return content(code);
        effects.enter("linePrefix");
        return space(code);
      };
    };
  },
};

function tokenizeMathBlock(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  let size = 0;
  let tracker = closingTracker();

  const done = (code: Code) => {
    effects.exit("mathBlock");
    return ok(code);
  };
  const lineEnd = (code: Code): State | undefined =>
    code === null ? done(code) : effects.check(nextLine, atNextLine, done)(code);
  const atNextLine = (code: Code) => {
    effects.enter("lineEnding");
    effects.consume(code);
    effects.exit("lineEnding");
    tracker = closingTracker();
    effects.enter("mathBlockLine");
    return line;
  };
  const line = (code: Code): State | undefined => {
    if (code === null || markdownLineEnding(code)) {
      effects.exit("mathBlockLine");
      return tracker.closes ? done(code) : lineEnd(code);
    }
    tracker.next(code);
    effects.consume(code);
    return line;
  };
  const afterOpening = (code: Code): State | undefined => {
    if (markdownSpace(code)) {
      effects.consume(code);
      return afterOpening;
    }
    if (code !== null && !markdownLineEnding(code)) return nok(code);
    effects.exit("mathBlockLine");
    return lineEnd(code);
  };
  const opening = (code: Code): State | undefined => {
    if (code === codes.dollarSign && size < 2) {
      effects.consume(code);
      size++;
      return opening;
    }
    return size < 2 ? nok(code) : afterOpening(code);
  };
  return (code) => {
    // Not in a paragraph. An indent (under four columns: more is code) is
    // kept as the start of the first line.
    if (self.interrupt) return nok(code);
    const last = self.events[self.events.length - 1];
    const block: MathBlockToken = effects.enter("mathBlock");
    if (last?.[1].type === "linePrefix") block.indent = self.sliceSerialize(last[1]);
    effects.enter("mathBlockLine");
    return opening(code);
  };
}

/** The block's token, with the indent of its first line. */
type MathBlockToken = Token & { indent?: string };
/** The block's node while it is read. */
type MathBlockNode = { value?: string; indent?: string };

// Concrete: the lines inside aren't checked for new lists or quotes. Also
// read by lib/linkRewrite.ts, so nothing in a math block counts as a link.
export const mathBlockConstruct: Construct = { name: "mathBlock", tokenize: tokenizeMathBlock, concrete: true };

/** A math block's text without the empty lines in it: in the file one would end the block. */
export const mathLines = (text: string) =>
  text
    .replace(/\n(?:[ \t]*\n)+/g, "\n")
    .replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "")
    // Further in than three spaces, the first `$$` would be code.
    .replace(/^[ \t]+(?=\$\$)/, (spaces) => (/^ {1,3}$/.test(spaces) ? spaces : ""));

/** Whether a math block's lines, written as they are, read back as one block that its last line closes. */
export function closedMathBlock(value: string): boolean {
  const lines = value.split("\n");
  if (lines.length < 2 || !/^ {0,3}\$\$[ \t]*$/.test(lines[0]) || lines.some((line) => /^[ \t]*$/.test(line))) return false;
  const closes = (line: string) => {
    const tracker = closingTracker();
    for (let i = 0; i < line.length; i++) tracker.next(line.charCodeAt(i));
    return tracker.closes;
  };
  return lines.slice(1).findIndex(closes) === lines.length - 2;
}

/** Marks the math blocks that have the next block on the line right below their last line. */
export function markTightMathBlocks(node: MdNode): void {
  node.children?.forEach((child, i) => {
    const next = node.children![i + 1];
    if (child.type === "mathBlock" && child.position && next?.position) {
      if (next.position.start.line === child.position.end.line + 1) child.tight = true;
    }
    markTightMathBlocks(child);
  });
}

/**
 * A list item must start with a paragraph in the editor (Milkdown puts an
 * empty one, saved as `<br />`, before any other first block), so a math
 * block that starts a list item stays there as inline math: a paragraph
 * holding one verbatim node with the block's lines. Its first line goes
 * right after the list marker, so it loses its indent (an item that starts
 * with a blank line: `-` over `   $$`).
 */
export function mathBlocksLeadingListItems(node: MdNode): void {
  const first = node.type === "listItem" ? node.children?.[0] : undefined;
  if (first?.type === "mathBlock") {
    const math = verbatim("math", (first.value ?? "").replace(/^[ \t]+/, ""));
    if (first.tight === true) math.tight = true;
    node.children![0] = { type: "paragraph", children: [math], position: first.position };
  }
  node.children?.forEach(mathBlocksLeadingListItems);
}

/** The math a block holds: a math block's, or that of the inline math standing for one at a list item's start. */
function blockMath(node: MdNode): MdNode | undefined {
  if (node.type === "mathBlock") return node;
  const [only, ...rest] = node.type === "paragraph" ? (node.children ?? []) : [];
  return only?.type === "verbatim" && only.kind === "math" && !rest.length ? only : undefined;
}

/** No blank line below a tight math block while its last line still closes it. */
export const joinTightMath: Join = (left) => {
  const math = blockMath(left as MdNode);
  return math?.tight === true && closedMathBlock(mathLines(math.value ?? "")) ? 0 : undefined;
};

const tightMathJoin = (ctx: Ctx) =>
  ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, join: [...(options.join ?? []), joinTightMath] }));

/** Before a save: a math block that doesn't start with its `$$` line any more is
 * text to every reader, and lines in it could be lists or headings: it is written
 * as the lines of text it shows. */
const prepare = (node: MdNode) => {
  if (node.type === "mathBlock" && node.value && !/^ {0,3}\$\$[ \t]*(?:\n|$)/.test(mathLines(node.value))) {
    node.type = "paragraph";
    node.children = mathLines(node.value)
      .split("\n")
      .flatMap((line, i) => [
        ...(i > 0 ? [{ type: "break" }] : []),
        ...line.split(/(\$)/).flatMap((part) => (part === "$" ? [verbatim("escape", "\\$")] : part ? [{ type: "text", value: part }] : [])),
      ]);
    delete node.value;
  }
  node.children?.forEach((child, i, all) => {
    // Right below a list, the spaces before its lines would make it the last item's.
    if (child.type === "mathBlock" && child.value && all[i - 1]?.type === "list") {
      const [spaces] = /^ */.exec(mathLines(child.value))!;
      if (spaces) child.value = mathLines(child.value).replace(new RegExp(`^ {1,${spaces.length}}`, "gm"), "");
    }
    prepare(child);
  });
};

/** The remark step: math blocks (micromark) and inline math (by the source). */
function remarkMath(this: RemarkProcessor) {
  addExtension(this, "micromarkExtensions", { flow: { [codes.dollarSign]: mathBlockConstruct } });
  addExtension(this, "fromMarkdownExtensions", {
    enter: {
      mathBlock(token: MathBlockToken) {
        this.enter({ type: "mathBlock", indent: token.indent ?? "" }, token);
      },
    },
    exit: {
      mathBlockLine(token) {
        const node = this.stack[this.stack.length - 1] as MathBlockNode;
        const line = this.sliceSerialize(token);
        node.value = node.value === undefined ? `${node.indent}${line}` : `${node.value}\n${line}`;
      },
      mathBlock(token) {
        delete (this.stack[this.stack.length - 1] as MathBlockNode).indent;
        this.exit(token);
      },
    },
  });
  const inline = (remarkInlineMath as (this: RemarkProcessor) => ReturnType<typeof remarkInlineMath>).call(this);
  return (tree: MdNode, file: never) => {
    inline?.(tree as never, file);
    markTightMathBlocks(tree);
    mathBlocksLeadingListItems(tree);
  };
}

export const mathBlockSchema = $nodeSchema("math_block", () => ({
  content: "text*",
  group: "block",
  marks: "",
  code: true,
  defining: true,
  attrs: { tight: { default: false, validate: "boolean" } },
  // Copy and paste inside the editor; ahead of the code block's `pre` rule.
  parseDOM: [
    {
      tag: 'pre[data-type="math-block"]',
      preserveWhitespace: "full" as const,
      priority: 60,
      getAttrs: (dom: HTMLElement) => ({ tight: dom.dataset.tight === "true" }),
    },
  ],
  toDOM: (node) => [
    "pre",
    { "data-type": "math-block", "data-tight": node.attrs.tight ? "true" : undefined, class: "math-block" },
    ["code", 0],
  ],
  parseMarkdown: {
    match: (node) => node.type === "mathBlock",
    runner: (state, node, type) => {
      state.openNode(type, { tight: node.tight === true });
      if (node.value) state.addText(node.value as string);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "math_block",
    runner: (state, node) => {
      state.addNode("mathBlock", undefined, node.textContent, node.attrs.tight ? { tight: true } : undefined);
    },
  },
}));

/** Shift+Enter in a math block is a new line there, as Enter is. (Milkdown put a
 * line break in, which has no place in it, and threw.) */
const mathLineKeymap = $useKeymap("mathLineKeymap", {
  NewLine: {
    shortcuts: "Shift-Enter",
    priority: 100,
    command: () => (state, dispatch) => state.selection.$from.parent.type.name === "math_block" && newlineInCode(state, dispatch),
  },
});

export const math: Syntax = {
  name: "math",
  config: [tightMathJoin],
  remark: [remarkMath],
  milkdown: [mathBlockSchema, mathLineKeymap, typedMath, escapeStrayDollarsOnSave],
  // An empty line would end the block in the file.
  handlers: { mathBlock: (node: MdNode) => mathLines(node.value ?? "") },
  prepare,
};
