// Obsidian syntax in the real editor (WebKit): typed syntax is saved as
// typed, an edit elsewhere keeps the syntax a page already has, and kept
// syntax survives copy and paste. The round-trip fixtures cover what is
// read from files.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../../styles.css";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { markdownTree } from "../../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

const KEPT = "\\#notatag, &#37;&#37;shown&#37;&#37;, a&nbsp;b and a note.^[With *markup*.]\n\n#tag at the start.\n\nEdit here\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Empty.md": "", "Kept.md": KEPT });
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

// userEvent.keyboard reads `[` and `{` as the start of a key name; `[[` and
// `{{` type them.
describe("typed syntax is saved as typed", () => {
  test("a tag at the start of a line", async () => {
    expect(await typed("#tag at the start")).toBe("#tag at the start\n");
  });

  test("a tag at the start of a list item", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("- ");
    // Crepe settles a new list a frame later.
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("#tag");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("- #tag\n");
  });

  test("a heading is still a heading", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("# Title");
    expect(editor().querySelector("h1")?.textContent).toBe("Title");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("# Title\n");
  });

  test.each(["#", "$", "%", "=", "[[", "^", "|"])("an escaped %s", async (key) => {
    const ch = key[0];
    expect(await typed(`a \\${key}b`)).toBe(`a \\${ch}b\n`);
  });

  test("an escape is one piece in the editor, shown as its character", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("\\#notatag");
    expect(editor().querySelector(".verbatim-character")?.textContent).toBe("#");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("\\#notatag\n");
  });

  test("an escaped `#` and a space at the start of a line is text, not a heading", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("\\# Not a heading");
    expect(editor().querySelector("h1")).toBeNull();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("\\# Not a heading\n");
  });

  test("a backslash before other text stays a backslash", async () => {
    expect(await typed("a \\b and \\*")).toBe("a \\b and \\\\\\*\n");
  });

  test("an inline footnote", async () => {
    expect(await typed("A note.^[[The note [[x] text.] More.")).toBe("A note.^[The note [x] text.] More.\n");
  });

  test("an inline footnote is one piece in the editor", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("x^[[note]");
    expect(editor().querySelector(".verbatim-footnote")?.textContent).toBe("^[note]");
    expect(await manager.closeCurrent()).toBe(true);
  });

  test("one tilde is text, two make strikethrough", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("~a~ and ~~b~~ end");
    expect(Array.from(editor().querySelectorAll("del"), (del) => del.textContent)).toEqual(["b"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("~a~ and ~~b~~ end\n");
  });

  // Tester 1, finding 4: the signs vanished and the middle number turned italic.
  test.each([
    ["2 * 3 * 4 = 24", "2 * 3 * 4 = 24\n"],
    ["3 зйомки * 2 год * 60 = 360", "3 зйомки * 2 год * 60 = 360\n"],
    ["2 ** 3 ** 4 and 5 _ 6 _ 7", "2 \\*\\* 3 \\*\\* 4 and 5 _ 6 _ 7\n"],
    ["a ~~ b ~~ c", "a \\~\\~ b \\~\\~ c\n"],
    ["2*3*4", "2\\*3\\*4\n"],
    ["5 *", "5 *\n"],
    ["foo ***", "foo \\*\\*\\*\n"],
  ])("signs in %s stay signs", async (keys, expected) => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard(keys);
    expect(editor().querySelector("p")!.textContent).toBe(keys);
    expect(editor().querySelector("em, strong, del")).toBeNull();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(expected);
    // And they are the same signs when the page is read again.
    await openPage("Empty.md");
    expect(editor().querySelector("p")!.textContent).toBe(keys);
  });

  // Tester 1, finding 16: `&#x20;` and `&#xA;` in the file, for white space nobody sees.
  describe("white space Markdown drops isn't written as a character reference", () => {
    /** Opens a page holding `text`, selects what `from` to `to` hold (the caret after `to`), presses `keys`. */
    async function press(text: string, from: string, to: string, keys: string) {
      await ws.writeOutside("Empty.md", text);
      await openPage("Empty.md");
      const view = manager.session!.view!;
      const find = (needle: string) => {
        let at = -1;
        view.state.doc.descendants((node, pos) => {
          if (at < 0 && node.isText && node.text!.includes(needle)) at = pos + node.text!.indexOf(needle);
        });
        expect(at).toBeGreaterThan(0);
        return at;
      };
      const end = find(to) + to.length;
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from ? find(from) : end, end)));
      await userEvent.keyboard(keys);
      expect(await manager.closeCurrent()).toBe(true);
      return ws.read("Empty.md");
    }

    // (An empty line between two others is on the page, and has its `\`.)
    test.each([
      ["the middle line of a paragraph deleted", "one\ntwo\nthree\n", "two", "two", "{Backspace}", "one\n\\\nthree\n"],
      ["its first line deleted", "one\ntwo\n", "one", "one", "{Backspace}", "two\n"],
      ["its last line deleted", "one\ntwo\n\nx\n", "two", "two", "{Backspace}", "one\n\nx\n"],
      ["a line after a hard break deleted", "one\\\ntwo\nthree\n", "two", "two", "{Backspace}", "one\\\n\\\nthree\n"],
      ["Enter before a space", "one two\n", "", "one", "{Enter}", "one\n\ntwo\n"],
      ["a space typed at the start of a line", "one\n\nx\n", "", "one", "{Enter} two", "one\n\ntwo\n\nx\n"],
      ["a line with only a space", "one\n\nx\n", "", "one", "{Enter} ", "one\n\n<br />\n\nx\n"],
    ])("%s", async (_, text, from, to, keys, expected) => {
      expect(await press(text, from, to, keys)).toBe(expected);
    });

    test("a paragraph of two lines made a level 3 heading is one line", async () => {
      await ws.writeOutside("Empty.md", "one\ntwo\n");
      await openPage("Empty.md");
      const view = manager.session!.view!;
      view.dispatch(view.state.tr.setBlockType(1, 1, view.state.schema.nodes.heading, { level: 3 }));
      expect(manager.session!.currentMarkdown()).toBe("### one two\n");
    });

    test("a reference the file has stays", async () => {
      expect(await press("&#x20;one&#xA;two\n", "", "two", "!")).toBe("&#x20;one&#xA;two!\n");
    });
  });

  test("a marker next to an escaped character stays escaped after an edit", async () => {
    await ws.writeOutside("Empty.md", "x \\[\\*a\\[\\* c\n");
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{End}!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("x \\[\\*a\\[\\* c!\n");
  });

  test.each([
    ["*one* and *two words*, (*three*) «*чотири*» ", ["one", "two words", "three", "чотири"], "em"],
    ["**one** and **two words** ", ["one", "two words"], "strong"],
  ])("markers right around text still make %s", async (keys, words, tag) => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard(keys);
    expect(Array.from(editor().querySelectorAll(tag), (el) => el.textContent)).toEqual(words);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(keys + "\n");
  });

  test("in inline code it is code", async () => {
    expect(await typed("`a \\# ^[[n]`")).toBe("`a \\# ^[n]`\n");
  });

  test("kept pieces made into code are written as code", async () => {
    await ws.writeOutside("Empty.md", "x \\#a ^[n] y\n");
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ControlOrMeta>}e{/ControlOrMeta}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("`x \\#a ^[n] y`\n");
  });
});

