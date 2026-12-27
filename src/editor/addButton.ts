// The block handle's `+` adds a line only when it was pressed.
//
// Crepe's `+` adds on any pointerup over it, wherever the press began. The
// handle sits in the margin of the line under the mouse, so text selected with
// the mouse from right to left, past the start of its line, let go of the
// button right there: an empty block came into the page (into a list, between
// its items) and the `/` menu opened. A release on the `+` now reaches it only
// when the press was on it too, as for any button.

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

const addButtonOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest(".milkdown-block-handle .operation-item:first-child") : null;

export const addButton = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-add-button"),
      view: (view) => {
        const doc = view.dom.ownerDocument;
        let pressed: Element | null = null;
        const onDown = (e: Event) => (pressed = addButtonOf(e.target));
        // On the document, in the capture phase: a press may begin anywhere,
        // and the button's own listener comes after.
        const onUp = (e: Event) => {
          const button = addButtonOf(e.target);
          if (button && button !== pressed) e.stopPropagation();
          pressed = null;
        };
        doc.addEventListener("pointerdown", onDown, true);
        doc.addEventListener("pointerup", onUp, true);
        return {
          destroy: () => {
            doc.removeEventListener("pointerdown", onDown, true);
            doc.removeEventListener("pointerup", onUp, true);
          },
        };
      },
    }),
);
