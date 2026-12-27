// ⌥⌘↑ and ⌥⌘↓ move what the caret is in one place up or down (tester 4, finding 5):
// a list item with everything under it, else the block: a paragraph, a heading, a
// picture, a table, a card. With several selected, all of them. They are Bear's and
// The keys a writer may know for it; ⌥↑ and ⇧⌘↑, which other apps use, already move or select by
// paragraphs and to the page's top in every Mac text.
//
// An item moves among the items of its list, and goes on at the list's ends: out of a
// nested list to beside the item it was under, out of a list past the block next to it,
// with a list of its own there, or into the list of its kind it comes to. A block moves
// past its neighbour whole, a list too. What is in a card, a column or a quote stays in
// it, and a card's title stays first. A cell's line moves the whole table.
//
// Where it is only a neighbour that changes places, it is the neighbour that is taken
// out and put on the other side: the caret, and the editor of a code block, never leave
// the page. What isn't moved keeps its bytes (keptSource.ts).

import { Fragment, type Node as ProseNode, type ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { pressed } from "../lib/shortcuts";
import { readCallout } from "./callouts/find";
import { dispatchAlone } from "./callouts/undo";
import { isBlankLine } from "./syntax/emptyBlocks";

/** Blocks next to each other in `parent`, which starts at `at` (its content does). */
interface Run {
  parent: ProseNode;
  at: number;
  from: number;
  to: number;
  /** The place of `parent`, to go further out. */
  $in: ResolvedPos;
}

const isList = (node: ProseNode | null | undefined) => node?.type.name === "bullet_list" || node?.type.name === "ordered_list";
const isItem = (node: ProseNode) => node.type.name === "list_item";
/** Whether what is in a node can change places there. (An item's own lines move with it.) */
const holdsBlocks = (node: ProseNode) => node.type.name === "doc" || node.type.name === "blockquote" || isList(node);

/** What the selection is in: the items or blocks to move. */
function chosen({ doc, selection }: EditorState): Run | null {
  const { $from, $to } = selection;
  // (What is selected whole is in what holds it.)
  let depth = selection instanceof NodeSelection ? $from.depth : $from.sharedDepth($to.pos);
  for (; depth >= 0; depth--) {
    const parent = $from.node(depth);
    if (!holdsBlocks(parent)) continue;
    const from = $from.index(depth);
    let to = Math.max(from, $to.depth > depth ? $to.index(depth) : $to.index(depth) - 1);
    // Selected down to the very start of a line: that one isn't meant.
    if (to > from && $to.pos <= $to.start(depth + 1) + 1 && $to.parentOffset === 0) to--;
    // A callout's title is the callout; a column stays beside the others.
    const callout = from === 0 && depth > 0 ? readCallout(parent, 0) : null;
    if (callout?.parsed.type === "col") return null;
    // All of a quote is the quote.
    if (callout || (depth > 0 && !isList(parent) && from === 0 && to === parent.childCount - 1)) continue;
    return { parent, at: $from.start(depth), from, to, $in: doc.resolve($from.start(depth)) };
  }
  return null;
}

/** Where the child `index` of a run's parent starts. */
function placeOf({ parent, at }: Run, index: number): number {
  let pos = at;
  for (let i = 0; i < index; i++) pos += parent.child(i).nodeSize;
  return pos;
}

/** `tr` with the selection as it was in what was moved from `was` to `now`. */
function follow(tr: Transaction, { selection }: EditorState, was: number, now: number, end = Infinity): Transaction {
  const place = (pos: number) => tr.doc.resolve(Math.min(now + Math.max(0, Math.min(pos, end - 1) - was), tr.doc.content.size));
  return tr.setSelection(selection instanceof NodeSelection ? new NodeSelection(place(selection.from)) : TextSelection.between(place(selection.anchor), place(selection.head)));
}

/** Whether a block can change places with the ones beside it: not a callout's title, nor the empty last line that is only somewhere to type. */
function canPass(run: Run, index: number, up: boolean): boolean {
  const { parent } = run;
  if (index < 0 || index >= parent.childCount) return false;
  if (up) return !(index === 0 && readCallout(parent, 0) !== null);
  return !(index === parent.childCount - 1 && isBlankLine(parent.child(index)));
}

/** Moves what is selected one place up or down; null when it is where it can be. */
export function moveLines(state: EditorState, up: boolean): Transaction | null {
  const run = chosen(state);
  if (!run) return null;
  const { parent, from, to } = run;
  // (The empty last line is only somewhere to type: moved up, it would be in the file.)
  if (to === parent.childCount - 1 && !isList(parent) && isBlankLine(parent.child(to))) return null;
  const [start, end] = [placeOf(run, from), placeOf(run, to + 1)];
  const beside = up ? from - 1 : to + 1;
  const { tr } = state;
  if (canPass(run, beside, up)) {
    const neighbour = parent.child(beside);
    const by = neighbour.nodeSize;
    if (up) tr.delete(start - by, start).insert(end - by, neighbour);
    else tr.delete(end, end + by).insert(start, neighbour);
    // (A selection may end at the start of the line after them, which isn't theirs.)
    return state.selection.to <= end ? tr : follow(tr, state, start, up ? start - by : start + by, end);
  }
  return isList(parent) ? leaveList(state, run, up) : null;
}

/** Items at the end of their list go on past it. */
function leaveList(state: EditorState, run: Run, up: boolean): Transaction | null {
  const { parent: list, from, to, $in } = run;
  const { tr } = state;
  const items = Fragment.fromArray(list.children.slice(from, to + 1));
  const start = placeOf(run, from);
  const isAll = items.childCount === list.childCount;
  const listAt = $in.before();
  /** Takes the items out, with their list when nothing stays in it; returns where the place `pos` is then. */
  const take = (pos: number) => {
    if (isAll) tr.delete(listAt, listAt + list.nodeSize);
    else tr.delete(start, start + items.size);
    return tr.mapping.map(pos);
  };
  const outer = $in.node(-1);
  if (isItem(outer)) {
    // Beside the item they were under.
    const at = take(up ? $in.before(-1) : $in.after(-1));
    return follow(tr.insert(at, items), state, start, at);
  }
  const index = $in.index(-1);
  const holder: Run = { parent: outer, at: $in.start(-1), from: index, to: index, $in };
  const past = up ? index - 1 : index + 1;
  if (!canPass(holder, past, up)) return null;
  const neighbour = outer.child(past);
  const [before, after] = up ? [listAt - neighbour.nodeSize, listAt] : [listAt + list.nodeSize, listAt + list.nodeSize + neighbour.nodeSize];
  if (neighbour.type === list.type) {
    // On screen the two are one list: past the nearest item of the other one.
    const at = take(up ? after - 1 - neighbour.lastChild!.nodeSize : before + 1 + neighbour.firstChild!.nodeSize);
    return follow(tr.insert(at, items), state, start, at);
  }
  // Past the block, into the list of its kind that is there, or a new one.
  const next = outer.maybeChild(up ? past - 1 : past + 1);
  if (next?.type === list.type) {
    const at = take(up ? before - 1 : after + 1);
    return follow(tr.insert(at, items), state, start, at);
  }
  const at = take(up ? before : after);
  return follow(tr.insert(at, list.copy(items)), state, start, at + 1);
}

export const lineMoves = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-move-lines"),
      view: (view: EditorView) => {
        // Before a code block's own editor, which has keys of its own.
        const onKey = (event: KeyboardEvent) => {
          const up = pressed(event, "move-up");
          if ((!up && !pressed(event, "move-down")) || event.defaultPrevented) return;
          if ((event.target as Element).closest("input, textarea")) return;
          event.preventDefault();
          event.stopPropagation();
          const tr = view.editable ? moveLines(view.state, up) : null;
          if (tr) dispatchAlone(view, tr.scrollIntoView());
        };
        view.dom.addEventListener("keydown", onKey, true);
        return { destroy: () => view.dom.removeEventListener("keydown", onKey, true) };
      },
    }),
);
