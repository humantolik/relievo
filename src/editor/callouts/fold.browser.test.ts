// Folding callouts (fold.ts) in the real editor (WebKit, real clicks and
// keys): which are closed when a page opens, that a fold is view state (never
// an edit, never a write, for any callout of any fixture), that nothing stays
// hidden from the caret, and that a closed callout stays closed while the page
// is edited around it.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { AllSelection, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { AUTOSAVE_MS } from "../pageSession";
import { forEachCallout, type Callout } from "./find";
import { isFolded, setFolded } from "./fold";
import { withFold, withMeta } from "./marker";

const fixtures = Object.entries(import.meta.glob("../../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true }))
  .map(([path, text]) => [path.replace("../../../fixtures/blocks/", ""), text as string] as const)
  .filter(([, text]) => /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:>[ \t]?)+\[![^\]]*\][+-]/m.test(text));

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "", "Other.md": "" });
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
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const META = (key: string) => `{Meta>}${key}{/Meta}`;

/** Opens a page holding `markdown`, with the focus in it, as one not seen
 * before: a page opened again right after it was closed has its caret back
 * where it was (PageManager), and a caret in a closed callout opens it. */
async function open(markdown: string) {
  if (manager.session) {
    expect(await manager.closeCurrent()).toBe(true);
    await manager.open("Other.md");
    expect(await manager.closeCurrent()).toBe(true);
  }
  await ws.writeOutside("Page.md", markdown);
  expect(await manager.open("Page.md")).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
  view().focus();
}

async function press(...keys: string[]) {
  for (const key of keys) {
    await userEvent.keyboard(key);
    await settle();
  }
}

/** Where `Tit|le` is on the page, at the bar. */
function placeOf(marked: string): number {
  const text = marked.replace("|", "");
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + marked.indexOf("|");
  });
  expect(at, marked).toBeGreaterThan(0);
  return at;
}

const select = (from: number, to = from) => view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from, to)));
const callouts = () => {
  const found: Callout[] = [];
  forEachCallout(view().state.doc, (callout) => found.push(callout));
  return found;
};
const quotes = () => Array.from(container.querySelectorAll<HTMLElement>("blockquote.callout"));
const chevron = (n = 0) => quotes()[n].querySelector<HTMLElement>(":scope > .callout-chrome > .callout-fold")!;
/** By callout: closed on screen, by its class, its chevron and the plugin's state (which must agree). */
const closed = () => {
  const state = callouts().map((callout) => isFolded(view().state, callout.pos));
  expect(quotes().map((quote) => quote.classList.contains("is-collapsed"))).toEqual(state);
  quotes().forEach((quote, i) => {
    const button = quote.querySelector(":scope > .callout-chrome > .callout-fold");
    if (button) expect(button.getAttribute("aria-expanded")).toBe(String(!state[i]));
  });
  return state;
};
/** Whether `text` is drawn anywhere. */
function shows(text: string): boolean {
  const walker = document.createTreeWalker(view().dom, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const i = node.data.indexOf(text);
    if (i < 0) continue;
    const range = document.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + text.length);
    const { width, height } = range.getBoundingClientRect();
    return width > 0 && height > 0;
  }
  throw new Error(`not in the page: ${text}`);
}
/** Commands that change anything on disk, the recovery copy's among them. */
const changes = () => ws.calls.filter(({ cmd }) => /write|create|move|restore|trash|save|remove/.test(cmd)).map(({ cmd }) => cmd);

const CLOSED = "Above\n\n> [!toggle]- Title\n> Line\n>\n> More\n\nBelow\n";

