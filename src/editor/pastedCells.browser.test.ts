// Cells pasted into a table take the place of those from the chosen one on
// (syntax/pastedCells.ts), in WebKit with the real Crepe, by the clipboard, and
// judged by what is saved.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { cellAround, CellSelection } from "@milkdown/kit/prose/tables";
import { AuthoringPage } from "./callouts/authoringPage";

const page = new AuthoringPage();
beforeEach(() => page.setUp());
afterEach(() => page.tearDown());

/** Selects the cells from the one that starts with `from` to that with `to`. */
function selectCells(from: string, to = from) {
  const { state } = page.view;
  const cell = (text: string) => cellAround(state.doc.resolve(page.place(text)!))!;
  page.view.dispatch(state.tr.setSelection(new CellSelection(cell(from), cell(to))));
}
function selectTextOf(text: string) {
  const { state } = page.view;
  const at = page.place(text)!;
  page.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at, at + text.length)));
}
/** Those cells as ⌘C puts them on the clipboard. */
async function copied(from: string, to = from): Promise<DataTransfer> {
  selectCells(from, to);
  return copy();
}
async function copy(): Promise<DataTransfer> {
  await userEvent.keyboard("{Shift}");
  const data = new DataTransfer();
  page.view.dom.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
  return data;
}
const html = (text: string) => {
  const data = new DataTransfer();
  data.setData("text/html", text);
  data.setData("text/plain", "as text");
  return data;
};
async function put(data: DataTransfer) {
  await userEvent.keyboard("{Shift}");
  page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  page.view.state.doc.check();
}

const FROM = "| aa | bb |\n| -- | -- |\n| cc | dd |\n| ee | **f** |\n";
/** The last table of `text`, without its spaces and alignments. */
const last = (text = page.markdown) => text.trim().split("\n\n").at(-1)!.replace(/ +/g, "").replace(/:?-+/g, "-");

