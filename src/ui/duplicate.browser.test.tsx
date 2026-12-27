// Duplicate from a row's menu and by keyboard (App.tsx, lib/duplicate.ts), in the
// whole app in WebKit. What a copy is, test/duplicate.test.ts asks.

import { afterEach, beforeEach, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Week 14.md": "See [Monday](./Week%2014/Monday.md).\n",
  "Week 14/Monday.md": "Up [Week 14](../Week%2014.md) ![p](./Monday/_assets/p.png)\n",
  "Week 14/Monday/_assets/p.png": "png",
  "Home.md": "Home.\n",
};

async function start(files: Record<string, string> = FILES) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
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

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const dialog = () => host.querySelector('[role="dialog"]')?.textContent ?? "";
const broken = async () => (await commands.linkReferences(ws.root)).filter((r) => r.verdict !== "ok");
async function duplicate(name: string) {
  await userEvent.click(row(name).querySelector<HTMLElement>(".row-menu")!);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Duplicate")!);
}

test("the copy opens with its subpages and pictures, its name ready to be typed over", async () => {
  await start();
  await duplicate("Week 14");
  await expect.poll(title).toBe("Week 14 copy");
  expect((await ws.tree()).sort()).toEqual([...Object.keys(FILES), "Week 14 copy.md", "Week 14 copy/Monday.md", "Week 14 copy/Monday/_assets/p.png"].sort());
  await expect.poll(() => document.activeElement?.closest(".page-title")).not.toBeNull();
  await userEvent.keyboard("Week 15{Enter}");
  await expect.poll(title).toBe("Week 15");
  await expect.poll(rowTitles).toEqual(["Home", "Week 14", "Week 15"]);
  expect(await ws.read("Week 15.md")).toBe("See [Monday](./Week%2015/Monday.md).\n");
  expect(await ws.read("Week 15/Monday.md")).toBe("Up [Week 15](../Week%2015.md) ![p](./Monday/_assets/p.png)\n");
  // The original is byte for byte as it was.
  for (const [file, text] of Object.entries(FILES)) expect(await ws.read(file)).toBe(text);
  expect(await broken()).toEqual([]);
});

test("⌘D in the sidebar, of the open page with words not saved yet: they are in the copy", async () => {
  await start();
  await userEvent.click(row("Home").querySelector<HTMLElement>(".row-title")!);
  await expect.poll(() => host.querySelector(".ProseMirror p")).not.toBeNull();
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
  await userEvent.keyboard("Just typed. ");
  act(() => row("Home").focus());
  await act(async () => void row("Home").dispatchEvent(new KeyboardEvent("keydown", { key: "в", code: "KeyD", metaKey: true, bubbles: true, cancelable: true })));
  await expect.poll(title).toBe("Home copy");
  expect(await ws.read("Home copy.md")).toContain("Just typed.");
});

test("links that would match both are asked about; Cancel makes no copy", async () => {
  await start({ ...FILES, "Home.md": "Today: [[Monday]].\n" });
  await duplicate("Week 14");
  await expect.poll(dialog).toContain("“Home”: [[Monday]]");
  const before = (await ws.tree()).sort();
  await userEvent.keyboard("{Escape}");
  await expect.poll(dialog).toBe("");
  expect((await ws.tree()).sort()).toEqual(before);
  await duplicate("Week 14");
  await expect.poll(dialog).toContain("[[Monday]]");
  await userEvent.keyboard("{Enter}");
  await expect.poll(title).toBe("Week 14 copy");
  await expect.poll(() => document.activeElement?.closest(".page-title")).not.toBeNull();
  expect(await ws.read("Home.md")).toBe("Today: [[Week 14/Monday]].\n");
  expect(await broken()).toEqual([]);
});

test("a folder without a page isn't offered it", async () => {
  await start({ "Loose/In.md": "x\n" });
  await userEvent.click(row("Loose").querySelector<HTMLElement>(".row-menu")!);
  expect(Array.from(host.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).not.toContain("Duplicate");
});
