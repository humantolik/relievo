// Subpage cards and /page in the whole app, under StrictMode as main.tsx renders
// it: Restore on a missing card, and the slash menu's Page. The Rust side is the
// TypeScript copy of its commands on real files in a temp folder.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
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

async function start(files: Record<string, string>) {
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

function row(title: string): HTMLElement {
  const el = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title);
  if (!el) throw new Error(`no row ${title}; rows: ${rowTitles().join(", ")}`);
  return el;
}

const editor = () => host.querySelector(".ProseMirror") as HTMLElement;
const pageTitle = () => host.querySelector(".page-title")?.textContent ?? null;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = () => dialog()?.querySelector(".dialog-title")?.textContent ?? null;
const nameField = () => dialog()?.querySelector<HTMLInputElement>("input.dialog-input") ?? null;
const cards = () => Array.from(editor().querySelectorAll<HTMLElement>(".subpage-card"));
const card = (title: string) => cards().find((c) => c.textContent === title);

function buttonIn(scope: ParentNode | null | undefined, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function openRow(title: string) {
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(pageTitle).toBe(title);
  await expect.poll(() => editor()?.getAttribute("contenteditable")).toBe("true");
  // The page has settled once its session counts as clean.
  await new Promise((r) => setTimeout(r, 200));
}

async function choose(title: string, label: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(buttonIn(host.querySelector('[role="menu"]'), label));
}

const actionsOf = (title: string) => card(title)?.nextElementSibling;
const labels = (title: string) => Array.from(actionsOf(title)?.querySelectorAll("button") ?? []).map((b) => b.textContent);

describe("a missing card", () => {
  const FILES = {
    "Home.md": "Home.\n\n[The brief](Brief.md)\n\n[Never made](Never.md)\n",
    "Brief.md": "The brief's first line.\n",
    "Parent.md": "Parent.\n",
    "Parent/Kid.md": "The kid.\n",
    "Kids.md": "[[Kid]]\n",
    "Other.md": "Other.\n",
  };

  /** Deletes a page through its row's menu (it may ask first). */
  async function remove(title: string) {
    await choose(title, "Move to Trash");
    await new Promise((r) => setTimeout(r, 300));
    if (dialog()) await userEvent.click(buttonIn(dialog(), "Move to Trash"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(rowTitles).not.toContain(title);
  }

  test("offers Restore when the trash has its page, and only Remove card otherwise", async () => {
    await start(FILES);
    await remove("Brief");
    await openRow("Home");
    await expect.poll(() => labels("The brief")).toEqual(["Restore", "Remove card"]);
    expect(labels("Never made")).toEqual(["Remove card"]);
    expect(card("The brief")!.dataset.cardLine).toBe("Page not found");
    expect(ws.writes()).toEqual([]);
  });

  test("Restore brings the page back, and the card works again, with nothing else changed", async () => {
    await start(FILES);
    await remove("Brief");
    await openRow("Home");
    const home = await ws.read("Home.md");
    await expect.poll(() => labels("The brief")).toEqual(["Restore", "Remove card"]);

    expect(host.querySelector(".ops-note")?.textContent).toContain("is in the Trash now");
    await userEvent.click(buttonIn(actionsOf("The brief"), "Restore"));
    await expect.poll(async () => ws.read("Brief.md").catch(() => null)).toBe("The brief's first line.\n");
    await expect.poll(() => card("The brief")?.dataset.cardLine).toBe("The brief's first line.");
    expect(card("The brief")!.classList.contains("subpage-card-missing")).toBe(false);
    expect(actionsOf("The brief")?.classList.contains("subpage-card-actions")).toBe(false);
    expect(await ws.read("Home.md")).toBe(home);
    expect(pageTitle()).toBe("Home");
    expect(rowTitles()).toContain("Brief");

    await userEvent.click(card("The brief")!.querySelector("a")!);
    await expect.poll(pageTitle).toBe("Brief");
    // What was said of the delete isn't true any more.
    await expect.poll(() => host.querySelector(".ops-note")).toBeNull();
  });

  test("to a page named with a ?, next to one named without it: deleted, it is missing, opens nothing, and Restore brings it back", async () => {
    await start({ "Home.md": "[The question](./What?.md)\n", "What?.md": "The question's first line.\n", "What.md": "The other page.\n" });
    await openRow("Home");
    await expect.poll(() => card("The question")?.dataset.cardLine).toBe("The question's first line.");

    await remove("What?");
    await expect.poll(() => labels("The question")).toEqual(["Restore", "Remove card"]);
    expect(card("The question")!.dataset.cardLine).toBe("Page not found");

    await userEvent.click(card("The question")!.querySelector("a")!);
    await new Promise((r) => setTimeout(r, 200));
    expect(pageTitle()).toBe("Home");

    await userEvent.click(buttonIn(actionsOf("The question"), "Restore"));
    await expect.poll(async () => ws.read("What?.md").catch(() => null)).toBe("The question's first line.\n");
    await expect.poll(() => card("The question")?.dataset.cardLine).toBe("The question's first line.");
  });

  test("to a page named with a ?: a card while it is there, missing once deleted, and Restore brings it back", async () => {
    await start({ "Home.md": "[The question](./What?.md)\n", "What?.md": "The question's first line.\n" });
    await openRow("Home");
    await expect.poll(() => card("The question")?.dataset.cardLine).toBe("The question's first line.");

    await remove("What?");
    await expect.poll(() => labels("The question")).toEqual(["Restore", "Remove card"]);
    expect(card("The question")!.dataset.cardLine).toBe("Page not found");

    await userEvent.click(buttonIn(actionsOf("The question"), "Restore"));
    await expect.poll(async () => ws.read("What?.md").catch(() => null)).toBe("The question's first line.\n");
    await expect.poll(() => card("The question")?.dataset.cardLine).toBe("The question's first line.");
    expect(await ws.read("Home.md")).toBe("[The question](./What?.md)\n");

    await userEvent.click(card("The question")!.querySelector("a")!);
    await expect.poll(pageTitle).toBe("What?");
  });

  test("a wikilink to a subpage that went with its parent brings the parent back too", async () => {
    await start(FILES);
    await remove("Parent");
    await openRow("Kids");
    await expect.poll(() => labels("Kid")).toEqual(["Restore", "Remove card"]);
    await userEvent.click(buttonIn(actionsOf("Kid"), "Restore"));
    await expect.poll(async () => ws.read("Parent/Kid.md").catch(() => null)).toBe("The kid.\n");
    expect(await ws.read("Parent.md")).toBe("Parent.\n");
    await expect.poll(() => card("Kid")?.dataset.cardLine).toBe("The kid.");
  });

  test("Remove card edits this page and leaves the trash alone", async () => {
    await start(FILES);
    await remove("Brief");
    await openRow("Home");
    await expect.poll(() => labels("The brief")).toEqual(["Restore", "Remove card"]);
    const trash = (await ws.tree()).filter((f) => f.startsWith(".trash/"));
    await userEvent.click(buttonIn(actionsOf("The brief"), "Remove card"));
    await expect.poll(() => ws.read("Home.md")).toBe("Home.\n\n[Never made](Never.md)\n");
    expect((await ws.tree()).filter((f) => f.startsWith(".trash/"))).toEqual(trash);
  });

  test("a card of a page deleted while it is open turns missing, and comes back with the Trash dialog's restore", async () => {
    await start(FILES);
    await openRow("Home");
    await expect.poll(() => card("The brief")?.dataset.cardLine).toBe("The brief's first line.");
    await remove("Brief");
    await expect.poll(() => card("The brief")?.classList.contains("subpage-card-missing")).toBe(true);
    await expect.poll(() => labels("The brief")).toEqual(["Restore", "Remove card"]);

    await userEvent.click(buttonIn(host.querySelector(".sidebar-footer"), "Trash…"));
    await expect.poll(dialogTitle).toBe("Trash");
    await expect.poll(() => dialog()?.textContent).toContain("Brief");
    await userEvent.click(buttonIn(dialog(), "Restore"));
    await expect.poll(() => dialog()?.textContent).toContain("is back");
    await userEvent.click(buttonIn(dialog(), "Done"));
    await expect.poll(() => card("The brief")?.classList.contains("subpage-card-missing")).toBe(false);
  });

  describe("a dialog opened while Restore looks at the trash", () => {
    /** Home has a card of Parent, deleted with its folder; a live folder of its
     * name makes a restore ask. Restore is clicked, slowly, and Rename… opened. */
    async function restoreThenRename() {
      await start(FILES);
      await remove("Parent");
      await ws.writeOutside("Parent/Other.md", "A later page.\n");
      await ws.writeOutside("Home.md", "Home.\n\n[The parent](Parent.md)\n");
      await userEvent.click(host.querySelector<HTMLElement>('button[aria-label="Refresh"]')!);
      await openRow("Home");
      await expect.poll(() => labels("The parent")).toEqual(["Restore", "Remove card"]);
      ws.delayReads(150);
      await userEvent.click(buttonIn(actionsOf("The parent"), "Restore"));
      await choose("Other", "Rename…");
      await expect.poll(() => document.activeElement === nameField()).toBe(true);
      await userEvent.fill(nameField()!, "Half typ");
    }

    test("stays, with what was typed in it, and the note says Restore can be chosen again", async () => {
      await restoreThenRename();
      ws.delayReads(0);
      await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "", { timeout: 4000 }).toContain("wasn't restored");
      expect(host.querySelector(".ops-note")!.textContent).toContain("Restore");
      expect(dialogTitle()).toBe("Rename “Other”");
      expect(nameField()!.value).toBe("Half typ");
      expect((await ws.tree()).filter((f) => f.startsWith("Parent"))).toEqual(["Parent/Other.md"]);
    });

    test("and Restore chosen again asks, once it is closed", async () => {
      await restoreThenRename();
      ws.delayReads(0);
      await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "", { timeout: 4000 }).toContain("wasn't restored");
      await userEvent.keyboard("{Escape}");
      await expect.poll(dialog).toBeNull();
      await userEvent.click(buttonIn(actionsOf("The parent"), "Restore"));
      await expect.poll(dialogTitle).toBe("Restore as “Parent (2)”?");
    });
  });

  test("a read-only workspace offers nothing", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}\n', "Home.md": "[The brief](Gone.md)\n" });
    await userEvent.click(row("Home").querySelector(".row-title")!);
    await expect.poll(() => card("The brief")?.dataset.cardLine).toBe("Page not found");
    expect(actionsOf("The brief")?.classList.contains("subpage-card-actions") ?? false).toBe(false);
  });
});

