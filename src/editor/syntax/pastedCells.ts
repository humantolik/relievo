// Cells pasted into a table take the place of its cells from the chosen one on, as in
// every program with tables (decided on 2026-12-23). The table grows when they don't
// fit, a column keeps its own alignment, and one ⌘Z takes all of it back.
//
// Milkdown's own paste came first and joined them to the text around the caret: new
// columns beside its cell, or the table parted in two. The table editor's
// (prosemirror-tables) knows nothing of a header row that holds other cells than the
// rest, and leaves all it pasted selected, so that the next key typed wiped it.
//
// Cells are whole ones: those a drag over them selects (cellDrag.ts), or a table, of
// this app or another. Text marked from the middle of one cell into the next isn't, nor is a word
// of one: over the cells there it would take what the person didn't select.
//
// A table can't be parsed without a header, so Milkdown gives one to what is pasted: a
// single row came with an empty one above it. The cells are noted before that
// (`noteCells`), and go on as a table that is whole already; what else changes a paste
// (pastedLinks.ts) works on that.

import { editorViewOptionsCtx } from "@milkdown/kit/core";
import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Selection, type Transaction } from "@milkdown/kit/prose/state";
import { cellAround, CellSelection, isInTable, selectedRect, TableMap } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $pasteRule, $prose } from "@milkdown/kit/utils";
import { dispatchAlone } from "../callouts/undo";
import { isTableHtml } from "./cellBreaks";

/** Cells row by row, every row as long as the others; null where a wide or a tall cell goes on, or none was. */
type Grid = readonly (readonly (ProseNode | null)[])[];

const roleOf = (node: ProseNode | null | undefined) => node?.type.spec.tableRole as "table" | "row" | "cell" | "header_cell" | undefined;
const isCell = (node: ProseNode | null | undefined) => /cell$/.test(roleOf(node) ?? "");

function gridOf(rows: readonly (readonly ProseNode[])[]): Grid {
  const grid: (ProseNode | null)[][] = rows.map(() => []);
  rows.forEach((cells, top) => {
    let left = 0;
    for (const cell of cells) {
      while (grid[top][left] !== undefined) left++;
      const { colspan = 1, rowspan = 1 } = cell.attrs as { colspan?: number; rowspan?: number };
      for (let r = top; r < Math.min(rows.length, top + rowspan); r++) for (let c = left; c < left + colspan; c++) grid[r][c] = r === top && c === left ? cell : null;
    }
  });
  const width = Math.max(...grid.map((row) => row.length));
  return grid.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? null));
}

/** The cells that `slice` is, or null when it is anything else, or more, or starts or ends in the text of one. */
function cellsOf(slice: Slice): Grid | null {
  let { content, openStart, openEnd } = slice;
  // (Around a table of another program there may be empty lines.)
  const blocks = content.content.filter((node) => !node.isTextblock || node.content.size > 0);
  if (content.childCount > 1 && blocks.length === 1 && roleOf(blocks[0]) === "table") {
    if (content.firstChild !== blocks[0]) openStart = 0;
    if (content.lastChild !== blocks[0]) openEnd = 0;
    content = Fragment.from(blocks[0]);
  }
  // Through what the table was in, and the table.
  while (content.childCount === 1 && roleOf(content.firstChild) !== "row" && !isCell(content.firstChild)) {
    const node = content.firstChild!;
    if (roleOf(node) !== "table" && (openStart === 0 || openEnd === 0)) return null;
    [content, openStart, openEnd] = [node.content, Math.max(0, openStart - 1), Math.max(0, openEnd - 1)];
  }
  const nodes = content.content;
  const open = Math.max(openStart, openEnd);
  if (nodes.length > 0 && nodes.every(isCell)) return open > 0 ? null : gridOf([nodes]);
  if (open > 1 || !nodes.every((node) => roleOf(node) === "row")) return null;
  // (A row without cells is the header the parser made up.)
  const rows = nodes.filter((row) => row.childCount > 0).map((row) => row.children);
  return rows.length > 0 ? gridOf(rows) : null;
}

/** A column's alignment; null for one that has none (`---`), which the clipboard's HTML calls left. */
const alignmentOf = (cell: ProseNode | null | undefined) => (cell?.attrs.alignment as string | null | undefined) ?? null;

/** `grid` as a table, with an empty row below when it has only one. */
function asTable(grid: Grid, { nodes }: EditorState["schema"]): ProseNode {
  const row = (cells: Grid[number], isHeader: boolean) => {
    const type = isHeader ? nodes.table_header : nodes.table_cell;
    return (isHeader ? nodes.table_header_row : nodes.table_row).create(null, cells.map((cell, c) => type.createAndFill({ alignment: alignmentOf(cell ?? grid[0][c]) }, cell?.content)!));
  };
  const rows = grid.length === 1 ? [grid[0], grid[0].map(() => null)] : grid;
  return nodes.table.create(null, rows.map((cells, r) => row(cells, r === 0)));
}

