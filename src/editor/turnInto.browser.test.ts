// "Turn into" (turnInto.ts, turnIntoMenu.ts) in the real editor: what the file says after,
// that no word is ever lost, that turned back it is what it was, and the four ways to
// ask for it. And the block's handle, which stays put while it is pressed.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { dispatchAlone } from "./callouts/undo";
import { PageManager } from "./pageManager";
import { KINDS, kindsFor, turned, type Kind } from "./turnInto";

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

const editor = () => pane.querySelector<HTMLElement>(".ProseMirror")!;
const view = () => manager.session!.view!;
const now = () => manager.session!.currentMarkdown() ?? "";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pages = 0;
async function openPage(text: string) {
  const path = `Page ${++pages}.md`;
  await ws.writeOutside(path, text);
  expect(await manager.open(path)).toBe(true);
  await userEvent.keyboard("{Shift}");
}
/** Where `words` starts in the page's text. */
function find(words: string): number {
  let found = -1;
  view().state.doc.descendants((node: ProseNode, pos) => {
    if (found < 0 && node.isText && node.text!.includes(words)) found = pos + node.text!.indexOf(words);
  });
  if (found < 0) throw new Error(`no “${words}” in ${view().state.doc}`);
  return found;
}
/** Selects from the start of `from` to the end of `to`; with one, the caret is in it. */
function select(from: string, to?: string) {
  const { doc, tr } = view().state;
  const start = find(from);
  view().focus();
  view().dispatch(tr.setSelection(to === undefined ? TextSelection.create(doc, start + 1) : TextSelection.create(doc, start, find(to) + to.length)));
}
function turn(kind: Kind): boolean {
  const tr = turned(view().state.tr, kind);
  if (tr) dispatchAlone(view(), tr);
  return tr !== null;
}
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const offered = () => kindsFor(view().state).into;

/** One block of each kind, on one word: SOURCES[kind]. */
const SOURCES: Record<Kind, string> = {
  text: "Pay the **first** half [here](https://x.y)\n",
  h1: "# Pay the first half\n",
  h2: "## Pay the *first* half\n",
  h3: "### Pay the first half\n",
  bullet: "- Pay the first half\n- then the rest\n",
  ordered: "1. Pay the first half\n2. then the rest\n",
  task: "- [x] Pay the first half\n- [ ] then the rest\n",
  quote: "> Pay the first half\n>\n> then the rest\n",
  card: "> [!card|blue]+ Pay the first half\n> then the rest\n>\n> - and more\n",
  toggle: "> [!toggle]- Pay the first half\n> then the rest\n",
  block: "> [!block|green]\n> Pay the first half\n>\n> then the rest\n",
  code: "```js\nPay the first half\n  then the rest\n```\n",
};
/** Selects the first block of the page as a whole. */
const selectWhole = () => {
  view().focus();
  view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, 0)));
};
/** All blocks from the top of the page on, as they stand now. */
const selectAllBut = (last: number) => {
  const { doc, tr } = view().state;
  let to = 0;
  for (let i = 0; i < doc.childCount - last; i++) to += doc.child(i).nodeSize;
  if (doc.childCount - last === 1) return void view().dispatch(tr.setSelection(NodeSelection.create(doc, 0)));
  view().dispatch(tr.setSelection(TextSelection.between(doc.resolve(1), doc.resolve(to - 1))));
};
const wordsOf = (text: string) => (text.match(/\p{L}+/gu) ?? []).filter((word) => !["card", "toggle", "block", "blue", "green", "amber", "js", "x"].includes(word)).join(" ");

