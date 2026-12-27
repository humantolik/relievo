// Columns and the photo grid in the real editor (WebKit), inside the app's own
// page markup and styles, because how wide a page is decides how they stand:
// where things are on screen (from their boxes), what a command writes (from
// the file's bytes), and that looking at a page writes nothing.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { DecorationSet } from "@milkdown/kit/prose/view";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { forEachCallout, type Callout } from "./find";
import { layout, layoutDecorations, layoutKey } from "./layout";

/** The editor pane in a 1280 px window with the sidebar: the page is as wide as it gets. */
const WIDE = 1020;
/** The editor pane in a 500 px window without the sidebar. */
const NARROW = 500;

const cols = (...bodies: string[]) => ["> [!columns]", ...bodies.flatMap((body) => [">", "> > [!col]", ...body.split("\n").map((l) => (l ? `> > ${l}` : "> >"))]), ""].join("\n");

let ws: TestWorkspace;
let manager: PageManager;
let pane: HTMLElement;

beforeEach(async () => {
  ws = await createTestWorkspace({});
  // As App.tsx and EditorPane.tsx build it.
  pane = document.createElement("main");
  pane.className = "editor-pane";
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
  manager.dispose();
  pane.remove();
  await ws.dispose();
});

async function openPage(text: string, width = WIDE, path = "Page.md") {
  pane.style.width = `${width}px`;
  await ws.writeOutside(path, text);
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

const view = () => manager.session!.view!;
/** The callouts of a type, as the document has them now. */
const callouts = (type: string) => {
  const found: Callout[] = [];
  forEachCallout(view().state.doc, (c) => void (c.parsed.type === type && found.push(c)));
  return found;
};
const editor = () => pane.querySelector<HTMLElement>(".ProseMirror")!;
const quotes = (type: string) => Array.from(editor().querySelectorAll<HTMLElement>(`blockquote.callout[data-callout="${type}"]`));
const box = (el: Element) => el.getBoundingClientRect();
/** Boxes agree to a pixel. */
const near = (a: number, b: number) => Math.abs(a - b) <= 1;
/** Nothing makes the page wider than its pane. */
const sideways = () => pane.scrollWidth - pane.clientWidth;
/** How many of `boxes` stand in each row, from the top down. */
function rows(boxes: DOMRect[]): number[] {
  const tops: { top: number; count: number }[] = [];
  for (const { top } of boxes) {
    const row = tops.find((r) => near(r.top, top));
    if (row) row.count++;
    else tops.push({ top, count: 1 });
  }
  return tops.sort((a, b) => a.top - b.top).map((r) => r.count);
}

describe("columns stand side by side", () => {
  test.each([2, 3, 4])("%i columns share a top, in order, equally wide, and fill the page's width", async (n) => {
    await openPage(cols(...Array.from({ length: n }, (_, i) => `Column ${i + 1}.`)));
    const boxes = quotes("col").map(box);
    expect(boxes).toHaveLength(n);
    const whole = box(quotes("columns")[0]);
    expect(rows(boxes)).toEqual([n]);
    boxes.forEach((b, i) => {
      expect(near(b.width, boxes[0].width)).toBe(true);
      if (i > 0) expect(b.left).toBeGreaterThan(boxes[i - 1].right + 8);
    });
    expect(near(boxes[0].left, whole.left)).toBe(true);
    expect(near(boxes[n - 1].right, whole.right)).toBe(true);
    expect(sideways()).toBe(0);
  });

  test("their first lines share a top too, also when one starts with a heading or a list", async () => {
    await openPage(cols("Plain text.", "# Heading", "- a list"));
    const tops = quotes("col").map((col) => box(col).top);
    // A column's marker line takes no room: its text starts at its top.
    const firsts = [
      box(quotes("col")[0].querySelector("p")!).top,
      box(quotes("col")[1].querySelector("h1")!).top,
      box(quotes("col")[2].querySelector("li")!).top,
    ];
    firsts.forEach((top, i) => expect(top - tops[i]).toBeLessThanOrEqual(2));
  });

  test("more columns than fit stand in even rows instead of slivers", async () => {
    await openPage(cols(...Array.from({ length: 5 }, (_, i) => `Column ${i + 1}.`)));
    const boxes = quotes("col").map(box);
    expect(rows(boxes)).toEqual([3, 2]);
    for (const b of boxes) expect(near(b.width, boxes[0].width)).toBe(true);
  });

  test.each([2, 3, 5])("%i columns stack on a narrow page, each its full width", async (n) => {
    await openPage(cols(...Array.from({ length: n }, (_, i) => `Column ${i + 1}.`)), NARROW);
    const whole = box(quotes("columns")[0]);
    const boxes = quotes("col").map(box);
    expect(rows(boxes)).toEqual(Array(n).fill(1));
    for (const b of boxes) expect(near(b.width, whole.width)).toBe(true);
    expect(sideways()).toBe(0);
  });

  test("other content of the columns has the full width: text in the header, a paragraph, a plain quote", async () => {
    await openPage("> [!columns]\n> Text in the columns.\n>\n> > [!col]\n> > One.\n>\n> > [!col]\n> > Two.\n>\n> A paragraph.\n>\n> > A plain quote.\n");
    const quote = quotes("columns")[0];
    const whole = box(quote);
    const [header, one, two, paragraph, plain] = Array.from(quote.children).filter((child) => !child.matches(".callout-chrome"));
    expect(header.textContent).toContain("Text in the columns.");
    for (const other of [header, paragraph, plain]) expect(near(box(other).width, whole.width), other.outerHTML).toBe(true);
    expect(near(box(one).top, box(two).top)).toBe(true);
    expect(box(header).bottom).toBeLessThanOrEqual(box(one).top + 1);
    expect(box(paragraph).top).toBeGreaterThanOrEqual(box(two).bottom - 1);
  });

  test("a columns block's own marker line takes no room; a title in the file is shown", async () => {
    await openPage("Above.\n\n> [!columns]\n>\n> > [!col]\n> > One.\n>\n> > [!col] A title\n> > Two.\n");
    const [first, second] = quotes("col");
    expect(box(first).top - box(quotes("columns")[0]).top).toBeLessThanOrEqual(1);
    const title = second.querySelector(".callout-title")!;
    expect(title.textContent).toBe(" A title");
    expect(box(title).height).toBeGreaterThan(8);
  });

  // The row holds the chevron: without it nothing would say what a closed one is.
  test.each<[string, string, string]>([
    ["columns", "> [!columns]-\n>\n> > [!col]\n> > Text.\n", "Columns"],
    ["col", "> [!col]+\n> Text.\n", "Column"],
    ["gallery", "> [!gallery]-\n>\n> ![](a.png)\n", "Photo grid"],
    ["block", "> [!block|amber]-\n>\n> - Text.\n", "Colored block"],
  ])("%s that can be folded keeps its first line, with its name, under the chevron", async (type, text, name) => {
    await openPage(text);
    const quote = quotes(type)[0];
    const header = quote.querySelector<HTMLElement>(":scope > .callout-header")!;
    const chevron = quote.querySelector<HTMLElement>(":scope > .callout-chrome > .callout-fold")!;
    const { content, fontSize } = getComputedStyle(header, "::before");
    expect(content).toBe(`"${name}"`);
    expect(parseFloat(fontSize)).toBeGreaterThan(10);
    expect(box(header).height).toBeGreaterThan(24);
    expect(box(chevron).top).toBeGreaterThanOrEqual(box(header).top);
    expect(box(chevron).bottom).toBeLessThanOrEqual(box(header).bottom);
    if (quote.classList.contains("is-collapsed")) await userEvent.click(chevron);
    const body = Array.from(quote.children).filter((el) => !el.matches(".callout-header, .callout-chrome"));
    for (const el of body) expect(box(el).top, el.outerHTML.slice(0, 80)).toBeGreaterThanOrEqual(box(header).bottom - 1);
  });

  test("columns in a card in a toggle, three levels deep, still stand side by side", async () => {
    await openPage(
      "> [!toggle]+ Trip\n> Text.\n>\n> > [!card|blue]+ Where\n> > Text.\n> >\n> > > [!columns]\n> > >\n> > > > [!col]\n> > > > Left.\n> > >\n> > > > [!col]\n> > > > Right.\n",
    );
    const boxes = quotes("col").map(box);
    expect(rows(boxes)).toEqual([2]);
    expect(near(boxes[0].width, boxes[1].width)).toBe(true);
    expect(boxes[1].right).toBeLessThanOrEqual(box(quotes("card")[0]).right + 1);
  });
});

/** A picture `w`×`h` as a data URL: it loads in the test browser, unlike `relievo://` links. */
function picture(w: number, h: number, hue = 210): string {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d")!;
  c.fillStyle = `hsl(${hue} 60% 60%)`;
  c.fillRect(0, 0, w, h);
  return canvas.toDataURL("image/png");
}

const pictures = () => Array.from(editor().querySelectorAll<HTMLImageElement>(".milkdown-image-inline img.image-inline, .milkdown-image-block .image-wrapper img"));
/** Waits until every picture of the page has loaded or failed, and Crepe has sized it. */
async function picturesSettled() {
  await expect.poll(() => pictures().every((img) => img.complete)).toBe(true);
  await new Promise((r) => setTimeout(r, 50));
}

describe("nothing in a column breaks it or pushes the page sideways", () => {
  const WORD = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft".repeat(2);
  const ADDRESS = `https://example.com/${"a-very-long-path/".repeat(12)}end`;
  const row = (cell: (i: number) => string) => `| ${Array.from({ length: 7 }, (_, i) => cell(i)).join(" | ")} |`;
  const CONTENT: Record<string, () => string> = {
    "a long word": () => WORD,
    "a long word in a heading, a list and a task": () => `# ${WORD}\n\n- ${WORD}\n\n* [ ] ${WORD}`,
    "a long link and a long bare address": () => `[${WORD}](${ADDRESS})\n\n${ADDRESS}`,
    "a long inline code": () => `\`${WORD}\``,
    "a wide table": () => [row((i) => `Heading number ${i + 1}`), row(() => "---"), row(() => WORD)].join("\n"),
    "a code block with long lines": () => `\`\`\`js\nconst address = "${ADDRESS}";\n\`\`\``,
    "a very wide picture": () => `![](${picture(3000, 60)})`,
    "a very tall picture": () => `![](${picture(60, 3000)})`,
    "a picture with a width of its own": () => `![photo|900](${picture(1200, 800)})`,
    "an embed with a long caption": () => `![${WORD}](https://www.youtube.com/watch?v=dQw4w9WgXcQ)`,
    "an embed with a long caption in a line of text": () => `Watch ![${WORD}](https://www.youtube.com/watch?v=dQw4w9WgXcQ) tonight.`,
    "a wikilink with a long name": () => `[[${WORD}]]`,
    "long math": () => `$${"x+".repeat(80)}y$`,
    "a card with a long title": () => `> [!card]+ ${WORD}\n> ${WORD}`,
  };

  /** The parts of `col` that stick out of it, not counting what a box of its own scrolls or clips, or what floats over it: Crepe's handles, the chrome. */
  function sticksOut(col: HTMLElement): string[] {
    const { left, right } = box(col);
    // The look gives a list's mark more room than it is drawn in, for the mouse,
    // and a table's box room for its buttons (page.css): neither is seen.
    const room = (el: Element) => (el.matches(".label-wrapper, .label") ? 5 : el.matches(".table-wrapper") ? 15 : 1);
    const clipped = (el: Element) => {
      for (let up = el.parentElement; up && up !== col; up = up.parentElement) if (getComputedStyle(up).overflowX !== "visible") return true;
      return false;
    };
    return Array.from(col.querySelectorAll<HTMLElement>("*"))
      .filter((el) => box(el).width > 0 && (box(el).right > right + room(el) || box(el).left < left - room(el)))
      .filter((el) => !clipped(el) && getComputedStyle(el).visibility !== "hidden" && !el.closest(".handle, .language-picker, .drag-preview, .callout-chrome"))
      .map((el) => `${el.tagName}.${el.className} ${Math.round(box(el).left - left)}, ${Math.round(box(el).right - right)}`);
  }

  describe.each([
    ["wide", WIDE, [3]],
    ["narrow", NARROW, [1, 1, 1]],
  ])("on a %s page", (_, width, standing) => {
    test.each(Object.keys(CONTENT))("%s", async (what) => {
      await openPage(cols("Short text.", CONTENT[what](), "Short text."), width);
      await picturesSettled();
      const boxes = quotes("col").map(box);
      expect(rows(boxes)).toEqual(standing);
      for (const b of boxes) expect(near(b.width, boxes[0].width)).toBe(true);
      expect(sticksOut(quotes("col")[1])).toEqual([]);
      expect(sideways()).toBe(0);
    });
  });

  // The same, right in the columns or in a grid, outside any column.
  describe.each<[string, (content: string) => string]>([
    ["columns", (content) => `> [!columns]\n>\n${content.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")}\n>\n> > [!col]\n> > Text.\n`],
    ["a photo grid", (content) => `> [!gallery]\n>\n${content.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")}\n`],
  ])("right in %s", (_, page) => {
    test.each(Object.keys(CONTENT))("%s", async (what) => {
      for (const width of [WIDE, NARROW]) {
        await openPage(page(CONTENT[what]()), width, `${width}.md`);
        await picturesSettled();
        const quote = editor().querySelector<HTMLElement>("blockquote.callout")!;
        expect(sticksOut(quote)).toEqual([]);
        expect(sideways()).toBe(0);
      }
    });
  });

  test("a table's words stay whole in a column: the table scrolls instead", async () => {
    await openPage(cols("Text.", "| Item | Price | Count |\n| --- | --- | --- |\n| Museum tickets | 12 | 4 |", "Text."));
    const table = editor().querySelector<HTMLElement>(".milkdown-table-block table.children")!;
    const oneLine = parseFloat(getComputedStyle(editor().querySelector("p")!).lineHeight);
    for (const cell of table.querySelectorAll("th")) expect(box(cell).height).toBeLessThan(2 * oneLine);
    expect(table.scrollWidth).toBeGreaterThan(table.clientWidth);
    // By a person too, not only by a script.
    expect(getComputedStyle(table).overflowX).toBe("auto");
  });

  test("a picture in a column keeps its shape, also when the column gets narrower", async () => {
    await openPage(cols(`![](${picture(600, 400)})`, "Text."));
    await picturesSettled();
    const shape = () => box(pictures()[0]).width / box(pictures()[0]).height;
    expect(shape()).toBeCloseTo(1.5, 1);
    const before = box(pictures()[0]).width;
    pane.style.width = "640px";
    expect(rows(quotes("col").map(box))).toEqual([2]);
    expect(box(pictures()[0]).width).toBeLessThan(before);
    expect(shape()).toBeCloseTo(1.5, 1);
  });
});

const gallery = (...lines: string[]) => ["> [!gallery]", ...lines.map((l) => (l ? `> ${l}` : ">")), ""].join("\n");
const photos = (n: number) => Array.from({ length: n }, (_, i) => `![](${picture(300 + 40 * i, 420 - 30 * i, i * 50)})`);
/** The tiles of the photo grids on the page, in order. */
const tiles = () => Array.from(editor().querySelectorAll<HTMLElement>(".layout-photo"));
/** Where a tile's picture shows: for an image block, without its caption. */
const pictureBox = (tile: Element) => box(tile.querySelector(".image-wrapper") ?? tile);

/** The proportions of what `photos` makes. */
const shapes = (n: number) => Array.from({ length: n }, (_, i) => Math.min(6, (300 + 40 * i) / (420 - 30 * i)));
/** The tiles have the pictures' own proportions, once they are loaded. */
const shaped = async () => {
  await picturesSettled();
  await expect.poll(() => pictures().every((img) => {
    const [tile, own] = [box(img), Math.min(6, Math.max(0.25, img.naturalWidth / img.naturalHeight))];
    return Math.abs(tile.width / tile.height / own - 1) < 0.03;
  })).toBe(true);
};
/** Where the page's text starts and ends. */
const column = () => {
  const { left, right } = box(editor());
  const { paddingLeft, paddingRight } = getComputedStyle(editor());
  return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) };
};
/** The boxes of each row, from the top down. */
const inRows = (boxes: DOMRect[]) => {
  let at = 0;
  return rows(boxes).map((n) => boxes.slice(at, (at += n)));
};

