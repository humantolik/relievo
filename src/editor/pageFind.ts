// Finding text on the open page: ⌘F (src/ui/FindBar.tsx), and the place a
// result of the search panel is at.
//
// It looks through the editor's document, so everything on the page is found,
// a code block's lines that aren't drawn yet too, by the rules the whole search
// has (lib/searchText.ts). What is found is marked with the CSS Custom Highlight
// API: ranges over the page as it is drawn, so neither the page's text nor its
// elements change, nothing is ever saved for it, and typing costs nothing while
// nothing is marked. (WebKit has it since macOS 14.2; before that the page still
// scrolls to what is found, without marks.)

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { findWord, fold, foldWithMap, queryWords, sameLetters, wordRanges, wrongLayout } from "../lib/searchText";
import { readCallout } from "./callouts/find";
import { openOnlyFor } from "./callouts/fold";
import { wikilinkParts } from "./syntax/wikilinks";
import "./pageFind.css";

/** Something found, as positions in the document. */
export interface Found {
  from: number;
  to: number;
  /** Of a picture, which part of its caption. */
  caption?: readonly [from: number, to: number];
}

/** A stretch of the page's text as it is shown: a paragraph, a heading, a
 * table cell, a code block, an image's caption. */
interface Stretch {
  text: string;
  /** Where in the document each character starts and ends. */
  starts: number[];
  ends: number[];
  code: boolean;
  /** A picture's caption. */
  caption?: true;
  /** The table row it is a cell of. */
  row: number | null;
}

/** What each document's text is: asked for on every key of a query. */
const known = new WeakMap<ProseNode, { stretch: Stretch; folded: string; at: number[] }[]>();

/** The page's text, in order, folded as the search compares it. */
function textOf(doc: ProseNode) {
  let text = known.get(doc);
  if (!text) {
    text = stretches(doc).map((stretch) => {
      const { folded, at } = foldWithMap(stretch.text);
      // A line break in a paragraph reads as a space.
      return { stretch, folded: stretch.code ? folded : folded.replace(/\n/g, " "), at };
    });
    known.set(doc, text);
  }
  return text;
}

/** An inline element without text of its own, as it reads on the page. */
function leafText(node: ProseNode): string {
  switch (node.type.name) {
    case "wikilink":
      return wikilinkParts(node.attrs.source as string).label;
    case "hardbreak":
      return "\n";
    case "html":
      return node.attrs.value as string;
    default:
      return node.type.spec.leafText?.(node) ?? "\uFFFC";
  }
}

/** The page's text, in order. */
function stretches(doc: ProseNode): Stretch[] {
  const found: Stretch[] = [];
  // Where the blocks' markers are: only the box that stands for one is on the page.
  const markers = new Set<number>();
  doc.descendants((node, pos, parent) => {
    const callout = readCallout(node, pos);
    if (callout) markers.add(callout.markerPos);
    if (node.type.name === "image-block") {
      const text = (node.attrs.caption as string | null) ?? "";
      const every = (at: number) => Array.from({ length: text.length }, () => at);
      if (text) found.push({ text, starts: every(pos), ends: every(pos + node.nodeSize), code: false, caption: true, row: null });
      return false;
    }
    if (!node.isTextblock) return true;
    const stretch: Stretch = { text: "", starts: [], ends: [], code: node.type.spec.code === true, row: null };
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      const text = child.isText ? child.text! : markers.has(start) ? "" : leafText(child);
      for (let i = 0; i < text.length; i++) {
        stretch.starts.push(child.isText ? start + i : start);
        stretch.ends.push(child.isText ? start + i + 1 : start + child.nodeSize);
      }
      stretch.text += text;
    });
    if (parent?.type.name.startsWith("table_")) stretch.row = doc.resolve(pos).before(-1);
    found.push(stretch);
    return false;
  });
  return found;
}

const inDocument = (stretch: Stretch, [from, to]: readonly [number, number]): Found => ({ from: stretch.starts[from], to: stretch.ends[to - 1], ...(stretch.caption ? { caption: [from, to] as const } : {}) });

/** Every place the page has what is typed, in one piece. `exactly`: with its very
 * letters (sameLetters). */
