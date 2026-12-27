// Page operations from the sidebar (Phase 3, stage 5): the "+" button, a
// row's "⋯" menu, and their dialogs, in the whole app. The Rust side is the
// TypeScript copy of its commands on real files in a temp folder (see
// src/test/workspace.ts), so every check reads the files themselves.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { invoke } from "@tauri-apps/api/core";
import App from "../App";
import { SLOW_MS } from "./useSlow";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Notes.md": "See [the brief](Projects/Client%20A/Brief.md) and [[Client A]].\n",
  "Projects.md": "Projects overview.\n",
  "Projects/Client A.md": "Client A notes, with [its brief](Client%20A/Brief.md).\n",
  "Projects/Client A/Brief.md": "The brief.\n",
  "Projects/Client A/_assets/photo.png": "not really a png",
  "Archive/Old.md": "Old page.\n",
};

/** Where the bridge's move_to_trash puts the first delete of a test. */
const DELETED = ".trash/2026-01-02 03.04.05 deleted";

async function start(files: Record<string, string>, setUp?: (ws: TestWorkspace) => Promise<void>) {
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}

beforeEach(async () => {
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

function row(title: string): HTMLElement {
  const el = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find(
    (r) => r.querySelector(".row-title")?.textContent === title,
  );
  if (!el) throw new Error(`no row ${title}; rows: ${rowTitles().join(", ")}`);
  return el;
}

const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = () => dialog()?.querySelector(".dialog-title")?.textContent ?? null;
const dialogText = () => dialog()?.textContent ?? "";
const nameField = () => dialog()?.querySelector<HTMLInputElement>("input.dialog-input") ?? null;

function buttonIn(scope: ParentNode | null, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function expand(title: string) {
  const disclosure = row(title).querySelector<HTMLElement>(".disclosure")!;
  if (disclosure.getAttribute("aria-label") === "Expand") await userEvent.click(disclosure);
}

/** Chooses `label` in the "⋯" menu of the row titled `title`. */
async function choose(title: string, label: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(buttonIn(host.querySelector('[role="menu"]'), label));
}

/** Types `name` into the open name dialog (replacing what's there) and presses Enter. */
async function enterName(name: string) {
  await expect.poll(() => document.activeElement === nameField()).toBe(true);
  await userEvent.fill(nameField()!, name);
  await userEvent.keyboard("{Enter}");
}

async function openRow(title: string, expectText: string) {
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(title);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain(expectText);
}

const editorText = () => host.querySelector(".ProseMirror")?.textContent ?? "";

/** The workspace's files, hidden ones too, without .trash/. */
const filesOutsideTrash = async () => (await ws.tree()).filter((f) => !f.startsWith(".trash/"));

// FORMAT "File names": the app never renames an existing file on its own, and a
// name left as it was asks for nothing. Giving a page a portable name is the
// note's button, on purpose.
describe("Rename with the name left as it was", () => {
  test.each<[string, string]>([
    ["What?.md", "What?"],
    ["Q1:Q2.md", "Q1:Q2"],
    ["Aux.md", "Aux"],
    ["Plain.md", "Plain"],
  ])("%s stays as it is", async (file, title) => {
    await start({ [file]: "A page.\n", "Linker.md": `[a](./${file}) and [[${title}]]\n` });
    await expect.poll(() => rowTitles()).toContain(title);
    await choose(title, "Rename…");
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    expect(nameField()!.value).toBe(title);
    const before = await ws.tree();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(await ws.read(file)).toBe("A page.\n");
    expect(await ws.read("Linker.md")).toBe(`[a](./${file}) and [[${title}]]\n`);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
  });

  test("spaces at its ends and another Unicode form are the same name", async () => {
    await start({ "Café?.md": "A page.\n" });
    await expect.poll(() => rowTitles()).toEqual(["Café?"]);
    await choose("Café?", "Rename…");
    await enterName("  Cafe\u0301?  ");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Café?.md")).toBe("A page.\n");
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
  });

  test("a changed name is a rename, with what the rules make of it", async () => {
    await start({ "What?.md": "A page.\n" });
    await expect.poll(() => rowTitles()).toEqual(["What?"]);
    await choose("What?", "Rename…");
    await enterName("Why?");
    await expect.poll(() => dialog()).toBeNull();
    await expect.poll(() => ws.read("Why.md").catch(() => null)).toBe('---\ntitle: "Why?"\n---\nA page.\n');
  });
});

describe("the top level's order", () => {
  test("comes from .notebook-root.md; the rest follow alphabetically", async () => {
    await start({ ...FILES, ".notebook-root.md": "---\norder:\n  - Projects\n  - Notes\n---\n" });
    await expect.poll(() => rowTitles()).toEqual(["Projects", "Notes", "Archive"]);
    expect(ws.calls.filter((c) => c.cmd === "write_page")).toEqual([]);
  });

  test("one that can't be read leaves the rows alphabetical, with no error", async () => {
    await start({ ...FILES, ".notebook-root.md": "---\norder:\n  - Projects\n---\n" }, (bridge) =>
      bridge.setMode(".notebook-root.md", 0o000),
    );
    await expect.poll(() => rowTitles()).toEqual(["Archive", "Notes", "Projects"]);
    expect(host.querySelector(".sidebar .error")).toBeNull();
  });
});

describe("the folder the commands name", () => {
  /** The `workspace` of each call of a command that changes the workspace. */
  const named = (from: number) =>
    ws.calls.slice(from).flatMap((c) => (["create_page", "move_pages", "restore_pages", "move_to_trash"].includes(c.cmd) ? [[c.cmd, c.args.workspace]] : []));

  test("is the one the app opened, in every page operation, and the next one after Change folder…", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");

    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await enterName("Ideas");
    await expect.poll(() => dialog()).toBeNull();
    await expect.poll(() => rowTitles()).toContain("Ideas");
    await choose("Ideas", "Rename…");
    await enterName("Plans");
    await expect.poll(() => rowTitles()).toContain("Plans");
    await choose("Plans", "Move to Trash");
    await expect.poll(() => rowTitles()).not.toContain("Plans");
    await userEvent.click(buttonIn(host, "Trash…"));
    await expect.poll(() => dialogText()).toContain("Plans");
    await userEvent.click(buttonIn(dialog(), "Restore"));
    await expect.poll(() => rowTitles()).toContain("Plans");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => dialog()).toBeNull();
    const first = ws.root;
    expect(named(0)).toEqual([
      ["create_page", first],
      ["move_pages", first],
      ["move_to_trash", first],
      ["restore_pages", first],
    ]);

    const other = await ws.pickOther({ "Other.md": "In the other folder.\n" });
    const before = ws.calls.length;
    await userEvent.click(buttonIn(host, "Change folder…"));
    await expect.poll(() => rowTitles()).toEqual(["Other"]);
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await enterName("There");
    await expect.poll(() => rowTitles()).toContain("There");
    expect(named(before)).toEqual([["create_page", other]]);
    expect(await commands.readText(`${other}/There.md`)).toBe("");
    await expect(ws.read("There.md")).rejects.toThrow();
  });
});

describe("New page", () => {
  beforeEach(async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
  });

  test("+ makes a top-level page, lists it and opens it", async () => {
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    expect(dialogTitle()).toBe("New page");
    await enterName("Ideas");

    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Ideas");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Ideas.md")).toBe("");
    expect(rowTitles()).toEqual(["Archive", "Ideas", "Notes", "Projects"]);
    expect(row("Ideas").classList.contains("active")).toBe(true);
  });

  test("a name the rules change keeps the typed one in title:", async () => {
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await enterName("Q1: Plan");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Q1: Plan");
    expect(await ws.read("Q1 - Plan.md")).toBe('---\ntitle: "Q1: Plan"\n---\n');
    expect(rowTitles()).toContain("Q1: Plan");
  });

  test("New subpage makes the page's folder, shows the row under it and opens it", async () => {
    await choose("Notes", "New subpage");
    expect(dialogTitle()).toBe("New subpage in “Notes”");
    await enterName("Child");

    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Child");
    expect(await ws.list("Notes")).toEqual(["Child.md"]);
    expect(await ws.read("Notes/Child.md")).toBe("");
    // The parent is expanded to show it.
    expect(rowTitles()).toEqual(["Archive", "Notes", "Child", "Projects"]);
    expect(row("Notes").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Collapse");
  });

  test("New page inside a folder without a page puts it there", async () => {
    await choose("Archive", "New page inside");
    expect(dialogTitle()).toBe("New page in “Archive”");
    await enterName("Older");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Older");
    expect(await ws.list("Archive")).toEqual(["Old.md", "Older.md"]);
  });

  test("a taken name gets (2), with the typed name in title:", async () => {
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await enterName("notes");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("notes");
    expect(await ws.read("notes (2).md")).toBe('---\ntitle: "notes"\n---\n');
  });

  test("Escape cancels: nothing is made", async () => {
    const before = await ws.tree();
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    await userEvent.keyboard("Ideas{Escape}");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(ws.calls.some((c) => c.cmd === "create_page")).toBe(false);
  });

  test("_assets is refused with a message, and the dialog stays", async () => {
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await enterName("_assets");
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain("“_assets” is kept");
    expect(nameField()?.value).toBe("_assets");
    expect(ws.calls.some((c) => c.cmd === "create_page")).toBe(false);
  });
});