describe("spaces at the end of text", () => {
  test("a space typed at the end of a paragraph is saved as a space", async () => {
    expect(await typed("\\[[x] ")).toBe("\\[x] \n");
  });

  test("a heading that ends in `#` and a space keeps the `#`", async () => {
    expect(await typed("# Title # ")).toBe("# Title \\# \n");
  });

  test("two spaces typed before a line break in a paragraph don't make a hard break", async () => {
    await ws.writeOutside("Empty.md", "a\nthe next line\n");
    await openPage("Empty.md");
    const p = editor().querySelector("p")!;
    // Just after the "a".
    const range = document.createRange();
    range.setStart(p.firstChild!, 1);
    const box = range.getBoundingClientRect();
    await userEvent.click(p, { position: { x: box.left - p.getBoundingClientRect().left + 1, y: box.height / 2 } });
    await userEvent.keyboard("  ");
    expect(manager.session!.view!.state.doc.firstChild!.firstChild!.text).toBe("a  ");
    expect(await manager.closeCurrent()).toBe(true);
    // They say nothing there, and aren't written (they were `&#x20;`).
    expect(await ws.read("Empty.md")).toBe("a\nthe next line\n");
  });
});

describe("a page's own syntax", () => {
  test("survives an edit elsewhere in the page", async () => {
    await openPage("Kept.md");
    const last = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Edit here")!;
    const box = last.getBoundingClientRect();
    await userEvent.click(last, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Kept.md")).toBe(KEPT.replace("Edit here", "Edit here!"));
  });

  test("survives copy and paste inside the editor", async () => {
    await openPage("Kept.md");
    const view = manager.session!.view!;
    const first = view.state.doc.child(0);
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, first.nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    for (const kept of ["\\#notatag", "&#37;&#37;shown&#37;&#37;", "a&nbsp;b", "^[With *markup*.]"]) {
      expect(md.split(kept)).toHaveLength(3);
    }
  });

  test("Markdown pasted as text keeps it too", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    const data = new DataTransfer();
    data.setData("text/plain", "\\$x\\$ and &#8203; and ^[n]\n");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(manager.session!.currentMarkdown()).toBe("\\$x\\$ and &#8203; and ^[n]\n");
  });
});