function occurrences(doc: ProseNode, typed: string, exactly = false): Found[] {
  const wanted = exactly ? fold(typed) : fold(typed).replace(/\s+/g, " ");
  if (wanted.trim() === "") return [];
  return textOf(doc).flatMap(({ stretch, folded, at }) => {
    const found: Found[] = [];
    let past = 0;
    for (let i = folded.indexOf(wanted); i >= 0; i = folded.indexOf(wanted, past)) {
      past = i + 1;
      const isIt = at[i + wanted.length] > at[i] && (!exactly || sameLetters(stretch.text.slice(at[i], at[i + wanted.length]), typed));
      if (!isIt) continue;
      found.push(inDocument(stretch, [at[i], at[i + wanted.length]]));
      past = i + wanted.length;
    }
    return found;
  });
}

/** Every place the page has `typed`, or what the other keyboard layout would
 * have typed when it has none. `exactly`, for what is to be replaced: only what was
 * typed, letter for letter. */
export function findOnPage(doc: ProseNode, typed: string, exactly = false): Found[] {
  if (exactly) return occurrences(doc, typed, true);
  for (const wanted of [typed, ...wrongLayout(typed)]) {
    const found = occurrences(doc, wanted);
    if (found.length > 0) return found;
  }
  return [];
}

/** The lines of the page's text: a paragraph's, a code block's, a table's rows. */
function linesOf(all: readonly Stretch[]): Stretch[] {
  const lines: Stretch[] = [];
  let row: number | null = null;
  for (const stretch of all) {
    const last = lines.at(-1);
    if (stretch.row !== null && stretch.row === row && last) {
      const end = last.ends.at(-1) ?? stretch.starts[0] ?? 0;
      last.text += ` ${stretch.text}`;
      last.starts.push(end, ...stretch.starts);
      last.ends.push(end, ...stretch.ends);
      continue;
    }
    row = stretch.row;
    let from = 0;
    for (const text of stretch.row === null ? stretch.text.split("\n") : [stretch.text]) {
      const to = from + text.length;
      lines.push({ ...stretch, text, starts: stretch.starts.slice(from, to), ends: stretch.ends.slice(from, to) });
      from = to + 1;
    }
  }
  return lines;
}

/** How much two lines are the same words, 0 to 1. */
function likeness(a: readonly string[], b: readonly string[]): number {
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let both = 0;
  for (const word of b) {
    const n = left.get(word) ?? 0;
    if (n === 0) continue;
    both++;
    left.set(word, n - 1);
  }
  return both / (a.length + b.length - both || 1);
}

const wordsIn = (text: string) => fold(text).match(/[\p{Alphabetic}\p{N}]+/gu) ?? [];

/**
 * Where on the page the line of its file that the search found is, and what
 * of `query` is there: the file's line and the page's differ by what Markdown
 * writes around the words, so it is the line most like it that has any of them
 * (or, when what was found isn't shown at all, like where a link leads, the line
 * most like it). Null when the page has no such line.
 */
export function placeOnPage(doc: ProseNode, line: string, query: string): { at: Found; marks: Found[] } | null {
  const wanted = wordsIn(line);
  const words = queryWords(query);
  let best: { line: Stretch; has: boolean; like: number } | null = null;
  for (const shown of linesOf(textOf(doc).map(({ stretch }) => stretch))) {
    if (shown.text.trim() === "") continue;
    const like = likeness(wanted, wordsIn(shown.text));
    const folded = fold(shown.text);
    const has = words.some((word) => findWord(folded, word) >= 0);
    if (!has && like < 0.3) continue;
    if (!best || (has && !best.has) || (has === best.has && like > best.like)) best = { line: shown, has, like };
  }
  if (!best) return null;
  const { line: found } = best;
  const marks = wordRanges(found.text, words)
    .map((range) => inDocument(found, range))
    .sort((a, b) => a.from - b.from);
  return { at: marks[0] ?? { from: found.starts[0], to: found.starts[0] }, marks };
}

// --- On the screen ----------------------------------------------------------

const MARKS = "relievo-find";
const CURRENT = "relievo-find-current";

/** The text node and place `offset` characters into `element`'s text. */
function placeIn(element: Element, offset: number): [Node, number] | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue!.length;
    if (offset <= length) return [node, offset];
    offset -= length;
  }
  return null;
}

/** A code block's lines as they are drawn, by their number: only those near the
 * window are (and the one with the caret), with gaps between them. */
