// Folding a callout (Phase 4, Part 1): view state only. Which callouts are
// closed is this plugin's state, kept in memory while the page is open. It
// starts with every callout whose marker has the sign `-`; a click on the
// chevron (view.ts) is one transaction that carries only a meta, no document
// change and nothing for undo, so a fold is never an edit and never a save
// (docs/phase4/plan.md, owner question 1). A callout that appears later (typed,
// pasted, brought back by undo) is open.
//
// A closed callout has the class `is-collapsed`, which hides its body blocks
// (view.css); the header's text after the title's line break is hidden by a
// decoration, only while it is closed.
//
// Nothing stays hidden from the caret: a selection with an end in what a
// closed callout hides opens it, in the same update, so the page shows the
// text before the caret is put there (⌘↓, undo, a script, → at the title's
// end). ⌘A, which only covers it, doesn't. The other arrow keys skip what
// isn't shown, as the browser does with hidden text. Nothing hidden is deleted
// by a key at its edge either: that opens the callout first.
//
// ⌘↩ (Ctrl+Enter elsewhere) opens or closes the block the caret is in: the
// innermost one around it that has a sign, or the one selected as a whole. Enter
// is the same key on every layout, and Notion's for this. It comes before
// everything else that takes it, also where the keyboard is a code block's own:
// in a table or code outside such a block it leaves the table or the code, as
// before.
//
// The page closed and opened again in place (a rename, the other version of it)
// is shown as it was: `foldsOf` and `foldAs`, through PageSession's place.
//
// A page opened another day has its callouts as the person left them, too: those that
// stand otherwise than their marks say are kept by the app, outside the notebook
// (`unlikeMarks`, `foldAsKept`; lib/keptFolds.ts).

