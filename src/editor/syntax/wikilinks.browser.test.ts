// Wikilinks and embeds in the real editor (WebKit): typed ones are saved as
// typed, a page's own survive edits, deleting, undo, copy and paste. The
// round-trip fixtures (fixtures/blocks/wikilink-*.md) cover what is read
// from files.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { markdownTree } from "../../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

const PAGE = "A [[Brief|the brief]] and ![[photo.png|300]] here.\n\nEdit here\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Empty.md": "", "Page.md": PAGE });
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const view = () => manager.session!.view!;

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** Types into the empty page and returns what closing it saves. */
async function typed(keys: string): Promise<string> {
  await openPage("Empty.md");
  await userEvent.click(editor().querySelector("p") ?? editor());
  await userEvent.keyboard(keys);
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Empty.md");
}

/** Puts the caret at document position `pos` and focuses the editor. */
function caretAt(pos: number) {
  view().focus();
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, pos)));
}

/** The position just after the first node with this type name. */
function after(type: string): number {
  let found = -1;
  view().state.doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === type) found = pos + node.nodeSize;
    return found < 0;
  });
  expect(found).toBeGreaterThan(0);
  return found;
}

// userEvent.keyboard reads `[` and `{` as the start of a key name; `[[` and
// `{{` type them.
describe("typed wikilinks are saved as typed", () => {
  test("a wikilink, shown as its target", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("See [[[[Brief]] now");
    const link = editor().querySelector(".wikilink");
    expect(link?.textContent).toBe("Brief");
    expect(link?.classList.contains("wikilink-embed")).toBe(false);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("See [[Brief]] now\n");
  });

  test("with an alias, a heading and a block, shown as the alias", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("[[[[Brief#Goals|the goals]] and [[[[Brief#^a1b2c3]]");
    expect(Array.from(editor().querySelectorAll(".wikilink"), (e) => e.textContent)).toEqual([
      "the goals",
      "Brief > ^a1b2c3",
    ]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("[[Brief#Goals|the goals]] and [[Brief#^a1b2c3]]\n");
  });

  test("an embed with a width", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("![[[[photo.png|300]]");
    expect(editor().querySelector(".wikilink-embed")?.textContent).toBe("photo.png");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("![[photo.png|300]]\n");
  });

  // Obsidian reads `[[Note]](draft)` as a wikilink and text, other Markdown
  // readers (GitHub, VS Code) as a link in brackets.
  test("a bracket typed right after one is escaped", async () => {
    expect(await typed("See [[[[Note]](draft) and ![[[[a]](x)")).toBe("See [[Note]]\\(draft) and ![[a]]\\(x)\n");
  });

  test("a bracket after one stays bare or escaped as the file had it", async () => {
    await ws.writeOutside("Empty.md", "See [[Note]](draft), [[Plan]]\\(v2) and ![[a]](x).\n\nEdit here\n");
    await openPage("Empty.md");
    caretAt(view().state.doc.content.size - 1);
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("See [[Note]](draft), [[Plan]]\\(v2) and ![[a]](x).\n\nEdit here!\n");
  });

  test("a bare bracket after one the parser may now leave to math is escaped, so it doesn't make a link", async () => {
    await ws.writeOutside("Empty.md", "[[Price $]](x) and [[b$c]](y)\n");
    await openPage("Empty.md");
    // With a `$` in it that can close math, the parser leaves a wikilink to
    // the remark step while math that opened before it is still open
    // (wikilinks.ts); the save doesn't look at what comes before.
    caretAt(1);
    await userEvent.keyboard("$x$ and ");
    expect(editor().querySelector(".verbatim-math")?.textContent).toBe("$x$");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("$x$ and [[Price $]](x) and [[b$c]]\\(y)\n");
  });

  test("a `$` in text that would open math up to the `$` in one is escaped", async () => {
    await ws.writeOutside("Empty.md", "[[Price $]](x) and [[b$c]](y)\n");
    await openPage("Empty.md");
    // Saved as `$a and …`, a reopen leaves `[[b$c]]` to the remark step and
    // reads `$a and [[Price $]](x) and [[b$` as math (math.ts escapes it).
    caretAt(1);
    await userEvent.keyboard("$a and ");
    expect(editor().querySelector(".verbatim-math")).toBeNull();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("\\$a and [[Price $]](x) and [[b$c]]\\(y)\n");
  });

  test("typed in bold, it is bold", async () => {
    expect(await typed("{ControlOrMeta>}b{/ControlOrMeta}[[[[Brief]]")).toBe("**[[Brief]]**\n");
  });

  test("in a typed inline footnote, it is part of the footnote", async () => {
    expect(await typed("A note.^[[see [[[[Brief]]] More.")).toBe("A note.^[see [[Brief]]] More.\n");
  });

  // `^[[a]]` would read back as an inline footnote.
  test("a `^` typed right before one is written `\\^`; before a link or an embed it stays", async () => {
    await ws.writeOutside("Empty.md", "a [[Brief]](x), b ![[p.png]], c [d](e.md) and f^[[g]](h)\n");
    await openPage("Empty.md");
    for (const word of ["c ", "b ", "a "]) {
      let at = -1;
      view().state.doc.descendants((node, pos) => {
        if (at < 0 && node.isText && node.text!.includes(word)) at = pos + node.text!.indexOf(word) + word.length;
      });
      caretAt(at);
      await userEvent.keyboard("^");
    }
    expect(await manager.closeCurrent()).toBe(true);
    // The last one is a link with the text `[g]` (the `^` came with the file).
    expect(await ws.read("Empty.md")).toBe("a \\^[[Brief]](x), b ^![[p.png]], c ^[d](e.md) and f^[\\[g\\]](h)\n");
    await openPage("Empty.md");
    expect(editor().querySelectorAll(".wikilink")).toHaveLength(2);
    expect(editor().querySelector(".verbatim-footnote")).toBeNull();
  });

  test("after an unclosed `[[` on an earlier line, from its own `[[`", async () => {
    expect(await typed("[[[[x{Shift>}{Enter}{/Shift}[[[[Brief]]")).toBe("\\[\\[x\\\n[[Brief]]\n");
  });

  test("in inline code it is code", async () => {
    expect(await typed("`a [[[[Brief]] b`")).toBe("`a [[Brief]] b`\n");
  });

  test("in a table cell, its `|` is written as `\\|`", async () => {
    await ws.writeOutside("Empty.md", "| a   |\n| --- |\n| x   |\n");
    await openPage("Empty.md");
    let x = -1;
    view().state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "x") x = pos + 1;
    });
    caretAt(x);
    await userEvent.keyboard(" [[[[Brief|the brief]]");
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Empty.md");
    expect(saved).toContain("| x [[Brief\\|the brief]] |");
    const [table] = markdownTree(saved).children!;
    expect(table.children!.map((row) => row.children!.length)).toEqual([1, 1]);
  });
});

