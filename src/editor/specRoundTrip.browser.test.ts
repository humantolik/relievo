// The round trip over Markdown nobody here wrote (gap check 2026-11-17, item
// 8; night run 2026-11-24, step 4): every CommonMark 0.31.2 example and every
// GFM extension example (fixtures/spec/), and, when it was downloaded into
// .cache/ (pnpm test:roundtrip-obsidian-help), the Obsidian Help vault.
//
// Two passes over each file:
// - opened and saved: what saving it would write is compared with
//   sameObsidianContent, as roundTrip.browser.test.ts does for the fixtures;
// - typed into, then saved (black-box BB-03 to BB-10: an edit writes the
//   block it touches again, so some damage shows only then): the caret goes
//   to the end of the page's last block, and in a second run to the end of
//   its first block, a token is typed with real key presses, the page is
//   closed (which saves it), and the file on disk, with the token taken out
//   as the black-box oracle does, is compared the same way. A third run
//   gets there with the keys alone, as a person (and the black box, BB-14)
//   would: the page itself gets the focus (not through ProseMirror), then
//   ⌘↑, ↓ three times, ⌘→ and the token; it must also show on the page.
//
// A save that changes a file's meaning today is listed with what it writes
// ("saved", and the SHA-256 of the whole text): in
// fixtures/spec/known-failures.json for the first pass, in
// fixtures/spec/known-failures-typed.json, by where the token was typed, for
// the second. Such a file must still change its meaning and be written
// exactly that way, so a fix fails it (take it off the list) and so does any
// other change to what it writes (damage that gets worse).
//
// To write both lists again from what the app does now (a newer vault, a fix
// that changes many entries): VITE_RECORD_KNOWN_FAILURES=1 vitest run
// src/editor/specRoundTrip.browser.test.ts. That run passes and rewrites
// the lists; read the diff before committing it.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { NodeSelection, Selection } from "@milkdown/kit/prose/state";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import commonmark from "../../fixtures/spec/commonmark-0.31.2.json";
import gfm from "../../fixtures/spec/gfm-extensions.json";
import knownText from "../../fixtures/spec/known-failures.json?raw";
import knownTypedText from "../../fixtures/spec/known-failures-typed.json?raw";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { composeMarkdownFile, splitMarkdownFile } from "../lib/markdownFile";
import { sameObsidianContent } from "../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const pad = (n: number) => String(n).padStart(4, "0");
const files: Record<string, string> = {};
for (const e of commonmark as { example: number; markdown: string }[]) files[`commonmark/${pad(e.example)}.md`] = e.markdown;
for (const e of gfm as { example: number; markdown: string }[]) files[`gfm/${pad(e.example)}.md`] = e.markdown;
const obsidianHelp = import.meta.glob("../../.cache/obsidian-help/en/**/*.md", { query: "?raw", import: "default", eager: true });
for (const [path, text] of Object.entries(obsidianHelp)) files[path.replace("../../.cache/", "")] = text as string;

interface Known {
  saved: string;
  sha256: string;
}

/** Where the token is typed in the second pass. */
const PLACES = {
  end: "the end of the page",
  first: "the end of the first block",
  walk: "the end of the line that ⌘↑ and three ↓ reach, by the keys alone",
} as const;

/** The keys of the walk: ⌘↑, ↓ three times, ⌘→. */
const WALK = `{Meta>}{ArrowUp}{/Meta}${"{ArrowDown}".repeat(3)}{Meta>}{ArrowRight}{/Meta}`;
type Place = keyof typeof PLACES;

/** By file: what a save changes today, and the SHA-256 of what it writes. */
const known: Record<string, Known> = JSON.parse(knownText);
/** The same after typing, by where the token was typed. */
const knownTyped: Record<Place, Record<string, Known>> = JSON.parse(knownTypedText);

/** What the second pass types: letters only (no Markdown syntax, no input
 * rule), in no file of the corpus, so it can be taken out again. */
const TOKEN = "qztypedzq";

/** Recording run (see the top): the lists are written from what the app does. */
const recording = Boolean(import.meta.env.VITE_RECORD_KNOWN_FAILURES);
const recorded = { saved: {} as Record<string, Known>, typed: { end: {}, first: {}, walk: {} } as Record<Place, Record<string, Known>> };

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A short "… is saved …" for a list entry: whole texts when short, else around the first difference. */
function describeSave(original: string, written: string): string {
  if (original.length + written.length <= 240) return `${JSON.stringify(original)} is saved ${JSON.stringify(written)}`;
  let i = 0;
  while (i < original.length && original[i] === written[i]) i++;
  const from = Math.max(0, i - 30);
  const cut = (s: string) => `${from > 0 ? "…" : ""}${JSON.stringify(s.slice(from, i + 50))}${i + 50 < s.length ? "…" : ""}`;
  return `${cut(original)} is saved ${cut(written)}`;
}

