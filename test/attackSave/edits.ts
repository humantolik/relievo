// Edits as a person makes them (attack.ts), described so that each can be played again.

import { userEvent } from "vitest/browser";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { NodeSelection, Selection, TextSelection, AllSelection } from "@milkdown/kit/prose/state";
import { lift, setBlockType, wrapIn } from "@milkdown/kit/prose/commands";
import { liftListItem, sinkListItem, wrapInList } from "@milkdown/kit/prose/schema-list";
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow } from "@milkdown/kit/prose/tables";
import { photosOf, photoAt } from "../../src/editor/callouts/photos";
import { forEachCallout } from "../../src/editor/callouts/find";
import { dispatchAlone } from "../../src/editor/callouts/undo";
import { KINDS, turned, type Kind } from "../../src/editor/turnInto";
import type { Rnd } from "./corpus";

export type Edit =
  | { k: "type"; pos: number; text: string }
  | { k: "bksp"; pos: number; n: number }
  | { k: "del"; pos: number; n: number }
  | { k: "enter"; pos: number; shift?: boolean; n?: number }
  | { k: "range"; from: number; to: number; text: string }
  | { k: "paste"; pos: number; text: string; html?: boolean }
  | { k: "cutPaste"; from: number; to: number; pos: number }
  | { k: "undo"; n: number }
  | { k: "redo"; n: number }
  | { k: "move"; from: number; to: number }
  | { k: "moveItem"; list: number; from: number; to: number }
  | { k: "kind"; pos: number; to: string; level?: number }
  | { k: "wrap"; pos: number; to: string }
  | { k: "lift"; pos: number }
  | { k: "tab"; pos: number; shift: boolean }
  | { k: "tick"; pos: number; click: boolean; key?: boolean; n?: number }
  | { k: "moveKey"; pos: number; to?: number; up: boolean; n: number }
  | { k: "table"; pos: number; what: string }
  | { k: "mark"; from: number; to: number; key: string }
  | { k: "delBlock"; index: number }
  | { k: "all"; text: string }
  | { k: "at"; find: string; before?: boolean; nth?: number; keys: string }
  | { k: "sel"; find: string; nth?: number; keys: string }
  | { k: "kindAt"; find: string; to: string; level?: number }
  | { k: "cmd"; find: string; what: string }
  | { k: "wait"; ms: number }
  | { k: "block"; nth: number; what: string }
  | { k: "slash"; pos: number; what: string }
  | { k: "picture"; pos: number }
  | { k: "ahead"; pos: number; text: string }
  | { k: "turn"; from: number; to: number; into: Kind }
  | { k: "photo"; nth: number; what: string }
  | { k: "save" };

/** What edits are made up: any; one plain word or key; or one piece of text that
 * means something in Markdown, at the start or end of a block. */
export type Mode = "random" | "simple" | "special";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
export const settle = async (ms = 15) => {
  await frame();
  await sleep(ms);
};

