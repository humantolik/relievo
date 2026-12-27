// Image width and embeds in the real editor (gaps 32, 33). The fixtures
// blocks/image-width.md and blocks/embed.md check the bytes of what a file
// has; here: what is shown, what an edit writes, and that nothing is written
// or fetched just by opening.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import embedPage from "../../fixtures/blocks/embed.md?raw";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { Selection } from "@milkdown/kit/prose/state";
import { closeImageViewer, openImageViewer } from "./imageViewer";
import { PageManager } from "./pageManager";

/** The real openUrl, recorded. */
const opener = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@tauri-apps/plugin-opener", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tauri-apps/plugin-opener")>();
  return {
    ...real,
    openUrl: async (url: string | URL) => {
      opener.urls.push(String(url));
    },
  };
});

// A 1×1 PNG: it loads in the test browser, unlike relievo:// links.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

// A picture "from the web": a real PNG the test server has, over http.
const WEB = `${location.origin}/src-tauri/icons/128x128.png`;
const TALL = `${location.origin}/src-tauri/icons/icon.png`;

const PAGES = {
  "Web.md": `![A view](${WEB})\n\nText.\n\n![local](${PNG})\n\nAn icon ![tiny](${WEB}) inline, and [![linked](${WEB})](https://example.com/page).\n`,
  "WebSized.md": `![A view|100](${WEB})\n\nText.\n`,
  // 512×512: taller than the preview may be.
  "WebTall.md": `![Tall](${TALL})\n\nText.\n`,
  "WebTallSized.md": `![Tall|400](${TALL})\n\nText.\n`,
  "Sized.md": `![photo|300](${PNG})\n\nText.\n`,
  "Both.md": `![photo|300x200](${PNG})\n\nText.\n`,
  "Plain.md": `![](${PNG})\n\nText.\n`,
  "Inline.md": `An icon ![icon|32](${PNG}) inline.\n\n- ![lead|40](${PNG}) in a list\n`,
  "Embeds.md": embedPage,
  "Empty.md": "",
};

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  opener.urls = [];
  ws = await createTestWorkspace(PAGES);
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
const block = () => editor().querySelector<HTMLElement>(".milkdown-image-block")!;
const blockImage = () => block().querySelector<HTMLImageElement>(".image-wrapper img")!;
const writesTo = (path: string) => ws.writes().filter((call) => call.args.path === path);

async function openPage(path: keyof typeof PAGES) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

async function loaded(img: () => HTMLImageElement) {
  await expect.poll(() => img()?.complete && img().naturalWidth > 0).toBe(true);
  // Crepe sizes the image on its load event.
  await new Promise((r) => setTimeout(r, 50));
}

/** Drags the resize handle of the image block by `dx` pixels, with the real mouse. */
async function dragHandle(dx: number) {
  await userEvent.hover(blockImage());
  const handle = block().querySelector<HTMLElement>(".image-resize-handle")!;
  const box = handle.getBoundingClientRect();
  const image = blockImage().getBoundingClientRect();
  await userEvent.dragAndDrop(handle, blockImage(), {
    sourcePosition: { x: box.width / 2, y: box.height / 2 },
    targetPosition: { x: box.left + box.width / 2 + dx - image.left, y: box.top + box.height / 2 - image.top },
  });
  await new Promise((r) => setTimeout(r, 50));
}

