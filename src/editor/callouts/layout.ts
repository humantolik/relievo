// Part 2 of Phase 4 (docs/phase4/plan.md): columns and the photo grid.
//
// The look is layout.css's; what CSS can't count or see by itself comes from
// here as decorations on `[!columns]`, `[!col]` and `[!gallery]` callouts,
// built again only when the document changes, and only where it did:
// - how many columns a columns block has, and how many go in a row when not
//   all of them fit (`--relievo-columns`, `--relievo-columns-row`);
// - the photos of a grid (`layout-photo`) and how much of its row each takes, the
//   line breaks between two photos, which show nothing (`layout-photo-break`), and
//   those between a photo and text, which break the line (`layout-line-break`).
//
// photos.ts says what a grid's photos are and moves them, photoDrag.ts does it by
// mouse and keys. They keep their proportions: which stand in a row together is
// lib/photoRows.ts's, from each picture's own size, known once it is loaded.
//
// A photo removed takes its line with it (tidyGrids). Each photo of a grid is
// on a line of its own, and a line break left where a photo was makes an empty
// line, which can't be written in a paragraph: the file got `[!gallery]&#xA;`.
//
// COMMANDS, as buttons in the chrome Part 1 draws (index.ts): "Add column" on
// a columns block, "Remove column" on each of its columns (what is in it stays), "Add photos" on a
// photo grid. Each is one undo step of its own, writes FORMAT's own forms and
// changes nothing else.
//
// Add photos asks for the pictures with a file input next to the editor, which
// the page's routeFilePanels answers with the app's own panel (filePanels.ts).
// They are stored one after another and each one's line is put in as soon as it
// is there: only then does the page count the change as the person's
// (`images.upload` touches userIntent.ts), so a slow or failed last picture
// can't leave the ones before it unsaved, and closing the page in the middle
// keeps those that have arrived.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { calloutsAround, hasTitle, headerHasBody, readCallout, textStart, type Callout } from "./find";
import { unboxed } from "../turnInto";
import { intoPlainBlocks, isBlank, partTitle, writtenBody } from "./keys";
import { photoShares, tileShape, type Share } from "../../lib/photoRows";
import { placeInGrid, photoDrag } from "./photoDrag";
import { goBelow, gridAround } from "./gridWords";
import { gridAt, isPhoto, linesOf, photoLines, photosOf, putPhoto } from "./photos";
import type { CalloutPart, ChromeButtons, PartSetup } from "./types";
import { dispatchAlone, newUndoStep } from "./undo";
import "./layout.css";

/** The columns of a columns block: its own `[!col]` callouts, not those of a block inside it. */
function columnsOf(columns: Callout): Callout[] {
  const found: Callout[] = [];
  columns.node.forEach((child, offset) => {
    const callout = readCallout(child, columns.pos + 1 + offset, columns.depth + 1);
    if (callout?.parsed.type === "col") found.push(callout);
  });
  return found;
}

/** How many columns stand in a row when a page is too narrow for all `n`: even
 * rows (3 + 2, not 4 + 1), and up to three stack at once. */
const columnsInARow = (n: number) => (n <= 3 ? 1 : Math.min(4, Math.ceil(n / 2)));

/** The proportions (width / height) of a photo, once its picture was loaded. */
export type Shapes = (photo: ProseNode) => number | undefined;

/** The sum of proportions a grid's rows come near to: in a grid as wide as a page's
 * text a row is about a quarter as tall as that; in a narrow one (a column, a phone) about half. */
const WANTED = { wide: 3.85, narrow: 2.4 };

/** On a wide page a grid with this many photos has the sheet's width (page-width.css). */
const SEVERAL = 4;

/** How wide and tall a photo's tile is, for a wide and for a narrow grid (layout.css). */
function tileStyle(shape: number, wide: Share, narrow: Share): string {
  const width = ({ inRow, of }: Share) => `calc((100% - ${inRow} * var(--gap)) * ${of.toFixed(5)} - 0.02px)`;
  const before = wide.before > 0 ? `; --before: ${wide.before.toFixed(5)}` : "";
  return `--shape: ${shape.toFixed(4)}; --wide: ${width(wide)}; --narrow: ${width(narrow)}${before}`;
}

