// The look (docs/look.md), in the whole app: what can go wrong without anyone
// noticing. Every check reads what WebKit computed, never the stylesheet. What
// depends on colour runs in every look, light and dark, and the hues of a section
// each on a page with everything on it. (How a look is chosen, and where a hue
// comes from: ui/looks.browser.test.tsx.)

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "./styles.css";
import { emit } from "@tauri-apps/api/event";
import App, { MENU_EVENT } from "./App";
import windowCss from "./styles.css?raw";
import pageCss from "./page.css?raw";
import popupsCss from "./popups.css?raw";
import viewerCss from "./editor/imageViewer.css?raw";
import imagesCss from "./editor/images.css?raw";
import linksCss from "./editor/links.css?raw";
import listMenuCss from "./editor/listMenu.css?raw";
import pickerCss from "./editor/pagePicker.css?raw";
import selectedCss from "./editor/selectedBlocks.css?raw";
import blockMenuCss from "./editor/callouts/authoring.css?raw";
import blockLayoutCss from "./editor/callouts/layout.css?raw";
import blockPaletteCss from "./editor/callouts/palette.css?raw";
import blockCss from "./editor/callouts/view.css?raw";
import cardsCss from "./editor/subpageCards.css?raw";
import findCss from "./editor/pageFind.css?raw";
import missingLinksCss from "./editor/missingLinks.css?raw";
import backlinksCss from "./ui/Backlinks.css?raw";
import paneCss from "./ui/EditorPane.css?raw";
import iconCss from "./ui/IconDialog.css?raw";
import titleCss from "./ui/PageTitle.css?raw";
import propertiesCss from "./ui/Properties.css?raw";
import searchCss from "./ui/SearchPanel.css?raw";
import versionsCss from "./ui/versions.css?raw";
import settingsCss from "./ui/SettingsDialog.css?raw";
import contentsCss from "./ui/SidebarContents.css?raw";
import proposalsCss from "./ui/proposals/proposals.css?raw";
import { HUES } from "./lib/iconHue";
import { DEFAULT_LOOK, type Look } from "./lib/looks";
import { createTestWorkspace, type TestWorkspace } from "./test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EVERYTHING = `---
icon: "🏠"
length: 007
tags: [one, two]
---

Перший рядок сторінки з [посиланням](./Other.md) і \`кодом\`.

# Heading one

## Heading two

### Heading three

#### Heading four

##### Heading five

###### Heading six

- bullet
- another

1. first
2. second

- [x] done
- [ ] open
- [/] half
- [ ] open after half
- [-] cancelled

> A quote.

> [!card|blue]+ A card
> Its text with a [link](./Other.md).
>
> > [!toggle]- Inside it
> > More.
> >
> > - a bullet
> >
> > 1. a number
> >
> > - [x] done in it
> > - [ ] open in it
> > - [/] half in it
> > - [-] cancelled in it

[Other](./Other.md)

| № | Випічка | Склад | Ціна | Дні | Примітка |
| ---: | --- | --- | ---: | --- | --- |
| 1 | Житній на заквасці | жито, вода, сіль | $9 | щодня | до 40 штук |
| 3 | Булочка з кардамоном | молоко, масло, кардамон | $4.50 | пн–пт | містить молоко |

\`\`\`js
// a comment
const closesAt = 18;
function open(hour) { return hour < closesAt ? "yes" : null; }
\`\`\`

==Marked== and a footnote[^1].

***

[^1]: The note.
`;

const SIX = ["blue", "green", "amber", "red", "purple", "gray"];

/** In a box of its colour: marked links, links that are marked, and a table with
 * links; each of a page that is there, and of one that isn't. */
const IN_COLOUR = SIX.map((colour) =>
  [
    `> [!block|${colour}]`,
    ...["../Other.md", "./Nope.md"].map((to) => `> ==A mark with a [link](${to})== and [==a marked one==](${to}), ==a [[Other]] too==\n>\n> | [Head](${to}) | B |\n> | --- | --- |\n> | [Cell](${to}) | text |`),
  ].join("\n>\n"),
).join("\n\n");

/** Every kind of callout block, and some of Obsidian's callouts. */
const BLOCKS = `> [!card] No colour
> Its text with a [link](./Other.md), \`code\` and ==a mark==.

${SIX.map((colour) => `> [!card|${colour}]+ A ${colour} card with a [link](./Other.md)\n> Its text with a [link](./Other.md), [one gone](./Nope.md), \`code\` and ==a mark==.\n\n> [!block|${colour}]\n> A ${colour} block with a [link](./Other.md), [one gone](./Nope.md), \`code\` and ==a mark==.`).join("\n\n")}

> [!card|blue]+
> A card without a title.

> [!block|amber]+ A block's title
> Text.

> [!toggle]- Closed
> Inside.

> [!note] One of Obsidian's
> Text.

> [!warning]-
> Closed.

> [!columns]
> > [!col]
> > - in a list
> > - more
>
> > [!col]
> > Text next to it.

> [!gallery]
> ![[a photo.jpg]]
> ![[another.jpg]]
`;

/** Everything that can stand in a card, in a card of each colour: some of it has a ground
 * of its own there, and some stands on the card itself. */
const IN_CARDS = SIX.map((colour) =>
  `> [!card|${colour}]+ In a ${colour} card, a [link](./Other.md) and [one gone](./Nope.md)
> Text with a [link](./Other.md), [one gone](./Nope.md), \`code\`, ==a mark with a [link](./Other.md)== and [==a marked link==](./Other.md)[^1].
>
> - a bullet
>
> 1. a number
>
> - [x] done
> - [ ] open
> - [/] half
> - [-] cancelled
>
> > [!card]+ A plain card
> > Text with a [link](./Other.md), [one gone](./Nope.md), \`code\` and ==a mark==.
> >
> > - [ ] open
>
> > [!block|green]+ A colored block
> > Text with a [link](./Other.md).
>
> > [!card|blue]+ A blue card
> > Text with a [link](./Other.md) and \`code\`.
>
> > [!toggle]+ A toggle
> > Text with a [link](./Other.md).
>
> > [!warning]+ One of Obsidian's
> > Text with a [link](./Other.md).
>
> > A quote.
>
> ***
>
> ![A caption](./gone.png)
>
> > [!columns]
> > > [!col]
> > > Left, with a [link](./Other.md).
> >
> > > [!col]
> > > Right.
>
> > [!gallery]
> > ![[one.jpg]]
> > ![[two.jpg]]
>
> [Other](./Other.md)
>
> [Nowhere](./Nowhere.md)
>
> ![](https://www.youtube.com/watch?v=abc123)
>
> | Head | [link](./Other.md) |
> | --- | --- |
> | cell | [link](./Other.md) |
>
> \`\`\`js
> const a = 1; // a comment
> \`\`\``,
).join("\n\n");

const FILES: Record<string, string> = {
  "Everything.md": EVERYTHING,
  "Other.md": "Its first line.\n",
  "Plain.md": "Only text.\n",
  "Folder/Inside.md": "Inside.\n",
};

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

/** Every look, light and dark. */
const SEEN = [
  ["raised", "light"],
  ["raised", "dark"],
  ["plain", "light"],
  ["plain", "dark"],
  ["colour", "light"],
  ["colour", "dark"],
] as const;
/** The look the app starts in. */
let kept: Look = DEFAULT_LOOK;
async function see(look: Look, scheme: "light" | "dark") {
  kept = look;
  await commands.emulateMedia({ colorScheme: scheme });
}

async function start(files: Record<string, string>) {
  ws = await createTestWorkspace(files);
  ws.keepLook(kept);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}

beforeEach(async () => {
  await page.viewport(1280, 860);
  host = document.createElement("div");
  host.style.height = "860px";
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  kept = DEFAULT_LOOK;
  await commands.emulateMedia({ colorScheme: null, media: null, contrast: null });
});