describe("photos stand in a grid", () => {
  // The owner, 2026-12-23: no cropping, rows of equal height that fill the width.
  test.each([
    [2, WIDE],
    [3, WIDE],
    [5, WIDE],
    [7, WIDE],
    [12, WIDE],
    [6, NARROW],
    [9, 640],
  ])("%i photos in a pane %i px wide: whole, in order, equally tall in a row, every row from edge to edge", async (n, width) => {
    await openPage(gallery(...photos(n)), width);
    await shaped();
    const { left, right } = column();
    const boxes = tiles().map(pictureBox);
    for (const row of inRows(boxes)) {
      expect(near(row[0].left, left) && near(row.at(-1)!.right, right)).toBe(true);
      row.forEach((b, i) => {
        expect(near(b.height, row[0].height)).toBe(true);
        if (i > 0) expect(Math.abs(b.left - row[i - 1].right - 8)).toBeLessThan(1);
      });
      // No row is a wall or a strip: the last one neither.
      expect(row[0].height).toBeLessThan((right - left) * 0.8);
      expect(row[0].height).toBeGreaterThan((right - left) * 0.12);
    }
    boxes.forEach((b, i) => expect(Math.abs(b.width / b.height - shapes(n)[i])).toBeLessThan(0.03));
    // The picture is its whole tile.
    tiles().forEach((tile, i) => expect(near(box(tile.querySelector("img.image-inline")!).width, boxes[i].width)).toBe(true));
    // No line of its own above it for the marker.
    expect(boxes[0].top - box(quotes("gallery")[0]).top).toBeLessThanOrEqual(8);
    expect(sideways()).toBe(0);
  });

  test.each([WIDE, NARROW])("one tall photo is three quarters as tall as the text is wide, in the middle; a wide one fills it (%i px)", async (width) => {
    await openPage(gallery(`![](${picture(400, 600)})`), width);
    await shaped();
    const { left, right } = column();
    const [only] = tiles().map(pictureBox);
    expect(Math.abs(only.height - (right - left) * 0.75)).toBeLessThan(2);
    expect(Math.abs(only.left - left - (right - only.right))).toBeLessThan(2);
    await openPage(gallery(`![](${picture(600, 400)})`), width, "Wide.md");
    await shaped();
    const [wide] = tiles().map(pictureBox);
    expect(near(wide.left, left) && near(wide.right, right)).toBe(true);
  });

  test("the same rows whatever the width, also on paper: only their size changes", async () => {
    await openPage(gallery(...photos(8)));
    await shaped();
    const standing = rows(tiles().map(pictureBox));
    for (const width of [640, 700, 900, 1200]) {
      pane.style.width = `${width}px`;
      expect(rows(tiles().map(pictureBox)), `${width}`).toEqual(standing);
    }
    pane.style.width = "816px";
    await commands.emulateMedia({ media: "print" });
    try {
      expect(rows(tiles().map(pictureBox))).toEqual(standing);
      const { left, right } = column();
      for (const row of inRows(tiles().map(pictureBox))) expect(near(row[0].left, left) && near(row.at(-1)!.right, right)).toBe(true);
    } finally {
      await commands.emulateMedia({ media: null });
    }
  });

  test("a page opened again has its rows from the first moment", async () => {
    await openPage(gallery(...photos(5)));
    await shaped();
    const standing = tiles().map(pictureBox).map((b) => Math.round(b.width));
    await openPage("Another.\n", WIDE, "Other.md");
    expect(await manager.open("Page.md")).toBe(true);
    expect(tiles().map(pictureBox).map((b) => Math.round(b.width))).toEqual(standing);
  });

  test("written with blank lines between them, or two on a line, photos stand the same way", async () => {
    const all = photos(5);
    await openPage(gallery(...all));
    await shaped();
    const lines = tiles().map(pictureBox);
    for (const [name, text] of [
      ["Blank.md", gallery(...all.flatMap((p) => ["", p]))],
      ["Pairs.md", gallery(`${all[0]} ${all[1]}`, `${all[2]} ${all[3]} ${all[4]}`)],
    ]) {
      await openPage(text, WIDE, name);
      await shaped();
      tiles().map(pictureBox).forEach((b, i) => expect(near(b.width, lines[i].width) && near(b.height, lines[i].height), `${name} ${i}`).toBe(true));
    }
  });

  test("a width in the file is kept there and not used in the grid; there is no handle to change it", async () => {
    const [a, b, c] = [picture(500, 300), picture(300, 500), picture(400, 400)];
    const text = `${gallery(`![](${a})`, `![photo|300](${b})`, `![|900x20](${c})`)}\n${gallery("", `![photo|300](${b})`, "", `![|900x20](${c})`, "", `![](${a})`)}`;
    await openPage(text);
    await shaped();
    const boxes = tiles().map(pictureBox);
    expect(rows(boxes)).toEqual([3, 3]);
    for (const each of boxes) expect(near(each.height, boxes[0].height)).toBe(true);
    for (const handle of editor().querySelectorAll(".image-resize-handle")) expect(getComputedStyle(handle).display).toBe("none");
    // Outside a grid the width still counts.
    await openPage(`![photo|300](${b})\n`, WIDE, "Alone.md");
    await picturesSettled();
    expect(near(box(pictures()[0]).width, 300)).toBe(true);
  });

  test("a strip, a tower, a picture from the web and an embed stand in rows with the others", async () => {
    const web = `${location.origin}/src-tauri/icons/128x128.png`;
    const forms = [`![](${picture(40, 4000)})`, `![](${picture(4000, 40)})`, `![A view](${web})`, "![A talk with quite a long name](https://youtu.be/dQw4w9WgXcQ)"];
    for (const [name, lines] of [
      ["Lines.md", forms],
      ["Blocks.md", forms.flatMap((f) => ["", f])],
    ] as const) {
      await openPage(gallery(...lines), WIDE, name);
      await shaped();
      for (const row of inRows(tiles().map(pictureBox))) {
        for (const each of row) expect(near(each.height, row[0].height), name).toBe(true);
        expect(row[0].height, name).toBeGreaterThan(60);
        expect(near(row.at(-1)!.right, column().right), name).toBe(true);
      }
      expect(sideways(), name).toBe(0);
    }
  });

  test("an Obsidian picture (`![[…]]`), which the app can't show yet, has a tile with its name", async () => {
    await openPage(gallery(...photos(1), "![[Beach at sunset.jpg|300]]", "![[Brief]]"));
    await shaped();
    const [first, named] = tiles();
    expect(tiles()).toHaveLength(2);
    expect(named.textContent).toContain("Beach at sunset.jpg");
    expect(near(box(named).height, box(first).height)).toBe(true);
    expect(box(named).width / box(named).height).toBeCloseTo(1.5, 1);
  });

  test("a title and other text in the grid show on lines of their own, and nothing in it is hidden", async () => {
    const [a, b, c] = photos(3);
    await openPage(`> [!gallery] Our trip\n> ${a}\n> ${b}\n> In the evening\n> ${c}\n>\n> - a list\n`);
    await picturesSettled();
    const lineOf = (text: string) => {
      const range = document.createRange();
      const walker = document.createTreeWalker(editor(), NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent!.includes(text)) range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const [one, two, three] = tiles().map(box);
    expect(near(one.top, two.top)).toBe(true);
    expect(lineOf("Our trip").bottom).toBeLessThanOrEqual(one.top + 1);
    expect(lineOf("In the evening").top).toBeGreaterThanOrEqual(one.bottom);
    expect(lineOf("In the evening").height).toBeGreaterThan(8);
    expect(three.top).toBeGreaterThanOrEqual(lineOf("In the evening").bottom - 1);
    expect(lineOf("a list").top).toBeGreaterThanOrEqual(three.bottom);
  });

  test("a photo that is selected, so that a key would remove it, shows it", async () => {
    await openPage(`${gallery(...photos(2))}\n${gallery("", ...photos(1), "", ...photos(1))}`);
    await picturesSettled();
    for (const tile of tiles()) {
      const ring = () => getComputedStyle(tile.querySelector(".image-wrapper") ?? tile);
      expect(ring().outlineStyle).toBe("none");
      await userEvent.click(tile);
      expect([ring().outlineStyle, ring().outlineWidth]).toEqual(["solid", "2px"]);
    }
  });

  test("text a file has right after a photo is written on in place, and the photo keeps its tile", async () => {
    await openPage(gallery(...photos(3).map((photo, i) => (i === 2 ? `${photo}E` : photo))));
    await picturesSettled();
    const before = tiles().map(box);
    const [grid] = callouts("gallery");
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, grid.headerEnd)));
    await userEvent.keyboard("vening");
    expect(tiles().map((t) => box(t).width)).toEqual(before.map((b) => b.width));
    expect(tiles().map((t) => box(t).top)).toEqual(before.map((b) => b.top));
    expect(await manager.closeCurrent()).toBe(true);
    expect((await ws.read("Page.md")).endsWith(")Evening\n")).toBe(true);
  });

  test("a grid in a card in a toggle, and one in a column, keep to their own width", async () => {
    const nested = photos(4).map((p) => `> > > ${p}`).join("\n");
    await openPage(`> [!toggle]+ Trip\n> > [!card|blue]+ Beach\n> > > [!gallery]\n${nested}\n`);
    await shaped();
    for (const row of inRows(tiles().map(box))) expect(row.at(-1)!.right).toBeLessThanOrEqual(box(quotes("card")[0]).right + 1);
    await openPage(cols(`> [!gallery]\n${photos(4).map((p) => `> ${p}`).join("\n")}`, "Text."), WIDE, "Column.md");
    await shaped();
    for (const row of inRows(tiles().map(box))) expect(near(row.at(-1)!.right, box(quotes("col")[0]).right)).toBe(true);
    expect(rows(quotes("col").map(box))).toEqual([2]);
  });

  test("looking at columns and grids writes nothing", async () => {
    await openPage(`${cols("Left.", "Right.")}\n${gallery(...photos(3), "", ...photos(1))}`);
    await picturesSettled();
    pane.style.width = `${NARROW}px`;
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
  });
});