describe("Rename…", () => {
  beforeEach(async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
  });

  test("focus goes to the renamed row's menu button: the one it came from is gone", async () => {
    await choose("Client A", "Rename…");
    await enterName("Client B");
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => document.activeElement === row("Client B").querySelector(".row-menu")).toBe(true);
    // Cancelled, nothing moved: back where it was.
    await choose("Notes", "Rename…");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => document.activeElement === row("Notes").querySelector(".row-menu")).toBe(true);
  });

  test("moves the page with its folder and updates the links to it in other pages", async () => {
    await choose("Client A", "Rename…");
    expect(dialogTitle()).toBe("Rename “Client A”");
    expect(nameField()?.value).toBe("Client A");
    await enterName("Client B");

    await expect.poll(() => rowTitles()).toContain("Client B");
    expect(dialog()).toBeNull();
    expect(await ws.read("Notes.md")).toBe("See [the brief](./Projects/Client%20B/Brief.md) and [[Client B]].\n");
    // Its own link into its folder too.
    expect(await ws.read("Projects/Client B.md")).toBe("Client A notes, with [its brief](./Client%20B/Brief.md).\n");
    expect(await filesOutsideTrash()).toEqual([
      "Archive/Old.md",
      "Notes.md",
      "Projects.md",
      "Projects/Client B.md",
      "Projects/Client B/Brief.md",
      "Projects/Client B/_assets/photo.png",
    ]);
  });

  test("the open page is closed for it and opened again at its new path", async () => {
    await openRow("Client A", "Client A notes");
    await choose("Client A", "Rename…");
    await enterName("Client B");

    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Client B");
    await expect.poll(editorText).toContain("Client A notes");
    expect(ws.calls.filter((c) => c.cmd === "read_page").at(-1)?.args.path).toBe("Projects/Client B.md");
    expect(row("Client B").classList.contains("active")).toBe(true);
    // Nothing was saved from the editor: the operation wrote the files.
    expect(ws.calls.filter((c) => c.cmd === "write_page")).toEqual([]);
  });

  test("a page whose links change is closed and reopened too, with its new text", async () => {
    await openRow("Notes", "See the brief");
    await choose("Client A", "Rename…");
    await enterName("Client B");
    await expect.poll(() => rowTitles()).toContain("Client B");
    await expect.poll(editorText).toContain("Client B");
    expect(host.querySelector(".page-title")?.textContent).toBe("Notes");
    expect(ws.calls.filter((c) => c.cmd === "write_page")).toEqual([]);
  });

  test("an edit typed just before is saved first, and its links are updated too", async () => {
    await openRow("Notes", "See the brief");
    const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
    const box = p.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard(" Typed.");
    await choose("Client A", "Rename…");
    await enterName("Client B");
    await expect.poll(() => rowTitles()).toContain("Client B");
    await expect.poll(() => ws.read("Notes.md")).toBe("See [the brief](./Projects/Client%20B/Brief.md) and [[Client B]]. Typed.\n");
  });

  test("a taken name is refused in the dialog, and nothing changes", async () => {
    const before = await ws.tree();
    await choose("Notes", "Rename…");
    await enterName("projects");
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toBe(
      "“projects” is taken: another page or folder here has that name.",
    );
    expect(dialog()).not.toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(ws.calls.some((c) => c.cmd === "move_pages")).toBe(false);

    // Another name then works from the same dialog.
    await enterName("Journal");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Journal.md")).toBe(FILES["Notes.md"]);
  });

  test("while it runs, Escape waits for it; the dialog closes once it's done", async () => {
    ws.delayReads(150);
    await choose("Notes", "Rename…");
    await enterName("Journal");
    await expect.poll(() => buttonIn(dialog(), "Cancel").disabled).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(dialog()).not.toBeNull();
    await expect.poll(() => dialog(), { timeout: 5000 }).toBeNull();
    expect(await ws.read("Journal.md")).toBe(FILES["Notes.md"]);
  });

  test("a title: that is an ordinary property is replaced only after asking", async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    await start({ "Plan.md": "---\ntitle: Something else\n---\nThe plan.\n" });
    await expect.poll(() => rowTitles()).toEqual(["Plan"]);

    await choose("Plan", "Rename…");
    await enterName("Q2: Plan");
    await expect.poll(dialogTitle).toBe("Replace its title: property?");
    expect(dialogText()).toContain("“Plan” has a title: property (“Something else”) that isn't its title.");
    // Enter answers it: the confirm button has focus.
    await expect.poll(() => document.activeElement?.textContent).toBe("Replace");
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Q2 - Plan.md")).toBe('---\ntitle: "Q2: Plan"\n---\nThe plan.\n');
    expect(rowTitles()).toEqual(["Q2: Plan"]);
  });

  test("pages that can't be read are named, and nothing is done: their links would break", async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    await start({ ...FILES, "Locked.md": "Links to [[Client A]].\n" }, (bridge) => bridge.setMode("Locked.md", 0o000));
    await expect.poll(() => rowTitles()).toContain("Locked");
    await expand("Projects");

    await choose("Client A", "Rename…");
    await enterName("Client B");
    // Night run 2026-11-24, step 5 (gap check item 7): offline in iCloud
    // Drive, going on would break those pages' links for good.
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain("can't be read");
    const alert = dialog()!.querySelector('[role="alert"]')!.textContent!;
    expect(alert).toContain("“Locked.md”");
    expect(alert).toContain("Nothing was changed");
    expect(buttonIn(dialog(), "Cancel")).toBeTruthy();
    expect(Array.from(dialog()!.querySelectorAll("button")).some((b) => b.textContent === "Go on")).toBe(false);
    expect(ws.calls.some((c) => c.cmd === "move_pages")).toBe(false);
    expect(await ws.list("Projects")).toEqual(["Client A", "Client A.md"]);
  });
});

test("after Move to…, focus goes to the moved row's menu button", async () => {
  await start(FILES);
  await expect.poll(() => rowTitles()).toContain("Notes");
  await choose("Notes", "Move to…");
  await expect.poll(dialogTitle).toBe("Move “Notes” to…");
  await userEvent.click(buttonIn(dialog(), "Archive"));
  await userEvent.click(buttonIn(dialog(), "Move"));
  await expect.poll(dialog).toBeNull();
  await expect.poll(() => rowTitles()).toContain("Notes");
  await expect.poll(() => document.activeElement === row("Notes").querySelector(".row-menu")).toBe(true);
});

describe("Move to…", () => {
  beforeEach(async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
  });

  const target = (title: string) => {
    const found = Array.from(dialog()?.querySelectorAll<HTMLButtonElement>(".move-target") ?? []).find(
      (b) => b.firstChild?.textContent === title,
    );
    if (!found) throw new Error(`no target ${title}`);
    return found;
  };

  test("lists the top level and every row; the page, its subpages and where it is now can't be picked", async () => {
    await choose("Client A", "Move to…");
    expect(dialogTitle()).toBe("Move “Client A” to…");
    const targets = Array.from(dialog()!.querySelectorAll<HTMLButtonElement>(".move-target"));
    expect(targets.map((b) => [b.textContent, b.disabled])).toEqual([
      ["Top level", false],
      ["Archive", false],
      ["Old", false],
      ["Notes", false],
      ["Projects (here now)", true],
      ["Client A", true],
      ["Brief", true],
    ]);
  });

  test("into another page: its folder is made, the files move and links are updated", async () => {
    await choose("Client A", "Move to…");
    await userEvent.click(target("Notes"));
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => dialog()).toBeNull();
    expect(await filesOutsideTrash()).toEqual([
      "Archive/Old.md",
      "Notes.md",
      "Notes/Client A.md",
      "Notes/Client A/Brief.md",
      "Notes/Client A/_assets/photo.png",
      "Projects.md",
      // The folder it left is gone, completely empty.
    ]);
    expect(await ws.read("Notes.md")).toBe("See [the brief](./Notes/Client%20A/Brief.md) and [[Client A]].\n");
    await expect.poll(() => rowTitles()).toEqual(["Archive", "Notes", "Client A", "Projects"]);
  });

  test("to the top level, and the open page follows", async () => {
    await expand("Client A");
    await openRow("Brief", "The brief.");
    await choose("Brief", "Move to…");
    await userEvent.click(target("Top level"));
    await userEvent.click(buttonIn(dialog(), "Move"));

    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Brief.md")).toBe("The brief.\n");
    expect(await ws.read("Notes.md")).toBe("See [the brief](./Brief.md) and [[Client A]].\n");
    expect(await ws.read("Projects/Client A.md")).toBe("Client A notes, with [its brief](../Brief.md).\n");
    await expect.poll(() => ws.calls.filter((c) => c.cmd === "read_page").at(-1)?.args.path).toBe("Brief.md");
    expect(host.querySelector(".page-title")?.textContent).toBe("Brief");
  });

  test("by keyboard: the field has focus, Enter does nothing until arrows pick a place", async () => {
    await expand("Archive");
    await choose("Old", "Move to…");
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("combobox");
    await userEvent.keyboard("{Enter}");
    expect(ws.calls.some((c) => c.cmd === "move_pages")).toBe(false);
    await userEvent.keyboard("{ArrowDown}");
    const picked = () => {
      const row = document.getElementById(document.activeElement!.getAttribute("aria-activedescendant") ?? "");
      expect(row).toBe(dialog()!.querySelector(".move-target.picked"));
      return row?.textContent;
    };
    expect(picked()).toBe("Top level");
    // "Archive" (where it is now) and "Old" itself are skipped.
    await userEvent.keyboard("{ArrowDown}");
    expect(picked()).toBe("Notes");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.read("Old.md")).toBe("Old page.\n");
  });

  test("typing finds a place by its name, forgivingly; Enter moves there, and the last places come first next time", async () => {
    const shown = () => Array.from(dialog()!.querySelectorAll<HTMLElement>(".move-target:not(:disabled)"), (el) => el.textContent);
    await choose("Notes", "Move to…");
    // A part of a word, a slip, the other keyboard layout.
    for (const [typed, found] of [["cli", "Client A in Projects"], ["cliemt", "Client A in Projects"], ["фксршму", "Archive"], ["top", "Top level"]]) {
      await userEvent.fill(dialog()!.querySelector("input")!, typed);
      if (typed === "top") expect(dialog()!.textContent).toContain("Top level (here now)");
      else expect([shown()[0], dialog()!.querySelector(".move-target.picked")?.textContent]).toEqual([found, found]);
    }
    // The place it is in was meant, and it can't go there: nothing else is picked.
    await userEvent.fill(dialog()!.querySelector("input")!, "top level");
    expect(dialog()!.querySelector(".move-target.picked")).toBeNull();
    await userEvent.fill(dialog()!.querySelector("input")!, "zzz");
    expect(dialog()!.textContent).toContain("No place is called that.");
    await userEvent.keyboard("{Enter}");
    expect(ws.calls.some((c) => c.cmd === "move_pages")).toBe(false);
    await userEvent.fill(dialog()!.querySelector("input")!, "client a");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()).toBeNull();
    await expect.poll(async () => (await ws.tree()).includes("Projects/Client A/Notes.md")).toBe(true);
    await expand("Archive");
    await choose("Old", "Move to…");
    expect(shown().slice(0, 2)).toEqual(["Client A in Projects", "Top level"]);
    expect(dialog()!.textContent).toContain("Last used");
    // One ↓ and Enter: the same place again.
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.poll(async () => (await ws.tree()).includes("Projects/Client A/Old.md")).toBe(true);
  });

  test("onto a taken name is refused with a message in the dialog", async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    await start({ ...FILES, "Old.md": "Another old page.\n" });
    await expect.poll(() => rowTitles()).toContain("Archive");
    await expand("Archive");
    const before = await ws.tree();

    await choose("Old", "Move to…");
    await userEvent.click(target("Top level"));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toBe(
      "It can't go there: something there is already named “Old”.",
    );
    expect(await ws.tree()).toEqual(before);
  });
});

