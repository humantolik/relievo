// Subpage cards in the real editor (FORMAT "Subpage cards", "Trash"): which
// paragraphs draw as cards and what they show, that a card is only a view
// (nothing is written by showing one, the bytes come back as they were, and
// editing around one is ordinary editing), and that cutting or removing one
// touches no other file. Real files in a temp folder, real Crepe, real mouse.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { TextSelection } from "@milkdown/kit/prose/state";
import { mockConvertFileSrc } from "@tauri-apps/api/mocks";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const PLACES = `Intro text.

[The brief](Brief.md)

[[Plain]]

[[Plain|Aliased]]

> [In a quote](Brief.md)

> [!note] A callout
>
> [In a callout](Brief.md)
>
> > [Nested](Plain.md)

- [In a list](Brief.md)

| Cell                  |
| --------------------- |
| [In a cell](Brief.md) |

- > [Quote in a list](Brief.md)

[To a heading](Brief.md#Goals)

[[Plain#Goals]]

[[Plain#^block]]

Some text [with a link](Brief.md) inside.

[One](Brief.md) [Two](Plain.md)

[Three](Brief.md)[Four](Plain.md)

[A website](https://example.com/Page.md)

[A PDF](Report.pdf)

![[Plain]]

[Outside](../Out.md)

[Gone](Gone.md)

[[Nowhere]]

[[Twin]]
`;

const AROUND = `Before.

[The brief](Brief.md)

After.

> [Quoted](Plain.md)

[[Plain]]
`;

const FILES = {
  "Places.md": PLACES,
  "Around.md": AROUND,
  "Brief.md": '---\nicon: "🚀"\n---\n![[photo.png]]\n\nThe [[Plan|plan]] for %%hidden%% **this**.\n\nSecond line.\n',
  "Plain.md": "# Plain heading\n\nBody.\n",
  "Plan.md": "Plan.\n",
  "Report.pdf": "not really a pdf",
  "A/Twin.md": "Twin A.\n",
  "B/Twin.md": "Twin B.\n",
  "Picture.md": '---\nicon: "Picture/_assets/i.png"\n---\nHas a picture.\n',
  "Picture/_assets/i.png": "not really a png",
  "PictureCard.md": "[Picture](Picture.md)\n",
  "Covered.md": '---\ncover: "Covered/_assets/c.png"\ncover-y: 30\n---\nUnder its picture.\n',
  "Covered/_assets/c.png": "not really a png",
  "FromTheWeb.md": '---\ncover: "https://pictures.example/c.png"\n---\nIts picture is elsewhere.\n',
  "CoverCards.md": "[Covered](Covered.md)\n\n[FromTheWeb](FromTheWeb.md)\n",
  "Self.md": "[Myself](Self.md)\n",
  "Bold.md": "[**Bold** and *more*](Plain.md)\n",
  "OnlyCard.md": "[Only](Gone.md)\n",
  "QuotedGone.md": "Text.\n\n> [Quoted](Gone.md)\n",
  "CalloutGone.md": "> [!note] Title\n>\n> [Quoted](Gone.md)\n",
  "Tight.md": "> [!note]\n> [Right below](Plain.md)\n",
};

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  mockConvertFileSrc("macos");
  ws = await createTestWorkspace(FILES);
  container = document.createElement("div");
  container.style.width = "900px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  manager.setListing(await listTree());
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

const editor = () => container.querySelector(".ProseMirror") as HTMLElement;
const cards = () => Array.from(editor().querySelectorAll<HTMLElement>(".subpage-card"));
const titles = () => cards().map((c) => c.textContent);
function card(title: string): HTMLElement {
  const found = cards().find((c) => c.textContent === title);
  if (!found) throw new Error(`no card ${title}; cards: ${titles().join(", ")}`);
  return found;
}
/** The first lines a card shows, and the first of them. */
const lines = (title: string) => card(title).dataset.cardLine?.split("\n") ?? [];
const line = (title: string) => lines(title)[0] ?? null;
const openPath = () => manager.getSnapshot().path;
const note = () => manager.getSnapshot().note;

/** Every command that could change something on disk. */
const changes = () =>
  ws.calls.filter((c) => /write|create_page|move_|restore|trash_recovery|trash_edits|save_attachment/.test(c.cmd));

const view = () => manager.session!.view!;

/** The document range of the card paragraph titled `title`, its text. */
function textOf(title: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  view().state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent === title) found = { from: pos + 1, to: pos + 1 + node.content.size };
  });
  if (!found) throw new Error(`no paragraph ${title}`);
  return found;
}

function select(from: number, to = from) {
  view().focus();
  view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from, to)));
}