describe("a picture that isn't there shows as missing", () => {
  /** The place of each picture on the page that says it is missing, and what it says. */
  const missing = () =>
    Array.from(editor().querySelectorAll<HTMLElement>("[data-missing-picture]")).map((el) => {
      const drawn = getComputedStyle(el.querySelector(":scope > .image-wrapper") ?? el, "::before");
      expect(drawn.display).not.toBe("none");
      return drawn.content.replace(/^"|"$/g, "");
    });
  const settled = async (n: number) => {
    await expect.poll(() => editor().querySelectorAll("[data-missing-picture]").length).toBe(n);
    await picturesSettled();
  };

  test("in a grid, by its name, in a tile like the others; the picture that is there says nothing", async () => {
    const text = gallery(...photos(1), "![Our street](Trip/_assets/My%20photo%20%231.jpg)", "![|300](./gone.png)");
    await openPage(text);
    await settled(2);
    expect(missing()).toEqual(["The picture “My photo #1.jpg” isn't there", "The picture “gone.png” isn't there"]);
    const boxes = tiles().map(box);
    expect(rows(boxes)).toEqual([3]);
    for (const each of boxes) expect(near(each.height, boxes[0].height)).toBe(true);
    // The browser's own sign for a broken picture doesn't show too.
    for (const tile of tiles().slice(1)) expect(getComputedStyle(tile.querySelector("img.image-inline")!).display).toBe("none");
    // It is only a look.
    expect(manager.session!.currentMarkdown()).toBe(text);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
  });

  test("in a grid with blank lines, and in a column, on its own or in text", async () => {
    await openPage(`${gallery("", "![A caption](Trip/a.jpg)", "", ...photos(1))}\n${cols("\n![](Trip/b.jpg)", "An icon ![](c.png) in text.", "Text.")}`);
    await settled(3);
    expect(missing()).toEqual(["The picture “a.jpg” isn't there", "The picture “b.jpg” isn't there", "The picture “c.png” isn't there"]);
    const [tile, there] = tiles().map(pictureBox);
    expect(near(tile.height, there.height)).toBe(true);
    // The one in a column is a box that can be seen, inside its column.
    const inColumn = quotes("col")[0].querySelector(".image-wrapper")!;
    expect(box(inColumn).height).toBeGreaterThan(40);
    expect(box(inColumn).width).toBeLessThanOrEqual(box(quotes("col")[0]).width + 1);
    expect(sideways()).toBe(0);
  });

  test("a picture from the web that can't be loaded names its site", async () => {
    await openPage(gallery("![A view](http://localhost:1/pictures/view.jpg)"));
    await settled(1);
    expect(missing()).toEqual(["The picture from localhost can't be loaded"]);
  });

  test("once the picture is there, it shows", async () => {
    await openPage(gallery("![](Trip/a.jpg)", ...photos(1)));
    await settled(1);
    // As when the file arrives and the page asks for it again.
    pictures()[0].src = picture(300, 200);
    await settled(0);
    expect(getComputedStyle(pictures()[0]).display).not.toBe("none");
  });

  test("in a card too, as a low box, as outside blocks", async () => {
    await openPage("![](Trip/a.jpg)\n\n> [!card]+ C\n>\n> ![](Trip/b.jpg)\n");
    await settled(2);
    expect(missing()).toEqual(["The picture “a.jpg” isn't there", "The picture “b.jpg” isn't there"]);
    const [outside, inside] = Array.from(editor().querySelectorAll(".image-wrapper"), box);
    expect(near(inside.height, outside.height)).toBe(true);
    expect(inside.height).toBeLessThan(80);
  });

  test("one the app stays out of is said to be that, not missing", async () => {
    manager.setListing([], ["Code"]);
    await openPage("> [!card]+ C\n>\n> ![](./Code/app/a%20b.png)\n>\n> ![](./Gone/c.png)\n");
    await settled(2);
    expect(missing()).toEqual(["The app stays out of “a b.png” (.notebookignore)", "The picture “c.png” isn't there"]);
  });
});

