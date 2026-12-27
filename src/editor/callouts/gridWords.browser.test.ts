// What is written after a photo grid is the page's, not the grid's (gridWords.ts), with
// real keys and what the file says after; and a grid that is deleted takes only photos.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { NodeSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { openTurnInto } from "../turnIntoMenu";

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
  await commands.mouse("up");
  manager.dispose();
  pane.remove();
  await ws.dispose();
});

/** A picture of a size, as an address of its own. */
function picture(width: number, height: number, hue: number): string {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const ink = canvas.getContext("2d")!;
  ink.fillStyle = `hsl(${hue} 60% 50%)`;
  ink.fillRect(0, 0, width, height);
  return canvas.toDataURL("image/png");
}
const SIZES: Record<string, [number, number]> = { a: [300, 200], b: [200, 300], c: [500, 210], d: [300, 200], e: [240, 240], f: [300, 200] };
/** The pictures by name: a file says `a`, `b`… where the page has their addresses. */
const NAMED = Object.fromEntries(Object.entries(SIZES).map(([name, [w, h]], i) => [name, picture(w, h, i * 55)]));
const spelled = (text: string) => text.replace(/\(([a-f])\)/g, (_, name: string) => `(${NAMED[name]})`);
const short = (text: string) => Object.entries(NAMED).reduce((all, [name, url]) => all.replaceAll(url, name), text);

const view = () => manager.session!.view!;
const editor = () => pane.querySelector<HTMLElement>(".ProseMirror")!;
const tiles = () => Array.from(editor().querySelectorAll<HTMLElement>(".layout-photo"));
const box = (el: Element) => el.getBoundingClientRect();
const now = () => short(manager.session!.currentMarkdown() ?? "");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A page of its own each time: one opened again has the caret where it was. */
let name = "Page.md";
let count = 0;
async function openPage(text: string) {
  name = `Page ${++count}.md`;
  await ws.writeOutside(name, spelled(text));
  expect(await manager.open(name)).toBe(true);
  const images = () => Array.from(editor().querySelectorAll<HTMLImageElement>("img:not(.ProseMirror-separator)"));
  await expect.poll(() => images().length > 0 && images().every((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  // Their rows are there once their sizes are known.
  await pause(60);
}
/** What is on the disk once the page is closed. */
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return short(await ws.read(name));
}


/** Selects the first photo by a click, as a person does. */
const clickPhoto = () => userEvent.click(tiles()[0]);
async function pasteText(text: string, html?: string) {
  // (What a script pastes is no person's edit without a key before it.)
  await userEvent.keyboard("{Shift}");
  const data = new DataTransfer();
  data.setData("text/plain", text);
  if (html) data.setData("text/html", html);
  view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}
/** The menu of the block's handle, by the keyboard: ⌘/ with the grid selected whole. */
async function menuOfGrid(item: string, open = () => userEvent.keyboard("{Meta>}/{/Meta}")) {
  view().focus();
  view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 0)));
  await open();
  const row = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')).find((el) => el.textContent?.startsWith(item));
  await expect.poll(row).toBeTruthy();
  row()!.click();
  await pause(50);
}

const GRID = "> [!gallery]\n> ![](a)\n> ![](b)\n";