/** The decorations of a photo grid's photos and the breaks between them. */
function gridDecorations(grid: Callout, shapes: Shapes): Decoration[] {
  const { node, pos, headerPos, bodyFrom, headerEnd } = grid;
  const decorations: Decoration[] = [];
  /** Photos that nothing parts: they stand in rows together. */
  let run: { at: number; size: number; shape: number }[] = [];
  const endRun = () => {
    const all = run.map(({ shape }) => shape);
    const [wide, narrow] = [photoShares(all, WANTED.wide), photoShares(all, WANTED.narrow)];
    run.forEach(({ at, size, shape }, i) => decorations.push(Decoration.node(at, at + size, { class: "layout-photo", style: tileStyle(shape, wide[i], narrow[i]) })));
    run = [];
  };
  const photo = (at: number, photo: ProseNode) =>
    void run.push({ at, size: photo.nodeSize, shape: tileShape(shapes(photo)) });
  node.forEach((child, offset) => {
    const at = pos + 1 + offset;
    if (isPhoto(child)) return photo(at, child);
    endRun();
    if (!child.isTextblock || child.type.spec.code) return;
    const { photos, breaks } = photoLines(child, at, at === headerPos ? (bodyFrom ?? headerEnd) : at + 1, !hasTitle(grid));
    if (photos.length > 0) decorations.push(Decoration.node(at, at + child.nodeSize, { class: "layout-photos" }));
    child.forEach((each, inside) => {
      const place = at + 1 + inside;
      if (photos.includes(place)) photo(place, each);
      else if (!breaks.some((brk) => brk.pos === place && brk.quiet)) endRun();
    });
    endRun();
    for (const { pos: brk, size, quiet } of breaks) decorations.push(Decoration.inline(brk, brk + size, { class: quiet ? "layout-photo-break" : "layout-line-break" }));
  });
  endRun();
  // (Fewer would only be larger.)
  if (photosOf(grid).length >= SEVERAL) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "takes-room" }));
  return decorations;
}

/** One callout's decorations. */
function calloutDecorations(callout: Callout, shapes: Shapes): Decoration[] {
  const { node, pos, parsed } = callout;
  const decorations = parsed.type === "gallery" ? gridDecorations(callout, shapes) : [];
  if (parsed.type === "columns") {
    const n = columnsOf(callout).length;
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { style: `--relievo-columns: ${n}; --relievo-columns-row: ${columnsInARow(n)}` }));
  }
  return decorations;
}

/** The decorations of the callouts between two places in `doc`. */
function decorationsBetween(doc: ProseNode, from: number, to: number, shapes: Shapes): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    const callout = readCallout(node, pos);
    if (callout) decorations.push(...calloutDecorations(callout, shapes));
    return !node.isTextblock;
  });
  return decorations;
}

/** Every decoration of `doc`, built anew. */
export const layoutDecorations = (doc: ProseNode, shapes: Shapes = () => undefined) => DecorationSet.create(doc, decorationsBetween(doc, 0, doc.content.size, shapes));

/**
 * The decorations after `tr`: only the page's own blocks it changed something
 * in are looked at again (a callout never goes past one), the rest move along.
 * On a page of 1,200 callouts that is most of a keystroke's time. A change of
 * marks or attributes says nothing of where it was: everything is built anew.
 */
function updated(set: DecorationSet, tr: Transaction, shapes: Shapes): DecorationSet {
  const { doc } = tr;
  const placed = tr.steps.every((step) => {
    let ranges = 0;
    step.getMap().forEach(() => ranges++);
    return ranges > 0;
  });
  const changed = placed ? changedRange([tr], doc.content.size) : null;
  if (!changed) return layoutDecorations(doc, shapes);
  let from = doc.content.size;
  let to = 0;
  doc.forEach((block, offset) => {
    const end = offset + block.nodeSize;
    if (end < changed.from || offset > changed.to) return;
    from = Math.min(from, offset);
    to = Math.max(to, end);
  });
  const moved = set.map(tr.mapping, doc);
  const old = moved.find(from, to).filter((d) => d.from >= from && d.to <= to);
  return moved.remove(old).add(doc, decorationsBetween(doc, from, to, shapes));
}

export const layoutKey = new PluginKey<DecorationSet>("relievo-callout-layout");

/** How the pictures were seen last, for every page: a page opened again has its
 * rows at once. By the address a picture is loaded from. */
const seen = new Map<string, number>();
/** One for each picture of a large notebook is a few hundred KB; past that, from the start. */
const MOST_SEEN = 20_000;