describe("a fold is view state", () => {
  test("a callout with - starts closed: its title shows, its body doesn't", async () => {
    await open("> [!toggle]- One\n> First\n>\n> - Second\n\n> [!toggle]+ Two\n> Third\n\n> [!card]- **Three** [x](X.md)\n> Fourth [y](Y.md) `z`\n\n> [!toggle] Nine\n> Tenth\n");
    expect(closed()).toEqual([true, false, true, false]);
    expect(["One", "First", "Second", "Two", "Third", "Three", "Fourth", "Nine", "Tenth"].map(shows)).toEqual([true, false, false, true, true, true, false, true, true]);
    // A closed callout is as tall as its title's line.
    expect(quotes()[0].getBoundingClientRect().height).toBe(quotes()[0].querySelector(".callout-header")!.getBoundingClientRect().height);
  });

  // Every chevron on every page, there and back, past the autosave.
  test.each(fixtures)("clicking every chevron in %s writes nothing and isn't an edit", async (_name, text) => {
    await open(text);
    const before = await ws.snapshot("Page.md");
    const tree = await ws.tree();
    const doc = view().state.doc;
    const start = closed();
    expect(start).toEqual(callouts().map(({ parsed }) => parsed.fold === "-"));
    expect(container.querySelectorAll(".callout-fold")).toHaveLength(callouts().filter(({ parsed }) => parsed.fold).length);
    for (let round = 0; round < 2; round++) {
      // Inner ones first: a closed outer one hides their chevrons.
      for (let n = quotes().length - 1; n >= 0; n--) {
        if (!chevron(n)) continue;
        // One inside a closed callout can't be clicked: that one is opened first.
        for (const outer of callouts().filter((c) => c.pos < callouts()[n].pos && c.pos + c.node.nodeSize > callouts()[n].pos)) {
          if (isFolded(view().state, outer.pos)) await userEvent.click(chevron(callouts().findIndex((c) => c.pos === outer.pos)));
        }
        const was = closed()[n];
        await userEvent.click(chevron(n));
        expect(closed()[n]).toBe(!was);
        expect(manager.session!.status.state).toBe("clean");
      }
    }
    expect(view().state.doc).toBe(doc);
    await settle(AUTOSAVE_MS + 100);
    expect(manager.session!.status.state).toBe("clean");
    expect(manager.session!.isDirty).toBe(false);
    expect(await manager.closeCurrent()).toBe(true);
    expect(changes()).toEqual([]);
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.snapshot("Page.md")).toEqual(before);
    expect(await ws.tree()).toEqual(tree);
    // Only while the page is open: come back to from another one, it opens as the file says.
    expect(await manager.open("Other.md")).toBe(true);
    expect(await manager.open("Page.md")).toBe(true);
    expect(closed()).toEqual(start);
  });

  test("it works on a page that is only shown", async () => {
    await ws.writeOutside("Page.md", CLOSED);
    manager.setReadOnly(true);
    expect(await manager.open("Page.md")).toBe(true);
    await userEvent.click(chevron());
    expect(closed()).toEqual([false]);
    expect(shows("More")).toBe(true);
    await userEvent.click(chevron());
    expect(shows("More")).toBe(false);
    expect(changes()).toEqual([]);
  });

  test("there is nothing to undo after one", async () => {
    await open(CLOSED);
    select(placeOf("Below|"));
    await press("!");
    await userEvent.click(chevron());
    await press(META("z"));
    expect(manager.session!.currentMarkdown()).toBe(CLOSED);
    expect(closed()).toEqual([false]);
    await press(META("z"));
    expect(closed()).toEqual([false]);
  });

  test("a real edit after a fold saves only itself", async () => {
    await open(CLOSED);
    await userEvent.click(chevron());
    await userEvent.click(chevron());
    select(placeOf("Below|"));
    await press("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(CLOSED.replace("Below", "Below!"));
  });
});

