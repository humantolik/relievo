// The `[[` page picker. Typing a second `[` right after a first opens a list
// of the workspace's pages under the caret (lib/pageSearch.ts); what is typed
// after the `[[` narrows it. Up and Down move through it (around its ends),
// Enter or a click picks one, Escape closes it and leaves the text as typed.
// Picking replaces the `[[` and what followed with a standard Markdown link to
// the page, the one the app writes for any page it links to (`href`, the
// session's relativeHref: `./` or `../`, encoded as FORMAT "Links" says), with
// the page's display title as its text. Real Obsidian opens it, and so does any
// other program (but for a page named with `#`, written `%23`, which FORMAT
// "Names that aren't portable" says Obsidian can't open); a wikilink would
// read alike only in Obsidian.
//
// It opens only when the person types the `[`, never for `[[` already in the
// page or one the caret comes back to, so Escape stays closed. Not in code, and
// not right after a `!` (`![[` starts an embed) or a `^` (`^[` starts an inline
// footnote in Obsidian). The query is all that was typed after the `[[`, wherever
// the caret is in it; text that was already after it is no part of it. It
// closes when the caret leaves what was typed (before the query or past its
// end), the `[[` goes, a selection is made, or another element of the window
// takes the focus (not when the window itself loses it). Until the
// pick nothing changes the document, and the pick is one transaction, made
// by the person's key or click, so it is saved as any edit is. What is typed
// right after it isn't in the link (marksAfterPick).
//
// Keyboard first and accessible: the list is a `listbox` of `option`s; the
// editor keeps the focus and points at it with `aria-controls` and
// `aria-activedescendant`. The keys are taken in the document's capture
// phase, before ProseMirror's keymaps (Enter would split the paragraph), and
// only with preventDefault, which ProseMirror honours: every other listener
// (UserIntent's among them) still sees them.

import type { Ctx } from "@milkdown/kit/ctx";
import { linkSchema } from "@milkdown/kit/preset/commonmark";
import type { Mark, Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { searchPages, type PickablePage } from "../lib/pageSearch";
import "./pagePicker.css";

/** What the picker asks of the open page. */
export interface PagePicker {
  /** The pages to offer: the sidebar's last listing (pageSearch.ts). */
  pages(): readonly PickablePage[];
  /** The link to write on this page for the page at `path`. */
  href(path: string): string;
}

/** Open: where the typed `[[` starts, where what was typed after it ends
 * (text that was already there after the `[[` is no part of it), and which
 * option is active. */
interface Open {
  from: number;
  to: number;
  active: number;
}

type Meta = { open: number } | { close: true } | { active: number };

const key = new PluginKey<Open | null>("relievo-page-picker");

/** A pick just made: where the link ends, and the marks what is typed next gets. */
interface Picked {
  end: number;
  marks: readonly Mark[];
}

const pickedKey = new PluginKey<Picked | null>("relievo-page-picker-marks");

/** The most options drawn; typing narrows the rest. */
const SHOWN = 50;

/** What was typed after the `[[` at `from`, up to `to`, or null when the
 * picker can't be open there: the caret is outside what was typed (before the
 * query or past its end), the `[[` is gone, or the text holds a line break or
 * anything that isn't text. The caret may be anywhere in the query: all of it
 * narrows the list, and a pick replaces all of it. */
function typedAt(state: EditorState, from: number, to: number): string | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const head = selection.head;
  if (from < 0 || head < from + 2 || head > to || to > doc.content.size) return null;
  const $from = doc.resolve(from);
  if (!$from.parent.isTextblock || !$from.sameParent(selection.$head) || !$from.sameParent(doc.resolve(to))) return null;
  const text = doc.textBetween(from, to, "\n", "\uFFFC");
  if (!text.startsWith("[[")) return null;
  const typed = text.slice(2);
  return /[\n\uFFFC]/.test(typed) ? null : typed;
}

/** The second `[` of `[[`, typed at `pos`: where the picker opens, or null.
 * Not after a `!` (`![[` starts an embed) or a `^` (`^[` starts an inline
 * footnote in Obsidian, so a pick would write `^[Title](\u2026)`, a footnote there
 * and a link in the app). */
function opensAt(state: EditorState, pos: number): number | null {
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code || $pos.parentOffset < 1) return null;
  const before = $pos.parent.textBetween(Math.max(0, $pos.parentOffset - 2), $pos.parentOffset, "\n", "\uFFFC");
  if (!before.endsWith("[") || before === "![" || before === "^[") return null;
  const marks = state.storedMarks ?? $pos.marks();
  if (marks.some((mark) => mark.type.spec.code)) return null;
  return pos - 1;
}

