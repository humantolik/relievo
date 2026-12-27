import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { NotebookPlace } from "../lib/place";

/** In a window no wider than this the page gets all of it, and the sidebar comes
 * over it when it is asked for (styles.css has the same number). */
const NARROW = "(max-width: 700px)";
/** How narrow and how wide the sidebar can be dragged. */
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 480;

export type SidebarKept = Pick<NotebookPlace, "sidebarWidth" | "sidebarHidden">;

export interface SidebarView {
  /** What is remembered: a narrow window changes none of it. */
  kept: SidebarKept;
  /** As the person left it, when the notebook opens. */
  restore(kept: SidebarKept): void;
  /** The sidebar is on screen, and whether it is over the page. */
  shown: boolean;
  over: boolean;
  toggle(): void;
  /** Puts it on screen, for the keyboard to go there. */
  show(): void;
  /** Takes it from over the page; one next to the page stays. */
  putAway(): void;
  /** null: as wide as the app has it. */
  setWidth(width: number | null): void;
}

export const widthInReach = (width: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));

function subscribeNarrow(changed: () => void) {
  const query = matchMedia(NARROW);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
const isNarrow = () => matchMedia(NARROW).matches;

export function useSidebar(): SidebarView {
  const [kept, setKept] = useState<SidebarKept>({ sidebarWidth: null, sidebarHidden: false });
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow);
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(false), [narrow]);

  const restore = useCallback(({ sidebarWidth, sidebarHidden }: SidebarKept) => {
    setKept({ sidebarWidth: sidebarWidth === null ? null : widthInReach(sidebarWidth), sidebarHidden });
  }, []);
  const toggle = useCallback(() => {
    if (narrow) setAsked((was) => !was);
    else setKept((was) => ({ ...was, sidebarHidden: !was.sidebarHidden }));
  }, [narrow]);
  const show = useCallback(() => {
    if (narrow) setAsked(true);
    else setKept((was) => (was.sidebarHidden ? { ...was, sidebarHidden: false } : was));
  }, [narrow]);
  const putAway = useCallback(() => setAsked(false), []);
  const setWidth = useCallback((sidebarWidth: number | null) => {
    setKept((was) => ({ ...was, sidebarWidth: sidebarWidth === null ? null : widthInReach(sidebarWidth) }));
  }, []);

  const shown = narrow ? asked : !kept.sidebarHidden;
  return useMemo(
    () => ({ kept, restore, shown, over: narrow && asked, toggle, show, putAway, setWidth }),
    [kept, restore, shown, narrow, asked, toggle, show, putAway, setWidth],
  );
}
