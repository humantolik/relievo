// Part 1 of Phase 4 (docs/phase4/plan.md): cards, toggles, colored blocks and
// any other callout on screen (folding them is fold.ts's). Everything here is a
// look over the document: decorations, a widget that isn't part of it, and
// view.css.
//
// - The chrome (index.ts has the contract) sits right after the header, in the
//   quote and not in the header's text, and is placed over the title's line by
//   CSS: the chevron of a callout with a sign, the icon of one of Obsidian's
//   types or an unknown one, then the other parts' buttons.
// - The marker takes no room (view.css). It stays a box with a line's height
//   and no width, not `display: none`: in an empty title it is what is left of
//   the caret, and Milkdown places its menus and tooltips by that.
// - An empty title says so. A card's or toggle's shows "Title", muted (with a body under
//   it only while the caret or the pointer is there: it is no part of the page); any
//   other callout's shows its type's name, as Obsidian does. A block, columns,
//   a column or a photo grid has no title row at all when its title is empty,
//   unless it can be folded: the row holds the chevron. A title the file gives
//   one of those is shown muted (Obsidian's snippet hides it): text in the file
//   is never invisible here.
//
// THE CARET. The marker can't be seen, so the caret never stops before it, on
// it, or on the space that must follow it (`[!card]Title` isn't a callout to
// Obsidian): it goes to where the title's text starts (titleStart), or to the
// body's where there is no title row. ← there goes to the block before. A
// selection inside the callout starts there too, so replacing it (a
// triple click and a key) never takes the marker along. Whatever is put right
// after the marker gets the space it needs, or keeps it, so typing in an
// empty title and deleting a title's first word leave a callout. An edit
// brought back by undo is left exactly as it was.

import type { Node as ProseNode, ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import {
  calloutsAround,
  forEachCallout,
  hasTitle,
  headerHasBody,
  hidesTitleRow,
  isCraftBlock,
  isMarker,
  isUntitled,
  nameOf,
  readCallout,
  textStart,
  titleStart,
  type Callout,
} from "./find";
import { shortcutName } from "../../lib/shortcuts";
import { foldedOver, folding, foldVersion, isFolded, letterOf, toggleFold } from "./fold";
import { parseMarker, withFold } from "./marker";
import type { CalloutPart, ChromeButtons, PartSetup } from "./types";
import "./view.css";

// ---------------------------------------------------------------------------
// The title

/** Types whose empty title shows "Title". */
const TITLED = new Set(["card", "toggle"]);

const titleIsEmpty = (callout: Callout) => callout.titleFrom === callout.titleTo;

/** What a header's look needs besides the contract's attributes (view.css). */
function headerLook(callout: Callout): Record<string, string> {
  const { bodyFrom, node, parsed } = callout;
  const { type } = parsed;
  // A new block's one line, still empty, is after the title's break (keys.ts).
  const hasBody = node.childCount > 1 || headerHasBody(callout);
  const hidden = hidesTitleRow(callout);
  if (hidden && hasBody) return { class: bodyFrom === null ? "callout-no-title callout-no-line" : "callout-no-title" };
  if (!isUntitled(callout)) {
    if (hasTitle(callout)) return {};
    return TITLED.has(type) ? { class: hasBody ? "callout-title-hint callout-title-optional" : "callout-title-hint", "data-callout-title": "Title" } : { "data-callout-title": nameOf(type) };
  }
  if (hasTitle(callout)) return { class: "callout-title-muted" };
  // With nothing in it, it looks the same just made and opened from the file.
  return {
    class: hidden ? "callout-no-title callout-title-muted" : "callout-title-muted",
    "data-callout-title": type === "col" && !hasBody ? "Empty column" : nameOf(type),
  };
}

// ---------------------------------------------------------------------------
// The chrome

const PENCIL = "M10.8 2.7 13.3 5.2 5.7 12.8 2.6 13.4 3.2 10.3Z";
const CIRCLE = "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Z";
const ICONS: Record<string, string> = Object.fromEntries(
  (
    [
      ["abstract summary tldr", "M3.8 2.5h8.4v11H3.8ZM6 5.6h4M6 8h4M6 10.4h2.4"],
      ["info", `${CIRCLE}M8 7.4v3.4M8 5.1v.1`],
      ["todo", `${CIRCLE}M5.4 8.2l1.8 1.8 3.4-3.9`],
      ["important", `${CIRCLE}M8 5v3.8M8 11v.1`],
      ["tip hint", "M6.4 13.7h3.2M6.2 11.4h3.6v-.8c0-.6.3-1.1.8-1.5a4.1 4.1 0 1 0-5.2 0c.5.4.8.9.8 1.5Z"],
      ["success check done", "M3 8.6l3.3 3.3L13 4.6"],
      ["question help faq", `${CIRCLE}M6.3 6.4a1.7 1.7 0 1 1 2.5 1.5c-.5.3-.8.6-.8 1.2M8 11.1v.1`],
      ["warning caution attention", "M8 2.6 14.2 13.2H1.8ZM8 6.4v3.1M8 11.3v.1"],
      ["failure fail missing", "M4 4l8 8M12 4l-8 8"],
      ["danger error", "M8.9 1.9 3.4 9H8l-.9 5.1L12.6 7H8Z"],
      ["bug", "M8 5.4a3 3 0 0 1 3 3v2a3 3 0 0 1-6 0v-2a3 3 0 0 1 3-3ZM6.4 5.6 5 3.6M9.6 5.6 11 3.6M5 8.6H2.4M13.6 8.6H11M5.2 11.4l-2 1.6M10.8 11.4l2 1.6"],
      ["example", "M6 4h7.4M6 8h7.4M6 12h7.4M2.8 4h.1M2.8 8h.1M2.8 12h.1"],
      ["quote cite", "M6.6 4C4.4 4.8 3 6.6 3 9.4M9.8 9.4a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 0 0-3.4 0C9.8 6.6 11.2 4.8 13.4 4M3 9.4a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 0 0-3.4 0"],
    ] as const
  ).flatMap(([types, path]) => types.split(" ").map((type) => [type, path])),
);

function svg(path: string): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const picture = document.createElementNS(NS, "svg");
  picture.setAttribute("viewBox", "0 0 16 16");
  picture.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(NS, "path");
  line.setAttribute("d", path);
  picture.append(line);
  return picture;
}