describe("cells copied in a table", () => {
  test.each<[string, [string, string], string, string]>([
    ["in place of those there", ["cc", "dd"], "e█1", "|c1|c2|c3|\n|-|-|-|\n|cc|dd|e3|\n|g1|g2|g3|"],
    ["a column of them", ["dd", "f"], "e█1", "|c1|c2|c3|\n|-|-|-|\n|dd|e2|e3|\n|**f**|g2|g3|"],
    ["over the header", ["cc", "dd"], "c█1", "|cc|dd|c3|\n|-|-|-|\n|e1|e2|e3|\n|g1|g2|g3|"],
    ["with a header, in the middle", ["aa", "dd"], "e█1", "|c1|c2|c3|\n|-|-|-|\n|aa|bb|e3|\n|cc|dd|g3|"],
    ["in the last cell: rows and columns are added", ["cc", "f"], "g█3", "|c1|c2|c3||\n|-|-|-|-|\n|e1|e2|e3||\n|g1|g2|cc|dd|\n|||ee|**f**|"],
    ["the whole table, over the last header cell", ["aa", "f"], "c█3", "|c1|c2|aa|bb|\n|-|-|-|-|\n|e1|e2|cc|dd|\n|g1|g2|ee|**f**|"],
    ["one of them", ["dd", "dd"], "e█2", "|c1|c2|c3|\n|-|-|-|\n|e1|dd|e3|\n|g1|g2|g3|"],
  ])("%s, and one undo gives back what was there", async (_, [from, to], caret, after) => {
    const text = `${FROM}\n| c1 | c2 | c3 |\n| -- | -- | -- |\n| e1 | e2 | e3 |\n| g1 | g2 | g3 |\n`;
    await page.open(text.replace(caret.replace("█", ""), caret));
    const at = page.view.state.selection.from;
    const data = await copied(from, to);
    page.caretAt(at);
    const before = page.markdown;
    await put(data);
    expect(last()).toBe(after);
    await page.expectOneUndo(before);
    expect((await page.saved()).split("\n\n")[0]).toBe(FROM.trim());
    expect(last()).toBe(after);
  });

  test("what is typed next goes after the last of them, and takes nothing with it", async () => {
    await page.open(`${FROM}\n| c1 | c2 |\n| - | - |\n| e█1 | e2 |\n`);
    const at = page.view.state.selection.from;
    const data = await copied("cc", "dd");
    page.caretAt(at);
    await page.press("x");
    await put(data);
    await page.press("!");
    expect(last()).toBe("|c1|c2|\n|-|-|\n|cc|dd!|");
    // One undo for what was typed after, one for the paste, and what was typed right before it stays.
    await page.press("{Meta>}z{/Meta}");
    expect(last()).toBe("|c1|c2|\n|-|-|\n|cc|dd|");
    await page.press("{Meta>}z{/Meta}");
    expect(last()).toBe("|c1|c2|\n|-|-|\n|ex1|e2|");
  });

  test("the very first press on the page starts such a drag too, and a drag within a cell marks its text", async () => {
    await page.open("| aaaa | bbbb |\n| - | - |\n| cccc | dddd |\n| eeee | ffff |\n");
    const at = (text: string, x = 4) => {
      const { left, top, bottom } = page.view.coordsAtPos(page.place(text)!);
      return [left + x, (top + bottom) / 2] as const;
    };
    const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
      await commands.mouse("move", ...from);
      await commands.mouse("down");
      for (let i = 1; i <= 8; i++) await commands.mouse("move", from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8);
      await commands.mouse("up");
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    // (Crepe selects the cell's line right after the press. When the browser wants to
    // drag that away, sometimes, it isn't let; and only while the button is down.)
    const isKept = () => !page.view.dom.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true }));
    await commands.mouse("move", ...at("aaaa"));
    await commands.mouse("down");
    expect(isKept()).toBe(true);
    await commands.mouse("up");
    expect(isKept()).toBe(false);
    await drag([page.view.coordsAtPos(page.place("cccc")! + 1).left, at("cccc")[1]], at("ffff", 8));
    const { selection } = page.view.state;
    expect(selection).toBeInstanceOf(CellSelection);
    const texts: string[] = [];
    (selection as CellSelection).forEachCell((cell) => void texts.push(cell.textContent));
    expect(texts).toEqual(["cccc", "dddd", "eeee", "ffff"]);
    // Cut, and pasted back where the first of them was.
    const before = page.markdown;
    const data = new DataTransfer();
    page.view.dom.dispatchEvent(new ClipboardEvent("cut", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(page.markdown).not.toContain("cccc");
    await put(data);
    expect(page.markdown).toBe(before);
    page.caretAt(page.place("bbbb")! + 1);
    await drag(at("bbbb", 1), at("bbbb", 60));
    expect(page.view.state.selection).not.toBeInstanceOf(CellSelection);
  });

  test("into the table they are from, and with text selected in the cell", async () => {
    await page.open(FROM);
    const data = await copied("cc", "dd");
    selectTextOf("ee");
    await put(data);
    expect(last()).toBe("|aa|bb|\n|-|-|\n|cc|dd|\n|cc|dd|");
  });

  test("over selected cells: from the first of them on, and as often as they fit in evenly", async () => {
    const text = `${FROM}\n| c1 | c2 | c3 |\n| - | - | - |\n| e1 | e2 | e3 |\n| g1 | g2 | g3 |\n`;
    await page.open(text);
    const one = await copied("dd");
    const two = await copied("cc", "dd");
    selectCells("e2", "g3");
    await put(one);
    expect(last()).toBe("|c1|c2|c3|\n|-|-|-|\n|e1|dd|dd|\n|g1|dd|dd|");
    await page.open(text);
    selectCells("e1", "g3");
    await put(two);
    expect(last()).toBe("|c1|c2|c3|\n|-|-|-|\n|cc|dd|e3|\n|g1|g2|g3|");
    await page.open(text);
    selectCells("e2", "g3");
    await put(two);
    expect(last()).toBe("|c1|c2|c3|\n|-|-|-|\n|e1|cc|dd|\n|g1|cc|dd|");
  });

  test("selected by dragging the mouse over them", async () => {
    await page.open(`${FROM}\n| c1 | c2 |\n| - | - |\n| e█1 | e2 |\n`);
    const at = page.view.state.selection.from;
    const middle = (text: string) => {
      const { left, top, bottom } = page.view.coordsAtPos(page.place(text)! + 1);
      return [left, (top + bottom) / 2] as const;
    };
    await commands.mouse("move", ...middle("cc"));
    await commands.mouse("down");
    await commands.mouse("move", ...middle("dd"));
    await commands.mouse("up");
    // Not the text from the middle of one to the middle of the other; and it stays so.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(page.view.state.selection).toBeInstanceOf(CellSelection);
    const data = await copy();
    page.caretAt(at);
    await put(data);
    expect(last()).toBe("|c1|c2|\n|-|-|\n|cc|dd|");
  });

  test("a column keeps its alignment, a new one has the one it came with; the rest of the file stays as written", async () => {
    await page.open("| aa | bb |\n|:--:|---:|\n| cc | dd |\n\n|c1|c2|\n|:-:|-|\n|e1|e█2|\n|   g1   |g2|\n");
    const at = page.view.state.selection.from;
    const data = await copied("cc", "dd");
    page.caretAt(at);
    await put(data);
    const cells: string[] = [];
    page.view.state.doc.child(1).descendants((node) => void (/table_(cell|header)$/.test(node.type.name) && cells.push(`${node.textContent} ${node.attrs.alignment}`)));
    expect(cells).toEqual(["c1 center", "c2 null", " right", "e1 center", "cc null", "dd right", "g1 center", "g2 null", " right"]);
    expect((await page.saved()).split("\n\n")[0]).toBe("| aa | bb |\n|:--:|---:|\n| cc | dd |");
    // With as many columns as before, only the rows pasted into are written again.
    await page.open("| aa |\n| - |\n| cc |\n\n|c1|c2|\n|:-:|-|\n|e1|e█2|\n|   g1   |g2|\n");
    const there = page.view.state.selection.from;
    const one = await copied("cc");
    page.caretAt(there);
    await put(one);
    expect((await page.saved()).split("\n\n")[1]).toMatch(/^\|c1\|c2\|\n\|:-:\|-\|\n\| ?e1 ?\| ?cc ?\|\n\| {3}g1 {3}\|g2\|\n$/);
  });

  test("cells of a row that are hidden, past the header's, stay hidden and where they are", async () => {
    await page.open("| c1 | c2 |\n| -- | -- |\n| e1 | e2 | hidden |\n| g█1 | g2 |\n");
    const at = page.view.state.selection.from;
    const data = await copied("c1", "c2");
    page.caretAt(at);
    await put(data);
    expect((await page.saved())).toBe("| c1 | c2 |\n| -- | -- |\n| e1 | e2 | hidden |\n| c1 | c2 |\n");
  });

  test("in a card and in a list", async () => {
    await page.open(`${FROM}\n> [!card] T\n>\n> | c1 |\n> | -- |\n> | e█1 |\n`);
    const at = page.view.state.selection.from;
    const data = await copied("dd", "f");
    page.caretAt(at);
    await put(data);
    expect((await page.saved()).split("\n").slice(-4).map((line) => line.replace(/ +/g, "").replace(/:?-+/g, "-"))).toEqual([">|-|", ">|dd|", ">|**f**|", ""]);
  });
});

