// A list item let go between two lists goes into the one of its own kind (tester 4,
// finding 8). To ProseMirror the place between a numbered list and the tasks below it is
// the end of the numbered one, so a task let go right above the first task became
// `4. [ ]` in the file, while the line that showed where it lands was the tasks' first.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { PART_OF_EDIT } from "./undoSteps";

/** The item that was dragged: the handle selects it. */
const dragged = ({ selection }: EditorState) => (selection instanceof NodeSelection && selection.node.type.name === "list_item" ? selection : null);

/** Where `transactions` put `item` in the page after them; -1 when it isn't there whole. */
function landed(transactions: readonly Transaction[], doc: ProseNode, item: ProseNode): number {
  // (By now it may have the bullet or number of the list it is in: housekeeping.ts.)
  const isIt = (node: ProseNode) => node.type === item.type && node.attrs.checked === item.attrs.checked && node.content.eq(item.content);
  const maps = transactions.flatMap((tr) => tr.mapping.maps);
  let at = -1;
  maps.forEach((map, i) =>
    map.forEach((_from, _to, start, end) => {
      const [from, to] = [start, end].map((pos, k) => maps.slice(i + 1).reduce((now, later) => later.map(now, k === 0 ? 1 : -1), pos));
      if (from < to) doc.nodesBetween(from, to, (node, pos) => (isIt(node) && pos >= from && (at = pos), true));
    }),
  );
  return at;
}

export const droppedItems = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-dropped-items"),
      appendTransaction: (transactions, old, state) => {
        if (!transactions.some((tr) => tr.getMeta("uiEvent") === "drop")) return null;
        const was = dragged(old);
        const from = was ? landed(transactions, state.doc, was.node) : -1;
        if (!was || from < 0) return null;
        const [$from, node] = [state.doc.resolve(from), was.node];
        const [list, kind] = [$from.parent, was.$from.parent.type];
        if (list.type === kind) return null;
        const [index, at] = [$from.index(), $from.before()];
        const outer = $from.node(-1);
        const beside = (step: 1 | -1): ProseNode | null => outer.maybeChild($from.index(-1) + step);
        const down = index === list.childCount - 1 && beside(1)?.type === kind;
        const up = index === 0 && beside(-1)?.type === kind;
        if (!down && !up) return null;
        const place = down ? at + list.nodeSize + 1 : at - 1;
        const tr = state.tr.delete(from, from + node.nodeSize);
        // (The only item of its list: the list goes with it.)
        if (list.childCount === 1) tr.delete(tr.mapping.map(at), tr.mapping.map(at + list.nodeSize));
        const to = tr.mapping.map(place, down ? -1 : 1);
        tr.insert(to, node);
        return tr.setSelection(NodeSelection.create(tr.doc, to)).setMeta(PART_OF_EDIT, true);
      },
    }),
);
