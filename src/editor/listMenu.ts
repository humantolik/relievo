// The `/` menu inside list items (gap 57: code blocks inside lists).
//
// Crepe's slash menu never opens in a list item (its `isInList` check), and
// its Code item couldn't work on an item's first line anyway: an item must
// start with a paragraph. So a block inside a list could only come from a
// file. This menu offers the blocks an item can hold besides its text: a code
// block and a quote. It opens like Crepe's: `/` typed on an empty line of a
// list item, then letters to filter, arrow keys and Enter, or a click; Escape
// closes it. It is drawn like Crepe's menu (listMenu.css), but without its
// class, which tests and the real-window driver look for.
//
// The block goes into the item where the `/` was typed. On the item's first
// line, that line stays (an item must start with one) and the block comes
// right after it; the item is then written as one that starts with a block
// in a file (`- ```…`, gap 54), until something is typed on that line. A
// task keeps its line: its box is written on it. On a later line, the block
// takes the line's place.

import type { Ctx } from "@milkdown/kit/ctx";
import { blockquoteSchema, codeBlockSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose, $useKeymap } from "@milkdown/kit/utils";
import { meansItem } from "./slashNames";
import "./listMenu.css";

interface ListBlock {
  label: string;
  /** The block, and where the caret goes in it (an offset from its start). */
  make: (ctx: Ctx) => { node: ProseNode; caret: number };
}

const BLOCKS: ListBlock[] = [
  { label: "Code", make: (ctx) => ({ node: codeBlockSchema.type(ctx).create(), caret: 1 }) },
  {
    label: "Quote",
    make: (ctx) => ({ node: blockquoteSchema.type(ctx).create(null, paragraphSchema.type(ctx).create()), caret: 2 }),
  },
];

/** The filter typed after `/` when the caret ends a list item's line that
 * holds only `/` and letters, or null when the menu has nothing to do there. */
export function listSlashFilter(state: EditorState): string | null {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || !sel.empty) return null;
  const { $from } = sel;
  if ($from.depth < 2 || $from.parent.type.name !== "paragraph") return null;
  if ($from.node(-1).type.name !== "list_item") return null;
  if ($from.parentOffset !== $from.parent.content.size) return null;
  const text = $from.parent.textContent;
  // Only plain text: a line holding a link or an atom isn't a menu.
  if ($from.parent.childCount !== 1 || !$from.parent.firstChild!.isText) return null;
  return /^\/[\p{L}\p{N} ]*$/u.test(text) ? text.slice(1) : null;
}

function matches(filter: string): ListBlock[] {
  return BLOCKS.filter((block) => meansItem(block.label, filter.trim()));
}

/** Puts `block` where the `/` line is (see the top of the file). */
function insertBlock(ctx: Ctx, view: EditorView, block: ListBlock) {
  const { state } = view;
  const { $from } = state.selection;
  const lineStart = $from.before();
  const { node, caret } = block.make(ctx);
  const tr = state.tr;
  let at: number;
  if ($from.index(-1) === 0) {
    // The line, emptied, takes 2 positions; the block goes right after it.
    tr.delete($from.start(), $from.end());
    at = lineStart + 2;
    tr.insert(at, node);
    const item = $from.node(-1);
    if (item.attrs.checked == null && "leadingBlock" in item.attrs) tr.setNodeAttribute($from.before(-1), "leadingBlock", true);
  } else {
    at = lineStart;
    tr.replaceWith(lineStart, $from.after(), node);
  }
  tr.setSelection(TextSelection.create(tr.doc, at + caret)).scrollIntoView();
  view.dispatch(tr);
  view.focus();
}