describe("/page", () => {
  const FILES = {
    "Notes.md": "First.\n\nLast.\n",
    "Notes/Old.md": "Old.\n",
    "Projects.md": "Projects.\n",
    "Quote.md": "> Quoted.\n",
    "Other.md": "Other.\n",
  };

  const slashMenu = () => host.querySelector<HTMLElement>(".milkdown-slash-menu");
  const menuLabels = () => Array.from(slashMenu()?.querySelectorAll(".menu-group li") ?? []).map((li) => li.textContent?.trim());

  /** Puts the caret at the end of the page's last text, in a new block. */
  async function newLineAtEnd() {
    const blocks = Array.from(editor().querySelectorAll<HTMLElement>("p")).filter((p) => p.textContent);
    const block = blocks[blocks.length - 1];
    const box = block.getBoundingClientRect();
    await userEvent.click(block, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}");
  }

  /** Types `/page` where the caret is and picks the item with Enter. */
  async function choosePage() {
    await userEvent.keyboard("/page");
    await expect.poll(() => slashMenu()?.getAttribute("data-show")).toBe("true");
    await expect.poll(menuLabels).toEqual(["Page"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
  }

  async function enterName(name: string) {
    await userEvent.fill(nameField()!, name);
    await userEvent.keyboard("{Enter}");
  }

  /** The page's file once nothing is waiting to be saved. */
  const saved = async (path: string, text: string) => {
    await expect.poll(() => ws.read(path), { timeout: 4000 }).toBe(text);
  };

  test("the menu offers it", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await userEvent.keyboard("/");
    await expect.poll(() => slashMenu()?.getAttribute("data-show")).toBe("true");
    expect(menuLabels()).toContain("Page");
    await userEvent.keyboard("{Escape}");
    // Saved, so no write is left to land in the next test's workspace.
    await saved("Notes.md", "First.\n\nLast.\n\n/\n");
  });

  test("makes the subpage, puts its card at the cursor, and stays on the page", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    expect(dialogTitle()).toBe("New subpage in “Notes”");
    await enterName("Child");

    await expect.poll(dialog).toBeNull();
    await expect.poll(() => card("Child")).toBeTruthy();
    expect(await ws.read("Notes/Child.md")).toBe("");
    expect(pageTitle()).toBe("Notes");
    await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n");
    // The row is there, its parent expanded.
    expect(rowTitles()).toContain("Child");
    expect(row("Notes").querySelector(".disclosure")!.getAttribute("aria-label")).toBe("Collapse");
    // No page opened meanwhile: Back has nowhere to go.
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.disabled).toBe(true);
    // A click on the card opens it.
    await userEvent.click(card("Child")!.querySelector("a")!);
    await expect.poll(pageTitle).toBe("Child");
  });

  test("the caret goes after the card, so typing goes on there", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await enterName("Child");
    await expect.poll(() => card("Child")).toBeTruthy();
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await userEvent.keyboard("More");
    await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n\nMore\n");
  });

  test("in the middle of a page it goes between the blocks around it", async () => {
    await start(FILES);
    await openRow("Notes");
    const first = editor().querySelector("p")!;
    const box = first.getBoundingClientRect();
    await userEvent.click(first, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}");
    await choosePage();
    await enterName("Child");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\nLast.\n");
  });

  test("typing after it in the middle of a page makes a block of its own", async () => {
    await start(FILES);
    await openRow("Notes");
    const first = editor().querySelector("p")!;
    const box = first.getBoundingClientRect();
    await userEvent.click(first, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}");
    await choosePage();
    await enterName("Child");
    await expect.poll(() => card("Child")).toBeTruthy();
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await userEvent.keyboard("typed");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\ntyped\n\nLast.\n");
  });

  test("typing after it at the end of a quote stays in the quote, on a line of its own", async () => {
    await start({ ...FILES, "Quote.md": "> Quoted.\n\nLast.\n" });
    await openRow("Quote");
    const quoted = editor().querySelector("blockquote p")!;
    const box = quoted.getBoundingClientRect();
    await userEvent.click(quoted, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}");
    await choosePage();
    await enterName("Child");
    await expect.poll(() => card("Child")).toBeTruthy();
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await userEvent.keyboard("zzz");
    await saved("Quote.md", "> Quoted.\n>\n> [Child](./Quote/Child.md)\n>\n> zzz\n\nLast.\n");
  });

  test("the line it leaves for typing isn't saved while it's empty, wherever the caret goes", async () => {
    await start(FILES);
    await openRow("Notes");
    const first = editor().querySelector("p")!;
    const box = first.getBoundingClientRect();
    await userEvent.click(first, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}");
    await choosePage();
    await enterName("Child");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\nLast.\n");
    // Typed and rubbed out again: the same.
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await userEvent.keyboard("x");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\nx\n\nLast.\n");
    await userEvent.keyboard("{Backspace}");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\nLast.\n");
    // Undone and done again too: no `<br />` comes back.
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => ws.read("Notes.md"), { timeout: 4000 }).not.toContain("Child");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
    await saved("Notes.md", "First.\n\n[Child](./Notes/Child.md)\n\nLast.\n");
  });

  describe("in a table cell, what is typed after it stays in the cell", () => {
    /** The empty cell on the page, `/page` in it, then `typed`. */
    async function typedAfterIn(table: string) {
      await start({ ...FILES, "Table.md": table });
      await openRow("Table");
      const cell = Array.from(editor().querySelectorAll<HTMLElement>("td p")).find((p) => p.textContent === "")!;
      await userEvent.click(cell);
      // Stock Crepe sets a cell's selection a frame after the click, from the
      // document as it was: a key in that frame makes it throw (CLAUDE.md, Lessons).
      await new Promise((r) => setTimeout(r, 50));
      await choosePage();
      await enterName("Child");
      await expect.poll(dialog).toBeNull();
      await expect.poll(() => ws.read("Table.md"), { timeout: 4000 }).toContain("Table/Child.md");
      await expect.poll(() => document.activeElement === editor()).toBe(true);
      await userEvent.keyboard("typed");
      await expect.poll(() => ws.read("Table.md"), { timeout: 4000 }).toContain("typed");
      return ws.read("Table.md");
    }

    test("with a paragraph below the table", async () => {
      expect(await typedAfterIn("| A |\n| - |\n|   |\n\nLast.\n")).toBe(
        "| A                              |\n| ------------------------------ |\n| [Child](./Table/Child.md)typed |\n\nLast.\n",
      );
    });

    test("with a cell after it", async () => {
      expect(await typedAfterIn("| A | B |\n| - | - |\n|   | y |\n")).toBe(
        "| A                              | B |\n| ------------------------------ | - |\n| [Child](./Table/Child.md)typed | y |\n",
      );
    });

    test("with the table last on the page", async () => {
      expect(await typedAfterIn("| A |\n| - |\n|   |\n")).toBe(
        "| A                              |\n| ------------------------------ |\n| [Child](./Table/Child.md)typed |\n",
      );
    });
  });

  test("picked with the mouse too", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await userEvent.keyboard("/");
    await expect.poll(() => slashMenu()?.getAttribute("data-show")).toBe("true");
    const item = Array.from(slashMenu()!.querySelectorAll<HTMLElement>(".menu-group li")).find((li) => li.textContent?.trim() === "Page")!;
    await userEvent.click(item);
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    await enterName("Child");
    await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n");
  });

  test("a page without a folder gets one", async () => {
    await start(FILES);
    await openRow("Projects");
    await newLineAtEnd();
    await choosePage();
    await enterName("Client A");
    await saved("Projects.md", "Projects.\n\n[Client A](./Projects/Client%20A.md)\n");
    expect(await ws.read("Projects/Client A.md")).toBe("");
  });

  test("a subpage of a page in a folder, linked from it", async () => {
    await start(FILES);
    await userEvent.click(row("Notes").querySelector(".disclosure")!);
    await openRow("Old");
    await newLineAtEnd();
    await choosePage();
    expect(dialogTitle()).toBe("New subpage in “Old”");
    await enterName("Deep");
    await saved("Notes/Old.md", "Old.\n\n[Deep](./Old/Deep.md)\n");
    expect(await ws.read("Notes/Old/Deep.md")).toBe("");
  });

  test("in a quote it is a card in the quote", async () => {
    await start(FILES);
    await openRow("Quote");
    await newLineAtEnd();
    await choosePage();
    await enterName("Child");
    await expect.poll(() => card("Child")).toBeTruthy();
    await saved("Quote.md", "> Quoted.\n>\n> [Child](./Quote/Child.md)\n");
  });

  test("a name the rules change: the file by the rules, title: and the link text as typed", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await enterName("Q1: Plan");
    await saved("Notes.md", "First.\n\nLast.\n\n[Q1: Plan](./Notes/Q1%20-%20Plan.md)\n");
    expect(await ws.read("Notes/Q1 - Plan.md")).toBe('---\ntitle: "Q1: Plan"\n---\n');
  });

  test("a taken name gets (2); the link text stays the name", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await enterName("Old");
    await saved("Notes.md", "First.\n\nLast.\n\n[Old](./Notes/Old%20%282%29.md)\n");
    expect(await ws.read("Notes/Old (2).md")).toBe('---\ntitle: "Old"\n---\n');
    expect(await ws.read("Notes/Old.md")).toBe("Old.\n");
  });

  // BB-11: Notes/Child.md is a shorter path than Target/Child.md, so Obsidian
  // would send [[Child]] there; the app asks first.
  describe("named like a page in another folder", () => {
    const TWIN = { ...FILES, "Hub.md": "[[Child]]\n", "Target.md": "", "Target/Child.md": "Target's child.\n" };
    const asked = async () => {
      await enterName("Child");
      await expect.poll(dialogTitle).toBe("Another page is named “Child”");
    };

    test("keep the name: the card goes where /page was, and the link is left", async () => {
      await start(TWIN);
      await openRow("Notes");
      await newLineAtEnd();
      await choosePage();
      await asked();
      await userEvent.click(buttonIn(dialog(), "Keep the name"));
      await expect.poll(dialog).toBeNull();
      await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n");
      expect(await ws.read("Notes/Child.md")).toBe("");
      expect(await ws.read("Hub.md")).toBe("[[Child]]\n");
    });

    test("add the folder, the link being on another page: the card goes in too", async () => {
      await start(TWIN);
      await openRow("Notes");
      await newLineAtEnd();
      await choosePage();
      await asked();
      await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
      await expect.poll(dialog).toBeNull();
      await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n");
      expect(await ws.read("Hub.md")).toBe("[[Target/Child]]\n");
      expect(pageTitle()).toBe("Notes");
    });

    test("add the folder, the link being on this page: the page is opened again with it, without the card, and a note says so", async () => {
      await start({ ...TWIN, "Notes.md": "First [[Child]].\n\nLast.\n" });
      await openRow("Notes");
      await newLineAtEnd();
      await choosePage();
      await asked();
      await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
      await expect.poll(dialog).toBeNull();
      await expect.poll(() => ws.read("Notes/Child.md").catch(() => null)).toBe("");
      await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "").toContain("“Notes” was opened again to add the folder to its links");
      await expect.poll(pageTitle).toBe("Notes");
      await expect.poll(() => editor().textContent ?? "").toContain("Target/Child");
      // Past an autosave: the page open now holds what is on disk, so nothing
      // is saved over it and nothing says another version is there.
      await new Promise((r) => setTimeout(r, 1200));
      expect(card("Child")).toBeUndefined();
      expect(await ws.read("Notes.md")).toBe("First [[Target/Child]].\n\nLast.\n");
      expect(host.textContent).not.toContain("Keep mine");
    });
  });

  test("a name it refuses: the dialog says so and stays; Cancel leaves everything", async () => {
    await start(FILES);
    await openRow("Notes");
    const tree = await ws.tree();
    await newLineAtEnd();
    await choosePage();
    await enterName("_assets");
    await expect.poll(() => dialog()?.querySelector(".dialog-error")?.textContent).toContain("_assets");
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    expect(cards()).toEqual([]);
    expect(await ws.tree()).toEqual(tree);
  });

  test.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Cancel", () => userEvent.click(buttonIn(dialog(), "Cancel"))],
  ])("%s leaves everything as it was before the /", async (_, cancel) => {
    await start(FILES);
    await openRow("Notes");
    const tree = await ws.tree();
    await newLineAtEnd();
    await choosePage();
    await cancel();
    await expect.poll(dialog).toBeNull();
    expect(cards()).toEqual([]);
    expect(pageTitle()).toBe("Notes");
    expect(editor().textContent).toBe("First.Last.");
    // Back in the page, as it was: its file never changes, and nothing is made.
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await new Promise((r) => setTimeout(r, 700));
    expect(ws.writes()).toEqual([]);
    expect(ws.calls.filter((c) => c.cmd === "create_page")).toEqual([]);
    expect(await ws.tree()).toEqual(tree);
    expect(await ws.read("Notes.md")).toBe(FILES["Notes.md"]);
  });

  test("a workspace another device marked newer meanwhile refuses it: nothing is made", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await ws.writeOutside(".notebook-app/format.json", '{"format": "99.0"}\n');
    await enterName("Child");
    await expect.poll(() => dialog()?.querySelector(".dialog-error")?.textContent ?? "").toContain("newer format");
    expect(await ws.list("Notes")).toEqual(["Old.md"]);
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    expect(cards()).toEqual([]);
  });

  test("undo takes the card out and leaves the page it made", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await enterName("Child");
    await expect.poll(() => card("Child")).toBeTruthy();
    await expect.poll(() => document.activeElement === editor()).toBe(true);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => card("Child")).toBeUndefined();
    await expect.poll(() => ws.read("Notes.md"), { timeout: 4000 }).not.toContain("Child");
    expect(await ws.read("Notes/Child.md")).toBe("");
  });

  test("renaming the page later updates the card's text", async () => {
    await start(FILES);
    await openRow("Notes");
    await newLineAtEnd();
    await choosePage();
    await enterName("Child");
    await saved("Notes.md", "First.\n\nLast.\n\n[Child](./Notes/Child.md)\n");
    await choose("Child", "Rename…");
    await expect.poll(() => document.activeElement === nameField()).toBe(true);
    await enterName("Kid");
    await saved("Notes.md", "First.\n\nLast.\n\n[Kid](./Notes/Kid.md)\n");
    await expect.poll(() => card("Kid")).toBeTruthy();
  });

  test("a read-only page has no slash menu", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}\n' });
    await userEvent.click(row("Notes").querySelector(".row-title")!);
    await expect.poll(() => editor()?.getAttribute("contenteditable")).toBe("false");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("/");
    await new Promise((r) => setTimeout(r, 200));
    expect(slashMenu()?.getAttribute("data-show")).not.toBe("true");
    expect(dialog()).toBeNull();
  });
});

