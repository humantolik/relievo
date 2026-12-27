// What a key press is, as the Mac's own webview tells it (seen in the real window).

import { expect, test } from "vitest";
import { pressed } from "./shortcuts";

const press = (key: string, code: string, held: Partial<KeyboardEvent> = {}) => ({ key, code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...held }) as KeyboardEvent;

test("⌘? is the list of shortcuts, also where ⇧ is held and the sign told is / (with ⌘ macOS leaves ⇧ out of it)", () => {
  for (const key of ["?", "/", "."]) {
    expect(pressed(press(key, "Slash", { shiftKey: true }), "shortcuts", true), key).toBe(true);
    expect(pressed(press(key, "Slash", { shiftKey: true }), "block-menu", true), key).toBe(false);
  }
});

test("⌘/ is a block's menu: by the sign, wherever a keyboard has it", () => {
  for (const e of [press("/", "Slash"), press("/", "Digit7", { shiftKey: true }), press(".", "Slash")]) {
    expect(pressed(e, "block-menu", true)).toBe(true);
    expect(pressed(e, "shortcuts", true)).toBe(false);
  }
});
