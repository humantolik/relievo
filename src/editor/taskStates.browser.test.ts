// ⌘↩ and clicks on a task's box (taskStates.ts), in the real editor.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { isFolded } from "./callouts/fold";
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
const TICK = "{Meta>}{Enter}{/Meta}";
const UNDO = "{Meta>}z{/Meta}";
const now = () => manager.session!.currentMarkdown();
const boxes = () => Array.from(container.querySelectorAll<HTMLElement>(".label-wrapper"));

async function open(page: string) {
  expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
}
function select(first: string, last = first) {
  const at = (text: string) => {
    let found = -1;
    view().state.doc.descendants((node, pos) => {
      const index = node.isText ? node.text!.indexOf(text) : -1;
      if (found < 0 && index >= 0) found = pos + index + 1;
    });
    expect(found).toBeGreaterThan(0);
    return found;
  };
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at(first), at(last))));
}

describe("⌘↩", () => {
  test.each([
    ["ticks an open task", "- [ ] tea\n- [ ] milk\n", "tea", "- [x] tea\n- [ ] milk\n"],
    ["unticks a done one", "- [x] tea\n", "tea", "- [ ] tea\n"],
    ["ticks a half-done one", "- [/] tea\n", "tea", "- [x] tea\n"],
    ["opens a cancelled one", "- [-] tea\n", "tea", "- [ ] tea\n"],
    ["ticks the nested one the caret is in", "- [ ] tea\n  - [ ] milk\n", "milk", "- [ ] tea\n  - [x] milk\n"],
    ["ticks a numbered one", "1. [ ] tea\n", "tea", "1. [x] tea\n"],
    ["from the task's second paragraph", "- [ ] tea\n\n  with milk\n", "with", "- [x] tea\n\n  with milk\n"],
  ])("%s, and one ⌘Z takes it back", async (_what, page, text, written) => {
    await open(page);
    select(text);
    await userEvent.keyboard(TICK);
    expect(now()).toBe(written);
    await userEvent.keyboard(UNDO);
    expect(now()).toBe(page);
  });

  test("with several selected ticks all, then opens all", async () => {
    await open("- [x] a\n- [ ] b\n- [/] c\n- [ ] d\n");
    select("a", "c");
    await userEvent.keyboard(TICK);
    expect(now()).toBe("- [x] a\n- [x] b\n- [x] c\n- [ ] d\n");
    await userEvent.keyboard(TICK);
    expect(now()).toBe("- [ ] a\n- [ ] b\n- [ ] c\n- [ ] d\n");
    await userEvent.keyboard(UNDO + UNDO);
    expect(now()).toBe("- [x] a\n- [ ] b\n- [/] c\n- [ ] d\n");
  });

  test("the innermost thing takes it: a task in a card is ticked, a card in a task is closed", async () => {
    const page = "> [!card]+ T\n>\n> - [ ] tea\n>\n> text\n\n- [ ] a\n\n  > [!toggle]+ U\n  > body\n\n- plain\n";
    await open(page);
    select("tea");
    await userEvent.keyboard(TICK);
    expect(now()).toBe(page.replace("[ ] tea", "[x] tea"));
    expect(isFolded(view().state, 0)).toBe(false);
    await userEvent.keyboard(UNDO);
    select("text");
    await userEvent.keyboard(TICK);
    expect(isFolded(view().state, 0)).toBe(true);
    select("body");
    await userEvent.keyboard(TICK);
    expect(container.querySelectorAll(".is-collapsed")).toHaveLength(2);
    // An item that is no task stays as it is, and no line is added.
    select("plain");
    await userEvent.keyboard(TICK);
    expect(now()).toBe(page);
  });

  test("a selection down to the start of the next task leaves that one", async () => {
    await open("- [ ] a\n- [ ] b\n");
    const { doc, tr } = view().state;
    view().dispatch(tr.setSelection(TextSelection.create(doc, 3, 8)));
    expect(view().state.selection.$to.parentOffset).toBe(0);
    await userEvent.keyboard(TICK);
    expect(now()).toBe("- [x] a\n- [ ] b\n");
  });

  test("held down, it ticks once", async () => {
    await open("- [ ] tea\n");
    select("tea");
    for (const repeat of [false, true]) view().dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: true, repeat, bubbles: true, cancelable: true }));
    expect(now()).toBe("- [x] tea\n");
  });
});

describe("a click on the box", () => {
  /** The states of the only task, click after click without leaving the box. */
  async function round(status: string, clicks: number): Promise<string[]> {
    await open(`- [${status}] tea\n\nend\n`);
    const seen: string[] = [];
    for (let i = 0; i < clicks; i++) {
      await userEvent.click(boxes()[0], { position: { x: 12, y: 12 } });
      seen.push(now()[3]);
    }
    return seen;
  }

  test("ticks, and the next one unticks, however many come: never a state nobody asked for", async () => {
    expect(await round(" ", 6)).toEqual(["x", " ", "x", " ", "x", " "]);
    // One ⌘Z a click.
    await userEvent.keyboard(UNDO + UNDO);
    expect(now()[3]).toBe(" ");
    expect(await round("x", 3)).toEqual([" ", "x", " "]);
    expect(await round("/", 2)).toEqual(["x", " "]);
    expect(await round("-", 2)).toEqual([" ", "x"]);
    expect(await round(">", 1)).toEqual(["x"]);
  });

  test("with ⌥ held it goes to the other states: in progress, cancelled, open", async () => {
    await open("- [ ] tea\n");
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      await userEvent.click(boxes()[0], { position: { x: 12, y: 12 }, modifiers: ["Alt"] });
      seen.push(now()[3]);
    }
    expect(seen).toEqual(["/", "-", " "]);
  });

  test("the block's menu names all four, says which it is, and gives it to every task selected", async () => {
    await open("- [/] tea\n- [ ] milk\n\nend\n");
    const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] button')).filter((el) => /^(Not done|In progress|Done|Canceled)$/.test(el.textContent ?? ""));
    const menu = async () => {
      await userEvent.keyboard("{Meta>}/{/Meta}");
      await expect.poll(() => document.querySelector('[role="menu"]')).toBeTruthy();
    };
    select("tea");
    await menu();
    expect(items().map((el) => `${el.textContent} ${el.getAttribute("aria-checked")}`)).toEqual(["Not done false", "In progress true", "Done false", "Canceled false"]);
    await userEvent.click(items()[3]);
    expect(now()).toBe("- [-] tea\n- [ ] milk\n\nend\n");
    select("tea", "milk");
    await menu();
    await userEvent.click(items()[1]);
    expect(now()).toBe("- [/] tea\n- [/] milk\n\nend\n");
    await userEvent.keyboard(UNDO);
    expect(now()).toBe("- [-] tea\n- [ ] milk\n\nend\n");
    select("end");
    await menu();
    expect(items()).toEqual([]);
  });

  test("on a page that can only be read does nothing", async () => {
    await open("- [ ] tea\n");
    manager.session!.view!.setProps({ editable: () => false });
    await userEvent.click(boxes()[0], { position: { x: 12, y: 12 } });
    await userEvent.keyboard(TICK);
    expect(now()).toBe("- [ ] tea\n");
  });
});
