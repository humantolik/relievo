// Arranging the photos of a grid: by mouse, by keys, from a menu (photos.ts does the
// moving, layout.ts the drawing).
//
// THE MOUSE. A photo is dragged to another place in its grid, into another grid, out
// onto the page, and a picture of the page into a grid. While it is over a grid, a bar
// stands between the two photos it would go between; the drop asks the same function
// (`placeInGrid`), so the bar is where it lands. On the photo right beside the dragged
// one, either half means that photo's place: half of it would be where it is already.
// Out of a grid, Crepe's line across the page says where (its own way of choosing the
// place stays), and the photo is a picture of the page's own there, never a part of a
// sentence.
//
// Nothing else goes into a grid (../blockDrag.ts).
//
// THE KEYS, with a photo selected (a click; the arrows go past it): ⌃⌘← and ⌃⌘→ move it by one,
// ⌃⌘↑ and ⌃⌘↓ to the row above or below (as Notes moves lines with ⌃⌘↑ and ⌃⌘↓), ⌘/
// opens its menu, as it does a block's. The button for that menu is on the photo under
// the pointer.
//
// THE CARET beside a photo was as tall as the photo (WebKit takes the line's height): it
// is drawn here, as tall as a letter.
//
// Files dragged in from another program show the same bar; pictures.ts takes them.

import { dropIndicatorState } from "@milkdown/kit/plugin/cursor";
import type { Ctx } from "@milkdown/kit/ctx";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type PluginView, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { keysName, keysOf, pressed, shortcutName } from "../../lib/shortcuts";
import { draggedFrom, draggingIn, dropAt } from "../blockDrag";
import { readCallout } from "./find";
import { menuOf, opensMenu, type Group } from "./menu";
import { gridAt, isPhoto, movePhoto, photoAt, photoIn, photosOf, putPhotoSelected, takePhotoOut, type Photo } from "./photos";
import { dispatchAlone } from "./undo";

/** Half the room between two photos (`--gap`, layout.css). */
const HALF_GAP = 4;

interface Tile {
  index: number;
  box: DOMRect;
}

/** The photos of a grid as they stand, row by row. One that doesn't show (a closed block) isn't there. */
function tileRows(view: EditorView, photos: Photo[]): Tile[][] {
  const rows: Tile[][] = [];
  photos.forEach(({ pos }, index) => {
    const dom = view.nodeDOM(pos);
    const shown = dom instanceof HTMLElement ? (dom.querySelector(":scope > .image-wrapper") ?? dom) : null;
    const box = shown?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const row = rows.at(-1);
    if (row && box.top < row[0].box.bottom && box.left > row.at(-1)!.box.left) row.push({ index, box });
    else rows.push([{ index, box }]);
  });
  return rows;
}

/** A place in a grid: before its `index`th photo, and the bar that shows it (none where the dragged photo is already). */
interface GridPlace {
  /** Right before the grid. */
  pos: number;
  index: number;
  bar: { left: number; top: number; height: number } | null;
}

/**
 * The place in a photo grid at a point of the window, or null when it is over none.
 * `own`: the photo that is dragged, when it is one of a grid. Left and right of the
 * page's text counts for what stands at that height.
 */
export function placeInGrid(view: EditorView, at: { x: number; y: number }, own?: { pos: number; index: number }): GridPlace | null {
  const page = view.dom.getBoundingClientRect();
  const { paddingLeft, paddingRight } = getComputedStyle(view.dom);
  const x = Math.min(Math.max(at.x, page.left + parseFloat(paddingLeft) + 1), page.right - parseFloat(paddingRight) - 1);
  const el = view.dom.ownerDocument.elementFromPoint(x, at.y)?.closest<HTMLElement>('blockquote.callout[data-callout="gallery"]');
  if (!el || !view.dom.contains(el)) return null;
  const pos = view.posAtDOM(el, 0) - 1;
  const grid = gridAt(view.state.doc, pos);
  if (!grid) return null;
  const photos = photosOf(grid);
  const rows = tileRows(view, photos);
  if (rows.length === 0) {
    const { left, top, height } = el.getBoundingClientRect();
    return { pos, index: photos.length, bar: { left, top, height } };
  }
  const far = ([{ box }]: Tile[]) => Math.max(box.top - at.y, at.y - box.bottom, 0);
  const row = rows.reduce((best, each) => (far(each) < far(best) ? each : best));
  let index = row.find(({ box }) => at.x < box.left + box.width / 2)?.index ?? row.at(-1)!.index + 1;
  if (own?.pos === pos && (index === own.index || index === own.index + 1)) {
    const under = row.find(({ box }) => at.x >= box.left - HALF_GAP && at.x <= box.right + HALF_GAP)?.index;
    if (under === own.index + 1) index = own.index + 2;
    else if (under === own.index - 1) index = own.index - 1;
    else return { pos, index: own.index, bar: null };
  }
  const next = row.find((tile) => tile.index === index);
  const { box } = next ?? row.at(-1)!;
  return { pos, index, bar: { left: next ? box.left - HALF_GAP : box.right + HALF_GAP, top: box.top, height: box.height } };
}

