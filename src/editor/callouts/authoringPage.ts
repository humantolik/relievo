// Test helper of Part 3 (authoring.browser.test.ts, keys.browser.test.ts): one
// open page in the real editor, written with its caret in it as `█`.

import { expect } from "vitest";
import { userEvent } from "vitest/browser";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

export const CARET = "█";
const NAME = "Page.md";

/** Crepe settles new lists and quotes a frame later; no person types that fast. */
export const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

/** A callout's marker anywhere but first in a quote's first block is only text in the file. */
function expectMarkersInPlace(doc: ProseNode) {
  doc.descendants((node, _pos, parent, index) => {
    if (node.type.name !== "verbatim" || node.attrs.kind !== "callout") return;
    expect(index, `a marker is not first in its block: ${doc}`).toBe(0);
    let inPlace = false;
    doc.descendants((quote) => {
      if (quote.type.name === "blockquote" && quote.firstChild === parent) inPlace = true;
    });
    expect(inPlace, `a marker is outside its callout: ${doc}`).toBe(true);
  });
}

export class AuthoringPage {
  ws!: TestWorkspace;
  manager!: PageManager;
  readonly container = document.createElement("div");

  async setUp(files: Record<string, string> = {}) {
    this.ws = await createTestWorkspace({ [NAME]: "", ...files });
    this.container.style.width = "800px";
    document.body.appendChild(this.container);
    this.manager = new PageManager(serializedPageStore(tauriPageStore));
    this.manager.attach(this.container);
  }

  async tearDown() {
    this.manager.dispose();
    this.container.remove();
    await this.ws.dispose();
  }

  get view() {
    return this.manager.session!.view!;
  }

  get editor() {
    return this.container.querySelector(".ProseMirror") as HTMLElement;
  }

  /** The page as it would be saved now. */
  get markdown() {
    return this.manager.session!.currentMarkdown();
  }

  /** The callout of `type`, on the page. */
  callout(type: string) {
    return this.container.querySelector<HTMLElement>(`blockquote.callout[data-callout="${type}"]`)!;
  }

  /** The open callout menu. */
  get menu() {
    return this.container.querySelector<HTMLElement>('[role="menu"].callout-menu');
  }

  /** The open callout menu's items, by their names. */
  get menuItems() {
    return new Map(Array.from(this.menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [], (el) => [el.getAttribute("aria-label") ?? el.textContent ?? "", el]));
  }

  /** The name of the item that has the focus. */
  get focusedItem() {
    return Array.from(this.menuItems).find(([, el]) => el === document.activeElement)?.[0];
  }

  /** Opens the menu of the callout the caret is in from the keyboard: ⌘/ in its title; on a line in it, that line's menu leads there. */
  async openOptions() {
    await userEvent.keyboard("{Meta>}/{/Meta}");
    const own = Array.from(this.menuItems).find(([name]) => name.endsWith(" options…"))?.[1];
    if (own) await userEvent.click(own);
  }

  /** Opens that menu, and clicks an item. */
  async choose(label: string) {
    await this.openOptions();
    const item = this.menuItems.get(label);
    if (!item) throw new Error(`no ${label} in ${[...this.menuItems.keys()].join(", ")}`);
    await userEvent.click(item);
    await settle();
    expectMarkersInPlace(this.view.state.doc);
  }

  /** Opens `page` with the caret where its `█` is (at the start without one). */
  async open(page: string) {
    if (this.manager.session) expect(await this.manager.closeCurrent()).toBe(true);
    await this.ws.writeOutside(NAME, page);
    expect(await this.manager.open(NAME)).toBe(true);
    const at = this.place(CARET);
    const { state } = this.view;
    this.view.focus();
    // Not for undo, nor for the file: only where the caret goes.
    const tr = state.tr.setSelection(TextSelection.create(state.doc, at ?? 1));
    this.view.dispatch(at === null ? tr : tr.delete(at, at + 1).setMeta("addToHistory", false));
    await settle(30);
  }