describe("the caret", () => {
  test("is moved to the title when what it is in is closed, and typing goes there", async () => {
    await open(CLOSED.replace("]-", "]+"));
    select(placeOf("Mo|re"));
    await userEvent.click(chevron());
    expect(closed()).toEqual([true]);
    expect(view().state.selection.from).toBe(placeOf("Title|"));
    await press("!");
    expect(closed()).toEqual([true]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(CLOSED.replace("]- Title", "]+ Title!"));
  });

  test("the same from a code block in the body, which has a focus of its own", async () => {
    await open("> [!card]+ Title\n>\n> ```js\n> let x = 1;\n> ```\n");
    await userEvent.click(container.querySelector(".cm-line")!);
    await settle(60);
    await userEvent.click(chevron());
    expect(closed()).toEqual([true]);
    expect(view().hasFocus()).toBe(true);
    await press("!");
    expect(manager.session!.currentMarkdown()).toBe("> [!card]+ Title!\n>\n> ```js\n> let x = 1;\n> ```\n");
  });

  test("elsewhere stays where it is", async () => {
    await open(CLOSED);
    for (const place of ["Abo|ve", "Tit|le", "Bel|ow"]) {
      select(placeOf(place));
      await userEvent.click(chevron());
      await userEvent.click(chevron());
      expect(view().state.selection.from, place).toBe(placeOf(place));
      expect(closed()).toEqual([true]);
    }
  });

  test("put into hidden text opens it, and every callout it is in", async () => {
    for (const [page, place] of [
      [CLOSED, "Li|ne"],
      [CLOSED, "|Line"],
      [CLOSED, "More|"],
      ["> [!card]- A\n> B\n>\n> > [!toggle]- C\n> > D\n> >\n> > > [!block]-\n> > > E\n", "|E"],
    ]) {
      await open(page);
      expect(closed()).not.toContain(false);
      select(placeOf(place));
      expect(closed(), place).not.toContain(true);
      expect(shows(place.replace("|", ""))).toBe(true);
      await press("!");
      expect(manager.session!.currentMarkdown(), place).toBe(page.replace(place.replace("|", ""), place.replace("|", "!")));
    }
  });

  test("only the ones it is in: a closed callout inside an opened one stays closed", async () => {
    await open("> [!card]- A\n> B\n>\n> > [!toggle]- C\n> > D\n");
    select(placeOf("B|"));
    expect(closed()).toEqual([false, true]);
    select(placeOf("C|"));
    expect(closed()).toEqual([false, true]);
  });

  test("a selection that only covers a closed callout leaves it closed; one that ends in it opens it", async () => {
    await open(CLOSED);
    select(placeOf("Ab|ove"), placeOf("Bel|ow"));
    expect(closed()).toEqual([true]);
    await press(META("a"));
    expect(view().state.selection).toBeInstanceOf(AllSelection);
    expect(closed()).toEqual([true]);
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, callouts()[0].pos)));
    expect(closed()).toEqual([true]);
    select(placeOf("Ab|ove"), placeOf("Mo|re"));
    expect(closed()).toEqual([false]);
  });

  // Milkdown keeps an empty line after a quote that ends the page.
  test("⌘↓ on a page that ends in a closed callout goes to the line after it", async () => {
    await open("Above\n\n> [!toggle]- Title\n> Line\n");
    await press(META("{ArrowDown}"), "!");
    expect(closed()).toEqual([true]);
    expect(manager.session!.currentMarkdown()).toBe("Above\n\n> [!toggle]- Title\n> Line\n\n!\n");
  });

  test("undoing an edit that is hidden now shows it", async () => {
    await open(CLOSED);
    await userEvent.click(chevron());
    select(placeOf("More|"));
    await press("!");
    await userEvent.click(chevron());
    expect(closed()).toEqual([true]);
    await press(META("z"));
    expect(closed()).toEqual([false]);
    expect(manager.session!.currentMarkdown()).toBe(CLOSED);
  });
});