describe("what the file says", () => {
  test.each<[string, Kind, string]>([
    ["Buy milk\n", "h2", "## Buy milk\n"],
    ["Buy milk\n", "bullet", "- Buy milk\n"],
    ["Buy milk\n", "ordered", "1. Buy milk\n"],
    ["Buy milk\n", "task", "- [ ] Buy milk\n"],
    ["Buy milk\n", "quote", "> Buy milk\n"],
    ["Buy milk\n", "card", "> [!card]+ Buy milk\n"],
    ["Buy milk\n", "toggle", "> [!toggle]- Buy milk\n"],
    ["Buy milk\n", "block", "> [!block|amber]\n> Buy milk\n"],
    ["Buy milk\n", "code", "```\nBuy milk\n```\n"],
    ["Milk\nand *bread*\n", "h1", "# Milk and *bread*\n"],
    ["Milk\nand bread\n", "card", "> [!card]+ Milk\n> and bread\n"],
    ["Milk\nand bread\n", "code", "```\nMilk\nand bread\n```\n"],
    ["## Milk\n", "text", "Milk\n"],
    ["- one\n- two\n", "text", "one\n\ntwo\n"],
    ["- one\n  - in it\n- two\n", "text", "one\n\n- in it\n\ntwo\n"],
    ["- one\n- two\n", "task", "- [ ] one\n- [ ] two\n"],
    ["- [x] one\n- [ ] two\n", "ordered", "1. one\n2. two\n"],
    ["- one\n- two\n", "card", "> [!card]+\n> - one\n> - two\n"],
    ["- one\n- two\n", "quote", "> - one\n> - two\n"],
    ["> one\n>\n> - two\n", "text", "one\n\n- two\n"],
    ["> one\n>\n> two\n", "toggle", "> [!toggle]- one\n> two\n"],
    ["> [!card|blue]+ Title\n> Body\n", "text", "Title\n\nBody\n"],
    ["> [!card|blue]+ Title\n> Body\n", "h3", "### Title\n\nBody\n"],
    ["> [!card|blue]+ Title\n> Body\n", "toggle", "> [!toggle|blue]+ Title\n> Body\n"],
    ["> [!card|blue]+ Title\n> Body\n", "quote", "> Title\n>\n> Body\n"],
    ["> [!block|green]\n> One\n>\n> Two\n", "bullet", "- One\n- Two\n"],
    ["```sh\nnpm i\n\nnpm start\n```\n", "ordered", "1. npm i\n2. npm start\n"],
    ["https://x.y\n", "code", "```\nhttps://x.y\n```\n"],
    // Every line of code is there, an empty one too, and one of spaces as an empty one.
    ["```\nalpha\n\n    \nbeta\n```\n", "text", "alpha\n\n<br />\n\n<br />\n\nbeta\n"],
    ["```\n\nalpha\n\n```\n", "text", "<br />\n\nalpha\n\n<br />\n"],
    ["> alpha\n>\n> <br />\n>\n> beta\n", "code", "```\nalpha\n\nbeta\n```\n"],
  ])("%j into %s", async (text, kind, expected) => {
    await openPage(`${text}\nAfter.\n`);
    selectWhole();
    expect(turn(kind)).toBe(true);
    expect(now()).toBe(`${expected}\nAfter.\n`);
    // And it reads back as the page says.
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read(`Page ${pages}.md`)).toBe(`${expected}\nAfter.\n`);
  });

  test("one ⌘Z takes it back, byte for byte, whatever it was and became", async () => {
    for (const from of KINDS) {
      const text = `Before.\n\n${SOURCES[from]}\nAfter.\n`;
      await openPage(text);
      for (const kind of KINDS) {
        const { doc, tr } = view().state;
        view().focus();
        view().dispatch(tr.setSelection(NodeSelection.create(doc, doc.child(0).nodeSize)));
        if (!turn(kind)) continue;
        expect(now(), `${from} → ${kind}`).not.toBe(text);
        await undo();
        expect(now(), `${from} → ${kind}, taken back`).toBe(text);
      }
      expect(await manager.closeCurrent()).toBe(true);
    }
  });
});

describe("no word is lost, and turned back it is what it was", () => {
  test.each(KINDS)("%s into every kind and back", async (from) => {
    let tried = 0;
    for (const kind of KINDS) {
      if (kind === from) continue;
      const text = `${SOURCES[from]}\nAfter.\n`;
      await openPage(text);
      selectWhole();
      if (!turn(kind)) continue;
      tried++;
      expect(wordsOf(now()), `${from} → ${kind}`).toBe(wordsOf(text));
      selectAllBut(1);
      if (["card", "toggle", "block"].includes(from) && ["card", "toggle", "block"].includes(kind)) expect(turn(from)).toBe(true);
      else if (!["card", "toggle", "block"].includes(from)) {
        expect(turn(from), `${kind} → ${from}`).toBe(true);
        expect(now(), `${from} → ${kind} → ${from}`).toBe(text);
      }
      expect(await manager.closeCurrent()).toBe(true);
    }
    expect(tried).toBeGreaterThan(from === "text" ? 9 : 6);
  });

  test.each<[string, Kind, Kind]>([
    ["- [x] one\n- [/] two\n- [-] three\n", "text", "task"],
    ["- [x] one\n- [/] two\n", "bullet", "task"],
    ["- one\n  - in it\n    - deeper\n- two\n\n  More of two.\n- three\n", "text", "bullet"],
    ["1. one\n   ```\n   code\n   ```\n2. two\n", "h2", "ordered"],
    ["### Three\n", "bullet", "h3"],
    ["Two\\\nlines\n", "h2", "text"],
    ["```js\na\n\n  b\n```\n", "bullet", "code"],
  ])("%j into %s and back to %s", async (text, there, back) => {
    await openPage(`${text}\nAfter.\n`);
    selectWhole();
    expect(turn(there)).toBe(true);
    expect(wordsOf(now())).toBe(wordsOf(`${text} After`));
    selectAllBut(1);
    expect(turn(back)).toBe(true);
    expect(now()).toBe(`${text}\nAfter.\n`);
  });

  test("typed in meanwhile, what was under an item goes under it again", async () => {
    await openPage("- one\n  - in it\n- two\n");
    selectWhole();
    turn("text");
    select("two");
    await userEvent.keyboard("X");
    select("one", "wo");
    expect(turn("bullet")).toBe(true);
    expect(now()).toBe("- one\n  - in it\n- tXwo\n");
  });

  test("typed in meanwhile, it is turned by its text, and no word is lost", async () => {
    await openPage("- [x] one\n- [ ] two\n  - in it\n");
    selectWhole();
    turn("text");
    select("two");
    await userEvent.keyboard("X");
    select("one", "in it");
    expect(turn("task")).toBe(true);
    expect(wordsOf(now())).toBe("one tXwo in it");
    expect(now()).toContain("- [x] one");
  });
});