const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
const one = (selector: string) => {
  const el = host.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing is ${selector}`);
  return el;
};
const style = (el: Element | string, pseudo?: string) => getComputedStyle(typeof el === "string" ? one(el) : el, pseudo);
const px = (value: string) => Number.parseFloat(value);

async function open(title: string) {
  await expect.poll(() => all(".row-title").map((el) => el.textContent)).toContain(title);
  // (In a narrow window the sidebar is away until it is asked for.)
  if (one(".sidebar").hidden) await userEvent.click(one(".sidebar-button"));
  await userEvent.click(all(".row-title").find((el) => el.textContent === title)!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(title);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent ?? "").not.toBe("");
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}

/** Code blocks are made when they come into sight. */
async function showCode() {
  one(".milkdown-code-block").scrollIntoView({ block: "center" });
  await expect.poll(() => all(".cm-line").length).toBeGreaterThan(2);
}

/** Every element that shows text of its own. */
function withText(root: Element): HTMLElement[] {
  const found = new Set<HTMLElement>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) found.add(walker.currentNode.parentElement!);
  return [...found];
}

describe("type", () => {
  test("one typeface everywhere, and one more for code", async () => {
    await start(FILES);
    await open("Everything");
    await showCode();
    const { fontFamily } = style(host);
    expect(fontFamily).toMatch(/^-apple-system/);
    const code = one(".ProseMirror p code");
    expect(style(code).fontFamily).toMatch(/^ui-monospace/);
    for (const el of withText(host)) {
      const inCode = el.closest("code, .cm-content, .cm-gutters") !== null;
      expect(style(el).fontFamily, `${el.tagName} “${el.textContent!.slice(0, 20)}”`).toBe(inCode ? style(code).fontFamily : fontFamily);
    }
  });

  test("no heading is larger than the title, and all follow the text's size", async () => {
    await start(FILES);
    await open("Everything");
    const sizes = () => [".page-title", ...[1, 2, 3, 4, 5, 6].map((n) => `.ProseMirror h${n}`), ".ProseMirror p"].map((s) => Math.round(px(style(s).fontSize) * 10) / 10);
    // (The approved pictures': a larger title, text of 16 px.)
    expect(sizes()).toEqual([38, 28, 21, 17, 16, 16, 16, 16]);
    expect(Math.round(px(style(".ProseMirror p").lineHeight))).toBe(25);
    document.documentElement.style.setProperty("--size-text", "32px");
    try {
      expect(sizes()).toEqual([76, 56, 42, 34, 32, 32, 32, 32]);
    } finally {
      document.documentElement.style.removeProperty("--size-text");
    }
  });
});

/** How many lines each word of `el` takes: 2 for one cut in two. */
function wordLines(el: HTMLElement): [string, number][] {
  const found: [string, number][] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    for (const word of node.data.matchAll(/[\p{L}\p{N}$.%–-]+/gu)) {
      const range = document.createRange();
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      found.push([word[0], new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size]);
    }
  }
  return found;
}

const LONG_WORD = "Непереконфіденціалізовуватимуться";

describe("tables", () => {
  for (const width of [1920, 1280, 600]) {
    test(`no word is cut and nothing sticks out of the page, ${width} px wide`, async () => {
      await page.viewport(width, 860);
      await start({ ...FILES, "Words.md": `| ${"Стовпець | ".repeat(8)}\n| ${"--- | ".repeat(8)}\n| ${`${LONG_WORD} і ще | `.repeat(8)}\n` });
      for (const title of ["Everything", "Words"]) {
        await open(title);
        await expect.poll(() => all("td").length).toBeGreaterThan(5);
        const words = all(".milkdown-table-block :is(th, td)").flatMap(wordLines);
        expect(words.length).toBeGreaterThan(20);
        expect(words.filter(([, lines]) => lines > 1)).toEqual([]);
        const pane = one(".editor-pane");
        expect(pane.scrollWidth, "the page scrolls sideways").toBe(pane.clientWidth);
      }
      // Wider than the page: it scrolls by itself, and starts where the text does.
      const wrapper = one(".table-wrapper");
      expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);
      expect(style(wrapper).overflowX).toBe("auto");
    });
  }

  // (The owner, 2026-12-23. More in editor/tableLook.browser.test.ts.)
  test("a small table is as wide as the text too, so that two in a row have one edge", async () => {
    await start({ "Small.md": "| A | B |\n| --- | --- |\n| 1 | 2 |\n" });
    await open("Small");
    expect(one("table.children").getBoundingClientRect().width).toBe(640);
  });

  // (600 px: with the text's column as wide as it is now, the table fits in 700.)
  test("the buttons for a new last row and a new last column are whole", async () => {
    await page.viewport(600, 860);
    await start(FILES);
    await open("Everything");
    const wrapper = one(".table-wrapper");
    wrapper.scrollIntoView({ block: "center" });
    wrapper.scrollLeft = 10_000;
    expect(wrapper.scrollLeft).toBeGreaterThan(20);
    const last = all("tr").at(-1)!.lastElementChild!;
    const { width, height } = last.getBoundingClientRect();
    const whole = async (role: string, x: number, y: number) => {
      await userEvent.hover(last, { position: { x, y } });
      await userEvent.hover(last, { position: { x: x - 1, y: y - 1 } });
      await expect.poll(() => one(`[data-role="${role}"]`).dataset.show).toBe("true");
      const [button, room] = [one(`[data-role="${role}"] .add-button`).getBoundingClientRect(), wrapper.getBoundingClientRect()];
      expect([button.top >= room.top, button.bottom <= room.bottom, button.left >= room.left, button.right <= room.right + 0.5], role).toEqual([true, true, true, true]);
    };
    await whole("x-line-drag-handle", width / 2, height - 2);
    await whole("y-line-drag-handle", width - 2, height / 2);
  });

  test("scrolled sideways, the handle of a row and the button for a new one stay at the table's edge", async () => {
    await page.viewport(600, 860);
    await start(FILES);
    await open("Everything");
    const wrapper = one(".table-wrapper");
    wrapper.scrollIntoView({ block: "center" });
    wrapper.scrollLeft = 20;
    expect(wrapper.scrollLeft).toBe(20);
    const edge = wrapper.getBoundingClientRect().left;
    const cell = all("tr")[1]!.children[4]!.getBoundingClientRect();
    const hover = async (y: number) => {
      await userEvent.hover(all("tr")[1]!.children[4]!, { position: { x: cell.width / 2, y: y - 1 } });
      await userEvent.hover(all("tr")[1]!.children[4]!, { position: { x: cell.width / 2, y } });
    };
    await hover(cell.height / 2);
    const handle = one('[data-role="row-drag-handle"]');
    await expect.poll(() => handle.dataset.show).toBe("true");
    await expect.poll(() => Math.round(handle.getBoundingClientRect().left - edge)).toBe(-8);
    await hover(cell.height - 2);
    const add = one('[data-role="x-line-drag-handle"] .add-button');
    await expect.poll(() => one('[data-role="x-line-drag-handle"]').dataset.show).toBe("true");
    expect(Math.round(add.getBoundingClientRect().left - edge)).toBe(0);
  });
});

/** Where the first letter (or box) of what `el` shows starts. */
function inkLeft(el: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  return Math.min(...Array.from(range.getClientRects(), (r) => r.left));
}

describe("room", () => {
  // (A column of 640 px; in a narrow window the sheet keeps 8 px of desk around it.)
  for (const [width, column] of [[1920, 640], [1280, 640], [720, 416], [700, 616], [600, 516]] as const) {
    test(`everything on the page starts at one left edge, ${width} px wide`, async () => {
      await page.viewport(width, 860);
      await start(FILES);
      await open("Everything");
      // (The page's icon stands before its title.)
      const left = one(".page-icon").getBoundingClientRect().left;
      const paragraph = one(".ProseMirror > p");
      expect(paragraph.clientWidth).toBe(column);
      // The words have no edge as sharp as a box: a pixel is no one's mistake.
      const starts = Object.fromEntries(
        [".ProseMirror > p", ".ProseMirror h1", ".ProseMirror h2", ".ProseMirror h3", ".ProseMirror h6"].map((s) => [s, Math.abs(inkLeft(one(s)) - left) <= 1]),
      );
      for (const s of [".format-prompt", ".properties", ".ProseMirror ul", ".ProseMirror blockquote", ".ProseMirror .subpage-card", ".table-wrapper", ".milkdown-code-block"]) {
        starts[s] = Math.abs(one(s).getBoundingClientRect().left - left) <= 1;
      }
      expect(Object.entries(starts).filter(([, same]) => !same)).toEqual([]);
      // A divider is a chip in the middle of the column.
      const [chip, line] = [one(".ProseMirror hr").getBoundingClientRect(), paragraph.getBoundingClientRect()];
      expect(Math.abs(chip.left + chip.right - line.left - line.right)).toBeLessThanOrEqual(1);
    });

    test(`a block's handle is beside its text, never on it or outside the page, ${width} px wide`, async () => {
      await page.viewport(width, 860);
      await start(FILES);
      await open("Everything");
      const handle = one(".milkdown-block-handle");
      const pane = one(".editor-pane").getBoundingClientRect();
      const text = one(".page-icon").getBoundingClientRect().left;
      for (const s of [".ProseMirror > p", ".ProseMirror h2", ".ProseMirror ul p", ".milkdown-list-item-block .checked", ".ProseMirror .subpage-card"]) {
        const block = one(s);
        block.scrollIntoView({ block: "center" });
        handle.dataset.show = "false";
        await userEvent.hover(block, { position: { x: 3, y: 5 } });
        await userEvent.hover(block, { position: { x: 4, y: 6 } });
        await expect.poll(() => handle.dataset.show, { message: s }).toBe("true");
        const box = handle.getBoundingClientRect();
        expect(box.right, s).toBeLessThanOrEqual(text);
        expect(box.left, s).toBeGreaterThanOrEqual(pane.left);
      }
    });
  }

  test("of two cards in a row each has its handle: the first one's left of it, the second one's right of it, in the page's margin", async () => {
    await start({ ...FILES, "Cards.md": "[Other](./Other.md)\n\n[Plain](./Plain.md)\n\nText.\n\n[Everything](./Everything.md)\n" });
    await open("Cards");
    await expect.poll(() => all(".subpage-card").map((el) => Boolean(el.dataset.cardLine))).toEqual([true, true, true]);
    const [first, second, alone] = all(".subpage-card").map((el) => el.getBoundingClientRect());
    // (One alone has the row.)
    expect([second!.top, second!.left > first!.right, alone!.width]).toEqual([first!.top, true, 640]);
    const handle = one(".milkdown-block-handle");
    const editor = one(".ProseMirror");
    /** Where the handle stands once the pointer is there. */
    const at = async (x: number, y: number) => {
      // (Milkdown looks at the pointer every 200 ms: what it saw last is done with.)
      await new Promise((r) => setTimeout(r, 250));
      handle.dataset.show = "false";
      const box = editor.getBoundingClientRect();
      for (const by of [2, 0]) await userEvent.hover(editor, { position: { x: x - box.left - by, y: y - box.top }, force: true });
      await expect.poll(() => handle.dataset.show).toBe("true");
      return handle.getBoundingClientRect();
    };
    const left = await at(first!.left + 60, first!.top + 40);
    expect(left.right).toBeLessThanOrEqual(first!.left);
    const right = await at(second!.left + 60, second!.top + 40);
    expect([right.left >= second!.right, right.right <= one(".page").getBoundingClientRect().right]).toEqual([true, true]);
    // On the way to it, past the card's edge, it stays; and it takes that card.
    expect((await at(second!.right + 8, second!.top + 20)).left).toBe(right.left);
    await userEvent.click(handle.querySelectorAll(".operation-item")[1]!);
    await expect.poll(() => host.querySelector(".ProseMirror-selectednode")?.textContent).toBe("Plain");
    const last = await at(alone!.left + 300, alone!.top + 40);
    expect([last.right <= alone!.left, Math.abs(last.top - alone!.top) < 30]).toEqual([true, true]);
  });

  test.each([
    ["Text.", 11], ["# One", 47], ["## Two", 41], ["### Three", 31], ["#### Four", 23], ["---", 37], ["- item", 11], ["| A |\n| --- |\n| b |", 21], ["> [!card]\n> A card.", 14],
  ])("after a row of cards, %s has its room: %i px", async (block, room) => {
    await start({ ...FILES, "Cards.md": `[Other](./Other.md)\n\n[Plain](./Plain.md)\n\n${block}\n` });
    await open("Cards");
    await expect.poll(() => all(".subpage-card").length).toBe(2);
    const after = all(".subpage-card")[1]!.nextElementSibling!;
    // (A table has room around it, inside its block, for the buttons at its edges.)
    const next = after.querySelector(".table-wrapper > table") ?? after;
    expect(next.getBoundingClientRect().top - all(".subpage-card")[1]!.getBoundingClientRect().bottom).toBe(room);
  });

  test.each(["raised", "plain", "colour"] as const)("%s: with what links to it under the text, a page is no taller than without", async (look) => {
    const text = (count: number) => `${Array.from({ length: count }, (_, i) => `Line ${i + 1}.`).join("\n\n")}\n`;
    await start({ "Alone.md": text(40), "Linked.md": text(40), "Short.md": text(5), "Links.md": "[Linked](./Linked.md) and [Short](./Short.md)\n" });
    document.documentElement.dataset.look = look;
    /** From the last line of text to the end of the sheet. */
    const room = () => one(".page").getBoundingClientRect().bottom - one(".ProseMirror > p:last-of-type").getBoundingClientRect().bottom;
    await open("Alone");
    expect(host.querySelector(".backlinks")).toBeNull();
    const alone = room();
    await open("Linked");
    await expect.poll(() => host.querySelector(".backlinks")).not.toBeNull();
    expect(room()).toBeLessThanOrEqual(alone);
    expect(one(".page").getBoundingClientRect().bottom - one(".backlinks-summary").getBoundingClientRect().bottom).toBeGreaterThanOrEqual(24);
    await open("Short");
    await expect.poll(() => host.querySelector(".backlinks")).not.toBeNull();
    expect(one(".editor-pane").scrollHeight).toBe(one(".editor-pane").clientHeight);
    // A click between the text and the links still writes at the end.
    const [last, links] = [one(".ProseMirror > p:last-of-type"), one(".backlinks")].map((el) => el.getBoundingClientRect());
    expect(links!.top - last!.bottom).toBeGreaterThan(60);
    for (const type of ["move", "down", "up"] as const) await commands.mouse(type, last!.left + 40, last!.bottom + 40);
    await userEvent.keyboard("!");
    await expect.poll(() => one(".ProseMirror > p:last-of-type").textContent).toBe("Line 5.!");
    // (Saved before the next test begins, whose page of this name is the same.)
    await expect.poll(() => ws.read("Short.md"), { timeout: 4000 }).toContain("Line 5.!");
  });

  test("a box after a row of cards is as far from it as one row from the next", async () => {
    await start({ ...FILES, "Cards.md": "[Other](./Other.md)\n\n[Plain](./Plain.md)\n\n[Everything](./Everything.md)\n\n> [!block|green]\n> A box.\n" });
    await open("Cards");
    await expect.poll(() => all(".subpage-card").length).toBe(3);
    const [, second, third] = all(".subpage-card").map((el) => el.getBoundingClientRect());
    expect([third!.top - second!.bottom, one(".ProseMirror > .callout").getBoundingClientRect().top - third!.bottom]).toEqual([14, 14]);
  });

  test("where the page is narrow, whatever the window, cards stand one under another, each with its handle on the left", async () => {
    await page.viewport(910, 860);
    await start({ ...FILES, "Cards.md": "[Other](./Other.md)\n\n[Plain](./Plain.md)\n\nText.\n" });
    await open("Cards");
    const boxes = () => all(".subpage-card").map((el) => el.getBoundingClientRect());
    await expect.poll(() => boxes().length).toBe(2);
    const width = one(".ProseMirror > p:last-child").clientWidth;
    expect([width < 600, boxes()[0]!.width, boxes()[1]!.left, boxes()[1]!.top - boxes()[0]!.bottom]).toEqual([true, width, boxes()[0]!.left, 14]);
    const second = all(".subpage-card")[1]!;
    await userEvent.hover(second, { position: { x: 80, y: 40 } });
    await userEvent.hover(second, { position: { x: 82, y: 40 } });
    const handle = one(".milkdown-block-handle");
    await expect.poll(() => handle.dataset.show === "true" && Math.abs(handle.getBoundingClientRect().top - boxes()[1]!.top) < 30).toBe(true);
    expect(handle.getBoundingClientRect().right).toBeLessThanOrEqual(boxes()[1]!.left);
  });

  test("20 px from Properties, or from the title, to the first line", async () => {
    await start(FILES);
    await expect.poll(() => host.querySelector(".format-prompt")).toBeTruthy();
    await userEvent.click(button("No, don't ask again"));
    await expect.poll(() => host.querySelector(".format-prompt")).toBeNull();
    const gap = (above: string) => {
      const range = document.createRange();
      range.selectNodeContents(one(".ProseMirror > p"));
      const line = one(".ProseMirror > p");
      return line.getBoundingClientRect().top + px(style(line).paddingTop) - one(above).getBoundingClientRect().bottom;
    };
    await open("Everything");
    expect(gap(".properties")).toBe(20);
    await open("Plain");
    expect(gap(".page-header")).toBe(20);
  });
});

// --- Colours ------------------------------------------------------------------

type Colour = [number, number, number, number];

/** A computed colour's parts, 0 to 1. */
function colour(value: string): Colour {
  const n = (value.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number);
  // What is mixed in a rule is computed in the space it is mixed in.
  if (value.startsWith("oklab")) return fromOklab(n[0]!, n[1]!, n[2]!, n[3] ?? 1);
  if (value.startsWith("oklch")) return fromOklab(n[0]!, n[1]! * Math.cos((n[2]! * Math.PI) / 180), n[1]! * Math.sin((n[2]! * Math.PI) / 180), n[3] ?? 1);
  if (value.startsWith("color(srgb")) return [n[0]!, n[1]!, n[2]!, n[3] ?? 1];
  if (value.startsWith("rgb")) return [n[0]! / 255, n[1]! / 255, n[2]! / 255, n[3] ?? 1];
  throw new Error(`a colour this test can't read: ${value}`);
}

/** CSS Color 4's way from Oklab to sRGB. */
function fromOklab(l: number, a: number, b: number, alpha: number): Colour {
  const [x, y, z] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3) as [number, number, number];
  const [r, g, blue] = [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].map((v) => Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))) as [number, number, number];
  return [r, g, blue, alpha];
}

const over = (top: Colour, under: Colour): Colour => {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
};

/** What is behind what `el` shows: its own background over those around it. */
function behind(el: Element | null): Colour {
  if (!el) return [1, 1, 1, 1];
  const own = colour(getComputedStyle(el).backgroundColor);
  return own[3] === 1 ? own : over(own, behind(el.parentElement));
}

/** Everything that may be behind it: where a gradient is (the lit desk, a page's
 * head), each of its colours, one gradient over the other. */
function surfaces(el: Element | null): Colour[] {
  if (!el) return [[1, 1, 1, 1]];
  const s = getComputedStyle(el);
  const stops = (s.backgroundImage.match(/(?:radial|linear)-gradient\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g) ?? []).map((gradient) =>
    (gradient.match(/\b(?:rgba?|oklch|oklab|color)\([^()]*\)/g) ?? []).map(colour),
  );
  const own = colour(s.backgroundColor);
  let under = own[3] === 1 ? [own] : surfaces(el.parentElement).map((back) => over(own, back));
  for (const layer of stops.reverse()) under = [...(layer.some((stop) => stop[3] < 1) ? under : []), ...layer.flatMap((stop) => under.map((back) => over(stop, back)))];
  return under;
}

/** How clear `ink` is on the worst of what may be behind it. */
const clearOn = (ink: Colour, el: Element | null) => Math.min(...surfaces(el).map((back) => contrast(over(ink, back), back)));

function contrast(a: Colour, b: Colour): number {
  const light = (c: Colour) => {
    const [r, g, b] = c.slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const shown = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";

/** The texts too pale on what is behind them (4.5 to 1), with how pale. */
function paleTexts(scope: Element = document.body): string[] {
  const pale: string[] = [];
  for (const el of withText(scope)) {
    // (A block's marker is there for the caret alone, without colour or width. What
    // stands in a page's head: paleInHead.)
    if (!shown(el) || el.closest(":disabled, .hidden, .callout-header > .verbatim-callout, .page-header")) continue;
    const ratio = clearOn(colour(getComputedStyle(el).color), el);
    if (ratio < 4.5) pale.push(`${ratio.toFixed(2)} ${el.className || el.tagName} “${el.textContent!.trim().slice(0, 24)}”`);
  }
  return [...new Set(pale)];
}

/** The same for what stands in the page's head, on what is painted there: the light in
 * its corner reaches some words and not others. */
async function paleInHead(): Promise<string[]> {
  const head = one(".page-header");
  const words = withText(head).filter(shown);
  const inks = words.map((el) => colour(getComputedStyle(el).color));
  const boxes = words.map((el) => el.getBoundingClientRect());
  const area = head.getBoundingClientRect();
  // The head without its words, as a picture.
  const hidden = document.createElement("style");
  hidden.textContent = ".page-header * { visibility: hidden !important; }";
  document.head.append(hidden);
  const image = new Image();
  image.src = `data:image/png;base64,${await page.elementLocator(head).screenshot({ base64: true, save: false })}`;
  hidden.remove();
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.width, image.height];
  const pen = canvas.getContext("2d")!;
  pen.drawImage(image, 0, 0);
  const scale = image.width / area.width;
  return words.flatMap((el, i) => {
    const box = boxes[i]!;
    const { data } = pen.getImageData(Math.floor((box.left - area.left) * scale), Math.floor((box.top - area.top) * scale), Math.ceil(box.width * scale), Math.ceil(box.height * scale));
    let least = Infinity;
    // (Every seventh point: it is a smooth gradient.)
    for (let at = 0; at < data.length; at += 28) {
      const back: Colour = [data[at]! / 255, data[at + 1]! / 255, data[at + 2]! / 255, 1];
      least = Math.min(least, contrast(over(inks[i]!, back), back));
    }
    return least < 4.5 ? [`${least.toFixed(2)} ${el.className || el.tagName} in the head`] : [];
  });
}

/** How clear `ink` is on the worst point of what is painted in `el`, without its words and
 * a few pixels in from its edge (that has its light and its shade). */
async function painted(el: HTMLElement, ink: Colour, edge = 6): Promise<{ least: number; points: number }> {
  const hidden = document.createElement("style");
  hidden.textContent = ".ProseMirror .callout > * { visibility: hidden !important; } .milkdown-block-handle { display: none !important; }";
  document.head.append(hidden);
  const image = new Image();
  image.src = `data:image/png;base64,${await page.elementLocator(el).screenshot({ base64: true, save: false })}`;
  hidden.remove();
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.width, image.height];
  const pen = canvas.getContext("2d")!;
  pen.drawImage(image, 0, 0);
  const [round, inset] = [24, edge].map((n) => Math.ceil(n * (image.width / el.getBoundingClientRect().width))) as [number, number];
  const { data } = pen.getImageData(0, 0, image.width, image.height);
  let [least, points] = [Infinity, 0];
  for (let y = inset; y < image.height - inset; y += 2)
    for (let x = inset; x < image.width - inset; x += 2) {
      // (Outside its round corners is the page.)
      if ((x < round || x > image.width - round) && (y < round || y > image.height - round)) continue;
      const at = (y * image.width + x) * 4;
      const back: Colour = [data[at]! / 255, data[at + 1]! / 255, data[at + 2]! / 255, 1];
      least = Math.min(least, contrast(over(ink, back), back));
      points++;
    }
  if (points < 1000) throw new Error(`only ${points} points were seen`);
  return { least, points };
}

/** Marks that carry meaning, and where their colour is: 3 to 1. */
const MARKS: [selector: string, property: "color" | "backgroundColor" | "borderTopColor" | "fill", pseudo?: string][] = [
  [".disclosure:not(.empty) svg", "color"],
  [".section-sign", "backgroundColor"],
  [".sidebar-header .icon-button", "color"],
  [".row-menu", "color"],
  [".label.bullet", "backgroundColor", "::before"],
  [".label.unchecked", "borderTopColor", "::before"],
  [".label.checked", "borderTopColor", "::before"],
  [".task-in-progress > .list-item > .label-wrapper .label", "borderTopColor", "::before"],
  [".task-in-progress > .list-item > .label-wrapper .label", "backgroundColor", "::after"],
  [".task-cancelled > .list-item > .label-wrapper .label", "backgroundColor", "::after"],
  [".milkdown-block-handle svg", "fill"],
  [".milkdown-block-handle .operation-item", "color"],
  // (A quote has no bar to be clear or pale: it is set in, in italics.)
];

