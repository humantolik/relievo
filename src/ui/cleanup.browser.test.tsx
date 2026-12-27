// Empty Trash… and Clean Up Unused Images… (PLAN "Empty trash and cleanup",
// 2026-12-01) in the whole app: the File menu's items (fired as the Rust side
// sends them), the Trash dialog's button, their questions, and what is on disk
// afterwards. The Rust side is the TypeScript copy of its commands on real
// files in a temp folder (src/test/workspace.ts).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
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

const EVENT = ".trash/2026-11-03 09.00.00 deleted";
const FILES = {
  "Notes.md": "See ![the photo](Projects/Client%20A/_assets/photo.png).\n",
  "Projects.md": "Projects overview.\n",
  "Projects/Client A.md": "Client A notes.\n",
  "Projects/Client A/_assets/photo.png": "used by Notes",
  "Projects/Client A/_assets/unused.png": "no page uses this",
  "Archive/Old.md": "Old page.\n",
  [`${EVENT}/Gone.md`]: "A deleted page, which uses ![k](Projects/Client%20A/_assets/kept.png).\n",
  [`${EVENT}/.notebook-deleted.json`]: '{"deleted":["Gone.md"]}',
  "Projects/Client A/_assets/kept.png": "used by a page in .trash/",
  ".trash/Obsidian note.md": "from Obsidian's own trash\n",
  ".trash/old picture.png": "png",
};