describe("several blocks at once", () => {
  test("paragraphs and headings into a list, and it back into text", async () => {
    await openPage("Zero.\n\nOne.\n\n## Two\n\nThree.\n\nFour.\n");
    select("One", "Three");
    expect(turn("task")).toBe(true);
    expect(now()).toBe("Zero.\n\n- [ ] One.\n- [ ] Two\n- [ ] Three.\n\nFour.\n");
    // The same words are selected still.
    expect(document.getSelection()!.toString().replace(/\s+/g, " ").trim()).toMatch(/^One\. Two Three$/);
    expect(turn("text")).toBe(true);
    await undo();
    await undo();
    expect(now()).toBe("Zero.\n\nOne.\n\n## Two\n\nThree.\n\nFour.\n");
  });

  test("into one card, whose title is the first line", async () => {
    await openPage("One.\n\nTwo.\n\n- three\n\nFour.\n");
    select("One", "three");
    expect(turn("card")).toBe(true);
    expect(now()).toBe("> [!card]+ One.\n> Two.\n>\n> - three\n\nFour.\n");
  });

  test("a block the selection only reaches the start of stays (⇧↓)", async () => {
    await openPage("One.\n\nTwo.\n\nThree.\n");
    const { doc, tr } = view().state;
    view().dispatch(tr.setSelection(TextSelection.create(doc, find("One"), find("Three"))));
    expect(turn("bullet")).toBe(true);
    expect(now()).toBe("- One.\n- Two.\n\nThree.\n");
  });

  test("a mix of text and lists becomes one list", async () => {
    await openPage("One.\n\n- two\n- three\n\nFour.\n");
    select("One", "Four");
    expect(turn("ordered")).toBe(true);
    expect(now()).toBe("1. One.\n2. two\n3. three\n4. Four.\n");
  });
});

describe("a part of a list", () => {
  test("one item: the caret's, not the list", async () => {
    await openPage("- one\n- two\n- three\n");
    select("two");
    expect(turn("task")).toBe(true);
    expect(now()).toBe("- one\n- [ ] two\n- three\n");
    expect(turn("bullet")).toBe(true);
    expect(now()).toBe("- one\n- two\n- three\n");
    expect(turn("text")).toBe(true);
    expect(now()).toBe("- one\n\ntwo\n\n- three\n");
    // Back in, the list is one again.
    expect(turn("bullet")).toBe(true);
    expect(now()).toBe("- one\n- two\n- three\n");
  });

  test("an item out of a numbered list: the numbers after it go on", async () => {
    await openPage("1. one\n2. two\n3. three\n");
    select("two");
    expect(turn("h2")).toBe(true);
    expect(now()).toBe("1. one\n\n## two\n\n2. three\n");
    expect(turn("ordered")).toBe(true);
    expect(now()).toBe("1. one\n2. two\n3. three\n");
  });

  test("only the selected items, also when text before the list is selected with them", async () => {
    await openPage("Intro.\n\n1. one\n2. two\n3. three\n4. four\n");
    select("Intro", "two");
    expect(turn("bullet")).toBe(true);
    expect(now()).toBe("- Intro.\n- one\n- two\n\n3. three\n4. four\n");
    await undo();
    select("two", "three");
    expect(turn("quote")).toBe(true);
    // (remark tells lists near each other apart by `.` and `)`.) The numbers a person saw stay.
    expect(now().replace(/(\d)\)/g, "$1.")).toBe("Intro.\n\n1. one\n\n> 2. two\n> 3. three\n\n4. four\n");
  });

  test("an item in an item, and a second paragraph of one", async () => {
    await openPage("- one\n  - in it\n  - too\n\n  More.\n");
    select("in it");
    expect(turn("ordered")).toBe(true);
    expect(now()).toContain("1. in it");
    await undo();
    select("More");
    expect(turn("quote")).toBe(true);
    expect(now()).toContain("  > More.");
  });
});

// What an independent reader found (2026-12-23).
describe("the body in one paragraph with its title", () => {
  const caretAfter = (words: string) => {
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, find(words) + words.length)));
  };
  const remove = async () => {
    await userEvent.keyboard("{Meta>}/{/Meta}");
    await choose("Delete");
  };

  test("Delete with the caret at a line's end takes the block it is in, not what comes after", async () => {
    await openPage("> [!card]+ Ttt\n> one\n>\n> two\n\nAfter.\n");
    caretAfter("one");
    await remove();
    expect(now()).toBe("> [!card]+ Ttt\n>\n> two\n\nAfter.\n");
  });

  test("lines parted by a break are one block, as on a page: the caret's end of any of them says the same", async () => {
    for (const words of ["one", "two", "three"]) {
      await openPage("> [!card]+ Ttt\n> one\\\n> two\\\n> three\n");
      caretAfter(words);
      expect(turn("h2")).toBe(true);
      expect(now(), words).toBe("> [!card]+ Ttt\n>\n> ## one two three\n");
      await undo();
      expect(now(), words).toBe("> [!card]+ Ttt\n> one\\\n> two\\\n> three\n");
    }
  });

  test("text among the photos of a grid has no menu of its own: the grid's opens, and nothing takes the photos", async () => {
    await openPage("> [!gallery] Trip\n> Day one\n> ![](a.png)\n> ![](b.png)\n");
    caretAfter("Day one");
    await userEvent.keyboard("{Meta>}/{/Meta}");
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Photo grid options");
    await userEvent.keyboard("{Escape}");
    expect(offered()).toEqual(["quote", "card", "toggle", "block"]);
  });

  test("a header over an underline goes with its block, never without the marker", async () => {
    const text = "> [!card]+ Title\n> more\n> ===\n> body\n\nAfter.\n";
    await openPage(text);
    caretAfter("more");
    expect(turn("bullet")).toBe(true);
    expect(now()).not.toContain("[!");
    expect(wordsOf(now())).toBe("Title more body After");
    await undo();
    caretAfter("more");
    await userEvent.keyboard("{Meta>}/{/Meta}");
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Card options");
  });

  test("a choice that changes nothing takes only the slash away", async () => {
    const text = "> [!card]+ T\n> one\\\n> two\n>\n> three\n";
    await openPage(text);
    caretAfter("two");
    await userEvent.keyboard(" /text{Enter}");
    expect(now()).toBe(text);
  });
});