test("a page named _assets: not offered in Move, and New subpage says why", async () => {
  await start({ ...FILES, "_assets.md": "A page by that name.\n", "_assets/p.png": "png" });
  await expect.poll(() => rowTitles()).toContain("_assets");
  await choose("Notes", "Move to…");
  await expect.poll(dialogTitle).toBe("Move “Notes” to…");
  const target = buttonIn(dialog(), "_assets");
  expect(target.disabled).toBe(true);
  expect(target.title).toContain("images and files");
  await userEvent.keyboard("{Escape}");
  await expect.poll(dialog).toBeNull();

  const tree = await ws.tree();
  await choose("_assets", "New subpage");
  await expect.poll(dialogTitle).toBe("New subpage in “_assets”");
  await enterName("Child");
  await expect.poll(() => dialog()?.querySelector(".dialog-error")?.textContent ?? "").toContain("images and files");
  expect(await ws.tree()).toEqual(tree);
});

test("Join with a page named with a #: asked first, in the dialog, and Cancel changes nothing", async () => {
  const files = {
    "File #1.md": "Named with a #.\n",
    "Index.md": "See [[Notes/Sub]].\n",
    "Notes/Sub.md": "Sub.\n",
  };
  await start(files);
  await expect.poll(() => rowTitles()).toContain("Notes");
  await choose("Notes", "Join with a page…");
  await expect.poll(dialogTitle).toBe("Join “Notes” with a page");
  await userEvent.click(buttonIn(dialog(), "File #1"));
  await userEvent.click(buttonIn(dialog(), "Join"));
  await expect.poll(dialogTitle).toBe("Some links wouldn't follow");
  expect(dialogText()).toContain("Index");
  expect(await ws.tree()).toEqual(expect.arrayContaining(["Notes/Sub.md"]));

  await userEvent.click(buttonIn(dialog(), "Cancel"));
  await expect.poll(dialog).toBeNull();
  expect(await ws.read("Index.md")).toBe(files["Index.md"]);
  expect((await ws.tree()).sort()).toEqual(Object.keys(files).sort());

  await choose("Notes", "Join with a page…");
  await expect.poll(dialogTitle).toBe("Join “Notes” with a page");
  await userEvent.click(buttonIn(dialog(), "File #1"));
  await userEvent.click(buttonIn(dialog(), "Join"));
  await expect.poll(dialogTitle).toBe("Some links wouldn't follow");
  await userEvent.click(buttonIn(dialog(), "Go on"));
  await expect.poll(dialog).toBeNull();
  expect(await ws.read("File #1/Sub.md")).toBe("Sub.\n");
  await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "").toContain("couldn't be updated");
});

