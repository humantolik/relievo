// The whole app in WebKit: real sidebar clicks, real typing, real Milkdown.
// The Rust side is replaced by real files in a temp folder (see
// src/test/workspace.ts); window close and Quit go through Tauri's own
// JavaScript API with its event system mocked.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { emit } from "@tauri-apps/api/event";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "./styles.css";
import nativeMd from "../fixtures/phase1/native.md?raw";
import foreignMd from "../fixtures/phase1/foreign.md?raw";
import sampleForeignMd from "../sample-workspace/Style test (foreign).md?raw";
import sampleNotesMd from "../sample-workspace/Нотатки.md?raw";
import App from "./App";
import { RECOVERY_DIR, TRASH_DIR } from "./lib/workspaceLayout";
import { QUIT_EVENT } from "./ui/useAppLifecycle";
import { createTestWorkspace, type TestWorkspace } from "./test/workspace";

// Tell React this is a test environment so act() works without warnings.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Native.md": nativeMd,
  "Foreign.md": foreignMd,
  "Projects.md": "Projects overview.\n",
  "Projects/Client A.md": "Client A notes.\n",
  "Projects/Client A/Brief.md": "The brief.\n",
  "Projects/Client A/photo.png": "not really a png",
  "Archive/Old.md": "Old page.\n",
  ".trash/Deleted.md": "deleted\n",
};

/** The whole workspace as `ws.tree()` lists it: the starting files plus `extra`. */
const treeWith = (...extra: string[]) => [...Object.keys(FILES), ...extra].sort();

beforeEach(async () => {
  ws = await createTestWorkspace(FILES);
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles()).toContain("Native");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);

function row(title: string): HTMLElement {
  const el = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find(
    (r) => r.querySelector(".row-title")?.textContent === title,
  );
  if (!el) throw new Error(`no row ${title}; rows: ${rowTitles().join(", ")}`);
  return el;
}

async function openRow(title: string, expectText: string) {
  // The tree may still be listing (a question can show before it).
  await expect.poll(() => rowTitles()).toContain(title);
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(title);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain(expectText);
  // Done loading: the page's editor no longer shuts out the person.
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await expect.poll(() => host.querySelector(".page-title + .save-status, .save-status")?.className).not.toContain("loading");
}

async function clickAtEndOf(text: string) {
  const p = Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror p")).find((el) =>
    el.textContent?.includes(text),
  )!;
  const box = p.getBoundingClientRect();
  await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
}

async function typeAtEndOf(text: string, keys: string) {
  await clickAtEndOf(text);
  await userEvent.keyboard(keys);
}

/** Pastes an image file (one copied in Finder) at the end of the paragraph
 * holding `text`. */
async function pasteImageAtEndOf(text: string, name: string) {
  await clickAtEndOf(text);
  const png = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );
  const data = new DataTransfer();
  data.items.add(new File([png], name, { type: "image/png" }));
  host
    .querySelector(".ProseMirror")!
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

const cmdIndex = (cmd: string) => ws.calls.findIndex((c) => c.cmd === cmd);

/** The app quits and starts again on the same workspace; the app's settings
 * (kept by the bridge) stay. */
async function reopen() {
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}

/** The app quits and starts again on a new workspace holding `files`;
 * `setUp` runs on the new bridge before the app starts. */
async function restartWith(files: Record<string, string>, setUp?: (ws: TestWorkspace) => void | Promise<void>) {
  await act(async () => root.unmount());
  await ws.dispose();
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}

/** Every command that could change the workspace or keep edits. */
const WRITES = ["write_page", "save_attachment", "write_recovery", "trash_edits", "trash_recovery", "restore_recovery", "write_format"];
const writeCalls = () => ws.calls.filter((c) => WRITES.includes(c.cmd));

describe("sidebar", () => {
  test("a page and its folder are one row; folders without a page and hidden files", async () => {
    expect(rowTitles()).toEqual(["Archive", "Foreign", "Native", "Projects"]);
    expect(row("Projects").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Expand");

    await userEvent.click(row("Projects").querySelector(".disclosure")!);
    expect(rowTitles()).toEqual(["Archive", "Foreign", "Native", "Projects", "Client A"]);
    await userEvent.click(row("Client A").querySelector(".disclosure")!);
    expect(rowTitles()).toEqual(["Archive", "Foreign", "Native", "Projects", "Client A", "Brief"]);
    expect(rowTitles()).not.toContain("Deleted");
    expect(rowTitles()).not.toContain("photo");
  });

  test("opening and switching pages writes nothing", async () => {
    const paths = ["Native.md", "Foreign.md", "Projects/Client A/Brief.md"];
    const before = await Promise.all(paths.map((p) => ws.snapshot(p)));

    await openRow("Native", "Plain paragraph");
    await openRow("Foreign", "Текст з");
    await userEvent.click(row("Projects").querySelector(".disclosure")!);
    await userEvent.click(row("Client A").querySelector(".disclosure")!);
    await openRow("Brief", "The brief.");
    await openRow("Native", "Plain paragraph");

    expect(ws.writes()).toEqual([]);
    expect(await Promise.all(paths.map((p) => ws.snapshot(p)))).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("an edit is saved when another page is clicked right away", async () => {
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await openRow("Foreign", "Текст з");
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("a page's first image makes Name/_assets/, and its row still gets no arrow", async () => {
    await openRow("Native", "Plain paragraph");
    await pasteImageAtEndOf("Plain paragraph", "photo.png");
    await expect.poll(() => ws.list("Native/_assets", { missingOk: true })).toEqual(["photo.png"]);
    await openRow("Foreign", "Текст з");
    expect(await ws.read("Native.md")).toContain("](./Native/_assets/photo.png)");

    // Refresh lists the folder again; a page added meanwhile shows it did.
    await ws.writeOutside("Later.md", "Added in another app.\n");
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="Refresh"]')!);
    await expect.poll(() => rowTitles()).toContain("Later");
    expect(rowTitles()).toEqual(["Archive", "Foreign", "Later", "Native", "Projects"]);
    expect(row("Native").querySelector(".disclosure")!.textContent).toBe("");
  });
});

describe("_assets folders in the sidebar", () => {
  beforeEach(async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    // FORMAT "Pages": a page's images and files live in Name/_assets/.
    ws = await createTestWorkspace({
      "Projects.md": "Projects overview.\n",
      "Projects/_assets/cover.jpg": "not really a jpg",
      "Projects/_assets/Stray.md": "A page among the files.\n",
      "Projects/Client A.md": "Client A notes.\n",
      "Projects/Client A/_assets/photo.png": "not really a png",
      "Projects/Client A/Brief.md": "The brief.\n",
      "Notes.md": "Only images so far.\n",
      "Notes/_assets/photo.png": "not really a png",
      "Archive/_Assets/Scan.md": "Scanned.\n",
      "_assets.md": "A page named _assets.\n",
      "_assets/Inside.md": "Not its subpage.\n",
    });
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => rowTitles()).toContain("Projects");
  });

  test("get no row, nor do the pages in them; a page whose folder holds only _assets/ gets no arrow", async () => {
    expect(rowTitles()).toEqual(["_assets", "Archive", "Notes", "Projects"]);
    for (const title of ["_assets", "Archive", "Notes"]) {
      expect(row(title).querySelector(".disclosure")!.textContent).toBe("");
    }
    await userEvent.click(row("Projects").querySelector(".disclosure")!);
    await userEvent.click(row("Client A").querySelector(".disclosure")!);
    expect(rowTitles()).toEqual(["_assets", "Archive", "Notes", "Projects", "Client A", "Brief"]);

    // A page named _assets is still a page.
    await openRow("_assets", "A page named _assets.");
  });
});

/** The title the app last gave the window. */
const windowTitle = () => ws.calls.filter((c) => c.cmd === "plugin:window|set_title").at(-1)?.args.value;

describe("page titles", () => {
  const titled = {
    // sample-workspace's own pages: a `title:` the file name wasn't made of
    // (an ordinary property, so the file name is shown), and a redundant one.
    "Style test (foreign).md": sampleForeignMd,
    "Нотатки.md": sampleNotesMd,
    // Names the file-name rules made of a typed title, and of a taken one.
    "Q1 - Plan.md": '---\ntitle: "Q1: Plan"\n---\nThe plan.\n',
    "Q1 - Plan/Child.md": "A subpage.\n",
    "Plan (2).md": "---\ntitle: Plan\ntags: [a]\n---\n\nThe second plan.\n",
  };

  beforeEach(async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    ws = await createTestWorkspace(titled);
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => rowTitles()).toContain("Нотатки");
  });

  test("the sidebar, the page header and the window show the display title; nothing is written", async () => {
    const before = await Promise.all(Object.keys(titled).map((p) => ws.snapshot(p)));
    expect(rowTitles()).toEqual(["Plan", "Q1: Plan", "Style test (foreign)", "Нотатки"]);
    await expect.poll(windowTitle).toBe("Relievo");

    // A row is still paired with its folder by the file name.
    expect(row("Q1: Plan").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Expand");
    await userEvent.click(row("Q1: Plan").querySelector(".disclosure")!);
    expect(rowTitles()).toEqual(["Plan", "Q1: Plan", "Child", "Style test (foreign)", "Нотатки"]);

    await openRow("Q1: Plan", "The plan.");
    await expect.poll(windowTitle).toBe("Q1: Plan");
    await openRow("Plan", "The second plan.");
    await expect.poll(windowTitle).toBe("Plan");
    await openRow("Нотатки", "Сторінка з");
    await expect.poll(windowTitle).toBe("Нотатки");

    // Its title: stays an ordinary property, shown with the others.
    await openRow("Style test (foreign)", "Текст з");
    await expect.poll(windowTitle).toBe("Style test (foreign)");
    await expect.poll(() => host.querySelector(".properties dl")?.textContent).toContain("titleЗустріч з клієнтом");

    await openRow("Child", "A subpage.");
    await expect.poll(windowTitle).toBe("Child");

    expect(ws.writes()).toEqual([]);
    expect(await Promise.all(Object.keys(titled).map((p) => ws.snapshot(p)))).toEqual(before);
    expect(await ws.tree()).toEqual(Object.keys(titled).sort());
  });

  test("while a page loads, the header shows its row's title, not its file name", async () => {
    ws.delayReads(300);
    const shown: string[] = [];
    const observer = new MutationObserver(() => {
      const title = host.querySelector(".page-title")?.textContent;
      if (title && shown.at(-1) !== title) shown.push(title);
    });
    observer.observe(host, { subtree: true, childList: true, characterData: true });
    try {
      await openRow("Q1: Plan", "The plan.");
    } finally {
      observer.disconnect();
    }
    expect(shown).toEqual(["Q1: Plan"]);
    await expect.poll(windowTitle).toBe("Q1: Plan");
    expect(ws.calls.filter((c) => c.cmd === "plugin:window|set_title").map((c) => c.args.value)).not.toContain("Q1 - Plan");
  });
});

describe("a page and its folder in another letter case", () => {
  beforeEach(async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    ws = await createTestWorkspace({
      "Projects.md": "Projects overview.\n",
      "projects/Client A.md": "Client A notes.\n",
      "Archive/Old.md": "Old page.\n",
    });
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => rowTitles()).toContain("Projects");
  });

  test("are one row with an arrow, as FORMAT's same name says", async () => {
    expect(rowTitles()).toEqual(["Archive", "Projects"]);
    expect(row("Projects").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Expand");
    await userEvent.click(row("Projects").querySelector(".disclosure")!);
    expect(rowTitles()).toEqual(["Archive", "Projects", "Client A"]);
    await openRow("Client A", "Client A notes.");
    expect(ws.calls.filter((c) => c.cmd === "read_page").at(-1)?.args.path).toBe("projects/Client A.md");
    await openRow("Projects", "Projects overview.");
    expect(ws.writes()).toEqual([]);
    expect(await ws.tree()).toEqual(["Archive/Old.md", "Projects.md", "projects/Client A.md"]);
  });
});