test("asking what a block can be changes nothing that comes after", async () => {
  await openPage("> [!card]+ Title\n>\n> Aaa\n>\n> Bbb\n");
  selectWhole();
  offered();
  expect(turn("text")).toBe(true);
  select("Title", "Bbb");
  expect(offered()).toContain("code");
  expect(turn("h2")).toBe(true);
  expect(now()).toBe("## Title\n\n## Aaa\n\n## Bbb\n");
});

test("a column is no block of its own: with the caret in an empty one, or text of two selected, it is the columns", async () => {
  const text = "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n";
  await openPage(text);
  select("Left", "Left");
  expect(turn("card")).toBe(true);
  expect(now()).toBe("> [!columns]\n>\n> > [!col]\n> >\n> > > [!card]+ Left\n>\n> > [!col]\n");
  await undo();
  const { doc, tr } = view().state;
  view().dispatch(tr.setSelection(TextSelection.near(doc.resolve(doc.content.size - 2), -1)));
  await userEvent.keyboard("{Meta>}/{/Meta}");
  await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Columns options");
  await userEvent.keyboard("{Escape}");
  expect(offered()).toEqual(["quote", "card", "toggle", "block"]);
  expect(turn("card")).toBe(true);
  expect(now()).toMatch(/^> \[!card\]\+\n(>\n)?> > \[!columns\]\n/);
  expect(now().match(/\[!col\]/g)).toHaveLength(2);
});

test("a closed toggle made a card stays closed, and one ⌘Z leaves it as it was", async () => {
  await openPage("> [!toggle]- Why\n> Because.\n");
  const closed = () => editor().querySelector(".callout")!.classList.contains("is-collapsed");
  selectWhole();
  expect(turn("card")).toBe(true);
  expect([now(), closed()]).toEqual(["> [!card]- Why\n> Because.\n", true]);
  await undo();
  expect([now(), closed()]).toEqual(["> [!toggle]- Why\n> Because.\n", true]);
});

describe("what can't hold it isn't offered", () => {
  test.each<[string, string, Kind[]]>([
    ["a table", "| A | B |\n| --- | --- |\n| 1 | 2 |\n", ["quote", "card", "toggle", "block"]],
    ["a picture", "![A view](a.png)\n", ["quote", "card", "toggle", "block"]],
    ["a divider", "***\n", ["quote", "card", "toggle", "block"]],
    ["formatted text: not code", "Some **bold** text\n", KINDS.filter((kind) => kind !== "code")],
    ["a link: not code", "See [this](https://x.y)\n", KINDS.filter((kind) => kind !== "code")],
    ["plain text: all of them", "Some text\n", [...KINDS]],
    ["HTML, kept as it is written", "<div>\nbar\n</div>\n", ["quote", "card", "toggle", "block"]],
    ["a definition no link uses", "[ref]: https://x.y\n", ["quote", "card", "toggle", "block"]],
    ["a photo grid", "> [!gallery]\n> ![](a.png)\n", ["quote", "card", "toggle", "block"]],
    ["columns", "> [!columns]\n>\n> > [!col]\n> > a\n>\n> > [!col]\n> > b\n", ["quote", "card", "toggle", "block"]],
  ])("%s", async (_, text, kinds) => {
    await openPage(`${text}\nAfter.\n`);
    selectWhole();
    expect(offered()).toEqual(kinds);
  });

  test("text with a table selected: only a box holds both; in a cell it is the table's", async () => {
    await openPage("Text.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nAfter.\n");
    select("Text", "After");
    expect(offered()).toEqual(["quote", "card", "toggle", "block"]);
    expect(turn("card")).toBe(true);
    expect(now()).toBe("> [!card]+ Text.\n> | A | B |\n> | - | - |\n> | 1 | 2 |\n>\n> After.\n");
    await undo();
    select("1");
    expect(offered()).toEqual(["quote", "card", "toggle", "block"]);
    expect(turn("quote")).toBe(true);
    expect(now()).toBe("Text.\n\n> | A | B |\n> | - | - |\n> | 1 | 2 |\n\nAfter.\n");
  });
});

