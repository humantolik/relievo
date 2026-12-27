// Finding callouts in the editor's document. A callout is a `blockquote`
// whose first block (its header: a paragraph, or a setext heading) starts
// with the verbatim atom of kind `callout` (syntax/callouts.ts) holding a
// marker Obsidian reads (marker.ts), followed by what Obsidian needs after
// it: nothing, a line break that is a line ending in the file (a soft break,
// or one written with spaces), or plain text that starts with whitespace.
// `> [!note]x`, `> [!note]\` over a line, `> [!]` and `> \[!note]` stay plain
// quotes, as Obsidian shows them.
//
// The header's title runs from right after the marker to its first line
// break, which ends the title line in the file whatever its kind (a soft
// break, `\` or spaces), or to the header's end. What follows that break is
// the header's remaining body: the first body line, which Markdown joins to
// the title's paragraph (`> [!card]+ Title⏎> Body`).
//
// What of a callout a person sees, which the look, the caret and the keys must
// agree on, is at the end: whether its title is empty, whether it has a row,
// where its text starts, and what an empty one is called.
//
// Nothing here changes the document. Positions are ProseMirror positions in
// the document given.

import type { Node as ProseNode, ResolvedPos } from "@milkdown/kit/prose/model";
import { parseMarker, type Marker } from "./marker";

export interface Callout {
  /** The callout's `blockquote`. */
  node: ProseNode;
  /** Right before the quote. */
  pos: number;
  /** The quote's first block: a paragraph, or a heading (a setext header). */
  header: ProseNode;
  /** Right before the header (`pos + 1`). */
  headerPos: number;
  /** The marker atom, the header's first child (a `verbatim` node, `kind: "callout"`). */
  marker: ProseNode;
  /** Right before the marker (`headerPos + 1`); `markerPos + 1` is right after it. */
  markerPos: number;
  /** What the marker says. */
  parsed: Marker;
  /** Where the title starts: right after the marker. */
  titleFrom: number;
  /** Where the title ends: right before `titleBreak`, or at `headerEnd`. Equal to `titleFrom` when the title is empty. */
  titleTo: number;
  /** Right before the line break that ends the title (the header's first `hardbreak`), or null when the header is one line. */
  titleBreak: number | null;
  /** Where the header's remaining body starts, right after `titleBreak` (it may be empty); null without one. */
  bodyFrom: number | null;
  /** The end of the header's content (right before its closing token). */
  headerEnd: number;
  /** How many callouts this one is inside: 0 for one that isn't in any. */
  depth: number;
}

/** Whether what follows the marker lets Obsidian read it as a callout (`(?:\s|$)` after the `]` or sign). */
function leavesRoom(next: ProseNode | null): boolean {
  if (!next) return true;
  if (next.type.name === "hardbreak") return next.attrs.isInline === true || Boolean(next.attrs.spaces);
  return next.isText && next.marks.length === 0 && /^\s/.test(next.text ?? "");
}

/** The callout `quote` (a node right after `pos`) is, or null when it isn't one. */
export function readCallout(quote: ProseNode, pos: number, depth = 0): Callout | null {
  if (quote.type.name !== "blockquote") return null;
  const header = quote.firstChild;
  if (!header || (header.type.name !== "paragraph" && header.type.name !== "heading")) return null;
  const marker = header.firstChild;
  if (!marker || marker.type.name !== "verbatim" || marker.attrs.kind !== "callout") return null;
  const parsed = parseMarker(marker.attrs.source as string);
  if (!parsed || !leavesRoom(header.childCount > 1 ? header.child(1) : null)) return null;
  const headerPos = pos + 1;
  const markerPos = headerPos + 1;
  const headerEnd = headerPos + header.nodeSize - 1;
  let titleBreak: number | null = null;
  header.forEach((child, offset) => {
    if (titleBreak === null && child.type.name === "hardbreak") titleBreak = markerPos + offset;
  });
  return {
    node: quote,
    pos,
    header,
    headerPos,
    marker,
    markerPos,
    parsed,
    titleFrom: markerPos + marker.nodeSize,
    titleTo: titleBreak ?? headerEnd,
    titleBreak,
    bodyFrom: titleBreak === null ? null : titleBreak + 1,
    headerEnd,
    depth,
  };
}

