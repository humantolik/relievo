// How wide a page is: normal, a line of text wide, or wide, for what has columns (Settings
// and ⌘K). For every notebook on this Mac, kept in the app's own settings as the size of
// the text is (src-tauri/src/settings.rs). What it does is in page-width.css.

import { invoke } from "@tauri-apps/api/core";

export type PageWidth = "normal" | "wide";

/** The width kept in the settings; normal when none is, or one this app doesn't know, or they can't be read. */
export const readPageWidth = async (): Promise<PageWidth> => ((await invoke<unknown>("read_page_width").catch(() => null)) === "wide" ? "wide" : "normal");

export const writePageWidth = (width: PageWidth) => invoke<void>("write_page_width", { width: width === "normal" ? null : width });
