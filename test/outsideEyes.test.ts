// What outside reviewers found in the code (2026-12-24), one test for each that is real.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { planDuplicate, type DuplicatePlan } from "../src/lib/duplicate.ts";
import { applyPlan, loadSnapshot, type PageOpsStore } from "../src/lib/pageOps.ts";
import { propertyKey, titleOnRename } from "../src/lib/pageTitle.ts";
import { freeName } from "../src/lib/sameName.ts";
import { indexOfPaths } from "../src/lib/linkResolver.ts";
import { fsOps } from "./fs-commands.ts";
import { writeTree } from "./workspaceTree.ts";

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
  root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-outside-eyes-")), "ws");
});
afterEach(() => fs.rm(path.dirname(root), { recursive: true, force: true }));

test("a page with the longest name there is can be duplicated, again and again", async () => {
  // 100 Ukrainian letters are 200 bytes: the "copy" was cut off, and the name looked for for ever.
  const long = "ї".repeat(100);
  await writeTree(root, { [`${long}.md`]: "x\n" });
  const made: string[] = [];
  for (let i = 0; i < 3; i++) {
    const plan = planDuplicate(await loadSnapshot(store()), `${long}.md`);
    expect(plan).toMatchObject({ kind: "duplicate" });
    await applyPlan(store(), plan as DuplicatePlan);
    made.push((plan as DuplicatePlan).path);
  }
  expect(made).toEqual([2, 3, 4].map((n) => `${"ї".repeat(98)} (${n}).md`));
  expect(await fs.readFile(path.join(root, made[0]), "utf8")).toBe(`---\ntitle: "${long} copy"\n---\nx\n`);
});

test("a free name for a long one is found too", () => {
  const long = "ї".repeat(100);
  expect(freeName(indexOfPaths([]), [], long)).toBe(`${"ї".repeat(98)} (2)`);
  expect(freeName(indexOfPaths([]), [], "Plan?")).toBe("Plan? (2)");
});

test("a title: property is replaced only while it is the one that was shown", () => {
  const page = (title: string) => `---\ntitle: ${title}\n---\n`;
  const asked = titleOnRename(page("Client notes"), "Old", "Plan?", "Plan");
  expect(asked).toEqual({ kind: "ask", property: "Client notes" });
  const yes = { shown: propertyKey("Client notes") };
  expect(titleOnRename(page("Client notes"), "Old", "Plan?", "Plan", yes)).toEqual({ kind: "text", text: page('"Plan?"') });
  expect(titleOnRename(page("Important new instructions"), "Old", "Plan?", "Plan", yes)).toEqual({ kind: "ask", property: "Important new instructions" });
});
