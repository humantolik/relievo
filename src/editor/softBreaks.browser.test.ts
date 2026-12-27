// A line of the file is a line on the page (tester 4, finding 3): a single line
// ending inside a paragraph shows as a line break, as Obsidian shows it, and every
// line keeps the ending it was written with when something is typed beside it.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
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
  container.className = "editor-host";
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
const editor = () => container.querySelector(".ProseMirror") as HTMLElement;

async function open(page: string) {
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
}

/** Puts the caret right after `text`. */
function caretAfter(text: string) {
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (at < 0 && index >= 0) at = pos + index + text.length;
  });
  expect(at).toBeGreaterThan(0);
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
}

/** The lines the page shows, from where each piece of text stands. */
function lines(root: Node = editor()): string[] {
  const found: { top: number; text: string }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getClientRects()[0];
    // (A callout's marker is there, unseen.)
    if (!box || node.parentElement!.closest(".verbatim-callout") || (!found.length && !node.data.trim())) continue;
    const last = found.at(-1);
    if (last && Math.abs(last.top - box.top) < 6) last.text += node.data;
    else found.push({ top: box.top, text: node.data });
  }
  return found.map(({ text }) => text.trim());
}

async function saved(): Promise<string> {
  expect(await manager.flushAll()).toBe(true);
  return ws.read("Page.md");
}

/** A page another program wrote: Windows line endings, spaces at a line's end, an indented line. */
const NOTE = "call the printer back\r\n  555-0119  \r\nask for Dana\r\n\r\n* vinyl\r\n* the grey one,\r\n  not the white one\r\n";

describe("a line ending in a paragraph is a line on the page", () => {
  test.each([
    ["a paragraph", "One\nTwo\nThree\n", ["One", "Two", "Three"]],
    ["of every way to end a line", "One\nTwo  \nThree\\\nFour\n", ["One", "Two", "Three", "Four"]],
    ["in a list item", "- One\n  Two\n- Three\n", ["One", "Two", "Three"]],
    ["in a quote", "> One\n> Two\n", ["One", "Two"]],
    ["in bold, and next to a link", "**One\nTwo** [a](b.md)\n[[Page]] end\n", ["One", "Two a", "Page end"]],
    ["in a heading with a line under it", "One\nTwo\n===\n", ["One", "Two"]],
    ["in a card's body", "> [!card]+ Title\n> One\n> Two\n", ["Title", "One", "Two"]],
    ["in the page of the tester", NOTE, ["call the printer back", "555-0119", "ask for Dana", "vinyl", "the grey one,", "not the white one"]],
  ])("%s", async (_what, page, shown) => {
    await open(page);
    expect(lines()).toEqual(shown);
    expect(manager.getSnapshot().unsaved).toBe(false);
    expect(await saved()).toBe(page);
  });
});

describe("typing beside line endings keeps them", () => {
  test.each([
    ["on the first line", "One\nTwo  \nThree\\\nFour\n", "One", "One!\nTwo  \nThree\\\nFour\n"],
    ["on a line that ends in spaces", "One\nTwo  \nThree\\\nFour\n", "Two", "One\nTwo!  \nThree\\\nFour\n"],
    ["on a line that ends in \\", "One\nTwo  \nThree\\\nFour\n", "Three", "One\nTwo  \nThree!\\\nFour\n"],
    ["on the last line", "One\nTwo   \nThree\\\nFour\n", "Four", "One\nTwo   \nThree\\\nFour!\n"],
    ["in a list item", "- One  \n  Two\n  Three\n", "Two", "- One  \n  Two!\n  Three\n"],
    ["in a quote", "> One  \n> Two\n> Three\n", "Three", "> One  \n> Two\n> Three!\n"],
    ["in a card's body", "> [!card]+ Title\n> One  \n> Two\n> Three\n", "Two", "> [!card]+ Title\n> One  \n> Two!\n> Three\n"],
  ])("%s", async (_what, page, at, written) => {
    await open(page);
    caretAfter(at);
    await userEvent.keyboard("!");
    expect(await saved()).toBe(written);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(await saved()).toBe(page);
  });

  test("in the page of the tester", async () => {
    await open(NOTE);
    caretAfter("back");
    await userEvent.keyboard("!");
    expect((await saved()).replace("back!", "back").replace("  555", "555")).toBe(NOTE.replace("  555", "555"));
  });

  test("Shift+Enter makes one as the format has it, beside the others", async () => {
    await open("One\nTwo\n");
    caretAfter("Two");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}Three");
    expect(await saved()).toBe("One\nTwo\\\nThree\n");
  });

  test("Backspace at a line's start joins it to the one above, and the arrows go line by line", async () => {
    await open("One\nTwo\nThree\n");
    caretAfter("One");
    await userEvent.keyboard("{ArrowDown}!");
    expect(await saved()).toBe("One\nTwo!\nThree\n");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Backspace} ");
    expect(await saved()).toBe("One Two!\nThree\n");
  });
});

describe("pasted text", () => {
  function paste(data: Record<string, string>) {
    const transfer = new DataTransfer();
    for (const [type, text] of Object.entries(data)) transfer.setData(type, text);
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }

  test("plain lines come in as lines, and are written as lines", async () => {
    await open("Before\n");
    caretAfter("Before");
    await userEvent.keyboard("{Enter}");
    paste({ "text/plain": "Дякую,\nМаркіян Дзвін\nПекарня «Кульбаба» · 555-0142" });
    expect(lines()).toEqual(["Before", "Дякую,", "Маркіян Дзвін", "Пекарня «Кульбаба» · 555-0142"]);
    expect(await saved()).toBe("Before\n\nДякую,\nМаркіян Дзвін\nПекарня «Кульбаба» · 555-0142\n");
  });

  test("lines copied on a page keep their endings where they are pasted", async () => {
    await open("One\nTwo  \nThree\\\nFour\n\nHere\n");
    const { state } = view();
    view().dispatch(state.tr.setSelection(TextSelection.create(state.doc, 1, state.doc.child(0).nodeSize - 1)));
    const { dom, text } = view().serializeForClipboard(view().state.selection.content());
    expect(dom.querySelectorAll("br")).toHaveLength(3);
    caretAfter("Here");
    await userEvent.keyboard("{Enter}");
    paste({ "text/html": dom.innerHTML, "text/plain": text });
    expect(await saved()).toBe("One\nTwo  \nThree\\\nFour\n\nHere\n\nOne\nTwo  \nThree\\\nFour\n");
  });

  test("lines pasted into a heading that holds one line are one line there", async () => {
    await open("### Head\n");
    caretAfter("Head");
    await userEvent.keyboard("{ArrowRight}");
    paste({ "text/html": '<p data-pm-slice="1 1 []">a<br data-type="hardbreak" data-is-inline="true">b</p>', "text/plain": "a\nb" });
    expect(lines()).toEqual(["Heada b"]);
    expect(await saved()).toBe("### Heada b\n");
  });
});
