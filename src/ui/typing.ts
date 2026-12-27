// When the person last typed, wherever the keyboard is: an operation that takes a while
// neither asks nor tells under their fingers, and a plan made of what they type waits
// until they pause.

let last = -Infinity;
const note = (e: Event) => {
  if (e instanceof KeyboardEvent && (e.metaKey || e.ctrlKey || !([...e.key].length === 1 || ["Enter", "Backspace", "Delete", "Process"].includes(e.key)))) return;
  last = performance.now();
};
if (typeof window !== "undefined") {
  // (`input`: dictated, or by an input method. A key the editor handles gives none.)
  for (const type of ["keydown", "input"]) window.addEventListener(type, note, true);
}

/** Whether anything was typed after `at` (performance.now()): not the Enter itself
 * that asked for something at that moment. */
export const typedSince = (at: number) => last > at;

/** Waits until nothing was typed for `ms`. */
export async function pauseInTyping(ms: number): Promise<void> {
  for (let left; (left = last + ms - performance.now()) > 0; ) await new Promise((resolve) => setTimeout(resolve, left));
}