describe("pasting in the app", () => {
  const FILES = {
    "Deep/From.md": "[x](Near.md) y\n",
    "Deep/Near.md": "Near.\n",
    "To.md": "",
  };

  /** Selects the open page and copies it, into the clipboard stand-in. */
  async function copyPage(): Promise<DataTransfer> {
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    const clipboard = new DataTransfer();
    editor().dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    expect(clipboard.getData("text/html")).toContain("data-relievo-page");
    return clipboard;
  }

  async function paste(clipboard: DataTransfer) {
    await userEvent.click(editor());
    editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }

  test("a copy from another folder's page is rebased; after Change folder… it stays as it was", async () => {
    await start(FILES);
    await userEvent.click(row("Deep").querySelector(".disclosure")!);
    await openRow("From");
    const clipboard = await copyPage();

    await openRow("To");
    await paste(clipboard);
    await expect.poll(() => ws.read("To.md"), { timeout: 4000 }).toBe("[x](./Deep/Near.md) y\n");

    // It has a Deep/ too, so a rebase would have somewhere to point.
    await ws.pickOther({ "Other/To.md": "", "Other.md": "Other.\n", "Deep/Thing.md": "Thing.\n" });
    await userEvent.click(buttonIn(host.querySelector(".sidebar-footer"), "Change folder…"));
    await expect.poll(rowTitles).toContain("Other");
    await userEvent.click(row("Other").querySelector(".disclosure")!);
    await openRow("To");
    await paste(clipboard);
    // Not rebased, or it would point at `../Deep/Near.md`.
    await expect.poll(() => editor().querySelector("a")?.textContent).toBe("x");
    await new Promise((r) => setTimeout(r, 700));
    expect(ws.calls.filter((c) => c.cmd === "write_page").at(-1)?.args.text).toBe("[x](Near.md) y\n");
  });
});

test("a #heading link scrolls the editor pane in the app's own layout", async () => {
  await start({
    "From.md": "[to it](To.md#My%20Goals)\n",
    "To.md": `${"Filler.\n\n".repeat(80)}## My Goals\n\n${"Goal.\n\n".repeat(80)}`,
  });
  await openRow("From");
  await userEvent.click(editor().querySelector("a")!);
  await expect.poll(pageTitle).toBe("To");
  const pane = host.querySelector(".editor-pane")!;
  await expect.poll(() => pane.scrollTop).toBeGreaterThan(100);
  const heading = Array.from(editor().querySelectorAll("h2")).find((h) => h.textContent === "My Goals")!;
  expect(Math.abs(heading.getBoundingClientRect().top - pane.getBoundingClientRect().top)).toBeLessThan(30);
  expect(ws.writes()).toEqual([]);
});
