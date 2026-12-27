// Copying from one page and pasting into another (gap 23): links, images, cards
// and wikilinks are read from the page they came from and written for the page
// they land on. The clipboard's two forms go through the real copy, cut and
// paste handlers of real Crepe, with real files in a temp folder; only the
// clipboard itself is a DataTransfer, so a test run leaves the person's alone.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { AllSelection, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";
import { workspaceKey } from "./pastedLinks";

const FILES = {
  "Root.md": "Root page.\n",
  "Target.md": "Target.\n",
  "Projects.md": "Projects.\n",
  "Projects/Target.md": "Second target.\n",
  "Projects/Brief.md": "Brief.\n",
  "Projects/Client A.md": "Client A.\n",
  "Projects/Client A/Notes.md": "Notes.\n",
  "Projects/Client A/_assets/photo.png": "not really a png",
  "Archive/Old.md": "Old.\n",
  "Нотатки.md": "Нотатки.\n",
  "Deep/Er/Page.md": "Deep.\n",
};

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace(FILES);
  container = document.createElement("div");
  container.style.width = "900px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  manager.setWorkspace(ws.root);
  manager.setListing(await listTree());
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const view = () => manager.session!.view!;

async function open(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

function event(type: "copy" | "cut" | "paste", clipboardData: DataTransfer) {
  view().dom.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
}

/** Copies the whole page at `path` through the real copy handler. */
async function copyAll(path: string, text?: string): Promise<DataTransfer> {
  if (text !== undefined) await ws.writeOutside(path, text);
  await open(path);
  view().focus();
  view().dispatch(view().state.tr.setSelection(new AllSelection(view().state.doc)));
  const clipboard = new DataTransfer();
  event("copy", clipboard);
  return clipboard;
}

/** Pastes on a new page's empty text, and gives back what it would save. */
async function pasteInto(path: string, clipboard: DataTransfer): Promise<string> {
  await ws.writeOutside(path, "");
  manager.setListing(await listTree());
  await open(path);
  view().focus();
  event("paste", clipboard);
  return manager.session!.currentMarkdown();
}

/** Copies `text` from the page at `from`, and pastes it into a new page at `to`. */
async function moved(text: string, from: string, to: string): Promise<string> {
  const clipboard = await copyAll(from, text);
  return pasteInto(to, clipboard);
}

describe("from one page into another of the workspace", () => {
  test.each<[string, string, string, string, string]>([
    ["a link to a sibling, into a folder", "[x](Target.md)\n", "Root.md", "Projects/New.md", "[x](../Target.md)\n"],
    ["a link into a folder, out to the root", "[x](Client%20A/Notes.md) y\n", "Projects/Brief.md", "New.md", "[x](./Projects/Client%20A/Notes.md) y\n"],
    ["one level over", "[x](../Target.md) y\n", "Projects/Brief.md", "Archive/New.md", "[x](../Target.md) y\n"],
    ["keeps its #fragment", "[x](Target.md#My%20Goals) y\n", "Root.md", "Projects/New.md", "[x](../Target.md#My%20Goals) y\n"],
    ["keeps its ?query and title", '[x](Target.md?a=1 "T") y\n', "Root.md", "Projects/New.md", '[x](../Target.md?a=1 "T") y\n'],
    ["keeps Cyrillic as it is", "[x](Нотатки.md) y\n", "Root.md", "Projects/New.md", "[x](../Нотатки.md) y\n"],
    ["a card", "[The card](Client%20A/Notes.md)\n", "Projects/Brief.md", "Archive/New.md", "[The card](../Projects/Client%20A/Notes.md)\n"],
    ["a card in a quote", "> [The card](Target.md)\n", "Root.md", "Projects/New.md", "> [The card](../Target.md)\n"],
    ["an inline image", "An ![pic](Client%20A/_assets/photo.png) here\n", "Projects/Brief.md", "New.md", "An ![pic](./Projects/Client%20A/_assets/photo.png) here\n"],
    ["an image block", "![pic](Client%20A/_assets/photo.png)\n", "Projects/Brief.md", "New.md", "![pic](./Projects/Client%20A/_assets/photo.png)\n"],
    ["an image with a width", "![pic|300](Client%20A/_assets/photo.png)\n", "Projects/Brief.md", "New.md", "![pic|300](./Projects/Client%20A/_assets/photo.png)\n"],
    ["a link to something missing keeps pointing there", "[x](Gone.md) y\n", "Projects/Brief.md", "New.md", "[x](./Projects/Gone.md) y\n"],
    ["a link in a list and a heading", "- [a](Target.md)\n\n## [b](Target.md)\n", "Root.md", "Projects/New.md", "- [a](../Target.md)\n\n## [b](../Target.md)\n"],
    ["a link in a table (the left align is how a table reads back from the DOM)", "| [c](Target.md) |\n| -------------- |\n| d              |\n\nAfter.\n", "Root.md", "Projects/New.md", "| [c](../Target.md) |\n| :---------------- |\n| d                 |\n\nAfter.\n"],
    ["a heading on the page it came from", "[x](#Goals) y\n", "Root.md", "Projects/New.md", "[x](../Root.md#Goals) y\n"],
    // FORMAT "Links": `#Goals` -> `./Source.md#Goals`.
    ["a heading on a page next to it", "[x](#Goals) y\n", "Projects/Brief.md", "Projects/New.md", "[x](./Brief.md#Goals) y\n"],
    // One that still resolves keeps its form, however it was written; FORMAT "Links".
    ["a link that still resolves stays bare", "[x](Client%20A/Notes.md) y\n", "Projects/Brief.md", "Projects/New.md", "[x](Client%20A/Notes.md) y\n"],
    ["a link that said ./ and still resolves", "[x](./Client%20A/Notes.md) y\n", "Projects/Brief.md", "Projects/New.md", "[x](./Client%20A/Notes.md) y\n"],
    ["a page's link to itself", "[x](Root.md) y\n", "Root.md", "Projects/New.md", "[x](../Root.md) y\n"],
    ["inline HTML", 'An <img src="Target.md"> tag\n', "Root.md", "Projects/New.md", 'An <img src="../Target.md"> tag\n'],
    ["an inline footnote", "A note^[see [x](Target.md)] here\n", "Root.md", "Projects/New.md", "A note^[see [x](../Target.md)] here\n"],
    ["a link with empty text", "A [](Target.md) and [](./Target.md \"t\") here\n", "Root.md", "Projects/New.md", "A [](../Target.md) and [](../Target.md \"t\") here\n"],
    ["a link kept as a definition no link uses", "[used](Target.md)\n\n[a]: <Target.md>\n", "Root.md", "Projects/New.md", "[used](../Target.md)\n\n[a]: <../Target.md>\n"],
    ["an HTML link to a heading on the page it came from", 'A <a href="#Goals">tag</a> here\n', "Root.md", "Projects/New.md", 'A <a href="../Root.md#Goals">tag</a> here\n'],
    ["a block of HTML with one", '<div><a href="#Goals">tag</a></div>\n\nAfter.\n', "Root.md", "Projects/New.md", '<div><a href="../Root.md#Goals">tag</a></div>\n\nAfter.\n'],
    ["a definition of one", "[used](Target.md)\n\n[a]: #Goals\n", "Root.md", "Projects/New.md", "[used](../Target.md)\n\n[a]: ../Root.md#Goals\n"],
    ["a link to one in an inline footnote", "A note^[see [g](#Goals)] here\n", "Root.md", "Projects/New.md", "A note^[see [g](../Root.md#Goals)] here\n"],
    ["a wikilink to one in an inline footnote", "A note^[see [[#Goals]]] here\n", "Root.md", "Projects/New.md", "A note^[see [[Root#Goals]]] here\n"],
  ])("%s", async (_, text, from, to, expected) => {
    expect(await moved(text, from, to)).toBe(expected);
  });

  test("a link that climbs out of the workspace still does, from the new depth", async () => {
    expect(await moved("[x](../Out.md) y\n", "Root.md", "Projects/New.md")).toBe("[x](../../Out.md) y\n");
  });

  test.each<[string, string]>([
    ["a website", "[x](https://example.com/Target.md) y\n"],
    ["a bare URL", "See https://example.com/a now\n"],
    ["a mail address", "[x](mailto:me@example.com) y\n"],
    ["a script link", "[x](javascript:void) y\n"],
    ["another scheme", "[x](obsidian://open?file=a) y\n"],
    ["a data image", "An ![x](data:image/png;base64,AAAA) y\n"],
    ["an absolute path", "[x](/tmp/Target.md) y\n"],
    ["a Windows path", "[x](C:/Target.md) y\n"],
    ["code", "`[x](Target.md)` and\n\n```\n[x](Target.md)\n```\n"],
    ["inline math", "So $[x](Target.md)$ here\n"],
  ])("%s stays as it is", async (_, text) => {
    const saved = await moved(text, "Root.md", "Projects/New.md");
    expect(saved).toBe(text);
  });

  test("text that only looks like a link stays text", async () => {
    const saved = await moved("\\[x](Target.md) y\n", "Root.md", "Projects/New.md");
    expect(saved).toContain("(Target.md) y");
    expect(saved).not.toContain("../");
  });

  test("a link whose name reads like a scheme keeps its destination", async () => {
    await ws.writeOutside("Q1:Q2.md", "Plan.\n");
    manager.setListing(await listTree());
    expect(await moved("[x](Q1:Q2.md) y\n", "Root.md", "Projects/New.md")).toBe("[x](../Q1:Q2.md) y\n");
    expect(await moved("[x](./Q1:Q2.md) y\n", "Root.md", "New.md")).toBe("[x](./Q1:Q2.md) y\n");
  });

  test("a wikilink that still finds its page stays as it is", async () => {
    expect(await moved("A [[Brief]] and [[Client A/Notes|n]] here\n", "Root.md", "Archive/New.md")).toBe("A [[Brief]] and [[Client A/Notes|n]] here\n");
  });

  test("a wikilink a nearer page would capture gets the path that settles it; alias and heading stay", async () => {
    expect(await moved("A [[Target#Goals|t]] here\n", "Root.md", "Projects/New.md")).toBe("A [[../Target#Goals|t]] here\n");
  });

  test("a relative wikilink stays relative", async () => {
    expect(await moved("A [[./Target]] here\n", "Root.md", "Projects/New.md")).toBe("A [[../Target]] here\n");
  });

  test("an embed is read the same way", async () => {
    expect(await moved("A ![[./Target]] here\n", "Root.md", "Projects/New.md")).toBe("A ![[../Target]] here\n");
  });

  test("a wikilink to a heading on the page it came from names the page", async () => {
    expect(await moved("A [[#Goals|g]] here\n", "Root.md", "Projects/New.md")).toBe("A [[Root#Goals|g]] here\n");
  });

  test("a wikilink to a heading says the page's path where its name finds another page", async () => {
    expect(await moved("A [[#Goals|g]] here\n", "Target.md", "Projects/New.md")).toBe("A [[../Target#Goals|g]] here\n");
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("a wikilink to a heading on a page whose name it can't hold stays, and a note says so", async () => {
    await ws.writeOutside("R#D.md", "");
    manager.setListing(await listTree());
    expect(await moved("A [[#Goals]] and [x](#Goals) here\n", "R#D.md", "Projects/New.md")).toBe("A [[#Goals]] and [x](../R%23D.md#Goals) here\n");
    expect(manager.getSnapshot().note).toBe("1 link in what you pasted couldn't be updated and may not work here: a wikilink can't hold that page's path.");
  });

  test("the pasted links work: they open what they opened", async () => {
    await moved("[x](Client%20A/Notes.md) y\n", "Projects/Brief.md", "Deep/Er/New.md");
    await userEvent.click(container.querySelector(".ProseMirror a")!);
    await expect.poll(() => manager.getSnapshot().path).toBe("Projects/Client A/Notes.md");
  });

  test("nothing moves but the text: images stay where they are", async () => {
    const before = await ws.list("Projects/Client A/_assets");
    await moved("An ![pic](Client%20A/_assets/photo.png) here\n", "Projects/Brief.md", "New.md");
    expect(await ws.list("Projects/Client A/_assets")).toEqual(before);
    expect(ws.calls.filter((c) => /save_attachment|move_pages|create_page/.test(c.cmd))).toEqual([]);
  });

  test("cut works the same way", async () => {
    await ws.writeOutside("Root.md", "[x](Target.md) y\n");
    await open("Root.md");
    await userEvent.click(container.querySelector(".ProseMirror p")!);
    view().dispatch(view().state.tr.setSelection(new AllSelection(view().state.doc)));
    const clipboard = new DataTransfer();
    event("cut", clipboard);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Root.md")).toBe("");
    expect(await pasteInto("Projects/New.md", clipboard)).toBe("[x](../Target.md) y\n");
  });

  test("part of a paragraph too", async () => {
    await ws.writeOutside("Root.md", "Before [x](Target.md) after\n");
    await open("Root.md");
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 8, 9)));
    const clipboard = new DataTransfer();
    event("copy", clipboard);
    expect(await pasteInto("Projects/New.md", clipboard)).toBe("[x](../Target.md)\n");
  });

  test("copied from a read-only page too", async () => {
    await ws.writeOutside("Root.md", "[x](Target.md) y\n");
    manager.setReadOnly(true);
    await open("Root.md");
    view().dispatch(view().state.tr.setSelection(new AllSelection(view().state.doc)));
    const clipboard = new DataTransfer();
    event("copy", clipboard);
    manager.setReadOnly(false);
    expect(await pasteInto("Projects/New.md", clipboard)).toBe("[x](../Target.md) y\n");
  });
});