function drawnLines(block: Element, code: string): Map<number, Element> {
  const found = new Map<number, Element>();
  const content = block.querySelector(".cm-content");
  if (!content) return found;
  const lines = code.split("\n");
  const box = content.getBoundingClientRect();
  const runs: Element[][] = [[]];
  for (const child of content.children) {
    if (child.classList.contains("cm-line")) runs.at(-1)!.push(child);
    else if (child.classList.contains("cm-gap")) runs.push([]);
  }
  let from = 0;
  for (const [i, run] of runs.entries()) {
    if (run.length === 0) continue;
    // Where its lines are in the code; when they are in several places, the one
    // nearest to where they are drawn.
    const guess = i === 0 ? 0 : ((run[0].getBoundingClientRect().top - box.top) / box.height) * lines.length;
    let first = -1;
    for (let at = from; at + run.length <= lines.length; at++) {
      const nearer = first < 0 || Math.abs(at - guess) < Math.abs(first - guess);
      if (nearer && run.every((el, k) => el.textContent === lines[at + k])) first = at;
    }
    if (first < 0) continue;
    run.forEach((el, k) => found.set(first + k, el));
    from = first + run.length;
  }
  return found;
}

/** What is drawn of the page, for one drawing of the marks. */
class Drawn {
  #view: EditorView;
  #code = new Map<number, Map<number, Element>>();

  constructor(view: EditorView) {
    this.#view = view;
  }

  /** Where something found is drawn; null while it isn't. */
  range({ from, to }: Found): Range | null {
    const view = this.#view;
    const $from = view.state.doc.resolve(from);
    const range = document.createRange();
    try {
      if (!$from.parent.inlineContent) {
        const element = view.nodeDOM(from);
        if (!element) return null;
        range.selectNode(element);
        return range;
      }
      if ($from.parent.type.name === "code_block") return this.#codeRange($from.before(), $from.parentOffset, to - $from.start(), range);
      const start = view.domAtPos(from, 1);
      const end = view.domAtPos(to, -1);
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      return range;
    } catch {
      return null; // Being drawn again.
    }
  }

  /** In a code block, which is an editor of its own (CodeMirror), or, away from
   * the window, plain text. */
  #codeRange(pos: number, from: number, to: number, range: Range): Range | null {
    const block = this.#view.nodeDOM(pos);
    if (!(block instanceof Element)) return null;
    const code = this.#view.state.doc.nodeAt(pos)!.textContent;
    const plain = block.querySelector(".milkdown-code-block-placeholder code");
    let start: [Node, number] | null;
    let end: [Node, number] | null;
    if (plain) {
      start = placeIn(plain, from);
      end = placeIn(plain, to);
    } else {
      let lines = this.#code.get(pos);
      if (!lines) this.#code.set(pos, (lines = drawnLines(block, code)));
      const place = (at: number) => {
        const line = code.slice(0, at).split("\n").length - 1;
        const element = lines.get(line);
        return element ? placeIn(element, at - (code.lastIndexOf("\n", at - 1) + 1)) : null;
      };
      start = place(from);
      end = place(to);
    }
    if (!start || !end) return null;
    range.setStart(...start);
    range.setEnd(...end);
    return range;
  }

  /** About where something that isn't drawn yet will be: only a long code
   * block's lines aren't. */
  about({ from }: Found): number | null {
    const $from = this.#view.state.doc.resolve(from);
    const block = $from.parent.inlineContent ? this.#view.nodeDOM($from.before()) : null;
    if (!(block instanceof Element)) return null;
    const code = $from.parent.textContent;
    const box = (block.querySelector(".cm-content") ?? block).getBoundingClientRect();
    return box.top + (box.height * code.slice(0, $from.parentOffset).split("\n").length) / (code.split("\n").length + 1);
  }
}

const scrolls = (element: Element, axis: "x" | "y") => {
  const style = getComputedStyle(element);
  return /auto|scroll/.test(axis === "y" ? style.overflowY : style.overflowX);
};

/** The element the page scrolls in. */
function scrollerOf(element: Element): Element {
  for (let at = element.parentElement; at; at = at.parentElement) if (scrolls(at, "y")) return at;
  return document.scrollingElement ?? document.documentElement;
}

/** From where to where in the window `pane` shows the page: what is said about
 * the page stays over its top (EditorPane.tsx, which sets the pane's scroll
 * padding to its height). */
function inSight(pane: Element): { top: number; bottom: number } {
  const { top, bottom } = pane.getBoundingClientRect();
  return { top: Math.max(0, top) + (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0), bottom: Math.min(window.innerHeight, bottom) };
}

/** How many matches before and after what is in view are marked too, for the
 * moment before a scroll is noticed. */
