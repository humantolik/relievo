// Where a block is turned into another kind (turnInto.ts): by mouse, by keyboard, and
// while writing.
//
// - THE HANDLE of a block (⠿): a click opens its menu, a drag moves it, as before. With
//   several blocks selected, a click on the handle of one of them is for all of them;
//   Milkdown would select the one alone. A card's or another callout block's own menu opens
//   there, with "Turn into…" in it.
// - THE KEYS of a kind (⌥⌘1, ⌥⌘8, …: lib/shortcuts.ts) do what its row in the menu does.
// - ⌘/ (Ctrl+/ elsewhere) opens the menu of the block the caret is in, or of all that are
//   selected. In a card's title, and in a colored block's only line, it is the card's or
//   the block's, as before (calloutMenu.ts); on another line in one it is that line's,
//   and the last row leads to the box's. In a code block too, before its own editor
//   takes the key.
// - THE TOOLBAR over selected text has a button for it: in a card, where blocks have no
//   handles, that is the way by mouse.
// - `/` ON A LINE WITH TEXT, after a space or at the line's start: the same kinds in a
//   small list, narrowed by what is typed (`/task`), on the Ukrainian layout too
//   (`/ефіл`). On an empty line `/` adds a block, as before (Crepe's menu, listMenu.ts),
//   and in a title it is text. `and/or`, `1/2` and an address don't open it; a space closes it.

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type PluginView, type Selection, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose, $useKeymap } from "@milkdown/kit/utils";
import { pressed, shortcutName, type ShortcutId } from "../lib/shortcuts";
import { givesTurnInto, openCalloutMenu, ownMenuAt } from "./callouts/calloutMenu";
import { meansItem } from "./slashNames";
import { calloutsAround, nameOf, readCallout } from "./callouts/find";
import { inHeader } from "./callouts/keys";
import { menuOf, opensMenu, type Group } from "./callouts/menu";
import { dispatchAlone } from "./callouts/undo";
import { setTasks, stateOf, STATES } from "./taskStates";
import { isTitle, KINDS, kindsFor, onEmptyLine, turned, withoutBlocks, type Kind } from "./turnInto";
import "./listMenu.css";

const NAMES: Record<Kind, string> = {
  text: "Text",
  h1: "Heading 1",
  h2: "Heading 2",
  h3: "Heading 3",
  bullet: "Bulleted list",
  ordered: "Numbered list",
  task: "Task list",
  quote: "Quote",
  card: "Card",
  toggle: "Toggle",
  block: "Colored block",
  code: "Code",
};

/** The keys that do some of these without the menu (`#onKey`). */
const KEYS: Partial<Record<Kind, ShortcutId>> = {
  text: "text",
  h1: "heading-1",
  h2: "heading-2",
  h3: "heading-3",
  bullet: "bullet-list",
  ordered: "numbered-list",
  quote: "quote",
  code: "code-block",
};

function turnInto(view: EditorView, kind: Kind) {
  const tr = turned(view.state.tr, kind);
  if (tr) dispatchAlone(view, tr);
  view.focus();
}

/** The kinds the selected blocks can be, the one they are marked. */
const kindsGroup = (view: EditorView): Group => {
  const { now, into } = kindsFor(view.state);
  return { label: "Turn into", items: into.map((kind) => ({ label: NAMES[kind], keys: KEYS[kind] && shortcutName(KEYS[kind]), checked: kind === now, run: () => kind !== now && turnInto(view, kind) })) };
};

/** The states of the selected tasks; none where there is no task. */
const statesGroup = (view: EditorView): Group => {
  const now = stateOf(view.state);
  const choose = (status: string) => {
    if (status !== now) dispatchAlone(view, setTasks(view.state, status));
    view.focus();
  };
  return { label: "Task", items: now === undefined ? [] : STATES.map(({ status, name }) => ({ label: name, checked: status === now, run: () => choose(status) })) };
};

/** Opens the menu of the selected blocks: under `button` when that was clicked, else under what is selected. */
export function openTurnInto(view: EditorView, button: HTMLElement | null) {
  const { selection } = view.state;
  const kinds = kindsGroup(view);
  const around = ownMenuAt(view.state);
  const isWhole = selection instanceof NodeSelection && readCallout(selection.node, selection.from) !== null;
  const rest = [
    ...(around && !isWhole ? [{ label: `${nameOf(around.parsed.type)} options…`, run: () => openCalloutMenu(view, around, null) }] : []),
    {
      label: "Delete",
      danger: true,
      run: () => {
        const tr = withoutBlocks(view.state);
        if (tr) dispatchAlone(view, tr);
        view.focus();
      },
    },
  ];
  const { node } = view.domAtPos(selection.to);
  const line = node instanceof Element ? node : node.parentElement;
  menuOf(view)?.open({
    label: "Turn into",
    groups: [kinds, statesGroup(view), { label: "Block", items: rest }].filter(({ items }) => items.length > 0),
    pos: selection.from,
    button,
    fromLeft: true,
    under: [selection instanceof NodeSelection ? view.nodeDOM(selection.from) : line],
  });
}

