// A photo grid holds photos, and words only where a file has them already: a title,
// a line of text, a block of its own between the photos (tester 6: what was typed
// after adding photos went into the grid, and went with it).
//
// - Where the caret stands in a grid and no word is on that line (beside the marker,
//   among the photos, on a photo that is selected, on an empty line), whatever comes
//   next is for the page: typed, pasted, composed, Enter. It goes on a line of its own
//   right below the grid (selectedBlocks.ts, keys.ts). In the grid's own words one
//   writes as anywhere.
// - A grid that is deleted takes its photos and their captions. What else it holds
//   stays, as blocks of the page (`withoutPhotos`); `wordsBelow` puts it there with the
//   photos left where they are. Opening a page moves nothing.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection, type EditorState, type Selection, type Transaction } from "@milkdown/kit/prose/state";
import { calloutsAround, hasTitle, isMarker, readCallout, titleStart, type Callout } from "./find";
import { gridAt, isBlank, isPhoto, linesOf, photoAt, photosOf, putPhoto } from "./photos";

const endOf = ({ pos, node }: Callout) => pos + node.nodeSize;
const isEmptyLine = (node: ProseNode | null) => node?.type.name === "paragraph" && node.content.size === 0;

/** The grid the caret, or the photo that is selected, is in, where no word of the
 * grid's own is on that line. */
export function gridAround(doc: ProseNode, selection: Selection): Callout | null {
  if (selection instanceof NodeSelection) return isPhoto(selection.node) ? (photoAt(doc, selection.from)?.grid ?? null) : null;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const grid = calloutsAround($from).at(-1);
  // (In a list, a quote or a table in it: that block's.)
  if (grid?.parsed.type !== "gallery" || $from.node(-1) !== grid.node || $from.parent.type.spec.code) return null;
  const { parent, pos } = $from;
  if (parent === grid.header && pos <= grid.titleTo) return hasTitle(grid) ? null : grid;
  if (parent.type.name !== "paragraph") return null;
  const line = linesOf(parent, $from.before()).find(({ from, to }) => from <= pos && pos <= to);
  return line && wordsIn(parent, $from.start(), line.from, line.to).length > 0 ? null : grid;
}

/** What is in a line of a block that starts at `start`, but for photos; [] when that
 * is nothing but spaces. */
function wordsIn(block: ProseNode, start: number, from: number, to: number): ProseNode[] {
  const words: ProseNode[] = [];
  block.nodesBetween(from - start, to - start, (node, offset, parent) => {
    const at = start + offset;
    if (parent === block && at >= from && at < to && !isPhoto(node) && !isMarker(node)) words.push(node);
    return false;
  });
  return words.every((node) => isBlank(node)) ? [] : words;
}

/** Without the spaces that parted them from a photo. */
function trimmed(words: readonly ProseNode[]): ProseNode[] {
  const text = (node: ProseNode, to: string) => (to === node.text ? [node] : to === "" ? [] : [node.type.schema.text(to, node.marks)]);
  const without = words.flatMap((node, i) => (i === 0 && node.isText ? text(node, node.text!.trimStart()) : [node]));
  return without.flatMap((node, i) => (i === without.length - 1 && node.isText ? text(node, node.text!.trimEnd()) : [node]));
}

/** The caret on the line below `grid`, an empty one there or a new one (which isn't
 * in the file while it is empty), and `text` typed there. */
export function goBelow(tr: Transaction, grid: Callout, text = ""): Transaction {
  const at = endOf(grid);
  if (!isEmptyLine(tr.doc.nodeAt(at))) tr.insert(at, tr.doc.type.schema.nodes.paragraph.create({ spare: true }));
  tr.setSelection(TextSelection.create(tr.doc, at + 1)).setStoredMarks([]);
  return (text ? tr.insertText(text) : tr).scrollIntoView();
}

