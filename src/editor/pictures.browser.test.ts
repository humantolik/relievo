// Pictures dropped and pasted into a page in WebKit with the real Crepe: where
// they go, and where the caret is after them (tester 1, findings 7, 8 and 16).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const PAGE = `First words here.

- one
- two

> [!note] Title
> Body.

| A   | B   |
| --- | --- |
| one | two |

\`\`\`
code
\`\`\`

Last words.
`;
const PIC = "![](./Page/_assets/pic.png)";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": PAGE });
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

const view = () => manager.session!.view!;
const blocks = () => Array.from(view().dom.querySelectorAll<HTMLElement>("p, pre, .milkdown-code-block"));
const block = (text: string) => blocks().find((el) => el.textContent?.includes(text))!;
const file = (name = "pic.png", type = "image/png") => new File([new Uint8Array([137, 80, 78, 71])], name, { type });

function data(...files: File[]) {
  const transfer = new DataTransfer();
  for (const f of files) transfer.items.add(f);
  return transfer;
}

/** Lets files go at a point, as Finder's drag does. */
function dropAt(x: number, y: number, ...files: File[]) {
  const target = document.elementFromPoint(x, y)!;
  target.dispatchEvent(new DragEvent("drop", { clientX: x, clientY: y, dataTransfer: data(...files), bubbles: true, cancelable: true }));
}

/** Lets files go on the upper (0.2) or lower (0.8) part of the block holding `text`, in the middle of a word. */
function dropOn(text: string, height: number, ...files: File[]) {
  const range = document.createRange();
  range.selectNodeContents(block(text));
  const box = range.getBoundingClientRect();
  dropAt(box.left + 30, box.top + box.height * height, ...files);
}

const paste = (...files: File[]) =>
  view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data(...files), bubbles: true, cancelable: true }));

/** The caret in the text `text`, after its first `offset` characters. */
function caretIn(text: string, offset: number) {
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + offset;
    return at < 0;
  });
  view().focus();
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
}

async function open(text = PAGE) {
  if (text !== PAGE) await ws.writeOutside("Page.md", text);
  expect(await manager.open("Page.md")).toBe(true);
}
const landed = () => expect.poll(() => manager.session!.currentMarkdown()).toContain("/_assets/");
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Page.md");
}

describe("a dropped picture", () => {
  test.each([
    ["the upper half of a paragraph: above it", "First words", 0.2, PAGE.replace("First", `${PIC}\n\nmine\n\nFirst`)],
    ["the lower half of a paragraph: below it", "First words", 0.8, PAGE.replace("here.\n", `here.\n\n${PIC}\n\nmine\n`)],
    ["a list item: in the item, below its line", "one", 0.2, PAGE.replace("- one\n", `- one\n\n  ${PIC}\n\n  mine\n`)],
    ["the upper half of a callout's header: above the callout", "[!note]", 0.1, PAGE.replace("> [!note]", `${PIC}\n\nmine\n\n> [!note]`)],
    ["the lower half of a callout's text: in the callout", "[!note]", 0.9, PAGE.replace("> Body.\n", `> Body.\n>\n> ${PIC}\n>\n> mine\n`)],
    ["the last paragraph: below it", "Last words", 0.8, `${PAGE}\n${PIC}\n\nmine\n`],
  ])("on %s, and what is typed next goes under it", async (_, on, height, expected) => {
    await open();
    dropOn(on, height, file());
    await landed();
    await userEvent.keyboard("mine");
    expect(await saved()).toBe(expected);
  });

  test.each([
    ["first row: above the table", "A", (table: string) => `${PIC}\n\n${table}`],
    ["last row: below the table", "one", (table: string) => `${table}\n${PIC}\n`],
  ])("on a table's %s, which stays whole", async (_, on, expected) => {
    await open();
    const cell = Array.from(view().dom.querySelectorAll("td, th")).find((el) => el.textContent === on)!.getBoundingClientRect();
    // The table's view keeps drops to itself: the pane around the page takes them (EditorPane.tsx).
    dropAt(cell.left + 10, cell.top + 5, file());
    expect(manager.session!.isDirty).toBe(false);
    manager.session!.dropFiles([file()], { x: cell.left + 10, y: cell.top + 5 });
    await landed();
    const table = "| A   | B   |\n| --- | --- |\n| one | two |\n";
    expect(await saved()).toBe(PAGE.replace(table, expected(table)));
  });

  test("below the page's text goes to its end, and above it to its start", async () => {
    await open("Only line.\n");
    const line = block("Only line").getBoundingClientRect();
    manager.session!.dropFiles([file()], { x: line.left, y: line.bottom + 300 });
    await landed();
    manager.session!.dropFiles([file("top.png")], { x: line.left, y: line.top - 40 });
    await expect.poll(() => manager.session!.currentMarkdown()).toContain("top.png");
    expect(await saved()).toBe(`![](./Page/_assets/top.png)\n\nOnly line.\n\n${PIC}\n`);
  });

  test("the line under it isn't saved while nothing is typed in it, and undo leaves the text whole", async () => {
    await open();
    dropOn("First words", 0.8, file());
    await landed();
    expect(manager.session!.currentMarkdown()).toBe(PAGE.replace("here.\n", `here.\n\n${PIC}\n`));
    for (let i = 0; i < 3; i++) await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(await saved()).toBe(PAGE);
  });
});

