// How callouts look and take the caret (view.ts, view.css), in the real editor
// (WebKit, real keys and clicks): the chrome of every callout of every
// fixture, titles, colours, and that the marker nobody sees can't be reached,
// typed into or deleted by accident. What is saved is checked byte for byte.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { listTree, serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { calloutAttrsKey } from "./attrs";
import { forEachCallout, type Callout } from "./find";
import { foldKey } from "./fold";
import { lookKey } from "./view";

const fixtures = Object.entries({
  ...import.meta.glob("../../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob("../../../fixtures/frontmatter/*.md", { query: "?raw", import: "default", eager: true }),
})
  .map(([path, text]) => [path.replace("../../../fixtures/", ""), text as string] as const)
  .filter(([, text]) => /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:>[ \t]?)+\[!/m.test(text));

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
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const META = (key: string) => `{Meta>}${key}{/Meta}`;
const ALT = (key: string) => `{Alt>}${key}{/Alt}`;
const TOP = META("{ArrowUp}");

/** Opens a page holding `markdown`, with the focus in it. */
async function open(markdown: string) {
  if (manager.session) expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside("Page.md", markdown);
  expect(await manager.open("Page.md")).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
  view().focus();
}

/** Where `text` is on the page: `Tit|le` with the caret's place marked. */
function placeOf(marked: string): number {
  const text = marked.replace("|", "");
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + marked.indexOf("|");
  });
  expect(at, marked).toBeGreaterThan(0);
  return at;
}

const caretAt = (marked: string) => view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, placeOf(marked))));

async function press(...keys: string[]) {
  for (const key of keys) {
    await userEvent.keyboard(key);
    await settle();
  }
}

/** Opens `markdown`, puts the caret at `place` (or the page's top), presses the keys, and gives back what closing the page leaves on disk. */
async function edited(markdown: string, place: string | null, ...keys: string[]): Promise<string> {
  await open(markdown);
  if (place === null) await press(TOP);
  else caretAt(place);
  await press(...keys);
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Page.md");
}

const callouts = () => {
  const found: Callout[] = [];
  forEachCallout(view().state.doc, (callout) => found.push(callout));
  return found;
};
const quote = (n = 0) => container.querySelectorAll<HTMLElement>("blockquote.callout")[n];
const header = (n = 0) => quote(n).querySelector<HTMLElement>(":scope > .callout-header")!;
/** What a header shows for an empty title. */
const drawnTitle = (n = 0) => {
  const { content } = getComputedStyle(header(n), "::before");
  // An empty one is the room for the buttons.
  return ["none", "normal", '""'].includes(content) ? null : JSON.parse(content);
};
/** The line box of `text` in the page. */
function lineOf(text: string): DOMRect {
  const walker = document.createTreeWalker(view().dom, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const i = node.data.indexOf(text);
    if (i < 0) continue;
    const range = document.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + text.length);
    return range.getBoundingClientRect();
  }
  throw new Error(`not on the page: ${text}`);
}
/** Where the caret is. It is macOS's own (docs/look.md), and WebKit gives no
 * rectangle for it next to a marker, so its place is the editor's. (That it is
 * drawn there was seen in pictures of the headless app, a blink apart, for each
 * kind of empty title, 2026-12-22.) */
const drawnCaret = () => {
  const { left, top, bottom } = view().coordsAtPos(view().state.selection.head);
  expect(view().hasFocus()).toBe(true);
  expect(getComputedStyle(view().dom).caretColor).toBe(getComputedStyle(view().dom).color);
  return { left, top, bottom, height: bottom - top };
};

