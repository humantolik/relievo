// Images and embeds in the editor (gaps 32, 33).
//
// The file: `![caption|300](…)` (FORMAT "Other blocks", Obsidian's width).
// Crepe's block image keeps its resize ratio in the alt text and its caption
// in the title, so `![A photo](x.png)` would be saved `![1.00](x.png)`. Here
// the alt text is split: the caption (shown in the caption box) and the size
// (`300`, `300x200`; lib/imageAlt.ts), kept apart so editing the caption keeps
// the size, and joined back on save as they were. The title is kept; Crepe's
// ratio (an on-screen size) is never written. Inline images, and images that
// start a list item (which stay inline, editorSetup.ts), keep their alt text
// as it is; their size is only shown.
//
// The screen: Crepe's node views, wrapped. A size is applied as the width
// (and height) the image is shown at. Crepe's resize handle changed the
// height and saved nothing; here it sits on the right edge, resizes the
// width, and a drag saves the new width as `|W` (a height keeps its
// proportion). A press that doesn't move writes nothing, and nothing is
// written when an image loads.
//
// Embeds (lib/embeds.ts: a YouTube video or a post on X, as Obsidian embeds
// them) are shown as a link card, block or inline, instead of an image that
// would load the provider's page on every open and show broken. The card
// loads nothing; its link opens the page in the browser (linkClicks.ts).
//
// A picture from the web (`![](https://…)` that isn't an embed; the owner's
// choice of 2026-12-01, docs/DECISIONS.md) is shown as a preview at most
// 240 px tall with a marker naming its site (`data-web` on the node view's
// element, images.css); a plain click on the picture shows it whole over the
// page (imageViewer.ts). Nothing in the file changes.

import { imageBlockSchema } from "@milkdown/kit/component/image-block";
import { nodeViewCtx, SchemaReady } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorView, NodeView, NodeViewConstructor } from "@milkdown/kit/prose/view";
import { embedOf, type Embed } from "../lib/embeds";
import { imageSize, joinImageAlt, resizedTo, splitImageAlt } from "../lib/imageAlt";
import { openImageViewer, siteOf } from "./imageViewer";
import { DRAG_PX } from "./linkClicks";
import "./images.css";

/** The block image's alt text as caption and size, and its title (see the top). */
export const blockImageAlt = (ctx: Ctx) => {
  ctx.update(imageBlockSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, title: { default: null }, size: { default: null } },
      // Copy and paste inside the editor goes through the DOM: keep the title
      // and size there too (the stock toDOM writes every attribute).
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const attrs = rule.getAttrs?.(dom);
          if (attrs === false || attrs === null) return attrs as false | null;
          const size = dom.getAttribute("size");
          return {
            ...(attrs as Record<string, unknown> | undefined),
            title: dom.getAttribute("title"),
            size: size !== null && splitImageAlt(`|${size}`).size === size ? size : null,
          };
        },
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          const { caption, size } = splitImageAlt((node.alt as string | null) ?? "");
          state.addNode(type, {
            src: node.url as string,
            caption,
            size,
            title: (node.title as string | null) ?? null,
            ratio: 1,
          });
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          state.openNode("paragraph");
          state.addNode("image", undefined, undefined, {
            url: node.attrs.src,
            alt: joinImageAlt(node.attrs.caption as string, node.attrs.size as string | null),
            title: node.attrs.title,
          });
          state.closeNode();
        },
      },
    };
  });
};

/** Shows `size` on an image view's element (images.css reads it). */
export function showSize(dom: HTMLElement, size: string | null) {
  const dims = imageSize(size);
  if (dims) {
    dom.dataset.imageWidth = String(dims.width);
    dom.style.setProperty("--relievo-image-width", `${dims.width}px`);
  } else {
    delete dom.dataset.imageWidth;
    dom.style.removeProperty("--relievo-image-width");
  }
  if (dims?.height) {
    dom.dataset.imageHeight = String(dims.height);
    dom.style.setProperty("--relievo-image-height", `${dims.height}px`);
  } else {
    delete dom.dataset.imageHeight;
    dom.style.removeProperty("--relievo-image-height");
  }
}

/** Whether `src` is a picture from the web (an embed isn't: it is a card). */
export const isWebImage = (src: string) => /^https?:\/\//i.test(src) && embedOf(src) === null;

/** Marks an image view's element as a picture from the web, naming its site
 * (images.css draws the preview's size and the marker from it). */
function showWeb(dom: HTMLElement, src: string) {
  if (isWebImage(src)) {
    const site = siteOf(src);
    dom.dataset.web = site;
    // For the marker drawn on the picture's wrapper, which attr() can't reach.
    dom.style.setProperty("--relievo-web-site", `"${site.replace(/["\\\n]/g, "")}"`);
  } else {
    delete dom.dataset.web;
    dom.style.removeProperty("--relievo-web-site");
  }
}

