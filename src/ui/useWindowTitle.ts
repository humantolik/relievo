// The window's title bar names the open page by its display title (FORMAT
// "File names"), or the app when no page is open.

import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { inTauri } from "./useAppLifecycle";

/** The window's title when no page is open (tauri.conf.json starts with it). */
export const APP_TITLE = "Relievo";

export function useWindowTitle(pageTitle: string | null) {
  useEffect(() => {
    // A title that can't be set (the window is closing) is no error worth
    // showing; the next page sets it again.
    if (inTauri()) void getCurrentWindow().setTitle(pageTitle ?? APP_TITLE).catch(() => undefined);
  }, [pageTitle]);
}