const closeAndRead = async (path: string) => {
  expect(await manager.closeCurrent()).toBe(true);
  return ws.read(path);
};

describe("a listing that changes nothing about the cards", () => {
  // A listing comes on every window focus. An update in the middle of a selection
  // being extended would put an older selection back.
  test.each([
    ["with no card on the page", "Just text.\n"],
    ["with a card on the page", "[Plain](Plain.md)\n"],
  ])("leaves the editor alone, %s", async (_, text) => {
    await ws.writeOutside("Quiet.md", text);
    manager.setListing(await listTree());
    await openPage("Quiet.md");
    await new Promise((r) => setTimeout(r, 200));
    const dispatch = vi.spyOn(view(), "dispatch");
    manager.setListing(await listTree());
    await new Promise((r) => setTimeout(r, 200));
    expect(dispatch).not.toHaveBeenCalled();
  });

  test("but one that does change a card draws it, with nothing further to read", async () => {
    await ws.writeOutside("Quiet.md", "[[Only]]\n");
    await ws.writeOutside("One/Only.md", "One of them.\n");
    manager.setListing(await listTree());
    await openPage("Quiet.md");
    const card = () => editor().querySelector("p")!;
    await expect.poll(() => card().className).toContain("subpage-card");
    expect(card().className).not.toContain("ambiguous");
    // A second page of that name: the wikilink matches two, and no page is read for it.
    await ws.writeOutside("Two/Only.md", "The other.\n");
    manager.setListing(await listTree());
    await expect.poll(() => card().className).toContain("ambiguous");
  });
});

describe("a page that ends in a card", () => {
  /** Clicks in the empty space below the page's last block. */
  async function clickBelow() {
    const box = editor().getBoundingClientRect();
    await userEvent.click(editor(), { position: { x: box.width / 2, y: box.height - 4 } });
  }

  test("a click below it gives a line to type on that isn't the card", async () => {
    await ws.writeOutside("Ends.md", "Intro.\n\n[Brief](Brief.md)\n");
    manager.setListing(await listTree());
    await openPage("Ends.md");
    await clickBelow();
    await userEvent.keyboard("typed");
    expect(manager.session!.currentMarkdown()).toBe("Intro.\n\n[Brief](Brief.md)\n\ntyped\n");
    expect(await closeAndRead("Ends.md")).toBe("Intro.\n\n[Brief](Brief.md)\n\ntyped\n");
  });

  test("a wikilink's card too", async () => {
    await ws.writeOutside("Ends.md", "[[Plain]]\n");
    manager.setListing(await listTree());
    await openPage("Ends.md");
    await clickBelow();
    await userEvent.keyboard("typed");
    expect(await closeAndRead("Ends.md")).toBe("[[Plain]]\n\ntyped\n");
  });

  test.each<[string, string]>([
    ["with a final line break", "Intro.\n\n[Brief](Brief.md)\n"],
    ["with none", "Intro.\n\n[Brief](Brief.md)"],
    ["with CRLF", "Intro.\r\n\r\n[Brief](Brief.md)\r\n"],
    ["with blank lines after it", "[Brief](Brief.md)\n\n\n"],
    ["alone, under frontmatter", "---\ntags: [a]\n---\n[Brief](Brief.md)\n"],
  ])("opened, clicked below and closed without an edit, it stays byte for byte: %s", async (_, text) => {
    await ws.writeOutside("Ends.md", text);
    manager.setListing(await listTree());
    await openPage("Ends.md");
    await clickBelow();
    await new Promise((r) => setTimeout(r, 100));
    expect(await closeAndRead("Ends.md")).toBe(text);
    expect(changes()).toEqual([]);
  });

  test("a card that comes last by an edit gets the line too, which isn't saved", async () => {
    await ws.writeOutside("Ends.md", "[Brief](Brief.md)\n\nLast.\n");
    manager.setListing(await listTree());
    await openPage("Ends.md");
    // The last block goes.
    const { doc } = view().state;
    view().dispatch(view().state.tr.delete(doc.child(0).nodeSize, doc.content.size));
    expect(view().state.doc.lastChild!.textContent).toBe("");
    expect(view().state.doc.child(0).textContent).toBe("Brief");
    expect(manager.session!.currentMarkdown()).toBe("[Brief](Brief.md)\n");
  });
});

