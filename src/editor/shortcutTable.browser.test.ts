// Every key with ⌘, ⌥ or ⌃ that the editor knows is in the one table of shortcuts
// (lib/shortcuts.ts), so the list drawn from it leaves none out, and each of the
// table's for the text does something here.

import { afterEach, beforeEach, expect, test } from "vitest";
import "@milkdown/crepe/theme/common/style.css";
import { keymapCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { keysOf, shortcutGroups } from "../lib/shortcuts";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { createCrepe } from "./editorSetup";

let ws: TestWorkspace;
let root: HTMLDivElement;
beforeEach(async () => {
  ws = await createTestWorkspace({});
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(async () => {
  root.remove();
  await ws.dispose();
});

const same = (keys: string) => keys.split(/-(?=.)/).sort().join(" ");

/** Known here for another reason than a shortcut of their own, or shown by one of the others. */
const OTHERS = [
  // The app offers three levels.
  ..."456".split("").map((level) => `Mod-Alt-${level}`),
  // The window takes them first, for Back and Forward (stockKeys.ts).
  "Mod-[", "Mod-]",
  // Deleting and moving as in any text on a Mac.
  "Mod-Backspace", "Alt-Backspace", "Mod-Delete", "Alt-Delete", "Ctrl-h", "Ctrl-d", "Ctrl-k", "Alt-d", "Ctrl-Alt-Backspace", "Mod-a", "Ctrl-a", "Ctrl-e", "Shift-Backspace", "Shift-Delete", "Alt-ArrowUp", "Ctrl-Alt-ArrowUp",
];

test("every key of the editor is in the table", async () => {
  const crepe = createCrepe({ root, markdown: "text\n" });
  let keys: string[] = [];
  crepe.editor.config((ctx: Ctx) => {
    const manager = ctx.get(keymapCtx);
    const add = manager.addObjectKeymap;
    manager.addObjectKeymap = (keymaps) => {
      keys.push(...Object.keys(keymaps));
      return add(keymaps);
    };
  });
  await crepe.create();
  keys = [...new Set(keys)];
  await crepe.destroy();
  const known = new Set([...shortcutGroups().flatMap(({ shortcuts }) => shortcuts.flatMap(({ id }) => keysOf(id))), ...OTHERS].map(same));
  expect(keys.length).toBeGreaterThan(20);
  expect(keys.filter((name) => /Mod|Alt|Ctrl/.test(name) && !known.has(same(name)))).toEqual([]);
  // And those of the table that are the editor's own are there.
  const here = new Set(keys.map(same));
  const text = shortcutGroups().filter(({ group }) => group === "Text" || group === "Turn the line into").flatMap(({ shortcuts }) => shortcuts.map(({ id }) => id));
  // (Copy as Markdown is the window's, for its menu's sake.)
  expect(text.filter((id) => id !== "copy-markdown").filter((id) => !keysOf(id).every((name) => here.has(same(name))))).toEqual([]);
});
