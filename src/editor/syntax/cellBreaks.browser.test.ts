// `<br>` in table cells (gap 34): shown as a line break, kept as written,
// and made by Shift+Enter, by typing `<br>`, or by pasting several lines into
// a cell. The fixtures blocks/table-br*.md check the bytes of what a file has.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../../styles.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

const TABLE = "| A           | B   |\n| ----------- | --- |\n| one<br/>two | end |\n| <br>        | x   |\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Table.md": TABLE, "Text.md": "a<br>b\n" });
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
const cells = () => Array.from(editor().querySelectorAll<HTMLElement>("td, th"));
const cell = (text: string) => cells().find((c) => c.textContent === text)!;

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** Puts the caret at the end of the cell showing `text`. */
async function caretAtEndOf(text: string) {
  const view = manager.session!.view!;
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if ((node.type.name === "table_cell" || node.type.name === "table_header") && node.textContent === text) at = pos + node.nodeSize - 2;
    return at < 0;
  });
  expect(at).toBeGreaterThan(0);
  await userEvent.click(cell(text));
  // Crepe selects a clicked cell's paragraph as a whole a frame later.
  await new Promise((r) => setTimeout(r, 50));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
  view.focus();
  await new Promise((r) => setTimeout(r, 50));
}

describe("a <br> in a cell", () => {
  test("is shown as a line break, not as its source", async () => {
    await openPage("Table.md");
    const twoLines = cells()[2];
    expect(twoLines.querySelector(".cell-break br")).not.toBeNull();
    expect(twoLines.textContent).toBe("onetwo");
    // The line break really breaks the line.
    const [one, two] = Array.from(twoLines.querySelectorAll("p")[0].childNodes).filter((n) => n.nodeType === Node.TEXT_NODE);
    const range = document.createRange();
    range.selectNodeContents(one);
    const first = range.getBoundingClientRect();
    range.selectNodeContents(two);
    expect(range.getBoundingClientRect().top).toBeGreaterThan(first.top);
    // A lone one is kept too, not taken for an empty cell.
    expect(cells()[4].querySelector(".cell-break")).not.toBeNull();
  });

  test("keeps its spelling when another cell is edited", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Table.md")).toBe(TABLE.replace("| end |\n", "| end! |\n").replace("| --- |", "| ---- |").replace("| B   |", "| B    |").replace("| x   |", "| x    |"));
  });

  test("outside a table stays as it was", async () => {
    await openPage("Text.md");
    expect(editor().querySelector(".cell-break")).toBeNull();
  });
});

test("copied and pasted, it keeps its spelling", async () => {
  await openPage("Table.md");
  const view = manager.session!.view!;
  let from = -1;
  view.state.doc.descendants((node, pos) => {
    if (from < 0 && node.type.name === "table_cell") from = pos + 2;
    return from < 0;
  });
  const copied = view.serializeForClipboard(view.state.doc.slice(from, from + "one<two".length)).dom.innerHTML;
  await caretAtEndOf("x");
  view.pasteHTML(copied);
  expect(await manager.closeCurrent()).toBe(true);
  expect(await ws.read("Table.md")).toContain("| xone<br/>two |");
});

describe("a line break in a cell is made", () => {
  test("by pasting HTML with line breaks", async () => {
    await openPage("Table.md");
    await caretAtEndOf("x");
    manager.session!.view!.pasteHTML("<p>first <strong>bold</strong><br>second</p>");
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Table.md");
    expect(saved).toContain("| xfirst **bold**<br>second |");
    expect(saved.trim().split("\n")).toHaveLength(4);
  });

  // ProseMirror parses pasted HTML in the cell's context, and a cell holds
  // one paragraph, so it put each paragraph into a cell of its own: new
  // columns, the header over the wrong cells. Most apps on macOS put HTML
  // like this on the clipboard.
  for (const [name, html] of [
    ["paragraphs", "<p>first</p><p>second</p>"],
    ["divs", "<meta charset='utf-8'><div>first</div><div>second</div>"],
  ]) {
    test(`by pasting HTML of several ${name}`, async () => {
      await openPage("Table.md");
      await caretAtEndOf("end");
      paste("first\nsecond", html);
      expect(await manager.closeCurrent()).toBe(true);
      expect(await ws.read("Table.md")).toBe(
        "| A           | B                  |\n" +
          "| ----------- | ------------------ |\n" +
          "| one<br/>two | endfirst<br>second |\n" +
          "| <br>        | x                  |\n",
      );
    });
  }

  test("by Shift+Enter, saved as <br>", async () => {
    await openPage("Table.md");
    await caretAtEndOf("x");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}y");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Table.md")).toContain("| x<br>y |");
  });

  test("by Shift+Enter right after one click on the cell", async () => {
    // The caret is where the pointer was (tableLook.ts): past the text, at its end.
    await openPage("Table.md");
    const line = cell("end").querySelector("p")!;
    const { width, height } = line.getBoundingClientRect();
    await userEvent.click(line, { position: { x: width - 2, y: height / 2 } });
    await new Promise((r) => setTimeout(r, 100));
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}y");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Table.md")).toContain("| end<br>y |");
  });

  test("by typing <br>", async () => {
    await openPage("Table.md");
    await caretAtEndOf("x");
    await userEvent.keyboard("<br>y");
    expect(editor().querySelectorAll(".cell-break")).toHaveLength(3);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Table.md")).toContain("| x<br>y |");
  });

  test("by pasting several lines", async () => {
    await openPage("Table.md");
    await caretAtEndOf("x");
    const view = manager.session!.view!;
    const data = new DataTransfer();
    data.setData("text/plain", "first\nsecond **bold**\n\nthird");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Table.md");
    expect(saved).toContain("| xfirst<br>second **bold**<br>third |");
    // Still one table of three rows.
    expect(saved.trim().split("\n")).toHaveLength(4);
  });
});