describe("task statuses", () => {
  const TASKS =
    "- [ ] todo\n- [x] done\n- [X] done with a capital X\n- [/] in progress\n- [-] cancelled\n- [?] question\n\nEdit here\n";

  /** The list item block whose text starts with `text`. */
  const item = (text: string) =>
    Array.from(editor().querySelectorAll<HTMLElement>(".milkdown-list-item-block")).find((el) =>
      el.querySelector("p")?.textContent?.startsWith(text),
    )!;

  async function openTasks() {
    await ws.writeOutside("Tasks.md", TASKS);
    await openPage("Tasks.md");
  }

  /** Starts a bullet list on the empty page and types `keys` into it. */
  async function typeInList(keys: string) {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("- ");
    // Crepe settles a new list a frame later.
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard(keys);
  }

  test("a task whose text starts on the line below its box, with a kept piece, opens without an error", async () => {
    // GFM starts that text on the next line's indentation; an empty text node
    // there made ProseMirror throw on every open.
    const text = "- [x]\n  $a$ b\n- [ ] \n  ^[n] b\n- [X] \n  \\#b c\n\nEdit here\n";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await ws.writeOutside("Next.md", text);
      await openPage("Next.md");
      await new Promise((r) => setTimeout(r, 50));
      expect(errors.mock.calls.flat().map(String).join("\n")).not.toContain("Empty text nodes");
      expect(editor().textContent).toContain("$a$");
      expect(await manager.closeCurrent()).toBe(true);
      expect(await ws.read("Next.md")).toBe(text);
    } finally {
      errors.mockRestore();
    }
  });

  test.each(["/", "-", "X", "?", ">"])("a typed `[%s] ` makes a task with that status", async (status) => {
    await typeInList(`[[${status}] task`);
    expect(item("task").querySelector("p")!.textContent).toBe("task");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(`- [${status}] task\n`);
  });

  test.each([" ", "x"])("a typed `[%s] ` still makes a todo or a done task", async (status) => {
    await typeInList(`[[${status}] task`);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(`- [${status}] task\n`);
  });

  test("in progress and cancelled are shown as such, other statuses in a neutral box, todo and done as before", async () => {
    container.classList.add("editor-host");
    await openTasks();
    const shown = (text: string) => [item(text).dataset.task ?? null, item(text).className];
    expect(shown("todo")).toEqual([null, "milkdown-list-item-block"]);
    expect(shown("done with")).toEqual([null, "milkdown-list-item-block"]);
    expect(shown("in progress")).toEqual(["/", "milkdown-list-item-block task-in-progress"]);
    expect(shown("cancelled")).toEqual(["-", "milkdown-list-item-block task-cancelled"]);
    expect(shown("question")).toEqual(["?", "milkdown-list-item-block task-other"]);
    // The neutral box shows the character (page.css).
    const label = item("question").querySelector(".label-wrapper .label")!;
    expect(getComputedStyle(label, "::after").content).toBe('"?"');
    // Opening and closing writes nothing.
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(0);
  });

  // Tester 1, finding 6: the box right after a `[/]` item was there and worked,
  // but nothing was drawn, so this looks at the picture.
  test("every task shows its box, whatever the status of the one before", async () => {
    await ws.writeOutside("Empty.md", "- [x] a\n- [ ] b\n- [/] c\n- [ ] d\n- [-] e\n- [x] f\n- [/] g\n- [x] h\n");
    // The app's own look of a task hangs on this class (styles.css).
    container.classList.add("editor-host");
    await openPage("Empty.md");
    const drawn: number[] = [];
    for (const label of editor().querySelectorAll(".label-wrapper")) {
      const base64 = await page.screenshot({ element: label, save: false });
      const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const canvas = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
      canvas.drawImage(picture, 0, 0);
      const { data } = canvas.getImageData(0, 0, picture.width, picture.height);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 230) dark++;
      drawn.push(dark);
    }
    expect(drawn.length).toBe(8);
    expect(Math.min(...drawn), `dark pixels by box: ${drawn}`).toBeGreaterThan(50);
  });

  test("clicking a box makes an open task done and a closed one a todo", async () => {
    await openTasks();
    for (const text of ["done with", "in progress", "cancelled", "question"]) {
      await userEvent.click(item(text).querySelector(".label-wrapper")!);
    }
    expect(item("in progress").dataset.task).toBeUndefined();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toBe(
      "- [ ] todo\n- [x] done\n- [ ] done with a capital X\n- [x] in progress\n- [ ] cancelled\n- [x] question\n\nEdit here\n",
    );
  });

  test("a second click makes it a todo, not in progress again", async () => {
    await openTasks();
    await userEvent.click(item("in progress").querySelector(".label-wrapper")!);
    await userEvent.click(item("in progress").querySelector(".label-wrapper")!);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toBe(TASKS.replace("[/] in progress", "[ ] in progress"));
  });

  test("clicking the box of an empty task toggles it too", async () => {
    await ws.writeOutside("Tasks.md", "- [/] \n- [-]\n\nEdit here\n");
    await openPage("Tasks.md");
    for (const box of editor().querySelectorAll<HTMLElement>(".milkdown-list-item-block .label-wrapper")) {
      await userEvent.click(box);
    }
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toBe("- [x] \n- [ ]\n\nEdit here\n");
  });

  /** Opens a page with `text` and puts the caret `offset` characters into the first text containing `at`. */
  async function openWithCaret(text: string, at: string, offset: number) {
    await ws.writeOutside("Tasks.md", text);
    await openPage("Tasks.md");
    caretIn(at, offset);
  }

  function caretIn(at: string, offset: number) {
    const view = manager.session!.view!;
    let pos = -1;
    view.state.doc.descendants((node, p) => {
      const i = node.isText && pos < 0 ? node.text!.indexOf(at) : -1;
      if (i >= 0) pos = p + i + offset;
    });
    expect(pos).toBeGreaterThan(0);
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
  }

  test("a space after a linked letter in brackets makes no task of it (an outside reviewer, 2026-12-24)", async () => {
    await ws.writeOutside("Tasks.md", "- [[A](./Plan.md)]next\n");
    await openPage("Tasks.md");
    caretIn("next", 0);
    await userEvent.keyboard(" ");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toContain("[A](./Plan.md)");
  });

  /** Presses Enter, types `keys`, and returns what closing the page saves. */
  async function enter(keys: string): Promise<string> {
    await userEvent.keyboard("{Enter}");
    // Crepe settles a new list item a frame later.
    await new Promise((r) => setTimeout(r, 50));
    if (keys) await userEvent.keyboard(keys);
    expect(await manager.closeCurrent()).toBe(true);
    return ws.read("Tasks.md");
  }

  test.each(["x", "X", "-", "/", "?", " "])("Enter after a `[%s]` task starts a fresh todo", async (status) => {
    await openWithCaret(`- [${status}] first\n`, "first", 5);
    expect(await enter("next")).toBe(`- [${status}] first\n- [ ] next\n`);
  });

  test("Enter inside a task's text: the text after the caret goes to a fresh todo", async () => {
    await openWithCaret("- [x] first\n", "first", 2);
    expect(await enter("")).toBe("- [x] fi\n- [ ] rst\n");
  });

  test("Enter at the start of a task's text: the task moves down as it is, the new line above is a fresh todo", async () => {
    await openWithCaret("- [/] first\n", "first", 0);
    expect(await enter("")).toBe("- [ ]\n- [/] first\n");
  });

  test("Enter in a nested task and in an ordered one", async () => {
    await openWithCaret("- [x] a\n  - [-] b\n\n1. [/] c\n", "b", 1);
    await userEvent.keyboard("{Enter}");
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("d");
    caretIn("c", 1);
    expect(await enter("e")).toBe("- [x] a\n  - [-] b\n  - [ ] d\n\n1. [/] c\n2. [ ] e\n");
  });

  test("a task with its text on the next line keeps the line break through edits", async () => {
    await openWithCaret("- [X] \n  first\n- [/]\n  second\n", "first", 5);
    await userEvent.keyboard("!");
    expect(await enter("next")).toBe("- [X] \n  first!\n- [ ] next\n- [/]\n  second\n");
  });

  test("emptied, it is an empty task: the line break goes", async () => {
    await openWithCaret("- [/]\n  b\n\nEdit here\n", "b", 1);
    await userEvent.keyboard("{Backspace}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toBe("- [/]\n\nEdit here\n");
  });

  test("Enter after a plain list item still makes a plain one", async () => {
    await openWithCaret("- first\n", "first", 5);
    expect(await enter("next")).toBe("- first\n- next\n");
  });

  test("statuses survive an edit elsewhere in the page", async () => {
    await openTasks();
    const last = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Edit here")!;
    const box = last.getBoundingClientRect();
    await userEvent.click(last, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Tasks.md")).toBe(TASKS.replace("Edit here", "Edit here!"));
  });

  test("statuses survive copy and paste inside the editor", async () => {
    await openTasks();
    const view = manager.session!.view!;
    const list = view.state.doc.child(0);
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, list.nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    for (const kept of ["- [X] done with", "- [/] in progress", "- [-] cancelled", "- [?] question"]) {
      expect(md.split(kept)).toHaveLength(3);
    }
  });

  test("Markdown pasted as text keeps them too", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    const data = new DataTransfer();
    data.setData("text/plain", "- [/] a\n- [X] b\n- [!] c\n");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(manager.session!.currentMarkdown()).toBe("- [/] a\n- [X] b\n- [!] c\n");
  });
});

