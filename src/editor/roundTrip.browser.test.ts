// Phase 2 check: every fixture goes file -> real Crepe -> file through the
// same code the app uses (PageSession: split, editor, serialize, compose).
// There is a fixture per syntax in FORMAT.md, plus a mixed and a Ukrainian one.
// - fixtures/blocks: the app's own style (`-` bullets, `***` dividers, see
//   createCrepe), must come back byte for byte;
// - fixtures/frontmatter: the same, under every frontmatter key in Obsidian's
//   property style. On disk, opening and closing writes nothing, and an edit
//   in the body keeps the frontmatter bytes;
// - fixtures/foreign: other styles, Obsidian's among them, must keep the same
//   content as CommonMark/GFM and Obsidian read it (see sameObsidianContent),
//   and saving again changes nothing.
//
// Expected failures: fixtures/expected-failures.json lists the fixtures the
// app still damages. Each entry names the gap items in docs/format-gaps.md
// behind the damage, the batch of its plan after which the fixture passes,
// and `writes`: what the app writes today, as [original, written]
// replacements applied in order to the body. A listed fixture's check runs
// as an expected failure (test.fails): once the damage is fixed, the suite
// fails until the entry is removed. A second test checks that the listed
// damage is all there is, so new damage to a listed fixture fails too. Every
// fixture that isn't listed must pass.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import gapBatches from "../../fixtures/gap-batches.json";
import expectedFailuresText from "../../fixtures/expected-failures.json?raw";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { composeMarkdownFile, splitMarkdownFile } from "../lib/markdownFile";
import { markdownTree, sameObsidianContent } from "../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import { PageManager } from "./pageManager";
import { syntaxes } from "./syntax";
import { inlineCode } from "./syntax/inlineCode";
import { escapedUrls } from "./syntax/links";
import { writable } from "./syntax/writable";
import { verbatimNode } from "./syntax/verbatim";

/** Fixture texts by their path under fixtures/, e.g. "blocks/table.md". */
const load = (files: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace("../../fixtures/", ""), text as string]));

