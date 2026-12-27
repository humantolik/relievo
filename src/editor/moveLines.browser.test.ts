// ⌥⌘↑ and ⌥⌘↓ (moveLines.ts) in the real editor with real keys: what moves, what
// the file then says, and that one ⌘Z a press takes it back.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { isFolded, setFolded } from "./callouts/fold";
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
const UP = "{Meta>}{Alt>}{ArrowUp}{/Alt}{/Meta}";
const DOWN = "{Meta>}{Alt>}{ArrowDown}{/Alt}{/Meta}";
const UNDO = "{Meta>}z{/Meta}";

async function open(page: string) {
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
}

/** Where `text` starts on the page. */
function at(text: string): number {
  let found = -1;
  view().state.doc.descendants((node, pos) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  expect(found).toBeGreaterThan(0);
  return found;
}
const select = (from: number, to = from) => view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from, to)));

async function saved(): Promise<string> {
  expect(await manager.flushAll()).toBe(true);
  return ws.read("Page.md");
}

const NESTED = "- a\n  - a1\n  - a2\n- b\n- c\n";

describe("one press moves", () => {
  test.each([
    ["a paragraph up", "One\n\nTwo\n\nThree\n", "Two", UP, "Two\n\nOne\n\nThree\n"],
    ["a paragraph down", "One\n\nTwo\n\nThree\n", "Two", DOWN, "One\n\nThree\n\nTwo\n"],
    ["a heading past a list, whole", "# H\n\n- a\n- b\n\nEnd\n", "H", DOWN, "- a\n- b\n\n# H\n\nEnd\n"],
    ["a list item up, as it is written", "* one\n* two\n* three\n", "three", UP, "* one\n* three\n* two\n"],
    ["an item with what is under it", NESTED, "a", DOWN, "- b\n- a\n  - a1\n  - a2\n- c\n"],
    ["a nested item among its own", NESTED, "a2", UP, "- a\n  - a2\n  - a1\n- b\n- c\n"],
    ["a nested item out at the top", NESTED, "a1", UP, "- a1\n- a\n  - a2\n- b\n- c\n"],
    ["a nested item out at the bottom", NESTED, "a2", DOWN, "- a\n  - a1\n- a2\n- b\n- c\n"],
    ["the only nested item out", "- a\n  - a1\n- b\n", "a1", DOWN, "- a\n- a1\n- b\n"],
    ["a task with its state", "- [ ] one\n- [/] two\n- [-] three\n", "three", UP, "- [ ] one\n- [-] three\n- [/] two\n"],
    ["a numbered item, which gets the number of its place", "1. one\n2. two\n3. three\n", "three", UP, "1. one\n2. three\n3. two\n"],
    ["an item past the block above its list", "Text\n\n- a\n- b\n", "a", UP, "- a\n\nText\n\n- b\n"],
    ["an item past the block below its list", "- a\n- b\n\nText\n\nEnd\n", "b", DOWN, "- a\n\nText\n\n- b\n\nEnd\n"],
    ["an item into the list of its kind past a block", "- a\n\nText\n\n- b\n- c\n", "b", UP, "- a\n- b\n\nText\n\n- c\n"],
    ["a task past a numbered list, never into it", "1. x\n2. y\n\n- [ ] a\n- [ ] b\n", "a", UP, "- [ ] a\n\n1. x\n2. y\n\n- [ ] b\n"],
    ["a block in a card, below its title", "> [!card]+ T\n>\n> One\n>\n> Two\n", "Two", UP, "> [!card]+ T\n>\n> Two\n>\n> One\n"],
    ["a card, with the caret in its title", "Text\n\n> [!card]+ T\n> Body\n", "T", UP, null],
    ["a quote of one paragraph", "Text\n\n> Said\n", "Said", UP, "> Said\n\nText\n"],
    ["a table, with the caret in a cell", "Text\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd\n", "1", DOWN, "Text\n\nEnd\n\n| a | b |\n| - | - |\n| 1 | 2 |\n"],
  ])("%s", async (what, page, text, key, written) => {
    await open(page);
    if (what.startsWith("a card, with")) {
      // (The marker's own text is before the title.)
      const pos = at(" T");
      select(pos + 2);
      written = "> [!card]+ T\n> Body\n\nText\n";
    } else select(at(text) + text.length);
    const { parentOffset, parent } = view().state.selection.$head;
    await userEvent.keyboard(key);
    expect(await saved()).toBe(written);
    // The caret went along.
    const { $head } = view().state.selection;
    expect([$head.parentOffset, $head.parent.textContent]).toEqual([parentOffset, parent.textContent]);
    await userEvent.keyboard("!");
    expect(await saved()).toContain("!");
    await userEvent.keyboard(UNDO + UNDO);
    expect(await saved()).toBe(page);
  });

  test.each([
    ["the first block up", "One\n\nTwo\n", "One", UP],
    ["the last block down, though an empty line is below it", "One\n\n- a\n", "a", DOWN],
    ["the first line of a card up past its title", "> [!card]+ T\n>\n> One\n>\n> Two\n", "One", UP],
    ["the last line of a card out of it", "> [!card]+ T\n>\n> One\n>\n> Two\n\nEnd\n", "Two", DOWN],
    ["a column's line out of its column", "> [!columns]\n>\n> > [!col]\n> > One\n>\n> > [!col]\n> > Two\n", "Two", UP],
  ])("nothing where there is no place: %s", async (_what, page, text, key) => {
    await open(page);
    select(at(text));
    await userEvent.keyboard(key);
    expect(manager.session!.currentMarkdown()).toBe(page);
    expect(manager.getSnapshot().unsaved).toBe(false);
  });
});