import type { Node as ProseNode, ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { TITLE_LENGTH, type KeptFold } from "../../lib/keptFolds";
import { pressed } from "../../lib/shortcuts";
import { tasksAt } from "../taskStates";
import { calloutsAround, forEachCallout, readCallout, type Callout } from "./find";
import { parseMarker } from "./marker";

interface FoldState {
  /** Right before each closed callout's quote, in document order. */
  folded: readonly number[];
  /** Right before each quote that was a closed callout and isn't one just now:
   * what is dropped on a title is in the callout, before its marker, until
   * keys.ts moves it above (`behindTheMarker`). Only for the rest of that change. */
  unsettled: readonly number[];
  /** Goes up when a callout is opened or closed, not when an edit only moves them. */
  version: number;
  decorations: DecorationSet;
}

/** A transaction's meta is a list of these: the callout at `pos` (in the document after it) is closed or opened. */
interface FoldChange {
  pos: number;
  folded: boolean;
}

export const foldKey = new PluginKey<FoldState>("relievo-callout-fold");

/** The callout at `pos` when it can be folded (its marker has a sign). */
function foldableAt(doc: ProseNode, pos: number): Callout | null {
  const quote = pos >= 0 && pos < doc.content.size ? doc.nodeAt(pos) : null;
  const callout = quote && readCallout(quote, pos);
  return callout?.parsed.fold ? callout : null;
}

/** Whether `pos` is in what `callout` hides while it is closed: past its title's end. */
const hides = (callout: Callout, pos: number) => pos > callout.titleTo && pos < callout.pos + callout.node.nodeSize;

const hidesEndOf = (callout: Callout, selection: Selection) => hides(callout, selection.anchor) || hides(callout, selection.head);

/** Whether the callout at `pos` is closed on screen. */
export const isFolded = (state: EditorState, pos: number): boolean => foldKey.getState(state)?.folded.includes(pos) ?? false;

/** Goes up each time a callout is opened or closed. */
export const foldVersion = (state: EditorState): number => foldKey.getState(state)?.version ?? 0;

/**
 * Closes or opens the callout at `pos` (a position in `tr.doc`) on screen,
 * with whatever else `tr` does. A selection with an end in what gets hidden
 * goes to the title's end: left there, it would open the callout again.
 */
export function setFolded(tr: Transaction, pos: number, folded: boolean): Transaction {
  const callout = foldableAt(tr.doc, pos);
  if (!callout) return tr;
  if (folded && hidesEndOf(callout, tr.selection)) tr.setSelection(TextSelection.create(tr.doc, callout.titleTo));
  const changes = (tr.getMeta(foldKey) as readonly FoldChange[] | undefined) ?? [];
  return tr.setMeta(foldKey, [...changes, { pos, folded }] satisfies FoldChange[]);
}

/** Opens a closed callout, closes an open one: a click on its chevron, or (`fromKey`) ⌘↩, which keeps the caret in view. */
export function toggleFold(view: EditorView, pos: number, fromKey = false) {
  const { state } = view;
  const active = view.dom.ownerDocument.activeElement;
  // A code block in the body has a focus of its own; hidden, it loses it.
  const focusInside = active !== view.dom && view.dom.contains(active) && !active?.closest(".callout-chrome");
  const tr = setFolded(state.tr, pos, !isFolded(state, pos)).setMeta("addToHistory", false);
  const moved = tr.selectionSet;
  view.dispatch(fromKey ? tr.scrollIntoView() : tr);
  if (moved && focusInside) view.focus();
}

/** Opens the closed callouts that hide the block at `pos`, which is to be shown (a link to its heading). */
export function openAround(view: EditorView, pos: number) {
  const { state } = view;
  const over = calloutsAround(state.doc.resolve(pos)).filter((callout) => hides(callout, pos) && isFolded(state, callout.pos));
  if (over.length === 0) return;
  view.dispatch(over.reduce((tr, callout) => setFolded(tr, callout.pos, false), state.tr).setMeta("addToHistory", false));
}

/**
 * For a search that goes from place to place (pageFind.ts): opens the closed
 * callouts that hide `pos`, and closes those of `opened`, which it opened for the
 * place before, that this one isn't in. One with the caret in it by now stays
 * open. Gives back the ones that are open only for `pos`.
 */
export function openOnlyFor(view: EditorView, pos: number | null, opened: readonly number[]): number[] {
  const { state } = view;
  const around = pos === null ? [] : calloutsAround(state.doc.resolve(pos)).filter((callout) => hides(callout, pos));
  const kept = opened.filter((at) => around.some((callout) => callout.pos === at));
  const hiding = around.filter((callout) => isFolded(state, callout.pos)).map((callout) => callout.pos);
  const left = opened.filter((at) => {
    const callout = kept.includes(at) ? null : foldableAt(state.doc, at);
    return callout && !isFolded(state, at) && !hidesEndOf(callout, state.selection);
  });
  if (hiding.length > 0 || left.length > 0) {
    const tr = state.tr.setMeta("addToHistory", false);
    for (const at of left) setFolded(tr, at, true);
    for (const at of hiding) setFolded(tr, at, false);
    view.dispatch(tr);
  }
  return [...kept, ...hiding];
}

/** Each callout of a page, in order, with whether it is closed on screen. */
export type Folds = readonly { type: string; closed: boolean }[];

export function foldsOf(state: EditorState): Folds {
  const folds: { type: string; closed: boolean }[] = [];
  forEachCallout(state.doc, ({ pos, parsed }) => folds.push({ type: parsed.type, closed: isFolded(state, pos) }));
  return folds;
}

/** Closes and opens the callouts of `tr.doc` as `folds` has them, when it holds the same ones; else they stay as the file says. */
export function foldAs(tr: Transaction, folds: Folds): Transaction {
  const found: Callout[] = [];
  forEachCallout(tr.doc, (callout) => found.push(callout));
  if (found.length !== folds.length || found.some(({ parsed }, i) => parsed.type !== folds[i].type)) return tr;
  found.forEach(({ pos }, i) => setFolded(tr, pos, folds[i].closed));
  return tr;
}

/** Every callout that can be folded, with what tells it from the others (lib/keptFolds.ts). */
function eachKnown(doc: ProseNode, visit: (callout: Callout, known: Omit<KeptFold, "closed">) => void) {
  const seen = new Map<string, number>();
  forEachCallout(doc, (callout) => {
    const { parsed, header, markerPos, titleFrom, titleTo } = callout;
    if (!parsed.fold) return;
    const title = header.textBetween(titleFrom - markerPos, titleTo - markerPos, "", " ").trim().slice(0, TITLE_LENGTH);
    const alike = `${parsed.type} ${title}`;
    const nth = seen.get(alike) ?? 0;
    seen.set(alike, nth + 1);
    visit(callout, { type: parsed.type, title, nth });
  });
}

/** The callouts that stand otherwise than their marks say. `forNow`: those a search has open only while its match is there. */
export function unlikeMarks(state: EditorState, forNow: readonly number[] = []): KeptFold[] {
  const kept: KeptFold[] = [];
  eachKnown(state.doc, ({ pos, parsed }, known) => {
    const closed = isFolded(state, pos) || forNow.includes(pos);
    if (closed !== (parsed.fold === "-")) kept.push({ ...known, closed });
  });
  return kept;
}

/** Closes and opens the callouts of `tr.doc` that `kept` has; the others stay as the file says. */
export function foldAsKept(tr: Transaction, kept: readonly KeptFold[]): Transaction {
  if (kept.length === 0) return tr;
  eachKnown(tr.doc, ({ pos }, { type, title, nth }) => {
    const fold = kept.find((each) => each.type === type && each.title === title && each.nth === nth);
    if (fold) setFolded(tr, pos, fold.closed);
  });
  return tr;
}

/** Tells `changed` after a callout was opened or closed (once whoever did it is done: a search notes what it opened only then). */
export const watchFolds = (changed: () => void) =>
  $prose(
    () =>
      new Plugin({
        key: new PluginKey("relievo-watch-folds"),
        view: () => ({ update: (view, before) => void (foldVersion(view.state) !== foldVersion(before) && queueMicrotask(changed)) }),
      }),
  );

/**
 * Where the callout that was at `pos` is after `tr`; null when it is gone or
 * can't be folded any more. It is the same callout while its quote or its
 * marker is still there: a command may replace either (another colour), but a
 * callout that only takes the place of a deleted one is another one.
 */
function mapped(tr: Transaction, pos: number): number | null {
  const quote = tr.mapping.mapResult(pos, 1);
  // The marker is the first thing in the header, the header in the quote.
  const marker = tr.mapping.mapResult(pos + 2, 1);
  if (!marker.deleted && foldableAt(tr.doc, marker.pos - 2)) return marker.pos - 2;
  return !quote.deleted && foldableAt(tr.doc, quote.pos) ? quote.pos : null;
}

/** Where `tr` put the callouts that were at `gone` and that it took away from there: one that is moved (dragged, or put back by undo) stays closed. */
function moved(tr: Transaction, gone: readonly number[]): number[] {
  const put: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    const later = tr.mapping.slice(i + 1);
    map.forEach((_from, _to, from, to) => void (to > from && put.push([later.map(from, -1), later.map(to, 1)])));
  });
  const there: Callout[] = [];
  forEachCallout(tr.doc, (callout) => void (put.some(([from, to]) => callout.pos >= from && callout.pos < to) && there.push(callout)));
  return gone.flatMap((pos) => {
    const was = tr.before.nodeAt(pos);
    const at = there.findIndex(({ node }) => was?.eq(node));
    return at < 0 ? [] : [there.splice(at, 1)[0].pos];
  });
}