/** The typed copies live in folders of their own, so each is edited once. */
const typedPath = (place: Place, path: string) => `typed-${place}/${path}`;

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeAll(async () => {
  const all = { ...files };
  for (const place of Object.keys(PLACES) as Place[]) {
    for (const [path, text] of Object.entries(files)) all[typedPath(place, path)] = text;
  }
  ws = await createTestWorkspace(all);
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
}, 600_000);

afterAll(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
  if (recording) {
    const sorted = (list: Record<string, Known>) => Object.fromEntries(Object.entries(list).sort(([a], [b]) => (a < b ? -1 : 1)));
    // One entry per line, as the lists are kept.
    const format = (list: Record<string, Known>) => {
      const lines = Object.entries(sorted(list)).map(
        ([path, { saved, sha256 }]) => `  ${JSON.stringify(path)}: {"saved": ${JSON.stringify(saved)}, "sha256": "${sha256}"}`,
      );
      return lines.length ? `{\n${lines.join(",\n")}\n}` : "{}";
    };
    await commands.writeFile("fixtures/spec/known-failures.json", `${format(recorded.saved)}\n`);
    const typed = (Object.keys(PLACES) as Place[]).map((place) => `"${place}": ${format(recorded.typed[place]).replace(/\n/g, "\n  ")}`);
    await commands.writeFile("fixtures/spec/known-failures-typed.json", `{\n  ${typed.join(",\n  ")}\n}\n`);
  }
}, 60_000);

async function written(path: string): Promise<string> {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
  return composeMarkdownFile(splitMarkdownFile(files[path]), manager.session!.currentMarkdown());
}

/** The page's blocks without the empty paragraphs the editor keeps at its end (not written). */
function contentBlocks(doc: ProseNode): { node: ProseNode; pos: number }[] {
  const blocks: { node: ProseNode; pos: number }[] = [];
  doc.forEach((node, pos) => blocks.push({ node, pos }));
  while (blocks.length > 0 && blocks.at(-1)!.node.type.name === "paragraph" && blocks.at(-1)!.node.content.size === 0) blocks.pop();
  return blocks;
}

/** The caret at the end of a block: in its last text, or the block itself
 * selected when it holds no text (an image, a divider). */
function caretAtEnd(doc: ProseNode, block: { node: ProseNode; pos: number }): Selection {
  const end = block.pos + block.node.nodeSize;
  const inside = Selection.findFrom(doc.resolve(end), -1, true);
  if (inside && inside.from > block.pos) return inside;
  if (NodeSelection.isSelectable(block.node)) return NodeSelection.create(doc, block.pos);
  return Selection.near(doc.resolve(end), -1);
}

/** What the second pass saw: the file on disk, and whether the token showed on the page before it was closed. */
interface Typed {
  out: string;
  shown: boolean;
}

/**
 * Types the token at `place` in the copy of `path`, closes the page (which
 * saves it) and gives back the file on disk; null when the page has one
 * block, so the end of its first block is the end of the page.
 */
async function typedAndSaved(place: Place, path: string): Promise<Typed | null> {
  const copy = typedPath(place, path);
  expect(await manager.open(copy)).toBe(true);
  const view = manager.session!.view!;
  if (place === "walk") {
    // As a keyboard or the accessibility focus gives it, and with a moment
    // for it to settle, as a person (or the black box) would take.
    (view.dom as HTMLElement).focus();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await userEvent.keyboard(WALK);
    await userEvent.keyboard(TOKEN);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const shown = (view.dom.textContent ?? "").includes(TOKEN);
    expect(await manager.closeCurrent()).toBe(true);
    return { out: await ws.read(copy), shown };
  }
  const blocks = contentBlocks(view.state.doc);
  if (place === "first" && blocks.length < 2) {
    expect(await manager.closeCurrent()).toBe(true);
    return null;
  }
  view.focus();
  const block = place === "end" ? blocks.at(-1) : blocks[0];
  const selection = block ? caretAtEnd(view.state.doc, block) : Selection.atEnd(view.state.doc);
  view.dispatch(view.state.tr.setSelection(selection));
  await userEvent.keyboard(TOKEN);
  expect(await manager.closeCurrent()).toBe(true);
  return { out: await ws.read(copy), shown: true };
}