const NEARBY = 40;

/** How long what was found is kept in view while the page is still drawn
 * (pictures above it load, code blocks become editors). */
const SETTLING_MS = 2000;
/** How long after the last edit the page is looked through again. */
const PAUSE_MS = 200;
/** What someone does to the page themselves. */
const ACTS = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

export interface FindState {
  /** How many places the page has what is looked for. */
  count: number;
  /** The one it is at, from 0; -1 when there is none. */
  current: number;
}

/** Finds and marks text on one open page. */
export class PageFinder {
  #view: () => EditorView | null;
  #doc: ProseNode | null = null;
  #typed: string | null = null;
  #exactly = false;
  #found: Found[] = [];
  #current = -1;
  /** From where the first match is looked for while the query is typed. */
  #origin = 0;
  /** A search result's place, marked until the person does something. */
  #place: Found[] | null = null;
  /** The closed blocks opened to show the current match, and the document their
   * places are in: they close again when the match is elsewhere. */
  #opened: { doc: ProseNode; at: readonly number[] } | null = null;

  /** The closed blocks that are open only while the current match is in them. */
  get openForNow(): readonly number[] {
    return this.#opened?.at ?? [];
  }
  #settlingUntil = 0;
  #watching: (() => void) | null = null;
  #drawing: ReturnType<typeof setTimeout> | null = null;
  /** Until the typing on the page pauses (PAUSE_MS). */
  #pause: ReturnType<typeof setTimeout> | null = null;
  #listener: ((state: FindState) => void) | null = null;

  constructor(view: () => EditorView | null) {
    this.#view = view;
  }

  /** Told when the count or the current match changes by itself: the page was
   * edited while it is searched. */
  onChange(listener: ((state: FindState) => void) | null) {
    this.#listener = listener;
  }