const native = {
  ...load(import.meta.glob("../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true })),
  ...load(import.meta.glob("../../fixtures/frontmatter/*.md", { query: "?raw", import: "default", eager: true })),
};
const foreign = load(import.meta.glob("../../fixtures/foreign/*.md", { query: "?raw", import: "default", eager: true }));

interface ExpectedFailure {
  gaps: number[];
  batch: number;
  writes: [original: string, written: string][];
}

const expectedFailures: Record<string, ExpectedFailure> = JSON.parse(expectedFailuresText);

/** Gap item → the batch of work that fixes it. */
const batchOf = new Map(Object.entries(gapBatches.batchOf).map(([gap, batch]) => [Number(gap), batch]));

/**
 * What the app writes today for a listed fixture (see the top of the file).
 * The replacements apply to the body; the editor never sees the frontmatter.
 */
function today(path: string, original: string): string {
  const { bom, frontmatter, body } = splitMarkdownFile(original);
  const written = expectedFailures[path].writes.reduce((text, [from, to]) => {
    expect(text, `${path}: ${JSON.stringify(from)} in "writes" isn't in the body`).toContain(from);
    // A function, so `$` in the replacement is taken literally.
    return text.replaceAll(from, () => to);
  }, body);
  return bom + frontmatter + written;
}

const unlisted = (files: Record<string, string>) => Object.entries(files).filter(([path]) => !(path in expectedFailures));
const listed = (files: Record<string, string>) => Object.entries(files).filter(([path]) => path in expectedFailures);
/** [test name, path, original] for a listed fixture's expected failure. */
const named = ([path, original]: [string, string]) => {
  const { gaps, batch } = expectedFailures[path];
  return [`${path} (expected failure: gap ${gaps.join(", ")}, batch ${batch})`, path, original];
};

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeAll(async () => {
  ws = await createTestWorkspace({ ...native, ...foreign });
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterAll(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** What saving the page right after opening it would write. */
async function roundTrip(path: string, original: string): Promise<string> {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
  return composeMarkdownFile(splitMarkdownFile(original), manager.session!.currentMarkdown());
}

test("the mixed and Ukrainian fixtures are there", () => {
  expect(Object.keys(native)).toEqual(expect.arrayContaining(["blocks/mixed.md", "blocks/ukrainian.md"]));
});

// Fixtures are found by glob, so this list is what keeps a FORMAT.md syntax
// from quietly losing its fixture (or a fixture its syntax).
const formatSyntax: [syntax: string, fixture: string, pattern: RegExp][] = [
  ["wikilink", "blocks/wikilink-paragraph.md", /\[\[Brief\]\]/],
  ["wikilink with an alias", "blocks/wikilink-paragraph.md", /\[\[Brief\|[^\]\n]+\]\]/],
  ["wikilink embed", "blocks/wikilink-paragraph.md", /!\[\[photo\.png\|300\]\]/],
  ["subpage card", "blocks/subpage-card.md", /^\[[^\]\n]+\]\([^)\n]+\.md\)$/m],
  ["subpage card from a wikilink", "blocks/subpage-card-wikilink.md", /^\[\[[^\]\n]+\]\]$/m],
  ["subpage card in a quote", "blocks/subpage-card.md", /^> \[[^\]\n]+\]\([^)\n]+\.md\)$/m],
  ["lone wikilink in a quote", "blocks/subpage-card-wikilink.md", /^> \[\[[^\]\n]+\]\]$/m],
  ["subpage cards in a callout", "blocks/subpage-card-in-callout.md", /^> \[!note\] [^]*^> \[Brief\]\([^)\n]+\)$[^]*^> > \[\*\*/m],
  ["checkbox todo and done", "blocks/checklist-statuses.md", /^- \[ \] [^\n]+\n- \[x\] /m],
  ["checkbox in progress", "blocks/checklist-statuses.md", /^- \[\/\] /m],
  ["checkbox cancelled", "blocks/checklist-statuses.md", /^- \[-\] /m],
  ["image width", "blocks/image-width.md", /!\[photo\|300\]\(/],
  ["image in _assets", "blocks/image-assets.md", /\]\(Client%20A\/_assets\//],
  ["embed", "blocks/embed.md", /^!\[\]\(https:\/\/www\.youtube\.com\//m],
  ["highlight", "blocks/highlight.md", /==highlighted text==/],
  ["colored text", "blocks/mark.md", /<mark class="blue">/],
  ["margin comment", "blocks/comment.md", /%%an inline comment%%/],
  ["date", "blocks/date.md", /@2026-10-24/],
  ["<br> in a table cell", "blocks/table-br.md", /^\|.*<br>.*\|$/m],
  ["math", "blocks/math-inline.md", /\$E = mc\^2\$/],
  ["math block", "blocks/math-block.md", /^\$\$\n/m],
  ["card callout, open", "blocks/callout-types.md", /^> \[!card\]\+ /m],
  ["toggle callout, closed", "blocks/callout-types.md", /^> \[!toggle\]- /m],
  ["colored block", "blocks/callout-colors.md", /^> \[!block\|amber\]$/m],
  ["every callout color", "blocks/callout-colors.md", /\|blue\][^]*\|green\][^]*\|amber\][^]*\|red\][^]*\|purple\][^]*\|gray\]/],
  ["columns", "blocks/callout-columns.md", /^> \[!columns\]$[^]*^> > \[!col\]$/m],
  ["photo grid", "blocks/callout-gallery.md", /^> \[!gallery\]\n> !\[/m],
  ["callouts three deep", "blocks/callout-nesting.md", /^> > > \[!/m],
  ["card > toggle > block, columns in a card, a photo grid in a toggle, a toggle in a column", "blocks/callout-nesting-kinds.md", /^> \[!card\|blue\]\+ [^]*^> > \[!toggle\]- [^]*^> > > \[!block\|amber\]$[^]*^> > \[!columns\]$[^]*^> > > \[!col\]$[^]*^> > \[!gallery\]$[^]*^> > > \[!toggle\]- /m],
  ["three columns", "blocks/callout-columns-three.md", /^> \[!columns\]$(?:[^]*^> > \[!col\]$){3}/m],
  ["columns holding text, a list, tasks, code, an image and a card", "blocks/callout-columns-content.md", /^> \[!columns\]\n> \S[^]*^> > - [^]*^> > - \[\/\] [^]*^> > ```[^]*^> > !\[[^]*^> > > \[!card/m],
  ["photo grid: lines with no blank between, |300, an embed; blank lines; one image", "blocks/callout-gallery-forms.md", /^> \[!gallery\]\n> !\[\]\([^)]+\)\n> !\[photo\|300\]\([^)]+\)\n> !\[\[three\.jpg\]\]$[^]*^> \[!gallery\]\n>\n> !\[[^]*^> \[!gallery\]\n> !\[[^\n]+\n?(?![^])/m],
  ["odd callout markers", "blocks/callout-markers-odd.md", /^> \[!CARD\|Blue\]\+ [^]*^> \[!card\|blue\|x\] [^]*^> \[!card\|\] [^]*^> \[!card\\\|blue\] [^]*^> \[!xyz\] [^]*^> \[!My Type\] /m],
  ["table of contents", "blocks/toc.md", /^> \[!toc\]\+/m],
  ["frontmatter keys", "frontmatter/properties.md", /^title: [^]*^icon: [^]*^cover: [^]*^cover-y: [^]*^width: [^]*^order:\n  - [^]*^view: [^]*^group-by: /m],
];

test.each(formatSyntax)("FORMAT.md syntax %s has a fixture", (_syntax, path, pattern) => {
  const text = native[path] ?? foreign[path];
  expect(text, `${path} is missing`).toBeDefined();
  expect(text).toMatch(pattern);
});

// One test for all entries, so the list may be empty.
test("every expected failure names a fixture, its gaps and what the app writes today", () => {
  for (const [path, { gaps, batch, writes }] of Object.entries(expectedFailures)) {
    expect(path in native || path in foreign, `${path}: not a fixture`).toBe(true);
    expect(gaps.length, `${path}: gaps`).toBeGreaterThan(0);
    for (const gap of gaps) expect(batchOf.has(gap), `${path}: gap ${gap} isn't in fixtures/gap-batches.json`).toBe(true);
    expect(batch, `${path}: the last batch its gaps are fixed in`).toBe(Math.max(...gaps.map((gap) => batchOf.get(gap)!)));
    expect(writes.length, `${path}: writes`).toBeGreaterThan(0);
    for (const pair of writes) expect(pair.map((s) => typeof s), `${path}: writes`).toEqual(["string", "string"]);
  }
});

