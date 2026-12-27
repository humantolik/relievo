// A key acts where the caret is, also when the editor hasn't heard of the caret's
// last move yet.
//
// An arrow key moves the caret in the browser, and ProseMirror hears of it a moment
// later, by a `selectionchange` event that waits its turn. Until then ProseMirror's
// own place for the caret is the old one, and two things went by it (found by two
// tests that failed about once in six full runs, 2026-12-23; a person meets it
// when keys come faster than a busy page takes them, a key held down on a long
// page, say):
//
// 1. The next key. What ProseMirror or a plugin does itself for a key (Backspace at
//    a line's start, Enter, an arrow over a line's end) is done at its own place: ←
//    and then Backspace took the letter the caret had just left.
// 2. The page getting the keyboard back (after ↓ out of a code block). Twenty
//    milliseconds after that, ProseMirror puts its own caret on the page if the
//    page's differs, in case the browser misplaced it: ⌘→ pressed meanwhile was
//    undone, and what was typed next went to the line's start.
//
// So before a key is handled, and before ProseMirror looks after a focus, a move
// it hasn't read is read: by ProseMirror's own reading (`domObserver.flush`), the
// same call the waiting event would make. Nothing is done while a word is being
// composed, and nothing when there is no move to read, which is nearly always.

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/** What of ProseMirror's view is used here and isn't in its types (its version is
 * pinned: package.json). */
interface Reading {
  domObserver?: { flush(): void; currentSelection: { eq(range: unknown): boolean } };
  domSelectionRange?: () => unknown;
}

/** How long ProseMirror waits after a focus before it looks at the caret
 * (`handlers.focus` in prosemirror-view). */
const AFTER_FOCUS_MS = 20;

/** Reads a move of the caret that ProseMirror hasn't heard of. */
export function readCaret(view: EditorView) {
  const { domObserver, domSelectionRange } = view as unknown as Reading;
  if (!domObserver || !domSelectionRange || view.isDestroyed || view.composing || !view.hasFocus()) return;
  if (domObserver.currentSelection.eq(domSelectionRange.call(view))) return;
  domObserver.flush();
}

export const caretInTime = $prose(
  () =>
    new Plugin({
      key: new PluginKey("caret-in-time"),
      view: (view) => {
        const doc = view.dom.ownerDocument;
        /** Keys the page has heard: a caret that moved after one was moved by the person. */
        let keys = 0;
        const onKey = () => void keys++;
        // Heard before ProseMirror hears it (the document first, then the page), so
        // this wait ends right before its own of the same length.
        const onFocus = (event: FocusEvent) => {
          if (event.target !== view.dom) return;
          const before = keys;
          setTimeout(() => keys !== before && readCaret(view), AFTER_FOCUS_MS);
        };
        view.dom.addEventListener("keydown", onKey, true);
        doc.addEventListener("focus", onFocus, true);
        return {
          destroy: () => {
            view.dom.removeEventListener("keydown", onKey, true);
            doc.removeEventListener("focus", onFocus, true);
          },
        };
      },
      props: {
        handleDOMEvents: {
          // (Before ProseMirror's own handling of the key, and every plugin's.)
          keydown: (view, event) => {
            if (!event.isComposing && event.keyCode !== 229) readCaret(view);
            return false;
          },
        },
      },
    }),
);