/** One callout's chrome: it is drawn once and kept while its marker's type and
 * its having a sign stay (the widget's key), so a click finds the callout again. */
function chromeDom(drawn: Callout, view: EditorView, getPos: () => number | undefined, buttons: ChromeButtons): HTMLElement {
  const current = () => {
    const pos = getPos();
    // Right after the header: the innermost callout there is this one.
    return pos === undefined ? null : (calloutsAround(view.state.doc.resolve(pos)).at(-1) ?? null);
  };
  const chrome = document.createElement("div");
  chrome.className = "callout-chrome";
  chrome.contentEditable = "false";
  // The caret stays where it is.
  chrome.addEventListener("mousedown", (e) => e.preventDefault());
  if (drawn.parsed.fold) {
    const chevron = document.createElement("button");
    chevron.type = "button";
    chevron.className = "callout-fold";
    chevron.setAttribute("aria-label", "Show content");
    chevron.title = `Open or close (${shortcutName("fold")})`;
    chevron.setAttribute("aria-expanded", String(!isFolded(view.state, drawn.pos)));
    chevron.append(svg("M6 3.5 10.5 8 6 12.5"));
    chevron.addEventListener("click", () => {
      const callout = current();
      if (callout) toggleFold(view, callout.pos);
    });
    chrome.append(chevron);
  }
  if (!isCraftBlock(drawn)) {
    const icon = document.createElement("span");
    icon.className = "callout-icon";
    icon.append(svg(ICONS[drawn.parsed.type] ?? PENCIL));
    chrome.append(icon);
  }
  chrome.append(...buttons(drawn, view, current));
  return chrome;
}

export const lookKey = new PluginKey<DecorationSet>("relievo-callout-look");

