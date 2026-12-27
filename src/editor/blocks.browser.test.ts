// Phase 2 interactions in WebKit with the real Crepe: the / menu, dragging
// blocks by the handle, and images stored in the page's `_assets` folder.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import colonFolderPage from "../../fixtures/blocks/image-colon-folder.md?raw";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { resolveHref } from "../lib/links";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { AllSelection, Selection } from "@milkdown/kit/prose/state";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Empty.md": "",
    "Three.md": "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n",
    "Projects/Client A.md": "Notes.\n",
    "Meta.md": '```py title="x.py"\nprint(1)\n```\n\n![A cap](img/a.png "The title")\n',
    // An image added before FORMAT v0.2, stored in the page's folder itself.
    "Old layout.md": "Notes.\n\n![](Old%20layout/photo.png)\n",
    "Old layout/photo.png": "an old image",
    // Finder stores a "/" typed in a name as ":" (gap 11).
    "Q1:Q2.md": colonFolderPage,
    "Q3:Q4.md": "Notes.\n",
    "Question.md": "![](./What?.png)\n\n![](photo.png?v=2)\n\n![](What%3F.png)\n",
    "What?.png": "named with a question mark",
    "photo.png": "an image",
  });
  mockConvertFileSrc("macos");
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

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const paragraphs = () => Array.from(editor().querySelectorAll(":scope > p")) as HTMLElement[];
const menu = () => container.querySelector(".milkdown-slash-menu") as HTMLElement;
const menuItems = () => Array.from(menu().querySelectorAll(".menu-group li")) as HTMLElement[];

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

async function openSlashMenu() {
  await userEvent.click(editor().querySelector("p") ?? editor());
  await userEvent.keyboard("/");
  await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
}

async function pick(label: string) {
  const item = menuItems().find((li) => li.textContent?.trim() === label);
  if (!item) throw new Error(`no menu item ${label}; have ${menuItems().map((li) => li.textContent?.trim())}`);
  await userEvent.click(item);
  // Crepe settles new blocks a frame later (list items restore the cursor);
  // a person never types that fast, the test would.
  await new Promise((r) => setTimeout(r, 50));
}

describe("the / menu", () => {
  test("offers exactly the block types of the format", async () => {
    await openPage("Empty.md");
    await openSlashMenu();
    expect(menuItems().map((li) => li.textContent?.trim())).toEqual([
      "Text",
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Quote",
      "Divider",
      "Bulleted list",
      "Numbered list",
      "Task list",
      "Image",
      "Code",
      "Table",
      // Callout blocks (Phase 4, callouts/authoring.browser.test.ts).
      "Card",
      "Toggle",
      "Colored block",
      "Columns",
      "Photo grid",
    ]);
  });

  test.each([
    ["Heading 1", "Title", "# Title\n"],
    ["Heading 2", "Title", "## Title\n"],
    ["Heading 3", "Title", "### Title\n"],
    ["Quote", "Quoted", "> Quoted\n"],
    ["Bulleted list", "item", "- item\n"],
    ["Numbered list", "item", "1. item\n"],
    ["Task list", "todo", "- [ ] todo\n"],
    ["Code", "x = 1", "```\nx = 1\n```\n"],
  ])("%s, then typing, is saved as Markdown", async (label, text, expected) => {
    await openPage("Empty.md");
    await openSlashMenu();
    await pick(label);
    await userEvent.keyboard(text);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(expected);
  });

  test("Divider and Table are saved as Markdown", async () => {
    await openPage("Empty.md");
    await openSlashMenu();
    await pick("Divider");
    await openSlashMenu();
    await pick("Table");
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Empty.md");
    expect(saved.startsWith("***\n\n|")).toBe(true);
    const rows = saved.trim().split("\n").slice(2);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => r.startsWith("|") && r.endsWith("|"))).toBe(true);
  });
});