async function start(files: Record<string, string>, setUp?: (ws: TestWorkspace) => Promise<void> | void, waitFor = true) {
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  if (waitFor) await expect.poll(() => rowTitles()).toContain("Notes");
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
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = () => dialog()?.querySelector(".dialog-title")?.textContent ?? null;
const dialogText = () => dialog()?.textContent ?? "";
const note = () => host.querySelector(".ops-note")?.textContent ?? "";

function buttonIn(scope: ParentNode | null, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

/** The File menu's item, as lib.rs sends it. */
const menu = (id: "empty-trash" | "unused-files") => act(async () => emit(MENU_EVENT, id));

/** Every file and empty folder under `.trash/` on disk. */
const trashOnDisk = async () => (await ws.tree()).filter((f) => f.startsWith(".trash/"));
const outsideTrash = async () => (await ws.tree()).filter((f) => !f.startsWith(".trash/"));

describe("Empty Trash…", () => {
  test("the File menu's item asks first, naming what goes for good; Empty Trash removes it, and nothing else", async () => {
    await start(FILES);
    const live = await outsideTrash();
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    expect(dialogText()).toContain("2 pages and 1 file in the Trash are removed for good.");
    expect(dialogText()).toContain("Restore can't bring them back");
    // Nothing goes before the answer.
    expect(await trashOnDisk()).toHaveLength(4);

    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialog).toBeNull();
    expect(note()).toBe("2 pages and 1 file were removed for good. The Trash is empty now.");
    expect(await ws.list(".trash")).toEqual([]);
    expect(await outsideTrash()).toEqual(live);
  });

  test("what comes into .trash/ during the question stays, and .trash/ isn't said to be empty", async () => {
    await start(FILES);
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    // Another program (Obsidian, Finder) puts something there meanwhile.
    await ws.writeOutside(".trash/Arrived.md", "came after the question\n");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialog).toBeNull();
    expect(note()).toBe("2 pages and 1 file were removed for good. 1 item came into the Trash after the question and was kept: “Arrived.md”.");
    expect(await ws.list(".trash")).toEqual(["Arrived.md"]);
    expect(await ws.read(".trash/Arrived.md")).toBe("came after the question\n");
  });

  test("more by then in what the question counted is asked about again, not removed (an outside reviewer, 2026-12-24)", async () => {
    await start(FILES);
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    const event = (await ws.list(".trash")).find((name) => name.endsWith("deleted"))!;
    await ws.writeOutside(`.trash/${event}/Came.md`, "came after the question\n");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialogText).toContain("3 pages and 1 file in the Trash are removed for good.");
    expect(await ws.read(`.trash/${event}/Came.md`)).toBe("came after the question\n");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialog).toBeNull();
    expect(await ws.list(".trash")).toEqual([]);
  });

  test("more in what the question counted is asked about again also when something else came beside it (an outside reviewer, 2026-12-24)", async () => {
    await start(FILES);
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    const event = (await ws.list(".trash")).find((name) => name.endsWith("deleted"))!;
    await ws.writeOutside(`.trash/${event}/Came.md`, "came after the question\n");
    await ws.writeOutside(".trash/Arrived.md", "came after it too\n");
    // (And one that went: the whole of it may well be no more than was said.)
    await ws.renameOutside(".trash/Obsidian note.md", "Obsidian note.md");
    await ws.renameOutside(".trash/old picture.png", "old picture.png");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialogText).toContain("3 pages in the Trash are removed for good.");
    expect(await ws.read(`.trash/${event}/Came.md`)).toBe("came after the question\n");
    expect(await ws.read(".trash/Arrived.md")).toBe("came after it too\n");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialog).toBeNull();
    expect(await ws.list(".trash")).toEqual([]);
  });

  test("from the Trash dialog, and Cancel removes nothing", async () => {
    await start(FILES);
    await userEvent.click(buttonIn(host.querySelector(".sidebar-footer"), "Trash…"));
    await expect.poll(() => dialog()?.querySelectorAll(".trash-item").length ?? 0).toBe(3);
    await userEvent.click(buttonIn(dialog(), "Empty Trash…"));
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    const before = await trashOnDisk();
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    expect(await trashOnDisk()).toEqual(before);
  });

  test("with no folder chosen yet, the menu item says so", async () => {
    await start(FILES, (bridge) => bridge.startWithoutFolder(), false);
    await expect.poll(() => host.querySelector(".welcome-card")).toBeTruthy();
    await menu("empty-trash");
    await expect.poll(() => host.querySelector(".welcome-card .error")?.textContent ?? "").toBe("Empty Trash: choose a folder first.");
    expect(ws.calls.some((c) => c.cmd === "trash_contents")).toBe(false);
  });

  test("a .trash/ holding only the Mac's own files says that is all that goes", async () => {
    await start({ "Notes.md": "n\n", ".trash/.DS_Store": "finder" });
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    expect(dialogText()).toContain("it holds no pages or files, only empty folders or the Mac's own hidden files");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialog).toBeNull();
    expect(note()).toBe("The Trash is empty now.");
    expect(await ws.list(".trash")).toEqual([]);
  });

  test("an empty .trash/ says so", async () => {
    await start({ "Notes.md": "n\n" });
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty Trash");
    expect(dialogText()).toContain("The Trash is empty: there's nothing to remove.");
  });

  test("what can't be removed is named, and it isn't said to be done", async () => {
    await start(FILES);
    await ws.setMode(EVENT, 0o555);
    try {
      await menu("empty-trash");
      await expect.poll(dialogTitle).toBe("Empty the trash?");
      await userEvent.click(buttonIn(dialog(), "Empty Trash"));
      await expect.poll(dialogText).toContain("couldn't be removed and is still in the Trash");
      expect(dialogText()).toContain(`“${EVENT}/Gone.md”`);
      expect(dialogText()).toContain("1 page and 1 file were removed for good.");
      expect(note()).toBe("");
      expect(await trashOnDisk()).toContain(`${EVENT}/Gone.md`);
    } finally {
      await ws.setMode(EVENT, 0o755);
    }
  });

  test("in a notebook open read-only it isn't available, and nothing is removed", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "0.10"}\n' });
    const before = await ws.tree();
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty Trash isn't available");
    expect(dialogText()).toContain("open read-only");
    expect(ws.calls.some((c) => c.cmd === "empty_trash")).toBe(false);
    expect(await ws.tree()).toEqual(before);
  });

  test("while the record of a rename a crash stopped is kept, it waits and says why", async () => {
    await start(FILES, (bridge) =>
      bridge.keepJournal([], undefined, { moved: 0, written: 0, skipped: [], stoppedAt: "A.md → B.md: both are there", unreadable: null, kept: true }),
    );
    const before = await trashOnDisk();
    await menu("empty-trash");
    await expect.poll(dialogTitle).toBe("Empty the trash?");
    await userEvent.click(buttonIn(dialog(), "Empty Trash"));
    await expect.poll(dialogText).toContain("isn't finished, so nothing was changed");
    expect(await trashOnDisk()).toEqual(before);
  });

  test("while another dialog is open, the menu item says it waits instead of doing nothing", async () => {
    await start(FILES);
    await userEvent.click(host.querySelector<HTMLElement>('button[aria-label="New page"]')!);
    await expect.poll(dialogTitle).toBe("New page");
    await menu("empty-trash");
    await expect.poll(note).toContain("Empty Trash wasn't started: a dialog is open.");
    expect(dialogTitle()).toBe("New page");
    expect(ws.calls.some((c) => c.cmd === "trash_contents")).toBe(false);
  });
});

