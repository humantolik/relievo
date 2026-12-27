// The `[[` page picker in the real editor (WebKit), on real files: typing `[[`
// lists the workspace's pages, what follows narrows them, arrows and Enter or
// a click pick one, Escape leaves the text as typed. A pick writes the link the
// app writes for any page it links to (relative, `./` or `../`, encoded as
// FORMAT "Links" says), with the page's display title as its text; the
// independent link oracle (test/linkOracle.ts) and the app's own resolver must
// both find the page from the saved bytes.
//
// In `userEvent.keyboard`, `[[` types one `[`: "[[[[" types `[[`.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { resolveMarkdownLink, workspaceIndex } from "../lib/linkResolver";
import { INTENT_WINDOW_MS } from "./userIntent";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Home.md": "Start here.\n",
    "Projects.md": "Projects.\n",
    "Projects/Client A.md": "Client.\n",
    "Projects/Client A/Brief.md": "The brief.\n",
    "Q1 - Plan.md": '---\ntitle: "Q1: Plan"\n---\nPlan.\n',
    "What?.md": "A question.\n",
    "File #1.md": "First.\n",
    "Звіт.md": "Звіт.\n",
    "Café.md": "Coffee.\n",
    "Inline.md": "Some `code` here.\n",
    "Bold.md": "Some **bold**\n",
    "Notes [old].md": "Old notes.\n",
    "Starred plan.md": '---\ntitle: "*Starred* plan"\n---\nStarred.\n',
    "Empty.md": "",
    // Never offered: inside _assets, hidden, in .trash/.
    "Projects/_assets/Note in assets.md": "In assets.\n",
    ".hidden page.md": "Hidden.\n",
    ".trash/2026-10-25 14.30.00 deleted/Gone page.md": "Gone.\n",
  });
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  // As App does with every listing.
  manager.setListing(await listTree());
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const view = () => manager.session!.view!;
const listbox = () => container.querySelector<HTMLElement>('.page-picker[role="listbox"]:not([hidden])');
const options = () => Array.from(listbox()?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
const titles = () => options().map((o) => o.querySelector(".page-picker-title")?.textContent);
const option = (title: string) => options().find((o) => o.querySelector(".page-picker-title")?.textContent === title);

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** Opens `path` with the caret at the end of its first paragraph. */
async function openAtEnd(path: string) {
  await openPage(path);
  const first = view().state.doc.firstChild!;
  view().focus();
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, first.nodeSize - 1)));
}

/** What closing the open page saves into `path`. */
async function saved(path: string): Promise<string> {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
}

/** The oracle's verdict on the links `source` holds, as saved. */
async function oracle(source: string) {
  return (await commands.linkReferences(ws.root))
    .filter((r) => r.source === source)
    .map(({ written, verdict, target, reach }) => ({ written, verdict, target, reach }));
}

/** Where the app's own resolver says `href` on `source` points. */
async function resolved(source: string, href: string) {
  return resolveMarkdownLink(workspaceIndex(await listTree()), source, href);
}

const ALL = ["*Starred* plan", "Bold", "Brief", "Café", "Client A", "Empty", "File #1", "Home", "Inline", "Notes [old]", "Projects", "Q1: Plan", "What?", "Звіт"];

test("picked after a comment the file never closed, the link's page is in the file too (an outside reviewer, 2026-12-24)", async () => {
  await ws.writeOutside("Draft.md", "<!-- draft");
  await openAtEnd("Draft.md");
  await userEvent.keyboard(" see [[[[Proj");
  await expect.poll(() => titles()[0]).toBe("Projects");
  await userEvent.keyboard("{Enter} -->");
  expect(await saved("Draft.md")).toBe("<!-- draft see [Projects](./Projects.md) -->");
});

