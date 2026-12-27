// The DOM contract of index.ts in the real editor (WebKit): which quotes are
// callouts, the attributes and classes they get, and that drawing them
// never changes the document or writes the file.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { calloutAttrsKey } from "./attrs";
import { calloutsAround, forEachCallout, type Callout } from "./find";
import { withFold } from "./marker";

const PAGE = [
  "> [!CARD|Blue]+ A *styled* title",
  "> Body line.",
  "",
  "> [!note]",
  "> Body.",
  "",
  "> A plain quote.",
  "",
  "> \\[!note] Escaped, so not a callout",
  "",
  "> [!note]x Obsidian needs a space after the marker",
  "",
  "> [!]",
  "",
  "- > [!tip]- In a list item",
  "  > Body.",
  "",
  "> [!card]+ Outer",
  ">",
  "> > [!block|amber]",
  "> > Inner.",
  "",
  "> [!tip] View side-by-side  ",
  "> Body right below",
  "",
  "> [!note]- Title\\",
  "> Body",
  "",
  "> [!info] A setext title",
  "> ---",
  "",
  "> [!card|] Empty meta",
  "",
].join("\n");

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": PAGE });
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  expect(await manager.open("Page.md")).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const view = () => manager.session!.view!;
const quotes = () => Array.from(container.querySelectorAll<HTMLElement>(".ProseMirror blockquote"));
const callout = (type: string) => container.querySelector<HTMLElement>(`blockquote.callout[data-callout="${type}"]`)!;
/** A header's title: the text of its `.callout-title` pieces. */
const title = (header: Element) => Array.from(header.querySelectorAll(".callout-title"), (piece) => piece.textContent).join("");
/** Every callout in the open page, in document order. */
const all = () => {
  const found: Callout[] = [];
  forEachCallout(view().state.doc, (c) => found.push(c));
  return found;
};
const attributesOf = (quote: HTMLElement) => ({
  callout: quote.classList.contains("callout"),
  collapsible: quote.classList.contains("is-collapsible"),
  ...Object.fromEntries(Array.from(quote.attributes, (a) => [a.name, a.value]).filter(([name]) => name.startsWith("data-callout"))),
});

describe("which quotes are callouts", () => {
  test("every callout's quote gets Obsidian's attributes, and only callouts", () => {
    expect(quotes().map(attributesOf)).toEqual([
      { callout: true, collapsible: true, "data-callout": "card", "data-callout-metadata": "Blue", "data-callout-fold": "+" },
      { callout: true, collapsible: false, "data-callout": "note" },
      { callout: false, collapsible: false },
      { callout: false, collapsible: false },
      { callout: false, collapsible: false },
      { callout: false, collapsible: false },
      { callout: true, collapsible: true, "data-callout": "tip", "data-callout-fold": "-" },
      { callout: true, collapsible: true, "data-callout": "card", "data-callout-fold": "+" },
      { callout: true, collapsible: false, "data-callout": "block", "data-callout-metadata": "amber" },
      { callout: true, collapsible: false, "data-callout": "tip" },
      { callout: true, collapsible: true, "data-callout": "note", "data-callout-fold": "-" },
      { callout: true, collapsible: false, "data-callout": "info" },
      { callout: true, collapsible: false, "data-callout": "card" },
    ]);
  });

  test("forEachCallout visits them in document order, with how deep each is", () => {
    const seen: [string, number][] = [];
    forEachCallout(view().state.doc, (c) => seen.push([c.parsed.typeRaw, c.depth]));
    expect(seen).toEqual([
      ["CARD", 0],
      ["note", 0],
      ["tip", 0],
      ["card", 0],
      ["block", 1],
      ["tip", 0],
      ["note", 0],
      ["info", 0],
      ["card", 0],
    ]);
  });

  test("calloutsAround gives the callouts a place is in, the outermost first", () => {
    const doc = view().state.doc;
    const inner = all().find((c) => c.parsed.type === "block")!;
    const around = calloutsAround(doc.resolve(inner.bodyFrom! + 1));
    expect(around.map((c) => [c.parsed.typeRaw, c.depth])).toEqual([
      ["card", 0],
      ["block", 1],
    ]);
    expect(calloutsAround(doc.resolve(1))).toHaveLength(1);
    expect(calloutsAround(doc.resolve(0))).toEqual([]);
  });
});