function lookDecorations(doc: ProseNode, buttons: ChromeButtons): DecorationSet {
  const decorations: Decoration[] = [];
  forEachCallout(doc, (callout) => {
    const { node, pos, headerPos, header, markerPos, titleFrom, parsed } = callout;
    const headerTo = headerPos + header.nodeSize;
    if (!isCraftBlock(callout)) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "callout-other" }));
    decorations.push(Decoration.node(headerPos, headerTo, headerLook(callout)));
    // Not seen, and not read out either.
    decorations.push(Decoration.inline(markerPos, titleFrom, { "aria-hidden": "true" }));
    decorations.push(
      Decoration.widget(headerTo, (view, getPos) => chromeDom(callout, view, getPos, buttons), {
        side: -1,
        key: `callout-chrome:${parsed.fold ? "foldable" : ""}:${parsed.type}`,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  });
  return DecorationSet.create(doc, decorations);
}

/** Draws the headers and the chrome, again only when the document changes. */
const look = (buttons: ChromeButtons) =>
  $prose(
    () =>
      new Plugin<DecorationSet>({
        key: lookKey,
        state: {
          init: (_, state) => lookDecorations(state.doc, buttons),
          apply: (tr, set) => (tr.docChanged ? lookDecorations(tr.doc, buttons) : set),
        },
        props: { decorations: (state) => lookKey.getState(state) },
        view: () => ({
          // A chevron outlives its clicks, so it is told what it opens.
          update: (view, previous) => {
            if (foldVersion(view.state) === foldVersion(previous)) return;
            for (const chevron of view.dom.querySelectorAll(".callout-fold")) {
              const open = !chevron.closest(".callout")?.classList.contains("is-collapsed");
              if (chevron.getAttribute("aria-expanded") !== String(open)) chevron.setAttribute("aria-expanded", String(open));
            }
          },
        }),
      }),
  );

/** Marks the empty title the caret is in, whose hint shows then. */
const caretInTitle = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-caret-in-title"),
      props: {
        decorations: ({ doc, selection }) => {
          const callout = selection.empty ? headerCallout(selection.$from) : null;
          if (!callout || hasTitle(callout) || selection.from > callout.titleTo) return null;
          return DecorationSet.create(doc, [Decoration.node(callout.headerPos, callout.headerPos + callout.header.nodeSize, { class: "callout-title-here" })]);
        },
      },
    }),
);

/** The box a block's handle ("+ ⠿") is put beside: from its first line on, not
 * from the edge of a card, which has room above it. */
export function besideFirstLine(block: Element): DOMRect {
  const { x, y, width, height } = block.getBoundingClientRect();
  if (!block.matches(".callout")) return new DOMRect(x, y, width, height);
  const { borderTopWidth, paddingTop } = getComputedStyle(block);
  const above = parseFloat(borderTopWidth) + parseFloat(paddingTop);
  return new DOMRect(x, y + above, width, height - above);
}

// ---------------------------------------------------------------------------
// The caret

/** The callout whose header `$pos` is in, or null. */
function headerCallout($pos: ResolvedPos): Callout | null {
  if ($pos.depth < 2 || $pos.index(-1) !== 0) return null;
  return readCallout($pos.node(-1), $pos.before(-1));
}

/** Where a caret that comes to the start of a callout's header goes. */
const home = (callout: Callout, doc: ProseNode): Selection => Selection.near(doc.resolve(textStart(callout)), 1);

/** The selection to have instead, when an end of it is on or before a marker nobody sees; null when it is fine. */
function offTheMarker(selection: Selection, doc: ProseNode): Selection | null {
  const callout = selection instanceof TextSelection || isMarker((selection as NodeSelection).node) ? headerCallout(selection.$from) : null;
  if (!callout) return null;
  const { from, to, anchor, head, empty } = selection;
  if (selection instanceof NodeSelection || (empty && from <= callout.markerPos)) return home(callout, doc);
  if (empty) return from < titleStart(callout) ? TextSelection.create(doc, titleStart(callout)) : null;
  // A selection that goes on past the callout may take it whole.
  const first = home(callout, doc);
  const start = first instanceof TextSelection ? first.from : titleStart(callout);
  if (from >= start || to > callout.pos + callout.node.nodeSize) return null;
  return TextSelection.create(doc, Math.max(anchor, start), Math.max(head, start));
}