function paleMarks(marks = MARKS): string[] {
  const pale: string[] = [];
  for (const [selector, property, pseudo] of marks) {
    const found = all(selector);
    if (found.length === 0) throw new Error(`nothing is ${selector}`);
    for (const el of found) {
      // (A chip is its own background: it stands on what is around it.)
      const ratio = clearOn(colour(getComputedStyle(el, pseudo)[property]), property === "backgroundColor" && !pseudo ? el.parentElement : el);
      if (ratio < 3) pale.push(`${ratio.toFixed(2)} ${selector}${pseudo ?? ""}`);
    }
  }
  return [...new Set(pale)];
}

const rowOf = (title: string) => all(".tree-row").find((r) => r.querySelector(".row-title")?.textContent === title)!;
const button = (label: string, scope: ParentNode = host) => {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};

/** The notices a person sees now. */
const notices = () => all(".banner").filter(shown).map((el) => el.className);

describe("notices", () => {
  test("a question waits for the hint before it, and comes when that is answered", async () => {
    await start({ "What?.md": "A question.\n" });
    await expect.poll(notices).toEqual(["banner info format-prompt"]);
    // Under the title; the notebook's question waits for the page's own hint.
    await open("What?");
    await expect.poll(notices).toEqual(["banner info portable-note"]);
    expect(all(".format-prompt")).toHaveLength(1);
    expect(one(".portable-note").getBoundingClientRect().top).toBeGreaterThan(one(".page-title").getBoundingClientRect().bottom);
    await userEvent.click(button("Rename to “What”"));
    await expect.poll(notices).toEqual(["banner info format-prompt"]);
    await userEvent.click(button("No, don't ask again"));
    await expect.poll(notices).toEqual([]);
  });

  test("a conflict comes alone, and never waits", async () => {
    await start({ "What?.md": "A question.\n" });
    await open("What?");
    await userEvent.click(one(".ProseMirror p"));
    await ws.writeOutside("What?.md", "Changed.\n");
    await userEvent.keyboard("!");
    await expect.poll(notices, { timeout: 4000 }).toEqual(["banner warning"]);
    // One answer is the filled one.
    expect(all(".banner button").filter(shown).filter((b) => b.classList.contains("primary")).map((b) => b.textContent)).toEqual(["Keep mine"]);
    await userEvent.click(button("Use the other version"));
    await expect.poll(notices).toEqual(["banner info portable-note"]);
  });

  test("a notice with nothing to answer holds nothing back", async () => {
    await start({ "What?.md": "A question.\n", ".notebook-app/format.json": '{"format": "0.99"}\n' });
    await expect.poll(notices).toEqual(["banner info read-only"]);
  });
});

describe("popups", () => {
  const paragraphs = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}.`).join("\n\n") + "\n";
  const line = (n: number) => all(".ProseMirror p").find((p) => p.textContent === `Line ${n}.`)!;

  test.each([
    [1280, 800],
    [600, 500],
  ])("the block menu is whole inside the window and off the line it opens at, wherever that is (%i by %i)", async (width, height) => {
    await page.viewport(width, height);
    host.style.height = `${height}px`;
    await start({ "Long.md": paragraphs });
    await open("Long");
    const pane = one(".editor-pane");
    const places = [30, 0.3 * height, ...[-42, -34, -26, -18, -10, -2, 6].map((d) => height / 2 + d), 0.7 * height, height - 40];
    for (const [i, down] of places.entries()) {
      const above = line(20 + i);
      above.scrollIntoView({ block: "center" });
      await userEvent.click(above, { position: { x: 200, y: 12 } });
      await new Promise((r) => setTimeout(r, 60));
      await userEvent.keyboard("{End}{Enter}");
      await expect.poll(() => above.nextElementSibling?.textContent).toBe("");
      pane.scrollTop += above.getBoundingClientRect().bottom - down;
      await userEvent.keyboard("/");
      const menu = one(".milkdown-slash-menu > div");
      await expect.poll(() => one(".milkdown-slash-menu").dataset.show, { message: `${down} px down` }).toBe("true");
      await new Promise((r) => setTimeout(r, 60));
      const [box, caret] = [menu.getBoundingClientRect(), above.nextElementSibling!.getBoundingClientRect()];
      const at = `the line is at ${Math.round(caret.top)}, the menu from ${Math.round(box.top)} to ${Math.round(box.bottom)}`;
      expect(box.top, at).toBeGreaterThanOrEqual(0);
      expect(box.bottom, at).toBeLessThanOrEqual(height);
      expect(box.right, at).toBeLessThanOrEqual(width);
      expect(box.bottom <= caret.top + 6 || box.top >= caret.bottom - 6, at).toBe(true);
      await userEvent.keyboard("{Backspace}");
      await expect.poll(() => one(".milkdown-slash-menu").dataset.show).toBe("false");
    }
  });

  test("the row menu, the block menu and the languages of a code block are one kind of list", async () => {
    await start(FILES);
    await open("Everything");
    const look = (list: HTMLElement, row: HTMLElement) => {
      const [box, item] = [style(list), style(row)];
      return [box.backgroundColor, box.borderTopColor, box.borderTopLeftRadius, box.boxShadow, item.fontSize, item.fontWeight, item.fontFamily, row.offsetHeight];
    };
    await userEvent.click(rowOf("Everything").querySelector(".row-menu")!);
    await expect.poll(() => host.querySelector(".row-menu-popup")).toBeTruthy();
    const rowMenu = look(one(".row-menu-popup"), one(".row-menu-popup button"));
    expect(rowMenu.slice(4)).toEqual(["13px", "400", style(host).fontFamily, 30]);
    const danger = style(".row-menu-popup .danger").color;
    await userEvent.keyboard("{Escape}");
    await userEvent.click(one(".ProseMirror > p"), { position: { x: 540, y: 16 } });
    await userEvent.keyboard("{End}{Enter}/");
    await expect.poll(() => one(".milkdown-slash-menu").dataset.show).toBe("true");
    expect(look(one(".milkdown-slash-menu > div"), one(".milkdown-slash-menu .menu-group li"))).toEqual(rowMenu);
    await userEvent.keyboard("{Escape}");
    one('[data-callout="card"] .callout-menu-button').click();
    expect(look(one(".callout-menu"), one(".callout-menu-item"))).toEqual(rowMenu);
    expect(style(".callout-menu-danger").color).toBe(danger);
    await userEvent.keyboard("{Escape}");
    await showCode();
    await userEvent.click(one(".language-button"));
    await expect.poll(() => host.querySelector(".language-list-item")).toBeTruthy();
    expect(look(one(".list-wrapper"), one(".language-list-item"))).toEqual(rowMenu);
  });
});

describe("the file's own signs", () => {
  test("no block shows its marker, nor is it read out; a quote is set in, in italics, with no bar", async () => {
    await start({ ...FILES, "Blocks.md": BLOCKS });
    for (const title of ["Everything", "Blocks"]) {
      await open(title);
      const markers = withText(host).filter((el) => Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue!.includes("[!")));
      expect(markers.length).toBeGreaterThan(1);
      expect(markers.filter((el) => el.getBoundingClientRect().width > 0 || !el.closest('[aria-hidden="true"]')).map((el) => el.textContent)).toEqual([]);
    }
    await open("Everything");
    const quote = all("blockquote").find((el) => el.textContent === "A quote.")!;
    // No line is drawn beside a quote (docs/look.md, "What we don't do"): a bar there
    // was every generated page's quote. Its place and its slant say what it is.
    expect([colour(style(quote).backgroundColor)[3], style(quote, "::before").content, style(quote).fontStyle, px(style(quote).paddingLeft)]).toEqual([0, "none", "italic", 24]);
    // A callout block is a quote only in the file.
    expect(all("blockquote.callout").map((el) => style(el).fontStyle).filter((slant) => slant !== "normal")).toEqual([]);
  });

  test("Properties are rows of name and value, as the file has them; what rows can't show is shown as written", async () => {
    await start({ ...FILES, "Nested.md": "---\na: {b: 1}\n---\nText.\n" });
    await open("Everything");
    await userEvent.click(one(".properties summary"));
    expect(all(".properties dl > div").map((row) => Array.from(row.children, (el) => el.textContent))).toEqual([
      ["icon", "🏠Change…"],
      ["length", "007"],
      ["tags", "onetwo"],
    ]);
    // The items of a list stand apart.
    const [first, second] = all(".properties .property-item").map((el) => el.getBoundingClientRect());
    expect(second.left - first.right).toBeGreaterThanOrEqual(4);
    await open("Nested");
    expect(all(".properties dl > div").map((row) => Array.from(row.children, (el) => el.textContent))).toEqual([["a", "{b: 1}"]]);
  });
});

describe("links and pictures", () => {
  // Without a colour a link is nearly the text's grey, so the line that tells it is
  // always there (there was one blue before). In Raised every link is near the text's ink.
  test.each([
    ["Plain, in a colour, with a line under them only under the pointer", "plain", '---\nicon: "🥑"\n---\n', false],
    ["Plain, without a colour, with a line under them always", "plain", "", true],
    ["Raised, in a colour, with a line under them always", "raised", '---\nicon: "🥑"\n---\n', true],
    ["Raised, without a colour, with a line under them always", "raised", "", true],
  ] as const)("links of every kind look alike: %s", async (_, chosen, settings, lined) => {
    kept = chosen;
    await start({ "Links.md": `${settings}[a page](./Other.md) [[Other]] [mail](mailto:a@b.example) <https://b.example/>\n\n[Other](./Other.md)\n`, "Other.md": "Its line.\n" });
    await open("Links");
    await userEvent.hover(one(".page-title"));
    const links = all(".ProseMirror > p:not(.subpage-card) :is(a, .wikilink)");
    expect(links.map((el) => el.textContent)).toEqual(["a page", "Other", "mail", "https://b.example/"]);
    /** How much of a line is seen under it. */
    const line = (el: HTMLElement) => (style(el).textDecorationLine === "none" ? 0 : colour(style(el).textDecorationColor)[3]);
    const look = (el: HTMLElement) => [style(el).color, line(el)];
    expect(new Set(links.map((el) => look(el).join())).size).toBe(1);
    expect(style(links[0]!).color).not.toBe(style(".ProseMirror p").color);
    if (lined) expect(line(links[0]!)).toBeGreaterThan(0.4);
    else expect(line(links[0]!)).toBe(0);
    for (const link of links.slice(0, 2)) {
      await userEvent.hover(link);
      expect(line(link), link.textContent!).toBe(1);
    }
    // A card is a link as a whole, and its page in small: its name has the ink the
    // page's own title has, and no line.
    await expect.poll(() => host.querySelector(".subpage-card a")).toBeTruthy();
    expect(look(one(".subpage-card a"))).toEqual([style(".page-title").color, 0]);
  });

  test("a picture has air around it, round corners and a small grey caption", async () => {
    await start({ "Pic.md": "Before.\n\n![A caption](./p.png)\n\nAfter.\n" });
    await open("Pic");
    const block = one(".milkdown-image-block");
    expect([style(block).marginTop, style(block).marginBottom, style(block.querySelector("img")!).borderTopLeftRadius]).toEqual(["16px", "16px", "18px"]);
    await expect.poll(() => host.querySelector(".caption-input")).toBeTruthy();
    expect([style(".caption-input").fontSize, style(".caption-input").color]).toEqual(["12px", style(".save-status").color]);
  });
});