describe("the chrome", () => {
  test.each(fixtures)("of every callout in %s", async (_path, text) => {
    await open(text);
    const found = callouts();
    const quotes = Array.from(container.querySelectorAll<HTMLElement>("blockquote.callout"));
    expect(quotes).toHaveLength(found.length);
    found.forEach(({ parsed, marker }, i) => {
      const name = `callout ${i + 1} ${marker.attrs.source as string}`;
      const chrome = quotes[i].querySelectorAll<HTMLElement>(":scope > .callout-chrome");
      expect(chrome, name).toHaveLength(1);
      expect(chrome[0].previousElementSibling, name).toBe(header(i));
      expect(chrome[0].contentEditable, name).toBe("false");
      const chevron = chrome[0].querySelector(".callout-fold");
      expect(chevron?.getAttribute("aria-expanded"), name).toBe(parsed.fold ? String(parsed.fold === "+") : undefined);
      const craft = ["card", "toggle", "block", "columns", "col", "gallery"].includes(parsed.type);
      expect(chrome[0].querySelectorAll(".callout-icon svg path"), name).toHaveLength(craft ? 0 : 1);
      // Its marker is there, and takes no room.
      expect(header(i).querySelector(":scope > .verbatim-callout")!.getBoundingClientRect().width, name).toBe(0);
    });
    expect(manager.session!.status.state).toBe("clean");
    expect(ws.writes()).toEqual([]);
  });

  test("a click in it leaves the caret where it is", async () => {
    await open("Text\n\n> [!note]+ Title\n> Body\n");
    caretAt("Te|xt");
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    quote().querySelector(".callout-fold")!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    await userEvent.click(quote().querySelector(".callout-fold")!);
    expect(view().state.selection.from).toBe(placeOf("Te|xt"));
    expect(view().hasFocus()).toBe(true);
  });

  // Parts 2 and 3 hand theirs over through `PartSetup.chrome` (index.ts).
  test("the other parts' buttons go to its right end, the text's own stay left", async () => {
    await open("> [!note]+ Title\n> Body\n\n> [!card] Title\n> Body\n");
    for (const n of [0, 1]) {
      const chrome = quote(n).querySelector<HTMLElement>(".callout-chrome")!;
      const [one, two] = ["callout-menu-button", "callout-add-photo"].map((name) => {
        const button = document.createElement("button");
        button.className = name;
        button.textContent = "⋯";
        chrome.append(button);
        return button;
      });
      const box = quote(n).getBoundingClientRect();
      expect(box.right - two.getBoundingClientRect().right, String(n)).toBeLessThan(20);
      expect(two.getBoundingClientRect().left - one.getBoundingClientRect().right, String(n)).toBeLessThan(5);
      if (n === 0) expect(chrome.querySelector(".callout-icon")!.getBoundingClientRect().right).toBeLessThan(lineOf("Title").left);
    }
  });

  test("a marker that isn't a callout's still shows", async () => {
    await open("> [!note]x\n");
    expect(container.querySelector(".callout")).toBeNull();
    expect(container.querySelector(".verbatim-callout")!.getBoundingClientRect().width).toBeGreaterThan(20);
  });
});

