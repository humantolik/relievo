// Knows whether the person just did something (typed, pasted, clicked,
// dragged...). Editor changes that don't follow such an action, like the
// ones Milkdown makes by itself while loading, must not count as edits.

import { isAPersons } from "./pressAfterDrag";

const INTENT_EVENTS = [
  "keydown",
  "beforeinput",
  "input",
  "compositionend",
  "paste",
  "cut",
  "drop",
  "dragend",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "touchend",
  "change",
] as const;

/**
 * Edits normally land in the same event or a few milliseconds after it
 * (IME composition, the browser's input pipeline). The window is generous;
 * the other checks in `isUserEditTransaction` keep plugin housekeeping out.
 */
export const INTENT_WINDOW_MS = 1500;

export class UserIntent {
  #last = Number.NEGATIVE_INFINITY;
  /** Whether what the last input does may still be going on: it is one task with the
   * event, and a long text pasted is read for longer than the window. */
  #handling = false;
  #doc: Document;

  constructor(doc: Document) {
    this.#doc = doc;
    for (const type of INTENT_EVENTS) doc.addEventListener(type, this.#onEvent, true);
  }

  #onEvent = (e: Event) => {
    // Only real input from the person; script-made events don't count.
    if (!isAPersons(e)) return;
    this.#last = performance.now();
    if (this.#handling) return;
    this.#handling = true;
    setTimeout(() => {
      // (Not after `reset`.)
      if (this.#handling) this.#last = performance.now();
      this.#handling = false;
    });
  };

  /** Counts as input now: used when something the person started (an image
   * upload) finishes later and changes the page. */
  touch() {
    this.#last = performance.now();
  }

  /** Forget earlier input, e.g. the click that opened the page. */
  reset() {
    this.#last = Number.NEGATIVE_INFINITY;
    this.#handling = false;
  }

  isRecent(): boolean {
    return this.#handling || performance.now() - this.#last <= INTENT_WINDOW_MS;
  }

  dispose() {
    for (const type of INTENT_EVENTS) this.#doc.removeEventListener(type, this.#onEvent, true);
  }
}
