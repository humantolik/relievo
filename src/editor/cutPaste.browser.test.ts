// Text cut or copied from anywhere to anywhere and pasted elsewhere, in WebKit with
// the real Crepe: what comes in is what was taken, and the page is one the editor
// can hold (the attack on saving, 2026-12-23: a table cut off in its header).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { AuthoringPage } from "./callouts/authoringPage";

const page = new AuthoringPage();
beforeEach(() => page.setUp());
afterEach(() => page.tearDown());

/** Cuts (or copies) from the start of `from` to the end of `to`, as ⌘X (⌘C) does. */
async function take(how: "cut" | "copy", from: string, to = from) {
  const { state } = page.view;
  page.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, page.place(from)!, page.place(to)! + to.length)));
  await userEvent.keyboard("{Shift}");
  return clip(how);
}
function clip(how: "cut" | "copy") {
  const data = new DataTransfer();
  page.view.dom.dispatchEvent(new ClipboardEvent(how, { clipboardData: data, bubbles: true, cancelable: true }));
  return data;
}
const put = (data: DataTransfer) => page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));

const TABLE = "| aa | bb |\n| -- | -- |\n| cc | dd |\n";
/** `text` as a file has it in a quote. */
const quoted = (text: string) => text.replace(/^(?=.)/gm, "> ").replace(/^$(?=\n)/gm, ">");

describe("a word of a table's cell", () => {
  test.each<[string, string, string]>([
    ["into a sentence", `one█ two\n\n${TABLE}`, `onecc two\n\n${TABLE}`],
    ["on an empty line", `one\n\n█\n\n${TABLE}`, `one\n\ncc\n\n${TABLE}`],
    ["into another cell", TABLE.replace("aa", "aa█"), "| aacc | bb |\n| -- | -- |\n| cc | dd |\n"],
    ["into a card's title", `${quoted("[!card] T█\n\none")}\n\n${TABLE}`, `${quoted("[!card] Tcc\n\none")}\n\n${TABLE}`],
    ["on an empty line of the card the table is in", `${quoted(`[!card] T\n\n█\n\n${TABLE}`)}`, `${quoted(`[!card] T\n\ncc\n\n${TABLE}`)}`],
    ["out of a table in a list item", `█\n\n- x\n\n  ${TABLE.trim().replace(/\n/g, "\n  ")}\n`, `cc\n\n- x\n\n  ${TABLE.trim().replace(/\n/g, "\n  ")}\n`],
  ])("is pasted as that word, %s", async (_, before, after) => {
    await page.open(before);
    const at = page.view.state.selection.from;
    const data = await take("copy", "cc");
    page.caretAt(at);
    await userEvent.keyboard("{Shift}");
    put(data);
    expect(await page.saved()).toBe(after);
  });
});

describe("a part of a table", () => {
  const HEAD = "| a  |\n| :- |\n|    |\n";
  test.each<[string, string, [string, string], string]>([
    ["from the text above it into its header", `one█\n\nabove\n\n${TABLE}`, ["ve", "a"], `oneve\n\n${HEAD}\naboa\n\n|    | bb |\n| :- | -- |\n| cc | dd |\n`],
    ["from its cells to the text below it", `one█\n\n${TABLE}\nend\n`, ["dd", "en"], `one\n\n| dd |\n| :- |\n|    |\n\nen\n\n| aa | bb |\n| -- | -- |\n| cc | d  |\n`],
    ["of a table in a list item, without the item", `one\n\n█\n\n- x\n\n  | aa | bb |\n  | -- | -- |\n  | cc | dd |\n`, ["cc", "d"], "one\n\n| cc | d  |\n| :- | :- |\n|    |    |\n\n- x\n\n  | aa | bb |\n  | -- | -- |\n  | d  |    |\n"],
  ])("%s, is a table of its own where it is pasted, and one undo takes it out", async (_, before, [from, to], after) => {
    await page.open(before);
    const at = page.view.state.selection.from;
    const [start, end] = [page.place(from)!, page.place(to)! + to.length];
    // The first "a" is the text's own: the header's comes after it.
    const until = to === "a" ? page.place("aa")! + 1 : end;
    page.view.dispatch(page.view.state.tr.setSelection(TextSelection.create(page.view.state.doc, start, until)));
    await userEvent.keyboard("{Shift}");
    const data = clip("cut");
    const cut = page.markdown;
    page.caretAt(at);
    await userEvent.keyboard("{Shift}");
    put(data);
    page.view.state.doc.check();
    expect(page.markdown).toBe(after);
    await page.press("{Meta>}z{/Meta}");
    expect(page.markdown).toBe(cut);
    await page.press("{Meta>}{Shift>}z{/Shift}{/Meta}");
    expect(await page.saved()).toBe(after);
  });
});

