// Backspace and Delete in lists (tester 1, findings 3 and 16).
//
// - Backspace in an empty item takes the item away, with the caret at the end of
//   the text above it. ProseMirror's own way there was four presses, with a
//   stray empty bullet, and an empty line inside the item above, in between.
// - Backspace in an empty line between two lists of one kind makes them one list
//   again. The block handle's `+` puts such a line into the middle of a list;
//   taken out again, it left the list in pieces, with other bullets in the file.
// - Delete at the start of an item's text takes the character after the caret,
//   as anywhere else. Milkdown has it do what Backspace does there: join the item
//   to the one above.
// The first item of a list, and an item with something in it, stay with
// ProseMirror's own Backspace.

import { chainCommands, joinForward, selectNodeForward } from "@milkdown/kit/prose/commands";
import { Selection, TextSelection, type Command, type EditorState } from "@milkdown/kit/prose/state";
import { $useKeymap } from "@milkdown/kit/utils";

/** The caret, when it is all that is selected and at the start of its line. */
function atLineStart({ selection }: EditorState) {
  if (!(selection instanceof TextSelection) || !selection.empty || selection.$from.parentOffset !== 0) return null;
  return selection.$from;
}

const removeEmptyItem: Command = (state, dispatch) => {
  const $at = atLineStart(state);
  if (!$at || $at.depth < 3 || $at.parent.content.size > 0) return false;
  const [item, depth] = [$at.node(-1), $at.depth - 1];
  if (item.type.name !== "list_item" || item.childCount > 1) return false;
  // The first item of a list at the page's top level becomes a line of text.
  const alone = $at.node(depth - 1).childCount === 1;
  if ($at.index(depth - 1) === 0 && $at.node(depth - 2).type.name !== "list_item") return false;
  const from = alone ? $at.before(depth - 1) : $at.before(depth);
  const tr = state.tr.delete(from, alone ? $at.after(depth - 1) : $at.after(depth));
  const above = Selection.findFrom(tr.doc.resolve(from), -1, true);
  if (!above) return false;
  dispatch?.(tr.setSelection(above).scrollIntoView());
  return true;
};

/** The empty line a page starts with: there is nothing above to go to, so nothing
 * happened (tester 6), while the file kept a `<br />` for it. */
const removeFirstLine: Command = (state, dispatch) => {
  const $at = atLineStart(state);
  if (!$at || $at.depth !== 1 || $at.index(0) > 0 || $at.parent.type.name !== "paragraph" || $at.parent.content.size > 0 || state.doc.childCount < 2) return false;
  const tr = state.tr.delete(0, $at.after());
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(0), 1)).scrollIntoView());
  return true;
};

const joinLists: Command = (state, dispatch) => {
  const $at = atLineStart(state);
  if (!$at || $at.depth < 1 || $at.parent.type.name !== "paragraph" || $at.parent.content.size > 0) return false;
  const [parent, index] = [$at.node(-1), $at.index(-1)];
  const [above, below] = [parent.maybeChild(index - 1), parent.maybeChild(index + 1)];
  if (!above || above.type !== below?.type || !["bullet_list", "ordered_list"].includes(above.type.name)) return false;
  const from = $at.before();
  const tr = state.tr.delete(from, $at.after()).join(from);
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(from), -1)).scrollIntoView());
  return true;
};

const deleteAhead: Command = (state, dispatch, view) => {
  const $at = atLineStart(state);
  if (!$at || $at.depth < 2 || $at.node(-1).type.name !== "list_item") return false;
  const next = $at.parent.firstChild;
  if (!next) return chainCommands(joinForward, selectNodeForward)(state, dispatch, view);
  // One character as a person sees it (an emoji of several parts is one).
  const [first] = next.isText ? new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(next.text!) : [];
  dispatch?.(state.tr.delete($at.pos, $at.pos + (first ? first.segment.length : next.nodeSize)).scrollIntoView());
  return true;
};

export const listKeys = $useKeymap("relievoListKeymap", {
  Backspace: { shortcuts: "Backspace", priority: 100, command: () => chainCommands(removeEmptyItem, removeFirstLine, joinLists) },
  Delete: { shortcuts: "Delete", priority: 100, command: () => deleteAhead },
});