const MISSING = "missingPicture";
/** Whether the app stays out of the picture at a link (`.notebookignore`). */
type KeptOut = (src: string) => boolean;

/** A picture that isn't there says so, with its name, where it would be
 * (images.css): a page showed nothing at all in its place. By the picture's own
 * events, since one added a moment ago isn't in the listing yet. Returns what
 * stops listening. */
export function saysMissing(dom: HTMLElement, src: () => string, keptOut: KeptOut): () => void {
  const seen = (e: Event) => {
    if (!(e.target instanceof HTMLImageElement)) return;
    if (e.type === "load") {
      // (One that is taller than wide is no wider than lets it be seen whole: images.css.)
      if (e.target instanceof HTMLImageElement) dom.toggleAttribute("data-tall", e.target.naturalHeight > e.target.naturalWidth);
      return sayMissing(dom, null);
    }
    const at = src();
    if (at !== "") sayMissing(dom, missingText(at, keptOut(at)));
  };
  // (Neither event bubbles.)
  dom.addEventListener("error", seen, true);
  dom.addEventListener("load", seen, true);
  return () => {
    dom.removeEventListener("error", seen, true);
    dom.removeEventListener("load", seen, true);
  };
}

/** Puts `says` in the place of a picture (images.css); null: the picture is there. */
export function sayMissing(dom: HTMLElement, says: string | null) {
  if (says === null) {
    delete dom.dataset[MISSING];
    dom.removeAttribute("role");
    dom.removeAttribute("aria-label");
    return;
  }
  dom.dataset[MISSING] = says;
  dom.style.setProperty("--relievo-missing", JSON.stringify(says));
  dom.setAttribute("role", "img");
  dom.setAttribute("aria-label", says);
}

/** What stands in the place of a picture that isn't shown: its file's name, or
 * the site it is on, and why. */
export function missingText(src: string, keptOut: boolean): string {
  if (isWebImage(src)) return `The picture from ${siteOf(src)} can't be loaded`;
  if (/^(data|blob):/i.test(src)) return "This picture can't be shown";
  const name = fileNameIn(src);
  return keptOut ? `The app stays out of “${name}” (.notebookignore)` : `The picture “${name}” isn't there`;
}