// Gap 57: code blocks inside lists. Crepe's own menu never opens in a list
// item; listMenu.ts offers the blocks an item can hold.
describe("the / menu in a list item", () => {
  const listMenu = () => container.querySelector<HTMLElement>(".relievo-list-menu");
  const listMenuItems = () => Array.from(listMenu()?.querySelectorAll("li") ?? []) as HTMLElement[];
  const LIST = "- First item\n- Second item\n";

  /** Puts the caret at the end of the list item holding `text`. */
  async function caretAtEndOf(text: string) {
    const line = Array.from(editor().querySelectorAll<HTMLElement>("li p")).find((p) => p.textContent === text)!;
    const box = line.getBoundingClientRect();
    // Clicking right of a one-line paragraph's text puts the caret at its end.
    await userEvent.click(line, { position: { x: box.width - 2, y: box.height / 2 } });
    await new Promise((r) => setTimeout(r, 50));
  }

  async function slashOnNewItem() {
    await ws.writeOutside("List.md", LIST);
    await openPage("List.md");
    await caretAtEndOf("First item");
    await userEvent.keyboard("{Enter}");
    // List items put the caret back a frame later (.claude/rules/editor.md).
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("/");
    await expect.poll(() => listMenu()?.dataset.show).toBe("true");
  }

  test("Code makes a code block in the item, and what is typed goes into it", async () => {
    await slashOnNewItem();
    expect(listMenuItems().map((li) => li.textContent?.trim())).toEqual(["Code", "Quote"]);
    await userEvent.click(listMenuItems()[0]);
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("x = 1");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("List.md")).toBe("- First item\n- ```\n  x = 1\n  ```\n- Second item\n");
  });

  test("typing filters it, and Enter picks the first match", async () => {
    await slashOnNewItem();
    await userEvent.keyboard("qu");
    await expect.poll(() => listMenuItems().map((li) => li.textContent?.trim())).toEqual(["Quote"]);
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("Quoted");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("List.md")).toBe("- First item\n- > Quoted\n- Second item\n");
  });

  test("Escape closes it and keeps the text", async () => {
    await slashOnNewItem();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => listMenu()?.dataset.show).toBe("false");
    await userEvent.keyboard("x");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("List.md")).toBe("- First item\n- /x\n- Second item\n");
  });

  test("in a task, the code goes under the task's line, and the box stays", async () => {
    await ws.writeOutside("List.md", "- [ ] First task\n- [ ] Second task\n");
    await openPage("List.md");
    await caretAtEndOf("First task");
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("/");
    await expect.poll(() => listMenu()?.dataset.show).toBe("true");
    await userEvent.click(listMenuItems()[0]);
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("x = 1");
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("List.md");
    expect(saved).toBe("- [ ] First task\n- [ ]\n  ```\n  x = 1\n  ```\n- [ ] Second task\n");
    // Opened again and edited elsewhere, it stays as it is.
    await openPage("List.md");
    await caretAtEndOf("Second task");
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("List.md")).toBe(saved.replace("Second task", "Second task!"));
  });

  test("it doesn't open after other text, or outside a list", async () => {
    await ws.writeOutside("List.md", LIST);
    await openPage("List.md");
    await caretAtEndOf("First item");
    await userEvent.keyboard("/");
    await new Promise((r) => setTimeout(r, 100));
    expect(listMenu()?.dataset.show ?? "false").toBe("false");
    await openPage("Empty.md");
    await openSlashMenu();
    expect(listMenu()?.dataset.show ?? "false").toBe("false");
  });
});

