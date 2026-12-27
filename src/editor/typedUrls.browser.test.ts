// Web and mail addresses typed in the real editor (tester 1, finding 13).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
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

const editor = () => container.querySelector<HTMLElement>(".ProseMirror")!;
/** The links on the page, as `text → where it goes`. */
const links = () => Array.from(editor().querySelectorAll("a"), (a) => `${a.textContent} → ${a.getAttribute("href")}`);

async function open(text = "") {
  await ws.writeOutside("Page.md", text);
  expect(await manager.open("Page.md")).toBe(true);
  await userEvent.click(editor().querySelector("p") ?? editor());
}
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Page.md");
}
/** The caret right after `text`. */
function caretAfter(text: string) {
  const view = manager.session!.view!;
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isTextblock && node.textContent.includes(text)) at = pos + 1 + node.textContent.indexOf(text) + text.length;
    return at < 0;
  });
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
}

describe("a typed address is a link, and is saved as typed", () => {
  test.each([
    ["Сайт: https://bluepencil.example/stories?month=1&lang=uk далі", ["https://bluepencil.example/stories?month=1&lang=uk → https://bluepencil.example/stories?month=1&lang=uk"]],
    ["Пошта: hello@bluepencil.example, або", ["hello@bluepencil.example → mailto:hello@bluepencil.example"]],
    ["www.example.com і http://a.b/c.", ["www.example.com → http://www.example.com", "http://a.b/c → http://a.b/c"]],
    ["(see https://x.y/a_(b)) now", ["https://x.y/a_(b) → https://x.y/a_(b)"]],
    ["https://x.y/_next_/a__b__c?x=1*2*3 ok", ["https://x.y/_next_/a__b__c?x=1*2*3 → https://x.y/_next_/a__b__c?x=1*2*3"]],
    // The very last thing typed before the page is closed.
    ["https://x.y/last", ["https://x.y/last → https://x.y/last"]],
  ])("%s", async (keys, expected) => {
    await open();
    await userEvent.keyboard(keys);
    expect(links()).toEqual(expected);
    expect(await saved()).toBe(`${keys}\n`);
    expect(await manager.open("Page.md")).toBe(true);
    expect(links()).toEqual(expected);
  });

  test("with its brackets, it loses them on screen and keeps them in the file", async () => {
    await open();
    await userEvent.keyboard("a <https://x.y/b> c <me@x.y> d");
    expect(editor().querySelector("p")!.textContent).toBe("a https://x.y/b c me@x.y d");
    expect(await saved()).toBe("a <https://x.y/b> c <me@x.y> d\n");
  });

  test("Enter after it starts a line that isn't part of it", async () => {
    await open();
    await userEvent.keyboard("https://x.y{Enter}next");
    expect(links()).toEqual(["https://x.y → https://x.y"]);
    expect(await saved()).toBe("https://x.y\n\nnext\n");
  });
});

describe("what isn't one stays text", () => {
  test.each([
    ["ahttps://x.y and awww.x.y", "ahttps\\://x.y and awww\\.x.y"],
    ["me@home and @2026-10-24 and a@b.c1", ""],
    ["`https://x.y` in code", "`https://x.y` in code"],
    ["https:// alone", ""],
  ])("%s", async (keys, written) => {
    await open();
    await userEvent.keyboard(keys);
    expect(links()).toEqual([]);
    const text = await saved();
    if (written) expect(text).toBe(`${written}\n`);
    expect(await manager.open("Page.md")).toBe(true);
    expect(links()).toEqual([]);
  });
});

describe("a link that shows its address follows it", () => {
  test("a letter taken out of the middle, and one put in", async () => {
    await open("See https://exxample.com/page now\n");
    caretAfter("https://exx");
    await userEvent.keyboard("{Backspace}");
    expect(links()).toEqual(["https://example.com/page → https://example.com/page"]);
    caretAfter("/page");
    await userEvent.keyboard("s?x=1");
    expect(await saved()).toBe("See https://example.com/pages?x=1 now\n");
  });

  test("a space in the middle ends it there", async () => {
    await open("See https://example.com/page now\n");
    caretAfter("https://example.com");
    await userEvent.keyboard(" ");
    expect(links()).toEqual(["https://example.com → https://example.com"]);
    expect(await saved()).toBe("See https://example.com /page now\n");
  });

  test("words typed after a space aren't in it, nor is a line joined to it", async () => {
    await open("https://example.com\n\nmore\n");
    caretAfter("https://example.com");
    await userEvent.keyboard(" and");
    expect(links()).toEqual(["https://example.com → https://example.com"]);
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}{Delete}");
    expect(editor().querySelector("p")!.textContent).toBe("https://example.commore");
    expect(links()).toEqual(["https://example.com → https://example.com"]);
  });

  test("a link with a text of its own is left alone", async () => {
    await open("See [https://a.b](https://c.d) and [the site](https://example.com) now\n");
    caretAfter("the site");
    await userEvent.keyboard("s");
    caretAfter("https://a.b");
    await userEvent.keyboard("c");
    expect(await saved()).toBe("See [https://a.bc](https://c.d) and [the sites](https://example.com) now\n");
  });
});

test("an address that comes to touch a page link doesn't take it in (an outside reviewer, 2026-12-24)", async () => {
  await open("https://example.org/a [Plan](./Plan.md)\n");
  caretAfter("https://example.org/a");
  await userEvent.keyboard("{Delete}");
  await userEvent.keyboard("b");
  expect(await saved()).toBe("<https://example.org/ab>[Plan](./Plan.md)\n");
});

test("an address the file has escaped stays text through edits around it", async () => {
  await open("see https\\://x.y b\n");
  caretAfter(" b");
  await userEvent.keyboard("c d");
  expect(links()).toEqual([]);
  caretAfter("https://x.y");
  await userEvent.keyboard(" ");
  expect(links()).toEqual([]);
  expect(await saved()).toBe("see https\\://x.y  bc d\n");
  await open("<foo\\+@bar.example.com>\n");
  caretAfter(".com>");
  await userEvent.keyboard("x");
  expect(links()).toEqual([]);
});

test("one undo takes back the typing and its link", async () => {
  await open("a\n");
  caretAfter("a");
  await userEvent.keyboard(" https://x.y");
  expect(links()).toHaveLength(1);
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  expect(links()).toEqual([]);
  expect(await saved()).toBe("a\n");
});
