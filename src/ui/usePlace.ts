import { useCallback, useEffect, useRef, useState } from "react";
import type { PageManager } from "../editor/pageManager";
import { PlaceKeeper, type NotebookPlace } from "../lib/place";
import type { PageNode } from "../lib/pageTree";

/** After the page stops being scrolled, how long until its place is noted. */
const SCROLLED_MS = 150;
/** Quitting never waits longer than this for the place to be written. */
const LAST_WRITE_MS = 400;

interface PlaceDeps {
  manager: PageManager;
  /** The open page. */
  path: string | null;
  tree: readonly PageNode[];
  /** `tree` is the open folder's. */
  listed: boolean;
  expanded: ReadonlySet<string>;
  sidebar: Pick<NotebookPlace, "sidebarWidth" | "sidebarHidden">;
}

export interface KeptPlace {
  /** The folder is on screen: from here on its place is kept. `place`: where
   * the person left it, whose page opens once the listing has it. */
  start(workspace: string, place: NotebookPlace): void;
  /** Another folder was picked. */
  stop(): void;
  /** Writes what changed now, for a quit, which never waits long for it. */
  flush(): Promise<void>;
  /** The page the person left is on its way: "Choose a page" isn't said yet. */
  returning: boolean;
}

const idsIn = (tree: readonly PageNode[]): string[] => tree.flatMap((node) => [node.id, ...idsIn(node.children)]);

/** Keeps where the person is in the open notebook, and goes back there when it
 * opens (lib/place.ts). */
export function usePlace({ manager, path, tree, listed, expanded, sidebar }: PlaceDeps): KeptPlace {
  const [keeper] = useState(() => new PlaceKeeper());
  /** The place to go back to, until its page is open (or gone, says the first
   * listing). */
  const [left, setLeft] = useState<NotebookPlace | null>(null);

  useEffect(() => {
    if (!left || !listed) return;
    const arrived = () => setLeft((now) => (now === left ? null : now));
    // Not over a page the person opened meanwhile, nor one that is gone.
    if (left.page !== null && manager.getSnapshot().path === null && manager.index.files.has(left.page)) {
      void manager.openAt(left.page, left.scroll).then(arrived, arrived);
    } else arrived();
  }, [left, listed, manager]);

  // A page that closes for a moment (a rename, "Change folder…" cancelled) is
  // still where the person is.
  useEffect(() => {
    if (path !== null) keeper.note({ page: path, scroll: null });
  }, [keeper, path]);
  useEffect(() => {
    if (!listed || left) return;
    const rows = new Set(idsIn(tree));
    keeper.note({ open: [...expanded].filter((id) => rows.has(id)) });
  }, [keeper, expanded, tree, listed, left]);
  const { sidebarWidth, sidebarHidden } = sidebar;
  useEffect(() => keeper.note({ sidebarWidth, sidebarHidden }), [keeper, sidebarWidth, sidebarHidden]);

  const scrolled = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteScroll = useCallback(() => {
    if (scrolled.current !== null) clearTimeout(scrolled.current);
    scrolled.current = null;
    const scroll = manager.scrollPlace;
    if (scroll !== undefined) keeper.note({ scroll });
  }, [keeper, manager]);
  useEffect(() => {
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element) || !e.target.matches(".editor-pane")) return;
      if (scrolled.current !== null) clearTimeout(scrolled.current);
      scrolled.current = setTimeout(noteScroll, SCROLLED_MS);
    };
    // (Scrolling doesn't bubble.)
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      if (scrolled.current !== null) clearTimeout(scrolled.current);
    };
  }, [noteScroll]);

  const flush = useCallback(async () => {
    if (scrolled.current !== null) noteScroll();
    await Promise.race([keeper.flush(), new Promise<void>((done) => setTimeout(done, LAST_WRITE_MS))]);
  }, [keeper, noteScroll]);
  useEffect(() => {
    const onBlur = () => void flush();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [flush]);

  const start = useCallback(
    (workspace: string, place: NotebookPlace) => {
      keeper.start(workspace, place);
      setLeft(place.page === null ? null : place);
    },
    [keeper],
  );
  const stop = useCallback(() => {
    keeper.stop();
    setLeft(null);
  }, [keeper]);
  return { start, stop, flush, returning: left !== null };
}