describe("the arrow keys and a closed callout", () => {
  const PAGES = {
    "the body on the title's lines": CLOSED,
    "the body in blocks of its own": CLOSED.replace("> Line\n", ""),
    "an image first and last": "Above\n\n> [!toggle]- Title\n>\n> ![](a.png)\n>\n> Text\n>\n> ![](a.png)\n\nBelow\n",
    "a table last": "Above\n\n> [!toggle]- Title\n>\n> ***\n>\n> | a |\n> | - |\n> | b |\n\nBelow\n",
  };
  test.each(Object.entries(PAGES))("↓, ↑ and ← skip %s", async (_name, page) => {
    await open(page);
    select(placeOf("Title|"));
    await press("{ArrowDown}");
    expect(view().state.selection.$from.parent.textContent).toBe("Below");
    await press("{ArrowUp}");
    expect(view().state.selection.from).toBeGreaterThanOrEqual(placeOf("|Title"));
    expect(view().state.selection.from).toBeLessThanOrEqual(placeOf("Title|"));
    select(placeOf("|Below"));
    await press("{ArrowLeft}");
    expect(view().state.selection.from).toBe(placeOf("Title|"));
    await press(META("{ArrowRight}"));
    expect(view().state.selection.from).toBe(placeOf("Title|"));
    expect(closed()).toEqual([true]);
  });

  test.each(Object.entries(PAGES))("→ at the title's end goes in and opens it: %s", async (_name, page) => {
    await open(page);
    expect(closed()).toEqual([true]);
    select(placeOf("Title|"));
    await press("{ArrowRight}");
    expect(closed()).toEqual([false]);
    const { from } = view().state.selection;
    expect(from).toBeGreaterThan(placeOf("Title|"));
    expect(from).toBeLessThan(placeOf("Title|") + 3);
  });

  test("← at the title of the callout after a closed one goes to the closed one's title", async () => {
    await open("> [!toggle]- One\n> Line\n\n> [!toggle]- Two\n> Line\n");
    select(placeOf("|Two"));
    await press("{ArrowLeft}");
    expect(view().state.selection.from).toBe(placeOf("One|"));
    expect(closed()).toEqual([true, true]);
  });

  test("↓ from a closed callout nothing comes after stays at its title", async () => {
    await open("> [!card]+ Outer\n>\n> > [!toggle]- Inner\n> >\n> > ![](a.png)\n");
    select(placeOf("In|ner"));
    await press("{ArrowDown}");
    expect(closed()).toEqual([false, true]);
  });
});