// So that the looks can't drift apart: what differs is values, and they are in one place.
test("no stylesheet but look.css has a colour of its own, or asks which look is on", () => {
  const sheets = {
    windowCss, pageCss, popupsCss, viewerCss, imagesCss, linksCss, missingLinksCss, listMenuCss, pickerCss, selectedCss, cardsCss, findCss,
    paneCss, titleCss, propertiesCss, iconCss, contentsCss, backlinksCss, settingsCss, searchCss, versionsCss, proposalsCss, blockMenuCss, blockLayoutCss, blockPaletteCss, blockCss,
  };
  for (const [name, css] of Object.entries(sheets)) {
    expect(css.length, name).toBeGreaterThan(50);
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules.match(/#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/gi), name).toBeNull();
    expect(rules.match(/data-look|prefers-(color-scheme|contrast)/g), name).toBeNull();
  }
});

describe("words", () => {
  test("an empty line says what can be done there", async () => {
    await start({ "New.md": "", "Plain.md": "Only text.\n" });
    await expect.poll(() => all(".row-title").length).toBe(2);
    await userEvent.click(all(".row-title")[0]!);
    await expect.poll(() => host.querySelector(".crepe-placeholder")).toBeTruthy();
    expect(style(".crepe-placeholder", "::before").content).toBe('"Write, or press / for blocks"');
  });

  test("only what asks something first has three dots", async () => {
    await start(FILES);
    await expect.poll(() => all(".row-title").length).toBeGreaterThan(2);
    await userEvent.click(rowOf("Plain").querySelector(".row-menu")!);
    await expect.poll(() => all('[role="menuitem"]').map((el) => el.textContent)).toEqual(["New subpage", "Rename…", "Icon…", "Duplicate", "Move to…", "Earlier versions…", "Move to Trash"]);
  });
});

// Thin in the page's own tone, a colour went grey in the dark, brown in a red
// section; and a card had a line of it around.
describe.each(["raised", "plain", "colour"] as const)("Callout blocks in the dark, %s", (look) => {
  test("a box of a colour is that colour in every section, deep, with no edge around it", async () => {
    await see(look, "dark");
    await start({ ...FILES, "Blocks.md": BLOCKS });
    await open("Blocks");
    await expect.poll(() => all(".ProseMirror .missing-link").length).toBe(14);
    const [r, g, b] = [0, 1, 2];
    const of = (type: string, name: string) => behind(one(`[data-callout="${type}"][data-callout-metadata="${name}"]`));
    const inSections = ["red", "green", "none"].map((hue) => {
      document.documentElement.dataset.hue = hue;
      return ["card", "block"].flatMap((type) => SIX.map((name) => String(of(type, name))));
    });
    expect(inSections[1]).toEqual(inSections[0]);
    expect(inSections[2]).toEqual(inSections[0]);
    for (const type of ["card", "block"]) {
      // (How far its strongest part stands from its weakest: grey has none.)
      const depth = (name: string) => Math.max(...of(type, name).slice(0, 3)) - Math.min(...of(type, name).slice(0, 3));
      for (const name of SIX.slice(0, 5)) expect(depth(name), `${type} ${name}`).toBeGreaterThan(type === "card" ? 0.08 : 0.11);
      // (Raised fills a card: its grey is graphite, with a trace of blue in it.)
      expect(depth("gray"), type).toBeLessThan(look === "raised" && type === "card" ? 0.06 : 0.03);
      expect(of(type, "blue")[b]).toBeGreaterThan(of(type, "blue")[r]! + 0.13);
      expect(of(type, "green")[g]).toBeGreaterThan(of(type, "green")[r]! + 0.07);
    }
    for (const card of all('[data-callout="card"]')) {
      const s = style(card);
      const edge = colour(s.borderTopColor);
      // (None, or the card's own colour: either way no line is seen. Raised lights the upper one.)
      if (edge[3] !== 0 && look !== "raised") expect(String(edge), card.dataset.calloutMetadata).toBe(String(behind(card)));
      // (No light line in its shade either: Raised alone lights a card's upper edge.)
      if (look !== "raised") expect(s.boxShadow, card.dataset.calloutMetadata).not.toMatch(/255, 255, 255/);
    }
  });
});

const LONG_NAME = "Дуже довга назва сторінки про все, що треба встигнути до кінця кварталу";

describe.each(SEEN)("Callout blocks, %s, %s", (look, scheme) => {
  async function blocks() {
    await see(look, scheme);
    await start({ ...FILES, "Blocks.md": BLOCKS });
    await open("Blocks");
  }

  test("every word and mark in one is clear, whatever its colour", async () => {
    await blocks();
    // (One in each box, and the two photos of the grid.)
    await expect.poll(() => all(".ProseMirror .missing-link").length).toBe(14);
    expect(paleTexts(one(".ProseMirror"))).toEqual([]);
    // (No bar beside an Obsidian callout: its icon and title say its kind.)
    expect(paleMarks([[".callout-fold svg", "color"], [".callout-icon svg", "color"]])).toEqual([]);
    expect(all(".callout-other").map((el) => style(el, "::before").content).filter((content) => content !== "none")).toEqual([]);
    const hints = all("[data-callout-title]").map((header) => {
      const name = `${style(header, "::before").content} in ${header.parentElement!.dataset.callout}`;
      return [name, contrast(colour(style(header, "::before").color), behind(header))] as const;
    });
    expect(hints.length).toBeGreaterThan(1);
    expect(hints.filter(([, clear]) => clear < 4.5)).toEqual([]);
  });

  test("what stands in a card of any colour is clear there too: on the card, or on its own ground", async () => {
    await see(look, scheme);
    await start({ ...FILES, "Cards.md": `${IN_CARDS}\n\n[^1]: The note.\n` });
    await open("Cards");
    await expect.poll(() => all(".ProseMirror .missing-link").length).toBe(36);
    await expect.poll(() => all(".callout .subpage-card:not(.subpage-card-missing)").every((el) => Boolean(el.dataset.cardLine))).toBe(true);
    for (const block of all(".milkdown-code-block")) {
      block.scrollIntoView({ block: "center" });
      await expect.poll(() => block.querySelector(".cm-line")).toBeTruthy();
    }
    expect([".subpage-card:not(.subpage-card-missing)", ".subpage-card-actions button", ".relievo-embed", "td"].map((of) => all(`.callout ${of}`).filter(shown).length)).toEqual([6, expect.toSatisfy((n: number) => n >= 6), 6, 12]);
    expect(paleTexts(one(".ProseMirror"))).toEqual([]);
    // What a pseudo-element says: the first lines of a subpage.
    const lines = all(".callout .subpage-card").map((card) => contrast(colour(style(card, "::after").color), behind(card)));
    expect(Math.min(...lines)).toBeGreaterThanOrEqual(4.5);
    const marks = [".callout-fold svg", ".callout-icon svg", ".label.bullet", ".label.unchecked", ".label.checked", ".task-in-progress > .list-item > .label-wrapper .label", ".task-cancelled > .list-item > .label-wrapper .label"];
    expect(marks.filter((selector) => all(`.ProseMirror ${selector}`).length < 6)).toEqual([]);
    expect(paleMarks([[".callout-fold svg", "color"], [".callout-icon svg", "color"], ...MARKS.filter(([selector]) => marks.includes(selector))])).toEqual([]);
    // (The dots of a divider: Raised alone changes what they are in a card.)
    if (look === "raised") expect(paleMarks([["[data-callout=card] > hr", "backgroundColor"]])).toEqual([]);
    // What ⌘F finds there: its yellow, and the words on it (::highlight takes both by name).
    for (const el of all(".ProseMirror > .callout > p, .ProseMirror > .callout :is(li, td, .callout) p").filter(shown)) {
      const found = document.createElement("i");
      found.style.cssText = "background: var(--mark); color: var(--on-mark, var(--text));";
      el.append(found);
      expect(clearOn(colour(style(found).color), found), `found in “${el.textContent!.slice(0, 20)}”`).toBeGreaterThanOrEqual(4.5);
      found.remove();
    }
    // The tick in a done box, on the box.
    for (const box of all(".callout .label.checked")) expect(contrast(colour(style(box, "::after").borderRightColor), colour(style(box, "::before").backgroundColor))).toBeGreaterThan(3);
    // The caret has the ink of the words it stands in.
    for (const el of all(".ProseMirror .callout :is(p, td, .cm-line, mark)").filter(shown)) {
      if (el.matches(".task-cancelled p, .subpage-card")) continue;
      expect(clearOn(colour(style(el).caretColor), el), `the caret in “${el.textContent!.slice(0, 20)}”`).toBeGreaterThan(4.5);
    }
  });

  test("what is selected as a whole in or around it has a ring that is seen where it stands; so has the line a dragged block lands on", async () => {
    await see(look, scheme);
    await start({ ...FILES, "Cards.md": `${IN_CARDS}\n\n> [!card]+ A plain card\n> Its text.\n>\n> > [!card|red] A red card in it\n> > Its text.\n` });
    await open("Cards");
    const whole = ".callout, .milkdown-code-block, .relievo-embed, hr, .milkdown-image-block";
    const dim: string[] = [];
    for (const el of all(`.ProseMirror :is(${whole})`).filter(shown)) {
      if (el.matches('[data-callout="col"]')) continue;
      const sign = el.matches(".callout, hr") ? "ProseMirror-selectednode" : "selected";
      el.classList.add(sign);
      const s = style(el);
      const clear = clearOn(colour(s.outlineColor), el.parentElement);
      if (s.outlineStyle !== "solid" || px(s.outlineWidth) !== 2 || px(s.outlineOffset) < 0 || clear < 3) dim.push(`${clear.toFixed(2)} ${el.className} in ${el.parentElement!.closest<HTMLElement>(".callout")?.dataset.calloutMetadata ?? "the page"}`);
      el.classList.remove(sign);
    }
    expect([...new Set(dim)]).toEqual([]);
    // The line lies over whatever it is let go on: it, or its edge, is seen there.
    const line = document.createElement("div");
    line.className = "crepe-drop-cursor";
    one(".milkdown").append(line);
    const [ink, edge] = [colour(style(line).backgroundColor), colour(style(line).boxShadow.replace(/ 0px.*$/, ""))];
    for (const card of all(".ProseMirror > .callout"))
      for (const back of surfaces(card)) expect(Math.max(contrast(ink, back), contrast(over(edge, back), back)), card.dataset.calloutMetadata ?? "no colour").toBeGreaterThan(3);
    line.remove();
  });

  // (What WebKit painted, not what the stylesheet says: the corner the light comes from
  // is under the first words, however large the card is.)
  test("every point of a card of any colour, as it is painted, holds its words", async () => {
    await see(look, scheme);
    await start({ ...FILES, "Sizes.md": SIX.map((name) => `> [!card|${name}]\n> Low.\n\n> [!card|${name}]+ Tall\n${"> A line.\n>\n".repeat(6)}> The last.`).join("\n\n") + "\n" });
    await open("Sizes");
    const cards = all(".ProseMirror > .callout");
    expect(cards.length).toBe(12);
    for (const card of cards) {
      card.scrollIntoView({ block: "center" });
      const ink = colour(style(card.querySelector("p, .callout-header")!).color);
      const { least } = await painted(card, ink);
      expect(least, `${card.dataset.calloutMetadata}, ${Math.round(card.clientHeight)} px tall`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("its colours are the look's: each box of a colour of its own, and told from the page", async () => {
    await blocks();
    const page = behind(one(".ProseMirror"));
    for (const type of ["card", "block"]) {
      const boxes = SIX.map((name) => behind(one(`[data-callout="${type}"][data-callout-metadata="${name}"]`)));
      expect(new Set(boxes.map(String)).size, type).toBe(6);
      for (const [i, box] of boxes.entries()) expect(contrast(box, page), `${type} ${SIX[i]}`).toBeGreaterThan(1.05);
    }
  });

  test("its buttons have a ring for the keyboard that is seen on every colour", async () => {
    await blocks();
    await userEvent.keyboard("{Tab}");
    const pale: string[] = [];
    let seen = 0;
    for (const el of all(".callout-chrome button")) {
      el.focus();
      if (document.activeElement !== el) continue;
      seen++;
      const s = style(el);
      // (Outside the button: on the block. Inside: on the button's own plate.)
      const clear = Math.min(clearOn(colour(s.outlineColor), el), clearOn(colour(s.outlineColor), el.parentElement));
      if (s.outlineStyle !== "solid" || px(s.outlineWidth) !== 2 || Number(s.opacity) !== 1 || clear < 3) pale.push(`${el.className} in ${el.closest<HTMLElement>(".callout")!.dataset.callout} ${s.outlineStyle} ${s.opacity} ${clear.toFixed(2)}`);
    }
    expect(seen).toBeGreaterThan(20);
    expect(pale).toEqual([]);
  });

  test("on paper it is light, with its words clear and without its buttons; a closed one is printed open", async () => {
    await blocks();
    await userEvent.hover(one('[data-callout="card"]'));
    await commands.emulateMedia({ colorScheme: scheme, media: "print" });
    expect(all(".callout-chrome > button").filter(shown)).toEqual([]);
    expect(paleTexts(one(".ProseMirror"))).toEqual([]);
    for (const box of all(".callout")) expect(contrast(behind(box), [0, 0, 0, 1])).toBeGreaterThan(14);
    const inside = all(".is-collapsed > :not(.callout-header, .callout-chrome), .is-collapsed .callout-hidden");
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.filter((el) => !shown(el))).toEqual([]);
  });

  test("its menu is one of the app's menus: clear, with a ring for the keyboard, and still", async () => {
    await blocks();
    await userEvent.click(one(".ProseMirror > .callout .callout-title"));
    await userEvent.keyboard("{Meta>}/{/Meta}");
    await expect.poll(() => host.querySelector(".callout-menu")).toBeTruthy();
    const menu = one(".callout-menu");
    expect(paleTexts(menu)).toEqual([]);
    const stops = Array.from(menu.querySelectorAll<HTMLElement>("button"));
    expect(stops.length).toBeGreaterThan(14);
    for (const el of stops) {
      await userEvent.keyboard("{ArrowDown}");
      el.focus();
      const s = style(el);
      expect([s.outlineStyle, px(s.outlineWidth)], el.textContent || el.title).toEqual(["solid", 2]);
      expect(contrast(colour(s.outlineColor), behind(el)), el.textContent || el.title).toBeGreaterThan(3);
      if (!host.querySelector(".callout-menu")) throw new Error("the menu closed");
    }
    expect(document.getAnimations()).toEqual([]);
    for (const el of [menu, ...menu.querySelectorAll("*"), ...all(".callout, .callout *")]) {
      const s = style(el);
      expect([s.animationName, s.filter, s.getPropertyValue("backdrop-filter") || "none", s.transitionDuration], el.className.toString()).toEqual(["none", "none", "none", "0s"]);
    }
  });
});

describe("nothing of the app stands in the page", () => {
  test("Properties are there for what a person wrote in them, not for an icon, a cover or the order of pages", async () => {
    await start({ "Icon.md": '---\nicon: "🌊"\n---\n\nText.\n', "Ordered.md": "---\norder:\n  - A\n---\n\nText.\n", "Own.md": '---\nicon: "🌊"\nstatus: draft\n---\n\nText.\n', "Bare.md": "Text.\n", "Q1 -Plan.md": '---\ntitle: "Q1:Plan"\n---\n\nText.\n', "Odd.md": "---\nicon: not an icon\n---\n\nText.\n" });
    const top = () => one(".ProseMirror p").getBoundingClientRect().top;
    await open("Bare");
    const bare = top();
    for (const [name, has] of [["Icon", false], ["Ordered", false], ["Q1:Plan", false], ["Own", true], ["Odd", true]] as const) {
      await open(name);
      expect(host.querySelector(".properties") !== null, name).toBe(has);
      // The text begins where it does on every page.
      if (!has) expect(top(), name).toBe(bare);
    }
  });

  test("a title has the whole line, and no word is left alone on its last one", async () => {
    const [short, long] = ["План тижня: 28 грудня – 3 січня", "Coastline Lodge: a website that every one of its guests can book from"];
    await start({ [`${short.replace(":", " -")}.md`]: `---\ntitle: "${short}"\n---\n\nSome words.\n`, [`${long.replace(":", " -")}.md`]: `---\ntitle: "${long}"\n---\n\nSome words.\n` });
    const lines = () => {
      const range = document.createRange();
      range.selectNodeContents(document.createTreeWalker(one(".page-title"), NodeFilter.SHOW_TEXT).nextNode()!);
      const boxes = new Map<number, number>();
      for (const { top, left, right } of range.getClientRects()) boxes.set(Math.round(top), Math.max(boxes.get(Math.round(top)) ?? 0, right - left));
      return [...boxes.values()];
    };
    await open(short);
    expect(lines()).toHaveLength(1);
    await open(long);
    const [first, last] = lines();
    expect(lines()).toHaveLength(2);
    expect(last).toBeGreaterThan(first / 2);
    // "Saved" is over it, not beside it.
    await userEvent.click(one(".ProseMirror p"));
    await userEvent.keyboard("y");
    await expect.poll(() => one(".save-status").textContent).toBe("Saved");
    expect(lines()).toEqual([first, last]);
    expect(one(".save-status").getBoundingClientRect().bottom).toBeLessThanOrEqual(one(".page-title").getBoundingClientRect().top + 2);
  });

  test.each(["🌿", "🇺🇦🌊👩‍🚀"])("so with the icon %s before it: the first line begins after it, the second under it", async (icon) => {
    await see("colour", "light");
    const title = "How to photograph the coast with a phone";
    await start({ [`${title}.md`]: `---\nicon: "${icon}"\n---\n\nx\n` });
    await open(title);
    const range = document.createRange();
    range.selectNodeContents(document.createTreeWalker(one(".page-title"), NodeFilter.SHOW_TEXT).nextNode()!);
    const [first, last] = [...range.getClientRects()].filter(({ width }) => width > 1);
    const box = one(".page-icon").getBoundingClientRect();
    expect(Math.abs(box.left - last!.left)).toBeLessThan(3);
    expect(first!.left - box.right).toBeGreaterThan(4);
    expect(first!.left - box.right).toBeLessThan(20);
    expect(last!.width).toBeGreaterThan(first!.width / 2);
  });

  test("a card's empty title says so only to who is at it", async () => {
    await start({ "Cards.md": "> [!card|green]+\n> Text.\n\nAfter.\n\n> [!card]+\n" });
    await open("Cards");
    const hint = (nth: number) => getComputedStyle(all(".callout-header")[nth]!, "::before").content;
    await userEvent.click(all(".ProseMirror > p")[0]!);
    expect(hint(0)).toBe("none");
    // One with nothing in it at all isn't an empty box.
    expect(hint(1)).toBe('"Title"');
    await userEvent.hover(all(".callout")[0]!);
    expect(hint(0)).toBe('"Title"');
    await userEvent.hover(all(".ProseMirror > p")[0]!);
    expect(hint(0)).toBe("none");
    await userEvent.click(one(".callout"), { position: { x: 200, y: 22 } });
    await commands.mouse("move", 5, 5);
    expect(hint(0)).toBe('"Title"');
    await userEvent.keyboard("Name");
    expect(one(".callout-title").textContent!.trim()).toBe("Name");
  });

  test("a column's heading is nearer to what it is over than to the section's; an empty subpage is a name, not an empty box", async () => {
    await start({ "Page.md": "## Section\n\n> [!columns]\n>\n> > [!col]\n> > ### Left\n> >\n> > ![](a.png)\n>\n> > [!col]\n> > ### Right\n> >\n> > Text.\n\n[Empty](./Page/Empty.md)\n\nText.\n\n[Full](./Page/Full.md)\n", "Page/Empty.md": "", "Page/Full.md": "Its text.\n" });
    await open("Page");
    const rect = (el: Element) => el.getBoundingClientRect();
    const [section, left, right] = ["h2", "[data-callout=col] h3", "[data-callout=col]:last-child h3"].map((s) => rect(one(s)));
    const above = left!.top - section!.bottom;
    expect(above).toBeGreaterThanOrEqual(14);
    expect(rect(one("[data-callout=col] .milkdown-image-block")).top - left!.bottom).toBeLessThan(above);
    expect(rect(one("[data-callout=col]:last-child h3 + p")).top - right!.bottom).toBeLessThan(above);
    await expect.poll(() => rect(all(".subpage-card")[0]!).height).toBeLessThan(60);
    expect(rect(all(".subpage-card")[1]!).height).toBeGreaterThan(85);
  });
});

describe("on paper", () => {
  // The owner, 2026-12-23: only the document.
  const PAGE = `---
status: draft
---

First line.

> [!toggle]- Why no flash?
> It lights two metres.
>
> > [!card|blue]- Inside
> > Deep.

> [!card|green]+
> A card without a title.

> [!card|amber]+
>
> - and one with a list

> [!note]- A note
> Its text.

> [!columns]
>
> > [!col]
> > Left.
>
> > [!col]

| Item | A word that is quite long | Price |
| --- | --- | ---: |
| ${"wide ".repeat(30)} | ${"W".repeat(60)} | $1 |

![]()

\`\`\`js
const long = "${"x".repeat(300)}";
\`\`\`

See [Other](./Other.md).
`;
  /** Every text a person can read on the paper, hints and labels too. */
  function words(): string {
    const found: string[] = [];
    const walk = (el: Element) => {
      if (el instanceof HTMLElement && (!el.checkVisibility() || el.getBoundingClientRect().width === 0)) return;
      for (const pseudo of ["::before", "::after"]) {
        const content = getComputedStyle(el, pseudo).content;
        if (/^"[^"]*[\p{L}]/u.test(content)) found.push(content.slice(1, -1));
      }
      if (el instanceof HTMLInputElement) return void found.push(el.value || el.placeholder);
      for (const child of el.childNodes) {
        if (child instanceof Text) found.push(child.data);
        else if (child instanceof Element) walk(child);
      }
    };
    walk(document.body);
    return found.join(" ").replace(/\s+/g, " ");
  }
  const paper = () => commands.emulateMedia({ colorScheme: "light", media: "print" });

  test("there is the page and nothing of the app: no Properties, hints, buttons, handles, links here", async () => {
    await start({ "Page.md": PAGE, "Other.md": "See [the page](./Page.md).\n" });
    await open("Page");
    // As a person leaves it: the caret in the text, the pointer on a table, words selected.
    await userEvent.click(all(".ProseMirror td p")[0]!);
    const { left, top } = one(".ProseMirror th").getBoundingClientRect();
    await commands.mouse("move", left + 20, top + 12);
    await commands.mouse("move", left + 24, top + 14);
    await expect.poll(() => host.querySelector(".backlinks")).toBeTruthy();
    await paper();
    const read = words();
    for (const app of ["Properties", "draft", "Title", "Write, or press", "links here", "link here", "Empty column", "Choose a picture", "paste link", "Saved", "Copy", "Untitled", "Pages", "[!", "›"]) expect(read, app).not.toContain(app);
    for (const text of ["Page", "First line.", "Why no flash?", "It lights two metres.", "Inside", "Deep.", "A card without a title.", "and one with a list", "A note", "Its text.", "Left.", "Item", "See"]) expect(read, text).toContain(text);
    expect(all("button, input, [role=button], .handle, .milkdown-block-handle, .milkdown-toolbar, .crepe-drop-cursor").filter(shown).map((el) => el.outerHTML.slice(0, 120))).toEqual([]);
    expect(document.querySelectorAll("[role=menu], [role=dialog]").length).toBe(0);
  });

  test("closed blocks are open, start where the page's text does, and one without a title has no empty line", async () => {
    await start({ "Page.md": PAGE, "Other.md": "x\n" });
    await open("Page");
    const closed = all(".is-collapsed");
    expect(closed.length).toBe(3);
    await paper();
    const first = one(".ProseMirror > p").getBoundingClientRect();
    const title = document.createRange();
    title.selectNodeContents(one('[data-callout="toggle"] .callout-title'));
    expect(Math.abs(title.getBoundingClientRect().left - first.left)).toBeLessThan(6);
    for (const [colour, words] of [["green", "A card without a title."], ["amber", "and one with a list"]]) {
      const card = one(`[data-callout-metadata="${colour}"]`);
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      while (walker.nextNode() && !walker.currentNode.nodeValue!.includes(words));
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      expect(range.getBoundingClientRect().top - card.getBoundingClientRect().top, words).toBeLessThan(26);
    }
    // Nor is there room for buttons at a first line's end.
    expect(style(one('[data-callout="card"]')).getPropertyValue("--callout-buttons").trim()).toBe("0px");
    // Printing opened nothing on the screen and wrote nothing.
    await commands.emulateMedia({ media: null });
    expect(all(".is-collapsed")).toEqual(closed);
    expect(ws.writes()).toEqual([]);
  });

  test("nothing runs off the paper or is cut there: a wide table, a long line of code", async () => {
    await page.viewport(700, 860);
    await start({ "Page.md": PAGE, "Other.md": "x\n" });
    await open("Page");
    await paper();
    const sheet = one(".page").getBoundingClientRect();
    for (const el of all(".ProseMirror table, .ProseMirror td p, .cm-line, .milkdown-code-block-placeholder")) {
      expect(el.getBoundingClientRect().right, el.className).toBeLessThanOrEqual(sheet.right + 1);
      // (A space at a line's end hangs over it.)
      expect(el.scrollWidth, el.className).toBeLessThanOrEqual(el.clientWidth + 5);
    }
  });

  test("what is selected isn't marked, and tints and bullets are printed", async () => {
    await start({ "Page.md": "> [!block|blue]\n> Text.\n\n- item\n", "Other.md": "x\n" });
    await open("Page");
    await userEvent.click(one(".ProseMirror p"));
    await userEvent.keyboard("{Meta>}a{/Meta}");
    await paper();
    expect(getComputedStyle(one(".ProseMirror p"), "::selection").backgroundColor).toMatch(/rgba\(.*, 0\)/);
    expect(style(one(".ProseMirror .callout")).getPropertyValue("print-color-adjust")).toBe("exact");
    expect(style(one(".ProseMirror .callout")).backgroundColor).not.toMatch(/rgba\(.*, 0\)/);
  });
});

describe("Callout blocks and the page", () => {
  test.each([1280, 700, 600])("stand at the page's edges, their first lines on one line, nothing sticks out, %i px wide", async (width) => {
    await page.viewport(width, 860);
    await start({ ...FILES, "Blocks.md": BLOCKS });
    await open("Blocks");
    const pane = one(".editor-pane");
    expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
    const text = one(".ProseMirror").getBoundingClientRect();
    const [left, right] = [text.left + px(style(".ProseMirror").paddingLeft), text.right - px(style(".ProseMirror").paddingRight)];
    for (const box of all(".ProseMirror > .callout:not([data-callout=gallery])").map((el) => el.getBoundingClientRect())) {
      expect(Math.abs(box.left - left)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.right - right)).toBeLessThanOrEqual(1);
    }
    const line = (words: string) => {
      const walker = document.createTreeWalker(one(".ProseMirror"), NodeFilter.SHOW_TEXT);
      while (walker.nextNode() && walker.currentNode.nodeValue !== words);
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      return range.getBoundingClientRect();
    };
    const [list, next] = [line("in a list"), line("Text next to it.")];
    // No button of a columns block lies on another, a column's × included.
    const buttons = all('.callout:is([data-callout="columns"], [data-callout="col"]) > .callout-chrome > button').map((el) => [el.title || el.getAttribute("aria-label"), el.getBoundingClientRect()] as const);
    expect(buttons.length).toBeGreaterThan(3);
    for (const [i, [name, a]] of buttons.entries()) {
      for (const [other, b] of buttons.slice(i + 1)) expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `${name} and ${other}`).toBe(true);
      expect(a.right, name!).toBeLessThanOrEqual(pane.getBoundingClientRect().right);
    }
    // Side by side where the editor has 560 px; else under each other.
    if (pane.clientWidth >= 560) expect(Math.abs(list.top - next.top)).toBeLessThan(1);
    else expect(next.top).toBeGreaterThan(list.bottom);
  });

  test("a block's handle is beside its first line, a card's too, which has room above it", async () => {
    await start({ ...FILES, "Blocks.md": BLOCKS });
    await open("Blocks");
    const handle = one(".milkdown-block-handle");
    for (const s of ['[data-callout="card"]', '[data-callout="block"]', '[data-callout="toggle"]', '[data-callout="note"]']) {
      const block = one(`.ProseMirror > ${s}`);
      block.scrollIntoView({ block: "center" });
      handle.dataset.show = "false";
      await userEvent.hover(block, { position: { x: 60, y: 18 } });
      await userEvent.hover(block, { position: { x: 61, y: 19 } });
      await expect.poll(() => handle.dataset.show, { message: s }).toBe("true");
      const middle = (el: Element) => (el.getBoundingClientRect().top + el.getBoundingClientRect().bottom) / 2;
      await expect.poll(() => Math.abs(middle(handle) - middle(block.querySelector(":scope > .callout-chrome")!)), { message: s }).toBeLessThan(3);
    }
  });

  test("of two columns blocks whose buttons meet in a narrow window, the one the pointer is in has its own", async () => {
    await page.viewport(640, 860);
    const two = "> [!columns]\n> > [!col]\n> > One.\n>\n> > [!col]\n> > Two.\n";
    await start({ ...FILES, "Two.md": `${two}\n${two}` });
    await open("Two");
    for (const col of all('.callout[data-callout="col"]')) {
      await userEvent.hover(col, { position: { x: 20, y: 10 } });
      const x = col.querySelector<HTMLElement>(".callout-delete-column")!;
      const b = x.getBoundingClientRect();
      const on = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      expect(on === x || x.contains(on), `${col.textContent}: ${on?.className}`).toBe(true);
    }
  });

  test("a first one is as far under the title as a first line is", async () => {
    await start({ ...FILES, "Blocks.md": BLOCKS });
    await expect.poll(() => host.querySelector(".format-prompt")).toBeTruthy();
    await userEvent.click(button("No, don't ask again"));
    await open("Blocks");
    expect(one(".ProseMirror > .callout").getBoundingClientRect().top - one(".page-header").getBoundingClientRect().bottom).toBe(20);
  });
});

describe.each(SEEN)("the search, %s, %s", (look, scheme) => {
  const FOUND = { ...FILES, "Folder/Second line.md": "Another first line, longer than the other one.\n", "Locked.md": "line\n" };
  const field = () => document.activeElement as HTMLInputElement;

  /** ⌘K, with pages by name and by text, one of them chosen, and a page it couldn't read. */
  async function searchPanel() {
    await see(look, scheme);
    await start(FOUND);
    await ws.setMode("Locked.md", 0o000);
    await open("Other");
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await expect.poll(() => field().closest(".search-panel")).toBeTruthy();
    await userEvent.keyboard("line");
    await expect.poll(() => all(".search-line mark").length).toBeGreaterThan(1);
    await expect.poll(() => host.querySelector(".search-problem")).toBeTruthy();
  }

  test("the panel stands on what dialogs do, in their type, and every word of it is clear", async () => {
    await searchPanel();
    const panel = one(".search-panel");
    expect(paleTexts(panel)).toEqual([]);
    await userEvent.keyboard("{ArrowDown}");
    expect(one('.search-row[aria-selected="true"] .search-line').textContent).toContain("line");
    expect(paleTexts(panel), "another row chosen").toEqual([]);
    const looks = (el: HTMLElement) => [style(el).backgroundColor, style(el).borderTopColor, style(el).boxShadow, style(el).borderRadius];
    const [search, family] = [looks(panel), style(host).fontFamily];
    for (const el of withText(panel)) expect(style(el).fontFamily).toBe(family);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(button("Trash…"));
    await expect.poll(() => host.querySelector(".dialog")).toBeTruthy();
    expect(looks(one(".dialog"))).toEqual(search);
  });

  test("its field and ⌘F's bar have the ring, and nothing of either moves or blurs", async () => {
    await searchPanel();
    const ringOf = (el: HTMLElement) => {
      const s = style(el);
      return s.outlineStyle === "none" || px(s.outlineWidth) < 2 ? 0 : contrast(colour(s.outlineColor), behind(el));
    };
    expect(ringOf(one(".search-field"))).toBeGreaterThan(3);
    expect(document.getAnimations()).toEqual([]);
    expect(style(".search-panel").transitionDuration).toBe("0s");
    await userEvent.keyboard("{Escape}{Meta>}f{/Meta}");
    await expect.poll(() => field().closest(".find-bar")).toBeTruthy();
    await userEvent.keyboard("line");
    await expect.poll(() => one(".find-count").textContent).toMatch(/of/);
    expect(paleTexts(one(".find-bar"))).toEqual([]);
    // What is found on the page, a link in it too.
    const text = one(".ProseMirror p");
    for (const name of ["relievo-find", "relievo-find-current"]) {
      const mark = style(text, `::highlight(${name})`);
      const back = over(colour(mark.backgroundColor), behind(text));
      expect(contrast(colour(mark.color), back), name).toBeGreaterThan(4.5);
      expect(contrast(back, behind(text)), `${name} against the page`).toBeGreaterThan(1.1);
    }
    for (const el of [field(), ...one(".find-bar").querySelectorAll("button")]) {
      el.focus();
      expect(ringOf(el), el.getAttribute("aria-label") ?? el.textContent!).toBeGreaterThan(3);
    }
    // On paper there is neither.
    await commands.emulateMedia({ colorScheme: scheme, media: "print" });
    expect(all(".find-bar").filter(shown)).toEqual([]);
  });
});

describe.each(SEEN)("earlier versions, %s, %s", (look, scheme) => {
  // Everything it can show: a card and a table with changed words, a paragraph that
  // went, a list with one that came, a task, a picture's caption, properties.
  const NOW = "---\ntags: [b]\n---\nSame.\n\n> [!card|blue]+ Plan\n> The price is 120 today.\n\n- [x] call Owen\n- new item\n\n| A | B |\n| - | - |\n| 1 | 3 |\n\nA [link](./Other.md) and `code`.\n";
  const THEN = "---\ntags: [a]\n---\nSame.\n\n> [!card|red]+ Plan\n> The price is 100 today.\n\nGone **away**, with a [link](https://a.example).\n\n- [ ] call Owen\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nA [link](./Other.md) and `code`.\n";

  test.each([1280, 700])("every word is clear, and all of it is in the window, %i px wide", async (width) => {
    await page.viewport(width, 860);
    await see(look, scheme);
    await start({ ...FILES, "Versions.md": NOW, ".notebook-app/history/Versions.md/2026-11-20 09.00.00 +0200 before editing.md": THEN, ".notebook-app/history/Versions.md/2026-11-19 09.00.00 +0200 before Codex changed it.md": "Older.\n" });
    await open("Versions");
    await act(async () => emit(MENU_EVENT, "page-versions"));
    await expect.poll(() => all(".version-part").length).toBeGreaterThan(4);
    const dialog = one(".versions-dialog");
    expect(all(".version-kind").map((el) => el.textContent)).toEqual(expect.arrayContaining(["Card, red, open", "Card, blue, open"]));
    expect(paleTexts(dialog)).toEqual([]);
    for (const el of dialog.querySelectorAll<HTMLElement>(".version-moment, .version-part, .dialog-actions button")) {
      const box = el.getBoundingClientRect();
      expect([box.left >= 0, box.right <= width], el.className).toEqual([true, true]);
    }
    // (What scrolls ends above the buttons.)
    expect(one(".version-difference").getBoundingClientRect().bottom).toBeLessThanOrEqual(one(".versions-actions").getBoundingClientRect().top);
    expect(document.getAnimations()).toEqual([]);
    // Said, too, when a part was brought back.
    await userEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Bring back")!);
    await expect.poll(() => one(".version-said").textContent).toContain("Brought back.");
    expect(paleTexts(dialog)).toEqual([]);
  });
});

describe("the sidebar", () => {
  test("a name runs to the row's edge, and makes room only for a ⋯ that shows", async () => {
    await start({ ...FILES, [`${LONG_NAME}.md`]: "Text.\n" });
    await expect.poll(() => all(".row-title").length).toBeGreaterThan(3);
    await userEvent.hover(one(".editor-pane"));
    const [row, title] = [rowOf(LONG_NAME), rowOf(LONG_NAME).querySelector<HTMLElement>(".row-title")!];
    const menu = row.querySelector<HTMLElement>(".row-menu")!;
    const textEnd = () => title.getBoundingClientRect().right - px(style(title).paddingRight);
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expect(style(menu).opacity).toBe("0");
    expect(row.getBoundingClientRect().right - textEnd()).toBeLessThan(10);
    await userEvent.hover(title);
    expect(style(menu).opacity).toBe("1");
    expect(textEnd()).toBeLessThanOrEqual(menu.getBoundingClientRect().left);
  });

  // The owner's wish of Phase 3: bigger, darker, always shown.
  test.each(["light", "dark"] as const)("the arrow of a row with pages inside is always there, big, and as dark as the names (%s)", async (look) => {
    await commands.emulateMedia({ colorScheme: look });
    await start(FILES);
    await expect.poll(() => host.querySelector(".disclosure:not(.empty) svg")).toBeTruthy();
    await userEvent.hover(one(".editor-pane"));
    const arrow = one(".disclosure:not(.empty) svg");
    const line = arrow.querySelector("path")!;
    expect(arrow.getBoundingClientRect().width).toBe(16);
    // Its line's ends are 11 px apart, and its round ends make it a little under 13.
    const { height } = (line as SVGPathElement).getBBox();
    expect(height).toBeCloseTo(11, 1);
    // (As thick as the names' letters: the thicker one looked heavy beside them, 2026-12-24.)
    expect(px(style(line).strokeWidth)).toBe(1.5);
    expect([style(arrow).opacity, style(arrow.parentElement!).opacity, style(line).fill]).toEqual(["1", "1", "none"]);
    expect(style(line).stroke).toBe(style(rowOf("Plain").querySelector(".row-title")!).color);
  });
});

describe("code blocks", () => {
  test("the text a block shows before its editor takes the same room", async () => {
    await start(FILES);
    await open("Everything");
    await showCode();
    const block = one(".milkdown-code-block");
    const line = all(".cm-line")[1]!;
    const range = document.createRange();
    range.selectNodeContents(line);
    const made = { height: block.offsetHeight, left: range.getBoundingClientRect().left, top: range.getBoundingClientRect().top - block.getBoundingClientRect().top };
    // Out of sight for 5 s, and the editor would go; the same text by hand is quicker.
    const before = document.createElement("div");
    before.className = "milkdown-code-block";
    before.innerHTML = '<pre class="milkdown-code-block-placeholder"><code></code></pre>';
    before.querySelector("code")!.textContent = all(".cm-line").map((l) => l.textContent).join("\n");
    one(".milkdown").append(before);
    before.style.margin = "0 72px";
    const second = before.querySelector("code")!.firstChild as Text;
    range.setStart(second, second.data.indexOf("const"));
    range.setEnd(second, second.data.indexOf("const") + 5);
    expect(before.offsetHeight).toBe(made.height);
    expect(Math.abs(range.getBoundingClientRect().left - made.left)).toBeLessThan(1);
    expect(Math.abs(range.getBoundingClientRect().top - before.getBoundingClientRect().top - made.top)).toBeLessThan(1);
    before.remove();
  });

  test("no box behind the first line while nobody types, and the parts of code have colours", async () => {
    await start(FILES);
    await open("Everything");
    await showCode();
    for (const s of [".cm-activeLine", ".cm-activeLineGutter"]) expect(colour(style(s).backgroundColor)[3], s).toBe(0);
    const colours = ["comment", "keyword", "string", "number", "name"].map((part) => style(`.code-${part}`).color);
    expect(new Set(colours).size).toBe(5);
    expect(colours).not.toContain(style(".cm-content").color);
  });
});

describe.each(SEEN)("the keyboard, %s, %s", (look, scheme) => {
  /** The ring (or a field's edge) around what has the keyboard, against what it is on. */
  function ring(el: HTMLElement): number {
    const s = style(el);
    const field = el.matches("input.dialog-input");
    if (field ? !/\d/.test(s.boxShadow) : s.outlineStyle === "none" || px(s.outlineWidth) < 2) return 0;
    return clearOn(colour(field ? s.borderTopColor : s.outlineColor), px(s.outlineOffset) < 0 || field ? el : el.parentElement);
  }

  /** What Tab could stop at in `scope`, each focused as Tab does, and how clear its ring is. */
  function rings(scope: ParentNode = host): [string, number][] {
    const stops = Array.from(scope.querySelectorAll<HTMLElement>('button, input, summary, [tabindex="0"]')).filter((el) => shown(el) && !el.matches(':disabled, [tabindex="-1"], .editor-host *'));
    return stops.map((el) => {
      el.focus();
      if (document.activeElement !== el) throw new Error(`${el.className} doesn't take the focus`);
      return [el.className || el.getAttribute("aria-label") || el.textContent!.trim(), ring(el)];
    });
  }

  test("is always seen, wherever it can be", async () => {
    await see(look, scheme);
    await start({ ...FILES, "What?.md": "---\na: b\n---\nA question.\n", ".trash/2026-01-02 03.04.05 deleted/Old.md": "Old.\n" });
    await open("What?");
    // A key first: a ring shows for a person who uses the keyboard.
    await userEvent.keyboard("{Tab}");
    const found = rings();
    const dialog = async (openIt: () => Promise<void>) => {
      await openIt();
      await expect.poll(() => host.querySelector('[role="dialog"]')).toBeTruthy();
      await userEvent.keyboard("{Tab}");
      found.push(...rings(one('[role="dialog"]')));
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => host.querySelector('[role="dialog"]')).toBeNull();
    };
    const choose = async (label: string) => {
      await userEvent.click(rowOf("Other").querySelector(".row-menu")!);
      await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
      await userEvent.keyboard("{ArrowDown}");
      found.push(...rings(one('[role="menu"]')));
      await userEvent.click(button(label, one('[role="menu"]')));
    };
    await dialog(() => choose("Rename…"));
    await dialog(() => choose("Move to…"));
    await dialog(() => choose("Move to Trash"));
    await userEvent.click(button("Trash…"));
    await expect.poll(() => host.querySelector(".trash-item")).toBeTruthy();
    await userEvent.keyboard("{Tab}");
    found.push(...rings(one('[role="dialog"]')));
    const names = found.map(([name]) => name);
    expect(names).toEqual(expect.arrayContaining(["icon-button", "tree-row active", "link-button", "sidebar-edge",  "dialog-input", "primary", "primary danger", "New subpage", "danger"]));
    expect(found.filter(([, ratio]) => ratio < 3)).toEqual([]);
  });

  test("shows no ring to a person who uses the mouse, and any key brings it back", async () => {
    await see(look, scheme);
    await start(FILES);
    await expect.poll(() => all(".row-title").length).toBeGreaterThan(2);
    await userEvent.click(rowOf("Plain").querySelector(".row-menu")!);
    await expect.poll(() => document.activeElement?.textContent).toBe("New subpage");
    expect(colour(style(document.activeElement!).outlineColor)[3]).toBe(0);
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Rename…");
    expect(ring(document.activeElement as HTMLElement)).toBeGreaterThan(3);
  });

  test("shows a code block's buttons when it gets to them", async () => {
    await see(look, scheme);
    await start(FILES);
    await open("Everything");
    await showCode();
    await userEvent.keyboard("{Tab}");
    for (const s of [".language-button", ".copy-button"]) {
      one(s).focus();
      expect(document.activeElement).toBe(one(s));
      expect([style(s).opacity, ring(one(s)) >= 3], s).toEqual(["1", true]);
    }
  });
});