describe("which paragraphs are cards", () => {
  test("a lone link or wikilink at the top level and directly in a quote or callout; nothing else", async () => {
    await openPage("Places.md");
    expect(titles()).toEqual(["The brief", "Plain", "Aliased", "In a quote", "In a callout", "Nested", "Gone", "Nowhere", "Twin"]);
  });

  test("a card can have formatted text", async () => {
    await openPage("Bold.md");
    expect(titles()).toEqual(["Bold and more"]);
    expect(card("Bold and more").querySelector("strong")?.textContent).toBe("Bold");
  });

  test("a card may point to the page it is on", async () => {
    await openPage("Self.md");
    expect(titles()).toEqual(["Myself"]);
    await expect.poll(() => line("Myself")).toBe("Myself");
    await userEvent.click(card("Myself"), { position: { x: 300, y: 50 } });
    await new Promise((r) => setTimeout(r, 100));
    expect(openPath()).toBe("Self.md");
    expect(note()).toBeNull();
  });

  test("a lone link right under a callout's header, in the header's paragraph, stays a link", async () => {
    await openPage("Tight.md");
    expect(titles()).toEqual([]);
  });
});

describe("two cards in a row", () => {
  const FIVE = "[One](Brief.md)\n\n[Two](Plain.md)\n\n[Three](Plan.md)\n\nText.\n\n[Four](Brief.md)\n\n[Gone](Gone.md)\n\n[Five](Plan.md)\n";
  const box = (title: string) => card(title).getBoundingClientRect();
  async function five() {
    await ws.writeOutside("Five.md", FIVE);
    manager.setListing(await listTree());
    await openPage("Five.md");
    await expect.poll(() => lines("One")).toEqual(["The plan for this.", "Second line."]);
  }

  test("the second stands beside the first; the last of an odd number, one alone and one that is missing have the row", async () => {
    await page.viewport(1280, 1100);
    await five();
    expect([box("Two").top, box("Two").left - box("One").right, box("Two").width]).toEqual([box("One").top, 14, box("One").width]);
    expect([box("Three").left, box("Three").top - box("One").bottom]).toEqual([box("One").left, 14]);
    for (const title of ["Three", "Four", "Gone", "Five"]) expect([title, box(title).left, box(title).width]).toEqual([title, box("One").left, 2 * box("One").width + 14]);
    // An edit that takes the text between them away makes a row of two.
    const { from, to } = textOf("Text.");
    view().dispatch(view().state.tr.delete(from - 1, to + 1));
    expect(box("Four").top).toBe(box("Three").top);
    expect(manager.session!.currentMarkdown()).toBe(FIVE.replace("Text.\n\n", ""));
  });

  test("a line is cut to the rows there are, after a whole word: more of it in a card that has the page's width", async () => {
    const long = "слово ".repeat(60).trim();
    await ws.writeOutside("Long.md", `${long}\n`);
    await ws.writeOutside("Cut.md", "[One](Long.md)\n\n[Two](Long.md)\n\nText.\n\n[Three](Long.md)\n");
    manager.setListing(await listTree());
    await openPage("Cut.md");
    await expect.poll(() => ["One", "Two", "Three"].map((title) => line(title)?.length)).toEqual([132, 132, 186]);
    expect(long.startsWith(`${line("Three")!.slice(0, -1)} `)).toBe(true);
  });

  test("the page's first three lines have their room before they are read", async () => {
    await page.viewport(1280, 1100);
    ws.delayReads(0);
    await ws.writeOutside("Two.md", "[One](Brief.md)\n\n[Two](Plain.md)\n\nBelow.\n");
    manager.setListing(await listTree());
    ws.delayReads(150);
    await openPage("Two.md");
    const below = () => editor().querySelector("p:not(.subpage-card)")!.getBoundingClientRect().top;
    const before = [lines("One"), below()];
    await expect.poll(() => lines("One").length).toBe(2);
    expect(before).toEqual([[], below()]);
    ws.delayReads(0);
  });
});