// The page draws nothing of a closed body, so what the browser deletes on its
// way to the next thing that shows would be gone unseen: ⌃K at the title's end
// took the whole body and the line after the callout.
describe("deleting next to a closed callout", () => {
  const LINES = "Above\n\n> [!toggle]- Title here\n> Line\n>\n> More\n\nBelow\n";
  const BLOCKS = "Above\n\n> [!toggle]- Title here\n>\n> Line\n>\n> More\n\nBelow\n";
  const LIST = "Above\n\n> [!toggle]- Title here\n> - Line\n> - More\n\nBelow\n";
  const ALT = (key: string) => `{Alt>}${key}{/Alt}`;
  const CTRL = (key: string) => `{Control>}${key}{/Control}`;

  for (const [body, page] of Object.entries({ LINES, BLOCKS, LIST })) {
    test.each([
      ["⌦", "{Delete}"],
      ["⌃D", CTRL("d")],
      ["⌥⌦", ALT("{Delete}")],
      ["⌘⌦", META("{Delete}")],
      ["⌃K", CTRL("k")],
    ])(`%s at its title's end opens it and deletes nothing (${body})`, async (_name, key) => {
      await open(page);
      select(placeOf("here|"));
      await press(key);
      expect(manager.session!.currentMarkdown()).toBe(page);
      expect(closed()).toEqual([false]);
      expect(view().state.selection.from).toBe(placeOf("here|"));
    });

    // Text that is gone or hidden is what must not happen.
    test.each([
      ["Above|", CTRL("k")],
      ["Above|", "{Delete}"],
      ["Above|", ALT("{Delete}")],
      ["|Below", "{Backspace}"],
      ["|Below", ALT("{Backspace}")],
      ["|Below", META("{Backspace}")],
      ["|Below", CTRL("h")],
      ["here|", "{Enter}"],
      ["Title| here", "{Enter}"],
    ])(`at %s, %s keeps the body and shows it (${body})`, async (place, key) => {
      await open(page);
      expect(closed()).toEqual([true]);
      select(placeOf(place));
      await press(key);
      const written = manager.session!.currentMarkdown();
      for (const word of ["Above", "Title", "here", "Line", "More", "Below"]) {
        expect(written.split(word), `${word} in ${written}`).toHaveLength(2);
        expect(shows(word), word).toBe(true);
      }
      expect(closed()).not.toContain(true);
    });

    test(`in its title only the title changes (${body})`, async () => {
      for (const [place, keys, title] of [
        ["Title| here", [CTRL("k")], "Title"],
        ["|Title here", [CTRL("k"), "X"], "X"],
        ["Title| here", [ALT("{Delete}")], "Title"],
        ["here|", ["{Shift>}{Meta>}{ArrowLeft}{/Meta}{/Shift}", "X"], "X"],
        ["here|", [META("{Backspace}"), "X"], "X"],
        ["here|", [ALT("{Backspace}"), ALT("{Backspace}"), "X"], "X"],
        ["Title |here", ["{Backspace}".repeat(6), "X"], "Xhere"],
      ] as const) {
        await open(page);
        select(placeOf(place));
        await press(...keys);
        expect(manager.session!.currentMarkdown(), `${place} ${keys.join()}`).toBe(page.replace("Title here", title));
        expect(closed()).toEqual([true]);
      }
    });
  }

  test("so does a delete that comes without a key", async () => {
    await open(LINES);
    select(placeOf("here|"));
    const event = new InputEvent("beforeinput", { inputType: "deleteWordForward", bubbles: true, cancelable: true });
    view().dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(closed()).toEqual([false]);
    expect(manager.session!.currentMarkdown()).toBe(LINES);
  });

  test("⌃K on a layout without Latin letters is ⌃K too", async () => {
    await open(LINES);
    select(placeOf("here|"));
    const event = new KeyboardEvent("keydown", { key: "л", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true });
    view().dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(closed()).toEqual([false]);
  });

  test("⌦ at the end of a closed title with no body does what it does in an open one", async () => {
    const written = [];
    for (const sign of ["-", "+"]) {
      await open(`> [!toggle]${sign} Title\n\nBelow\n`);
      select(placeOf("Title|"));
      await press("{Delete}");
      written.push(manager.session!.currentMarkdown().replace("]+", "]-"));
    }
    expect(written[0]).toBe(written[1]);
    expect(written[0]).not.toBe("> [!toggle]- Title\n\nBelow\n");
  });

  test("a title emptied letter by letter leaves the hidden line alone", async () => {
    await open("> [!toggle]- ab\n> Line\n");
    select(placeOf("ab|"));
    await press("{Backspace}", "{Backspace}");
    expect(closed()).toEqual([true]);
    await press("X");
    expect(manager.session!.currentMarkdown()).toBe("> [!toggle]- X\n> Line\n");
  });

  test("⇧→ at its title's end opens it too, so what gets selected shows", async () => {
    for (const page of [LINES, BLOCKS, LIST]) {
      await open(page);
      expect(closed()).toEqual([true]);
      select(placeOf("here|"));
      await press("{Shift>}{ArrowRight}{/Shift}");
      expect(closed()).toEqual([false]);
      expect(view().state.selection.anchor).toBe(placeOf("here|"));
      expect(view().state.selection.head).toBeLessThanOrEqual(placeOf("|Line"));
    }
  });
});

const CMD_ENTER = META("{Enter}");

/** Whether the first callout's title is in the visible part of its pane. */
const titleInView = () => {
  const title = quotes()[0].querySelector(".callout-title")!.getBoundingClientRect();
  const pane = container.getBoundingClientRect();
  return title.top >= pane.top && title.bottom <= pane.bottom;
};