describe("a picture", () => {
  test("is shown whole when the window gets narrower or wider", async () => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [800, 400];
    canvas.getContext("2d")!.fillRect(0, 0, 800, 400);
    await start({ "Pic.md": `Before.\n\n![](${canvas.toDataURL("image/png")})\n\nAfter.\n` });
    await open("Pic");
    const picture = one(".milkdown-image-block .image-wrapper img");
    const size = () => [Math.round(picture.getBoundingClientRect().width), Math.round(picture.getBoundingClientRect().height)];
    await expect.poll(size).toEqual([640, 320]);
    await page.viewport(600, 860);
    await expect.poll(size).toEqual([516, 258]);
    await page.viewport(1280, 860);
    await expect.poll(size).toEqual([640, 320]);
  });
});

describe("hard cases", () => {
  const HARD = `---
note: ${LONG_WORD.repeat(4)}
дуже-довга-назва-властивості: коротко
---
Слово ${LONG_WORD.repeat(4)} у рядку, \`${"code".repeat(40)}\` і https://example.com/${"дуже/довга/адреса/".repeat(8)}

## Заголовок ${LONG_WORD.repeat(3)}

- ${LONG_WORD.repeat(3)}
  - [ ] ${LONG_WORD.repeat(3)}

123456. Пункт з великим номером

> [!note] ${LONG_WORD.repeat(3)}
> > ${LONG_WORD.repeat(3)}

[Other](./Other.md)

\`\`\`js
const line = "${"дуже довгий рядок ".repeat(12)}";
\`\`\`

${EVERYTHING.slice(EVERYTHING.indexOf("| №"), EVERYTHING.indexOf("```js"))}
`;

  /** What sticks out of the page to the right, but for what scrolls by itself. */
  function stickingOut(): string[] {
    const pane = one(".editor-pane");
    const edge = pane.getBoundingClientRect().right;
    const sideways = pane.scrollWidth > pane.clientWidth ? ["the page scrolls sideways"] : [];
    const out = all(".page *")
      .filter((el) => shown(el) && !el.closest(".table-wrapper, .cm-scroller, .milkdown-code-block-placeholder, .handle"))
      .filter((el) => el.getBoundingClientRect().right > edge + 0.5)
      .map((el) => `${el.tagName}.${el.className}`);
    return [...sideways, ...out];
  }

  test.each([
    ["the narrowest window", 600, "15px"],
    ["a laptop's", 1280, "15px"],
    ["a very wide one", 2560, "15px"],
    ["text enlarged by half", 1280, "22.5px"],
    ["text at twice its size in a small window", 700, "30px"],
  ])("long names and words stay on the page and are seen whole: %s", async (_, width, size) => {
    await page.viewport(width, 860);
    document.documentElement.style.setProperty("--size-text", size);
    try {
      const title = `${LONG_NAME} ${LONG_WORD.repeat(2)}`;
      await start({ "Other.md": `${LONG_WORD.repeat(3)}\n`, [`${title}.md`]: HARD });
      await open(title);
      await userEvent.click(one(".properties summary"));
      await expect.poll(() => host.querySelector(".subpage-card")).toBeTruthy();
      expect(stickingOut()).toEqual([]);
      for (const s of [".sidebar", ".page-notices", ".properties dl", ".page-header"]) expect(one(s).scrollWidth, s).toBeLessThanOrEqual(one(s).clientWidth + 1);
      // Never one letter a line: the column holds a word.
      expect(one(".ProseMirror > p").clientWidth).toBeGreaterThanOrEqual(300);
      // Lines don't lie on one another.
      const lines = [...new Set(Array.from(one(".page-title").getClientRects(), (r) => r.height))];
      expect(lines.every((h) => h >= px(style(".page-title").fontSize))).toBe(true);
      // The marks grow with the text: a box is as tall as a letter, on its line.
      const [box, words] = [one(".label.unchecked").getBoundingClientRect(), one(".milkdown-list-item-block .milkdown-list-item-block p").getBoundingClientRect()];
      expect(Math.abs(box.top - words.top)).toBeLessThan(2);
    } finally {
      document.documentElement.style.removeProperty("--size-text");
    }
  });

  test("a page that opens is in its place at once: nothing on it moves after it is first seen", async () => {
    await start(FILES);
    await expect.poll(() => host.querySelector(".format-prompt")).toBeTruthy();
    await userEvent.click(button("No, don't ask again"));
    await expect.poll(() => host.querySelector(".format-prompt")).toBeNull();
    const places = new Map<string, Set<number>>();
    let watching = true;
    const watch = () => {
      if (!watching) return;
      const title = host.querySelector(".page-title");
      if (title?.textContent === "Everything" && host.querySelector(".ProseMirror")?.textContent?.includes("Перший")) {
        for (const s of [".page-title", ".properties", ".ProseMirror > p", ".ProseMirror h2", ".ProseMirror h6", ".ProseMirror ul", ".subpage-card", ".table-wrapper", ".milkdown-code-block", ".ProseMirror hr"]) {
          const el = host.querySelector(s);
          if (el) places.set(s, (places.get(s) ?? new Set()).add(Math.round(el.getBoundingClientRect().top)));
        }
      }
      requestAnimationFrame(watch);
    };
    watch();
    await open("Everything");
    await expect.poll(() => host.querySelector(".subpage-card")?.getAttribute("data-card-line")).toBe("Its first line.");
    await new Promise((r) => setTimeout(r, 400));
    watching = false;
    expect(places.size).toBe(10);
    expect([...places].filter(([, tops]) => tops.size > 1).map(([s, tops]) => [s, ...tops])).toEqual([]);
  });
});

describe("copying from a dark window", () => {
  /** What ⌘C puts on the clipboard for `range`, as WebKit asks the page for it. */
  function copied(select: (range: Range) => void) {
    const range = document.createRange();
    select(range);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    // The editor hears of a selection as an event.
    document.dispatchEvent(new Event("selectionchange"));
    const data = new DataTransfer();
    const from = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement!;
    const taken = !from.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return { taken, text: data.getData("text/plain"), html: data.getData("text/html") };
  }

  test("takes no colours along: the window's words are plain, the page's have only what the file means", async () => {
    await commands.emulateMedia({ colorScheme: "dark" });
    await start(FILES);
    await open("Everything");
    await userEvent.click(one(".properties summary"));
    expect(copied((r) => r.selectNodeContents(one(".page-title")))).toEqual({ taken: true, text: "Everything", html: "" });
    const rows = copied((r) => r.selectNodeContents(one(".properties dl")));
    expect([rows.taken, rows.html]).toEqual([true, ""]);
    expect(rows.text).toMatch(/icon\s+🏠\s+length\s+007/);
    await userEvent.click(one(".ProseMirror > p"), { position: { x: 540, y: 16 } });
    const text = copied((r) => {
      r.setStart(one(".ProseMirror > p").firstChild!, 0);
      r.setEnd(one(".ProseMirror > h2").firstChild!, 3);
    });
    expect(text.taken).toBe(true);
    expect(text.html).toContain("Перший рядок");
    expect(text.html).not.toMatch(/colou?r|background|style=/i);
  });
});

/** Every hue a section can have, and none. */
const EVERY_HUE = [...Object.keys(HUES), "none"];

describe.each(SEEN)("see-through, %s, %s", (look, scheme) => {
  test("the sidebar paints the desk itself: one tone with the pane while nothing shows through, and with a fifth of what is behind it every word and sign there stays clear, over white and over black", async () => {
    await see(look, scheme);
    await start({ ...FILES, "Folder.md": '---\nicon: "🥑"\n---\nText.\n', "Folder/Inside.md": "Text.\n", "Sea.md": '---\nicon: "🌊"\n---\nText.\n', "Fire.md": '---\nicon: "🔥"\n---\nText.\n' });
    await open("Everything");
    await userEvent.click(one(".disclosure:not(.empty)"));
    const stops = (selector: string) => (style(selector).backgroundImage.match(/\b(?:rgba?|oklch|oklab|color)\([^()]*\)/g) ?? []).map(colour);
    const reach = (selector: string) => style(selector).backgroundImage.match(/[\d.]+px/)?.[0];
    const near = (a: Colour, b: Colour) => a.every((v, i) => Math.abs(v - b[i]!) < 0.002);
    // Whole, as it is until macOS's glass is there: the same light from the same top
    // as the pane's, so no edge parts the two; and the window paints nothing under them.
    // (The desk's own light is the last of it. Raised has more over that, through the blinds,
    // in the same place in the window for both: each paints a picture as wide as that.)
    const [side, pane] = [stops(".sidebar"), stops(".editor-pane")];
    expect([side.length, side.length > 2, side.slice(-2).map((stop) => stop[3]), side.every((stop, i) => near(stop, pane[i]!)), reach(".sidebar")]).toEqual([pane.length, look === "raised", [1, 1], true, reach(".editor-pane")]);
    if (look === "raised") {
      const [ofSide, ofPane] = [style(".sidebar"), style(".editor-pane")].map((s) => ({ size: s.backgroundSize.split(", ")[1], at: s.backgroundPositionX.split(", ")[1], from: s.backgroundOrigin.split(", ")[1] }));
      expect([ofSide!.size, ofSide!.at, ofPane]).toEqual([ofPane!.size, "0px", { size: "1280px 100%", at: expect.stringMatching(/^(100%|right 0px|calc\(100% - 0px\))$/), from: "border-box" }]);
      expect(one(".editor-pane").getBoundingClientRect().right).toBe(document.documentElement.clientWidth);
    }
    expect([style(".app").backgroundImage, colour(style(".app").backgroundColor)[3]]).toEqual(["none", 0]);
    const root = document.documentElement;
    const signs: Parameters<typeof paleMarks>[0] = [
      [".disclosure:not(.empty) svg", "color"],
      [".section-sign", "backgroundColor"],
      [".sidebar-header .icon-button", "color"],
      [".sidebar-footer .icon-button", "color"],
      [".row-menu", "color"],
      [".page-nav .icon-button:not(:disabled)", "color"],
    ];
    try {
      root.dataset.glass = "";
      root.style.setProperty("--through", "0.2");
      expect(stops(".sidebar").map((stop) => Math.round(stop[3] * 100))).toEqual([80, 80]);
      // The pane stays whole.
      expect(stops(".editor-pane").slice(-2).map((stop) => stop[3])).toEqual([1, 1]);
      // What macOS shows behind the window, at its lightest and its darkest, under each
      // end of the sidebar's own light: painted whole for the count, which takes a
      // surface with any see-through in it for one that may not be there at all.
      const veil = stops(".sidebar");
      const [glassVeil, stillVeil] = [veil, (root.style.setProperty("--veil", "50%"), stops(".sidebar"))];
      expect(stillVeil.map((stop) => Math.round(stop[3] * 100))).toEqual([50, 50]);
      // The still picture is as light as the window, give or take (wallpaper.rs,
      // `softened`): its lightest and darkest, and its strongest colours.
      const grounds = scheme === "dark" ? [0.07, 0.23] : [0.82, 0.98];
      const tints = [[0, 0, 0], [0.2, -0.06, -0.06], [-0.2, 0.08, -0.2], [-0.02, -0.02, 0.2], [0.05, 0.05, -0.2]];
      const pictures = grounds.flatMap((ground) => tints.map((tint) => [...tint.map((c) => Math.min(1, Math.max(0, ground + c))), 1] as unknown as Colour));
      const cases: [Colour, typeof veil][] = [...([[1, 1, 1, 1], [0, 0, 0, 1]] as Colour[]).map((of): [Colour, typeof veil] => [of, glassVeil]), ...pictures.map((of): [Colour, typeof veil] => [of, stillVeil])];
      for (const [behindIt, veil] of cases) {
        for (const stop of veil) {
          const [r, g, b] = over(stop, behindIt).map((v) => Math.round(v * 255));
          one(".sidebar").style.background = `rgb(${r} ${g} ${b})`;
          expect([paleTexts(one(".sidebar")), paleMarks(signs)], `${behindIt.map((c) => c.toFixed(2)).join(" ")} behind, through ${(1 - stop[3]).toFixed(1)}`).toEqual([[], []]);
        }
      }
    } finally {
      delete root.dataset.glass;
      root.style.removeProperty("--through");
      root.style.removeProperty("--veil");
      one(".sidebar").style.removeProperty("background");
    }
  });
});

describe.each(SEEN)("a subpage's card, %s, %s", (look, scheme) => {
  test("is its page in small: the name as the title, clear on what the look puts behind a title; the first lines small; the page's picture where it has one", async () => {
    await see(look, scheme);
    await start({
      "Cards.md": '---\nicon: "🌊"\n---\n[Lines](Cards/Lines.md)\n\n[Covered](Cards/Covered.md)\n\n[A name far too long for a card, even for one that has the whole row of a page to itself, which goes on and on and on, and then some](Cards/Lines.md)\n\nAfter them.\n',
      "Cards/Lines.md": '---\nicon: "🧭"\n---\nIts first line.\n\nIts second.\n',
      "Cards/Covered.md": '---\ncover: "Covered/_assets/c.png"\ncover-y: 30\n---\nUnder its picture.\n',
      "Cards/Covered/_assets/c.png": "not really a png",
    });
    // (A file's address, as the app's own protocol gives it in the real window.)
    (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }).__TAURI_INTERNALS__.convertFileSrc = (path) => `relievo://localhost/${encodeURIComponent(path)}`;
    await open("Cards");
    await expect.poll(() => all(".subpage-card").map((el) => el.classList.contains("subpage-card-cover"))).toEqual([false, true, false]);
    const [lines, covered, long] = all(".subpage-card") as [HTMLElement, HTMLElement, HTMLElement];
    // The name: the ink of a title in this look, on a band of the section's colour where
    // the look has one behind a title, and 4.5 to 1 there.
    const title = style(".page-title");
    expect(style(lines).color).toBe(title.color);
    // (Raised has light on the whole card, and nothing behind the name alone.)
    expect(style(lines).backgroundImage.includes("gradient")).toBe(look !== "plain");
    expect(style(lines).backgroundImage.startsWith("none")).toBe(look !== "colour");
    expect(clearOn(colour(style(lines).color), lines)).toBeGreaterThanOrEqual(4.5);
    // The band ends where the name's row does: 13 px, its 22 and the look's room.
    const band = px(style(lines).backgroundSize.split(" ")[1]!);
    expect(band).toBe(35 + px(style(lines).getPropertyValue("--card-head-room")));
    // The lines are under it, small, and clear on the card.
    const small = style(lines, "::after");
    expect([small.content, small.fontSize, small.fontWeight, small.whiteSpace]).toEqual(['"Its first line.\\a Its second."', "12px", "400", "pre-line"]);
    expect(contrast(colour(small.color), behind(lines))).toBeGreaterThanOrEqual(4.5);
    // The page's own icon before the name; and none is made up for a page without one.
    expect([style(lines, "::before").content, style(covered, "::before").content]).toEqual(['"🧭"', "none"]);
    // One line, however long: what is behind it has one height. It stays a line of
    // the paragraph (as a block of its own, ↓ needed two presses to leave a card).
    expect([style(long).whiteSpace, style(long).textOverflow, style(long.querySelector("a")!).display]).toEqual(["pre", "ellipsis", "inline"]);
    const room = px(style(long).getPropertyValue("--card-head-room")) + px(style(long).getPropertyValue("--card-head-after"));
    expect(long.getBoundingClientRect().height).toBe(84 + room);
    expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
    // A cover: from edge to edge at the card's top, cut as the page cuts it, the name under it.
    const picture = style(covered, "::after");
    expect([picture.content, picture.position, picture.height, picture.backgroundPositionY, picture.backgroundSize]).toEqual(['""', "absolute", "92px", "30%", "cover"]);
    expect(picture.backgroundImage).toContain(encodeURIComponent("Cards/Covered/_assets/c.png"));
    expect(covered.querySelector("a")!.getBoundingClientRect().top - covered.getBoundingClientRect().top).toBeGreaterThan(92);
    expect(px(style(covered).backgroundPositionY)).toBe(92);
    expect(covered.getBoundingClientRect().height).toBe(lines.getBoundingClientRect().height);
  });
});

