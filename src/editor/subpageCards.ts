// Subpage cards (FORMAT "Subpage cards", gap 21): a paragraph that holds only
// one link to a page is drawn as a card, with the page's icon, the link text as
// its title, and the page's first lines. Two that follow each other at the page's top
// level stand side by side; the last of an odd number, or one alone, has the row.
//
// A card is only a look. The document still holds a plain paragraph with a link
// or a wikilink, so the bytes on disk never depend on it: decorations add a
// class and data attributes to the paragraph (CSS draws the rest), a page is
// read only to show it, once its card is near the window and one after another, and
// nothing here changes the document, but for the person's Remove card. The title stays ordinary text, so selection, cut, copy,
// paste, undo and typing around it work as they do in any paragraph, and a
// paragraph that stops being a lone link just stops being a card.
//
// Only top-level paragraphs and paragraphs directly inside a quote or callout
// (nested ones too) are cards; not list items or table cells, nor a quote inside
// them. Clicks are linkClicks.ts's.

import type { Ctx } from "@milkdown/kit/ctx";
import { blockServiceInstance } from "@milkdown/kit/plugin/block";
import { trailingConfig } from "@milkdown/kit/plugin/trailing";
import type { Mark, Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { fileUrl } from "../lib/fileUrl";
import { fitted, type PagePreview } from "../lib/pagePreview";
import type { CardTarget, ClickedLink } from "./linkTarget";
import { wikilinkParts } from "./syntax/wikilinks";
import "./subpageCards.css";

export const CARD_CLASS = "subpage-card";
/** A page's card at the page's top level; and the two of a row. */
const TOP_CLASS = `${CARD_CLASS}-top`;
const FIRST_CLASS = `${CARD_CLASS}-first`;
const SECOND_CLASS = `${CARD_CLASS}-second`;
/** How many letters a row of a card's lines has, about, and how many rows there are
 * (subpageCards.css has the same): in one of two beside each other, in one that has the
 * page's width, and in a quote or a block. */
const ROOM = { half: [44, 3], whole: [94, 2], inside: [60, 1] } as const;
/** How far from the window a card's page is read already. */
const NEAR = "800px 0px";
/** How long the next page waits for one that is slow to read (in iCloud, say). */
const PATIENCE_MS = 250;
/** A card with the page's own icon before its name. A page without an `icon:` has
 * none there: a sign that says "a page" on every card says nothing about the page. */
const ICON_CLASS = `${CARD_CLASS}-icon`;
/** A card with the page's cover at its top (FORMAT `cover`), in place of its lines. */
const COVER_CLASS = `${CARD_CLASS}-cover`;

/** The one link a paragraph holds, or null: a wikilink (not an embed) alone, or
 * inline content that is all under one link. */
export function cardLinkOf(node: ProseNode): ClickedLink | null {
  if (node.type.name !== "paragraph" || node.childCount === 0) return null;
  const only = node.firstChild!;
  if (node.childCount === 1 && only.type.name === "wikilink") {
    const source = only.attrs.source as string;
    return wikilinkParts(source).embed ? null : { kind: "wikilink", source };
  }
  let link: Mark | null = null;
  for (let i = 0; i < node.childCount; i++) {
    const mark = node.child(i).marks.find((m) => m.type.name === "link");
    if (!mark || (link && (mark.attrs.href !== link.attrs.href || mark.attrs.title !== link.attrs.title))) return null;
    link = mark;
  }
  return { kind: "markdown", href: link!.attrs.href as string };
}

/** A page ending in a lone link gets the empty last line Milkdown gives a page
 * ending in a list or table (it isn't saved): a click below the card lands there,
 * and at the card's end typing would extend its link. */
export const lineAfterLastCard = (ctx: Ctx) => {
  ctx.update(trailingConfig.key, (prev) => ({
    ...prev,
    shouldAppend: (last, state) => prev.shouldAppend(last, state) || (last !== null && cardLinkOf(last) !== null),
  }));
};

/** Calls `visit` for each paragraph that holds one link where a card can be. */
function forEachLone(doc: ProseNode, visit: (pos: number, node: ProseNode, link: ClickedLink) => void) {
  const walk = (parent: ProseNode, start: number) => {
    parent.forEach((node, offset) => {
      const pos = start + offset;
      if (node.type.name === "blockquote") {
        walk(node, pos + 1);
        return;
      }
      const link = cardLinkOf(node);
      if (link) visit(pos, node, link);
    });
  };
  walk(doc, 0);
}

/** Whether the pointer is in the gap between two cards of a row. */
function betweenCards(view: EditorView, { clientX, clientY }: MouseEvent): boolean {
  return Array.from(view.dom.querySelectorAll(`:scope > .${SECOND_CLASS}`)).some((second) => {
    if (!isBeside(second)) return false;
    const [a, b] = [second.previousElementSibling!.getBoundingClientRect(), second.getBoundingClientRect()];
    return clientX >= a.right && clientX <= b.left && clientY >= a.top && clientY <= Math.max(a.bottom, b.bottom);
  });
}

/** What the cards of one open page ask of the app (PageManager). */
export interface CardHost {
  /** What a lone link draws as, by the last listing; null: a plain link. */
  target(link: ClickedLink): CardTarget | null;
  /** The icon and first lines of a page, read from disk and nothing else. */
  preview(path: string): Promise<PagePreview>;
  /** What was read of it before, shown until it is read again. */
  remembered?(path: string): PagePreview | null;
  /** Missing cards offer Remove card, and Restore when `canRestore` says the
   * page is in `.trash/`. Without this (a read-only workspace) they offer nothing. */
  missing?: {
    canRestore(link: ClickedLink): Promise<boolean>;
    /** Resolves when the restore has ended, whichever way. */
    restore(link: ClickedLink): Promise<void>;
  };
}

const key = new PluginKey<DecorationSet>("relievo-subpage-cards");

const linkKey = (link: ClickedLink) => (link.kind === "markdown" ? `m:${link.href}` : `w:${link.source}`);

/** Whether a card stands beside the one before it: where the page is narrow, the
 * second is under the first, as any block (subpageCards.css). */
const isBeside = (card: Element) => card.classList.contains(SECOND_CLASS) && card.getBoundingClientRect().left > card.previousElementSibling!.getBoundingClientRect().left + 1;

/** What the handle keeps from the second card of a row, as from every block. */
const HANDLE_GAP = 16;

/** A block's handle stands left of it; there the second card of a row has the first
 * one, so its handle stands right of it, in the page's margin. (Floating UI's
 * middleware, after the usual place is worked out.) */
export const besideSecondCard = {
  name: "besideSecondCard",
  fn: ({ elements, rects }: { elements: { reference: unknown }; rects: { reference: { x: number; width: number } } }) => {
    const block = (elements.reference as { contextElement?: Element }).contextElement;
    return block && isBeside(block) ? { x: rects.reference.x + rects.reference.width + HANDLE_GAP } : {};
  },
};

/** Crepe looks for the block under the pointer at the page's middle, which between
 * two cards is neither: there it is given the card on the pointer's side for the
 * page's box. */
function cardsAsBlocks(ctx: Ctx) {
  const service = ctx.get(blockServiceInstance.key);
  const usual = service.mousemoveCallback;
  service.mousemoveCallback = (view, event) => {
    const { left, width } = view.dom.getBoundingClientRect();
    const quarters = event.clientX < left + width / 2 ? [0.25, 0.75] : [0.75, 0.25];
    const root = view.root as Document;
    const card = quarters.map((part) => root.elementFromPoint(left + width * part, event.clientY)?.closest(`.${FIRST_CLASS}, .${SECOND_CLASS}`)).find((found) => found);
    if (!card) return usual(view, event);
    const dom = { getBoundingClientRect: () => card.getBoundingClientRect(), parentElement: view.dom.parentElement };
    const narrowed = new Proxy(view, {
      get: (target, name) => {
        if (name === "dom") return dom;
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return usual(narrowed, event);
  };
}

/** One open page's cards: its plugin, and what it has read of the pages they point to. */
export class SubpageCards {
  #host: CardHost;
  #view: EditorView | null = null;
  #previews = new Map<string, PagePreview>();
  /** Whether a missing card's page is in `.trash/`, by the card's link. */
  #restorable = new Map<string, boolean>();
  /** What was asked for since the last refresh. */
  #asked = new Set<string>();
  /** The cards whose pages weren't: one is asked for once its card is near. */
  #near: IntersectionObserver | null = null;
  #waiting = new Map<Element, string>();
  /** Pages to read, one at a time. */
  #toRead: string[] = [];
  #reading = false;
  #generation = 0;
  /** What the last drawing showed (#shown). */
  #drawn = "";

  readonly plugin = $prose(
    (ctx) =>
      new Plugin({
        key,
        state: {
          init: (_, state) => this.#decorate(state.doc),
          apply: (tr, set) => (tr.docChanged || tr.getMeta(key) ? this.#decorate(tr.doc) : set),
        },
        props: {
          decorations: (state) => key.getState(state),
          handleDOMEvents: {
            // Between the two cards of a row is nothing to write on: the caret would
            // go to the end of one's link, and what is typed into it.
            mousedown: (view, event) => {
              if (event.target !== view.dom || !betweenCards(view, event)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
        view: (view) => {
          this.#view = view;
          cardsAsBlocks(ctx);
          this.#near = new IntersectionObserver((seen) => this.#cameNear(seen), { root: view.dom.closest(".editor-pane"), rootMargin: NEAR });
          this.#load();
          return {
            update: (next, previous) => {
              if (next.state.doc !== previous.doc) this.#load();
            },
            destroy: () => {
              this.#view = null;
              this.#near?.disconnect();
              this.#waiting.clear();
              this.#toRead = [];
            },
          };
        },
      }),
  );

  constructor(host: CardHost) {
    this.#host = host;
  }

  /** The workspace may have changed (a listing came): the cards are worked out
   * and their pages read again; what they show stays until the new text comes. */
  refresh() {
    this.#generation++;
    this.#asked.clear();
    this.#near?.disconnect();
    this.#waiting.clear();
    this.#toRead = [];
    // Only if it shows: a listing comes on every window focus, and an update in
    // the middle of a selection being extended would put an older one back.
    const view = this.#view;
    if (view && this.#shown(view.state.doc) !== this.#drawn) this.#redraw();
    this.#load();
  }

  /** What the page's cards show, to tell whether a drawing would change anything. */
  #shown(doc: ProseNode): string {
    const parts: unknown[] = [];
    forEachLone(doc, (pos, _node, link) => {
      const target = this.#host.target(link);
      if (target === null) return;
      const path = target.kind === "page" ? target.path : null;
      parts.push([pos, target.kind, path, path === null ? null : this.#previewOf(path), this.#restorable.get(linkKey(link))]);
    });
    return JSON.stringify(parts);
  }

  #redraw() {
    const view = this.#view;
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
  }

  /** What is known of a page: read for this page's cards, else for another's. */
  #previewOf(path: string): PagePreview | null {
    return this.#previews.get(path) ?? this.#host.remembered?.(path) ?? null;
  }

  #cameNear(seen: readonly IntersectionObserverEntry[]) {
    for (const { target, isIntersecting } of seen) {
      const path = isIntersecting ? this.#waiting.get(target) : undefined;
      if (path === undefined) continue;
      this.#near?.unobserve(target);
      this.#waiting.delete(target);
      if (this.#asked.has(`page:${path}`)) continue;
      this.#asked.add(`page:${path}`);
      this.#toRead.push(path);
    }
    if (!this.#reading) void this.#read();
  }

  /** Reads the pages waited for, one after another: what the person does comes
   * between two. A slow one is left to come when it does. */
  async #read() {
    this.#reading = true;
    for (let path = this.#toRead.shift(); path !== undefined; path = this.#toRead.shift()) {
      await Promise.race([this.#readOne(path), new Promise((resolve) => setTimeout(resolve, PATIENCE_MS))]);
      await new Promise((resolve) => setTimeout(resolve));
    }
    this.#reading = false;
  }

  async #readOne(path: string) {
    const generation = this.#generation;
    const preview = await this.#host.preview(path).catch(() => null);
    if (generation !== this.#generation) return;
    // One that can't be read: its card still opens it, and shows only its title.
    if (preview === null) this.#previews.delete(path);
    else this.#previews.set(path, preview);
    const view = this.#view;
    if (view && this.#shown(view.state.doc) !== this.#drawn) this.#redraw();
  }

  /** Sees to what the cards on the page need and haven't asked for yet. */
  #load() {
    const view = this.#view;
    if (!view) return;
    const generation = this.#generation;
    const current = () => generation === this.#generation;
    forEachLone(view.state.doc, (pos, _node, link) => {
      const target = this.#host.target(link);
      if (target?.kind === "page" && !this.#asked.has(`page:${target.path}`)) {
        const card = view.nodeDOM(pos);
        if (!(card instanceof Element)) return;
        this.#waiting.set(card, target.path);
        this.#near?.observe(card);
      } else if (target?.kind === "missing" && this.#host.missing && !this.#asked.has(linkKey(link))) {
        const id = linkKey(link);
        this.#asked.add(id);
        void this.#host.missing.canRestore(link).then(
          (can) => {
            if (!current() || this.#restorable.get(id) === can) return;
            this.#restorable.set(id, can);
            this.#redraw();
          },
          () => undefined,
        );
      }
    });
  }

  /** Where the page's cards at its top level stand, as classes, by position: two in a
   * row, as long as there are two. */
  #rows(doc: ProseNode): ReadonlyMap<number, string> {
    const rows = new Map<number, string>();
    let first: number | null = null;
    doc.forEach((node, pos) => {
      const link = cardLinkOf(node);
      if (link === null || this.#host.target(link)?.kind !== "page") {
        first = null;
      } else if (first === null) {
        rows.set(pos, ` ${TOP_CLASS}`);
        first = pos;
      } else {
        rows.set(first, ` ${TOP_CLASS} ${FIRST_CLASS}`);
        rows.set(pos, ` ${TOP_CLASS} ${SECOND_CLASS}`);
        first = null;
      }
    });
    return rows;
  }

  /** Whether the page a card is for is known to have nothing on it. */
  #isBare(node: ProseNode | null | undefined): boolean {
    const link = node ? cardLinkOf(node) : null;
    const target = link && this.#host.target(link);
    const preview = target?.kind === "page" ? this.#previewOf(target.path) : null;
    return preview != null && preview.lines.length === 0;
  }

  #decorate(doc: ProseNode): DecorationSet {
    this.#drawn = this.#shown(doc);
    const decorations: Decoration[] = [];
    const rows = this.#rows(doc);
    forEachLone(doc, (pos, node, link) => {
      const target = this.#host.target(link);
      if (target === null) return;
      const end = pos + node.nodeSize;
      const attrs: Record<string, string> = { class: CARD_CLASS };
      if (target.kind === "page") {
        const row = rows.get(pos) ?? "";
        attrs.class += row;
        // Nothing to show: only its name, not an empty box. (Two in a row are one height.)
        const other = row.includes(FIRST_CLASS) ? doc.resolve(end).nodeAfter : row.includes(SECOND_CLASS) ? doc.resolve(pos).nodeBefore : node;
        if (this.#isBare(node) && this.#isBare(other)) attrs.class += ` ${CARD_CLASS}-bare`;
        const [letters, lines] = ROOM[row === "" ? "inside" : row === ` ${TOP_CLASS}` ? "whole" : "half"];
        const preview = this.#previewOf(target.path);
        if (preview?.lines.length) attrs["data-card-line"] = fitted(preview.lines, letters, lines).join("\n");
        const style: string[] = [];
        if (preview?.icon?.kind === "emoji") attrs["data-card-icon"] = preview.icon.text;
        const image = preview?.icon?.kind === "image" ? fileUrl(preview.icon.path) : null;
        if (image) {
          attrs["data-card-icon"] = "";
          style.push(`--card-image: url("${image}")`);
        }
        if (preview?.icon) attrs.class += ` ${ICON_CLASS}`;
        // A picture of the notebook's own. One on the web is fetched when its page
        // is opened, not for a card.
        const cover = preview?.cover?.kind === "image" ? fileUrl(preview.cover.path) : null;
        if (cover) {
          attrs.class += ` ${COVER_CLASS}`;
          style.push(`--card-cover: url("${cover}")`, `--card-cover-y: ${preview!.cover!.y}%`);
        }
        if (style.length > 0) attrs.style = style.join("; ");
      } else if (target.kind === "missing") {
        attrs.class += ` ${CARD_CLASS}-missing`;
        attrs["data-card-line"] = "Page not found";
        if (this.#host.missing) decorations.push(this.#missingActions(end, link));
      } else if (target.kind === "ambiguous") {
        attrs.class += ` ${CARD_CLASS}-ambiguous`;
        attrs["data-card-line"] = "Matches more than one page";
      }
      decorations.push(Decoration.node(pos, end, attrs));
    });
    return DecorationSet.create(doc, decorations);
  }

  /** The buttons under a missing card (FORMAT "Trash"), next to the paragraph
   * and not in it, so its text stays as any paragraph's. */
  #missingActions(end: number, link: ClickedLink): Decoration {
    const restorable = this.#restorable.get(linkKey(link)) ?? false;
    return Decoration.widget(end, (view, getPos) => this.#actionsDom(view, getPos, link, restorable), {
      side: -1,
      key: `card-actions:${restorable}:${linkKey(link)}`,
      ignoreSelection: true,
      stopEvent: () => true,
    });
  }

  #actionsDom(view: EditorView, getPos: () => number | undefined, link: ClickedLink, restorable: boolean): HTMLElement {
    const actions = document.createElement("div");
    actions.className = `${CARD_CLASS}-actions`;
    actions.contentEditable = "false";
    // The caret stays where it is.
    actions.addEventListener("mousedown", (e) => e.preventDefault());
    const button = (label: string, run: (button: HTMLButtonElement) => void) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.addEventListener("click", () => run(element));
      actions.appendChild(element);
    };
    if (restorable) {
      button("Restore", (element) => {
        element.disabled = true;
        void this.#host.missing?.restore(link).finally(() => {
          element.disabled = false;
        });
      });
    }
    button("Remove card", () => {
      const pos = getPos();
      if (pos === undefined || !view.editable) return;
      const card = view.state.doc.resolve(pos).nodeBefore;
      if (!card) return;
      // An edit like any other: it removes the link from this page, and
      // touches no other file.
      view.dispatch(view.state.tr.deleteRange(pos - card.nodeSize, pos));
      view.focus();
    });
    return actions;
  }
}