describe("⌘↩ opens and closes the block the caret is in", () => {
  test.each<[string, string, string, boolean[], boolean[]]>([
    ["in a closed one's title", CLOSED, "Ti|tle", [true], [false]],
    ["in an open one's title", CLOSED.replace("-", "+"), "Ti|tle", [false], [true]],
    ["in its body", CLOSED.replace("-", "+"), "Mo|re", [false], [true]],
    ["in the inner of two", "> [!card]+ A\n> B\n>\n> > [!toggle]+ C\n> > D\n", "D|", [false, false], [false, true]],
    ["in the outer of two", "> [!card]+ A\n> B\n>\n> > [!toggle]+ C\n> > D\n", "B|", [false, false], [true, false]],
    ["in one with no sign, the one around it", "> [!card]+ A\n>\n> > [!block|blue]\n> > B\n", "B|", [false, false], [true, false]],
    ["in a column of a card, the card", "> [!card]+ A\n>\n> > [!columns]\n> >\n> > > [!col]\n> > > - One\n", "On|e", [false, false, false], [true, false, false]],
    ["in a list in a toggle (a task is ticked: taskStates.ts)", "> [!toggle]+ A\n> - Buy\n", "Bu|y", [false], [true]],
    ["in a table in a card", "> [!card]+ A\n>\n> | One | Two |\n> | --- | --- |\n> | Three | Four |\n", "Th|ree", [false], [true]],
  ])("%s", async (_name, page, place, before, after) => {
    await open(page);
    const written = manager.session!.currentMarkdown();
    expect(closed()).toEqual(before);
    select(placeOf(place));
    await press(CMD_ENTER);
    expect(closed()).toEqual(after);
    // What is closed doesn't hold the caret: it is at the title's end, and has the keyboard.
    expect(view().hasFocus()).toBe(true);
    await press(CMD_ENTER);
    expect(closed()).toEqual(before);
    expect(manager.session!.currentMarkdown()).toBe(written);
    expect(manager.session!.status.state).toBe("clean");
  });

  test("in code in a card too, where the keyboard is the code's own", async () => {
    const page = "> [!card]+ A\n>\n> ```js\n> let x = 1;\n> ```\n";
    await open(page);
    await userEvent.click(container.querySelector(".cm-line")!);
    await settle();
    expect(document.activeElement!.closest(".cm-editor")).not.toBeNull();
    await press(CMD_ENTER);
    expect(closed()).toEqual([true]);
    expect(manager.session!.currentMarkdown()).toBe(page);
    expect(view().hasFocus()).toBe(true);
    await press("!");
    expect(manager.session!.currentMarkdown()).toBe(page.replace("A", "A!"));
  });

  test("of one selected as a whole", async () => {
    await open(CLOSED);
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, callouts()[0].pos)));
    await press(CMD_ENTER);
    expect(closed()).toEqual([false]);
    await press(CMD_ENTER);
    expect(closed()).toEqual([true]);
    expect(manager.session!.currentMarkdown()).toBe(CLOSED);
  });

  test("where nothing folds it changes nothing", async () => {
    for (const [page, place] of [
      [CLOSED, "Abo|ve"],
      ["> [!card] A\n> B\n", "B|"],
      ["> Quote\n", "Quo|te"],
    ]) {
      await open(page);
      const before = closed();
      select(placeOf(place));
      await press(CMD_ENTER);
      expect(closed(), place).toEqual(before);
      expect(manager.session!.currentMarkdown(), place).toBe(page);
    }
  });

  test("held down it acts once, and in a picture's caption it is the caption's", async () => {
    await open("> [!card]+ A\n>\n> ![Cap](x.png)\n");
    select(placeOf("A|"));
    const down = (target: Element, repeat: boolean) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey: true, bubbles: true, cancelable: true, repeat }));
    down(view().dom, false);
    for (let i = 0; i < 3; i++) down(view().dom, true);
    expect(closed()).toEqual([true]);
    down(view().dom, false);
    expect(closed()).toEqual([false]);
    down(container.querySelector("input.caption-input")!, false);
    expect(closed()).toEqual([false]);
  });

  test("a long one closed from its end brings its title into view", async () => {
    container.style.cssText += "height: 400px; overflow-y: auto; position: relative;";
    await open(`> [!card]+ Title\n> First\n>\n${"> Line\n>\n".repeat(40)}> Last\n\n${"After.\n\n".repeat(60)}`);
    select(placeOf("Last|"));
    view().dispatch(view().state.tr.scrollIntoView());
    expect(titleInView()).toBe(false);
    await press(CMD_ENTER);
    expect(titleInView()).toBe(true);
  });

  // As the chevrons above: every callout of every fixture, past the autosave.
  test.each(fixtures)("for every callout in %s it writes nothing and isn't an edit", async (_name, text) => {
    await open(text);
    const before = await ws.snapshot("Page.md");
    const { doc } = view().state;
    for (let n = 0; n < callouts().length; n++) {
      if (!callouts()[n].parsed.fold) continue;
      // A caret in it opens those around it.
      select(callouts()[n].titleTo);
      const was = closed()[n];
      await press(CMD_ENTER);
      expect(closed()[n]).toBe(!was);
      await press(CMD_ENTER);
      expect(closed()[n]).toBe(was);
    }
    expect(view().state.doc).toBe(doc);
    await settle(AUTOSAVE_MS + 100);
    expect(manager.session!.status.state).toBe("clean");
    expect(await manager.closeCurrent()).toBe(true);
    expect(changes()).toEqual([]);
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.snapshot("Page.md")).toEqual(before);
  });

  test("the chevron says so", async () => {
    await open(CLOSED);
    expect(chevron().title).toMatch(/^Open or close \((⌘↩|Ctrl\+Enter)\)$/);
  });
});

