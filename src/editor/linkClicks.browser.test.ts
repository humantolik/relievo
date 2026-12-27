// Clicking links in the real editor (the owner's Phase 3 request): a page
// opens in the app, from any block; a website or mail link goes to the
// system's own app through the opener plugin (wrapped here, its IPC call
// recorded by the test bridge); nothing else is ever opened, and the webview
// never follows a link itself. Real files in a temp folder, real Crepe, real
// mouse input.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

/** The real openUrl, recorded; `fail` makes the next call fail. */
const opener = vi.hoisted(() => ({ urls: [] as string[], fail: null as string | null }));
vi.mock("@tauri-apps/plugin-opener", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tauri-apps/plugin-opener")>();
  return {
    ...real,
    openUrl: async (url: string | URL, openWith?: string) => {
      opener.urls.push(String(url));
      if (opener.fail !== null) {
        const message = opener.fail;
        opener.fail = null;
        throw new Error(message);
      }
      return real.openUrl(url, openWith);
    },
  };
});

// Milkdown's own style, so the page would come back as it is; it is never
// written anyway, since nothing here is an edit.
const LINKS = `# A heading with [a heading link](Heading%20Page.md)

A paragraph with [a page link](Projects/Client%20A.md), [a website](https://example.com/a?b=1), [mail](mailto:me@example.com) and [a script](javascript:alert%281%29).

- [List page](List.md) in a list
- [[Wiki in list]] as a wikilink

Between.

- [ ] [Task page](Task.md) to do

> [Quote page](Quote.md) quoted

| Name | Page            | Wiki                 |
| ---- | --------------- | -------------------- |
| one  | [Cell](Cell.md) | [[Cell page\\|alias]] |

See [[Wiki target]], [[Twin]], [[Nowhere]], ![[Wiki target]] and [the plan](Q1:Q2.md).

Also [a missing page](Missing.md), [a PDF](Report.pdf), [outside](../Out.md) and [a vault](obsidian://open?vault=x).
`;

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  opener.urls = [];
  opener.fail = null;
  ws = await createTestWorkspace({
    "Links.md": LINKS,
    "Heading Page.md": "Heading page.\n",
    "Projects/Client A.md": "Client A.\n",
    "List.md": "List page.\n",
    "Wiki in list.md": "Wiki in list.\n",
    "Task.md": "Task page.\n",
    "Quote.md": "Quote page.\n",
    "Cell.md": "Cell.\n",
    "Cell page.md": "Cell page.\n",
    "Notes/Wiki target.md": "Wiki target.\n",
    "A/Twin.md": "Twin A.\n",
    "B/Twin.md": "Twin B.\n",
    "Q1:Q2.md": "The plan.\n",
    "Report.pdf": "not really a pdf",
    "Question.md": "[bare](What?.md), [dot](./What?.md), [heading](./What?.md#Goals), [query](./What?.md?v=2), [encoded](What%3F.md) and [plain](List.md?x=1).\n",
    "What?.md": "Named with a question mark.\n",
  });
  container = document.createElement("div");
  container.style.width = "900px";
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

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** The element in the editor whose text is exactly `text`. */
function shown(selector: string, text: string): HTMLElement {
  const match = Array.from(editor().querySelectorAll<HTMLElement>(selector)).find((el) => el.textContent === text);
  if (!match) throw new Error(`no ${selector} with text ${JSON.stringify(text)}`);
  return match;
}
const link = (text: string) => shown("a", text);
const wikilink = (text: string) => shown(".wikilink", text);

/** Records, for every click and middle click that reaches the window,
 * whether the browser's own action (following a link) was prevented. */
function watchClicks() {
  const prevented: { type: string; prevented: boolean }[] = [];
  const listener = (e: Event) => prevented.push({ type: e.type, prevented: e.defaultPrevented });
  window.addEventListener("click", listener);
  window.addEventListener("auxclick", listener);
  return {
    prevented,
    stop: () => {
      window.removeEventListener("click", listener);
      window.removeEventListener("auxclick", listener);
    },
  };
}

const openPath = () => manager.getSnapshot().path;
const note = () => manager.getSnapshot().note;
const openerCalls = () => ws.calls.filter((c) => c.cmd === "plugin:opener|open_url").map((c) => c.args.url);
const settle = () => new Promise((r) => setTimeout(r, 150));

