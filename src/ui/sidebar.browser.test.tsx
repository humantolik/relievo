// The sidebar: hidden and shown, its edge dragged, over the page in a narrow
// window (ui/useSidebar.ts, ui/SidebarEdge.tsx), and the window's shortcuts
// (ui/windowKeys.ts), in the whole app in WebKit.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { oncePerPress, windowKey } from "./windowKeys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Alpha.md": "Alpha text.\n",
  "Beta.md": "Beta text.\n",
  "Beta/Inside.md": "Inside.\n",
};

async function launch() {
  host = document.createElement("div");
  host.style.height = "100vh";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}
async function end() {
  await act(async () => root.unmount());
  host.remove();
}

beforeEach(async () => {
  await page.viewport(1280, 860);
  ws = await createTestWorkspace(FILES);
});
afterEach(async () => {
  await end();
  await ws.dispose();
  await page.viewport(1280, 860);
});

const one = (selector: string) => host.querySelector<HTMLElement>(selector)!;
const sidebar = () => one(".sidebar");
const shown = () => sidebar().getBoundingClientRect().width > 0;
const width = () => sidebar().getBoundingClientRect().width;
const pane = () => one(".editor-pane").getBoundingClientRect();
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
/** ⌃⌘S, as the Mac sends it with the Ukrainian layout on too. */
const pressKeys = (init: KeyboardEventInit) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const toggleKeys = () => pressKeys({ key: "і", code: "KeyS", metaKey: true, ctrlKey: true });

describe("hidden and shown", () => {
  test("by its button and by ⌃⌘S; the page gets its room, and it stays so after a restart", async () => {
    await launch();
    expect(pane().left).toBe(260);
    await userEvent.click(one('[aria-label="Hide sidebar"]'));
    expect(shown()).toBe(false);
    expect(pane().left).toBe(0);
    // The way back is there with no page open too.
    expect(title()).toBeNull();
    await toggleKeys();
    expect(shown()).toBe(true);
    await toggleKeys();
    expect(shown()).toBe(false);
    await expect.poll(() => ws.placeLeft()?.sidebarHidden).toBe(true);
    await end();

    await launch();
    expect(shown()).toBe(false);
    await userEvent.click(one('[aria-label="Show sidebar"]'));
    expect(shown()).toBe(true);
  });

  test("the caret stays in the page", async () => {
    await launch();
    await userEvent.click(row("Alpha"));
    await expect.poll(title).toBe("Alpha");
    await expect.poll(() => one(".ProseMirror p")).not.toBeNull();
    await expect.poll(() => one(".page-editor")?.inert).toBe(false);
    await userEvent.click(one(".ProseMirror p"));
    await userEvent.click(one('[aria-label="Hide sidebar"]'));
    await userEvent.keyboard("!");
    await expect.poll(() => one(".ProseMirror").textContent).toContain("!");
  });

  test("a press that reaches the menu too counts once", async () => {
    await launch();
    await toggleKeys();
    await act(async () => emit("relievo://menu", "sidebar"));
    await settle();
    expect(shown()).toBe(false);
    // Chosen in the menu, it is a command of its own.
    await new Promise((r) => setTimeout(r, 450));
    await act(async () => emit("relievo://menu", "sidebar"));
    await expect.poll(shown).toBe(true);
  });

  test("what it would say is said in the window's corner, until it is dismissed or the sidebar is back", async () => {
    await launch();
    await userEvent.click(row("Alpha").closest(".tree-row")!.querySelector(".row-menu")!);
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent?.includes("Trash"))!);
    await expect.poll(() => one(".ops-note")?.textContent).toContain("“Alpha” is in the Trash now");
    const said = one(".ops-note").textContent!;
    await toggleKeys();
    const corner = one(".corner-notes");
    expect(corner.textContent).toContain(said);
    expect(corner.getBoundingClientRect().height).toBeGreaterThan(0);
    await userEvent.click(corner.querySelector('[aria-label="Dismiss"]')!);
    expect(one(".corner-notes").getBoundingClientRect().height).toBe(0);
    await toggleKeys();
    expect(host.querySelector(".ops-note")).toBeNull();
  });
});

describe("its edge", () => {
  const edge = () => one(".sidebar-edge").getBoundingClientRect();
  async function drag(to: number, release = true) {
    const { left, top } = edge();
    await commands.mouse("move", left + 4, top + 300);
    await commands.mouse("down");
    await commands.mouse("move", to, top + 320);
    if (release) await commands.mouse("up");
    await settle();
  }

  test("dragged, it makes the sidebar as wide, within reason, and is remembered", async () => {
    await launch();
    await userEvent.click(row("Alpha"));
    await expect.poll(title).toBe("Alpha");
    await drag(340);
    expect(width()).toBeCloseTo(340, 0);
    expect(pane().left).toBeCloseTo(340, 0);
    await drag(900);
    expect(width()).toBe(480);
    await drag(5);
    expect(width()).toBe(180);
    await drag(300);
    await expect.poll(() => ws.placeLeft()?.sidebarWidth).toBe(300);
    // The release was on the page: nothing was clicked or selected there.
    expect(document.getSelection()?.toString()).toBe("");
    expect(ws.calls.filter((c) => c.cmd === "write_page")).toEqual([]);
    await end();
    await launch();
    expect(width()).toBe(300);
  });

  test("Escape takes a drag back, a double click gives the app's own width", async () => {
    await launch();
    await drag(400, false);
    expect(width()).toBeCloseTo(400, 0);
    await userEvent.keyboard("{Escape}");
    await commands.mouse("up");
    await settle();
    expect(width()).toBe(260);
    await drag(400);
    await userEvent.dblClick(one(".sidebar-edge"));
    expect(width()).toBe(260);
    await expect.poll(() => ws.placeLeft()?.sidebarWidth ?? null).toBeNull();
  });

  test("by keyboard, with the arrows; it says what it is", async () => {
    await launch();
    const separator = one('[role="separator"]');
    expect(separator.getAttribute("aria-label")).toBe("Sidebar width");
    act(() => separator.focus());
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(width()).toBe(292);
    expect(separator.getAttribute("aria-valuenow")).toBe("292");
    await userEvent.keyboard("{ArrowLeft}");
    expect(width()).toBe(276);
  });

  test("a wide sidebar never takes more than half of a smaller window", async () => {
    ws.leaveAt({ sidebarWidth: 470 });
    await page.viewport(800, 860);
    await launch();
    expect(width()).toBe(400);
  });
});