class ListMenu {
  readonly dom: HTMLElement;
  #shown: ListBlock[] = [];
  #active = 0;
  #hidden: string | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly view: EditorView,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "relievo-list-menu";
    this.dom.dataset.show = "false";
    // A press on the menu must not take the caret out of the line.
    this.dom.addEventListener("pointerdown", (e) => e.preventDefault());
    this.dom.addEventListener("mousedown", (e) => e.preventDefault());
    this.dom.addEventListener("click", (e) => {
      const li = e.target instanceof Element ? e.target.closest("li") : null;
      const index = li ? Number(li.dataset.index) : NaN;
      if (Number.isInteger(index) && this.#shown[index]) this.run(this.#shown[index]);
    });
    (view.dom.parentElement ?? document.body).appendChild(this.dom);
  }

  get open(): boolean {
    return this.dom.dataset.show === "true";
  }

  update() {
    const filter = this.view.editable ? listSlashFilter(this.view.state) : null;
    // Escape keeps it closed until the line changes.
    if (filter === null || filter === this.#hidden) {
      if (filter === null) this.#hidden = null;
      this.hide();
      return;
    }
    this.#hidden = null;
    const shown = matches(filter);
    if (shown.length === 0) {
      this.hide();
      return;
    }
    if (shown.map((b) => b.label).join() !== this.#shown.map((b) => b.label).join()) this.#active = 0;
    this.#shown = shown;
    this.#render();
    const at = this.view.coordsAtPos(this.view.state.selection.from);
    this.dom.style.left = `${at.left}px`;
    this.dom.style.top = `${at.bottom + 8}px`;
    this.dom.dataset.show = "true";
  }

  #render() {
    const group = document.createElement("div");
    group.className = "menu-group";
    const title = document.createElement("h6");
    title.textContent = "In a list item";
    const list = document.createElement("ul");
    this.#shown.forEach((block, index) => {
      const li = document.createElement("li");
      li.dataset.index = String(index);
      if (index === this.#active) li.className = "hover";
      const label = document.createElement("span");
      label.textContent = block.label;
      li.append(label);
      list.append(li);
    });
    group.append(title, list);
    const groups = document.createElement("div");
    groups.className = "menu-groups";
    groups.append(group);
    this.dom.replaceChildren(groups);
  }

  hide() {
    this.dom.dataset.show = "false";
  }

  /** Escape: closed until the line holds something else. */
  dismiss() {
    this.#hidden = listSlashFilter(this.view.state);
    this.hide();
  }

  move(step: number) {
    this.#active = (this.#active + step + this.#shown.length) % this.#shown.length;
    this.#render();
  }

  runActive() {
    const block = this.#shown[this.#active];
    if (block) this.run(block);
  }

  run(block: ListBlock) {
    this.hide();
    if (listSlashFilter(this.view.state) === null) return;
    insertBlock(this.ctx, this.view, block);
  }

  destroy() {
    this.dom.remove();
  }
}

const menus = new WeakMap<EditorView, ListMenu>();

const listMenuView = $prose(
  (ctx) =>
    new Plugin({
      key: new PluginKey("relievo-list-menu"),
      view: (view) => {
        const menu = new ListMenu(ctx, view);
        menus.set(view, menu);
        return {
          update: () => menu.update(),
          destroy: () => {
            menus.delete(view);
            menu.destroy();
          },
        };
      },
    }),
);

/** The keys the open menu takes, ahead of the list item's Enter (50). */
const listMenuKeys = $useKeymap("relievoListMenuKeymap", {
  ListMenuDown: { shortcuts: "ArrowDown", priority: 100, command: () => menuKey((menu) => menu.move(1)) },
  ListMenuUp: { shortcuts: "ArrowUp", priority: 100, command: () => menuKey((menu) => menu.move(-1)) },
  ListMenuRun: { shortcuts: "Enter", priority: 100, command: () => menuKey((menu) => menu.runActive()) },
  ListMenuClose: { shortcuts: "Escape", priority: 100, command: () => menuKey((menu) => menu.dismiss()) },
});

function menuKey(act: (menu: ListMenu) => void) {
  return (_state: EditorState, _dispatch: unknown, view?: EditorView) => {
    const menu = view && menus.get(view);
    if (!menu?.open) return false;
    act(menu);
    return true;
  };
}

export const listMenu = [listMenuView, listMenuKeys].flat();