describe("a link typed to a page whose name holds # or ?", () => {
  beforeEach(async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    ws = await createTestWorkspace({
      "Notes.md": "See the brief\n",
      "File #1.md": "One.\n",
      "Plans/What?.md": "Two.\n",
    });
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => rowTitles()).toContain("Notes");
  });

  /** Selects "brief" on the open page and types `typed` into the link
   * tooltip the toolbar opens for it. */
  async function linkBrief(typed: string) {
    await clickAtEndOf("See the brief");
    // Playwright types faster than one frame (CLAUDE.md, Lessons): a key pressed
    // right after the click can come before the caret is placed.
    await expect.poll(() => document.getSelection()?.anchorNode?.textContent === "See the brief" && document.getSelection()?.anchorOffset === 13).toBe(true);
    // One at a time: five within a frame can lose one, and a person can't do that.
    await userEvent.keyboard("{Shift>}");
    for (let i = 0; i < 5; i++) {
      await userEvent.keyboard("{ArrowLeft}");
      await new Promise((r) => setTimeout(r, 30));
    }
    await userEvent.keyboard("{/Shift}");
    await expect.poll(() => document.getSelection()?.toString()).toBe("brief");
    const link = () => host.querySelector<HTMLElement>('.milkdown-toolbar [aria-label="Link"]');
    await expect.poll(link).toBeTruthy();
    await userEvent.click(link()!);
    const field = () => host.querySelector<HTMLInputElement>(".milkdown-link-edit input");
    await expect.poll(() => document.activeElement === field()).toBe(true);
    await userEvent.keyboard(`${typed}{Enter}`);
  }

  // The sidebar's listing tells the page that the whole text names a page,
  // so its # or ? is part of the path, not a heading or a query.
  test.each([
    ["File #1.md", "./File%20%231.md"],
    ["Plans/What?.md", "./Plans/What?.md"],
  ])("%s keeps them in the link's path", async (typed, href) => {
    await openRow("Notes", "See the brief");
    await linkBrief(typed);
    await openRow("File #1", "One.");
    expect(await ws.read("Notes.md")).toBe(`See the [brief](${href})\n`);
  });

  test("so does a page that shows up while the page is open, once the sidebar lists it", async () => {
    await openRow("Notes", "See the brief");
    await ws.writeOutside("Later #2.md", "Three.\n");
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="Refresh"]')!);
    await expect.poll(() => rowTitles()).toContain("Later #2");
    await linkBrief("Later #2.md");
    await openRow("File #1", "One.");
    expect(await ws.read("Notes.md")).toBe("See the [brief](./Later%20%232.md)\n");
  });
});

describe("window close and quit", () => {
  test("closing the window saves the edit, then closes", async () => {
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    expect(ws.writes()).toEqual([]);

    await emit("tauri://close-requested");
    await expect.poll(() => cmdIndex("plugin:window|destroy")).toBeGreaterThan(-1);
    expect(cmdIndex("write_page")).toBeGreaterThan(-1);
    expect(cmdIndex("write_page")).toBeLessThan(cmdIndex("plugin:window|destroy"));
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("closing the window without edits writes nothing", async () => {
    const before = await ws.snapshot("Foreign.md");
    await openRow("Foreign", "Текст з");
    await emit("tauri://close-requested");
    await expect.poll(() => cmdIndex("plugin:window|destroy")).toBeGreaterThan(-1);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot("Foreign.md")).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("Quit saves the edit, then exits", async () => {
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await emit(QUIT_EVENT);
    await expect.poll(() => cmdIndex("exit_app")).toBeGreaterThan(-1);
    expect(cmdIndex("write_page")).toBeLessThan(cmdIndex("exit_app"));
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("the window stays open when the edit can't be saved", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await emit("tauri://close-requested");
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain(
      "changed outside Relievo",
    );
    expect(cmdIndex("plugin:window|destroy")).toBe(-1);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");

    await userEvent.click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Keep mine")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Saved");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.read(".trash/test-stamp outside version/Native.md")).toBe("Changed in another app.\n");
    expect(host.querySelector(".page")?.textContent).toContain(
      "The other version is in the Trash.",
    );
  });
});

describe("the system's quit request (the Dock's Quit, logout, shutdown; BB-13)", () => {
  const quitBySystem = () => emit(QUIT_EVENT, { system: true });
  const edited = nativeMd.replace("and `code`.", "and `code`.!");

  test("saves the edit, then lets the app quit, leaving no recovery copy", async () => {
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    // However long the copy's removal takes, it is done before the app goes.
    ws.delayRecoveryRemovals(300);
    await quitBySystem();
    await expect.poll(() => cmdIndex("exit_app")).toBeGreaterThan(-1);
    expect(cmdIndex("write_page")).toBeLessThan(cmdIndex("exit_app"));
    expect(await ws.read("Native.md")).toBe(edited);
    // Gone before the app was let go.
    expect(await ws.recoveries()).toEqual([]);
    // The system's request keeps its time limit: the page doesn't lift it.
    expect(cmdIndex("cancel_quit")).toBe(-1);
    expect(cmdIndex("refuse_quit")).toBe(-1);
  });

  test("an edit that can't be saved is kept as a recovery copy, and the app quits", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await quitBySystem();
    await expect.poll(() => cmdIndex("exit_app")).toBeGreaterThan(-1);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(cmdIndex("refuse_quit")).toBe(-1);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("when the edit can be neither saved nor kept as a copy, the app stays, and the page says why", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    ws.failRecoveryWrites(1000);
    await typeAtEndOf("Plain paragraph", "!");
    await quitBySystem();
    await expect.poll(() => cmdIndex("refuse_quit")).toBeGreaterThan(-1);
    expect(cmdIndex("exit_app")).toBe(-1);
    await expect.poll(() => host.querySelector(".page")?.textContent ?? "").toContain(
      "Relievo didn't quit: your edits couldn't be saved or kept as a recovery copy, so they are still here.",
    );
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("code.!");
  });

  test("the app's own Quit with an edit that can't be saved still stays open", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await emit(QUIT_EVENT, { system: false });
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain("changed outside");
    await expect.poll(() => cmdIndex("cancel_quit")).toBeGreaterThan(-1);
    await new Promise((r) => setTimeout(r, 300));
    expect(cmdIndex("exit_app")).toBe(-1);
    expect(cmdIndex("refuse_quit")).toBe(-1);
  });
});

describe("an edit typed right before the app dies (BB-13)", () => {
  const recoveryButton = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".recovery button")).find((b) => b.textContent === label);

  test("is offered at the next start", async () => {
    // The autosave is still under way when the app dies (the test can't stop
    // the old window's page, so its write is held until after the restart).
    ws.delayWrites(1500);
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    // Its copy is on disk within moments, before any save.
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([
      nativeMd.replace("and `code`.", "and `code`.!"),
    ]);
    expect(ws.writes()).toEqual([]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    // Killed (a crash, a power loss), and started again.
    await reopen();
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    expect(recoveryButton("Restore")).toBeTruthy();
    // (The old window's save lands now; nothing of it is left behind.)
    await expect.poll(() => ws.read("Native.md"), { timeout: 4000 }).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
  });

  test("a copy whose page holds its text already (saved before the app ended) isn't offered", async () => {
    await restartWith(FILES, async (next) => {
      const copy = { id: "saved-1", path: "Native.md", text: nativeMd, baseHash: "h", savedAtMs: 1 };
      await commands.writeText(`${next.recoveryDir}/saved-1.json`, JSON.stringify(copy, null, 2));
    });
    await expect.poll(() => rowTitles()).toContain("Native");
    await expect.poll(() => cmdIndex("list_recoveries")).toBeGreaterThan(-1);
    await new Promise((r) => setTimeout(r, 300));
    expect(host.querySelector(".recovery")).toBeNull();
  });
});