/** The look, and what tells it how large the pictures are: a loaded one says so
 * itself, and those that come at one time are taken in together. */
const layoutLook = (images: PartSetup["images"]) => {
  const address = ({ type, attrs }: ProseNode): string => {
    if (type.name !== "wikilink") return images?.displayUrl(attrs.src as string) ?? (attrs.src as string);
    // `![[photo.jpg]]`: the file Obsidian would take (embeddedPictures.ts).
    const at = images?.embedded?.(attrs.source as string);
    return at && "url" in at ? at.url : (attrs.source as string);
  };
  const shapes: Shapes = (photo) => seen.get(address(photo));
  return $prose(
    () =>
      new Plugin<DecorationSet>({
        key: layoutKey,
        state: {
          init: (_, state) => layoutDecorations(state.doc, shapes),
          apply: (tr, set) => (tr.getMeta(layoutKey) ? layoutDecorations(tr.doc, shapes) : tr.docChanged ? updated(set, tr, shapes) : set),
        },
        props: { decorations: (state) => layoutKey.getState(state) },
        view: (view) => {
          let waiting: ReturnType<typeof setTimeout> | null = null;
          // (`load` doesn't bubble. A picture that can't be loaded says so by itself: images.ts.)
          const onLoad = (e: Event) => {
            const img = e.target;
            const tile = img instanceof HTMLImageElement ? img.closest(".layout-photo") : null;
            if (!(img instanceof HTMLImageElement) || !tile) return;
            // A large picture is made ready beside the page's own work, not in it.
            img.decoding = "async";
            const node = view.state.doc.nodeAt(view.posAtDOM(tile, 0));
            const shape = img.naturalWidth / img.naturalHeight;
            if (!isPhoto(node) || !(shape > 0)) return;
            const at = address(node!);
            if (seen.get(at) === shape) return;
            if (seen.size > MOST_SEEN) seen.clear();
            seen.set(at, shape);
            waiting ??= setTimeout(() => {
              waiting = null;
              if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(layoutKey, "shapes").setMeta("addToHistory", false));
            }, 16);
          };
          view.dom.addEventListener("load", onLoad, true);
          return {
            destroy: () => {
              if (waiting !== null) clearTimeout(waiting);
              view.dom.removeEventListener("load", onLoad, true);
            },
          };
        },
      }),
  );
};

// ---------------------------------------------------------------------------
// Lines of a photo grid

/** What `transactions` changed, as one range in the document after them; null when nothing was put in or taken out. */
function changedRange(transactions: readonly Transaction[], size: number): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (const tr of transactions) {
    for (const map of tr.mapping.maps) {
      if (from <= to) [from, to] = [map.map(from, -1), map.map(to, 1)];
      map.forEach((_start, _end, start, end) => {
        from = Math.min(from, start);
        to = Math.max(to, end);
      });
    }
  }
  return from > to ? null : { from: Math.max(0, from - 1), to: Math.min(size, to + 1) };
}

/** What to take out of a grid's block of text so that it has no empty line:
 * each empty one with the soft break after it, and those at the end with the
 * one before them. The break that ends the title stays, and so does one typed
 * with Shift+Enter, which has text to come. */
function emptyLines({ bodyFrom }: Callout, block: ProseNode, pos: number): { from: number; to: number }[] {
  const lines = linesOf(block, pos);
  let text = lines.length;
  while (text > 0 && lines[text - 1].blank) text--;
  const gone = lines.slice(0, text).filter((line) => line.blank && line.soft).map(({ from, to }) => ({ from, to: to + 1 }));
  const above = lines[text - 1];
  if (text > 0 && text < lines.length) {
    // Under the title one empty line may stay: the file has nothing of it.
    const keepBreak = !above.soft || above.to + 1 === bodyFrom;
    const from = keepBreak ? above.to + 1 : above.to;
    const to = pos + block.nodeSize - 1;
    if (above.soft && from < to) gone.push({ from, to });
  }
  return gone;
}