describe("cells of another program", () => {
  const TABLE = "| c1 | c2 |\n| -- | -- |\n| e█1 | e2 |\n| g1 | g2 |\n";
  test.each<[string, string, string]>([
    ["one row", "<meta charset='utf-8'><table><tbody><tr><td>x</td><td><b>y</b></td></tr></tbody></table>", "|c1|c2|\n|-|-|\n|x|**y**|\n|g1|g2|"],
    ["rows, as a spreadsheet writes them", "<html><body>\n<!--StartFragment-->\n<style>td{mso-x:1}</style><table border=0><colgroup><col width=87><col width=87></colgroup><tr height=21><td height=21 class=xl65>1</td><td>2</td></tr>\n<tr><td>3</td><td></td></tr></table>\n<!--EndFragment-->\n</body></html>", "|c1|c2|\n|-|-|\n|1|2|\n|3||"],
    ["with a header of its own", "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>x</td></tr></tbody></table>", "|c1|c2|\n|-|-|\n|h|e2|\n|x|g2|"],
    ["wide and tall ones take the room they had", "<table><tr><td colspan=2>w</td></tr><tr><td rowspan=2>t</td><td>x</td></tr><tr><td>y</td></tr></table>", "|c1|c2|\n|-|-|\n|w||\n|t|x|\n||y|"],
    ["a single one", "<table><tr><td>x</td></tr></table>", "|c1|c2|\n|-|-|\n|x|e2|\n|g1|g2|"],
  ])("%s", async (_, clipboard, after) => {
    await page.open(TABLE);
    const before = page.markdown;
    await put(html(clipboard));
    expect(last()).toBe(after);
    await page.expectOneUndo(before);
    expect(last(await page.saved())).toBe(after);
  });

  test("a table with text around it isn't cells, and a word isn't either", async () => {
    await page.open(TABLE);
    await put(html("<p>see</p><table><tr><th>h</th></tr><tr><td>x</td></tr></table>"));
    for (const word of ["c1", "c2", "e", "1", "e2", "g1", "g2", "see", "h", "x"]) expect(page.view.state.doc.textContent).toContain(word);
    await page.open(TABLE);
    await put(html("<b>word</b>"));
    expect(last()).toBe("|c1|c2|\n|-|-|\n|e**word**1|e2|\n|g1|g2|");
  });

  test("outside a table they are a table of their own, as before", async () => {
    await page.open("one█\n");
    await put(html("<table><tr><td>x</td><td>y</td></tr><tr><td>1</td><td>2</td></tr></table>"));
    expect(last()).toBe("|x|y|\n|-|-|\n|1|2|");
  });
});