givesTurnInto((view) => openTurnInto(view, null));

// ---------------------------------------------------------------------------
// The handle and ⌘/

const gripAt = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(".milkdown-block-handle .operation-item:last-child") : null);

/** Whether `inner` is a block that `outer`, a selection of several, holds. */
const holds = (outer: Selection, inner: Selection) =>
  outer instanceof TextSelection && !outer.empty && !outer.$from.sameParent(outer.$to) && inner.from < outer.to && inner.to > outer.from;

class BlockHandle implements PluginView {
  readonly #doc: Document;
  /** What was selected when the grip was pressed. */
  #before: Selection | null = null;

  constructor(private readonly view: EditorView) {
    this.#doc = view.dom.ownerDocument;
    this.#doc.addEventListener("pointerdown", this.#onDown, true);
    this.#doc.addEventListener("pointerover", this.#onOver, true);
    this.#doc.addEventListener("click", this.#onClick, true);
    view.dom.addEventListener("keydown", this.#onKey, true);
  }

  destroy() {
    this.#doc.removeEventListener("pointerdown", this.#onDown, true);
    this.#doc.removeEventListener("pointerover", this.#onOver, true);
    this.#doc.removeEventListener("click", this.#onClick, true);
    this.view.dom.removeEventListener("keydown", this.#onKey, true);
  }

  #isOurs = (grip: HTMLElement | null): grip is HTMLElement => grip !== null && (this.view.dom.parentElement?.contains(grip) ?? false);

  #onOver = (e: Event) => {
    const grip = gripAt(e.target);
    if (!this.#isOurs(grip) || grip.title) return;
    grip.title = `Drag to move. Click to turn into… (${shortcutName("block-menu")})`;
    grip.setAttribute("aria-label", "Block options");
  };

  #onDown = (e: Event) => {
    this.#before = this.#isOurs(gripAt(e.target)) ? this.view.state.selection : null;
  };

  #onClick = (e: MouseEvent) => {
    const grip = gripAt(e.target);
    const { view } = this;
    if (!this.#isOurs(grip) || !view.editable) return;
    const before = this.#before;
    this.#before = null;
    const menu = menuOf(view);
    if (menu?.openFor != null) return menu.close();
    // Milkdown gives the page the keyboard back in the next frame, which would close it again.
    requestAnimationFrame(() => {
      if (view.isDestroyed || !view.editable || !grip.isConnected) return;
      // Milkdown has selected the block by now.
      if (before && holds(before, view.state.selection)) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, before.anchor, before.head)));
      const { selection } = view.state;
      const callout = selection instanceof NodeSelection ? readCallout(selection.node, selection.from) : null;
      if (callout && callout.parsed.type !== "col") openCalloutMenu(view, callout, grip);
      else openTurnInto(view, grip);
    });
  };

  /** ⌘/, and the keys of the kinds, before a code block's own editor takes them. A key
   * does what its row in the menu does; where that isn't offered, and by a title, it is
   * callouts/keys.ts's. */
  #onKey = (e: KeyboardEvent) => {
    const { view } = this;
    if (e.defaultPrevented || !view.editable) return;
    const kind = KINDS.find((each) => KEYS[each] && pressed(e, KEYS[each]));
    if (!kind && !opensMenu(e)) return;
    if ((e.target as Element).closest("input, textarea, button")) return;
    const { selection } = view.state;
    // A photo of a grid has a menu of its own (photoDrag.ts), and so has a card.
    if ((selection instanceof NodeSelection && selection.node.isInline) || ownMenuAt(view.state, true)) return;
    const { now, into } = kind ? kindsFor(view.state) : { now: null, into: [] };
    if (kind && (!into.includes(kind) || inHeader(view.state))) return;
    e.preventDefault();
    if (!kind) openTurnInto(view, null);
    else if (kind !== now) turnInto(view, kind);
  };
}

const blockHandle = $prose(() => new Plugin({ key: new PluginKey("relievo-block-handle"), view: (view) => new BlockHandle(view) }));

/** The button in the toolbar over selected text. */
export const turnIntoToolbarItem = {
  icon: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M4 5H14V7.2H10.1V19H7.9V7.2H4ZM15.2 13.2 18 16 20.8 13.2 22 14.4 18 18.4 14 14.4Z" /></svg>`,
  label: "Turn into",
  active: () => false,
  onRun: (ctx: Ctx) => openTurnInto(ctx.get(editorViewCtx), null),
};

// ---------------------------------------------------------------------------
// `/` on a line with text