/** The pages offered for `typed`, kept while neither changes. */
function matcher() {
  let last: { pages: readonly PickablePage[]; typed: string; found: PickablePage[] } | null = null;
  return (pages: readonly PickablePage[], typed: string): PickablePage[] => {
    if (last?.pages !== pages || last.typed !== typed) last = { pages, typed, found: searchPages(pages, typed, SHOWN) };
    return last.found;
  };
}

let lists = 0;

/**
 * After a pick, what is typed next gets the marks the `[[` had, not the link:
 * Milkdown's link mark takes text typed at its end. The pick sets the stored
 * marks, but a transaction another plugin appends to it clears them (the empty
 * line after a lone link that ends the page, lineAfterLastCard), so they are
 * set again while the caret stays at the link's end and the person has done
 * nothing since.
 */
const marksAfterPick = $prose(
  () =>
    new Plugin<Picked | null>({
      key: pickedKey,
      state: {
        init: () => null,
        apply(tr, picked, _before, after) {
          const set = tr.getMeta(pickedKey) as Picked | undefined;
          if (set) return set;
          if (!picked || !tr.getMeta("appendedTransaction")) return null;
          const end = tr.mapping.map(picked.end);
          return after.selection.empty && after.selection.head === end ? { ...picked, end } : null;
        },
      },
      appendTransaction(_trs, _before, state) {
        const picked = pickedKey.getState(state);
        if (!picked || state.storedMarks !== null || !state.selection.empty || state.selection.head !== picked.end) return null;
        return state.tr.setStoredMarks(picked.marks);
      },
    }),
);

const pickerPlugin = (picker: PagePicker) =>
  $prose((ctx) => {
    const listId = `page-picker-${++lists}`;
    const optionId = (index: number) => `${listId}-${index}`;
    const found = matcher();
    /** The options for the picker as it is in `state`; [] when closed. */
    const optionsIn = (state: EditorState): PickablePage[] => {
      const open = key.getState(state);
      const typed = open ? typedAt(state, open.from, open.to) : null;
      return typed === null ? [] : found(picker.pages(), typed);
    };

    return new Plugin<Open | null>({
      key,
      state: {
        init: () => null,
        apply(tr, open, before, after) {
          const meta = tr.getMeta(key) as Meta | undefined;
          if (meta && "open" in meta) {
            const opened = { from: meta.open, to: meta.open + 2, active: 0 };
            return typedAt(after, opened.from, opened.to) === null ? null : opened;
          }
          if (!open || (meta && "close" in meta)) return null;
          // Text typed right before the `[[` pushes it along; text typed at
          // the query's end goes into it.
          const mapped = tr.mapping.mapResult(open.from, 1);
          if (mapped.deleted) return null;
          const to = tr.mapping.map(open.to, 1);
          const typed = typedAt(after, mapped.pos, to);
          if (typed === null) return null;
          // A new query starts at the top.
          const active = meta && "active" in meta ? meta.active : typed === typedAt(before, open.from, open.to) ? open.active : 0;
          return { from: mapped.pos, to, active };
        },
      },
      props: {
        handleTextInput(view, from, to, text, deflt) {
          if (text !== "[" || from !== to || view.composing || !view.state.selection.empty) return false;
          const at = opensAt(view.state, from);
          if (at === null) return false;
          view.dispatch(deflt().setMeta(key, { open: at }));
          return true;
        },
        attributes(state): Record<string, string> {
          if (!key.getState(state)) return {};
          const open = key.getState(state)!;
          const shown = optionsIn(state);
          const attrs: Record<string, string> = { "aria-controls": listId, "aria-autocomplete": "list" };
          if (shown.length > 0) attrs["aria-activedescendant"] = optionId(Math.min(open.active, shown.length - 1));
          return attrs;
        },
      },
      view: (view) => new PickerView(ctx, view, picker, listId, optionId, optionsIn),
    });
  });

/** The picker and what keeps the next typed text out of a picked link. */
export const pagePicker = (picker: PagePicker) => [pickerPlugin(picker), marksAfterPick];

