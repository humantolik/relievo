// A table on the page (tableLook.ts): how wide it and its columns are, and what a click
// and ⇧ with an arrow do in it, with the real mouse and keys.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let pane: HTMLElement;

beforeEach(async () => {
  ws = await createTestWorkspace({});
  pane = document.createElement("main");
  pane.className = "editor-pane";
  pane.style.cssText = "width: 1020px; height: 840px";
  const page = document.createElement("div");
  page.className = "page";
  const host = document.createElement("div");
  host.className = "editor-host";
  page.append(host);
  pane.append(page);
  document.body.append(pane);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(host);
});

afterEach(async () => {
  manager.dispose();
  pane.remove();
  await ws.dispose();
});

const editor = () => pane.querySelector<HTMLElement>(".ProseMirror")!;
const view = () => manager.session!.view!;
const all = (selector: string) => Array.from(editor().querySelectorAll<HTMLElement>(selector));
const box = (el: Element) => el.getBoundingClientRect();
/** What would be saved, without the spaces that line up a table's columns. */
const now = () => (manager.session!.currentMarkdown() ?? "").replace(/ +/g, " ");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function openPage(text: string) {
  await ws.writeOutside("Page.md", text);
  expect(await manager.open("Page.md")).toBe(true);
}
/** Where the page's text starts and ends. */
function column() {
  const { left, right } = box(editor());
  const { paddingLeft, paddingRight } = getComputedStyle(editor());
  return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) };
}
const cell = (words: string) => all("th, td").find((el) => el.textContent === words)!;
/** On how many lines a cell's text stands. */
const lines = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!);
  return new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size;
};

const PRICES = `| Item | What you get | Price |
| --- | --- | ---: |
| Website | Design, writing and build of eight pages with booking | $6,400 |
| Photographs | Two shooting days, forty edited pictures | $2,800 |
| Total | Fixed, half on signing and half on launch | $10,100 |
`;
const EXTRAS = `| Extra | When | Price |
| --- | --- | ---: |
| Drone film, 60 seconds | Week 4 | $1,200 |
| Printed room cards | Week 6 | $350 |
`;
const WEEK = `| День | Що відбувається | Де | Хто |
| --- | --- | --- | --- |
| Пн 28 | Дзвінок із клієнтом, останні правки текстів | Zoom | Марта, Остап |
| Вт 29 | Запуск сайту о 10:00, перевірка бронювання | Офіс | Усі |
| Ср 30 | Передача фотографій, навчання рецепції | Coastline Lodge | Ірина, Марта |
| Чт 31 | Короткий день до 14:00 | Офіс | Усі |
`;

describe("a table's width", () => {
  test.each([1020, 640])("every table is as wide as the text, whatever is in it (%i px)", async (width) => {
    pane.style.width = `${width}px`;
    await openPage([PRICES, EXTRAS, WEEK, "| A | B |\n| --- | --- |\n| 1 | 2 |\n"].join("\n"));
    const { left, right } = column();
    const tables = all("table.children");
    expect(tables).toHaveLength(4);
    for (const table of tables) {
      expect(Math.abs(box(table).left - left)).toBeLessThan(1);
      expect(Math.abs(box(table).right - right)).toBeLessThan(1);
      // The first row reaches the end too: no strip beside the last cell.
      expect(Math.abs(box(table.querySelector("tr")!.lastElementChild!).right - right)).toBeLessThan(1.5);
    }
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
  });

  test("dates, prices and names stay on one line; the long texts have what is left", async () => {
    await openPage(WEEK);
    for (const short of ["Пн 28", "Чт 31", "Coastline Lodge", "Марта, Остап", "Ірина, Марта", "День"]) expect(lines(cell(short)), short).toBe(1);
    const widths = all("th").map((el) => box(el).width);
    expect(widths[1]).toBe(Math.max(...widths));
    expect(widths[0]).toBe(Math.min(...widths));
    expect(pane.scrollWidth).toBe(pane.clientWidth);
    expect(all(".table-wrapper")[0].scrollWidth).toBeLessThanOrEqual(all(".table-wrapper")[0].clientWidth);
  });

  test("many short columns give way before the table is wider than the page", async () => {
    const row = (text: string) => `| ${Array.from({ length: 6 }, () => text).join(" | ")} |`;
    await openPage([row("Two words"), row("---"), row("Fourteen signs")].join("\n") + "\n");
    expect(box(all("table.children")[0]).width).toBeLessThanOrEqual(column().right - column().left + 1);
  });

  test("words are never cut: a table with too many of them scrolls sideways by itself", async () => {
    const row = (text: string) => `| ${Array.from({ length: 12 }, () => text).join(" | ")} |`;
    await openPage([row("Understanding"), row("---"), row("Extraordinary")].join("\n") + "\n");
    const wrapper = all(".table-wrapper")[0];
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);
    for (const el of all("td")) expect(lines(el)).toBe(1);
    expect(pane.scrollWidth).toBe(pane.clientWidth);
  });

  test("a new one looks like a table: as wide as the text, equal columns, a line between them", async () => {
    await openPage("Text.\n");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{Enter}/table");
    await pause(100);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => all("th").length).toBeGreaterThan(1);
    await pause(60);
    const [first, ...others] = all("th").map((el) => box(el).width);
    for (const width of others) expect(Math.abs(width - first)).toBeLessThan(2);
    expect(Math.abs(box(all("table.children")[0]).right - column().right)).toBeLessThan(1);
    expect(all("td, th").filter((el) => el.previousElementSibling && getComputedStyle(el).boxShadow === "none")).toEqual([]);
    await userEvent.keyboard("Item{Tab}Price{Tab}Note");
    // Filled in, the lines go: rows are what parts a table.
    expect(all("th").map((el) => getComputedStyle(el).boxShadow)).toEqual(["none", "none", "none"]);
  });
});