describe("words after a grid", () => {
  test("photos picked from the / menu: the caret is below them, and Enter and Delete do what they say", async () => {
    ws.answerFilePanel(() => [{ name: "a.png", dataBase64: NAMED.a.split(",")[1], lastModified: 0 }]);
    name = "New.md";
    await ws.writeOutside(name, "");
    await manager.open(name);
    view().focus();
    await userEvent.keyboard("/photo");
    await pause(150);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => tiles().length).toBe(1);
    await pause(100);
    // (It can be seen there, before anything is typed.)
    expect(view().state.selection.$from.depth).toBe(1);
    await userEvent.keyboard("One.{Enter}Two.");
    expect(now()).toMatch(/^> \[!gallery\]\n> !\[\]\([^)]+\)\n\nOne\.\n\nTwo\.\n$/);
    await menuOfGrid("Delete");
    expect(now()).toBe("One.\n\nTwo.\n");
    view().focus();
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(now()).toContain("> [!gallery]");
    expect(await saved()).toMatch(/\)\n\nOne\.\n\nTwo\.\n$/);
  });

  // Where the caret is put in the grid: by nothing at all (the page begins with one), by a
  // photo that is clicked, by an arrow key from the line below.
  const WAYS: [string, () => Promise<unknown>][] = [
    ["a page that starts with a grid", async () => view().focus()],
    ["a photo that was clicked", clickPhoto],
    [
      "up from the line below",
      async () => {
        await userEvent.click(Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "After.")!);
        await userEvent.keyboard("{ArrowUp}");
      },
    ],
  ];
  for (const [way, there] of WAYS) {
    test(`${way}: typed, pasted, Enter, all below it`, async () => {
      const file = `${GRID}\nAfter.\n`;
      await openPage(file);
      await there();
      await userEvent.keyboard("Typed.");
      expect(await saved()).toBe(`${GRID}\nTyped.\n\nAfter.\n`);

      for (const [what, text, html, lines] of [
        ["a word", "Word", undefined, "Word\n"],
        ["blocks", "# Head\n\n- one\n- two", undefined, "# Head\n\n- one\n- two\n"],
        ["a table", "a\tb", "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>", "| A | B |\n| - | - |\n| 1 | 2 |\n"],
      ] as const) {
        await openPage(file);
        await there();
        await pasteText(text, html);
        await pause(150);
        const got = await saved();
        expect(got.startsWith(`${GRID}\n`), what).toBe(true);
        expect(got.slice(GRID.length + 1).replace(/ +/g, " ").replace(/:?-+/g, "-"), what).toBe(`${lines}\nAfter.\n`);
      }

      await openPage(file);
      await there();
      await userEvent.keyboard("{Enter}New line.");
      expect(await saved()).toBe(`${GRID}\nNew line.\n\nAfter.\n`);
    });
  }

  test("a word put together by an input method, and one picked without a key", async () => {
    await openPage(GRID);
    view().focus();
    view().dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(view().state.selection.$from.depth).toBe(1);
    view().dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await manager.closeCurrent();
    await openPage(GRID);
    view().focus();
    view().dom.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "🙂", bubbles: true, cancelable: true }));
    expect(now()).toBe(`${GRID}\n🙂\n`);
  });

  test("what was typed before the page was there", async () => {
    await openPage(GRID);
    manager.type("Early.");
    expect(await saved()).toBe(`${GRID}\nEarly.\n`);
  });

  test("a click below a grid that ends the page is below it", async () => {
    await openPage(`Before.\n\n${GRID}`);
    const [grid] = Array.from(editor().querySelectorAll("blockquote"));
    await commands.mouse("move", box(grid).left + 200, box(grid).bottom + 24);
    await commands.mouse("down");
    await commands.mouse("up");
    await pause(80);
    await userEvent.keyboard("Below.");
    expect(await saved()).toBe(`Before.\n\n${GRID}\nBelow.\n`);
  });

  test("looking at a grid, and walking through it, writes nothing", async () => {
    const file = `Before.\n\n${GRID}\nAfter.\n`;
    await openPage(file);
    await clickPhoto();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(await saved()).toBe(file);
    expect(ws.writes()).toEqual([]);
  });
});

describe("words a file has in a grid", () => {
  const FILE = "> [!gallery] Trip\n> ![](a)\n> Day *one*\n> and two\n> ![](b) beside it\n>\n> | A |\n> | - |\n> | 1 |\n>\n> ![A caption|300](c)\n\nAfter.\n";
  const WORDS = "Trip\n\nDay *one*\nand two\nbeside it\n\n| A |\n| - |\n| 1 |\n";

  test("stay where they are, and are written in as before", async () => {
    await openPage(FILE);
    const text = view().state.doc.textBetween(0, view().state.doc.content.size, "|");
    expect(text).toContain("and two");
    let at = 0;
    view().state.doc.descendants((node, pos) => void (node.isText && node.text === "and two" && (at = pos + node.nodeSize)));
    view().focus();
    const { node, offset } = view().domAtPos(at);
    document.getSelection()!.collapse(node, offset);
    await pause(50);
    await userEvent.keyboard("!");
    expect(await saved()).toBe(FILE.replace("and two", "and two!"));
  });

  for (const [how, act] of [
    ["the menu's Delete", () => menuOfGrid("Delete")],
    // (What a click on the handle opens.)
    ["the handle's Delete", () => menuOfGrid("Delete", async () => (await userEvent.keyboard("{Shift}"), openTurnInto(view(), null)))],
    [
      "Backspace with the grid selected",
      async () => {
        view().focus();
        view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 0)));
        await userEvent.keyboard("{Backspace}");
      },
    ],
  ] as const) {
    test(`${how} takes the photos and their captions, no word, and one undo brings them back`, async () => {
      await openPage(FILE);
      await act();
      const left = now();
      view().focus();
      await userEvent.keyboard("{Meta>}z{/Meta}");
      expect(await saved()).toBe(FILE);
      await openPage(FILE);
      await act();
      expect(await saved()).toBe(`${WORDS}\nAfter.\n`);
      expect(left).not.toContain("gallery");
    });
  }

  test("Move text below takes the words out and leaves the photos", async () => {
    await openPage(FILE);
    view().focus();
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 0)));
    await userEvent.click(pane.querySelector<HTMLElement>(".callout-menu-button")!);
    const row = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Move text below");
    await expect.poll(row).toBeTruthy();
    row()!.click();
    await pause(50);
    expect(await saved()).toBe(`> [!gallery]\n> ![](a)\n> ![](b)\n> ![A caption|300](c)\n\n${WORDS}\nAfter.\n`);
  });

  test("Move text below takes a heading with the photo in it, once (an outside reviewer, 2026-12-24)", async () => {
    await openPage("> [!gallery]\n> ![](a)\n>\n> ## Trip ![Lake](b)\n\nAfter.\n");
    view().focus();
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 0)));
    await userEvent.click(pane.querySelector<HTMLElement>(".callout-menu-button")!);
    const row = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Move text below");
    await expect.poll(row).toBeTruthy();
    row()!.click();
    await pause(50);
    expect(await saved()).toBe("> [!gallery]\n> ![](a)\n\n## Trip ![Lake](b)\n\nAfter.\n");
  });
});
