// ⌘↓ and ⌘↑: the caret to the end and the start of the page (black-box BB-09).
//
// They were left to the browser, which moves the caret in the page's text
// as it is drawn. A code block is its own small editor inside the page
// (CodeMirror, in Crepe): when it ended the page (or started it, for ⌘↑),
// the caret went into its text without that editor getting the keyboard,
// so it was nowhere, and typing did nothing. ProseMirror puts the caret
// there instead, at the first or last place text can go (an image or a
// divider is selected whole, as the browser did it); a code block then
// takes the keyboard itself. Inside a code block, its own editor handles
// the keys.
//
// When the caret is there already, ProseMirror leaves the page as it is,
// which on a page focused without a caret left it without one (BB-14):
// placeCaret puts it on the page then.

import { Plugin, PluginKey, Selection } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { isPageEndKey, placeCaret } from "./focusCaret";

export const pageEnds = $prose(
  () =>
    new Plugin({
      key: new PluginKey("page-ends"),
      props: {
        handleKeyDown: (view, event) => {
          if (!isPageEndKey(event)) return false;
          const { doc } = view.state;
          view.dispatch(view.state.tr.setSelection(event.key === "ArrowDown" ? Selection.atEnd(doc) : Selection.atStart(doc)).scrollIntoView());
          placeCaret(view);
          return true;
        },
      },
    }),
);