describe("native style comes back byte for byte", () => {
  test.each(unlisted(native))("%s", async (path, original) => {
    expect(await roundTrip(path, original)).toBe(original);
  });

  test.fails.each(listed(native).map(named))("%s", async (_name, path, original) => {
    expect(await roundTrip(path, original)).toBe(original);
  });

  test.each(listed(native))("%s: the listed damage is all there is", async (path, original) => {
    expect(await roundTrip(path, original)).toBe(today(path, original));
  });
});

// blocks/syntax-interactions.md puts the syntax modules together, so each
// one must be needed there: without it the fixture comes back changed, or its
// cases there test nothing. A module is taken out by what reads and writes
// its syntax (remark steps, handlers, escaping, configs); its editor plugins
// stay, as Crepe's toolbar needs the highlight mark. verbatim is the tool the
// others keep their source with, not a syntax. Code spans (inlineCode.ts)
// change only what is written after an edit next to one (BB-03), so "a code
// span over lines" below is their test instead; writable.ts puts right only what
// an edit leaves, and its tests are test/attackSave/known.browser.test.ts. A URL with an escape in it
// (escapedUrls, BB-07) is text on screen; without that step the link keeps
// its source (links.ts, gap 55), so the bytes come back the same either way:
// "typed in …, saved and reopened" in syntax.browser.test.ts is its test.
describe("blocks/syntax-interactions.md needs every syntax module", () => {
  const path = "blocks/syntax-interactions.md";
  const modules = syntaxes.filter((syntax) => syntax !== verbatimNode && syntax !== inlineCode && syntax !== escapedUrls && syntax !== writable);

  test.each(modules.map((syntax) => [syntax.name, syntax] as const))("%s", async (_name, syntax) => {
    const index = syntaxes.indexOf(syntax);
    await manager.closeCurrent();
    syntaxes[index] = { name: syntax.name, milkdown: syntax.milkdown };
    try {
      expect(await roundTrip(path, native[path])).not.toBe(native[path]);
    } finally {
      syntaxes[index] = syntax;
      await manager.closeCurrent();
    }
  });
});

