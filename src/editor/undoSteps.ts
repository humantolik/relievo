// Undo in steps a person made (tester 1, finding 16).
//
// ProseMirror joins changes less than half a second apart into one step, so
// someone who types without a pause got one step however long they typed: one ⌘Z
// took 25 seconds of writing back. Now a step also ends where a line does
// (Enter), and at the start of a word once it has lasted three seconds.
//
// Undo and redo also scroll to the caret. After a box was ticked far below it
// (or a picture resized), that jumped away from what was undone: such a change
// doesn't move the caret, so the page now stays, or scrolls to the thing itself
// when it is out of view.

import { closeHistory, isHistoryTransaction, redo, redoNoScroll, undo, undoNoScroll } from "@milkdown/kit/prose/history";
import { Plugin, PluginKey, type Command, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { AttrStep, ReplaceStep, type Step } from "@milkdown/kit/prose/transform";
import { $prose, $useKeymap } from "@milkdown/kit/utils";
import { keysOf } from "../lib/shortcuts";

/** The longest a step lasts, to the next word. */
const STEP_MS = 3000;
/** A pause this long ends a step (prosemirror-history's own). */
const PAUSE_MS = 500;

/** Marks a change the app makes with someone's edit: ⌘Z takes back both. (What a
 * plugin appends is only told from an edit once it went through here.) */
export const PART_OF_EDIT = "relievoPartOfEdit";

/** Whether `step` splits a line in two. */
const splits = (step: Step) => step instanceof ReplaceStep && step.slice.openStart > 0 && step.slice.openEnd > 0;

/** Whether `step` types the first character of a word. */
function startsWord(step: Step, { doc }: EditorState): boolean {
  if (!(step instanceof ReplaceStep) || !/^\S/.test(step.slice.content.firstChild?.text ?? "")) return false;
  const $at = doc.resolve(step.from);
  return $at.parentOffset === 0 || /\s$/.test(doc.textBetween($at.pos - 1, $at.pos, "\n", "￼"));
}

export const undoSteps = $prose(() => {
  let since = 0;
  let last = 0;
  return new Plugin({
    key: new PluginKey("relievo-undo-steps"),
    // The one place that sees a change before the undo history does.
    filterTransaction: (tr, state) => {
      if (!tr.docChanged || tr.getMeta("addToHistory") === false || tr.getMeta("appendedTransaction") || tr.getMeta(PART_OF_EDIT) || isHistoryTransaction(tr)) return true;
      const step = tr.steps[0];
      if (tr.time - last > PAUSE_MS) since = tr.time;
      else if (splits(step) || (tr.time - since > STEP_MS && startsWord(step, state))) {
        closeHistory(tr);
        since = tr.time;
      }
      last = tr.time;
      return true;
    },
  });
});

/** Undo or redo: `still`, without scrolling, for a change that moved no text. */
const stepBack =
  (scrolling: Command, still: Command): Command =>
  (state, dispatch, view) => {
    let made: Transaction | null = null;
    if (!still(state, (tr) => (made = tr))) return false;
    if (!dispatch) return true;
    const steps = (made as unknown as Transaction).steps;
    if (!steps.length || !steps.every((step) => step instanceof AttrStep)) return scrolling(state, dispatch, view);
    dispatch(made as unknown as Transaction);
    const thing = view?.nodeDOM((steps[0] as AttrStep).pos);
    if (thing instanceof Element) thing.scrollIntoView({ block: "nearest" });
    return true;
  };

export const undoKeys = $useKeymap("relievoUndoKeymap", {
  Undo: { shortcuts: keysOf("undo"), priority: 100, command: () => stepBack(undo, undoNoScroll) },
  Redo: { shortcuts: keysOf("redo"), priority: 100, command: () => stepBack(redo, redoNoScroll) },
});