describe("image width (|300)", () => {
  test("is applied, and the caption box shows only the caption", async () => {
    await openPage("Sized.md");
    await loaded(blockImage);
    expect(Math.round(blockImage().getBoundingClientRect().width)).toBe(300);
    expect(block().querySelector<HTMLInputElement>(".caption-input")!.value).toBe("photo");
    expect(await manager.closeCurrent()).toBe(true);
    // Showing it wrote nothing.
    expect(writesTo("Sized.md")).toEqual([]);
  });

  test("|WxH sets both", async () => {
    await openPage("Both.md");
    await loaded(blockImage);
    const box = blockImage().getBoundingClientRect();
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([300, 200]);
  });

  test("is kept when the caption is edited", async () => {
    await openPage("Sized.md");
    await loaded(blockImage);
    const caption = block().querySelector<HTMLInputElement>(".caption-input")!;
    await userEvent.click(caption);
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}Beach");
    // The caption is stored when the box loses focus.
    await userEvent.click(editor().querySelector("p")!);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Sized.md")).toBe(PAGES["Sized.md"].replace("![photo|300]", "![Beach|300]"));
  });

  // Gate review, 2026-12-22 (gate1-data-safety.md, finding 3): Crepe keeps a typed
  // caption out of the page for a second, and neither Quit nor closing the
  // window takes the focus from its box first.
  test.each(["flushAll", "keepForQuit"] as const)("a caption typed right before the app goes is kept (%s: Cmd+Q and a window close, the system's quit)", async (leave) => {
    await openPage("Sized.md");
    await loaded(blockImage);
    const caption = block().querySelector<HTMLInputElement>(".caption-input")!;
    await userEvent.click(caption);
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}Beach");
    expect(caption.value).toBe("Beach");
    expect(document.activeElement).toBe(caption);
    // True: the app may go, everything typed is kept.
    expect(await manager[leave]()).toBe(true);
    const kept = [await ws.read("Sized.md"), ...(await ws.recoveries()).map((copy) => copy.text)];
    expect(kept).toContain(PAGES["Sized.md"].replace("![photo|300]", "![Beach|300]"));
  });

  test("a caption typed in is in the recovery copy at once, as any typing, and the caret stays where it is typed", async () => {
    await openPage("Sized.md");
    await loaded(blockImage);
    const caption = block().querySelector<HTMLInputElement>(".caption-input")!;
    await userEvent.click(caption);
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}Bch");
    caption.setSelectionRange(1, 1);
    await userEvent.keyboard("ea");
    expect([caption.value, caption.selectionStart]).toEqual(["Beach", 3]);
    await expect
      .poll(async () => (await ws.recoveries()).map((copy) => copy.text), { timeout: 400 })
      .toEqual([PAGES["Sized.md"].replace("![photo|300]", "![Beach|300]")]);
  });

  test("its button opens the caption box with the caret in it, and closes it again", async () => {
    await openPage("Plain.md");
    await loaded(blockImage);
    await userEvent.click(editor().querySelector("p")!);
    expect(block().querySelector(".caption-input")).toBeNull();
    await userEvent.hover(blockImage());
    const button = block().querySelector<HTMLElement>(".operation-item")!;
    await userEvent.click(button);
    await expect.poll(() => document.activeElement).toBe(block().querySelector(".caption-input"));
    await userEvent.keyboard("On the beach");
    expect(manager.session!.currentMarkdown()).toBe(PAGES["Plain.md"].replace("![]", "![On the beach]"));
    await userEvent.click(button);
    await expect.poll(() => block().querySelector(".caption-input")).toBeNull();
  });

  test("a typed caption is undone in one step", async () => {
    await openPage("Sized.md");
    await loaded(blockImage);
    await userEvent.click(block().querySelector<HTMLInputElement>(".caption-input")!);
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}Beach");
    await userEvent.click(editor().querySelector("p")!);
    expect(manager.session!.currentMarkdown()).toContain("![Beach|300]");
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(manager.session!.currentMarkdown()).toContain("![photo|300]");
  });

  test("a resize is saved as the new width", async () => {
    await openPage("Sized.md");
    await loaded(blockImage);
    await dragHandle(-50);
    const shown = Math.round(blockImage().getBoundingClientRect().width);
    expect(shown).toBeGreaterThan(150);
    expect(shown).toBeLessThan(250);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Sized.md")).toBe(PAGES["Sized.md"].replace("|300]", `|${shown}]`));
  });

  test("a resize keeps a height's proportion", async () => {
    await openPage("Both.md");
    await loaded(blockImage);
    await dragHandle(-75);
    expect(await manager.closeCurrent()).toBe(true);
    const [, w, h] = /!\[photo\|(\d+)x(\d+)\]/.exec(await ws.read("Both.md"))!;
    expect(Number(w)).toBeLessThan(300);
    expect(Math.abs(Number(h) - (Number(w) * 2) / 3)).toBeLessThanOrEqual(1);
  });

  test("an image without a width gets one when it is resized", async () => {
    await openPage("Plain.md");
    await loaded(blockImage);
    const before = blockImage().getBoundingClientRect().width;
    await dragHandle(-40);
    const shown = Math.round(blockImage().getBoundingClientRect().width);
    expect(shown).toBeLessThan(before);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Plain.md")).toBe(PAGES["Plain.md"].replace("![]", `![|${shown}]`));
  });

  test("a photo taller than wide is seen whole in the window, its proportions kept; a wide one and one with a width of its own are as they were", async () => {
    const photo = (width: number, height: number) => Object.assign(document.createElement("canvas"), { width, height }).toDataURL("image/png");
    const shown = async (text: string) => {
      const name = `Photo ${text.length}.md`;
      await ws.writeOutside(name, text);
      await manager.open(name);
      await loaded(blockImage);
      const { width, height } = blockImage().getBoundingClientRect();
      expect(await manager.closeCurrent()).toBe(true);
      expect(writesTo(name)).toEqual([]);
      return [Math.round(width), Math.round(height)];
    };
    const [width, height] = await shown(`![](${photo(900, 1600)})\n\nText.\n`);
    expect(height).toBe(window.innerHeight - 180);
    expect(width).toBe(Math.round((height * 900) / 1600));
    expect((await shown(`![](${photo(1600, 900)})\n\nText.\n`))[0]).toBeGreaterThan(500);
    expect(await shown(`![|500](${photo(900, 1600)})\n\nText.\n`)).toEqual([500, Math.round((500 * 1600) / 900)]);
  });

  test("a press on the handle that doesn't move writes nothing", async () => {
    // An image without a width: a press must not give it one.
    await openPage("Plain.md");
    await loaded(blockImage);
    await userEvent.hover(blockImage());
    await userEvent.click(block().querySelector<HTMLElement>(".image-resize-handle")!);
    await new Promise((r) => setTimeout(r, 50));
    expect(block().dataset.imageWidth).toBeUndefined();
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Plain.md")).toEqual([]);
  });

  test("the caption button works on an image loaded with the page", async () => {
    await openPage("Plain.md");
    await loaded(blockImage);
    expect(block().querySelector(".caption-input")).toBeNull();
    await userEvent.hover(blockImage());
    await userEvent.click(block().querySelector<HTMLElement>(".operation-item")!);
    await expect.poll(() => block().querySelector(".caption-input")).not.toBeNull();
  });

  test("is shown on inline images and list-lead images, and their text is kept", async () => {
    await openPage("Inline.md");
    const inline = () => Array.from(editor().querySelectorAll<HTMLImageElement>("img.image-inline"));
    await expect.poll(() => inline().length).toBe(2);
    await loaded(() => inline()[0]);
    await loaded(() => inline()[1]);
    expect(inline().map((img) => Math.round(img.getBoundingClientRect().width))).toEqual([32, 40]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Inline.md")).toEqual([]);
  });

  test("copied and pasted, a block image keeps its width", async () => {
    await openPage("Sized.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.child(0).nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    expect(manager.session!.currentMarkdown().match(/!\[photo\|300\]/g)).toHaveLength(2);
  });
});