/** Pastes `text` (and `html` when given) as the system's clipboard would. */
function paste(text: string, html?: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  if (html) data.setData("text/html", html);
  manager.session!.view!.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

/** The saved table, and what the file holds after it. */
async function tableAndRest(path: string) {
  expect(await manager.closeCurrent()).toBe(true);
  const saved = await ws.read(path);
  const end = saved.indexOf("\n\n");
  return end < 0 ? [saved, ""] : [saved.slice(0, end + 1), saved.slice(end + 2)];
}

// A cell holds one line, so only paragraphs can join it. Anything else
// pasted there goes right after the table, and the table stays whole:
// nothing is dropped, and no markup is lost (gap 34, review of batch5-rest).
describe("pasting more than lines into a cell", () => {
  test("an image between lines: the first line joins the cell, the rest goes after the table", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("first\n\n![pic](pic.png)\n\nthird");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toBe(
      "| A           | B        |\n| ----------- | -------- |\n| one<br/>two | endfirst |\n| <br>        | x        |\n",
    );
    expect(rest).toBe("![pic](pic.png)\n\nthird\n");
  });

  test("a list keeps its markers, after the table", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("- apples\n- pears");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toBe(TABLE);
    expect(rest).toBe("- apples\n- pears\n");
  });

  test("a math block keeps its $$, after the table", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("$$\na^2\n$$");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toBe(TABLE);
    expect(rest).toBe("$$\na^2\n$$\n");
  });

  test("a heading keeps its #, after the table", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("one\n# two");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toContain("| endone |");
    expect(table.trim().split("\n")).toHaveLength(4);
    expect(rest).toBe("# two\n");
  });

  test("HTML with a list: the list goes after the table", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("first\na\nb", "<p>first</p><ul><li>a</li><li>b</li></ul>");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toContain("| endfirst |");
    expect(table.trim().split("\n")).toHaveLength(4);
    expect(rest).toBe("- a\n- b\n");
  });

  test("HTML with an image between paragraphs: all of it in the cell, the image kept", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("first\nthird", "<p>first</p><img src='pic.png'><p>third</p>");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toContain("| endfirst<br>![](pic.png)<br>third |");
    expect(table.trim().split("\n")).toHaveLength(4);
    expect(rest).toBe("");
  });

  test("text selected in the cell stays when nothing pasted joins it", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    const view = manager.session!.view!;
    const end = view.state.selection.from;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end - 3, end)));
    paste("- apples\n- pears");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toBe(TABLE);
    expect(rest).toBe("- apples\n- pears\n");
  });

  // A phrase copied from inside a heading, a list item, a quote or code on a
  // web page comes as HTML of that one block: it is one line, and joins the
  // cell as text, as before.
  for (const [name, html] of [
    ["a heading", "<h2>word</h2>"],
    ["a list item", "<li>word</li>"],
    ["a quote", "<blockquote>word</blockquote>"],
    ["code", "<pre>word</pre>"],
  ]) {
    test(`a phrase from inside ${name} joins the cell`, async () => {
      await openPage("Table.md");
      await caretAtEndOf("end");
      paste("word", html);
      const [table, rest] = await tableAndRest("Table.md");
      expect(table).toContain("| endword |");
      expect(table.trim().split("\n")).toHaveLength(4);
      expect(rest).toBe("");
    });
  }

  test("lines from inside code: a line break for each", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("one\ntwo", "<pre>one\ntwo</pre>");
    const [table, rest] = await tableAndRest("Table.md");
    expect(table).toContain("| endone<br>two |");
    expect(table.trim().split("\n")).toHaveLength(4);
    expect(rest).toBe("");
  });

  test("a table copied from a web page is not taken apart into lines", async () => {
    await openPage("Table.md");
    await caretAtEndOf("end");
    paste("c1\tc2", "<table><tr><td>c1</td><td>c2</td></tr></table>");
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Table.md");
    expect(saved).not.toContain("c1<br>c2");
    expect(saved).toContain("c1");
    expect(saved).toContain("c2");
  });
});