// What the app writes in these places must not read back as something else.
// `---` would be a cleaner divider, and a bare `-` an empty item, but both
// would right below text; the app writes `***` and there `- <br />`, which don't.
describe("dividers and empty items read back as written", () => {
  type Tree = { type: string; children?: Tree[] };
  const types = (nodes: Tree[] = []) => nodes.map((n) => n.type);
  const listItems = (written: string) => {
    const [list] = markdownTree(written).children as Tree[];
    return list.children!.map((item) => types(item.children));
  };

  test("a page that starts with a divider and has another isn't read as frontmatter", async () => {
    const path = "blocks/divider-at-top.md";
    const written = await roundTrip(path, native[path]);
    expect(splitMarkdownFile(written).frontmatter).toBe("");
    expect(types(markdownTree(written).children)).toEqual(["thematicBreak", "paragraph", "thematicBreak", "paragraph"]);
  });

  test("a divider right after text in a tight list item doesn't turn the text into a heading", async () => {
    const path = "blocks/divider-in-list.md";
    expect(listItems(await roundTrip(path, native[path]))).toEqual([["paragraph", "thematicBreak"], ["paragraph"]]);
  });

  test("an empty item right after text in a tight list item doesn't either", async () => {
    const path = "blocks/empty-item-in-list.md";
    expect(listItems(await roundTrip(path, native[path]))).toEqual([["paragraph", "list"], ["paragraph"]]);
  });

  // BB-05: an empty item is written as a bare marker, as files have them,
  // except where a bare marker would be read with the text right above it
  // (`- a⏎  -` is a heading): there it keeps Milkdown's `<br />`.
  describe("an empty item the person makes", () => {
    /** Opens a page holding `- a⏎- b`, presses `keys` at the end of `a`, and gives back what it writes. */
    const typed = async (keys: string) => {
      await ws.writeOutside("blocks/typed-empty-item.md", "- a\n- b\n");
      expect(await manager.open("blocks/typed-empty-item.md")).toBe(true);
      const view = manager.session!.view!;
      view.focus();
      // The first item's paragraph: list (0) > item (1) > paragraph (2) > its text (3), after `a`.
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
      await userEvent.keyboard(keys);
      const written = manager.session!.currentMarkdown();
      expect(await manager.closeCurrent()).toBe(true);
      return written;
    };

    test("between two items is written bare and reads back as an empty item", async () => {
      const written = await typed("{Enter}");
      expect(written).toBe("- a\n-\n- b\n");
      expect(listItems(written)).toEqual([["paragraph"], [], ["paragraph"]]);
    });

    test("right below the text of a tight item keeps its <br />", async () => {
      const written = await typed("{Enter}{Tab}");
      expect(written).toBe("- a\n  - <br />\n- b\n");
      expect(listItems(written)).toEqual([["paragraph", "list"], ["paragraph"]]);
    });

    // `- - -` alone on a line is a divider, not three lists; the serializer
    // gives the third list another marker.
    test("after two other markers on its line doesn't make a divider", async () => {
      await ws.writeOutside("blocks/typed-empty-item.md", "- - - a\n");
      expect(await manager.open("blocks/typed-empty-item.md")).toBe(true);
      const view = manager.session!.view!;
      view.focus();
      view.dispatch(view.state.tr.setSelection(Selection.findFrom(view.state.doc.resolve(view.state.doc.firstChild!.nodeSize), -1, true)!));
      await userEvent.keyboard("{Backspace}");
      const written = manager.session!.currentMarkdown();
      expect(await manager.closeCurrent()).toBe(true);
      expect(written).toBe("- - *\n");
      const [outer] = markdownTree(written).children as Tree[];
      expect(outer.type).toBe("list");
      expect(types(outer.children![0].children)).toEqual(["list"]);
      expect(types((outer.children![0].children![0] as Tree).children![0].children)).toEqual(["list"]);
    });
  });
});