class PickerView implements PluginView {
  #ctx: Ctx;
  #view: EditorView;
  #picker: PagePicker;
  #optionId: (index: number) => string;
  #optionsIn: (state: EditorState) => PickablePage[];
  #list: HTMLDivElement;
  #document: Document;
  /** What the list shows now. */
  #shown: PickablePage[] = [];
  #drawn: { open: Open | null; shown: PickablePage[] } = { open: null, shown: [] };
  /** Where the pointer last moved over the list. */
  #pointer = "";

  constructor(
    ctx: Ctx,
    view: EditorView,
    picker: PagePicker,
    listId: string,
    optionId: (index: number) => string,
    optionsIn: (state: EditorState) => PickablePage[],
  ) {
    this.#ctx = ctx;
    this.#view = view;
    this.#picker = picker;
    this.#optionId = optionId;
    this.#optionsIn = optionsIn;
    this.#list = document.createElement("div");
    this.#list.className = "page-picker";
    this.#list.id = listId;
    this.#list.setAttribute("role", "listbox");
    this.#list.setAttribute("aria-label", "Pages");
    this.#list.hidden = true;
    // The editor keeps the focus (and its selection) through a click here.
    this.#list.addEventListener("mousedown", (e) => e.preventDefault());
    this.#list.addEventListener("click", this.#onClick);
    this.#list.addEventListener("pointermove", this.#onPointerMove);
    this.#document = view.dom.ownerDocument;
    this.#document.addEventListener("keydown", this.#onKeyDown, true);
    view.dom.addEventListener("blur", this.#onBlur);
    this.update(view);
  }

  update(view: EditorView) {
    this.#view = view;
    const open = key.getState(view.state) ?? null;
    this.#shown = open ? this.#optionsIn(view.state) : [];
    if (open === this.#drawn.open && this.#shown === this.#drawn.shown) return;
    const wasOpen = this.#drawn.open;
    this.#drawn = { open, shown: this.#shown };
    if (!open) {
      this.#list.hidden = true;
      this.#list.replaceChildren();
      return;
    }
    // Next to the editor, outside what it edits (Milkdown moves the editor
    // into its own container once all its plugins have a view).
    const parent = view.dom.parentElement;
    if (parent && this.#list.parentElement !== parent) parent.appendChild(this.#list);
    if (!wasOpen || this.#list.childElementCount === 0 || this.#needsRedraw()) this.#draw();
    this.#markActive(open.active);
    this.#list.hidden = false;
    this.#place(open.from);
  }

  destroy() {
    this.#document.removeEventListener("keydown", this.#onKeyDown, true);
    this.#view.dom.removeEventListener("blur", this.#onBlur);
    this.#list.remove();
  }

  /** Whether the options drawn are other pages than those shown now. */
  #needsRedraw(): boolean {
    const drawn = Array.from(this.#list.querySelectorAll<HTMLElement>('[role="option"]'), (el) => el.dataset.path);
    return drawn.length !== this.#shown.length || drawn.some((path, i) => path !== this.#shown[i].path);
  }

  #draw() {
    if (this.#shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "page-picker-empty";
      empty.textContent = "No matching pages";
      this.#list.replaceChildren(empty);
      return;
    }
    this.#list.replaceChildren(
      ...this.#shown.map((page, index) => {
        const option = document.createElement("div");
        option.className = "page-picker-option";
        option.id = this.#optionId(index);
        option.setAttribute("role", "option");
        option.dataset.index = String(index);
        option.dataset.path = page.path;
        const title = document.createElement("span");
        title.className = "page-picker-title";
        title.textContent = page.title;
        if (page.mark) title.append(" ", Object.assign(document.createElement("span"), { className: "twin-mark", textContent: page.mark }));
        option.appendChild(title);
        if (page.folder) {
          const folder = document.createElement("span");
          folder.className = "page-picker-folder";
          folder.textContent = page.folder;
          option.appendChild(folder);
        }
        return option;
      }),
    );
  }

  #markActive(active: number) {
    const index = Math.min(active, this.#shown.length - 1);
    for (const option of this.#list.querySelectorAll<HTMLElement>('[role="option"]')) {
      const selected = option.dataset.index === String(index);
      option.setAttribute("aria-selected", String(selected));
      if (selected) this.#scrollTo(option);
    }
  }