function decorate(doc: ProseNode, folded: readonly number[]): DecorationSet {
  const decorations: Decoration[] = [];
  for (const pos of folded) {
    const { node, bodyFrom, headerEnd } = foldableAt(doc, pos)!;
    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "is-collapsed" }));
    // Not the title's line break: at its end, that is what the caret's place is measured by.
    if (bodyFrom !== null) decorations.push(Decoration.inline(bodyFrom, headerEnd, { class: "callout-hidden" }));
  }
  return DecorationSet.create(doc, decorations);
}

const initial = (doc: ProseNode): number[] => {
  const folded: number[] = [];
  forEachCallout(doc, ({ pos, parsed }) => {
    if (parsed.fold === "-") folded.push(pos);
  });
  return folded;
};

/**
 * What undo and redo do to a callout's sign shows: one closed (or opened) by
 * default is open (or closed) again. Without this ⌘Z after "Closed by default"
 * changed only the file, and seemed to do nothing.
 */
function signsBack(tr: Transaction): FoldChange[] {
  if (!tr.getMeta("history$")) return [];
  const changes: FoldChange[] = [];
  tr.steps.forEach((step, i) => {
    // Only a step that sets an attribute has its name.
    const { attr, pos, value } = step as unknown as { attr?: string; pos: number; value: unknown };
    if (attr !== "source" || typeof value !== "string") return;
    const before = parseMarker(String(tr.docs[i].nodeAt(pos)?.attrs.source));
    const after = parseMarker(value);
    // The marker is the first thing in the header, the header in the quote.
    if (before && after && before.fold !== after.fold) changes.push({ pos: tr.mapping.slice(i + 1).map(pos) - 2, folded: after.fold === "-" });
  });
  return changes;
}

