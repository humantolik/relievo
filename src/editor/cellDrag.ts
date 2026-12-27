// A drag from one cell of a table into another selects the cells, as in every program
// with tables: what is copied then is cells, whole ones.
//
// prosemirror-tables does that, but never saw most of the drags: Crepe's table keeps the
// first press in a cell to itself (it selects the cell's line), and the browser then
// marked text, from the middle of one cell through all those between to the middle of
// another. The press is taken here before Crepe has it, and the rest is that plugin's:
// while its key has the first cell, what the browser marks isn't read.

import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import { cellAround, CellSelection, inSameTable, tableEditingKey } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

function cellAt(view: EditorView, { clientX: left, clientY: top }: MouseEvent) {
  const pos = view.posAtCoords({ left, top });
  return pos && cellAround(view.state.doc.resolve(pos.pos));
}

function startsIn(view: EditorView, press: MouseEvent) {
  const { button, shiftKey, ctrlKey, metaKey, altKey, target } = press;
  if (button !== 0 || shiftKey || ctrlKey || metaKey || altKey || !view.editable) return;
  const at = target instanceof Element && target.closest("td, th") ? view.posAtCoords({ left: press.clientX, top: press.clientY })?.pos : undefined;
  const { selection } = view.state;
  // (Text the person selected in a cell is dragged as text.)
  if (at === undefined || (selection instanceof TextSelection && at > selection.from && at < selection.to)) return;
  const first = cellAround(view.state.doc.resolve(at))?.pos;
  if (first === undefined) return;
  const stop = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", stop, true);
    window.removeEventListener("dragstart", noDrag, true);
    if (!view.isDestroyed && tableEditingKey.getState(view.state) != null) view.dispatch(view.state.tr.setMeta(tableEditingKey, -1));
  };
  // The line Crepe selects at the press would be dragged away by the browser.
  const noDrag = (event: DragEvent) => event.preventDefault();
  const move = (event: MouseEvent) => {
    // (The page may have changed since: a table is put in order by the first step made in it.)
    const $first = view.isDestroyed || !(event.buttons & 1) || first > view.state.doc.content.size ? null : view.state.doc.resolve(first);
    if (!$first || !/cell$/.test(String($first.nodeAfter?.type.spec.tableRole))) return stop();
    const starting = tableEditingKey.getState(view.state) == null;
    const $cell = cellAt(view, event);
    if (!$cell || !inSameTable($first, $cell) || (starting && $cell.pos === $first.pos)) return;
    const selection = new CellSelection($first, $cell);
    if (!starting && view.state.selection.eq(selection)) return;
    const tr = view.state.tr.setSelection(selection);
    view.dispatch(starting ? tr.setMeta(tableEditingKey, $first.pos) : tr);
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", stop, true);
  window.addEventListener("dragstart", noDrag, true);
}

export const cellDrag = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-cell-drag"),
      view: (view) => {
        const press = (event: MouseEvent) => startsIn(view, event);
        view.dom.addEventListener("mousedown", press, true);
        return { destroy: () => view.dom.removeEventListener("mousedown", press, true) };
      },
    }),
);