describe("the pages of cards are read", () => {
  const reads = (path: string) => ws.calls.filter((c) => c.cmd === "read_page" && c.args.path === path).length;

  test("only once their cards are near the window, one at a time", async () => {
    const names = Array.from({ length: 60 }, (_, i) => `N${i}`);
    for (const name of names) await ws.writeOutside(`${name}.md`, `${name}.\n`);
    // (Under each other, so that they reach far down.)
    await ws.writeOutside("Many.md", names.map((name) => `[${name}](${name}.md)\n\ntext\n`).join("\n"));
    manager.setListing(await listTree());
    const pagesRead = () => ws.calls.filter((c) => c.cmd === "read_page" && /^N/.test(c.args.path as string)).map((c) => c.args.path);
    ws.delayReads(80);
    expect(await manager.open("Many.md")).toBe(true);
    await expect.poll(() => pagesRead().length).toBeGreaterThan(0);
    // Each waits for the one before: in three times what one takes, not a windowful.
    const [before, from] = [pagesRead().length, performance.now()];
    await new Promise((r) => setTimeout(r, 240));
    expect(pagesRead().length - before).toBeLessThanOrEqual(Math.ceil((performance.now() - from) / 80));
    ws.delayReads(0);
    await expect.poll(() => lines("N0")).toEqual(["N0."]);
    await new Promise((r) => setTimeout(r, 1000));
    const read = pagesRead();
    // From the top of the page, and none of its end.
    expect(read.length).toBeLessThan(40);
    expect(read).toEqual(names.slice(0, read.length).map((name) => `${name}.md`));
    card("N59").scrollIntoView();
    await expect.poll(() => lines("N59")).toEqual(["N59."]);
  });

  test("and one that is slow to come holds none of the others back", async () => {
    await ws.writeOutside("Slow.md", "[A](A/Twin.md)\n\n[Plan](Plan.md)\n\n[Plain](Plain.md)\n");
    manager.setListing(await listTree());
    const api = window as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args: { path?: string }, options?: unknown): Promise<unknown> } };
    const invoke = api.__TAURI_INTERNALS__.invoke;
    let come: () => void = () => {};
    const slow = new Promise<void>((resolve) => (come = resolve));
    api.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === "read_page" && args.path === "A/Twin.md") await slow;
      return invoke(cmd, args, options);
    };
    try {
      await openPage("Slow.md");
      await expect.poll(() => [lines("Plan"), lines("Plain")], { timeout: 2000 }).toEqual([["Plan."], ["Plain heading", "Body."]]);
      expect(lines("A")).toEqual([]);
      come();
      await expect.poll(() => lines("A")).toEqual(["Twin A."]);
    } finally {
      api.__TAURI_INTERNALS__.invoke = invoke;
    }
  });

  test("and what was read is shown at once the next time, and changed when the page has", async () => {
    await openPage("Around.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    await openPage("Plain.md");
    ws.delayReads(200);
    void manager.open("Around.md");
    await expect.poll(() => editor()?.querySelector(".subpage-card")?.textContent, { timeout: 2000 }).toBe("The brief");
    expect(line("The brief")).toBe("The plan for this.");
    ws.delayReads(0);
    await ws.writeOutside("Brief.md", "Another now.\n");
    manager.sameListing();
    await expect.poll(() => line("The brief")).toBe("Another now.");
    expect(reads("Brief.md")).toBeGreaterThan(1);
  });

  test("another folder's pages of the same names never show the first one's lines", async () => {
    manager.setWorkspace("/one");
    await openPage("Around.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    await openPage("Plain.md");
    manager.setWorkspace("/two");
    ws.delayReads(200);
    void manager.open("Around.md");
    await expect.poll(() => editor()?.querySelector(".subpage-card")?.textContent, { timeout: 2000 }).toBe("The brief");
    expect(lines("The brief")).toEqual([]);
    ws.delayReads(0);
  });
});

