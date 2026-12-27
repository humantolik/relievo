// Keys at the edges of callouts, and the changes to a callout's blocks that
// the callout menu makes too (Phase 4, Part 3, docs/phase4/plan.md).
//
// WHAT A KEY DOES (keys.browser.test.ts has a row for each):
// - Enter in a title starts a body line right below it, with what was after
//   the caret; so does Shift+Enter (a `\` there would show in Obsidian's
//   title). At the start of a title that has text, it adds a line above the
//   callout: the way to write above one that starts the page. On an empty
//   last line it leaves the callout; on an empty line further up it adds
//   another (ProseMirror would split the callout in two there).
// - Backspace where a title's text starts turns the callout into plain blocks;
//   in a block with no title of its own (a colored block, a photo grid) that
//   is where its body starts. In a column it takes an empty column away, and
//   from one with text the caret only goes back. Where a body starts, it joins
//   the first line to the title.
// - Backspace right below a callout takes that line into it: at the end of its
//   last line, or as its body when it has only a title. Columns and photo grids
//   take no text that way: the caret just goes in.
// - Delete is the same from the other side: at the end of a title, right before
//   a callout, at a callout's last line.
// - ⌘⌫ and ⌥⌫ in a title stop where its text starts (view.ts).
// - A selection that ends where a callout's text starts (⇧↓ from the line above
//   it) ends before the callout for whatever replaces it.
// - What is dropped on the upper half of a callout's first line goes above the
//   callout, or to the top of a block with no title of its own.
// - Tab and ⇧Tab go from column to column.
// - The keys that turn a block into a heading, a list, code or a quote leave a
//   title alone, and work on a body line.
// Pasting is paste.ts's.
// None of them ever parts a marker from its quote: outside one, or behind other
// text, `[!card]+` is only text in the file.
//
// BODY LINES. FORMAT writes the body right below the title, where Markdown
// reads both as one paragraph with a line break. A line started here is a
// paragraph of its own in the editor (Crepe's `/` menu, `- ` and `# ` work only
// at a paragraph's start), marked `below`: authoring.ts writes it right below
// the title, and not at all while it is empty. A new column, colored block or
// photo grid has its empty line in the header, after a line break, as Part 2
// makes and draws one (layout.ts); it becomes such a paragraph with the first
// thing typed there (onTheBodyLine).

import { commandsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import {
  createCodeBlockCommand,
  liftListItemCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { joinTextblockForward } from "@milkdown/kit/prose/commands";
import { Fragment, NodeRange, type Node as ProseNode, type ResolvedPos, type Schema } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose, $useKeymap } from "@milkdown/kit/utils";
import { keysOf } from "../../lib/shortcuts";
import { isBlankLine } from "../syntax/emptyBlocks";
import { belowGrid, gridAround, withoutPhotos } from "./gridWords";
import { gridAt } from "./photos";
import { calloutsAround, hasTitle, headerHasBody, isMarker, isUntitled, readCallout, textStart, titleStart, type Callout } from "./find";
import { dispatchAlone } from "./undo";

// ---------------------------------------------------------------------------
// Reading a callout

/** Right after a callout. */
const endOf = (callout: Callout) => callout.pos + callout.node.nodeSize;

const isEmptyParagraph = (node: ProseNode) => node.type.name === "paragraph" && node.content.size === 0;

/**
 * The blocks after a callout's header that the file gets: not an empty line
 * right below the title that Enter made (`below`), and not empty ones at the
 * callout's end, which are only somewhere to type (as at the page's end). A
 * line the file has as `<br />` stays (`lineBreak`).
 */
export function writtenBody({ node }: Callout): { node: ProseNode; index: number }[] {
  const body: { node: ProseNode; index: number }[] = [];
  node.forEach((child, _offset, index) => {
    if (index > 0 && !(isBlankLine(child) && child.attrs.below)) body.push({ node: child, index });
  });
  const unwritten = (child: ProseNode) => isBlankLine(child) && !child.attrs.lineBreak;
  while (body.length > 0 && unwritten(body[body.length - 1].node)) body.pop();
  return body;
}

/** Whether a callout holds nothing but its marker. */
export const isBlank = (callout: Callout) => !hasTitle(callout) && !headerHasBody(callout) && writtenBody(callout).length === 0;

/** Whether the block after a callout's header is on the line right below it (syntax/callouts.ts). */
const nextIsRightBelow = ({ marker, node }: Callout) => marker.attrs.tight === true && node.childCount > 1;

/** The callouts directly in a callout. */
function calloutsIn({ node, pos }: Callout): Callout[] {
  const found: Callout[] = [];
  node.forEach((child, offset) => {
    const callout = readCallout(child, pos + 1 + offset);
    if (callout) found.push(callout);
  });
  return found;
}

/** The callout at `pos`, which must be there. */
const calloutAt = (tr: Transaction, pos: number): Callout => readCallout(tr.doc.nodeAt(pos)!, pos)!;

/** The callout whose own line (its header, or a text block directly in it) `$pos` is in, and which of its blocks that is. */
export function lineOf($pos: ResolvedPos): { callout: Callout; index: number } | null {
  if ($pos.depth < 2 || !$pos.parent.isTextblock) return null;
  const callout = readCallout($pos.node(-1), $pos.before(-1));
  return callout && { callout, index: $pos.index(-1) };
}

/** The columns block a column is in, or null. */
function columnsOf(doc: ProseNode, column: Callout): Callout | null {
  const $pos = doc.resolve(column.pos);
  const columns = $pos.depth > 0 ? readCallout($pos.parent, $pos.before()) : null;
  return column.parsed.type === "col" && columns?.parsed.type === "columns" ? columns : null;
}

// ---------------------------------------------------------------------------
// Changing one

const paragraph = (schema: Schema, attrs: Record<string, unknown> | null = null) => schema.nodes.paragraph.create(attrs);

/**
 * Turns the callout at `pos` into plain blocks: its title into a paragraph (an
 * empty one goes), its body as it is, columns into what they hold. A callout
 * with nothing in it becomes an empty line. Steps, not a replacement, so the
 * caret and the callouts inside stay where they are.
 */
export function intoPlainBlocks(tr: Transaction, pos: number): Transaction {
  const { schema } = tr.doc.type;
  const caretInIt = tr.selection.to > pos && tr.selection.from < endOf(calloutAt(tr, pos));
  if (calloutAt(tr, pos).parsed.type === "columns") {
    for (const column of calloutsIn(calloutAt(tr, pos)).reverse()) {
      if (column.parsed.type !== "col") continue;
      if (isBlank(column)) tr.delete(column.pos, endOf(column));
      else intoPlainBlocks(tr, column.pos);
    }
  }
  if (isBlank(calloutAt(tr, pos))) {
    tr.replaceWith(pos, endOf(calloutAt(tr, pos)), paragraph(schema));
    return caretInIt ? tr.setSelection(TextSelection.create(tr.doc, pos + 1)) : tr;
  }
  // The last first: what is before a block stays where it is.
  const { node } = calloutAt(tr, pos);
  const written = new Set(writtenBody(calloutAt(tr, pos)).map(({ index }) => index));
  const blocks: { from: number; to: number; index: number }[] = [];
  node.forEach((child, offset, index) => blocks.push({ from: pos + 1 + offset, to: pos + 1 + offset + child.nodeSize, index }));
  for (const { from, to, index } of blocks.reverse()) if (index > 0 && !written.has(index)) tr.delete(from, to);

  const callout = calloutAt(tr, pos);
  const { header, headerPos, markerPos, titleBreak, bodyFrom } = callout;
  if (!hasTitle(callout)) {
    if (headerHasBody(callout)) tr.delete(markerPos, bodyFrom!);
    else tr.delete(headerPos, headerPos + header.nodeSize);
  } else {
    if (titleBreak !== null) {
      tr.delete(titleBreak, titleBreak + 1);
      if (headerHasBody(callout)) tr.split(titleBreak, 1, [{ type: schema.nodes.paragraph }]);
    }
    if (header.type !== schema.nodes.paragraph) tr.setNodeMarkup(headerPos, schema.nodes.paragraph, null);
    tr.delete(markerPos, titleStart(callout));
  }
  const quote = tr.doc.nodeAt(pos)!;
  quote.forEach((child, offset) => {
    for (const attr of ["below", "tight"]) if (child.attrs[attr]) tr.setNodeAttribute(pos + 1 + offset, attr, false);
  });
  const $from = tr.doc.resolve(pos + 1);
  const range = new NodeRange($from, tr.doc.resolve(pos + quote.nodeSize - 1), $from.depth);
  return tr.lift(range, range.depth - 1);
}

/** Deletes the callout at `pos`; a caret that was in it goes to the end of what is before it. */
export function deleteCallout(tr: Transaction, pos: number): Transaction {
  const callout = calloutAt(tr, pos);
  if (callout.parsed.type === "gallery") return withoutPhotos(tr, pos);
  const caretInIt = tr.selection.to > pos && tr.selection.from < endOf(callout);
  // ProseMirror puts an empty line in a page or quote that would hold nothing.
  tr.delete(pos, endOf(callout));
  return caretInIt ? tr.setSelection(Selection.near(tr.doc.resolve(pos), -1)) : tr;
}

/** Ends a callout's title at `at` and puts the rest of it on a line of its own right below, with the caret at its start; a body line in the header comes after that one. */
export function startBodyLine(tr: Transaction, callout: Callout, at: number): Transaction {
  const { nodes } = tr.doc.type.schema;
  const { titleBreak, header } = callout;
  // Under a setext header the body never was a part of the title's block.
  const below = header.type === nodes.paragraph;
  const tight = nextIsRightBelow(callout);
  if (titleBreak !== null) {
    tr.delete(titleBreak, titleBreak + 1);
    if (headerHasBody(callout)) tr.split(titleBreak, 1, [{ type: nodes.paragraph, attrs: { below, tight } }]);
  }
  tr.split(at, 1, [{ type: nodes.paragraph, attrs: { below, tight: tight && !headerHasBody(callout) } }]);
  return tr.setSelection(TextSelection.create(tr.doc, at + 2));
}

/** Parts a callout's title from the body lines its header holds, for a block to come between them (pictures.ts). Returns the place there. */
export function partTitle(tr: Transaction, callout: Callout): number {
  const { titleBreak, header } = callout;
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  tr.delete(titleBreak!, titleBreak! + 1).split(titleBreak!, 1, [{ type: paragraph, attrs: { below: header.type === paragraph, tight: nextIsRightBelow(callout) } }]);
  return titleBreak! + 1;
}

/** Makes the body line of a header that `pos` is on (past the title's line break) a paragraph of its own, as if the file had a blank line around it. */
function ownParagraph(tr: Transaction, callout: Callout, pos: number): Transaction {
  const { nodes } = tr.doc.type.schema;
  const { header, headerPos, titleBreak } = callout;
  let before = titleBreak!;
  let after: number | null = null;
  header.forEach((child, offset) => {
    const at = headerPos + 1 + offset;
    if (child.type.name !== "hardbreak") return;
    if (at < pos) before = at;
    else after ??= at;
  });
  const tight = nextIsRightBelow(callout);
  if (after !== null) tr.delete(after, after + 1).split(after, 1, [{ type: nodes.paragraph, attrs: { tight } }]);
  tr.delete(before, before + 1);
  return tr.split(before, 1, [{ type: nodes.paragraph, attrs: { below: before === titleBreak, tight: after === null && tight } }]);
}

/** Takes away what is between `from` (the title's end) and `to`, so that the body's first line goes on in the title; the space after the marker stays. */
function joinToTitle(tr: Transaction, callout: Callout, from: number, to: number): Transaction {
  tr.delete(from, to);
  const joined = readCallout(tr.doc.nodeAt(callout.pos)!, callout.pos);
  // `[!card]+Title` is no callout to Obsidian (find.ts).
  if (!joined) tr.insert(callout.titleFrom, tr.doc.type.schema.text(" "));
  return tr;
}

/** Moves the paragraph right after `callout`, which holds only a title, into it as its body. */
function takeIn(tr: Transaction, callout: Callout): Transaction {
  const at = endOf(callout);
  const line = tr.doc.nodeAt(at)!;
  tr.delete(at, at + line.nodeSize);
  tr.insert(at - 1, line.type.create({ ...line.attrs, below: true }, line.content));
  return tr.setSelection(TextSelection.create(tr.doc, at));
}

// ---------------------------------------------------------------------------
// Enter

/** Puts the caret on a line right after `callout`; the last block of the page, when it is an empty line, is one already. */
function lineAfter(tr: Transaction, callout: Callout) {
  const at = endOf(callout);
  const next = tr.doc.nodeAt(at);
  const spare = next && isEmptyParagraph(next) && at + next.nodeSize === tr.doc.content.size;
  if (!spare) tr.insert(at, paragraph(tr.doc.type.schema));
  tr.setSelection(TextSelection.create(tr.doc, at + 1));
}

/** Enter on the empty line from `from` to `to` that ends `callout`: out of it, or out of the columns it is a column of. */
function leave(tr: Transaction, callout: Callout, from: number, to: number): Transaction {
  const columns = columnsOf(tr.doc, callout);
  // A block with no title keeps its one body line, to be typed in later.
  if (!(isUntitled(callout) && isBlank(callout))) tr.delete(from, to);
  lineAfter(tr, calloutAt(tr, (columns ?? callout).pos));
  return tr;
}

function enter(state: EditorState): Transaction | null {
  const { selection } = state;
  const below = belowGrid(state);
  if (below) return below;
  if (!(selection instanceof TextSelection)) return null;
  const line = lineOf(selection.$from);
  if (!line) return null;
  if (line.index === 0) {
    const { callout } = line;
    const tr = state.tr;
    if (selection.from > callout.titleTo) {
      if (!selection.empty || headerHasBody(callout)) return null;
      // The empty line a new block has in its header.
      if (callout.node.childCount === 1) return leave(tr, callout, callout.titleBreak!, callout.headerEnd);
      const next = callout.headerPos + callout.header.nodeSize;
      return tr.insert(next, paragraph(state.schema)).setSelection(TextSelection.create(tr.doc, next + 1));
    }
    const start = titleStart(callout);
    if (selection.empty && selection.from <= start && hasTitle(callout) && !columnsOf(state.doc, callout)) {
      return tr.insert(callout.pos, paragraph(state.schema));
    }
    if (!selection.empty) tr.setSelection(TextSelection.create(tr.doc, Math.max(selection.from, start), Math.max(selection.to, start))).deleteSelection();
    const after = readCallout(tr.doc.nodeAt(callout.pos)!, callout.pos);
    return after && startBodyLine(tr, after, Math.max(tr.selection.from, titleStart(after)));
  }
  if (!selection.empty || !isEmptyParagraph(selection.$from.parent)) return null;
  const { $from } = selection;
  const tr = state.tr;
  if (line.index === line.callout.node.childCount - 1) return leave(tr, line.callout, $from.before(), $from.after());
  tr.insert($from.after(), paragraph(state.schema));
  return tr.setSelection(TextSelection.create(tr.doc, $from.after() + 1));
}

/** Shift+Enter: in a title, as Enter. */
function shiftEnter(state: EditorState): Transaction | null {
  const { selection } = state;
  const line = selection instanceof TextSelection ? lineOf(selection.$from) : null;
  return (line?.index === 0 && selection.from <= line.callout.titleTo) || gridAround(state.doc, selection) ? enter(state) : null;
}

// ---------------------------------------------------------------------------
// Backspace and Delete

/** What a key did: a change that is an undo step of its own (`alone`) or not, a caret to move, or nothing at all (`null` leaves the key to the others). */
type Done = { tr: Transaction; alone?: boolean } | "nothing" | null;

/** Backspace where a column's text starts. */
function backInColumn(state: EditorState, column: Callout, columns: Callout): Done {
  const tr = state.tr;
  const others = calloutsIn(columns).filter((c) => c.pos !== column.pos && c.parsed.type === "col");
  const alone = others.length === 0 && columns.node.childCount === 2 && !headerHasBody(columns);
  if (alone) return { tr: intoPlainBlocks(tr, columns.pos), alone: true };
  const before = Selection.findFrom(state.doc.resolve(column.pos), -1, true);
  if (isBlank(column)) {
    tr.delete(column.pos, endOf(column));
    const next = others.some((c) => c.pos < column.pos) ? null : tr.doc.nodeAt(column.pos);
    const first = next && readCallout(next, column.pos);
    return { tr: tr.setSelection(Selection.near(tr.doc.resolve(first ? textStart(first) : column.pos), first ? 1 : -1)), alone: true };
  }
  if (!before) return "nothing";
  const $before = before.$head;
  // The columns' own header shows nothing: the caret goes past it.
  const target = $before.pos > columns.pos && lineOf($before)?.callout.pos === columns.pos ? Selection.findFrom(state.doc.resolve(columns.pos), -1, true) : before;
  return target ? { tr: tr.setSelection(target) } : "nothing";
}

/** Backspace on the line right below `callout`. */
function backIntoCallout(state: EditorState, callout: Callout, $line: ResolvedPos): Done {
  const tr = state.tr;
  // The callout whose end this is: the last one in the last one.
  const chain = [callout];
  for (let last = calloutsIn(callout).at(-1); last && endOf(last) === endOf(chain.at(-1)!) - 1; last = calloutsIn(last).at(-1)) chain.push(last);
  const inner = chain.at(-1)!;
  const end = Selection.findFrom(state.doc.resolve(endOf(callout)), -1);
  if (isEmptyParagraph($line.parent)) {
    if ($line.after() < state.doc.content.size) tr.delete($line.before(), $line.after());
    return end ? { tr: tr.setSelection(Selection.findFrom(tr.doc.resolve(endOf(callout)), -1)!) } : "nothing";
  }
  if (chain.some(({ parsed }) => parsed.type === "columns" || parsed.type === "gallery")) return end ? { tr: tr.setSelection(end) } : "nothing";
  if (inner.node.childCount > 1 || inner.titleBreak !== null) return null;
  if (inner === callout) return { tr: takeIn(tr, callout) };
  // Only a title, and it is nested: the line goes in there.
  const text = $line.parent;
  tr.delete($line.before(), $line.after());
  tr.insert(endOf(inner) - 1, text.type.create({ ...text.attrs, below: true }, text.content));
  return { tr: tr.setSelection(TextSelection.create(tr.doc, endOf(inner))) };
}

/** The callout right before the block that `$pos` is in at `depth`, or null. */
function calloutBefore($pos: ResolvedPos, depth: number): Callout | null {
  const at = $pos.before(depth);
  const node = $pos.doc.resolve(at).nodeBefore;
  return node && readCallout(node, at - node.nodeSize);
}

/** Whether `$pos` starts the first item of a list that is right below a callout. */
const startsListBelowCallout = ($pos: ResolvedPos) =>
  $pos.parentOffset === 0 &&
  $pos.depth > 2 &&
  $pos.node(-1).type.name === "list_item" &&
  $pos.index(-1) === 0 &&
  $pos.index(-2) === 0 &&
  calloutBefore($pos, $pos.depth - 2) !== null;

/** Backspace or Delete with a photo grid selected whole. */
const deleteGrid = ({ tr, selection, doc }: EditorState): Done =>
  selection instanceof NodeSelection && gridAt(doc, selection.from) ? { tr: withoutPhotos(tr, selection.from).scrollIntoView(), alone: true } : null;

function backspace(state: EditorState, ctx: Ctx): Done {
  const { selection } = state;
  if (selection instanceof NodeSelection) return deleteGrid(state);
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const pos = $from.pos;
  const line = lineOf($from);
  if (line && line.index <= 1) {
    const { callout, index } = line;
    const inBody = index === 0 ? pos === callout.bodyFrom : $from.parentOffset === 0 && callout.bodyFrom === null;
    const atStart = (index === 0 && pos <= titleStart(callout)) || (inBody && isUntitled(callout) && !hasTitle(callout));
    if (atStart) {
      const columns = columnsOf(state.doc, callout);
      return columns ? backInColumn(state, callout, columns) : { tr: intoPlainBlocks(state.tr, callout.pos), alone: true };
    }
    if (inBody && index === 0) return { tr: joinToTitle(state.tr, callout, callout.titleTo, pos) };
    if (inBody && $from.parent.type.name === "paragraph") {
      const { tight } = $from.parent.attrs;
      const tr = joinToTitle(state.tr, callout, callout.headerEnd, pos);
      return { tr: $from.parent.attrs.below ? tr.setNodeAttribute(callout.markerPos, "tight", tight) : tr };
    }
  }
  if ($from.parentOffset !== 0) return null;
  if ($from.parent.type.name === "paragraph") {
    const callout = calloutBefore($from, $from.depth);
    if (callout) return backIntoCallout(state, callout, $from);
  }
  // That item stops being one, as below a paragraph.
  if (startsListBelowCallout($from)) return ctx.get(commandsCtx).call(liftListItemCommand.key) ? "nothing" : null;
  return null;
}

/** What is right after the block `$pos` ends; null at the end of the page or of a table's cell. */
function nextBlock($pos: ResolvedPos): { node: ProseNode; pos: number } | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.spec.isolating) return null;
    const pos = $pos.after(depth);
    const node = $pos.doc.resolve(pos).nodeAfter;
    if (node) return { node, pos };
  }
  return null;
}