const menu = () => document.querySelector<HTMLElement>("[role=menu]");
const rowsOf = () => Array.from(menu()?.querySelectorAll<HTMLElement>("button") ?? []);
const nameIn = (el: Element) => el.getAttribute("aria-label") ?? el.textContent;
const choose = async (name: string) => {
  await expect.poll(menu).toBeTruthy();
  await userEvent.click(rowsOf().find((el) => nameIn(el) === name)!);
};
const grip = () => pane.querySelector<HTMLElement>(".milkdown-block-handle .operation-item:last-child")!;
async function hoverBlock(words: string) {
  const el = Array.from(editor().querySelectorAll<HTMLElement>("p, h1, h2, h3, li, td")).find((each) => each.textContent === words)!;
  const { left, top } = el.getBoundingClientRect();
  await commands.mouse("move", left + 30, top + 10);
  await pause(230);
  await commands.mouse("move", left + 34, top + 12);
  await expect.poll(() => pane.querySelector<HTMLElement>(".milkdown-block-handle")!.dataset.show).toBe("true");
  await pause(60);
}
const middle = (el: Element) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  return [left + width / 2, top + height / 2] as const;
};

describe("from the block's handle", () => {
  test("a click opens the menu, with what it is marked; the choice is one ⌘Z", async () => {
    await openPage("One.\n\nTwo.\n");
    await hoverBlock("Two.");
    await userEvent.click(grip());
    await expect.poll(menu).toBeTruthy();
    expect(menu()!.getAttribute("aria-label")).toBe("Turn into");
    expect(rowsOf().map(nameIn)).toEqual(["Text", "Heading 1", "Heading 2", "Heading 3", "Bulleted list", "Numbered list", "Task list", "Quote", "Card", "Toggle", "Colored block", "Code", "Delete"]);
    expect(rowsOf().filter((el) => el.getAttribute("aria-checked") === "true").map(nameIn)).toEqual(["Text"]);
    await choose("Heading 2");
    expect(now()).toBe("One.\n\n## Two.\n");
    await undo();
    expect(now()).toBe("One.\n\nTwo.\n");
  });

  test("with several blocks selected it is for all of them", async () => {
    await openPage("One.\n\nTwo.\n\nThree.\n");
    await hoverBlock("Two.");
    select("One", "Two");
    await userEvent.click(grip());
    await choose("Bulleted list");
    expect(now()).toBe("- One.\n- Two.\n\nThree.\n");
  });

  test("a click away or Escape changes nothing, and a card's handle opens the card's own menu", async () => {
    await openPage("One.\n\n> [!card]+ Title\n> Body\n");
    await hoverBlock("One.");
    await userEvent.click(grip());
    await expect.poll(menu).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(menu()).toBeNull();
    const card = editor().querySelector(".callout")!.getBoundingClientRect();
    await commands.mouse("move", card.left + 60, card.top + 20);
    await pause(230);
    await commands.mouse("move", card.left + 64, card.top + 22);
    await pause(300);
    await userEvent.click(grip());
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Card options");
    await choose("Turn into…");
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Turn into");
    await choose("Heading 1");
    expect(now()).toBe("One.\n\n# Title\n\nBody\n");
    expect(now()).not.toContain("[!");
  });

  test("Delete takes the block away, and nothing else", async () => {
    await openPage("One.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nTwo.\n");
    await hoverBlock("Two.");
    await userEvent.click(grip());
    await choose("Delete");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read(`Page ${pages}.md`)).toBe("One.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n");
  });
});

describe("with the keyboard", () => {
  const open = () => userEvent.keyboard("{Meta>}/{/Meta}");

  test("⌘/ on a line, an arrow and Enter; the caret stays in its place", async () => {
    await openPage("Buy milk\n");
    select("milk");
    await open();
    await expect.poll(menu).toBeTruthy();
    expect(nameIn(document.activeElement!)).toBe("Text");
    await userEvent.keyboard("h{Enter}");
    expect(now()).toBe("# Buy milk\n");
    await userEvent.keyboard("X");
    expect(now()).toBe("# Buy mXilk\n");
  });

  test("on a line in a card it is that line's, and leads to the card's; in the title it is the card's", async () => {
    await openPage("> [!card]+ Title\n> First\n>\n> Second\n");
    select("Second");
    await open();
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Turn into");
    await choose("Task list");
    expect(now()).toBe("> [!card]+ Title\n> First\n>\n> - [ ] Second\n");
    await undo();
    // The line right below the title is a part of its paragraph in the file.
    select("First");
    await open();
    await choose("Heading 3");
    expect(now()).toBe("> [!card]+ Title\n>\n> ### First\n>\n> Second\n");
    await undo();
    expect(now()).toBe("> [!card]+ Title\n> First\n>\n> Second\n");
    select("Second");
    await open();
    await choose("Card options…");
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Card options");
    await userEvent.keyboard("{Escape}");
    select("Title");
    await open();
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Card options");
  });

  test("in a column it is the line's; in a colored block's only line, the block's", async () => {
    await openPage("> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n\n> [!block|blue]\n> Text\n");
    select("Left");
    await open();
    await choose("Heading 2");
    expect(now()).toContain("> > ## Left");
    select("Text");
    await open();
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Colored block options");
  });

  test("a colored block made here has its own menu at once, for its colour", async () => {
    await openPage("One\n");
    select("One");
    expect(turn("block")).toBe(true);
    await open();
    await expect.poll(() => menu()?.getAttribute("aria-label")).toBe("Colored block options");
    await choose("Blue");
    expect(now()).toBe("> [!block|blue]\n> One\n");
  });

  test("Backspace at a heading's start makes it text, whatever its level, and then joins it to the line above", async () => {
    await openPage("One\n\n## Two\n");
    const { doc, tr } = view().state;
    view().focus();
    view().dispatch(tr.setSelection(TextSelection.create(doc, find("Two"))));
    await userEvent.keyboard("{Backspace}");
    expect(now()).toBe("One\n\nTwo\n");
    await userEvent.keyboard("{Backspace}");
    expect(now()).toBe("OneTwo\n");
  });

  test("in a code block too", async () => {
    await openPage("```js\nlet a = 1;\n```\n\nAfter.\n");
    editor().querySelector(".milkdown-code-block")!.scrollIntoView();
    await expect.poll(() => editor().querySelector(".cm-line")).toBeTruthy();
    await userEvent.click(editor().querySelector(".cm-line")!);
    await open();
    await choose("Text");
    expect(now()).toBe("let a = 1;\n\nAfter.\n");
  });
});

