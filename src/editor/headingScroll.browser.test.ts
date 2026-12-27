// A clicked link with a `#heading` scrolls there once the page opens, also a link
// within the page. Headings are matched as Obsidian matches them (headings.ts). No
// such heading: the page just opens. Real files, real Crepe, real mouse.

import { afterEach, beforeEach, expect, test, describe } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const FILLER = "Filler.\n\n".repeat(40);

const LONG = `[jump](#My%20Goals) [[#Deep one|wiki here]] [self](Long.md#Deep%20one) [gone here](#Nothing)

${FILLER}# Part One

## Goals

First goals.

${FILLER}# Part Two

## Goals

Second goals.

${FILLER}## My Goals

${FILLER}### Deep one

${FILLER}## Q1: Plan?

${FILLER}## **Bold** goal

${FILLER}## _Under_ score

${FILLER}## Цілі

${FILLER}> ## In a quote

${FILLER}Last line.
`;

const LINKS = `- [markdown](Long.md#My%20Goals)
- [plain space](<Long.md#My Goals>)
- [encoded Cyrillic](Long.md#%D0%A6%D1%96%D0%BB%D1%96)
- [[Long#Deep one|wikilink]]
- [[Long#q1 plan|another case, no punctuation]]
- [[Long#Part Two#Goals|under another]]
- [[Long#Goals|the first of a name]]
- [[Long#Bold goal|bold, as shown]]
- [[Long#**Bold** goal|bold, as written]]
- [[Long#Under score|underscores, as shown]]
- [[Long#_Under_ score|underscores, as written]]
- [[Long#In a quote|in a quote]]
- [no heading](Long.md#Nothing)
- [[Long#Nothing|no heading, wikilink]]
- [[Long#Goals#Part One|a part that isn't deeper]]
- [block](Long.md#^abc)
- [[Long#^abc|block, wikilink]]
- [none](Long.md)
`;

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Long.md": LONG, "Links.md": LINKS });
  container = document.createElement("div");
  // A scrolling pane, as .editor-pane is in the app.
  container.style.cssText = "width: 900px; height: 500px; overflow-y: auto; position: relative;";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  manager.setListing(await listTree());
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const openPath = () => manager.getSnapshot().path;

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

function linkTo(text: string): HTMLElement {
  const found = Array.from(editor().querySelectorAll<HTMLElement>("a, .wikilink")).find((el) => el.textContent === text);
  if (!found) throw new Error(`no link ${text}`);
  return found;
}