/** userEvent's own syntax: `{` and `[` are doubled to be typed. */
const keys = (text: string) => text.replace(/[{[]/g, (c) => c + c);
const MOD = "Meta";

const TYPED = [
  "x", "word", " and more", "!", "é", " ї ", "a b c", "*", "_", "**b**", "*i*", "`c`", "# ", "## ", "- ", "* ", "+ ", "1. ", "1) ", "> ", "[] ", "[x] ",
  "[", "]", "[t](u)", "|", "\\", "<", "&", "&amp;", "$", "$m$", "==h==", "[[P]]", "~", "~~s~~", ":", "https://x.y", "www.x.y ", "a@b.c ", "  ", "---", "===",
  "```", "10. ", "#tag", "^id", "%%c%%", "<br>", "<b>", "2 * 3 * 4", "a_b_c", "\t", "Q", "...", "--", "(c)", "'q'", "\"q\"",
];
const PASTED = [
  "plain words", "- a\n- b", "* a\n* b\n\n* c", "1. x\n2. y", "| a | b |\n| - | - |\n| 1 | 2 |", "# Heading", "> quote\n> more", "```\ncode\n```",
  "[l](https://x.y)", "**b** _i_ `c`", "line1\nline2", "para1\n\npara2", "---", "text\n---", "- [ ] t\n- [x] d", "[r]: https://r.y", "a [x][r] b", "    indented",
  "<div>h</div>", "https://x.y/z", "[[Page]]", "$$\nx\n$$", "> [!note] T\n> b", "===", "> [!card|blue]+ T\n> b\n>\n> - c", "> [!columns]\n>\n> > [!col]\n> > a\n>\n> > [!col]\n> > b", "> [!gallery]\n> ![](a.png)\n> ![](b.png)", "1) a\n2) b", "+ p", "x  \ny", "a\\\nb",
];
const PASTED_HTML = [
  "<p>para <b>bold</b></p>", "<ul><li>a</li><li>b</li></ul>", "<ol><li>x</li><li>y</li></ol>", "<h2>Head</h2><p>t</p>", "<table><tr><th>a</th></tr><tr><td>1</td></tr></table>",
  "<blockquote><p>q</p></blockquote>", "<pre><code>code\nline</code></pre>", "<p>a<br>b</p>", "<a href=\"https://x.y\">l</a>", "<p>x</p><hr><p>y</p>",
];

interface Spot {
  pos: number;
  node: ProseNode;
}
function textblocks(doc: ProseNode): Spot[] {
  const found: Spot[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) found.push({ pos, node });
    return true;
  });
  return found;
}
function nodesOf(doc: ProseNode, test: (n: ProseNode) => boolean): Spot[] {
  const found: Spot[] = [];
  doc.descendants((node, pos) => {
    if (test(node)) found.push({ pos, node });
    return true;
  });
  return found;
}
/** A caret position in text: the start or end of a block often, anywhere else too. */
function caret(doc: ProseNode, rnd: Rnd): number {
  const blocks = textblocks(doc);
  if (!blocks.length) return 0;
  const edge = rnd(10);
  const block = edge === 0 ? blocks[0] : edge === 1 ? blocks[blocks.length - 1] : blocks[rnd(blocks.length)];
  const size = block.node.content.size;
  const where = rnd(4);
  const off = where === 0 ? 0 : where === 1 ? size : rnd(size + 1);
  return block.pos + 1 + off;
}
const pick = <T>(rnd: Rnd, list: readonly T[]): T => list[rnd(list.length)];

/** What a callout block's menu (⋯) and buttons offer, and ⌘↩. */
const BLOCK_ACTIONS = [
  "Card", "Toggle", "Colored block", "Blue", "Red", "No color", "Not foldable", "Open by default", "Closed by default", "Turn into plain blocks", "Delete",
  "callout-add-column", "callout-add-column", "callout-delete-column", "callout-fold", "callout-fold",
];
/** What a photo's keys and menu do (photoDrag.ts). */
const PHOTO_ACTIONS = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Move to the start", "Move to the end", "Take out of the grid", "Delete"];
/** Where the photos of the page's grids are. */
function photos(doc: ProseNode): number[] {
  const found: number[] = [];
  forEachCallout(doc, (callout) => void (callout.parsed.type === "gallery" && found.push(...photosOf(callout).map(({ pos }) => pos))));
  return found;
}

/** Every word and picture of a page, in order: what arranging never changes. (A block's marker is no word of it.) */
const holds = (doc: ProseNode): string =>
  doc
    .textBetween(0, doc.content.size, "\n", (leaf) => (typeof leaf.attrs.src === "string" ? ` ${leaf.attrs.src} ` : leaf.attrs.kind === "callout" ? "" : (leaf.type.spec.leafText?.(leaf) ?? " ")))
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

/** What the `/` menu is asked for. */
const SLASH = ["card", "toggle", "colored", "columns", "photo"];
const AHEAD = ["Typed ahead", "One\ntwo", "\nx", "- a\nb"];

const WEIGHTS: [Edit["k"], number][] = [
  ["type", 24], ["bksp", 8], ["del", 6], ["enter", 9], ["range", 7], ["paste", 8], ["cutPaste", 5], ["undo", 6], ["redo", 3], ["move", 6], ["moveItem", 4], ["moveKey", 7],
  ["kind", 6], ["wrap", 4], ["lift", 3], ["tab", 4], ["tick", 5], ["table", 6], ["mark", 4], ["delBlock", 4], ["turn", 9], ["all", 1], ["save", 7],
];
const TOTAL = WEIGHTS.reduce((a, [, w]) => a + w, 0);

const callouts = (view: EditorView) => Array.from(view.dom.querySelectorAll<HTMLElement>("blockquote.callout"));

