// The open page shows what another program writes into its file: at once while the
// window can be seen (its file is watched: src-tauri/src/watch.rs), and when the
// person comes back to the app. Nothing is watched while the window is hidden.

import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { PageManager } from "../editor/pageManager";
import { PAGE_TOUCHED_EVENT, watchPage } from "../lib/api";
import { inTauri } from "./useAppLifecycle";

/** `page`: the open one. `refresh`: lists the notebook again (its rows show what a
 * page's properties say). */
export function useOutsideChanges(manager: PageManager, page: string | null, refresh: () => void) {
  useEffect(() => {
    manager.onOutsideProperties(refresh);
    return () => manager.onOutsideProperties(null);
  }, [manager, refresh]);

  useEffect(() => {
    if (!inTauri()) return;
    const touched = listen<string>(PAGE_TOUCHED_EVENT, ({ payload }) => void (payload === manager.getSnapshot().path && manager.lookOutside()));
    return () => void touched.then((off) => off());
  }, [manager]);

  useEffect(() => {
    if (!inTauri() || page === null) return;
    const seen = () => document.visibilityState !== "hidden";
    // (Looked at once it is watched: it may have been written since it was read. One
    // that can't be watched is looked at when the person is back.)
    const watch = () => {
      const watching = watchPage(seen() ? page : null).catch(() => undefined);
      if (seen()) void watching.then(() => (manager.getSnapshot().path === page ? manager.lookOutside() : undefined));
    };
    const onVisibility = () => watch();
    const onFocus = () => void manager.lookOutside();
    watch();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      void watchPage(null).catch(() => undefined);
    };
  }, [manager, page]);
}