describe("Join with a page…", () => {
  const SPLIT = {
    "Work.md": "See [the brief](Projects/Brief.md).\n",
    "Solo.md": "[b](Projects/Brief.md)\n",
    "Whole.md": "Whole.\n",
    "Whole/Kid.md": "Kid.\n",
    "_assets.md": "A page named like that.\n",
    "Projects/Brief.md": "The brief, for [work](../Work.md).\n",
    "Projects/_assets/p.png": "not really a png",
    "Whole/Far.md": "Far.\n",
    "Whole/Inner/x.md": "x\n",
  };
  const menuLabels = () => Array.from(host.querySelectorAll('[role="menu"] button'), (b) => b.textContent);
  const options = () => Array.from(dialog()?.querySelectorAll('[role="option"]') ?? [], (b) => b.textContent);

  async function openDialog() {
    await choose("Projects", "Join with a page…");
    await expect.poll(dialogTitle).toBe("Join “Projects” with a page");
  }

  beforeEach(async () => {
    await start(SPLIT);
    await expect.poll(() => rowTitles()).toContain("Projects");
  });

  test("a folder without a page offers it; a page doesn't", async () => {
    await userEvent.click(row("Projects").querySelector<HTMLElement>(".row-menu")!);
    await expect.poll(menuLabels).toEqual(["New page inside", "Join with a page…", "Move to Trash"]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row("Work").querySelector<HTMLElement>(".row-menu")!);
    await expect.poll(menuLabels).toEqual(["New subpage", "Rename…", "Icon…", "Duplicate", "Move to…", "Earlier versions…", "Move to Trash"]);
    await userEvent.keyboard("{Escape}");
  });

  test("it isn't offered once no page next to it lacks a folder, whatever other levels hold", async () => {
    await expand("Whole");
    await userEvent.click(row("Inner").querySelector<HTMLElement>(".row-menu")!);
    await expect.poll(menuLabels).toContain("Move to Trash");
    // Far has no folder, and is next to it: offered. Without Far it wouldn't be.
    expect(menuLabels()).toContain("Join with a page…");
    await userEvent.keyboard("{Escape}");
    await ws.writeOutside("Whole/Far/y.md", "y\n");
    await ws.writeOutside("Whole/Kid/z.md", "z\n");
    await userEvent.click(host.querySelector<HTMLElement>('button[aria-label="Refresh"]')!);
    await expect.poll(() => row("Far").querySelector(".disclosure.empty")).toBeNull();
    await expect.poll(() => row("Kid").querySelector(".disclosure.empty")).toBeNull();
    await userEvent.click(row("Inner").querySelector<HTMLElement>(".row-menu")!);
    await expect.poll(menuLabels).toEqual(["New page inside", "Move to Trash"]);
    await userEvent.keyboard("{Escape}");
  });

  test("it lists the pages next to it without a folder, no others; Cancel changes nothing", async () => {
    const before = await ws.tree();
    await openDialog();
    // Not Whole (it has a folder), not _assets (never a page's folder).
    expect(options()).toEqual(["Solo", "Work"]);
    expect(buttonIn(dialog(), "Join").disabled).toBe(true);
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
  });

  test("picking one renames the folder: one row, its subpages under it, the links working", async () => {
    await openDialog();
    await userEvent.click(buttonIn(dialog(), "Work"));
    await userEvent.click(buttonIn(dialog(), "Join"));
    await expect.poll(dialog).toBeNull();

    expect(await ws.read("Work/Brief.md")).toBe(SPLIT["Projects/Brief.md"]);
    expect(await ws.read("Work/_assets/p.png")).toBe(SPLIT["Projects/_assets/p.png"]);
    expect(await ws.list(".")).not.toContain("Projects");
    expect(await ws.read("Work.md")).toBe("See [the brief](./Work/Brief.md).\n");
    expect(await ws.read("Solo.md")).toBe("[b](./Work/Brief.md)\n");
    // One row, with its subpage showing.
    await expect.poll(() => rowTitles()).toEqual(["_assets", "Solo", "Whole", "Work", "Brief"]);
    expect(row("Work").querySelector(".disclosure")?.getAttribute("aria-label")).toBe("Collapse");
  });

  test("by keyboard: arrows pick, Enter joins", async () => {
    await openDialog();
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("listbox");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("Work/Brief.md")).toBe(SPLIT["Projects/Brief.md"]);
  });

  test("the open page in the folder, with edits: saved, and open where it went", async () => {
    await userEvent.click(row("Projects").querySelector<HTMLElement>(".disclosure")!);
    await openRow("Brief", "The brief");
    await new Promise((r) => setTimeout(r, 100));
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("{End} edited");
    await openDialog();
    await userEvent.dblClick(buttonIn(dialog(), "Work"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Work/Brief.md")).toContain("edited");
    await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").toContain("edited");
    await expect.poll(() => host.querySelector(".tree-row.active .row-title")?.textContent).toBe("Brief");
    await new Promise((r) => setTimeout(r, 100));
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("{End} more");
    await expect.poll(() => ws.read("Work/Brief.md"), { timeout: 4000 }).toContain("more");
    expect(await ws.list(".")).not.toContain("Projects");
  });

  test("the page got a folder meanwhile: it says so in the dialog, and nothing moves", async () => {
    await openDialog();
    await ws.writeOutside("Work/Own.md", "Own.\n");
    await userEvent.click(buttonIn(dialog(), "Work"));
    await userEvent.click(buttonIn(dialog(), "Join"));
    await expect.poll(dialogText).toContain("can't be joined any more");
    expect(await ws.read("Projects/Brief.md")).toBe(SPLIT["Projects/Brief.md"]);
    await userEvent.click(buttonIn(dialog(), "Cancel"));
  });

  test("a page that can't be read: named in the dialog, and nothing is done", async () => {
    await ws.setMode("Whole/Far.md", 0o000);
    await openDialog();
    await userEvent.click(buttonIn(dialog(), "Work"));
    await userEvent.click(buttonIn(dialog(), "Join"));
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain("“Whole/Far.md”");
    expect(Array.from(dialog()!.querySelectorAll("button")).some((b) => b.textContent === "Go on")).toBe(false);
    expect(await ws.read("Projects/Brief.md")).toBe(SPLIT["Projects/Brief.md"]);
    await ws.setMode("Whole/Far.md", 0o644);
  });
});

describe("Move to Trash", () => {
  beforeEach(async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
  });

  test("asks first when pages link in and things go along; then it all goes to .trash/", async () => {
    await choose("Client A", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Client A” to the Trash?");
    const details = Array.from(dialog()!.querySelectorAll(".dialog-details li"), (li) => li.textContent);
    expect(details).toEqual([
      "1 page links to it: “Notes”. Those links aren't changed; they show as missing until it's put back.",
      "1 subpage and 1 file go with it.",
      "Trash… puts it all back.",
    ]);
    expect(await ws.list(".trash", { missingOk: true })).toEqual([]);

    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.tree()).toEqual([
      `${DELETED}/.notebook-deleted.json`,
      `${DELETED}/Projects/Client A.md`,
      `${DELETED}/Projects/Client A/Brief.md`,
      `${DELETED}/Projects/Client A/_assets/photo.png`,
      "Archive/Old.md",
      "Notes.md",
      "Projects.md",
      // Empty folders left behind stay (FORMAT "Trash").
      "Projects/",
    ]);
    // Nothing else is rewritten.
    expect(await ws.read("Notes.md")).toBe(FILES["Notes.md"]);
    expect(rowTitles()).toEqual(["Archive", "Notes", "Projects"]);
    expect(host.querySelector(".ops-note")?.textContent).toBe("“Client A” is in the Trash now. Trash… puts it back.");
  });

  test("Cancel leaves everything as it was", async () => {
    const before = await ws.tree();
    await choose("Client A", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Client A” to the Trash?");
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(() => dialog()).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(ws.calls.some((c) => c.cmd === "move_to_trash")).toBe(false);
  });

  test("a page nobody links to, with nothing in it, goes without asking", async () => {
    await expand("Archive");
    await choose("Old", "Move to Trash");
    await expect.poll(() => ws.list(`${DELETED}/Archive`, { missingOk: true })).toEqual(["Old.md"]);
    expect(dialog()).toBeNull();
    await expect.poll(() => rowTitles()).not.toContain("Old");
  });

  test("the open page is closed, and nothing is open afterwards", async () => {
    await expand("Client A");
    await openRow("Brief", "The brief.");
    // Brief goes along with Client A.
    await choose("Client A", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Client A” to the Trash?");
    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    // (The page closes before the files go.)
    await expect.poll(() => ws.read(`${DELETED}/Projects/Client A/Brief.md`).catch(() => null)).toBe("The brief.\n");
    await expect.poll(() => rowTitles()).not.toContain("Client A");
    expect(host.querySelector(".empty-state")?.textContent).toBe("Choose a page on the left.");
    expect(host.querySelector(".page-title")).toBeNull();
  });

  test("a folder without a page asks first when pages go along", async () => {
    await choose("Archive", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Archive” to the Trash?");
    expect(dialogText()).toContain("1 page goes with it.");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => ws.list(`${DELETED}/Archive`, { missingOk: true })).toEqual(["Old.md"]);
    await expect.poll(() => rowTitles()).toEqual(["Notes", "Projects", "Client A"]);
  });

  test("a click on the dialog's empty part leaves Enter confirming", async () => {
    await choose("Archive", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Archive” to the Trash?");
    // Focus goes to the box itself (it has a tabindex), not to any control.
    await userEvent.click(dialog()!.querySelector(".dialog-title")!);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => ws.list(`${DELETED}/Archive`, { missingOk: true })).toEqual(["Old.md"]);
  });
});

describe("Trash…", () => {
  beforeEach(async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
  });

  async function deleteClientA() {
    await choose("Client A", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Client A” to the Trash?");
    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(() => rowTitles()).not.toContain("Client A");
  }

  const openTrash = async () => {
    await userEvent.click(buttonIn(host.querySelector(".sidebar-footer"), "Trash…"));
    await expect.poll(() => dialog()?.querySelector(".trash-item")).toBeTruthy();
  };

  test("lists what was deleted, and Restore puts it back where it was", async () => {
    await deleteClientA();
    await openTrash();
    const items = Array.from(dialog()!.querySelectorAll(".trash-item"));
    expect(items).toHaveLength(1);
    expect(items[0].querySelector(".trash-name")?.textContent).toBe("Projects/Client A");
    expect(items[0].querySelector(".trash-along")?.textContent).toBe(" with 1 subpage, 1 file");
    expect(items[0].querySelector(".trash-meta")?.textContent).toMatch(/^Deleted · .*2026/);

    await userEvent.click(buttonIn(items[0], "Restore"));
    await expect.poll(() => dialog()?.querySelector('[role="status"]')?.textContent).toBe("“Projects/Client A” is back.");
    expect(dialog()!.querySelectorAll(".trash-item")).toHaveLength(0);
    expect(dialogText()).toContain("The Trash is empty.");
    expect(await filesOutsideTrash()).toEqual([
      "Archive/Old.md",
      "Notes.md",
      "Projects.md",
      "Projects/Client A.md",
      "Projects/Client A/Brief.md",
      "Projects/Client A/_assets/photo.png",
    ]);
    await expect.poll(() => rowTitles()).toContain("Client A");

    // Done (or Enter) closes it.
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()).toBeNull();
  });

  test("Done waits for a restore under way: its question isn't lost", async () => {
    await deleteClientA();
    await ws.writeOutside("Projects/Client A.md", "Another page by that name.\n");
    await openTrash();
    ws.delayReads(200);
    await userEvent.click(buttonIn(dialog(), "Restore"));
    const done = buttonIn(dialog(), "Done");
    expect(done.disabled).toBe(true);
    done.click();
    dialog()!.querySelector("form")!.requestSubmit();
    expect(dialog()).not.toBeNull();
    ws.delayReads(0);
    await expect.poll(() => dialog()?.querySelector(".trash-question")?.textContent ?? "", { timeout: 4000 }).toContain("Restore as");
    expect(dialogTitle()).toBe("Trash");
    expect(buttonIn(dialog(), "Done").disabled).toBe(false);
    await userEvent.click(buttonIn(dialog()!.querySelector(".trash-question"), "Restore as “Client A (2)”"));
    await expect.poll(() => dialog()?.querySelector('[role="status"]')?.textContent ?? "").toContain("is back");
    expect(await ws.read("Projects/Client A (2).md")).toContain("title:");
    await userEvent.click(buttonIn(dialog(), "Done"));
    await expect.poll(dialog).toBeNull();
  });

  test("Enter does nothing while a restore is running, wherever focus is", async () => {
    await deleteClientA();
    await openTrash();
    ws.delayReads(200);
    // WebKit doesn't focus a clicked button: focus lands on the dialog box.
    await userEvent.click(buttonIn(dialog()!.querySelector(".trash-item"), "Restore"));
    await expect.poll(() => buttonIn(dialog()!.querySelector(".trash-item"), "Restore")?.disabled).toBe(true);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()?.querySelector('[role="status"]')?.textContent, { timeout: 10_000 }).toBe("“Projects/Client A” is back.");
    expect(dialog()).not.toBeNull();
  });

  test("a name that is taken now: it asks, Cancel changes nothing, and it comes back as Name (2)", async () => {
    await deleteClientA();
    await choose("Projects", "New subpage");
    await enterName("Client A");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Client A");
    const before = await ws.tree();

    await openTrash();
    await userEvent.click(buttonIn(dialog()!.querySelector(".trash-item"), "Restore"));
    const question = () => dialog()?.querySelector(".trash-question") ?? null;
    await expect.poll(() => question()?.textContent ?? "").toContain("Restore as “Client A (2)”?");
    expect(question()!.textContent).toContain("“Client A” is taken there now, so it comes back as “Client A (2)”.");
    expect(await ws.tree()).toEqual(before);
    await userEvent.click(buttonIn(question(), "Cancel"));
    expect(question()).toBeFalsy();
    expect(await ws.tree()).toEqual(before);

    await userEvent.click(buttonIn(dialog()!.querySelector(".trash-item"), "Restore"));
    await expect.poll(() => question()).toBeTruthy();
    // Its button has focus: Enter restores (it used to close Trash).
    expect(document.activeElement).toBe(buttonIn(question(), "Restore as “Client A (2)”"));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()?.querySelector('[role="status"]')?.textContent).toBe("“Projects/Client A” is back. Back as “Client A (2)”.");
    expect(await filesOutsideTrash()).toEqual([
      "Archive/Old.md",
      "Notes.md",
      "Projects.md",
      "Projects/Client A (2).md",
      "Projects/Client A (2)/Brief.md",
      "Projects/Client A (2)/_assets/photo.png",
      "Projects/Client A.md",
    ]);
    expect(await ws.read("Projects/Client A (2).md")).toMatch(/title: "Client A"/);
  });

  test("entries the app didn't put there are listed one by one", async () => {
    await act(async () => root.unmount());
    await ws.dispose();
    await start({ ...FILES, ".trash/Stray.md": "stray\n", ".trash/Other/page.md": "other\n" });
    await expect.poll(() => rowTitles()).toContain("Notes");
    await openTrash();
    const items = Array.from(dialog()!.querySelectorAll(".trash-item"));
    expect(items.map((i) => i.querySelector(".trash-name")?.textContent)).toEqual(["Other/page", "Stray"]);
    expect(items[1].querySelector(".trash-meta")?.textContent).toBe("Not put there by Relievo");

    await userEvent.click(buttonIn(items[1], "Restore"));
    await expect.poll(() => ws.read("Stray.md").catch(() => null)).toBe("stray\n");
    expect(await ws.read(".trash/Other/page.md")).toBe("other\n");
  });
});