/** Whether `transactions` took a photo out of the paragraph that is at `pos` now. */
function lostPhoto(transactions: readonly Transaction[], before: EditorState, pos: number): boolean {
  const back = transactions.reduceRight((at, tr) => tr.mapping.invert().map(at), pos + 1);
  const $back = before.doc.resolve(back);
  if (!$back.parent.isTextblock) return false;
  const gone = (photo: number) => {
    let at = photo;
    return transactions.some((tr) => {
      const now = tr.mapping.mapResult(at, 1);
      at = now.pos;
      return now.deletedAfter;
    });
  };
  let lost = false;
  $back.parent.forEach((child, offset) => void (lost ||= isPhoto(child) && gone($back.start() + offset)));
  return lost;
}

/**
 * Takes away the empty lines an edit left in the photo grids it touched, and
 * the paragraph a grid's last photo was in: whatever removed the photo (a key, a
 * cut, a drag), the file loses its line and nothing else. One undo brings both
 * back.
 */
function tidyGrids(transactions: readonly Transaction[], before: EditorState, state: EditorState): Transaction | null {
  const changed = changedRange(transactions, state.doc.content.size);
  if (!changed) return null;
  const gone: { from: number; to: number }[] = [];
  state.doc.nodesBetween(changed.from, changed.to, (node, pos) => {
    const grid = readCallout(node, pos);
    if (grid?.parsed.type === "gallery") {
      node.forEach((child, offset) => {
        const at = pos + 1 + offset;
        if (!child.isTextblock || child.type.spec.code) return;
        const emptied = child.content.size === 0 && at !== grid.headerPos && lostPhoto(transactions, before, at);
        if (emptied) gone.push({ from: at, to: at + child.nodeSize });
        else gone.push(...emptyLines(grid, child, at));
      });
    }
    return !node.isTextblock;
  });
  if (gone.length === 0) return null;
  const tr = state.tr;
  for (const { from, to } of gone.sort((a, b) => b.from - a.from)) tr.delete(from, to);
  return tr;
}

const lines = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-layout-lines"),
      appendTransaction: (transactions, before, state) => tidyGrids(transactions, before, state),
    }),
);

// ---------------------------------------------------------------------------
// Commands

/** Runs a button's command, as one undo step. */
function run(view: EditorView, tr: Transaction) {
  dispatchAlone(view, tr.scrollIntoView());
  view.focus();
}

/** The columns block a column stands in, or null (a `[!col]` can be written anywhere). */
function columnsAround(doc: ProseNode, col: Callout): Callout | null {
  const $col = doc.resolve(col.pos);
  const columns = $col.depth > 0 ? readCallout($col.parent, $col.before()) : null;
  return columns?.parsed.type === "columns" ? columns : null;
}

/** Puts an empty column after the last one, `> > [!col]` and a line under it
 * for its text, with the caret on that line: text on the marker's line would be
 * a title, which Obsidian hides. Left empty, the file has the marker alone. */
function addColumn({ schema, tr }: EditorState, columns: Callout): Transaction {
  const { blockquote, hardbreak, paragraph, verbatim } = schema.nodes;
  const header = paragraph.create(null, [verbatim.create({ kind: "callout", source: "[!col]" }), hardbreak.create({ isInline: true })]);
  const last = columnsOf(columns).at(-1);
  const at = last ? last.pos + last.node.nodeSize : columns.pos + columns.node.nodeSize - 1;
  tr.insert(at, blockquote.create(null, header));
  return tr.setSelection(TextSelection.create(tr.doc, at + header.nodeSize));
}

/**
 * Takes a column away, never what is in it (the owner, 2026-12-23): that goes on in the
 * column before it, or at the start of the one after. With only one column left there
 * are no columns any more: what is in them stands on the page, one under the other.
 * The caret goes to the start of what moved.
 */