function deleteForward(state: EditorState): Done {
  const { selection } = state;
  if (selection instanceof NodeSelection) return deleteGrid(state);
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const line = lineOf($from);
  if (line?.index === 0 && $from.pos === line.callout.titleTo && line.callout.titleBreak !== null) {
    return { tr: joinToTitle(state.tr, line.callout, $from.pos, $from.pos + 1) };
  }
  // Milkdown's Delete there joins the list to what is above it, as Backspace does.
  const after = $from.nodeAfter;
  if (after && startsListBelowCallout($from)) {
    const letter = after.isText ? [...new Intl.Segmenter().segment(after.text!)][0].segment.length : after.nodeSize;
    return { tr: state.tr.delete($from.pos, $from.pos + letter) };
  }
  if ($from.parentOffset !== $from.parent.content.size || $from.parent.type.spec.code) return null;
  const next = nextBlock($from);
  if (!next) return null;
  // The callouts this is the end of.
  const ending = calloutsAround($from).filter((c) => endOf(c) <= next.pos);
  if (ending.some(({ parsed }) => ["columns", "col", "gallery"].includes(parsed.type))) return "nothing";
  const callout = readCallout(next.node, next.pos);
  if (callout) {
    if (isEmptyParagraph($from.parent) && $from.after() === next.pos) {
      const tr = state.tr.delete($from.before(), $from.after());
      return { tr: tr.setSelection(Selection.near(tr.doc.resolve(textStart(calloutAt(tr, $from.before()))), 1)) };
    }
    const tr = intoPlainBlocks(state.tr, callout.pos);
    return { tr: tr.setSelection(TextSelection.create(tr.doc, $from.pos)), alone: true };
  }
  if (ending.length === 0) {
    const first = line?.index === 0 && line.callout.titleBreak === null && next.node.type.name === "paragraph";
    return first ? { tr: joinToTitle(state.tr, line.callout, $from.pos, next.pos + 1) } : null;
  }
  const inner = ending.at(-1)!;
  if (line?.index === 0 && inner.titleBreak === null && next.node.type.name === "paragraph") {
    const tr = state.tr.delete(next.pos, next.pos + next.node.nodeSize);
    tr.insert(endOf(inner) - 1, next.node.type.create({ ...next.node.attrs, below: true }, next.node.content));
    return { tr: tr.setSelection(TextSelection.create(tr.doc, $from.pos)) };
  }
  let joined: Transaction | undefined;
  const textBelow = Selection.findFrom(state.doc.resolve(next.pos), 1, true);
  const joins = textBelow && textBelow.from < next.pos + next.node.nodeSize && !textBelow.$from.parent.type.spec.code && next.node.type.name !== "table";
  if (joins && joinTextblockForward(state, (tr) => (joined = tr))) return { tr: joined! };
  return NodeSelection.isSelectable(next.node) ? { tr: state.tr.setSelection(NodeSelection.create(state.doc, next.pos)) } : "nothing";
}