/** The one picture that is dragged, where it is, and its place in its grid; null when something else is. */
function draggedPhoto(view: EditorView): { photo: ProseNode; from: number; to: number; own?: { pos: number; index: number } } | null {
  const slice = draggingIn(view)?.slice;
  const photo = slice?.content.childCount === 1 ? photoIn(slice.content.firstChild) : null;
  const taken = photo && draggedFrom(view);
  if (!taken || photoIn(taken.node) === null) return null;
  const { from, to } = taken;
  const inGrid = isPhoto(taken.node) ? photoAt(view.state.doc, from) : null;
  return { photo, from, to, ...(inGrid && { own: { pos: inGrid.grid.pos, index: inGrid.index } }) };
}

/** Moves the photo at `from`, and what is right about its row, one place or one row on. */
function movedByKey(view: EditorView, from: number, key: string): Transaction | null {
  const found = photoAt(view.state.doc, from);
  if (!found) return null;
  const { grid, photos, index } = found;
  let to = index;
  if (key === "ArrowLeft") to = index - 1;
  else if (key === "ArrowRight") to = index + 1;
  else {
    const rows = tileRows(view, photos);
    const at = rows.findIndex((row) => row.some((tile) => tile.index === index));
    const row = rows[at + (key === "ArrowUp" ? -1 : 1)];
    if (at < 0 || !row) return null;
    const { left, width } = rows[at].find((tile) => tile.index === index)!.box;
    const middle = ({ box }: Tile) => Math.abs(box.left + box.width / 2 - left - width / 2);
    to = row.reduce((best, tile) => (middle(tile) < middle(best) ? tile : best)).index;
  }
  return to < 0 || to >= photos.length ? null : movePhoto(view.state.tr, grid.pos, index, to);
}

/** The photo that is selected, when it is one of a grid. */
function selectedPhoto({ doc, selection }: EditorState): number | null {
  return selection instanceof NodeSelection && isPhoto(selection.node) && photoAt(doc, selection.from) ? selection.from : null;
}

/** What the menu of the photo at `from` offers. */
function groupsFor(view: EditorView, from: number): Group[] {
  const { grid, photos, index } = photoAt(view.state.doc, from)!;
  const last = photos.length - 1;
  const run = (change: (tr: Transaction) => Transaction) => () => {
    dispatchAlone(view, change(view.state.tr).scrollIntoView());
    view.focus();
  };
  const [left, right] = keysOf("move-photo").map((keys) => keysName(keys));
  const moves: [string, number, string?][] = [
    ["Move left", index - 1, left],
    ["Move right", index + 1, right],
    ["Move to the start", 0],
    ["Move to the end", last],
  ];
  return [
    {
      label: "Place in the grid",
      items: moves.filter(([, to]) => to !== index && to >= 0 && to <= last).map(([label, to, keys]) => ({ label, keys, run: run((tr) => movePhoto(tr, grid.pos, index, to)) })),
    },
    {
      label: "Photo",
      items: [
        { label: "Take out of the grid", run: run((tr) => takePhotoOut(tr, grid.pos, index)) },
        { label: "Delete", danger: true, run: run((tr) => tr.delete(from, from + photos[index].node.nodeSize)) },
      ],
    },
  ].filter(({ items }) => items.length > 0);
}

