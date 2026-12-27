// The sidebar's "This page" (ui/SidebarContents.tsx, editor/pageContents.ts): the
// open page's headings, subpages and open tasks, in the whole app in WebKit. The
// tree stays until the person asks for it.

import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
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

const filler = (name: string) => Array.from({ length: 12 }, (_, i) => `${name}, line ${i + 1}.`).join("\n\n");
const FILES = {
  "Script.md": `Start.\n\n## Hook\n\n${filler("Hook")}\n\n## Same\n\n${filler("First same")}\n\n### Deeper *one*\n\n${filler("Deeper")}\n\n## Same\n\n${filler("Second same")}\n\n- [ ] film three streets\n- [x] done already\n- [/] half [link](./Other.md)\n- [-] dropped\n- not a task\n\n> ## In a quote\n`,
  "Script/Notes.md": '---\nicon: "🎬"\n---\nNotes.\n',
  "Other.md": "Nothing here.\n",
};

async function start(open: string | null = "Script") {
  ws = await createTestWorkspace(FILES);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => row("Script")).toBeDefined();
  if (open) await openRow(open);
}
beforeEach(async () => {
  await page.viewport(1280, 860);
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  await page.viewport(1280, 860);
});

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
async function openRow(name: string) {
  await userEvent.click(row(name));
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror p")).not.toBeNull();
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
const tab = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(".sidebar-views button")).find((t) => t.textContent === name)!;
const rows = () => Array.from(host.querySelectorAll<HTMLElement>(".contents-row"));
const names = () => rows().map((r) => r.textContent);
const treeShows = () => host.querySelector<HTMLElement>('[role="tree"]')!.getBoundingClientRect().height > 0;
const current = () => rows().flatMap((r, i) => (r.getAttribute("aria-current") === "location" ? [i] : []));
const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
/** The strip with Back and Forward, which the page goes under in a narrow window. */
const strip = () => host.querySelector(".page-nav")!.getBoundingClientRect().height;
const headingTop = (nth: number) => host.querySelectorAll(".ProseMirror :is(h1, h2, h3)")[nth].getBoundingClientRect().top - pane().getBoundingClientRect().top - strip();
const command = (init: KeyboardEventInit) => act(async () => void (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));

test("the tree is there until the person asks; then the headings in their levels, subpages and open tasks", async () => {
  await start(null);
  expect([treeShows(), tab("This page").disabled, tab("Pages").ariaPressed]).toEqual([true, true, "true"]);
  await openRow("Script");
  expect(treeShows()).toBe(true);
  await userEvent.click(tab("This page"));
  expect(names()).toEqual(["Hook", "Same", "Deeper one", "Same", "In a quote", "🎬Notes", "film three streets", "half link"]);
  const indent = rows().slice(0, 3).map((r) => Number.parseFloat(getComputedStyle(r).paddingLeft));
  expect([indent[1] - indent[0], indent[2] - indent[1]]).toEqual([0, 14]);
  expect([treeShows(), tab("Pages").ariaPressed, tab("This page").ariaPressed]).toEqual([false, "false", "true"]);
  // Another page keeps the view, and shows its own.
  await userEvent.click(rows()[5]);
  await expect.poll(title).toBe("Notes");
  await expect.poll(() => host.querySelector(".contents-panel")?.textContent).toBe("This page has no headings, subpages or open tasks.");
  await userEvent.click(tab("Pages"));
  expect(treeShows()).toBe(true);
});

test("a click goes to that very heading, with the caret in it, and the one the page is at is marked", async () => {
  await start();
  await userEvent.click(tab("This page"));
  // The second of two that read alike.
  await userEvent.click(rows()[3]);
  await expect.poll(() => Math.abs(headingTop(3))).toBeLessThan(30);
  await expect.poll(current).toEqual([3]);
  await userEvent.keyboard("!");
  await expect.poll(() => names()[3]).toBe("!Same");
  pane().scrollTop = 0;
  await expect.poll(current).toEqual([]);
  pane().scrollTop += headingTop(1);
  await expect.poll(current).toEqual([1]);
  // At the very end the last heading is the one, though it can't reach the top.
  pane().scrollTop = pane().scrollHeight;
  await expect.poll(current).toEqual([4]);
});

test("it follows what is typed and ticked", async () => {
  await start("Other");
  await userEvent.click(tab("This page"));
  const text = host.querySelector<HTMLElement>(".ProseMirror p")!;
  await userEvent.click(text, { position: { x: text.getBoundingClientRect().width - 3, y: 10 } });
  await userEvent.keyboard("{Enter}## New part{Enter}");
  await expect.poll(names).toEqual(["New part"]);
  await expect.poll(() => ws.read("Other.md")).toContain("## New part");
});

test("⌘2 and ⌘1 go there and back, the arrows move, Enter jumps, Escape is the page's", async () => {
  await start();
  await command({ key: "2", code: "Digit2", metaKey: true });
  expect(document.activeElement).toBe(rows()[0]);
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  expect(document.activeElement?.textContent).toBe("Deeper one");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => Math.abs(headingTop(2))).toBeLessThan(30);
  expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
  // Asked for again further down, the keyboard is at the heading the page is at.
  await command({ key: "1", code: "Digit1", metaKey: true });
  await command({ key: "2", code: "Digit2", metaKey: true });
  await expect.poll(() => document.activeElement?.textContent).toBe("Deeper one");
  await userEvent.keyboard("{Escape}");
  expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
  expect(treeShows()).toBe(false);
  await command({ key: "1", code: "Digit1", metaKey: true });
  expect(treeShows()).toBe(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Script");
});

test("shown again on another page, it never lists the page before, not for a moment", async () => {
  await start();
  await userEvent.click(tab("This page"));
  expect(names()).toContain("Hook");
  await userEvent.click(tab("Pages"));
  await openRow("Other");
  const added: string[] = [];
  const watch = new MutationObserver((records) => {
    for (const { addedNodes } of records) for (const node of addedNodes) added.push(node.textContent ?? "");
  });
  watch.observe(host.querySelector(".sidebar")!, { childList: true, subtree: true });
  await userEvent.click(tab("This page"));
  await expect.poll(() => added.length).toBeGreaterThan(0);
  await new Promise((r) => setTimeout(r, 100));
  watch.disconnect();
  expect(added).toEqual(["This page has no headings, subpages or open tasks."]);
});

test("in a narrow window it comes over the page and goes once a heading is chosen", async () => {
  await page.viewport(640, 860);
  ws = await createTestWorkspace(FILES);
  ws.leaveAt({ page: "Script.md" });
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(title).toBe("Script");
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await command({ key: "2", code: "Digit2", metaKey: true });
  await expect.poll(names).toContain("Hook");
  await userEvent.click(rows()[2]);
  expect(host.querySelector<HTMLElement>(".sidebar")!.hidden).toBe(true);
  await expect.poll(() => Math.abs(headingTop(2))).toBeLessThan(30);
});
