// "Duplicate" on real files in a temp workspace, through the planner
// (src/lib/duplicate.ts) and the TypeScript copy of the command, judged by the
// independent link oracle: the copy's links lead to the copy, every other link
// leads where it led, and nothing is broken or changed without having been asked.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { planDuplicate, type DuplicatePlan } from "../src/lib/duplicate.ts";
import { applyPlan, loadSnapshot, type PageOpsStore } from "../src/lib/pageOps.ts";
import { buildPageTree, pageNode } from "../src/lib/pageTree.ts";
import { fsOps } from "./fs-commands.ts";
import { brokenReferences, diffVerdicts, scanWorkspace, type Reference } from "./linkOracle.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";
import { readTree, writeTree, type Tree } from "./workspaceTree.ts";

let root = "";
const store = (): PageOpsStore => ({
  listTree: () => fsOps.listTree(root),
  ignoredFolders: () => fsOps.ignoredFolders(root),
  readPage: (page) => fsOps.readPage(root, page),
  readPages: (pages) => fsOps.readPages(root, pages),
  readRootOrder: () => fsOps.readRootOrder(root),
  createPage: (page, text, writes) => fsOps.createPage(root, root, page, text, writes),
  duplicatePage: (from, to, pages, writes) => fsOps.duplicatePage(root, root, from, to, pages, writes),
  movePages: (moves, writes) => fsOps.movePages(root, root, moves, writes),
  restorePages: (moves, writes) => fsOps.restorePages(root, root, moves, writes),
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, "2026-11-03 10.00.00"),
  listTrash: () => fsOps.listTrash(root),
});

beforeEach(async () => {
  root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-duplicate-")), "ws");
});
afterEach(() => fs.rm(path.dirname(root), { recursive: true, force: true }));

const scan = async () => scanWorkspace(await readTree(root));
/** The fixture's one link out of the workspace, on purpose. */
const broken = (refs: Reference[]) => brokenReferences(refs).filter((r) => r.target !== "../Specs/spec.md");
async function files(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [rel, node] of await readTree(root)) if (node.kind === "file") out[rel] = node.bytes.toString("utf8");
  return out;
}
const planned = async (page: string, addFolders = false) => planDuplicate(await loadSnapshot(store()), page, addFolders);
async function duplicate(page: string): Promise<DuplicatePlan> {
  const plan = await planned(page, true);
  expect(plan).toMatchObject({ kind: "duplicate" });
  await applyPlan(store(), plan as DuplicatePlan);
  return plan as DuplicatePlan;
}
const stem = (page: string) => page.replace(/\.md$/, "");
const isIn = (page: string, of: string) => page === of || page.startsWith(`${stem(of)}/`);

describe("a copy of any page of a notebook with every form of link", () => {
  test.each(Object.keys(LINK_WORKSPACE).filter((f) => f.endsWith(".md")))("%s", async (page) => {
    await writeTree(root, LINK_WORKSPACE);
    const [before, was] = [await scan(), await files()];
    expect(broken(before)).toEqual([]);
    const plan = await duplicate(page);
    const [after, now] = [await scan(), await files()];
    expect(broken(after)).toEqual([]);
    expect(plan.notUpdated).toEqual([]);

    // The copy's links mean what the original's do, inside the copy.
    const moves = { [page]: plan.path, [stem(page)]: stem(plan.path) };
    expect(diffVerdicts(before.filter((r) => isIn(r.source, page)), after.filter((r) => isIn(r.source, plan.path)), moves).filter((c) => c.what !== "suffix" && c.what !== "reach")).toEqual([]);
    // Every other link leads where it led.
    expect(diffVerdicts(before, after.filter((r) => !isIn(r.source, plan.path))).filter((c) => c.what !== "reach")).toEqual([]);

    // Everything the page has has its copy, and nothing else was made.
    const made = Object.keys(now).filter((f) => !(f in was)).sort();
    expect(made).toEqual(Object.keys(was).filter((f) => isIn(f, page)).map((f) => (f === page ? plan.path : stem(plan.path) + f.slice(stem(page).length))).sort());
    // What was there is byte for byte as it was, but for the links asked about.
    const changed = Object.keys(was).filter((f) => now[f] !== was[f]).sort();
    expect(changed).toEqual(plan.writes.map((w) => w.path).sort());
    if (changed.length > 0) expect(await planned(page)).toMatchObject({ kind: "duplicate" });
  });
});

