// Folders the app stays out of (`.notebookignore`, src-tauri/src/ignored.rs) as
// the person meets them, in the whole app: what the sidebar shows, and what the
// app says when something in one is asked for or the file can't be read. The
// Rust side is the TypeScript copy of its commands on real files.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { emit } from "@tauri-apps/api/event";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  ".notebookignore": "Code/\n",
  "Notes.md": "See [the readme](./Code/app/README.md) there.\n\n[lone](./Code/app/README.md)\n",
  "Code/Code.md": "All the code.\n",
  "Code/HANDOFF.md": "handoff\n",
  "Code/app/README.md": "readme\n",
  "Work.md": "Work.\n",
  "Work/_assets/a.png": "png",
};

async function start(files: Record<string, string>, setUp?: (ws: TestWorkspace) => Promise<unknown>) {
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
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
const row = (title: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title)!;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const sidebarError = () => host.querySelector(".sidebar > .error")?.textContent ?? null;
const editorText = () => host.querySelector(".ProseMirror")?.textContent ?? "";
const recovery = () => host.querySelector<HTMLElement>(".banner.recovery");

function buttonIn(scope: ParentNode | null, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

/** Chooses `label` in the "⋯" menu of the first row titled `title`. */
async function choose(title: string, label: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(buttonIn(host.querySelector('[role="menu"]'), label));
}

async function open(title: string, expectText: string) {
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(editorText).toContain(expectText);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}

test("the folder shows with its own page only", async () => {
  await start(FILES);
  await expect.poll(rowTitles).toEqual(["Code", "Notes", "Work"]);
  await userEvent.click(row("Code").querySelector<HTMLElement>(".disclosure")!);
  await expect.poll(rowTitles).toEqual(["Code", "Code", "Notes", "Work"]);
});

test("a file a line names isn't shown, and nothing gets its name", async () => {
  await start({ ...FILES, ".notebookignore": "Code/\nKeys.md\n", "Keys.md": "KEY=1\n", "Notes.md": "[k](./Keys.md) and [[Keys]]\n" });
  await expect.poll(rowTitles).toEqual(["Code", "Notes", "Work"]);
  await open("Notes", "k and");
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror a")!);
  await expect.poll(() => host.textContent).toContain("The app stays out of Keys.md (.notebookignore), so it isn't opened here.");
  const before = await ws.tree();
  await userEvent.click(host.querySelector<HTMLElement>('[aria-label="New page"]')!);
  await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
  await userEvent.keyboard("Keys{Enter}");
  await expect.poll(() => dialog()?.textContent ?? "").toContain("The app stays out of “Keys.md” (.notebookignore), so it isn't opened or changed here.");
  expect(await ws.tree()).toEqual(before);
});

test("a line that does nothing is told in the sidebar, beside the pages, until it is changed", async () => {
  const standing = () => Array.from(host.querySelectorAll(".standing-notes p")).map((p) => p.textContent);
  await start({ ...FILES, ".notebookignore": "Code # my code\nWork.md\n" });
  await expect.poll(standing).toEqual([
    ".notebookignore, line 1 (“Code # my code”) does nothing: nothing has that whole name. A note goes on a line of its own, or after a path that ends with a slash: “Folder/ # note”.",
  ]);
  expect(sidebarError()).toBeNull();
  expect(rowTitles()).toContain("Notes");
  // As the note says.
  await ws.writeOutside(".notebookignore", "Code/ # my code\n");
  await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Refresh"]')!);
  await expect.poll(standing).toEqual([]);
  expect(rowTitles()).toEqual(["Code", "Notes", "Work"]);
});

test("such a note goes when only its line does, with the pages and the folders the same", async () => {
  const standing = () => Array.from(host.querySelectorAll(".standing-notes p")).map((p) => p.textContent);
  await start({ ...FILES, ".notebookignore": "Code/\n.trash/\n" });
  await expect.poll(standing).toEqual([".notebookignore, line 2 (“.trash/”) does nothing: the app keeps its own files there."]);
  const refresh = () => userEvent.click(host.querySelector<HTMLElement>('[aria-label="Refresh"]')!);
  await ws.writeOutside(".notebookignore", "Code/\n");
  await refresh();
  await expect.poll(standing).toEqual([]);
  await ws.writeOutside(".notebookignore", "Code/\n../Code\n");
  await refresh();
  await expect.poll(standing).toHaveLength(1);
});

test("the search finds nothing in the folder or in a file a line names, by name or by text, from the moment the line is there", async () => {
  await start({ ...FILES, "Keys.md": "handoff keys\n", "Notes.md": "handoff notes\n" });
  await expect.poll(rowTitles).toContain("Keys");
  const mod = /Mac/.test(navigator.platform) ? "Meta" : "Control";
  const found = async (typed: string) => {
    await userEvent.keyboard(`{${mod}>}k{/${mod}}`);
    await expect.poll(() => host.querySelector(".search-panel")).not.toBeNull();
    await userEvent.fill(host.querySelector<HTMLInputElement>(".search-panel input")!, typed);
    const said = () => host.querySelector('.search-status [role="status"]')?.textContent ?? "";
    await expect.poll(() => said() !== "" && said() !== "Searching…").toBe(true);
    const rows = Array.from(host.querySelectorAll(".search-row .search-title"), (el) => el.textContent);
    await userEvent.keyboard("{Escape}");
    return rows;
  };
  // (HANDOFF, in the folder, has both the name and the text.)
  expect((await found("handoff")).sort()).toEqual(["Keys", "Notes"]);
  await ws.writeOutside(".notebookignore", "Code/\nKeys.md\n");
  await expect.poll(() => found("handoff")).toEqual(["Notes"]);
  await expect.poll(() => found("keys")).toEqual([]);
  await expect.poll(() => found("readme")).toEqual([]);
});

describe("a .notebookignore that can't be read", () => {
  test("is said in the sidebar in place of the pages, and Refresh lists them once it can be", async () => {
    await start(FILES, (bridge) => bridge.setMode(".notebookignore", 0o000));
    await expect.poll(sidebarError).toContain(".notebookignore, the list of folders the app stays out of, can't be read");
    expect(sidebarError()).toContain("so nothing in this notebook is opened or changed until it can.");
    expect(rowTitles()).toEqual([]);
    expect(host.textContent).not.toContain("No pages here yet.");

    await ws.setMode(".notebookignore", 0o644);
    await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Refresh"]')!);
    await expect.poll(rowTitles).toEqual(["Code", "Notes", "Work"]);
    expect(sidebarError()).toBeNull();
  });

  test("while a page is open: its edits are kept as a recovery copy, and saved once it can be", async () => {
    await start({ ...FILES, "Notes.md": "Start\n" });
    await expect.poll(rowTitles).toContain("Notes");
    await open("Notes", "Start");
    await ws.setMode(".notebookignore", 0o000);
    await userEvent.click(host.querySelector(".ProseMirror p")!);
    await userEvent.keyboard("{End} typed");
    await expect.poll(async () => (await ws.recoveries())[0]?.text ?? "").toContain("typed");
    await expect.poll(() => host.querySelector(".editor-pane, main")?.textContent ?? host.textContent).toContain(".notebookignore");
    expect(await ws.read("Notes.md")).toBe("Start\n");
    await ws.setMode(".notebookignore", 0o644);
    await expect.poll(() => ws.read("Notes.md"), { timeout: 10_000 }).toContain("typed");
  });
});

describe("what asks for something in the folder is refused in plain words, and nothing changes", () => {
  test("New page inside", async () => {
    await start(FILES);
    await expect.poll(rowTitles).toContain("Code");
    const before = await ws.tree();
    await choose("Code", "New page inside");
    await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
    await userEvent.keyboard("Plan{Enter}");
    await expect.poll(() => dialog()?.textContent ?? "").toContain("The app stays out of “Code/Plan.md” (.notebookignore), so it isn't opened or changed here.");
    expect(dialog()?.textContent).not.toContain("Invalid page path");
    expect(await ws.tree()).toEqual(before);
  });

  test("Move to Trash", async () => {
    await start(FILES);
    await expect.poll(rowTitles).toContain("Code");
    const before = await ws.tree();
    await choose("Code", "Move to Trash");
    await expect.poll(dialog).toBeTruthy();
    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(() => dialog()?.textContent ?? "").toContain("The app stays out of “Code”, or of something in it (.notebookignore), so nothing was changed");
    expect(await ws.tree()).toEqual(before);
  });

  test("a click on a link there says where it leads, and offers no page in its place", async () => {
    await start(FILES);
    await expect.poll(rowTitles).toContain("Notes");
    await open("Notes", "See the readme");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror a")!);
    await expect.poll(() => host.textContent).toContain("The app stays out of Code/app/README.md (.notebookignore), so it isn't opened here.");
    // The lone link is a plain link, not a card saying the page isn't found.
    expect(host.textContent).not.toContain("Remove card");
    expect(host.querySelector('[data-card-line="Page not found"]')).toBeNull();
    expect(ws.calls.filter((c) => c.cmd === "read_page" && String(c.args.path).startsWith("Code/"))).toEqual([]);
    expect(await ws.read("Notes.md")).toBe(FILES["Notes.md"]);
  });

  test("Restore of a recovery copy: the copy stays, and Move to .trash keeps its text", async () => {
    await start(FILES, (bridge) => commands.ipcWriteRecovery(bridge.recoveryDir, "s1", "Code/HANDOFF.md", "typed before the line\n", "h"));
    await expect.poll(recovery).toBeTruthy();
    await expect.poll(rowTitles).toContain("Code");
    const before = await ws.tree();
    await userEvent.click(buttonIn(recovery(), "Restore"));
    await expect.poll(() => recovery()?.textContent ?? "").toContain("The app stays out of “Code/HANDOFF.md” (.notebookignore)");
    expect(dialog()).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(await ws.recoveries()).toHaveLength(1);
    await userEvent.click(buttonIn(recovery(), "Move to Trash"));
    await expect.poll(async () => (await ws.tree()).filter((f) => f.startsWith(".trash/"))).toHaveLength(1);
    expect(await ws.read("Code/HANDOFF.md")).toBe("handoff\n");
  });
});

test("Clean Up Unused Images… says that pages in the folder weren't looked at", async () => {
  await start(FILES);
  await expect.poll(rowTitles).toContain("Work");
  await act(async () => emit(MENU_EVENT, "unused-files"));
  await expect.poll(() => dialog()?.textContent ?? "").toContain("Work/_assets/a.png");
  expect(dialog()?.textContent).toContain("What the app stays out of (.notebookignore) wasn't looked at, so a page there may use a file listed here: “Code”.");
});
