// Plain text with tabs, pasted (pastedTabs.ts): a table where it plainly is one, tabs kept
// elsewhere, and what the file says after, read again too.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";
import { rowsOf } from "./pastedTabs";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
let count = 0;
let name = "";

beforeEach(async () => {
  ws = await createTestWorkspace({});
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.append(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const view = () => manager.session!.view!;
/** Opens `text` with the caret where `█` is, and pastes. */
async function pasteInto(text: string, plain: string) {
  name = `Page ${++count}.md`;
  await ws.writeOutside(name, text.replace("█", ""));
  await manager.open(name);
  view().focus();
  let at = 1;
  const before = text.slice(0, text.indexOf("█")).split("\n").at(-1)!.replace(/^(?:[>#\s]|\[![^\]]*\][+-]?)+/, "");
  if (before) view().state.doc.descendants((node, pos) => void (node.isText && node.text!.includes(before) && (at = pos + node.text!.indexOf(before) + before.length)));
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
  // (What a script pastes is no person's edit without a key before it.)
  await userEvent.keyboard("{Shift}");
  const data = new DataTransfer();
  data.setData("text/plain", plain);
  view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}
/** The file, and that opened again it says the same. */
async function saved() {
  const words = () => Array.from(view().dom.querySelectorAll("p, li, h1")).map((el) => el.textContent?.trim()).filter(Boolean);
  const said = words();
  expect(await manager.closeCurrent()).toBe(true);
  const text = await ws.read(name);
  expect(await manager.open(name)).toBe(true);
  expect(words()).toEqual(said);
  return text;
}
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");

const ROWS = "Місяць\tДохід\tВитрати\nСічень\t4 200\t1 150\nЛютий\t\t980\n";
const TABLE = "| Місяць | Дохід | Витрати |\n| ------ | ----- | ------- |\n| Січень | 4 200 | 1 150   |\n| Лютий  |       | 980     |\n";

test("rows are a table; one ⌘Z gives the text with its tabs, the next one nothing", async () => {
  await pasteInto("█", ROWS);
  expect(manager.session!.currentMarkdown()).toBe(TABLE);
  await undo();
  expect(manager.session!.currentMarkdown()).toBe(ROWS);
  await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  expect(manager.session!.currentMarkdown()).toBe(TABLE);
  await undo();
  expect(await saved()).toBe(ROWS);
  await pasteInto("█", ROWS);
  await undo();
  await undo();
  expect(manager.session!.currentMarkdown()).toBe("");
});

test("at the end of a line, in the middle of one, in a card: a block of its own there", async () => {
  await pasteInto("Before.█\n\nAfter.\n", ROWS);
  expect(await saved()).toBe(`Before.\n\n${TABLE}\nAfter.\n`);
  await pasteInto("Be█fore.\n", ROWS);
  expect(await saved()).toBe(`Be\n\n${TABLE}\nfore.\n`);
  await pasteInto("> [!card]+ Title\n>\n> Body.█\n", ROWS);
  expect(await saved()).toBe(`> [!card]+ Title\n>\n> Body.\n>\n${TABLE.replace(/^(?=.)/gm, "> ")}`);
});

test("one row, or rows that differ, keep their tabs", async () => {
  await pasteInto("█", "Січень\t4 200\t1 150");
  expect(await saved()).toBe("Січень\t4 200\t1 150\n");
  await pasteInto("Сума:█\n", "4 200\t1 150");
  expect(await saved()).toBe("Сума:4 200\t1 150\n");
  await pasteInto("█", "a\tb\nc\td\te\n\n- one\ttwo");
  expect(await saved()).toBe("a\tb\nc\td\te\n\n- one\ttwo\n");
});

// Nothing with a tab in it goes past what else looks after a paste (callouts/paste.ts): a
// card stays one, and a table or a callout takes no line after it in. So it is pasted as
// the same text with spaces for its tabs is.
test.each([
  ["a table", "- a\n\t- b\n\n| x | y |\n| - | - |\n| 1 | 2 |\n"],
  ["a card", "- a\n\t- b\n\n> [!card]+ Title\n> Body\n"],
  ["a quote", "- a\n\t- b\n\n> Said\n"],
  ["a heading first", "# Head\n\n- a\n\t- b\n"],
  ["code", "Text\n\n```js\n\tlet x;\n```\n"],
])("Markdown with a tab in it, %s, is pasted as any is", async (_what, pasted) => {
  for (const page of ["Before.█\n\nAfter.\n", "Bef█ore.\n\nAfter.\n", "> [!card]+ Top\n>\n> Mine.█\n>\n> After.\n\nEnd.\n", "> [!card]+ Top█\n>\n> After.\n\nEnd.\n", "> [!block|amber]\n> One█ two.\n\nEnd.\n"]) {
    await pasteInto(page, pasted.replace("\t", "    "));
    const asAny = (await saved()).replace("    let", "\tlet");
    await pasteInto(page, pasted);
    expect(await saved(), page).toBe(asAny);
  }
});

test("signs in a cell are the text's, not Markdown", async () => {
  await pasteInto("█", "a|b\t*c*\n[[d]]\t# e\n");
  expect(await saved()).toBe("| a\\|b    | \\*c\\* |\n| ------- | ----- |\n| \\[\\[d]] | # e   |\n");
});

test("what is a table and what isn't", () => {
  expect(rowsOf("a\tb\r\nc\td\r\n")).toEqual([["a", "b"], ["c", "d"]]);
  // A first column with nothing in it, but not in every row.
  expect(rowsOf("\tb\nc\td")).toEqual([["", "b"], ["c", "d"]]);
  for (const text of ["a\tb", "a\nb", "a\tb\nc", "\tfoo();\n\tbar();", "\ta\tb\n\tc\td", "a\tb\n\nc\td", ""]) expect(rowsOf(text), JSON.stringify(text)).toBeNull();
});
