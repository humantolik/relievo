// The window shows the app and nothing else: the webview's own menu, a link or
// a dropped file mustn't load something in its place (or the app afresh, which
// forgets where the person was). What gets past this is refused in Rust
// (src-tauri/src/stay.rs).

import { useEffect } from "react";

const elementOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null;

/** Whether text can be typed or dropped at `target`. */
const takesText = (target: HTMLElement) => target.isContentEditable || target.matches("textarea, input:not([type=file])");

/** Whether the webview's own right-click menu is of use at `target`: in text,
 * for cut, copy, paste and spelling; a page that can't be changed has at least
 * its selected text to copy. Elsewhere, and on a link or a picture, it offers to
 * load things in the window. (The page can only take the whole menu away, not
 * some of its items.) */
function hasUseForMenu(target: HTMLElement): boolean {
  if (target.closest("a, img")) return false;
  if (takesText(target)) return true;
  return target.closest(".ProseMirror") !== null && document.getSelection()?.isCollapsed === false;
}

export function useStayInApp() {
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = elementOf(e.target);
      if (!target || !hasUseForMenu(target)) e.preventDefault();
    };
    // On the window, after the editor: only what nothing took.
    const onClick = (e: MouseEvent) => {
      if (elementOf(e.target)?.closest("a[href]")) e.preventDefault();
    };
    const onDrag = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      const target = elementOf(e.target);
      // Text dropped into a field is typed there; a file never is.
      if (target && takesText(target) && !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("click", onClick);
    window.addEventListener("auxclick", onClick);
    window.addEventListener("dragover", onDrag);
    window.addEventListener("drop", onDrag);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("click", onClick);
      window.removeEventListener("auxclick", onClick);
      window.removeEventListener("dragover", onDrag);
      window.removeEventListener("drop", onDrag);
    };
  }, []);
}
