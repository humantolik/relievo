// Where the person is before the search takes the keyboard, to go back there
// exactly: what had the keyboard, the caret or selection in it, and how far the
// page and the sidebar were scrolled.

import type { EditorView } from "@milkdown/kit/prose/view";

/** Remembers it; the function it gives back goes back there. `page`: the open
 * page's editor, if any. */
export function rememberWhere(page: EditorView | null): () => void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Something of the page's that may be gone by then, as a block's menu: it
  // would have given the keyboard back to the page.
  const inPage = active !== null && (page?.dom.parentElement?.contains(active) ?? false);
  const scrolled = Array.from(document.querySelectorAll(".editor-pane, .tree"), (el) => [el, el.scrollTop, el.scrollLeft] as const);
  return () => {
    if (active && active.isConnected && active !== document.body) {
      // The page's editor knows its caret, and puts it back with the focus; a
      // code block in it is an editor of its own, which does too, and so does
      // a field.
      if (page && !page.isDestroyed && active === page.dom) page.focus();
      else active.focus({ preventScroll: true });
    } else if (inPage && page && !page.isDestroyed) page.focus();
    for (const [el, top, left] of scrolled) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  };
}
