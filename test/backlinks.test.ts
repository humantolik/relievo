// "What links here" (src/lib/backlinks.ts over pages_naming), on real files: the
// same answer as the question before a delete and as the independent link oracle.
// One rule for where a link leads, for a click, a rename and backlinks: a second one
// would show up here.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { backlinksTo, findBacklinks } from "../src/lib/backlinks.ts";
import { workspaceIndex } from "../src/lib/linkResolver.ts";
import { snapshotOf, planDelete } from "../src/lib/pageOps.ts";
import { fileNameOf } from "../src/lib/pageTitle.ts";
import { linksInto } from "../src/lib/linkRewrite.ts";
import { mayLinkTo } from "../src/lib/pageFacts.ts";
import { pagePaths } from "../src/lib/pageTree.ts";
import { fsOps } from "./fs-commands.ts";
import { scanWorkspace } from "./linkOracle.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";
import { readTree, writeTree, type Tree } from "./workspaceTree.ts";

let root = "";
beforeEach(async () => {
  root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-backlinks-")), "ws");
});
afterEach(() => fs.rm(path.dirname(root), { recursive: true, force: true }));

async function linksTo(target: string) {
  const entries = await fsOps.listTree(root);
  const titles = new Map(pagePaths(entries).map((p) => [p, fileNameOf(p)]));
  const search = { target, index: workspaceIndex(entries), pages: (await fsOps.pagesNaming(root, fileNameOf(target))).pages!, titles };
  const found = (await backlinksTo(search, async () => true))!;
  // The worker, for big pages, finds the same.
  expect(findBacklinks(search)).toEqual(found);
  return found;
}

/** By the oracle: the pages with a reference to `target`. */
async function byOracle(target: string) {
  const refs = scanWorkspace(await readTree(root)).filter((r) => r.verdict === "ok" && r.target === target && r.source !== target);
  return [...new Set(refs.map((r) => r.source))].sort();
}

describe("a notebook with every form of link", () => {
  test.each(Object.keys(LINK_WORKSPACE).filter((f) => f.endsWith(".md")))("%s", async (target) => {
    await writeTree(root, LINK_WORKSPACE);
    const listed = (await linksTo(target)).map((b) => b.page).sort();
    expect(listed).toEqual(await byOracle(target));
    // The delete question counts links into the page's folder too: of the page alone.
    const entries = await fsOps.listTree(root);
    const pages = new Map(await Promise.all(pagePaths(entries).map(async (p) => [p, await fsOps.readPage(root, p)] as const)));
    const alone = snapshotOf(entries, pages);
    const { incoming } = planDelete(alone, { folder: target });
    expect(listed).toEqual(incoming.map((i) => i.page).sort());
  });
});

test("the lines that link, as they read on the page, each once; a property by its name", async () => {
  await writeTree(root, {
    "Bakery.md": "[me](#here) [[Bakery]]\n",
    "Home.md": '---\nup: "[[Bakery]]"\n---\n# Clients\n\n- **First**: [[Bakery|the bakery]] and [again](./Bakery.md)\n\n| who | what |\n| - | - |\n| [Bakery](./Bakery.md) | menu |\n\n> [!card|blue]+ See [[Bakery#Menu]]\n\n[ref][b] is here\n\n[b]: ./Bakery.md\n',
    "Other.md": "`[[Bakery]]` is code, \\[[Bakery]] is text, bakery is a word.\n",
    "Кафе.md": "[пекарня](./Bakery.md)\n",
  });
  const links = await linksTo("Bakery.md");
  expect(links.map((l) => [l.title, l.lines.map((x) => x.shown)])).toEqual([
    ["Home", ["First: the bakery and again", "Bakery · menu", "See Bakery > Menu", "[b]: ./Bakery.md", "up"]],
    ["Кафе", ["пекарня"]],
  ]);
  expect(links[0].lines[0].line).toBe("- **First**: [[Bakery|the bakery]] and [again](./Bakery.md)");
  expect(links[0].lines.at(-1)!.line).toBeNull();
});

