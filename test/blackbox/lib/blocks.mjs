// What a drag may do to a page: change the order of its blocks, nothing
// else. Judged twice: on the file's own lines (the same lines must come
// back, byte for byte), and by meaning (markdown-it, lib/meaning.mjs): the
// page must mean what the page with that one block moved means, so two
// paragraphs joined into one, a list made loose or an image glued onto a
// paragraph (each keeps every line) are seen too.

import { compareMeaning } from "./meaning.mjs";

/** A page's non-blank lines, sorted: what must stay the same through a drag. */
export const lineBag = (text) => text.split("\n").filter((l) => l.trim() !== "").sort();

/** Lines in one bag and not in the other (each line counted). */
export function bagDiff(a, b) {
  const count = new Map();
  for (const l of a) count.set(l, (count.get(l) || 0) + 1);
  for (const l of b) count.set(l, (count.get(l) || 0) - 1);
  const lost = [];
  const gained = [];
  for (const [l, n] of count) {
    for (let i = 0; i < n; i++) lost.push(l);
    for (let i = 0; i < -n; i++) gained.push(l);
  }
  return { lost, gained };
}

/** The page the block drags start from, and what each drag asks for: the
 * same page with one block moved (drag.bb.mjs). */
export const DRAG_PAGE =
  "First paragraph alpha.\n\nSecond paragraph beta.\n\n- item one\n- item two\n- item three\n\n![pic](./pic.png)\n\nLast paragraph gamma.\n";
export const DRAGGED = {
  // "Second paragraph beta." dropped above "First paragraph alpha.".
  paragraph: "Second paragraph beta.\n\nFirst paragraph alpha.\n\n- item one\n- item two\n- item three\n\n![pic](./pic.png)\n\nLast paragraph gamma.\n",
  // "- item three" dropped above "- item one", the list still tight.
  listItem: "First paragraph alpha.\n\nSecond paragraph beta.\n\n- item three\n- item one\n- item two\n\n![pic](./pic.png)\n\nLast paragraph gamma.\n",
  // The image dropped above "First paragraph alpha.".
  image: "![pic](./pic.png)\n\nFirst paragraph alpha.\n\nSecond paragraph beta.\n\n- item one\n- item two\n- item three\n\nLast paragraph gamma.\n",
};

/** Findings ({ harm, what }) for a page that was `before` and is `now`
 * after a drag that asked for `want`. */
export function judgeBlockDrag(before, now, want) {
  const { lost, gained } = bagDiff(lineBag(before), lineBag(now));
  if (lost.length || gained.length)
    return [{ harm: lost.length ? "loses data" : "changes meaning", what: `the page's lines changed, not only their order (lost ${JSON.stringify(lost)}, gained ${JSON.stringify(gained)}):\n${now}` }];
  const m = compareMeaning(want, now);
  if (m) return [{ harm: "changes meaning", what: `the page isn't the page the drop asked for (blocks joined, split, made loose, or in another order): ${JSON.stringify(m).slice(0, 300)}\n${now}` }];
  return [];
}
