// The search's shortcuts, as Mac apps have them: ⌘K searches the notebook, ⌘F
// finds on the open page, ⌘G and ⇧⌘G go to the next and the previous match.
// (Ctrl in place of ⌘ on other systems.)

import { isMac, pressed } from "../lib/shortcuts";

export type SearchKey = "search" | "find" | "replace" | "next" | "previous";
const KEYS: readonly SearchKey[] = ["search", "find", "replace", "next", "previous"];

/** The search shortcut a key press is, or null. Another modifier held means
 * another shortcut; on a Mac, Ctrl+K and Ctrl+F are the caret's own keys. */
export const searchKey = (e: KeyboardEvent, mac = isMac()): SearchKey | null => KEYS.find((key) => pressed(e, key, mac)) ?? null;

/** A dialog is up: the shortcuts leave it alone. */
export const dialogIsUp = () => document.querySelector('[aria-modal="true"], dialog[open]') !== null;
