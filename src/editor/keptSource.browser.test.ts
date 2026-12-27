// A save writes again only what was changed (tester 1, finding 12): on pages in
// other notations, every line an edit didn't touch comes back byte for byte.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import type { Crepe } from "@milkdown/crepe";
import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { splitMarkdownFile } from "../lib/markdownFile";
import { sameObsidianContent } from "../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { composeBody, createCrepe, rememberOpened } from "./editorSetup";
import { PageManager } from "./pageManager";
import { isBlankLine } from "./syntax/emptyBlocks";

describe("a page opened, edited and saved", () => {
  let ws: TestWorkspace;
  let manager: PageManager;
  let container: HTMLDivElement;

  beforeEach(async () => {
    ws = await createTestWorkspace({ "Page.md": "" });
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

  /** Opens a page holding `text`, with the caret right after `at`. */
  async function open(text: string, at: string) {
    await ws.writeOutside("Page.md", text);
    expect(await manager.open("Page.md")).toBe(true);
    const view = manager.session!.view!;
    let pos = -1;
    view.state.doc.descendants((node, p) => {
      if (pos < 0 && node.isTextblock && node.textContent.includes(at)) pos = p + 1 + node.textContent.indexOf(at) + at.length;
      return pos < 0;
    });
    expect(pos, `${at} is on the page`).toBeGreaterThan(0);
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
  }
  function removeBlock(n: number) {
    const { state, dispatch } = manager.session!.view!;
    let from = 0;
    for (let i = 0; i < n; i++) from += state.doc.child(i).nodeSize;
    dispatch.call(manager.session!.view!, state.tr.delete(from, from + state.doc.child(n).nodeSize));
  }
  async function saved() {
    const own = manager.session!.currentMarkdown();
    expect(await manager.closeCurrent()).toBe(true);
    const text = await ws.read("Page.md");
    // What was saved is the page that was on screen.
    expect(await manager.open("Page.md")).toBe(true);
    expect(manager.session!.currentMarkdown()).toBe(own);
    expect(await manager.closeCurrent()).toBe(true);
    return text;
  }

  // The tester's own page, as another app exported it (test/headless/notebook).
  const EXPORT = `Studio notes
============

<div align="center"><b>DRAFT</b> &mdash; do not send</div>

Second heading
--------------

1) first
2) second
   continued here
10) tenth

* * *

Some text with<br>a break, H<sub>2</sub>O and a <u>line</u> under it.

	this was indented with a tab
	and so was this

See [the site][1] and [the site][1] again.

[1]: https://bluepencil.example/old "Old site"
[unused]: https://bluepencil.example/unused`;

  test("a word added to a list item changes that line only, and its number stays", async () => {
    await open(EXPORT, "tenth");
    await userEvent.keyboard(" and last");
    expect(await saved()).toBe(EXPORT.replace("10) tenth", "10) tenth and last"));
  });

  test("typing that is undone leaves the file as it was, even after a save in between", async () => {
    await open(EXPORT, "continued here");
    await userEvent.keyboard("!");
    await manager.session!.flush();
    expect(await ws.read("Page.md")).toBe(EXPORT.replace("continued here", "continued here!"));
    await userEvent.keyboard("{Backspace}");
    expect(await saved()).toBe(EXPORT);
  });

  const cases: [what: string, text: string, at: string, keys: string, saved: string][] = [
    ["a table nobody touched", "|a|b|\n|---|---|\n|1|22|\n\nwords\n", "words", "!", "|a|b|\n|---|---|\n|1|22|\n\nwords!\n"],
    ["a table's other rows, and its columns", "| a | b |\n| --- | :-: |\n| 1 | long one |\n| 3 | |\n", "1", "!", "| a | b |\n| --- | :-: |\n| 1! | long one |\n| 3 | |\n"],
    ["a changed row's other cells, and its width where it can", "| a   | b    |\n|-----|------|\n| 1   | two  |\n|   3 | four |\n", "1", "2", "| a   | b    |\n|-----|------|\n| 12  | two  |\n|   3 | four |\n"],
    ["a table's other rows when one is added", "| a | b |\n| --- | --- |\n| a long one | |\n", "a long one", "{Tab}{Tab}n", "| a | b |\n| --- | --- |\n| a long one | |\n| n | |\n"],
    ["a lined up table lined up when a row is added", "| a    | b |\n|------|---|\n| long | 2 |\n", "2", "{Tab}n", "| a    | b |\n|------|---|\n| long | 2 |\n| n    |   |\n"],
    ["a table without spaces", "|a|b|\n|---|:-:|\n|1|2|\n|3||\n", "1", "!", "|a|b|\n|---|:-:|\n|1!|2|\n|3||\n"],
    ["a list indented with tabs", "- a\n\t- b\n\t- c\n\t\t1. x\n\t\t1. y\n- d\n", "x", "!", "- a\n\t- b\n\t- c\n\t\t1. x!\n\t\t1. y\n- d\n"],
    ["a new item among them", "- a\n\t- b\n\t- c\n- d\n", "b", "{Enter}new", "- a\n\t- b\n\t- new\n\t- c\n- d\n"],
    ["other bullets", "* a\n* b\n\n\n+ c\n+ d\n", "b", "{Enter}n", "* a\n* b\n* n\n\n\n+ c\n+ d\n"],
    ["a list numbered 1. 1. 1.", "1. a\n1. b\n1. c\n", "b", "{Enter}n", "1. a\n1. b\n1. n\n1. c\n"],
    ["a list that counts up, with a new item", "3) a\n4) b\n\n   more\n5) c\n", "a", "{Enter}n", "3) a\n4) n\n5) b\n\n   more\n6) c\n"],
    ["a list with gaps, with a new item", "1. a\n5. b\n9. c\n", "a", "{Enter}n", "1. a\n2. n\n5. b\n9. c\n"],
    ["tasks", "* [ ] a\n* [x] b\n\n  more\n* [/] c\n", "b", "!", "* [ ] a\n* [x] b!\n\n  more\n* [/] c\n"],
    ["a callout's other lines", "> [!note]  Title\n>* a\n>* b\n>\n>text  \n>more\n", "b", "!", "> [!note]  Title\n>* a\n>* b!\n>\n>text  \n>more\n"],
    ["headings right above text", "## H\ntext\n## H2\n- a\n- b\n", "text", "!", "## H\ntext!\n## H2\n- a\n- b\n"],
    ["a heading with a line under it", "One\n===\n\n\nTwo\n---\ntext\n", "Two", "!", "One\n===\n\n\nTwo!\n---\ntext\n"],
    ["a list right below text, and a heading right below the list", "Links:\n- a\n- b\n## H\n1. c\n> q\n### I\n", "b", "!", "Links:\n- a\n- b!\n## H\n1. c\n> q\n### I\n"],
    ["a heading right below a list", "- a\n- b\n## H\ntext\n1. c\n", "H", "!", "- a\n- b\n## H!\ntext\n1. c\n"],
    ["a numbered list right below text", "Steps:\n1. a\n2. b\n", "a", "!", "Steps:\n1. a!\n2. b\n"],
    ["line breaks and code", "para  \nsecond\n\n    code\n\nlast", "last", "!", "para  \nsecond\n\n    code\n\nlast!"],
    ["a mail link", "- [hello@x.example](mailto:hello@x.example)\n- [ ] task\n", "task", "!", "- [hello@x.example](mailto:hello@x.example)\n- [ ] task!\n"],
    ["links with labels in the line that was changed", "a [x][1], [L (x)][] and *[l (X)]* b [![i][1]][l (x)]\n\n[1]: https://x.y/a_(b) \"T \\\"q\\\"\"\n[l (x)]: <u v>\n", " b", "!", "a [x][1], [L (x)][] and *[l (X)]* b! [![i][1]][l (x)]\n\n[1]: https://x.y/a_(b) \"T \\\"q\\\"\"\n[l (x)]: <u v>\n"],
    ["the label of a link whose text was changed", "a [x] b\n\n[x]: https://x.y\n", "x", "!", "a [x!][x] b\n\n[x]: https://x.y\n"],
    ["labels in a changed row of a table, a changed heading and a changed item", "|a|[b][1]|\n|-|-|\n|[c][1]|d|\n\n[T][1]\n===\n\n* [e][1] f\n\n[1]: https://x.y\n", " f", "!", "|a|[b][1]|\n|-|-|\n|[c][1]|d|\n\n[T][1]\n===\n\n* [e][1] f!\n\n[1]: https://x.y\n"],
    ["definitions below a new last line", "* a\n\n[1]: https://x.y\n\n[2]: https://z\n", "a", "{Enter}{Enter}[[1] [[2]", "* a\n\n\\[1] \\[2]\n\n[1]: https://x.y\n\n[2]: https://z\n"],
  ];
  test.each(cases)("keeps %s", async (_, text, at, keys, expected) => {
    await open(text, at);
    for (const part of keys.split(/(?<=\{Enter\})/)) {
      await userEvent.keyboard(part);
      // List items put the caret back a frame later (.claude/rules/editor.md).
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(await saved()).toBe(expected);
  });

  test("a definition whose place is gone goes to the page's end", async () => {
    await open("a [x][1] b\n\n[1]: https://x.y\n\nc\n\nd\n", "c");
    removeBlock(1);
    expect(manager.session!.pageMarkdown()).toBe("a [x][1] b\n\nd\n\n[1]: https://x.y\n");
  });

  test("two lists that come next to each other don't become one", async () => {
    await open("* a\n* b\n\ntext\n\n* c\n* d\n", "text");
    removeBlock(1);
    expect(manager.session!.pageMarkdown()).toBe("* a\n* b\n\n- c\n- d\n");
  });

  // An empty item, then text its blank line keeps out of it: once something is
  // typed in the item, the source would read as text of the item.
  test("what would read as something else is written the app's own way, in the recovery copy of a conflict too", async () => {
    await open("-\n\n  foo\n\n* other\n", "other");
    await ws.writeOutside("Page.md", "Changed in another app.\n");
    await userEvent.keyboard("!");
    await manager.session!.flush();
    expect(manager.session!.status.state).toBe("conflict");
    // From here on nothing is saved, so no save checks what goes into the copy.
    const copies = async () => (await ws.recoveries()).map((copy) => copy.text);
    await expect.poll(copies).toEqual(["-\n\n  foo\n\n* other!\n"]);
    const view = manager.session!.view!;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    await userEvent.keyboard("typed");
    // Only there: the list below keeps its bullets.
    const own = "- typed\n\nfoo\n\n* other!\n";
    await expect.poll(copies).toEqual([own]);
    expect(manager.session!.pageMarkdown()).toBe(own);
  });

  test("a `---` moved to the first line doesn't start frontmatter", async () => {
    await open("text\n\n---\n\nmore\n\n---\n", "text");
    removeBlock(0);
    const text = manager.session!.pageMarkdown();
    expect(splitMarkdownFile(text).frontmatter).toBe("");
    expect(text).toBe("***\n\nmore\n\n---\n");
  });
});

// Every fixture, and any edit: what is put together says what the page says, by
// a comparison that shares nothing with the check composeBody itself makes.
describe("over the fixtures", () => {
  const files = Object.entries({
    ...import.meta.glob("../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true }),
    ...import.meta.glob("../../fixtures/foreign/*.md", { query: "?raw", import: "default", eager: true }),
  } as Record<string, string>).map(([path, text]) => [path.split("/fixtures/")[1], text] as const);

  const frame = () => new Promise((r) => requestAnimationFrame(r));
  async function opened(markdown: string): Promise<{ crepe: Crepe; view: EditorView; close: () => Promise<unknown> }> {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const crepe = createCrepe({ root, markdown });
    await crepe.create();
    await frame();
    await frame();
    const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dispatch(view.state.tr.setMeta("addToHistory", false));
    rememberOpened(crepe);
    const close = () => crepe.destroy().then(() => root.remove());
    return { crepe, view, close };
  }

  test("an edit elsewhere keeps every other byte", async () => {
    const changed: string[] = [];
    for (const [path, fixture] of files) {
      const text = `${splitMarkdownFile(fixture).body.trimEnd()}\n\nEdit here\n`;
      const { crepe, view, close } = await opened(text);
      view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).insertText("!"));
      if (composeBody(crepe).text !== text.replace(/here\n$/, "here!\n")) changed.push(path);
      await close();
    }
    expect(files.length).toBeGreaterThan(90);
    expect(changed).toEqual([]);
  }, 120_000);

  test("a long page changed at both ends keeps every byte between them, and costs little", async () => {
    const kinds = [(i: number) => `* item ${i}\n* [x][r]`, (i: number) => `Title ${i}\n---`, (i: number) => `Some *text* number ${i}, with a line\nor two of it.`, () => "* * *"];
    const lines = Array.from({ length: 1200 }, (_, i) => kinds[i % 4](i) + "\n".repeat(2 + (i % 2)));
    // (A line like many others goes too: the rest of them stay where they are.)
    const [start, rest, end] = ["First line\n\n", "* * *\n\n", `${lines.join("")}[r]: https://x.y\n\nLast line\n`];
    const text = `${start}${rest}${end}`;
    const { crepe, view, close } = await opened(text);
    const parse = crepe.editor.action((ctx) => ctx.get(parserCtx));
    const started = performance.now();
    parse(text);
    const read = performance.now() - started;
    const first = view.state.doc.child(0).nodeSize;
    view.dispatch(view.state.tr.insertText("!", 1).delete(first + 1, first + 1 + view.state.doc.child(1).nodeSize));
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).insertText("!"));
    const before = performance.now();
    const body = composeBody(crepe);
    const took = performance.now() - before;
    expect(body.text).toBe(`!${start}${end}`.replace("Last line", "Last line!"));
    // Reading the page once alone took longer than all of it does now.
    expect(took).toBeLessThan(read / 2);
    // The same page once more, for the save after a recovery copy.
    expect(composeBody(crepe)).toBe(body);
    await close();
  }, 60_000);

  /** mulberry32 (.claude/rules/process.md). */
  const random = (seed: number) => (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };

  test("any edits: the page saved is the page on screen, though only what changed is written and read back", async () => {
    const rnd = random(20261222);
    const wrong: string[] = [];
    let kept = 0;
    /** A document written all at once, without the empty lines at its end. */
    const whole = (crepe: Crepe, doc: ProseNode) => {
      const blocks = [...doc.children];
      while (blocks.length > 0 && isBlankLine(blocks.at(-1)!)) blocks.pop();
      return crepe.editor.action((ctx) => ctx.get(serializerCtx)(doc.type.create(null, blocks)));
    };
    /** What the app writes for a text opened as a page, read all at once. */
    const reopened = (crepe: Crepe, text: string) => whole(crepe, crepe.editor.action((ctx) => ctx.get(parserCtx)(text)) as ProseNode);
    for (const [path, fixture] of files) {
      const { crepe, view, close } = await opened(splitMarkdownFile(fixture).body);
      for (let k = 0; k < 8; k++) {
        const { doc, tr, schema } = view.state;
        const at = rnd(doc.content.size + 1);
        const [from, to] = [rnd(doc.childCount), rnd(doc.childCount)];
        const start = (n: number, of = tr.doc) => Array.from({ length: Math.min(n, of.childCount) }, (_, i) => of.child(i).nodeSize).reduce((a, b) => a + b, 0);
        try {
          switch (rnd(5)) {
            case 0:
              tr.insertText("z*z", at);
              break;
            case 1:
              tr.delete(at, Math.min(doc.content.size, at + 1 + rnd(12)));
              break;
            case 2:
              tr.split(at, doc.resolve(at).depth > 2 ? 2 : 1);
              break;
            case 3:
              // A block moved elsewhere on the page.
              tr.delete(start(from), start(from) + doc.child(from).nodeSize);
              tr.insert(start(to), doc.child(from));
              break;
            default:
              tr.insert(start(to), schema.nodes.paragraph.create(null, schema.text("new")));
          }
          view.dispatch(tr);
        } catch {
          continue; // nothing can go there
        }
        const { own, text } = composeBody(crepe);
        if (own !== whole(crepe, view.state.doc)) wrong.push(`${path}, written block by block:\n${own}`);
        const read = own === text ? own : reopened(crepe, text);
        if (read !== own && read !== reopened(crepe, own)) wrong.push(`${path}, read back in pieces:\n${text}`);
        if (own !== text) kept++;
        const difference = own === text ? null : sameObsidianContent(own, text);
        // (An escape the app adds to what the file has bare isn't one.)
        if (difference !== null && !/^(Escape not kept|Obsidian tokens)/.test(difference)) wrong.push(`${path}: ${difference}\n${text}`);
      }
      await close();
    }
    expect(wrong).toEqual([]);
    expect(kept).toBeGreaterThan(100);
  }, 120_000);
});