function takeColumnAway({ tr }: EditorState, columns: Callout, col: Callout): Transaction {
  const all = columnsOf(columns);
  if (all.length <= 2) {
    const start = textStart(col);
    intoPlainBlocks(tr, columns.pos);
    return tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.mapping.map(start), tr.doc.content.size)), 1));
  }
  const index = all.findIndex(({ pos }) => pos === col.pos);
  const { title, body } = unboxed(col);
  const moving = title ? [title, ...body] : body;
  tr.delete(col.pos, col.pos + col.node.nodeSize);
  const pos = index > 0 ? all[index - 1].pos : col.pos;
  const beside = readCallout(tr.doc.nodeAt(pos)!, pos)!;
  const end = pos + beside.node.nodeSize - 1;
  if (moving.length === 0) return tr.setSelection(index > 0 ? Selection.near(tr.doc.resolve(end), -1) : Selection.near(tr.doc.resolve(textStart(beside)), 1));
  if (isBlank(beside)) {
    tr.replaceWith(pos, end + 1, col.node);
    return tr.setSelection(Selection.near(tr.doc.resolve(pos + 1 + (textStart(col) - col.pos - 1)), 1));
  }
  let at: number;
  if (index > 0) {
    // An empty line at its end was somewhere to type, no line of the file.
    let last = beside.node.childCount - 1;
    for (at = end; last > writtenBody(beside).reduce((most, { index }) => Math.max(most, index), 0); last--) at -= beside.node.child(last).nodeSize;
    if (at < end) tr.delete(at, end);
  } else {
    at = headerHasBody(beside) ? partTitle(tr, beside) : beside.headerPos + beside.header.nodeSize;
    // What was right below the marker isn't any more; what comes there is.
    if (tr.doc.nodeAt(at)?.attrs.below) tr.setNodeAttribute(at, "below", false);
    const [first] = moving;
    if (first.type.name === "paragraph") moving[0] = first.type.create({ ...first.attrs, below: true }, first.content);
  }
  tr.insert(at, moving);
  return tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
}

type Places = ReadonlyMap<object, number>;
/** The grids photos are being picked or stored for: each place follows every
 * change of the page, and is gone with its grid. */
const placesKey = new PluginKey<Places>("relievo-photo-places");

function movePlaces(tr: Transaction, places: Places): Places {
  const change = tr.getMeta(placesKey) as { add?: [object, number]; remove?: object } | undefined;
  if (!change && (!tr.docChanged || places.size === 0)) return places;
  const next = new Map<object, number>();
  for (const [id, pos] of places) {
    const { pos: now, deletedAfter } = tr.mapping.mapResult(pos, 1);
    if (id !== change?.remove && !deletedAfter) next.set(id, now);
  }
  if (change?.add) next.set(...change.add);
  return next;
}

/** Stores the picked pictures one after another and puts each into the grid `id` stands for, from its `at`th photo on (by default after the last). */
async function addPhotos(view: EditorView, id: object, files: File[], upload: (file: File) => Promise<string>, at?: number) {
  let time: number | null = null;
  let put = 0;
  for (const file of files) {
    if (placeOf(view, id) === null) break;
    let src: string;
    try {
      src = await upload(file);
    } catch {
      // The page has said so (PageSession); the others are still added.
      continue;
    }
    const grid = placeOf(view, id);
    if (!grid) break;
    const tr = putPhoto(view.state.tr, grid, view.state.schema.nodes.image.create({ src }), at === undefined ? undefined : at + put++);
    // All of them are one undo step: the first starts it, and the history takes
    // changes next to each other at one time as one.
    if (time === null) newUndoStep(tr);
    else tr.setTime(time);
    time = tr.time;
    view.dispatch(tr);
  }
  if (view.isDestroyed) return;
  // The next words are the page's, below the photos (gridWords.ts).
  const grid = placeOf(view, id);
  const { state } = view;
  const below = time !== null && grid && gridAround(state.doc, state.selection)?.pos === grid.pos ? goBelow(state.tr, grid).setMeta("addToHistory", false) : state.tr;
  view.dispatch(newUndoStep(below.setMeta(placesKey, { remove: id })));
}

/** The grid `id` stands for as it is now, while photos can go into it. */
function placeOf(view: EditorView, id: object): Callout | null {
  if (view.isDestroyed || !view.editable) return null;
  const pos = placesKey.getState(view.state)?.get(id);
  const quote = pos === undefined ? null : view.state.doc.nodeAt(pos);
  const grid = quote ? readCallout(quote, pos!) : null;
  return grid?.parsed.type === "gallery" ? grid : null;
}

/** What asks for photos for the grid at a position, for each open editor. */
const pickers = new WeakMap<EditorView, (grid: Callout) => void>();

/** What takes photos for a grid, for each open editor. */
const takers = new WeakMap<EditorView, (grid: Callout, files: File[], at?: number) => void>();

/** Files pasted or dropped at `pos` (pictures.ts): the photo grid there takes
 * them, each one more tile: between the photos they are let go between (`at`, a
 * point of the window), or after the last one, as "Add photos" does. */