/** The caret (or a selection) put at `from` (to `to`), the way ProseMirror has it. */
function select(from: number, to = from) {
  view().focus();
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from, to)));
}
/** Right before each photo of the page's grids. */
function photoPlaces(): number[] {
  const found: number[] = [];
  view().state.doc.descendants((node, pos) => {
    if (node.type.name === "image" || node.type.name === "image-block") found.push(pos);
  });
  return found;
}
/** Closes the page (saving it) and gives its file's text. */
async function saved(path = "Page.md") {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
}

describe("a photo removed takes its line with it", () => {
  // Without that a grid kept an empty line, which the file writes `&#xA;`.
  const LINES = ["Before.", "", "> [!gallery]", "> ![](a.jpg)", "> ![](b.jpg)", "> ![](c.jpg)", "", "After.", ""];
  const without = (...gone: string[]) => LINES.filter((line) => !gone.some((name) => line.includes(name))).join("\n");
  const NAMES = ["a.jpg", "b.jpg", "c.jpg"];

  describe.each([0, 1, 2])("photo %i of three", (i) => {
    test.each<[string, () => Promise<void> | void]>([
      ["Backspace after it", async () => (select(photoPlaces()[i] + 1), await userEvent.keyboard("{Backspace}"))],
      ["Delete before it", async () => (select(photoPlaces()[i]), await userEvent.keyboard("{Delete}"))],
      ["a click on it and Backspace", async () => (await userEvent.click(tiles()[i]), await userEvent.keyboard("{Backspace}"))],
      ["a click on it and Delete", async () => (await userEvent.click(tiles()[i]), await userEvent.keyboard("{Delete}"))],
      ["a click on it and cut", async () => (await userEvent.click(tiles()[i]), await userEvent.cut())],
    ])("%s", async (_, remove) => {
      await openPage(LINES.join("\n"));
      await remove();
      expect(tiles()).toHaveLength(2);
      expect(await saved()).toBe(without(NAMES[i]));
    });
  });

  test("one undo brings it back with its line", async () => {
    await openPage(LINES.join("\n"));
    await userEvent.click(tiles()[1]);
    await userEvent.keyboard("{Backspace}");
    expect(tiles()).toHaveLength(2);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(tiles()).toHaveLength(3);
    expect(manager.session!.currentMarkdown()).toBe(LINES.join("\n"));
    await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    expect(await saved()).toBe(without("b.jpg"));
  });

  test("two photos selected and deleted, and all three one after another", async () => {
    await openPage(LINES.join("\n"));
    const [a, b] = photoPlaces();
    select(a, b + 1);
    await userEvent.keyboard("{Backspace}");
    expect(await saved()).toBe(without("a.jpg", "b.jpg"));
    await openPage(LINES.join("\n"), WIDE, "Three.md");
    for (let left = 3; left > 0; left--) {
      expect(tiles()).toHaveLength(left);
      // (The tile says the name of its picture now, not of the one before.)
      await new Promise((r) => setTimeout(r, 100));
      await userEvent.click(tiles()[0]);
      await userEvent.keyboard("{Backspace}");
    }
    expect(await saved("Three.md")).toBe(without(...NAMES));
  });

  test("a photo moved out of the grid leaves no line behind", async () => {
    await openPage(LINES.join("\n"));
    const at = photoPlaces()[1];
    const photo = view().state.doc.nodeAt(at)!;
    // What a drop does: the photo goes from its place and lands in the text.
    await userEvent.click(editor().querySelector("p")!);
    const tr = view().state.tr.delete(at, at + 1);
    view().dispatch(tr.insert(1, photo).setMeta("uiEvent", "drop"));
    expect(await saved()).toBe(without("b.jpg").replace("Before.", "![](b.jpg)Before."));
  });

  test.each<[string, string, string]>([
    ["a grid with a title", "> [!gallery] Trip\n> ![](a.jpg)\n> ![](b.jpg)\n", "> [!gallery] Trip\n> ![](b.jpg)\n"],
    ["a title ended with spaces", "> [!gallery] Trip  \n> ![](a.jpg)\n> ![](b.jpg)\n", "> [!gallery] Trip  \n> ![](b.jpg)\n"],
    ["the only photo", "> [!gallery]\n> ![](a.jpg)\n", "> [!gallery]\n"],
    ["the only photo under a title", "> [!gallery] Trip\n> ![](a.jpg)\n", "> [!gallery] Trip\n"],
    ["lines after a blank one", "> [!gallery]\n>\n> ![](a.jpg)\n> ![](b.jpg)\n> ![](c.jpg)\n", "> [!gallery]\n>\n> ![](b.jpg)\n> ![](c.jpg)\n"],
    ["blank lines between", "> [!gallery]\n>\n> ![](a.jpg)\n>\n> ![](b.jpg)\n", "> [!gallery]\n>\n> ![](b.jpg)\n"],
    ["text on the next line", "> [!gallery]\n> ![](a.jpg)\n> Evening\n", "> [!gallery]\n> Evening\n"],
  ])("the first photo of %s", async (_, text, expected) => {
    await openPage(text);
    await userEvent.click(tiles()[0]);
    await userEvent.keyboard("{Backspace}");
    expect(await saved()).toBe(expected);
  });

  test("text typed where the only photo was goes below the grid, not into its title", async () => {
    await openPage("> [!gallery] Trip\n> ![](a.jpg)\n");
    select(photoPlaces()[0] + 1);
    await userEvent.keyboard("{Backspace}Soon.");
    expect(await saved()).toBe("> [!gallery] Trip\n\nSoon.\n");
  });

  test("every photo of a paragraph of its own: the paragraph goes too", async () => {
    await openPage("> [!gallery]\n>\n> ![](a.jpg)\n> ![](b.jpg)\n>\n> Text.\n");
    const [a, b] = photoPlaces();
    select(a, b + 1);
    await userEvent.keyboard("{Backspace}");
    expect(await saved()).toBe("> [!gallery]\n>\n> Text.\n");
  });

  test("Enter between two photos leaves the grid as it is, for a line below it", async () => {
    await openPage(LINES.join("\n"));
    select(photoPlaces()[0] + 1);
    await userEvent.keyboard("{Enter}");
    expect(tiles()).toHaveLength(3);
    expect(await saved()).toBe(LINES.join("\n"));
  });

  test.each([
    ["on lines", "> [!gallery]\n> ![](a.jpg)\n> ![](b.jpg)\n"],
    ["on lines after a blank one", "> [!gallery]\n>\n> ![](a.jpg)\n> ![](b.jpg)\n"],
  ])("Enter after the last photo, %s, leaves the grid", async (_, text) => {
    await openPage(`${text}\nAfter.\n`);
    select(photoPlaces()[1] + 1);
    await userEvent.keyboard("{Enter}Text.");
    expect(await saved()).toBe(`${text}\nText.\n\nAfter.\n`);
  });

  test("a picture pasted or dropped into a grid is one more tile", async () => {
    const file = () => new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0))], "x.png", { type: "image/png" });
    const data = new DataTransfer();
    data.items.add(file());
    await openPage(LINES.join("\n"));
    select(photoPlaces()[2] + 1);
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await expect.poll(() => tiles().length).toBe(4);
    const { left, top } = box(tiles()[1]);
    view().dom.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: left + 10, clientY: top + 10 }));
    await expect.poll(() => tiles().length).toBe(5);
    // Pasted, on the line below the last one, as "Add photos" puts it; let go, where the bar was.
    const text = await saved();
    expect(text).toContain("> ![](c.jpg)\n> ![](./Page/_assets/x.png)\n");
    expect(text).toContain("> ![](a.jpg)\n> ![](./Page/_assets/x%20%282%29.png)\n> ![](b.jpg)\n");
  });

  test("Shift+Enter after a photo, and a line's text deleted, leave nothing FORMAT doesn't know", async () => {
    await openPage(LINES.join("\n"));
    select(photoPlaces()[0] + 1);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}Evening");
    const text = await saved();
    expect(text).not.toMatch(/&#|<br/);
    expect(text).toContain("Evening");
    await openPage("> [!gallery]\n> ![](a.jpg)\n> Hi\n> ![](b.jpg)\n", WIDE, "Text.md");
    select(photoPlaces()[1] - 1);
    await userEvent.keyboard("{Backspace}{Backspace}");
    expect(await saved("Text.md")).toBe("> [!gallery]\n> ![](a.jpg)\n> ![](b.jpg)\n");
  });

  test("photos taken out from both sides of the last ones, and a line of spaces, leave no line", async () => {
    await openPage("> [!gallery]\n> ![](a.jpg)\n> ![](b.jpg)\n> ![](c.jpg)\n> ![](d.jpg)\n");
    // Both in one step: two empty lines at the end, one of them last.
    const [, b, c, d] = photoPlaces();
    view().dispatch(view().state.tr.delete(d, d + 1).delete(c, c + 1));
    expect(callouts("gallery")[0].header.lastChild!.type.name).toBe("image");
    // A space left where a photo was.
    view().dispatch(view().state.tr.insertText(" ", b, b + 1));
    expect(callouts("gallery")[0].header.childCount).toBe(3);
    expect(manager.session!.currentMarkdown()).toBe("> [!gallery]\n> ![](a.jpg)\n");
  });

  test("a line of the file that holds only a non-breaking space stays", async () => {
    const text = "> [!gallery]\n> ![](a.jpg)\n> \u00a0\n> ![](b.jpg)\n> ![](c.jpg)\n";
    await openPage(text);
    await userEvent.click(tiles()[2]);
    await userEvent.keyboard("{Backspace}");
    expect(await saved()).toBe(text.replace("> ![](c.jpg)\n", ""));
  });

  test("typing elsewhere on the page changes no grid", async () => {
    await openPage(LINES.join("\n"));
    const key = photoPlaces();
    select(1);
    await userEvent.keyboard("Now ");
    expect(photoPlaces()).toEqual(key.map((pos) => pos + 4));
    expect(await saved()).toBe(LINES.join("\n").replace("Before.", "Now Before."));
  });
});

