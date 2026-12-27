// The first press after a drag is a press like any other.
//
// WebKit tells of a drag's end with `dragend` alone: no `pointerup`, no `pointercancel`.
// It then takes the button for still held, and sends no `pointerdown` for the next press,
// only its `mousedown`. Whatever listens for a press by `pointerdown` (a task's box, the
// block's handle and its `+`, a table's buttons, a menu that closes) heard nothing of that
// one: a block dragged, taken back and dragged again selected text instead, and a box
// clicked right after a drag stayed as it was. It is sent here, once, before the
// `mousedown`; and as with a real one, `preventDefault` on it keeps the `mousedown` from
// coming. Where the webview does send it, nothing is done.
//
// It is the drag's start that is listened for: its end is told to the element that was
// dragged, and when the drop took that one out of the page (a photo that changes its place
// in a grid), nobody hears of it.

const heard = new WeakSet<Window>();
const told = new WeakSet<Event>();

/** Whether a person did it: a script's event is nobody's, but for the presses told here. */
export const isAPersons = (e: Event) => e.isTrusted || told.has(e);

/** Has a window tell of every press, also the first one after a drag. */
export function tellPressesAfterDrag(view: Window) {
  if (heard.has(view)) return;
  heard.add(view);
  let dragged = false;
  view.addEventListener("dragstart", () => void (dragged = true), true);
  view.addEventListener("pointerdown", () => void (dragged = false), true);
  view.addEventListener(
    "mousedown",
    (e) => {
      if (!dragged || !(e.target instanceof Element)) return;
      dragged = false;
      const { clientX, clientY, screenX, screenY, button, buttons, detail, shiftKey, ctrlKey, altKey, metaKey } = e;
      const press = new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, composed: true, view, pointerId: 1, pointerType: "mouse", isPrimary: true,
        clientX, clientY, screenX, screenY, button, buttons, detail, shiftKey, ctrlKey, altKey, metaKey,
      });
      told.add(press);
      if (e.target.dispatchEvent(press)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}