describe("dragging blocks", () => {
  test("a block dragged by its handle moves, and the new order is saved", async () => {
    await openPage("Three.md");
    await userEvent.hover(paragraphs()[0]);
    const handle = container.querySelector(".milkdown-block-handle") as HTMLElement;
    await expect.poll(() => handle.getAttribute("data-show")).toBe("true");
    const grip = handle.querySelectorAll(".operation-item")[1] as HTMLElement;
    await userEvent.dragAndDrop(grip, paragraphs()[2]);

    await expect.poll(() => paragraphs().map((p) => p.textContent)).toEqual([
      "Second paragraph.",
      "First paragraph.",
      "Third paragraph.",
    ]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Three.md")).toBe("Second paragraph.\n\nFirst paragraph.\n\nThird paragraph.\n");
  });
});

// `pnpm e2e:pages`' "a page named What?" failed in an 880 px window: the click
// on "its heading" opened nothing. Crepe's block service looks for the hovered
// block at the editor's horizontal centre (not under the mouse), and a
// wikilink there was taken for the block: the handle sat left of the wikilink,
// over the words before it, and took their clicks (night2-nits follow-up,
// 2026-12-01). 572 px is the editor's width in an 880 px window (the sidebar
// 260, the page's padding 2 × 24).
describe("the block handle", () => {
  // Tester 1, finding 3: the `+` sits where a selection dragged past the start
  // of its line is let go.
  test("a selection dragged onto the + selects the text and adds nothing; a click on it adds a line", async () => {
    const original = "- one\n- two words\n- three\n";
    await ws.writeOutside("Drag.md", original);
    await openPage("Drag.md");
    const text = Array.from(editor().querySelectorAll<HTMLElement>("li p"))[1];
    const range = document.createRange();
    range.selectNodeContents(text);
    const line = range.getBoundingClientRect();
    const y = line.top + line.height / 2;
    await commands.mouse("move", line.right, y);
    const handle = container.querySelector<HTMLElement>(".milkdown-block-handle")!;
    await expect.poll(() => handle.dataset.show).toBe("true");
    await new Promise((r) => setTimeout(r, 250));
    const add = handle.querySelector(".operation-item")!.getBoundingClientRect();
    const [x, addY] = [add.left + add.width / 2, add.top + add.height / 2];

    await commands.mouse("down");
    await commands.mouse("move", line.left - 3, y);
    await commands.mouse("move", x, addY);
    expect(handle.contains(document.elementFromPoint(x, addY)), "the + is under the mouse").toBe(true);
    await commands.mouse("up");
    await new Promise((r) => setTimeout(r, 100));
    expect(document.getSelection()!.toString()).toBe("two words");
    expect(menu()?.dataset.show ?? "false").toBe("false");
    expect(manager.session!.isDirty).toBe(false);

    const lines = editor().querySelectorAll("p").length;
    await commands.mouse("down");
    await commands.mouse("up");
    await expect.poll(() => menu()?.dataset.show).toBe("true");
    expect(editor().querySelectorAll("p").length).toBe(lines + 1);
  });

  test("stays left of a paragraph whose wikilink is under the editor's centre, and the link before it opens", async () => {
    await ws.writeOutside("Linker.md", "[to it](What?.md), [its heading](./What?.md#Goals), [[What?]] and [sub](What?/Sub.md).\n");
    await ws.writeOutside("What?.md", "A question.\n\n## Goals\n\nGoals text.\n");
    manager.setListing(await listTree());
    container.style.width = "572px";
    await openPage("Linker.md");
    const paragraph = paragraphs()[0];
    const wiki = paragraph.querySelector(".wikilink")!;
    const view = editor().getBoundingClientRect();
    const line = wiki.getBoundingClientRect();
    // What the bug needs: on this line, the wikilink is at the editor's centre.
    const atCentre = document.elementFromPoint(view.left + view.width / 2, line.top + line.height / 2);
    expect(wiki.contains(atCentre), `under the editor's centre: ${atCentre?.outerHTML.slice(0, 80)}`).toBe(true);

    const link = Array.from(paragraph.querySelectorAll("a")).find((a) => a.textContent === "its heading")!;
    const box = link.getBoundingClientRect();
    const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const inContainer = () => {
      const c = container.getBoundingClientRect();
      return { x: centre.x - c.left, y: centre.y - c.top };
    };
    await userEvent.hover(container, { position: inContainer() });
    const handle = container.querySelector(".milkdown-block-handle") as HTMLElement;
    await expect.poll(() => handle.dataset.show).toBe("true");
    // Placed (floating-ui answers a frame later), left of the paragraph.
    await new Promise((r) => setTimeout(r, 200));
    expect(handle.getBoundingClientRect().right).toBeLessThanOrEqual(paragraph.getBoundingClientRect().left);
    expect(link.contains(document.elementFromPoint(centre.x, centre.y))).toBe(true);
    // A real click there, as a person's: whatever is on top gets it.
    await userEvent.click(container, { position: inContainer() });
    await expect.poll(() => manager.getSnapshot().path).toBe("What?.md");
  });

  // The review of nits-what: plain text in a list item gives the item (its
  // first paragraph climbs to it), but the first fix stopped a wikilink's
  // climb at the paragraph, so the handle sat left of the paragraph, over the
  // item's bullet, number or checkbox, and its grip took the checkbox's click.
  const items: [string, string, string][] = [
    ["a task", "- [ ] ww ww ww ww [[What?]] end\n", "- [x] ww ww ww ww [[What?]] end\n"],
    ["a bullet", "- ww ww ww ww [[What?]] end\n", ""],
    ["an ordered item", "1. ww ww ww ww [[What?]] end\n", ""],
    ["a nested item", "- Top\n  - ww ww ww [[What?]] end\n", ""],
  ];
  test.each(items)("stays left of %s whose wikilink is under the editor's centre, off its marker", async (_, text, ticked) => {
    await ws.writeOutside("Items.md", text);
    await ws.writeOutside("What?.md", "A question.\n");
    manager.setListing(await listTree());
    container.style.width = "572px";
    await openPage("Items.md");
    const wiki = editor().querySelector(".wikilink")!;
    const item = wiki.closest("li")!;
    const marker = item.querySelector(":scope > .label-wrapper")!;
    const box = marker.getBoundingClientRect();
    const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    // What the bug needs: at the marker's height, the wikilink is at the editor's centre.
    const view = editor().getBoundingClientRect();
    const atCentre = document.elementFromPoint(view.left + view.width / 2, centre.y);
    expect(wiki.contains(atCentre), `under the editor's centre: ${atCentre?.outerHTML.slice(0, 80)}`).toBe(true);
    const inContainer = () => {
      const c = container.getBoundingClientRect();
      return { x: centre.x - c.left, y: centre.y - c.top };
    };
    await userEvent.hover(container, { position: inContainer() });
    const handle = container.querySelector(".milkdown-block-handle") as HTMLElement;
    await expect.poll(() => handle.dataset.show).toBe("true");
    await new Promise((r) => setTimeout(r, 200));
    // Left of the item, as for plain text: its marker is free.
    expect(handle.getBoundingClientRect().right).toBeLessThanOrEqual(item.getBoundingClientRect().left);
    expect(marker.contains(document.elementFromPoint(centre.x, centre.y))).toBe(true);
    if (!ticked) return;
    // A real click on the checkbox, as a person's: it ticks, and is saved.
    await userEvent.click(container, { position: inContainer() });
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Items.md")).toBe(ticked);
  });
});

// Tester 1, finding 16: pale grey letters on light grey, a dark strip of line numbers.
test("code can be read: its letters and line numbers stand out from what is behind them", async () => {
  await openPage("Meta.md");
  await expect.poll(() => editor().querySelectorAll(".cm-line").length).toBe(1);
  type Colour = [number, number, number];
  const canvas = new OffscreenCanvas(1, 1).getContext("2d")!;
  /** `colour` as drawn over `under`. */
  const over = (colour: string, under: Colour): Colour => {
    canvas.fillStyle = `rgb(${under.join(" ")})`;
    canvas.fillRect(0, 0, 1, 1);
    canvas.fillStyle = colour;
    canvas.fillRect(0, 0, 1, 1);
    return Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3) as Colour;
  };
  const behind = (el: Element | null): Colour => (el ? over(getComputedStyle(el).backgroundColor, behind(el.parentElement)) : [255, 255, 255]);
  // WCAG's contrast.
  const light = (colour: Colour) => {
    const [r, g, b] = colour.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (el: Element) => {
    const back = behind(el);
    const [a, b] = [light(over(getComputedStyle(el).color, back)), light(back)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const drawn = [...editor().querySelectorAll(".cm-line, .cm-line span, .cm-lineNumbers .cm-gutterElement")].filter((el) => el.textContent);
  expect(drawn.length).toBeGreaterThan(1);
  // (Line numbers are an aid, and may be quieter.)
  for (const el of drawn) expect(contrast(el), `${el.className}: ${el.textContent}`).toBeGreaterThan(el.closest(".cm-gutters") ? 3 : 4.5);
});

describe("copy and paste", () => {
  const atEnd = () => {
    const view = manager.session!.view!;
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    return view;
  };

  test("blocks copied inside the editor keep code meta and image title", async () => {
    await openPage("Meta.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.content.size));
    atEnd().pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    expect(md.match(/```py title="x.py"/g)).toHaveLength(2);
    expect(md.match(/!\[A cap\]\(img\/a\.png "The title"\)/g)).toHaveLength(2);
  });

  test("Markdown pasted as text keeps code meta and image title", async () => {
    await openPage("Empty.md");
    const view = atEnd();
    const data = new DataTransfer();
    data.setData("text/plain", '```js title="y.js"\nlet y\n```\n\n![B](img/b.png "Title B")\n');
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    const md = manager.session!.currentMarkdown();
    expect(md).toContain('```js title="y.js"');
    expect(md).toContain('![B](img/b.png "Title B")');
  });
});

describe("/page in a table cell where something landed while its name was asked for", () => {
  test("what landed stays, the card goes below the table, and the caret stays where it was", async () => {
    await ws.writeOutside("Cell.md", "| A |\n| - |\n|   |\n");
    manager.setActions({
      canRestore: async () => false,
      restore: async () => undefined,
      createPage: async () => undefined,
      // An image's link arrives in the cell, as an upload's does.
      createSubpage: async () => {
        const view = manager.session!.view!;
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          if (node.type.name === "table_cell" && node.textContent === "") at = pos + 2;
          return true;
        });
        view.dispatch(view.state.tr.insertText("landed", at));
        return { path: "Cell/Child.md", title: "Child" };
      },
    });
    await openPage("Cell.md");
    await userEvent.click(editor().querySelector("td p")!);
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("/page");
    await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => manager.session!.currentMarkdown()).toContain("[Child](./Cell/Child.md)");
    expect(manager.session!.currentMarkdown()).toBe("| A      |\n| ------ |\n| landed |\n\n[Child](./Cell/Child.md)\n");
    expect(manager.session!.view!.state.selection.$from.parent.textContent).toBe("landed");
  });
});

describe("images", () => {
  const png = (name = "my photo.png") =>
    new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0))], name, {
      type: "image/png",
    });

  async function addImage(file = png()) {
    await userEvent.click(paragraphs()[0]);
    await userEvent.keyboard("{End}{Enter}/");
    await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
    await pick("Image");
    const input = (await expect
      .poll(() => editor().querySelector<HTMLInputElement>(".milkdown-image-block input[type=file]"))
      .toBeTruthy(), editor().querySelector<HTMLInputElement>(".milkdown-image-block input[type=file]")!);
    await userEvent.upload(input, file);
  }

  /** Pastes `file` at the end of the page, the way the clipboard hands a
   * file over. */
  function pasteFile(...files: File[]) {
    const view = manager.session!.view!;
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    const data = new DataTransfer();
    for (const file of files) data.items.add(file);
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }

  const shownSources = () =>
    Array.from(editor().querySelectorAll<HTMLImageElement>(".milkdown-image-block img")).map((img) => img.getAttribute("src"));
  const shownInline = () =>
    Array.from(editor().querySelectorAll<HTMLImageElement>("img.image-inline")).map((img) => img.getAttribute("src"));

  test("are stored in the page's _assets folder and linked relative to the page", async () => {
    await openPage("Projects/Client A.md");
    await addImage();
    await expect
      .poll(() => editor().querySelector<HTMLImageElement>(".milkdown-image-block img")?.getAttribute("src") ?? "")
      .toBe("relievo://localhost/Projects%2FClient%20A%2F_assets%2Fmy%20photo.png");
    expect(await manager.closeCurrent()).toBe(true);

    expect(await ws.read("Projects/Client A.md")).toBe("Notes.\n\n![](./Client%20A/_assets/my%20photo.png)\n");
    expect(await ws.list("Projects/Client A")).toEqual(["_assets"]);
    expect(await ws.readBase64("Projects/Client A/_assets/my photo.png")).toBe(
      btoa(String.fromCharCode(...new Uint8Array(await png().arrayBuffer()))),
    );
  });

  test("an image stored in the page's own folder before _assets is still shown and stays where it is", async () => {
    await openPage("Old layout.md");
    await expect.poll(shownSources).toEqual(["relievo://localhost/Old%20layout%2Fphoto.png"]);
    await addImage();
    await expect.poll(shownSources).toEqual([
      "relievo://localhost/Old%20layout%2F_assets%2Fmy%20photo.png",
      "relievo://localhost/Old%20layout%2Fphoto.png",
    ]);
    expect(await manager.closeCurrent()).toBe(true);

    expect(await ws.read("Old layout.md")).toBe(
      "Notes.\n\n![](./Old%20layout/_assets/my%20photo.png)\n\n![](Old%20layout/photo.png)\n",
    );
    expect(await ws.list("Old layout")).toEqual(["_assets", "photo.png"]);
    expect(await ws.read("Old layout/photo.png")).toBe("an old image");
  });

  // FORMAT "Names that aren't portable": only the listing tells the two apart.
  test("a file named with a ? shows, written bare or %3F, and so does an image with a query", async () => {
    manager.setListing(await listTree());
    await openPage("Question.md");
    await expect.poll(shownSources).toEqual([
      "relievo://localhost/What%3F.png",
      "relievo://localhost/photo.png",
      "relievo://localhost/What%3F.png",
    ]);
    expect(ws.writes()).toEqual([]);
  });

  test("before any listing, a ? starts a query", async () => {
    await openPage("Question.md");
    await expect.poll(shownSources).toEqual([
      "relievo://localhost/What",
      "relievo://localhost/photo.png",
      "relievo://localhost/What%3F.png",
    ]);
  });

  test("added to a page whose folder has ':' in its name, it is linked with './' and shown", async () => {
    await openPage("Q3:Q4.md");
    await addImage();
    // Without "./", `Q3:` would read as a URL scheme.
    await expect.poll(shownSources).toEqual(["relievo://localhost/Q3%3AQ4%2F_assets%2Fmy%20photo.png"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Q3:Q4.md")).toBe("Notes.\n\n![](./Q3:Q4/_assets/my%20photo.png)\n");
    expect(await ws.list("Q3:Q4/_assets")).toEqual(["my photo.png"]);
  });

  test("in a folder with ':' in its name, they are shown linked with or without './', and an edit keeps the links", async () => {
    await openPage("Q1:Q2.md");
    const shown = "relievo://localhost/Q1%3AQ2%2F_assets%2F";
    await expect.poll(shownSources).toEqual([`${shown}photo.png`, `${shown}chart%20v2.png`, `${shown}older.png`]);
    expect(shownInline()).toEqual([`${shown}icon.png`]);

    const paragraph = paragraphs().find((p) => p.textContent === "Linked before the ./ rule:")!;
    const box = paragraph.getBoundingClientRect();
    // Clicking at the right end of a one-line paragraph puts the caret at its end.
    await userEvent.click(paragraph, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Q1:Q2.md")).toBe(colonFolderPage.replace("rule:", "rule:!"));
  });

  test("a second image with the same name gets ' (2)' and doesn't replace the first", async () => {
    await openPage("Projects/Client A.md");
    await addImage();
    await addImage();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.list("Projects/Client A/_assets")).toEqual(["my photo (2).png", "my photo.png"]);
    expect(await ws.read("Projects/Client A.md")).toContain("![](./Client%20A/_assets/my%20photo%20%282%29.png)");
  });

  test("an image pasted without a name of its own gets a unique 'Pasted image' name", async () => {
    await openPage("Projects/Client A.md");
    // WebKit names image data from the clipboard (a screenshot) "image.png".
    pasteFile(png("image.png"));
    expect(await manager.closeCurrent()).toBe(true);

    const [name, ...others] = await ws.list("Projects/Client A/_assets");
    expect(others).toEqual([]);
    expect(name).toMatch(/^Pasted image \d{14}\.png$/);
    expect(await ws.read("Projects/Client A.md")).toBe(
      `Notes.\n\n![](./Client%20A/_assets/${name.replaceAll(" ", "%20")})\n`,
    );
  });

  test("a pasted or picked file keeps its own name", async () => {
    await openPage("Projects/Client A.md");
    // A file copied in Finder comes with its name.
    pasteFile(png("my photo.png"));
    // Until its upload is done, its placeholder text sits in the paragraph
    // the next step clicks.
    await expect.poll(shownSources).toHaveLength(1);
    // Only a paste makes "image.png" a nameless screenshot.
    await addImage(png("image.png"));
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.list("Projects/Client A/_assets")).toEqual(["image.png", "my photo.png"]);
  });

  test("a slow upload still counts as an edit and is saved", async () => {
    await openPage("Projects/Client A.md");
    ws.delayUploads(2500); // longer than the 1.5 s user-input window
    await addImage();
    // Autosave first stores the empty image block...
    await expect.poll(() => ws.read("Projects/Client A.md"), { timeout: 2000 }).toBe("Notes.\n\n![]()\n");
    // ...and the link that arrives later is saved too.
    await expect
      .poll(() => ws.read("Projects/Client A.md"), { timeout: 6000 })
      .toBe("Notes.\n\n![](./Client%20A/_assets/my%20photo.png)\n");
  });

  test("an image link arriving after the workspace refused the page's save goes into its recovery copy", async () => {
    // Batch 3's break nobody caught (2026-10-27; gap check 2026-11-17, item 9a):
    // a refused page takes no more typing, but a slow upload's link still
    // lands, and its recovery copy must follow it.
    await openPage("Projects/Client A.md");
    // The image file is written at once (the workspace is still writable),
    // but the answer comes 3 s later, after the refusal.
    ws.delayUploadReplies(3000);
    await addImage();
    await expect.poll(() => ws.read("Projects/Client A.md"), { timeout: 2000 }).toBe("Notes.\n\n![]()\n");
    // Another device marks the workspace newer; the next save is refused.
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');
    await userEvent.click(paragraphs()[0]);
    await userEvent.keyboard("{End}!");
    await expect.poll(() => manager.getSnapshot().status?.state, { timeout: 3000 }).toBe("refused");
    // The upload lands after the refusal: the copy takes its link.
    await expect
      .poll(async () => (await ws.recoveries()).map((c) => c.text), { timeout: 8000 })
      .toEqual(["Notes.!\n\n![](./Client%20A/_assets/my%20photo.png)\n"]);
    expect(await ws.read("Projects/Client A.md")).toBe("Notes.\n\n![]()\n");
    // Then the page turns read-only, as a refused page does.
    await expect.poll(() => editor().getAttribute("contenteditable")).toBe("false");
  });

  test("on a page with ? in its name, an added image shows at once", async () => {
    // Before any listing has it: the session knows where it just saved the file.
    await ws.writeOutside("Why?.md", "Text.\n");
    await openPage("Why?.md");
    await addImage(png("photo.png"));
    const shown = () => container.querySelector<HTMLImageElement>(".milkdown-image-block img")?.getAttribute("src");
    await expect.poll(shown).toBe("relievo://localhost/Why%3F%2F_assets%2Fphoto.png");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Why?.md")).toContain("](./Why?/_assets/photo.png)");
  });

  describe("on a page with ? in its name, once it has been left and opened again", () => {
    const SHOWN = "relievo://localhost/Why%3F%2F_assets%2Fphoto.png";

    // No listing in between: the window kept its focus, and Refresh wasn't clicked.
    async function addedOnWhy() {
      await ws.writeOutside("Why?.md", "Text.\n");
      await ws.writeOutside("Plain.md", "Plain.\n");
      await ws.writeOutside("Deep/To.md", "To.\n");
      manager.setListing(await listTree());
      await openPage("Why?.md");
      pasteFile(png("photo.png"));
      await expect.poll(shownSources).toEqual([SHOWN]);
    }

    test("an added image still shows", async () => {
      await addedOnWhy();
      await openPage("Plain.md");
      await openPage("Why?.md");
      await expect.poll(shownSources).toEqual([SHOWN]);
      expect(await ws.read("Why?.md")).toContain("](./Why?/_assets/photo.png)");
    });

    test("so does a copy of it pasted on another page", async () => {
      await addedOnWhy();
      const view = () => manager.session!.view!;
      view().dispatch(view().state.tr.setSelection(new AllSelection(view().state.doc)));
      const clipboard = new DataTransfer();
      view().dom.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      await openPage("Deep/To.md");
      await userEvent.click(paragraphs()[0]);
      await new Promise((r) => setTimeout(r, 50));
      view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      expect(manager.session!.currentMarkdown()).toContain("](../Why?/_assets/photo.png)");
      await expect.poll(() => [...shownSources(), ...shownInline()]).toEqual([SHOWN]);
      await openPage("Plain.md");
      await openPage("Deep/To.md");
      await expect.poll(() => [...shownSources(), ...shownInline()]).toEqual([SHOWN]);
      expect(await ws.read("Deep/To.md")).toContain("](../Why?/_assets/photo.png)");
    });
  });

  test("a name with &, brackets and % gets a clean link that leads back to the file; # is dropped", async () => {
    await openPage("Projects/Client A.md");
    await addImage(png("R&D (v2) #1 50%.png"));
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Projects/Client A.md");
    const href = /!\[\]\(([^)\s]+)\)/.exec(saved)![1];
    expect(href).toBe("./Client%20A/_assets/R&D%20%28v2%29%201%2050%25.png");
    expect(saved).not.toContain("\\");
    // FORMAT "File names": Obsidian can't link to a name with '#'.
    const name = "R&D (v2) 1 50%.png";
    expect(resolveHref("Projects/Client A.md", href)).toBe(`Projects/Client A/_assets/${name}`);
    expect(await ws.list("Projects/Client A/_assets")).toEqual([name]);
  });

  test("a failed upload says so", async () => {
    await openPage("Projects/Client A.md");
    ws.failUploads(1);
    await addImage();
    await expect.poll(() => manager.getSnapshot().note ?? "").toContain('Couldn\'t add the image "my photo.png"');
  });

  // Gate review, 2026-12-22 (gate1-window.md, finding 9).
  test("a pasted image that couldn't be stored leaves nothing on the page", async () => {
    await openPage("Projects/Client A.md");
    ws.failUploads(1);
    pasteFile(png("photo.png"));
    await expect.poll(() => manager.getSnapshot().note ?? "").toContain("Couldn't add the image");
    await new Promise((r) => setTimeout(r, 300));
    expect(editor().textContent).toBe("Notes.");
  });

  test("of two images pasted together, one that couldn't be stored doesn't take the other with it, however late it fails", async () => {
    manager.dispose();
    manager = new PageManager({
      ...tauriPageStore,
      saveAttachment: async (page, name, data) => {
        if (name !== "bad.png") return tauriPageStore.saveAttachment(page, name, data);
        await new Promise((r) => setTimeout(r, 1800)); // past what counts as just after the paste
        throw { kind: "io", message: "No space left on device" };
      },
    });
    manager.attach(container);
    await openPage("Projects/Client A.md");
    pasteFile(png("good.png"), png("bad.png"));
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Projects/Client A.md")).toBe("Notes.\n\n![](./Client%20A/_assets/good.png)\n");
  });

  test("closing doesn't wait forever for a stuck upload", async () => {
    manager.dispose();
    manager = new PageManager(serializedPageStore(tauriPageStore), { uploadWaitMs: 300 });
    manager.attach(container);
    await openPage("Projects/Client A.md");
    ws.delayUploads(3000);
    await addImage();
    const started = performance.now();
    expect(await manager.closeCurrent()).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(manager.getSnapshot().note).toContain("still being added");
    // The image file itself still arrives in the page's folder.
    await expect
      .poll(() => ws.list("Projects/Client A/_assets", { missingOk: true }), { timeout: 5000 })
      .toEqual(["my photo.png"]);
  });

  test("the next page says that a picture didn't get into the one that was left", async () => {
    manager.dispose();
    manager = new PageManager(serializedPageStore(tauriPageStore), { uploadWaitMs: 300 });
    manager.attach(container);
    await openPage("Projects/Client A.md");
    ws.delayUploads(3000);
    await addImage();
    await openPage("Three.md");
    expect(manager.getSnapshot().note).toBe("A picture was still being added to “Client A”, so it isn't saved on that page.");
    // Said once: not on the page after that.
    await openPage("Projects/Client A.md");
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("it is said also when the page's earlier version couldn't be kept", async () => {
    manager.dispose();
    manager = new PageManager(serializedPageStore(tauriPageStore), { uploadWaitMs: 300 });
    manager.attach(container);
    await openPage("Projects/Client A.md");
    await userEvent.keyboard("typed ");
    ws.delayUploads(3000);
    ws.failKeeping(5);
    await addImage();
    await openPage("Three.md");
    expect(manager.getSnapshot().note).toMatch(/A picture was still being added to “Client A”.*Earlier versions of your pages can't be kept|Earlier versions of your pages can't be kept.*A picture was still being added/);
  });

  test("a page that can't be left says it itself, and the next one doesn't", async () => {
    manager.dispose();
    let full = true;
    manager = new PageManager(
      serializedPageStore({ ...tauriPageStore, writePage: (...args) => (full ? Promise.reject({ kind: "io", message: "No space left on device" }) : tauriPageStore.writePage(...args)) }),
      { uploadWaitMs: 300 },
    );
    manager.attach(container);
    await openPage("Projects/Client A.md");
    ws.delayUploads(3000);
    await addImage();
    await userEvent.keyboard("more");
    expect(await manager.open("Three.md")).toBe(false);
    expect(manager.getSnapshot().note).toContain("still being added to “Client A”");
    manager.dismissNote();
    await expect.poll(() => ws.list("Projects/Client A/_assets", { missingOk: true }), { timeout: 5000 }).toEqual(["my photo.png"]);
    full = false;
    await manager.session!.saveAll();
    expect(await manager.open("Three.md")).toBe(true);
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("closing a page waits for an upload in flight", async () => {
    await openPage("Projects/Client A.md");
    ws.delayUploads(1000);
    await addImage();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Projects/Client A.md")).toBe("Notes.\n\n![](./Client%20A/_assets/my%20photo.png)\n");
  });
});

// Gate review, 2026-12-22 (gate1-window.md, finding 10).
test("a page that couldn't be read is read again when it is asked for again", async () => {
  await ws.setMode("Three.md", 0o000);
  await manager.open("Three.md");
  expect(manager.session!.status.state).toBe("error");
  await ws.setMode("Three.md", 0o644);
  await manager.open("Three.md");
  expect(manager.session!.status.state).toBe("clean");
  expect(editor().textContent).toContain("First paragraph.");
});