/** The file name a picture's address ends in, as a person reads it. */
function fileNameIn(src: string): string {
  const name = src.slice(src.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Pictures that look for their file themselves (embeddedPictures.ts). */
const lookers = new WeakMap<Element, () => void>();
export const lookAgainWith = (dom: Element, look: () => void) => void lookers.set(dom, look);

let looks = 0;
/** A listing came: the pictures that weren't there may be by now. (With a query of
 * its own each time, which the app's protocol ignores: WebKit remembers that an
 * address failed. The page's own address of the picture stays as it is.) */
export function lookForPicturesAgain(page: HTMLElement) {
  looks++;
  for (const embed of page.querySelectorAll(".wikilink-embed")) lookers.get(embed)?.();
  for (const img of page.querySelectorAll<HTMLImageElement>("[data-missing-picture]:not([data-web]) img")) img.src = `${img.src.split("?", 1)[0]}?${looks}`;
}

/**
 * Opens the viewer for a plain click on the picture of an image view whose
 * node is a picture from the web (`picture` gives its address and caption, or
 * null): not on the resize handle or the caption, not for a press that moved
 * (a drag), a modifier click, another button or a double click's second
 * click, and not for a picture inside a link (the link opens). The selection
 * is left to ProseMirror, as for any click. Returns what stops listening and
 * closes a viewer it opened.
 */
function opensViewer(dom: HTMLElement, picture: () => { src: string; caption: string } | null): () => void {
  let down: { x: number; y: number } | null = null;
  let close: (() => void) | null = null;
  const onDown = (e: PointerEvent) => {
    down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  };
  const onClick = (e: MouseEvent) => {
    const start = down;
    down = null;
    const image = e.target instanceof Element ? e.target.closest("img") : null;
    if (!image || !dom.contains(image) || image.closest("a")) return;
    if (e.button !== 0 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.detail > 1) return;
    if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_PX) return;
    const shown = picture();
    if (shown) close = openImageViewer(shown.src, shown.caption, image);
  };
  dom.addEventListener("pointerdown", onDown, true);
  dom.addEventListener("click", onClick);
  return () => {
    dom.removeEventListener("pointerdown", onDown, true);
    dom.removeEventListener("click", onClick);
    close?.();
  };
}

/** The narrowest an image can be dragged to. */
const MIN_WIDTH = 24;

/**
 * Width-based resizing on a block image view's handle, in place of Crepe's.
 * Returns what stops listening.
 */
function resizable(dom: HTMLElement, view: EditorView, pos: () => number | undefined, node: () => ProseNode): () => void {
  const onDown = (e: PointerEvent) => {
    const handle = e.target instanceof Element ? e.target.closest(".image-resize-handle") : null;
    if (!handle || !dom.contains(handle)) return;
    // Crepe's own handler (on the handle) would resize the height.
    e.preventDefault();
    e.stopPropagation();
    const image = dom.querySelector<HTMLImageElement>(".image-wrapper img");
    if (!view.editable || e.button !== 0 || !image) return;
    const start = image.getBoundingClientRect().width;
    const startX = e.clientX;
    const widest = dom.getBoundingClientRect().width;
    const startSize = node().attrs.size as string | null;
    let width = start;
    const move = (m: PointerEvent) => {
      m.preventDefault();
      // The image is centered: its right edge moves half as far as its width.
      width = Math.min(widest, Math.max(MIN_WIDTH, start + 2 * (m.clientX - startX)));
      showSize(dom, resizedTo(startSize, width));
    };
    const noDrag = (d: DragEvent) => d.preventDefault();
    // Bubble phase, after the page notes the press as the person's input.
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      dom.removeEventListener("dragstart", noDrag, true);
      const at = pos();
      if (Math.round(width) === Math.round(start) || at === undefined || !view.editable) {
        showSize(dom, node().attrs.size as string | null);
        return;
      }
      view.dispatch(view.state.tr.setNodeAttribute(at, "size", resizedTo(startSize, width)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    dom.addEventListener("dragstart", noDrag, true);
  };
  dom.addEventListener("pointerdown", onDown, true);
  return () => dom.removeEventListener("pointerdown", onDown, true);
}

/** Keystrokes this close together are undone as one. */
const CAPTION_RUN_MS = 1000;

/**
 * What is typed in a block image's caption box goes into the page at once, as
 * all typing does. Crepe keeps it aside for a second, or until the box loses
 * the focus, and nothing knew of it meanwhile: Cmd+Q, a window close or a crash
 * lost it. Returns what stops listening.
 */
function storesCaption(dom: HTMLElement, view: EditorView, pos: () => number | undefined, node: () => ProseNode): () => void {
  const isBox = (e: Event) => e.target instanceof HTMLInputElement && e.target.matches(".caption-input");
  let run = {};
  let last = Number.NEGATIVE_INFINITY;
  const onInput = (e: Event) => {
    if (!isBox(e)) return;
    // Crepe's own handlers, on the box, would store it again later.
    e.stopPropagation();
    const caption = (e.target as HTMLInputElement).value;
    const at = pos();
    if (at === undefined || !view.editable || caption === node().attrs.caption) return;
    if (e.timeStamp - last > CAPTION_RUN_MS) run = {};
    last = e.timeStamp;
    // (The undo history joins changes with the same `composition`; it can't tell
    // by their place, as it does for typed text, that these belong together.)
    view.dispatch(view.state.tr.setNodeAttribute(at, "caption", caption).setMeta("composition", run));
  };
  const onBlur = (e: Event) => {
    if (isBox(e)) e.stopPropagation();
  };
  dom.addEventListener("input", onInput, true);
  dom.addEventListener("blur", onBlur, true);
  return () => {
    dom.removeEventListener("input", onInput, true);
    dom.removeEventListener("blur", onBlur, true);
  };
}

/**
 * The button that opens the caption box puts the caret in it: it stayed in the
 * text, so the caption was typed into the paragraph above the picture (tester 1,
 * finding 16). Returns what stops listening.
 */
function opensCaption(dom: HTMLElement): () => void {
  const onDown = (e: Event) => {
    if (!(e.target instanceof Element) || !e.target.closest(".image-wrapper > .operation")) return;
    // Crepe draws the box a moment after the press.
    const wait = new MutationObserver(() => {
      const box = dom.querySelector<HTMLInputElement>(".caption-input");
      if (!box) return;
      wait.disconnect();
      box.focus();
    });
    if (dom.querySelector(".caption-input")) return;
    wait.observe(dom, { childList: true, subtree: true });
    setTimeout(() => wait.disconnect(), 1000);
  };
  dom.addEventListener("pointerdown", onDown, true);
  return () => dom.removeEventListener("pointerdown", onDown, true);
}

const ICONS: Record<Embed["provider"], string> = { youtube: "▶", x: "𝕏" };

/** A link card for an embed: nothing in it loads anything. */
function embedCard(node: ProseNode, embed: Embed, caption: string, inline: boolean): NodeView {
  const tag = inline ? "span" : "div";
  const dom = document.createElement(tag);
  dom.className = `relievo-embed ${inline ? "relievo-embed-inline" : "relievo-embed-block"}`;
  dom.dataset.provider = embed.provider;
  dom.contentEditable = "false";
  const icon = document.createElement("span");
  icon.className = "relievo-embed-icon";
  icon.textContent = ICONS[embed.provider];
  const title = document.createElement("span");
  title.className = "relievo-embed-title";
  title.textContent = caption || embed.label;
  const open = document.createElement("span");
  open.className = "relievo-embed-open";
  open.dataset.href = embed.url;
  open.title = `Open ${embed.url}`;
  open.textContent = embed.url.replace(/^https?:\/\/(www\.)?/i, "");
  dom.append(icon, title, open);
  return {
    dom,
    // Any change draws the card again (or the image, if it is one now).
    update: (next) => next.eq(node),
    selectNode: () => dom.classList.add("selected"),
    deselectNode: () => dom.classList.remove("selected"),
    ignoreMutation: () => true,
  };
}

type Pos = () => number | undefined;
const posOf = (getPos: unknown): Pos => (typeof getPos === "function" ? (getPos as Pos) : () => undefined);

function blockView(stock: NodeViewConstructor, keptOut: KeptOut): NodeViewConstructor {
  return (node, view, getPos, decorations, innerDecorations) => {
    const embed = embedOf(node.attrs.src as string);
    if (embed) return embedCard(node, embed, node.attrs.caption as string, false);
    const inner = stock(node, view, getPos, decorations, innerDecorations);
    const dom = inner.dom as HTMLElement;
    let current = node;
    showSize(dom, node.attrs.size as string | null);
    showWeb(dom, node.attrs.src as string);
    const stop = resizable(dom, view, posOf(getPos), () => current);
    const stopMissing = saysMissing(dom, () => current.attrs.src as string, keptOut);
    const stopCaption = storesCaption(dom, view, posOf(getPos), () => current);
    const stopOpening = opensCaption(dom);
    const stopViewer = opensViewer(dom, () => {
      const src = current.attrs.src as string;
      return isWebImage(src) ? { src, caption: current.attrs.caption as string } : null;
    });
    return {
      ...inner,
      update: (next, decos, innerDecos) => {
        if (next.type !== current.type || embedOf(next.attrs.src as string)) return false;
        if (inner.update && !inner.update(next, decos, innerDecos)) return false;
        current = next;
        showSize(dom, next.attrs.size as string | null);
        showWeb(dom, next.attrs.src as string);
        return true;
      },
      destroy: () => {
        stop();
        stopMissing();
        stopCaption();
        stopOpening();
        stopViewer();
        inner.destroy?.();
      },
    };
  };
}

function inlineView(stock: NodeViewConstructor, keptOut: KeptOut): NodeViewConstructor {
  return (node, view, getPos, decorations, innerDecorations) => {
    const { caption, size } = splitImageAlt((node.attrs.alt as string | null) ?? "");
    const embed = embedOf(node.attrs.src as string);
    if (embed) return embedCard(node, embed, caption, true);
    const inner = stock(node, view, getPos, decorations, innerDecorations);
    const dom = inner.dom as HTMLElement;
    let current = node;
    showSize(dom, size);
    showWeb(dom, node.attrs.src as string);
    const stopMissing = saysMissing(dom, () => current.attrs.src as string, keptOut);
    const stopViewer = opensViewer(dom, () => {
      const src = current.attrs.src as string;
      return isWebImage(src) ? { src, caption: splitImageAlt((current.attrs.alt as string | null) ?? "").caption } : null;
    });
    return {
      ...inner,
      update: (next, decos, innerDecos) => {
        if (next.type !== current.type || embedOf(next.attrs.src as string)) return false;
        if (inner.update && !inner.update(next, decos, innerDecos)) return false;
        current = next;
        showSize(dom, splitImageAlt((next.attrs.alt as string | null) ?? "").size);
        showWeb(dom, next.attrs.src as string);
        return true;
      },
      destroy: () => {
        stopMissing();
        stopViewer();
        inner.destroy?.();
      },
    };
  };
}

/**
 * Wraps Crepe's image node views (see the top). They are registered when the
 * schema is ready, by plugins Crepe adds before this one, so they are in
 * `nodeViewCtx` when this runs; the editor view reads it later.
 */
export const imageViews = (keptOut: KeptOut = () => false): MilkdownPlugin => (ctx) => async () => {
  await ctx.wait(SchemaReady);
  const wrap: Record<string, (stock: NodeViewConstructor, keptOut: KeptOut) => NodeViewConstructor> = { "image-block": blockView, image: inlineView };
  let wrapped = 0;
  ctx.update(nodeViewCtx, (views) =>
    views.map(([id, view]) => {
      if (!wrap[id]) return [id, view];
      wrapped++;
      return [id, wrap[id](view, keptOut)];
    }),
  );
  if (wrapped !== 2) console.error(`images.ts: wrapped ${wrapped} of Crepe's 2 image views`);
};
