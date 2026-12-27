// How far a page is scrolled, by the block at the top of what is seen of it, and
// going back there when the page opens again. By the block, since what is above
// the text (a note, a banner about recovered edits) comes and goes, and pictures
// get their height only when they are loaded.

import type { EditorView } from "@milkdown/kit/prose/view";
import type { Mapping } from "@milkdown/kit/prose/transform";
import type { ScrollPlace } from "../lib/place";

/** How long the place is kept while the page is still drawn (pictures above it
 * load, code blocks become editors). */
const SETTLING_MS = 2000;
/** What someone does to the page themselves. */
const ACTS = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

const blockAt = (view: EditorView, index: number): HTMLElement | null => {
  const { doc } = view.state;
  if (index >= doc.childCount) return null;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement ? dom : null;
};

/** What is at the top of `pane`; null at the page's own top, its title in view. */
export function scrollPlaceOf(view: EditorView, pane: Element): ScrollPlace | null {
  if (pane.scrollTop <= 0) return null;
  const edge = pane.getBoundingClientRect().top;
  // The first block that ends below the edge: they are in order.
  let [low, high] = [0, view.state.doc.childCount - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    const box = blockAt(view, middle)?.getBoundingClientRect();
    if (!box) return null;
    if (box.bottom > edge) high = middle;
    else low = middle + 1;
  }
  const box = blockAt(view, low)?.getBoundingClientRect();
  return box ? { block: low, offset: Math.round(box.top - edge) } : null;
}

/** Scrolls `pane` to `place` and keeps it there until the page is still, or the
 * person does something. A page that got shorter meanwhile shows its end. */
export function goToScrollPlace(view: EditorView, pane: Element, place: ScrollPlace) {
  const go = () => {
    if (view.isDestroyed) return stop();
    const block = blockAt(view, Math.min(place.block, view.state.doc.childCount - 1));
    if (!block) return;
    const off = block.getBoundingClientRect().top - pane.getBoundingClientRect().top - place.offset;
    if (Math.abs(off) >= 1) pane.scrollTop += off;
  };
  const watch = new ResizeObserver(go);
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
    for (const act of ACTS) window.removeEventListener(act, stop, true);
  };
  const timer = setTimeout(stop, SETTLING_MS);
  for (const act of ACTS) window.addEventListener(act, stop, true);
  go();
  // The text, and what is above it in the pane.
  watch.observe(view.dom);
  for (const above of pane.children) watch.observe(above);
}

// --- While the page changes under the person (another program wrote it) ---------

/** The element that scrolls `el`: itself, or what holds it. */
export function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let at = el; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** Runs `change`, which changes the document of `view` and gives back how
 * positions moved, and scrolls along: the line of the caret stays where it is
 * while it is in view and the page has the keyboard, else the first block in
 * view does. At the very top of a page nothing is held, so what comes in there
 * is seen. */
export function holdingPlace(view: EditorView, change: () => Mapping) {
  const scroller = scrollerOf(view.dom.parentElement);
  if (!scroller) return void change();
  const box = scroller.getBoundingClientRect();
  // What is said about the page covers this much of its top (EditorPane.tsx).
  const top = box.top + (Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);

  const caret = view.hasFocus() ? view.state.selection.head : null;
  const line = (pos: number) => view.coordsAtPos(pos);
  const typing = caret !== null && line(caret).bottom > top && line(caret).top < box.bottom ? caret : null;
  const block = typing === null && scroller.scrollTop > 0 ? firstInView(view, top) : null;
  const place = typing ?? block;
  if (place === null) return void change();
  const blockTop = (pos: number) => {
    const dom = view.nodeDOM(pos);
    return dom instanceof Element ? dom.getBoundingClientRect().top : null;
  };
  const measure = (pos: number) => (typing === null ? blockTop(pos) : line(pos).top);

  const before = measure(place);
  // The webview may hold the place too (overflow-anchor): once is enough.
  const anchoring = scroller.style.getPropertyValue("overflow-anchor");
  scroller.style.setProperty("overflow-anchor", "none");
  const mapping = change();
  const after = measure(mapping.map(place, 1));
  if (before !== null && after !== null) scroller.scrollTop += after - before;
  requestAnimationFrame(() => {
    if (anchoring) scroller.style.setProperty("overflow-anchor", anchoring);
    else scroller.style.removeProperty("overflow-anchor");
  });
}

/** Where the first block is that shows below `top`: a list's item, not the
 * whole list. */
function firstInView(view: EditorView, top: number): number | null {
  let [node, start] = [view.state.doc, 0];
  let found: number | null = null;
  for (;;) {
    let next: number | null = null;
    node.forEach((_child, offset) => {
      if (next !== null) return;
      const dom = view.nodeDOM(start + offset);
      if (dom instanceof Element && dom.getBoundingClientRect().bottom > top) next = start + offset;
    });
    if (next === null) return found;
    found = next;
    const inside = view.state.doc.nodeAt(next)!;
    if (inside.isTextblock || inside.isAtom || inside.type.name === "table") return found;
    [node, start] = [inside, next + 1];
  }
}