/** Presses the `n`th button of a kind with the real mouse. */
async function press(kind: "add-column" | "delete-column" | "add-photo", n = 0) {
  const button = editor().querySelectorAll<HTMLElement>(`button.callout-${kind}`)[n];
  await userEvent.hover(button.closest("blockquote")!);
  await userEvent.click(button);
}
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");

describe("Add column", () => {
  const PAGE = `Before.\n\n${cols("Left.", "Right.")}\nAfter.\n`;

  test("puts a column after the last one, with the caret on its body line; the file gets FORMAT's form", async () => {
    await openPage(PAGE);
    await press("add-column");
    expect(rows(quotes("col").map(box))).toEqual([3]);
    // Typed at once: it is the column's text, not its title.
    await userEvent.keyboard("New.");
    expect(await saved()).toBe(PAGE.replace("> > Right.\n", "> > Right.\n>\n> > [!col]\n> > New.\n"));
  });

  test("a column left empty is written as its marker alone, and reads back as an empty column", async () => {
    await openPage(PAGE);
    await press("add-column");
    const expected = PAGE.replace("> > Right.\n", "> > Right.\n>\n> > [!col]\n");
    expect(await saved()).toBe(expected);
    expect(await manager.open("Page.md")).toBe(true);
    expect(rows(quotes("col").map(box))).toEqual([3]);
    // It can be seen, and a click in it types in it.
    expect(box(quotes("col")[2]).height).toBeGreaterThan(20);
  });

  // A title there would be text Obsidian's snippet hides.
  test.each<[string, string, string]>([
    ["a column", `${cols("One.").trimEnd()}\n>\n> > [!col]\n`, `${cols("One.").trimEnd()}\n>\n> > [!col]\n> > Later.\n`],
    ["a photo grid", "> [!gallery]\n", "> [!gallery]\n\nLater.\n"],
    ["columns", "> [!columns]\n", "> [!columns]\n> Later.\n"],
  ])("typing in %s the file has empty makes text (below a grid), not a title", async (_, text, expected) => {
    await openPage(text);
    const empty = [...callouts("col"), ...callouts("columns"), ...callouts("gallery")].find((c) => c.node.childCount === 1 && c.header.childCount === 1)!;
    select(empty.titleFrom);
    await userEvent.keyboard("Later.");
    expect(manager.session!.currentMarkdown()).toBe(expected);
    await undo();
    expect(manager.session!.currentMarkdown()).toBe(text);
    await userEvent.keyboard("Later.");
    expect(await saved()).toBe(expected);
  });

  test.each<[string, string]>([
    ["a photo grid", "> [!gallery] Trip\n"],
    ["a column", "> [!columns]\n>\n> > [!col] A title\n"],
  ])("a title deleted from %s and brought back by undo is a title again", async (_, text) => {
    await openPage(text);
    const titled = [...callouts("col"), ...callouts("gallery")][0];
    select(titled.titleFrom, titled.titleTo);
    await userEvent.keyboard("{Backspace}");
    // (The space after the marker stays, view.ts.)
    expect(manager.session!.currentMarkdown().replace(/ $/m, "")).toBe(text.replace(/ (Trip|A title)/, ""));
    await undo();
    expect(manager.session!.currentMarkdown()).toBe(text);
    // Typed over a title that was there, too, once it is gone and back.
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(text);
  });

  test("an empty column says so, the same when the page is opened again, until there is text in it", async () => {
    await openPage(PAGE);
    await press("add-column");
    const hint = () => {
      const { content, opacity, fontSize } = getComputedStyle(quotes("col")[2].querySelector(".callout-header")!, "::before");
      return { content, opacity, fontSize };
    };
    const made = hint();
    expect(made.content).toBe('"Empty column"');
    const text = await saved();
    expect(text).not.toContain("Empty column");
    expect(await manager.open("Page.md")).toBe(true);
    expect(hint()).toEqual(made);
    select(callouts("col")[2].titleFrom);
    await userEvent.keyboard("N");
    expect(hint().content).not.toContain("Empty");
    expect(await saved()).toBe(text.replace(/\[!col\]\n(?=\nAfter)/, "[!col]\n> > N\n"));
  });

  // What is typed there is a line like any other, not a piece of the marker's paragraph.
  test.each<[string, string, string]>([
    ["a column", `${cols("One.").trimEnd()}\n>\n> > [!col]\n`, `${cols("One.").trimEnd()}\n>\n> > [!col]\n> >\n> > - milk\n`],
    ["a colored block", "> [!block|amber]\n", "> [!block|amber]\n>\n> - milk\n"],
  ])("a list can be typed in %s the file has empty", async (_, text, expected) => {
    await openPage(text);
    const empty = [...callouts("col"), ...callouts("block")].find((c) => c.node.childCount === 1 && c.header.childCount === 1)!;
    select(empty.titleFrom);
    await userEvent.keyboard("- ");
    // Milkdown puts the caret into a new list a frame later.
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("milk");
    expect(await saved()).toBe(expected);
  });

  test("one undo takes it back, what was typed right before it stays, and what is typed right after goes on its own", async () => {
    await openPage(PAGE);
    const [, right] = callouts("col");
    select(right.headerEnd);
    await userEvent.keyboard("!!");
    await press("add-column");
    await userEvent.keyboard("New");
    await undo();
    expect(quotes("col")).toHaveLength(3);
    expect(quotes("col")[2].textContent).not.toContain("New");
    await undo();
    expect(quotes("col")).toHaveLength(2);
    expect(await saved()).toBe(PAGE.replace("Right.", "Right.!!"));
  });

  test.each<[string, string, string]>([
    ["columns with no column yet", "> [!columns]\n", "> [!columns]\n>\n> > [!col]\n> > x\n"],
    ["columns with text after the last one", "> [!columns]\n>\n> > [!col]\n> > One.\n>\n> Text.\n", "> [!columns]\n>\n> > [!col]\n> > One.\n>\n> > [!col]\n> > x\n>\n> Text.\n"],
    ["columns written with no blank lines", "> [!columns]\n> > [!col]\n> > One.\n", "> [!columns]\n> > [!col]\n> > One.\n>\n> > [!col]\n> > x\n"],
    ["a marker in other letters", "> [!COLUMNS] Trip\n>\n> > [!Col|a]\n> > One.\n", "> [!COLUMNS] Trip\n>\n> > [!Col|a]\n> > One.\n>\n> > [!col]\n> > x\n"],
    [
      "columns in a card in a toggle",
      "> [!toggle]+ T\n> > [!card]+ C\n> > > [!columns]\n> > >\n> > > > [!col]\n> > > > One.\n",
      "> [!toggle]+ T\n> > [!card]+ C\n> > > [!columns]\n> > >\n> > > > [!col]\n> > > > One.\n> > >\n> > > > [!col]\n> > > > x\n",
    ],
  ])("in %s", async (_, text, expected) => {
    await openPage(text);
    await press("add-column");
    await userEvent.keyboard("x");
    expect(await saved()).toBe(expected);
  });
});