/** Where `transactions` put or removed something, or marked text, in the document after them. */
function changes(transactions: readonly Transaction[]): { from: number; to: number; marks: boolean }[] {
  const found: { from: number; to: number; marks: boolean }[] = [];
  transactions.forEach((tr, i) => {
    tr.steps.forEach((step, j) => {
      const now = (pos: number, assoc: number) =>
        transactions.slice(i + 1).reduce((at, later) => later.mapping.map(at, assoc), tr.mapping.slice(j + 1).map(pos, assoc));
      step.getMap().forEach((_from, _to, from, to) => found.push({ from: now(from, -1), to: now(to, 1), marks: false }));
      // Only a step that marks (or unmarks) text has a mark.
      const marking = step as unknown as { mark?: unknown; from: number; to: number };
      if (marking.mark) found.push({ from: now(marking.from, -1), to: now(marking.to, 1), marks: true });
    });
  });
  return found;
}

/**
 * Gives a callout back the plain space after its marker where an edit took it
 * or put something in its place, and takes marks off the marker and that space
 * (⌘A and ⌘B, `**[!note]** Title`, isn't a callout to Obsidian). Only a
 * callout that was one before the edit: a file's `[!note]x` stays as it is.
 *
 * Where no title row shows, body text that came up to the marker (⌫ at the
 * body's start) goes on being the body: it gets its line break back, not a
 * place in a title Obsidian's snippet hides.
 */
function keepRoom(transactions: readonly Transaction[], before: EditorState, state: EditorState): Transaction | null {
  if (!transactions.some((tr) => tr.docChanged) || transactions.some((tr) => tr.getMeta("history$"))) return null;
  const { doc, schema } = state;
  /** Right after the markers of quotes that may need it. */
  const touched = new Set<number>();
  const check = (at: number) => {
    const $at = doc.resolve(at);
    if ($at.parentOffset !== 1 || !isMarker($at.nodeBefore) || $at.depth < 2 || $at.index(-1) !== 0) return;
    if ($at.node(-1).type.name !== "blockquote" || !parseMarker($at.nodeBefore!.attrs.source as string)) return;
    if (!headerCallout($at) || $at.nodeBefore!.marks.length > 0) touched.add(at);
  };
  for (const { from, to, marks } of changes(transactions)) {
    if (!marks) check(from);
    else doc.nodesBetween(from, to, (node, pos) => void (isMarker(node) && check(pos + 1)));
  }
  if (touched.size === 0) return null;
  /** Where the token right after `pos` was before the edit. */
  const back = (pos: number) => transactions.reduceRight((at, tr) => tr.mapping.invert().map(at), pos);
  const stays = (pos: number) => {
    let at = pos;
    return transactions.every((tr) => {
      const result = tr.mapping.mapResult(at, 1);
      at = result.pos;
      return !result.deleted;
    });
  };
  const tr = state.tr;
  for (const at of [...touched].sort((a, b) => b - a)) {
    const $was = before.doc.resolve(back(at - 1));
    const was = isMarker($was.nodeAfter) ? headerCallout($was) : null;
    if (!was) continue;
    const next = doc.nodeAt(at);
    if (next?.isText && /^\s/.test(next.text!)) tr.removeMark(at, at + 1);
    else if (next && !readCallout(doc.resolve(at).node(-1), doc.resolve(at).before(-1))) {
      const inBody = hidesTitleRow(was) && (was.titleBreak === null || !stays(was.titleBreak));
      tr.insert(at, inBody ? schema.nodes.hardbreak.create({ isInline: true }) : schema.text(" "));
    }
    tr.removeMark(at - 1, at);
  }
  return tr.docChanged ? tr : null;
}

/** The last place the caret can go before `pos` that shows. */
function shownBefore(state: EditorState, pos: number): Selection | null {
  let found = Selection.findFrom(state.doc.resolve(pos), -1);
  while (found) {
    const closed = foldedOver(state, found);
    if (closed) return TextSelection.create(state.doc, closed.titleTo);
    const callout = headerCallout(found.$head);
    if (!callout || !hidesTitleRow(callout) || found.head > callout.titleTo) return found;
    found = Selection.findFrom(state.doc.resolve(callout.pos), -1);
  }
  return null;
}

