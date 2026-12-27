// The looks a person can choose between (Settings, ⌘,). What each looks like is
// look.css's alone; here are only their names. The choice is the app's, for every
// notebook on this Mac, kept in its own settings (src-tauri/src/settings.rs) and
// never in a notebook. Light or dark is another choice (lib/api.ts, Appearance).

import { invoke } from "@tauri-apps/api/core";

export const LOOKS = [
  { id: "raised", name: "Raised", says: "Paper on a lit desk: cards, photos and pages stand up from it." },
  { id: "plain", name: "Plain", says: "The color is in the ink: titles, links, tasks." },
  { id: "colour", name: "Color", says: "Every page opens with a head in its color." },
] as const;

export type Look = (typeof LOOKS)[number]["id"];

export const DEFAULT_LOOK: Look = "raised";

/** The look kept in the settings; the default when none is, or one this app
 * doesn't know, or they can't be read. */
export async function readLook(): Promise<Look> {
  const kept = await invoke<string | null>("read_look").catch(() => null);
  return LOOKS.find(({ id }) => id === kept)?.id ?? DEFAULT_LOOK;
}

/** Whether the person asked macOS for less transparency: WebKit tells the page of
 * contrast and of the dark, but not of this. */
export const reducesTransparency = () => invoke<boolean>("reduces_transparency").catch(() => false);

export const writeLook = (look: Look) => invoke<void>("write_look", { look });