  /** Scrolls the list (never the page) so the option shows. */
  #scrollTo(option: HTMLElement) {
    const list = this.#list;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
    }
  }

  /** Under the line the `[[` is on, or above it when there's no room below. */
  #place(from: number) {
    const list = this.#list;
    let caret: { left: number; top: number; bottom: number };
    try {
      caret = this.#view.coordsAtPos(from);
    } catch {
      return;
    }
    const parent = (list.offsetParent as HTMLElement | null) ?? document.documentElement;
    const box = parent.getBoundingClientRect();
    const gap = 4;
    let top = caret.bottom + gap;
    if (top + list.offsetHeight > window.innerHeight && caret.top - gap - list.offsetHeight >= 0) {
      top = caret.top - gap - list.offsetHeight;
    }
    const left = Math.max(8, Math.min(caret.left, window.innerWidth - list.offsetWidth - 8));
    list.style.left = `${left - box.left + parent.scrollLeft}px`;
    list.style.top = `${top - box.top + parent.scrollTop}px`;
  }

  #setActive(active: number) {
    this.#view.dispatch(this.#view.state.tr.setMeta(key, { active }));
  }

  #close() {
    if (key.getState(this.#view.state)) this.#view.dispatch(this.#view.state.tr.setMeta(key, { close: true }));
  }

  /** Puts a link to `page` where the `[[` and all of the query are, wherever
   * the caret is in it, and puts the caret after the link. The link carries
   * the marks the `[[` was typed with; what is typed next has those marks and
   * not the link (Milkdown's link mark would take it). Right next to a link
   * equal to it, a space goes between: with nothing between them the two
   * would be one link, its text both titles (`[BriefBrief](…)`). */
  #pick(page: PickablePage) {
    const view = this.#view;
    const open = key.getState(view.state);
    if (!open || typedAt(view.state, open.from, open.to) === null) return;
    const { state } = view;
    const linkType = linkSchema.type(this.#ctx);
    const marks: readonly Mark[] = linkType.removeFromSet(state.doc.nodeAt(open.from)?.marks ?? []);
    const link = linkType.create({ href: this.#picker.href(page.path), title: null });
    const text = state.schema.text(page.title, link.addToSet(marks));
    // Equal for the file: the same href (the saved link is one even when other
    // attributes differ).
    const same = (node: ProseNode | null | undefined) => node?.marks.some((m) => m.type === linkType && m.attrs.href === link.attrs.href);
    const apart = (next: ProseNode | null | undefined) => (same(next) ? [state.schema.text(" ", marks)] : []);
    const before = apart(state.doc.resolve(open.from).nodeBefore);
    const tr = state.tr.replaceWith(open.from, open.to, [...before, text, ...apart(state.doc.resolve(open.to).nodeAfter)]);
    const end = open.from + before.length + text.nodeSize;
    tr.setSelection(TextSelection.create(tr.doc, end)).setStoredMarks(marks).setMeta(key, { close: true });
    tr.setMeta(pickedKey, { end, marks } satisfies Picked);
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }

  #onKeyDown = (e: KeyboardEvent) => {
    const open = key.getState(this.#view.state);
    if (!open || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (!(e.target instanceof Node) || !this.#view.dom.contains(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      this.#close();
      return;
    }
    const count = this.#shown.length;
    // With nothing to pick, the keys do what they always do.
    if (count === 0 || e.shiftKey) return;
    const active = Math.min(open.active, count - 1);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.#setActive((active + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.#pick(this.#shown[active]);
    }
  };

  #optionAt(target: EventTarget | null): number | null {
    const option = target instanceof Element ? target.closest<HTMLElement>('[role="option"]') : null;
    return option && this.#list.contains(option) ? Number(option.dataset.index) : null;
  }

  #onClick = (e: MouseEvent) => {
    const index = this.#optionAt(e.target);
    if (index !== null && this.#shown[index]) this.#pick(this.#shown[index]);
  };

  #onPointerMove = (e: PointerEvent) => {
    // WebKit sends a move of its own when the list scrolls under a resting
    // pointer (an arrow key): only a real move picks a row.
    const at = `${e.clientX},${e.clientY}`;
    if (at === this.#pointer) return;
    this.#pointer = at;
    const index = this.#optionAt(e.target);
    const open = key.getState(this.#view.state);
    if (index !== null && open && open.active !== index) this.#setActive(index);
  };

  /** Another element of the window took the focus: the picker closes. When
   * the window itself lost it (another app, a system panel), it stays. */
  #onBlur = () => {
    setTimeout(() => {
      if (this.#view.isDestroyed || this.#view.hasFocus() || !document.hasFocus()) return;
      this.#close();
    }, 0);
  };
}