describe("what a card shows", () => {
  test("the link text as its title, the page's icon and its first line, without Obsidian syntax", async () => {
    await openPage("Places.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    expect(card("The brief").dataset.cardIcon).toBe("🚀");
    // Drawn by CSS, so it is no text in the editor.
    expect(getComputedStyle(card("The brief"), "::after").content).toBe('"The plan for this.\\a Second line."');
    expect(getComputedStyle(card("The brief"), "::before").content).toBe('"🚀"');
    expect(card("The brief").textContent).toBe("The brief");
    expect(getComputedStyle(card("The brief")).cursor).toBe("pointer");
  });

  test("a page without an icon: none on its card; a wikilink's card: its page's first line", async () => {
    await openPage("Places.md");
    await expect.poll(() => line("Plain")).toBe("Plain heading");
    // A card is its page in small, and that page has no icon. (It was "📄" on every
    // such card: a sign for "a page", which said nothing about this one.)
    expect([card("Plain").dataset.cardIcon, card("Plain").classList.contains("subpage-card-icon"), getComputedStyle(card("Plain"), "::before").content]).toEqual([undefined, false, "none"]);
    expect(line("Aliased")).toBe("Plain heading");
    expect(line("Nested")).toBe("Plain heading");
  });

  test("an image for an icon, through the app's own protocol", async () => {
    await openPage("PictureCard.md");
    await expect.poll(() => card("Picture").style.getPropertyValue("--card-image")).toContain("relievo://localhost/");
    expect(card("Picture").style.getPropertyValue("--card-image")).toContain(encodeURIComponent("Picture/_assets/i.png"));
    expect(card("Picture").dataset.cardIcon).toBe("");
  });

  // (How a card is drawn: src/look.browser.test.tsx, "a subpage's card".)
  test("a page with a cover: its picture is the card's, where the page is at the page's top; one on the web isn't fetched for a card", async () => {
    await openPage("CoverCards.md");
    await expect.poll(() => cards()[0]?.style.getPropertyValue("--card-cover")).toContain(encodeURIComponent("Covered/_assets/c.png"));
    const [covered, web] = cards() as [HTMLElement, HTMLElement];
    expect(covered.style.getPropertyValue("--card-cover")).toContain("relievo://localhost/");
    expect([covered.classList.contains("subpage-card-cover"), covered.style.getPropertyValue("--card-cover-y")]).toEqual([true, "30%"]);
    expect(covered.textContent).toBe("Covered");
    // One on the web: the page's lines, and no address in the card at all.
    await expect.poll(() => web.getAttribute("data-card-line")).toBe("Its picture is elsewhere.");
    expect([web.classList.contains("subpage-card-cover"), web.getAttribute("style") ?? ""]).toEqual([false, ""]);
  });

  test("a page that can't be read shows only its title, and isn't missing", async () => {
    await ws.setMode("Plain.md", 0o000);
    await openPage("Around.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    expect(line("Quoted")).toBeNull();
    expect(card("Quoted").classList.contains("subpage-card-missing")).toBe(false);
  });

  test("a page that can no longer be read loses its first line at the next listing", async () => {
    await openPage("Around.md");
    await expect.poll(() => line("Quoted")).toBe("Plain heading");
    await ws.setMode("Plain.md", 0o000);
    manager.setListing(await listTree());
    await expect.poll(() => line("Quoted")).toBeNull();
    expect(card("Quoted").classList.contains("subpage-card-missing")).toBe(false);
  });

  test("a missing page shows as missing; a wikilink that matches several pages as ambiguous", async () => {
    await openPage("Places.md");
    expect(line("Gone")).toBe("Page not found");
    expect(card("Gone").classList.contains("subpage-card-missing")).toBe(true);
    expect(line("Nowhere")).toBe("Page not found");
    expect(line("Twin")).toBe("Matches more than one page");
    expect(card("Twin").classList.contains("subpage-card-ambiguous")).toBe(true);
  });

  test("before any listing nothing shows as missing", async () => {
    manager.setListing([]);
    await openPage("Around.md");
    expect(titles()).toEqual(["The brief", "Quoted", "Plain"]);
    expect(cards().filter((c) => c.classList.contains("subpage-card-missing"))).toEqual([]);
    manager.setListing(await listTree());
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
  });

  test("a card made by typing shows its page's first line too", async () => {
    await openPage("Around.md");
    const { to } = textOf("After.");
    select(to);
    await userEvent.keyboard("{Enter}[[[[Plan]]");
    await expect.poll(() => line("Plan")).toBe("Plan.");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("After.", "After.\n\n[[Plan]]"));
  });

  test("a new listing updates the cards: a page gone, a page back, a first line changed", async () => {
    await openPage("Around.md");
    await expect.poll(() => line("Quoted")).toBe("Plain heading");
    const entries = await listTree();

    manager.setListing(entries.filter((e) => e.path !== "Plain.md"));
    await expect.poll(() => line("Quoted")).toBe("Page not found");
    expect(card("Quoted").classList.contains("subpage-card-missing")).toBe(true);

    await ws.writeOutside("Plain.md", "New first line.\n");
    manager.setListing(entries);
    await expect.poll(() => line("Quoted")).toBe("New first line.");
    expect(card("Quoted").classList.contains("subpage-card-missing")).toBe(false);
    expect(ws.writes()).toEqual([]);
  });
});

describe("a card is only a view", () => {
  test("opening a page with cards reads their pages and writes nothing, anywhere", async () => {
    const tree = await ws.tree();
    const before = await Promise.all(["Around.md", "Brief.md", "Plain.md"].map((p) => ws.snapshot(p)));
    await openPage("Around.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    await expect.poll(() => line("Quoted")).toBe("Plain heading");
    expect(await manager.closeCurrent()).toBe(true);

    expect(changes()).toEqual([]);
    expect(ws.calls.filter((c) => c.cmd === "read_page").map((c) => c.args.path).sort()).toEqual(["Around.md", "Brief.md", "Plain.md"]);
    expect(await Promise.all(["Around.md", "Brief.md", "Plain.md"].map((p) => ws.snapshot(p)))).toEqual(before);
    expect(await ws.tree()).toEqual(tree);
  });

  test("the first lines arriving are no edit", async () => {
    await openPage("Around.md");
    await expect.poll(() => line("The brief")).toBe("The plan for this.");
    expect(manager.session!.isDirty).toBe(false);
    expect(manager.session!.status.state).toBe("clean");
  });

  test("typing next to a card changes only that text", async () => {
    await openPage("Around.md");
    const before = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Before.")!;
    const box = before.getBoundingClientRect();
    await userEvent.click(before, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("Before.", "Before.!"));
  });

  test("typing in a card's title changes the link's text, and it stays a card", async () => {
    await openPage("Around.md");
    const { from } = textOf("The brief");
    select(from + 4);
    await userEvent.keyboard("X");
    expect(titles()).toContain("The Xbrief");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("[The brief]", "[The Xbrief]"));
  });

  test("typing at the end of a card's title extends the link, as in any link", async () => {
    await openPage("Around.md");
    const { to } = textOf("The brief");
    select(to);
    await userEvent.keyboard(" more");
    expect(titles()).toContain("The brief more");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("[The brief]", "[The brief more]"));
  });

  test("typing at the start of a card's title does too", async () => {
    await openPage("Around.md");
    const { from } = textOf("The brief");
    select(from);
    await userEvent.keyboard("My ");
    expect(titles()).toContain("My The brief");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("[The brief]", "[My The brief]"));
  });

  test("text outside the link makes it an ordinary paragraph", async () => {
    await openPage("Around.md");
    const { to } = textOf("The brief");
    await userEvent.click(editor().querySelector("p")!);
    view().dispatch(view().state.tr.insert(to, view().state.schema.text(" more")));
    expect(titles()).toEqual(["Quoted", "Plain"]);
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("[The brief](Brief.md)", "[The brief](Brief.md) more"));
  });

  test("Enter after a card starts a new paragraph", async () => {
    await openPage("Around.md");
    const { to } = textOf("The brief");
    select(to);
    await userEvent.keyboard("{Enter}New");
    expect(titles()).toContain("The brief");
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("[The brief](Brief.md)", "[The brief](Brief.md)\n\nNew"));
  });

  test("a selection across a card can be deleted", async () => {
    await openPage("Around.md");
    const start = textOf("Before.").to;
    const end = textOf("After.").from;
    select(start, end);
    await userEvent.keyboard("{Backspace}");
    expect(titles()).toEqual(["Quoted", "Plain"]);
    expect(await closeAndRead("Around.md")).toBe(AROUND.replace("Before.\n\n[The brief](Brief.md)\n\nAfter.", "Before.After."));
    expect(await ws.read("Brief.md")).toBe(FILES["Brief.md"]);
  });

  test("cut and paste: the card moves in the page, undo brings it back, and no other file is touched", async () => {
    await openPage("Around.md");
    const tree = await ws.tree();
    const start = textOf("Before.").to;
    const end = textOf("After.").from;
    await userEvent.click(editor().querySelector("p")!);
    select(start, end);

    const clipboard = new DataTransfer();
    view().dom.dispatchEvent(new ClipboardEvent("cut", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    expect(titles()).toEqual(["Quoted", "Plain"]);
    // (To other apps it is its words: plainText.ts.)
    expect(clipboard.getData("text/plain")).toBe("The brief");
    expect(manager.session!.currentMarkdown()).toContain("Before.After.");

    // Pasted at the end of the page.
    const last = textOf("Before.After.").to;
    select(last);
    await userEvent.keyboard("{Enter}");
    view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    expect(titles()).toContain("The brief");

    expect(await closeAndRead("Around.md")).toContain("[The brief](Brief.md)");
    const made = ws.calls.filter((c) => /create_page|move_pages|restore_pages|move_to_trash/.test(c.cmd));
    expect(made).toEqual([]);
    expect(await ws.tree()).toEqual(tree);
    expect(await ws.read("Brief.md")).toBe(FILES["Brief.md"]);
  });

  test("undo brings a deleted card back", async () => {
    await openPage("Around.md");
    const start = textOf("Before.").to;
    const end = textOf("After.").from;
    select(start, end);
    await userEvent.keyboard("{Backspace}");
    expect(titles()).not.toContain("The brief");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(titles()).toContain("The brief");
    expect(await closeAndRead("Around.md")).toBe(AROUND);
  });

  test("selecting a card's title by dragging doesn't open it", async () => {
    await openPage("Around.md");
    const a = card("The brief").querySelector("a")!;
    const box = a.getBoundingClientRect();
    await userEvent.dragAndDrop(a, a, {
      sourcePosition: { x: 2, y: box.height / 2 },
      targetPosition: { x: box.width - 2, y: box.height / 2 },
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(openPath()).toBe("Around.md");
    expect(view().state.selection.empty).toBe(false);
  });
});

describe("clicking a card", () => {
  const corner = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    // (Inside its round corner.)
    return { position: { x: box.width - 12, y: box.height - 12 } };
  };

  test("on its title opens the page", async () => {
    await openPage("Around.md");
    await userEvent.click(card("The brief").querySelector("a")!);
    await expect.poll(openPath).toBe("Brief.md");
    expect(ws.writes()).toEqual([]);
    expect(manager.getSnapshot().canGoBack).toBe(true);
  });

  test("anywhere else on it opens the page too", async () => {
    await openPage("Around.md");
    await userEvent.click(card("The brief"), corner(card("The brief")));
    await expect.poll(openPath).toBe("Brief.md");
  });

  test("a wikilink's card, on the wikilink and off it", async () => {
    await openPage("Around.md");
    await userEvent.click(card("Plain").querySelector(".wikilink")!);
    await expect.poll(openPath).toBe("Plain.md");
    expect(await manager.back()).toBe(true);
    await userEvent.click(card("Plain"), corner(card("Plain")));
    await expect.poll(openPath).toBe("Plain.md");
  });

  test("a card in a quote", async () => {
    await openPage("Around.md");
    await userEvent.click(card("Quoted"), corner(card("Quoted")));
    await expect.poll(openPath).toBe("Plain.md");
  });

  test("Shift-click doesn't open, a double click opens once", async () => {
    await openPage("Around.md");
    await userEvent.click(card("The brief"), { ...corner(card("The brief")), modifiers: ["Shift"] });
    await new Promise((r) => setTimeout(r, 100));
    expect(openPath()).toBe("Around.md");
    await userEvent.dblClick(card("The brief"), corner(card("The brief")));
    await expect.poll(openPath).toBe("Brief.md");
    expect(await manager.back()).toBe(true);
    expect(manager.getSnapshot().canGoBack).toBe(false);
  });

  test("a missing or ambiguous card gets the note a link would", async () => {
    await openPage("Places.md");
    await userEvent.click(card("Gone"), corner(card("Gone")));
    await expect.poll(note).toBe("There is no page “Gone” in this notebook.");
    await userEvent.click(card("Twin"), corner(card("Twin")));
    await expect.poll(note).toBe('"Twin" matches more than one page: A/Twin.md, B/Twin.md.');
    expect(openPath()).toBe("Places.md");
  });

  test("on a read-only page it still opens", async () => {
    manager.setReadOnly(true);
    await openPage("Around.md");
    expect(editor().getAttribute("contenteditable")).toBe("false");
    await userEvent.click(card("The brief"), corner(card("The brief")));
    await expect.poll(openPath).toBe("Brief.md");
  });
});

describe("Remove card", () => {
  const button = (title: string, label: string) => {
    const actions = card(title).nextElementSibling;
    const found = Array.from(actions?.querySelectorAll("button") ?? []).find((b) => b.textContent === label);
    if (!found) throw new Error(`no button ${label} under ${title}`);
    return found;
  };

  test("removes the link from the page, and is saved like any edit", async () => {
    await openPage("QuotedGone.md");
    await userEvent.click(button("Quoted", "Remove card"));
    expect(titles()).toEqual([]);
    expect(await closeAndRead("QuotedGone.md")).toBe("Text.\n");
    expect(ws.calls.filter((c) => /create_page|move_pages|restore_pages|move_to_trash/.test(c.cmd))).toEqual([]);
  });

  test("in a callout it leaves the callout", async () => {
    await openPage("CalloutGone.md");
    await userEvent.click(button("Quoted", "Remove card"));
    expect(await closeAndRead("CalloutGone.md")).toBe("> [!note] Title\n");
  });

  test("the only thing on a page: the page is empty", async () => {
    await openPage("OnlyCard.md");
    await userEvent.click(button("Only", "Remove card"));
    expect(titles()).toEqual([]);
    expect(await closeAndRead("OnlyCard.md")).toBe("");
  });

  test("undo brings it back", async () => {
    await openPage("QuotedGone.md");
    await userEvent.click(button("Quoted", "Remove card"));
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    expect(titles()).toEqual(["Quoted"]);
    expect(await closeAndRead("QuotedGone.md")).toBe(FILES["QuotedGone.md"]);
  });

  test("a click on the buttons never opens anything", async () => {
    await openPage("QuotedGone.md");
    await userEvent.click(button("Quoted", "Remove card"));
    await new Promise((r) => setTimeout(r, 100));
    expect(openPath()).toBe("QuotedGone.md");
    expect(note()).toBeNull();
  });

  test("a read-only page offers nothing", async () => {
    manager.setReadOnly(true);
    await openPage("QuotedGone.md");
    expect(line("Quoted")).toBe("Page not found");
    expect(editor().querySelector(".subpage-card-actions")).toBeNull();
  });
});

describe("/page while its name is being asked for", () => {
  /** A stand-in for the app's dialog and page operation: the test decides when it ends. */
  function asking() {
    let answer: (created: { path: string; title: string } | null) => void = () => undefined;
    const asked: string[] = [];
    manager.setActions({
      canRestore: async () => false,
      restore: async () => undefined,
      createPage: async () => undefined,
      createSubpage: (page) => {
        asked.push(page);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    });
    return { asked, answer: (created: { path: string; title: string } | null) => answer(created) };
  }

  async function choosePage(path: string) {
    await openPage(path);
    const last = Array.from(editor().querySelectorAll("p")).at(-1)!;
    const box = last.getBoundingClientRect();
    await userEvent.click(last, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("{Enter}/page");
    const menu = () => container.querySelector(".milkdown-slash-menu");
    await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
    await userEvent.keyboard("{Enter}");
  }

  const CHILD = { path: "Plan/Child.md", title: "Child" };

  test("it follows the page, when something lands above the block", async () => {
    const { asked, answer } = asking();
    await choosePage("Plan.md");
    await expect.poll(() => asked).toEqual(["Plan.md"]);
    view().dispatch(view().state.tr.insert(1, view().state.schema.text("Landed ")));
    answer(CHILD);
    await expect.poll(() => titles()).toEqual(["Child"]);
    expect(await closeAndRead("Plan.md")).toBe("Landed Plan.\n\n[Child](./Plan/Child.md)\n");
  });

  test("something in the block by now stays, and the card goes after it", async () => {
    const { asked, answer } = asking();
    await choosePage("Plan.md");
    await expect.poll(() => asked).toEqual(["Plan.md"]);
    const { from } = view().state.selection;
    view().dispatch(view().state.tr.insertText("Typed", from));
    answer(CHILD);
    await expect.poll(() => titles()).toEqual(["Child"]);
    expect(await closeAndRead("Plan.md")).toBe("Plan.\n\nTyped\n\n[Child](./Plan/Child.md)\n");
  });

  test("it is the person's edit however long the question took", async () => {
    const { asked, answer } = asking();
    await choosePage("Plan.md");
    await expect.poll(() => asked).toEqual(["Plan.md"]);
    // Longer than the time a change still counts as following the person's input.
    await new Promise((r) => setTimeout(r, 1700));
    answer(CHILD);
    await expect.poll(() => titles()).toEqual(["Child"]);
    expect(manager.session!.isDirty).toBe(true);
    expect(await closeAndRead("Plan.md")).toBe("Plan.\n\n[Child](./Plan/Child.md)\n");
  });

  test("no answer but null: the page stays as it was before the /", async () => {
    const { asked, answer } = asking();
    await choosePage("Plan.md");
    await expect.poll(() => asked).toEqual(["Plan.md"]);
    answer(null);
    await new Promise((r) => setTimeout(r, 50));
    expect(titles()).toEqual([]);
    expect(await closeAndRead("Plan.md")).toBe("Plan.\n");
  });

  test("a page closed meanwhile takes no card, and the next page isn't touched", async () => {
    const { asked, answer } = asking();
    await choosePage("Plan.md");
    await expect.poll(() => asked).toEqual(["Plan.md"]);
    await openPage("Around.md");
    // Its editor is gone by then (PageSession.destroy takes it down after 100 ms).
    await new Promise((r) => setTimeout(r, 200));
    answer(CHILD);
    await new Promise((r) => setTimeout(r, 50));
    expect(await ws.read("Plan.md")).toBe(FILES["Plan.md"]);
    expect(await closeAndRead("Around.md")).toBe(AROUND);
  });
});

test("without the app's page operations the menu doesn't offer Page", async () => {
  await openPage("Plan.md");
  await userEvent.click(editor().querySelector("p")!);
  await userEvent.keyboard("{Enter}/");
  const menu = () => container.querySelector(".milkdown-slash-menu");
  await expect.poll(() => menu()?.getAttribute("data-show")).toBe("true");
  const labels = Array.from(menu()!.querySelectorAll(".menu-group li")).map((li) => li.textContent?.trim());
  expect(labels).toContain("Table");
  expect(labels).not.toContain("Page");
  await userEvent.keyboard("{Escape}{Backspace}{Backspace}");
  expect(await closeAndRead("Plan.md")).toBe("Plan.\n");
});