describe("highlight", () => {
  test("typed `==text==` becomes a highlight, at the start of a line and inside a word", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("==Start== and intra==word==s");
    expect(Array.from(editor().querySelectorAll("mark.highlight"), (m) => m.textContent)).toEqual(["Start", "word"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("==Start== and intra==word==s\n");
  });

  test("Mod-Shift-H highlights the selection", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("word");
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ControlOrMeta>}{Shift>}h{/Shift}{/ControlOrMeta}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("==word==\n");
  });

  test("the toolbar has a highlight button", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("word{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
    const button = () => document.querySelector<HTMLElement>('.milkdown-toolbar [aria-label="Highlight"]');
    await expect.poll(button).toBeTruthy();
    await userEvent.click(button()!);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("wo==rd==\n");
  });

  test("`==` alone on a line after a line break stays escaped (it would underline a heading)", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("a{Shift>}{Enter}{/Shift}==");
    expect(await manager.closeCurrent()).toBe(true);
    expect(markdownTree(await ws.read("Empty.md")).children![0].type).toBe("paragraph");
  });

  test("text starting with `==` that isn't a highlight gets no backslash", async () => {
    expect(await typed("== spaced == and = x")).toBe("== spaced == and = x\n");
  });

  test("`==text==` left as text by undoing the input rule is saved escaped", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("==x==");
    expect(editor().querySelector("mark.highlight")).not.toBeNull();
    // Backspace right after an input rule undoes it.
    await userEvent.keyboard("{Backspace}");
    expect(editor().querySelector("mark.highlight")).toBeNull();
    expect(editor().querySelector("p")!.textContent).toBe("==x==");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("\\==x==\n");
  });

  test("`==text==` pasted as HTML text is saved escaped, also across formatting", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    view.pasteHTML("<p>==a== and ==b <em>c</em> d== but == spaced == and x==y</p>");
    expect(editor().querySelector("mark.highlight")).toBeNull();
    expect(manager.session!.currentMarkdown()).toBe("\\==a== and \\==b *c* d== but == spaced == and x==y\n");
  });

  test("a highlight over text that starts or ends with `=` reads back as one", async () => {
    await ws.writeOutside("Empty.md", "x a=b c and d =e f\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    // "a=" and "=e" (the paragraph's text starts at 1).
    for (const [from, to] of [
      [3, 5],
      [15, 17],
    ]) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
      await userEvent.keyboard("{ControlOrMeta>}{Shift>}h{/Shift}{/ControlOrMeta}");
    }
    expect(Array.from(editor().querySelectorAll("mark.highlight"), (m) => m.textContent)).toEqual(["a=", "=e"]);
    expect(await manager.closeCurrent()).toBe(true);
    // The `b` right after the highlight is written as a character reference:
    // after `=` a closing `==` must be followed by a space or punctuation.
    // The `=` before the closing `==` is written as a reference: Obsidian
    // reads `==a\===` as `a\` highlighted (gap 58).
    expect(await ws.read("Empty.md")).toBe("x ==a&#61;==&#x62; c and d ==&#61;e== f\n");
    // Read back, the references are kept as written, and shown as the `=` they are.
    await openPage("Empty.md");
    expect(Array.from(editor().querySelectorAll("mark.highlight"), (m) => m.textContent)).toEqual(["a=", "=e"]);
    expect(editor().querySelector("p")!.textContent).toBe("x a=b c and d =e f");
  });
});

