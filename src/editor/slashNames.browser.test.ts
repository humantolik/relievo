// The `/` menus by their Ukrainian names, and with the other keyboard layout on
// (slashNames.ts): typed in the real editor, on an empty line, in a list and on a line
// with text.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";
import { meansItem } from "./slashNames";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
beforeEach(async () => {
  ws = await createTestWorkspace({ "Empty.md": "", "List.md": "- one\n- two\n", "Text.md": "Some words\n" });
  container = document.createElement("div");
  container.style.cssText = "width: 900px; height: 600px;";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});
const shown = () =>
  Array.from(container.ownerDocument.querySelectorAll<HTMLElement>('.milkdown-slash-menu[data-show="true"] .menu-group li'))
    .filter((li) => li.offsetParent !== null)
    .map((li) => li.textContent?.trim());
/** What a menu of our own shows. */
const itemsOf = (menu: string) => Array.from(document.querySelectorAll<HTMLElement>(`${menu} li`), (li) => li.querySelector(".label")?.textContent ?? li.textContent?.trim());
/** Opens it with the caret after `words`, or at its end. */
async function open(path: string, words = "") {
  expect(await manager.open(path)).toBe(true);
  const view = manager.session!.view!;
  view.focus();
  let at = 0;
  view.state.doc.descendants((node, pos) => void (words && node.text?.endsWith(words) && (at = pos + node.nodeSize)));
  view.dispatch(view.state.tr.setSelection(at ? TextSelection.create(view.state.doc, at) : Selection.atEnd(view.state.doc)));
}

describe("on an empty line", () => {
  test.each<[string, string[]]>([
    ["таб", ["Table"]],
    ["ТАБЛИЦЯ", ["Table"]],
    ["заголовок 2", ["Heading 2"]],
    ["список", ["Bulleted list", "Numbered list", "Task list"]],
    ["цитата", ["Quote"]],
    ["фото", ["Image", "Photo grid"]],
    // With the wrong layout on, either way.
    ["ефиду", ["Table"]],
    ["nf,kb", ["Table"]],
    // By the English label as ever, anywhere in it.
    ["able", ["Table"]],
    ["head", ["Heading 1", "Heading 2", "Heading 3"]],
  ])("/%s", async (typed, items) => {
    await open("Empty.md");
    await userEvent.keyboard(`/${typed}`);
    await expect.poll(shown).toEqual(items);
  });

  test("what English letters found before is what they find, in the same order", async () => {
    const labels = ["Text", "Heading 1", "Heading 2", "Heading 3", "Quote", "Divider", "Bulleted list", "Numbered list", "Task list", "Image", "Code", "Table", "Page", "Card", "Toggle", "Colored block", "Columns", "Photo grid"];
    for (const typed of ["pa", "li", "to", "col", "c", "k", "n", "t", "b", "p", "1", "head", "list"]) {
      expect(labels.filter((label) => meansItem(label, typed)), typed).toEqual(labels.filter((label) => label.toLowerCase().includes(typed)));
    }
  });

  test("Enter makes it, and the words are gone", async () => {
    await open("Empty.md");
    await userEvent.keyboard("/цит");
    await expect.poll(shown).toEqual(["Quote"]);
    await userEvent.keyboard("{Enter}Слова");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("> Слова\n");
  });
});

test("in a list, its own menu", async () => {
  await open("List.md", "two");
  await userEvent.keyboard("{Enter}/код");
  await expect.poll(() => itemsOf(".relievo-list-menu")).toEqual(["Code"]);
});

test("on a line with text, what it can be turned into", async () => {
  await open("Text.md", "words");
  await userEvent.keyboard(" /загол");
  await expect.poll(() => itemsOf('.relievo-turn-into[data-show="true"]')).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
  await userEvent.keyboard("{Enter}");
  expect(await manager.closeCurrent()).toBe(true);
  expect(await ws.read("Text.md")).toBe("# Some words\n");
});

test("every item there is has a Ukrainian name", async () => {
  await open("Empty.md");
  await userEvent.keyboard("/");
  await expect.poll(() => shown().length).toBeGreaterThan(12);
  const letters = Array.from("абвгдежзийклмнопрстуфхцчшщюяєії");
  expect(shown().filter((label) => !letters.some((letter) => meansItem(label!, letter) && !meansItem(label!, "ъ")))).toEqual([]);
});