describe("the buttons", () => {
  test.each([
    ["wide", WIDE],
    ["narrow", NARROW],
  ])("cover no text and don't push a %s page sideways; a grid's is on its last tile of the first row", async (_, width) => {
    const long = "Text long enough to fill a line of the column to its very end, and then some more of it.";
    await openPage(`${cols(long, long, long)}\n${gallery(...photos(6))}\n> [!card]+ C\n>\n> > [!columns]\n> >\n> > > [!col]\n> > > ${long}\n`, width);
    await picturesSettled();
    const overlap = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const lines = quotes("col").flatMap((col) => {
      const range = document.createRange();
      range.selectNodeContents(col.querySelector(".callout-header")!);
      return Array.from(range.getClientRects()).filter((r) => r.width > 1);
    });
    const buttons = (kind: string) => Array.from(editor().querySelectorAll(`.callout-${kind}`)).map(box);
    const all = [...buttons("add-column"), ...buttons("delete-column")];
    expect(all).toHaveLength(6);
    for (const [i, b] of all.entries()) {
      expect(b.width).toBeGreaterThanOrEqual(18);
      expect(lines.some((line) => overlap(b, line))).toBe(false);
      expect(all.slice(i + 1).some((other) => overlap(b, other))).toBe(false);
    }
    const [photo] = buttons("add-photo");
    const tile = inRows(tiles().map(box))[0].at(-1)!;
    expect(photo.left > tile.left && photo.right < tile.right && photo.top > tile.top && photo.bottom < tile.bottom).toBe(true);
    expect(sideways()).toBe(0);
  });

  // Every block with a title or a first line that goes on past its right end.
  test.each<[string, string]>([
    ["a card", "> [!card]+ LONG\n> LONG\n"],
    ["a card with no sign", "> [!card] LONG\n>\n> LONG\n"],
    ["a toggle in a card", "> [!card]+ A\n>\n> > [!toggle]- LONG\n"],
    ["one of Obsidian's types", "> [!note]- LONG\n"],
    ["a title over a setext underline", "> [!note] LONG\n> ---\n> Body\n"],
    ["a colored block", "> [!block|amber]\n> LONG\n"],
    ["a colored block with a line of its own", "> [!block|amber]\n>\n> LONG\n"],
    ["a colored block that starts with a heading", "> [!block|amber]\n>\n> ## LONG\n"],
    ["a colored block with a title", "> [!block|amber] LONG\n> LONG\n"],
    ["a photo grid with a title that folds", "> [!gallery]- LONG\n> ![](a.png)\n"],
    ["columns with a title that fold", "> [!columns]+ LONG\n>\n> > [!col]\n> > LONG\n"],
    ["a column with a title that folds", "> [!columns]\n>\n> > [!col]+ LONG\n> > LONG\n"],
  ])("nothing of the chrome lies on the text of %s, and the text has the whole width past the first line", async (_, text) => {
    for (const width of [WIDE, 640]) {
      // It can be broken after any letter: a line of it ends where its room does.
      await openPage(text.replaceAll("LONG", "字".repeat(130)), width);
      const lines: { line: DOMRect; of: string }[] = [];
      const walker = document.createTreeWalker(editor(), NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (walker.currentNode.parentElement!.closest(".callout-chrome, .verbatim-callout")) continue;
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        for (const line of range.getClientRects()) if (line.width > 1) lines.push({ line, of: walker.currentNode.textContent!.slice(0, 20) });
      }
      expect(lines.length).toBeGreaterThan(1);
      for (const part of editor().querySelectorAll(".callout-chrome > *")) {
        const b = box(part);
        const on = lines.filter(({ line }) => Math.min(b.right, line.right) - Math.max(b.left, line.left) > 0.5 && Math.min(b.bottom, line.bottom) - Math.max(b.top, line.top) > 0.5);
        expect(on, `${width}: ${part.className} lies on text`).toEqual([]);
      }
      // Only a block's first line gives way: its second one goes to the block's end.
      const quote = quotes("col")[0] ?? Array.from(editor().querySelectorAll<HTMLElement>("blockquote.callout")).at(-1)!;
      const { paddingRight, borderRightWidth } = getComputedStyle(quote);
      const end = box(quote).right - parseFloat(paddingRight) - parseFloat(borderRightWidth) - (quote.dataset.callout === "gallery" ? 8 : 0);
      const own = lines.filter(({ line, of }) => of.includes("字") && line.right > box(quote).left && line.top >= box(quote).top).map(({ line }) => line);
      expect(end - own[1].right).toBeLessThan(own[1].height * 1.3);
      expect(sideways()).toBe(0);
      expect(await manager.closeCurrent()).toBe(true);
    }
  });

  // Narrower than a window can be made now (docs/look.md, "Room").
  test("in a very narrow block the title starts next to its chevron, not under it", async () => {
    await openPage("> [!card|blue]+ Main focus\n> Body\n>\n> > [!toggle]- Packing\n> > - One\n", 300);
    // A title too wide for the first line with the buttons' room taken off it, and narrow enough without.
    const toggle = quotes("toggle")[0].querySelector<HTMLElement>(":scope > .callout-header")!;
    expect(box(toggle).width).toBeLessThan(80);
    for (const quote of editor().querySelectorAll("blockquote.callout")) {
      const range = document.createRange();
      const title = quote.querySelector(":scope > .callout-header .callout-title")!.firstChild as Text;
      // Past the space after the marker, which stays on the first line whatever the words do.
      range.setStart(title, 1);
      range.setEnd(title, 2);
      const chevron = box(quote.querySelector(":scope > .callout-chrome > .callout-fold")!);
      const [line] = Array.from(range.getClientRects()).filter((r) => r.width > 1);
      expect(Math.abs((line.top + line.bottom) / 2 - (chevron.top + chevron.bottom) / 2)).toBeLessThan(4);
    }
  });

  test("the menu's button has the same plate as the others beside it, so that it shows over a photo", async () => {
    await openPage(`${gallery("a.png", "b.png")}\n${cols("One.", "Two.")}`);
    for (const type of ["gallery", "columns"]) {
      const chrome = quotes(type)[0].querySelector(":scope > .callout-chrome")!;
      const [button, menu] = [chrome.querySelector(".callout-layout-button")!, chrome.querySelector(".callout-menu-button")!];
      const look = (el: Element) => {
        const { backgroundColor, boxShadow, width, height } = getComputedStyle(el);
        return { backgroundColor, boxShadow, width, height };
      };
      expect(look(menu), type).toEqual(look(button));
      expect(near(box(menu).left, box(button).left) || near(box(menu).top, box(button).top), type).toBe(true);
    }
  });

  test("with only 24 px beside the page's text they stay on the page, and cover no text", async () => {
    // As the app has it in a narrow window.
    pane.style.setProperty("--page-right", "24px");
    const style = document.createElement("style");
    style.textContent = ".editor-pane .page, .editor-pane .milkdown .ProseMirror { padding-left: 24px; padding-right: 24px } .editor-pane .page { padding: 0 }";
    document.head.append(style);
    try {
      await openPage(cols("One.", "Two."), 640);
      const right = box(editor()).right;
      for (const button of editor().querySelectorAll(".callout-chrome > button")) expect(box(button).right, button.className).toBeLessThanOrEqual(right);
      const own = Array.from(quotes("columns")[0].querySelectorAll(":scope > .callout-chrome > button"), box);
      for (const col of quotes("col")) {
        const its = box(col.querySelector(".callout-delete-column")!);
        for (const b of own) expect(b.top >= its.bottom || b.bottom <= its.top || b.left >= its.right).toBe(true);
      }
      for (const b of own) expect(b.left).toBeGreaterThanOrEqual(box(quotes("columns")[0]).right);
      expect(sideways()).toBe(0);
    } finally {
      style.remove();
    }
  });

  test("show while the pointer is over their block, and not before", async () => {
    await openPage(`Text.\n\n${cols("One.", "Two.")}`);
    const shown = () => Array.from(editor().querySelectorAll(".callout-layout-button"), (b) => getComputedStyle(b).opacity);
    await userEvent.hover(editor().querySelector("p")!);
    expect(shown()).toEqual(["0", "0", "0"]);
    await userEvent.hover(quotes("col")[1]);
    expect(shown()).toEqual(["1", "0", "1"]);
  });
});

