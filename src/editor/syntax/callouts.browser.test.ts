// Callout headers in the real editor (WebKit): typed markers are saved as
// typed, editing a callout keeps its marker, and the marker survives copy
// and paste. The round-trip fixtures cover what is read from files.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { Selection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";

const NESTED = "> [!card|blue]+ One\n> Body one.\n>\n> > [!toggle]- Two\n> > Body two.\n> >\n> > > [!block|amber]\n> > > Body three.\n";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Empty.md": "", "Nested.md": NESTED });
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
async function typed(...keys: string[]): Promise<string> {
  await openPage("Empty.md");
  await userEvent.click(editor().querySelector("p") ?? editor());
  for (const [i, k] of keys.entries()) {
    // Crepe settles a new quote or list a frame later.
    if (i > 0) await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard(k);
  }
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read("Empty.md");
}

/** The place right after the first `text` in the page. */
function after(text: string): number {
  let at = -1;
  manager.session!.view!.state.doc.descendants((node, pos) => {
    const i = node.isText && at < 0 ? node.text!.indexOf(text) : -1;
    if (i >= 0) at = pos + i + text.length;
  });
  expect(at).toBeGreaterThan(0);
  return at;
}

/** Puts the caret right after the first `text` in the page. */
function caretAfter(text: string) {
  const view = manager.session!.view!;
  view.focus();
  view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(after(text)))));
}

// userEvent.keyboard reads `[` as the start of a key name; `[[` types it.
describe("a typed callout marker is saved as typed", () => {
  test("at the start of a quote", async () => {
    expect(await typed("> ", "[[!note] Title")).toBe("> [!note] Title\n");
  });

  test("with a color and a fold sign", async () => {
    expect(await typed("> ", "[[!card|blue]+ Title")).toBe("> [!card|blue]+ Title\n");
  });

  test("in a nested quote", async () => {
    expect(await typed("> ", "> ", "[[!toggle]- Inner")).toBe("> > [!toggle]- Inner\n");
  });

  test("it is one piece in the editor", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor().querySelector("p") ?? editor());
    await userEvent.keyboard("> ");
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("[[!note]");
    expect(editor().querySelector("blockquote .verbatim-callout")?.textContent).toBe("[!note]");
    expect(await manager.closeCurrent()).toBe(true);
  });

  test("not outside a quote, where it isn't a callout", async () => {
    expect(await typed("[[!note] Title")).toBe("\\[!note] Title\n");
  });

  test("not in a quote's second paragraph", async () => {
    expect(await typed("> ", "a{Enter}[[!note]")).toBe("> a\n>\n> \\[!note]\n");
  });

  test("not after text, even past the 500 characters an input rule looks back", async () => {
    // Typing `]` here, the last 500 characters start with `[!`.
    const long = `xx[!${"a".repeat(498)}`;
    await ws.writeOutside("Empty.md", `> ${long}\n`);
    await openPage("Empty.md");
    caretAfter("a".repeat(498));
    await userEvent.keyboard("]");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(`> xx\\[!${"a".repeat(498)}]\n`);
  });

  test("not in bold, which Obsidian doesn't read as a callout either", async () => {
    expect(await typed("> ", "{ControlOrMeta>}b{/ControlOrMeta}[[!note]")).toBe("> **\\[!note]**\n");
  });

  test("an escaped one stays escaped", async () => {
    expect(await typed("> ", "\\[[!note] Title")).toBe("> \\[!note] Title\n");
  });

  // Phase 4: Backspace at a title's start turns a callout into plain blocks
  // (callouts/keys.ts); before, it turned the marker back into escaped text.
  test("Backspace right after it leaves an empty line, and undo brings it back", async () => {
    expect(await typed("> ", "[[!note]", "{Backspace}Title")).toBe("Title\n");
    await ws.writeOutside("Empty.md", "");
    expect(await typed("> ", "[[!note]", "{Backspace}", "{ControlOrMeta>}z{/ControlOrMeta}", " Title")).toBe("> [!note] Title\n");
  });
});

