// BB-11, FORMAT "File names" (the owner's decision of 2026-12-01): a new page,
// a rename or a move that would give a page the name of a page in another
// folder, so that links which open that page in Obsidian would open this one,
// asks first. Its four answers, from every place that names or moves a page, in
// the whole app on real files (src/test/workspace.ts).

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

// Hub's [[Child]] opens Target/Child.md, in Obsidian and in the app: no other
// Child. Its Markdown link says where it goes, so nothing can take it.
const HUB = "Child: [[Child]] and [c](./Target/Child.md)\n";
const FILES = {
  "Hub.md": HUB,
  "Target.md": "The target.\n",
  "Target/Child.md": "The child.\n",
  "Draft.md": "A draft.\n",
};

async function start(files: Record<string, string>) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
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
  const el = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title);
  if (!el) throw new Error(`no row ${title}; rows: ${rowTitles().join(", ")}`);
  return el;
}

const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const dialogTitle = () => dialog()?.querySelector(".dialog-title")?.textContent ?? null;
const field = () => dialog()?.querySelector<HTMLInputElement>("input.dialog-input") ?? null;
const pageTitle = () => host.querySelector(".page-title")?.textContent ?? null;
const creates = () => ws.calls.filter((c) => c.cmd === "create_page");

function buttonIn(scope: ParentNode | null, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function choose(title: string, label: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(buttonIn(host.querySelector('[role="menu"]'), label));
}

async function enterName(name: string) {
  await expect.poll(() => document.activeElement === field()).toBe(true);
  await userEvent.fill(field()!, name);
  await userEvent.keyboard("{Enter}");
}

/** The question, once it shows: its title, text and the other-name field. */
async function asked(title = "Another page is named “Child”") {
  await expect.poll(dialogTitle).toBe(title);
  await expect.poll(() => document.activeElement === field()).toBe(true);
  return dialog()!.textContent ?? "";
}

const newPage = async (name: string) => {
  await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
  await enterName(name);
};

describe("New page named like a page in another folder", () => {
  beforeEach(() => start(FILES));

  test("asks first, naming both pages and the link, with a free name ready", async () => {
    await newPage("Child");
    const text = await asked();
    expect(text).toContain("“Child” would have the same name as “Target/Child”");
    expect(text).toContain("1 link that opens it now would open “Child” instead");
    expect(text).toContain("“Hub”: [[Child]]");
    expect(field()!.value).toBe("Child (2)");
    // Selected, so typing replaces it.
    expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, "Child (2)".length]);
    expect(Array.from(dialog()!.querySelectorAll("button"), (b) => b.textContent)).toEqual([
      "Use this name",
      "Add the folder to the links",
      "Keep the name",
      "Cancel",
    ]);
    // Nothing is made while it asks.
    expect(creates()).toEqual([]);
  });

  test("1. another name: Enter takes the one offered; the links stay as they are", async () => {
    await newPage("Child");
    await asked();
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Child (2)");
    expect(await ws.read("Child (2).md")).toBe("");
    expect(await ws.read("Hub.md")).toBe(HUB);
    expect(await ws.list("")).not.toContain("Child.md");
  });

  test("1. another name: the one offered can be changed", async () => {
    await newPage("Child");
    await asked();
    await userEvent.fill(field()!, "Kid");
    await userEvent.click(buttonIn(dialog(), "Use this name"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Kid");
    expect(await ws.read("Kid.md")).toBe("");
    expect(await ws.read("Hub.md")).toBe(HUB);
  });

  test("1. another name that is taken says so in the question, which stays", async () => {
    await newPage("Child");
    await asked();
    await userEvent.fill(field()!, "_assets");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain("“_assets” is kept");
    expect(dialogTitle()).toBe("Another page is named “Child”");
    expect(creates()).toEqual([]);
  });

  test("2. add the folder: the page is made and the link says its folder, in one operation", async () => {
    await newPage("Child");
    await asked();
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Child");
    expect(await ws.read("Child.md")).toBe("");
    expect(await ws.read("Hub.md")).toBe("Child: [[Target/Child]] and [c](./Target/Child.md)\n");
    expect(creates()).toHaveLength(1);
    expect(creates()[0].args.writes).toEqual([{ path: "Hub.md", text: "Child: [[Target/Child]] and [c](./Target/Child.md)\n", expectedHash: expect.any(String) }]);
  });

  test("3. keep the name: the page is made and the link is left", async () => {
    await newPage("Child");
    await asked();
    await userEvent.click(buttonIn(dialog(), "Keep the name"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Child");
    expect(await ws.read("Child.md")).toBe("");
    expect(await ws.read("Hub.md")).toBe(HUB);
  });

  test("what was typed while the page was being made waits for the answer, and is in it (an outside reviewer, 2026-12-24)", async () => {
    ws.delayReads(150);
    await newPage("Child");
    await userEvent.keyboard("Call Sam");
    await expect.poll(() => dialog()?.textContent, { timeout: 8000 }).toContain("Keep the name");
    ws.delayReads(0);
    await userEvent.click(buttonIn(dialog(), "Keep the name"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child.md"), { timeout: 5000 }).toBe("Call Sam\n");
  });

  test("4. Cancel, or Escape: nothing is made or changed", async () => {
    const before = await ws.tree();
    await newPage("Child");
    await asked();
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    await newPage("Child");
    await asked();
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    expect(await ws.tree()).toEqual(before);
    expect(await ws.read("Hub.md")).toBe(HUB);
    expect(creates()).toEqual([]);
  });

  test("no question when no link would open another page", async () => {
    await newPage("Ideas");
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Ideas");
    expect(await ws.read("Ideas.md")).toBe("");
  });
});

describe("New subpage, Rename and Move ask too", () => {
  test("New subpage of the open page that holds the link: answer 2 writes it, closing the page for that", async () => {
    await start(FILES);
    await userEvent.click(row("Hub").querySelector(".row-title")!);
    await expect.poll(pageTitle).toBe("Hub");
    await choose("Hub", "New subpage");
    // Hub/Child.md is a shorter path than Target/Child.md: Obsidian would pick it.
    await enterName("Child");
    expect(await asked()).toContain("“Hub/Child” would have the same name as “Target/Child”");
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Child");
    expect(await ws.read("Hub/Child.md")).toBe("");
    expect(await ws.read("Hub.md")).toBe("Child: [[Target/Child]] and [c](./Target/Child.md)\n");
    // Back on Hub, nothing says another version is on disk.
    await userEvent.click(row("Hub").querySelector(".row-title")!);
    await expect.poll(pageTitle).toBe("Hub");
    expect(host.textContent).not.toContain("Keep mine");
  });

  test("Rename: asks; add the folder moves the page and writes the link", async () => {
    await start(FILES);
    await choose("Draft", "Rename…");
    await enterName("Child");
    await asked();
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child.md").catch(() => null)).toBe("A draft.\n");
    expect(await ws.read("Hub.md")).toBe("Child: [[Target/Child]] and [c](./Target/Child.md)\n");
    expect(await ws.list("")).not.toContain("Draft.md");
  });

  test("Rename: keep the name renames and leaves the link, which a rename did on its own before", async () => {
    await start(FILES);
    await choose("Draft", "Rename…");
    await enterName("Child");
    await asked();
    await userEvent.click(buttonIn(dialog(), "Keep the name"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child.md").catch(() => null)).toBe("A draft.\n");
    expect(await ws.read("Hub.md")).toBe(HUB);
  });

  test("Rename: another name renames it to that", async () => {
    await start(FILES);
    await choose("Draft", "Rename…");
    await enterName("Child");
    await asked();
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child (2).md").catch(() => null)).toBe("A draft.\n");
    expect(await ws.read("Hub.md")).toBe(HUB);
  });

  test("Move to the top level: asks; another name moves it under that name", async () => {
    // Archive/Child.md is longer than Target/Child.md: Hub's [[Child]] opens that one.
    await start({ ...FILES, "Archive/Child.md": "Archived.\n" });
    const disclosure = row("Archive").querySelector<HTMLElement>(".disclosure")!;
    await userEvent.click(disclosure);
    await expect.poll(rowTitles).toContain("Child");
    await choose("Child", "Move to…");
    const top = Array.from(dialog()!.querySelectorAll<HTMLButtonElement>(".move-target")).find((b) => b.firstChild?.textContent === "Top level")!;
    await userEvent.click(top);
    await userEvent.click(buttonIn(dialog(), "Move"));
    await asked();
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child (2).md").catch(() => null)).toBe("Archived.\n");
    expect(await ws.read("Hub.md")).toBe(HUB);
    expect(await ws.list("")).not.toContain("Child.md");
  });
});

test("the Rename button of a page whose name isn't portable asks too (a question with no dialog open)", async () => {
  await start({ "What?.md": "A question.\n", "Other/What.md": "Other.\n", "Linker.md": "[[What]]\n" });
  await userEvent.click(row("What?").querySelector(".row-title")!);
  await expect.poll(pageTitle).toBe("What?");
  const note = () => host.querySelector<HTMLElement>(".portable-note");
  await expect.poll(() => note()?.querySelector("button")?.textContent ?? null).toBe("Rename to “What”");
  await userEvent.click(note()!.querySelector("button")!);
  expect(await asked("Another page is named “What”")).toContain("“Linker”: [[What]]");
  await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
  await expect.poll(dialog).toBeNull();
  await expect.poll(() => ws.read("What.md").catch(() => null)).toBe('---\ntitle: "What?"\n---\nA question.\n');
  expect(await ws.read("Linker.md")).toBe("[[Other/What]]\n");
});

// From the review of BB-11 (2026-12-01).
describe("what the review found", () => {
  const opsNote = () => host.querySelector(".ops-note")?.textContent ?? "";
  const buttons = () => Array.from(dialog()?.querySelectorAll("button") ?? [], (b) => b.textContent);

  async function moveToTop(folder: string, page: string) {
    await userEvent.click(row(folder).querySelector<HTMLElement>(".disclosure")!);
    await expect.poll(rowTitles).toContain(page);
    await choose(page, "Move to…");
    const top = Array.from(dialog()!.querySelectorAll<HTMLButtonElement>(".move-target")).find((b) => b.firstChild?.textContent === "Top level")!;
    await userEvent.click(top);
    await userEvent.click(buttonIn(dialog(), "Move"));
  }

  // Targettt/Child.md is shorter than Deeper/Box/Child.md and longer than
  // Box/Child.md: moving Box to the top makes Obsidian open its subpage.
  const BOX = { "Hub.md": "[[Child]]\n", "Targettt/Child.md": "The child.\n", "Deeper/Box.md": "Box.\n", "Deeper/Box/Child.md": "Box's child.\n" };

  test("a subpage that comes with the moved page takes the name: the question names it, offers no name, and Enter cancels", async () => {
    await start(BOX);
    await moveToTop("Deeper", "Box");
    await expect.poll(dialogTitle).toBe("Another page is named “Child”");
    const text = dialog()!.textContent ?? "";
    expect(text).toContain("“Box/Child” would have the same name as “Targettt/Child”");
    expect(text).toContain("would open “Box/Child” instead");
    expect(text).toContain("“Box/Child” comes with “Box” and keeps its own name");
    expect(field()).toBeNull();
    expect(buttons()).toEqual(["Add the folder to the links", "Keep the name", "Cancel"]);
    await expect.poll(() => document.activeElement?.textContent).toBe("Cancel");
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("Deeper/Box.md")).toBe("Box.\n");
    expect(await ws.read("Hub.md")).toBe("[[Child]]\n");
    expect(ws.calls.filter((c) => c.cmd === "move_pages")).toEqual([]);
  });

  test("a subpage that comes with the moved page: add the folder moves it and keeps the link on its page", async () => {
    await start(BOX);
    await moveToTop("Deeper", "Box");
    await expect.poll(dialogTitle).toBe("Another page is named “Child”");
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Box/Child.md").catch(() => null)).toBe("Box's child.\n");
    expect(await ws.read("Hub.md")).toBe("[[Targettt/Child]]\n");
  });

  test("an image in the moved page's _assets takes the name: the question says it is a file", async () => {
    await start({ "Hub.md": "![[photo.png]]\n", "Targettttttttt/photo.png": "png", "Deeper/Box.md": "Box.\n", "Deeper/Box/_assets/photo.png": "png" });
    await moveToTop("Deeper", "Box");
    await expect.poll(dialogTitle).toBe("Another file is named “photo.png”");
    expect(dialog()!.textContent).toContain("“Box/_assets/photo.png” would have the same name as “Targettttttttt/photo.png”");
    expect(field()).toBeNull();
  });

  test("the page and a subpage both take links: the question names both, and each link the page it would open", async () => {
    // Moved to the top, Child.md takes [[Child]] and Child/Kid.md takes [[Kid]]
    // (Deepest/Child.md is longer than Target/Child.md: no tie before).
    await start({ "Hub.md": "[[Child]] [[Kid]]\n", "Target/Child.md": "C.\n", "Target/Kid.md": "K.\n", "Deepest/Child.md": "Mine.\n", "Deepest/Child/Kid.md": "Mine too.\n" });
    await moveToTop("Deepest", "Child");
    await expect.poll(dialogTitle).toBe("Pages in other folders have these names");
    const text = dialog()!.textContent ?? "";
    expect(text).toContain("“Child” and “Child/Kid” would have the same names as “Target/Child” and “Target/Kid”");
    expect(text).toContain("2 links that open them now would open those instead");
    expect(text).toContain("“Hub”: [[Child]] (would open “Child”)");
    expect(text).toContain("“Hub”: [[Kid]] (would open “Child/Kid”)");
    expect(text).toContain("“Child/Kid” comes with “Child” and keeps its own name");
    expect(field()).toBeNull();
  });

  // Notes/Draft.md's [[Child]] opens Target/Child.md; renamed to Child, the page
  // would open itself in Obsidian.
  const OWN = { "Notes.md": "Notes.\n", "Notes/Draft.md": "see [[Child]]\n", "Target/Child.md": "The child.\n" };

  async function renameDraft() {
    await start(OWN);
    await userEvent.click(row("Notes").querySelector<HTMLElement>(".disclosure")!);
    await expect.poll(rowTitles).toContain("Draft");
    await choose("Draft", "Rename…");
    await enterName("Child");
  }

  test("the renamed page's own link is asked about; keep the name leaves it", async () => {
    await renameDraft();
    const text = await asked();
    expect(text).toContain("“Notes/Child” would have the same name as “Target/Child”");
    expect(text).toContain("“Draft”: [[Child]]");
    await userEvent.click(buttonIn(dialog(), "Keep the name"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Notes/Child.md").catch(() => null)).toBe("see [[Child]]\n");
  });

  test("the renamed page's own link: add the folder writes it on the renamed page", async () => {
    await renameDraft();
    await asked();
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Notes/Child.md").catch(() => null)).toBe("see [[Target/Child]]\n");
  });

  test("a link that is a tie now names every page it may open, and add the folder leaves it", async () => {
    // Alpha/Child.md and Gamma/Child.md are as long: Obsidian opens the one it listed first.
    await start({ "Hub.md": "[[Child]]\n", "Alpha/Child.md": "A.\n", "Gamma/Child.md": "G.\n" });
    await newPage("Child");
    const text = await asked();
    expect(text).toContain("“Child” would have the same name as “Alpha/Child” and “Gamma/Child”");
    expect(text).toContain("“Hub”: [[Child]] (opens “Alpha/Child” or “Gamma/Child” now, whichever Obsidian listed first, so adding the folder can't keep it)");
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(pageTitle).toBe("Child");
    expect(await ws.read("Child.md")).toBe("");
    expect(await ws.read("Hub.md")).toBe("[[Child]]\n");
    await expect.poll(opsNote).toContain("1 link couldn't be updated");
  });

  test("a rename with a tie: add the folder doesn't ask again about the link it said it can't keep", async () => {
    await start({ "Hub.md": "[[Child]]\n", "Alpha/Child.md": "A.\n", "Gamma/Child.md": "G.\n", "Draft.md": "A draft.\n" });
    await choose("Draft", "Rename…");
    await enterName("Child");
    expect(await asked()).toContain("whichever Obsidian listed first");
    await userEvent.click(buttonIn(dialog(), "Add the folder to the links"));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => ws.read("Child.md").catch(() => null)).toBe("A draft.\n");
    expect(await ws.read("Hub.md")).toBe("[[Child]]\n");
    await expect.poll(opsNote).toContain("1 link couldn't be updated");
  });
});
