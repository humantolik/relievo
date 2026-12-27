// Dragging a sidebar row: among its siblings it changes their order (FORMAT
// "Frontmatter keys", `order`), onto another page it goes inside it (as Move
// to… does), and a subpage let go below every row goes to the top level. Plain
// mouse events, not HTML5 drag: in WebKit a finished HTML5 drag leaves the
// pointer stuck as pressed, so the next pointerdown never fires (the row menu's
// click-away listens for it), and a row dragged over the editor would get its
// drop caret and its drop handler.
//
// A press on a row's title starts it; only a move past THRESHOLD makes it a
// drag, so a click stays a click. While dragging, the pointer's place says where
// the row would land. On a row of its own level, near its top is before that
// row, near its bottom after it (below its subpages, if it shows any), and its
// middle inside it; any other row is inside it as a whole. A page can't go into
// itself, its own subpages or the page it is in, nor can a folder without a page
// go into anything (Move to… can't either): such a row only changes places among
// its siblings, half a row for each side. Anywhere else it lands nowhere. The
// mouse button let go there, or Escape, changes nothing. The click that ends a
// drag is swallowed, so it doesn't open the page it was let go on. While the list
// scrolls by itself, near its top or bottom, only the places between rows count:
// a page that happens to pass under the pointer isn't where anyone aims.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isReservedPageName } from "../lib/fileNames";
import { fileNameOf } from "../lib/pageTitle";
import type { PageNode } from "../lib/pageTree";

/** The rows a row can land among. `parent`: the row they're under, null at
 * the top level. */
export interface RowLevel {
  parent: PageNode | null;
  rows: readonly PageNode[];
}

/** Where a dragged row would land: right before a row of its level (null: after
 * the last), or inside a row of any level (null: at the top level). */
export type Landing = { before: PageNode | null } | { inside: PageNode | null };

/** A row being dragged, under the row `parent` (null at the top level). `to`:
 * null when it would land nowhere, or stay where it is. */
export interface RowDrag {
  id: string;
  parent: string | null;
  to: Landing | null;
}

const sameLanding = (a: Landing | null, b: Landing | null) =>
  a === b || (a !== null && b !== null && ("before" in a ? "before" in b && a.before === b.before : "inside" in b && a.inside === b.inside));

/** A level's rows can be reordered unless they are in a folder without a page,
 * which has no file to hold their order (FORMAT), or there's only one. */
export const canReorderLevel = (level: RowLevel) =>
  level.rows.length > 1 && (level.parent === null || level.parent.pagePath !== null);

const THRESHOLD = 4;
/** How near the tree's top or bottom edge the pointer makes it scroll. */
const SCROLL_EDGE = 28;
const SCROLL_STEP = 8;
const SCROLL_EVERY_MS = 30;

/** How much of a row, from its top and its bottom, is before and after it when
 * the page can go inside it too. */
const EDGE = 0.3;

const nodeWithId = (nodes: readonly PageNode[], id: string): PageNode | null => {
  for (const node of nodes) {
    const found = node.id === id ? node : nodeWithId(node.children, id);
    if (found) return found;
  }
  return null;
};

/** Whether the page `node`, on `level`, can go inside `target`. */
function goesInside(node: PageNode, level: RowLevel, target: PageNode): boolean {
  if (node.pagePath === null || target.id === level.parent?.id) return false;
  // (Its folder holds its parent's files.)
  if (target.pagePath !== null && isReservedPageName(fileNameOf(target.pagePath))) return false;
  return nodeWithId([node], target.id) === null;
}

/** Where a row dragged to (x, y) would land, of all the `rows` of the tree.
 * `passing`: the rows are scrolling under the pointer. */
function landing(tree: HTMLElement, all: readonly PageNode[], level: RowLevel, node: PageNode, x: number, y: number, passing: boolean): Landing | null {
  const under = document.elementFromPoint(x, y);
  if (!under || !tree.contains(under)) return null;
  const { rows } = level;
  const sorts = canReorderLevel(level);
  const row = under.closest<HTMLElement>("[data-row-id]");
  let before: PageNode | null;
  if (row) {
    const target = nodeWithId(all, row.dataset.rowId!);
    if (!target) return null;
    const inside = !passing && goesInside(node, level, target);
    const at = sorts ? rows.findIndex((r) => r.id === target.id) : -1;
    const box = row.getBoundingClientRect();
    const part = (y - box.top) / box.height;
    if (at === -1 || (inside && part > EDGE && part < 1 - EDGE)) return inside ? { inside: target } : null;
    before = part < 0.5 ? rows[at] : (rows[at + 1] ?? null);
  } else {
    // Below every row: the top level, for a row there its end.
    const last = Array.from(tree.querySelectorAll("[data-row-id]")).at(-1);
    if (!last || y < last.getBoundingClientRect().bottom) return null;
    if (level.parent !== null) return node.pagePath === null ? null : { inside: null };
    if (!sorts) return null;
    before = null;
  }
  // Right before itself, or the row after it: it stays where it is.
  const own = rows.findIndex((r) => r.id === node.id);
  return before?.id === node.id || before?.id === rows[own + 1]?.id ? null : { before };
}