/** ← (with ⇧ or ⌥ too) where a callout's text starts: to the block before it. */
function leftOfTitle(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "ArrowLeft" || event.metaKey || event.ctrlKey || event.isComposing) return false;
  const { state } = view;
  const { selection } = state;
  if (!(selection instanceof TextSelection) || (!event.shiftKey && !selection.empty)) return false;
  const { $head } = selection;
  let from: number | null = null;
  const callout = headerCallout($head);
  if (callout && $head.pos <= textStart(callout)) from = callout.pos;
  // The first line of a body under a header that shows no line.
  else if ($head.parentOffset === 0) {
    const above = calloutsAround($head).at(-1);
    const atStart = above && Selection.findFrom(state.doc.resolve(above.headerPos + above.header.nodeSize), 1);
    if (above && hidesTitleRow(above) && above.bodyFrom === null && atStart?.from === $head.pos) from = above.pos;
  }
  if (from === null) return false;
  event.preventDefault();
  const before = shownBefore(state, from);
  if (before) {
    const target = event.shiftKey ? TextSelection.between(selection.$anchor, before.$head) : before;
    view.dispatch(state.tr.setSelection(target).scrollIntoView());
  }
  return true;
}

/** ↑ in an empty title goes to the last line of the block before, under the
 * caret. The browser's own ↑ stayed in the title: Milkdown puts two empty
 * elements around a caret between the marker and the line break. */
function upFromEmptyTitle(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "ArrowUp" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return false;
  const { state } = view;
  const { selection } = state;
  const callout = selection instanceof TextSelection && (event.shiftKey || selection.empty) ? headerCallout(selection.$head) : null;
  if (!callout || !titleIsEmpty(callout) || selection.head !== callout.titleFrom) return false;
  const before = shownBefore(state, callout.pos);
  if (!before) return false;
  event.preventDefault();
  const line = view.coordsAtPos(before.head);
  const under = view.posAtCoords({ left: view.coordsAtPos(selection.head).left, top: (line.top + line.bottom) / 2 });
  const $under = under && before instanceof TextSelection ? state.doc.resolve(under.pos) : null;
  const target = $under?.sameParent(before.$head) ? TextSelection.create(state.doc, $under.pos) : before;
  const next = event.shiftKey ? TextSelection.between(selection.$anchor, target.$head) : target;
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  return true;
}

/** Keys that go to a line's edge, where a header's lines are the title and the
 * body's first line, not the one paragraph both are in: ⌃A and ⌃E go by the
 * line, and ⌘→ and End in an empty title stay in it (the browser went on to the
 * body's line). */
function lineEdge(view: EditorView, event: KeyboardEvent): boolean {
  if (event.shiftKey || event.altKey) return false;
  const { doc, selection, tr } = view.state;
  const callout = selection instanceof TextSelection && selection.empty ? headerCallout(selection.$head) : null;
  if (!callout || callout.bodyFrom === null) return false;
  const inTitle = selection.head <= callout.titleTo;
  const letter = letterOf(event);
  let to: number;
  if (event.ctrlKey && letter === "a") to = inTitle ? textStart(callout) : callout.bodyFrom;
  else if (event.ctrlKey && letter === "e") to = inTitle ? callout.titleTo : callout.headerEnd;
  else if (((event.metaKey && event.key === "ArrowRight") || event.key === "End") && inTitle && titleIsEmpty(callout)) to = callout.titleTo;
  else return false;
  event.preventDefault();
  if (to !== selection.head) view.dispatch(tr.setSelection(TextSelection.create(doc, to)).scrollIntoView());
  return true;
}

/** ⌥⌫ and ⌘⌫ delete back to where the text a person sees starts, no further:
 * the browser took the unseen marker along, and the callout with it. */
function deleteBackward(view: EditorView, event: InputEvent): boolean {
  if (!event.inputType.startsWith("delete") || !event.inputType.endsWith("Backward")) return false;
  const { selection, tr } = view.state;
  const callout = selection instanceof TextSelection && selection.empty ? headerCallout(selection.$head) : null;
  const range = callout && event.getTargetRanges()[0];
  if (!callout || !range) return false;
  // A title of nothing but its space goes with it.
  const start = !hasTitle(callout) && !hidesTitleRow(callout) ? callout.titleFrom : textStart(callout);
  if (view.posAtDOM(range.startContainer, range.startOffset, -1) >= start) return false;
  event.preventDefault();
  if (selection.head > start) view.dispatch(tr.delete(start, selection.head).scrollIntoView());
  return true;
}

/** A triple click selects the line of a header it is on, as it looks: the title,
 * or the body's first line, which is in the same paragraph. */