describe("typing [[", () => {
  test("lists the workspace's pages by title, none hidden, in .trash/ or in _assets", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[");
    await expect.poll(titles).toEqual(ALL);
    // Each with the folder it is in.
    expect(option("Brief")!.querySelector(".page-picker-folder")!.textContent).toBe("Projects/Client A");
  });

  test("the list is a listbox the editor points to, with the first page active", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[");
    await expect.poll(listbox).toBeTruthy();
    expect(editor().getAttribute("aria-controls")).toBe(listbox()!.id);
    expect(editor().getAttribute("aria-autocomplete")).toBe("list");
    expect(editor().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    expect(options()[1].getAttribute("aria-selected")).toBe("false");
    // The editor keeps the focus, and the list shows below the line.
    expect(document.activeElement).toBe(editor());
    const caret = view().coordsAtPos(view().state.selection.head);
    expect(listbox()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(caret.bottom);
    await userEvent.keyboard("{Escape}");
    await expect.poll(listbox).toBeNull();
    expect(editor().hasAttribute("aria-controls")).toBe(false);
    expect(editor().hasAttribute("aria-activedescendant")).toBe(false);
  });

  test("narrows as the person types: by title or path, letter case and accents ignored, Cyrillic too", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[CAFE");
    await expect.poll(titles).toEqual(["Café"]);
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}звіт");
    await expect.poll(titles).toEqual(["Звіт"]);
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}client brief");
    await expect.poll(titles).toEqual(["Brief"]);
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}{Backspace}");
    await expect.poll(titles).toEqual(["Client A", "Brief"]);
  });

  test("with nothing matching, it says so, and Enter makes a new line", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[zzz");
    await expect.poll(() => listbox()?.textContent).toBe("No matching pages");
    expect(editor().hasAttribute("aria-activedescendant")).toBe(false);
    await userEvent.keyboard("{Enter}next");
    await expect.poll(listbox).toBeNull();
    expect(view().state.doc.childCount).toBeGreaterThanOrEqual(2);
    expect(view().state.doc.child(1).textContent).toBe("next");
  });

  test("not right after a !, which starts an embed, nor inside inline code", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" ![[[[");
    // A frame for anything that would open.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
    await manager.closeCurrent();

    await openPage("Inline.md");
    let inCode = -1;
    view().state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "code") inCode = pos + 2;
    });
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, inCode)));
    await userEvent.keyboard("[[[[");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
  });

  // Crepe draws code blocks with CodeMirror, so typing there never reaches
  // ProseMirror's text input: the guard in opensAt is only defensive today.
  // This hands the editor's text input a `[` inside a code block directly,
  // as another node view or a future Crepe could (night run nits, 2026-12-01).
  test("not inside a code block", async () => {
    await ws.writeOutside("Code.md", "```\n[\n```\n");
    await openPage("Code.md");
    let at = -1;
    view().state.doc.descendants((node, pos) => {
      if (node.type.spec.code && node.isTextblock) at = pos + 2;
      return at < 0;
    });
    expect(view().state.doc.resolve(at).parent.textContent).toBe("[");
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, at)));
    const v = view();
    const handled = v.someProp("handleTextInput", (f) => f(v, at, at, "[", () => v.state.tr.insertText("[", at, at)));
    expect(handled ?? false).toBe(false);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
  });

  // `^[` starts an inline footnote in Obsidian: a pick there would write
  // `^[Home](./Home.md)`, a footnote to Obsidian and a link to the app.
  test("not right after a ^, which starts an inline footnote", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" 2^[[[[home");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
    expect(view().state.doc.textContent).toBe("Start here. 2^[[home");
    // With anything between them it opens, and the link is no footnote.
    await userEvent.keyboard(" [[[[home");
    await expect.poll(() => titles()[0]).toBe("Home");
    await userEvent.keyboard("{Enter}");
    const file = await saved("Home.md");
    expect(file).not.toContain("^[Home](");
    expect(file).toBe("Start here. 2^\\[\\[home [Home](./Home.md)\n");
    expect(await oracle("Home.md")).toEqual([{ written: "./Home.md", verdict: "ok", target: "Home.md", reach: "relative" }]);
  });

  test("typing a whole wikilink still makes a wikilink", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[Brief]]");
    await expect.poll(listbox).toBeNull();
    expect(await saved("Home.md")).toBe("Start here. [[Brief]]\n");
  });

  test("another element taking the focus closes it, and the text stays", async () => {
    const field = document.createElement("input");
    container.appendChild(field);
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[br");
    await expect.poll(listbox).toBeTruthy();
    field.focus();
    await expect.poll(listbox).toBeNull();
    expect(view().state.doc.textContent).toBe("Start here. [[br");
  });

  test("moving the caret out of what was typed closes it, and coming back doesn't reopen it", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[br");
    await expect.poll(titles).toContain("Brief");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    await expect.poll(listbox).toBeNull();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
  });

  test("text that was already after the [[ is no part of the query: moving onto it closes the list", async () => {
    await openPage("Home.md");
    view().focus();
    // After "Start", before " here.".
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 6)));
    await userEvent.keyboard("[[[[ho");
    await expect.poll(() => titles()[0]).toBe("Home");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(listbox).toBeNull();
    await userEvent.keyboard("{ArrowLeft}{Enter}");
    // Enter made a new line: no pick took " " or what follows.
    expect(view().state.doc.child(0).textContent).toBe("Start[[ho");
    expect(view().state.doc.child(1).textContent).toBe(" here.");
  });

  test("with the caret moved back into the query, the list still narrows by all of it", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[proj");
    await expect.poll(() => titles()[0]).toBe("Projects");
    const narrowed = titles();
    // To the query's start: the list stays as it was.
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(titles()).toEqual(narrowed);
    // Typed there, it goes into the query.
    await userEvent.keyboard("x");
    await expect.poll(titles).toEqual([]);
    await expect.poll(() => listbox()?.textContent).toBe("No matching pages");
    await userEvent.keyboard("{Backspace}");
    await expect.poll(titles).toEqual(narrowed);
  });
});

