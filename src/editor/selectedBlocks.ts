// A block can be selected as a whole (a ProseMirror node selection): an
// image or a divider when it's clicked, or when the caret is moved onto it
// at the start or end of a page (⌘↑, ⌘↓); any block when the block handle's
// grip is pressed, or right after a block is dragged and dropped (ProseMirror
// selects the dropped block). ProseMirror then replaced the selected block
// with whatever came next, so a click on an image and a key deleted the
// image, and nothing on screen showed the image was selected (black-box
// report 2026-11-24, BB-01: loses data); a dragged list went the same way.
//
// Here text typed, pasted, picked (emoji, dictation) or composed while a
// block is selected goes into a new line right after it instead (a new list
// item after a selected list item), and a selected image or divider is
// outlined (selectedBlocks.css; ProseMirror's own style outlines the rest).
// Backspace and Delete still remove the block: that's asked for. Enter adds
// a line next to it, as ProseMirror already does. A paste or a composition
// gets an empty line after the block to land in (ProseMirror's paste
// handlers, Milkdown's clipboard plugin among them, replace the selection),
// and the line goes again if nothing landed in it (an empty clipboard, a
// cancelled composition). A pasted picture goes above that line (pictures.ts).
//
// A table cell's line selected as a whole (one click did that, before
// tableLook.ts) can't get a line after it: a cell holds one line. What comes next goes at the end of its text instead.
// Before, it went nowhere (keys typed right after that click were lost).
//
// A picture in a line (one that starts a list item) is selected by a click too. What
// comes next goes right after it, on its line. But nothing goes among the photos of a
// grid, whether one is selected or the caret stands there: it goes below the grid
// (callouts/gridWords.ts).

import { editorViewOptionsCtx } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { belowGrid, gridAround } from "./callouts/gridWords";
import { isPhoto } from "./callouts/photos";
import { isPicture } from "./pictures";
import { selectedCellLineEnd } from "./syntax/cellBreaks";
import "./selectedBlocks.css";

/** The selection when it is a whole block that holds something, or null.
 * An empty paragraph selected whole (Crepe selects an empty table cell's
 * paragraph so on a click) loses nothing when typing replaces it, and the
 * slash menu and the rest expect that. */
function selectedBlock(state: EditorState): NodeSelection | null {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection) || !(sel.node.isBlock || isPhoto(sel.node))) return null;
  return sel.node.isTextblock && sel.node.content.size === 0 ? null : sel;
}

/** The node that can hold `text` right after the selected block: a
 * paragraph, or in a list a new item; null when neither fits there. */
function lineFor(state: EditorState, sel: NodeSelection, text: string): ProseNode | null {
  const { paragraph } = state.schema.nodes;
  if (!paragraph) return null;
  const line = paragraph.create(null, text ? state.schema.text(text) : null);
  const $after = state.doc.resolve(sel.to);
  const fits = (node: ProseNode) => $after.parent.canReplaceWith($after.index(), $after.index(), node.type);
  if (fits(line)) return line;
  const item = sel.node.type.name === "list_item" ? sel.node.type.createAndFill(null, line) : null;
  return item && fits(item) ? item : null;
}

/**
 * A transaction that puts a new line holding `text` right after the
 * selected block, with the caret at its end (for a cell's line: `text` at the
 * end of its text); null when there is no such selection or no line can go
 * there.
 */
export function lineAfterSelectedBlock(state: EditorState, text: string): Transaction | null {
  const below = belowGrid(state, text);
  if (below) return below;
  const sel = selectedBlock(state);
  if (sel?.node.isInline) {
    // Not in its link, when it is in one.
    const tr = text ? state.tr.insert(sel.to, state.schema.text(text)) : state.tr;
    return tr.setSelection(TextSelection.create(tr.doc, sel.to + text.length)).setStoredMarks([]).scrollIntoView();
  }
  const cellLineEnd = sel ? selectedCellLineEnd(state) : null;
  if (cellLineEnd !== null) {
    const tr = state.tr.setSelection(TextSelection.create(state.doc, cellLineEnd));
    return (text ? tr.insertText(text) : tr).scrollIntoView();
  }
  const line = sel && lineFor(state, sel, text);
  if (!sel || !line) return null;
  const tr = state.tr.insert(sel.to, line);
  // The end of the new line's text: past the line's (and an item's) opening.
  const end = sel.to + line.nodeSize - (line.type.name === "paragraph" ? 1 : 2);
  return tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView();
}

/** Whether what comes next would take the place of a selected block, or land among a
 * grid's photos. */
const isKept = (state: EditorState) => selectedBlock(state) !== null || gridAround(state.doc, state.selection) !== null;

/** Types `text` after the selected block; true when a block was selected
 * (even if nothing could be typed, so the block is never replaced). */
