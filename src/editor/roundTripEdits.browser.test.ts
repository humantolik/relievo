// What a save keeps over several edits (gap 55, the batch 2 reviews' cases):
// open, edit somewhere else, save, and again. Each case starts from what the
// app itself wrote for typed text, so this is the path a person takes.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { sameObsidianContent } from "../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({});
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** Opens `path`, types `!` at the very end of the page, and saves. */
async function editAtEnd(path: string): Promise<string> {
  expect(await manager.open(path)).toBe(true);
  const view = manager.session!.view!;
  view.focus();
  view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
  await userEvent.keyboard("!");
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
}

// A URL typed as text is saved with its `:` escaped (`https\://`). GFM
// itself reads that as text, and so does the app since BB-07 (escapedUrls),
// so these stay text through an edit elsewhere. Before, remark linked it on
// reopening and a save wrote it bare: in a table cell its `|` then split the
// cell, and a `*`, `~` or `_` at its end, or a highlight right after it,
// changed the link. A URL spelled with a character reference is still linked
// by GFM's pass over the text; that link keeps its source (links.ts, gap 55).
describe("a typed URL, or one GFM links from a character reference, is written back as it was", () => {
  test.each([
    ["with a character reference for its :", "see https&#58;//x.y b\n"],
    ["with a character reference for its .", "see www&#46;x.y b\n"],
    ["an email with a character reference for its @", "see a&#64;b.c b\n"],
    ["in a table cell, with a |", "| a                 |\n| ----------------- |\n| c https\\://x.y\\|d |\n"],
    ["ending in *", "see https\\://x.y\\* b\n"],
    ["ending in ~", "see https\\://x.y~ b\n"],
    ["ending in _", "see https\\://x.y\\_ b\n"],
    ["right before a highlight", "see https\\://x.y==hl== $a$\n"],
    // Only the character reference case guards links.ts's line break
    // (`writtenForTextPass`); the other two pass without it and pin the
    // result: an escaped URL is text since BB-07, and a bare one is written
    // bare anyway (the review of night2-nits).
    ["right before a line break (a pin: text since BB-07)", "a https\\://x.y\\\nb\n"],
    ["with a character reference, right before a line break", "a https&#58;//x.y\\\nb\n"],
    ["a bare URL right before a line break (a pin: written bare anyway)", "a https://x.y\\\nb\n"],
  ])("%s", async (_name, text) => {
    const page = `${text}\nEdit here\n`;
    await ws.writeOutside("Page.md", page);
    expect(await editAtEnd("Page.md")).toBe(page.replace("here\n", "here!\n"));
    expect(await editAtEnd("Page.md")).toBe(page.replace("here\n", "here!!\n"));
  });

  test("a URL in a cell with its | escaped, as GFM links it, stays bare", async () => {
    const page = "| a                |\n| ---------------- |\n| c https://x.y\\|d |\n\nEdit here\n";
    await ws.writeOutside("Page.md", page);
    expect(await editAtEnd("Page.md")).toBe(page.replace("here\n", "here!\n"));
  });

  test("a bare link holding a | moved into a table cell keeps the cell whole", async () => {
    await ws.writeOutside("Moved.md", "see https://x.y|d now\n\n| a |\n| - |\n|   |\n");
    expect(await manager.open("Moved.md")).toBe(true);
    const view = manager.session!.view!;
    let link: { from: number; to: number } | null = null;
    let cell = -1;
    view.state.doc.descendants((node, pos) => {
      if (!link && node.marks.some((m) => m.type.name === "link")) link = { from: pos, to: pos + node.nodeSize };
      if (node.type.name === "table_cell" && node.textContent === "") cell = pos + 2;
      return true;
    });
    const { from, to } = link!;
    const slice = view.state.doc.slice(from, to);
    view.dispatch(view.state.tr.replace(cell, cell, slice).delete(from, to));
    const saved = manager.session!.currentMarkdown();
    const rows = saved.split("\n").filter((line) => line.startsWith("|"));
    expect(rows.map((row) => row.replace(/\\\|/g, "").split("|").length)).toEqual([3, 3, 3]);
  });

  test("typed into a table cell, it stays in its cell", async () => {
    await ws.writeOutside("Cell.md", "| a |\n| - |\n|   |\n\nEdit here\n");
    expect(await manager.open("Cell.md")).toBe(true);
    const view = manager.session!.view!;
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "table_cell" && node.textContent === "") at = pos + 2;
      return at < 0;
    });
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    await userEvent.keyboard("c https://x.y|d");
    expect(await manager.closeCurrent()).toBe(true);
    for (let i = 0; i < 2; i++) {
      const saved = await editAtEnd("Cell.md");
      const rows = saved.split("\n").filter((line) => line.startsWith("|"));
      // One column: a row holds two unescaped `|`, its ends.
      expect(rows.map((row) => row.replace(/\\\|/g, "").split("|").length)).toEqual([3, 3, 3]);
      // A link since 2026-12-22 (typedUrls.ts); a | ends it in a cell.
      expect(saved).toContain("| c <https://x.y>\\|d |");
    }
  });
});

// What the app's own notation still changes (gap 55, not done). An edit
// elsewhere keeps these since 2026-12-22 (keptSource.ts), but an edit in them
// writes them so: kept here so a fix shows (the check that they still change
// then fails; take the case off the list).
// - a lazy `===` line inside a `$$` block in a quote is written with `> `,
//   which makes it a setext underline;
// - in a list item, a lazy `---` line isn't read as part of the `$$` block
//   at all (Obsidian reads it so), and is saved as a divider;
// - math opened inside link text turns a later wikilink holding `$` into a
//   link (`[\[c$d\]](e)`);
// - `[[a]]` right after a URL is cut by the URL's end (`<https://x.y/[[a>]]`).
describe("not yet kept by an edit in it (gap 55)", () => {
  test.each([
    "> $$\n> x\n===\n> $$",
    "- $$\n  x\n---\n  $$",
    "[a $b](x) [[c$d]](e) $f$",
    "see https://x.y/[[a]](b) ok",
    "see https://x.y/[[a]][b] ok",
  ])("%j", async (text) => {
    const page = `${text}\n\nEdit here\n`;
    await ws.writeOutside("Page.md", page);
    expect(await editAtEnd("Page.md")).toBe(page.replace("here\n", "here!\n"));
    expect(await manager.open("Page.md")).toBe(true);
    const own = manager.session!.currentMarkdown();
    expect(sameObsidianContent(page.replace("here\n", "here!\n"), own), "still changed").not.toBeNull();
    expect(await manager.closeCurrent()).toBe(true);
  });
});