/** An edit for the page as it is now. */
export function generate(view: EditorView, rnd: Rnd, mode: Mode = "random"): Edit {
  const { doc } = view.state;
  // On a page with callout blocks, also what only they have.
  const blocks = mode === "random" ? callouts(view).length : 0;
  if (blocks > 0 && photos(doc).length > 0 && rnd(6) === 0) return { k: "photo", nth: rnd(photos(doc).length), what: pick(rnd, PHOTO_ACTIONS) };
  if (blocks > 0 && rnd(5) === 0) return { k: "block", nth: rnd(blocks), what: pick(rnd, BLOCK_ACTIONS) };
  if (mode === "random" && rnd(blocks > 0 ? 14 : 40) === 0) {
    const pos = caret(doc, rnd);
    return pick(rnd, [{ k: "slash", pos, what: pick(rnd, SLASH) }, { k: "picture", pos }, { k: "ahead", pos, text: pick(rnd, AHEAD) }] as Edit[]);
  }
  // One piece of text that means something in Markdown, at the start or end of a block: where notation is context.
  if (mode === "special") {
    const blocks = textblocks(doc);
    if (!blocks.length) return { k: "type", pos: 0, text: "x" };
    const block = pick(rnd, blocks);
    const pos = block.pos + 1 + (rnd(2) === 0 ? 0 : block.node.content.size);
    return { k: "type", pos, text: pick(rnd, [...TYPED, "|", "|", "| ", " |", "a|b", "- ", "1. ", "> ", "# ", "===", "---", "$$", "```", "~~~", "<div>", "<!--", "[x]: y", "[^1]: z", "    ", "\\", ":", "::", "+", "*", "_", "=", "%%", "^a", "#", "!", "![", "](", "&", "<", ">", "`"]) };
  }
  // One plain word somewhere, or a line split, as most edits are.
  if (mode === "simple") {
    const what = rnd(10);
    if (what < 7) return { k: "type", pos: caret(doc, rnd), text: pick(rnd, [" zq", "zq ", "zq", "Zq.", " zq zq "]) };
    if (what < 8) return { k: "bksp", pos: caret(doc, rnd), n: 1 + rnd(3) };
    if (what < 9) return { k: "enter", pos: caret(doc, rnd), n: 1 };
    return { k: "del", pos: caret(doc, rnd), n: 1 };
  }
  let at = rnd(TOTAL);
  let kind: Edit["k"] = "type";
  for (const [k, w] of WEIGHTS) {
    if (at < w) {
      kind = k;
      break;
    }
    at -= w;
  }
  switch (kind) {
    case "type":
      return { k: "type", pos: caret(doc, rnd), text: pick(rnd, TYPED) };
    case "bksp":
      return { k: "bksp", pos: caret(doc, rnd), n: 1 + rnd(4) };
    case "del":
      return { k: "del", pos: caret(doc, rnd), n: 1 + rnd(4) };
    case "enter":
      return { k: "enter", pos: caret(doc, rnd), shift: rnd(6) === 0, n: 1 + (rnd(4) === 0 ? 1 : 0) };
    case "range": {
      const [a, b] = [caret(doc, rnd), caret(doc, rnd)];
      return { k: "range", from: Math.min(a, b), to: Math.max(a, b), text: rnd(3) === 0 ? pick(rnd, TYPED) : "" };
    }
    case "paste":
      return rnd(4) === 0 ? { k: "paste", pos: caret(doc, rnd), text: pick(rnd, PASTED_HTML), html: true } : { k: "paste", pos: caret(doc, rnd), text: pick(rnd, PASTED) };
    case "cutPaste": {
      // Whole blocks often, as someone moving a section.
      if (rnd(2) === 0 && doc.childCount > 1) {
        const from = rnd(doc.childCount);
        const count = 1 + rnd(Math.min(3, doc.childCount - from));
        let [a, b] = [0, 0];
        for (let i = 0; i < from; i++) a += doc.child(i).nodeSize;
        b = a;
        for (let i = from; i < from + count; i++) b += doc.child(i).nodeSize;
        return { k: "cutPaste", from: a + 1, to: b - 1, pos: caret(doc, rnd) };
      }
      const [a, b] = [caret(doc, rnd), caret(doc, rnd)];
      return { k: "cutPaste", from: Math.min(a, b), to: Math.max(a, b), pos: caret(doc, rnd) };
    }
    case "undo":
      return { k: "undo", n: 1 + rnd(3) };
    case "redo":
      return { k: "redo", n: 1 + rnd(2) };
    case "move":
      return { k: "move", from: rnd(doc.childCount), to: rnd(doc.childCount) };
    case "moveItem": {
      const lists = nodesOf(doc, (n) => /_list$/.test(n.type.name) && n.childCount > 1);
      if (!lists.length) return { k: "type", pos: caret(doc, rnd), text: "m" };
      const list = pick(rnd, lists);
      return { k: "moveItem", list: list.pos, from: rnd(list.node.childCount), to: rnd(list.node.childCount) };
    }
    case "kind": {
      const to = pick(rnd, ["heading", "heading", "paragraph", "paragraph", "code_block"]);
      return { k: "kind", pos: caret(doc, rnd), to, level: 1 + rnd(3) };
    }
    case "wrap":
      return { k: "wrap", pos: caret(doc, rnd), to: pick(rnd, ["blockquote", "bullet_list", "ordered_list"]) };
    case "lift":
      return { k: "lift", pos: caret(doc, rnd) };
    case "tab": {
      const items = nodesOf(doc, (n) => n.type.name === "list_item");
      const pos = items.length ? pick(rnd, items).pos + 2 : caret(doc, rnd);
      return { k: "tab", pos, shift: rnd(2) === 0 };
    }
    case "tick": {
      const tasks = nodesOf(doc, (n) => n.type.name === "list_item" && n.attrs.checked != null);
      if (!tasks.length) return { k: "type", pos: caret(doc, rnd), text: "[] " };
      const how = rnd(4);
      return { k: "tick", pos: pick(rnd, tasks).pos, click: how < 2, ...(how === 2 && { key: true }), ...(how === 1 && { n: 2 + rnd(3) }) };
    }
    case "moveKey": {
      const pos = caret(doc, rnd);
      return { k: "moveKey", pos, ...(rnd(4) === 0 && { to: caret(doc, rnd) }), up: rnd(2) === 0, n: 1 + rnd(4) };
    }
    case "table": {
      const cells = nodesOf(doc, (n) => /^table_(cell|header)$/.test(n.type.name));
      if (!cells.length) return { k: "paste", pos: caret(doc, rnd), text: PASTED[4] };
      const cell = pick(rnd, cells);
      return { k: "table", pos: cell.pos + 2, what: pick(rnd, ["type", "type", "type", "tab", "tabs", "delRow", "addRow", "addCol", "delCol", "clear", "pipe", "enter"]) };
    }
    case "mark": {
      const blocks = textblocks(doc).filter((b) => b.node.content.size > 1);
      if (!blocks.length) return { k: "type", pos: caret(doc, rnd), text: "mk" };
      const block = pick(rnd, blocks);
      const a = rnd(block.node.content.size);
      const b = a + 1 + rnd(block.node.content.size - a);
      return { k: "mark", from: block.pos + 1 + a, to: block.pos + 1 + b, key: pick(rnd, ["b", "i", "e", "b", "i"]) };
    }
    case "turn": {
      // One block often, several as often.
      const from = caret(doc, rnd);
      return { k: "turn", from, to: rnd(2) === 0 ? from : caret(doc, rnd), into: pick(rnd, KINDS) };
    }
    case "delBlock":
      return { k: "delBlock", index: rnd(doc.childCount) };
    case "all":
      return { k: "all", text: pick(rnd, ["", "new text"]) };
    default:
      return { k: "save" };
  }
}