describe("the title", () => {
  test("is a line of its own over the body, whatever ends it in the file", async () => {
    for (const end of ["\n", "  \n", "\\\n"]) {
      await open(`> [!card]+ The title${end}> The body\n`);
      const [title, body] = [lineOf("The title"), lineOf("The body")];
      expect(body.top, JSON.stringify(end)).toBeGreaterThanOrEqual(title.bottom - 1);
      expect(Math.abs(body.left - title.left)).toBeLessThan(1);
      expect(getComputedStyle(header().querySelector(".callout-title")!).fontWeight).toBe("600");
      expect(getComputedStyle(header()).fontWeight).toBe("400");
    }
  });

  test("its text starts where the body's does, and code in either line sits in its own box", async () => {
    await open("> [!card]+ The title `code` here\n> The body `more` here\n\n> [!card]+ `first`\n> `second`\n");
    expect(Math.abs(lineOf("The title").left - lineOf("The body").left)).toBeLessThan(1.5);
    const padding = parseFloat(getComputedStyle(container.querySelector(".callout code")!).paddingLeft);
    for (const code of container.querySelectorAll<HTMLElement>(".callout code")) {
      const text = document.createRange();
      text.selectNodeContents(code);
      expect(text.getBoundingClientRect().left, code.textContent!).toBeCloseTo(code.getBoundingClientRect().left + padding, 0);
    }
  });

  test("a link in it looks like the title, one in the body's line doesn't", async () => {
    await open("> [!card]+ See [one](One.md) and **[two](Two.md)**\n> Then [three](Three.md) and *[four](Four.md)*\n");
    const weights = Array.from(header().querySelectorAll("a"), (a) => getComputedStyle(a).fontWeight);
    // (A link on the page is 500.)
    expect(weights).toEqual(["600", "600", "500", "500"]);
  });

  test("an empty one shows Title in the card or toggle the caret is in, the type's name in other callouts", async () => {
    await open("> [!card]+\n> Body\n\n> [!toggle]\n> Body\n\n> [!note]\n> Body\n\n> [!My Type]+\n\n> [!tip]\n> - List\n\n> [!note] Said\n");
    expect(callouts().map((_, i) => drawnTitle(i))).toEqual(["Title", null, "Note", "My type", "Tip", null]);
    // (With a body it is no part of the page while nobody is at it: look.browser.test.tsx.)
    // Only drawn: nothing of it is text.
    expect(view().dom.textContent).not.toContain("My type");
    expect(lineOf("List").top).toBeGreaterThan(header(4).getBoundingClientRect().bottom - 1);
  });

  test("goes once something is typed, and comes back when it is deleted", async () => {
    await open("> [!card]+\n> Body\n");
    await press(TOP, "N");
    expect(drawnTitle()).toBeNull();
    await press("{Backspace}");
    expect(drawnTitle()).toBe("Title");
  });

  test("Title isn't offered on a page that is only shown", async () => {
    await ws.writeOutside("Page.md", "> [!card]+\n> Body\n\n> [!note]\n> Body\n");
    manager.setReadOnly(true);
    expect(await manager.open("Page.md")).toBe(true);
    expect([drawnTitle(0), drawnTitle(1)]).toEqual([null, "Note"]);
  });

  test("a block, columns or a photo grid has no row for an empty one", async () => {
    for (const type of ["block", "columns", "col", "gallery"]) {
      await open(`> [!${type}]\n> Body\n`);
      const box = quote().getBoundingClientRect();
      const y = parseFloat(getComputedStyle(quote()).paddingTop);
      expect(lineOf("Body").top - box.top, type).toBeLessThan(y + 12);
      expect(drawnTitle(), type).toBeNull();
      await open(`> [!${type}]\n> - Body\n`);
      expect(lineOf("Body").top - quote().getBoundingClientRect().top, type).toBeLessThan(y + 16);
    }
  });

  test("one the file gives them shows, muted", async () => {
    await open("> [!block] In the file\n> Body\n");
    expect(lineOf("In the file").height).toBeGreaterThan(10);
    expect(lineOf("Body").top).toBeGreaterThanOrEqual(lineOf("In the file").bottom - 1);
    const colour = (el: Element) => getComputedStyle(el).color;
    expect(colour(header().querySelector(".callout-title")!)).not.toBe(colour(header()));
  });

  test("a foldable block with an empty one keeps a row, for its chevron", async () => {
    await open("> [!block|blue]-\n> Body\n");
    expect(drawnTitle()).toBe("Colored block");
    expect(quote().getBoundingClientRect().height).toBeGreaterThan(30);
    const chevron = quote().querySelector(".callout-fold")!.getBoundingClientRect();
    expect(chevron.width * chevron.height).toBeGreaterThan(100);
  });
});