function openMenu(view: EditorView, from: number, button: HTMLElement | null) {
  menuOf(view)?.open({ label: "Photo options", groups: groupsFor(view, from), pos: from, button, fromLeft: true, under: [view.nodeDOM(from)] });
}

/** The bar, the button, and what listens to a drag. */
class PhotoArranger implements PluginView {
  readonly #bar: HTMLElement;
  readonly #options: HTMLButtonElement;
  readonly #doc: Document;
  /** The tile the button is on. */
  #on: HTMLElement | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly view: EditorView,
  ) {
    this.#doc = view.dom.ownerDocument;
    this.#bar = this.#doc.createElement("div");
    this.#bar.className = "photo-drop-mark";
    this.#bar.hidden = true;
    this.#options = this.#doc.createElement("button");
    Object.assign(this.#options, { type: "button", className: "photo-options", title: `Options (${shortcutName("block-menu")})`, hidden: true, tabIndex: -1 });
    this.#options.setAttribute("aria-label", "Photo options");
    this.#options.setAttribute("aria-haspopup", "menu");
    this.#options.setAttribute("aria-expanded", "false");
    this.#options.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${[3.5, 8, 12.5].map((x) => `<circle cx="${x}" cy="8" r="1.3" />`).join("")}</svg>`;
    this.#options.addEventListener("mousedown", (e) => e.preventDefault());
    this.#options.addEventListener("click", this.#onOptions);
    this.#options.addEventListener("pointerleave", (e) => !this.#on?.contains(e.relatedTarget as Node) && this.#hideOptions());
    // Next to the editor, outside what it edits.
    (view.dom.parentElement ?? this.#doc.body).append(this.#bar, this.#options);
    // Before ProseMirror's, Crepe's and Milkdown's own, and blockDrag.ts's.
    view.dom.addEventListener("dragover", this.#onDragOver, true);
    view.dom.addEventListener("dragleave", this.#onLeave);
    view.dom.addEventListener("drop", this.#onDrop, true);
    view.dom.addEventListener("pointerover", this.#onPointer);
    view.dom.addEventListener("pointerleave", this.#onPointerLeave);
    this.#doc.addEventListener("dragend", this.#hideBar, true);
    this.#doc.addEventListener("drop", this.#hideBar);
  }

  update(view: EditorView, before: EditorState) {
    if (view.state.doc !== before.doc) this.#hideOptions();
  }

  destroy() {
    const { dom } = this.view;
    dom.removeEventListener("dragover", this.#onDragOver, true);
    dom.removeEventListener("dragleave", this.#onLeave);
    dom.removeEventListener("drop", this.#onDrop, true);
    dom.removeEventListener("pointerover", this.#onPointer);
    dom.removeEventListener("pointerleave", this.#onPointerLeave);
    this.#doc.removeEventListener("dragend", this.#hideBar, true);
    this.#doc.removeEventListener("drop", this.#hideBar);
    this.#bar.remove();
    this.#options.remove();
  }

  #hideBar = () => {
    this.#bar.hidden = true;
  };

  #hideOptions = () => {
    this.#on = null;
    this.#options.hidden = true;
  };

  /** The page's own drag, or files from another program. */
  #isOurs = (e: DragEvent) => this.view.editable && (draggingIn(this.view) !== null || (e.dataTransfer?.types.includes("Files") ?? false));

  #onDragOver = (e: DragEvent) => {
    this.#hideOptions();
    if (!this.#isOurs(e)) return;
    const dragged = draggedPhoto(this.view);
    const place = placeInGrid(this.view, { x: e.clientX, y: e.clientY }, dragged?.own);
    if (!place || (draggingIn(this.view) && !dragged)) return this.#hideBar();
    e.preventDefault();
    if (draggingIn(this.view)) e.stopPropagation();
    this.ctx.set(dropIndicatorState.key, null);
    this.#bar.hidden = place.bar === null;
    if (place.bar) Object.assign(this.#bar.style, { left: `${place.bar.left}px`, top: `${place.bar.top}px`, height: `${place.bar.height}px` });
  };

  #onLeave = (e: DragEvent) => {
    if (!this.view.dom.contains(e.relatedTarget as Node | null)) this.#hideBar();
  };

  #onDrop = (e: DragEvent) => {
    this.#hideBar();
    const { view } = this;
    if (!view.editable || !draggingIn(view)) return;
    const dragged = draggedPhoto(view);
    const place = dragged && placeInGrid(view, { x: e.clientX, y: e.clientY }, dragged.own);
    const line = this.ctx.get(dropIndicatorState.key);
    if (place) this.#dropInGrid(dragged, place);
    // (Crepe's own drop would put it into a line.)
    else if (line && dragged?.own) dropAt(view, line.pos);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.ctx.set(dropIndicatorState.key, null);
    view.dragging = null;
    view.focus();
  };

  #dropInGrid({ photo, from, to, own }: NonNullable<ReturnType<typeof draggedPhoto>>, { pos, index }: GridPlace) {
    const { view } = this;
    const { tr } = view.state;
    const move = draggingIn(view)!.move;
    if (own?.pos === pos && move) {
      const now = index > own.index ? index - 1 : index;
      if (now !== own.index) dispatchAlone(view, movePhoto(tr, pos, own.index, now));
      return;
    }
    if (move) tr.delete(from, to);
    dispatchAlone(view, putPhotoSelected(tr, tr.mapping.map(pos), photo, index).setMeta("uiEvent", "drop"));
  }

  #onPointer = (e: PointerEvent) => {
    const tile = e.target instanceof Element ? e.target.closest<HTMLElement>(".layout-photo") : null;
    if (tile === this.#on && tile) return;
    if (!tile || !this.view.editable || e.buttons !== 0) return this.#hideOptions();
    this.#on = tile;
    this.#options.hidden = false;
    const parent = (this.#options.offsetParent as HTMLElement | null) ?? this.#doc.documentElement;
    const [box, around] = [tile.getBoundingClientRect(), parent.getBoundingClientRect()];
    this.#options.style.left = `${box.left - around.left + parent.scrollLeft + 6}px`;
    this.#options.style.top = `${box.top - around.top + parent.scrollTop + 6}px`;
  };

  #onPointerLeave = (e: PointerEvent) => {
    if (e.relatedTarget !== this.#options && !this.#options.contains(e.relatedTarget as Node | null)) this.#hideOptions();
  };

  #onOptions = () => {
    const { view } = this;
    const menu = menuOf(view);
    const from = this.#on && view.dom.contains(this.#on) ? view.posAtDOM(this.#on, 0) : null;
    if (from === null || !menu || !view.editable || !photoAt(view.state.doc, from)) return;
    if (menu.openFor === from) menu.close();
    else openMenu(view, from, this.#options);
  };
}

/** The photo the caret is right beside, in a grid's own text, and on which side. */
function caretBeside({ selection }: EditorState): { from: number; to: number; side: string } | null {
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  const [before, after] = [$from.nodeBefore, $from.nodeAfter];
  const isAfter = isPhoto(before);
  if ((!isAfter && !isPhoto(after)) || $from.depth < 2 || readCallout($from.node(-1), 0)?.parsed.type !== "gallery") return null;
  const from = isAfter ? $from.pos - before!.nodeSize : $from.pos;
  return { from, to: from + (isAfter ? before! : after!).nodeSize, side: isAfter ? "caret-after" : "caret-before" };
}

export const photoDrag = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey("relievo-photo-drag"),
      view: (view) => new PhotoArranger(ctx, view),
      props: {
        attributes: (state): Record<string, string> => (caretBeside(state) ? { class: "caret-by-photo" } : {}),
        decorations: (state) => {
          const beside = caretBeside(state);
          return beside && DecorationSet.create(state.doc, [Decoration.node(beside.from, beside.to, { class: beside.side })]);
        },
        handleKeyDown: (view, event) => {
          const from = view.editable ? selectedPhoto(view.state) : null;
          if (from === null) return false;
          if (opensMenu(event)) openMenu(view, from, null);
          else if (pressed(event, "move-photo")) {
            const tr = movedByKey(view, from, event.key);
            if (tr) dispatchAlone(view, tr.scrollIntoView());
          } else return false;
          event.preventDefault();
          return true;
        },
      },
    }),
);