describe("clicking a link to a page opens it in the app", () => {
  test.each([
    ["a heading", () => link("a heading link"), "Heading Page.md"],
    ["a paragraph", () => link("a page link"), "Projects/Client A.md"],
    ["a list item", () => link("List page"), "List.md"],
    ["a task", () => link("Task page"), "Task.md"],
    ["a quote", () => link("Quote page"), "Quote.md"],
    ["a table cell", () => link("Cell"), "Cell.md"],
    ["a wikilink", () => wikilink("Wiki target"), "Notes/Wiki target.md"],
    ["a wikilink in a list item", () => wikilink("Wiki in list"), "Wiki in list.md"],
    ["a wikilink in a table cell", () => wikilink("alias"), "Cell page.md"],
    ["a link whose name has ':'", () => link("the plan"), "Q1:Q2.md"],
  ])("in %s", async (_, target, path) => {
    await openPage("Links.md");
    const clicks = watchClicks();
    await userEvent.click(target());
    clicks.stop();
    await expect.poll(openPath).toBe(path);
    expect(clicks.prevented).toEqual([{ type: "click", prevented: true }]);
    await expect.poll(() => manager.session?.status.state).toBe("clean");
    expect(location.href).not.toContain(".md");
    // Opening a page was no edit of the one with the link.
    expect(ws.writes()).toEqual([]);
    expect(manager.getSnapshot().canGoBack).toBe(true);
  });

  // FORMAT "Names that aren't portable": `?` is written bare, as Obsidian reads it.
  test.each([
    ["bare", "bare", "What?.md"],
    ["as the app writes it", "dot", "What?.md"],
    ["with a heading", "heading", "What?.md"],
    ["with a query of its own", "query", "What?.md"],
    ["%3F, as older versions wrote it", "encoded", "What?.md"],
    ["a page with a query", "plain", "List.md"],
  ])("a ? in its name: %s", async (_, text, path) => {
    await openPage("Question.md");
    await userEvent.click(link(text));
    await expect.poll(openPath).toBe(path);
    await expect.poll(() => manager.session?.status.state).toBe("clean");
    expect(ws.writes()).toEqual([]);
  });

  test("on a read-only page too", async () => {
    manager.setReadOnly(true);
    await openPage("Links.md");
    expect(editor().getAttribute("contenteditable")).toBe("false");
    const clicks = watchClicks();
    await userEvent.click(link("a page link"));
    clicks.stop();
    await expect.poll(openPath).toBe("Projects/Client A.md");
    expect(clicks.prevented).toEqual([{ type: "click", prevented: true }]);
  });

  test("with the hand cursor over links and wikilinks, not over embeds or text", async () => {
    await openPage("Links.md");
    for (const el of [link("a page link"), link("a website"), link("Cell"), link("the plan"), wikilink("Wiki target")]) {
      expect(getComputedStyle(el).cursor).toBe("pointer");
    }
    expect(getComputedStyle(shown(".wikilink-embed", "Wiki target")).cursor).not.toBe("pointer");
    expect(getComputedStyle(shown("p", "Between.")).cursor).not.toBe("pointer");
  });
});

describe("a click that isn't meant to open", () => {
  test("selecting a link's text by dragging across it doesn't open it", async () => {
    await openPage("Links.md");
    const a = link("a page link");
    const box = a.getBoundingClientRect();
    await userEvent.dragAndDrop(a, a, {
      sourcePosition: { x: 2, y: box.height / 2 },
      targetPosition: { x: box.width - 2, y: box.height / 2 },
    });
    await settle();
    expect(openPath()).toBe("Links.md");
    // The drag did select text.
    expect(manager.session!.view!.state.selection.empty).toBe(false);
  });

  test("Shift-click and Alt-click don't open", async () => {
    await openPage("Links.md");
    await userEvent.click(link("List page"), { modifiers: ["Shift"] });
    await userEvent.click(link("Quote page"), { modifiers: ["Alt"] });
    await settle();
    expect(openPath()).toBe("Links.md");
  });

  test("a double click opens a link once", async () => {
    await openPage("Links.md");
    // A website: the page stays, so the second click lands on the link too.
    await userEvent.dblClick(link("a website"));
    await settle();
    expect(opener.urls).toEqual(["https://example.com/a?b=1"]);
    await userEvent.dblClick(link("a page link"));
    await expect.poll(openPath).toBe("Projects/Client A.md");
    await settle();
    expect(openPath()).toBe("Projects/Client A.md");
    expect(await manager.back()).toBe(true);
    expect(openPath()).toBe("Links.md");
    expect(manager.getSnapshot().canGoBack).toBe(false);
  });

  test("a middle click opens nothing and the webview doesn't follow it", async () => {
    await openPage("Links.md");
    const clicks = watchClicks();
    await userEvent.click(link("a page link"), { button: "middle" });
    await userEvent.click(link("a website"), { button: "middle" });
    clicks.stop();
    await settle();
    expect(clicks.prevented.filter((c) => c.type === "auxclick").map((c) => c.prevented)).toEqual([true, true]);
    expect(openPath()).toBe("Links.md");
    expect(opener.urls).toEqual([]);
  });

  test("an embed opens nothing", async () => {
    await openPage("Links.md");
    await userEvent.click(shown(".wikilink-embed", "Wiki target"));
    await settle();
    expect(openPath()).toBe("Links.md");
    expect(note()).toBeNull();
  });
});