describe("math", () => {
  test("typed `$…$` becomes math and is saved as typed", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("A $c_{{3} \\\\ \\{{x\\}$ and $$x^*$$, but $5 and $10.");
    expect(Array.from(editor().querySelectorAll(".verbatim-math"), (m) => m.textContent)).toEqual([
      "$c_{3} \\\\ \\{x\\}$",
      "$$x^*$$",
    ]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("A $c_{3} \\\\ \\{x\\}$ and $$x^*$$, but $5 and $10.\n");
  });

  test("a typed `\\$` is a dollar, also inside typed math", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("$\\$5$ and $a\\$");
    expect(Array.from(editor().querySelectorAll(".verbatim-math"), (m) => m.textContent)).toEqual(["$\\$5$"]);
    expect(Array.from(editor().querySelectorAll(".verbatim-character"), (m) => m.textContent)).toEqual(["$"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("$\\$5$ and $a\\$\n");
  });

  test("editing inside a math block writes its lines as they are", async () => {
    await ws.writeOutside("Empty.md", "$$\nx\n$$\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    expect(editor().querySelector(".math-block")?.textContent).toBe("$$\nx\n$$");
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + "$$\nx".length)));
    await userEvent.keyboard("+y{Enter}- z");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("$$\nx+y\n- z\n$$\n");
  });

  test("typed math undone with Backspace is text, saved with its `$` escaped", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("$x$");
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(1);
    await userEvent.keyboard("{Backspace}");
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(0);
    await userEvent.keyboard(" costs $5 and $10");
    expect(editor().querySelector("p")!.textContent).toBe("$x$ costs $5 and $10");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("\\$x$ costs $5 and $10\n");
  });

  test("`$x$` pasted as HTML is text, saved with its `$` escaped", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    view.pasteHTML("<p>Pasted $x$ and $$y$$, but $5 and $10</p>");
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(0);
    expect(manager.session!.currentMarkdown()).toBe("Pasted \\$x$ and \\$\\$y$$, but $5 and $10\n");
  });

  test("`$` in text around formatting or next to math is escaped where a reopen would read math", async () => {
    await ws.writeOutside("Empty.md", "$x$ and $y$\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { schema } = view.state;
    const bold = [schema.marks.strong.create()];
    view.dispatch(view.state.tr.insert(1, [schema.text("$a "), schema.text("b", bold), schema.text(" c$ $z ")]));
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(2);
    expect(manager.session!.currentMarkdown()).toBe("\\$a **b** c$ \\$z $x$ and $y$\n");
  });

  test("math kept with an indent counts from its `$$`: the `$` before it stays bare", async () => {
    await ws.writeOutside("Empty.md", "a\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { schema } = view.state;
    const math = schema.nodes.verbatim.create({ kind: "math", source: " $$\nx\n $$" });
    view.dispatch(view.state.tr.replaceWith(1, 2, [schema.text("a$"), math]));
    expect(manager.session!.currentMarkdown()).toBe("a$ $$\nx\n $$\n");
  });

  // GFM ends a cell at a bare `|`, in math too; Obsidian passes `\|` to
  // math as it is (the norm `‖`), so there it is `\vert`, the same symbol.
  test("typed or pasted in a table cell, a `|` in math is written `\\vert`, one in a footnote `\\|`", async () => {
    await ws.writeOutside("Empty.md", "| c | d |\n| --- | --- |\n| e | f |\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    let c = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "c") c = pos + 1;
    });
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, c)));
    await userEvent.keyboard(" $|x|$, $$a|b$$ and ^[[a|b]");
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(2);
    expect(editor().querySelectorAll(".verbatim-footnote")).toHaveLength(1);
    const data = new DataTransfer();
    data.setData("text/plain", "$P(A|B)$ ^[c|d]");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(3);
    expect(await manager.closeCurrent()).toBe(true);
    const saved = await ws.read("Empty.md");
    const [table] = markdownTree(saved).children!;
    expect(table.children!.map((row) => row.children!.length)).toEqual([2, 2]);
    expect(saved).toMatch(/^\| c \$\\vert x\\vert\$, \$\$a\\vert b\$\$ and \^\[a\\\|b\]\$P\(A\\vert B\)\$ \^\[c\\\|d\] +\| d +\|\n/);
  });

  test("a block with text right below keeps it there while its last line closes it", async () => {
    await ws.writeOutside("Empty.md", "$$\nx\n$$\ntext\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + "$$\nx".length)));
    await userEvent.keyboard("+y");
    expect(manager.session!.currentMarkdown()).toBe("$$\nx+y\n$$\ntext\n");
    // Without its closing line the block would take in the text below.
    const end = 1 + view.state.doc.child(0).textContent.length;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe("$$\nx+y\n\ntext\n");
  });
});