// ---------------------------------------------------------------------------
// Moving about

/** Tab and ⇧Tab in a column (not in a list, table or code in it): to the next column's first line or the one before's last, or out of the columns. */
function toColumn(state: EditorState, step: 1 | -1): Done {
  const { selection } = state;
  const line = selection instanceof TextSelection ? lineOf(selection.$head) : null;
  const columns = line && columnsOf(state.doc, line.callout);
  if (!line || !columns) return null;
  const all = calloutsIn(columns).filter(({ parsed }) => parsed.type === "col");
  const next = all[all.findIndex((c) => c.pos === line.callout.pos) + step];
  const tr = state.tr;
  if (!next) {
    const out = Selection.findFrom(state.doc.resolve(step > 0 ? endOf(columns) : columns.pos), step);
    return out ? { tr: tr.setSelection(out) } : "nothing";
  }
  if (step < 0) return { tr: tr.setSelection(Selection.findFrom(state.doc.resolve(endOf(next) - 1), -1)!) };
  return { tr: tr.setSelection(Selection.near(state.doc.resolve(textStart(next)), 1)) };
}

/** ↑ on the first line of a page that starts with a callout: a line above it, which the file gets once something is typed there. */
function above(state: EditorState, view: EditorView | undefined): Done {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty || !view?.endOfTextblock("up")) return null;
  const [first] = calloutsAround(selection.$from);
  if (first?.pos !== 0) return null;
  const { $from } = selection;
  const before = Selection.findFrom(state.doc.resolve($from.before()), -1);
  // Above it there is only a header that shows nothing.
  const covered = (found: Selection | null): boolean => {
    const line = found && lineOf(found.$head);
    if (!found) return true;
    if (!line || line.index !== 0 || !isUntitled(line.callout) || hasTitle(line.callout) || headerHasBody(line.callout)) return false;
    return covered(Selection.findFrom(state.doc.resolve(line.callout.pos), -1));
  };
  if (!covered(before)) return null;
  const line = lineOf($from);
  if (line?.index === 0 && $from.pos > line.callout.titleTo && (hasTitle(line.callout) || !isUntitled(line.callout))) return null;
  const tr = state.tr.insert(0, paragraph(state.schema, { spare: true }));
  return { tr: tr.setSelection(TextSelection.create(tr.doc, 1)) };
}