describe("colours", () => {
  /** What a CSS background comes to on this page. */
  const colour = (background: string) => {
    const probe = document.createElement("div");
    probe.style.background = background;
    container.append(probe);
    const { backgroundColor } = getComputedStyle(probe);
    probe.remove();
    return backgroundColor;
  };
  const background = (n: number) => getComputedStyle(quote(n)).backgroundColor;
  // (Mixed into what the look says, as much as it says, light or dark: its names. Which
  // of the two the window has when this runs isn't this test's to choose; what the dark
  // makes of a colour is look.browser.test.tsx's, "Callout blocks in the dark".)
  const card = (name: string) => colour(`color-mix(in oklab, var(--craft-color-${name}) var(--tint-card), var(--tint-under-card))`);
  const block = (name: string) => colour(`color-mix(in oklab, var(--craft-color-${name}) var(--tint-block), var(--tint-under-block))`);

  test("the six of |meta, for a card and a block, in any letter case", async () => {
    const names = ["blue", "green", "amber", "red", "purple", "gray"];
    await open([...names.map((c) => `> [!card|${c}]+ T\n`), ...names.map((c) => `> [!block|${c}]\n> B\n`), "> [!card|Blue] T\n"].join("\n"));
    names.forEach((name, i) => {
      expect(background(i), `card ${name}`).toBe(card(name));
      expect(background(i + 6), `block ${name}`).toBe(block(name));
    });
    expect(background(12)).toBe(card("blue"));
    expect(new Set([...Array(12).keys()].map(background)).size).toBe(12);
  });

  test("an unknown one looks as none; a callout inside another keeps its own", async () => {
    await open("> [!card] T\n\n> [!card|wide] T\n\n> [!card|blue] T\n>\n> > [!card] T\n> >\n> > > [!block|red]\n> > > B\n");
    expect(background(1)).toBe(background(0));
    expect(background(3)).toBe(background(0));
    expect(background(2)).toBe(card("blue"));
    expect(background(4)).toBe(block("red"));
  });

  // (It had a bar in its colour beside it, as every generated page's callout has. No
  // line is drawn beside anything now: docs/look.md, "What we don't do". Its icon, in
  // its colour, and its title say what it is, and its text stands in under them.)
  test("a toggle has no box; one of Obsidian's types has an icon in its colour, no box and no bar", async () => {
    await open("> [!toggle|blue]+ T\n\n> [!warning] T\n> Its text.\n\n> [!xyz] T\n");
    for (const n of [0, 1, 2]) expect(background(n), String(n)).toBe("rgba(0, 0, 0, 0)");
    for (const n of [0, 1, 2]) expect(getComputedStyle(quote(n), "::before").content, String(n)).toBe("none");
    // With a little of the text's in it.
    const ink = (name: string) => colour(`color-mix(in oklab, var(--craft-color-${name}) var(--tint-ink), var(--text))`);
    expect(getComputedStyle(quote(1).querySelector(".callout-icon")!).color).toBe(ink("amber"));
    expect(getComputedStyle(quote(2).querySelector(".callout-icon")!).color).toBe(ink("gray"));
    // The text starts where the title does, right of the icon.
    const left = (el: Element) => Math.round(el.getBoundingClientRect().left);
    expect(left(quote(1).querySelector("p")!) - left(quote(1))).toBe(26);
  });

  test("a plain quote stays the page's: set in, in italics, with no bar; a block inside one is upright", async () => {
    await open("> Quote\n\n> [!note] T\n\n> Outer\n>\n> > [!card]+ C\n> > In it.\n");
    const plain = container.querySelector("blockquote:not(.callout)")!;
    expect([getComputedStyle(plain).paddingLeft, getComputedStyle(plain).fontStyle, getComputedStyle(plain, "::before").content]).toEqual(["24px", "italic", "none"]);
    expect(Array.from(container.querySelectorAll(".callout")).map((el) => getComputedStyle(el).fontStyle)).toEqual(["normal", "normal"]);
  });
});

const CARD = "Above\n\n> [!card|blue]+ Title here\n> Body\n>\n> More\n\nBelow\n";
const EMPTY = "Above\n\n> [!card]+\n> Body\n";
const BLOCK = "Above\n\n> [!block|amber]\n> Body\n";
const TIGHT = "Above\n\n> [!block|amber]\n> - Body\n";

