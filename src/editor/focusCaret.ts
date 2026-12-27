// A key pressed on a page that has the focus but no caret acts where
// ProseMirror's caret is (black-box BB-14).
//
// When the page itself is focused (Tab, the accessibility focus), WebKit
// puts a caret at the first place in it where text can go, and finds none
// when the page starts with a numbered list item or a code block (its own
// small editor, CodeMirror, in Crepe). The page then had the focus and no
// caret: the arrow keys and typing did nothing. ProseMirror's own focus
// handler puts its caret on the page only when the page's selection differs
// from the one it last saw, and at the first focus both are empty; ⌘↑ didn't
// help either, as ProseMirror's caret was at the start already.
//
// So before a key acts, a missing caret is put where ProseMirror has it
// (into a code block's own editor when it is there, which then takes the
// keyboard). Shortcuts (⌘ or Ctrl with a key other than an arrow) are left
// as they were: ⌘A still selects the whole page. ⌘↑ and ⌘↓ are
// pageEnds.ts's: it moves the caret and then puts it on the page the same
// way. Nothing is done at the focus itself: a page that starts with a code
// block would hand the keyboard to the code block there, and ⌘↓ would then
// end in the code, not at the end of the page (BB-09).
//
// The other way round, a code block or a field of the page that has the
// keyboard can be taken away (undo of the block): the browser then gives it to
// nothing, and redo did nothing until a click. The page takes it back.

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/** ⌘↓ or ⌘↑, nothing else held: pageEnds.ts's keys. */
export function isPageEndKey(event: KeyboardEvent): boolean {
  return (event.key === "ArrowDown" || event.key === "ArrowUp") && event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey;
}

/** Keys that don't act at the caret: a modifier pressed alone (the ⌘ of
 * ⌘↓ among them; ⌘ and Ctrl alone count as shortcuts too, as their own
 * keydown has them held), Tab and Shift+Tab, which move the focus on (into a
 * code block's editor first, they would stay in the page), and Escape. */
const NO_CARET = new Set(["Meta", "Shift", "Alt", "Control", "CapsLock", "Fn", "FnLock", "Hyper", "Super", "Symbol", "SymbolLock", "OS", "Tab", "Escape"]);

/** A shortcut: ⌘ or Ctrl held with a key other than an arrow. It acts as it
 * did before BB-14's fix: ⌘A selects the whole page. With the caret put on
 * the page first, a page that starts with a code block handed the keyboard
 * to the code block in the middle of the key, so ⌘A selected nothing there
 * (the review of branch bb14-keys). ⌘← and ⌘→ act at the caret, so they
 * still put it there. */
function isShortcut(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.key.startsWith("Arrow");
}

/** The page has the focus and no caret in it. */
function caretMissing(view: EditorView): boolean {
  if (view.isDestroyed || !view.editable || !view.hasFocus()) return false;
  const selection = view.dom.ownerDocument.getSelection();
  return !selection || selection.rangeCount === 0 || !view.dom.contains(selection.anchorNode);
}

/** Puts ProseMirror's caret on the page when the page has the focus and no caret. */
export function placeCaret(view: EditorView) {
  // ProseMirror's focus() writes its selection to the page, whether it
  // changed or not.
  if (caretMissing(view)) view.focus();
}

export const focusCaret = $prose(
  () =>
    new Plugin({
      key: new PluginKey("focus-caret"),
      view: (view) => {
        /** Whether something inside the page has the focus; the browser says nothing when that is taken away. */
        let inside = false;
        const onFocus = (event: FocusEvent) => (inside = event.type === "focusin" && event.target !== view.dom);
        view.dom.addEventListener("focusin", onFocus);
        view.dom.addEventListener("focusout", onFocus);
        return {
          update: () => {
            const { activeElement, body } = view.dom.ownerDocument;
            if (!inside || (activeElement && activeElement !== body)) return;
            inside = false;
            view.focus();
          },
          destroy: () => {
            view.dom.removeEventListener("focusin", onFocus);
            view.dom.removeEventListener("focusout", onFocus);
          },
        };
      },
      props: {
        handleKeyDown: (view, event) => {
          if (!NO_CARET.has(event.key) && !isShortcut(event) && !isPageEndKey(event)) placeCaret(view);
          return false;
        },
      },
    }),
);