// ---------------------------------------------------------------------------
// Keys that change a block's type

/** Whether a selection holds a part of a callout's header up to the end of its title. */
function holdsTitle({ selection, doc }: EditorState): boolean {
  let found = false;
  doc.nodesBetween(selection.from, Math.max(selection.to, selection.from + 1), (node, pos) => {
    const callout = readCallout(node, pos);
    if (callout && selection.from <= callout.titleTo && selection.to > callout.headerPos) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

/** Whether a key that changes a block's type is `blockKey`'s here: a title is selected, or
 * the caret is on a line of the marker's own paragraph, which it takes alone. */
export const inHeader = (state: EditorState): boolean => holdsTitle(state) || lineOf(state.selection.$from)?.index === 0;

/**
 * A key that changes the type of the selected text blocks, or (`wraps`) puts
 * the selected blocks in a list or quote: nothing where that would take a title
 * out of its callout; on a body line of the header, that line first gets a
 * paragraph of its own.
 */
const blockKey =
  (key: CommandKey, { payload, wraps = false }: { payload?: number; wraps?: boolean } = {}) =>
  (ctx: Ctx) =>
  (state: EditorState, dispatch?: (tr: Transaction) => void) => {
    const { $from, $to } = state.selection;
    if (holdsTitle(state)) {
      const blocks = $from.blockRange($to);
      const wholeCallouts = blocks !== null && !readCallout(blocks.parent, 0);
      return !(wraps && wholeCallouts);
    }
    const line = lineOf($from);
    if (line?.index !== 0 || line.callout.header.type.name !== "paragraph" || !dispatch) return false;
    dispatch(ownParagraph(state.tr, line.callout, state.selection.from));
    return ctx.get(commandsCtx).call(key(), payload);
  };

/** A Milkdown command's key, read when it is needed: it has none until the editor is made. */
type CommandKey = () => Parameters<ReturnType<typeof commands>["call"]>[0];
const commands = (ctx: Ctx) => ctx.get(commandsCtx);

const heading = (level: number) => blockKey(() => wrapInHeadingCommand.key as ReturnType<CommandKey>, { payload: level });

// ---------------------------------------------------------------------------
// The keymap

/** Before the list item's, table's and editor's own keys (50), after an open list menu's (100). */
const PRIORITY = 90;

const key =
  (act: (state: EditorState, ctx: Ctx, view?: EditorView) => Done | Transaction) =>
  (ctx: Ctx) =>
  (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView) => {
    const done = act(state, ctx, view);
    if (!done) return false;
    if (done === "nothing") return true;
    const { tr, alone } = "tr" in done ? done : { tr: done, alone: false };
    if (alone && view) dispatchAlone(view, tr.scrollIntoView());
    else dispatch?.(tr.scrollIntoView());
    return true;
  };

const calloutKeys = $useKeymap("relievoCalloutKeymap", {
  CalloutEnter: { shortcuts: "Enter", priority: PRIORITY, command: key((state) => enter(state)) },
  CalloutShiftEnter: { shortcuts: "Shift-Enter", priority: PRIORITY, command: key((state) => shiftEnter(state)) },
  CalloutBackspace: {
    shortcuts: ["Backspace", "Shift-Backspace", "Alt-Backspace", "Mod-Backspace", "Ctrl-h"],
    priority: PRIORITY,
    command: key(backspace),
  },
  CalloutDelete: {
    shortcuts: ["Delete", "Shift-Delete", "Alt-Delete", "Mod-Delete", "Ctrl-d", "Ctrl-k", "Alt-d"],
    priority: PRIORITY,
    command: key((state) => deleteForward(state)),
  },
  CalloutNextColumn: { shortcuts: "Tab", priority: PRIORITY, command: key((state) => toColumn(state, 1)) },
  CalloutColumnBefore: { shortcuts: "Shift-Tab", priority: PRIORITY, command: key((state) => toColumn(state, -1)) },
  CalloutAbove: { shortcuts: "ArrowUp", priority: PRIORITY, command: key((state, _ctx, view) => above(state, view)) },
  CalloutText: { shortcuts: keysOf("text"), priority: PRIORITY, command: blockKey(() => turnIntoTextCommand.key) },
  CalloutHeading1: { shortcuts: keysOf("heading-1"), priority: PRIORITY, command: heading(1) },
  CalloutHeading2: { shortcuts: keysOf("heading-2"), priority: PRIORITY, command: heading(2) },
  CalloutHeading3: { shortcuts: keysOf("heading-3"), priority: PRIORITY, command: heading(3) },
  CalloutHeading4: { shortcuts: "Mod-Alt-4", priority: PRIORITY, command: heading(4) },
  CalloutHeading5: { shortcuts: "Mod-Alt-5", priority: PRIORITY, command: heading(5) },
  CalloutHeading6: { shortcuts: "Mod-Alt-6", priority: PRIORITY, command: heading(6) },
  CalloutCode: { shortcuts: keysOf("code-block"), priority: PRIORITY, command: blockKey(() => createCodeBlockCommand.key as ReturnType<CommandKey>) },
  CalloutOrderedList: { shortcuts: keysOf("numbered-list"), priority: PRIORITY, command: blockKey(() => wrapInOrderedListCommand.key, { wraps: true }) },
  CalloutBulletList: { shortcuts: keysOf("bullet-list"), priority: PRIORITY, command: blockKey(() => wrapInBulletListCommand.key, { wraps: true }) },
  CalloutQuote: { shortcuts: keysOf("quote"), priority: PRIORITY, command: blockKey(() => wrapInBlockquoteCommand.key, { wraps: true }) },
});

// ---------------------------------------------------------------------------
// What typing would do to a header

/** What starts a list, a heading or a quote when a space is typed after it at a line's start. */
const BLOCK_START = /^(?:[-*+>]|\d+[.)]|#{1,6})$/;

/** The start of the header's line that `pos` is on, past the title; null in the title. */
function bodyLineStart({ header, headerPos, bodyFrom }: Callout, pos: number): number | null {
  if (bodyFrom === null || pos < bodyFrom) return null;
  let start = bodyFrom;
  header.forEach((child, offset) => {
    const after = headerPos + 1 + offset + 1;
    if (child.type.name === "hardbreak" && after <= pos) start = after;
  });
  return start;
}

/** A space after `-`, `1.`, `#`… that starts a body line of the header: the line gets a paragraph of its own, where the editor's own rules make the block. */
function typeBlockStart(view: EditorView, from: number, to: number, text: string): boolean {
  if (text !== " " || from !== to || view.composing) return false;
  const line = lineOf(view.state.doc.resolve(from));
  if (line?.index !== 0 || line.callout.header.type.name !== "paragraph") return false;
  const start = bodyLineStart(line.callout, from);
  if (start === null || !BLOCK_START.test(view.state.doc.textBetween(start, from, "", "\ufffc"))) return false;
  view.dispatch(ownParagraph(view.state.tr, line.callout, from));
  const at = view.state.selection.from;
  const plain = () => view.state.tr.insertText(text, at);
  if (!view.someProp("handleTextInput", (handle) => handle(view, at, at, text, plain))) view.dispatch(plain());
  return true;
}

/**
 * The selection without a callout it only touches, or null: one that ends where
 * the text of a callout starts (⇧↓ from the line above) shows nothing of the
 * callout selected. Replaced as it is, the marker would go on behind the text
 * before it, as text.
 */
function offTheNextCallout({ selection, doc }: EditorState): TextSelection | null {
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  let { $to } = selection;
  for (;;) {
    const callout = calloutsAround($to).at(-1);
    const shown = callout && Selection.near(doc.resolve(textStart(callout)), 1).from;
    if (!callout || callout.pos < selection.from - 1 || $to.pos > shown!) break;
    const before = Selection.findFrom(doc.resolve(callout.pos), -1, true);
    $to = doc.resolve(Math.max(selection.from, before?.to ?? 0));
    if ($to.pos === selection.from) break;
  }
  return $to.pos === selection.to ? null : TextSelection.create(doc, selection.from, $to.pos);
}

/** Takes the selection off such a callout right before an edit; true when nothing else was selected and the edit would only delete. */
function selectionForEdit(view: EditorView, event: Event): boolean {
  if (!view.editable || view.composing) return false;
  const { key, metaKey, ctrlKey, inputType } = event as KeyboardEvent & InputEvent;
  const isKey = event.type === "keydown";
  const deletes = event.type === "cut" || key === "Backspace" || key === "Delete" || Boolean(inputType?.startsWith("delete"));
  if (isKey && !deletes && key !== "Enter" && key !== "Tab" && (key.length !== 1 || metaKey || ctrlKey)) return false;
  const selection = offTheNextCallout(view.state);
  if (!selection) return false;
  view.dispatch(view.state.tr.setSelection(selection));
  if (!selection.empty || !deletes) return false;
  event.preventDefault();
  return true;
}

/** The callout marker that starts the header the caret is in, with where its title is, whether or not what follows it leaves the room Obsidian needs (find.ts). */
function markerLine({ selection }: EditorState): { pos: number; marker: ProseNode; from: number; to: number; next: ProseNode | null } | null {
  if (!(selection instanceof TextSelection) || !selection.empty || selection.$from.depth < 2) return null;
  const { $from } = selection;
  const marker = $from.parent.firstChild;
  const isHeader = $from.node(-1).type.name === "blockquote" && $from.index(-1) === 0 && $from.parent.type.name === "paragraph";
  if (!isHeader || marker?.type.name !== "verbatim" || marker.attrs.kind !== "callout") return null;
  const from = $from.start() + marker.nodeSize;
  let to = $from.end();
  $from.parent.forEach((child, offset) => {
    if (child.type.name === "hardbreak") to = Math.min(to, $from.start() + offset);
  });
  return { pos: $from.before(-1), marker, from, to, next: $from.parent.maybeChild(1) };
}

/**
 * Text that came into the empty title of a block with no title of its own (an
 * empty column clicked and typed in, dictation, a paste) goes on its body line
 * instead: Obsidian hides such a title. Typed after a space it is the title, as
 * in `> [!block] Title` typed as Markdown. And text typed on the empty body
 * line a header ends with gets a paragraph, where `/` and the rest work (see
 * the top). `back` gives a place's position before the edit.
 */
function onTheBodyLine(before: EditorState, state: EditorState, back: (pos: number) => number = (pos) => pos): Transaction | null {
  const line = markerLine(state);
  if (!line) return null;
  const { pos, marker, from, to, next } = line;
  const caret = state.selection.from;
  const was = before.doc.nodeAt(back(pos));
  const old = was && readCallout(was, 0);
  if (!old || old.marker.attrs.source !== marker.attrs.source) return null;
  if (caret > to) {
    const callout = readCallout(state.doc.nodeAt(pos)!, pos);
    const typed = old.titleBreak !== null && !headerHasBody(old) && callout?.bodyFrom != null && state.doc.nodeAt(callout.bodyFrom)?.isText;
    return typed ? ownParagraph(state.tr, callout, caret) : null;
  }
  // Only what came in at the caret.
  if (caret <= from || old.titleFrom !== old.titleTo || !isUntitled(old)) return null;
  const room = next?.isText ? /^\s*/.exec(next.text!)![0].length : 0;
  if (from + room === to) return null;
  const tr = state.tr;
  if (to < state.selection.$from.end()) tr.delete(to, to + 1);
  tr.delete(from, from + room);
  const tight = marker.attrs.tight === true && was.childCount > 1;
  return tr.split(from, 1, [{ type: state.schema.nodes.paragraph, attrs: { below: true, tight } }]);
}

// ---------------------------------------------------------------------------
// What lands before a marker

/**
 * Something put before a callout's marker (a block or text dropped on the upper
 * half of its first line, a picture from the Finder) would leave the marker as
 * text in a plain quote. Blocks go above the callout; in a block with no title
 * of its own, whose first line is its text, to the top of that text. Text goes
 * to where the callout's text starts.
 */
function behindTheMarker(transactions: readonly Transaction[], state: EditorState): Transaction | null {
  const { doc } = state;
  const places = new Set<number>();
  transactions.forEach((tr, i) =>
    tr.steps.forEach((step, j) =>
      step.getMap().forEach((_from, _to, _start, end) => {
        const later = transactions.slice(i + 1).reduce((at, next) => next.mapping.map(at), tr.mapping.slice(j + 1).map(end));
        places.add(later);
      }),
    ),
  );
  for (const place of places) {
    const $place = doc.resolve(place);
    for (let depth = $place.depth; depth > 0; depth--) {
      const quote = $place.node(depth);
      if (quote.type.name !== "blockquote") continue;
      const pos = $place.before(depth);
      let ahead = 0;
      let header: ProseNode | null = null;
      quote.forEach((child, offset, index) => {
        if (!header && child.isTextblock && isMarker(child.firstChild) && index > 0) [header, ahead] = [child, offset];
      });
      if (header) return moveBlocksBehind(state, pos, quote.content.cut(0, ahead));
      const first = quote.firstChild!;
      if (first.isTextblock && !isMarker(first.firstChild)) {
        let marker = 0;
        first.forEach((child, offset) => void (isMarker(child) && !marker && (marker = offset)));
        if (marker > 0) return moveTextBehind(state, pos, first.content.cut(0, marker));
      }
    }
  }
  return null;
}

/** Moves the blocks `ahead` that start the callout at `pos` out of its header's way. */
function moveBlocksBehind(state: EditorState, pos: number, ahead: Fragment): Transaction | null {
  const tr = state.tr.delete(pos + 1, pos + 1 + ahead.size);
  const callout = readCallout(tr.doc.nodeAt(pos)!, pos);
  if (!callout) return null;
  let at = pos;
  let blocks = ahead;
  if (isUntitled(callout) && !hasTitle(callout) && callout.parsed.type !== "columns") {
    const { titleBreak, headerEnd } = callout;
    const { paragraph } = state.schema.nodes;
    if (titleBreak !== null) {
      tr.delete(titleBreak, titleBreak + 1);
      if (headerHasBody(callout)) tr.split(titleBreak, 1, [{ type: paragraph, attrs: { tight: nextIsRightBelow(callout) } }]);
    }
    at = (titleBreak ?? headerEnd) + 1;
    const first = ahead.firstChild!;
    if (first.type === paragraph) blocks = ahead.replaceChild(0, paragraph.create({ ...first.attrs, below: true }, first.content));
  }
  tr.insert(at, blocks);
  // What was dropped stays selected.
  const { selection } = state;
  const from = selection.from - pos - 1;
  if (selection instanceof NodeSelection && from < ahead.size) tr.setSelection(NodeSelection.create(tr.doc, at + from));
  return tr;
}

/** Moves the text `ahead` of the marker of the callout at `pos` to where the callout's own text starts. */
function moveTextBehind(state: EditorState, pos: number, ahead: Fragment): Transaction | null {
  const tr = state.tr.delete(pos + 2, pos + 2 + ahead.size);
  const callout = readCallout(tr.doc.nodeAt(pos)!, pos);
  if (!callout) return null;
  if (callout.titleFrom === callout.titleTo && !(isUntitled(callout) && callout.titleBreak !== null)) tr.insert(callout.titleFrom, state.schema.text(" "));
  const now = calloutAt(tr, pos);
  const at = isUntitled(now) && !hasTitle(now) && now.bodyFrom !== null ? now.bodyFrom : titleStart(now);
  tr.insert(at, ahead);
  return tr.setSelection(TextSelection.create(tr.doc, at, at + ahead.size));
}

// ---------------------------------------------------------------------------

const headerGuard = $prose(() => {
  let view: EditorView | null = null;
  /** The page as it was when an input method began: its text is moved once it is done, not under its hands. */
  let composed: EditorState | null = null;
  return new Plugin({
    key: new PluginKey("relievo-callout-header"),
    view: (editorView) => {
      view = editorView;
      return { destroy: () => (view = null) };
    },
    appendTransaction: (transactions, before, state) => {
      if (view?.composing || !transactions.some((tr) => tr.docChanged) || transactions.some((tr) => tr.getMeta("history$"))) return null;
      return behindTheMarker(transactions, state) ?? onTheBodyLine(before, state, (pos) => transactions.reduceRight((at, tr) => tr.mapping.invert().map(at), pos));
    },
    props: {
      handleTextInput: typeBlockStart,
      handleDOMEvents: {
        // Before every key's, paste's and typed text's own handling.
        keydown: selectionForEdit,
        beforeinput: selectionForEdit,
        paste: selectionForEdit,
        cut: selectionForEdit,
        compositionstart: (view, event) => {
          selectionForEdit(view, event);
          composed = view.state;
          return false;
        },
        compositionend: (view) => {
          const before = composed;
          composed = null;
          // ProseMirror reads the last of it a moment later (20 ms).
          setTimeout(() => {
            if (!before || view.isDestroyed || view.composing || view.state.doc.eq(before.doc)) return;
            const tr = onTheBodyLine(before, view.state);
            if (tr) view.dispatch(tr);
          }, 50);
          return false;
        },
      },
    },
  });
});

export const keys = [calloutKeys, headerGuard].flat();