interface Typed {
  /** The `/`, and the end of what was typed after it. */
  from: number;
  to: number;
}

const slashKey = new PluginKey<Typed | null>("relievo-slash-in-text");

/** What was typed after the `/`, while the caret is in it; null when it is over. */
function queryAt(state: EditorState, { from, to }: Typed): string | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty || selection.head <= from || selection.head > to || to > doc.content.size) return null;
  const $from = doc.resolve(from);
  if (!$from.parent.isTextblock || !$from.sameParent(selection.$head) || !$from.sameParent(doc.resolve(to))) return null;
  const text = doc.textBetween(from, to, "\n", "\ufffc");
  // ("Heading 2" is typed with its space.)
  return /^\/(?:[\p{L}\p{N}][\p{L}\p{N} ]*)?$/u.test(text) ? text.slice(1) : null;
}

/** Whether a `/` typed at the caret asks for a kind: on a line that has text, after a space or at its start, and not in a table's cell or code. */
function asks(state: EditorState): boolean {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty || onEmptyLine(state)) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code || (state.storedMarks ?? $from.marks()).some((mark) => mark.type.spec.code)) return false;
  // A title is a block's name: what is typed there is text, a `/` too.
  if (isTitle($from) || calloutsAround($from).at(-1)?.parsed.type === "gallery") return false;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.spec.tableRole) return false;
  const [before, after] = [$from.nodeBefore, $from.nodeAfter];
  // (Right after a callout's marker is the start of its line.)
  const starts = before === null || before.type.name === "hardbreak" || before.type.name === "verbatim";
  if (starts && after === null) return false;
  return starts || (before.isText && /\s$/.test(before.text!));
}

let lists = 0;

class SlashInText implements PluginView {
  readonly dom: HTMLElement;
  readonly #id = `turn-into-${++lists}`;
  #kinds: Kind[] = [];
  #active = 0;
  #pointed = false;

