// The photos of a photo grid (FORMAT "Callouts", `[!gallery]`): which they are, and
// how one is put in, moved to another place or taken out.
//
// A grid's photos are what its own lines hold: images (inline, or image blocks
// where blank lines are between them), embeds, and Obsidian's `![[photo.jpg]]`
// (embeddedPictures.ts). Photos in a list, a quote or a callout
// inside the grid are that block's.
//
// THE FILE. A photo's place is only its order (the owner, 2026-12-23). Moved, the
// photos change places among the places there are: every line break, blank line and
// word between them stays where it is, and only the photos' own Markdown
// (`![caption|300](…)`) goes from one line to another. A photo that comes in takes
// the form of the ones beside it: a line of its own, or a block between blank lines.
// One that goes out takes its line with it (layout.ts, tidyGrids) and is a picture of
// the page's own.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, type Transaction } from "@milkdown/kit/prose/state";
import { joinImageAlt, splitImageAlt } from "../../lib/imageAlt";
import { pictureEmbed } from "../embeddedPictures";
import { isMarker, NOTHING, readCallout, type Callout } from "./find";

/** Whether a node is a photo of a grid. An image with no address yet is a field to fill in, not a photo. */
export function isPhoto(node: ProseNode | null): boolean {
  if (node?.type.name === "image" || node?.type.name === "image-block") return node.attrs.src !== "";
  return node?.type.name === "wikilink" && pictureEmbed(node.attrs.source as string) !== null;
}

export const isBreak = (node: ProseNode | null) => node?.type.name === "hardbreak";
export const isBlank = (node: ProseNode | null) => node?.isText === true && NOTHING.test(node.text!);

export interface PhotoLines {
  /** Right before each photo. */
  photos: number[];
  /** Each line break next to a photo, and whether it only parts photos (or an empty
   * title from the first one); so do the spaces between two photos on one line. */
  breaks: { pos: number; size: number; quiet: boolean }[];
}

/** The photos in a block of text of a grid, from `from` on (a header's title isn't one of its lines; `bare`: it has none). */
export function photoLines(block: ProseNode, pos: number, from: number, bare: boolean): PhotoLines {
  const found: PhotoLines = { photos: [], breaks: [] };
  /** What stands next to a break, past spaces at the ends of its lines. */
  const beside = (index: number, step: 1 | -1) => {
    for (let i = index + step; i >= 0 && i < block.childCount; i += step) if (!isBlank(block.child(i))) return block.child(i);
    return null;
  };
  block.forEach((child, offset, index) => {
    const at = pos + 1 + offset;
    if (isBreak(child) && at + 1 >= from) {
      const before = at + 1 === from ? bare : isPhoto(beside(index, -1));
      const after = isPhoto(beside(index, 1));
      if (before || after) found.breaks.push({ pos: at, size: 1, quiet: before && after });
    } else if (at < from) return;
    else if (isPhoto(child)) found.photos.push(at);
    else if (isBlank(child) && isPhoto(beside(index, -1)) && isPhoto(beside(index, 1))) found.breaks.push({ pos: at, size: child.nodeSize, quiet: true });
  });
  return found;
}

export interface Line {
  from: number;
  to: number;
  /** Nothing in it but spaces. */
  blank: boolean;
  /** Its end is a line ending in the file (a soft break), not a break typed with Shift+Enter or the block's end. */
  soft: boolean;
}

/** The lines of a block of text, between its line breaks. */
export function linesOf(block: ProseNode, pos: number): Line[] {
  const lines: Line[] = [{ from: pos + 1, to: pos + 1, blank: true, soft: false }];
  block.forEach((child, offset) => {
    const line = lines[lines.length - 1];
    const at = pos + 1 + offset;
    line.to = at;
    if (isBreak(child)) {
      line.soft = child.attrs.isInline === true;
      lines.push({ from: at + 1, to: at + 1, blank: true, soft: false });
    } else {
      line.to = at + child.nodeSize;
      line.blank &&= isBlank(child);
    }
  });
  return lines;
}

/** A photo of a grid. */
export interface Photo {
  /** Right before it. */
  pos: number;
  node: ProseNode;
  /** A block of its own (blank lines around it), not a part of a line. */
  block: boolean;
}

/** The photos of a grid, in order. */
export function photosOf(grid: Callout): Photo[] {
  const { node, pos, headerPos, bodyFrom, headerEnd } = grid;
  const found: Photo[] = [];
  node.forEach((child, offset) => {
    const at = pos + 1 + offset;
    if (isPhoto(child)) found.push({ pos: at, node: child, block: true });
    else if (child.isTextblock && !child.type.spec.code) {
      const from = at === headerPos ? (bodyFrom ?? headerEnd) : at + 1;
      for (const photo of photoLines(child, at, from, true).photos) found.push({ pos: photo, node: child.child(child.childBefore(photo - at).index), block: false });
    }
  });
  return found;
}

/** The grid that starts at `pos`, or null. */
export function gridAt(doc: ProseNode, pos: number): Callout | null {
  const quote = pos >= 0 && pos < doc.content.size ? doc.nodeAt(pos) : null;
  const callout = quote && readCallout(quote, pos);
  return callout?.parsed.type === "gallery" ? callout : null;
}

/** The grid a photo at `pos` is one of, and which of its photos it is. */
export function photoAt(doc: ProseNode, pos: number): { grid: Callout; photos: Photo[]; index: number } | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const grid = $pos.node(depth).type.name === "blockquote" ? gridAt(doc, $pos.before(depth)) : null;
    if (!grid) continue;
    const photos = photosOf(grid);
    const index = photos.findIndex((photo) => photo.pos === pos);
    return index < 0 ? null : { grid, photos, index };
  }
  return null;
}

