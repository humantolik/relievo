// Blocks moved with the mouse: what Milkdown's handle and Crepe's line leave open.
//
// THE HANDLE WHILE IT IS PRESSED stays where it is. Milkdown moved it to the block under
// the pointer, or took it away above the first one, with the first move of the mouse,
// before the browser had begun the drag: that found nothing to drag where the press was,
// and selected text instead. A quick hand, and any jump past the first block, did that
// (tester 5, finding 7).
//
// ABOVE AND BELOW THE TEXT, over the title or the empty end of the page, a block goes
// first or last: nothing took it there, though that is where a hand goes that wants it
// above the first one.
//
// SOME BLOCKS TAKE NOTHING BETWEEN THEIR PARTS: a photo grid holds photos
// (callouts/photoDrag.ts puts those in), a columns block columns, a table rows. Crepe's
// line stood there too, and what was let go was in a grid without being a photo, or beside
// the columns in no column. The line is above or below the whole block then, by the half
// of it the pointer is in, and so is what is let go.

import { dropIndicatorState } from "@milkdown/kit/plugin/cursor";
import type { Ctx } from "@milkdown/kit/ctx";
import type { Node as ProseNode, Slice } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, type PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { readCallout } from "./callouts/find";
import { asBlock, isPhoto } from "./callouts/photos";
import { dispatchAlone } from "./callouts/undo";

/** What ProseMirror keeps of a drag that began in the page (`node` isn't in its published types). */
export type Dragging = { slice: Slice; move: boolean; node?: NodeSelection } | null;
export const draggingIn = (view: EditorView) => view.dragging as Dragging;

/** What a drag takes from its place: the block or picture it began on. */
export function draggedFrom(view: EditorView): NodeSelection | null {
  const { selection } = view.state;
  return draggingIn(view)?.node ?? (selection instanceof NodeSelection ? selection : null);
}

/** Puts what is dragged at `pos`, a place between blocks, as Crepe's own drop does. */
export function dropAt(view: EditorView, pos: number) {
  const { slice, move } = draggingIn(view)!;
  const from = draggedFrom(view);
  const { tr } = view.state;
  if (move) {
    if (from) from.replace(tr);
    else tr.deleteSelection();
  }
  const at = tr.mapping.map(pos);
  const one = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1 ? slice.content.firstChild! : null;
  // A photo out of a grid's line is a picture of its own there.
  const only = one && isPhoto(one) ? asBlock(one) : one;
  if (only) tr.replaceRangeWith(at, at, only);
  else tr.replaceRange(at, at, slice);
  const $at = tr.doc.resolve(at);
  if (only && $at.nodeAfter?.eq(only) && NodeSelection.isSelectable(only)) tr.setSelection(new NodeSelection($at));
  else tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(pos)), -1));
  dispatchAlone(view, tr.setMeta("uiEvent", "drop"));
  view.dragging = null;
  view.focus();
}

/** A place for a block, and the edge of what it is beside. */
interface Place {
  pos: number;
  left: number;
  right: number;
  y: number;
}

/** The place above or below the block that takes nothing between its parts, when Crepe's line at `pos` stands in one; else null. */
function outside(view: EditorView, pos: number, y: number, dragged: ProseNode | null): Place | null {
  const $pos = view.state.doc.resolve(pos);
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const node = $pos.node(depth);
    const type = readCallout(node, 0)?.parsed.type;
    const between = type === "columns" && depth === $pos.depth && (!dragged || readCallout(dragged, 0)?.parsed.type !== "col");
    if (type !== "gallery" && !between && node.type.spec.tableRole !== "table") continue;
    const block = view.nodeDOM($pos.before(depth));
    if (!(block instanceof Element)) return null;
    const { top, bottom, left, right } = block.getBoundingClientRect();
    const above = y < (top + bottom) / 2;
    return { pos: above ? $pos.before(depth) : $pos.after(depth), left, right, y: above ? top : bottom };
  }
  return null;
}

/** The place before the first block or after the last one, for a point above or below the page's text; else null. */
function atAnEnd(view: EditorView, y: number): Place | null {
  const { doc } = view.state;
  // An empty last line stays last.
  const last = doc.lastChild;
  const end = doc.childCount > 1 && last?.type.name === "paragraph" && last.content.size === 0 ? doc.content.size - last.nodeSize : doc.content.size;
  const [first, final] = [view.nodeDOM(0), view.nodeDOM(end - doc.resolve(end).nodeBefore!.nodeSize)];
  if (!(first instanceof Element) || !(final instanceof Element)) return null;
  const [top, bottom] = [first.getBoundingClientRect(), final.getBoundingClientRect()];
  if (y < top.top) return { pos: 0, left: top.left, right: top.right, y: top.top };
  if (y > bottom.bottom) return { pos: end, left: bottom.left, right: bottom.right, y: bottom.bottom };
  return null;
}

