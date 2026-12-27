// The one table of shortcuts (src/lib/shortcuts.ts) against what else names keys: the
// native menus in lib.rs, which can't read it, and itself. (What the editor knows is
// held to it in src/editor/shortcutTable.browser.test.ts.)

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { keysName, keysOf, pressed, shortcutGroups, shortcutName, type ShortcutId } from "../src/lib/shortcuts.ts";

const rust = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const ids = shortcutGroups().flatMap(({ shortcuts }) => shortcuts.map(({ id }) => id));

/** `CmdOrCtrl+Shift+C` as the table names keys, whatever the order of the modifiers. */
const same = (keys: string) => keys.split(/[-+](?=.)/).map((key) => ({ CmdOrCtrl: "Mod", Cmd: "Mod" })[key] ?? (/^[A-Z]$/.test(key) ? key.toLowerCase() : key)).sort().join(" ");

test("the native menus have the table's keys", () => {
  const idOf = Object.fromEntries(Array.from(rust.matchAll(/const (\w+_MENU_ID): &str = "([^"]+)"/g), ([, name, id]) => [name, id]));
  const items = Array.from(rust.matchAll(/MenuItem::with_id\(\s*handle,\s*(\w+_MENU_ID),\s*[^,]+,\s*true,\s*Some\("([^"]+)"\)/g), ([, name, keys]) => [idOf[name], keys]);
  expect(items.length).toBeGreaterThan(4);
  const names: Record<string, ShortcutId> = { "find-on-page": "find" };
  for (const [id, keys] of items) {
    if (id === "relievo-quit") continue;
    expect(ids, id).toContain(names[id] ?? id);
    expect(same(keys), id).toBe(same(keysOf(names[id] ?? (id as ShortcutId), true)[0]));
  }
  // The one that differs by system is chosen in a line of its own.
  expect(rust).toContain('if cfg!(target_os = "macos") { "Ctrl+Cmd+S" } else { "Ctrl+Alt+S" }');
  expect([same("Ctrl+Cmd+S"), same("CmdOrCtrl+Alt+S")]).toEqual([same(keysOf("sidebar", true)[0]), same(keysOf("sidebar", false)[0])]);
});

test("no two shortcuts are one key, but for those told apart by where the person is", () => {
  // The sidebar's own, a block's beside a task's, and those of the window over the page
  // that shows proposals, which takes its keys before all others.
  const apart = [["tick", "fold", "row-menu", "accept"], ["trash", "reject"]];
  for (const mac of [true, false]) {
    const taken = new Map<string, string>();
    for (const id of ids) {
      for (const keys of keysOf(id, mac)) {
        const name = same(keysName(keys, mac).replace(/^Ctrl\+Enter$/, "Mod+Enter"));
        const other = taken.get(name);
        if (other && !apart.some((group) => group.includes(id) && group.includes(other))) expect.fail(`${id} and ${other} are both ${keysName(keys, mac)}`);
        taken.set(name, id);
      }
    }
  }
});

test("a key is known by what it types, or by its place where that isn't Latin", () => {
  const key = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...init }) as KeyboardEvent;
  const mac = (id: ShortcutId, init: Partial<KeyboardEvent>) => pressed(key(init), id, true);
  expect(mac("search", { key: "k", code: "KeyK", metaKey: true })).toBe(true);
  expect(mac("search", { key: "л", code: "KeyK", metaKey: true })).toBe(true);
  expect(mac("search", { key: "k", code: "KeyK", metaKey: true, shiftKey: true })).toBe(false);
  expect(mac("search", { key: "k", code: "KeyK", metaKey: true, isComposing: true })).toBe(false);
  expect(mac("block-menu", { key: ".", code: "Slash", metaKey: true })).toBe(true);
  // A German keyboard has its dash there.
  expect(mac("block-menu", { key: "-", code: "Slash", metaKey: true })).toBe(false);
  expect(mac("block-menu", { key: "/", code: "Digit7", metaKey: true, shiftKey: true })).toBe(true);
  expect(mac("shortcuts", { key: "/", code: "Digit7", metaKey: true, shiftKey: true })).toBe(false);
  expect(mac("shortcuts", { key: "?", code: "Minus", metaKey: true, shiftKey: true })).toBe(true);
  expect(mac("shortcuts", { key: "?", code: "Slash", metaKey: true, shiftKey: true })).toBe(true);
  expect(mac("shortcuts", { key: ",", code: "Slash", metaKey: true, shiftKey: true })).toBe(true);
  expect(mac("settings", { key: "б", code: "Comma", metaKey: true })).toBe(true);
  expect(mac("move-up", { key: "ArrowUp", code: "ArrowUp", metaKey: true, altKey: true })).toBe(true);
  expect(mac("move-up", { key: "ArrowUp", code: "ArrowUp", altKey: true })).toBe(false);
  expect(pressed(key({ key: "ArrowUp", altKey: true }), "move-up", false)).toBe(true);
  expect(pressed(key({ key: "Enter", ctrlKey: true }), "tick", false)).toBe(true);
  expect(pressed(key({ key: "Enter", ctrlKey: true }), "tick", true)).toBe(false);
});

test("they are named as the system's menus name them", () => {
  const names = (list: ShortcutId[], mac: boolean) => list.map((id) => shortcutName(id, mac));
  const some: ShortcutId[] = ["search", "previous", "sidebar", "move-up", "tick", "shortcuts", "trash", "rename", "settings", "outdent", "back"];
  expect(names(some, true)).toEqual(["⌘K", "⇧⌘G", "⌃⌘S", "⌥⌘↑", "⌘↩", "⌘?", "⌘⌫", "F2", "⌘,", "⇧⇥", "⌘["]);
  expect(names(some, false)).toEqual(["Ctrl+K", "Ctrl+Shift+G", "Ctrl+Alt+S", "Alt+Up", "Ctrl+Enter", "Ctrl+Shift+/", "Ctrl+Delete", "F2", "Ctrl+,", "Shift+Tab", "Ctrl+["]);
});