// Tables (syntax/tables.ts): an edit makes the editor's table rectangular,
// which must not show hidden cells or add a row the file didn't have.
describe("a table typed into", () => {
  const typedAtEnd = async (text: string, keys: string) => {
    await ws.writeOutside("blocks/typed-table.md", text);
    expect(await manager.open("blocks/typed-table.md")).toBe(true);
    const view = manager.session!.view!;
    view.focus();
    // The end of the table's last cell.
    const doc = view.state.doc;
    view.dispatch(view.state.tr.setSelection(Selection.findFrom(doc.resolve(doc.firstChild!.nodeSize), -1, true)!));
    await userEvent.keyboard(keys);
    const written = manager.session!.currentMarkdown();
    expect(await manager.closeCurrent()).toBe(true);
    return written;
  };

  test("keeps a row's cells past the header's hidden (BB-06)", async () => {
    expect(await typedAtEnd("| a | b |\n| - | - |\n| c |\n| d | e | f |\n", "x")).toBe("| a | b  |\n| - | -- |\n| c |    |\n| d | ex | f |\n");
  });

  test("with only a header gets no empty row", async () => {
    expect(await typedAtEnd("| a | b |\n| - | - |\n", "x")).toBe("| a | bx |\n| - | -- |\n");
  });

  test("copied and pasted inside the editor keeps the hidden cells", async () => {
    await ws.writeOutside("blocks/typed-table.md", "| a | b |\n| - | - |\n| d | e | f |\n\nEnd\n");
    expect(await manager.open("blocks/typed-table.md")).toBe(true);
    const view = manager.session!.view!;
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.firstChild!.nodeSize));
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.pasteHTML(dom.innerHTML);
    const written = manager.session!.currentMarkdown();
    expect(await manager.closeCurrent()).toBe(true);
    expect(written.match(/\| d +\| e +\| f \|/g)).toHaveLength(2);
  });
});