class BlockDrag implements PluginView {
  readonly #doc: Document;
  #pressed = false;
  /** Where what is dragged lands, when that isn't where Crepe's own drop would put it, and the page it was found in. */
  #place: Place | null = null;
  #page: ProseNode | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly view: EditorView,
  ) {
    this.#doc = view.dom.ownerDocument;
    this.#doc.addEventListener("pointerdown", this.#onDown, true);
    for (const type of ["pointerup", "pointercancel", "dragend"]) this.#doc.addEventListener(type, this.#onUp, true);
    // Before ProseMirror's own listener, by which Milkdown hears of the pointer.
    this.#doc.addEventListener("pointermove", this.#onMove, true);
    // After Crepe's, which has drawn its line by then.
    this.#doc.addEventListener("dragover", this.#onDragOver);
    view.dom.addEventListener("drop", this.#onDrop, true);
    this.#doc.addEventListener("drop", this.#onDropBeside);
  }

  destroy() {
    this.#doc.removeEventListener("pointerdown", this.#onDown, true);
    for (const type of ["pointerup", "pointercancel", "dragend"]) this.#doc.removeEventListener(type, this.#onUp, true);
    this.#doc.removeEventListener("pointermove", this.#onMove, true);
    this.#doc.removeEventListener("dragover", this.#onDragOver);
    this.view.dom.removeEventListener("drop", this.#onDrop, true);
    this.#doc.removeEventListener("drop", this.#onDropBeside);
  }

  #onDown = (e: Event) => {
    const handle = e.target instanceof Element ? e.target.closest(".milkdown-block-handle") : null;
    this.#pressed = handle !== null && (this.view.dom.parentElement?.contains(handle) ?? false);
  };

  #onUp = (e: Event) => {
    this.#pressed = false;
    if (e.type === "dragend") this.#hide();
  };

  #onMove = (e: PointerEvent) => {
    if (this.#pressed && (e.buttons & 1) === 1) e.stopPropagation();
    else this.#pressed = false;
  };

  /** Draws the line where what is dragged lands, with Crepe's own. */
  #show(place: Place) {
    this.#place = place;
    this.#page = this.view.state.doc;
    const { left, right, y, pos } = place;
    this.ctx.set(dropIndicatorState.key, { view: this.view, pos, line: { p1: { x: left, y }, p2: { x: right, y } } });
  }

  #hide() {
    if (this.#place) this.ctx.set(dropIndicatorState.key, null);
    this.#place = null;
  }

  /** Beside the page's text, but on the same page. */
  #isBeside = (target: EventTarget | null) => target instanceof Element && !this.view.dom.contains(target) && (target.closest(".editor-pane")?.contains(this.view.dom) ?? false);

  #onDragOver = (e: DragEvent) => {
    const { view } = this;
    const dragging = draggingIn(view);
    if (!dragging || !view.editable) return;
    if (this.#isBeside(e.target)) {
      const place = atAnEnd(view, e.clientY);
      if (!place) return this.#hide();
      e.preventDefault();
      return this.#show(place);
    }
    if (!view.dom.contains(e.target as Node)) return this.#hide();
    // (None: over a photo grid that takes the photo, photoDrag.ts, or over its own place.)
    const line = this.ctx.get(dropIndicatorState.key);
    if (!line) return void (this.#place = null);
    const place = atAnEnd(view, e.clientY) ?? outside(view, line.pos, e.clientY, dragging.slice.content.firstChild);
    if (place) this.#show(place);
    // (The mouse hasn't moved: the line is the one drawn here.)
    else if (this.#place?.pos !== line.pos) this.#place = null;
  };

  #onDrop = (e: DragEvent) => {
    if (this.#place && draggingIn(this.view)) this.#take(e);
  };

  #onDropBeside = (e: DragEvent) => {
    if (this.#place && draggingIn(this.view) && this.#isBeside(e.target)) this.#take(e);
  };

  #take(e: DragEvent) {
    const { pos } = this.#place!;
    e.preventDefault();
    e.stopPropagation();
    this.#hide();
    const from = draggedFrom(this.view);
    // Where it is already; or the page changed since the last look, and nobody knows where that is.
    if ((from && from.from <= pos && pos <= from.to) || this.#page !== this.view.state.doc) this.view.dragging = null;
    else dropAt(this.view, pos);
  }
}

export const blockDrag = $prose((ctx) => new Plugin({ key: new PluginKey("relievo-block-drag"), view: (view) => new BlockDrag(ctx, view) }));
