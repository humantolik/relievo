// How big a page's text is: larger, smaller and normal (⌘+, ⌘−, ⌘0), for every notebook
// on this Mac, kept in the app's own settings as the look is (src-tauri/src/settings.rs).
// Everything on the page follows look.css's `--size-text`; the window's own words stay.
//
// The sizes end where a page still works in a window of 700 px: its headings, tables and
// cards have room beside each other (ui/textSize.browser.test.tsx).

import { invoke } from "@tauri-apps/api/core";

/** In pixels. */
export const TEXT_SIZES = [13, 14, 15, 16, 17, 18, 20, 22, 24] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export const NORMAL_SIZE: TextSize = 16;

/** The next size up or down, or the same one at the end. */
export function nextSize(size: TextSize, by: 1 | -1): TextSize {
  return TEXT_SIZES[Math.min(Math.max(TEXT_SIZES.indexOf(size) + by, 0), TEXT_SIZES.length - 1)];
}

/** The size kept in the settings; the normal one when none is, or one this app doesn't know, or they can't be read. */
export async function readTextSize(): Promise<TextSize> {
  const kept = await invoke<unknown>("read_text_size").catch(() => null);
  return TEXT_SIZES.find((size) => size === kept) ?? NORMAL_SIZE;
}

export const writeTextSize = (size: TextSize) => invoke<void>("write_text_size", { size: size === NORMAL_SIZE ? null : size });
