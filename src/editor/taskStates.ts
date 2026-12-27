// A task's states from the keyboard and the mouse (tester 4, finding 5).
//
// ⌘↩ ticks the task the caret is in, or unticks it; with several selected, all of
// them. It is Notion's key, and here already the one that opens and closes a block, as
// there: the innermost thing the caret is in takes it, so in a task inside a card it is
// the task (callouts/fold.ts asks `tasksAt` first).
//
// A click on a box ticks an open task or one in progress, and opens a done or cancelled
// one: one click ticks, one unticks, however fast they come. (Clicks that followed went
// round all four states, and nothing said so: tester 6.) In progress and cancelled are
// chosen by name in the block's menu (its handle, ⌘/), and with ⌥ held a click goes to
// them: in progress, cancelled, open.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { pressed } from "../lib/shortcuts";
import { readCallout } from "./callouts/find";
import { dispatchAlone } from "./callouts/undo";
import { isClosed, statusOf } from "./syntax/tasks";

/** The tasks a selection is in: the innermost item around the caret, or every task that part of the selection is in. */
export function tasksAt({ doc, selection }: EditorState): number[] {
  const { $from, from, to, empty } = selection;
  // (A block selected as a whole is itself, not the tasks in it.)
  if (selection instanceof NodeSelection && !isTask(selection.node)) return [];
  if (empty) {
    for (let depth = $from.depth; depth > 0; depth--) {
      // A block that closes, in a task, is further in than the task.
      if (readCallout($from.node(depth), $from.before(depth))?.parsed.fold) return [];
      if ($from.node(depth).type.name === "list_item") return isTask($from.node(depth)) ? [$from.before(depth)] : [];
    }
    return [];
  }
  const found: number[] = [];
  // (Selected down to the very start of a line, as ⇧↓ does: that one isn't meant.)
  const last = selection.$to.parentOffset === 0 && selection.$to.parent.isTextblock ? to - 2 : to;
  doc.nodesBetween(from, Math.max(from, last), (node, pos) => {
    // (An item whose nested ones alone are selected isn't.)
    if (isTask(node) && from <= pos + 1 + node.firstChild!.nodeSize) found.push(pos);
    return !node.isTextblock;
  });
  return found;
}

const isTask = (node: ProseNode) => node.type.name === "list_item" && node.attrs.checked != null;
/** What is in a task's box. */
const inBox = (node: ProseNode): string => statusOf(node) ?? (node.attrs.checked ? "x" : " ");

function setStatus(tr: Transaction, pos: number, status: string): Transaction {
  tr.setNodeAttribute(pos, "checked", isClosed(status));
  return tr.setNodeAttribute(pos, "status", status);
}

/** Ticks the tasks the selection is in, or, when all of them are done or cancelled, opens them. */
export function tick(state: EditorState): Transaction | null {
  const tasks = tasksAt(state);
  if (tasks.length === 0) return null;
  const open = tasks.some((pos) => !state.doc.nodeAt(pos)!.attrs.checked);
  const { tr } = state;
  for (const pos of tasks) if (state.doc.nodeAt(pos)!.attrs.checked !== open) setStatus(tr, pos, open ? "x" : " ");
  return tr;
}

/** Puts `to` in the box of the task at `pos`, as a click there does. */
export function markAt(view: EditorView, pos: number, to: string): boolean {
  const item = view.state.doc.nodeAt(pos);
  if (!view.editable || !item || !isTask(item)) return false;
  dispatchAlone(view, setStatus(view.state.tr, pos, to));
  return true;
}

/** The state a click on a box brings, or (`other`) one with ⌥ held. */
export function clicked(status: string, other: boolean): string {
  if (!other) return isClosed(status) ? " " : "x";
  return status === "/" ? "-" : status === "-" ? " " : "/";
}

/** What the four states are called, by what stands in the file's box. */
export const STATES: readonly { status: string; name: string }[] = [
  { status: " ", name: "Not done" },
  { status: "/", name: "In progress" },
  { status: "x", name: "Done" },
  { status: "-", name: "Canceled" },
];

/** The state all the tasks of the selection have; null when they differ or have another
 * program's, undefined when there is none. */
export function stateOf(state: EditorState): string | null | undefined {
  const all = tasksAt(state).map((pos) => inBox(state.doc.nodeAt(pos)!).toLowerCase());
  if (all.length === 0) return undefined;
  return all.every((status) => status === all[0]) && STATES.some(({ status }) => status === all[0]) ? all[0] : null;
}

/** Gives the tasks of the selection that state. */
export function setTasks(state: EditorState, status: string): Transaction {
  const { tr } = state;
  for (const pos of tasksAt(state)) if (inBox(state.doc.nodeAt(pos)!) !== status) setStatus(tr, pos, status);
  return tr;
}

export const taskStates = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-task-states"),
      view: (view: EditorView) => {
        const onKey = (event: KeyboardEvent) => {
          if (!pressed(event, "tick") || event.defaultPrevented || !view.editable) return;
          // A field of its own (a picture's caption) or a button has the keyboard, or code.
          if ((event.target as Element).closest("input, textarea, button, .cm-editor")) return;
          const tr = tick(view.state);
          if (!tr) return;
          event.preventDefault();
          if (!event.repeat && tr.docChanged) dispatchAlone(view, tr);
        };
        const onDown = (event: PointerEvent) => {
          const box = event.target instanceof Element ? event.target.closest(".label-wrapper") : null;
          if (!box || event.button !== 0 || !view.editable) return;
          const $in = view.state.doc.resolve(view.posAtDOM(box.nextElementSibling ?? box, 0));
          let depth = $in.depth;
          while (depth > 0 && $in.node(depth).type.name !== "list_item") depth--;
          if (depth === 0 || !isTask($in.node(depth))) return;
          // Crepe's own handler, on the box, knows two states.
          event.preventDefault();
          event.stopPropagation();
          if (!view.hasFocus()) view.focus();
          dispatchAlone(view, setStatus(view.state.tr, $in.before(depth), clicked(inBox($in.node(depth)), event.altKey)));
        };
        view.dom.addEventListener("keydown", onKey, true);
        view.dom.addEventListener("pointerdown", onDown, true);
        return {
          destroy: () => {
            view.dom.removeEventListener("keydown", onKey, true);
            view.dom.removeEventListener("pointerdown", onDown, true);
          },
        };
      },
    }),
);