// The owner, 2026-12-23: taking a column away never takes its content away.
describe("Remove column", () => {
  const PAGE = `Before.\n\n${cols("One.", "Two.\n\n- a list", "Three.")}\nAfter.\n`;

  test.each<[number, string[]]>([
    [0, ["One.\n\nTwo.\n\n- a list", "Three."]],
    [1, ["One.\n\nTwo.\n\n- a list", "Three."]],
    [2, ["One.", "Two.\n\n- a list\n\nThree."]],
  ])("column %i: what is in it goes to the one beside it, with the caret at its start", async (i, bodies) => {
    await openPage(PAGE);
    await press("delete-column", i);
    expect(rows(quotes("col").map(box))).toEqual([2]);
    const expected = `Before.\n\n${cols(...bodies)}\nAfter.\n`;
    expect(manager.session!.currentMarkdown()).toBe(expected);
    await userEvent.keyboard("x");
    expect(manager.session!.currentMarkdown()).toBe(expected.replace(["One.", "Two.", "Three."][i], `x${["One.", "Two.", "Three."][i]}`));
    expect((await saved()).replace("x", "")).toBe(expected);
  });

  test("one undo brings it back as it was, with what was typed in it right before", async () => {
    await openPage(PAGE);
    select(callouts("col")[1].headerEnd);
    await userEvent.keyboard("!!");
    await press("delete-column", 1);
    await undo();
    expect(manager.session!.currentMarkdown()).toBe(PAGE.replace("Two.", "Two.!!"));
    await undo();
    await undo();
    expect(manager.session!.currentMarkdown()).toBe(PAGE);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(PAGE);
  });

  test.each<[string, string, number, string]>([
    ["one of two: one is left, so what is in both stands on the page", `Before.\n\n${cols("One.", "Two.\n\n- a list")}\nAfter.\n`, 0, "Before.\n\nOne.\n\nTwo.\n\n- a list\n\nAfter.\n"],
    ["the only one there is", cols("One."), 0, "One.\n"],
    ["of two, when the columns have a title and hold more", "> [!columns] Trip\n>\n> > [!col]\n> > One.\n>\n> > [!col]\n> > Two.\n>\n> Text.\n", 1, "Trip\n\nOne.\n\nTwo.\n\nText.\n"],
    ["of two in a card", "> [!card]+ C\n>\n> > [!columns]\n> >\n> > > [!col]\n> > > One.\n> >\n> > > [!col]\n> > > ![](a.png)\n", 0, "> [!card]+ C\n>\n> One.\n>\n> ![](a.png)\n"],
    ["an empty one of three just goes", cols("One.", "", "Three."), 1, cols("One.", "Three.")],
    ["one beside an empty one takes its place", cols("One.", "", "Three."), 2, cols("One.", "Three.")],
    ["one with a title: the title is a line now", "> [!columns]\n>\n> > [!col] Left\n> > One.\n>\n> > [!col]\n> > Two.\n>\n> > [!col]\n> > Three.\n", 0, cols("Left\n\nOne.\n\nTwo.", "Three.")],
    ["a heading and a table go along", cols("One.", "## Two\n\n| A |\n| - |\n| 1 |", "Three."), 1, cols("One.\n\n## Two\n\n| A |\n| - |\n| 1 |", "Three.")],
  ])("%s", async (_, text, nth, expected) => {
    await openPage(text);
    await press("delete-column", nth);
    expect(await saved()).toBe(expected);
  });

  test("its button is in the column's own corner, clear of the next one, and shows which column it means", async () => {
    await openPage(cols("## One", "## Two", "## Three"));
    const [one, two] = quotes("col");
    await userEvent.hover(one);
    const x = one.querySelector<HTMLElement>(".callout-delete-column")!;
    expect(x.getAttribute("aria-label")).toBe("Remove column, keep its content");
    expect(box(x).right).toBeLessThanOrEqual(box(one).right + 1);
    expect(box(two).left - box(x).right).toBeGreaterThan(20);
    expect(getComputedStyle(one).outlineStyle).toBe("none");
    await userEvent.hover(x);
    expect(getComputedStyle(one).outlineStyle).toBe("solid");
    expect(getComputedStyle(two).outlineStyle).toBe("none");
  });

  test("a `[!col]` that stands in no columns has no such button", async () => {
    await openPage("> [!col]\n> Alone.\n\n> [!card]+ C\n> Text.\n");
    expect(editor().querySelectorAll(".callout-chrome")).toHaveLength(2);
    expect(editor().querySelectorAll(".callout-chrome button:is(.callout-add-column, .callout-delete-column, .callout-add-photo)")).toHaveLength(0);
  });
});