test("every selected item moves, and stays selected", async () => {
  await open("- a\n- b\n- c\n- d\n");
  select(at("b"), at("c") + 1);
  await userEvent.keyboard(UP);
  expect(await saved()).toBe("- b\n- c\n- a\n- d\n");
  await userEvent.keyboard(DOWN + DOWN);
  expect(await saved()).toBe("- a\n- d\n- b\n- c\n");
  expect(view().state.doc.textBetween(view().state.selection.from, view().state.selection.to, "|")).toBe("b|c");
});

test("a selection down to the start of the next line leaves that line", async () => {
  await open("One\n\nTwo\n\nThree\n\nFour\n");
  select(at("Two"), at("Three"));
  await userEvent.keyboard(DOWN);
  expect(await saved()).toBe("One\n\nThree\n\nTwo\n\nFour\n");
  // Still the one that is selected.
  await userEvent.keyboard(DOWN);
  expect(await saved()).toBe("One\n\nThree\n\nFour\n\nTwo\n");
});

test("an item walks the whole page, and only what it passes changes", async () => {
  const page = "* one\n* two\n\nSome *text* here.  \n\n1) x\n2) y\n\n* three\n";
  await open(page);
  select(at("one"));
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await userEvent.keyboard(DOWN);
    seen.push(await saved());
  }
  expect(seen).toEqual([
    "* two\n* one\n\nSome *text* here.  \n\n1) x\n2) y\n\n* three\n",
    "* two\n\nSome *text* here.  \n\n- one\n\n1) x\n2) y\n\n* three\n",
    "* two\n\nSome *text* here.  \n\n1) x\n2) y\n\n* one\n* three\n",
    "* two\n\nSome *text* here.  \n\n1) x\n2) y\n\n* three\n* one\n",
    "* two\n\nSome *text* here.  \n\n1) x\n2) y\n\n* three\n* one\n",
  ]);
  await userEvent.keyboard(UNDO.repeat(4));
  expect(await saved()).toBe(page);
});

test("a picture selected whole moves, and stays selected", async () => {
  await open("One\n\n![](a.png)\n\nTwo\n");
  const pos = view().state.doc.child(0).nodeSize;
  view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, pos)));
  await userEvent.keyboard(DOWN);
  expect(await saved()).toBe("One\n\nTwo\n\n![](a.png)\n");
  expect((view().state.selection as NodeSelection).node.type.name).toBe("image-block");
});

test("a code block moves with the keyboard still in it", async () => {
  await open("One\n\n```js\nlet a;\n```\n");
  const code = () => container.querySelector<HTMLElement>(".cm-content")!;
  await expect.poll(code).not.toBeNull();
  await userEvent.click(code());
  await userEvent.keyboard(UP);
  expect(await saved()).toBe("```js\nlet a;\n```\n\nOne\n");
  await userEvent.keyboard("b");
  await expect.poll(saved).toMatch(/^```js\n.*b.*\n```\n\nOne\n$/);
});

test("a closed block passed on the way stays closed", async () => {
  await open("> [!toggle]+ T\n> Body\n\nText\n");
  view().dispatch(setFolded(view().state.tr, 0, true));
  select(at("Text"));
  await userEvent.keyboard(UP);
  expect(await saved()).toBe("Text\n\n> [!toggle]+ T\n> Body\n");
  expect(isFolded(view().state, view().state.doc.child(0).nodeSize)).toBe(true);
});