describe("links that don't lead to a page", () => {
  test("a website opens in the browser, a mail link in the mail app", async () => {
    await openPage("Links.md");
    const clicks = watchClicks();
    await userEvent.click(link("a website"));
    await userEvent.click(link("mail"));
    clicks.stop();
    await expect.poll(openerCalls).toEqual(["https://example.com/a?b=1", "mailto:me@example.com"]);
    expect(opener.urls).toEqual(["https://example.com/a?b=1", "mailto:me@example.com"]);
    expect(clicks.prevented.map((c) => c.prevented)).toEqual([true, true]);
    expect(openPath()).toBe("Links.md");
    expect(note()).toBeNull();
  });

  test("javascript: is never opened, nor followed", async () => {
    await openPage("Links.md");
    const before = location.href;
    const clicks = watchClicks();
    await userEvent.click(link("a script"));
    clicks.stop();
    await expect.poll(note).toBe("Links like this aren't opened: javascript:alert%281%29");
    expect(clicks.prevented).toEqual([{ type: "click", prevented: true }]);
    expect(opener.urls).toEqual([]);
    expect(openerCalls()).toEqual([]);
    expect(location.href).toBe(before);
    expect(openPath()).toBe("Links.md");
  });

  // Gate review, 2026-12-22 (gate1-window.md, finding 3): the webview's own menu
  // has Open Link, which loads the link in the app's window.
  test.each([
    ["a website", () => link("a website")],
    ["a page", () => link("a page link")],
  ])("a right click on a link to %s doesn't bring up the webview's own menu", async (_, target) => {
    await openPage("Links.md");
    const seen: boolean[] = [];
    const listener = (e: Event) => seen.push(e.defaultPrevented);
    window.addEventListener("contextmenu", listener);
    try {
      await userEvent.click(target(), { button: "right" });
    } finally {
      window.removeEventListener("contextmenu", listener);
    }
    expect(seen).toEqual([true]);
  });

  test("nor any other scheme", async () => {
    await openPage("Links.md");
    await userEvent.click(link("a vault"));
    await expect.poll(note).toBe("Links like this aren't opened: obsidian://open?vault=x");
    expect(opener.urls).toEqual([]);
  });

  test.each([
    ["a missing page", () => link("a missing page"), "There is no page “Missing” in this notebook."],
    ["a missing wikilink", () => wikilink("Nowhere"), "There is no page “Nowhere” in this notebook."],
    ["an ambiguous wikilink", () => wikilink("Twin"), '"Twin" matches more than one page: A/Twin.md, B/Twin.md.'],
    ["a PDF", () => link("a PDF"), "Report.pdf isn't a page. Opening other files from a link isn't supported yet."],
    ["a link out of the workspace", () => link("outside"), "This link leads outside the notebook: ../Out.md"],
  ])("%s gets a note and opens nothing", async (_, target, message) => {
    await openPage("Links.md");
    await userEvent.click(target());
    await expect.poll(note).toBe(message);
    expect(openPath()).toBe("Links.md");
    expect(opener.urls).toEqual([]);
    expect(ws.writes()).toEqual([]);
  });

  test("a website that can't be opened says why", async () => {
    opener.fail = "No browser found";
    await openPage("Links.md");
    await userEvent.click(link("a website"));
    await expect.poll(note).toBe("Couldn't open https://example.com/a?b=1: No browser found");
  });
});

describe("the link tooltip", () => {
  async function preview(text: string) {
    // The preview shows only while the editor has the focus.
    manager.session!.view!.focus();
    await userEvent.hover(link(text));
    const display = () =>
      container.querySelector<HTMLElement>(".milkdown-link-preview[data-show='true'] .link-display");
    await expect.poll(display).toBeTruthy();
    return display()!;
  }

  test("its link opens the page the same way, and isn't followed", async () => {
    await openPage("Links.md");
    const display = await preview("a page link");
    expect(display.textContent).toBe("Projects/Client%20A.md");
    expect(getComputedStyle(display).cursor).toBe("pointer");
    const clicks = watchClicks();
    await userEvent.click(display);
    clicks.stop();
    await expect.poll(openPath).toBe("Projects/Client A.md");
    expect(clicks.prevented).toEqual([{ type: "click", prevented: true }]);
  });

  test("a website in it opens in the browser, not in a new window", async () => {
    await openPage("Links.md");
    const display = await preview("a website");
    const clicks = watchClicks();
    await userEvent.click(display);
    clicks.stop();
    await expect.poll(() => opener.urls).toEqual(["https://example.com/a?b=1"]);
    expect(clicks.prevented).toEqual([{ type: "click", prevented: true }]);
  });

  test("its pencil still edits the link instead of opening it", async () => {
    await openPage("Links.md");
    await preview("a page link");
    const pencil = container.querySelector<HTMLElement>(".milkdown-link-preview[data-show='true'] .link-edit-button")!;
    await userEvent.click(pencil);
    const field = container.querySelector<HTMLInputElement>(".milkdown-link-edit input")!;
    await expect.poll(() => document.activeElement === field).toBe(true);
    await userEvent.fill(field, "List.md");
    await userEvent.keyboard("{Enter}");
    await settle();
    expect(openPath()).toBe("Links.md");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read("Links.md")).toBe(LINKS.replace("[a page link](Projects/Client%20A.md)", "[a page link](./List.md)"));
  });
});

test("a click on a page that was closed meanwhile opens nothing", async () => {
  await openPage("Links.md");
  const a = link("a page link");
  expect(await manager.closeCurrent()).toBe(true);
  // The old editor's element, clicked after its page closed.
  a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  await settle();
  expect(openPath()).toBeNull();
});