export function gridTakes(view: EditorView, pos: number, files: File[], at?: { x: number; y: number }): boolean {
  const place = at && placeInGrid(view, at);
  const grid = place ? gridAt(view.state.doc, place.pos) : calloutsAround(view.state.doc.resolve(pos)).find((callout) => callout.parsed.type === "gallery");
  const take = grid && takers.get(view);
  take?.(grid!, files, place?.index);
  return take !== undefined;
}

/** One editor's file input for photos, made when it is first needed. */
function photoPicker(view: EditorView, upload: (file: File) => Promise<string>) {
  let input: HTMLInputElement | null = null;
  /** The grid the open panel is for. */
  let wanted: object | null = null;
  const forget = () => {
    if (wanted && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(placesKey, { remove: wanted }));
    wanted = null;
  };
  const make = () => {
    const made = document.createElement("input");
    Object.assign(made, { type: "file", accept: "image/*", multiple: true, hidden: true, tabIndex: -1 });
    made.className = "layout-photo-input";
    made.addEventListener("change", () => {
      const files = Array.from(made.files ?? []).filter((file) => file.type.startsWith("image/"));
      // The input holds on to the files, which can be large.
      made.value = "";
      const id = wanted;
      wanted = null;
      if (id) void addPhotos(view, id, files, upload);
      view.focus();
    });
    made.addEventListener("cancel", forget);
    // Next to the editor's own element, inside the page's: a widget in the
    // editor can be drawn again while the panel is open.
    (view.dom.parentElement ?? view.dom).append(made);
    return made;
  };
  pickers.set(view, (grid) => {
    forget();
    wanted = {};
    view.dispatch(view.state.tr.setMeta(placesKey, { add: [wanted, grid.pos] }));
    input ??= make();
    input.click();
  });
  takers.set(view, (grid, files, at) => {
    const id = {};
    view.dispatch(view.state.tr.setMeta(placesKey, { add: [id, grid.pos] }));
    void addPhotos(view, id, files, upload, at);
  });
  return {
    destroy: () => {
      pickers.delete(view);
      takers.delete(view);
      input?.remove();
    },
  };
}

const photoPlaces = (images: PartSetup["images"]) =>
  $prose(
    () =>
      new Plugin<Places>({
        key: placesKey,
        state: { init: () => new Map(), apply: movePlaces },
        ...(images && { view: (view: EditorView) => photoPicker(view, images.upload) }),
      }),
  );

const PLUS = "M8 3.5v9M3.5 8h9";
const CROSS = "M4.5 4.5l7 7M11.5 4.5l-7 7";

/** A button for the chrome. It acts on the callout as it is when it is clicked. */
function button(name: string, label: string, icon: string, view: EditorView, act: () => void): HTMLButtonElement {
  const dom = document.createElement("button");
  dom.type = "button";
  dom.className = `callout-layout-button ${name}`;
  dom.title = label;
  dom.setAttribute("aria-label", label);
  const NS = "http://www.w3.org/2000/svg";
  const picture = document.createElementNS(NS, "svg");
  picture.setAttribute("viewBox", "0 0 16 16");
  picture.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(NS, "path");
  line.setAttribute("d", icon);
  picture.append(line);
  dom.append(picture);
  dom.addEventListener("click", () => {
    if (view.editable) act();
  });
  return dom;
}

const chrome = (images: PartSetup["images"]): ChromeButtons => (callout, view, current) => {
  if (!view.editable) return [];
  const { type } = callout.parsed;
  if (type === "gallery" && images) {
    const add = () => {
      const grid = current();
      if (grid?.parsed.type === "gallery") pickers.get(view)?.(grid);
    };
    return [button("callout-add-photo", "Add photos", PLUS, view, add)];
  }
  if (type === "columns") {
    const add = () => {
      const columns = current();
      if (columns?.parsed.type === "columns") run(view, addColumn(view.state, columns));
    };
    return [button("callout-add-column", "Add column", PLUS, view, add)];
  }
  if (type === "col" && columnsAround(view.state.doc, callout)) {
    const remove = () => {
      const col = current();
      const columns = col && columnsAround(view.state.doc, col);
      if (columns) run(view, takeColumnAway(view.state, columns, col));
    };
    return [button("callout-delete-column", "Remove column, keep its content", CROSS, view, remove)];
  }
  return [];
};

export function layout({ images }: PartSetup): CalloutPart {
  return { plugins: [layoutLook(images), lines, photoDrag, photoPlaces(images)], chrome: chrome(images) };
}