/** Calls `visit` for every callout in `doc`, in document order (an outer one before those inside it). */
export function forEachCallout(doc: ProseNode, visit: (callout: Callout) => void): void {
  const walk = (parent: ProseNode, start: number, depth: number) => {
    parent.forEach((node, offset) => {
      // Quotes are blocks: inline content and code hold none.
      if (node.isTextblock || node.isLeaf) return;
      const pos = start + offset;
      const callout = readCallout(node, pos, depth);
      if (callout) visit(callout);
      walk(node, pos + 1, callout ? depth + 1 : depth);
    });
  };
  walk(doc, 0, 0);
}

/** The callouts a place is inside, the outermost first. */
export function calloutsAround($pos: ResolvedPos): Callout[] {
  const around: Callout[] = [];
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const callout = readCallout($pos.node(depth), $pos.before(depth), around.length);
    if (callout) around.push(callout);
  }
  return around;
}

// ---------------------------------------------------------------------------
// What a person sees of one

/** Whether a node is a callout's marker, the atom syntax/callouts.ts makes. */
export const isMarker = (node: ProseNode | null | undefined): boolean => node?.type.name === "verbatim" && node.attrs.kind === "callout";

/** What the app calls its callout blocks (FORMAT "Callouts"), in its menus and in an empty one. */
const NAMES: Record<string, string> = { card: "Card", toggle: "Toggle", block: "Colored block", columns: "Columns", col: "Column", gallery: "Photo grid" };

/** Whether a callout is one of the app's blocks, not one of Obsidian's or an unknown type. */
export const isCraftBlock = ({ parsed }: Callout): boolean => parsed.type in NAMES;

/** A type's name: ours, or what Obsidian writes for an empty title (`my-type` is "My type"). */
export function nameOf(type: string): string {
  const words = type.replace(/-/g, " ");
  return NAMES[type] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** Types with no title of their own (FORMAT): Obsidian's snippet hides one, so text never goes there by itself. */
const UNTITLED = new Set(["block", "columns", "col", "gallery"]);
export const isUntitled = ({ parsed }: Callout): boolean => UNTITLED.has(parsed.type);

/** Nothing but the spaces Markdown leaves out at a line's ends. Not `trim()`: a
 * line of the file that holds a non-breaking space holds something. */
export const NOTHING = /^[ \t]*$/;

/** Whether a callout's title holds more than spaces. */
export function hasTitle({ header, headerPos, titleFrom, titleTo }: Callout): boolean {
  const start = headerPos + 1;
  return !NOTHING.test(header.textBetween(titleFrom - start, titleTo - start, "", "\ufffc"));
}

/** Whether the header holds a body line: text after the title's line break. */
export const headerHasBody = ({ bodyFrom, headerEnd }: Callout): boolean => bodyFrom !== null && bodyFrom < headerEnd;

/**
 * Where a title's own text starts: after the space (readCallout makes sure
 * there is one) that must follow the marker; right after the marker when the
 * title is empty. The caret's first place in a title.
 */
export const titleStart = ({ titleFrom, titleTo }: Callout): number => (titleFrom === titleTo ? titleFrom : titleFrom + 1);

/** Whether a callout's title shows no row: a block's, a column's… when it is
 * empty, there is a body to show instead, and no chevron needs the row. */
export const hidesTitleRow = (callout: Callout): boolean =>
  isUntitled(callout) && callout.titleFrom === callout.titleTo && !callout.parsed.fold && (callout.bodyFrom !== null || callout.node.childCount > 1);

/** Where the text a person sees in a callout starts: its title's, or its body's
 * where no title row shows. That is a place between two blocks when the body
 * has a block of its own: `Selection.near` finds the text there. */
export const textStart = (callout: Callout): number =>
  hidesTitleRow(callout) ? (callout.bodyFrom ?? callout.headerPos + callout.header.nodeSize) : titleStart(callout);