function applied(tr: Transaction, state: FoldState): FoldState {
  const changes = [...((tr.getMeta(foldKey) as readonly FoldChange[] | undefined) ?? []), ...signsBack(tr)];
  const was = tr.getMeta("appendedTransaction") ? [...state.folded, ...state.unsettled] : state.folded;
  if (changes.length === 0 && (was.length === 0 || (!tr.docChanged && !tr.selectionSet))) return state;
  let folded = state.folded;
  const unsettled: number[] = [];
  if (tr.docChanged) {
    const now = new Set<number>();
    const gone: number[] = [];
    for (const pos of was) {
      const at = mapped(tr, pos);
      const quote = tr.mapping.mapResult(pos, 1);
      if (at !== null) now.add(at);
      else if (quote.deleted) gone.push(pos);
      else unsettled.push(quote.pos);
    }
    if (gone.length > 0) for (const pos of moved(tr, gone)) now.add(pos);
    folded = [...now].sort((a, b) => a - b);
  }
  if (changes.length > 0) {
    const now = new Set(folded);
    for (const { pos, folded } of changes) {
      if (folded && foldableAt(tr.doc, pos)) now.add(pos);
      else now.delete(pos);
    }
    folded = [...now].sort((a, b) => a - b);
  }
  const shown = folded.filter((pos) => !hidesEndOf(foldableAt(tr.doc, pos)!, tr.selection));
  const changed = changes.length > 0 || shown.length !== state.folded.length;
  if (!changed && !tr.docChanged) return state;
  return { folded: shown, unsettled, version: state.version + (changed ? 1 : 0), decorations: decorate(tr.doc, shown) };
}

/** The outermost closed callout that hides an end of `selection`, or null. */
export function foldedOver(state: EditorState, selection: Selection): Callout | null {
  for (const pos of foldKey.getState(state)?.folded ?? []) {
    const callout = foldableAt(state.doc, pos);
    if (callout && hidesEndOf(callout, selection)) return callout;
  }
  return null;
}

/** The closed callout with a body whose title ends at `$pos`, or null. */
function closedTitleEndingAt(state: EditorState, $pos: ResolvedPos): Callout | null {
  const callout = calloutsAround($pos).at(-1);
  if (!callout || $pos.pos !== callout.titleTo || !isFolded(state, callout.pos)) return null;
  return callout.titleBreak !== null || callout.node.childCount > 1 ? callout : null;
}

/**
 * An arrow key at the edge of a block whose neighbour is in a closed callout.
 * → at the end of the closed title goes into the body, which opens it: the way
 * in by the keys alone. ⌘→ stays at the line's end. The others go to the
 * nearest place that shows: the title's end from below, whatever comes after
 * the callout from above. For ↓ and ↑ between lines of text the browser does
 * that itself, and keeps the caret's column.
 */
function arrow(view: EditorView, event: KeyboardEvent): boolean {
  const { state } = view;
  if (event.ctrlKey || view.composing) return false;
  if (!event.key.startsWith("Arrow") || !foldKey.getState(state)?.folded.length) return false;
  if (event.shiftKey) return event.key === "ArrowRight" && !event.metaKey && selectInto(view);
  const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (event.metaKey && vertical) return false;
  const dir = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
  const { selection } = state;
  const inText = selection instanceof TextSelection;
  if (inText && (!selection.empty || !view.endOfTextblock(event.key.slice(5).toLowerCase() as "up" | "down" | "left" | "right"))) return false;
  if (!inText && !(selection instanceof NodeSelection && selection.node.isBlock)) return false;
  const $side = dir > 0 ? selection.$to : selection.$from;
  const next = Selection.findFrom(inText ? state.doc.resolve(dir > 0 ? $side.after() : $side.before()) : $side, dir);
  const callout = next && foldedOver(state, next);
  if (!next || !callout) return false;
  if (event.metaKey) return true;
  let target = next;
  if (event.key !== "ArrowRight") {
    if (vertical && inText && !(next instanceof NodeSelection)) return false;
    const past = dir > 0 ? Selection.findFrom(state.doc.resolve(callout.pos + callout.node.nodeSize), 1) : null;
    target = past ?? TextSelection.create(state.doc, callout.titleTo);
  }
  view.dispatch(state.tr.setSelection(target).scrollIntoView());
  return true;
}

/** ⇧→ at a closed title's end selects on into the body, which opens it; the
 * browser went over all of it, to the text after the callout. */