describe("a pasted picture", () => {
  test.each([
    ["on an empty line: there, with the caret under it", "Last words.", 11, "{Enter}", `${PAGE}\n${PIC}\n\nmine\n`],
    ["at the end of a line: below it", "First words here.", 17, "", PAGE.replace("here.\n", `here.\n\n${PIC}\n\nmine\n`)],
    ["in the middle of a word: below the line, which stays whole", "First words here.", 8, "", PAGE.replace("here.\n", `here.\n\n${PIC}\n\nmine\n`)],
    ["at the start of a line: above it", "Last words.", 0, "", PAGE.replace("Last", `${PIC}\n\nmineLast`)],
    ["in a table cell: below the table", "two", 1, "", PAGE.replace("| one | two |\n", `| one | two |\n\n${PIC}\n\nmine\n`)],
    ["on a new list item: the item's own", "two", 3, "{Enter}", PAGE.replace("- two\n", `- two\n- ${PIC}\n\n  mine\n`)],
  ])("%s", async (_, on, offset, keys, expected) => {
    await open();
    // In the list "two" comes first, in the table second.
    caretIn(on, offset);
    if (_.includes("table")) {
      let at = -1;
      view().state.doc.descendants((node, pos) => {
        if (node.type.name === "table_cell" && node.textContent === "two") at = pos + 3;
      });
      view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
    }
    if (keys) {
      await userEvent.keyboard(keys);
      await new Promise((r) => setTimeout(r, 50));
    }
    paste(file());
    // Typed at once, before the file is stored.
    await userEvent.keyboard("mine");
    await landed();
    expect(await saved()).toBe(expected);
  });

  test("a slow one still lands above what was typed meanwhile", async () => {
    ws.delayUploads(800);
    await open("Words.\n");
    caretIn("Words.", 6);
    paste(file());
    await userEvent.keyboard("one{Enter}two");
    await landed();
    await userEvent.keyboard(" and on");
    expect(await saved()).toBe(`Words.\n\n${PIC}\n\none\n\ntwo and on\n`);
  });

  test("one that couldn't be stored leaves the caret where it was", async () => {
    await open("Words.\n");
    ws.failUploads(1);
    caretIn("Words.", 6);
    paste(file());
    await expect.poll(() => manager.getSnapshot().note ?? "").toContain("Couldn't add the image");
    await userEvent.keyboard(" More.");
    expect(await saved()).toBe("Words. More.\n");
  });
});

describe("an empty line of the page's own, with a picture pasted on it", () => {
  const PAGES: [string, string][] = [
    ["on the page", "One\n\n<br />\n\nTwo\n"],
    ["in a card", "> [!card] T\n>\n> One\n>\n> <br />\n>\n> Two\n"],
    ["in a list", "- One\n-\n- Two\n"],
  ];
  const emptyLine = () => {
    let at = -1;
    view().state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === "paragraph" && node.content.size === 0) at = pos + 1;
    });
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
  };

  test.each(PAGES.slice(0, 2))("gives its place to the picture (%s)", async (_, page) => {
    await open(page);
    emptyLine();
    paste(file());
    await landed();
    expect(await saved()).toBe(page.replace("<br />", PIC));
  });

  test.each(PAGES)("is in the file again once the picture is undone (%s)", async (_, page) => {
    await open(page);
    emptyLine();
    paste(file());
    await landed();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(manager.session!.currentMarkdown()).not.toContain("_assets");
    // (Changed and changed back, so that it is saved.)
    caretIn("Two", 3);
    await userEvent.keyboard("!");
    expect(await saved()).toBe(page.replace("Two", "Two!"));
  });

  test.each(PAGES)("stays in it when the picture can't be stored (%s)", async (_, page) => {
    await open(page);
    ws.failUploads(1);
    emptyLine();
    paste(file());
    await expect.poll(() => manager.getSnapshot().note ?? "").toContain("Couldn't add the image");
    caretIn("Two", 3);
    await userEvent.keyboard("!");
    expect(await saved()).toBe(page.replace("Two", "Two!"));
  });
});

describe("a file that isn't a picture", () => {
  test("dropped or pasted, it changes nothing and the page says so", async () => {
    await open();
    dropOn("First words", 0.2, file("contract.pdf", "application/pdf"));
    await expect.poll(() => manager.getSnapshot().note).toBe("“contract.pdf” wasn't added: only pictures can go on a page for now.");
    manager.dismissNote();
    caretIn("First words", 3);
    paste(file("a.pdf", "application/pdf"), file("b.zip", "application/zip"));
    await expect.poll(() => manager.getSnapshot().note).toBe("“a.pdf” and 1 more weren't added: only pictures can go on a page for now.");
    expect(manager.session!.isDirty).toBe(false);
  });

  test("with a picture among them, the picture is added", async () => {
    await open("Words.\n");
    dropOn("Words", 0.8, file("a.pdf", "application/pdf"), file());
    await landed();
    expect(manager.getSnapshot().note).toContain("“a.pdf” wasn't added");
    expect(await saved()).toBe(`Words.\n\n${PIC}\n`);
  });
});
