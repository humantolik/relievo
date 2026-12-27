// The small menu of a block: what a callout is and may become (calloutMenu.ts), where
// a photo of a grid goes (photoDrag.ts), what a line can be turned into (turnInto.ts).
// One for each editor.
//
// A `menu` of `menuitemradio`s and `menuitem`s that takes the focus: arrows
// (around the ends; ← and → among the colours), Home, End, a letter, Enter or
// Space; Escape and Tab close it and give the page the focus back, with the
// caret where it was. The list sits next to the editor and not in the page,
// which is drawn anew when a block changes.

import type { PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { pressed } from "../../lib/shortcuts";

export interface Item {
  label: string;
  /** Whether it is so now; undefined for a command. */
  checked?: boolean;
  /** A colour's name in palette.css (`""`: none), drawn as a dot. */
  color?: string;
  danger?: boolean;
  /** Its shortcut, shown at the right. */
  keys?: string;
  run: () => void;
}

export interface Group {
  label: string;
  items: Item[];
}

/** Gives the page the focus back and leaves it scrolled where it is: WebKit scrolls to the caret (with `preventScroll` too), which may be far from the callout whose button was clicked. */
function focusInPlace(view: EditorView) {
  const places: [Element, number, number][] = [];
  for (let el = view.dom.parentElement; el; el = el.parentElement) places.push([el, el.scrollTop, el.scrollLeft]);
  view.focus();
  for (const [el, top, left] of places) {
    el.scrollTop = top;
    el.scrollLeft = left;
  }
}

/** ⌘/ (Ctrl+/ off the Mac). */
export const opensMenu = (e: KeyboardEvent): boolean => pressed(e, "block-menu");

/** What a menu is opened with. */
export interface MenuFor {
  /** What a screen reader calls it. */
  label: string;
  groups: Group[];
  /** Where what it is for starts. */
  pos: number;
  /** The button that was clicked, which it stands under; else it stands under the first of `under` that shows, with its first item focused. */
  button: HTMLElement | null;
  under?: (Node | null)[];
  /** It starts at the button's left end, not ends at its right one: for a button left of what it is for. */
  fromLeft?: boolean;
  /** The button that says it is open, when another than the one clicked. */
  says?: HTMLElement | null;
}

export class BlockMenu implements PluginView {
  readonly #view: EditorView;
  readonly #document: Document;
  #menu: HTMLElement | null = null;
  /** What it is for, by where it starts, and the button it opened from. */
  #pos = -1;
  #button: HTMLElement | null = null;

  constructor(view: EditorView) {
    this.#view = view;
    this.#document = view.dom.ownerDocument;
  }

  get openFor(): number | null {
    return this.#menu ? this.#pos : null;
  }

  open({ label, groups, pos, button, fromLeft = false, under = [], says = button }: MenuFor) {
    this.close(false);
    const { menu, items } = this.#draw(groups, label);
    this.#menu = menu;
    this.#pos = pos;
    this.#button = says;
    // Next to the editor, outside what it edits.
    (this.#view.dom.parentElement ?? this.#document.body).append(menu);
    this.#place(menu, [button, ...under], button !== null && !fromLeft);
    this.#button?.setAttribute("aria-expanded", "true");
    menu.addEventListener("keydown", (e) => this.#onKeyDown(e, items));
    this.#document.addEventListener("pointerdown", this.#onPointerDown, true);
    this.#document.addEventListener("focusin", this.#onFocusIn, true);
    (button ? menu : items[0]).focus({ preventScroll: true });
  }

  close(focusEditor = true) {
    if (!this.#menu) return;
    const menu = this.#menu;
    this.#menu = null;
    this.#document.removeEventListener("pointerdown", this.#onPointerDown, true);
    this.#document.removeEventListener("focusin", this.#onFocusIn, true);
    this.#button?.setAttribute("aria-expanded", "false");
    this.#button = null;
    menu.remove();
    if (focusEditor && !this.#view.isDestroyed) focusInPlace(this.#view);
  }

  /** The page changed under it: what it says may not be so any more. */
  update(view: EditorView, before: { doc: unknown }) {
    if (this.#menu && view.state.doc !== before.doc) this.close(false);
  }

  destroy() {
    this.close(false);
  }

  #draw(groups: Group[], label: string): { menu: HTMLElement; items: HTMLElement[] } {
    const make = (tag: string, className: string, attrs: Record<string, string> = {}, text = "") => {
      const el = this.#document.createElement(tag);
      el.className = className;
      for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
      el.textContent = text;
      return el;
    };
    const menu = make("div", "callout-menu", { role: "menu", "aria-label": label, tabindex: "-1" });
    // The editor keeps its caret through a press here.
    menu.addEventListener("mousedown", (e) => e.preventDefault());
    const items: HTMLElement[] = [];
    for (const group of groups) {
      const isColors = group.items.some((item) => item.color !== undefined);
      const box = make("div", "callout-menu-group", { role: "group", "aria-label": group.label });
      if (group.items.some((item) => item.checked !== undefined)) box.append(make("div", "callout-menu-label", { "aria-hidden": "true" }, group.label));
      const list = isColors ? make("div", "callout-menu-colors", { role: "presentation" }) : box;
      for (const item of group.items) {
        const role = item.checked === undefined ? "menuitem" : "menuitemradio";
        const el = make("button", isColors ? "callout-menu-color" : "callout-menu-item", { type: "button", role, tabindex: "-1" }, isColors ? "" : item.label);
        if (item.checked !== undefined) el.setAttribute("aria-checked", String(item.checked));
        if (item.danger) el.classList.add("callout-menu-danger");
        if (item.keys) {
          el.setAttribute("aria-label", item.label);
          el.append(make("kbd", "callout-menu-keys", { "aria-hidden": "true" }, item.keys));
        }
        if (item.color !== undefined) {
          el.setAttribute("aria-label", item.label);
          el.title = item.label;
          if (item.color) el.style.setProperty("--dot", `var(--craft-color-${item.color})`);
        }
        el.addEventListener("click", () => {
          this.close();
          item.run();
        });
        el.addEventListener("pointermove", () => el !== this.#document.activeElement && el.focus({ preventScroll: true }));
        items.push(el);
        list.append(el);
      }
      if (list !== box) box.append(list);
      menu.append(box);
    }
    return { menu, items };
  }

  /** Under the first of `under` that shows, from its left end or (`toRight`) to its right one; above when there's no room below, and always on screen. */
  #place(menu: HTMLElement, under: (Node | null)[], toRight: boolean) {
    const shown = under.filter((el) => el instanceof HTMLElement).map((el) => el.getBoundingClientRect());
    const anchor = shown.find((rect) => rect.height > 0) ?? shown[shown.length - 1];
    if (!anchor) return;
    const parent = (menu.offsetParent as HTMLElement | null) ?? this.#document.documentElement;
    const box = parent.getBoundingClientRect();
    const gap = 4;
    const edge = 8;
    const { innerWidth, innerHeight } = window;
    let top = anchor.bottom + gap;
    if (top + menu.offsetHeight > innerHeight - edge) {
      const above = anchor.top - gap - menu.offsetHeight;
      top = above >= edge ? above : Math.max(edge, innerHeight - edge - menu.offsetHeight);
    }
    const wanted = toRight ? anchor.right - menu.offsetWidth : anchor.left;
    const left = Math.max(edge, Math.min(wanted, innerWidth - menu.offsetWidth - edge));
    menu.style.left = `${left - box.left + parent.scrollLeft}px`;
    menu.style.top = `${top - box.top + parent.scrollTop}px`;
  }

  #onKeyDown(e: KeyboardEvent, items: HTMLElement[]) {
    if (e.isComposing) return;
    if (e.key === "Escape" || e.key === "Tab" || opensMenu(e)) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const at = items.indexOf(this.#document.activeElement as HTMLElement);
    const next = this.#itemFor(e, items, at);
    if (next === undefined) return;
    e.preventDefault();
    next?.focus();
    next?.scrollIntoView({ block: "nearest" });
  }

  /** The item a key goes to; null for a key that does nothing here, undefined for one the menu leaves alone. */
  #itemFor(e: KeyboardEvent, items: HTMLElement[], at: number): HTMLElement | null | undefined {
    const count = items.length;
    const isColor = (el: HTMLElement | undefined) => el?.classList.contains("callout-menu-color") ?? false;
    // The colours are one row: ↓ and ↑ go to the one that is chosen, and past the row.
    const row = items.filter(isColor);
    const step = (by: 1 | -1) => {
      let to = at < 0 ? (by > 0 ? 0 : count - 1) : (at + by + count) % count;
      if (isColor(items[at])) while (isColor(items[to])) to = (to + by + count) % count;
      return isColor(items[to]) ? (row.find((el) => el.getAttribute("aria-checked") === "true") ?? row[0]) : items[to];
    };
    switch (e.key) {
      case "ArrowDown":
        return step(1);
      case "ArrowUp":
        return step(-1);
      case "ArrowRight":
      case "ArrowLeft":
        return isColor(items[at]) ? row[(row.indexOf(items[at]) + (e.key === "ArrowRight" ? 1 : row.length - 1)) % row.length] : null;
      case "Home":
        return items[0];
      case "End":
        return items[count - 1];
    }
    // A letter goes to the next item that starts with it, by the key's place where the layout has no Latin letters.
    const letter = /^[a-z]$/i.test(e.key) ? e.key : /^Key([A-Z])$/.exec(e.code)?.[1];
    if (!letter || e.key.length !== 1) return undefined;
    const names = (el: HTMLElement) => (el.getAttribute("aria-label") ?? el.textContent ?? "").toLowerCase().startsWith(letter.toLowerCase());
    return [...items.slice(at + 1), ...items.slice(0, at + 1)].find(names) ?? null;
  }

  #onPointerDown = (e: Event) => {
    const target = e.target instanceof Node ? e.target : null;
    // Its own button closes it by its click.
    if (this.#menu?.contains(target) || this.#button?.contains(target)) return;
    this.close(false);
  };

  #onFocusIn = (e: Event) => {
    if (!this.#menu?.contains(e.target as Node)) this.close(false);
  };
}

const menus = new WeakMap<EditorView, BlockMenu>();

/** The menu of an open editor (made by calloutMenu.ts's plugin). */
export const menuOf = (view: EditorView): BlockMenu | undefined => menus.get(view);

/** Makes the menu of an editor, as a plugin's view. */
export function blockMenu(view: EditorView): PluginView {
  const menu = new BlockMenu(view);
  menus.set(view, menu);
  return menu;
}