describe.each(SEEN)("a section's hue, %s, %s", (look, scheme) => {
  /** The window as if the open page's section had `hue`, and every other one too. */
  function paint(hue: string) {
    for (const el of [document.documentElement, ...all(".section")]) el.dataset.hue = hue;
  }

  test("whichever it is, every word is 4.5 to 1 and every mark 3 to 1, on a page with everything and with its menu open", async () => {
    await see(look, scheme);
    await start({ ...FILES, "Folder.md": "---\nicon: \"🥑\"\n---\nText.\n", "Folder/Blocks.md": BLOCKS, "Folder/Marks.md": `${IN_COLOUR}\n` });
    await open("Everything");
    await showCode();
    await userEvent.click(one(".properties summary"));
    await userEvent.click(one(".ProseMirror > p"), { position: { x: 540, y: 16 } });
    // ("Saved" is then in the head's light corner.)
    await new Promise((r) => setTimeout(r, 100));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.querySelector(".crepe-placeholder")).toBeTruthy();
    await userEvent.keyboard("/");
    await expect.poll(() => one(".milkdown-slash-menu").dataset.show).toBe("true");
    await expect.poll(() => one(".save-status").textContent).toBe("Saved");
    for (const hue of EVERY_HUE) {
      paint(hue);
      expect([paleTexts(), paleMarks(), await paleInHead()], hue).toEqual([[], [], []]);
      expect(paleMarks([[".milkdown-slash-menu li svg", "fill"]]), hue).toEqual([]);
    }
    await userEvent.keyboard("{Escape}");
    await userEvent.click(one('.section[data-hue] .tree-row[data-row-id="Folder.md"] .disclosure'));
    await open("Blocks");
    // Where the page is, and its title, on the head too.
    expect(one(".page-path").textContent).toContain("Folder");
    for (const hue of EVERY_HUE) {
      paint(hue);
      expect([paleTexts(), paleMarks([[".callout-fold svg", "color"], [".callout-icon svg", "color"], [".section-sign", "backgroundColor"]]), await paleInHead()], hue).toEqual([[], [], []]);
    }
    await open("Marks");
    await expect.poll(() => [all("th a").length, all("th .missing-link").length > 0]).toEqual([12, true]);
    for (const hue of EVERY_HUE) {
      paint(hue);
      expect(paleTexts(one(".ProseMirror")), hue).toEqual([]);
    }
  });

  test("whichever it is, the keyboard's ring is seen: on the desk, on the chosen row and on the page's head", async () => {
    await see(look, scheme);
    await start(FILES);
    await open("Everything");
    await userEvent.keyboard("{Tab}");
    const stops = [".tree-row.active", ".tree-row:not(.active)", ".sidebar-header .icon-button", ".page-icon", ".properties summary"].map(one);
    for (const hue of EVERY_HUE) {
      paint(hue);
      const dim = stops.flatMap((el) => {
        el.focus();
        const s = style(el);
        const clear = clearOn(colour(s.outlineColor), px(s.outlineOffset) < 0 ? el : el.parentElement);
        return document.activeElement === el && s.outlineStyle === "solid" && px(s.outlineWidth) === 2 && clear >= 3 ? [] : [`${el.className} ${clear.toFixed(2)}`];
      });
      expect(dim, hue).toEqual([]);
    }
  });
});

