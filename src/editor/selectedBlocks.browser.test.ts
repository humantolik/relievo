// A selected image is never replaced by what's typed or pasted (black-box
// report 2026-11-24, BB-01: clicking an image and typing deleted it, and
// nothing on screen showed it was selected). Typing or pasting goes into a
// new line after it; Backspace still removes it, as asked.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { TextSelection } from "@milkdown/kit/prose/state";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
// The outline's colour is one of look.css.
import "../styles.css";
import { NodeSelection, Selection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const TABLE = "| A   | B   |\n| --- | --- |\n| xx  | yy  |\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Text then image.md": "Some text.\n\n![pic](./pic.png)\n",
    "Only image.md": "![pic](./pic.png)\n",
    "Image between.md": "Before.\n\n![pic](./pic.png)\n\nAfter.\n",
    "Rule.md": "Above.\n\n---\n\nBelow.\n",
    "Two.md": "First.\n\nSecond.\n",
    "List.md": "- a\n- b\n",
    "Table.md": TABLE,
    "pic.png": "an image",
  });
  mockConvertFileSrc("macos");
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const view = () => manager.session!.view!;
const imageBlock = () => editor().querySelector<HTMLElement>(".milkdown-image-block")!;
const selectedName = () => {
  const sel = view().state.selection;
  return sel instanceof NodeSelection ? sel.node.type.name : null;
};

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

async function saved(path: string) {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
}

describe("a selected image", () => {
  test("a click selects it and shows it: an outline", async () => {
    await openPage("Text then image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    expect(getComputedStyle(imageBlock()).outlineStyle).toBe("none");
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
    expect(imageBlock().classList.contains("selected")).toBe(true);
    expect(getComputedStyle(imageBlock()).outlineStyle).toBe("solid");
  });

  test("typing after a click on it adds a new line after it; the image stays", async () => {
    await openPage("Text then image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
    await userEvent.keyboard("xy");
    await expect.poll(() => manager.session!.currentMarkdown()).toBe("Some text.\n\n![pic](./pic.png)\n\nxy\n");
    expect(await saved("Text then image.md")).toBe("Some text.\n\n![pic](./pic.png)\n\nxy\n");
  });

  test("an image between paragraphs: the new line goes right after it", async () => {
    await openPage("Image between.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
    await userEvent.keyboard("x");
    expect(await saved("Image between.md")).toBe("Before.\n\n![pic](./pic.png)\n\nx\n\nAfter.\n");
  });

  test("a page that is only an image: the caret moved onto it from the keyboard, then a key", async () => {
    await openPage("Only image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    view().focus();
    // What ⌘↑ does on such a page: the start of the page is the image itself.
    view().dispatch(view().state.tr.setSelection(Selection.atStart(view().state.doc)));
    expect(selectedName()).toBe("image-block");
    await userEvent.keyboard("x");
    expect(await saved("Only image.md")).toBe("![pic](./pic.png)\n\nx\n");
  });

  test("pasting text over it puts the text after it", async () => {
    await openPage("Text then image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
    const data = new DataTransfer();
    data.setData("text/plain", "pasted");
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await expect.poll(() => manager.session!.currentMarkdown()).toBe("Some text.\n\n![pic](./pic.png)\n\npasted\n");
  });

  test("Backspace still removes it: that is asked for", async () => {
    await openPage("Text then image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
    await userEvent.keyboard("{Backspace}");
    expect(await saved("Text then image.md")).toBe("Some text.\n");
  });
});

test("a selected rule is not replaced by typing either", async () => {
  await openPage("Rule.md");
  view().focus();
  let rule = -1;
  view().state.doc.forEach((node, offset) => {
    if (node.type.name === "hr") rule = offset;
  });
  expect(rule).toBeGreaterThan(0);
  view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, rule)));
  await userEvent.keyboard("x");
  // (A rule in a page that is saved is written `***`; it means the same.)
  expect(await saved("Rule.md")).toMatch(/^Above\.\n\n(---|\*\*\*)\n\nx\n\nBelow\.\n$/);
});

/** Selects the `index`-th top-level block (or the node at `pos` when given). */
function selectBlock(index: number) {
  let at = -1;
  view().state.doc.forEach((_node, offset, i) => {
    if (i === index) at = offset;
  });
  view().focus();
  view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, at)));
}