describe("a page's own wikilinks", () => {
  test("survive an edit elsewhere in the page", async () => {
    await openPage("Page.md");
    const last = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Edit here")!;
    const box = last.getBoundingClientRect();
    await userEvent.click(last, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Page.md")).toBe(PAGE.replace("Edit here", "Edit here!"));
  });

  test("are deleted as a whole, and undo brings them back", async () => {
    await openPage("Page.md");
    caretAt(after("wikilink"));
    await userEvent.keyboard("{Backspace}");
    expect(manager.session!.currentMarkdown()).toBe(PAGE.replace("[[Brief|the brief]]", ""));
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(manager.session!.currentMarkdown()).toBe(PAGE);
    expect(editor().querySelector(".wikilink")?.textContent).toBe("the brief");
  });

  test("made into code are written as code", async () => {
    await ws.writeOutside("Empty.md", "x [[Brief|b]] ![[p.png]] y\n");
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ControlOrMeta>}e{/ControlOrMeta}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("`x [[Brief|b]] ![[p.png]] y`\n");
  });

  test("survive copy and paste inside the editor", async () => {
    await openPage("Page.md");
    const first = view().state.doc.child(0);
    const { dom, text } = view().serializeForClipboard(view().state.doc.slice(0, first.nodeSize));
    // What other apps get as plain text is what is read (plainText.ts); the page's own is the source.
    expect(text).toContain("the brief and ");
    expect(text).not.toContain("[[");
    expect(view().state.doc.textContent).toContain("[[Brief|the brief]] and ![[photo.png|300]]");
    view().focus();
    view().dispatch(view().state.tr.setSelection(Selection.atEnd(view().state.doc)));
    view().pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    expect(md.split("[[Brief|the brief]]")).toHaveLength(3);
    expect(md.split("![[photo.png|300]]")).toHaveLength(3);
    expect(editor().querySelectorAll(".wikilink")).toHaveLength(4);
  });

  test("pasted as Markdown text become wikilinks", async () => {
    await openPage("Empty.md");
    view().focus();
    const data = new DataTransfer();
    data.setData("text/plain", "[[Brief#Goals]] and ![[photo.png|300]]\n");
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(manager.session!.currentMarkdown()).toBe("[[Brief#Goals]] and ![[photo.png|300]]\n");
    expect(Array.from(editor().querySelectorAll(".wikilink"), (e) => e.textContent)).toEqual(["Brief > Goals", "photo.png"]);
  });
});