/** What the search's conditions and the window's frame added, whichever hue the section has. */
describe.each(SEEN.flatMap(([look, scheme]) => [1280, 700].map((width) => [look, scheme, width] as const)))("the search's conditions, This page, links here and Settings, %s, %s, %i px wide", (look, scheme, width) => {
  const NOTEBOOK = {
    "Plans.md": "---\nicon: \"🥑\"\n---\n[Launch](./Plans/Launch.md)\n",
    "Plans/Launch.md": "Before it opens.\n\n## This week\n\n- [ ] Write the coffee page\n- [x] Buy the name\n\n### After it\n\n[Steps](./Launch/Steps.md)\n",
    "Plans/Launch/Steps.md": "One.\n",
    "Plans/Week.md": "Then the [Launch](./Launch.md), with coffee.\n",
    "Home.md": "See [[Launch]].\n",
  };

  /** Clear in every hue, whole, and inside the window. */
  function sound(what: string, part: string, marks: Parameters<typeof paleMarks>[0] = []) {
    for (const hue of EVERY_HUE) {
      for (const el of [document.documentElement, ...all(".section")]) el.dataset.hue = hue;
      expect([paleTexts(one(part)), paleMarks(marks)], `${what}, ${hue}`).toEqual([[], []]);
    }
    // What was found is told from the row it stands on: by its mark, or by the line under it.
    for (const hue of EVERY_HUE) {
      for (const el of [document.documentElement, ...all(".section")]) el.dataset.hue = hue;
      for (const el of one(part).querySelectorAll<HTMLElement>('.search-row[aria-selected="true"] mark')) {
        const row = behind(el.closest(".search-row")!);
        const line = /inset/.test(style(el).boxShadow) ? contrast(colour(style(el).boxShadow.match(/^(?:[a-z-]+\([^)]*\))/)![0]), row) : 0;
        expect(Math.max(contrast(behind(el), row), line), `${what}, ${hue}: what was found on the chosen row`).toBeGreaterThan(3);
      }
    }
    const box = one(part).getBoundingClientRect();
    expect([box.left >= 0, box.right <= width, one(part).scrollWidth <= one(part).clientWidth], `${what} fits`).toEqual([true, true, true]);
  }

  test("every word is 4.5 to 1 and every mark 3 to 1, and nothing sticks out", async () => {
    await page.viewport(width, 860);
    await see(look, scheme);
    await start(NOTEBOOK);
    await expect.poll(() => all(".tree-row").length).toBeGreaterThan(1);
    if (one(".sidebar").hidden) await userEvent.click(one(".sidebar-button"));
    await userEvent.click(rowOf("Plans").querySelector(".disclosure")!);
    await open("Launch");
    await expect.poll(() => host.querySelector(".backlinks-summary")).toBeTruthy();
    await userEvent.click(one(".backlinks-summary"));
    await expect.poll(() => all(".backlinks-line").length).toBe(3);
    sound("links here", ".backlinks", [[".backlinks-summary svg", "color"]]);

    await userEvent.keyboard("{Meta>}2{/Meta}");
    await expect.poll(() => all(".contents-row").length).toBeGreaterThan(3);
    sound("This page", ".sidebar");

    const find = async (typed: string, there: string) => {
      await userEvent.keyboard("{Meta>}k{/Meta}");
      await expect.poll(() => host.querySelector(".search-panel input")).toBeTruthy();
      await userEvent.fill(one(".search-panel input"), typed);
      await expect.poll(() => host.querySelector(there), { message: typed }).toBeTruthy();
      await expect.poll(() => host.querySelector('.search-row[aria-selected="true"]'), { message: typed }).toBeTruthy();
    };
    await find("with open tasks in Plans", ".search-condition + .search-condition");
    await expect.poll(() => host.querySelector(".search-heading")).toBeTruthy();
    sound("conditions, and the heading of a line", ".search-panel", [[".search-condition svg", "color"]]);
    await userEvent.keyboard("{Escape}");
    await find("coffee with a table", ".search-closest");
    await expect.poll(() => host.querySelector(".search-words")).toBeTruthy();
    sound("what comes closest", ".search-panel");
    await userEvent.keyboard("{Escape}");
    await find("coffee changed today", ".search-dates");
    sound("dates", ".search-panel");
    await userEvent.keyboard("{Escape}");
    await find("Plans/", ".search-inside");
    sound("inside a page", ".search-panel", [[".search-inside", "color"]]);
    await userEvent.keyboard("{Escape}");
    await find("look", ".search-row");
    sound("commands", ".search-panel");
    await userEvent.keyboard("{Escape}{Meta>},{/Meta}");
    await expect.poll(() => host.querySelector(".settings-dialog")).toBeTruthy();
    sound("Settings", ".settings-dialog", [[".appearance-choice input", "borderTopColor"], [".look-option input", "borderTopColor"]]);
  });
});