describe("Use the other version", () => {
  test("edits that can't be moved to .trash/ stay on the page, and the page says so", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain("changed outside");
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);

    ws.failTrashRecoveries(1);
    await userEvent.click(
      Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Use the other version")!,
    );
    await expect.poll(() => host.querySelector(".page")?.textContent ?? "").toContain(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    expect(host.querySelector(".banner.warning")?.textContent).toContain("changed outside");
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("code.!");
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
  });

  test("then the page can be closed keeping the edits as a recovery copy, offered right away", async () => {
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
    const keepAsCopy = "Close and keep my edits as a recovery copy";
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain("changed outside");
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    expect(button(keepAsCopy)).toBeUndefined();

    ws.failTrashRecoveries(1);
    await userEvent.click(button("Use the other version")!);
    await expect.poll(() => button(keepAsCopy)).toBeTruthy();
    await userEvent.click(button(keepAsCopy)!);

    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    expect(host.querySelector(".page-title")).toBeNull();
    expect(host.querySelector(".empty-state")?.textContent).toBe("Choose a page on the left.");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
    // Other pages open again.
    await openRow("Foreign", "Текст з");

    // The copy is handled like one left by an earlier run.
    await userEvent.click(Array.from(host.querySelectorAll(".recovery button")).find((b) => b.textContent === "Move to Trash")!);
    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.recoveries()).toEqual([]);

    // And the window closes.
    await emit("tauri://close-requested");
    await expect.poll(() => cmdIndex("plugin:window|destroy")).toBeGreaterThan(-1);
  });

  test("Change folder… picking the same folder again still offers that copy and lists the pages", async () => {
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    // The copy can be on disk before the banner is drawn.
    await expect.poll(() => button("Use the other version")).toBeTruthy();
    ws.failTrashRecoveries(1);
    await userEvent.click(button("Use the other version")!);
    await expect.poll(() => button("Close and keep my edits as a recovery copy")).toBeTruthy();
    await userEvent.click(button("Close and keep my edits as a recovery copy")!);
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");

    const from = ws.calls.length;
    await userEvent.click(button("Change folder…")!);
    // The pick clears both lists; the folder is listed again even though it didn't change.
    const listedAgain = () => {
      const cmds = ws.calls.slice(from).map((c) => c.cmd);
      const picked = cmds.indexOf("choose_workspace");
      return picked >= 0 && cmds.indexOf("list_tree", picked) > picked && cmds.indexOf("list_recoveries", picked) > picked;
    };
    await expect.poll(listedAgain).toBe(true);
    await act(async () => {});
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    await expect.poll(() => rowTitles()).toEqual(["Archive", "Foreign", "Native", "Projects"]);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
  });
});

describe("Discard my edits after a write failed", () => {
  test("edits .trash/ can't take can be closed keeping them as a recovery copy, which is offered", async () => {
    const button = (label: string) =>
      Array.from(host.querySelectorAll(".banner.error button")).find((b) => b.textContent === label);
    await openRow("Native", "Plain paragraph");
    ws.failWrites(1000);
    await typeAtEndOf("Plain paragraph", "!");
    await expect.poll(() => host.querySelector(".banner.error")?.textContent ?? "", { timeout: 2000 }).toContain(
      "No space left on device",
    );
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);

    ws.failTrashRecoveries(1);
    await userEvent.click(button("Discard my edits")!);
    await expect.poll(() => host.querySelector(".page")?.textContent ?? "").toContain(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    await expect.poll(() => button("Close and keep my edits as a recovery copy")).toBeTruthy();
    await userEvent.click(button("Close and keep my edits as a recovery copy")!);

    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    expect(host.querySelector(".recovery p")?.textContent).toBe(
      "These edits couldn't be saved and are kept as recovery copies:",
    );
    expect(host.querySelector(".page-title")).toBeNull();
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
  });
});

describe("edits that couldn't be saved survive the app dying", () => {
  async function conflictThenDie() {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain("changed outside");
    await typeAtEndOf("Plain paragraph", "?");
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([
      nativeMd.replace("and `code`.", "and `code`.!?"),
    ]);
    // Kept in the app's own data folder, not in the workspace.
    expect(await ws.tree()).toEqual(treeWith());

    // Dock Quit or shutdown: the process ends with nothing saved.
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    expect(ws.writes()).toHaveLength(1); // just the refused save
  }

  const button = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".recovery button")).find((b) => b.textContent === label)!;

  test("Restore puts them into the page and keeps the other version in .trash/", async () => {
    await conflictThenDie();
    await userEvent.click(button("Restore"));

    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!?"));
    expect(await ws.read(".trash/test-stamp outside version/Native.md")).toBe("Changed in another app.\n");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp outside version/Native.md`));
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Native");
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("`code`.!?".replace(/`/g, ""));
  });

  test("Move to .trash keeps them as a file and leaves the page alone", async () => {
    await conflictThenDie();
    await userEvent.click(button("Move to Trash"));

    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(
      nativeMd.replace("and `code`.", "and `code`.!?"),
    );
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });
});