  /** Right before the first `text` on the page, or null. */
  place(text: string): number | null {
    let at: number | null = null;
    this.view.state.doc.descendants((node, pos) => {
      const i = node.isText && at === null ? node.text!.indexOf(text) : -1;
      if (i >= 0) at = pos + i;
    });
    return at;
  }

  caretAt(pos: number) {
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, pos)));
  }

  /** Presses real keys, a group at a time. */
  async press(...keys: string[]) {
    for (const group of keys) {
      await userEvent.keyboard(group);
      await settle();
      expectMarkersInPlace(this.view.state.doc);
    }
  }

  /** Pastes Markdown text, after a key of the person's: a change a script alone made isn't saved (userIntent.ts). */
  async paste(text: string) {
    await userEvent.keyboard("{Shift}");
    const data = new DataTransfer();
    data.setData("text/plain", text);
    this.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    await settle();
    expectMarkersInPlace(this.view.state.doc);
  }

  /** Copies from `from` to `to` in the document as a selection there is copied, and pastes it at the caret, through the page's own HTML. */
  async pasteCopyOf(from: number, to: number) {
    const { dom } = this.view.serializeForClipboard(this.view.state.doc.slice(from, to, true));
    await userEvent.keyboard("{Shift}");
    this.view.pasteHTML(dom.innerHTML);
    await settle();
    expectMarkersInPlace(this.view.state.doc);
  }

  /** The page as it would be saved with a `█` typed at the caret, which is what typing there gives; a block selected as a whole is named instead. */
  withCaret(): string {
    const { selection } = this.view.state;
    if (selection instanceof NodeSelection) return `${this.markdown}(${selection.node.type.name} selected)`;
    expect(selection.empty, `a caret, not ${JSON.stringify(selection)}`).toBe(true);
    this.view.dispatch(this.view.state.tr.insertText(CARET).setMeta("addToHistory", false));
    const written = this.markdown;
    const at = this.place(CARET)!;
    this.view.dispatch(this.view.state.tr.delete(at, at + 1).setMeta("addToHistory", false));
    return written;
  }

  /** Closes the page and gives its file, having checked that the file reads back as
   * what it says: opened again, it would be written alike, or, where the app's own
   * notation isn't what it reads back as (an empty line in a tight list item makes
   * the item a loose one), as that would be. */
  async saved(): Promise<string> {
    const onScreen = this.markdown;
    expect(await this.manager.closeCurrent()).toBe(true);
    const text = await this.ws.read(NAME);
    expect(await this.manager.open(NAME)).toBe(true);
    const again = this.markdown;
    if (again !== text) {
      await this.ws.writeOutside("Own.md", onScreen);
      expect(await this.manager.open("Own.md")).toBe(true);
      expect(again, "read back and written again").toBe(this.markdown);
      expect(await this.manager.open(NAME)).toBe(true);
    }
    return text;
  }

  /** One undo gives `before`, one redo what there was. */
  async expectOneUndo(before: string) {
    const after = this.markdown;
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await settle(30);
    expect(this.markdown, "after one undo").toBe(before);
    await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    await settle(30);
    expect(this.markdown, "after redo").toBe(after);
  }

  get slashMenu() {
    return this.container.querySelector<HTMLElement>(".milkdown-slash-menu");
  }

  /** The `/` menu's items while it shows. */
  get slashItems() {
    if (this.slashMenu?.dataset.show !== "true") return [];
    return Array.from(this.slashMenu.querySelectorAll<HTMLElement>(".menu-group li"));
  }

  /** Types `/` and picks the item called `label` with the mouse. */
  async pick(label: string) {
    await userEvent.keyboard("/");
    await expect.poll(() => this.slashItems.length).toBeGreaterThan(0);
    const item = this.slashItems.find((li) => li.textContent?.trim() === label);
    if (!item) throw new Error(`no ${label} in ${this.slashItems.map((li) => li.textContent?.trim()).join(", ")}`);
    await userEvent.click(item);
    await settle();
    expectMarkersInPlace(this.view.state.doc);
  }
}
