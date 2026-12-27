// Pictures pasted or dropped into the page (tester 1, findings 7 and 8).
//
// Milkdown put a picture where the caret or the mouse was in the text, so a
// drop split a sentence in the middle of a word; a pasted one came below the
// caret, often below the window's edge too, and what was typed next went above
// it. Here a picture is a block among blocks:
// - it never goes into a line of text. A dropped one goes above or below the
//   block it is let go on, by which half the mouse is on (above a quote, when
//   that is its first line; a table is one block); one let go below the page's
//   text goes to its end (EditorPane.tsx). A pasted one goes above the caret's line
//   when the caret is at its start (an empty line, usually), else below it;
// - the caret waits on a line of its own under it, from the moment of the paste
//   or drop, so what is typed while the file is stored is already below it. That
//   line isn't saved while it is empty (a spare line, as after `/page`'s card); an
//   empty line of the page's own becomes one only once the picture is there;
// - it is scrolled into view when it lands, and again when it is drawn, since
//   only then its height is known.
//
// A photo grid takes them itself, each one more tile (callouts/layout.ts).
//
// A file that isn't a picture can't go on a page yet: the page says so instead
// of doing nothing (finding 16). Milkdown's own upload plugin never gets files.

import { imageBlockSchema } from "@milkdown/kit/component/image-block";
import { editorViewOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import type { ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { headerHasBody, hidesTitleRow, readCallout, type Callout } from "./callouts/find";
import { partTitle } from "./callouts/keys";
import { gridTakes } from "./callouts/layout";

export interface PictureStore {
  /** Stores an added image; returns the link to write in the page. It says
   * itself what went wrong when it can't. */
  upload: (file: File) => Promise<string>;
  /** Tells the person something about what they added. */
  notice?: (message: string) => void;
}

/** What takes files let go at a point of the window, by editor view. */
const takers = new WeakMap<EditorView, (files: File[], at: { x: number; y: number }) => void>();

/** Adds files let go at `at`, outside the page's text too. */
export const dropFiles = (view: EditorView, files: File[], at: { x: number; y: number }) => takers.get(view)?.(files, at);

export const isPicture = (file: File) => file.type.startsWith("image/");

const named = (files: File[]) => (files.length === 1 ? `“${files[0].name}” wasn't` : `“${files[0].name}” and ${files.length - 1} more weren't`);

/** How deep the block `$pos` is in is: its line, or the table it is in. */
function blockDepth($pos: ResolvedPos): number {
  for (let d = 1; d <= $pos.depth; d++) if ($pos.node(d).type.spec.tableRole === "table") return d;
  return $pos.depth;
}

/** The place for a block above or below what `$pos` is in: right beside its
 * line, or beside the table it is in. Nothing goes above the first line of a
 * list item (an item starts with a line), so there it is below it. */
function beside(ctx: Ctx, $pos: ResolvedPos, side: "above" | "below"): number {
  const image = imageBlockSchema.type(ctx);
  for (let d = blockDepth($pos); d > 0; d--) {
    const [parent, index] = [$pos.node(d - 1), $pos.index(d - 1)];
    if (side === "above" && parent.canReplaceWith(index, index, image)) return $pos.before(d);
    if (parent.canReplaceWith(index + 1, index + 1, image)) return $pos.after(d);
  }
  return $pos.pos;
}

/** The callout whose title line `$pos` is on, or the first line of its body, while one
 * paragraph holds both: on screen they are two lines, and a picture goes between them. */
function titleAndBody($pos: ResolvedPos): Callout | null {
  const callout = $pos.depth > 1 && $pos.index(-1) === 0 ? readCallout($pos.node(-1), $pos.before(-1)) : null;
  return callout && headerHasBody(callout) ? callout : null;
}

/** Where pictures let go at `at` go: beside the block at that height, however
 * far left or right of the text, or at the page's start or end. */
function dropPlace(ctx: Ctx, view: EditorView, tr: Transaction, at: { x: number; y: number }): number {
  const { doc } = view.state;
  // An empty last line stays last.
  const last = doc.lastChild;
  const end = last?.type.name === "paragraph" && last.content.size === 0 ? doc.content.size - last.nodeSize : doc.content.size;
  const blocks = Array.from(view.dom.children);
  const under = end > 0 ? view.nodeDOM(end - doc.resolve(end).nodeBefore!.nodeSize) : null;
  if (under instanceof Element ? at.y > under.getBoundingClientRect().bottom : end === 0) return end;
  if (at.y < (blocks[0]?.getBoundingClientRect().top ?? 0)) return 0;
  const box = view.dom.getBoundingClientRect();
  const left = at.x > box.left && at.x < box.right ? at.x : box.left + box.width / 2;
  const found = view.posAtCoords({ left, top: at.y });
  if (!found) return end;
  const $pos = doc.resolve(found.pos);
  if ($pos.depth === 0) return $pos.pos;
  const callout = titleAndBody($pos);
  if (callout) {
    const middle = (pos: number) => {
      const { top, bottom } = view.coordsAtPos(pos);
      return (top + bottom) / 2;
    };
    const isColumn = callout.parsed.type === "col";
    if (at.y < middle(callout.bodyFrom!) && (isColumn || (!hidesTitleRow(callout) && at.y >= middle(callout.titleTo)))) return partTitle(tr, callout);
  }
  let depth = blockDepth($pos);
  const block = view.nodeDOM($pos.before(depth));
  const line = block instanceof Element ? block.getBoundingClientRect() : null;
  if (!line || at.y >= line.top + line.height / 2) return beside(ctx, $pos, "below");
  // Above a quote's first line is above the quote: a callout starts with its header.
  // A column's first line has nothing above it: what is let go there is for the column.
  const own = depth;
  if (depth > 1 && $pos.index(depth - 1) === 0 && readCallout($pos.node(depth - 1), 0)?.parsed.type === "col") return beside(ctx, $pos, "below");
  while (depth > 1 && $pos.node(depth - 1).type.name === "blockquote" && $pos.index(depth - 1) === 0) depth--;
  return depth < own ? $pos.before(depth) : beside(ctx, $pos, "above");
}

/** Where a picture goes, whether the line under it was made for it, and whether
 * that is the page's own empty line, which the picture takes the place of. */
interface Place {
  pos: number;
  made: boolean;
  takes?: boolean;
}

/** Puts the caret on an empty line at `pos`, under a picture that comes there:
 * the one there is, or a new one. */
function lineUnder(view: EditorView, tr: Transaction, pos: number): Place {
  const { paragraph } = view.state.schema.nodes;
  const next = tr.doc.nodeAt(pos);
  const made = !(next?.type === paragraph && next.content.size === 0);
  if (made) tr.insert(pos, paragraph.create({ spare: true }));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)));
  return { pos, made };
}