describe.each(SEEN.flatMap(([look, scheme]) => [1280, 700].map((width) => ({ look, scheme, width }))))("what agents propose: $look, $scheme, $width px", ({ look, scheme, width }) => {
  const PAGE = "---\ntags: [a]\n---\nWords with a [link](./Other.md) here.\n\n- [ ] a task\n- a bullet\n\n> [!card|amber]+ A card\n> body\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
  const NOW = PAGE.replace("Words with", "**Words** without").replace("[ ] a", "[x] a").replace("body", "body, with `code`").replace("| 1 | 2 |", "| 1 | 3 |").replace("tags: [a]", "tags: [b]");
  const MORE = "\n```js\nx = 1\n```\n\n1. one\n\n> quote ==so==\n\n## Head\n\n![](https://pics.example/p.png) \u200b<b>x</b>\n";

  test("every word is 4.5 to 1, taken and refused, and nothing sticks out", async () => {
    await page.viewport(width, 860);
    await see(look, scheme);
    ws = await createTestWorkspace({ "🏠.md": "h\n", "Page.md": `---\nicon: "🏠"\n---\n`.concat(PAGE.slice(PAGE.indexOf("Words"))), "Other.md": PAGE, "Far.md": "[Other](./Other.md)\n" });
    ws.keepLook(kept);
    await ws.propose({ page: "Other.md", why: "Many small things.", text: NOW + MORE, to: "New-name.md", name: "New/name" });
    await ws.propose({ page: "Page.md", why: "All else.", text: "x\n", client: "start:1" });
    await ws.propose({ page: "Page.md", why: "Once more.", text: "y\n", client: "start:1" });
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(() => host.querySelector(".proposals-sign")).toBeTruthy();
    const sound = (what: string) => {
      expect(paleTexts(one(".proposals-pane")), what).toEqual([]);
      const area = one(".proposals-scroll");
      expect(area.scrollWidth, `${what} fits`).toBeLessThanOrEqual(area.clientWidth);
    };
    await open("Page");
    expect(await paleInHead()).toEqual([]);
    if (one(".sidebar").hidden) await userEvent.click(one(".nav-sign"));
    else {
      expect(paleTexts(one(".sidebar"))).toEqual([]);
      for (const dot of all(".row-waits:not(.inside)")) expect(contrast(colour(style(dot).backgroundColor), behind(dot.parentElement)), "a row's dot").toBeGreaterThan(3);
      await userEvent.click(one(".sidebar .proposals-sign"));
    }
    await expect.poll(() => all(".proposal-row").length).toBe(3);
    sound("the list");
    await userEvent.click(all(".proposal-row").find((el) => el.textContent!.includes("Many small things"))!);
    await expect.poll(() => host.querySelector<HTMLButtonElement>(".accept")?.disabled, { timeout: 5000 }).toBe(false);
    await expect.poll(() => host.querySelector(".others li button")).toBeTruthy();
    await userEvent.click(one(".others li button"));
    sound("all taken");
    expect(clearOn(colour(style(".accept").color), one(".accept"))).toBeGreaterThan(4.5);
    await userEvent.click(all(".link-button").find((el) => el.textContent === "Take none")!);
    await expect.poll(() => host.querySelector(".cannot")).toBeTruthy();
    sound("none taken");
    // The keyboard's ring, on what it goes to.
    await userEvent.keyboard("{ArrowDown}");
    const ring = document.activeElement as HTMLElement;
    expect(ring.closest(".take-or-refuse")).toBeTruthy();
    expect(style(ring).outlineStyle).toBe("solid");
    expect(contrast(colour(style(ring).outlineColor), behind(ring.parentElement))).toBeGreaterThan(3);
  });
});

describe("how much colour Plain carries", () => {
  /** How far a colour is from a grey, as OKLCH's chroma. */
  const chroma = ([r, g, b]: Colour) => {
    const [x, y, z] = [r, g, b].map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
    const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
    const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
    return Math.hypot(1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s);
  };

  test.each(["light", "dark"] as const)("is one number: at 0 the window is one tone, whatever its sections' icons, and links have their line (%s)", async (scheme) => {
    await see("plain", scheme);
    await start(FILES);
    await open("Everything");
    const inks = () => [
      colour(style(".page-title").color),
      colour(style(".ProseMirror > p a").color),
      colour(style(".section-sign").backgroundColor),
      colour(style(".label.checked", "::before").backgroundColor),
      ...surfaces(one(".tree-row.active")),
    ];
    expect(Math.max(...inks().map(chroma))).toBeGreaterThan(0.08);
    document.documentElement.style.setProperty("--carries", "0");
    try {
      expect(Math.max(...inks().map(chroma))).toBeLessThan(0.025);
      expect(colour(style(".ProseMirror > p a").textDecorationColor)[3]).toBeGreaterThan(0.4);
      expect([paleTexts(), paleMarks()]).toEqual([[], []]);
    } finally {
      document.documentElement.style.removeProperty("--carries");
    }
  });
});

describe.each(SEEN)("what the person asked macOS for, %s, %s", (look, scheme) => {
  test("more contrast: words 7 to 1 on every surface, and an edge around what stands on something", async () => {
    await see(look, scheme);
    await start(FILES);
    await open("Everything");
    const border = clearOn(colour(style(".milkdown-table-block td").borderTopColor), one(".milkdown-table-block"));
    await commands.emulateMedia({ colorScheme: scheme, contrast: "more" });
    const muted = [".sidebar-views button[aria-pressed=false]:not(:disabled)", ".sidebar-footer .link-button", ".properties summary"].map(one);
    for (const el of muted) expect(clearOn(colour(style(el).color), el), el.className || el.textContent!).toBeGreaterThan(7);
    expect(clearOn(colour(style(".milkdown-table-block td").borderTopColor), one(".milkdown-table-block"))).toBeGreaterThan(Math.max(3, border));
    // The sheet's edge is a line, not a shadow.
    expect(style(".page").boxShadow).toMatch(/ 0px 0px 0px 1px$/);
    expect([paleTexts(), paleMarks()]).toEqual([[], []]);
  });
});

describe("nothing moves, nothing blurs", () => {
  /** What costs the screen something for as long as it is there. */
  const costly = () =>
    Array.from(document.querySelectorAll("*")).flatMap((el) =>
      [undefined, "::before", "::after"].flatMap((pseudo) => {
        const s = getComputedStyle(el, pseudo);
        const found: [string, string][] = [
          ["animation", s.animationName],
          ["transition", s.transitionDuration.split(", ").every((d) => d === "0s") ? "none" : s.transitionProperty],
          ["filter", s.filter],
          ["backdrop-filter", s.getPropertyValue("backdrop-filter") || s.getPropertyValue("-webkit-backdrop-filter") || "none"],
          ["will-change", s.willChange === "auto" ? "none" : s.willChange],
          ["mix-blend-mode", s.mixBlendMode === "normal" ? "none" : s.mixBlendMode],
          ["scroll-behavior", s.scrollBehavior === "auto" ? "none" : s.scrollBehavior],
        ];
        return found.filter(([, value]) => value !== "none").map(([what, value]) => `${el.tagName}.${el.className}${pseudo ?? ""} ${what}: ${value}`);
      }),
    );

  test.each(["raised", "plain", "colour"] as const)("with the caret in the text, in code, over a menu and a dialog (%s)", async (look) => {
    kept = look;
    await start(FILES);
    await open("Everything");
    await userEvent.click(one(".ProseMirror > p"), { position: { x: 540, y: 16 } });
    await expect.poll(() => host.querySelector(".prosemirror-virtual-cursor")).toBeTruthy();
    // The caret a person sees is the system's.
    expect(style(".ProseMirror").caretColor).toBe(style(".ProseMirror p").color);
    expect(all(".prosemirror-virtual-cursor").filter(shown)).toEqual([]);
    expect([costly(), document.getAnimations().length]).toEqual([[], 0]);
    await userEvent.keyboard("{End}{Enter}/");
    await expect.poll(() => one(".milkdown-slash-menu").dataset.show).toBe("true");
    expect([costly(), document.getAnimations().length]).toEqual([[], 0]);
    await userEvent.keyboard("{Escape}{Backspace}");
    await showCode();
    await userEvent.click(all(".cm-line")[1]!);
    await expect.poll(() => host.querySelector(".cm-focused")).toBeTruthy();
    expect(style(".cm-content").caretColor).toBe(style(".ProseMirror p").color);
    expect(all(".cm-cursor").filter(shown)).toEqual([]);
    expect([costly(), document.getAnimations().length]).toEqual([[], 0]);
    await userEvent.click(button("Trash…"));
    await expect.poll(() => host.querySelector(".trash-dialog")).toBeTruthy();
    expect([costly(), document.getAnimations().length]).toEqual([[], 0]);
  });

  test("next to code in a line, the caret still shows which side the next letter goes to", async () => {
    await start({ "Code.md": "`code` after\n" });
    await open("Code");
    await userEvent.click(one(".ProseMirror p"), { position: { x: 200, y: 16 } });
    // The click's caret comes a frame later, and each key after the one before has been drawn.
    for (let i = 0; i < " after".length; i++) {
      await new Promise((r) => setTimeout(r, 50));
      await userEvent.keyboard("{ArrowLeft}");
    }
    await expect.poll(() => all(".prosemirror-virtual-cursor-left, .prosemirror-virtual-cursor-right").filter(shown).length).toBe(1);
  });
});

describe("colours", () => {
  describe.each(SEEN)("%s, %s", (look, scheme) => {
    beforeEach(() => see(look, scheme));

    test("every text and mark is clear where it stands: a page, the sidebar, menus, dialogs", async () => {
      await start({ ...FILES, ".trash/2026-01-02 03.04.05 deleted/Old.md": "Old.\n" });
      await open("Everything");
      expect(contrast(behind(one(".ProseMirror p")), [0, 0, 0, 1]) > 10).toBe(scheme === "light");
      await showCode();
      await userEvent.click(one(".properties summary"));
      expect(paleTexts(), "a page").toEqual([]);
      expect(paleMarks(), "the marks").toEqual([]);
      await userEvent.click(rowOf("Everything").querySelector(".row-menu")!);
      await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
      expect(paleTexts(), "a row's menu").toEqual([]);
      await userEvent.click(button("Rename…"));
      await expect.poll(() => document.activeElement?.matches("input.dialog-input")).toBe(true);
      await userEvent.fill(one("input.dialog-input"), "Other");
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => host.querySelector(".dialog-error")).toBeTruthy();
      expect(paleTexts(one('[role="dialog"]')), "Rename…, a taken name").toEqual([]);
      await userEvent.keyboard("{Escape}");
      await userEvent.click(rowOf("Other").querySelector(".row-menu")!);
      await userEvent.click(button("Move to…"));
      await expect.poll(() => host.querySelector(".move-target")).toBeTruthy();
      expect(paleTexts(one('[role="dialog"]')), "Move to…").toEqual([]);
      await userEvent.keyboard("{Escape}");
      await userEvent.click(rowOf("Other").querySelector(".row-menu")!);
      await userEvent.click(button("Move to Trash"));
      await expect.poll(() => host.querySelector(".dialog .primary.danger")).toBeTruthy();
      expect(paleTexts(one('[role="dialog"]')), "a question").toEqual([]);
      await userEvent.keyboard("{Escape}");
      await userEvent.click(button("Trash…"));
      await expect.poll(() => host.querySelector(".trash-item")).toBeTruthy();
      expect(paleTexts(one('[role="dialog"]')), "Trash…").toEqual([]);
    });

    test("and so are the notices, an empty line, a card of a missing page and the list of blocks", async () => {
      await start({ "What?.md": "[gone](./Gone.md)\n\nText.\n" });
      await open("What?");
      await expect.poll(() => host.querySelector(".subpage-card-missing")).toBeTruthy();
      expect(paleTexts(), "a hint").toEqual([]);
      const text = all(".ProseMirror p").find((p) => p.textContent === "Text.")!;
      await userEvent.click(text, { position: { x: 200, y: 12 } });
      await new Promise((r) => setTimeout(r, 60));
      await userEvent.keyboard("{End}{Enter}");
      await expect.poll(() => host.querySelector(".crepe-placeholder")).toBeTruthy();
      const empty = one(".crepe-placeholder");
      expect(contrast(colour(style(empty, "::before").color), behind(empty)), "an empty line").toBeGreaterThan(4.5);
      await userEvent.keyboard("/");
      await expect.poll(() => one(".milkdown-slash-menu").dataset.show).toBe("true");
      expect(paleTexts(), "the block menu").toEqual([]);
      expect(paleMarks([[".milkdown-slash-menu li.hover svg", "fill"], [".milkdown-slash-menu li svg", "fill"], [".milkdown-toolbar svg", "fill"]]), "its icons").toEqual([]);
      await userEvent.keyboard("{Backspace}");
      await ws.writeOutside("What?.md", "Changed.\n");
      await userEvent.keyboard("!");
      await expect.poll(notices, { timeout: 4000 }).toEqual(["banner warning"]);
      expect(paleTexts(), "a conflict").toEqual([]);
    });
  });

  test("macOS goes dark while a page is open: all of the window does, and nothing on the page moves", async () => {
    await commands.emulateMedia({ colorScheme: "light" });
    await start(FILES);
    await open("Everything");
    await showCode();
    const boxes = () => all(".tree-row, .page-title, .ProseMirror > *, .cm-line").map((el) => JSON.stringify(el.getBoundingClientRect()));
    const light = { page: behind(one(".page-title")), code: style(".code-keyword").color, text: style(".ProseMirror p").color, boxes: boxes() };
    await commands.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => style(".ProseMirror p").color).not.toBe(light.text);
    expect(contrast(behind(one(".page-title")), [0, 0, 0, 1])).toBeLessThan(1.5);
    expect(contrast(behind(one(".sidebar")), [0, 0, 0, 1])).toBeLessThan(1.6);
    expect(style(".code-keyword").color).not.toBe(light.code);
    expect(boxes()).toEqual(light.boxes);
  });

  // (A printer leaves out backgrounds: white words on a band would be gone.)
  test.each(["raised", "plain", "colour"] as const)("on paper it is the light one, dark ink on white, whatever the window shows (%s)", async (look) => {
    await see(look, "dark");
    await start(FILES);
    await open("Everything");
    await commands.emulateMedia({ colorScheme: "dark", media: "print" });
    expect(surfaces(one(".page-title")).map((back) => contrast(back, [0, 0, 0, 1]))).toEqual([21]);
    expect(contrast(colour(style(".page-title").color), [1, 1, 1, 1])).toBeGreaterThan(7);
    // Colour's band is a line under the title there, as wide as the text.
    const line = getComputedStyle(one(".page-header"), "::after");
    expect(line.borderTopStyle).toBe(look === "colour" ? "solid" : "none");
    expect(style(".page-header").outlineStyle).toBe("none");
    expect(Math.abs(px(line.width) - (one(".ProseMirror").clientWidth - px(style(".ProseMirror").paddingLeft) - px(style(".ProseMirror").paddingRight)))).toBeLessThan(1);
    expect([style(".page").boxShadow, colour(style(".page").backgroundColor)]).toEqual(["none", [1, 1, 1, 1]]);
    expect(contrast(colour(style(".ProseMirror p").color), [1, 1, 1, 1])).toBeGreaterThan(15);
    // Only the page, all of it, not only what the window shows of it.
    expect(all(".sidebar, .page-nav, .page-notices, .save-status").filter(shown)).toEqual([]);
    expect(style(".editor-pane").overflowY).toBe("visible");
  });

  test.each(SEEN)("what is selected as a whole, and where a dragged block lands, are easy to see (%s, %s)", async (look, scheme) => {
    await see(look, scheme);
    await start({ "Blocks.md": "One.\n\nTwo.\n\n- item\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n" });
    await open("Blocks");
    /** How different what is selected is from what is not. */
    const stands = (el: Element, pseudo?: string) => {
      const s = style(el, pseudo);
      const [r, g, b, a] = colour(s.backgroundColor);
      const back = behind(pseudo ? el : el.parentElement);
      return contrast(over([r, g, b, a * Number(s.opacity)], back), back);
    };
    const paragraph = one(".ProseMirror > p");
    const handle = one(".milkdown-block-handle");
    await userEvent.hover(paragraph, { position: { x: 20, y: 12 } });
    await userEvent.hover(paragraph, { position: { x: 21, y: 13 } });
    await expect.poll(() => handle.dataset.show).toBe("true");
    await userEvent.click(handle.querySelectorAll(".operation-item")[1]!);
    await expect.poll(() => host.querySelector("p.ProseMirror-selectednode")).toBeTruthy();
    expect(stands(one("p.ProseMirror-selectednode")), "a paragraph").toBeGreaterThan(1.25);
    // (The click opened the block's menu too.)
    await expect.poll(() => host.querySelector("[role=menu]")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    const cell = one("td");
    await userEvent.hover(cell, { position: { x: 20, y: 18 } });
    await userEvent.hover(cell, { position: { x: 21, y: 19 } });
    const column = one('[data-role="col-drag-handle"]');
    await expect.poll(() => column.dataset.show).toBe("true");
    await userEvent.click(column, { position: { x: 14, y: 8 } });
    await expect.poll(() => all(".selectedCell").length).toBe(2);
    for (const el of all(".selectedCell")) expect(stands(el, "::after"), "a column").toBeGreaterThan(1.25);
    // The line Crepe puts between two blocks.
    const line = document.createElement("div");
    line.className = "crepe-drop-cursor";
    one(".milkdown").append(line);
    expect(stands(line), "where it lands").toBeGreaterThan(3);
    line.remove();
  });

  test("an open task after a half done one has its box", async () => {
    await start(FILES);
    await open("Everything");
    const box = getComputedStyle(all(".milkdown-list-item-block").find((el) => el.textContent?.includes("open after half"))!.querySelector(".label")!, "::before");
    expect([px(box.width), px(box.borderTopWidth) > 0]).toEqual([18, true]);
  });
});
