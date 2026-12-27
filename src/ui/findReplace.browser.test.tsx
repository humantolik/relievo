// Find and replace in the whole app (FindBar.tsx, editor/pageReplace.ts): how it opens,
// its keys, what it says, and ⌘Z while the keyboard is still in the bar.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;
const TEA = "# Tea\n\nGreen tea and black tea.\n\n- tea for Ann\n\n[Tea](./Other.md)\n";

async function start(files: Record<string, string> = { "Shop.md": TEA, "Other.md": "Other tea.\n" }, name = "Shop") {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  const row = () => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === name);
  await expect.poll(row, { timeout: 5000 }).toBeTruthy();
  await userEvent.click(row()!);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").not.toBe("");
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
beforeEach(() => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const bar = () => host.querySelector<HTMLElement>(".find-bar");
const field = () => bar()!.querySelector<HTMLInputElement>('input[aria-label="Find on this page"]')!;
const put = () => bar()?.querySelector<HTMLInputElement>('input[aria-label="Replace with"]') ?? null;
const button = (name: string) => Array.from(bar()!.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
const said = () => bar()!.querySelector(".find-count")!.textContent;
const left = () => bar()!.querySelector(".find-left")?.textContent ?? null;
const text = () => host.querySelector(".ProseMirror")!.textContent;
const replaceKeys = () => userEvent.keyboard("{Alt>}{Meta>}f{/Meta}{/Alt}");

test("⌥⌘F, the button in the bar and the menu open the second line; ⌘F alone doesn't", async () => {
  await start();
  await userEvent.keyboard("{Meta>}f{/Meta}");
  await expect.poll(bar).not.toBeNull();
  expect(put()).toBeNull();
  await userEvent.click(button("Replace"));
  expect(put()).not.toBeNull();
  await userEvent.click(button("Replace"));
  expect(put()).toBeNull();
  await replaceKeys();
  expect(put()).not.toBeNull();
  expect(document.activeElement).toBe(field());
  await userEvent.keyboard("{Escape}");
  expect(bar()).toBeNull();
  await act(async () => emit(MENU_EVENT, "find-and-replace"));
  await expect.poll(put).not.toBeNull();
});

test("Enter replaces one and goes on, ⌘Enter all; ⌘Z in the bar takes them back one by one", async () => {
  await start();
  await replaceKeys();
  await userEvent.keyboard("tea");
  expect(said()).toBe("1 of 5");
  await userEvent.click(put()!);
  await userEvent.keyboard("milk{Enter}");
  expect(said()).toBe("1 of 4");
  expect(text()).toContain("Milk");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(said()).toBe("4 replaced");
  await expect.poll(() => ws.read("Shop.md")).toBe("# Milk\n\nGreen milk and black milk.\n\n- milk for Ann\n\n[Milk](./Other.md)\n");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(said()).toBe("1 of 4");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => ws.read("Shop.md")).toBe(TEA);
  expect(put()!.value).toBe("milk");
  // Another page is never touched.
  expect(await ws.read("Other.md")).toBe("Other tea.\n");
});

test("⇧⌘Z in the bar brings back what ⌘Z there took; ⌘Z on the page is told in the bar", async () => {
  await start();
  await replaceKeys();
  await userEvent.keyboard("tea");
  await userEvent.click(put()!);
  await userEvent.keyboard("milk{Meta>}{Enter}{/Meta}");
  expect(said()).toBe("5 replaced");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(said()).toBe("1 of 5");
  await userEvent.keyboard("{Shift>}{Meta>}z{/Meta}{/Shift}");
  await expect.poll(() => ws.read("Shop.md")).toContain("Green milk");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(said).toBe("1 of 5");
});

test("what has to stay is said, and the bar keeps its width", async () => {
  await start();
  await replaceKeys();
  await userEvent.keyboard("tea");
  const { width } = bar()!.getBoundingClientRect();
  await userEvent.click(button("Replace all"));
  // (With nothing typed there, they are taken out, but for the link.)
  expect(said()).toBe("4 replaced");
  expect(left()).toBe("1 is left as it was: a link or a page’s name would be lost.");
  expect(bar()!.getBoundingClientRect().width).toBeCloseTo(width, 0);
  await expect.poll(() => ws.read("Shop.md")).toContain("[Tea](./Other.md)");
});

test("opened again it has both texts; a read-only notebook has no second line", async () => {
  await start();
  await replaceKeys();
  await userEvent.keyboard("tea");
  await userEvent.click(put()!);
  await userEvent.keyboard("milk{Escape}");
  await replaceKeys();
  expect([field().value, put()!.value]).toEqual(["tea", "milk"]);
  await act(async () => root.unmount());
  await ws.dispose();
  await start({ "Shop.md": TEA, ".notebook-app/format.json": '{"format": "99.0"}' });
  await replaceKeys();
  await expect.poll(bar).not.toBeNull();
  expect(put()).toBeNull();
  expect(bar()!.querySelector('button[aria-label="Replace"]')).toBeNull();
});

describe("its pictures", () => {
  test.each(["dark", "light"] as const)("%s", async (scheme) => {
    await commands.emulateMedia({ colorScheme: scheme });
    await start();
    await replaceKeys();
    await userEvent.keyboard("tea");
    await userEvent.click(put()!);
    await userEvent.keyboard("milk");
    await new Promise((r) => setTimeout(r, 200));
    if (import.meta.env.VITE_PICTURES) await page.screenshot({ path: `../../.vitest/pictures/replace-${scheme}.png` });
    // In one line each, on one left edge.
    expect(button("Done").getBoundingClientRect().top).toBeLessThan(field().getBoundingClientRect().bottom);
    expect(field().getBoundingClientRect().left).toBe(put()!.getBoundingClientRect().left);
    expect(put()!.getBoundingClientRect().top).toBeGreaterThan(field().getBoundingClientRect().bottom);
    await commands.emulateMedia({ colorScheme: null });
  });
});