// BB-03 (syntax/inlineCode.ts): a code span's line endings are spaces in
// the editor, and it is written over the same lines while its text stays.
describe("a code span over lines", () => {
  /** Opens a page holding `text`, types `keys` after the `at`th character of its paragraph, and gives back what it writes. */
  const typedAt = async (text: string, at: number, keys: string) => {
    await ws.writeOutside("blocks/typed-code-span.md", text);
    expect(await manager.open("blocks/typed-code-span.md")).toBe(true);
    const view = manager.session!.view!;
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + at)));
    await userEvent.keyboard(keys);
    const written = manager.session!.currentMarkdown();
    expect(await manager.closeCurrent()).toBe(true);
    return written;
  };

  test("keeps its lines when the text after it is typed into", async () => {
    expect(await typedAt("a `b\nc  \nd` e\n", "a b c   d e".length, "x")).toBe("a `b\nc  \nd` ex\n");
  });

  test("keeps all its text, as one code span, when it is typed into", async () => {
    expect(await typedAt("a `b\nc` d\n", "a b".length, "x")).toBe("a `bx c` d\n");
  });

  // An ATX heading or a table cell is one line: a code span's line ending
  // there would end it (`### \`a⏎b\` c` is a heading `` `a `` and a
  // paragraph). There it is written on one line, which reads the same.
  // A level 1 or 2 heading is written setext, which can take it.
  describe("in a block that is one line", () => {
    type Tree = { type: string; value?: string; children?: Tree[] };
    const toText = (node: Tree): string => node.value ?? (node.children ?? []).map(toText).join("");
    /** The place right after the first `text` in the document. */
    const after = (doc: ProseNode, text: string) => {
      let at = -1;
      doc.descendants((node, pos) => {
        const i = node.isText && at < 0 ? node.text!.indexOf(text) : -1;
        if (i >= 0) at = pos + i + text.length;
      });
      expect(at).toBeGreaterThan(0);
      return at;
    };
    /** The blocks a written page holds: a table by its row count, any other block by its type and text. */
    const blocks = (written: string) =>
      (markdownTree(written).children as Tree[]).map((block) =>
        block.type === "table" ? `table:${block.children!.length}` : `${block.type}:${toText(block)}`,
      );

    test("typed into a level 3 heading (### ) is written on one line", async () => {
      const written = await typedAt("`a\nb` c\n", 0, "### ");
      expect(written).toBe("### `a b` c\n");
      expect(blocks(written)).toEqual(["heading:a b c"]);
    });

    test("made a level 4 to 6 heading is written on one line", async () => {
      await ws.writeOutside("blocks/typed-code-span.md", "`a\nb` c\n");
      expect(await manager.open("blocks/typed-code-span.md")).toBe(true);
      const view = manager.session!.view!;
      const written: string[] = [];
      for (const level of [4, 5, 6]) {
        view.dispatch(view.state.tr.setNodeMarkup(0, view.state.schema.nodes.heading, { level }));
        written.push(manager.session!.currentMarkdown());
      }
      expect(await manager.closeCurrent()).toBe(true);
      expect(written).toEqual(["#### `a b` c\n", "##### `a b` c\n", "###### `a b` c\n"]);
    });

    test("joined to a level 3 heading by Backspace is written on one line", async () => {
      await ws.writeOutside("blocks/typed-code-span.md", "### Title\n\n`a\nb` c\n");
      expect(await manager.open("blocks/typed-code-span.md")).toBe(true);
      const view = manager.session!.view!;
      view.focus();
      // The second block's start: after the heading (its text and two tokens), inside the paragraph.
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.firstChild!.nodeSize + 1)));
      await userEvent.keyboard("{Backspace}");
      const written = manager.session!.currentMarkdown();
      expect(await manager.closeCurrent()).toBe(true);
      expect(written).toBe("### Title`a b` c\n");
      expect(blocks(written)).toEqual(["heading:Titlea b c"]);
    });

    test("moved into a table cell is written on one line, and the row stays one row", async () => {
      await ws.writeOutside("blocks/typed-code-span.md", "`a\nb` c\n\n| x |\n| - |\n| y |\n");
      expect(await manager.open("blocks/typed-code-span.md")).toBe(true);
      const view = manager.session!.view!;
      // A drag inside the editor moves the slice itself, marks and their attributes too (a paste goes through the DOM).
      const doc = view.state.doc;
      view.dispatch(view.state.tr.insert(after(doc, "y"), doc.firstChild!.content).delete(0, doc.firstChild!.nodeSize));
      const written = manager.session!.currentMarkdown();
      expect(await manager.closeCurrent()).toBe(true);
      expect(written).toBe("| x        |\n| -------- |\n| y`a b` c |\n");
      expect(blocks(written)).toEqual(["table:2"]);
    });

    test("a `|` in a code span in a cell is still escaped after an edit", async () => {
      await ws.writeOutside("blocks/typed-code-span.md", "| x |\n| - |\n| `a\\|b` |\n");
      expect(await manager.open("blocks/typed-code-span.md")).toBe(true);
      const view = manager.session!.view!;
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, after(view.state.doc, "a|b"))));
      await userEvent.keyboard("!");
      const written = manager.session!.currentMarkdown();
      expect(await manager.closeCurrent()).toBe(true);
      expect(written).toBe("| x       |\n| ------- |\n| `a\\|b`! |\n");
    });
  });
});