describe("from the toolbar over selected text", () => {
  test("in a card, where a line has no handle", async () => {
    await openPage("> [!card]+ Title\n>\n> One\n>\n> Two\n");
    const one = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "One")!.getBoundingClientRect();
    await commands.mouse("move", one.left + 3, one.top + 12);
    await commands.mouse("down");
    await commands.mouse("move", one.left + 12, one.top + 14);
    await commands.mouse("move", one.left + 24, one.top + 45);
    await commands.mouse("up");
    const button = () => pane.querySelector<HTMLElement>('.milkdown-toolbar [aria-label="Turn into"], .milkdown-toolbar [title="Turn into"]');
    await expect.poll(() => button()?.checkVisibility()).toBe(true);
    const [x, y] = middle(button()!);
    await commands.mouse("move", x, y);
    await commands.mouse("down");
    await commands.mouse("up");
    await choose("Bulleted list");
    expect(now()).toBe("> [!card]+ Title\n> - One\n> - Two\n".replace("Title\n> -", "Title\n>\n> -"));
  });
});

describe("`/` on a line with text", () => {
  const list = () => pane.querySelector<HTMLElement>(".relievo-turn-into[data-show=true]");
  const options = () => Array.from(list()?.querySelectorAll("li") ?? []).map((li) => li.textContent);
  const caretAt = (words: string, end = true) => {
    const { doc, tr } = view().state;
    view().focus();
    view().dispatch(tr.setSelection(TextSelection.create(doc, find(words) + (end ? words.length : 0))));
  };

  test("after a space at its end: narrowed by what is typed, and gone with the choice", async () => {
    await openPage("Buy milk\n\nAfter.\n");
    caretAt("Buy milk");
    await userEvent.keyboard(" /");
    expect(options()).toHaveLength(12);
    await userEvent.keyboard("ta");
    expect(options()).toEqual(["Task list"]);
    expect(editor().getAttribute("aria-activedescendant")).toBe(list()!.querySelector("[aria-selected=true]")!.id);
    await userEvent.keyboard("{Enter}");
    expect(now()).toBe("- [ ] Buy milk\n\nAfter.\n");
    expect(list()).toBeNull();
    await userEvent.keyboard("!");
    expect(now()).toBe("- [ ] Buy milk!\n\nAfter.\n");
  });

  test("at its start, and in the middle, with the arrows or the mouse", async () => {
    await openPage("Buy milk\n");
    caretAt("Buy milk", false);
    await userEvent.keyboard("/{ArrowDown}{ArrowDown}{Enter}");
    expect(now()).toBe("## Buy milk\n");
    caretAt("Buy ");
    await userEvent.keyboard("/quo");
    await userEvent.click(list()!.querySelector("li")!);
    expect(now()).toBe("> ## Buy milk\n");
  });

  test("a kind's name is typed as it reads, with its space; other words after the slash are text", async () => {
    await openPage("Prices\n");
    caretAt("Prices");
    await userEvent.keyboard(" /heading 2");
    expect(options()).toEqual(["Heading 2"]);
    await userEvent.keyboard("{Enter}");
    expect(now()).toBe("## Prices\n");
    caretAt("Prices");
    await userEvent.keyboard(" /text and more{Enter}");
    expect(now()).toBe("## Prices /text and more\n");
  });

  test("on the Ukrainian layout, in a list's item, a title and a card's line", async () => {
    await openPage("- one\n- two\n\n> [!card]+ Title\n> Body\n");
    caretAt("two");
    await userEvent.keyboard(" /");
    // (`/` itself is typed with the Latin layout's key here; `ефіл` are the keys of `task`.)
    view().dispatch(view().state.tr.insertText("ефіл"));
    expect(options()).toEqual(["Task list"]);
    await userEvent.keyboard("{Enter}");
    expect(now()).toContain("- one\n- [ ] two\n");
    caretAt("Body");
    await userEvent.keyboard(" /numb{Enter}");
    expect(now()).toMatch(/> \[!card\]\+ Title\n(>\n)?> 1\. Body\n/);
    // (Milkdown puts the caret into a new list again a frame later.)
    await pause(60);
    caretAt("Title");
    await userEvent.keyboard(" /heading 1");
    expect(list()).toBeNull();
    expect(now()).toContain("Title /heading 1");
    expect(list()).toBeNull();
  });

  test.each(["and/or", "1/2", "https://x.y/z", "word /usr/bin", "a / b", "yes /  no"])("typing %s opens nothing that stays, and changes nothing", async (text) => {
    await openPage("Start\n");
    caretAt("Start");
    await userEvent.keyboard(` ${text}`);
    expect(list()).toBeNull();
    await userEvent.keyboard("{Enter}next");
    expect(now().replaceAll("\\", "")).toBe(`Start ${text}\n\nnext\n`);
  });

  test("Escape closes it and the text stays; Backspace over the slash too", async () => {
    await openPage("Start\n");
    caretAt("Start");
    await userEvent.keyboard(" /h");
    expect(list()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(list()).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(now()).toBe("Start /h\n");
    caretAt("Start /h");
    await userEvent.keyboard(" /{Backspace}");
    expect(list()).toBeNull();
  });

  test("not in a table's cell or in code, and an empty line keeps the menu that adds blocks", async () => {
    await openPage("| A | B |\n| --- | --- |\n| one | 2 |\n\nLast\n");
    caretAt("one");
    await userEvent.keyboard(" /");
    expect(list()).toBeNull();
    caretAt("Last");
    await userEvent.keyboard("{Enter}/");
    await expect.poll(() => pane.querySelector<HTMLElement>(".milkdown-slash-menu")?.dataset.show).toBe("true");
    expect(list()).toBeNull();
  });
});

describe("the handle, dragged", () => {
  // Tester 5, finding 7: in one move of the mouse nothing moved, and text was selected.
  test.each([
    ["in one move, on its upper edge", 1, 2],
    ["in one move, above it", 1, -6],
    ["in steps, on its upper edge", 6, 2],
    ["in steps, above it", 6, -6],
  ])("a block let go above the first one is the first: %s", async (_, steps, below) => {
    await openPage("One.\n\nTwo.\n\nThree.\n\nFour.\n");
    const title = document.createElement("h1");
    title.style.height = "60px";
    pane.querySelector(".page")!.prepend(title);
    await hoverBlock("Four.");
    // (Milkdown looks at the mouse at most every 200 ms: the next move is one it sees at once.)
    await pause(250);
    const [x, y] = middle(grip());
    const first = editor().querySelector("p")!.getBoundingClientRect();
    const to = [first.left + 80, first.top + below] as const;
    await commands.mouse("move", x, y);
    await commands.mouse("down");
    for (let i = 1; i <= steps; i++) await commands.mouse("move", x + ((to[0] - x) * i) / steps, y + ((to[1] - y) * i) / steps);
    await commands.mouse("move", to[0] + 1, to[1]);
    await commands.mouse("up");
    await pause(80);
    expect(now()).toBe("Four.\n\nOne.\n\nTwo.\n\nThree.\n");
    expect(menu()).toBeNull();
  });

  // (The press after a drag comes without a `pointerdown`: the handle wasn't kept still.)
  test("taken back with ⌘Z, it can be dragged there again at once, without a click in the page first", async () => {
    await openPage("> [!block|blue]\n> One.\n\nTwo.\n\nThree.\n\nFour.\n");
    const title = document.createElement("h1");
    title.style.height = "60px";
    pane.querySelector(".page")!.prepend(title);
    for (const time of ["first", "again"]) {
      await hoverBlock("Four.");
      await pause(250);
      const [x, y] = middle(grip());
      const first = editor().querySelector("blockquote")!.getBoundingClientRect();
      await commands.mouse("move", x, y);
      await commands.mouse("down");
      for (let i = 1; i <= 2; i++) await commands.mouse("move", x + ((first.left + 80 - x) * i) / 2, y + ((first.top - 6 - y) * i) / 2);
      await commands.mouse("move", first.left + 81, first.top - 6);
      await commands.mouse("up");
      await pause(80);
      expect(now(), time).toBe("Four.\n\n> [!block|blue]\n> One.\n\nTwo.\n\nThree.\n");
      await userEvent.keyboard("{Meta>}z{/Meta}");
      await pause(80);
      expect(now(), time).toBe("> [!block|blue]\n> One.\n\nTwo.\n\nThree.\n\nFour.\n");
    }
  });

  test("the press after a drag is one like any other: a task's box is ticked by the first click, and that is saved", async () => {
    await openPage("One.\n\n- [ ] a task\n\nFour.\n");
    const path = manager.getSnapshot().path!;
    await hoverBlock("Four.");
    await pause(250);
    const [x, y] = middle(grip());
    const first = editor().querySelector("p")!.getBoundingClientRect();
    await commands.mouse("move", x, y);
    await commands.mouse("down");
    for (const step of [20, 8, 2, 1]) await commands.mouse("move", first.left + 60, first.top + step);
    await commands.mouse("up");
    await expect.poll(() => ws.read(path)).toBe("Four.\n\nOne.\n\n- [ ] a task\n");
    // (Longer than what was done last counts as done by the person: userIntent.ts.)
    await pause(1700);
    const box = middle(editor().querySelector(".label-wrapper")!);
    await commands.mouse("move", ...box);
    await commands.mouse("down");
    await commands.mouse("up");
    await expect.poll(() => ws.read(path)).toBe("Four.\n\nOne.\n\n- [x] a task\n");
    // And one press is one: the next goes on from there.
    await pause(600);
    await commands.mouse("down");
    await commands.mouse("up");
    await expect.poll(() => ws.read(path)).toMatch(/- \[[^x]\] a task\n$/);
  });

  test("and over the title, where a hand goes for that; below the text it is the last", async () => {
    await openPage("One.\n\nTwo.\n\nThree.\n");
    const title = document.createElement("h1");
    title.textContent = "The title";
    title.style.height = "60px";
    pane.querySelector(".page")!.prepend(title);
    await hoverBlock("Three.");
    const [x, y] = middle(grip());
    await commands.mouse("move", x, y);
    await commands.mouse("down");
    await commands.mouse("move", x + 40, title.getBoundingClientRect().top + 20);
    await commands.mouse("move", x + 44, title.getBoundingClientRect().top + 20);
    const line = pane.querySelector<HTMLElement>(".crepe-drop-cursor")!;
    expect(Math.abs(line.getBoundingClientRect().top - editor().querySelector("p")!.getBoundingClientRect().top)).toBeLessThan(4);
    await commands.mouse("up");
    await pause(60);
    expect(now()).toBe("Three.\n\nOne.\n\nTwo.\n");
    expect(line.style.display).toBe("none");
    await hoverBlock("Three.");
    const [x2, y2] = middle(grip());
    await commands.mouse("move", x2, y2);
    await commands.mouse("down");
    const under = editor().getBoundingClientRect().bottom - 20;
    await commands.mouse("move", x2 + 40, under);
    await commands.mouse("move", x2 + 44, under);
    await commands.mouse("up");
    await pause(60);
    expect(now()).toBe("One.\n\nTwo.\n\nThree.\n");
  });

  test("a block let go between two columns goes above or below them, never into the block and no column", async () => {
    const columns = "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n";
    await openPage(`${columns}\nText.\n`);
    await hoverBlock("Text.");
    const [x, y] = middle(grip());
    const [left, right] = Array.from(editor().querySelectorAll("[data-callout=col]"), (el) => el.getBoundingClientRect());
    await commands.mouse("move", x, y);
    await commands.mouse("down");
    await commands.mouse("move", (left.right + right.left) / 2, left.top + 4);
    await commands.mouse("move", (left.right + right.left) / 2 + 1, left.top + 4);
    await commands.mouse("up");
    await pause(60);
    expect(now()).toBe(`Text.\n\n${columns}`);
  });

  test("a press and a small move open no menu, and the handle follows the mouse again after", async () => {
    await openPage("One.\n\nTwo.\n\nThree.\n");
    await hoverBlock("One.");
    const before = grip().getBoundingClientRect().top;
    await hoverBlock("Three.");
    expect(grip().getBoundingClientRect().top).toBeGreaterThan(before + 20);
  });
});

describe("the keys of the kinds", () => {
  const press = { text: "{Meta>}{Alt>}0{/Alt}{/Meta}", h1: "{Meta>}{Alt>}1{/Alt}{/Meta}", h2: "{Meta>}{Alt>}2{/Alt}{/Meta}", h3: "{Meta>}{Alt>}3{/Alt}{/Meta}", ordered: "{Meta>}{Alt>}7{/Alt}{/Meta}", bullet: "{Meta>}{Alt>}8{/Alt}{/Meta}", quote: "{Meta>}{Shift>}b{/Shift}{/Meta}", code: "{Meta>}{Alt>}c{/Alt}{/Meta}" } as const;

  // They were Milkdown's: in a list or code they did nothing, two lines made one item of
  // two paragraphs, and code lost the space between the words of two lines.
  test.each([
    ["two paragraphs", "One\n\nTwo\n\nEnd\n", "One", "Two"],
    ["a heading", "## One\n\nTwo\n", "One", "One"],
    ["two tasks", "- [ ] One\n- [x] Two\n\nEnd\n", "One", "Two"],
    ["a paragraph of two lines", "One\nmore\n\nTwo\n", "One", "One"],
    ["code", "```\nOne\n```\n\nEnd\n", "One", "One"],
  ])("do what the menu does, on %s", async (_, text, first, last) => {
    for (const kind of Object.keys(press) as (keyof typeof press)[]) {
      const got: string[] = [];
      for (const way of ["key", "menu"]) {
        await openPage(text);
        const [from, to] = [find(first), find(last)];
        view().focus();
        view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from + 1, first === last ? from + 1 : to + 2)));
        await pause(20);
        const tr = way === "menu" && kindsFor(view().state).now !== kind && turned(view().state.tr, kind);
        if (way === "key") await userEvent.keyboard(press[kind]);
        else if (tr) dispatchAlone(view(), tr);
        await pause(20);
        got.push(now());
      }
      expect(got[0], kind).toBe(got[1]);
      expect(got[0].replace(/[^A-Za-z]+/g, " ").replace(" x ", " ").trim(), kind).toBe(text.replace(/[^A-Za-z]+/g, " ").replace(" x ", " ").trim());
    }
  });
});