/** A picture as a part of a line: the same caption, size, title and address. */
export function asInline(photo: ProseNode): ProseNode {
  const { nodes } = photo.type.schema;
  if (photo.type.name === "paragraph") return photo.firstChild!;
  if (photo.type.name !== "image-block") return photo;
  const { src, caption, size, title } = photo.attrs;
  return nodes.image.create({ src, alt: joinImageAlt(caption as string, size as string | null), title: title ?? "" });
}

/** A picture as a block of its own; one that is in a link, or isn't an image, as a line that holds nothing else. */
export function asBlock(photo: ProseNode): ProseNode {
  const { nodes } = photo.type.schema;
  if (photo.type.name !== "image") return photo.isInline ? nodes.paragraph.create(null, photo) : photo;
  if (photo.marks.length > 0) return nodes.paragraph.create(null, photo);
  const { src, alt, title } = photo.attrs;
  return nodes["image-block"].create({ src, ...splitImageAlt((alt as string | null) ?? ""), title: title || null });
}

/** What is the picture in a node that holds nothing else, or null: what a drag may bring to a grid. */
export function photoIn(node: ProseNode | null): ProseNode | null {
  if (isPhoto(node)) return node;
  return node?.type.name === "paragraph" && node.childCount === 1 && isPhoto(node.firstChild) ? node.firstChild : null;
}

/** Selects the photo that is the `index`th of the grid at `pos`. */
const selectPhoto = (tr: Transaction, pos: number, index: number): Transaction => {
  const photo = photosOf(gridAt(tr.doc, pos)!)[index];
  return photo ? tr.setSelection(NodeSelection.create(tr.doc, photo.pos)) : tr;
};

/** Moves the `from`th photo of the grid at `pos` to be its `to`th, and selects it. */
export function movePhoto(tr: Transaction, pos: number, from: number, to: number): Transaction {
  const photos = photosOf(gridAt(tr.doc, pos)!);
  const order = photos.map(({ node }) => node);
  order.splice(to, 0, ...order.splice(from, 1));
  // The last first: what is before a place stays where it is.
  for (let i = Math.max(from, to); i >= Math.min(from, to); i--) {
    const { pos: at, node, block } = photos[i];
    tr.replaceWith(at, at + node.nodeSize, block ? asBlock(order[i]) : asInline(order[i]));
  }
  return selectPhoto(tr, pos, to);
}

/** The end of the last line with a photo in a grid's own text, or of its last
 * image block, whichever is last; null when it has no photo yet. */
function afterLastPhoto(grid: Callout): { at: number; block: boolean } | null {
  let last: { at: number; block: boolean } | null = null;
  grid.node.forEach((child, offset) => {
    const pos = grid.pos + 1 + offset;
    if (isPhoto(child)) last = { at: pos + child.nodeSize, block: true };
    else if (child.isTextblock && !child.type.spec.code) {
      const photo = photoLines(child, pos, pos === grid.headerPos ? (grid.bodyFrom ?? grid.headerEnd) : pos + 1, true).photos.at(-1);
      const line = photo === undefined ? undefined : linesOf(child, pos).find(({ from, to }) => from <= photo && photo < to);
      if (line) last = { at: line.to, block: false };
    }
  });
  return last;
}

/**
 * Puts a photo into a grid as its `index`th (by default after the last one), in
 * the form the photo there has: on a line of its own (FORMAT's form, one picture
 * per line), or a block of its own where blank lines are between them. A grid with
 * none yet gets it under its header's text.
 */
export function putPhoto(tr: Transaction, grid: Callout, photo: ProseNode, index = Infinity): Transaction {
  const { schema } = tr.doc.type;
  const newLine = () => schema.nodes.hardbreak.create({ isInline: true });
  const next = photosOf(grid)[index];
  if (next?.block) return tr.insert(next.pos, asBlock(photo));
  if (next) {
    const before = tr.doc.resolve(next.pos).nodeBefore;
    const startsLine = before === null || isBreak(before) || isMarker(before);
    return tr.insert(next.pos, [asInline(photo), startsLine ? newLine() : schema.text(" ")]);
  }
  const last = afterLastPhoto(grid);
  if (last?.block) return tr.insert(last.at, asBlock(photo));
  // A header over an underline is a heading: its text can't go on below it.
  if (!last && grid.header.type.name !== "paragraph") return tr.insert(grid.headerPos + grid.header.nodeSize, asBlock(photo));
  // An empty line already there for it is taken away again (tidyGrids).
  return tr.insert(last?.at ?? grid.headerEnd, [newLine(), asInline(photo)]);
}

/** Puts a photo into a grid as `putPhoto` does, and selects it. */
export function putPhotoSelected(tr: Transaction, pos: number, photo: ProseNode, index: number): Transaction {
  const count = photosOf(gridAt(tr.doc, pos)!).length;
  putPhoto(tr, gridAt(tr.doc, pos)!, photo, index);
  return selectPhoto(tr, pos, Math.min(index, count));
}

/** Takes the `index`th photo out of the grid at `pos`: a picture of its own right below it. */
export function takePhotoOut(tr: Transaction, pos: number, index: number): Transaction {
  const { pos: at, node } = photosOf(gridAt(tr.doc, pos)!)[index];
  tr.delete(at, at + node.nodeSize);
  const after = pos + tr.doc.nodeAt(pos)!.nodeSize;
  tr.insert(after, asBlock(node));
  return tr.setSelection(NodeSelection.create(tr.doc, after));
}
