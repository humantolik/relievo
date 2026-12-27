// A page someone wrote is never written back from a tree: whoever changes one
// changes the place in its text, and every other byte stays (CLAUDE.md, core rules).
// This finds a new "read a file, write it whole". Every place that writes a page, or
// turns a document into Markdown, is listed here with where its text comes from; a
// new one fails the test until it is listed too. If its text comes from a tree, it
// is wrong: find the place in the text, as linkRewrite.ts and frontmatter.ts do.
//
// (Plainva found that a rename sent every page that linked to it through parse and
// write, 3,122 of 3,139 pages on a real vault, and rules it out the same way: its
// public design notes, read 2026-12-22.)

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The app's own files under `dir`, without tests, and without their comments. */
function sources(dir: string, kind: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
    const file = path.relative(root, path.join(entry.parentPath, entry.name));
    if (!entry.isFile() || !kind.test(file) || /\.test\.tsx?$|^src\/test\/|\/e2e\.|tests\.rs$/.test(file)) continue;
    const text = readFileSync(path.join(root, file), "utf8").replace(/\/\*[^]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    found.set(file, text);
  }
  return found;
}
const app = sources("src", /\.tsx?$/);
/** How often each file matches. */
const places = (what: RegExp) => Object.fromEntries([...app].flatMap(([file, text]) => ((text.match(what) ?? []).length ? [[file, text.match(what)!.length]] : [])));
type Places = Record<string, [times: number, why: string]>;
const times = (list: Places) => Object.fromEntries(Object.entries(list).map(([file, [n]]) => [file, n]));

test("only the editor turns a document into Markdown", () => {
  const known: Places = {
    "src/editor/editorSetup.ts": [3, "one block at a time (blockWriter.ts), for the blocks that were edited; a heading's text, to find it"],
    "src/editor/copying.ts": [2, "Copy as Markdown: for the clipboard, never for a page"],
    "src/editor/syntax/marks.ts": [4, "the order formatting is nested in, around the editor's serializer"],
    "src/editor/syntax/math.ts": [4, "dollars that would be math, around the editor's serializer"],
  };
  expect(places(/\bserializerCtx\b|from "(?:remark-stringify|mdast-util-to-markdown)"|\bgetMarkdown\b|\btoMarkdown\(/g)).toEqual(times(known));
});

test("a whole page in the app's own notation goes nowhere but into comparisons", () => {
  const known: Places = {
    "src/editor/editorSetup.ts": [1, "the function itself"],
    "src/editor/pageSession.ts": [2, "currentMarkdown, which tests read"],
    "src/editor/callouts/authoringPage.ts": [1, "a helper of the blocks' tests"],
  };
  expect(places(/\bserializeBody\(|\bcurrentMarkdown\(/g)).toEqual(times(known));
});

test("every text written over a page is the page's own with a place in it changed", () => {
  const known: Places = {
    "src/lib/api.ts": [5, "the calls to the commands"],
    "src/lib/pageOps.ts": [7, "rename, move, restore (linkRewrite.ts: the links' places), titles and order (frontmatter.ts: the key's lines), and a new page's own text"],
    "src/lib/duplicate.ts": [2, "a copy: the original's text with its links' places changed (linkRewrite.ts), and pages whose links get their folder"],
    "src/lib/pageIconPlan.ts": [1, "the icon (frontmatter.ts: the key's line)"],
    "src/lib/proposalView.ts": [1, "an agent's change the person accepts: the page's own lines, and for the pieces taken the lines proposed (pieces.ts; Rust builds the same text itself, proposals.rs `chosen`)"],
    "src/ui/usePageOps.ts": [1, "a rename taken back: each page's own text from before it, where nobody changed it since"],
    "src/ui/proposals/decisions.ts": [1, "an accept taken back on a page that isn't open: the page's own text from before it, as its version has it (versionText.ts: links and name are today's)"],
    "src/editor/pageManager.ts": [3, "a new page a link names, made by pageOps.ts; a task ticked from the list on a page that isn't open (pageFacts.ts, `ticked`: the one character in its box)"],
    "src/editor/pageSession.ts": [1, "a save: the source of every block that wasn't changed (keptSource.ts), and front matter as it was; for an older version taken back whole, that version's source"],
  };
  expect(places(/\bexpectedHash:|\bwritePage\(|\bcreatePage\(/g)).toEqual(times(known));
});

test("the app's other half has nothing to parse Markdown with", () => {
  const dependencies = readFileSync(path.join(root, "src-tauri/Cargo.toml"), "utf8");
  expect(dependencies).not.toMatch(/^\s*(?:pulldown|comrak|markdown|mdast)/m);
});
