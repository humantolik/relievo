// What an edit changed, for the plugins that look after a page (housekeeping.ts,
// syntax/writable.ts). ProseMirror's nodes never change: an edit makes new ones for
// what it touched and leaves every other object as it was, moved ones included. So
// the page is compared by its objects, not by the places an edit names, which a
// change of formatting doesn't have. (BlockMD finds edited blocks the same way:
// github.com/RuiquanQiao/BlockMD, src/reconcile.js.)

import type { Node as ProseNode } from "@milkdown/kit/prose/model";

/** The page's top-level blocks that weren't there before, and what is in them; `visit` says whether to go into a block. */
export function eachChanged(before: ProseNode, now: ProseNode, visit: (node: ProseNode, pos: number) => boolean) {
  const were = new Set(before.children);
  now.forEach((block, pos) => {
    if (were.has(block)) return;
    if (visit(block, pos)) block.descendants((node, inside) => visit(node, pos + 1 + inside));
  });
}

/** The paragraphs, headings and other blocks of text that weren't there before, in their order. */
export function changedTextblocks(before: ProseNode, now: ProseNode): { node: ProseNode; pos: number }[] {
  const were = new Set<ProseNode>();
  eachChanged(now, before, (node) => {
    if (node.isTextblock) were.add(node);
    return !node.isTextblock;
  });
  const found: { node: ProseNode; pos: number }[] = [];
  eachChanged(before, now, (node, pos) => {
    if (node.isTextblock && !were.has(node)) found.push({ node, pos });
    return !node.isTextblock;
  });
  return found;
}