describe("the page closed and opened again, as for a rename", () => {
  const PAGE = "> [!toggle]- One\n> First\n>\n> > [!card]+ Two\n> > Second\n\n> [!toggle]- Three\n> Third\n\nEnd\n";
  const again = async () => {
    expect(await manager.closeCurrent()).toBe(true);
    expect(await manager.open("Page.md")).toBe(true);
  };

  test("shows what was open and what was closed as it was", async () => {
    await open(PAGE);
    select(placeOf("End|"));
    await userEvent.click(chevron(0));
    await userEvent.click(chevron(1));
    expect(closed()).toEqual([false, true, true]);
    await again();
    expect(closed()).toEqual([false, true, true]);
    expect(view().state.selection.from).toBe(placeOf("End|"));
    expect(manager.session!.status.state).toBe("clean");
    expect(changes()).toEqual([]);
  });

  test("the block the caret is in is open, for what is typed next to show", async () => {
    await open(PAGE);
    select(placeOf("Thi|rd"));
    expect(closed()).toEqual([true, false, false]);
    await again();
    expect(closed()).toEqual([true, false, false]);
    view().focus();
    await press("!");
    expect(shows("Thi!rd")).toBe(true);
  });

  test("another version of it, with other blocks, is shown as its file says; so is a page come back to", async () => {
    await open(PAGE);
    select(placeOf("End|"));
    await userEvent.click(chevron(0));
    expect(await manager.closeCurrent()).toBe(true);
    await ws.writeOutside("Page.md", `> [!card]- New\n> New body\n\n${PAGE}`);
    expect(await manager.open("Page.md")).toBe(true);
    expect(closed()).toEqual([true, true, false, true]);
    await open(PAGE);
    await userEvent.click(chevron(0));
    expect(await manager.open("Other.md")).toBe(true);
    expect(await manager.open("Page.md")).toBe(true);
    expect(closed()).toEqual([true, false, true]);
  });
});