/** Where a pasted picture goes, with the caret under it. */
function pastePlace(ctx: Ctx, view: EditorView): Place {
  const { selection, tr } = view.state;
  const { $to } = selection;
  const line = $to.parent;
  const callout = selection instanceof TextSelection ? titleAndBody($to) : null;
  if (callout && $to.pos <= callout.bodyFrom!) {
    const pos = partTitle(tr, callout);
    // At the start of the body it goes above that, as at the start of any line.
    if (!selection.empty || $to.pos < callout.bodyFrom!) return lineUnder(view, tr, pos);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)));
    return { pos, made: false };
  }
  if (selection.empty && line.isTextblock && $to.parentOffset === 0) {
    const pos = beside(ctx, $to, "above");
    // The caret's own line stays under the picture.
    if (pos === $to.before()) return { pos, made: false, takes: true };
    // The empty first line of a list item stays above the picture, and out of
    // the file, as for an item that starts with a block (listMenu.ts).
    if (line.content.size === 0 && $to.node(-1).type.name === "list_item") tr.setNodeAttribute($to.before(-1), "leadingBlock", true);
  }
  return lineUnder(view, tr, selection instanceof NodeSelection ? selection.to : beside(ctx, $to, "below"));
}

const key = new PluginKey<DecorationSet>("relievo-pictures");