function selectInto(view: EditorView): boolean {
  const { doc, selection, tr } = view.state;
  const callout = selection instanceof TextSelection ? closedTitleEndingAt(view.state, selection.$head) : null;
  const next = callout && Selection.findFrom(doc.resolve(callout.bodyFrom ?? callout.headerEnd + 1), 1);
  if (!next) return false;
  view.dispatch(tr.setSelection(TextSelection.between(selection.$anchor, next.$from)).scrollIntoView());
  return true;
}

/** A letter key by what it types, or by its place on a layout without Latin
 * letters (as ProseMirror's own keymaps have it). */
export const letterOf = (event: KeyboardEvent): string =>
  /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.startsWith("Key") ? event.code.slice(3).toLowerCase() : "";

/** Deleting forward at a closed title's end opens the callout and deletes
 * nothing: what would go doesn't show. */
function openInstead(view: EditorView, event: Event): boolean {
  const { state } = view;
  const { selection } = state;
  const callout = selection instanceof TextSelection && selection.empty ? closedTitleEndingAt(state, selection.$head) : null;
  if (!callout) return false;
  event.preventDefault();
  view.dispatch(setFolded(state.tr, callout.pos, false).setMeta("addToHistory", false).scrollIntoView());
  return true;
}

/**
 * ⌦ and ⌃D (with ⌥ or ⌘ too), and ⌃K, before anything else takes them. ⌃K is
 * the browser's: at a block's end it joins the next one as it is drawn, and the
 * hidden lines of a closed callout there were lost, so that one is opened first.
 */
function deleteForward(view: EditorView, event: KeyboardEvent): boolean {
  if (!view.editable || event.isComposing) return false;
  const letter = event.ctrlKey ? letterOf(event) : "";
  if (event.key !== "Delete" && letter !== "d" && letter !== "k") return false;
  if (openInstead(view, event)) return true;
  const { state } = view;
  const { $head, empty } = state.selection;
  if (letter !== "k" || !empty || $head.depth === 0 || $head.parentOffset !== $head.parent.content.size) return false;
  const next = Selection.findFrom(state.doc.resolve($head.after()), 1);
  const callout = next && calloutsAround(next.$from).at(-1);
  if (callout && isFolded(state, callout.pos)) view.dispatch(setFolded(state.tr, callout.pos, false).setMeta("addToHistory", false));
  return false;
}

/** The callout ⌘↩ is for: the innermost around the caret that can be closed, or the one selected as a whole. */
function calloutToFold({ doc, selection }: EditorState): Callout | null {
  const whole = selection instanceof NodeSelection ? foldableAt(doc, selection.from) : null;
  return whole ?? calloutsAround(selection.$head).filter(({ parsed }) => parsed.fold).at(-1) ?? null;
}

/** ⌘↩, before anything else on the page sees it: ProseMirror, Milkdown's tables and a code block's own editor leave alone a key whose default was prevented. */
function foldByKey(view: EditorView, event: KeyboardEvent) {
  if (!pressed(event, "fold") || event.defaultPrevented) return;
  // A field of its own (a picture's caption) or a button has the keyboard.
  if ((event.target as Element).closest("input, textarea, button")) return;
  // In a task it ticks that (taskStates.ts).
  const callout = tasksAt(view.state).length > 0 ? null : calloutToFold(view.state);
  if (!callout) return;
  event.preventDefault();
  if (!event.repeat) toggleFold(view, callout.pos, true);
}

export const folding = $prose(
  () =>
    new Plugin<FoldState>({
      key: foldKey,
      state: {
        init: (_, state) => {
          const folded = initial(state.doc);
          return { folded, unsettled: [], version: 0, decorations: decorate(state.doc, folded) };
        },
        apply: applied,
      },
      view: (view) => {
        const onKey = (event: KeyboardEvent) => foldByKey(view, event);
        view.dom.addEventListener("keydown", onKey, true);
        return { destroy: () => view.dom.removeEventListener("keydown", onKey, true) };
      },
      props: {
        decorations: (state) => foldKey.getState(state)?.decorations,
        handleKeyDown: arrow,
        handleDOMEvents: {
          keydown: deleteForward,
          // The same without a key (dictation, a menu).
          beforeinput: (view, event) => /^delete.*Forward$/.test((event as InputEvent).inputType) && openInstead(view, event),
        },
      },
    }),
);
