// Saves the open page before the window closes, before the app quits and
// when the person switches to another app.
//
// Two quits (src-tauri/src/quit.rs): the app's own Quit (Cmd+Q) stays open
// when the page can't be saved, and shows why; the system's quit request
// (the Dock's Quit, logout, restart, shutdown) quits anyway once the edits
// that can't be saved are in their recovery copy, offered at the next start.

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { exitApp } from "../lib/api";
import type { PageManager } from "../editor/pageManager";

/** Sent by the Rust side when Quit is chosen, or the system asks the app to
 * quit (see src-tauri/src/lib.rs). */
export const QUIT_EVENT = "relievo://quit-requested";

/** QUIT_EVENT's payload: `system` is the system's request. */
export interface QuitAsk {
  system?: boolean;
}

/** Whether the page runs in Tauri's window (or in tests that mock it). */
export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** `settle`: what is typed and isn't the page's yet (a name in the title, words typed
 * while the page is closed for its rename) goes where it is meant for; false when that
 * can't be without the person. It never changes, as `last`: what else is written before
 * the app ends, once the page is safe. */
export function useAppLifecycle(manager: PageManager, settle: () => Promise<boolean>, last: () => Promise<void>) {
  useEffect(() => {
    const flush = () => void manager.flushAll();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);

    /** For the window's close and the app's own Quit. */
    const saveEverything = async () => {
      let saved = await manager.flushAll().catch(() => false);
      // (The page's text first: a rename may take long, and the system waits so long.)
      if (saved) {
        if (!(await settle())) return false;
        // (Not again for nothing: a picture that can't be stored is waited for each time.)
        if (manager.getSnapshot().unsaved) saved = await manager.flushAll().catch(() => false);
      }
      if (saved) await manager.endSitting();
      else manager.stayOpen();
      return saved;
    };
    const keepEverything = async () => {
      try {
        if (!(await manager.keepForQuit()) || !(await settle())) return false;
        const kept = !manager.getSnapshot().unsaved || (await manager.keepForQuit());
        if (kept) await manager.endSitting();
        return kept;
      } catch {
        return false;
      }
    };

    const unlisteners: Promise<UnlistenFn>[] = [];
    if (inTauri()) {
      // If the page can't be saved (an outside change needs a decision, or
      // the disk refused the write), the window stays open and the page
      // shows what to do.
      unlisteners.push(
        getCurrentWindow().onCloseRequested(async (event) => {
          if (!(await saveEverything())) event.preventDefault();
          else await last();
        }),
      );
      unlisteners.push(
        listen<QuitAsk | null>(QUIT_EVENT, async (event) => {
          if (event.payload?.system) {
            // The system waits for the answer (up to a time limit the Rust
            // side keeps): the edits go into the page, or else into their
            // recovery copy; only when they can go nowhere does the app stay.
            if (await keepEverything()) {
              await last();
              await exitApp();
            } else await invoke("refuse_quit");
            return;
          }
          // The page is alive and handling the Quit: stop the Rust side's
          // fallback timer so a slow save is never cut off.
          await invoke("cancel_quit");
          if (await saveEverything()) {
            await last();
            await exitApp();
          }
        }),
      );
    }

    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      for (const p of unlisteners) void p.then((unlisten) => unlisten());
    };
  }, [manager, settle, last]);
}