/**
 * Null when the typed file keeps the original's meaning with the token
 * taken out, else what differs. As the black-box oracle does, either way of
 * taking it out will do: out of what the file reads as (sameObsidianContent's
 * `typed`), or out of its source, for where the token changes how the rest
 * of its line reads (right after an HTML tag).
 */
function typedChange(original: string, { out: typed, shown }: Typed): string | null {
  if (!shown) return "the typed text doesn't show on the page";
  if (!typed.includes(TOKEN)) return "the typed text isn't in the file";
  const read = sameObsidianContent(original, typed, { typed: TOKEN });
  return read && sameObsidianContent(original, typed.split(TOKEN).join("")) && read;
}

const byGroup = (prefix: string) => Object.keys(files).filter((p) => p.startsWith(prefix));

for (const [group, prefix] of [
  ["CommonMark 0.31.2 examples", "commonmark/"],
  ["GFM extension examples", "gfm/"],
  ["the Obsidian Help vault (downloaded)", "obsidian-help/"],
] as const) {
  const paths = byGroup(prefix);
  describe.skipIf(paths.length === 0)(`${group} keep their meaning when saved`, () => {
    if (recording) {
      test.each(paths)("%s (recording)", async (path) => {
        const out = await written(path);
        if (sameObsidianContent(files[path], out) !== null) {
          recorded.saved[path] = { saved: describeSave(files[path], out), sha256: await sha256(out) };
        }
      });
      return;
    }
    test.each(paths.filter((p) => !(p in known)))("%s", async (path) => {
      expect(sameObsidianContent(files[path], await written(path))).toBeNull();
    });
    test.each(paths.filter((p) => p in known))("%s (known: saved as listed, no other way)", async (path) => {
      const out = await written(path);
      expect(sameObsidianContent(files[path], out), `${path} keeps its meaning now: take it off fixtures/spec/known-failures.json`).not.toBeNull();
      expect(await sha256(out), `${path} is saved otherwise than listed (${known[path].saved}): ${JSON.stringify(out.slice(0, 400))}`).toBe(known[path].sha256);
    });
  });

  for (const place of Object.keys(PLACES) as Place[]) {
    const list = knownTyped[place];
    describe.skipIf(paths.length === 0)(`${group} keep their meaning when typed into at ${PLACES[place]}, then saved`, () => {
      if (recording) {
        test.each(paths)("%s (recording)", async (path) => {
          const typed = await typedAndSaved(place, path);
          if (typed !== null && typedChange(files[path], typed) !== null) {
            const saved = `${typed.shown ? "" : "nothing shows on the page; "}${describeSave(files[path], typed.out)}`;
            recorded.typed[place][path] = { saved, sha256: await sha256(typed.out) };
          }
        });
        return;
      }
      test.each(paths.filter((p) => !(p in list)))("%s", async (path) => {
        const typed = await typedAndSaved(place, path);
        if (typed !== null) expect(typedChange(files[path], typed), JSON.stringify(typed.out.slice(0, 400))).toBeNull();
      });
      test.each(paths.filter((p) => p in list))("%s (known: saved as listed, no other way)", async (path) => {
        const typed = await typedAndSaved(place, path);
        expect(typed, `${path} has one block now: take it off fixtures/spec/known-failures-typed.json`).not.toBeNull();
        expect(typedChange(files[path], typed!), `${path} keeps its meaning now: take it off fixtures/spec/known-failures-typed.json ("${place}")`).not.toBeNull();
        expect(await sha256(typed!.out), `${path} is saved otherwise than listed (${list[path].saved}): ${JSON.stringify(typed!.out.slice(0, 400))}`).toBe(list[path].sha256);
      });
    });
  }
}

test("every known failure names a file that is there", () => {
  // The Obsidian Help vault's pages count only where it was downloaded.
  const help = Object.keys(files).some((p) => p.startsWith("obsidian-help/"));
  const listed = [...Object.keys(known), ...Object.values(knownTyped).flatMap((list) => Object.keys(list))];
  const missing = listed.filter((p) => !(p in files) && (help || !p.startsWith("obsidian-help/")));
  expect(missing).toEqual([]);
});

test("the typed token is in no file, so taking it out leaves the file as the editor had it", () => {
  expect(Object.keys(files).filter((p) => files[p].includes(TOKEN))).toEqual([]);
});
