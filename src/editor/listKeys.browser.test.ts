// Backspace, Delete and typed boxes in lists, in WebKit with the real Crepe
// (tester 1, findings 3 and 16).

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

/** Opens a page holding `text`, with the caret right after `at` (before it: `before`). */
async function open(text: string, at: string, before = false) {
  await ws.writeOutside("Page.md", text);
  expect(await manager.open("Page.md")).toBe(true);
  const view = manager.session!.view!;
  let pos = -1;
  view.state.doc.descendants((node, p) => {
    if (pos < 0 && node.isTextblock && node.textContent.includes(at)) pos = p + 1 + node.textContent.indexOf(at) + (before ? 0 : at.length);
    return pos < 0;
  });
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
}
/** Presses keys, with the frame between them a list item needs to settle (.claude/rules/editor.md). */
async function press(...keys: string[]) {
  for (const key of keys) {
    await userEvent.keyboard(key);
    await new Promise((r) => setTimeout(r, 50));
  }
}
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Page.md");
}

const NESTED = "- [ ] one\n  - [ ] a\n  - [ ] b\n\nEnd\n";

describe("Backspace", () => {
  // Nothing happened there, and the file kept a `<br />`.
  test.each([
    ["text", "First.\n\nEnd\n", "!First.\n\nEnd\n"],
    ["a heading", "# First.\n\nEnd\n", "# !First.\n\nEnd\n"],
    ["a list", "- First.\n\nEnd\n", "- !First.\n\nEnd\n"],
    ["a card", "> [!card]+ First.\n\nEnd\n", "> [!card]+ !First.\n\nEnd\n"],
  ])("on the empty line a page starts with takes it away, and the caret is before what follows: %s", async (_, text, expected) => {
    await open(`<br />\n\n${text}`, "End");
    const view = manager.session!.view!;
    expect(view.state.doc.firstChild!.content.size).toBe(0);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    await press("{Backspace}");
    expect(manager.session!.currentMarkdown()).toBe(text);
    await press("!");
    expect(await saved()).toBe(expected);
  });

  test("on the only line of a page changes nothing", async () => {
    await ws.writeOutside("Page.md", "");
    await manager.open("Page.md");
    manager.session!.view!.focus();
    await press("{Backspace}", "!");
    expect(await saved()).toBe("!\n");
  });

  test("in an empty to-do after nested ones takes it away in one press, and the caret is at the end of the text above", async () => {
    await open(NESTED, "b");
    await press("{Enter}", "{Shift>}{Tab}{/Shift}");
    expect(manager.session!.currentMarkdown()).toBe("- [ ] one\n  - [ ] a\n  - [ ] b\n- [ ]\n\nEnd\n");
    await press("{Backspace}", "!");
    expect(await saved()).toBe(NESTED.replace("] b", "] b!"));
  });

  test("in an empty item in the middle of a list keeps the list whole", async () => {
    await open("1. a\n2. b\n3. c\n", "a");
    await press("{Enter}", "{Backspace}", "!");
    expect(await saved()).toBe("1. a!\n2. b\n3. c\n");
  });

  test("in the only item of a nested list takes that list away", async () => {
    await open("- a\n- b\n", "a");
    await press("{Enter}", "{Tab}", "{Backspace}", "!");
    expect(await saved()).toBe("- a!\n- b\n");
  });

  test("in the empty first item makes it a line of text, and an item with text is joined as before", async () => {
    await open("", "");
    await userEvent.click(container.querySelector(".ProseMirror p")!);
    await press("- ", "{Backspace}", "text");
    expect(await saved()).toBe("text\n");
    await open("- a\n- b\n", "b", true);
    await press("{Backspace}", "{Backspace}");
    expect(await saved()).toBe("- ab\n");
  });

  test("on an empty line in the middle of a list makes it one list again", async () => {
    await open("* a\n* b\n* c\n", "a");
    const { state, dispatch } = manager.session!.view!;
    // What the block handle's `+` does (Crepe's onAdd).
    const at = state.doc.firstChild!.firstChild!.nodeSize + 1;
    const tr = state.tr.insert(at, state.schema.nodes.paragraph.create());
    dispatch.call(manager.session!.view!, tr.setSelection(TextSelection.near(tr.doc.resolve(at))));
    await press("{Backspace}", "!");
    expect(await saved()).toBe("* a!\n* b\n* c\n");
  });
});

test("Delete at the start of an item's text takes the next character", async () => {
  await open("- one\n- 👨‍👩‍👧two\n", "👨‍👩‍👧", true);
  await press("{Delete}", "{Delete}");
  expect(await saved()).toBe("- one\n- wo\n");
});

test("an empty line in an item, below its nested list, stays the item's own", async () => {
  await open("- one\n  - a\n- two\n", "a");
  const { state, dispatch } = manager.session!.view!;
  const end = state.doc.firstChild!.firstChild!.nodeSize;
  dispatch.call(manager.session!.view!, state.tr.insert(end, state.schema.nodes.paragraph.create()));
  expect(manager.session!.currentMarkdown()).toBe("- one\n  - a\n\n  <br />\n- two\n");
});

describe("a box typed at the start of a line", () => {
  test.each([
    ["[] task", "- [ ] task\n"],
    ["[ ] task", "- [ ] task\n"],
    ["[x] task", "- [x] task\n"],
    ["[X] task", "- [X] task\n"],
    ["- [] task", "- [ ] task\n"],
    ["- [ ] task", "- [ ] task\n"],
    ["1. [] task", "1. [ ] task\n"],
    ["> [] task", "> - [ ] task\n"],
    ["# [ ] title", "# \\[ ] title\n"],
    ["a [] b", "a \\[] b\n"],
  ])("%s", async (typed, expected) => {
    await open("", "");
    await userEvent.click(container.querySelector(".ProseMirror p")!);
    // A person's typing leaves the frame a new list needs.
    for (const part of typed.split(/(?<= )/)) await press(part.replace(/\[/g, "[["));
    expect(await saved()).toBe(expected);
  });

  test("goes on with the list right above it, and Enter makes the next one", async () => {
    await open("- [ ] one\n\nwords\n", "words", true);
    await press("[[", "]", " ", "{Meta>}{ArrowRight}{/Meta}", "{Enter}", "three");
    expect(await saved()).toBe("- [ ] one\n- [ ] words\n- [ ] three\n");
  });

  test("in a table cell stays text", async () => {
    await open("| a |\n| --- |\n| b |\n", "b", true);
    await press("[[", "]", " ");
    expect(manager.session!.currentMarkdown()).toContain("[] b");
  });
});
