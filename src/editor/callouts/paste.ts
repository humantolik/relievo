// Pasting into callouts, and copying from them (Phase 4): a page from elsewhere put into a column, a
// card or a title arrives with everything in it as it was, and nothing of the
// callout leaves it.
//
// ProseMirror opens what is pasted at both ends, to join its first and last
// text to the text around it. In a callout that lost things:
// - What is pasted on the empty first line of a colored block, a column or a
//   photo grid joined the marker's line: a heading, a list's first item or code
//   became plain text there, or a title, which Obsidian hides. It gets a line of
//   its own first (`makeRoom`). In a card or toggle with an empty title the
//   first text is the title; what isn't text goes into the body.
// - Blocks pasted at the end of a line took the lines below it into their last
//   one (a card's body into a table's last cell, which broke the table). They
//   part the two lines instead.
// - A quote joined the callout's own quote, and what came after it, the
//   callout's body included, landed outside the callout. A quote comes in whole,
//   and so do a callout (its marker was left in the text) and, everywhere, a
//   table at the end.
//
// Text of one paragraph, or of one cell of a table, is still pasted as text, by Milkdown.
//
// COPYING. What is copied, cut or dragged from inside one callout is its text,
// without the callout around it (`withoutItsCallout`): ProseMirror gave it the
// callout's quote with no marker, so on an empty line of the page two of a card's
// paragraphs became a plain quote, and other apps got them with `>` signs.

import { editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { mend } from "../mend";
import { isTextOfCell } from "../syntax/tables";
import { calloutsAround, hasTitle, headerHasBody, isUntitled, readCallout, titleStart } from "./find";
import { lineOf, startBodyLine } from "./keys";
import { newUndoStep } from "./undo";

/** `slice` with the nodes `isWhole` names at its ends closed, for them to come in as they are. */
function closed(slice: Slice, isWhole: (node: ProseNode, end: "first" | "last") => boolean): Slice {
  const open = (depth: number, end: "first" | "last") => {
    let node = slice.content[`${end}Child`];
    for (let at = 0; at < depth && node; at++) {
      if (isWhole(node, end)) return at;
      node = node[`${end}Child`];
    }
    return depth;
  };
  const [start, end] = [open(slice.openStart, "first"), open(slice.openEnd, "last")];
  return start === slice.openStart && end === slice.openEnd ? slice : mend(slice.content, start, end);
}

const isCallout = (node: ProseNode) => readCallout(node, 0) !== null;

/** Callouts come in whole wherever they are pasted or dropped. */
const wholeCallouts = (slice: Slice): Slice => closed(slice, isCallout);

/** What `slice` holds of the callouts that the whole selection is inside, without them. */
function withoutItsCallout(slice: Slice, { state: { selection } }: EditorView): Slice {
  if (!(selection instanceof TextSelection)) return slice;
  const { $from, to } = selection;
  let inner = slice;
  let found = slice;
  for (let depth = 1; depth <= $from.sharedDepth(to); depth++) {
    const { content, openStart, openEnd } = inner;
    const part = content.firstChild;
    if (content.childCount !== 1 || !part || openStart === 0 || openEnd === 0 || isCallout(part)) break;
    inner = new Slice(part.content, openStart - 1, openEnd - 1);
    const callout = readCallout($from.node(depth), 0);
    if (callout) found = inner;
    if (callout?.parsed.type === "columns" && inner.content.childCount > 1) return columnsText(inner);
  }
  return found;
}

/** What parts of several columns hold, one after another: a column is nothing outside its columns. */
function columnsText({ content, openStart, openEnd }: Slice): Slice {
  const blocks: ProseNode[] = [];
  const isColumn = (node: ProseNode | null) => node?.type.name === "blockquote";
  content.forEach((node) => {
    const column = readCallout(node, 0);
    if (!isColumn(node) || (column && column.parsed.type !== "col")) return void blocks.push(node);
    node.forEach((block, _offset, index) => {
      if (!column || index > 0) return void blocks.push(block);
      const { header, markerPos, titleTo, bodyFrom } = column;
      const text = header.content.cut((hasTitle(column) ? titleStart(column) : (bodyFrom ?? titleTo)) - markerPos);
      if (text.size > 0) blocks.push(block.type.schema.nodes.paragraph.create(null, text));
    });
  });
  const inside = (depth: number, end: ProseNode | null) => (depth > 0 && isColumn(end) ? depth - 1 : depth);
  return new Slice(Fragment.fromArray(blocks), inside(openStart, content.firstChild), inside(openEnd, content.lastChild));
}

const isBreak = (node: ProseNode | null) => node?.type.name === "hardbreak";
const isText = (node: ProseNode) => node.type.name === "paragraph" || node.type.name === "heading";

/** Makes the line that blocks starting with `first` go on, where the caret is on a line that they can't join. */
function makeRoom(tr: Transaction, first: ProseNode): boolean {
  const line = lineOf(tr.selection.$from);
  const callout = line?.index === 0 ? line.callout : null;
  if (callout) {
    const { titleTo, bodyFrom } = callout;
    const { pos } = tr.selection.$from;
    const inTitle = pos <= titleTo && !hasTitle(callout) && (isUntitled(callout) || !isText(first));
    // The empty line a new block has in its header (keys.ts).
    const onNewLine = pos === bodyFrom && !headerHasBody(callout);
    if (inTitle || onNewLine) {
      startBodyLine(tr, callout, titleTo);
      return true;
    }
  }
  return partLines(tr);
}

/** Makes paragraphs of the lines of one paragraph that the caret is between; at the start of a line it is on an empty one of its own. */
function partLines(tr: Transaction): boolean {
  const as = [{ type: tr.doc.type.schema.nodes.paragraph }];
  const { pos, nodeBefore, nodeAfter } = tr.selection.$from;
  if (isBreak(nodeAfter)) tr.delete(pos, pos + 1).split(pos, 1, as);
  if (isBreak(nodeBefore)) {
    tr.delete(pos - 1, pos).split(pos - 1, 1, as);
    if (!isBreak(nodeAfter)) tr.split(pos - 1, 1, as);
  }
  if (!tr.docChanged) return false;
  tr.setSelection(TextSelection.create(tr.doc, isBreak(nodeBefore) ? pos + 1 : pos));
  return true;
}

/** Puts `blocks` in the place of the empty line the caret is on, each as it is; ProseMirror left the line above a table. */
function inPlaceOfLine(tr: Transaction, blocks: Fragment): boolean {
  const { $from } = tr.selection;
  const line = $from.parent;
  const [index, parent] = [$from.index(-1), $from.node(-1)];
  if (line.type.name !== "paragraph" || line.content.size > 0 || !parent.canReplace(index, index + 1, blocks)) return false;
  const first = blocks.firstChild!;
  // Right below a title or not, as the line was (keys.ts).
  const content = first.type === line.type ? blocks.replaceChild(0, line.type.create(line.attrs, first.content)) : blocks;
  const at = $from.before();
  tr.replaceWith(at, $from.after(), content);
  tr.setSelection(Selection.near(tr.doc.resolve(at + content.size), -1));
  return true;
}

function paste(ctx: Ctx, view: EditorView, { clipboardData }: ClipboardEvent, fromHtml: Slice): boolean {
  const { state } = view;
  if (!clipboardData || !view.editable || state.selection.$from.parent.type.spec.code || !state.selection.$from.parent.isTextblock) return false;
  // Into a cell: syntax/cellBreaks.ts had it first, and what it leaves (one line, cells) isn't for here.
  if (state.selection.$from.node(-1).type.spec.tableRole) return false;
  const inCallout = calloutsAround(state.selection.$from).length > 0;
  const tr = state.tr;
  if (!tr.selection.empty) tr.deleteSelection();
  // Code from VS Code: Milkdown makes the code block.
  if (clipboardData.getData("vscode-editor-data")) {
    if (inCallout && makeRoom(tr, state.schema.nodes.code_block.create())) view.dispatch(newUndoStep(tr));
    return false;
  }
  let slice = fromHtml;
  const html = clipboardData.getData("text/html");
  if (!html) {
    const doc = ctx.get(parserCtx)(clipboardData.getData("text/plain"));
    if (!doc || typeof doc === "string") return false;
    slice = Slice.maxOpen(doc.content);
  }
  const first = slice.content.firstChild;
  if (!first || first.isInline || (slice.content.childCount === 1 && first.type.name === "paragraph") || isTextOfCell(slice)) return false;
  // A copy the editor made of a part of a quote is only text of it, unless more comes after.
  const quotes = inCallout && (slice.content.childCount > 1 || !html.includes("data-pm-slice"));
  const whole = closed(slice, (node, end) => {
    const { name } = node.type;
    return isCallout(node) || (name === "table" && end === "last") || (name === "blockquote" && quotes);
  });
  const made = (inCallout || whole !== slice) && makeRoom(tr, first);
  if (!made && whole === slice) return false;
  if (!inPlaceOfLine(tr, mend(slice.content, 0, 0).content)) tr.replaceSelection(whole);
  view.dispatch(newUndoStep(tr).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
  return true;
}

export const pasting = $prose((ctx) => {
  // Before every plugin's handlePaste, Milkdown's among them, as syntax/cellBreaks.ts does (and after it).
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view, event, slice) => prev.handlePaste?.(view, event, slice) === true || paste(ctx, view, event, slice),
  }));
  return new Plugin({ key: new PluginKey("relievo-callout-paste"), props: { transformPasted: wholeCallouts, transformCopied: withoutItsCallout } });
});