describe("the caret never stops at the marker", () => {
  test("the page's top is the first title's start", async () => {
    expect(await edited("> [!card|blue]+ Title\n> Body\n", null, "X")).toBe("> [!card|blue]+ XTitle\n> Body\n");
    expect(await edited("> [!note] **Bold**\n", null, "X")).toBe("> [!note] X**Bold**\n");
  });

  // No click, no selection set: Tab or the accessibility focus.
  test.each([
    ["> [!card|blue]+ Title\n> Body\n", "> [!card|blue]+ XTitle\n> Body\n"],
    ["> [!card]+\n> Body\n", "> [!card]+ X\n> Body\n"],
    ["> [!block|blue]\n> Body\n", "> [!block|blue]\n> XBody\n"],
  ])("a page that starts with one, focused without a click: %j", async (page, written) => {
    await ws.writeOutside("Page.md", page);
    expect(await manager.open("Page.md")).toBe(true);
    view().dom.focus();
    await settle();
    await press("X");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(written);
  });

  test("where no title row shows, it is the body's start", async () => {
    expect(await edited("> [!block|amber]\n> Body\n", null, "X")).toBe("> [!block|amber]\n> XBody\n");
    expect(await edited("> [!block|amber]\n> - Body\n", null, "X")).toBe("> [!block|amber]\n> - XBody\n");
    expect(await edited("> [!columns]\n>\n> > [!col]\n> > Left\n", null, "X")).toBe("> [!columns]\n>\n> > [!col]\n> > XLeft\n");
  });

  test("a selection put on the marker, or right before the title's space, moves to the title", async () => {
    await open(CARD);
    const [{ markerPos, titleFrom }] = callouts();
    view().dispatch(view().state.tr.setSelection(NodeSelection.create(view().state.doc, markerPos)));
    expect(view().state.selection.toJSON()).toEqual(TextSelection.create(view().state.doc, placeOf("|Title")).toJSON());
    for (const pos of [markerPos, titleFrom]) {
      view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 3)));
      view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, pos)));
      expect(view().state.selection.from, String(pos)).toBe(placeOf("|Title"));
    }
    expect(manager.session!.status.state).toBe("clean");
  });

  test("← at a title's start goes to the block before, → comes back", async () => {
    await open(CARD);
    caretAt("|Title");
    await press("{ArrowLeft}");
    expect(view().state.selection.from).toBe(placeOf("Above|"));
    await press("{ArrowRight}");
    expect(view().state.selection.from).toBe(placeOf("|Title"));
    await press(META("{ArrowLeft}"));
    expect(view().state.selection.from).toBe(placeOf("|Title"));
    await press(ALT("{ArrowLeft}"));
    expect(view().state.selection.from).toBe(placeOf("Above|"));
  });

  test("← does so from an empty title, and from a body without a title row", async () => {
    for (const page of [EMPTY, BLOCK, TIGHT]) {
      await open(page);
      if (page === EMPTY) await press(TOP, "{ArrowDown}");
      else caretAt("|Body");
      await press("{ArrowLeft}");
      expect(view().state.selection.from, page).toBe(placeOf("Above|"));
    }
  });

  test("← at the page's top stays, whether the title has text or not", async () => {
    expect(await edited("> [!card]+ Title\n", null, "{ArrowLeft}", "{ArrowLeft}", "X")).toBe("> [!card]+ XTitle\n");
    expect(await edited("> [!card]+\n> Body\n", null, "{ArrowLeft}", "{ArrowLeft}", "X")).toBe("> [!card]+ X\n> Body\n");
  });

  test("⇧← goes on into the block before", async () => {
    await open(CARD);
    caretAt("Ti|tle");
    for (let i = 0; i < 4; i++) await press("{Shift>}{ArrowLeft}{/Shift}");
    const { anchor, head } = view().state.selection;
    expect([anchor, head]).toEqual([placeOf("Ti|tle"), placeOf("Abov|e")]);
  });

  test("↑ and ↓ go through every line, with a title or without", async () => {
    await open(CARD);
    caretAt("here|");
    const stops: number[] = [];
    for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowUp}", "{ArrowUp}", "{ArrowUp}"]) {
      await press(key);
      stops.push(view().state.selection.from);
    }
    expect(stops).toEqual([placeOf("Body|"), placeOf("More|"), placeOf("Body|"), placeOf("here|"), placeOf("Above|")]);
    await open(EMPTY);
    caretAt("|Above");
    const [{ titleFrom }] = callouts();
    await press("{ArrowDown}");
    expect(view().state.selection.from).toBe(titleFrom);
    await press("{ArrowDown}");
    expect(view().state.selection.from).toBe(placeOf("|Body"));
    await press("{ArrowUp}");
    expect(view().state.selection.from).toBe(titleFrom);
    await press("{ArrowUp}");
    expect(view().state.selection.$from.parent.textContent).toBe("Above");
  });

  test("the line's edges are the title's, not the paragraph's", async () => {
    await open(CARD);
    const at = async (from: string, key: string) => {
      caretAt(from);
      await press(key);
      return view().state.selection.from;
    };
    expect(await at("Tit|le", META("{ArrowRight}"))).toBe(placeOf("here|"));
    expect(await at("Tit|le", "{Control>}e{/Control}")).toBe(placeOf("here|"));
    expect(await at("Tit|le", "{Control>}a{/Control}")).toBe(placeOf("|Title"));
    expect(await at("Bo|dy", META("{ArrowLeft}"))).toBe(placeOf("|Body"));
    expect(await at("Bo|dy", "{Control>}a{/Control}")).toBe(placeOf("|Body"));
    expect(await at("Bo|dy", "{Control>}e{/Control}")).toBe(placeOf("Body|"));
    for (const key of [META("{ArrowRight}"), META("{ArrowLeft}"), "{Control>}e{/Control}", "{End}"]) {
      expect(await edited("> [!card]+\n> Body\n", null, key, "X"), key).toBe("> [!card]+ X\n> Body\n");
    }
  });

  test("the caret is drawn in an empty title's row", async () => {
    await open(EMPTY);
    await press(TOP, "{ArrowDown}");
    const row = header().getBoundingClientRect();
    const drawn = drawnCaret();
    expect(drawn.height).toBeGreaterThan(12);
    expect(Math.abs(drawn.left - row.left)).toBeLessThan(3);
    expect(drawn.top).toBeGreaterThanOrEqual(row.top);
    expect(drawn.bottom).toBeLessThan(lineOf("Body").top + 2);
    await press("X");
    expect(drawnCaret().height).toBeGreaterThan(12);
    expect(drawnCaret().bottom).toBeLessThan(lineOf("Body").top + 2);
  });

  // Milkdown places its menus and tooltips by both sides of the caret.
  test("both sides of the caret in an empty title have a place", async () => {
    await open(EMPTY);
    const { titleFrom } = callouts()[0];
    const row = header().getBoundingClientRect();
    for (const side of [-1, 1]) {
      const at = view().coordsAtPos(titleFrom, side);
      expect(Math.abs(at.left - row.left), String(side)).toBeLessThan(3);
      expect(at.top, String(side)).toBeGreaterThanOrEqual(row.top);
      expect(at.bottom, String(side)).toBeLessThan(lineOf("Body").top + 2);
    }
  });

  test("so it is in one with nothing under it: closed, or the whole callout", async () => {
    for (const page of ["Above\n\n> [!card]-\n> Body\n", "Above\n\n> [!card]- \n", "Above\n\n> [!block]-\n> Body\n"]) {
      await open(page);
      await press(TOP, "{ArrowDown}");
      const row = header().getBoundingClientRect();
      const drawn = drawnCaret();
      expect(drawn.height, page).toBeGreaterThan(12);
      expect(Math.abs(drawn.left - row.left), page).toBeLessThan(3);
      expect(drawn.top, page).toBeGreaterThanOrEqual(row.top);
      expect(drawn.bottom, page).toBeLessThanOrEqual(row.bottom + 1);
    }
  });

  test("a click on the drawn title puts the caret in it", async () => {
    await open(EMPTY);
    const row = header().getBoundingClientRect();
    const box = container.getBoundingClientRect();
    await userEvent.click(container, { position: { x: row.left + 12 - box.left, y: row.top + 14 - box.top } });
    await settle();
    await press("New");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe("Above\n\n> [!card]+ New\n> Body\n");
  });
});