test.each<[string, () => Promise<void>]>([
  ["a click on another row", () => userEvent.click(row("Projects").querySelector(".row-title")!)],
  ["a second click on its ⋯", () => userEvent.click(row("Notes").querySelector(".row-menu")!)],
])("a menu sent away by %s doesn't leave the keyboard on its ⋯, where Space opens it again", async (_, dismiss) => {
  await start(FILES);
  await expect.poll(() => rowTitles()).toContain("Notes");
  await userEvent.click(row("Notes").querySelector(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).not.toBeNull();
  await dismiss();
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeNull();
  await new Promise((r) => setTimeout(r, 200));
  // (The row clicked has it, or nothing does.)
  expect(document.activeElement?.matches(".row-menu")).toBe(false);
  await userEvent.keyboard(" ");
  await new Promise((r) => setTimeout(r, 100));
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

describe("the menu by keyboard", () => {
  test("⋯ opens it with the first item focused; arrows move and Enter chooses", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    const menuButton = row("Notes").querySelector<HTMLButtonElement>(".row-menu")!;
    menuButton.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement?.textContent).toBe("New subpage");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Rename…");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(menuButton);

    await userEvent.keyboard("{Enter}{ArrowDown}{Enter}");
    await expect.poll(dialogTitle).toBe("Rename “Notes”");
    await enterName("Journal");
    await expect.poll(() => rowTitles()).toContain("Journal");
  });

  test("a delete's question never replaces a dialog opened while it was looked at", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
    ws.delayReads(600);
    await choose("Client A", "Move to Trash");
    await choose("Notes", "Rename…");
    await expect.poll(dialogTitle).toBe("Rename “Notes”");
    await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "", { timeout: 5000 }).toBe(
      "“Client A” wasn't deleted: another dialog was opened meanwhile. Choose Move to Trash again.",
    );
    expect(dialogTitle()).toBe("Rename “Notes”");
    expect(rowTitles()).toContain("Client A");
  });

  test("a dialog opened from the menu gives focus back to the row's ⋯ when it closes", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await choose("Notes", "Rename…");
    await expect.poll(dialogTitle).toBe("Rename “Notes”");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => dialog()).toBeNull();
    expect(document.activeElement).toBe(row("Notes").querySelector(".row-menu"));
  });

  test("Tab stays in a dialog whose buttons are all disabled while it works", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expand("Projects");
    await choose("Client A", "Move to…");
    ws.delayReads(800);
    const target = Array.from(dialog()!.querySelectorAll<HTMLButtonElement>(".move-target")).find((b) => b.firstChild?.textContent === "Notes")!;
    await userEvent.click(target);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => Array.from(dialog()?.querySelectorAll("button") ?? []).every((b) => b.disabled)).toBe(true);
    await userEvent.keyboard("{Tab}");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    await expect.poll(() => dialog(), { timeout: 5000 }).toBeNull();
  });
});

describe("a read-only workspace", () => {
  test("offers no page actions", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "0.10"}\n' });
    await expect.poll(() => rowTitles()).toContain("Notes");
    await expect.poll(() => host.querySelector(".read-only")).not.toBeNull();
    expect(host.querySelector('.sidebar button[aria-label="New page"]')).toBeNull();
    expect(host.querySelectorAll(".row-menu")).toHaveLength(0);
    expect(Array.from(host.querySelectorAll(".sidebar button"), (b) => b.textContent)).not.toContain("Trash…");
    // The rest of the sidebar is there.
    expect(Array.from(host.querySelectorAll(".sidebar button"), (b) => b.textContent)).toContain("Change folder…");
  });
});

