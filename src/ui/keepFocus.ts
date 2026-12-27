import type { MouseEvent } from "react";

/** For the mousedown of what holds the window's own buttons: a press on one
 * leaves the focus where it is, the caret in the page above all. WebKit gives a
 * clicked button no focus but takes it from the page all the same, and what was
 * typed next went nowhere. */
export function keepFocus(e: MouseEvent) {
  const button = e.target instanceof Element ? e.target.closest("button") : null;
  // (The editor's own buttons are the editor's.)
  if (button && !button.closest(".editor-host")) e.preventDefault();
}