describe("typing in a title", () => {
  test("an empty one gets its space, once", async () => {
    expect(await edited("> [!card]+\n> Body\n", null, "New one")).toBe("> [!card]+ New one\n> Body\n");
    expect(await edited("> [!card]+\n> Body\n", null, " ", "New")).toBe("> [!card]+ New\n> Body\n");
    expect(await edited("> [!toggle]-\n", null, "New")).toBe("> [!toggle]- New\n");
    expect(await edited("> [!note]\n> - Body\n", null, "New")).toBe("> [!note] New\n> - Body\n");
  });

  test("what is typed keeps its formatting, the space before it has none", async () => {
    expect(await edited("> [!card]+\n> Body\n", null, META("b"), "New")).toBe("> [!card]+ **New**\n> Body\n");
  });

  test("a + or - at the start of an empty title is text", async () => {
    expect(await edited("> [!card]\n> Body\n", null, "-5 degrees")).toBe("> [!card] -5 degrees\n> Body\n");
  });

  test("a + or - typed right after typing the marker is its sign", async () => {
    await open("");
    await press("> ", "[[!note]", "-");
    expect(quote().dataset.calloutFold).toBe("-");
    await press(" Title");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe("> [!note]- Title\n");
  });

  // As an input method does (PM's own composition tests work this way): the
  // events, and the text put into the page between them.
  test.each([
    ["> [!card]+\n", "> [!card]+ かな\n"],
    ["> [!card]+\n> Body\n", "> [!card]+ かな\n> Body\n"],
    ["> [!card]+ x\n> Body\n", "> [!card]+ かなx\n> Body\n"],
  ])("text composed at a title's start: %j", async (page, written) => {
    await open(page);
    await press(TOP);
    const { dom } = view();
    dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    let node: Text | null = null;
    for (const data of ["か", "かな"]) {
      dom.dispatchEvent(new CompositionEvent("compositionupdate", { data, bubbles: true }));
      const before = new InputEvent("beforeinput", { data, inputType: "insertCompositionText", bubbles: true, cancelable: true });
      dom.dispatchEvent(before);
      if (!node) {
        node = document.createTextNode(data);
        const caret = getSelection()!.getRangeAt(0);
        caret.insertNode(node);
      } else node.data = data;
      getSelection()!.collapse(node, data.length);
      await settle();
      expect(node.isConnected, "the text being composed stays in the page").toBe(true);
    }
    dom.dispatchEvent(new CompositionEvent("compositionend", { data: "かな", bubbles: true }));
    await settle(100);
    expect(manager.session!.currentMarkdown()).toBe(written);
    expect(callouts()).toHaveLength(1);
  });

  test("a paste gets the space too", async () => {
    await open("> [!card]+\n> Body\n");
    await press(TOP);
    const data = new DataTransfer();
    data.setData("text/plain", "Pasted");
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(callouts()).toHaveLength(1);
    expect(manager.session!.currentMarkdown()).toBe("> [!card]+ Pasted\n> Body\n");
  });

  test("undo takes it all back, and leaves a file's `[!note]x` as it was", async () => {
    await open("> [!card]+\n> Body\n");
    await press(TOP, "New", META("z"));
    expect(manager.session!.currentMarkdown()).toBe("> [!card]+\n> Body\n");
    await open("> [!note]x\n> Body\n");
    caretAt("x|");
    await press("{Backspace}");
    expect(callouts()).toHaveLength(1);
    await press(META("z"));
    expect(manager.session!.currentMarkdown()).toBe("> [!note]x\n> Body\n");
    caretAt("|x");
    await press("y");
    expect(manager.session!.currentMarkdown()).toBe("> [!note]yx\n> Body\n");
  });
});