// FORMAT "Names that aren't portable", in the whole app.
describe("a page whose name isn't portable", () => {
  const QUESTION = {
    "What?.md": "A question, with [its child](What%3F/Child.md).\n",
    "What?/Child.md": "[up](../What?.md)\n",
    "What?/_assets/p.png": "not really a png",
    "Linker.md": "[a](What?.md), [b](./What?.md#Goals), [c](What%3F.md) and [[What?]] and ![i](What?/_assets/p.png).\n",
    "Plain.md": "Nothing to say.\n",
  };

  const open = async (title: string, text: string) => {
    await expect.poll(rowTitles).toContain(title);
    await openRow(title, text);
  };
  const note = () => host.querySelector<HTMLElement>(".portable-note");
  const noteButtons = () => Array.from(note()?.querySelectorAll("button") ?? []).map((b) => b.textContent);
  const rename = async (label: string) => {
    await expect.poll(noteButtons).toEqual([label]);
    await userEvent.click(buttonIn(note(), label));
  };

  test("says why and offers the new name; opening and showing it writes nothing", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(note).not.toBeNull();
    expect(note()!.textContent).toContain("This page's file name has a “?” in it, and some programs can't open a link to such a name.");
    expect(noteButtons()).toEqual(["Rename to “What”"]);
    await new Promise((r) => setTimeout(r, 700));
    expect(ws.writes()).toEqual([]);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
    expect(await ws.read("What?.md")).toBe(QUESTION["What?.md"]);
  });

  test("is gone on another page, and back on it", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(note).not.toBeNull();
    await open("Plain", "Nothing to say");
    await expect.poll(note).toBeNull();
    await open("What?", "A question");
    await expect.poll(note).not.toBeNull();
  });

  test("Rename: title: keeps the old name, every link follows, and the page opens at its new place", async () => {
    await start({ ...QUESTION, ".notebook-root.md": "---\norder:\n  - \"What?\"\n  - Plain\n---\n" });
    await open("What?", "A question");
    await rename("Rename to “What”");

    // The order is written last: the pages' new texts are on disk by then.
    await expect.poll(() => ws.read(".notebook-root.md")).toBe('---\norder:\n  - "What"\n  - Plain\n---\n');
    expect(await ws.read("What.md")).toBe('---\ntitle: "What?"\n---\nA question, with [its child](./What/Child.md).\n');
    expect(await ws.read("Linker.md")).toBe("[a](./What.md), [b](./What.md#Goals), [c](./What.md) and [[What]] and ![i](./What/_assets/p.png).\n");
    expect(await ws.read("What/Child.md")).toBe("[up](../What.md)\n");
    expect(await ws.read("What/_assets/p.png")).toBe("not really a png");
    expect((await filesOutsideTrash()).filter((f) => f.includes("?"))).toEqual([]);

    // Open at its new place, under the title it had, with no note.
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("What?");
    await expect.poll(editorText).toContain("A question");
    await expect.poll(note).toBeNull();
    await expect.poll(() => rowTitles()).toContain("What?");
    expect(row("What?").classList.contains("active")).toBe(true);
    // The button it was clicked on is gone: focus goes to the row's menu, as after any rename.
    await expect.poll(() => document.activeElement === row("What?").querySelector(".row-menu")).toBe(true);
    // Nothing more to write on its own.
    const writes = ws.writes().length;
    await new Promise((r) => setTimeout(r, 700));
    expect(ws.writes().length).toBe(writes);
  });

  test.each([
    ["File #1", "File 1", "#"],
    ["a^b", "ab", "^"],
    ["A[1]", "A(1)", "[ ]"],
    ["a|b", "a-b", "|"],
  ])("%s: the same, Rename gives %s", async (name, renamed, holds) => {
    await start({ [`${name}.md`]: "Body.\n", "Plain.md": "x\n" });
    await open(name, "Body");
    await expect.poll(note).not.toBeNull();
    expect(note()!.textContent).toContain(`file name has ${holds.includes(" ") ? "" : "a "}${holds.split(" ").map((c) => `“${c}”`).join(" and ")} in it`);
    await rename(`Rename to “${renamed}”`);
    await expect.poll(() => ws.read(`${renamed}.md`).catch(() => null)).toBe(`---\ntitle: ${JSON.stringify(name)}\n---\nBody.\n`);
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(name);
    await expect.poll(note).toBeNull();
  });

  test("an edit typed just before is saved first, and comes along", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
    const box = p.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard(" Typed.");
    await rename("Rename to “What”");
    await expect.poll(() => ws.read("What.md").catch(() => null)).toContain("Typed.");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("What?");
    await expect.poll(editorText).toContain("Typed.");
  });

  test.each([
    ["by a page", { "What.md": "Taken.\n" }],
    ["by a folder", { "What/Other.md": "Taken.\n" }],
    ["in another letter case", { "WHAT.md": "Taken.\n" }],
  ])("that name taken %s: the note says so, with no button, and nothing changes", async (_, taken) => {
    await start({ "What?.md": "A question.\n", ...taken });
    await open("What?", "A question");
    await expect.poll(() => note()?.textContent ?? "").toContain("It can't be renamed to “What”: another page or folder here has that name.");
    expect(noteButtons()).toEqual([]);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
    expect(await ws.read("What?.md")).toBe("A question.\n");
  });

  test("taken after the sidebar listed it: the click changes nothing, and the note says so", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    await ws.writeOutside("What.md", "Came from elsewhere.\n");
    await rename("Rename to “What”");
    await expect.poll(() => note()?.textContent ?? "").toContain("another page or folder here has that name");
    await expect.poll(noteButtons).toEqual([]);
    expect(await ws.read("What?.md")).toBe(QUESTION["What?.md"]);
    expect(await ws.read("What.md")).toBe("Came from elsewhere.\n");
    expect(await ws.read("Linker.md")).toBe(QUESTION["Linker.md"]);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
    expect(host.querySelector(".page-title")?.textContent).toBe("What?");
  });

  test("freed again, the next listing offers it again", async () => {
    await start({ "What?.md": "A question.\n", "What.md": "Taken.\n" });
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual([]);
    await choose("What", "Rename…");
    await enterName("Free");
    await expect.poll(dialog).toBeNull();
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
  });

  test("what stops it part way is said on the page, which opens again where it was", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    // Another device marked the workspace newer: every change is refused now.
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.99"}\n');
    await rename("Rename to “What”");
    await expect.poll(() => note()?.querySelector(".error")?.textContent ?? "").not.toBe("");
    expect(host.querySelector(".page-title")?.textContent).toBe("What?");
    await expect.poll(editorText).toContain("A question");
    expect(await ws.read("What?.md")).toBe(QUESTION["What?.md"]);
    expect(await ws.read("Linker.md")).toBe(QUESTION["Linker.md"]);
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.9"}\n');
    await rename("Rename to “What”");
    await expect.poll(() => ws.read("What.md").catch(() => null)).toContain("A question");
  });

  describe("what stopped the last try is said only while it holds", () => {
    const problem = () => note()?.querySelector(".error")?.textContent ?? null;

    /** A page with edits that can't be saved: changed outside, then typed in. */
    async function inConflict() {
      await start(QUESTION);
      await open("What?", "A question");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
      const box = p.getBoundingClientRect();
      await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
      await new Promise((r) => setTimeout(r, 50));
      await ws.writeOutside("What?.md", "Changed outside.\n");
      await userEvent.keyboard("!");
      await expect.poll(() => buttonIn(host, "Keep mine"), { timeout: 4000 }).toBeTruthy();
      // The note gives way to the bar: this is a click made just before it came.
      expect(note()!.getClientRects()).toHaveLength(0);
      buttonIn(note(), "Rename to “What”").click();
      await expect.poll(problem).toBe("The open page has edits that can't be saved yet, so nothing was changed.");
    }

    test("edits that couldn't be saved: gone once Keep mine has saved them", async () => {
      await inConflict();
      await userEvent.click(buttonIn(host, "Keep mine"));
      await expect.poll(problem, { timeout: 4000 }).toBeNull();
      expect(noteButtons()).toEqual(["Rename to “What”"]);
      // Nor does it come back later.
      await open("Plain", "Nothing to say");
      await open("What?", "A question");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      expect(problem()).toBeNull();
    });

    test("edits that couldn't be saved: gone once they are dropped for the other version", async () => {
      await inConflict();
      await userEvent.click(buttonIn(host, "Use the other version"));
      await expect.poll(editorText, { timeout: 4000 }).toContain("Changed outside");
      expect(problem()).toBeNull();
    });

    test("they stay while they still can't be saved", async () => {
      await inConflict();
      await new Promise((r) => setTimeout(r, 300));
      expect(problem()).toBe("The open page has edits that can't be saved yet, so nothing was changed.");
    });

    test("a name taken since the listing: a freed name shows the button, with no error", async () => {
      await start({ "What?.md": "A question.\n", "Plain.md": "Nothing to say.\n" });
      await open("What?", "A question");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      await ws.writeOutside("What.md", "Taken.\n");
      await rename("Rename to “What”");
      await expect.poll(noteButtons).toEqual([]);
      await expect.poll(() => note()?.textContent ?? "").toContain("It can't be renamed to “What”");

      await choose("What", "Move to Trash");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      expect(problem()).toBeNull();
    });

    test("anything else: gone once the person has left the page", async () => {
      await start(QUESTION);
      await open("What?", "A question");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      await ws.writeOutside(".notebook-app/format.json", '{"format": "0.99"}\n');
      await rename("Rename to “What”");
      await expect.poll(problem).not.toBeNull();
      await ws.writeOutside(".notebook-app/format.json", '{"format": "0.9"}\n');

      await open("What?", "A question");
      expect(problem()).not.toBeNull();
      await open("Plain", "Nothing to say");
      await open("What?", "A question");
      await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
      expect(problem()).toBeNull();
    });
  });

  test("a name that would become _assets is said, with no button", async () => {
    await start({ "_assets?.md": "Odd.\n" });
    await open("_assets?", "Odd");
    await expect.poll(() => note()?.textContent ?? "").toContain("It can't be renamed to “_assets”: that name is kept for a page's images and files.");
    expect(noteButtons()).toEqual([]);
  });

  test("a title: that is an ordinary property is replaced only after asking; Cancel changes nothing", async () => {
    const page = '---\ntitle: "Something else"\n---\nA question.\n';
    await start({ "What?.md": page });
    await open("What?", "A question");
    await rename("Rename to “What”");
    await expect.poll(dialogTitle).toBe("Replace its title: property?");
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("What?.md")).toBe(page);
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);

    await rename("Rename to “What”");
    await expect.poll(dialogTitle).toBe("Replace its title: property?");
    await userEvent.click(buttonIn(dialog(), "Replace"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("What.md").catch(() => null)).toBe('---\ntitle: "What?"\n---\nA question.\n');
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("What?");
  });

  test("while it runs, its button can't be pressed again", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    ws.delayListings(300);
    await userEvent.click(buttonIn(note(), "Rename to “What”"));
    await expect.poll(() => buttonIn(note(), "Rename to “What”").disabled).toBe(true);
    await expect.poll(() => ws.read("What.md").catch(() => null)).toContain("A question");
    await expect.poll(note).toBeNull();
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toHaveLength(1);
  });

  test("Change folder… while it runs: a page of that name in the next folder starts afresh", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    await ws.pickOther({ "What?.md": "In the other folder.\n" });
    ws.delayListings(300);
    await userEvent.click(buttonIn(note(), "Rename to “What”"));
    await userEvent.click(buttonIn(host, "Change folder…"));
    await expect.poll(() => rowTitles()).toEqual(["What?"]);
    await open("What?", "In the other folder");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    expect(buttonIn(note(), "Rename to “What”").disabled).toBe(false);
    expect(await ws.read("What?.md")).toBe(QUESTION["What?.md"]);
  });

  test("Change folder… cancelled while it runs: the page it closed opens at its new place", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    ws.delayMoves(400);
    ws.delayPicks(900);
    ws.cancelNextPick();
    await userEvent.click(buttonIn(note(), "Rename to “What”"));
    // (Its title stays while it is closed.)
    await expect.poll(() => host.querySelector(".page-editor")).toBeNull();
    await userEvent.click(buttonIn(host, "Change folder…"));
    await expect.poll(() => ws.read("What.md").catch(() => null), { timeout: 4000 }).toContain("A question");
    await expect.poll(() => host.querySelector(".page-title")?.textContent ?? null, { timeout: 4000 }).toBe("What?");
    await expect.poll(editorText).toContain("A question");
    expect(row("What?").classList.contains("active")).toBe(true);
  });

  test("its question never replaces a dialog opened while it was looked at", async () => {
    const page = '---\ntitle: "Something else"\n---\nA question.\n';
    await start({ "What?.md": page });
    await open("What?", "A question");
    await expect.poll(noteButtons).toEqual(["Rename to “What”"]);
    ws.delayListings(300);
    await userEvent.click(buttonIn(note(), "Rename to “What”"));
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(dialogTitle).toBe("New page");
    await expect.poll(() => note()?.querySelector(".error")?.textContent ?? "", { timeout: 4000 }).toContain("another dialog was opened");
    expect(dialogTitle()).toBe("New page");
    expect(await ws.read("What?.md")).toBe(page);
  });

  test("a title: that already says the old name isn't asked about", async () => {
    await start({ "What?.md": '---\ntitle: "What?"\n---\nA question.\n' });
    await open("What?", "A question");
    await rename("Rename to “What”");
    await expect.poll(() => ws.read("What.md").catch(() => null)).toBe('---\ntitle: "What?"\n---\nA question.\n');
    expect(dialog()).toBeNull();
  });

  test.each(["Q1:Q2", "R&D (v2) 50%", "a*b"])("%s, named with other characters, gets no note", async (name) => {
    await start({ [`${name}.md`]: "Body.\n" });
    await open(name, "Body");
    await new Promise((r) => setTimeout(r, 300));
    expect(note()).toBeNull();
  });

  test("a read-only workspace gets no note", async () => {
    await start({ ...QUESTION, ".notebook-app/format.json": '{"format": "0.99"}\n' });
    await expect.poll(() => host.querySelector(".read-only")).not.toBeNull();
    await expect.poll(rowTitles).toContain("What?");
    await userEvent.click(row("What?").querySelector(".row-title")!);
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("What?");
    await expect.poll(editorText).toContain("A question");
    expect(note()).toBeNull();
    expect(ws.writes()).toEqual([]);
  });

  test("a workspace that turns read-only takes it away", async () => {
    await start(QUESTION);
    await open("What?", "A question");
    await expect.poll(note).not.toBeNull();
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.99"}\n');
    const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
    const box = p.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    await expect.poll(note, { timeout: 4000 }).toBeNull();
  });
});