describe("picking a page", () => {
  test("Enter picks the first: a standard link relative to the page, with the [[ and the query gone", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[bri");
    await expect.poll(titles).toEqual(["Brief"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(listbox).toBeNull();
    expect(await saved("Home.md")).toBe("Start here. [Brief](./Projects/Client%20A/Brief.md)\n");
    expect(await oracle("Home.md")).toEqual([
      { written: "./Projects/Client%20A/Brief.md", verdict: "ok", target: "Projects/Client A/Brief.md", reach: "relative" },
    ]);
    expect(await resolved("Home.md", "./Projects/Client%20A/Brief.md")).toMatchObject({ status: "found", path: "Projects/Client A/Brief.md" });
  });

  test("with the caret moved back into the query, a pick still takes the [[ and all of the query", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[brief");
    await expect.poll(titles).toEqual(["Brief"]);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(titles()).toEqual(["Brief"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(listbox).toBeNull();
    // The caret is after the link, and what is typed next is outside it.
    await userEvent.keyboard(" after");
    expect(await saved("Home.md")).toBe("Start here. [Brief](./Projects/Client%20A/Brief.md) after\n");
  });

  test("arrows move through the list, around its ends, and Enter picks the one they are on", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[");
    await expect.poll(titles).toEqual(ALL);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    expect(editor().getAttribute("aria-activedescendant")).toBe(options()[1].id);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    // From the first, Up goes to the last.
    expect(editor().getAttribute("aria-activedescendant")).toBe(options().at(-1)!.id);
    // From the last, around to the first, and on to Café.
    await userEvent.keyboard(`${"{ArrowDown}".repeat(ALL.indexOf("Café") + 1)}{Enter}`);
    expect(await saved("Home.md")).toBe("Start here. [Café](./Café.md)\n");
  });

  test("a click picks, the editor keeps the focus, and what is typed next is outside the link", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[q1");
    await expect.poll(() => option("Q1: Plan")).toBeTruthy();
    await userEvent.click(option("Q1: Plan")!);
    await expect.poll(listbox).toBeNull();
    expect(document.activeElement).toBe(editor());
    await userEvent.keyboard(" after");
    // The display title is the link's text; the path is the file's.
    expect(await saved("Home.md")).toBe("Start here. [Q1: Plan](./Q1%20-%20Plan.md) after\n");
    expect(await oracle("Home.md")).toEqual([
      { written: "./Q1%20-%20Plan.md", verdict: "ok", target: "Q1 - Plan.md", reach: "relative" },
    ]);
  });

  test("after Enter, what is typed next is outside the link too", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[proj");
    await expect.poll(() => titles()[0]).toBe("Projects");
    await userEvent.keyboard("{Enter} and more");
    expect(await saved("Home.md")).toBe("Start here. [Projects](./Projects.md) and more\n");
  });

  test("the link keeps the formatting the [[ was typed with, and what follows keeps it without the link", async () => {
    await openAtEnd("Bold.md");
    await userEvent.keyboard(" [[[[home{Enter} too");
    expect(await saved("Bold.md")).toBe("Some **bold [Home](./Home.md) too**\n");
  });

  test("from a subpage the link goes up with ../", async () => {
    await openAtEnd("Projects/Client A/Brief.md");
    await userEvent.keyboard(" [[[[home{Enter}");
    expect(await saved("Projects/Client A/Brief.md")).toBe("The brief. [Home](../../Home.md)\n");
    expect(await oracle("Projects/Client A/Brief.md")).toEqual([
      { written: "../../Home.md", verdict: "ok", target: "Home.md", reach: "relative" },
    ]);
  });

  test("a page whose name isn't portable: ? stays bare, # is %23, as FORMAT says", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[what{Enter} and [[[[file{Enter}");
    expect(await saved("Home.md")).toBe("Start here. [What?](./What?.md) and [File #1](./File%20%231.md)\n");
    // The oracle reads `#` as Obsidian does: it can't open `%23` (FORMAT
    // "Names that aren't portable"), so only the app's resolver finds that one.
    expect(await oracle("Home.md")).toEqual([
      { written: "./What?.md", verdict: "ok", target: "What?.md", reach: "relative" },
      { written: "./File%20%231.md", verdict: "missing", target: null, reach: null },
    ]);
    expect(await resolved("Home.md", "./What?.md")).toMatchObject({ status: "found", path: "What?.md" });
    expect(await resolved("Home.md", "./File%20%231.md")).toMatchObject({ status: "found", path: "File #1.md" });
  });

  test("brackets in a name and Markdown in a title are written so they read back as they are", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[old{Enter} and [[[[starred{Enter}");
    expect(await saved("Home.md")).toBe("Start here. [Notes \\[old\\]](./Notes%20%5Bold%5D.md) and [\\*Starred\\* plan](./Starred%20plan.md)\n");
    expect(await oracle("Home.md")).toEqual([
      { written: "./Notes%20%5Bold%5D.md", verdict: "ok", target: "Notes [old].md", reach: "relative" },
      { written: "./Starred%20plan.md", verdict: "ok", target: "Starred plan.md", reach: "relative" },
    ]);
  });

  // Two links to the same page with nothing between them are one link in the
  // editor (equal marks join), so its text would change: `[BriefBrief](…)`
  // (review of page-picker, 2026-12-01). A space keeps them apart.
  describe("right next to a link to the same page", () => {
    const BRIEF = "[Brief](./Projects/Client%20A/Brief.md)";

    test("after it: a space between, and the link before keeps its text", async () => {
      await ws.writeOutside("Linked.md", `See ${BRIEF}\n`);
      await openAtEnd("Linked.md");
      await userEvent.keyboard("[[[[bri");
      await expect.poll(titles).toEqual(["Brief"]);
      await userEvent.keyboard("{Enter} next");
      expect(await saved("Linked.md")).toBe(`See ${BRIEF} ${BRIEF} next\n`);
    });

    test("before it: a space between", async () => {
      await ws.writeOutside("Linked.md", `See ${BRIEF} end\n`);
      await openPage("Linked.md");
      view().focus();
      view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 1 + "See ".length)));
      await userEvent.keyboard("[[[[bri");
      await expect.poll(titles).toEqual(["Brief"]);
      await userEvent.keyboard("{Enter}");
      expect(await saved("Linked.md")).toBe(`See ${BRIEF} ${BRIEF} end\n`);
    });

    test("a link to another page goes right after it, as typed", async () => {
      await ws.writeOutside("Linked.md", `See ${BRIEF}\n`);
      await openAtEnd("Linked.md");
      await userEvent.keyboard("[[[[home{Enter}");
      expect(await saved("Linked.md")).toBe(`See ${BRIEF}[Home](./Home.md)\n`);
    });
  });

  test("on an empty line, the link is alone in its paragraph", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor());
    await userEvent.keyboard("[[[[home{Enter}");
    expect(await saved("Empty.md")).toBe("[Home](./Home.md)\n");
  });

  // A lone link at the end of a page gets an empty line after it
  // (lineAfterLastCard), added by a transaction of its own.
  test("on the page's last, empty line, what is typed next is outside the link too", async () => {
    await openPage("Empty.md");
    await userEvent.click(editor());
    await userEvent.keyboard("[[[[home{Enter} more");
    expect(await saved("Empty.md")).toBe("[Home](./Home.md) more\n");
  });

  test("Cyrillic and accents are written bare in the path", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[звіт{Enter}");
    expect(await saved("Home.md")).toBe("Start here. [Звіт](./Звіт.md)\n");
    expect(await oracle("Home.md")).toEqual([{ written: "./Звіт.md", verdict: "ok", target: "Звіт.md", reach: "relative" }]);
  });

  test("a pick long after the last key still counts as an edit, by Enter and by click", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[bri");
    await expect.poll(titles).toEqual(["Brief"]);
    await new Promise((resolve) => setTimeout(resolve, INTENT_WINDOW_MS + 200));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => ws.read("Home.md"), { timeout: 4000 }).toBe("Start here. [Brief](./Projects/Client%20A/Brief.md)\n");
    await userEvent.keyboard(" [[[[proj");
    await expect.poll(() => option("Projects")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, INTENT_WINDOW_MS + 200));
    await userEvent.click(option("Projects")!);
    await expect
      .poll(() => ws.read("Home.md"), { timeout: 4000 })
      .toBe("Start here. [Brief](./Projects/Client%20A/Brief.md) [Projects](./Projects.md)\n");
  });

  test("Escape closes it and leaves the typed text as it is; typing on doesn't reopen it", async () => {
    await openAtEnd("Home.md");
    await userEvent.keyboard(" [[[[bri");
    await expect.poll(listbox).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await expect.poll(listbox).toBeNull();
    await userEvent.keyboard("ef");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(listbox()).toBeNull();
    expect(view().state.doc.textContent).toBe("Start here. [[brief");
    // Escaped, as the editor writes typed brackets that are no wikilink.
    expect(await saved("Home.md")).toBe("Start here. \\[\\[brief\n");
  });
});
