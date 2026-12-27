// Photos moved in a grid, out of it and into it (photos.ts, photoDrag.ts), with the
// real mouse, exactly the moves given, and with the keys: where the mark stands,
// what the file says after, and that nothing but the order of its lines changed.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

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

/** A picture of a size, as an address of its own. */
function picture(width: number, height: number, hue: number): string {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const ink = canvas.getContext("2d")!;
  ink.fillStyle = `hsl(${hue} 60% 50%)`;
  ink.fillRect(0, 0, width, height);
  return canvas.toDataURL("image/png");
}
const SIZES: Record<string, [number, number]> = { a: [300, 200], b: [200, 300], c: [500, 210], d: [300, 200], e: [240, 240], f: [300, 200] };
/** The pictures by name: a file says `a`, `b`… where the page has their addresses. */
const NAMED = Object.fromEntries(Object.entries(SIZES).map(([name, [w, h]], i) => [name, picture(w, h, i * 55)]));
const spelled = (text: string) => text.replace(/\(([a-f])\)/g, (_, name: string) => `(${NAMED[name]})`);
const short = (text: string) => Object.entries(NAMED).reduce((all, [name, url]) => all.replaceAll(url, name), text);

const view = () => manager.session!.view!;
const editor = () => pane.querySelector<HTMLElement>(".ProseMirror")!;
const tiles = () => Array.from(editor().querySelectorAll<HTMLElement>(".layout-photo"));
const box = (el: Element) => el.getBoundingClientRect();
const mark = () => {
  const el = pane.querySelector<HTMLElement>(".photo-drop-mark");
  return el && el.checkVisibility() ? box(el) : null;
};
const now = () => short(manager.session!.currentMarkdown() ?? "");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openPage(text: string) {
  await ws.writeOutside("Page.md", spelled(text));
  expect(await manager.open("Page.md")).toBe(true);
  const images = () => Array.from(editor().querySelectorAll<HTMLImageElement>("img:not(.ProseMirror-separator)"));
  await expect.poll(() => images().length > 0 && images().every((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  // Their rows are there once their sizes are known.
  await pause(60);
}
/** What is on the disk once the page is closed. */
async function saved() {
  expect(await manager.closeCurrent()).toBe(true);
  return short(await ws.read("Page.md"));
}

/** No `dragend` reaches the page. (Listens before the app does.) */
let endUnheard = false;
window.addEventListener("dragend", (e) => void (endUnheard && e.stopImmediatePropagation()), true);
afterEach(() => void (endUnheard = false));

type Point = [x: number, y: number];
const middle = (el: Element, x = 0.5, y = 0.5): Point => {
  const b = box(el);
  return [b.left + b.width * x, b.top + b.height * y];
};
/** Presses the button at `from` and takes what is there to `to`, in one move or in steps; `hold`: it isn't let go yet. */
async function drag(from: Point, to: Point, { steps = 6, hold = false } = {}) {
  await commands.mouse("move", ...from);
  await commands.mouse("down");
  // A drag begins with a small move, as every hand makes one.
  await commands.mouse("move", from[0] + 5, from[1] + 3);
  for (let i = 1; i <= steps; i++) await commands.mouse("move", from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
  await commands.mouse("move", to[0], to[1] + 1);
  if (!hold) await drop();
}
async function drop() {
  await commands.mouse("up");
  await pause(80);
}

const GRID = "Before.\n\n> [!gallery]\n> ![One](a)\n> ![](b)\n> ![|300](c)\n> ![](d \"A title\")\n> ![](e)\n\nAfter.\n".replace('(d "A title")', "(d)");
const LINES: Record<string, string> = { a: "> ![One](a)", b: "> ![](b)", c: "> ![|300](c)", d: "> ![](d)", e: "> ![](e)" };
const inOrder = (order: string) => `Before.\n\n> [!gallery]\n${[...order].map((name) => LINES[name]).join("\n")}\n\nAfter.\n`;
const at = (name: string) => tiles()[[..."abcde"].indexOf(name)];

describe("a photo dragged to another place in its grid", () => {
  test.each<[string, string, number, string]>([
    ["the first to the end", "a", 4, "bcdea"],
    ["the last to the start", "e", 0, "eabcd"],
    ["one row down", "b", 3, "acdbe"],
    ["one row up", "d", 1, "adbce"],
    ["onto its right neighbour", "a", 1, "bacde"],
    ["onto its left neighbour", "b", 0, "bacde"],
  ])("%s: it takes the place, and only the order of the file's lines changes", async (_, name, to, order) => {
    await openPage(GRID);
    const onto = tiles()[to];
    // On the half of it that is further on the way.
    await drag(middle(at(name)), middle(onto, to > [..."abcde"].indexOf(name) ? 0.8 : 0.2));
    expect(now()).toBe(inOrder(order));
    expect(await saved()).toBe(inOrder(order));
  });

  test("in one move of the mouse too, and anywhere on the photo beside it", async () => {
    for (const x of [0.1, 0.45, 0.9]) {
      await openPage(GRID);
      await drag(middle(at("a")), middle(at("b"), x), { steps: 1 });
      expect(now(), `${x}`).toBe(inOrder("bacde"));
      expect(await manager.closeCurrent()).toBe(true);
    }
  });

  // Found in the real window: a moment after the drop, when macOS says that the drag is
  // over, the photo's element is gone from the page, and nobody hears of the end.
  test("the next press is one like any other though no `dragend` came: a task's box is ticked by the first click", async () => {
    endUnheard = true;
    await openPage("> [!gallery]\n> ![](a)\n> ![](b)\n> ![](c)\n\n- [ ] a task\n");
    await drag(middle(tiles()[0]), middle(tiles()[2], 0.8));
    expect(now()).toBe("> [!gallery]\n> ![](b)\n> ![](c)\n> ![](a)\n\n- [ ] a task\n");
    await commands.mouse("move", ...middle(editor().querySelector(".label-wrapper")!));
    await commands.mouse("down");
    await commands.mouse("up");
    await expect.poll(now).toBe("> [!gallery]\n> ![](b)\n> ![](c)\n> ![](a)\n\n- [x] a task\n");
  });

  test("a mark stands where it lands, as tall as that row, and goes with the drop", async () => {
    await openPage(GRID);
    expect(mark()).toBeNull();
    const target = at("d");
    await drag(middle(at("a")), middle(target, 0.8), { hold: true });
    const shown = mark()!;
    expect(shown.width).toBeGreaterThanOrEqual(3);
    expect(Math.abs(shown.left + shown.width / 2 - (box(target).right + 4))).toBeLessThan(3);
    expect(Math.abs(shown.height - box(target).height)).toBeLessThan(2);
    await commands.mouse("move", ...middle(target, 0.2));
    await expect.poll(() => mark()!.left).toBeLessThan(box(target).left + 1);
    // Crepe's own line says nothing beside it.
    expect(getComputedStyle(pane.querySelector(".crepe-drop-cursor")!).display).toBe("none");
    await drop();
    expect(mark()).toBeNull();
    expect(now()).toBe(inOrder("bcade"));
  });

  test("let go where it was, nothing changes and nothing is written", async () => {
    await openPage(GRID);
    await drag(middle(at("c"), 0.3), middle(at("c"), 0.7), { hold: true });
    expect(mark()).toBeNull();
    await drop();
    expect(now()).toBe(GRID);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
  });

  test("one ⌘Z takes it back, ⌘⇧Z does it again, and the photo stays selected for the next move", async () => {
    await openPage(GRID);
    await drag(middle(at("a")), middle(at("e"), 0.8));
    expect((view().state.selection as NodeSelection).node.attrs.alt).toBe("One");
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(now()).toBe(GRID);
    await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    expect(now()).toBe(inOrder("bcdea"));
  });

  test("Escape in the middle of it leaves all as it was", async () => {
    await openPage(GRID);
    await drag(middle(at("a")), middle(at("d")), { hold: true });
    window.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    view().dom.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    expect(mark()).toBeNull();
    expect(now()).toBe(GRID);
  });
});

describe("text, blank lines and pairs in the grid stay where they are", () => {
  test.each<[string, string, string]>([
    ["text between photos", "> [!gallery] Trip\n> ![](a)\n> Evening\n> ![](b)\n> ![](d)\n", "> [!gallery] Trip\n> ![](b)\n> Evening\n> ![](d)\n> ![](a)\n"],
    ["blank lines", "> [!gallery]\n>\n> ![A|200](a)\n>\n> ![](b)\n>\n> ![](d)\n", "> [!gallery]\n>\n> ![](b)\n>\n> ![](d)\n>\n> ![A|200](a)\n"],
    ["lines, then a blank one", "> [!gallery]\n> ![A|200](a)\n> ![](b)\n>\n> ![D](d)\n", "> [!gallery]\n> ![](b)\n> ![D](d)\n>\n> ![A|200](a)\n"],
    ["two on a line", "> [!gallery]\n> ![](a) ![](b)\n> ![](d)\n", "> [!gallery]\n> ![](b) ![](d)\n> ![](a)\n"],
    ["a photo that is a link", "> [!gallery]\n> [![](a)](https://x.y)\n> ![](b)\n> ![](d)\n", "> [!gallery]\n> ![](b)\n> ![](d)\n> [![](a)](https://x.y)\n"],
  ])("%s", async (_, text, expected) => {
    await openPage(text);
    await drag(middle(tiles()[0]), middle(tiles()[2], 0.8));
    expect(await saved()).toBe(expected);
  });
});

describe("out of the grid and into it", () => {
  test("a photo let go above a paragraph is a picture there, with its caption and size, and leaves no line behind", async () => {
    await openPage(GRID.replace("After.", "After.\n\nThe end."));
    const last = editor().querySelectorAll(":scope > p")[2]!;
    expect(last.textContent).toBe("The end.");
    const c = at("c");
    await drag(middle(c), middle(last, 0.3, 0.1), { hold: true });
    expect(mark()).toBeNull();
    // Crepe's line: right across the page, between the two paragraphs.
    const line = box(pane.querySelector(".crepe-drop-cursor")!);
    expect(line.width).toBeGreaterThan(600);
    await drop();
    const expected = GRID.replace("> ![|300](c)\n", "").replace("After.\n", "After.\n\n![|300](c)\n\nThe end.\n");
    expect(editor().querySelectorAll(".milkdown-image-block:not(.layout-photo)")).toHaveLength(1);
    expect(now()).toBe(expected);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(now()).toBe(GRID.replace("After.", "After.\n\nThe end."));
  });

  test("a picture of the page let go in the grid is a photo there, where the mark was", async () => {
    await openPage(`![View|400](f)\n\n${GRID}`);
    const outside = editor().querySelector(".milkdown-image-block:not(.layout-photo) img")!;
    await drag(middle(outside), middle(at("b"), 0.2), { hold: true });
    expect(mark()).not.toBeNull();
    await drop();
    expect(now()).toBe(GRID.replace("> ![](b)", "> ![View|400](f)\n> ![](b)"));
  });

  test("into an empty grid, and from one grid to another", async () => {
    await openPage("> [!gallery]\n> ![](a)\n> ![](b)\n\n> [!gallery]\n");
    const empty = editor().querySelectorAll('[data-callout="gallery"]')[1]!;
    await drag(middle(tiles()[0]), middle(empty));
    expect(now()).toBe("> [!gallery]\n> ![](b)\n\n> [!gallery]\n> ![](a)\n");
    await drag(middle(tiles()[0]), middle(tiles()[1], 0.8));
    expect(now()).toBe("> [!gallery]\n\n> [!gallery]\n> ![](a)\n> ![](b)\n");
  });

  test("other blocks don't go into a grid: one let go on it goes above or below", async () => {
    await openPage("Text.\n\n> [!gallery]\n> ![](a)\n> ![](b)\n\nAfter.\n");
    const text = editor().querySelector(":scope > p")!;
    await userEvent.hover(text, { position: { x: 20, y: 12 } });
    await userEvent.hover(text, { position: { x: 24, y: 13 } });
    const handle = pane.querySelector<HTMLElement>(".milkdown-block-handle")!;
    await expect.poll(() => handle.dataset.show).toBe("true");
    await drag(middle(handle.querySelectorAll(".operation-item")[1]!), middle(tiles()[1], 0.5, 0.8));
    expect(now()).toBe("> [!gallery]\n> ![](a)\n> ![](b)\n\nText.\n\nAfter.\n");
  });

  test("a file let go on a photo goes in there, with a mark first", async () => {
    await openPage(GRID);
    const png = Uint8Array.from(atob(NAMED.f.split(",")[1]), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([png], "new.png", { type: "image/png" }));
    data.items.add(new File([png], "newer.png", { type: "image/png" }));
    const [x, y] = middle(at("b"), 0.2);
    const send = (type: string) => tiles()[1].dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, clientX: x, clientY: y }));
    send("dragover");
    expect(mark()).not.toBeNull();
    send("drop");
    expect(mark()).toBeNull();
    await expect.poll(() => tiles().length).toBe(7);
    expect(now()).toBe(GRID.replace("> ![](b)", "> ![](./Page/_assets/new.png)\n> ![](./Page/_assets/newer.png)\n> ![](b)"));
  });
});

describe("with the keys", () => {
  const press = (key: string) => userEvent.keyboard(`{Control>}{Meta>}{${key}}{/Meta}{/Control}`);

  test("⌃⌘→ and ⌃⌘← move the selected photo by one, ⌃⌘↓ and ⌃⌘↑ to the row below or above; at the ends nothing happens", async () => {
    await openPage(GRID);
    await userEvent.click(at("a"));
    await press("ArrowRight");
    expect(now()).toBe(inOrder("bacde"));
    await press("ArrowRight");
    expect(now()).toBe(inOrder("bcade"));
    await press("ArrowLeft");
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(now()).toBe(GRID);
    await press("ArrowDown");
    const order = short(now()).match(/\(([a-e])\)/g)!.join("").replace(/[()]/g, "");
    expect(order.indexOf("a")).toBeGreaterThan(1);
    await press("ArrowUp");
    expect(now().indexOf("(a)")).toBeLessThan(now().indexOf("(d)"));
  });

  test("each is one ⌘Z", async () => {
    await openPage(GRID);
    await userEvent.click(at("a"));
    await press("ArrowRight");
    await press("ArrowRight");
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(now()).toBe(inOrder("bacde"));
  });

  test("⌘/ on a selected photo opens its menu: the same moves, out of the grid, and Delete", async () => {
    await openPage(GRID);
    await userEvent.click(at("b"));
    await userEvent.keyboard("{Meta>}/{/Meta}");
    const menu = () => document.querySelector<HTMLElement>("[role=menu]");
    await expect.poll(menu).toBeTruthy();
    expect(menu()!.getAttribute("aria-label")).toBe("Photo options");
    const names = Array.from(menu()!.querySelectorAll("[role=menuitem]")).map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect(names).toEqual(["Move left", "Move right", "Move to the start", "Move to the end", "Take out of the grid", "Delete"]);
    const choose = (name: string) => userEvent.click(Array.from(menu()!.querySelectorAll("button")).find((el) => (el.getAttribute("aria-label") ?? el.textContent) === name)!);
    await choose("Move to the end");
    expect(now()).toBe(inOrder("acdeb"));
    await userEvent.keyboard("{Meta>}/{/Meta}");
    await choose("Take out of the grid");
    expect(now()).toBe(inOrder("acde").replace("\n\nAfter.", "\n\n![](b)\n\nAfter."));
    await userEvent.keyboard("{Meta>}z{/Meta}{Meta>}z{/Meta}");
    expect(now()).toBe(GRID);
  });

  test("the photo under the pointer has a button for that menu", async () => {
    await openPage(GRID);
    await userEvent.hover(at("d"));
    const button = pane.querySelector<HTMLElement>("button.photo-options")!;
    expect(button.getAttribute("aria-label")).toBe("Photo options");
    await expect.poll(() => Math.abs(box(button).left - box(at("d")).left)).toBeLessThan(12);
    await userEvent.click(button);
    await expect.poll(() => document.querySelector("[role=menu]")).toBeTruthy();
    await userEvent.click(Array.from(document.querySelectorAll<HTMLElement>("[role=menu] button")).find((el) => el.textContent?.startsWith("Move to the start"))!);
    expect(now()).toBe(inOrder("dabce"));
  });
});

describe("the caret and a selected photo", () => {
  test("a letter typed with a photo selected never takes its place: it goes below the grid", async () => {
    await openPage(GRID);
    await userEvent.click(at("b"));
    await userEvent.keyboard("Hi");
    expect(tiles()).toHaveLength(5);
    expect(now()).toBe(GRID.replace("\n\nAfter", "\n\nHi\n\nAfter"));
  });

  test("nor of one the app shows by its name, and it doesn't go into a photo's link", async () => {
    await openPage("> [!gallery]\n> [![](a)](https://x.y)\n> ![[Beach.jpg]]\n");
    await userEvent.click(tiles()[1]);
    await userEvent.keyboard("Hi");
    await userEvent.click(tiles()[0]);
    await userEvent.keyboard("Yo");
    expect(now()).toBe("> [!gallery]\n> [![](a)](https://x.y)\n> ![[Beach.jpg]]\n\nYo\n\nHi\n");
  });

  test("beside a photo the caret is as tall as a letter, not as the photo", async () => {
    await openPage(GRID);
    const caret = () => {
      const el = editor().querySelector(".caret-after, .caret-before");
      return el && { tile: el, height: parseFloat(getComputedStyle(el, "::after").height), colour: getComputedStyle(editor()).caretColor };
    };
    expect(caret()).toBeNull();
    let last = 0;
    view().state.doc.descendants((node, pos) => void (node.type.name === "image" && (last = pos)));
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, last + 1)));
    expect(caret()!.tile).toBe(at("e"));
    expect(caret()!.height).toBeLessThan(28);
    expect(caret()!.height).toBeGreaterThan(14);
    expect(caret()!.colour).toMatch(/rgba\(.*, 0\)|transparent/);
    await userEvent.keyboard("x");
    expect(caret()).toBeNull();
  });

  test("a selected photo has its outline and no band beside it", async () => {
    await openPage(GRID);
    await userEvent.click(at("b"));
    expect(view().state.selection).toBeInstanceOf(NodeSelection);
    expect(getComputedStyle(at("b"), "::selection").backgroundColor).toMatch(/rgba\(.*, 0\)|transparent/);
    expect(getComputedStyle(at("b").parentElement!, "::selection").backgroundColor).toMatch(/rgba\(.*, 0\)|transparent/);
    expect(getComputedStyle(at("b")).outlineStyle).toBe("solid");
  });
});
