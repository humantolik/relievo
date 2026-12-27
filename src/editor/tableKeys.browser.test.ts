// Tab in tables in WebKit with the real Crepe (tester 1, finding 5).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const TABLE = "Before.\n\n|  A  | B   |\n| :-: | --- |\n| one | two |\n|  3  |     |\n\nAfter.\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Table.md": TABLE });
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  // Something else on the page Tab could go to, as the sidebar is in the app.
  const other = document.createElement("button");
  other.textContent = "Other";
  container.after(other);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  expect(await manager.open("Table.md")).toBe(true);
});

afterEach(async () => {
  manager.dispose();
  container.nextElementSibling?.remove();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const cells = () => Array.from(editor().querySelectorAll<HTMLElement>("td, th"));

/** One click on cell `n`, as a person leaves it: Crepe selects the cell's
 * line as a whole a frame later. */
async function click(n: number) {
  await userEvent.click(cells()[n]);
  await new Promise((r) => setTimeout(r, 50));
}

/** The caret at the end of cell `n`'s text. */
async function caretIn(n: number) {
  await click(n);
  const view = manager.session!.view!;
  let seen = -1;
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table_cell" && node.type.name !== "table_header") return true;
    if (++seen === n) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + node.nodeSize - 2)));
    return false;
  });
  await new Promise((r) => setTimeout(r, 50));
}

async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Table.md");
}

describe("Tab in a table", () => {
  test.each([
    ["with the caret in its text", caretIn],
    ["right after a click on it", click],
  ])("in the last cell, %s, adds a row, and what is typed goes into it", async (_, enter) => {
    await enter(5);
    await userEvent.keyboard("{Tab}new row{Tab}4{Tab}5");
    expect(await saved()).toBe(
      "Before.\n\n|    A    | B   |\n| :-----: | --- |\n|   one   | two |\n|    3    |     |\n| new row | 4   |\n|    5    |     |\n\nAfter.\n",
    );
  });

  test("in any other cell it goes to the next one, over an empty one too", async () => {
    await caretIn(3);
    await userEvent.keyboard("{Tab}{Tab}x");
    expect(await saved()).toBe(TABLE.replace("|  3  |     |", "|  3  | x   |"));
  });

  test("Shift+Tab goes back, and in the first cell stays there", async () => {
    await click(3);
    await userEvent.keyboard("{Shift>}{Tab}{Tab}{Tab}{Tab}{/Shift}");
    expect(document.activeElement).toBe(editor());
    await userEvent.keyboard("Name");
    expect(cells()[0].textContent).toBe("Name");
  });

  test("one undo takes the new row away again", async () => {
    await caretIn(5);
    await userEvent.keyboard("{Tab}");
    expect(cells().length).toBe(8);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(cells().length).toBe(6);
  });
});
