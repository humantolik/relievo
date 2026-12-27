// What stands behind the sidebar (src-tauri/src/glass.rs; docs/look.md, "Glass"): the
// window's colour, the wallpaper's picture softened once (still glass), or macOS's own
// glass. A choice of the app's on this Mac, kept in the app's settings and never in a
// notebook.

import { invoke } from "@tauri-apps/api/core";

export type Behind = "painted" | "still" | "glass";

/** What Rust tells when what shows changes without the page's asking: Low Power Mode,
 * "Reduce transparency", full screen. Its payload: what shows. */
export const GLASS_EVENT = "relievo://glass";
/** And when the window was moved, or its display or the desktop is another one. */
export const DESK_EVENT = "relievo://desk";

/** What there is to choose from here: macOS's glass from macOS 26 on. */
export const glassThere = () => invoke<Behind[]>("glass_there").catch((): Behind[] => []);

/** What the person chose. */
export const readGlass = () => invoke<Behind>("read_glass").catch((): Behind => "painted");

export const writeGlass = (kind: Behind) => invoke<void>("write_glass", { kind });

/** Says what is wanted, and how wide the sidebar stands at the window's left edge
 * (0: hidden, or over the page). Answers what shows now. */
export const showGlass = (kind: Behind, sidebar: number) => invoke<Behind>("show_glass", { kind, sidebar }).catch((): Behind => "painted");

/** The still picture, as large as the display when it is laid, and where on it the page's
 * top left corner is, in points. */
export interface StillPicture {
  key: string;
  /** Null when it is the one asked with (`known`). */
  url: string | null;
  width: number;
  height: number;
  x: number;
  y: number;
}
/** Null when the wallpaper has none (it moves, or can't be read). */
export const stillPicture = (dark: boolean, known: string | null) => invoke<StillPicture | null>("still_picture", { dark, known }).catch(() => null);
