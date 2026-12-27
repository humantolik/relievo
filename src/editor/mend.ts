// What is copied starts and ends in the middle of things: a list item without its own
// line, above its nested list. ProseMirror fills that in for what it opens to join the
// text around it. What a paste puts in whole (callouts/paste.ts, syntax/cellBreaks.ts)
// needs the same, or the page holds what no page can, and a later edit of it throws.

import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";

/** `node`, at one end of what was copied, with what its kind can't be without where it was cut off
 * (a list item's own line above its nested list). `openStart` and `openEnd`: how many nodes stay open there. */
function mended(node: ProseNode, openStart: number, openEnd: number): ProseNode {
  if (node.isTextblock || node.isLeaf) return node;
  const last = node.childCount - 1;
  let content = Fragment.fromArray(node.children.map((child, i) => (i === 0 || i === last ? mended(child, i === 0 ? openStart - 1 : 0, i === last ? openEnd - 1 : 0) : child)));
  if (openStart <= 0) content = (node.type.contentMatch.fillBefore(content) ?? Fragment.empty).append(content);
  if (openEnd <= 0) content = content.append(node.type.contentMatch.matchFragment(content)?.fillBefore(Fragment.empty, true) ?? Fragment.empty);
  return node.copy(content);
}

/** `content` as a slice open that deep, its other nodes whole. */
export function mend(content: Fragment, openStart: number, openEnd: number): Slice {
  const last = content.childCount - 1;
  const nodes = content.content.map((node, i) => (i === 0 || i === last ? mended(node, i === 0 ? openStart : 0, i === last ? openEnd : 0) : node));
  return new Slice(Fragment.fromArray(nodes), openStart, openEnd);
}
