// A list item let go between two lists (droppedItems.ts; tester 4, finding 8), through
// ProseMirror's own drop, at every height between them.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { NodeSelection } from "@milkdown/kit/prose/state";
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
async function open(page: string) {
  expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
  await userEvent.keyboard("{Shift}");
}
/** Where the item with `text` starts. */
function item(text: string): number {
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    if (node.type.name === "list_item" && node.firstChild!.textContent === text) at = pos;
  });
  expect(at).toBeGreaterThan(-1);
  return at;
}
const box = (text: string) => (view().nodeDOM(item(text)) as HTMLElement).getBoundingClientRect();
/** Drags the item with `text` as the handle does, and lets it go at height `y`. */
function drop(text: string, y: number) {
  const v = view();
  const node = NodeSelection.create(v.state.doc, item(text));
  v.dispatch(v.state.tr.setSelection(node));
  v.dragging = { slice: node.content(), move: true, node } as typeof v.dragging;
  v.dom.dispatchEvent(new DragEvent("drop", { dataTransfer: new DataTransfer(), clientX: v.dom.getBoundingClientRect().left + 90, clientY: y, bubbles: true, cancelable: true }));
}

const PAGE = "Intro.\n\n1. one\n2. two\n3. three\n\n- [ ] a\n- [ ] b\n- [ ] coffee\n\nEnd.\n";

test("a task let go between a numbered list and the tasks is a task, at every height", async () => {
  const seen = new Set<string>();
  await open(PAGE);
  const [from, to] = [box("three").top + box("three").height / 2 + 2, box("a").top + box("a").height / 2 - 2];
  for (let y = from; y <= to; y += 2) {
    await open(PAGE);
    drop("coffee", y);
    seen.add(manager.session!.currentMarkdown());
  }
  expect([...seen]).toEqual(["Intro.\n\n1. one\n2. two\n3. three\n\n- [ ] coffee\n- [ ] a\n- [ ] b\n\nEnd.\n"]);
  // One ⌘Z takes all of it back.
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(manager.session!.currentMarkdown()).toBe(PAGE);
});

test("a numbered item let go there stays numbered, among the tasks it becomes one line of theirs, and alone it takes its list along", async () => {
  await open(PAGE);
  drop("one", box("a").top + 2);
  expect(manager.session!.currentMarkdown()).toBe("Intro.\n\n1. two\n2. three\n3. one\n\n- [ ] a\n- [ ] b\n- [ ] coffee\n\nEnd.\n");
  await open(PAGE);
  drop("one", box("b").bottom - 3);
  expect(manager.session!.currentMarkdown()).toBe("Intro.\n\n1. two\n2. three\n\n- [ ] a\n- [ ] b\n- one\n- [ ] coffee\n\nEnd.\n");
  await open("1. one\n\n- a\n\n1. two\n");
  drop("a", box("two").top + 2);
  const alone = manager.session!.currentMarkdown();
  expect(alone.match(/a/g)).toHaveLength(1);
  // (No list without an item is left behind.)
  view().state.doc.descendants((node) => void (/_list$/.test(node.type.name) && expect(node.childCount).toBeGreaterThan(0)));
});

test("a numbered task shows its number before its words, and typing at its start goes after it", async () => {
  await open("3. [ ] one\n4. two\n5. [x] three\n\n- [ ] plain\n");
  const before = (text: string) => {
    const line = (view().nodeDOM(item(text)) as HTMLElement).querySelector("p")!;
    return getComputedStyle(line, "::before").content.replace(/["\u00a0]/g, "");
  };
  expect([before("one"), before("two"), before("three"), before("plain")]).toEqual(["3.", "none", "5.", "none"]);
  await userEvent.click((view().nodeDOM(item("one")) as HTMLElement).querySelector("p")!);
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}x");
  expect(manager.session!.currentMarkdown()).toBe("3. [ ] xone\n4. two\n5. [x] three\n\n- [ ] plain\n");
});