describe("Clean Up Unused Images…", () => {
  test("lists only the files no page uses, moves them to .trash/ in one event, and Restore brings them back", async () => {
    await start(FILES);
    await menu("unused-files");
    await expect.poll(dialogTitle).toBe("Move 1 unused file to the Trash?");
    expect(dialogText()).toContain("No page uses this file in an _assets folder, and no page in the Trash either:");
    expect(dialogText()).toContain("Projects/Client A/_assets/unused.png");
    expect(dialogText()).toContain("It goes to the Trash, and Trash… puts it back.");
    // Used by a page, and by a page in .trash/.
    expect(dialogText()).not.toContain("photo.png");
    expect(dialogText()).not.toContain("kept.png");

    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(dialog).toBeNull();
    expect(note()).toBe("1 unused file was moved to the Trash. Trash… puts it back.");
    const moved = ".trash/2026-01-02 03.04.05 deleted";
    expect(await ws.read(`${moved}/Projects/Client A/_assets/unused.png`)).toBe("no page uses this");
    expect(await ws.list("Projects/Client A/_assets")).toEqual(["kept.png", "photo.png"]);

    await userEvent.click(buttonIn(host.querySelector(".sidebar-footer"), "Trash…"));
    const item = async () => Array.from(dialog()?.querySelectorAll<HTMLElement>(".trash-item") ?? []).find((i) => i.textContent?.includes("unused.png")) ?? null;
    await expect.poll(item).toBeTruthy();
    await userEvent.click(buttonIn((await item())!, "Restore"));
    // (Done when it says so: the file is back a moment before its emptied folders are gone.)
    await expect.poll(() => dialog()?.querySelector('[role="status"]')?.textContent, { timeout: 5000 }).toContain("is back.");
    expect(await ws.list("Projects/Client A/_assets")).toEqual(["kept.png", "photo.png", "unused.png"]);
    expect(await ws.read("Projects/Client A/_assets/unused.png")).toBe("no page uses this");
    expect((await trashOnDisk()).filter((f) => f.startsWith(moved))).toEqual([]);
  });

  test("an image pasted a moment ago is saved into its page first, so it is never offered", async () => {
    await start({ "Notes.md": "Plain paragraph\n" });
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === "Notes")!);
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("Plain paragraph");
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
    const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
    const box = p.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([png], "photo.png", { type: "image/png" }));
    host.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    // Stored, and in the editor, before autosave writes the page.
    await expect.poll(() => ws.list("Notes/_assets", { missingOk: true })).toEqual(["photo.png"]);
    await expect.poll(() => host.querySelector(".ProseMirror img")).toBeTruthy();
    const savesBefore = ws.calls.filter((c) => c.cmd === "write_page").length;

    await menu("unused-files");
    await expect.poll(dialogTitle).toBe("Clean up unused images");
    expect(dialogText()).toContain("there's nothing to clean up");
    expect(ws.calls.filter((c) => c.cmd === "write_page").length).toBeGreaterThan(savesBefore);
    expect(await ws.read("Notes.md")).toContain("Notes/_assets/photo.png");
    expect(await ws.list("Notes/_assets")).toEqual(["photo.png"]);
  });

  test("a page that can't be read stops it: unknown means used", async () => {
    await start({ ...FILES, "Locked.md": "may use ![u](Projects/Client%20A/_assets/unused.png)\n" });
    await ws.setMode("Locked.md", 0o000);
    try {
      await menu("unused-files");
      await expect.poll(dialogTitle).toBe("Clean up unused images: nothing was changed");
      expect(dialogText()).toContain("1 page can't be read");
      expect(dialogText()).toContain("“Locked.md”");
      expect(ws.calls.some((c) => c.cmd === "move_to_trash")).toBe(false);
    } finally {
      await ws.setMode("Locked.md", 0o644);
    }
  });

  test("a page in .trash/ that can't be read stops it too: a restore must never bring back a broken image", async () => {
    await start(FILES);
    await ws.setMode(`${EVENT}/Gone.md`, 0o000);
    try {
      await menu("unused-files");
      await expect.poll(dialogTitle).toBe("Clean up unused images: nothing was changed");
      expect(dialogText()).toContain("1 page in the Trash can't be read");
      expect(await ws.read("Projects/Client A/_assets/kept.png")).toBe("used by a page in .trash/");
    } finally {
      await ws.setMode(`${EVENT}/Gone.md`, 0o644);
    }
  });

  test("edits that couldn't be saved (a recovery copy) stop it: they may use a file", async () => {
    await start(FILES, async (bridge) => {
      const result = await commands.ipcWriteRecovery(bridge.recoveryDir, "s1", "Archive/Old.md", "Now ![u](../Projects/Client%20A/_assets/unused.png)\n", "");
      if (!result.ok) throw new Error("no copy");
    });
    await menu("unused-files");
    await expect.poll(dialogTitle).toBe("Clean up unused images: nothing was changed");
    expect(dialogText()).toContain("Edits that couldn't be saved are kept");
    expect(await ws.read("Projects/Client A/_assets/unused.png")).toBe("no page uses this");
  });

  test("while the record of a rename a crash stopped is kept, it waits: a link it left broken would make a file look unused", async () => {
    await start(FILES, (bridge) =>
      bridge.keepJournal([], undefined, { moved: 0, written: 0, skipped: [], stoppedAt: "A.md → B.md: both are there", unreadable: null, kept: true }),
    );
    await menu("unused-files");
    await expect.poll(dialogTitle).toBe("Clean up unused images: nothing was changed");
    expect(dialogText()).toContain("isn't finished, so nothing was changed");
    expect(await ws.read("Projects/Client A/_assets/unused.png")).toBe("no page uses this");
  });

  test("a file a page starts using before the answer stays where it is, and so does one that came meanwhile, never asked about", async () => {
    await start(FILES);
    await menu("unused-files");
    await expect.poll(dialogTitle).toBe("Move 1 unused file to the Trash?");
    await ws.writeOutside("Archive/Old.md", "Now ![u](../Projects/Client%20A/_assets/unused.png)\n");
    await ws.writeOutside("Projects/Client A/_assets/new.png", "came after the question");
    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(dialog).toBeNull();
    expect(note()).toBe("Nothing was moved: those files are used by a page by now, or gone.");
    expect(await ws.read("Projects/Client A/_assets/unused.png")).toBe("no page uses this");
    expect(await ws.read("Projects/Client A/_assets/new.png")).toBe("came after the question");
    expect(ws.calls.some((c) => c.cmd === "move_to_trash")).toBe(false);
  });
});