function selectLine(view: EditorView, pos: number, event: MouseEvent): boolean {
  const { doc, tr } = view.state;
  const callout = event.button === 0 ? headerCallout(doc.resolve(pos)) : null;
  if (!callout || callout.bodyFrom === null) return false;
  const inTitle = pos <= callout.titleTo && !hidesTitleRow(callout);
  const [from, to] = inTitle ? [titleStart(callout), callout.titleTo] : [callout.bodyFrom, callout.headerEnd];
  view.dispatch(tr.setSelection(TextSelection.create(doc, from, to)).setMeta("pointer", true));
  return true;
}

/** A caret the page puts between the marker and the line break of a title row
 * that doesn't show (the body's last letter deleted) is the body's. */
function caretFromPage($anchor: ResolvedPos, $head: ResolvedPos): Selection | null {
  const callout = $anchor.pos === $head.pos ? headerCallout($head) : null;
  if (!callout || !hidesTitleRow(callout) || callout.bodyFrom === null || $head.pos >= callout.bodyFrom) return null;
  return TextSelection.create($head.node(0), callout.bodyFrom);
}

const caretKey = new PluginKey<number | null>("relievo-callout-caret");

/** Typing where a title is empty: the text goes into the title after the space
 * it needs, wherever the browser would have put it next to the unseen marker.
 * A `+` or `-` typed right after typing the marker itself is its sign. */
function typeInEmptyTitle(view: EditorView, event: KeyboardEvent): boolean {
  if (!event.charCode || event.ctrlKey || event.metaKey) return false;
  const text = String.fromCharCode(event.charCode);
  const { state } = view;
  const { selection } = state;
  const callout = selection instanceof TextSelection && selection.empty ? headerCallout(selection.$head) : null;
  if (/[\r\n]/.test(text) || !callout || !titleIsEmpty(callout) || selection.head !== callout.titleFrom) return false;
  const at = callout.titleFrom;
  const tr = state.tr;
  if ((text === "+" || text === "-") && !callout.parsed.fold && caretKey.getState(state) === at) {
    tr.setNodeAttribute(callout.markerPos, "source", withFold(callout.marker.attrs.source as string, text));
  } else {
    const typed = /^\s/.test(text) ? [] : [state.schema.text(text, state.storedMarks ?? selection.$head.marks())];
    tr.insert(at, [state.schema.text(" "), ...typed]);
    tr.setSelection(TextSelection.create(tr.doc, at + 1 + typed.length));
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

const caret = $prose(
  () =>
    new Plugin<number | null>({
      key: caretKey,
      state: {
        /** The caret's place right after a marker while it is still where typing that marker left it. */
        init: () => null,
        apply: (tr, typed, before, state) => {
          const { $head, empty } = state.selection;
          if (!empty || $head.parentOffset !== 1 || !isMarker($head.nodeBefore)) return null;
          if (typed !== null && tr.mapping.map(typed) === $head.pos) return $head.pos;
          return tr.docChanged && before.selection.$head.parent.firstChild?.text?.startsWith("[!") ? $head.pos : null;
        },
      },
      appendTransaction: (transactions, before, state) => {
        const tr = keepRoom(transactions, before, state) ?? state.tr;
        // A body's start can be the next callout's marker (`[!columns]` over `[!col]`).
        for (let next = offTheMarker(tr.selection, tr.doc); next; next = offTheMarker(tr.selection, tr.doc)) tr.setSelection(next);
        return tr.docChanged || tr.selectionSet ? tr : null;
      },
      props: {
        // Before every other plugin's keys: Crepe's virtual cursor takes ← one
        // step into a text.
        handleDOMEvents: {
          keydown: (view, event) => view.editable && (leftOfTitle(view, event) || upFromEmptyTitle(view, event) || lineEdge(view, event)),
          beforeinput: (view, event) => deleteBackward(view, event as InputEvent),
        },
        handleKeyPress: typeInEmptyTitle,
        handleTripleClick: selectLine,
        createSelectionBetween: (_view, $anchor, $head) => caretFromPage($anchor, $head),
      },
    }),
);

export function view({ chrome }: PartSetup): CalloutPart {
  return { plugins: [look(chrome), folding, caret, caretInTitle] };
}