describe("highlight and math in a page", () => {
  const PAGE = "==Start== and $a_1$.\n\n> $$\n> - x\n> $$\n\nEdit here\n";

  test("survive an edit elsewhere in the page", async () => {
    await ws.writeOutside("Empty.md", PAGE);
    await openPage("Empty.md");
    const last = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Edit here")!;
    const box = last.getBoundingClientRect();
    await userEvent.click(last, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(PAGE.replace("Edit here", "Edit here!"));
  });

  test("survive copy and paste inside the editor", async () => {
    await ws.writeOutside("Empty.md", PAGE);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { doc } = view.state;
    const { dom } = view.serializeForClipboard(doc.slice(0, doc.child(0).nodeSize + doc.child(1).nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    expect(editor().querySelectorAll("mark.highlight")).toHaveLength(2);
    expect(editor().querySelectorAll(".verbatim-math")).toHaveLength(2);
    expect(editor().querySelectorAll(".math-block")).toHaveLength(2);
    const md = manager.session!.currentMarkdown();
    for (const kept of ["==Start==", "$a_1$", "> $$\n> - x\n> $$"]) expect(md.split(kept)).toHaveLength(3);
  });
});

describe("formatting over the same text", () => {
  const PAGE = "[**ab**](x.md), ~~==cd==~~ and **==ef==**\n";

  test("keeps the file's nesting after an edit inside it", async () => {
    await ws.writeOutside("Empty.md", PAGE);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    // After "e", "c" and "a" (the paragraph's text "ab, cd and ef" starts at 1).
    for (const at of [13, 6, 2]) view.dispatch(view.state.tr.insertText("1", at));
    expect(editor().querySelector("p")!.textContent).toBe("a1b, c1d and e1f");
    // The nesting isn't shown.
    expect(editor().querySelector("a")!.getAttributeNames().sort()).toEqual(["href"]);
    expect(manager.session!.currentMarkdown()).toBe("[**a1b**](x.md), ~~==c1d==~~ and **==e1f==**\n");
  });

  test("made in the editor, it goes inside the file's", async () => {
    await ws.writeOutside("Empty.md", PAGE);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    // "cd", made italic.
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, 7)));
    await userEvent.keyboard("{ControlOrMeta>}i{/ControlOrMeta}");
    expect(manager.session!.currentMarkdown()).toBe("[**ab**](x.md), ~~==*cd*==~~ and **==ef==**\n");
  });
});