function setCaret(view: EditorView, pos: number, to?: number) {
  const { doc } = view.state;
  const clamp = (p: number) => Math.max(0, Math.min(doc.content.size, p));
  let selection: Selection;
  try {
    if (to === undefined) selection = Selection.near(doc.resolve(clamp(pos)), 1);
    else selection = TextSelection.between(doc.resolve(clamp(pos)), doc.resolve(clamp(to)));
  } catch {
    selection = Selection.atEnd(doc);
  }
  view.focus();
  view.dispatch(view.state.tr.setSelection(selection));
}
const startOf = (doc: ProseNode, index: number) => {
  let from = 0;
  for (let i = 0; i < Math.min(index, doc.childCount); i++) from += doc.child(i).nodeSize;
  return from;
};

/** A key that changes nothing, so that what follows counts as the person's (userIntent.ts). */
const intent = () => userEvent.keyboard("{Shift}");

/** Where `find` is in the page's text: the position right before it, and right after. */
function locate(doc: ProseNode, find: string, nth = 0): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  let seen = 0;
  doc.descendants((node, pos) => {
    if (found || !node.isTextblock) return !found;
    // Offsets in a textblock: a leaf that isn't text counts as one.
    let text = "";
    node.forEach((child) => (text += child.isText ? child.text : "\uFFFC"));
    let at = text.indexOf(find);
    while (at >= 0 && !found) {
      if (seen++ === nth) found = { from: pos + 1 + at, to: pos + 1 + at + find.length };
      at = text.indexOf(find, at + 1);
    }
    return !found;
  });
  return found;
}