test("many pages that name it: the window has its turn in between, and nothing goes on once nobody waits", async () => {
  const paths = Array.from({ length: 1500 }, (_, i) => `P${String(i).padStart(4, "0")}.md`);
  const entries = [...paths, "План.md"].map((path) => ({ kind: "file", name: path, path }));
  const titles = new Map(paths.map((p) => [p, p.slice(0, -3)]));
  let read = 0;
  const pages = paths.map((path, i) => ({
    path,
    get text() {
      read++;
      return `${"План на тиждень: *друкарня*, [ескіз](./Ескіз.md). ".repeat(20)}${i % 500 === 0 ? "[[План]]" : ""}\n`;
    },
  }));
  const index = workspaceIndex(entries as never);
  let rests = 0;
  const all = await backlinksTo({ target: "План.md", index, pages, titles }, async () => ++rests > 0);
  expect(all?.map((b) => b.page)).toEqual(["P0000.md", "P0500.md", "P1000.md"]);
  expect(rests).toBeGreaterThan(3);
  read = 0;
  expect(await backlinksTo({ target: "План.md", index, pages, titles }, async () => false)).toBeNull();
  expect(read).toBeLessThan(paths.length / 2);
});

// Written on a Mac, on a phone, by Obsidian and by hand.
const FORMS: [string, (name: string) => string][] = [
  ["composed", (n) => `[[${n.normalize("NFC")}]]`],
  ["decomposed", (n) => `[[${n.normalize("NFD")}]]`],
  ["in capitals", (n) => `[[${n.toUpperCase()}]]`],
  ["%-encoded", (n) => `[x](./${encodeURIComponent(n)}.md)`],
  ["%-encoded, decomposed", (n) => `[x](./${encodeURIComponent(n.normalize("NFD"))}.md)`],
  ["as character references", (n) => `[x](<./${[...n].map((c) => `&#${c.codePointAt(0)};`).join("")}.md>)`],
  ["in a property, escaped", (n) => `---\nup: "[[${[...n].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}]]"\n---\n`],
];
test.each(FORMS)("a Ukrainian name %s is found, whichever way the file's name is composed", async (_, write) => {
  for (const form of ["NFC", "NFD"] as const) {
    const name = "Їжа й ґава".normalize(form);
    const files: Tree = { [`${name}.md`]: "x\n", "From.md": `${write("Їжа й ґава")}\n` };
    await fs.rm(root, { recursive: true, force: true });
    await writeTree(root, files);
    const target = pagePaths(await fsOps.listTree(root)).find((p) => p !== "From.md")!;
    expect((await linksTo(target)).map((l) => l.page), form).toEqual(["From.md"]);
  }
});

/** mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Only pages that may link are read for it (`mayLinkTo`, and link_names in Rust, held to
// one table: test/contract/search-text.json). One it left out would be missing unseen.
test("a page the resolver finds a link in is never left out before it is asked, however the link is written", () => {
  const next = random(20261223);
  const pick = <T>(all: readonly T[]) => all[Math.floor(next() * all.length)];
  const names = ["Brief", "Мій план", "50%ab", "Q1: goals", "a_b", "Café", "R&D", "Why?"];
  const index = workspaceIndex([...names, "From"].map((name) => ({ name: `${name}.md`, path: `${name}.md`, kind: "file" as const })));
  let links = 0;
  for (let i = 0; i < 6000; i++) {
    const name = pick(names);
    const u = pick([name, encodeURI(name), encodeURIComponent(name), name.replace(/[_*%]/g, "\\$&"), name.replace(/&/g, "&amp;"), name.normalize("NFD"), name.toUpperCase(), [...name].map((c) => `&#${c.codePointAt(0)};`).join("")]);
    const s = pick([" ", "\n", "\n  ", "\r\n", "\t", ""]);
    const link = pick([
      `[x](${s}./${u}.md)`, `[x](${s}<./${u}.md>${s})`, `[x][r]\n\n[r]:${s}./${u}.md`, `[x][r]\n\n[r]:${s}<./${u}.md>${s}"t"`, `[[${u}]]`, `![[${u}|a]]`,
      `<a${s}href="./${u}.md">x</a>`, `<a${s}class="c"${s}href${s}=${s}'./${u}.md'>x</a>`, `<A HREF=./${u}.md>x</A>`, `<img${s}src="./${u}.md">`, `[a [x](./${u}.md) b](z)`,
      `> [x](${s}> ./${u}.md)`, `- [x](${s}  ./${u}.md)`, `| [x](./${u}.md) |\n| - |`,
    ]);
    const settings = pick(["", "", `up: "[[${name}]]"\n`, `cover: ${name}.md\n`, `up:\n  - '[[${name}]]'\n`]);
    const text = `${settings && `---\n${settings}---\n`}${pick(["", "Word ", "# "])}${link}${pick(["", " end", "\n"])}`;
    for (const to of names) {
      if (linksInto(text, "From.md", index, [`${to}.md`]).length === 0) continue;
      links++;
      expect(mayLinkTo(text, to), JSON.stringify([text, to])).toBe(true);
    }
  }
  expect(links).toBeGreaterThan(4000);
}, 60_000);