describe("embeds (![](https://youtube…))", () => {
  const sources = () =>
    [...Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src") ?? ""),
      ...Array.from(container.querySelectorAll("iframe")).map((f) => f.getAttribute("src") ?? "")];

  test("are shown as link cards; nothing is loaded from the provider", async () => {
    await openPage("Embeds.md");
    const cards = Array.from(editor().querySelectorAll<HTMLElement>(".relievo-embed"));
    expect(cards.map((c) => [c.dataset.provider, c.querySelector(".relievo-embed-title")?.textContent])).toEqual([
      ["youtube", "YouTube video"],
      ["youtube", "A talk"],
      ["youtube", "YouTube video"],
    ]);
    expect(cards[2].classList.contains("relievo-embed-inline")).toBe(true);
    expect(sources().filter((src) => /youtu/.test(src))).toEqual([]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Embeds.md")).toEqual([]);
  });

  test("open in the browser from the card's link", async () => {
    await openPage("Embeds.md");
    await userEvent.click(editor().querySelectorAll<HTMLElement>(".relievo-embed-open")[1]);
    await expect.poll(() => opener.urls).toEqual(["https://youtu.be/dQw4w9WgXcQ"]);
  });

  test("an edit elsewhere keeps them as written", async () => {
    await openPage("Embeds.md");
    const view = manager.session!.view!;
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Embeds.md")).toBe(embedPage.replace(" in text.", " in text.!"));
  });

  test("a link typed into an empty image becomes a card", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    const imageBlock = view.state.schema.nodes["image-block"];
    view.dispatch(view.state.tr.replaceSelectionWith(imageBlock.create({ src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" })));
    await expect.poll(() => editor().querySelector(".relievo-embed")).not.toBeNull();
    expect(sources().filter((src) => /youtu/.test(src))).toEqual([]);
  });
});

describe("pictures from the web (![](https://…))", () => {
  const viewer = () => document.querySelector<HTMLElement>(".relievo-image-viewer");
  const blocks = () => Array.from(editor().querySelectorAll<HTMLElement>(".milkdown-image-block"));
  const webBlock = () => blocks().find((b) => b.dataset.web !== undefined)!;
  const webImage = () => webBlock().querySelector<HTMLImageElement>(".image-wrapper img")!;
  const inlines = () => Array.from(editor().querySelectorAll<HTMLElement>(".milkdown-image-inline"));

  // Through its own close, which also stops what it listens to.
  afterEach(() => closeImageViewer());

  test("are a preview at most 240 px tall, proportions kept, with a marker naming the site; a local picture isn't", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    const site = new URL(WEB).hostname;
    expect(webBlock().dataset.web).toBe(site);
    const style = getComputedStyle(webImage());
    expect([style.maxHeight, style.objectFit]).toEqual(["240px", "contain"]);
    // The 128 px icon fits: shown at its own size, not stretched or cut.
    expect(Math.round(webImage().getBoundingClientRect().height)).toBe(128);
    expect(getComputedStyle(webBlock().querySelector(".image-wrapper")!, "::after").content).toContain(site);
    const local = blocks().find((b) => b.dataset.web === undefined)!;
    expect(getComputedStyle(local.querySelector("img")!).maxHeight).toBe("none");
    // Inline ones too, one inside a link included (a click on that one opens the link).
    expect(inlines().map((i) => i.dataset.web)).toEqual([site, site]);
    expect(getComputedStyle(inlines()[0].querySelector("img")!).maxHeight).toBe("240px");
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Web.md")).toEqual([]);
  });

  test("a size from the file stays, and the preview is still at most 240 px tall", async () => {
    await openPage("WebSized.md");
    await loaded(webImage);
    expect(Math.round(webImage().getBoundingClientRect().width)).toBe(100);
    expect(getComputedStyle(webImage()).maxHeight).toBe("240px");
  });

  test("a tall picture is shown 240 px tall, its proportions kept, with or without a width from the file", async () => {
    for (const page of ["WebTall.md", "WebTallSized.md"] as const) {
      await openPage(page);
      await loaded(webImage);
      const box = webImage().getBoundingClientRect();
      expect([Math.round(box.width), Math.round(box.height)], page).toEqual([240, 240]);
      expect(await manager.closeCurrent()).toBe(true);
      expect(writesTo(page)).toEqual([]);
    }
  });

  test("a click shows it whole over the page; Escape closes it, and the page and its file are as they were", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    const before = await ws.read("Web.md");
    const doc = manager.session!.view!.state.doc;
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    const picture = viewer()!.querySelector<HTMLImageElement>(".relievo-image-viewer-picture")!;
    expect(picture.getAttribute("src")).toBe(WEB);
    expect(viewer()!.textContent).toContain("A view");
    expect(viewer()!.textContent).toContain(`From ${new URL(WEB).hostname}`);
    await expect.poll(() => picture.complete && picture.naturalHeight).toBe(128);
    // Outside the editor, so nothing in it can be typed into the page.
    expect(editor().contains(viewer())).toBe(false);
    expect(document.activeElement?.textContent).toBe("Close");

    await userEvent.keyboard("{Escape}");
    await expect.poll(viewer).toBeNull();
    expect(editor().contains(document.activeElement)).toBe(true);
    expect(manager.session!.view!.state.doc.eq(doc)).toBe(true);
    expect(manager.session!.status.state).toBe("clean");
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Web.md")).toEqual([]);
    expect(await ws.read("Web.md")).toBe(before);
  });

  test("closed, a click on the same picture, which is selected now, shows it again; nothing is laid over a selected picture", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    // (Written somewhere else first: the picture this page begins with is selected
    // from the start, without a ring.)
    const view = manager.session!.view!;
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    for (let time = 0; time < 2; time++) {
      await userEvent.click(webImage(), { timeout: 2000 });
      await expect.poll(viewer).not.toBeNull();
      await userEvent.keyboard("{Escape}");
      await expect.poll(viewer).toBeNull();
      expect(webBlock().classList.contains("selected")).toBe(true);
      expect([".image-wrapper", ".image-edit"].flatMap((part) => Array.from(webBlock().querySelectorAll(part)).map((el) => getComputedStyle(el, "::before").content)).filter((content) => content !== "none")).toEqual([]);
      const caption = webBlock().querySelector("input")!;
      expect(getComputedStyle(caption, "::selection").backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
  });

  test("a click on the picture in it keeps the keys in the viewer: Tab stays there, typing reaches no page, Escape closes it", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    const before = await ws.read("Web.md");
    const doc = manager.session!.view!.state.doc;
    const inViewer = () => viewer()?.contains(document.activeElement) ?? false;
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    const picture = viewer()!.querySelector<HTMLImageElement>(".relievo-image-viewer-picture")!;
    await userEvent.click(picture);
    expect(viewer()).not.toBeNull();
    expect(inViewer()).toBe(true);
    await userEvent.keyboard("{Tab}");
    expect(inViewer()).toBe(true);
    await userEvent.keyboard("zq");
    expect(inViewer()).toBe(true);
    await userEvent.click(picture);
    await userEvent.keyboard("{Escape}");
    await expect.poll(viewer).toBeNull();
    expect(editor().contains(document.activeElement)).toBe(true);
    expect(manager.session!.view!.state.doc.eq(doc)).toBe(true);
    expect(manager.session!.status.state).toBe("clean");
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Web.md")).toEqual([]);
    expect(await ws.read("Web.md")).toBe(before);
  });

  test("with the focus lost, or put into the page behind it, a key goes back to the viewer and never into the page", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    const doc = manager.session!.view!.state.doc;
    const inViewer = () => viewer()?.contains(document.activeElement) ?? false;
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await userEvent.keyboard("{Escape}");
    await expect.poll(viewer).toBeNull();

    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    // Something else (not the person) puts the focus into the page.
    manager.session!.view!.focus();
    await userEvent.keyboard("zq");
    expect(inViewer()).toBe(true);
    manager.session!.view!.focus();
    // Dispatched: a real Backspace with nothing editable focused would make WebKit go back.
    const backspace = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    editor().dispatchEvent(backspace);
    expect(backspace.defaultPrevented).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(viewer).toBeNull();
    expect(manager.session!.view!.state.doc.eq(doc)).toBe(true);
    expect(manager.session!.status.state).toBe("clean");
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo("Web.md")).toEqual([]);
  });

  test("a dialog that opens over it (from the menu) closes it and keeps its own keys", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    // As Dialogs.tsx draws one.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    const field = document.createElement("input");
    dialog.append(field);
    document.body.append(dialog);
    try {
      field.focus();
      await expect.poll(viewer).toBeNull();
      expect(document.activeElement).toBe(field);
      await userEvent.keyboard("ab");
      expect(field.value).toBe("ab");
    } finally {
      dialog.remove();
    }
  });

  test("Close and a click beside the picture close it too; an inline picture opens the same way", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    await userEvent.click(inlines()[0].querySelector("img")!);
    await expect.poll(viewer).not.toBeNull();
    expect(viewer()!.textContent).toContain("tiny");
    await userEvent.click(viewer()!.querySelector("button")!);
    await expect.poll(viewer).toBeNull();
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    // The second click of a double click that opened it doesn't close it.
    viewer()!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, detail: 2 }));
    expect(viewer()).not.toBeNull();
    // Backspace there is no "go back" for the window.
    const backspace = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    viewer()!.querySelector("button")!.dispatchEvent(backspace);
    expect(backspace.defaultPrevented).toBe(true);
    await userEvent.click(viewer()!, { position: { x: 5, y: 5 } });
    await expect.poll(viewer).toBeNull();
  });

  test("nothing opens for a local picture, a picture in a link, a Shift-click or a drag", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    const local = blocks().find((b) => b.dataset.web === undefined)!.querySelector("img")!;
    await userEvent.click(local);
    await userEvent.click(inlines()[1].querySelector("img")!);
    await userEvent.click(webImage(), { modifiers: ["Shift"] });
    const box = webImage().getBoundingClientRect();
    webImage().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: box.left + 10, clientY: box.top + 10 }));
    webImage().dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, detail: 1, clientX: box.left + 40, clientY: box.top + 10 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(viewer()).toBeNull();
  });

  test("closing the page closes its viewer", async () => {
    await openPage("Web.md");
    await loaded(webImage);
    await userEvent.click(webImage());
    await expect.poll(viewer).not.toBeNull();
    expect(await manager.open("Sized.md")).toBe(true);
    await expect.poll(viewer).toBeNull();
  });

  test("a picture that can't be loaded says so in the viewer", async () => {
    openImageViewer("http://127.0.0.1:9/missing.png", "", null);
    await expect.poll(() => viewer()?.querySelector<HTMLElement>(".relievo-image-viewer-error")?.hidden, { timeout: 5000 }).toBe(false);
    expect(viewer()!.textContent).toContain("This picture couldn't be loaded from 127.0.0.1.");
    expect(viewer()!.querySelector<HTMLImageElement>(".relievo-image-viewer-picture")!.hidden).toBe(true);
  });
});
