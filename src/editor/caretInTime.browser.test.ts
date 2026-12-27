// A key acts where the caret is, also when the editor hasn't heard of its last move
// (caretInTime.ts). The browser tells of a move by an event that waits its turn; a
// test can't make it wait by pressing keys, so here the caret is moved as an arrow
// key moves it (on the page, with nothing said to the editor), and the next thing
// happens before the event has had its turn.

import { afterEach, beforeEach, expect, test } from "vitest";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
const view = () => manager.session!.view!;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "One Two\n\nThree\n" });
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** The editor's caret right after `text`. */
function caretAfter(text: string) {
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (at < 0 && index >= 0) at = pos + index + text.length;
  });
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
  return at;
}

/** Moves the caret on the page as an arrow key does: the editor isn't told. */
function browserMovesCaretAfter(text: string) {
  const walker = document.createTreeWalker(view().dom, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.textContent!.indexOf(text);
    if (index >= 0) return void getSelection()!.collapse(node, index + text.length);
  }
  throw new Error(`no ${text} on the page`);
}

const key = (name: string) => view().dom.dispatchEvent(new KeyboardEvent("keydown", { key: name, code: name, keyCode: name === "Enter" ? 13 : 39, bubbles: true, cancelable: true }));
const paragraphs = () => Array.from(view().dom.querySelectorAll("p"), (p) => p.textContent);

test("a key pressed right after the caret moved acts where the caret is now", async () => {
  const end = caretAfter("One Two");
  browserMovesCaretAfter("One");
  // (Nothing has told the editor yet.)
  expect(view().state.selection.head).toBe(end);
  key("Enter");
  // The line is parted where the caret stood on the page, not where it was before.
  expect(paragraphs().slice(0, 2)).toEqual(["One", " Two"]);
});

/** Keeps the news of the caret's moves from the editor for a while, as a busy page
 * does: it stops listening (its own switch), and listens again after `ms`. */
async function newsHeldBack(ms: number, meanwhile: () => void) {
  const observer = (view() as unknown as { domObserver: { disconnectSelection(): void; connectSelection(): void } }).domObserver;
  observer.disconnectSelection();
  try {
    meanwhile();
    await new Promise((r) => setTimeout(r, ms));
  } finally {
    observer.connectSelection();
  }
}

// What must hold. It holds here without caretInTime's wait after a focus too (taken out,
// this still passes: in a test something of the editor's own reads the move first), so
// it doesn't prove that part; the run it failed in can't be made at will.
test("the page gets the keyboard back, and a caret key right after it isn't undone", async () => {
  const end = caretAfter("One Two");
  (document.activeElement as HTMLElement).blur();
  await new Promise((r) => setTimeout(r, 30));
  // (Nothing waits to be read: the editor's look at the caret, 20 ms after the focus, is
  // then the only thing that could put the old place back.)
  (view() as unknown as { domObserver: { flush(): void } }).domObserver.flush();
  view().focus();
  await newsHeldBack(60, () => {
    key("ArrowRight");
    browserMovesCaretAfter("One");
    expect(view().state.selection.head).toBe(end);
  });
  // The caret is where the key put it, on the page and for the editor.
  const on = getSelection()!;
  expect([on.anchorNode!.textContent, on.anchorOffset]).toEqual(["One Two", 3]);
  expect(view().state.selection.head).toBe(end - " Two".length);
});