describe("a page's callouts", () => {
  test("keep their markers when a callout is edited, at every level", async () => {
    await openPage("Nested.md");
    for (const end of ["One", "Two", "three."]) {
      caretAfter(end);
      await userEvent.keyboard("!");
    }
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Nested.md")).toBe(NESTED.replace("One", "One!").replace("Two", "Two!").replace("three.", "three.!"));
  });

  test("keep their markers through copy and paste inside the editor", async () => {
    await openPage("Nested.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.content.size));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    const md = manager.session!.currentMarkdown();
    for (const marker of ["> [!card|blue]+ One", "> > [!toggle]- Two", "> > > [!block|amber]\n"]) {
      expect(md.split(marker)).toHaveLength(3);
    }
  });

  test("Markdown pasted as text keeps them too", async () => {
    await openPage("Empty.md");
    const view = manager.session!.view!;
    view.focus();
    const data = new DataTransfer();
    data.setData("text/plain", "> [!note]- Pasted\n> > [!tip] Inner\n");
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(manager.session!.currentMarkdown()).toBe("> [!note]- Pasted\n> > [!tip] Inner\n");
  });
});

describe("a header with the body right below it", () => {
  const TIGHT = "> [!toggle]- Details\n> - Item 1\n> - Item 2\n\nEdit here\n";

  test("stays that way after an edit", async () => {
    await ws.writeOutside("Empty.md", TIGHT);
    await openPage("Empty.md");
    caretAfter("Details");
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(TIGHT.replace("Details", "Details!"));
  });

  test("and through copy and paste inside the editor", async () => {
    await ws.writeOutside("Empty.md", TIGHT);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.child(0).nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    expect(manager.session!.currentMarkdown().split("> [!toggle]- Details\n> - Item 1")).toHaveLength(3);
  });

  test("a new callout's body gets a blank line first", async () => {
    expect(await typed("> ", "[[!note]", "{Enter}", "- a")).toBe("> [!note]\n>\n> - a\n");
  });

  test.each([
    ["a divider", "> ***\n"],
    ["a table", "> | a |\n> | - |\n> | b |\n"],
    ["an HTML block", "> <div>x</div>\n"],
  ])("stays that way above %s after an edit elsewhere", async (_name, body) => {
    const page = `> [!note] Title\n${body}\nEdit here\n`;
    await ws.writeOutside("Empty.md", page);
    await openPage("Empty.md");
    caretAfter("Edit here");
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(page.replace("Edit here", "Edit here!"));
  });
});

// BB-10: a title's line break written with spaces keeps them (`spaces`),
// through copy and paste too. Where a line ending can't be written it is
// written as any line break there: a space in an ATX heading, a `<br>` in a
// table cell (gap 34); elsewhere a pasted copy keeps its spaces.
describe("a title's line break written with spaces", () => {
  const TITLE = "> [!tip] Title  \n> Body\n";

  /** Opens `page`, copies `le⏎Bo` (the title's line break) and pastes it right after `target`; gives back what the page writes. */
  async function pastedAfter(page: string, target: string): Promise<string> {
    await ws.writeOutside("Empty.md", page);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(after("Tit"), after("Bo")));
    expect(dom.innerHTML).toContain('data-spaces="  "');
    caretAfter(target);
    view.pasteHTML(dom.innerHTML);
    return manager.session!.currentMarkdown();
  }

  // A line break in a cell is a `<br>` (gap 34, batch5-rest), this one too.
  test("pasted into a table cell, it doesn't split the row", async () => {
    const written = await pastedAfter(`${TITLE}\n| a |\n| - |\n| x |\n`, "x");
    expect(written).toBe(`${TITLE}\n| a         |\n| --------- |\n| xle<br>Bo |\n`);
  });

  test("pasted into an ATX heading, it doesn't split the heading", async () => {
    const written = await pastedAfter(`### Head\n\n${TITLE}`, "Head");
    expect(written).toBe(`### Headle Bo\n\n${TITLE}`);
  });

  // A line break makes remark write a level 1 or 2 heading setext, which can take it.
  test("pasted into a level 1 heading, it stays a line break", async () => {
    const written = await pastedAfter(`# Head\n\n${TITLE}`, "Head");
    expect(written).toBe(`Headle  \nBo\n==\n\n${TITLE}`);
  });

  test("pasted into a paragraph, it keeps its spaces", async () => {
    const written = await pastedAfter(`${TITLE}\nEdit\n`, "Edit");
    expect(written).toBe(`${TITLE}\nEditle  \nBo\n`);
  });

  test("a pasted break whose spaces aren't two spaces or more is written as any other", async () => {
    await ws.writeOutside("Empty.md", "Edit\n");
    await openPage("Empty.md");
    caretAfter("Edit");
    const view = manager.session!.view!;
    view.pasteHTML('<p>a<br data-spaces="x">b<br data-spaces=" ">c</p>');
    expect(manager.session!.currentMarkdown()).toBe("Edita\\\nb\\\nc\n");
  });
});

describe("a header over a setext underline", () => {
  const SETEXT = "> [!note] Title\n> ---\n> Body.\n\n> [!tip]\n> -\n> - b\n\nEdit here\n";

  test("stays a callout header with its underline after an edit, in it or elsewhere", async () => {
    await ws.writeOutside("Empty.md", SETEXT);
    await openPage("Empty.md");
    for (const end of ["Title", "Edit here"]) {
      caretAfter(end);
      await userEvent.keyboard("!");
    }
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Empty.md")).toBe(SETEXT.replace("Title", "Title!").replace("Edit here", "Edit here!"));
  });

  test("text in it that would read as a highlight is escaped, as in any heading", async () => {
    await ws.writeOutside("Empty.md", SETEXT);
    await openPage("Empty.md");
    caretAfter("Title");
    // Text, as left by undoing the input rule (which a heading's id update prevents here).
    const view = manager.session!.view!;
    view.dispatch(view.state.tr.insertText(" ==x=="));
    expect(editor().querySelector("mark.highlight")).toBeNull();
    expect(manager.session!.currentMarkdown()).toBe(SETEXT.replace("Title", "Title \\==x=="));
  });

  test("and through copy and paste inside the editor", async () => {
    await ws.writeOutside("Empty.md", SETEXT);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.child(0).nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    expect(manager.session!.currentMarkdown().split("> [!note] Title\n> ---\n> Body.")).toHaveLength(3);
  });

  test("at another level the underline follows it; below level 2 the heading is written as usual", async () => {
    await ws.writeOutside("Empty.md", SETEXT);
    await openPage("Empty.md");
    const view = manager.session!.view!;
    const level = (n: number) => view.dispatch(view.state.tr.setNodeAttribute(1, "level", n));
    level(1);
    expect(manager.session!.currentMarkdown()).toBe(SETEXT.replace("> ---", "> ==="));
    level(3);
    expect(manager.session!.currentMarkdown()).toBe(SETEXT.replace("> [!note] Title\n> ---", "> ### [!note] Title"));
  });
});
