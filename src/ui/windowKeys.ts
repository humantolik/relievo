// The window's own shortcuts, as Mac apps have them: ⌃⌘S hides and shows the
// sidebar, ⌘N makes a page, ⌘1 takes the keyboard to the pages in the sidebar and
// ⌘2 to what the open page holds there, ⌘3 to the open tasks; ⌘, opens Settings (lib/shortcuts.ts has all
// of them, and those of other systems). The menus have some too (src-tauri/src/lib.rs).

import { isMac, pressed, type ShortcutId } from "../lib/shortcuts";

/** What the window does by a key of its own. Those with an item in a menu have its id. */
const COMMANDS = ["sidebar", "new-page", "pages", "contents", "tasks", "settings", "copy-markdown", "print", "text-larger", "text-smaller", "text-normal", "shortcuts"] as const satisfies readonly ShortcutId[];
export type WindowCommand = (typeof COMMANDS)[number];
/** Those done before a folder is chosen too. */
export const WITHOUT_FOLDER: ReadonlySet<WindowCommand> = new Set<WindowCommand>(["settings", "text-larger", "text-smaller", "text-normal", "shortcuts"]);
export const isWindowCommand = (id: string): id is WindowCommand => COMMANDS.some((command) => command === id);

export const windowKey = (e: KeyboardEvent, mac = isMac()): WindowCommand | null => COMMANDS.find((command) => pressed(e, command, mac)) ?? null;

/** How long after one route the same command by the other is the same press. */
const SAME_PRESS_MS = 400;

/** Lets each press through once: the page takes a shortcut before the menu that
 * has it too, but a webview may still hand it on, and hiding twice is nothing. */
export function oncePerPress() {
  let last: { command: string; route: "key" | "menu"; at: number } | null = null;
  return (command: string, route: "key" | "menu"): boolean => {
    const now = performance.now();
    const again = last !== null && last.command === command && last.route !== route && now - last.at < SAME_PRESS_MS;
    last = again ? null : { command, route, at: now };
    return !again;
  };
}