// (Where among them is ProseMirror's choice, and not a good one: docs/format-gaps.md.)
test.each([["cc", "dd"], ["aa", "bb"]])("cells pasted into a table (%s, %s) stay in it", async (from, to) => {
  await page.open(`${TABLE}\n| e | f |\n| - | - |\n| g | h |\n`);
  const data = await take("copy", from, to);
  page.caretAt(page.place(from === "cc" ? "g" : "e")!);
  await userEvent.keyboard("{Shift}");
  put(data);
  page.view.state.doc.check();
  const tables: string[] = [];
  page.view.state.doc.forEach((node) => void (node.type.name === "table" && tables.push(node.textContent)));
  expect(tables).toHaveLength(2);
  for (const word of [from, to, "e", "f", "g", "h"]) expect(tables[1]).toContain(word);
});

/** Every selection from one end, or the middle, of a line to that of another, cut and
 * pasted at each of them, and dragged there. */
test.each<[string, string]>([
  ["a table, an empty line", "one\n\n<br />\n\n| aa |  |\n| - | - |\n|  | dd |\n\nend\n"],
  ["a list in a list, with a quote", "- one\n  1. aa\n     - bb\n\n     > qq\n- two\n"],
  ["a card with a table, an empty line and a list", "> [!card] T\n>\n> | aa |\n> | - |\n> | cc |\n>\n> <br />\n>\n> - e\n>   - two\n"],
])("nothing that is cut is lost, and no paste or drop breaks the page: %s", async (_, text) => {
  await page.open(text);
  await userEvent.keyboard("{Shift}");
  const { view } = page;
  const base = view.state;
  const places: number[] = [];
  base.doc.descendants((node, pos) => {
    if (node.isTextblock) places.push(...new Set([pos + 1, pos + 1 + (node.content.size >> 1), pos + 1 + node.content.size]));
  });
  const letters = () => view.state.doc.textContent.replace(/\s/g, "").length;
  const all = letters();
  let now = "";
  const wrong: string[] = [];
  const onError = (e: ErrorEvent) => {
    wrong.push(`${now}: ${e.message}`);
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  /** The page with `from` to `to` selected, then `move`, which leaves everything somewhere. */
  const attempt = (what: string, from: number, to: number, move: () => void) => {
    now = `${what}, ${from} to ${to}`;
    view.updateState(base);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(base.doc, from, to)));
    move();
    try {
      view.state.doc.check();
      if (letters() < all) throw new Error(`lost: ${view.state.doc}`);
    } catch (e) {
      wrong.push(`${now}: ${e}`);
    }
  };
  window.addEventListener("error", onError, true);
  let moves = 0;
  try {
    for (const [i, from] of places.entries()) {
      for (const to of places.slice(i + 1)) {
        for (const at of places.filter((at) => at <= from || at >= to)) {
          moves++;
          attempt(`pasted at ${at}`, from, to, () => {
            const data = clip("cut");
            const { doc, tr } = view.state;
            const place = at <= from ? at : at - (base.doc.content.size - doc.content.size);
            view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(Math.max(0, Math.min(place, doc.content.size))))));
            put(data);
          });
          // As ProseMirror's own drop does it; a table keeps a drop to itself (Crepe).
          if (base.doc.resolve(at).node(-1).type.spec.tableRole) continue;
          attempt(`dropped at ${at}`, from, to, () => {
            let slice = view.state.selection.content();
            view.dragging = { slice, move: true };
            view.someProp("transformPasted", (change) => void (slice = change(slice, view, false)));
            view.dragging = null;
            const tr = view.state.tr.deleteSelection();
            view.dispatch(tr.replaceRange(tr.mapping.map(at), tr.mapping.map(at), slice));
          });
        }
      }
    }
  } finally {
    window.removeEventListener("error", onError, true);
    view.updateState(base);
  }
  expect(wrong).toEqual([]);
  expect(moves).toBeGreaterThan(500);
}, 60_000);