describe("deleting never takes the marker along unseen", () => {
  test.each([
    ["⌘⌫ in the title", "Title |here", META("{Backspace}"), "Xhere\n> Body"],
    ["⌘⌫ at its end", "Title here|", META("{Backspace}"), "X\n> Body"],
    ["⌥⌫ at its end", "Title here|", ALT("{Backspace}"), "Title X\n> Body"],
    ["⇧⌘← and a key", "Title here|", "{Shift>}{Meta>}{ArrowLeft}{/Meta}{/Shift}", "X\n> Body"],
    ["⌘⌫ in the body's first line", "Body|", META("{Backspace}"), "Title here\n> X"],
  ])("%s", async (_name, place, key, written) => {
    expect(await edited(CARD, place, key, "X")).toBe(CARD.replace("Title here\n> Body", () => written));
  });

  test.each([
    ["⌫", "{Backspace}"],
    ["⌥⌫", ALT("{Backspace}")],
    ["⌘⌫", META("{Backspace}")],
  ])("%s at the title's start turns the card into ordinary text, nothing lost, and one undo brings it back", async (_name, key) => {
    const plain = "Above\n\nTitle here\n\nBody\n\nMore\n\nBelow\n";
    await open(CARD);
    caretAt("|Title here");
    await press(key);
    expect(callouts()).toHaveLength(0);
    for (const text of ["Title here", "Body", "More"]) expect(lineOf(text).height, text).toBeGreaterThan(0);
    expect(manager.session!.currentMarkdown()).toBe(plain);
    await press(META("z"));
    expect(manager.session!.currentMarkdown()).toBe(CARD);
    expect(drawnTitle()).toBeNull();
    expect(quote().dataset.calloutMetadata).toBe("blue");
    // The caret is where it was: what is typed next goes there.
    expect(await edited(CARD, "|Title here", key, "X")).toBe(plain.replace("Title", "XTitle"));
  });

  test("a triple click takes the line it is on: the title, or the body's", async () => {
    for (const [on, written] of [
      ["Title", "X\n> Body"],
      ["Body", "Title here\n> X"],
    ] as const) {
      await open(CARD);
      const line = lineOf(on);
      const box = container.getBoundingClientRect();
      await userEvent.tripleClick(container, { position: { x: line.left + 6 - box.left, y: line.top + 8 - box.top } });
      await settle();
      await press("X");
      expect(await manager.closeCurrent()).toBe(true);
      expect(await ws.read("Page.md")).toBe(CARD.replace("Title here\n> Body", () => written));
    }
  });

  test("a selection from the title into the body starts at the title's text", async () => {
    await open(CARD);
    const { markerPos } = callouts()[0];
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, markerPos, placeOf("Mo|re"))));
    await press("X");
    expect(manager.session!.currentMarkdown()).toBe("Above\n\n> [!card|blue]+ Xre\n\nBelow\n");
  });

  test("a block's emptied body stays its body; ⌫ at its start turns the block into ordinary text, and one undo brings it back", async () => {
    const block = "> [!block|amber]\n> Bo\n";
    expect(await edited(block, "Bo|", "{Backspace}", "{Backspace}", "X")).toBe("> [!block|amber]\n> X\n");
    expect(await edited(block, "Bo|", META("{Backspace}"), "X")).toBe("> [!block|amber]\n> X\n");
    expect(await edited(block, "|Bo", "{Backspace}", "X")).toBe("XBo\n");
    await open(block);
    caretAt("|Bo");
    await press("{Backspace}");
    expect(manager.session!.currentMarkdown()).toBe("Bo\n");
    await press(META("z"));
    expect(manager.session!.currentMarkdown()).toBe(block);
  });

  test("⌘A and ⌘B leave the marker plain", async () => {
    await open("> [!note] Title\n>\n> Body\n");
    await press(META("a"), META("b"));
    expect(manager.session!.currentMarkdown()).toBe("> [!note] **Title**\n>\n> **Body**\n");
    expect(callouts()).toHaveLength(1);
  });
});