describe("a copy an older version left in .notebook-recovery/", () => {
  const sha256 = async (text: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const oldText = nativeMd.replace("and `code`.", "and `code`. Typed before FORMAT v0.2.");

  beforeEach(async () => {
    // Before FORMAT v0.2, copies were kept in the workspace itself.
    await act(async () => root.unmount());
    await ws.dispose();
    const copy = { id: "old-session", path: "Native.md", text: oldText, baseHash: await sha256(nativeMd), savedAtMs: 1 };
    ws = await createTestWorkspace({ ...FILES, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) });
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
  });

  const button = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".recovery button")).find((b) => b.textContent === label)!;

  test("is offered, and Restore puts it into the page; the emptied folder stays", async () => {
    await userEvent.click(button("Restore"));

    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read("Native.md")).toBe(oldText);
    expect(await ws.tree()).toEqual(treeWith(`${RECOVERY_DIR}/`));
    expect(await ws.recoveries()).toEqual([]);
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("Typed before FORMAT v0.2.");
  });

  test("Move to .trash takes it out of .notebook-recovery/", async () => {
    await userEvent.click(button("Move to Trash"));

    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(oldText);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(await ws.tree()).toEqual(treeWith(`${RECOVERY_DIR}/`, `${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
    expect(await ws.recoveries()).toEqual([]);
  });
});

// FORMAT "Version": .notebook-app/format.json is written only with the person's
// OK, asked once per workspace; a workspace with a newer format opens
// read-only.

const prompt = () => host.querySelector<HTMLElement>(".format-prompt");
const readOnlyBanner = () => host.querySelector<HTMLElement>(".read-only");
const promptButton = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>(".format-prompt button")).find((b) => b.textContent === label)!;
const QUESTION =
  "Keep earlier versions of your pages in this folder? They go into a hidden folder, .notebook-app.";

describe("Keep earlier versions of your pages in this folder?", () => {
  // FILES has no .notebook-app/format.json.
  test("is asked the first time; No, don't ask again writes nothing and is remembered across a reopen", async () => {
    await expect.poll(() => prompt()?.querySelector("p")?.textContent).toBe(QUESTION);
    // Nothing else can mark the folder later, so the no says it's for good.
    expect(Array.from(prompt()!.querySelectorAll("button"), (b) => b.textContent)).toEqual([
      "Yes",
      "No, don't ask again",
    ]);
    // Asking writes nothing.
    expect(await ws.tree()).toEqual(treeWith());

    await userEvent.click(promptButton("No, don't ask again"));
    await expect.poll(() => prompt()).toBeNull();
    expect(ws.formatDeclined()).toBe(true);
    expect(await ws.tree()).toEqual(treeWith());

    await reopen();
    await expect.poll(() => rowTitles()).toContain("Native");
    // Settled before the sidebar shows: not asked again.
    expect(prompt()).toBeNull();
    // The pages are edited and saved as usual.
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await openRow("Foreign", "Текст з");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.everything()).toEqual(treeWith());
    expect(cmdIndex("write_format")).toBe(-1);
  });

  test("Yes writes .notebook-app/format.json and nothing else, and it isn't asked again", async () => {
    await expect.poll(() => prompt()).not.toBeNull();
    await userEvent.click(promptButton("Yes"));

    await expect.poll(() => prompt()).toBeNull();
    expect(await ws.read(".notebook-app/format.json")).toBe('{"format": "0.9"}\n');
    expect(await ws.tree()).toEqual(treeWith(".notebook-app/format.json"));
    expect(readOnlyBanner()).toBeNull();
    expect(ws.formatDeclined()).toBe(false);

    await reopen();
    await expect.poll(() => rowTitles()).toContain("Native");
    expect(prompt()).toBeNull();
    await openRow("Native", "Plain paragraph");
    expect(await ws.tree()).toEqual(treeWith(".notebook-app/format.json"));
  });

  test("Yes after another device marked the folder with a newer format: that file stays, and the app goes read-only", async () => {
    // .notebook-app/ is there, without format.json.
    await restartWith({ ...FILES, ".notebook-app/order.json": "[]\n" });
    await expect.poll(() => prompt()).not.toBeNull();
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');

    await userEvent.click(promptButton("Yes"));
    await expect.poll(() => readOnlyBanner()?.textContent ?? "").toContain("(format 0.10)");
    expect(prompt()).toBeNull();
    expect(await ws.read(".notebook-app/format.json")).toBe('{"format": "0.10"}\n');
    // The open page is opened again, read-only.
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(writeCalls().map((c) => c.cmd)).toEqual(["write_format"]);
  });

  test("an Obsidian vault is asked the same way, and Yes adds only .notebook-app/format.json", async () => {
    const vault = {
      "Note.md": "[[Other]] and ![[photo.png]]\n",
      "Other.md": "Other note.\n",
      "attachments/photo.png": "not really a png",
      ".obsidian/app.json": '{"attachmentFolderPath": "attachments"}\n',
      ".obsidian/workspace.json": "{}\n",
    };
    await restartWith(vault);
    await expect.poll(() => prompt()?.querySelector("p")?.textContent).toBe(QUESTION);
    const before = await ws.tree();

    await userEvent.click(promptButton("Yes"));
    await expect.poll(() => prompt()).toBeNull();
    expect(await ws.tree()).toEqual([...before, ".notebook-app/format.json"].sort());
    for (const [rel, text] of Object.entries(vault)) expect(await ws.read(rel)).toBe(text);
  });

  test("a format file the app can't read isn't asked about or replaced, and the pages are edited as usual", async () => {
    await restartWith({ ...FILES, ".notebook-app/format.json": "not json\n" });
    await expect.poll(() => rowTitles()).toContain("Native");
    expect(prompt()).toBeNull();
    expect(readOnlyBanner()).toBeNull();

    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await openRow("Foreign", "Текст з");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.read(".notebook-app/format.json")).toBe("not json\n");
  });
});

describe("a workspace with a newer format", () => {
  // As a decimal number 0.10 would be older than 0.8.
  const NEWER = { ...FILES, ".notebook-app/format.json": '{"format": "0.10"}\n' };

  test("opens read-only: the banner says so, typing and pasting do nothing, and nothing is written", async () => {
    await restartWith(NEWER);
    await expect.poll(() => rowTitles()).toContain("Native");
    expect(readOnlyBanner()?.textContent).toBe(
      "This notebook was made with a newer Relievo (format 0.10). It's open read-only so nothing in it gets changed.",
    );
    expect(prompt()).toBeNull();
    const before = await ws.tree();
    const native = await ws.snapshot("Native.md");

    await userEvent.click(row("Native").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("Plain paragraph");

    // (No Backspace: with nothing editable focused, WebKit takes it for Back.)
    await typeAtEndOf("Plain paragraph", "!typed{Enter}more");
    await pasteImageAtEndOf("Plain paragraph", "photo.png");
    // Longer than an autosave waits.
    await new Promise((r) => setTimeout(r, 800));
    expect(host.querySelector(".ProseMirror")?.textContent).not.toContain("typed");
    expect(host.querySelector(".ProseMirror img")).toBeNull();

    // Switching pages and closing the window save nothing either.
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Foreign");
    await emit("tauri://close-requested");
    await expect.poll(() => cmdIndex("plugin:window|destroy")).toBeGreaterThan(-1);

    expect(writeCalls()).toEqual([]);
    expect(await ws.tree()).toEqual(before);
    expect(await ws.snapshot("Native.md")).toEqual(native);
  });

  test("a recovery copy an earlier run left is listed, but neither restored nor moved to .trash/", async () => {
    const copy = { id: "old-session", path: "Native.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
    await restartWith({ ...NEWER, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) });
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");

    expect(host.querySelectorAll(".recovery button")).toHaveLength(0);
    expect(host.querySelector(".recovery .banner-note")?.textContent).toBe(
      "This notebook is open read-only, so they can't be restored or moved to the Trash now; they stay as they are.",
    );
    expect(readOnlyBanner()).not.toBeNull();
    expect(writeCalls()).toEqual([]);
  });

  test("at launch its recovery copies never offer Restore, not even while its format is still being read", async () => {
    const copy = { id: "old-session", path: "Native.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
    // Every change to the DOM from the first render on: the copies must not
    // be listed with their buttons before the format is known.
    let offered = false;
    const observer = new MutationObserver(() => {
      if (host.querySelector(".recovery button")) offered = true;
    });
    observer.observe(host, { subtree: true, childList: true });
    try {
      await restartWith({ ...NEWER, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) }, (bridge) =>
        bridge.delayFormatReads(300),
      );
      await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
      await expect.poll(() => rowTitles()).toContain("Native");
    } finally {
      observer.disconnect();
    }
    expect(offered).toBe(false);
    expect(readOnlyBanner()).not.toBeNull();
    expect(writeCalls()).toEqual([]);
  });

  test("shows display titles in the sidebar, the page header and the window, as any workspace does", async () => {
    await restartWith({
      ".notebook-app/format.json": '{"format": "0.10"}\n',
      "Q1 - Plan.md": '---\ntitle: "Q1: Plan"\n---\nThe plan.\n',
      "Q1 - Plan/Child.md": "A subpage.\n",
    });
    await expect.poll(() => rowTitles()).toEqual(["Q1: Plan"]);
    expect(readOnlyBanner()).not.toBeNull();
    expect(row("Q1: Plan").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Expand");

    await userEvent.click(row("Q1: Plan").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".page-title")?.textContent).toBe("Q1: Plan");
    await expect.poll(windowTitle).toBe("Q1: Plan");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(writeCalls()).toEqual([]);
  });
});

describe("a recovery copy whose page isn't there any more", () => {
  const copy = { id: "gone-session", path: "Gone.md", text: "kept edits\n", baseHash: "h", savedAtMs: 1 };
  const dialog = () => host.querySelector('[role="dialog"]');
  const dialogButton = (label: string) => Array.from(dialog()?.querySelectorAll("button") ?? []).find((b) => b.textContent === label);
  const recoveryButton = (label: string) =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(".recovery button")).find((b) => b.textContent === label)!;

  test("Restore asks before making the page again at its old path (it was renamed, moved or deleted since)", async () => {
    await restartWith({ ...FILES, [`${RECOVERY_DIR}/gone-session.json`]: JSON.stringify(copy, null, 2) });
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Gone");
    const before = await ws.tree();
    await userEvent.click(recoveryButton("Restore"));
    await expect.poll(() => dialog()?.querySelector(".dialog-title")?.textContent).toBe("“Gone” isn't there any more");
    expect(await ws.tree()).toEqual(before);
    await userEvent.click(dialogButton("Cancel")!);
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(host.querySelector(".recovery")?.textContent ?? "").toContain("Gone");

    await userEvent.click(recoveryButton("Restore"));
    await expect.poll(() => dialogButton("Restore at the old place")).toBeTruthy();
    await userEvent.click(dialogButton("Restore at the old place")!);
    await expect.poll(() => host.querySelector(".recovery")).toBeNull();
    expect(await ws.read("Gone.md")).toBe("kept edits\n");
  });
});

describe("a rename or move a crash stopped half way", () => {
  // Night run 2026-11-24 (gap check item 2): Rust finishes it from its
  // journal when the folder opens; the sidebar says so, naming pages it left.
  test("finished at open: the sidebar says so and names a page changed since", async () => {
    await restartWith(FILES, (bridge) => bridge.setJournalNote({ moved: 1, written: 2, skipped: ["Home.md"], stoppedAt: null, unreadable: null }));
    await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "", { timeout: 4000 }).toContain("was finished, so its links work");
    expect(host.querySelector(".ops-note")!.textContent).toContain("“Home.md”");
  });

  // Or another copy of the app is at it: nothing of it is this one's to finish or
  // to leave, and the notebook is read as ever (pageops::turn).
  test("one that another copy of the app is making right now is left to it", async () => {
    await restartWith(FILES, (bridge) => {
      const note = { moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: null, inUse: true, onlyLooked: true, kept: true };
      bridge.setJournalNote(note);
      bridge.keepJournal([null], undefined, note);
    });
    await expect.poll(() => host.querySelector(".journal-kept p")?.textContent ?? "", { timeout: 4000 }).toBe(
      "Another copy of Relievo is changing pages in this notebook right now. You can read everything here; renames, moves, reorders and restores wait until it is done.",
    );
    const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".journal-kept button"));
    expect(buttons().map((b) => b.textContent)).toEqual(["Try again"]);
    await userEvent.click(buttons()[0]);
    await expect.poll(() => host.querySelector(".journal-kept")).toBeNull();
  });

  // Then its record is kept and page operations wait: the banner says so and
  // offers Try again and Leave it unfinished (src/ui/pages.browser.test.tsx).
  test("one that couldn't be finished says so, in a banner", async () => {
    await restartWith(FILES, (bridge) =>
      bridge.setJournalNote({ moved: 0, written: 0, skipped: [], stoppedAt: "Projects/Client A → Projects/Client X: both are there", unreadable: null }),
    );
    await expect.poll(() => host.querySelector(".journal-kept")?.textContent ?? "", { timeout: 4000 }).toContain("couldn't be finished");
    expect(host.querySelector(".journal-kept")!.textContent).toContain("wait until it's finished");
    expect(host.querySelector(".ops-note")).toBeNull();
  });

  // The review of journal-fixes (2026-12-01): Try again moved and rewrote
  // pages in a notebook open read-only.
  test("in a notebook open read-only the banner offers nothing to do", async () => {
    const newer = { ...FILES, ".notebook-app/format.json": '{"format": "0.10"}\n' };
    await restartWith(newer, (bridge) =>
      bridge.setJournalNote({ moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: null, notWritable: { kind: "readOnly", format: "0.10" }, kept: true }),
    );
    await expect.poll(() => host.querySelector(".journal-kept")?.textContent ?? "", { timeout: 4000 }).toContain("newer format (0.10)");
    expect(host.querySelectorAll(".journal-kept button")).toHaveLength(0);
    expect(host.querySelector(".journal-kept .banner-note")?.textContent).toContain("open read-only");
  });

  test("one whose record can't be read says so, in a banner", async () => {
    await restartWith(FILES, (bridge) =>
      bridge.setJournalNote({ moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: "expected value at line 1 column 3" }),
    );
    await expect.poll(() => host.querySelector(".journal-kept")?.textContent ?? "", { timeout: 4000 }).toContain("its record can't be read");
    expect(host.querySelector(".journal-kept")!.textContent).toContain("Nothing was changed");
  });
});

describe("Change folder…", () => {
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const copy = { id: "old-session", path: "Native.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
  const withCopy = { ...FILES, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) };

  describe("with nothing picked", () => {
    const title = () => host.querySelector(".page-title")?.textContent ?? null;
    const editorText = () => host.querySelector(".ProseMirror")?.textContent ?? "";
    const backButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
    const forwardButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Forward"]');

    async function openPages() {
      await restartWith({ ...FILES, "A.md": "Page A.\n", "B.md": "Page B.\n" });
      await expect.poll(() => rowTitles()).toContain("B");
      await userEvent.click(row("A").querySelector(".row-title")!);
      await expect.poll(editorText).toContain("Page A");
      await userEvent.click(row("B").querySelector(".row-title")!);
      await expect.poll(editorText).toContain("Page B");
    }

    test("the page that was open opens again, with no new step in Back and Forward", async () => {
      await openPages();
      const rows = rowTitles();
      ws.cancelNextPick();
      await userEvent.click(button("Change folder…")!);
      await expect.poll(() => ws.calls.filter((c) => c.cmd === "choose_workspace").length).toBe(1);
      await expect.poll(title).toBe("B");
      await expect.poll(editorText).toContain("Page B");
      expect(rowTitles()).toEqual(rows);
      expect(host.querySelector(".empty-state")).toBeNull();

      await expect.poll(() => backButton()?.disabled).toBe(false);
      expect(forwardButton()?.disabled).toBe(true);
      await userEvent.click(backButton()!);
      await expect.poll(editorText).toContain("Page A");
      await expect.poll(() => backButton()?.disabled).toBe(true);
      await userEvent.click(forwardButton()!);
      await expect.poll(editorText).toContain("Page B");
      await expect.poll(() => forwardButton()?.disabled).toBe(true);
    });

    test("it goes on being edited and saved", async () => {
      await openPages();
      ws.cancelNextPick();
      await userEvent.click(button("Change folder…")!);
      await expect.poll(title).toBe("B");
      await expect.poll(editorText).toContain("Page B");
      await sleep(200);
      await typeAtEndOf("Page B.", "!");
      await expect.poll(() => ws.read("B.md"), { timeout: 4000 }).toBe("Page B.!\n");
    });

    test("a panel that can't be shown says so, and the page opens again too", async () => {
      await openPages();
      ws.cancelNextPick(true);
      await userEvent.click(button("Change folder…")!);
      await expect.poll(title).toBe("B");
      await expect.poll(editorText).toContain("Page B");
      expect(host.querySelector(".sidebar")?.textContent).toContain("The folder panel can't be shown.");
    });

    test("a page of the folder left earlier doesn't come back", async () => {
      await openPages();
      await ws.pickOther({ "C.md": "Page C.\n" });
      await userEvent.click(button("Change folder…")!);
      await expect.poll(() => rowTitles()).toEqual(["C"]);
      ws.cancelNextPick();
      await userEvent.click(button("Change folder…")!);
      await expect.poll(() => ws.calls.filter((c) => c.cmd === "choose_workspace").length).toBe(2);
      await sleep(200);
      expect(title()).toBeNull();
      expect(host.querySelector(".empty-state")).not.toBeNull();
    });

    test("no page was open: none opens", async () => {
      await restartWith(FILES);
      await expect.poll(() => rowTitles()).toContain("Native");
      ws.cancelNextPick();
      await userEvent.click(button("Change folder…")!);
      await expect.poll(() => ws.calls.filter((c) => c.cmd === "choose_workspace").length).toBe(1);
      await sleep(200);
      expect(title()).toBeNull();
      expect(host.querySelector(".empty-state")).not.toBeNull();
    });
  });

  test("reads the format of the folder it opens, the same one again too", async () => {
    // .notebook-app/ is there, without format.json: the question is asked.
    await restartWith({ ...FILES, ".notebook-app/order.json": "[]\n" });
    await expect.poll(() => prompt()).not.toBeNull();
    // Another device marks the folder with a newer format meanwhile.
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');

    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => readOnlyBanner()?.textContent ?? "").toContain("(format 0.10)");
    expect(prompt()).toBeNull();
    await expect.poll(() => rowTitles()).toContain("Native");
    await userEvent.click(row("Native").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    await typeAtEndOf("Plain paragraph", "!");
    // Longer than an autosave waits.
    await sleep(800);
    expect(writeCalls()).toEqual([]);
  });

  test("leaves nothing of the old folder to click while the new one's format is read", async () => {
    // The old folder shows its question, a recovery copy and its rows.
    await restartWith(withCopy);
    await expect.poll(() => host.querySelector(".recovery button")).not.toBeNull();
    expect(prompt()).not.toBeNull();
    const other = await ws.pickOther({ "B page.md": "In B.\n", ".notebook-app/format.json": '{"format": "0.10"}\n' });
    ws.delayFormatReads(500);
    const formatReads = () => ws.calls.filter((c) => c.cmd === "read_format").length;
    const before = formatReads();

    await userEvent.click(button("Change folder…")!);
    await expect.poll(formatReads).toBe(before + 1);
    await act(async () => {});
    expect(prompt()).toBeNull();
    expect(host.querySelectorAll(".tree-row")).toHaveLength(0);
    expect(host.querySelector(".recovery")).toBeNull();

    // Then the new folder, as its format says.
    await expect.poll(() => rowTitles()).toEqual(["B page"]);
    expect(readOnlyBanner()?.textContent).toContain("(format 0.10)");
    await userEvent.click(row("B page").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(writeCalls()).toEqual([]);
    expect(ws.formatDeclined(other)).toBe(false);
  });

  test("a Yes to the old folder's question that comes back later leaves the new folder's question alone", async () => {
    await expect.poll(() => prompt()).not.toBeNull();
    const other = await ws.pickOther({ "B page.md": "In B.\n" });
    ws.delayFormatWrites(600);
    await userEvent.click(promptButton("Yes"));
    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => rowTitles()).toEqual(["B page"]);
    expect(prompt()).not.toBeNull();

    // The Yes was for the old folder: it gets the file, and the new one is still asked.
    await expect.poll(() => ws.tree()).toEqual(treeWith(".notebook-app/format.json"));
    await sleep(100);
    expect(prompt()).not.toBeNull();
    expect(readOnlyBanner()).toBeNull();
    expect(await commands.workspaceTree(other)).toEqual(["B page.md"]);
    ws.delayFormatWrites(0);
    await userEvent.click(promptButton("Yes"));
    await expect.poll(() => prompt()).toBeNull();
    expect(await commands.workspaceTree(other)).toEqual([".notebook-app/format.json", "B page.md"]);
  });

  test("a No to the old folder's question that comes back later leaves the new folder's question alone", async () => {
    await expect.poll(() => prompt()).not.toBeNull();
    const other = await ws.pickOther({ "B page.md": "In B.\n" });
    ws.delayFormatDeclines(600);
    await userEvent.click(promptButton("No, don't ask again"));
    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => rowTitles()).toEqual(["B page"]);
    expect(prompt()).not.toBeNull();

    // The no was for the old folder, and is remembered for it only.
    await expect.poll(() => ws.formatDeclined()).toBe(true);
    await sleep(100);
    expect(prompt()).not.toBeNull();
    expect(ws.formatDeclined(other)).toBe(false);
    expect(await commands.workspaceTree(other)).toEqual(["B page.md"]);
  });

  test("listings of the old folder that come back later never show in the new one", async () => {
    // The old folder is listed slowly (a large folder, a network disk).
    let other = "";
    await restartWith({ ...withCopy, ".notebook-app/format.json": '{"format": "0.9"}\n' }, async (bridge) => {
      bridge.delayListings(800);
      other = await bridge.pickOther({ "B page.md": "In B.\n", ".notebook-app/format.json": '{"format": "0.9"}\n' });
    });
    await expect.poll(() => ws.calls.filter((c) => ["list_tree", "list_recoveries"].includes(c.cmd))).toHaveLength(2);
    ws.delayListings(0);
    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => rowTitles()).toEqual(["B page"]);

    // The old folder's listings come back now.
    await sleep(900);
    expect(rowTitles()).toEqual(["B page"]);
    expect(host.querySelector(".recovery")).toBeNull();
    expect(await commands.workspaceTree(other)).toEqual([".notebook-app/format.json", "B page.md"]);
  });

  const recoveryButton = (label: string) =>
    Array.from(host.querySelectorAll(".recovery button")).find((b) => b.textContent === label);

  test("a Restore in the old folder that comes back later opens nothing in the new one", async () => {
    await restartWith({ ...withCopy, ".notebook-app/format.json": '{"format": "0.9"}\n' });
    await expect.poll(() => recoveryButton("Restore")).toBeTruthy();
    // The new folder has a page of the same name.
    const other = await ws.pickOther({ "Native.md": "B's own page.\n", ".notebook-app/format.json": '{"format": "0.9"}\n' });
    ws.delayRestores(600);
    await userEvent.click(recoveryButton("Restore")!);
    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => rowTitles()).toEqual(["Native"]);

    // The Restore comes back now: the copy went into the old folder's page.
    await expect.poll(() => ws.read("Native.md")).toBe("old edits\n");
    await sleep(100);
    expect(host.querySelector(".page-title")).toBeNull();
    expect(host.querySelector(".recovery")).toBeNull();
    expect(await commands.readText(`${other}/Native.md`)).toBe("B's own page.\n");
  });

  test("a Move to .trash in the old folder that fails later says nothing in the new one", async () => {
    await restartWith({ ...withCopy, ".notebook-app/format.json": '{"format": "0.9"}\n' });
    await expect.poll(() => recoveryButton("Move to Trash")).toBeTruthy();
    await ws.pickOther({ "B page.md": "In B.\n", ".notebook-app/format.json": '{"format": "0.9"}\n' });
    ws.delayTrashRecoveries(600);
    ws.failTrashRecoveries(1);
    await userEvent.click(recoveryButton("Move to Trash")!);
    await userEvent.click(button("Change folder…")!);
    await expect.poll(() => rowTitles()).toEqual(["B page"]);

    // Its failure comes back now.
    await sleep(700);
    expect(host.querySelector(".recovery")).toBeNull();
  });
});

describe("another device marks the folder with a newer format while a page is open", () => {
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);

  test("the refused save keeps the edits, offers to close keeping them, and the folder turns read-only", async () => {
    await restartWith({ ...FILES, ".notebook-app/format.json": '{"format": "0.9"}\n' });
    await expect.poll(() => rowTitles()).toContain("Native");
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');
    await typeAtEndOf("Plain paragraph", "!");

    await expect.poll(() => host.querySelector(".banner.error")?.textContent ?? "").toContain(
      "Another device marked this notebook with a newer format (0.10), so this page can't be saved here.",
    );
    await expect.poll(() => readOnlyBanner()?.textContent ?? "").toContain("(format 0.10)");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("code.!");
    await expect.poll(() => button("Close and keep my edits as a recovery copy")).toBeTruthy();
    expect(host.querySelector(".banner.error")?.textContent).toContain("Your edits are kept in a recovery copy.");
    // Neither would work now.
    expect(button("Try again")).toBeUndefined();
    expect(button("Discard my edits")).toBeUndefined();

    await userEvent.click(button("Close and keep my edits as a recovery copy")!);
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    // Read-only now: the copy is listed without Restore or Move to .trash.
    expect(host.querySelectorAll(".recovery button")).toHaveLength(0);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
    // And other pages open read-only.
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(ws.writes()).toHaveLength(1);
  });

  test("when the recovery copy can't be saved either, closing keeping it stays offered and works once the copy can be saved", async () => {
    await restartWith({ ...FILES, ".notebook-app/format.json": '{"format": "0.9"}\n' });
    await expect.poll(() => rowTitles()).toContain("Native");
    await openRow("Native", "Plain paragraph");
    ws.failRecoveryWrites(1000);
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');
    await typeAtEndOf("Plain paragraph", "!");

    await expect.poll(() => host.querySelector(".banner.error")?.textContent ?? "").toContain(
      "Their recovery copy couldn't be saved, so your edits stay on this page for now.",
    );
    // The only way off the page stays on offer: closing tries the copy again.
    const close = () => button("Close and keep my edits as a recovery copy");
    expect(close()).toBeTruthy();
    await userEvent.click(close()!);
    await expect.poll(() => host.querySelector(".banner-note")?.textContent ?? "").toContain(
      "Your edits couldn't be kept as a recovery copy, so they are still here",
    );
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("code.!");

    // The app's data folder can take the copy again.
    ws.failRecoveryWrites(0);
    await userEvent.click(close()!);
    await expect.poll(() => host.querySelector(".recovery")?.textContent ?? "").toContain("Native");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(await ws.read("Native.md")).toBe(nativeMd);
  });
});

// A version file that is there but can't be read may name a newer format:
// an iCloud Drive file that isn't downloaded while offline, or a disk or
// network error. No permission stands in for them here.
describe("a workspace whose version file can't be read", () => {
  const CANT_READ =
    "This notebook's version file (.notebook-app/format.json) can't be read, so it's open read-only for now. Choose the folder again (Change folder…) once the file can be read.";

  test("opens read-only for now: the banner says why, typing does nothing, and nothing is written", async () => {
    await restartWith({ ...FILES, ".notebook-app/format.json": '{"format": "0.10"}\n' }, (bridge) =>
      bridge.setMode(".notebook-app/format.json", 0o000),
    );
    await expect.poll(() => rowTitles()).toContain("Native");
    expect(readOnlyBanner()?.textContent).toBe(CANT_READ);
    expect(prompt()).toBeNull();
    const before = await ws.tree();

    await userEvent.click(row("Native").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Read-only");
    expect(host.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    await typeAtEndOf("Plain paragraph", "!typed");
    // Longer than an autosave waits.
    await new Promise((r) => setTimeout(r, 800));
    expect(host.querySelector(".ProseMirror")?.textContent).not.toContain("typed");
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Foreign");

    expect(writeCalls()).toEqual([]);
    expect(await ws.tree()).toEqual(before);
  });

  test("once it can be read, choosing the folder again opens it as the file says", async () => {
    await restartWith({ ...FILES, ".notebook-app/format.json": '{"format": "0.9"}\n' }, (bridge) =>
      bridge.setMode(".notebook-app/format.json", 0o000),
    );
    await expect.poll(() => readOnlyBanner()?.textContent).toBe(CANT_READ);

    await ws.setMode(".notebook-app/format.json", 0o644);
    await userEvent.click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Change folder…")!);
    await expect.poll(() => readOnlyBanner()).toBeNull();
    await expect.poll(() => rowTitles()).toContain("Native");
    expect(prompt()).toBeNull();
    await openRow("Native", "Plain paragraph");
    await typeAtEndOf("Plain paragraph", "!");
    await openRow("Foreign", "Текст з");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });
});

// Gate review, 2026-12-22 (gate1-window.md, findings 1, 6, 8 and 11).
describe("a page that can't be saved says so where the person is looking", () => {
  const LONG = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}.`).join("\n\n") + "\n";
  const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
  const inView = (el: Element) => {
    const [box, view] = [el.getBoundingClientRect(), pane().getBoundingClientRect()];
    return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
  };
  /** What the bars and the status say now, those in view only. */
  const said = () =>
    Array.from(host.querySelectorAll('[role="alert"], [role="status"]'))
      .filter(inView)
      .map((el) => el.textContent ?? "")
      .join(" ");

  /** Typing at the end of a page 200 lines long that changed outside meanwhile. */
  async function conflictFarDown() {
    await restartWith({ "Long.md": LONG, "Other.md": "Other.\n" });
    await openRow("Long", "Line 1.");
    await ws.writeOutside("Long.md", "Changed in another app.\n");
    await typeAtEndOf("Line 200.", "!");
    expect(pane().scrollTop).toBeGreaterThan(1000);
    await expect.poll(() => host.querySelector(".banner.warning")?.textContent ?? "").toContain("changed outside");
  }

  test("far down a long page, when it was changed outside", async () => {
    await conflictFarDown();
    await expect.poll(said).toMatch(/changed outside|not saved/i);
  });

  test.each<[string, () => Promise<void>]>([
    ["another page is clicked", () => userEvent.click(row("Other").querySelector(".row-title")!)],
    ["Quit is chosen", () => emit(QUIT_EVENT)],
    ["the window is closed", () => emit("tauri://close-requested")],
  ])("far down a long page, when %s and it stays", async (_, leave) => {
    await conflictFarDown();
    await leave();
    await new Promise((r) => setTimeout(r, 400));
    expect(host.querySelector(".page-title")?.textContent).toBe("Long");
    expect(cmdIndex("exit_app")).toBe(-1);
    expect(cmdIndex("plugin:window|destroy")).toBe(-1);
    await expect.poll(said).toMatch(/changed outside|not saved/i);
  });

  // Not about saving, but the same place: the one-off notes under the title.
  test("far down a long page, a clicked link that opens nothing says why in view", async () => {
    await restartWith({ "Long.md": `${LONG}\n[gone](./Gone.md) is a link.\n` });
    await openRow("Long", "Line 1.");
    const link = Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror a")).find((el) => el.textContent === "gone")!;
    await userEvent.click(link);
    const note = () => Array.from(host.querySelectorAll(".banner-note")).find((el) => el.textContent?.includes("There is no page"));
    await expect.poll(note).toBeTruthy();
    expect(pane().scrollTop).toBeGreaterThan(1000);
    expect(inView(note()!)).toBe(true);
  });

  const line = (n: number) => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror p")).find((p) => p.textContent?.startsWith(`Line ${n}.`))!;
  const bar = () => host.querySelector<HTMLElement>(".page-messages .banner");
  /** Types at the end of line 100, `down` pixels below the pane's top, on a page changed outside. */
  async function conflictAtLine100(down: number, anchoring: "auto" | "none") {
    await restartWith({ "Long.md": LONG, "Other.md": "Other.\n" });
    await openRow("Long", "Line 1.");
    pane().style.setProperty("overflow-anchor", anchoring);
    await ws.writeOutside("Long.md", "Changed in another app.\n");
    pane().scrollTop += line(100).getBoundingClientRect().top - pane().getBoundingClientRect().top - down;
    await typeAtEndOf("Line 100.", "!");
    const top = line(100).getBoundingClientRect().top;
    expect(bar()).toBeNull();
    await expect.poll(bar).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    return top;
  }

  // Both kinds of WebKit: one that keeps the text in place itself when something
  // above it grows, and one that doesn't.
  test.each(["auto", "none"] as const)("the line being written stays where it is when the bar comes and goes (overflow-anchor: %s)", async (anchoring) => {
    const top = await conflictAtLine100(400, anchoring);
    expect(bar()!.getBoundingClientRect().height).toBeGreaterThan(50);
    expect(Math.abs(line(100).getBoundingClientRect().top - top)).toBeLessThan(1);
    // (Not userEvent: Playwright scrolls a sticky button's page before it clicks.)
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Keep mine")!.click();
    await expect.poll(bar).toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    // (One line about the other version takes the bar's place.)
    expect(Math.abs(line(100).getBoundingClientRect().top - top)).toBeLessThan(1);
  });

  test.each(["auto", "none"] as const)("the bar doesn't come over the line being written (overflow-anchor: %s)", async (anchoring) => {
    await conflictAtLine100(20, anchoring);
    expect(line(100).getBoundingClientRect().top).toBeGreaterThanOrEqual(bar()!.getBoundingClientRect().bottom);
  });

  test.each<[string, () => Promise<void>, string]>([
    ["another page is clicked", () => userEvent.click(row("Other").querySelector(".row-title")!), "before opening another page."],
    ["Quit is chosen", () => emit(QUIT_EVENT), "before closing Relievo."],
    ["the window is closed", () => emit("tauri://close-requested"), "before closing Relievo."],
  ])("when %s, the bar says that is what waits", async (_, leave, words) => {
    await conflictFarDown();
    expect(bar()!.textContent).not.toContain("before");
    await leave();
    await expect.poll(() => bar()!.textContent).toContain(`Choose what to keep ${words}`);
  });

  test("the bar says what was refused last", async () => {
    await conflictFarDown();
    await emit(QUIT_EVENT);
    await expect.poll(() => bar()!.textContent).toContain("before closing Relievo.");
    await userEvent.click(row("Other").querySelector(".row-title")!);
    await expect.poll(() => bar()!.textContent).toContain("before opening another page.");
    await emit(QUIT_EVENT);
    await expect.poll(() => bar()!.textContent).toContain("before closing Relievo.");
  });

  const caretTop = () => {
    const { anchorNode } = document.getSelection()!;
    return (anchorNode instanceof Element ? anchorNode : anchorNode!.parentElement!).getBoundingClientRect().top;
  };

  test("the caret moved up by the keyboard doesn't go behind the bar", async () => {
    await conflictAtLine100(300, "auto");
    for (let i = 0; i < 25; i++) await userEvent.keyboard("{ArrowUp}");
    expect(caretTop()).toBeLessThan(line(90).getBoundingClientRect().top);
    expect(caretTop()).toBeGreaterThanOrEqual(bar()!.getBoundingClientRect().bottom);
  });

  test("a key that writes brings a caret scrolled behind the bar back into view", async () => {
    await conflictAtLine100(300, "auto");
    pane().scrollTop += 280;
    await new Promise((r) => setTimeout(r, 100));
    expect(caretTop()).toBeLessThan(bar()!.getBoundingClientRect().bottom - 60);
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 100));
    expect(caretTop()).toBeGreaterThanOrEqual(bar()!.getBoundingClientRect().bottom);
  });

  test("a page operation refused for an unfinished rename: what waits is in view", async () => {
    await restartWith({ "Long.md": LONG, "Other.md": "Other.\n" });
    await openRow("Long", "Line 1.");
    ws.keepJournal([]);
    pane().scrollTop = 3000;
    await userEvent.click(row("Other").querySelector(".row-menu")!);
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((b) => b.textContent === "Rename…")!);
    await expect.poll(() => host.querySelector(".dialog-input")).toBeTruthy();
    await userEvent.fill(host.querySelector(".dialog-input")!, "Renamed");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.querySelector(".dialog-error")?.textContent ?? "").toContain("Try again there");
    await expect.poll(() => host.querySelector(".journal-kept")).toBeTruthy();
    expect(pane().scrollTop).toBeGreaterThan(1000);
    expect(inView(host.querySelector(".journal-kept")!)).toBe(true);
  });

  test("a page switch refused for a failed write isn't said any more once a retry has saved it", async () => {
    await restartWith({ "A.md": "Alpha.\n", "B.md": "Beta.\n" });
    await openRow("A", "Alpha.");
    // The first save, and the one the click on B asks for.
    ws.failWrites(2);
    await typeAtEndOf("Alpha.", "!");
    await expect.poll(bar).toBeTruthy();
    await userEvent.click(row("B").querySelector(".row-title")!);
    await expect.poll(() => bar()!.textContent).toContain("before opening another page.");
    // Saved by itself, a few seconds later. The next trouble starts afresh.
    await expect.poll(() => host.querySelector(".save-status")?.textContent, { timeout: 8000 }).toBe("Saved");
    ws.failWrites(1);
    await typeAtEndOf("Alpha.", "?");
    await expect.poll(bar).toBeTruthy();
    expect(bar()!.textContent).not.toContain("before");
    await userEvent.click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!);
    await expect.poll(() => ws.read("A.md")).toBe("Alpha.!?\n");
  }, 20000);

  test("a note in view can be sent away, and a heading a link leads to isn't under it", async () => {
    await restartWith({ "Long.md": `${LONG}\n[gone](./Gone.md) and [goals](#Goals).\n\n## Goals\n\n${LONG}` });
    await openRow("Long", "Line 1.");
    const link = (text: string) => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror a")).find((el) => el.textContent === text)!;
    const note = () => host.querySelector<HTMLElement>(".page-note");
    await userEvent.click(link("gone"));
    await expect.poll(note).toBeTruthy();
    const before = pane().scrollTop;
    await userEvent.click(link("goals"));
    await expect.poll(() => pane().scrollTop).not.toBe(before);
    const heading = host.querySelector(".ProseMirror h2")!.getBoundingClientRect();
    expect(heading.top).toBeGreaterThanOrEqual(note()!.getBoundingClientRect().bottom);
    expect(heading.bottom).toBeLessThan(pane().getBoundingClientRect().bottom);
    await userEvent.click(host.querySelector('[aria-label="Dismiss"]')!);
    await expect.poll(note).toBeNull();
  });

  test("the sidebar's own trouble is in view however far its rows are scrolled", async () => {
    await restartWith(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${i + 1}.md`, "x\n"])));
    await expect.poll(() => rowTitles().length).toBe(60);
    const tree = host.querySelector(".tree")!;
    tree.scrollTop = 1000;
    ws.cancelNextPick(true);
    await userEvent.click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Change folder…")!);
    const error = () => host.querySelector(".sidebar .error");
    await expect.poll(error).toBeTruthy();
    const box = error()!.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + 10, box.top + box.height / 2)).toBe(error());
  });

  test("a write fails and another page is clicked: the bar says why that page doesn't open", async () => {
    await openRow("Native", "Plain paragraph");
    ws.failWrites(100);
    await typeAtEndOf("Plain paragraph", "!");
    const bar = () => host.querySelector(".banner.error")?.textContent ?? "";
    await expect.poll(bar).toContain("No space left on device");
    const before = bar();
    await userEvent.click(row("Foreign").querySelector(".row-title")!);
    await new Promise((r) => setTimeout(r, 400));
    const [title, after] = [host.querySelector(".page-title")?.textContent, bar()];
    // Saved before anything is judged: a retry left behind would write into the
    // next test's workspace.
    ws.failWrites(0);
    await userEvent.click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Try again")!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Saved");
    expect(title).toBe("Native");
    expect(after).not.toBe(before);
  });
});

// Gate review, 2026-12-22 (gate1-window.md, finding 10).
test.each<[string, () => Promise<void>]>([
  ["its row", () => userEvent.click(row("Native").querySelector(".row-title")!)],
  ["Try again", () => userEvent.click(Array.from(host.querySelectorAll(".banner.error button")).find((b) => b.textContent === "Try again")!)],
])("a page that couldn't be read is read again by a click on %s", async (_, again) => {
  await ws.setMode("Native.md", 0o000);
  await userEvent.click(row("Native").querySelector(".row-title")!);
  await expect.poll(() => host.querySelector(".banner.error")).toBeTruthy();
  expect(host.querySelector(".banner.error")!.textContent).not.toContain("Discard");
  await ws.setMode("Native.md", 0o644);
  await again();
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("Plain paragraph");
  expect(host.querySelector(".banner.error")).toBeNull();
  // The same page: no step was added for Back.
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.disabled).toBe(true);
});

// Gate review, 2026-12-22 (gate1-window.md, finding 4). The scroller is the pane
// around the element the pages are put in, which the editor's own tests don't have.
test("a page opened from a page scrolled far down starts at its top", async () => {
  const long = (name: string) => Array.from({ length: 200 }, (_, i) => `${name} line ${i + 1}.`).join("\n\n") + "\n";
  const pages = { "A.md": long("A"), "B.md": long("B") };
  await restartWith(pages, (bridge) => bridge.readFromMemory(pages));
  await openRow("A", "A line 1.");
  const pane = host.querySelector<HTMLElement>(".editor-pane")!;
  pane.scrollTop = 3000;
  expect(pane.scrollTop).toBe(3000);
  await openRow("B", "B line 1.");
  expect(pane.scrollTop).toBe(0);
});

test("a page open before the sidebar has listed it shows in it once it is listed", async () => {
  const copy = { id: "old-session", path: "Projects/Gone.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
  await restartWith({ ...FILES, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) });
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  await expect.poll(() => button("Restore")).toBeTruthy();
  await userEvent.click(button("Restore")!);
  await expect.poll(() => button("Restore at the old place")).toBeTruthy();
  ws.delayListings(800);
  await userEvent.click(button("Restore at the old place")!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Gone");
  expect(rowTitles()).not.toContain("Gone");
  await expect.poll(rowTitles, { timeout: 3000 }).toContain("Gone");
});

test("a page of another folder starts at its top, though the last folder had one at that path", async () => {
  const long = (name: string) => Array.from({ length: 200 }, (_, i) => `${name} line ${i + 1}.`).join("\n\n") + "\n";
  await restartWith({ "Native.md": long("Old") });
  await openRow("Native", "Old line 1.");
  const pane = host.querySelector<HTMLElement>(".editor-pane")!;
  await typeAtEndOf("Old line 90.", "!");
  expect(pane.scrollTop).toBeGreaterThan(1000);
  await ws.pickOther({ "Native.md": long("New"), "Else.md": "x\n" });
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Change folder…")!.click();
  await expect.poll(rowTitles, { timeout: 3000 }).toContain("Else");
  await openRow("Native", "New line 1.");
  expect(pane.isConnected).toBe(false);
  expect(host.querySelector(".editor-pane")!.scrollTop).toBe(0);
  expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(false);
});

// The same cause as a new page not taking the keyboard: WebKit takes the focus
// from the page when any button is pressed.
describe("after a button on the page, typing goes on where it was", () => {
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label)!;
  const LINES = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}.`);

  async function changedOutsideWhileTyping() {
    await restartWith({ "Long.md": LINES.join("\n\n") + "\n" });
    await openRow("Long", "Line 1.");
    await ws.writeOutside("Long.md", ["Changed in another app.", ...LINES.slice(1)].join("\n\n") + "\n");
    await typeAtEndOf("Line 40.", "!");
    await expect.poll(() => button("Keep mine")).toBeTruthy();
  }

  test("Keep mine", async () => {
    await changedOutsideWhileTyping();
    await userEvent.click(button("Keep mine"));
    await expect.poll(() => host.querySelector(".banner.warning")).toBeNull();
    expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("?");
    await expect.poll(() => ws.read("Long.md")).toContain("Line 1.\n\nLine 2.");
    await expect.poll(() => ws.read("Long.md")).toContain("Line 40.!?\n");
  });

  test("Use the other version", async () => {
    await changedOutsideWhileTyping();
    const scrolled = host.querySelector(".editor-pane")!.scrollTop;
    expect(scrolled).toBeGreaterThan(300);
    await userEvent.click(button("Use the other version"));
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("Changed in another app.");
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
    await expect.poll(() => host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    expect(host.querySelector(".editor-pane")!.scrollTop).toBeGreaterThan(300);
    await userEvent.keyboard("?");
    // After line 40 still, though the first line is longer in this version.
    await expect.poll(() => ws.read("Long.md")).toContain("Line 40.?\n");
  });
});

// Gate review, 2026-12-22 (gate1-window.md, finding 3), and the owner's answer:
// the webview's own menu only in text, and nothing takes the app's place in the
// window. (That Rust refuses it too: src-tauri/src/stay.rs.)
describe("the window stays with the app", () => {
  const PAGE = "Plain text.\n\n[a link](./Other.md)\n\n![](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==)\n\n```js\nlet x = 1;\n```\n";
  const at = (selector: string) => host.querySelector<HTMLElement>(selector)!;

  /** Whether the webview's own menu would come up for a right click on it. */
  async function menuOn(target: HTMLElement): Promise<boolean> {
    let prevented: boolean | null = null;
    // After every other listener, whichever has been added when.
    const seen = (e: Event) => setTimeout(() => (prevented = e.defaultPrevented), 0);
    window.addEventListener("contextmenu", seen, { once: true, capture: true });
    await userEvent.click(target, { button: "right" });
    await expect.poll(() => prevented).not.toBeNull();
    return prevented === false;
  }

  test("a right click has the webview's menu in text, and nowhere else", async () => {
    await restartWith({ "Page.md": PAGE, "Other.md": "Other.\n" });
    await openRow("Page", "Plain text.");
    await expect.poll(() => at(".cm-line")).toBeTruthy();
    expect(await menuOn(at(".ProseMirror p"))).toBe(true);
    expect(await menuOn(at(".cm-line"))).toBe(true);
    // (The title is text to edit too.)
    expect(await menuOn(at(".page-title"))).toBe(true);
    // (The sheet's middle is text now; the desk around it isn't.)
    for (const elsewhere of [".ProseMirror a", ".ProseMirror img", ".page-nav nav", ".row-title", ".sidebar-header", ".tree"]) {
      expect([elsewhere, await menuOn(at(elsewhere))]).toEqual([elsewhere, false]);
    }
    await userEvent.click(at('.sidebar button[aria-label="New page"]'));
    await expect.poll(() => at(".dialog-input")).toBeTruthy();
    expect(await menuOn(at(".dialog-input"))).toBe(true);
    expect(await menuOn(at(".dialog-title"))).toBe(false);
  });

  test("on a read-only page, the menu comes for selected text, to copy it", async () => {
    await restartWith({ "Page.md": PAGE, "Other.md": "Other.\n", ".notebook-app/format.json": '{"format": "0.10"}\n' });
    await openRow("Page", "Plain text.");
    expect(at(".ProseMirror").isContentEditable).toBe(false);
    // (Selecting with the mouse takes the keyboard from the sidebar's row first.)
    await userEvent.click(at(".ProseMirror p"));
    document.getSelection()!.selectAllChildren(at(".ProseMirror p"));
    expect(await menuOn(at(".ProseMirror p"))).toBe(true);
    expect(await menuOn(at(".ProseMirror a"))).toBe(false);
  });

  /** Whether the webview would do with a drop on `target` what it does by itself. */
  function dropGoesToWebview(target: HTMLElement, data: DataTransfer): boolean {
    const events = ["dragover", "drop"].map((type) => new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    for (const e of events) target.dispatchEvent(e);
    return events.some((e) => !e.defaultPrevented);
  }

  test("a file or a link dropped beside the text loads nothing", async () => {
    await restartWith({ "Page.md": PAGE, "Other.md": "Other.\n" });
    await openRow("Page", "Plain text.");
    const file = new DataTransfer();
    file.items.add(new File(["x"], "dropped.pdf", { type: "application/pdf" }));
    const link = new DataTransfer();
    link.setData("text/uri-list", "https://example.com/");
    link.setData("text/plain", "https://example.com/");
    for (const target of [".sidebar", ".row-title", ".page-title", ".editor-pane", ".app"]) {
      expect([target, dropGoesToWebview(at(target), file), dropGoesToWebview(at(target), link)]).toEqual([target, false, false]);
    }
    await userEvent.click(at('.sidebar button[aria-label="New page"]'));
    await expect.poll(() => at(".dialog-input")).toBeTruthy();
    expect(dropGoesToWebview(at(".dialog"), file)).toBe(false);
    expect(dropGoesToWebview(at(".dialog-input"), file)).toBe(false);
    // Text dropped into a field goes in, as anywhere.
    expect(dropGoesToWebview(at(".dialog-input"), link)).toBe(true);
  });

  test("a click on a link nothing else took isn't followed", async () => {
    const link = document.createElement("a");
    link.href = "https://example.com/";
    at(".sidebar").append(link);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    link.remove();
    expect(click.defaultPrevented).toBe(true);
  });
});

describe("a double click does what one click does", () => {
  const button = (label: string, within = "") =>
    Array.from(host.querySelectorAll<HTMLButtonElement>(`${within} button`)).find((b) => b.textContent === label);
  /** Two clicks as far apart as a person's; the second only if the button is still there. */
  async function doubleClick(target: () => HTMLButtonElement | undefined, apart = 120) {
    await expect.poll(target).toBeTruthy();
    await userEvent.click(target()!);
    await new Promise((r) => setTimeout(r, apart));
    const again = target();
    if (again && !again.disabled) await userEvent.click(again);
  }
  const pageTitle = () => host.querySelector(".page-title")?.textContent ?? null;

  // The bridge answers calls at the same time; Rust runs restores one by one, so
  // there the second always comes after the first.
  test("on a recovery copy's Restore: it is restored, with no error left behind", async () => {
    const copy = { id: "old-session", path: "Native.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
    await restartWith({ ...FILES, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) });
    ws.delayRestores(1000);
    await doubleClick(() => button("Restore", ".recovery"));
    await expect.poll(pageTitle, { timeout: 3000 }).toBe("Native");
    await new Promise((r) => setTimeout(r, 1000));
    expect(await ws.read("Native.md")).toBe("old edits\n");
    expect(host.querySelector(".recovery")?.textContent ?? "").toBe("");
  });

  test("on a recovery copy's Move to .trash and then its Restore: it goes to .trash/, with no error left behind", async () => {
    const copy = { id: "old-session", path: "Native.md", text: "old edits\n", baseHash: "h", savedAtMs: 1 };
    await restartWith({ ...FILES, [`${RECOVERY_DIR}/old-session.json`]: JSON.stringify(copy, null, 2) });
    ws.delayTrashRecoveries(600);
    await expect.poll(() => button("Move to Trash", ".recovery")).toBeTruthy();
    await userEvent.click(button("Move to Trash", ".recovery")!);
    expect(button("Restore", ".recovery")!.disabled).toBe(true);
    button("Restore", ".recovery")!.click();
    await expect.poll(() => host.querySelector(".recovery"), { timeout: 3000 }).toBeNull();
    expect(cmdIndex("restore_recovery")).toBe(-1);
    expect(await ws.read("Native.md")).toBe(nativeMd);
  });

  test("on Change folder…: one folder panel", async () => {
    ws.delayPicks(500);
    await doubleClick(() => button("Change folder…"));
    await new Promise((r) => setTimeout(r, 1000));
    expect(ws.calls.filter((c) => c.cmd === "choose_workspace")).toHaveLength(1);
  });

  test("on the welcome screen's Choose folder…: one folder panel, and it can be asked for again after a cancel", async () => {
    await restartWith(FILES, (bridge) => bridge.startWithoutFolder());
    ws.delayPicks(500);
    ws.cancelNextPick();
    await doubleClick(() => button("Choose folder…"));
    await new Promise((r) => setTimeout(r, 1000));
    const picks = () => ws.calls.filter((c) => c.cmd === "choose_workspace").length;
    expect(picks()).toBe(1);
    expect(host.querySelector(".welcome")).toBeTruthy();
    await userEvent.click(button("Choose folder…")!);
    await expect.poll(rowTitles, { timeout: 3000 }).toContain("Native");
    expect(picks()).toBe(2);
  });

  test("on Change folder…, the second panel cancelled: the picked folder opens, with no page of the old one", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.pickOther({ "Else.md": "In the other folder.\n" });
    ws.delayPicks(1500);
    await doubleClick(() => button("Change folder…"), 600);
    await expect.poll(() => rowTitles(), { timeout: 3000 }).toEqual(["Else"]);
    // Still up, if there is one.
    ws.cancelNextPick();
    await new Promise((r) => setTimeout(r, 1500));
    expect(pageTitle()).toBeNull();
  });

  test("on Keep mine: one write, and the page says where the other version went", async () => {
    await openRow("Native", "Plain paragraph");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await typeAtEndOf("Plain paragraph", "!");
    const keep = () => button("Keep mine", ".banner.warning");
    await expect.poll(keep).toBeTruthy();
    ws.delayWrites(300);
    await userEvent.dblClick(keep()!);
    await expect.poll(() => host.querySelector(".save-status")?.textContent).toBe("Saved");
    await new Promise((r) => setTimeout(r, 600));
    expect(ws.calls.filter((c) => c.cmd === "write_page" && c.args.keepMine)).toHaveLength(1);
    expect(host.querySelector(".page")?.textContent).toContain("The other version is in the Trash.");
  });
});
