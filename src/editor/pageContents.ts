// What the open page holds, for the sidebar's "This page": its headings and the
// tasks not done yet, each with its place. (Milkdown's own `outline()`, MIT, walks
// the document the same way but gives no places, and a heading is jumped to by its
// place: two may have one text.) Read from the editor's document; nothing is
// written.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { placeAmongAlike } from "../lib/pageFacts";
import { statusOf } from "./syntax/tasks";
import { wikilinkParts } from "./syntax/wikilinks";

export interface PagePart {
  /** Where it is in the document. */
  pos: number;
  text: string;
}
/** A task, with what is in its box: a space, `/`, or another program's sign (`>`). */
export type TaskPart = PagePart & { mark: string };
export interface PageContents {
  /** The page they are of; null: none is drawn. */
  page: string | null;
  headings: readonly (PagePart & { level: number })[];
  tasks: readonly TaskPart[];
}

export const NO_CONTENTS: PageContents = { page: null, headings: [], tasks: [] };

/** Of a page's tasks, those that count as open wherever tasks are looked for
 * (lib/pageFacts.ts): not one put off or asked about in Obsidian (`[>]`, `[?]`). */
export const stillOpen = (tasks: readonly TaskPart[]) => tasks.filter(({ mark }) => mark === " " || mark === "/");

/** What a part says, in one line: a wikilink as it is called on the page, a picture by
 * its caption. */
function wordsOf(node: ProseNode | null): string {
  const shown = (leaf: ProseNode): string => {
    if (leaf.type.name === "wikilink") return wikilinkParts(leaf.attrs.source as string).label;
    if (leaf.type.name === "hardbreak") return " ";
    if (leaf.type.name === "image") return ((leaf.attrs.alt as string | null) ?? "").replace(/\|\d+(?:x\d+)?$/, "");
    return leaf.type.spec.leafText?.(leaf) ?? "";
  };
  return (node?.textBetween(0, node.content.size, "", shown) ?? "").replace(/\s+/g, " ").trim();
}

export function contentsOf(doc: ProseNode, page: string): PageContents {
  const headings: (PagePart & { level: number })[] = [];
  const tasks: TaskPart[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const text = wordsOf(node);
      if (text !== "") headings.push({ pos, text, level: node.attrs.level as number });
      return false;
    }
    // (`checked` is null for an item that is no task; `[-]` counts as done.)
    if (node.type.name === "list_item" && node.attrs.checked === false) {
      const text = wordsOf(node.firstChild);
      if (text !== "") tasks.push({ pos, text, mark: statusOf(node) ?? " " });
    }
    return !node.isTextblock;
  });
  return { page, headings, tasks };
}

/** The task a list of the file's has (lib/pageFacts.ts, `placeAmongAlike`): which it is
 * among those that read alike, done ones too, since several may; when the file and the
 * page don't have as many, among those that begin so; else the open one that begins so
 * and is nearest to the `nth`. */
export function taskLike(doc: ProseNode, words: string, among: ReturnType<typeof placeAmongAlike>, nth: number): PagePart | null {
  const all: (PagePart & { open: boolean })[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "list_item" && node.attrs.checked != null) {
      const mark = statusOf(node) ?? (node.attrs.checked ? "x" : " ");
      all.push({ pos, text: wordsOf(node.firstChild), open: mark === " " || mark === "/" });
    }
    return !node.isTextblock;
  });
  const alike = all.filter(({ text }) => text === words);
  if (among && alike.length === among.alike[1]) return alike[among.alike[0]];
  const begin = all.filter(({ text }) => text.startsWith(words));
  if (among && begin.length === among.begin[1]) return begin[among.begin[0]];
  const near = all.filter(({ open }) => open).map((task, i) => ({ task, off: Math.abs(i - nth) })).filter(({ task }) => task.text.startsWith(words));
  return near.sort((a, b) => a.off - b.off)[0]?.task ?? begin[0] ?? null;
}

/** The box a part shows as: its own, or in a closed block that block's, since
 * what isn't shown has none. */
function shownBox(view: EditorView, pos: number): DOMRect | null {
  let dom: Node | null = view.nodeDOM(pos);
  while (dom instanceof Element && dom !== view.dom && dom.getClientRects().length === 0) dom = dom.parentElement;
  return dom instanceof Element && dom !== view.dom ? dom.getBoundingClientRect() : null;
}

/** The heading the text at the top of `pane` is under: its index, or -1 above the
 * first. `covered`: what is said about the page covers this much of the top. */
export function headingInView(view: EditorView, headings: PageContents["headings"], pane: Element, covered: number): number {
  // A heading a little below the edge is where the eye is already.
  const edge = pane.getBoundingClientRect().top + covered + 40;
  // At the page's end the last one may never reach the top.
  if (headings.length > 0 && pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) {
    const bottom = pane.getBoundingClientRect().bottom;
    const last = shownBox(view, headings.at(-1)!.pos);
    if (last && last.top < bottom) return headings.length - 1;
  }
  let [low, high] = [0, headings.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    const box = shownBox(view, headings[middle].pos);
    if (box && box.top <= edge) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Brings the part at `pos` to the top, with the caret in it and the keyboard on the
 * page. False when nothing of the kind is there any more. */
export function goToPart(view: EditorView, pos: number): boolean {
  const node = view.state.doc.nodeAt(pos);
  if (!node || (node.type.name !== "heading" && node.type.name !== "list_item")) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1))));
  const dom = view.nodeDOM(pos);
  if (dom instanceof Element) dom.scrollIntoView({ block: node.type.name === "heading" ? "start" : "center" });
  // (Not scrolled again: the caret is in view.)
  view.dom.focus({ preventScroll: true });
  return true;
}