/** Where the heading is in the pane's visible part, in pixels from its top. */
function fromTop(heading: Element): number {
  return heading.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

function heading(selector: string, text: string, nth = 0): Element {
  const found = Array.from(editor().querySelectorAll(selector)).filter((el) => el.textContent === text);
  if (!found[nth]) throw new Error(`no ${selector} ${text} (${nth})`);
  return found[nth];
}

/** The heading is at the top of the pane, and the pane did scroll to get it there. */
function expectAtTop(el: Element) {
  expect(container.scrollTop).toBeGreaterThan(100);
  expect(Math.abs(fromTop(el))).toBeLessThan(30);
}

describe("a link to a heading on another page", () => {
  test.each<[string, string, string, number?]>([
    ["markdown", "h2", "My Goals"],
    ["plain space", "h2", "My Goals"],
    ["encoded Cyrillic", "h2", "Цілі"],
    ["wikilink", "h3", "Deep one"],
    ["another case, no punctuation", "h2", "Q1: Plan?"],
    ["under another", "h2", "Goals", 1],
    ["the first of a name", "h2", "Goals", 0],
    ["bold, as shown", "h2", "Bold goal"],
    ["bold, as written", "h2", "Bold goal"],
    ["underscores, as shown", "h2", "Under score"],
    ["underscores, as written", "h2", "Under score"],
    ["in a quote", "h2", "In a quote"],
  ])("%s scrolls to it", async (text, selector, title, nth = 0) => {
    await openPage("Links.md");
    await userEvent.click(linkTo(text));
    await expect.poll(openPath).toBe("Long.md");
    await expect.poll(() => manager.session?.status.state).toBe("clean");
    await expect.poll(() => Math.abs(fromTop(heading(selector, title, nth))) < 30).toBe(true);
    expectAtTop(heading(selector, title, nth));
    expect(manager.getSnapshot().note).toBeNull();
    expect(ws.writes()).toEqual([]);
    // In the history as any page opened.
    expect(manager.getSnapshot().canGoBack).toBe(true);
  });

  test.each(["no heading", "no heading, wikilink", "a part that isn't deeper", "block", "block, wikilink", "none"])(
    "%s: the page just opens, at its top",
    async (text) => {
      await openPage("Links.md");
      await userEvent.click(linkTo(text));
      await expect.poll(openPath).toBe("Long.md");
      await expect.poll(() => manager.session?.status.state).toBe("clean");
      await new Promise((r) => setTimeout(r, 100));
      expect(container.scrollTop).toBe(0);
      expect(manager.getSnapshot().note).toBeNull();
    },
  );

  test("on a read-only page too", async () => {
    manager.setReadOnly(true);
    await openPage("Links.md");
    await userEvent.click(linkTo("markdown"));
    await expect.poll(openPath).toBe("Long.md");
    await expect.poll(() => Math.abs(fromTop(heading("h2", "My Goals"))) < 30).toBe(true);
    expectAtTop(heading("h2", "My Goals"));
  });
});

describe("a link within the page", () => {
  test.each<[string, string, string]>([
    ["jump", "h2", "My Goals"],
    ["wiki here", "h3", "Deep one"],
    ["self", "h3", "Deep one"],
  ])("%s scrolls there and stays on the page", async (text, selector, title) => {
    await openPage("Long.md");
    expect(container.scrollTop).toBe(0);
    await userEvent.click(linkTo(text));
    await expect.poll(() => Math.abs(fromTop(heading(selector, title))) < 30).toBe(true);
    expectAtTop(heading(selector, title));
    expect(openPath()).toBe("Long.md");
    expect(manager.getSnapshot().canGoBack).toBe(false);
    expect(manager.session!.isDirty).toBe(false);
    expect(ws.writes()).toEqual([]);
  });

  test("to no heading: nothing happens", async () => {
    await openPage("Long.md");
    await userEvent.click(linkTo("gone here"));
    await new Promise((r) => setTimeout(r, 100));
    expect(container.scrollTop).toBe(0);
    expect(manager.getSnapshot().note).toBeNull();
    expect(openPath()).toBe("Long.md");
  });
});

describe("a link to a heading in a closed block", () => {
  const PAGE = `[inner](#Inner) [outer](#Outer) [title](#%5B!note%5D-%20Over%20a%20line)

${FILLER}> [!toggle]- Closed
> ## Outer
>
> > [!card]- Closed too
> > Text.
> >
> > ## Inner
>
> > [!toggle]- Another
> > Body.

${FILLER}> [!note]- Over a line
> ---
> Its body.

${FILLER}`;
  const closed = () => Array.from(editor().querySelectorAll("blockquote.callout"), (quote) => quote.classList.contains("is-collapsed"));

  test.each<[string, string, boolean[]]>([
    ["inner", "Inner", [false, false, true, true]],
    ["outer", "Outer", [false, true, true, true]],
  ])("opens the blocks it is in, and no other, and goes there: %s", async (link, title, after) => {
    await ws.writeOutside("Closed.md", PAGE);
    await openPage("Closed.md");
    expect(closed()).toEqual([true, true, true, true]);
    await userEvent.click(linkTo(link));
    await expect.poll(closed).toEqual(after);
    await expect.poll(() => Math.abs(fromTop(heading("h2", title))) < 30).toBe(true);
    expectAtTop(heading("h2", title));
    expect(manager.session!.isDirty).toBe(false);
    expect(ws.writes()).toEqual([]);
  });

  test("from another page too", async () => {
    await ws.writeOutside("Closed.md", PAGE);
    await ws.writeOutside("From.md", "[there](Closed.md#Inner)\n");
    manager.setListing(await listTree());
    await openPage("From.md");
    await userEvent.click(linkTo("there"));
    await expect.poll(openPath).toBe("Closed.md");
    await expect.poll(() => closed()).toEqual([false, false, true, true]);
    await expect.poll(() => Math.abs(fromTop(heading("h2", "Inner"))) < 30).toBe(true);
    expect(ws.writes()).toEqual([]);
  });

  test("a heading that is a block's title shows already: the block stays closed", async () => {
    await ws.writeOutside("Closed.md", PAGE);
    await openPage("Closed.md");
    await userEvent.click(linkTo("title"));
    await expect.poll(() => container.scrollTop).toBeGreaterThan(100);
    expect(closed()).toEqual([true, true, true, true]);
  });
});

test("a page switched away from while it loads isn't scrolled", async () => {
  await openPage("Links.md");
  ws.delayReads(150);
  await userEvent.click(linkTo("markdown"));
  // Asked right after the click, so it opens right after Long.md does.
  await manager.open("Links.md");
  await expect.poll(openPath).toBe("Links.md");
  await new Promise((r) => setTimeout(r, 200));
  expect(container.scrollTop).toBe(0);
});

// Gate review, 2026-12-22 (gate1-window.md, finding 4): nothing in the app set
// the pane back to its top. It went there only when WebKit happened to lay the
// page out while it was empty, between the two pages, and that depends on how the
// read is answered: always seen over the test bridge, never when the read answers
// at once. Which of the two the real window is like isn't known. (The pane is the
// container here; App.browser.test.tsx has it around the container, as the app does.)
test.each([
  ["over the bridge", null],
  ["answered at once", { "A.md": "A", "B.md": "B" }],
] as const)("a page opened from a page scrolled far down starts at its top (the read %s)", async (_, atOnce) => {
  const long = (name: string) => Array.from({ length: 300 }, (_, i) => `${name} line ${i + 1}.`).join("\n\n") + "\n";
  await ws.writeOutside("A.md", long("A"));
  await ws.writeOutside("B.md", long("B"));
  if (atOnce) {
    manager.dispose();
    const texts: Record<string, string> = atOnce;
    manager = new PageManager({ ...tauriPageStore, readPage: async (path) => ({ text: long(texts[path]), hash: path }) });
    manager.attach(container);
  }
  await openPage("A.md");
  container.scrollTop = 3000;
  expect(container.scrollTop).toBe(3000);
  await openPage("B.md");
  expect(editor().textContent).toContain("B line 1.");
  expect(container.scrollTop).toBe(0);
});
