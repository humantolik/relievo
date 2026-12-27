// Whether a list is tight or loose, read from the source (gap 53).
//
// remark gets it wrong inside a quote or callout: in `> - a\n> - b\n>\n> * c`
// the blank `>` line before the second list counts as part of the first, so
// that list is read as loose (`spread: true`), although the same lines at the
// top level read as tight. Milkdown keeps `spread`, and a save writes
// `> - a\n>\n> - b`. Here `spread` is worked out again from the source, the
// way remark does it at the top level:
// - a list is spread when a blank line separates two of its items;
// - a list item is spread when a blank line separates two of its blocks.
// A blank line is one with nothing but spaces and the markers of the quotes
// the list is in. A blank line after the last item or block doesn't count,
// nor does one inside a nested list or quote (that one's own `spread` says
// it): a `>` line with more markers continues a quote inside the item
// (`* a\n  > b\n  >\n* c` is tight; black-box BB-08).
//
// The round-trip comparator (src/test/mdast.ts) reads lists the same way.
//
// Writing: where the blocks of a tight item need an empty line between them is
// emptyBlocks.ts's (`joinInTightItems`).
//
// Pasting: what is cut from an item's nested list on into the blocks below that
// list has the item without its own line. ProseMirror threw on it, and nothing came.

import { Fragment, Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import type { Syntax } from "./types";

/** The part of an mdast node used here (the comparator's trees have no line numbers). */
type Node = {
  type: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  spread?: unknown;
};

/** A line with nothing but spaces and quote markers. */
const BLANK_LINE = /^[ \t>]*\r?$/;

/** Whether `line` is blank inside `quotes` quotes: one more marker and it's a line of a quote further in. */
const blankIn = (line: string, quotes: number) => BLANK_LINE.test(line) && line.split(">").length - 1 <= quotes;

/** Where a node's last content ends: trailing blank lines a container took in don't count. */
function contentEnd(node: Node): number | undefined {
  const last = node.children?.at(-1);
  return last ? contentEnd(last) : node.position?.end.offset;
}

/** Whether a blank line (inside `quotes` quotes) separates any two neighbors in `nodes`. */
function blankBetween(nodes: Node[], source: string, quotes: number): boolean | undefined {
  for (let i = 1; i < nodes.length; i++) {
    const from = contentEnd(nodes[i - 1]);
    const to = nodes[i].position?.start.offset;
    if (from === undefined || to === undefined) return undefined;
    // The whole lines between the two: not the end of the one, nor the start of the other.
    if (source.slice(from, to).split("\n").slice(1, -1).some((line) => blankIn(line, quotes))) return true;
  }
  return false;
}

/** Sets `spread` on every list and list item in `tree` from `source`, the text it was parsed from. */
export function spreadFromSource(tree: Node, source: string): void {
  const visit = (node: Node, quotes: number) => {
    if (node.type === "list" || node.type === "listItem") {
      // Nodes without a position (made by another step) keep what they have.
      const spread = blankBetween(node.children ?? [], source, quotes);
      if (spread !== undefined) node.spread = spread;
    }
    node.children?.forEach((child) => visit(child, quotes + (node.type === "blockquote" ? 1 : 0)));
  };
  visit(tree, 0);
}

function remarkListSpread() {
  return (tree: Node, file: { value?: unknown }) => {
    if (typeof file.value === "string") spreadFromSource(tree, file.value);
  };
}

/** `slice` with an empty line where an item in it, cut off at its start, holds more than one block and no line of its own. */
function withItsLine({ content, openStart, openEnd }: Slice): Slice {
  const item = content.childCount === 1 && openStart > 0 && openEnd > 0 ? content.firstChild! : null;
  if (!item || item.isTextblock || item.isLeaf) return new Slice(content, openStart, openEnd);
  const inside = withItsLine(new Slice(item.content, openStart - 1, openEnd - 1));
  const line = item.type.name === "list_item" && inside.content.childCount > 1 ? item.type.contentMatch.fillBefore(inside.content) : null;
  // What was open further in stays whole below that line, which is open now.
  return line?.size
    ? new Slice(Fragment.from(item.copy(line.append(inside.content))), 2, openEnd)
    : new Slice(Fragment.from(item.copy(inside.content)), inside.openStart + 1, openEnd);
}

const pastedItems = $prose(() => new Plugin({ key: new PluginKey("relievo-pasted-items"), props: { transformPasted: withItsLine } }));

export const listSpread: Syntax = {
  name: "list spread",
  remark: [remarkListSpread],
  milkdown: [pastedItems],
};