describe("while the page is edited", () => {
  test("a closed callout stays closed, and its chevron opens the right one", async () => {
    await open("Above\n\n> [!toggle]- One\n> Line one\n\n> [!toggle]- Two\n> Line two\n");
    select(placeOf("Above|"));
    await press("!", "{Enter}", "New");
    select(placeOf("Two|"));
    await press("!");
    expect(closed()).toEqual([true, true]);
    await userEvent.click(chevron(1));
    expect(closed()).toEqual([true, false]);
    expect(shows("Line two")).toBe(true);
  });

  test("so it does when its marker is replaced (another colour); without a sign it opens", async () => {
    for (const replace of ["attribute", "node"] as const) {
      await open(CLOSED);
      const change = (source: string) => {
        const { markerPos, marker } = callouts()[0];
        const { tr } = view().state;
        view().dispatch(
          replace === "attribute" ? tr.setNodeAttribute(markerPos, "source", source) : tr.setNodeMarkup(markerPos, null, { ...marker.attrs, source }),
        );
      };
      change(withMeta("[!toggle]-", "blue"));
      expect(closed(), replace).toEqual([true]);
      change(withFold("[!toggle|blue]-", ""));
      expect(closed(), replace).toEqual([false]);
      expect(shows("More")).toBe(true);
    }
  });

  test("deleting one leaves the next one as it was", async () => {
    await open("> [!toggle]- One\n> Line one\n\n> [!toggle]+ Two\n> Line two\n");
    const [{ pos, node }] = callouts();
    view().dispatch(view().state.tr.delete(pos, pos + node.nodeSize));
    expect(closed()).toEqual([false]);
    // And one brought back is open.
    await press(META("z"));
    expect(closed()).toEqual([false, false]);
  });

  test("one that is typed or pasted is open", async () => {
    await open("");
    await press("> ", "[[!toggle]", "-", " Title");
    expect(closed()).toEqual([false]);
    const data = new DataTransfer();
    data.setData("text/plain", "> [!card]- Pasted\n> Line\n");
    await press(META("{ArrowDown}"));
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(closed()).toEqual([false, false]);
  });

  test("undo of a change of its sign shows it as it was, and so does redo", async () => {
    await open("Above\n\n> [!card]+ Title\n> Line\n");
    const { markerPos, pos } = callouts()[0];
    select(placeOf("Title|"));
    await press("{Shift}");
    view().dispatch(setFolded(view().state.tr.setNodeAttribute(markerPos, "source", "[!card]-"), pos, true));
    expect(closed()).toEqual([true]);
    await press(META("z"));
    expect(manager.session!.currentMarkdown()).toContain("[!card]+");
    expect(closed()).toEqual([false]);
    await press(META("{Shift>}z{/Shift}"));
    expect(manager.session!.currentMarkdown()).toContain("[!card]-");
    expect(closed()).toEqual([true]);
    // Undo of anything else leaves it as it is shown.
    await userEvent.click(chevron());
    select(placeOf("Above|"));
    await press("!", META("z"));
    expect(closed()).toEqual([false]);
  });

  test("a command can close one as it changes the marker (setFolded)", async () => {
    await open("> [!card] Title\n> Line\n");
    const { markerPos, marker, pos } = callouts()[0];
    select(placeOf("Li|ne"));
    const tr = view().state.tr.setNodeAttribute(markerPos, "source", withFold(marker.attrs.source as string, "-"));
    view().dispatch(setFolded(tr, pos, true));
    expect(closed()).toEqual([true]);
    expect(view().state.selection.from).toBe(placeOf("Title|"));
    // Closing one while the caret goes into another opens that one.
    await open("> [!card]- One\n> First\n\n> [!card]+ Two\n> Second\n");
    const second = callouts()[1].pos;
    view().dispatch(setFolded(view().state.tr.setSelection(TextSelection.create(view().state.doc, placeOf("Fi|rst"))), second, true));
    expect(closed()).toEqual([false, true]);
    // One without a sign can't be closed.
    await open("> [!card] Title\n> Line\n");
    view().dispatch(setFolded(view().state.tr, 0, true));
    expect(closed()).toEqual([false]);
  });
});

test("an image and a code block in a closed callout have their size once it is opened", async () => {
  // 300 × 200, drawn here.
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [300, 200];
  canvas.getContext("2d")!.fillRect(0, 0, 300, 200);
  const page = `> [!card]- Title\n>\n> ![](${canvas.toDataURL()})\n>\n> \`\`\`js\n> let x = 1;\n> let y = 2;\n> \`\`\`\n`;
  await open(page);
  await settle(200);
  await userEvent.click(chevron());
  await settle(200);
  const image = container.querySelector<HTMLImageElement>(".callout img:not(.ProseMirror-separator)")!.getBoundingClientRect();
  expect([Math.round(image.width), Math.round(image.height)]).toEqual([300, 200]);
  const code = container.querySelector(".callout .cm-content")!.getBoundingClientRect();
  expect(code.height).toBeGreaterThan(30);
  expect(manager.session!.status.state).toBe("clean");
});