  constructor(private readonly view: EditorView) {
    this.dom = view.dom.ownerDocument.createElement("div");
    this.dom.className = "relievo-turn-into";
    this.dom.dataset.show = "false";
    // A press on it leaves the caret in the line.
    for (const type of ["pointerdown", "mousedown"]) this.dom.addEventListener(type, (e) => e.preventDefault());
    this.dom.addEventListener("click", (e) => {
      const item = e.target instanceof Element ? e.target.closest<HTMLElement>("li") : null;
      if (item) this.pick(Number(item.dataset.index));
    });
    (view.dom.parentElement ?? view.dom.ownerDocument.body).append(this.dom);
    view.dom.ownerDocument.addEventListener("scroll", this.#onScroll, true);
    view.dom.addEventListener("blur", this.#onBlur);
  }

  /** It stays at its line when the page scrolls (its own list scrolls too). */
  #onScroll = (e: Event) => {
    if (this.open && !this.dom.contains(e.target as Node)) this.update();
  };
  #onBlur = () => this.#hide();

  get open(): boolean {
    return this.dom.dataset.show === "true";
  }

  update() {
    const { view } = this;
    const typed = slashKey.getState(view.state);
    const query = typed && queryAt(view.state, typed);
    const wanted = query?.toLowerCase() ?? "";
    const kinds = query == null || !view.editable ? [] : kindsFor(view.state).into.filter((kind) => meansItem(NAMES[kind], wanted));
    if (kinds.length === 0) return this.#hide();
    if (kinds.join() !== this.#kinds.join()) this.#active = 0;
    this.#kinds = kinds;
    this.#draw();
    this.dom.dataset.show = "true";
    const at = view.coordsAtPos(typed!.from);
    const { innerHeight, innerWidth } = window;
    const { offsetHeight, offsetWidth } = this.dom;
    const below = at.bottom + 8 + offsetHeight <= innerHeight - 8;
    this.dom.style.left = `${Math.max(8, Math.min(at.left, innerWidth - offsetWidth - 8))}px`;
    this.dom.style.top = `${below ? at.bottom + 8 : Math.max(8, at.top - 8 - offsetHeight)}px`;
  }

  destroy() {
    this.view.dom.ownerDocument.removeEventListener("scroll", this.#onScroll, true);
    this.view.dom.removeEventListener("blur", this.#onBlur);
    this.dom.remove();
  }

  #hide() {
    this.dom.dataset.show = "false";
    this.#kinds = [];
    if (this.#pointed) for (const name of ["aria-controls", "aria-autocomplete", "aria-activedescendant"]) this.view.dom.removeAttribute(name);
    this.#pointed = false;
  }

  #draw() {
    const make = (tag: string, attrs: Record<string, string>, text = "") => {
      const el = this.view.dom.ownerDocument.createElement(tag);
      for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
      el.textContent = text;
      return el;
    };
    const list = make("ul", { id: this.#id, role: "listbox", "aria-label": "Turn into" });
    this.#kinds.forEach((kind, index) => {
      const item = make("li", { id: `${this.#id}-${index}`, role: "option", "data-index": String(index), "aria-selected": String(index === this.#active) });
      if (index === this.#active) item.className = "hover";
      item.append(make("span", {}, NAMES[kind]));
      list.append(item);
    });
    const group = make("div", { class: "menu-group" });
    group.append(make("h6", { "aria-hidden": "true" }, "Turn into"), list);
    const groups = make("div", { class: "menu-groups" });
    groups.append(group);
    this.dom.replaceChildren(groups);
    // The editor keeps the keyboard, and points at the one that is chosen.
    for (const [name, value] of [["aria-controls", this.#id], ["aria-autocomplete", "list"], ["aria-activedescendant", `${this.#id}-${this.#active}`]]) this.view.dom.setAttribute(name, value);
    this.#pointed = true;
    list.children[this.#active]?.scrollIntoView({ block: "nearest" });
  }

  move(by: number) {
    this.#active = (this.#active + by + this.#kinds.length) % this.#kinds.length;
    this.#draw();
  }

  /** Closed until another `/` is typed. */
  close() {
    this.view.dispatch(this.view.state.tr.setMeta(slashKey, "close"));
  }

  pick(index = this.#active) {
    const { view } = this;
    const typed = slashKey.getState(view.state);
    const kind = this.#kinds[index];
    if (!typed || !kind) return;
    const { doc } = view.state;
    const { from, to } = typed;
    // The `/` was typed after a space that has nothing after it now.
    const spaced = /\s/.test(doc.textBetween(from - 1, from, "\n", "\ufffc")) && doc.resolve(from).parentOffset > 0 && (doc.resolve(to).nodeAfter === null || /^\s/.test(doc.resolve(to).nodeAfter!.text ?? ""));
    const without = () => view.state.tr.delete(spaced ? from - 1 : from, to).setMeta(slashKey, "close");
    // (It may be that kind already: then only the `/` goes.)
    dispatchAlone(view, turned(without(), kind) ?? without());
    view.focus();
  }
}

const menus = new WeakMap<EditorView, SlashInText>();

const slashInText = $prose(
  () =>
    new Plugin<Typed | null>({
      key: slashKey,
      state: {
        init: () => null,
        apply: (tr, typed, _before, state) => {
          const change = tr.getMeta(slashKey) as { from: number } | "close" | undefined;
          if (change === "close") return null;
          if (change) return { from: change.from, to: change.from + 1 };
          if (!typed || (!tr.docChanged && !tr.selectionSet)) return typed;
          const now = { from: tr.mapping.map(typed.from, 1), to: tr.mapping.map(typed.to, 1) };
          return queryAt(state, now) === null ? null : now;
        },
      },
      view: (view) => {
        const menu = new SlashInText(view);
        menus.set(view, menu);
        return menu;
      },
      props: {
        handleTextInput: (view, from, to, text) => {
          if (text !== "/" || from !== to || view.composing || !asks(view.state)) return false;
          view.dispatch(view.state.tr.insertText("/", from).setMeta(slashKey, { from }));
          return true;
        },
      },
    }),
);

const slashKeys = $useKeymap("relievoTurnIntoKeymap", {
  // Ahead of the list item's Enter, the callouts' keys and the table's.
  TurnIntoDown: { shortcuts: "ArrowDown", priority: 100, command: () => whenOpen((menu) => menu.move(1)) },
  TurnIntoUp: { shortcuts: "ArrowUp", priority: 100, command: () => whenOpen((menu) => menu.move(-1)) },
  TurnIntoPick: { shortcuts: ["Enter", "Tab"], priority: 100, command: () => whenOpen((menu) => menu.pick()) },
  // (After the callouts' own Backspace.)
  HeadingToText: { shortcuts: "Backspace", priority: 80, command: () => headingToText },
  TurnIntoClose: { shortcuts: "Escape", priority: 100, command: () => whenOpen((menu) => menu.close()) },
});

/** Backspace where a heading starts makes it text, as it does an item (it made a Heading 1 of a Heading 2: tester 5, finding 4). */
const headingToText = (state: EditorState, dispatch?: (tr: Transaction) => void): boolean => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type.name !== "heading") return false;
  const tr = turned(state.tr, "text");
  if (tr && dispatch) dispatch(tr);
  return tr !== null;
};

function whenOpen(act: (menu: SlashInText) => void) {
  return (_state: EditorState, _dispatch: unknown, view?: EditorView) => {
    const menu = view && menus.get(view);
    if (!menu?.open) return false;
    act(menu);
    return true;
  };
}

export const turnIntoMenus = [blockHandle, slashInText, slashKeys].flat();