  get state(): FindState {
    return { count: this.#found.length, current: this.#current };
  }

  /** Starts looking from the caret when it is in view, else from the top of
   * what is. */
  begin() {
    const view = this.#view();
    this.#dropPlace();
    this.#origin = view ? this.#visibleFrom(view) : 0;
  }

  /** Finds `typed`, going to the first match from where it began. `exactly`: only its
   * very letters, for what is to be replaced. */
  search(typed: string, exactly = false): FindState {
    const view = this.#view();
    if (!view) return { count: 0, current: -1 };
    this.#typed = typed;
    this.#exactly = exactly;
    this.#look(view);
    const next = this.#found.findIndex((found) => found.from >= this.#origin);
    this.#current = this.#found.length === 0 ? -1 : Math.max(0, next);
    this.#show();
    return this.state;
  }

  /** Goes to the next (1) or previous (-1) match, around the page's ends. */
  step(direction: 1 | -1): FindState {
    this.#lookAgain();
    const count = this.#found.length;
    if (count > 0) {
      this.#current = (this.#current + direction + count) % count;
      this.#origin = this.#found[this.#current].from;
      this.#show();
    }
    return this.state;
  }

  /** What is found on the page as it is now, and which of it is the current one. */
  get matches(): { found: readonly Found[]; current: Found | null } {
    this.#lookAgain();
    return { found: this.#found, current: this.#found[this.#current] ?? null };
  }

  /** The page was changed at the current match, or all of them: on to the next one
   * after `at` (in a picture's caption, after `caption` of it). */
  goOn(at: number, caption = 0): FindState {
    const view = this.#view();
    if (!view) return this.state;
    if (this.#pause !== null) clearTimeout(this.#pause);
    this.#pause = null;
    this.#look(view);
    this.#origin = at;
    const next = this.#found.findIndex((found) => found.from > at || (found.from === at && (found.caption?.[0] ?? 0) >= caption));
    this.#current = this.#found.length === 0 ? -1 : Math.max(0, next);
    this.#show();
    return this.state;
  }

  /** Stops: the match it is at is selected, as ⌘F leaves it in any Mac app, and
   * the page has the keyboard. False, with nothing selected, when there is none. */
  end(): boolean {
    this.#lookAgain();
    const view = this.#view();
    const found = this.#found[this.#current];
    // The block it is in stays open.
    if (found) this.#opened = null;
    this.clear();
    if (!view || !found) return false;
    this.#select(view, found.from, found.to, true);
    return true;
  }

  /** Goes to the place a search result is at: marks it until the person does
   * something, and puts the caret there, before what was found, so the next key
   * replaces nothing. False when the page doesn't have it (any more).
   * `focus`: whether the page takes the keyboard. */
  showPlace(line: string, query: string, focus = true): boolean {
    const view = this.#view();
    const place = view && placeOnPage(view.state.doc, line, query);
    this.clear();
    if (!view || !place) return false;
    this.#goTo(view, place.at.from, place.marks, focus);
    return true;
  }

  /** The same for a list item, by its place in the document; nothing is marked. */
  showItem(pos: number, focus = true) {
    const view = this.#view();
    this.clear();
    if (view) this.#goTo(view, TextSelection.near(view.state.doc.resolve(pos + 1)).from, [], focus);
  }

  #goTo(view: EditorView, from: number, marks: Found[], focus: boolean) {
    this.#place = marks.length > 0 ? marks : [{ from, to: from }];
    this.#doc = view.state.doc;
    this.#select(view, from, from, focus);
    this.#show();
  }

  /** Nothing is looked for or marked any more. */
  clear() {
    this.#typed = null;
    this.#found = [];
    this.#current = -1;
    this.#place = null;
    this.#settlingUntil = 0;
    this.#watching?.();
    this.#watching = null;
    if (this.#drawing !== null) clearTimeout(this.#drawing);
    this.#drawing = null;
    if (this.#pause !== null) clearTimeout(this.#pause);
    this.#pause = null;
    unmark();
    this.#openFor(null);
  }

  /** Opens the closed blocks `found` is in, and no other. */
  #openFor(found: Found | null) {
    const view = this.#view();
    if (!view || view.isDestroyed) return;
    const { doc } = view.state;
    const at = openOnlyFor(view, found?.to ?? null, this.#opened?.doc === doc ? this.#opened.at : []);
    this.#opened = at.length > 0 ? { doc, at } : null;
  }

  #look(view: EditorView) {
    this.#doc = view.state.doc;
    this.#found = this.#typed === null ? [] : findOnPage(this.#doc, this.#typed, this.#exactly);
  }

  #visibleFrom(view: EditorView): number {
    const { top, bottom } = inSight(scrollerOf(view.dom));
    const { from } = view.state.selection;
    try {
      const caret = view.coordsAtPos(from);
      if (view.hasFocus() && caret.bottom > top && caret.top < bottom) return from;
    } catch {
      // No place on the screen.
    }
    return view.posAtCoords({ left: view.dom.getBoundingClientRect().left + 80, top: top + 8 })?.pos ?? 0;
  }

  #select(view: EditorView, from: number, to: number, focus: boolean) {
    const { doc } = view.state;
    const $from = doc.resolve(from);
    const selection = $from.parent.inlineContent ? TextSelection.create(doc, from, to) : Selection.near($from);
    view.dispatch(view.state.tr.setSelection(selection));
    if (focus) view.focus();
  }

  /** Marks what is found and brings it into view, until the page is still. */
  #show() {
    this.#settlingUntil = performance.now() + SETTLING_MS;
    this.#openFor(this.#place?.[0] ?? this.#found[this.#current] ?? null);
    this.#watch();
    this.#draw();
  }