describe("links that go by a name alone", () => {
  const WEEK: Tree = {
    "Week 14.md": "See [[Monday]] and ![[board.png]].\n",
    "Week 14/Monday.md": "Back to [[Week 14]], next [[Tuesday]].\n",
    "Week 14/Tuesday.md": "![p](./Tuesday/_assets/shot.png)\n",
    "Week 14/Tuesday/_assets/shot.png": "png",
    "Week 14/_assets/board.png": "png",
    "Home.md": "Today: [[Monday]]. The board: ![[board.png]]. All of it: [[Week 14]].\n",
  };

  test("those of other pages are listed first, and nothing is done; then they get their folder", async () => {
    await writeTree(root, WEEK);
    const was = await files();
    const asked = await planned("Week 14.md");
    expect(asked).toMatchObject({ kind: "sharedLinks" });
    expect(asked.kind === "sharedLinks" && asked.links.map((l) => [l.page, l.shown])).toEqual([
      ["Home.md", "[[Monday]]"],
      ["Home.md", "![[board.png]]"],
      ["Week 14.md", "[[Monday]]"],
      ["Week 14.md", "![[board.png]]"],
    ]);
    expect(await files()).toEqual(was);
    await duplicate("Week 14.md");
    const now = await files();
    expect(now["Home.md"]).toBe("Today: [[Week 14/Monday]]. The board: ![[Week 14/_assets/board.png]]. All of it: [[Week 14]].\n");
    expect(now["Week 14 copy.md"]).toBe("See [[Week 14 copy/Monday]] and ![[Week 14 copy/_assets/board.png]].\n");
    expect(now["Week 14 copy/Monday.md"]).toMatch(/^Back to \[\[Week 14 copy\]\], next \[\[.*Tuesday\]\]\.\n$/);
    expect(broken(await scan())).toEqual([]);
  });

  test("a page no link finds so is copied without a question", async () => {
    await writeTree(root, { "A.md": "[b](./A/B.md)\n", "A/B.md": "[up](../A.md)\n", "Home.md": "[A](./A.md) [B](./A/B.md)\n" });
    expect(await planned("A.md")).toMatchObject({ kind: "duplicate", writes: [], path: "A copy.md" });
  });
});

describe("names", () => {
  test("a copy, a second one, and a copy of a copy each have a name of their own", async () => {
    await writeTree(root, { "Plan.md": "x\n" });
    for (const [page, path] of [["Plan.md", "Plan copy.md"], ["Plan.md", "Plan copy 2.md"], ["Plan copy.md", "Plan copy 3.md"]]) {
      expect((await duplicate(page)).path).toBe(path);
    }
  });

  test("a title the file name can't hold stays the title, and no two rows read alike", async () => {
    await writeTree(root, { "Що далі.md": '---\ntitle: "Що далі?"\nmood: calm\n---\nx\n' });
    const { path } = await duplicate("Що далі.md");
    expect(path).toBe("Що далі copy.md");
    expect((await files())[path]).toBe('---\ntitle: "Що далі? copy"\nmood: calm\n---\nx\n');
    const tree = buildPageTree(await fsOps.listTree(root));
    expect([pageNode(tree, "Що далі.md")?.title, pageNode(tree, path)?.title]).toEqual(["Що далі?", "Що далі? copy"]);
  });

  test("a title: that is a property of its own, and YAML the app can't read, are copied as they are", async () => {
    const own = '---\ntitle: "Something else"\n---\nx\n';
    const bad = "---\na: [\n---\nx\n";
    await writeTree(root, { "Own.md": own, "Bad.md": bad });
    await duplicate("Own.md");
    await duplicate("Bad.md");
    expect(await files()).toMatchObject({ "Own copy.md": own, "Bad copy.md": bad });
  });

  // As files made on a Mac, on a phone and by Obsidian may spell them.
  test.each(["NFC", "NFD"] as const)("Ukrainian names spelled in %s keep their links", async (form) => {
    const n = (text: string) => text.normalize(form);
    await writeTree(root, {
      [n("Їжа й кава.md")]: "[чай](./%D0%87%D0%B6%D0%B0%20%D0%B9%20%D0%BA%D0%B0%D0%B2%D0%B0/%D0%A7%D0%B0%D0%B9.md) [[Чай]]\n",
      [n("Їжа й кава/Чай.md")]: "[[Їжа й кава]]\n",
    });
    expect(broken(await scan())).toEqual([]);
    await duplicate((await fsOps.listTree(root)).find((e) => e.kind === "file")!.path);
    expect(broken(await scan())).toEqual([]);
    expect(Object.keys(await files())).toHaveLength(4);
  });
});

describe("what stops it", () => {
  test("a shortcut in it, a page of it that can't be read; one elsewhere doesn't", async () => {
    await writeTree(root, { "A.md": "a\n", "A/B.md": "b\n", "A/pic.png": { symlink: "../Else.png" }, "Else.png": "png" });
    expect(await planned("A.md")).toEqual({ kind: "shortcut", path: "A/pic.png" });
    await fs.rm(path.join(root, "A/pic.png"));
    await fs.writeFile(path.join(root, "A/Latin.md"), Buffer.from([0xff, 0xfe, 0x41]));
    expect(await planned("A.md")).toEqual({ kind: "unreadable", pages: ["A/Latin.md"] });
    await fs.rename(path.join(root, "A/Latin.md"), path.join(root, "Latin.md"));
    expect(await planned("A.md")).toMatchObject({ kind: "duplicate" });
  });

  test("a page that is gone", async () => {
    await writeTree(root, { "A.md": "a\n" });
    expect(await planned("Gone.md")).toEqual({ kind: "missing", path: "Gone.md" });
  });
});
