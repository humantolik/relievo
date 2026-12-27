// Keeps count of the pages the person opens (lib/usedPages.ts), for the search
// panel: read when a notebook opens, written after each page that is opened, on
// this device outside the notebook. Not being able to keep it says nothing: the
// panel then has no "Used most".

import { useEffect, useMemo, useRef } from "react";
import { keepUsedPages, usedPages } from "../lib/api";
import { keptUsed, made, moved, opened, readInto, readUsed, usedLast, type UsedPages } from "../lib/usedPages";

export interface UsedPagesNow {
  now(): UsedPages;
  /** Pages were renamed or moved: `path` says where one is now. */
  moved(path: (page: string) => string): void;
  /** A new page was made, and is open. */
  made(path: string): void;
  /** A page was moved into a row of the sidebar, by its id ("" the top level). */
  into(row: string): void;
  /** Those rows, the last one first. */
  lastInto(): string[];
}

export function useUsedPages(workspace: string | null, openPath: string | null): UsedPagesNow {
  /** What is known of `workspace`; null until it was read. */
  const kept = useRef<{ workspace: string; used: UsedPages; into: UsedPages } | null>(null);
  /** The page counted last: closed for a rename and opened again, it isn't
   * opened once more. */
  const last = useRef<string | null>(null);
  /** The page the notebook was left at comes back by itself at the start
   * (usePlace.ts): nobody opened it once more. */
  const isBack = (path: string) => kept.current !== null && usedLast(kept.current.used)[0] === path;
  /** One write at a time, the newest last. */
  const writing = useRef<Promise<unknown>>(Promise.resolve());

  const { change, handle } = useMemo(() => {
    const change = (next: (used: UsedPages) => UsedPages, nextInto: (into: UsedPages) => UsedPages = (into) => into) => {
      const known = kept.current;
      if (!known) return;
      known.used = next(known.used);
      known.into = nextInto(known.into);
      writing.current = writing.current.then(() => keepUsedPages(known.workspace, keptUsed(known.used, known.into))).catch(() => undefined);
    };
    const handle: UsedPagesNow = {
      now: () => kept.current?.used ?? {},
      moved: (path) => {
        if (last.current !== null) last.current = path(last.current);
        change((used) => moved(used, path), (into) => moved(into, path));
      },
      made: (path) => change((used) => made(used, path, Date.now())),
      into: (row) => change((used) => used, (into) => opened(into, row, Date.now())),
      lastInto: () => usedLast(kept.current?.into ?? {}),
    };
    return { change, handle };
  }, []);

  useEffect(() => {
    if (workspace === null) return;
    let here = true;
    last.current = null;
    void usedPages()
      .catch(() => null)
      .then((text) => {
        if (!here) return;
        kept.current = { workspace, used: readUsed(text), into: readInto(text) };
        // A page opened before it was read.
        if (last.current !== null && !isBack(last.current)) change((used) => opened(used, last.current!, Date.now()));
      });
    return () => {
      here = false;
      kept.current = null;
    };
  }, [workspace, change]);

  useEffect(() => {
    if (openPath === null || openPath === last.current) return;
    const first = last.current === null;
    last.current = openPath;
    if (!first || !isBack(openPath)) change((used) => opened(used, openPath, Date.now()));
  }, [openPath, change]);

  return handle;
}
