// How much one ⌘Z takes back, and where the page is after it (tester 1,
// finding 16).

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { Selection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.\n`).join("\n");
  ws = await createTestWorkspace({ "Empty.md": "", "Long.md": `${long}\n- [ ] box\n\nEnd.\n` });
  container = document.createElement("div");
  container.style.cssText = "width: 800px; height: 600px; overflow-y: auto";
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
const text = () => view().state.doc.textBetween(0, view().state.doc.content.size, "\n").trimEnd();
const undo = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
const redo = () => userEvent.keyboard("{Shift>}{ControlOrMeta>}z{/ControlOrMeta}{/Shift}");

/** Types `keys` as someone at 10 letters a second without a pause. */
function type(keys: string) {
  const from = Date.now();
  [...keys].forEach((key, i) => view().dispatch(view().state.tr.insertText(key).setTime(from + i * 100)));
}

test("one undo takes back a few seconds of typing without a pause, to the start of a word", async () => {
  await manager.open("Empty.md");
  view().focus();
  const words = "The quick brown fox jumps over the lazy dog and goes on for a good while after it";
  type(words);
  const left = [words];
  while (text() && left.length < 20) {
    await undo();
    left.push(text());
  }
  // Each step: three seconds (30 letters), and on to the next word.
  expect(left).toEqual([
    words,
    "The quick brown fox jumps over the lazy dog and goes on for a",
    "The quick brown fox jumps over",
    "",
  ]);
  await redo();
  await redo();
  await redo();
  expect(text()).toBe(words);
});

test("Enter ends a step: the lines come back one by one", async () => {
  await manager.open("Empty.md");
  view().focus();
  await userEvent.keyboard("one{Enter}two{Enter}three");
  expect(text()).toBe("one\ntwo\nthree");
  await undo();
  expect(text()).toBe("one\ntwo");
  await undo();
  expect(text()).toBe("one");
  await undo();
  expect(text()).toBe("");
});

test("undoing a tick doesn't scroll the page to a caret far away, and shows the box when it is out of view", async () => {
  await manager.open("Long.md");
  await userEvent.click(view().dom.querySelector("p")!);
  view().dispatch(view().state.tr.setSelection(Selection.atStart(view().state.doc)));
  const box = () => view().dom.querySelector<HTMLElement>(".label-wrapper")!;
  box().scrollIntoView({ block: "center" });
  const top = container.scrollTop;
  expect(top).toBeGreaterThan(300);
  await userEvent.click(box());
  expect(manager.session!.currentMarkdown()).toContain("- [x] box");
  await undo();
  expect(manager.session!.currentMarkdown()).toContain("- [ ] box");
  expect(container.scrollTop).toBe(top);
  container.scrollTop = 0;
  await redo();
  expect(manager.session!.currentMarkdown()).toContain("- [x] box");
  const [at, pane] = [box().getBoundingClientRect(), container.getBoundingClientRect()];
  expect(at.top).toBeGreaterThanOrEqual(pane.top);
  expect(at.bottom).toBeLessThanOrEqual(pane.bottom);
});
