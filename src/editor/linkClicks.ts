// Clicking a link opens it (the owner's Phase 3 request): a Markdown link or
// a wikilink in any block (paragraphs, headings, list items, quotes, table
// cells), a subpage card anywhere on it (subpageCards.ts), and the link shown
// in Crepe's link tooltip. The editor only says
// which link was clicked, as the page holds it; what opens is decided
// outside (linkTarget.ts, PageManager). Editing a link stays in the
// tooltip's pencil button.
//
// The webview never follows a link itself: every click and middle click on
// an <a> in the editor is prevented, also on a read-only page, where the
// browser would otherwise navigate the whole app away. So is its right-click
// menu there, whose Open Link would do the same.
//
// Not a click on the link: a press that moved more than a few pixels before
// it was let go (selecting text), a Shift-click (extends the selection), an
// Alt-click, and the second click of a double click (the first one already
// counted). Embeds (`![[…]]`) open nothing; an embed card's link line
// (`![](https://youtube…)`, images.ts) opens its page.
//
// Listened to on the editor's root in the capture phase, not through
// ProseMirror's handleDOMEvents: Crepe's table view stops the mousedown in a
// cell before ProseMirror's handlers see it, and the tooltip lives next to
// the editor, outside ProseMirror's DOM.

import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { ClickedLink } from "./linkTarget";
import { CARD_CLASS, cardLinkOf } from "./subpageCards";
import "./links.css";

/** A press that moved further than this (in CSS pixels) selected text. */
export const DRAG_PX = 4;

const elementOf = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

/** The href of the link mark an <a> was drawn for. The DOM's href is
 * Milkdown's sanitized copy (`Q1:Q2.md` becomes ""), so it isn't used. */
function markHref(view: EditorView, anchor: Element): string | null {
  let pos: number;
  try {
    pos = view.posAtDOM(anchor, 0);
  } catch {
    return null;
  }
  const mark = view.state.doc.nodeAt(pos)?.marks.find((m) => m.type.name === "link");
  return typeof mark?.attrs.href === "string" ? mark.attrs.href : null;
}

/** The link an event in the editor is on, or null. */
function linkAt(view: EditorView, target: Element): ClickedLink | null {
  if (!view.dom.contains(target)) {
    // The tooltip's preview shows the link's destination as its text.
    const display = target.closest(".milkdown-link-preview .link-display");
    return display ? { kind: "markdown", href: display.textContent ?? "" } : null;
  }
  // An embed's card (images.ts): its link line opens the page in the browser.
  const embed = target.closest<HTMLElement>(".relievo-embed-open");
  if (embed && view.dom.contains(embed)) return embed.dataset.href ? { kind: "markdown", href: embed.dataset.href } : null;
  const wikilink = target.closest<HTMLElement>(".wikilink");
  if (wikilink && view.dom.contains(wikilink)) {
    if (wikilink.classList.contains("wikilink-embed")) return null;
    const source = wikilink.dataset.source;
    return source ? { kind: "wikilink", source } : null;
  }
  const anchor = target.closest("a");
  if (anchor && view.dom.contains(anchor)) {
    const href = markHref(view, anchor);
    return href === null ? null : { kind: "markdown", href };
  }
  return cardAt(view, target);
}

/** The link of the subpage card an event is on, outside its title: on its
 * icon, first line or edge, which are the paragraph itself to the browser. */
function cardAt(view: EditorView, target: Element): ClickedLink | null {
  const card = target.closest(`.${CARD_CLASS}`);
  if (!card || !view.dom.contains(card)) return null;
  try {
    return cardLinkOf(view.state.doc.resolve(view.posAtDOM(card, 0)).parent);
  } catch {
    return null;
  }
}

/** The ProseMirror plugin that reports clicked links to `open`; `root` is
 * the element Crepe was mounted in (its tooltips live there too). */
export function linkClicks(root: HTMLElement, open: (link: ClickedLink) => void): MilkdownPlugin {
  return $prose(
    () =>
      new Plugin({
        key: new PluginKey("relievo-link-clicks"),
        view: (view) => {
          /** Where the last press of the main button started. */
          let pressed: { x: number; y: number } | null = null;

          const onMouseDown = (e: MouseEvent) => {
            if (e.button === 0) pressed = { x: e.clientX, y: e.clientY };
          };
          const onClick = (e: MouseEvent) => {
            const target = elementOf(e.target);
            if (!target) return;
            // Whatever happens next, the webview doesn't follow it.
            if (target.closest("a") && root.contains(target)) e.preventDefault();
            const link = linkAt(view, target);
            const start = pressed;
            pressed = null;
            if (!link || e.button !== 0) return;
            e.preventDefault();
            // A keyboard "click" (Enter on a focused link) has no press.
            const moved = start !== null && Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_PX;
            if (moved || e.shiftKey || e.altKey || e.detail > 1) return;
            open(link);
          };
          // A middle click would open the link in a new webview window.
          const onOtherClick = (e: MouseEvent) => {
            const target = elementOf(e.target);
            if (target?.closest("a") && root.contains(target)) e.preventDefault();
          };

          root.addEventListener("mousedown", onMouseDown, true);
          root.addEventListener("click", onClick, true);
          root.addEventListener("auxclick", onOtherClick, true);
          root.addEventListener("contextmenu", onOtherClick, true);
          return {
            destroy: () => {
              root.removeEventListener("mousedown", onMouseDown, true);
              root.removeEventListener("click", onClick, true);
              root.removeEventListener("auxclick", onOtherClick, true);
              root.removeEventListener("contextmenu", onOtherClick, true);
            },
          };
        },
      }),
  );
}
