// A page of megabytes in the whole app (review of 2026-12-22): the operations
// that read every page's links are planned in the worker (lib/planning.ts), so
// the window goes on answering and says that it is working. Counted in what
// happens while the worker has the plan, not in milliseconds: the machine may be
// busy.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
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

/** 2.5 MB, nothing but links: seconds to read. */
const LINES = 40_000;
const BIG = Array.from({ length: LINES }, (_, i) => `- See [it](./Projects/Client%20A.md) and [[Page ${i % 50}]] here`).join("\n") + "\n\nAnd [[Client A]].\n";
const FILES = {
  "Big.md": BIG,
  "Notes.md": "See [[Client A]].\n",
  "Projects/Client A.md": "Client A notes.\n",
  "Projects/_assets/unused.png": "no page uses this",
};

/** What happened in the window while the worker had a plan to work out. */
let meanwhile: { timers: number; working: boolean }[] = [];
let stopWatching = () => {};

/** Watches from each question to the worker until its answer. */
function watchWorker() {
  const ask = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: unknown) {
    const seen = { timers: 0, working: false };
    meanwhile.push(seen);
    const timer = setInterval(() => {
      seen.timers++;
      seen.working ||= host.querySelector(".working-note, .dialog-working")?.textContent === "Working…";
    }, 10);
    this.addEventListener("message", () => clearInterval(timer), { once: true });
    (ask as (message: unknown) => void).call(this, message);
  };
  stopWatching = () => void (Worker.prototype.postMessage = ask);
}

beforeEach(async () => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  meanwhile = [];
  watchWorker();
  ws = await createTestWorkspace(FILES);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(rowTitles).toContain("Notes");
  await userEvent.click(row("Notes").querySelector(".row-title")!);
  await expect.poll(editorText).toContain("Client A");
});

afterEach(async () => {
  stopWatching();
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const row = (title: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title)!;
const editorText = () => host.querySelector(".ProseMirror")?.textContent ?? "";
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = () => dialog()?.querySelector(".dialog-title")?.textContent ?? null;
const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === label)!;

test("the cleanup of a notebook with a page of megabytes leaves the window to the person, who goes on typing", { timeout: 120_000 }, async () => {
  await act(async () => emit(MENU_EVENT, "unused-files"));
  await expect.poll(() => meanwhile.length, { timeout: 30_000 }).toBe(1);
  await userEvent.click(host.querySelector(".ProseMirror p")!);
  await userEvent.keyboard("{End} Typed meanwhile.");
  expect(editorText()).toContain("Typed meanwhile.");
  await expect.poll(dialogTitle, { timeout: 90_000 }).toBe("Move 1 unused file to the Trash?");
  // It comes while the person types: a space answers nothing by mistake.
  await expect.poll(() => document.activeElement?.textContent).toBe("Cancel");
  // In the window's own thread no timer runs until the plan is there.
  expect(meanwhile[0].timers).toBeGreaterThan(10);
  expect(meanwhile[0].working).toBe(true);
  await userEvent.click(button(dialog()!, "Move to Trash"));
  await expect.poll(dialog, { timeout: 90_000 }).toBeNull();
  expect(await ws.list("Projects/_assets", { missingOk: true })).toEqual([]);
  await expect.poll(() => ws.read("Notes.md")).toContain("Typed meanwhile.");
});

test("a rename updates the big page's links, and the dialog says it is working", { timeout: 120_000 }, async () => {
  const projects = row("Projects").querySelector<HTMLElement>(".disclosure")!;
  if (projects.getAttribute("aria-label") === "Expand") await userEvent.click(projects);
  await expect.poll(rowTitles).toContain("Client A");
  await userEvent.click(row("Client A").querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(button(host.querySelector('[role="menu"]')!, "Rename…"));
  await expect.poll(() => document.activeElement === dialog()?.querySelector("input.dialog-input")).toBe(true);
  await userEvent.fill(dialog()!.querySelector("input.dialog-input")!, "Client B");
  await userEvent.keyboard("{Enter}");
  await expect.poll(dialog, { timeout: 90_000 }).toBeNull();
  expect(meanwhile).toHaveLength(1);
  expect(meanwhile[0].timers).toBeGreaterThan(10);
  expect(meanwhile[0].working).toBe(true);
  expect(await ws.read("Notes.md")).toBe("See [[Client B]].\n");
  expect(await ws.read("Big.md")).toBe(BIG.replaceAll("Client%20A", "Client%20B").replace("[[Client A]]", "[[Client B]]"));
});