/** Swallows the click the browser sends right after this mouseup. */
function swallowClick() {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

export interface RowDragging {
  drag: RowDrag | null;
  /** For a row title's mousedown. */
  press: (e: React.MouseEvent, node: PageNode, level: RowLevel) => void;
  /** Ends a drag under way, changing nothing. */
  cancel: () => void;
}

/** `tree`: the element rows are in, which scrolls; `all`: its rows. `onDrop`: a
 * row let go where it lands. */
export function useRowDrag(
  tree: RefObject<HTMLElement | null>,
  all: readonly PageNode[],
  onDrop: (level: RowLevel, moved: PageNode, to: Landing) => void,
): RowDragging {
  const [drag, setDrag] = useState<RowDrag | null>(null);
  /** Ends what a press started: its listeners and its timer. */
  const end = useRef<(() => void) | null>(null);
  const latest = useRef({ all, onDrop });
  useEffect(() => {
    latest.current = { all, onDrop };
  });
  const cancel = useCallback(() => end.current?.(), []);
  useEffect(() => cancel, [cancel]);

  const press = useCallback(
    (e: React.MouseEvent, node: PageNode, level: RowLevel) => {
      // A Ctrl-click is the Mac's right click.
      if (e.button !== 0 || e.ctrlKey || (node.pagePath === null && !canReorderLevel(level))) return;
      // Focus stays where it is (the caret in the open page, whose Cmd+Z and
      // typing go on after the drop); a clicked button doesn't take it in WebKit,
      // but the page would lose it.
      e.preventDefault();
      end.current?.();
      const [fromX, fromY] = [e.clientX, e.clientY];
      /** Whether the events say which buttons are down (the check in onMove). */
      const buttonsKnown = e.buttons !== 0;
      let [x, y] = [fromX, fromY];
      let dragging = false;
      /** Escape: nothing lands, but the click that comes with the release is still swallowed. */
      let cancelled = false;
      let to: Landing | null = null;
      let scrolling: ReturnType<typeof setInterval> | undefined;
      /** The last look moved the list. */
      let passing = false;

      const place = () => {
        const at = tree.current;
        to = at ? landing(at, latest.current.all, level, node, x, y, passing) : null;
        // Every row draws again for a new value, so only for one that differs.
        setDrag((was) => (was?.id === node.id && sameLanding(was.to, to) ? was : { id: node.id, parent: level.parent?.id ?? null, to }));
      };
      const scroll = () => {
        const at = tree.current;
        if (!at) return;
        const box = at.getBoundingClientRect();
        const step = x < box.left || x > box.right ? 0 : y < box.top + SCROLL_EDGE ? -SCROLL_STEP : y > box.bottom - SCROLL_EDGE ? SCROLL_STEP : 0;
        const was = at.scrollTop;
        if (step !== 0) at.scrollTop += step;
        const passed = passing;
        passing = at.scrollTop !== was;
        if (passing || passed) place();
      };
      const stopDragging = () => {
        clearInterval(scrolling);
        document.documentElement.classList.remove("row-dragging");
        setDrag(null);
      };
      const onMove = (m: MouseEvent) => {
        if (cancelled) return;
        // Let go where no event reached the page: nothing lands.
        if (buttonsKnown && m.buttons === 0) return finish();
        [x, y] = [m.clientX, m.clientY];
        if (!dragging) {
          if (Math.hypot(x - fromX, y - fromY) < THRESHOLD) return;
          dragging = true;
          document.documentElement.classList.add("row-dragging");
          scrolling = setInterval(scroll, SCROLL_EVERY_MS);
        }
        m.preventDefault();
        place();
      };
      const onUp = (u: MouseEvent) => {
        const landed = dragging && !cancelled;
        if (dragging) {
          [x, y] = [u.clientX, u.clientY];
          if (landed) place();
          swallowClick();
        }
        finish();
        if (landed && to !== null) latest.current.onDrop(level, node, to);
      };
      const onKey = (k: KeyboardEvent) => {
        if (k.key !== "Escape" || !dragging || cancelled) return;
        k.preventDefault();
        k.stopPropagation();
        cancelled = true;
        stopDragging();
      };
      const finish = () => {
        stopDragging();
        document.removeEventListener("mousemove", onMove, true);
        document.removeEventListener("mouseup", onUp, true);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", finish);
        end.current = null;
      };
      document.addEventListener("mousemove", onMove, true);
      document.addEventListener("mouseup", onUp, true);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", finish);
      end.current = finish;
    },
    [tree],
  );

  return { drag, press, cancel };
}