/** Clicks on the letter that starts `find` in a cell; `twice`: a double click. */
async function clickAt(words: string, find: string, twice = false) {
  const text = document.createTreeWalker(cell(words), NodeFilter.SHOW_TEXT).nextNode()!;
  const range = document.createRange();
  const at = text.nodeValue!.indexOf(find);
  range.setStart(text, at);
  range.setEnd(text, at + 1);
  const { left, top, height } = range.getBoundingClientRect();
  await commands.mouse("move", left + 1, top + height / 2);
  if (twice) await userEvent.dblClick(cell(words), { position: { x: left + 3 - box(cell(words)).left, y: top + height / 2 - box(cell(words)).top } });
  else {
    await commands.mouse("down");
    await commands.mouse("up");
  }
  await pause(60);
}
const selected = () => document.getSelection()!.toString();

describe("a click in a cell", () => {
  test("puts the caret where the pointer is, the first time too, whatever was there before", async () => {
    await openPage(`Text.\n\n${PRICES}`);
    await clickAt("Two shooting days, forty edited pictures", "forty");
    await userEvent.keyboard("X");
    expect(now()).toContain("| Two shooting days, Xforty edited pictures |");
    // From a cell to another, and from the text.
    await clickAt("$10,100", ",");
    await userEvent.keyboard("Y");
    expect(now()).toContain("$10Y,100");
    await userEvent.click(editor().querySelector("p")!);
    await clickAt("Website", "site");
    await userEvent.keyboard("Z");
    expect(now()).toContain("| WebZsite |");
  });

  test("and Backspace right after it deletes one letter, not the line", async () => {
    await openPage(PRICES);
    await clickAt("Photographs", "graphs");
    await userEvent.keyboard("{Backspace}");
    expect(now()).toContain("| Photgraphs |");
  });

  test("in an empty cell it can be typed at once", async () => {
    await openPage("| A | B |\n| --- | --- |\n|   | 2 |\n");
    const { left, top } = box(all("td")[0]);
    await commands.mouse("move", left + 20, top + 14);
    await commands.mouse("down");
    await commands.mouse("up");
    await userEvent.keyboard("one");
    expect(now()).toContain("| one | 2 |");
  });

  test("two clicks select the word, as in text", async () => {
    await openPage(PRICES);
    await clickAt("Fixed, half on signing and half on launch", "signing", true);
    expect(selected().trim()).toBe("signing");
    await userEvent.keyboard("{Meta>}b{/Meta}");
    expect(now()).toContain("Fixed, half on **signing** and half on launch");
  });

  test("a drag from one cell to another selects both, and one inside a cell its words", async () => {
    await openPage(PRICES);
    const [from, to] = [box(cell("Website")), box(cell("$2,800"))];
    await commands.mouse("move", from.left + 30, from.top + 14);
    await commands.mouse("down");
    await commands.mouse("move", from.left + 60, from.top + 15);
    await commands.mouse("move", to.left + 30, to.top + 14);
    await commands.mouse("up");
    await pause(40);
    expect(view().state.selection).toBeInstanceOf(CellSelection);
    expect(all(".selectedCell")).toHaveLength(6);
  });
});

describe("⇧ with an arrow", () => {
  const times = (key: string, n: number) => userEvent.keyboard(`{Shift>}${`{${key}}`.repeat(n)}{/Shift}`);

  test("selects the letters beside the caret, right after a click", async () => {
    await openPage(PRICES);
    await clickAt("$10,100", ",");
    await times("ArrowLeft", 2);
    expect(selected()).toBe("10");
    await userEvent.keyboard("{Meta>}b{/Meta}");
    expect(now()).toContain("$**10**,100");
    await clickAt("Two shooting days, forty edited pictures", "forty");
    await times("ArrowRight", 5);
    expect(selected()).toBe("forty");
  });

  test("at a cell's end it goes on to the next cell, and back", async () => {
    await openPage(PRICES);
    await clickAt("Website", "e");
    await userEvent.keyboard("{Meta>}{ArrowRight}{/Meta}");
    await times("ArrowRight", 1);
    expect(all(".selectedCell").map((el) => el.textContent)).toEqual(["Website", "Design, writing and build of eight pages with booking"]);
    await times("ArrowLeft", 1);
    expect(all(".selectedCell").map((el) => el.textContent)).toEqual(["Website"]);
    await times("ArrowDown", 1);
    expect(all(".selectedCell").map((el) => el.textContent)).toEqual(["Website", "Photographs"]);
  });

  test("in the middle of a cell of two lines, ⇧↓ selects down to the next line, not the cell below", async () => {
    await openPage("| A | B |\n| --- | --- |\n| first line<br>second line | x |\n| below | y |\n");
    const text = document.createTreeWalker(all("td")[0], NodeFilter.SHOW_TEXT).nextNode()!;
    document.getSelection()!.setBaseAndExtent(text, 2, text, 2);
    editor().focus();
    document.getSelection()!.setBaseAndExtent(text, 2, text, 2);
    await pause(60);
    await times("ArrowDown", 1);
    expect(all(".selectedCell")).toEqual([]);
    expect(selected()).toContain("rst line");
    expect(selected()).not.toContain("below");
  });
});