describe("what stays as it is", () => {
  test("within one page", async () => {
    const clipboard = await copyAll("Root.md", "[x](./Target.md) and [h](#Goals) and [[#Goals]] y\n");
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", clipboard);
    const saved = manager.session!.currentMarkdown();
    expect(saved.match(/\[x\]\(\.\/Target\.md\)/g)).toHaveLength(2);
    expect(saved.match(/\[h\]\(#Goals\)/g)).toHaveLength(2);
    expect(saved.match(/\[\[#Goals\]\]/g)).toHaveLength(2);
  });

  test("plain text right after a paste from another page", async () => {
    const copied = await copyAll("Root.md", "[x](Target.md) y\n");
    expect(await pasteInto("Projects/New.md", copied)).toBe("[x](../Target.md) y\n");
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", "[z](Target.md) w\n");
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", clipboard);
    expect(manager.session!.currentMarkdown()).toContain("[z](Target.md) w");
  });

  test("between pages of one folder: a relative link means the same", async () => {
    expect(await moved("[x](./Target.md) y\n", "Root.md", "New.md")).toBe("[x](./Target.md) y\n");
  });

  test("text from another app: HTML with no mark", async () => {
    await ws.writeOutside("Projects/New.md", "");
    manager.setListing(await listTree());
    await open("Projects/New.md");
    view().focus();
    const clipboard = new DataTransfer();
    clipboard.setData("text/html", '<p><a href="Target.md">x</a> y</p>');
    clipboard.setData("text/plain", "x y");
    event("paste", clipboard);
    expect(manager.session!.currentMarkdown()).toBe("[x](Target.md) y\n");
  });

  test.each<[string, string, string]>([
    ["a website's tracker URL", '<p><a href="https://example.com/real" data-href="https://tracker.example/x">real</a> y</p>', "[real](https://example.com/real) y\n"],
    ["from another ProseMirror editor", '<p data-pm-slice="1 1 []"><a href="https://example.com/real" data-href="https://tracker.example/x">real</a> y</p>', "[real](https://example.com/real) y\n"],
    ["in a list", '<ul><li><p><a href="Target.md" data-href="https://tracker.example/x">real</a> y</p></li></ul>', "- [real](Target.md) y\n"],
  ])("data-href from another app is only a website's attribute: %s", async (_, html, expected) => {
    await ws.writeOutside("Projects/New.md", "");
    manager.setListing(await listTree());
    await open("Projects/New.md");
    view().focus();
    const clipboard = new DataTransfer();
    clipboard.setData("text/html", html);
    clipboard.setData("text/plain", "real y");
    event("paste", clipboard);
    expect(manager.session!.currentMarkdown()).toBe(expected);
  });

  test("data-href on the app's own clipboard keeps a destination the DOM can't show", async () => {
    await ws.writeOutside("Q1:Q2.md", "Plan.\n");
    manager.setListing(await listTree());
    const clipboard = await copyAll("Root.md", "[x](Q1:Q2.md) y\n");
    expect(clipboard.getData("text/html")).toContain("data-href");
    // Copied in another workspace: it isn't rebased, and it still is the app's.
    manager.setWorkspace("/some/other/folder");
    expect(await pasteInto("Projects/New.md", clipboard)).toBe("[x](Q1:Q2.md) y\n");
  });

  test("plain Markdown text, also when copied from another page", async () => {
    await copyAll("Root.md", "[x](Target.md) y\n");
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", manager.session!.markdownToCopy().text);
    expect(await pasteInto("Projects/New.md", clipboard)).toBe("[x](Target.md) y\n");
  });

  test("text copied in another workspace", async () => {
    const copied = await copyAll("Root.md", "[x](Target.md) y\n");
    manager.setWorkspace("/some/other/folder");
    expect(await pasteInto("Projects/New.md", copied)).toBe("[x](Target.md) y\n");
  });
});

describe("the clipboard", () => {
  test("its HTML says where the copy came from; its text doesn't", async () => {
    const clipboard = await copyAll("Projects/Brief.md", "[x](Target.md) y\n");
    const html = clipboard.getData("text/html");
    expect(html).toContain('data-relievo-page="Projects/Brief.md"');
    expect(html).toContain(`data-relievo-workspace="${workspaceKey(ws.root)}"`);
    expect(html).not.toContain(ws.root);
    expect(clipboard.getData("text/plain")).toBe("x y");
  });

  test("a block's marker is in the HTML only for the app: other apps don't show it, nor does the plain text", async () => {
    const blocks = "> [!card|blue]+ Shopping\n> Milk\n>\n> > [!toggle]-\n> > Later\n\n> [!note]\n\n> [!note]x is text\n";
    const clipboard = await copyAll("Projects/Brief.md", blocks);
    const letter = document.createElement("div");
    letter.innerHTML = clipboard.getData("text/html");
    expect(letter.textContent).not.toContain("[!card");
    expect(letter.textContent).not.toContain("[!toggle");
    expect(letter.textContent!.match(/\[!note\]/g)).toHaveLength(1);
    expect(clipboard.getData("text/plain")).toBe("Shopping\nMilk\n\nLater\n\n[!note]x is text");
    expect(await pasteInto("Projects/New.md", clipboard)).toBe(blocks);
  });

  test("a workspace's key tells folders apart, and its Unicode form doesn't", () => {
    expect(workspaceKey("/a/b")).toBe(workspaceKey("/a/b"));
    expect(workspaceKey("/a/b")).not.toBe(workspaceKey("/a/c"));
    expect(workspaceKey("/a/é")).toBe(workspaceKey("/a/e\u0301"));
  });
});

describe("dragging a block on a page something was pasted into", () => {
  /** Drops the top-level block at `from` before the one at `to`, as the block
   * handle does (plugin-block's dragstart sets `view.dragging`), through
   * ProseMirror's real drop handler. A Playwright mouse starts no native drag. */
  function dragBlock(from: number, to: number, move = true) {
    const v = view();
    const node = NodeSelection.create(v.state.doc, from);
    v.dispatch(v.state.tr.setSelection(node));
    v.dragging = { slice: node.content(), move, node } as typeof v.dragging;
    const at = v.coordsAtPos(to + 1);
    // Alt held copies (ProseMirror's dragMoves, on macOS).
    v.dom.dispatchEvent(new DragEvent("drop", { dataTransfer: new DataTransfer(), clientX: at.left + 1, clientY: at.top + 2, altKey: !move, bubbles: true, cancelable: true }));
  }

  /** The start of each top-level block. */
  function blocks(): number[] {
    const starts: number[] = [];
    view().state.doc.forEach((_node, offset) => starts.push(offset));
    return starts;
  }

  const firstBlocks = (n: number) => manager.session!.currentMarkdown().split("\n\n").slice(0, n);

  const OWN = "[plan](Plan.md) one\n\n[goals](#Goals) two\n\nAn ![pic](photo.png) three\n\n[[./Target]] four\n";

  /** The page's own blocks, with something from another page pasted at their end. */
  async function pasteAfterOwnBlocks(): Promise<void> {
    const copied = await copyAll("Projects/Brief.md", "Copied [x](Target.md) y\n");
    await ws.writeOutside("Notes/T.md", OWN);
    manager.setListing(await listTree());
    await open("Notes/T.md");
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", copied);
    expect(manager.session!.currentMarkdown()).toContain("[x](../Projects/Target.md)");
  }

  test("moves it with its links as they are: only a paste rebases", async () => {
    await pasteAfterOwnBlocks();
    const [first, second, third, fourth] = blocks();
    dragBlock(fourth, first);
    expect(firstBlocks(4)).toEqual(["[[./Target]] four", "[plan](Plan.md) one", "[goals](#Goals) two", "An ![pic](photo.png) three"]);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    dragBlock(blocks()[1], blocks()[3]);
    expect(firstBlocks(4)).toEqual(["[[./Target]] four", "[goals](#Goals) two", "[plan](Plan.md) one", "An ![pic](photo.png) three"]);
  });

  test("a drag that copies (no move) leaves its links as they are too", async () => {
    await pasteAfterOwnBlocks();
    dragBlock(blocks()[1], blocks()[0], false);
    expect(firstBlocks(3)).toEqual(["[goals](#Goals) two", "[plan](Plan.md) one", "[goals](#Goals) two"]);
  });

  test("HTML from another app pasted after the drag isn't read from the page copied earlier", async () => {
    await pasteAfterOwnBlocks();
    dragBlock(blocks()[1], blocks()[0]);
    const clipboard = new DataTransfer();
    clipboard.setData("text/html", '<p><a href="Plan.md">z</a> w</p>');
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", clipboard);
    expect(manager.session!.currentMarkdown()).toContain("[z](Plan.md)");
  });

  test("a second paste of the same copy still rebases: each paste reads its own source", async () => {
    await pasteAfterOwnBlocks();
    const copied = await copyAll("Projects/Brief.md", "Again [y](Target.md) z\n");
    await open("Notes/T.md");
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", copied);
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    event("paste", copied);
    expect(manager.session!.currentMarkdown().match(/\[y\]\(\.\.\/Projects\/Target\.md\)/g)).toHaveLength(2);
  });
});

test("only the top-level elements of a copy carry the mark", async () => {
  const clipboard = await copyAll("Root.md", "> [x](Target.md) y\n\nNext\n");
  const template = document.createElement("template");
  template.innerHTML = clipboard.getData("text/html");
  const marked = Array.from(template.content.querySelectorAll("[data-relievo-page]")).map((el) => el.tagName);
  expect(marked).toEqual(["BLOCKQUOTE", "P"]);
});

describe("an inline image's title", () => {
  test("copying doesn't make its alt text its title", async () => {
    await ws.writeOutside("Root.md", "An ![pic](Target.png) here\n");
    const clipboard = await copyAll("Root.md");
    expect(await pasteInto("New.md", clipboard)).toBe("An ![pic](Target.png) here\n");
  });

  test("a title it has stays", async () => {
    const clipboard = await copyAll("Root.md", 'An ![pic](Target.png "A title") here\n');
    expect(await pasteInto("New.md", clipboard)).toBe('An ![pic](Target.png "A title") here\n');
  });

  test("an image pasted from another app has no title either", async () => {
    await open("Root.md");
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.atEnd(view().state.doc)));
    const clipboard = new DataTransfer();
    clipboard.setData("text/html", '<p>An <img src="x.png" alt="pic"> here</p>');
    event("paste", clipboard);
    expect(manager.session!.currentMarkdown()).toContain("![pic](x.png)");
  });
});
