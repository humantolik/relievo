// Plain text with tabs in it, pasted: what a terminal, a mail or a text field gives of
// rows and columns. (A spreadsheet gives HTML as well, a table already.) Milkdown puts
// pasted text through the page's own HTML, which has no tabs: `Січень⇥4 200` became
// `Січень 4 200` (tester 6).
//
// - Two lines or more with the same number of tabs in each are a table, its first line
//   the header, each cell the text as it is. Two undo steps: the first ⌘Z gives the
//   plain text, tabs and all, for who wanted that. Lines that all begin with a tab are
//   indented, not rows.
// - Any other text with tabs is read as Markdown, as every paste is, and keeps them.
//
// In code, in a table's cell and in a callout's title a paste goes as it went. And only the
// rows come before what else looks after a paste (callouts/paste.ts and the others): the
// rest is for what they leave to Milkdown.

import { editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Slice, type Node as ProseNode, type Schema } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { isInTable } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { lineOf } from "./callouts/keys";
import { dispatchAlone, newUndoStep } from "./callouts/undo";

/** More than this isn't a table to look at on a page, and would hold the window up. */
const MOST_CELLS = 5000;

const linesIn = (text: string) => text.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "").split("\n");

/** The rows of cells `text` plainly is, or null. */
export function rowsOf(text: string): string[][] | null {
  const lines = linesIn(text);
  if (lines.length < 2 || lines.every((line) => line.startsWith("\t"))) return null;
  const rows = lines.map((line) => line.split("\t").map((cell) => cell.trim()));
  const width = rows[0].length;
  if (width < 2 || rows.some((row) => row.length !== width) || rows.length * width > MOST_CELLS) return null;
  return rows;
}

function tableOf(rows: readonly (readonly string[])[], schema: Schema): ProseNode {
  const { table, table_header_row, table_header, table_row, table_cell, paragraph } = schema.nodes;
  return table.create(
    null,
    rows.map((cells, r) => (r === 0 ? table_header_row : table_row).create(null, cells.map((cell) => (r === 0 ? table_header : table_cell).create({ alignment: null }, paragraph.create(null, cell === "" ? null : schema.text(cell)))))),
  );
}

/** `text` as a paragraph of its own at the caret, its lines and tabs as they are; where it
 * is, or null where no block can go. */
function putPlain(state: EditorState, text: string): { tr: Transaction; at: number } | null {
  const { schema, tr } = state;
  if (!tr.selection.empty) tr.deleteSelection();
  const { $from } = tr.selection;
  const { hardbreak, paragraph } = schema.nodes;
  const content = linesIn(text).flatMap((line, i) => [...(i > 0 ? [hardbreak.create({ isInline: true })] : []), ...(line === "" ? [] : [schema.text(line)])]);
  const plain = paragraph.create(null, content);
  if (!$from.parent.isTextblock || !$from.node(-1).canReplaceWith($from.index(-1), $from.index(-1), schema.nodes.table)) return null;
  let at = $from.before();
  if ($from.parent.content.size === 0) tr.replaceWith(at, $from.after(), plain);
  else {
    if ($from.parentOffset === $from.parent.content.size) at = $from.after();
    else if ($from.parentOffset > 0) at = tr.split($from.pos).mapping.map($from.pos, -1) + 1;
    tr.insert(at, plain);
  }
  return { tr: tr.setSelection(TextSelection.create(tr.doc, at + plain.nodeSize - 1)), at };
}

/** The plain text with tabs that is pasted where both of these may act; null for any other paste. */
function tabbed(view: EditorView, { clipboardData }: ClipboardEvent): string | null {
  const text = clipboardData?.getData("text/plain") ?? "";
  if (!view.editable || !text.includes("\t") || clipboardData!.files.length > 0) return null;
  if (clipboardData!.getData("text/html") || clipboardData!.getData("vscode-editor-data")) return null;
  const { $from } = view.state.selection;
  return $from.parent.type.spec.code || isInTable(view.state) || lineOf($from)?.index === 0 ? null : text;
}

const pasted = (tr: Transaction) => tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste");

function pasteRows(view: EditorView, event: ClipboardEvent): boolean {
  const text = tabbed(view, event);
  const rows = text === null ? null : rowsOf(text);
  const plain = rows && putPlain(view.state, text!);
  if (!plain) return false;
  view.dispatch(newUndoStep(pasted(plain.tr)));
  const { tr, doc, schema } = view.state;
  const table = tableOf(rows, schema);
  tr.replaceWith(plain.at, plain.at + doc.nodeAt(plain.at)!.nodeSize, table);
  // The caret at the end of the last cell, as after cells pasted into a table.
  tr.setSelection(TextSelection.near(tr.doc.resolve(plain.at + table.nodeSize - 3), -1));
  dispatchAlone(view, pasted(tr));
  return true;
}

/** What Milkdown's paste does, but for its way through HTML. */
function keepTabs(ctx: Ctx, view: EditorView, event: ClipboardEvent): boolean {
  const { state } = view;
  const text = tabbed(view, event);
  if (text === null) return false;
  const doc = ctx.get(parserCtx)(text);
  if (!doc || typeof doc === "string" || doc.childCount === 0) return false;
  view.dispatch(newUndoStep(pasted(state.tr.replaceSelection(Slice.maxOpen(doc.content)))));
  return true;
}

export const pastedTabs = $prose((ctx) => {
  // (The view's own props come before every plugin's handlePaste, Milkdown's among them.)
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view, event, slice) => pasteRows(view, event) || prev.handlePaste?.(view, event, slice) === true || keepTabs(ctx, view, event),
  }));
  return new Plugin({ key: new PluginKey("relievo-pasted-tabs") });
});