function typeAfterSelectedBlock(view: EditorView, text: string): boolean {
  if (!isKept(view.state)) return false;
  const tr = lineAfterSelectedBlock(view.state, text.replace(/\r?\n/g, " "));
  if (tr) view.dispatch(tr);
  return true;
}

/** Puts the caret into a new empty line after the selected block (at the
 * end of a cell's text), so a paste or a composition lands there. Returns
 * where the new line is (no `line` for a cell), or null when no block is
 * selected or nothing can go after it. */
function stepOffSelectedBlock(view: EditorView): { line?: number } | null {
  const below = belowGrid(view.state);
  if (below) {
    view.dispatch(below);
    return {};
  }
  const sel = selectedBlock(view.state);
  const tr = sel && lineAfterSelectedBlock(view.state, "");
  if (!sel || !tr) return null;
  const inCellLine = sel.node.isInline || selectedCellLineEnd(view.state) !== null;
  view.dispatch(tr);
  return inCellLine ? {} : { line: sel.to };
}

/** Where the empty line (or list item) made for a composition is, while it is on. */
const composing = new WeakMap<EditorView, number>();

/** The empty line made at `at` goes again if nothing landed in it, and the
 * block is selected again. */
function dropUnusedLine(view: EditorView, at: number | undefined) {
  if (at === undefined || view.isDestroyed) return;
  const line = view.state.doc.nodeAt(at);
  const empty =
    line?.type.name === "paragraph"
      ? line.content.size === 0
      : line?.type.name === "list_item" && line.childCount === 1 && line.firstChild!.content.size === 0;
  if (!line || !empty) return;
  const before = view.state.doc.resolve(at).nodeBefore;
  const tr = view.state.tr.delete(at, at + line.nodeSize);
  if (before) tr.setSelection(NodeSelection.create(tr.doc, at - before.nodeSize));
  view.dispatch(tr.setMeta("addToHistory", false));
}

/** Text that comes without a key press (the emoji picker, dictation, a spelling
 * suggestion picked from the menu): with a block selected, the browser would put it in
 * the block's place. */
function textWithoutKey(view: EditorView, input: InputEvent): boolean {
  if (view.composing || !isKept(view.state)) return false;
  if (input.inputType !== "insertText" && input.inputType !== "insertReplacementText") return false;
  const text = input.data ?? input.dataTransfer?.getData("text/plain") ?? "";
  if (!text) return false;
  input.preventDefault();
  return typeAfterSelectedBlock(view, text);
}

function startComposing(view: EditorView): boolean {
  const line = stepOffSelectedBlock(view)?.line;
  if (line !== undefined) composing.set(view, line);
  return false;
}

export const selectedBlocks = $prose((ctx) => {
  // As the view's own props these come before every plugin's: Milkdown puts such text
  // between two pictures of a line itself, a grid's photos too.
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handleDOMEvents: { ...prev.handleDOMEvents, beforeinput: textWithoutKey, compositionstart: startComposing },
  }));
  return new Plugin({
    key: new PluginKey("relievo-selected-blocks"),
    props: {
      // A key typed with a block selected comes through keypress, where
      // ProseMirror asks handleKeyPress before any plugin's
      // handleTextInput (input rules among them).
      handleKeyPress: (view, event) => {
        if (!event.charCode || event.ctrlKey || event.metaKey) return false;
        const text = String.fromCharCode(event.charCode);
        if (/[\r\n]/.test(text)) return false;
        return typeAfterSelectedBlock(view, text);
      },
      handleTextInput: (view, _from, _to, text) => typeAfterSelectedBlock(view, text),
      handleDOMEvents: {
        // Before ProseMirror's own paste handling (and every plugin's
        // handlePaste): with a block selected, the paste lands in a new
        // line after it. Where no line can go, nothing is pasted.
        paste: (view, event) => {
          if (!isKept(view.state)) return false;
          // (Pictures become photos of the grid: pictures.ts.)
          if (gridAround(view.state.doc, view.state.selection) && Array.from(event.clipboardData?.files ?? []).some(isPicture)) return false;
          const step = stepOffSelectedBlock(view);
          if (!step) {
            event.preventDefault();
            return true;
          }
          // Pasted pictures go above that line, however long they take (pictures.ts).
          if (Array.from(event.clipboardData?.files ?? []).some(isPicture)) return false;
          if (step.line !== undefined) setTimeout(() => dropUnusedLine(view, step.line), 100);
          return false;
        },
        compositionend: (view) => {
          const at = composing.get(view);
          composing.delete(view);
          if (at !== undefined) setTimeout(() => dropUnusedLine(view, at), 50);
          return false;
        },
      },
    },
  });
});