test("subpage cards inside callouts still draw", async () => {
  await ws.writeOutside("Brief.md", "The brief.\n");
  await ws.writeOutside("Page.md", "> [!card]+ Title\n>\n> [Brief](Brief.md)\n>\n> > [!block|blue]\n> >\n> > [Brief](Brief.md)\n");
  manager.setListing(await listTree());
  await open(await ws.read("Page.md"));
  await expect.poll(() => container.querySelectorAll(".callout > p.subpage-card").length).toBe(2);
});

test("a page with 2,000 callouts: moving the caret builds nothing again, and a key elsewhere draws no chrome again", async () => {
  await open(Array.from({ length: 2000 }, (_, i) => `> [!${i % 2 ? "card|blue" : "toggle"}]${i % 4 ? "+" : "-"} Title ${i}\n> Body ${i}\n`).join("\n"));
  const state = () => [calloutAttrsKey, lookKey, foldKey].map((key) => key.getState(view().state) as unknown);
  const before = state();
  const chrome = container.querySelectorAll(".callout-chrome")[1000];
  caretAt("Body 1|1");
  state().forEach((value, i) => expect(value).toBe(before[i]));
  await press("x");
  expect(manager.session!.isDirty).toBe(true);
  // The chrome isn't drawn again for an edit elsewhere.
  expect(container.querySelectorAll(".callout-chrome")[1000]).toBe(chrome);
}, 60_000);