/** `goBelow`, when what comes next in `state` would land in a grid's photos. */
export function belowGrid(state: EditorState, text = ""): Transaction | null {
  const grid = gridAround(state.doc, state.selection);
  return grid && goBelow(state.tr, grid, text);
}

/** `node`, when it is a photo grid (its places are as if the page began with it). */
export function gridOf(node: ProseNode): Callout | null {
  const callout = readCallout(node, 0);
  return callout?.parsed.type === "gallery" ? callout : null;
}

/** A block of a grid that is no photo and no line of words: a heading, a list. */
const staysWhole = (child: ProseNode, isHeader: boolean) => !isHeader && !isPhoto(child) && !isEmptyLine(child) && child.type.name !== "paragraph";

/** What a grid holds beside its photos, as blocks of a page: its title, the words on
 * its lines, and the blocks that are no photo. */
export function wordsOf(grid: Callout): ProseNode[] {
  const { paragraph, hardbreak } = grid.node.type.schema.nodes;
  const blocks: ProseNode[] = [];
  const line = (nodes: readonly ProseNode[]) => paragraph.create(null, nodes);
  if (hasTitle(grid)) {
    const { header, headerPos } = grid;
    const title: ProseNode[] = [];
    header.slice(titleStart(grid) - headerPos - 1, grid.titleTo - headerPos - 1).content.forEach((node) => void title.push(node));
    blocks.push(line(title));
  }
  grid.node.forEach((child, offset) => {
    const at = grid.pos + 1 + offset;
    const isHeader = at === grid.headerPos;
    if (isPhoto(child) || isEmptyLine(child)) return;
    if (staysWhole(child, isHeader)) return void blocks.push(child);
    const from = isHeader ? grid.bodyFrom : at + 1;
    /** Lines of words with no photo between them stay one paragraph. */
    let run: ProseNode[] = [];
    const end = () => {
      if (run.length > 0) blocks.push(line(run));
      run = [];
    };
    for (const { from: start, to } of from === null ? [] : linesOf(child, at).filter((line) => line.from >= from)) {
      const words = wordsIn(child, at + 1, start, to);
      if (words.length === 0) end();
      else run.push(...(run.length > 0 ? [hardbreak.create({ isInline: true })] : []), ...trimmed(words));
    }
    end();
  });
  return blocks;
}

/** Deletes the grid at `pos`: its photos, and nothing else it holds. */
export function withoutPhotos(tr: Transaction, pos: number): Transaction {
  const grid = gridAt(tr.doc, pos)!;
  const caretInIt = tr.selection.to > pos && tr.selection.from < endOf(grid);
  const words = wordsOf(grid);
  // (ProseMirror puts an empty line in a page or quote that would hold nothing.)
  if (words.length > 0) tr.replaceWith(pos, endOf(grid), words);
  else tr.delete(pos, endOf(grid));
  return caretInIt ? tr.setSelection(TextSelection.near(tr.doc.resolve(pos), words.length > 0 ? 1 : -1)) : tr;
}

/** Puts what the grid at `pos` holds beside its photos right below it. */
export function wordsBelow(tr: Transaction, pos: number): Transaction {
  const grid = gridAt(tr.doc, pos)!;
  const { blockquote, paragraph } = grid.node.type.schema.nodes;
  tr.replaceWith(pos, endOf(grid), [blockquote.create(grid.node.attrs, paragraph.create(null, grid.marker)), ...wordsOf(grid)]);
  // (One in a heading, say, goes along in it.)
  const whole: (readonly [from: number, to: number])[] = [];
  grid.node.forEach((child, offset) => {
    const at = grid.pos + 1 + offset;
    if (staysWhole(child, at === grid.headerPos)) whole.push([at, at + child.nodeSize]);
  });
  for (const { pos: at, node } of photosOf(grid)) if (!whole.some(([from, to]) => at >= from && at < to)) putPhoto(tr, gridAt(tr.doc, pos)!, node);
  return tr;
}