describe("a narrow window", () => {
  test("the page has all of it; the sidebar comes over it, and goes once a page is chosen", async () => {
    await launch();
    await page.viewport(700, 860);
    await expect.poll(shown).toBe(false);
    expect(pane().left).toBe(0);
    await userEvent.click(one('[aria-label="Show sidebar"]'));
    expect(shown()).toBe(true);
    expect(pane().left).toBe(0);
    await userEvent.click(row("Alpha"));
    await expect.poll(title).toBe("Alpha");
    expect(shown()).toBe(false);
    // Wide again, it is where it was: nothing of this is remembered.
    await page.viewport(1000, 860);
    await expect.poll(shown).toBe(true);
    await expect.poll(() => ws.placeLeft()?.page).toBe("Alpha.md");
    expect(ws.placeLeft()?.sidebarHidden).toBe(false);
  });

  test.each<[string, () => Promise<unknown>]>([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["a click beside it", () => userEvent.click(document.elementFromPoint(600, 700)!)],
    ["its button's shortcut", toggleKeys],
    // Where the page's button was: twice in one place opens and closes it.
    ["a click where it was opened", () => userEvent.click(document.elementFromPoint(28, 26)!.closest("button")!)],
  ])("%s puts it away; opening a branch or a row's menu doesn't", async (_, away) => {
    await page.viewport(640, 860);
    await launch();
    await toggleKeys();
    await userEvent.click(row("Beta").closest(".tree-row")!.querySelector(".disclosure")!);
    await userEvent.click(row("Beta").closest(".tree-row")!.querySelector(".row-menu")!);
    expect(shown()).toBe(true);
    // The menu's own Escape is the menu's.
    await userEvent.keyboard("{Escape}");
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(shown()).toBe(true);
    await away();
    await settle();
    expect(shown()).toBe(false);
  });
});

describe("⌘N", () => {
  test("asks for a page's name, also from the menu, and once for both", async () => {
    await launch();
    await pressKeys({ key: "т", code: "KeyN", metaKey: true });
    await expect.poll(() => host.querySelector(".dialog-title")?.textContent).toBe("New page");
    await userEvent.keyboard("{Escape}");
    await new Promise((r) => setTimeout(r, 450));
    await act(async () => emit("relievo://menu", "new-page"));
    await expect.poll(() => host.querySelector(".dialog-title")?.textContent).toBe("New page");
  });

  test("puts the page into the notebook's own «Вхідні», wherever the person is; without one, next to the open page", async () => {
    await ws.writeOutside("Вхідні.md", "Сюди.\n");
    await ws.writeOutside("Beta/Inbox.md", "Not at the top.\n");
    await launch();
    await act(async () => row("Alpha").click());
    await pressKeys({ key: "n", code: "KeyN", metaKey: true });
    await expect.poll(() => host.querySelector(".dialog-title")?.textContent).toBe("New page in “Вхідні”");
    await userEvent.keyboard("Дзвінок{Enter}");
    await expect.poll(() => ws.tree()).toContain("Вхідні/Дзвінок.md");
  });

  test("not in a read-only notebook, nor over a dialog", async () => {
    await ws.writeOutside(".notebook-app/format.json", '{"format": "99.0"}');
    await launch();
    await pressKeys({ key: "n", code: "KeyN", metaKey: true });
    await settle();
    expect(host.querySelector(".dialog")).toBeNull();
  });
});

test("the shortcuts are the Mac's, by letter or by the key's place", () => {
  const key = (init: KeyboardEventInit) => windowKey(new KeyboardEvent("keydown", init), true);
  expect(key({ key: "s", code: "KeyS", metaKey: true, ctrlKey: true })).toBe("sidebar");
  expect(key({ key: "і", code: "KeyS", metaKey: true, ctrlKey: true })).toBe("sidebar");
  expect(key({ key: "s", code: "KeyS", metaKey: true })).toBeNull();
  expect(key({ key: "n", code: "KeyN", metaKey: true })).toBe("new-page");
  expect(key({ key: "N", code: "KeyN", metaKey: true, shiftKey: true })).toBeNull();
  expect(key({ key: "n", code: "KeyN", ctrlKey: true })).toBeNull();
  expect(key({ key: "1", code: "Digit1", metaKey: true })).toBe("pages");
  const other = (init: KeyboardEventInit) => windowKey(new KeyboardEvent("keydown", init), false);
  expect(other({ key: "s", code: "KeyS", ctrlKey: true, altKey: true })).toBe("sidebar");
  expect(other({ key: "s", code: "KeyS", ctrlKey: true })).toBeNull();
  expect(other({ key: "n", code: "KeyN", ctrlKey: true })).toBe("new-page");
});

test("one press by both routes counts once, two presses by one route count twice", () => {
  const once = oncePerPress();
  expect([once("sidebar", "key"), once("sidebar", "menu"), once("sidebar", "key"), once("sidebar", "key"), once("new-page", "menu")]).toEqual([true, false, true, true, true]);
});