describe("any block selected as a whole (the block handle, a drop)", () => {
  test("a selected paragraph: typing goes into a new line after it", async () => {
    await openPage("Two.md");
    selectBlock(0);
    expect(selectedName()).toBe("paragraph");
    await userEvent.keyboard("x");
    expect(await saved("Two.md")).toBe("First.\n\nx\n\nSecond.\n");
  });

  test("a selected list item: typing makes a new item after it", async () => {
    await openPage("List.md");
    view().focus();
    // list (0) > first item (1)
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 1)));
    expect(selectedName()).toBe("list_item");
    await userEvent.keyboard("x");
    expect(await saved("List.md")).toBe("- a\n- x\n- b\n");
  });
});

// A table cell's line can be selected as a whole. (One click did it in Crepe's
// table view; it puts the caret where the pointer is now, tableLook.ts.) A cell
// holds one line, so nothing can go after it: what comes next goes at the end of
// its text. Before, it went nowhere.
describe("a cell's line selected as a whole", () => {
  // (Its other lines stay as the file has them, keptSource.ts.)
  const AFTER = TABLE.replace("yy  |", "yyzz |");

  async function selectCell(text: string) {
    await openPage("Table.md");
    const cell = Array.from(editor().querySelectorAll<HTMLElement>("td")).find((c) => c.textContent === text)!;
    view().focus();
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, view().posAtDOM(cell.querySelector("p")!, 0) - 1)));
    // What follows is the person's (userIntent.ts).
    await userEvent.keyboard("{Shift}");
    await expect.poll(selectedName).toBe("paragraph");
  }

  test("typing goes at the end of the cell's text", async () => {
    await selectCell("yy");
    await userEvent.keyboard("zz");
    expect(await saved("Table.md")).toBe(AFTER);
  });

  test("a paste goes at the end of the cell's text", async () => {
    await selectCell("yy");
    const data = new DataTransfer();
    data.setData("text/plain", "zz");
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(await saved("Table.md")).toBe(AFTER);
  });

  test("text from the emoji picker or dictation (beforeinput) goes at the end too", async () => {
    await selectCell("yy");
    view().dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "zz", bubbles: true, cancelable: true }));
    expect(await saved("Table.md")).toBe(AFTER);
  });
});

describe("what doesn't come from a key, over a selected image", () => {
  const png = () =>
    new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0))], "shot.png", {
      type: "image/png",
    });
  const paste = (data: DataTransfer) =>
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  const settle = () => new Promise((r) => setTimeout(r, 400));

  async function imageSelected() {
    await openPage("Text then image.md");
    await expect.poll(() => imageBlock()).toBeTruthy();
    await userEvent.click(imageBlock());
    await expect.poll(selectedName).toBe("image-block");
  }

  test("an image file pasted: both images stay, with no empty line between them", async () => {
    await imageSelected();
    const data = new DataTransfer();
    data.items.add(png());
    paste(data);
    await expect.poll(() => (manager.session!.currentMarkdown().match(/!\[/g) ?? []).length, { timeout: 5000 }).toBe(2);
    await settle();
    const markdown = manager.session!.currentMarkdown();
    expect(markdown).toContain("![pic](./pic.png)");
    expect(markdown).not.toContain("<br />");
  });

  test("an empty paste leaves the page as it was", async () => {
    await imageSelected();
    paste(new DataTransfer());
    await settle();
    expect(manager.session!.currentMarkdown()).toBe("Some text.\n\n![pic](./pic.png)\n");
    expect(selectedName()).toBe("image-block");
  });

  test("text from the emoji picker or dictation (beforeinput) goes after it", async () => {
    await imageSelected();
    view().dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "🙂", bubbles: true, cancelable: true }));
    await expect.poll(() => manager.session!.currentMarkdown()).toBe("Some text.\n\n![pic](./pic.png)\n\n🙂\n");
  });

  test("a composition starts on a new line after it, and one that ends empty leaves nothing", async () => {
    await imageSelected();
    view().dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view().state.selection).toBeInstanceOf(TextSelection);
    expect(view().state.selection.$from.parent.type.name).toBe("paragraph");
    expect(view().state.selection.$from.parent.content.size).toBe(0);
    view().dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await settle();
    expect(manager.session!.currentMarkdown()).toBe("Some text.\n\n![pic](./pic.png)\n");
    expect(selectedName()).toBe("image-block");
  });
});

