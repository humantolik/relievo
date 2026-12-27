// What Milkdown changes in the page by itself (housekeeping.ts): items take on their
// list, headings and tables stay whole, and ⌘Z goes all the way back.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "" });
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 600_000, maxWaitMs: 600_000 });
  manager.attach(container);
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

async function open(text: string) {
  await ws.writeOutside("Page.md", text);
  expect(await manager.open("Page.md")).toBe(true);
  return manager.session!.view!;
}
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Page.md");
}
/** The place of the block that holds just `text`, `up` blocks further out. */
function place(text: string, up = 0) {
  const { doc } = manager.session!.view!.state;
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.isTextblock && node.textContent === text) found = pos;
    return found < 0;
  });
  expect(found, `${text} is on the page`).toBeGreaterThan(-1);
  return up === 0 ? found : doc.resolve(found).before(doc.resolve(found).depth - up + 1);
}
/** As someone dragging a list item: it goes right before another one. */
async function moveItem(text: string, before: string) {
  const view = manager.session!.view!;
  const from = place(text, 1);
  const item = view.state.doc.nodeAt(from)!;
  view.focus();
  await userEvent.keyboard("{Shift}");
  const tr = view.state.tr.delete(from, from + item.nodeSize);
  view.dispatch(tr.insert(tr.mapping.map(place(before, 1)), item));
}
const labels = () => Array.from(container.querySelectorAll(".milkdown-list-item-block .label"), (label) => (label.closest("[data-list-type]") as HTMLElement | null)?.dataset.listType ?? label.textContent);

test("a numbered item that comes to the top of a list with bullets gets one, and the heading above stays", async () => {
  const view = await open("### Title\n\ntext\n\n1. x\n2. y\n\n- a\n- b\n");
  await moveItem("x", "a");
  const items: string[] = [];
  view.state.doc.descendants((node) => {
    if (node.type.name === "list_item") items.push(`${node.attrs.listType} ${node.attrs.label}`);
  });
  expect(items).toEqual(["ordered 1.", "bullet •", "bullet •", "bullet •"]);
  expect(labels()).toHaveLength(4);
  expect(await saved()).toBe("### Title\n\ntext\n\n1. y\n\n- x\n- a\n- b\n");
});

test("items of a numbered list are counted from its first number", async () => {
  const view = await open("3. a\n4. b\n5. c\n");
  await moveItem("c", "a");
  const numbers: string[] = [];
  view.state.doc.descendants((node) => {
    if (node.type.name === "list_item") numbers.push(String(node.attrs.label));
  });
  expect(numbers).toEqual(["3.", "4.", "5."]);
  expect(await saved()).toBe("3. c\n4. a\n5. b\n");
});

test("⌘Z goes back through every change of a numbered list", async () => {
  const text = "1. a\n2. b\n3. c\n\nend\n";
  const view = await open(text);
  await moveItem("c", "a");
  await new Promise((r) => setTimeout(r, 600));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("a") + 2)));
  await userEvent.keyboard("{Enter}new{Enter}more");
  await userEvent.keyboard("{Meta>}zzzzzz{/Meta}");
  expect(await saved()).toBe(text);
});

test("⌘Z goes back through every change of a table with a short row", async () => {
  const text = "| a | b |\n| - | - |\n| 1 |\n| 3 | 4 |\n\nend\n";
  const view = await open(text);
  // The cell the file leaves out is there from the start.
  expect(container.querySelectorAll("td")).toHaveLength(4);
  const cell = place("3") + 1;
  view.focus();
  // From the text in one cell to the text below the table, and back.
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell, cell + 1)));
  await userEvent.keyboard("x");
  await new Promise((r) => setTimeout(r, 600));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("1") + 1, place("end") + 2)));
  await userEvent.keyboard("{Backspace}");
  await new Promise((r) => setTimeout(r, 600));
  await userEvent.keyboard("y");
  await userEvent.keyboard("{Meta>}zzzzzz{/Meta}");
  expect(await saved()).toBe(text);
});

test("a table whose header was deleted keeps an empty one, and no more rows come with every key", async () => {
  const view = await open("text\n\n| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n");
  view.focus();
  await userEvent.keyboard("{Shift}");
  view.dispatch(view.state.tr.delete(place("text") + 3, place("1") + 1));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("3") + 2)));
  await userEvent.keyboard("xyz");
  expect(container.querySelectorAll("tr")).toHaveLength(3);
  expect(await saved()).toBe("te1\n\n|      |   |\n| ---- | - |\n| 2    |   |\n| 3xyz | 4 |\n");
});

test("--- typed in a cell is text", async () => {
  const view = await open("| a | b |\n| - | - |\n| 1 | 2 |\n");
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("1") + 1, place("1") + 2)));
  await userEvent.keyboard("---");
  expect(await saved()).toBe("| a   | b |\n| --- | - |\n| --- | 2 |\n");
});

test("rows copied without their header are pasted as a table", async () => {
  const view = await open("| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n\nend\n");
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("1") + 1, place("3") + 2)));
  await userEvent.keyboard("{Shift}");
  const clipboard = new DataTransfer();
  view.dom.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, place("end") + 4)));
  await userEvent.keyboard("{Enter}{Shift}");
  view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 50));
  expect(await saved()).toMatch(/^\| a \| b \|\n\| - \| - \|\n\| 1 \| 2 \|\n\| 3 \| 4 \|\n\nend\n[^]*\n\| 1 +\| 2 +\|\n\|[ :-]+\|[ :-]+\|\n\| 3 /);
});