/** Puts `cells` in the place of those from the chosen one on. */
function overCells(state: EditorState, cells: Grid): Transaction | null {
  const { selection, schema, tr } = state;
  const { table_cell: cell, table_header: head, table_row: row } = schema.nodes;
  let [table, start, top, left] = [null as ProseNode | null, 0, 0, 0];
  if (selection instanceof CellSelection) {
    const chosen = selectedRect(state);
    [table, start, top, left] = [chosen.table, chosen.tableStart, chosen.top, chosen.left];
    // Over a selection they fill whole times they are repeated: one cell goes into every one selected.
    const [height, width] = [chosen.bottom - top, chosen.right - left];
    if (height % cells.length === 0 && width % cells[0].length === 0) {
      const once = cells;
      cells = Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => once[r % once.length][c % once[0].length]));
    }
  } else {
    const $cell = cellAround(selection.$from);
    if (!$cell || selection.to > $cell.end(-1)) return null;
    [table, start] = [$cell.node(-1), $cell.start(-1)];
    ({ top, left } = TableMap.get(table).findCell($cell.pos - start));
  }
  const old = gridOf(table.children.map((r) => r.children));
  const [bottom, right] = [top + cells.length, left + cells[0].length];
  const [height, width] = [Math.max(old.length, bottom), Math.max(old[0].length, right)];
  const alignments = Array.from({ length: width }, (_, c) => {
    if (c < old[0].length) return alignmentOf(old[0][c]);
    const alignment = alignmentOf(cells[0][c - left]);
    return alignment === "left" ? null : alignment;
  });
  const rows = Array.from({ length: height }, (_, r) => {
    const type = r === 0 ? head : cell;
    const made = alignments.map((alignment, c) => {
      const isPasted = r >= top && r < bottom && c >= left && c < right;
      const was = old[r]?.[c];
      const { content } = (isPasted ? cells[r - top][c - left] : was) ?? {};
      return type.createAndFill({ ...was?.attrs, alignment, colspan: 1, rowspan: 1 }, content)!;
    });
    const was = table.maybeChild(r);
    return (was?.type ?? row).create(was?.attrs, made);
  });
  const next = table.type.create(table.attrs, rows);
  tr.replaceWith(start - 1, start - 1 + table.nodeSize, next);
  // The caret goes to the end of what was pasted. (Selected, the next key would take all of it.)
  const last = start + TableMap.get(next).positionAt(bottom - 1, right - 1, next);
  return tr.setSelection(TextSelection.create(tr.doc, last + tr.doc.nodeAt(last)!.nodeSize - 2));
}

/** How many rows of cells the paste being handled has. */
const pastedRows = new WeakMap<EditorView, number>();

// Before Milkdown's own rule for tables (50).
const noteCells = $pasteRule(() => ({
  priority: 100,
  run: (slice, view, isPlainText) => {
    pastedRows.delete(view);
    // (Paragraphs pasted in a cell are parsed as cells too; and a drop goes through here.)
    const cells = isPlainText || view.dragging || !isInTable(view.state) || !isTableHtml(view) ? null : cellsOf(slice);
    if (!cells) return slice;
    pastedRows.set(view, cells.length);
    return new Slice(Fragment.from(asTable(cells, view.state.schema)), 0, 0);
  },
}));

function pasteCells(view: EditorView, slice: Slice): boolean {
  const count = pastedRows.get(view);
  pastedRows.delete(view);
  const table = slice.content.firstChild;
  if (!count || !view.editable || slice.content.childCount !== 1 || roleOf(table) !== "table") return false;
  const tr = overCells(view.state, table!.children.slice(0, count).map((row) => row.children));
  if (!tr) return false;
  dispatchAlone(view, tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
  return true;
}

const pasteOverCells = $prose((ctx) => {
  // Before every plugin's handlePaste, Milkdown's among them, as cellBreaks.ts does.
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view, event, slice) => pasteCells(view, slice) || prev.handlePaste?.(view, event, slice) === true,
  }));
  return new Plugin({
    key: new PluginKey("relievo-paste-over-cells"),
    // Cells that were cut stay selected, so that pasted back at once they are where they were.
    appendTransaction: (transactions, { selection }, state) => {
      if (!(selection instanceof CellSelection) || !transactions.some((tr) => tr.getMeta("uiEvent") === "cut")) return null;
      let cells: Selection = selection;
      for (const { doc, mapping } of transactions) if (cells instanceof CellSelection) cells = cells.map(doc, mapping);
      return cells instanceof CellSelection ? state.tr.setSelection(cells) : null;
    },
  });
});

export const pastedCells = [noteCells, pasteOverCells].flat();