  /** The page is drawn again (it is edited, a code block comes into view, a
   * picture loads): the marks are ranges over what was there before. */
  #watch() {
    const view = this.#view();
    if (this.#watching || !view) return;
    const again = () => {
      this.#drawing ??= setTimeout(() => {
        this.#drawing = null;
        this.#redraw();
      }, 0);
    };
    const changes = new MutationObserver(again);
    changes.observe(view.dom, { childList: true, characterData: true, subtree: true });
    const size = new ResizeObserver(again);
    size.observe(view.dom);
    const acted = (e: Event) => {
      if (e instanceof KeyboardEvent && ["Meta", "Control", "Shift", "Alt", "CapsLock"].includes(e.key)) return;
      this.#settlingUntil = 0;
      if (this.#place) this.clear();
    };
    for (const act of ACTS) document.addEventListener(act, acted, { capture: true, passive: true });
    // Other matches come into view.
    const pane = scrollerOf(view.dom);
    pane.addEventListener("scroll", again, { passive: true });
    this.#watching = () => {
      changes.disconnect();
      size.disconnect();
      pane.removeEventListener("scroll", again);
      for (const act of ACTS) document.removeEventListener(act, acted, { capture: true });
    };
  }

  #redraw() {
    const view = this.#view();
    if (!view) return;
    if (view.state.doc === this.#doc) return this.#draw();
    if (this.#place) return this.clear();
    // The page is typed in: looking through all of it on every key would slow
    // the typing. Until it pauses the marks stay on the text they are on.
    if (this.#pause !== null) clearTimeout(this.#pause);
    this.#pause = setTimeout(() => this.#lookAgain(), PAUSE_MS);
  }

  /** The page was edited since it was looked through: what is found is worked
   * out again, and the current match is the one that was, or the next. */
  #lookAgain() {
    if (this.#pause !== null) clearTimeout(this.#pause);
    this.#pause = null;
    const view = this.#view();
    if (!view || this.#typed === null || view.state.doc === this.#doc) return;
    const was = this.#found[this.#current]?.from ?? 0;
    this.#look(view);
    const near = this.#found.findIndex((found) => found.from >= was);
    this.#current = this.#found.length === 0 ? -1 : near < 0 ? this.#found.length - 1 : near;
    // The page stays where the person is typing.
    this.#settlingUntil = 0;
    this.#listener?.(this.state);
    this.#draw();
  }

  #draw() {
    const view = this.#view();
    if (!view) return;
    const drawn = new Drawn(view);
    const strong = this.#place ?? this.#found.slice(this.#current, this.#current + 1);
    const ranges = (list: readonly Found[]) => list.map((found) => drawn.range(found)).filter((range) => range !== null);
    mark(MARKS, ranges(this.#inView(view)), 0);
    mark(CURRENT, ranges(strong), 1);
    if (strong[0] && performance.now() < this.#settlingUntil) reveal(view, drawn, strong[0]);
  }

  /** The matches in view and a few around them: on a long page a letter is there
   * thousands of times, and the browser keeps every range up to date on every
   * key typed in the page. */
  #inView(view: EditorView): Found[] {
    if (this.#found.length <= 2 * NEARBY) return this.#found;
    const { top, bottom } = inSight(scrollerOf(view.dom));
    const left = view.dom.getBoundingClientRect().left + 80;
    const at = (top: number) => view.posAtCoords({ left, top })?.pos;
    const first = at(top + 1) ?? 0;
    const last = at(bottom - 1) ?? view.state.doc.content.size;
    const from = this.#found.findIndex((found) => found.to >= first);
    const after = this.#found.findIndex((found) => found.from > last);
    return this.#found.slice(Math.max(0, (from < 0 ? this.#found.length : from) - NEARBY), (after < 0 ? this.#found.length : after) + NEARBY);
  }

  #dropPlace() {
    if (this.#place) this.clear();
  }
}

const highlights = () => (typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function" ? CSS.highlights : null);

function mark(name: string, ranges: Range[], priority: number) {
  const highlight = highlights() && new Highlight(...ranges);
  if (!highlight) return;
  highlight.priority = priority;
  highlights()!.set(name, highlight);
}

function unmark() {
  highlights()?.delete(MARKS);
  highlights()?.delete(CURRENT);
}

/** Room left above what is brought into view (the find bar is there), and below. */
const ABOVE = 64;
const BELOW = 40;

/** Where a drawn range is in the window. A place without words is an empty range, which
 * WebKit says is at the window's corner: there it is asked of the editor. */
function boxOf(view: EditorView, range: Range, { from }: Found): Pick<DOMRect, "left" | "right" | "top" | "bottom"> | undefined {
  if (!range.collapsed) return range.getBoundingClientRect();
  try {
    return view.coordsAtPos(from);
  } catch {
    return undefined; // Being drawn again.
  }
}

/** Scrolls what was found into view, a third down the page, unless it is. */
function reveal(view: EditorView, drawn: Drawn, found: Found) {
  const range = drawn.range(found);
  const pane = scrollerOf(view.dom);
  const sight = inSight(pane);
  const box = range ? boxOf(view, range, found) : undefined;
  const top = box?.top ?? drawn.about(found);
  if (top === null) return;
  if (top < sight.top + ABOVE || (box?.bottom ?? top) > sight.bottom - BELOW) {
    pane.scrollTop += top - sight.top - (sight.bottom - sight.top) / 3;
  }
  if (!range || !box) return;
  // A wide table or a long line of code scrolls sideways in its own box.
  for (let at = range.startContainer.parentElement; at && at !== pane; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth || !scrolls(at, "x")) continue;
    const inner = at.getBoundingClientRect();
    if (box.left < inner.left || box.right > inner.right) at.scrollLeft += box.left - inner.left - inner.width / 3;
  }
}
