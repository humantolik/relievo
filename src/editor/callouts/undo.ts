// One command, one undo step (Phase 4): what the callouts' menu, keys and
// buttons change is taken back by one ⌘Z, and nothing typed around it with it.

import type { Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

/** prosemirror-history's `closeHistory`, by its key's name: its entry point
 * isn't among those Vite bundles ahead (vite.config.ts). This transaction
 * starts an undo step of its own. */
export const newUndoStep = (tr: Transaction): Transaction => tr.setMeta("closeHistory$", true);

/** Dispatches a command so that one undo takes back all of it and nothing else: not what was typed right before or after it. */
export function dispatchAlone(view: EditorView, tr: Transaction) {
  view.dispatch(newUndoStep(tr));
  view.dispatch(newUndoStep(view.state.tr));
}