// The review of safe-renames (2026-11-24): a journal that finishing kept (it
// stopped, or couldn't read it) was replaced by the next rename, move, restore
// or reorder. Now nothing else runs until it is finished or the person leaves
// it unfinished; the banner says exactly what happened and offers both.
describe("a rename or move that couldn't be finished after a crash", () => {
  const STOPPED = {
    moved: 0,
    written: 0,
    skipped: [],
    unreadable: null,
    stoppedAt: "Projects/Client A → Projects/Client X: both are there",
    moves: 2,
    writes: 3,
    movedBefore: 1,
    writtenBefore: 0,
    putBack: [],
    notPutBack: [],
    backUnderOldName: [],
  };
  /** The banner comes a moment before the list of pages: a test that opens a page
   * from the list waits for that too. */
  const startListed: typeof start = async (...args) => {
    await start(...args);
    await expect.poll(rowTitles).toContain("Notes");
  };
  const banner = () => host.querySelector<HTMLElement>(".journal-kept");
  const opsNote = () => host.querySelector(".ops-note")?.textContent ?? "";

  test("a banner says what's in its way; renames wait; Leave it unfinished lets them go on", async () => {
    await startListed(FILES, async (bridge) => {
      bridge.setJournalNote(STOPPED);
      bridge.keepJournal([]);
    });
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("couldn't be finished");
    const said = banner()!.textContent!;
    expect(said).toContain("Projects/Client A → Projects/Client X: both are there");
    expect(said).toContain("1 of its 2 moves");
    expect(said).toContain("none of its 3 page writes");
    expect(said).toContain("finishing changed nothing");

    const before = await ws.tree();
    await choose("Notes", "Rename…");
    await enterName("Journal");
    await expect.poll(() => dialogText()).toContain("isn't finished");
    expect(await ws.tree()).toEqual(before);
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(() => dialog()).toBeNull();

    await userEvent.click(buttonIn(banner(), "Leave it unfinished"));
    await expect.poll(() => banner()).toBeNull();
    expect(opsNote()).toContain("left unfinished");
    expect(opsNote()).toContain("ws.left-1764547200.json");
    expect(ws.calls.filter((c) => c.cmd === "set_aside_journal")).toHaveLength(1);
    await choose("Notes", "Rename…");
    await enterName("Journal");
    await expect.poll(() => rowTitles()).toContain("Journal");
  });

  // The review of journal-fixes (2026-12-01): the note is handed over once,
  // so after a reload (or when it never got to the window) renames were
  // refused pointing to a banner that wasn't there.
  test("with no note handed over (a reload), the banner comes from what Rust finds", async () => {
    await startListed(FILES, async (bridge) => bridge.keepJournal([], undefined, { ...STOPPED, onlyLooked: true, kept: true }));
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("isn't finished: Projects/Client A → Projects/Client X: both are there");
    expect(buttonIn(banner(), "Try again")).toBeTruthy();
    expect(buttonIn(banner(), "Leave it unfinished")).toBeTruthy();
  });

  test("a rename refused for a record no banner is up for brings the banner up", async () => {
    await startListed(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    expect(banner()).toBeNull();
    ws.keepJournal([], undefined, { ...STOPPED, onlyLooked: true, kept: true });
    const before = await ws.tree();
    await choose("Notes", "Rename…");
    await enterName("Journal");
    await expect.poll(() => dialogText()).toContain("isn't finished");
    await expect.poll(() => banner()?.textContent ?? "").toContain("both are there");
    expect(await ws.tree()).toEqual(before);
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await userEvent.click(buttonIn(banner(), "Leave it unfinished"));
    await expect.poll(() => banner()).toBeNull();
    await choose("Notes", "Rename…");
    await enterName("Journal");
    await expect.poll(() => rowTitles()).toContain("Journal");
  });

  test("Try again: still in its way, then finished", async () => {
    const later = { ...STOPPED, stoppedAt: "Projects/Client A → Projects/Client X: neither is there" };
    const done = { ...STOPPED, stoppedAt: null, moved: 1, written: 3 };
    await startListed(FILES, async (bridge) => {
      bridge.setJournalNote(STOPPED);
      bridge.keepJournal([later, done]);
    });
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("both are there");
    await userEvent.click(buttonIn(banner(), "Try again"));
    await expect.poll(() => banner()?.textContent ?? "").toContain("neither is there");
    await userEvent.click(buttonIn(banner(), "Try again"));
    await expect.poll(() => banner()).toBeNull();
    expect(opsNote()).toContain("was finished, so its links work");
    expect(ws.calls.filter((c) => c.cmd === "retry_journal")).toHaveLength(2);
  });

  // The night run's nits (2026-12-01): Rust refuses an operation planned on
  // another folder (opened meanwhile) for that before it looks for a kept
  // journal, and the app drops that refusal silently; the bridge refused for
  // the journal first, so a test would have shown a note the app doesn't.
  test("the bridge refuses an operation planned on another folder for that first, as Rust does", async () => {
    await startListed(FILES, async (bridge) => bridge.keepJournal([]));
    const elsewhere = (cmd: string, args: Record<string, unknown>) => invoke(cmd, { workspace: "/elsewhere", ...args }).catch((e: unknown) => e);
    const writes = [{ path: "Notes.md", text: "x\n", expectedHash: "" }];
    expect(await elsewhere("move_pages", { moves: [], writes })).toEqual({ kind: "workspaceChanged" });
    expect(await elsewhere("restore_pages", { moves: [], writes: [] })).toEqual({ kind: "workspaceChanged" });
    expect(await elsewhere("create_page", { path: "New.md", text: "", writes })).toEqual({ kind: "workspaceChanged" });
    expect(await invoke("move_pages", { workspace: ws.root, moves: [], writes }).catch((e: unknown) => e)).toEqual({ kind: "unfinished" });
  });

  // The review of night2-nits: a reorder's record (no moves; Rust's shape in
  // `a_new_file_the_disk_refuses_or_a_page_that_can_t_be_read…`) is said as
  // one, in the banner and once left unfinished.
  test("a reorder's record is said as one, in the banner and once left unfinished", async () => {
    const reorder = { moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: null, moves: 0, writes: 1, movedBefore: 0, writtenBefore: 0, onlyLooked: true, kept: true, toWrite: [".notebook-root.md"] };
    await startListed(FILES, async (bridge) => bridge.keepJournal([], undefined, reorder));
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("A reorder or rename that stopped half way");
    expect(banner()!.textContent).toContain("“.notebook-root.md”");
    await userEvent.click(buttonIn(banner(), "Leave it unfinished"));
    await expect.poll(() => banner()).toBeNull();
    expect(opsNote()).toContain("The reorder or rename that stopped half way was left unfinished");
    expect(opsNote()).toContain("no page was moved, so no link is broken");
  });

  // The review of night2-nits: a page a kept record's move still needs, sent
  // to .trash/, stopped every Try again at that move. Rust now refuses such a
  // delete (`a_delete_that_takes_what_a_kept_journal_still_needs_is_refused`);
  // any other delete goes, what is in a move's way included.
  test("a delete that takes what the record still needs is refused and says why; another delete goes", async () => {
    const status = { ...STOPPED, stoppedAt: null, onlyLooked: true, kept: true };
    await startListed(FILES, async (bridge) => bridge.keepJournal([], undefined, status, ["Projects/Client A.md", "Projects/Client A"]));
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("isn't finished yet");
    await expand("Projects");
    const before = await ws.tree();
    await choose("Client A", "Move to Trash");
    await expect.poll(dialogTitle).toBe("Move “Client A” to the Trash?");
    await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(() => `${dialogText()} ${opsNote()}`).toContain("isn't finished, so nothing was changed");
    expect(await ws.tree()).toEqual(before);
    if (dialog()) await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(() => dialog()).toBeNull();

    await expand("Archive");
    await choose("Old", "Move to Trash");
    await expect.poll(() => ws.list(`${DELETED}/Archive`, { missingOk: true })).toEqual(["Old.md"]);
    expect(banner()).not.toBeNull();
  });

  // The review of night2-nits: in a workspace open read-only, Rust refuses
  // each of these for that before it looks for a kept journal
  // (`a_journal_kept_after_a_stopped_finish_is_never_replaced…` in
  // pageops.rs); the bridge answered `unfinished` first.
  test("the bridge refuses an operation in a workspace open read-only for that first, as Rust does", async () => {
    await startListed({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}\n' }, async (bridge) => bridge.keepJournal([]));
    const here = (cmd: string, args: Record<string, unknown>) => invoke(cmd, { workspace: ws.root, ...args }).catch((e: unknown) => e);
    const writes = [{ path: "Notes.md", text: "x\n", expectedHash: "" }];
    const readOnly = { kind: "readOnly", format: "99.0" };
    expect(await here("move_pages", { moves: [], writes })).toEqual(readOnly);
    expect(await here("restore_pages", { moves: [], writes: [] })).toEqual(readOnly);
    expect(await here("create_page", { path: "New.md", text: "", writes })).toEqual(readOnly);
  });

  // The night run's nits (2026-12-01): finishing may move or rewrite the open
  // page, so Try again saves and closes it first and opens it again after;
  // nothing checked that.
  test("Try again saves and closes the open page first, and opens it again after", async () => {
    const done = { ...STOPPED, stoppedAt: null, moved: 1, written: 3 };
    await startListed(FILES, async (bridge) => {
      bridge.setJournalNote(STOPPED);
      bridge.keepJournal([done]);
    });
    await expect.poll(() => banner()?.textContent ?? "", { timeout: 4000 }).toContain("both are there");
    await openRow("Projects", "Projects overview.");
    const p = host.querySelector<HTMLElement>(".ProseMirror p")!;
    const box = p.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    await expect.poll(editorText).toContain("Projects overview.!");
    const from = ws.calls.length;
    await userEvent.click(buttonIn(banner(), "Try again"));
    await expect.poll(() => banner()).toBeNull();
    const calls = () => ws.calls.slice(from).map((c) => (c.args?.path ? `${c.cmd} ${String(c.args.path)}` : c.cmd));
    // Opened again: read once more after finishing.
    await expect.poll(() => calls().slice(calls().indexOf("retry_journal") + 1)).toContain("read_page Projects.md");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Projects");
    expect(await ws.read("Projects.md")).toBe("Projects overview.!\n");
    expect(editorText()).toContain("Projects overview.!");
  });
});

// Gate review, 2026-12-22 (gate1-window.md, findings 2, 5 and 7).
describe("typing right after making a page", () => {
  const ways: Record<string, { make: () => Promise<void>; file: string }> = {
    "New subpage": {
      make: async () => {
        await choose("Notes", "New subpage");
        await enterName("Ideas");
      },
      file: "Notes/Ideas.md",
    },
    "+": {
      make: async () => {
        await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
        await enterName("Ideas");
      },
      file: "Ideas.md",
    },
  };

  async function makeAndType(way: string): Promise<string[]> {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    const before = await filesOutsideTrash();
    await ways[way].make();
    await expect.poll(() => dialog()).toBeNull();
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Ideas");
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
    // The moment it takes to see the page and start.
    await new Promise((r) => setTimeout(r, 250));
    await userEvent.keyboard("Buy milk{Enter}Call mom{Enter}");
    await new Promise((r) => setTimeout(r, 1500));
    return (await filesOutsideTrash()).filter((file) => !before.includes(file));
  }

  test("New subpage: no menu opens and no other page is made", async () => {
    const made = await makeAndType("New subpage");
    expect(made).toEqual(["Notes/Ideas.md"]);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(dialog()).toBeNull();
  });

  test.each(Object.keys(ways))("%s: it is the new page's text", async (way) => {
    await makeAndType(way);
    expect(await ws.read(ways[way].file)).toBe("Buy milk\n\nCall mom\n");
  });
});

// The owner's answer to the gate review (2026-12-22): after a rename the focus goes
// back to where it was. (With nothing focused before, it goes to the row's "⋯":
// "focus goes to the renamed row's menu button" above.)
describe("the page keeps the keyboard, and the caret its place", () => {
  const LONG = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}.`).join("\n\n") + "\n";
  const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
  const typedAt = (n: number) => LONG.replace(`Line ${n}.\n`, `Line ${n}.!?\n`);
  const lineInView = (n: number) => {
    const line = Array.from(host.querySelectorAll(".ProseMirror p")).find((p) => p.textContent?.startsWith(`Line ${n}.`))!;
    const [box, view] = [line.getBoundingClientRect(), pane().getBoundingClientRect()];
    return box.top >= view.top && box.bottom <= view.bottom;
  };
  /** Opens Long and types "!" at the end of its line 60; more is typed after `then`. */
  async function writingInLong(then: () => Promise<void>) {
    await start({ ...FILES, "Long.md": LONG, "Loose.md": "Nothing links here.\n" });
    await expect.poll(() => rowTitles()).toContain("Long");
    await openRow("Long", "Line 1.");
    const line = Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror p")).find((p) => p.textContent === "Line 60.")!;
    line.scrollIntoView({ block: "center" });
    const box = line.getBoundingClientRect();
    await userEvent.click(line, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    await then();
    await expect.poll(dialog).toBeNull();
    // The moment it takes to see it is done.
    await new Promise((r) => setTimeout(r, 250));
    // Looked at too: WebKit puts a plain character where the caret was even when
    // the focus is gone, while Enter's and ⌘Z's own handlers no longer hear them.
    expect(host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("?");
    expect(host.querySelector('[role="menu"]')).toBeNull();
  }
  const cancel = async () => {
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    await userEvent.keyboard("{Escape}");
  };

  test("when it is renamed", async () => {
    await writingInLong(async () => {
      await choose("Long", "Rename…");
      await enterName("Longer");
      await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Longer");
    });
    await expect.poll(() => ws.read("Longer.md")).toBe(typedAt(60));
    expect(lineInView(60)).toBe(true);
  });

  test("when it is renamed and a link in it, before the caret, gets longer with it", async () => {
    await start({ "Hub.md": "See [[Hub/Child]] first.\n\nThen this line.\n", "Hub/Child.md": "x\n" });
    await expect.poll(() => rowTitles()).toContain("Hub");
    await openRow("Hub", "Then this line.");
    const line = Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror p")).find((p) => p.textContent === "Then this line.")!;
    const box = line.getBoundingClientRect();
    await userEvent.click(line, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{ArrowLeft}");
    await choose("Hub", "Rename…");
    await enterName("A longer name");
    await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("A longer name");
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => host.querySelector(".ProseMirror")!.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("!");
    await expect.poll(() => ws.read("A longer name.md")).toBe("See [[A longer name/Child]] first.\n\nThen this line!.\n");
  });

  test.each<[string, () => Promise<void>]>([
    [
      "another page is renamed",
      async () => {
        await choose("Notes", "Rename…");
        await enterName("Journal");
        await expect.poll(() => rowTitles()).toContain("Journal");
      },
    ],
    [
      "another page is deleted",
      async () => {
        await choose("Loose", "Move to Trash");
        await expect.poll(() => rowTitles()).not.toContain("Loose");
      },
    ],
    [
      "a rename is cancelled",
      async () => {
        await choose("Notes", "Rename…");
        await cancel();
      },
    ],
    [
      "a row's menu is closed with Escape",
      async () => {
        await userEvent.click(row("Notes").querySelector(".row-menu")!);
        await expect.poll(() => host.querySelector('[role="menu"]')).not.toBeNull();
        await userEvent.keyboard("{Escape}");
      },
    ],
    [
      "a row's menu is closed with its ⋯",
      async () => {
        await userEvent.click(row("Notes").querySelector(".row-menu")!);
        await expect.poll(() => host.querySelector('[role="menu"]')).not.toBeNull();
        await userEvent.click(row("Notes").querySelector(".row-menu")!);
        await expect.poll(() => host.querySelector('[role="menu"]')).toBeNull();
      },
    ],
    [
      "a new page is cancelled",
      async () => {
        await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
        await cancel();
      },
    ],
    [
      "the sidebar is refreshed and a branch expanded",
      async () => {
        await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="Refresh"]')!);
        await expand("Projects");
      },
    ],
  ])("when %s", async (_, then) => {
    await writingInLong(then);
    await expect.poll(() => ws.read("Long.md")).toBe(typedAt(60));
    expect(lineInView(60)).toBe(true);
  });
});

test("while the folder is still being listed, nothing says it has no pages", async () => {
  await start(FILES, async (bridge) => bridge.delayListings(800));
  await expect.poll(() => host.querySelector(".sidebar")).toBeTruthy();
  expect(rowTitles()).toEqual([]);
  expect(host.textContent).not.toContain("No pages here yet.");
});

// Each operation reads every page first (BB-11's question needs their links), so
// in a big notebook, or one iCloud has to download, it takes a while.
describe("an operation that takes a while says it is working", () => {
  const shown = () => host.textContent ?? "";

  test("New page", async () => {
    await start(FILES);
    await expect.poll(() => rowTitles()).toContain("Notes");
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    await userEvent.fill(nameField()!, "Ideas");
    const before = shown();
    ws.delayReads(600);
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 1000));
    const [done, during] = [ws.calls.some((c) => c.cmd === "create_page"), shown()];
    // It ends before anything is judged, not in the next test's workspace.
    ws.delayReads(0);
    await expect.poll(() => ws.calls.some((c) => c.cmd === "create_page"), { timeout: 5000 }).toBe(true);
    expect(done).toBe(false);
    expect(during).not.toBe(before);
  });

  test("Move to Trash of a page nothing links to", async () => {
    await start({ ...FILES, "Lonely.md": "Alone.\n" });
    await expect.poll(() => rowTitles()).toContain("Lonely");
    const before = shown();
    ws.delayReads(600);
    await choose("Lonely", "Move to Trash");
    await new Promise((r) => setTimeout(r, 1000));
    const [done, during] = [ws.calls.some((c) => c.cmd === "move_to_trash"), shown()];
    // It ends before anything is judged, not in the next test's workspace.
    ws.delayReads(0);
    await expect.poll(() => ws.calls.some((c) => c.cmd === "move_to_trash"), { timeout: 5000 }).toBe(true);
    expect(done).toBe(false);
    expect(during).not.toBe(before);
  });
});

test("a slow listing says pages are being looked for, and only a folder without any says so", async () => {
  await start({}, async (bridge) => bridge.delayListings(800));
  const sidebar = () => host.querySelector(".tree")?.textContent ?? "";
  await expect.poll(sidebar, { timeout: 700 }).toBe("Looking for pages…");
  await expect.poll(() => host.querySelector(".empty-state p")?.textContent, { timeout: 3000 }).toBe("No pages here yet.");
  expect(sidebar()).toBe("");
  // The way forward is under it, not only in the corner.
  await userEvent.click(buttonIn(host.querySelector(".empty-state"), "New page"));
  await enterName("First");
  await expect.poll(() => host.querySelector(".page-title")?.textContent, { timeout: 4000 }).toBe("First");
});

test("an operation says it is working only while it does, and a quick one not at all", async () => {
  await start(FILES);
  await expect.poll(() => rowTitles()).toContain("Notes");
  const seen = new Set<string>();
  const watch = new MutationObserver(() => host.querySelectorAll(".working-note, .dialog-working").forEach((el) => seen.add(el.className)));
  watch.observe(host, { childList: true, subtree: true });
  const reorder = async (moved: string, before: string) => {
    const [from, to] = [row(moved), row(before)].map((r) => r.querySelector(".row-title")!);
    await userEvent.dragAndDrop(from, to, { targetPosition: { x: 20, y: 2 } });
  };
  const started = performance.now();
  await reorder("Projects", "Archive");
  await expect.poll(() => rowTitles()[0]).toBe("Projects");
  // (On a machine too busy for a quick one, there is nothing to judge.)
  if (performance.now() - started < SLOW_MS) expect([...seen]).toEqual([]);
  ws.delayReads(200);
  await reorder("Notes", "Projects");
  await expect.poll(() => host.querySelector(".working-note")?.textContent).toBe("Working…");
  await expect.poll(() => rowTitles()[0], { timeout: 5000 }).toBe("Notes");
  await expect.poll(() => host.querySelector(".working-note")).toBeNull();
  watch.disconnect();
});

test("a branch the person collapsed stays collapsed when the window gets the focus again", async () => {
  await start(FILES);
  await expect.poll(() => rowTitles()).toContain("Projects");
  await expand("Projects");
  await expand("Client A");
  await openRow("Brief", "The brief.");
  await userEvent.click(row("Projects").querySelector<HTMLElement>(".disclosure")!);
  await expect.poll(() => rowTitles()).not.toContain("Client A");
  const listings = () => ws.calls.filter((c) => c.cmd === "list_tree").length;
  const listed = listings();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(listings).toBeGreaterThan(listed);
  await new Promise((r) => setTimeout(r, 300));
  expect(rowTitles()).not.toContain("Client A");
});

test("nor does a rename of the collapsed page open it, though the open page is in it", async () => {
  await start(FILES);
  await expect.poll(() => rowTitles()).toContain("Projects");
  await expand("Projects");
  await expand("Client A");
  await openRow("Brief", "The brief.");
  await userEvent.click(row("Projects").querySelector<HTMLElement>(".disclosure")!);
  await expect.poll(() => rowTitles()).not.toContain("Client A");
  await choose("Projects", "Rename…");
  await enterName("Work");
  await expect.poll(() => rowTitles()).toContain("Work");
  await expect.poll(() => editorText()).toContain("The brief.");
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe("Brief");
  await new Promise((r) => setTimeout(r, 300));
  expect(rowTitles()).not.toContain("Client A");
});