// Gap 54: an item that starts with a block keeps no `<br />` in front of it
// (the fixture blocks/list-item-leading-block.md); the empty line the editor
// shows above the block is still there to type on.
test("an item that starts with a quote: text typed on the line above it is saved before the quote", async () => {
  const path = "blocks/list-item-leading-block.md";
  expect(await manager.open(path)).toBe(true);
  const view = manager.session!.view!;
  view.focus();
  // The first item's empty first line: list (0) > item (1) > paragraph (2) > its text (3).
  expect(view.state.doc.firstChild!.firstChild!.firstChild!.type.name).toBe("paragraph");
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
  await userEvent.keyboard("x");
  expect(manager.session!.currentMarkdown()).toBe(native[path].replace("- > A quote", "- x\n  > A quote"));
  expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside(path, native[path]);
});

// Gap 57: a code block after an item's text can be typed into, and the rest
// of the list stays as it was.
test("a code block inside a list item: text typed into it is saved in its place", async () => {
  const path = "blocks/code-in-list.md";
  expect(await manager.open(path)).toBe(true);
  const line = Array.from(container.querySelectorAll<HTMLElement>(".cm-line")).find((l) => l.textContent === "print(1)")!;
  await userEvent.click(line);
  await userEvent.keyboard("{End}");
  await userEvent.keyboard("  # nested");
  await expect.poll(() => manager.session!.currentMarkdown()).toBe(
    native[path].replace("    print(1)\n", "    print(1)  # nested\n"),
  );
  expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside(path, native[path]);
});

describe("frontmatter on disk", () => {
  const files = Object.entries(native).filter(([path]) => path.startsWith("frontmatter/"));
  const writesTo = (path: string) => ws.writes().filter((call) => call.args.path === path);

  test("one of them has CRLF line endings", () => {
    const crlf = native["frontmatter/properties-crlf.md"];
    expect(crlf).toContain("\r\n");
    expect(crlf.replaceAll("\r\n", "")).not.toContain("\n");
  });

  test.each(files)("%s: opening and closing writes nothing", async (path) => {
    const before = await ws.snapshot(path);
    const treeBefore = await ws.tree();
    const writesBefore = writesTo(path).length;
    expect(await manager.open(path)).toBe(true);
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo(path)).toHaveLength(writesBefore);
    expect(await ws.snapshot(path)).toEqual(before);
    expect(await ws.tree()).toEqual(treeBefore);
  });

  test.each(files)("%s: an edit in the body keeps the frontmatter bytes", async (path, original) => {
    const writesBefore = writesTo(path).length;
    expect(await manager.open(path)).toBe(true);
    const paragraph = container.querySelector<HTMLElement>(".ProseMirror p")!;
    const text = paragraph.textContent!;
    const box = paragraph.getBoundingClientRect();
    // Clicking at the right end of a one-line paragraph puts the caret at its end.
    await userEvent.click(paragraph, { position: { x: box.width - 2, y: box.height / 2 } });
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(writesTo(path)).toHaveLength(writesBefore + 1);

    const saved = await ws.read(path);
    expect(splitMarkdownFile(saved).frontmatter).toBe(splitMarkdownFile(original).frontmatter);
    expect(saved).toBe(original.replace(text, `${text}!`));
    await ws.writeOutside(path, original);
  });
});

describe("foreign style keeps its content", () => {
  test.each(unlisted(foreign))("%s", async (path, original) => {
    expect(sameObsidianContent(original, await roundTrip(path, original))).toBeNull();
  });

  test.fails.each(listed(foreign).map(named))("%s", async (_name, path, original) => {
    expect(sameObsidianContent(original, await roundTrip(path, original))).toBeNull();
  });

  test.each(listed(foreign))("%s: the listed damage is all there is", async (path, original) => {
    expect(sameObsidianContent(today(path, original), await roundTrip(path, original))).toBeNull();
  });

  test.each(Object.entries(foreign))("%s is stable after the first save", async (path, original) => {
    const once = await roundTrip(path, original);
    await ws.writeOutside(path, once);
    await manager.closeCurrent();
    expect(await roundTrip(path, once)).toBe(once);
  });
});