describe("Add photos", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
  /** The person picks these files in the app's open panel. */
  const pick = (...names: string[]) => ws.answerFilePanel(() => names.map((name) => ({ name, dataBase64: PNG, lastModified: null })));
  const panels = () => ws.calls.filter((c) => c.cmd === "pick_files");
  const uploads = () => ws.calls.filter((c) => c.cmd === "save_attachment");
  const added = (...names: string[]) => names.map((name) => `> ![](./Page/_assets/${name})\n`).join("");
  const grown = (n: number) => expect.poll(() => photoPlaces().length, { timeout: 5000 }).toBe(n);
  const PAGE = "Before.\n\n> [!gallery]\n> ![](a.jpg)\n> ![photo|300](b.jpg)\n\nAfter.\n";

  test("puts the picked pictures after the last photo, one per line, in the order picked", async () => {
    await openPage(PAGE);
    pick("one.png", "two.png", "three.png");
    await press("add-photo");
    await grown(5);
    expect(panels()).toHaveLength(1);
    expect(panels()[0].args).toMatchObject({ multiple: true, filter: { name: "Images" } });
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("one.png", "two.png", "three.png")}`));
    expect(await ws.readBase64("Page/_assets/two.png")).toBe(PNG);
  });

  test.each([0, 700])("is one undo step when storing a picture takes %i ms; what was typed right before it stays", async (ms) => {
    await openPage(PAGE);
    ws.delayUploads(ms);
    pick("one.png", "two.png");
    select(callouts("gallery")[0].headerEnd);
    await userEvent.keyboard("!");
    await press("add-photo");
    await grown(4);
    // Typed right after it: a step of its own.
    select(1);
    await userEvent.keyboard("Now ");
    await undo();
    expect(photoPlaces()).toHaveLength(4);
    await undo();
    expect(photoPlaces()).toHaveLength(2);
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", "(b.jpg)\n\n!\n"));
  });

  test.each<[string, string, string]>([
    ["an empty grid", "> [!gallery]\n", `> [!gallery]\n${added("1.png", "2.png")}`],
    ["a grid with only a title", "> [!gallery] Trip\n", `> [!gallery] Trip\n${added("1.png", "2.png")}`],
    ["photos with blank lines between", "> [!gallery]\n>\n> ![](a.jpg)\n>\n> ![](b.jpg)\n", `> [!gallery]\n>\n> ![](a.jpg)\n>\n> ![](b.jpg)\n>\n${added("1.png")}>\n${added("2.png")}`],
    ["photos after one blank line", "> [!gallery]\n>\n> ![](a.jpg)\n> ![](b.jpg)\n", `> [!gallery]\n>\n> ![](a.jpg)\n> ![](b.jpg)\n${added("1.png", "2.png")}`],
    ["text after the photos", "> [!gallery]\n> ![](a.jpg)\n> In the evening\n", `> [!gallery]\n> ![](a.jpg)\n${added("1.png", "2.png")}> In the evening\n`],
    ["text in the last photo's line", "> [!gallery]\n> ![](a.jpg) and more\n", `> [!gallery]\n> ![](a.jpg) and more\n${added("1.png", "2.png")}`],
    ["only text", "> [!gallery]\n> Soon.\n", `> [!gallery]\n> Soon.\n${added("1.png", "2.png")}`],
    ["an Obsidian picture last", "> [!gallery]\n> ![](a.jpg)\n> ![[b.jpg]]\n", `> [!gallery]\n> ![](a.jpg)\n> ![[b.jpg]]\n${added("1.png", "2.png")}`],
    ["a list in the grid", "> [!gallery]\n> - ![](a.jpg)\n", `> [!gallery]\n${added("1.png", "2.png")}> - ![](a.jpg)\n`],
    ["a header over an underline", "> [!gallery] Trip\n> ---\n", `> [!gallery] Trip\n> ---\n>\n${added("1.png")}>\n${added("2.png")}`],
    ["another spelling", "> [!Gallery|wide]\n> ![](a.jpg)\n", `> [!Gallery|wide]\n> ![](a.jpg)\n${added("1.png", "2.png")}`],
  ])("in %s", async (_, text, expected) => {
    await openPage(text);
    const before = photoPlaces().length;
    pick("1.png", "2.png");
    await press("add-photo");
    await grown(before + 2);
    const written = await saved();
    expect(written).toBe(expected);
    // Read again, it is the same page: nothing about it changes on the next save.
    expect(await manager.open("Page.md")).toBe(true);
    expect(manager.session!.currentMarkdown()).toBe(expected);
  });

  test("in a grid in a card in a toggle", async () => {
    const text = "> [!toggle]+ T\n> > [!card]+ C\n> > > [!gallery]\n> > > ![](a.jpg)\n> >\n> > Text.\n";
    await openPage(text);
    pick("1.png");
    await press("add-photo");
    await grown(2);
    expect(await saved()).toBe(text.replace("(a.jpg)\n", "(a.jpg)\n> > > ![](./Page/_assets/1.png)\n"));
  });

  test("after the last photo was removed", async () => {
    await openPage("> [!gallery]\n> ![](a.jpg)\n");
    await userEvent.click(tiles()[0]);
    await userEvent.keyboard("{Backspace}");
    pick("1.png");
    await press("add-photo");
    await grown(1);
    expect(await saved()).toBe(`> [!gallery]\n${added("1.png")}`);
  });

  // One command is one undo step only while nothing else is typed between its
  // pictures: each goes in as soon as it is stored (layout.ts says why).
  test("typing while the pictures come loses nothing, and undo goes back through both", async () => {
    await openPage(PAGE);
    ws.delayUploads(400);
    pick("1.png", "2.png");
    await press("add-photo");
    await grown(3);
    select(1);
    await userEvent.keyboard("Now ");
    await grown(4);
    const all = PAGE.replace("Before.", "Now Before.").replace("(b.jpg)\n", `(b.jpg)\n${added("1.png", "2.png")}`);
    expect(manager.session!.currentMarkdown()).toBe(all);
    for (let i = 0; i < 3; i++) await undo();
    expect(manager.session!.currentMarkdown()).toBe(PAGE);
    await userEvent.keyboard("{Meta>}{Shift>}zzz{/Shift}{/Meta}");
    expect(await saved()).toBe(all);
  });

  test("goes to the grid whose button was pressed, wherever typing moved it meanwhile", async () => {
    const text = "Top.\n\n> [!gallery]\n> ![](a.jpg)\n\nMiddle.\n\n> [!gallery]\n> ![](b.jpg)\n";
    await openPage(text);
    ws.delayUploads(400);
    pick("1.png");
    await press("add-photo", 1);
    await expect.poll(() => uploads().length).toBe(1);
    select(1);
    await userEvent.keyboard("New line.{Enter}");
    expect(photoPlaces()).toHaveLength(2);
    await grown(3);
    expect(await saved()).toBe(`New line.\n\n${text}${added("1.png")}`);
  });

  test("a picture that can't be added is said, and the others are added", async () => {
    await openPage(PAGE);
    ws.failUploads(1);
    pick("bad.png", "good.png");
    await press("add-photo");
    await grown(3);
    expect(manager.getSnapshot().note).toContain("bad.png");
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("good.png")}`));
  });

  // An edit counts only shortly after the person did something (userIntent.ts).
  test("a slow failure at the end doesn't lose the pictures before it", async () => {
    await openPage(PAGE);
    ws.delayUploads(1700);
    pick("good.png", "bad.png");
    await press("add-photo");
    await grown(3);
    ws.failUploads(1);
    await expect.poll(() => uploads().length, { timeout: 5000 }).toBe(2);
    await expect.poll(() => ws.read("Page.md"), { timeout: 5000 }).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("good.png")}`));
    await new Promise((r) => setTimeout(r, 1900));
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("good.png")}`));
  });

  test("closing the page waits for the pictures on their way", async () => {
    await openPage(PAGE);
    ws.delayUploads(300);
    pick("1.png", "2.png");
    await press("add-photo");
    await expect.poll(() => uploads().length).toBe(1);
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("1.png", "2.png")}`));
  });

  test("a grid deleted meanwhile gets nothing, and neither does the one after it", async () => {
    const text = "> [!gallery]\n> ![](a.jpg)\n\n> [!gallery]\n> ![](b.jpg)\n";
    await openPage(text);
    ws.delayUploads(300);
    pick("1.png", "2.png");
    await press("add-photo");
    await expect.poll(() => uploads().length).toBe(1);
    const [first] = callouts("gallery");
    view().dispatch(view().state.tr.delete(first.pos, first.pos + first.node.nodeSize));
    await expect.poll(() => ws.list("Page/_assets", { missingOk: true }), { timeout: 5000 }).toEqual(["1.png"]);
    await new Promise((r) => setTimeout(r, 500));
    expect(photoPlaces()).toHaveLength(1);
    // The rest isn't even stored.
    expect(uploads()).toHaveLength(1);
  });

  test("cancelling the panel changes nothing, and the button works again", async () => {
    await openPage(PAGE);
    ws.answerFilePanel(() => null);
    await press("add-photo");
    await expect.poll(() => panels().length).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(manager.session!.status.state).toBe("clean");
    pick("1.png");
    await press("add-photo");
    await grown(3);
    // The files aren't kept once they are stored.
    expect(pane.querySelector<HTMLInputElement>("input.layout-photo-input")!.files).toHaveLength(0);
    // The same picture once more: a new name, not nothing.
    await press("add-photo");
    await grown(4);
    expect(await saved()).toBe(PAGE.replace("(b.jpg)\n", `(b.jpg)\n${added("1.png", "1%20(2).png".replace("(", "%28").replace(")", "%29"))}`));
  });

  test("no buttons on a page that is only shown, and none for photos where nothing can store them", async () => {
    await openPage(`${PAGE}\n${cols("One.")}`);
    const buttons = () => Array.from(editor().querySelectorAll<HTMLElement>(".callout-layout-button"));
    expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["Add photos", "Add column", "Remove column, keep its content"]);
    const [grid] = callouts("gallery");
    expect(layout({ chrome: () => [] }).chrome!(grid, view(), () => grid)).toEqual([]);
    view().setProps({ editable: () => false });
    for (const b of buttons()) {
      expect(getComputedStyle(b).display).toBe("none");
      b.click();
    }
    expect(panels()).toHaveLength(0);
    expect(manager.session!.currentMarkdown()).toBe(`${PAGE}\n${cols("One.")}`);
  });
});

describe("the look follows the page", () => {
  /** What a set of decorations says, in an order of its own. */
  const said = (set: DecorationSet) =>
    set
      .find()
      .map((d) => JSON.stringify([d.from, d.to, (d as unknown as { type: { attrs: unknown } }).type.attrs]))
      .sort();
  const now = () => said(layoutKey.getState(view().state)!);
  const PAGE = `Top.\n\n${cols("One.", "Two.\n\n- a list", "> [!gallery]\n> ![](a.jpg)\n> ![](b.jpg)")}\nText.\n\n${gallery("![](c.jpg)", "words", "![](d.jpg)", "", "![](e.jpg)")}\n- item\n\n  > [!columns]\n  >\n  > > [!col]\n  > > In a list.\n\nEnd.\n`;

  test("a change of selection builds nothing", async () => {
    await openPage(PAGE);
    const before = layoutKey.getState(view().state);
    select(3);
    expect(layoutKey.getState(view().state)).toBe(before);
  });

  // Only the blocks an edit touched are looked at again; the result must be
  // what looking at the whole page gives.
  test("after any edit it is what the whole page read again gives", async () => {
    await openPage(PAGE);
    // mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md).
    let seed = 20261222;
    const random = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const start = view().state;
    let changes = 0;
    for (let round = 0; round < 40; round++) {
      view().updateState(start);
      for (let step = 0; step < 8; step++) {
        const { state } = view();
        const size = state.doc.content.size;
        const at = random(size);
        const tr = state.tr;
        const kind = random(6);
        if (kind === 0) tr.delete(at, Math.min(size, at + 1 + random(12)));
        else if (kind === 1 && state.doc.resolve(at).parent.inlineContent) tr.insertText("x y", at);
        else if (kind === 2 && state.doc.resolve(at).parent.type.name === "paragraph") tr.split(at);
        else if (kind === 3) {
          // A block copied to somewhere else, and text typed at the start: two places at once.
          const block = state.doc.child(random(state.doc.childCount));
          tr.insert(0, block).insertText("z", tr.doc.content.size - 1);
        } else if (kind === 4) {
          state.doc.descendants((node, pos) => void (node.attrs.kind === "callout" && random(3) === 0 && tr.setNodeAttribute(pos, "source", "[!gallery]")));
          // Together with text somewhere else.
          if (random(2) === 0) tr.insertText("w", tr.doc.content.size - 1);
        } else if (state.doc.childCount > 1) tr.delete(0, state.doc.child(0).nodeSize);
        if (!tr.docChanged) continue;
        changes++;
        view().dispatch(tr);
        expect(now(), `round ${round}, step ${step}, kind ${kind}`).toEqual(said(layoutDecorations(view().state.doc)));
      }
    }
    expect(changes).toBeGreaterThan(150);
  });
});
