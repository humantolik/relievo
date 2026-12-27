// Typing in every callout of every callout fixture (WebKit, real key presses).
// The round trip only opens and saves; ProseMirror reads the page back around
// typed text, and plugins answer an edit with changes of their own
// (.claude/rules/editor.md), so each place a person types in a callout is
// typed into: the end of each title (right after the marker when it is
// empty), the end of each callout's last body block, and the end of each line
// of a photo grid. Columns are callouts too (`[!col]`), so each column gets
// both. After the page is closed, the file must be the original with the
// token at exactly those places, byte for byte: the same bytes as the token
// put into the document there, and the original once the tokens are taken
// out again.
//
// A last body block that is a code block (CodeMirror's own editor) or in a
// table (typing re-pads the whole table) isn't typed into here; neither is an
// image block, which takes no text. A last block that is a callout has its own
// places.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../../lib/api";
import { composeMarkdownFile, splitMarkdownFile } from "../../lib/markdownFile";
import { createTestWorkspace, type TestWorkspace } from "../../test/workspace";
import { PageManager } from "../pageManager";
import { forEachCallout, readCallout, type Callout } from "./find";
import { gridAround } from "./gridWords";

/** Fixture texts by their path under fixtures/, e.g. "blocks/callout-types.md". */
const load = (files: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace("../../../fixtures/", ""), text as string]));

const native = {
  ...load(import.meta.glob("../../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true })),
  ...load(import.meta.glob("../../../fixtures/frontmatter/*.md", { query: "?raw", import: "default", eager: true })),
};

/** A line that starts a callout: quote markers (inside list items too), then `[!`. */
const CALLOUT_LINE = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:>[ \t]?)+\[!/m;
const fixtures = Object.entries(native).filter(([, text]) => CALLOUT_LINE.test(text));
/** How many callouts the source starts, read from its lines rather than by find.ts. */
const markerLines = (text: string) => text.match(new RegExp(CALLOUT_LINE.source, "gm"))?.length ?? 0;

/** What is typed: a space first, so a title typed right after its marker keeps it a callout for Obsidian. */
const TOKEN = " Zq";

/** What typing changes besides the token, as [original, written] replacements in the original. */
const TYPED_REWRITES: Record<string, [string, string][]> = {
  // What is typed right after raw HTML or a `$$` block goes to a line of its own (syntax/writable.ts).
  "blocks/callout-header-tight.md": [["> <div>x</div>\n", "> <div>x</div>\n>\n>\n"]],
  "blocks/syntax-interactions.md": [["> $$\n> - a \\\\ b\n> $$\n", "> $$\n> - a \\\\ b\n> $$\n>\n>\n"]],
};

interface Place {
  pos: number;
  what: string;
}

/** Where a callout's last body block ends, or null when there's none to type at the end of. */
function lastBodyEnd(callout: Callout): number | null {
  const { node: quote, pos, header, bodyFrom, headerEnd } = callout;
  let node = quote.lastChild!;
  if (node === header) return bodyFrom === null ? null : headerEnd;
  let at = pos + quote.nodeSize - 1 - node.nodeSize;
  while (!node.isTextblock) {
    if (node.isLeaf || node.childCount === 0 || node.type.name === "table" || readCallout(node, at)) return null;
    const last = node.lastChild!;
    at = at + node.nodeSize - 1 - last.nodeSize;
    node = last;
  }
  return node.type.name === "code_block" ? null : at + node.nodeSize - 1;
}

/** Where each line of a photo grid's header ends: right after an image or embed that ends its line. */
function galleryLineEnds(callout: Callout): number[] {
  const ends: number[] = [];
  const { header, headerPos } = callout;
  header.forEach((child, offset, index) => {
    const next = index + 1 < header.childCount ? header.child(index + 1) : null;
    const image = child.type.name === "image" || child.type.name === "wikilink";
    if (image && (!next || next.type.name === "hardbreak")) ends.push(headerPos + 1 + offset + child.nodeSize);
  });
  return ends;
}

/** How many callouts find.ts sees in `doc`. */
function calloutCount(doc: ProseNode): number {
  let n = 0;
  forEachCallout(doc, () => n++);
  return n;
}

/** Every place typed at in `doc`, the last first (so typing never moves a place still to come). */
function places(doc: ProseNode): Place[] {
  const found = new Map<number, string>();
  let n = 0;
  forEachCallout(doc, (callout) => {
    const name = `callout ${++n} (${callout.marker.attrs.source as string})`;
    const add = (pos: number | null, what: string) => pos !== null && !found.has(pos) && found.set(pos, `${what} of ${name}`);
    add(callout.titleTo, "the title");
    add(lastBodyEnd(callout), "the last body block");
    if (callout.parsed.type === "gallery") for (const end of galleryLineEnds(callout)) add(end, "a photo grid line");
  });
  // (Among a grid's photos nothing is typed: it goes below. gridWords.browser.test.ts.)
  const typed = [...found].filter(([pos]) => gridAround(doc, TextSelection.create(doc, pos)) === null);
  return typed.map(([pos, what]) => ({ pos, what })).sort((a, b) => b.pos - a.pos);
}

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeAll(async () => {
  ws = await createTestWorkspace(Object.fromEntries(fixtures));
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterAll(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

test("every callout fixture is here, the new ones of Phase 4 among them", () => {
  const paths = fixtures.map(([path]) => path);
  for (const name of ["types", "colors", "columns", "gallery", "nesting", "nesting-kinds", "columns-three", "columns-content", "gallery-forms", "markers-odd"]) {
    expect(paths).toContain(`blocks/callout-${name}.md`);
  }
  expect(paths).toContain("blocks/subpage-card-in-callout.md");
  for (const [path, text] of fixtures) expect(text, path).not.toContain(TOKEN.trim());
});

describe("typed in every callout, the file keeps every other byte", () => {
  test.each(fixtures)("%s", async (path, original) => {
    // What the document says with the token at each place.
    expect(await manager.open(path)).toBe(true);
    let view = manager.session!.view!;
    // Every callout the file starts is one the places come from.
    expect(calloutCount(view.state.doc), "callouts found").toBe(markerLines(original));
    const targets = places(view.state.doc);
    const tr = view.state.tr;
    for (const { pos } of targets) tr.insertText(TOKEN, pos);
    view.dispatch(tr);
    const expected = composeMarkdownFile(splitMarkdownFile(original), manager.session!.currentMarkdown());
    expect(await manager.closeCurrent()).toBe(true);
    await ws.writeOutside(path, original);
    const rewritten = (TYPED_REWRITES[path] ?? []).reduce((text, [from, to]) => {
      expect(text, `${path}: ${JSON.stringify(from)}`).toContain(from);
      return text.replace(from, () => to);
    }, original);
    expect(expected.split(TOKEN).join("")).toBe(rewritten);

    // The same, typed with real keys.
    expect(await manager.open(path)).toBe(true);
    view = manager.session!.view!;
    expect(places(view.state.doc)).toEqual(targets);
    for (const { pos, what } of targets) {
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
      expect(view.state.selection.$from.parent.inlineContent, what).toBe(true);
      expect(view.state.selection.from, what).toBe(pos);
      await userEvent.keyboard(TOKEN);
    }
    expect(await manager.closeCurrent()).toBe(true);
    const written = await ws.read(path);
    await ws.writeOutside(path, original);
    expect(written.split(TOKEN)).toHaveLength(targets.length + 1);
    expect(written).toBe(expected);
  });
});