/** The plugin and the paste and drop handlers; `store` keeps the files. */
export const pictures = ({ upload, notice }: PictureStore) =>
  $prose((ctx) => {
    /** Whether the caret is still on the line at `pos`, under the picture. */
    const isUnder = ({ state: { selection } }: EditorView, pos: number) => selection.$from.depth > 0 && selection.$from.before() === pos;

    /** Once the picture before `pos` is drawn, scrolls again to the caret under
     * it: the page grew by its height. */
    const scrollWhenDrawn = (view: EditorView, pos: number) => {
      const stop = () => {
        view.dom.removeEventListener("load", onLoad, true);
        clearTimeout(timer);
      };
      const onLoad = () => {
        stop();
        requestAnimationFrame(() => {
          if (!view.isDestroyed && isUnder(view, pos)) view.dispatch(view.state.tr.scrollIntoView());
        });
      };
      // `load` doesn't bubble, but is seen on its way down.
      view.dom.addEventListener("load", onLoad, true);
      const timer = setTimeout(stop, 10_000);
    };

    /** Stores the pictures and puts them at `pos`, which follows what changes on
     * the page meanwhile. */
    const add = (view: EditorView, files: File[], { pos, made, takes }: Place) => {
      const id = {};
      view.dispatch(view.state.tr.setMeta(key, { add: { id, pos } }));
      void Promise.allSettled(files.map(upload)).then((stored) => {
        if (view.isDestroyed) return;
        const place = key.getState(view.state)?.find(undefined, undefined, (spec) => spec.id === id)[0]?.from;
        const tr = view.state.tr.setMeta(key, { remove: id });
        const nodes = stored.flatMap((image) =>
          image.status === "fulfilled" ? [imageBlockSchema.type(ctx).create({ src: image.value })] : [],
        );
        if (place === undefined) return view.dispatch(tr);
        if (!nodes.length) {
          // Nothing came: the new line goes again, if nothing was typed in it.
          const line = made ? tr.doc.nodeAt(place) : null;
          if (line?.attrs.spare && line.content.size === 0) {
            tr.delete(place, place + line.nodeSize);
            tr.setSelection(Selection.near(tr.doc.resolve(place), -1));
          }
          return view.dispatch(tr);
        }
        tr.insert(place, nodes);
        const under = place + nodes.reduce((size, node) => size + node.nodeSize, 0);
        const line = takes ? tr.doc.nodeAt(under) : null;
        // (With the picture, so that undoing it leaves the line as it was.)
        if (line?.type.name === "paragraph" && line.content.size === 0) tr.setNodeAttribute(under, "spare", true);
        view.dispatch(tr);
        if (!isUnder(view, under)) return;
        view.dispatch(view.state.tr.scrollIntoView());
        scrollWhenDrawn(view, under);
      });
    };

    /** The pictures among `files`; the page says what it can't take. */
    const taken = (files: File[]) => {
      const others = files.filter((file) => !isPicture(file));
      if (others.length) notice?.(`${named(others)} added: only pictures can go on a page for now.`);
      return files.filter(isPicture);
    };

    const drop = (view: EditorView, all: File[], at: { x: number; y: number }) => {
      const files = taken(all);
      if (!files.length || !view.editable) return;
      const on = view.posAtCoords({ left: at.x, top: at.y });
      if (on && gridTakes(view, on.pos, files, at)) return view.focus();
      const { tr } = view.state;
      const place = lineUnder(view, tr, dropPlace(ctx, view, tr, at));
      view.focus();
      add(view, files, place);
    };

    // As the view's own props these come before every plugin's: Milkdown's
    // clipboard plugin pastes everything itself (.claude/rules/editor.md).
    ctx.update(editorViewOptionsCtx, (prev) => ({
      ...prev,
      handlePaste: (view, event, slice) => {
        const data = event.clipboardData;
        const files = Array.from(data?.files ?? []);
        // Copied from a web page, a picture is pasted as the link it has there.
        if (!files.length || data!.getData("text/html")) return prev.handlePaste?.(view, event, slice) ?? false;
        const images = taken(files);
        if (images.length && !gridTakes(view, view.state.selection.to, images)) add(view, images, pastePlace(ctx, view));
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (moved || !files.length) return prev.handleDrop?.(view, event, slice, moved) ?? false;
        drop(view, files, { x: event.clientX, y: event.clientY });
        return true;
      },
    }));

    return new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, set) => {
          const change = tr.getMeta(key) as { add?: { id: object; pos: number }; remove?: object } | undefined;
          let next = set.map(tr.mapping, tr.doc);
          if (change?.add) {
            const note = () => {
              const el = document.createElement("span");
              el.className = "relievo-adding-picture";
              el.textContent = "Adding the picture…";
              return el;
            };
            next = next.add(tr.doc, [Decoration.widget(change.add.pos, note, { id: change.add.id, side: -1 })]);
          }
          if (change?.remove) next = next.remove(next.find(undefined, undefined, (spec) => spec.id === change.remove));
          return next;
        },
      },
      props: { decorations: (state) => key.getState(state) },
      view: (view) => {
        takers.set(view, (files, at) => drop(view, files, at));
        return {};
      },
    });
  });