describe("bare URLs", () => {
  type Tree = { type: string; url?: string; value?: string; children?: Tree[] };

  /** Every link a saved page has, as `text → url`. */
  function linksIn(markdown: string): string[] {
    const found: string[] = [];
    const walk = (node: Tree) => {
      if (node.type === "link") found.push(`${node.children!.map((c) => c.value).join("")} → ${node.url}`);
      node.children?.forEach(walk);
    };
    walk(markdownTree(markdown) as Tree);
    return found;
  }

  /** Opens a page with `text`, puts `insert` at the start or end of its first link, and returns the Markdown. */
  async function edited(text: string, where: "start" | "end", insert: string, marked = false): Promise<string> {
    await ws.writeOutside("Empty.md", text);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (at < 0 && node.marks.some((mark) => mark.type.name === "link")) at = where === "start" ? pos : pos + node.nodeSize;
    });
    const tr = marked ? view.state.tr.insertText(insert, at) : view.state.tr.insert(at, view.state.schema.text(insert));
    view.dispatch(tr);
    return manager.session!.currentMarkdown();
  }

  test("stay bare after an edit elsewhere", async () => {
    await ws.writeOutside("Empty.md", "See https://example.com, www.example.com and me@example.com.\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.dispatch(view.state.tr.insertText("!", view.state.doc.child(0).nodeSize - 1));
    expect(manager.session!.currentMarkdown()).toBe("See https://example.com, www.example.com and me@example.com.!\n");
  });

  // What is typed right after an address is part of it (typedUrls.ts), as it
  // would be when the page is read again; before, the link kept the old one.
  test.each([
    ["take in text typed right after one", "See https://example.com now\n", "end", "x", "https://example.comx → https://example.comx"],
    ["still link to the same address with a letter typed right before one", "See https://example.com now\n", "start", "a", "https://example.com → https://example.com"],
    ["still link to the same address with a letter typed right before a www one", "See www.example.com now\n", "start", "x", "www.example.com → http://www.example.com"],
    ["take in text typed right after a mail address", "Mail me@example.com now\n", "end", "_x", "me@example.com_x → mailto:me@example.com_x"],
  ] as const)("%s", async (_name, text, where, insert, link) => {
    expect(linksIn(await edited(text, where, insert))).toEqual([link]);
  });

  // A typed URL is a link and is saved as typed (typedUrls.ts, 2026-12-22;
  // before, it was text, saved `https\://x.y`). An edit elsewhere keeps it as
  // it is, and the rest of its block too. (A URL the file has escaped is still
  // text, BB-07: roundTripEdits.browser.test.ts.)
  test.each([
    ["a callout header", "> [!note] Title $a$", "Title", " see https://x.y", "> [!note] Title $a$ see https://x.y"],
    ["a task", "- [/] task $a$", "task", " see https://x.y", "- [/] task $a$ see https://x.y"],
    ["an inline footnote and an escape", "Text $a$ ^[n] \\#b", "Text", " www.x.y", "Text $a$ ^[n] \\#b www.x.y"],
    ["math", "Mail $a$", "Mail", " me@x.y", "Mail $a$ me@x.y"],
    [
      "a table cell",
      "| URL |\n| --- |\n| c $a$ \\#c |",
      "c ",
      " https://x.y",
      // The other lines stay as the file has them (keptSource.ts).
      "| URL |\n| --- |\n| c $a$ \\#c https://x.y |",
    ],
  ] as const)("typed in %s, saved and reopened, survive an edit elsewhere", async (_name, block, at, keys, typed) => {
    await ws.writeOutside("Empty.md", `${block}\n\nEdit here\n`);
    await openPage("Empty.md");
    /** Types `keys` at the end of the first paragraph whose text has `text`, and closes the page. */
    const typeAtEnd = async (text: string, keys: string) => {
      // The caret is put there directly: a click in a table cell makes Crepe
      // select the cell a frame later, which races the typing.
      const view = manager.session!.view!;
      let end = -1;
      view.state.doc.descendants((node, pos) => {
        if (end < 0 && node.type.name === "paragraph" && node.textContent.includes(text)) end = pos + node.nodeSize - 1;
        return end < 0;
      });
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
      await userEvent.keyboard(keys);
      expect(await manager.closeCurrent()).toBe(true);
    };
    await typeAtEnd(at, keys);
    expect(await ws.read("Empty.md")).toBe(`${typed}\n\nEdit here\n`);
    await openPage("Empty.md");
    expect(manager.session!.view!.dom.querySelector("a")?.textContent).toBe(keys.trim().replace("see ", ""));
    await typeAtEnd("Edit here", "!");
    expect(await ws.read("Empty.md")).toBe(`${typed}\n\nEdit here!\n`);
  });

  test("whose text was changed link to what it says now", async () => {
    const md = await edited("See https://example.com now\n", "end", "x", true);
    expect(md).toBe("See https://example.comx now\n");
  });

  test("stay bare through copy and paste inside the editor", async () => {
    await ws.writeOutside("Empty.md", "See https://example.com now\n");
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const first = view.state.doc.child(0);
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, first.nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    expect(md.split("https://example.com")).toHaveLength(3);
    expect(md).not.toContain("<https://");
  });
});
