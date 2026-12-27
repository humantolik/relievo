// ⇧⇥ in an ordinary line (tester 4, finding 4): where no list, table or column takes it,
// it takes back what Tab put at the line's start, and does nothing else. The browser
// moved the keyboard to whatever stands before the text, the page's title, and the next
// words renamed the page. The keyboard's way to the title is F2 (App.tsx).

import { TextSelection, type Command } from "@milkdown/kit/prose/state";
import { $useKeymap } from "@milkdown/kit/utils";
import { keysOf } from "../lib/shortcuts";

/** As much as Tab puts there (Milkdown's indent). */
const INDENT = /^(?: {1,4}|\t)/;

const outdentLine: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if (!(state.selection instanceof TextSelection) || $from.parent.type.spec.code) return true;
  let start = $from.start();
  $from.parent.forEach((child, offset) => {
    if (child.type.name === "hardbreak" && $from.start() + offset < $from.pos) start = $from.start() + offset + child.nodeSize;
  });
  const first = state.doc.nodeAt(start);
  const indent = first?.isText ? INDENT.exec(first.text!) : null;
  if (indent) dispatch?.(state.tr.delete(start, start + indent[0].length));
  return true;
};

export const outdentKey = $useKeymap("relievoOutdentKeymap", {
  // After every other one's.
  OutdentLine: { shortcuts: keysOf("outdent"), priority: 1, command: () => outdentLine },
});