/** Plays one edit. `save` is the caller's. Returns false when it couldn't be made here. */
export async function apply(view: EditorView, op: Edit, typeAhead: (text: string) => void = () => {}): Promise<boolean> {
  const { state } = view;
  const { doc, schema } = state;
  switch (op.k) {
    case "type":
      // (-1: at the end of the page's first paragraph.)
      setCaret(view, op.pos < 0 ? (textblocks(doc)[0]?.pos ?? 0) + (textblocks(doc)[0]?.node.content.size ?? 0) + 1 : op.pos);
      await userEvent.keyboard(keys(op.text));
      break;
    case "bksp":
      setCaret(view, op.pos);
      await userEvent.keyboard("{Backspace}".repeat(op.n));
      break;
    case "del":
      setCaret(view, op.pos);
      await userEvent.keyboard("{Delete}".repeat(op.n));
      break;
    case "enter":
      setCaret(view, op.pos);
      for (let i = 0; i < (op.n ?? 1); i++) {
        await userEvent.keyboard(op.shift ? "{Shift>}{Enter}{/Shift}" : "{Enter}");
        await settle(40);
      }
      break;
    case "range":
      setCaret(view, op.from, op.to);
      await userEvent.keyboard(op.text ? keys(op.text) : "{Backspace}");
      break;
    case "paste":
      setCaret(view, op.pos);
      await intent();
      {
        // As the clipboard gives it (pastedLinks.browser.test.ts): Markdown in plain text is read as Markdown.
        const clipboard = new DataTransfer();
        clipboard.setData(op.html ? "text/html" : "text/plain", op.text);
        view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      }
      break;
    case "cutPaste": {
      setCaret(view, op.from, op.to);
      await intent();
      const clipboard = new DataTransfer();
      view.dom.dispatchEvent(new ClipboardEvent("cut", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      await settle();
      setCaret(view, op.pos);
      await intent();
      view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      break;
    }
    case "undo":
      view.focus();
      for (let i = 0; i < op.n; i++) await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
      break;
    case "redo":
      view.focus();
      for (let i = 0; i < op.n; i++) await userEvent.keyboard(`{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`);
      break;
    case "move": {
      if (op.from >= doc.childCount || op.from === op.to) return false;
      const node = doc.child(op.from);
      const from = startOf(doc, op.from);
      const tr = state.tr.delete(from, from + node.nodeSize);
      tr.insert(startOf(tr.doc, op.to), node);
      await intent();
      view.dispatch(tr);
      break;
    }
    case "moveItem": {
      const list = doc.nodeAt(op.list);
      if (!list || !/_list$/.test(list.type.name) || op.from >= list.childCount || op.from === op.to) return false;
      const item = list.child(op.from);
      const from = op.list + 1 + startOf(list, op.from);
      const tr = state.tr.delete(from, from + item.nodeSize);
      const now = tr.doc.nodeAt(op.list);
      if (!now || !/_list$/.test(now.type.name)) return false;
      tr.insert(op.list + 1 + startOf(now, op.to), item);
      await intent();
      view.dispatch(tr);
      break;
    }
    case "kind": {
      setCaret(view, op.pos);
      await intent();
      const type = schema.nodes[op.to];
      return setBlockType(type, op.to === "heading" ? { level: op.level } : undefined)(view.state, view.dispatch);
    }
    case "wrap": {
      setCaret(view, op.pos);
      await intent();
      const type = schema.nodes[op.to];
      return op.to === "blockquote" ? wrapIn(type)(view.state, view.dispatch) : wrapInList(type)(view.state, view.dispatch);
    }
    case "lift": {
      setCaret(view, op.pos);
      await intent();
      return liftListItem(schema.nodes.list_item)(view.state, view.dispatch) || lift(view.state, view.dispatch);
    }
    case "tab":
      setCaret(view, op.pos);
      await userEvent.keyboard(op.shift ? "{Shift>}{Tab}{/Shift}" : "{Tab}");
      break;
    case "tick": {
      const item = doc.nodeAt(op.pos);
      if (!item || item.type.name !== "list_item" || item.attrs.checked == null) return false;
      const dom = view.nodeDOM(op.pos) as HTMLElement | null;
      const box = dom?.querySelector?.(".label-wrapper") as HTMLElement | null;
      // (In a closed block nobody can click it, and the click would wait for ever.)
      if (op.click && box && !box.checkVisibility()) return false;
      if (op.click && box) {
        // (Several without leaving it: round its states.)
        for (let i = 0; i < (op.n ?? 1); i++) await userEvent.click(box);
      } else if (op.key) {
        setCaret(view, op.pos + 2);
        await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
      } else {
        await intent();
        view.dispatch(state.tr.setNodeMarkup(op.pos, undefined, { ...item.attrs, checked: !item.attrs.checked }));
      }
      break;
    }
    case "moveKey":
      setCaret(view, op.pos, op.to);
      await userEvent.keyboard(`{${MOD}>}{Alt>}${(op.up ? "{ArrowUp}" : "{ArrowDown}").repeat(op.n)}{/Alt}{/${MOD}}`);
      break;
    case "table": {
      setCaret(view, op.pos);
      switch (op.what) {
        case "type":
          await userEvent.keyboard("q1");
          break;
        case "pipe":
          await userEvent.keyboard("a|b");
          break;
        case "enter":
          await userEvent.keyboard("{Shift>}{Enter}{/Shift}z");
          break;
        case "tab":
          await userEvent.keyboard("{Tab}t");
          break;
        case "tabs":
          await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}{Tab}{Tab}n");
          break;
        case "clear": {
          const $pos = view.state.selection.$from;
          setCaret(view, $pos.start(), $pos.end());
          await userEvent.keyboard("{Backspace}");
          break;
        }
        default: {
          await intent();
          const command = { delRow: deleteRow, addRow: addRowAfter, addCol: addColumnAfter, delCol: deleteColumn }[op.what]!;
          return command(view.state, view.dispatch);
        }
      }
      break;
    }
    case "mark":
      setCaret(view, op.from, op.to);
      await userEvent.keyboard(`{${MOD}>}${op.key}{/${MOD}}`);
      break;
    case "delBlock": {
      if (op.index >= doc.childCount) return false;
      const from = startOf(doc, op.index);
      const node = doc.child(op.index);
      // As a person: the block selected, then Backspace.
      view.focus();
      if (NodeSelection.isSelectable(node) && !node.isTextblock) {
        view.dispatch(state.tr.setSelection(NodeSelection.create(doc, from)));
        await userEvent.keyboard("{Backspace}");
      } else {
        await intent();
        view.dispatch(state.tr.delete(from, from + node.nodeSize));
      }
      break;
    }
    case "at": {
      const where = locate(doc, op.find, op.nth);
      if (!where) return false;
      view.focus();
      view.dispatch(state.tr.setSelection(TextSelection.create(doc, op.before ? where.from : where.to)));
      for (const part of op.keys.split(/(?<=\{Enter\})/)) {
        await userEvent.keyboard(part);
        await settle(40);
      }
      break;
    }
    case "sel": {
      const where = locate(doc, op.find, op.nth);
      if (!where) return false;
      view.focus();
      view.dispatch(state.tr.setSelection(TextSelection.create(doc, where.from, where.to)));
      await userEvent.keyboard(op.keys);
      break;
    }
    case "kindAt": {
      const where = locate(doc, op.find);
      if (!where) return false;
      view.focus();
      view.dispatch(state.tr.setSelection(TextSelection.create(doc, where.to)));
      await intent();
      return setBlockType(schema.nodes[op.to], op.to === "heading" ? { level: op.level } : undefined)(view.state, view.dispatch);
    }
    case "cmd": {
      const where = locate(doc, op.find);
      if (!where) return false;
      view.focus();
      view.dispatch(state.tr.setSelection(TextSelection.create(doc, where.to)));
      await intent();
      const commands: Record<string, (s: typeof view.state, d: typeof view.dispatch) => boolean> = {
        delRow: deleteRow, addRow: addRowAfter, addCol: addColumnAfter, delCol: deleteColumn,
        lift: (s, d) => liftListItem(schema.nodes.list_item)(s, d) || lift(s, d),
        sink: sinkListItem(schema.nodes.list_item),
        quote: wrapIn(schema.nodes.blockquote), bullets: wrapInList(schema.nodes.bullet_list), numbers: wrapInList(schema.nodes.ordered_list),
      };
      return commands[op.what](view.state, view.dispatch);
    }
    case "wait":
      await sleep(op.ms);
      break;
    case "block": {
      const block = callouts(view)[op.nth];
      const chrome = block?.querySelector(":scope > .callout-chrome");
      if (!chrome) return false;
      await intent();
      if (op.what.startsWith("callout-")) {
        const own = chrome.querySelector<HTMLElement>(`.${op.what}`);
        if (!own) return false;
        const before = holds(doc);
        own.click();
        // Taking a column away takes nothing in it away.
        if (op.what === "callout-delete-column" && holds(view.state.doc) !== before) throw new Error(`a column taken away, the page holds “${holds(view.state.doc)}”, not “${before}”`);
        break;
      }
      chrome.querySelector<HTMLElement>(".callout-menu-button")?.click();
      const items = Array.from(document.querySelectorAll<HTMLElement>(".callout-menu button"));
      const item = items.find((el) => [el.textContent, el.title, el.getAttribute("aria-label")].includes(op.what));
      if (!item) {
        await userEvent.keyboard("{Escape}");
        return false;
      }
      item.click();
      break;
    }
    case "slash":
      setCaret(view, op.pos);
      await userEvent.keyboard("{Enter}");
      await settle(40);
      await userEvent.keyboard(`/${op.what}`);
      await settle(80);
      await userEvent.keyboard("{Enter}");
      await settle(80);
      await userEvent.keyboard("new");
      break;
    case "picture": {
      setCaret(view, op.pos);
      await intent();
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
      view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
      for (let i = 0; i < 40; i++) {
        await sleep(25);
        if (i > 3 && !view.dom.querySelector(".relievo-adding-picture")) break;
      }
      break;
    }
    case "ahead":
      // What was typed while the page was closed for a rename (PageSession.type).
      setCaret(view, op.pos);
      typeAhead(op.text);
      break;
    case "turn": {
      setCaret(view, Math.min(op.from, op.to), op.from === op.to ? undefined : Math.max(op.from, op.to));
      await intent();
      const tr = turned(view.state.tr, op.into);
      if (!tr) return false;
      const before = holds(view.state.doc);
      dispatchAlone(view, tr);
      if (holds(view.state.doc) !== before) throw new Error(`turned into ${op.into}, the page holds “${holds(view.state.doc)}”, not “${before}”`);
      break;
    }
    case "photo": {
      const at = photos(doc)[op.nth];
      if (at === undefined || !photoAt(doc, at)) return false;
      view.focus();
      view.dispatch(state.tr.setSelection(NodeSelection.create(doc, at)));
      const words = (text: string) => text.split(" ").sort().join(" ");
      const before = words(holds(doc));
      if (op.what.startsWith("Arrow")) await userEvent.keyboard(`{Control>}{Meta>}{${op.what}}{/Meta}{/Control}`);
      else {
        await userEvent.keyboard("{Meta>}/{/Meta}");
        const item = Array.from(document.querySelectorAll<HTMLElement>(".callout-menu button")).find((el) => (el.getAttribute("aria-label") ?? el.textContent) === op.what);
        if (!item) {
          await userEvent.keyboard("{Escape}");
          return false;
        }
        item.click();
      }
      if (op.what !== "Delete" && words(holds(view.state.doc)) !== before) throw new Error(`${op.what}: the page holds “${words(holds(view.state.doc))}”, not “${before}”`);
      break;
    }
    case "all":
      view.focus();
      view.dispatch(state.tr.setSelection(new AllSelection(doc)));
      await userEvent.keyboard(op.text ? keys(op.text) : "{Backspace}");
      break;
    default:
      return false;
  }
  await settle();
  return true;
}
