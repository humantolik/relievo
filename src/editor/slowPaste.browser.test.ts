// What a person pastes, drops or cuts is theirs however long the page takes over it
// (userIntent.ts). A real ⌘V in WebKit; the time a long text takes is stood in for by a
// busy wait, in the same event as the work it stands for.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";
import { INTENT_WINDOW_MS } from "./userIntent";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
let clipboard: HTMLTextAreaElement;
let slow: ((e: Event) => void) | null = null;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "First.\n\nLast.\n", "Other.md": "Other.\n" });
  clipboard = document.createElement("textarea");
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.append(clipboard, container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});
afterEach(async () => {
  if (slow) for (const type of ["paste", "cut"]) document.removeEventListener(type, slow, true);
  slow = null;
  manager.dispose();
  container.remove();
  clipboard.remove();
  await ws.dispose();
});

const editor = () => container.querySelector<HTMLElement>(".ProseMirror")!;
/** From now on a paste or a cut takes longer than an edit may come after its event. */
function takeLong() {
  slow = () => {
    const until = performance.now() + INTENT_WINDOW_MS + 200;
    while (performance.now() < until);
  };
  for (const type of ["paste", "cut"]) document.addEventListener(type, slow, true);
}
async function copy(text: string) {
  clipboard.value = text;
  clipboard.focus();
  clipboard.select();
  await userEvent.keyboard("{Meta>}c{/Meta}");
}
async function openAtEnd() {
  expect(await manager.open("Page.md")).toBe(true);
  await userEvent.click(editor().querySelectorAll("p")[1]);
  await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}");
}

test("a paste that takes long is an edit: leaving the page at once saves it", async () => {
  await openAtEnd();
  await copy(" And more.");
  editor().focus();
  takeLong();
  await userEvent.keyboard("{Meta>}v{/Meta}");
  expect(editor().textContent).toContain("And more.");
  expect(await manager.open("Other.md")).toBe(true);
  expect(await ws.read("Page.md")).toContain("And more.");
});

test("so is a cut", async () => {
  await openAtEnd();
  await userEvent.keyboard("{Shift>}{Meta>}{ArrowLeft}{/Meta}{/Shift}");
  takeLong();
  await userEvent.keyboard("{Meta>}x{/Meta}");
  expect(await manager.closeCurrent()).toBe(true);
  expect(await ws.read("Page.md")).not.toContain("Last.");
});

test("what the page does by itself after it still isn't", async () => {
  await openAtEnd();
  await copy(" And more.");
  editor().focus();
  takeLong();
  await userEvent.keyboard("{Meta>}v{/Meta}");
  await expect.poll(() => ws.writes().length, { timeout: 4000 }).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, INTENT_WINDOW_MS + 200));
  const view = manager.session!.view!;
  view.dispatch(view.state.tr.insertText("x", 1));
  expect(manager.getSnapshot().unsaved).toBe(false);
});