describe("the header and its title", () => {
  test("the title runs from after the marker to the header's first line break, which ends it", () => {
    const header = callout("card").querySelector(":scope > .callout-header")!;
    expect(header.tagName).toBe("P");
    // ProseMirror's own WebKit caret hacks aside, the marker comes first.
    const [first] = Array.from(header.children).filter((child) => !child.matches(".ProseMirror-separator, .ProseMirror-trailingBreak"));
    expect(first.classList.contains("verbatim-callout")).toBe(true);
    expect(title(header)).toBe(" A styled title");
    expect(header.querySelector("em .callout-title, em.callout-title")?.textContent).toBe("styled");
    const end = header.querySelector(".callout-title-end")!;
    expect(end.getAttribute("data-type")).toBe("hardbreak");
    expect(end.getAttribute("data-is-inline")).toBe("true");
    expect(header.querySelectorAll(".callout-title-end")).toHaveLength(1);
    expect(header.textContent).toContain("Body line.");
  });

  test("an empty title has no title piece, but its break still ends it", () => {
    const header = callout("note").querySelector(":scope > .callout-header")!;
    expect(header.querySelector(".callout-title")).toBeNull();
    expect(header.querySelector(".callout-title-end")).not.toBeNull();
  });

  test("a break written with spaces or a backslash ends the title too", () => {
    const tip = quotes().find((q) => q.textContent!.includes("View side-by-side"))!;
    expect(title(tip.querySelector(".callout-header")!)).toBe(" View side-by-side");
    expect(tip.querySelector(".callout-title-end")!.tagName).toBe("BR");
    const note = quotes().find((q) => q.dataset.callout === "note" && q.dataset.calloutFold === "-")!;
    expect(title(note.querySelector(".callout-header")!)).toBe(" Title");
    expect(note.querySelector(".callout-title-end")!.tagName).toBe("BR");
  });

  test("a setext header is a heading with the whole title", () => {
    const header = callout("info").querySelector(":scope > .callout-header")!;
    expect(header.tagName).toBe("H2");
    expect(title(header)).toBe(" A setext title");
    expect(header.querySelector(".callout-title-end")).toBeNull();
  });

  // A span inside the link's `a` made WebKit rebuild the `a` when typing at
  // its end: the link lost its attributes and the text landed after it.
  test("a link in the title is its own `a` with nothing inside it, and typing at its end goes into it", async () => {
    await ws.writeOutside("Link.md", "> [!note] See [the brief](Brief.md)\n> Body\n");
    expect(await manager.open("Link.md")).toBe(true);
    const header = container.querySelector(".callout-header")!;
    const link = header.querySelector("a")!;
    expect(link.textContent).toBe("the brief");
    expect(link.children).toHaveLength(0);
    expect(link.closest(".callout-title")).toBeNull();
    expect(title(header)).toBe(" See ");
    const doc = view().state.doc;
    let end = -1;
    doc.descendants((node, pos) => {
      if (node.isText && node.text === "the brief") end = pos + node.nodeSize;
    });
    view().focus();
    view().dispatch(view().state.tr.setSelection(TextSelection.create(doc, end)));
    await userEvent.keyboard("!");
    expect(manager.session!.currentMarkdown()).toBe("> [!note] See [the brief!](Brief.md)\n> Body\n");
  });

  test("an inline atom in the title gets the class itself, and one after the break doesn't", async () => {
    await ws.writeOutside("Atom.md", "> [!note] See [[Brief]]\n> And [[Plan]]\n");
    expect(await manager.open("Atom.md")).toBe(true);
    const [inTitle, inBody] = Array.from(container.querySelectorAll<HTMLElement>(".callout-header .wikilink"));
    expect(inTitle.dataset.source).toBe("[[Brief]]");
    expect(inTitle.classList.contains("callout-title")).toBe(true);
    expect(inTitle.parentElement!.classList.contains("callout-header")).toBe(true);
    expect(inBody.dataset.source).toBe("[[Plan]]");
    expect(inBody.classList.contains("callout-title")).toBe(false);
  });

  test("only a callout's own header is its header", () => {
    expect(container.querySelectorAll(".callout-header")).toHaveLength(9);
    for (const header of container.querySelectorAll(".callout-header")) {
      expect(header.parentElement!.classList.contains("callout")).toBe(true);
      expect(header.parentElement!.firstElementChild).toBe(header);
    }
  });
});

describe("drawing changes nothing", () => {
  test("opening and closing writes nothing", async () => {
    const writes = ws.writes().length;
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(writes);
    expect(await ws.read("Page.md")).toBe(PAGE);
  });

  test("the decorations are built again only when the document changes", () => {
    const before = calloutAttrsKey.getState(view().state);
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 3)));
    expect(calloutAttrsKey.getState(view().state)).toBe(before);
    view().dispatch(view().state.tr.insertText("x", 3));
    expect(calloutAttrsKey.getState(view().state)).not.toBe(before);
  });

  test("the attributes follow the marker", () => {
    const [card] = all();
    const source = card.marker.attrs.source as string;
    view().dispatch(view().state.tr.setNodeAttribute(card.markerPos, "source", withFold(source, "")));
    expect(attributesOf(quotes()[0])).toEqual({ callout: true, collapsible: false, "data-callout": "card", "data-callout-metadata": "Blue" });
  });
});
