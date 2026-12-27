// The oracles checked on their own, without the app: plant a fault in a
// throwaway workspace by hand and make sure the checker reports it with the
// right harm. If one of these passes vacuously, the stories prove nothing.

import { test, expect, beforeAll, afterAll } from "vitest";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checker, HARM } from "./lib/check.mjs";
import { Obsidian } from "./lib/obsidian.mjs";
import { FIXTURES } from "./lib/story.mjs";
import { compareMeaning } from "./lib/meaning.mjs";

let root;
let obsidian;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "relievo-oracles-"));
  obsidian = new Obsidian(join(root, "obsidian"));
  await obsidian.start();
});
afterAll(() => {
  obsidian?.stop();
  rmSync(root, { recursive: true, force: true });
});

async function fresh(name) {
  const ws = join(root, name, "workspace");
  const next = join(root, name, "next");
  mkdirSync(next, { recursive: true });
  writeFileSync(join(next, "x.md"), "x\n");
  cpSync(join(FIXTURES, "links"), ws, { recursive: true });
  const c = new Checker(ws, { obsidian, outside: [next] });
  await c.init();
  c.start();
  return { ws, next, c };
}

const harms = (found) => found.map((f) => `${f.harm}: ${f.what}`);

test("a page nobody edited is rewritten: reported", async () => {
  const { ws, c } = await fresh("untouched");
  writeFileSync(join(ws, "Target.md"), readFileSync(join(ws, "Target.md"), "utf8").replace("The target page.", "The target page!"));
  const f = await c.check({ op: "open", n: 1 }, {});
  expect(harms(f).join("\n")).toMatch(/changes meaning: the meaning of "Target.md" changed/);
});

test("same meaning, other bytes, on an untouched page: reported as a rewrite", async () => {
  const { ws, c } = await fresh("rewrite");
  writeFileSync(join(ws, "Hub.md"), readFileSync(join(ws, "Hub.md"), "utf8").replace("# Hub\n", "Hub\n===\n"));
  const f = await c.check({ op: "open", n: 1 }, {});
  expect(harms(f).join("\n")).toMatch(/cosmetic: "Hub.md" was rewritten though nobody edited it/);
});

test("a file disappears: loses data", async () => {
  const { ws, c } = await fresh("vanish");
  rmSync(join(ws, "Folder/Other.md"));
  const f = await c.check({ op: "open", n: 1 }, {});
  expect(harms(f).join("\n")).toMatch(/loses data: "Folder\/Other.md" disappeared/);
});

test("a custom task state is lost in an edited page: changes meaning", async () => {
  const { ws, c } = await fresh("task");
  c.addToken("qzt", "Hub.md");
  writeFileSync(join(ws, "Hub.md"), readFileSync(join(ws, "Hub.md"), "utf8").replace("- [/] in progress", "- [ ] in progress").replace("Last", "qzt"));
  const f = await c.check({ op: "type", n: 1 }, { mayChange: new Set(["Hub.md"]) });
  expect(harms(f).join("\n")).toMatch(/changes meaning: the meaning of "Hub.md" changed/);
});

test("typed text that vanishes: loses data", async () => {
  const { ws, c } = await fresh("token");
  appendFileSync(join(ws, "Target.md"), "\nqzlost\n");
  c.snap = (await import("./lib/snapshot.mjs")).snapshot(ws);
  c.prevTexts = c.texts(c.snap);
  c.addToken("qzlost", "Target.md");
  writeFileSync(join(ws, "Target.md"), readFileSync(join(ws, "Target.md"), "utf8").replace("qzlost", ""));
  const f = await c.check({ op: "type", n: 1 }, { mayChange: new Set(["Target.md"]) });
  expect(harms(f).join("\n")).toMatch(/loses data: text "qzlost"/);
});

test("a rename that moves the file but leaves the links: Obsidian says the links break", async () => {
  const { ws, c } = await fresh("links");
  renameSync(join(ws, "Target.md"), join(ws, "Renamed.md"));
  renameSync(join(ws, "Target"), join(ws, "Renamed"));
  const moves = new Map([
    ["Target.md", "Renamed.md"],
    ["Target", "Renamed"],
    ["Target/Child.md", "Renamed/Child.md"],
    ["Target/_assets", "Renamed/_assets"],
    ["Target/_assets/pic.png", "Renamed/_assets/pic.png"],
  ]);
  const f = await c.check({ op: "rename", n: 1 }, { moves, rewriteLinks: true });
  expect(harms(f).join("\n")).toMatch(/breaks links: link in "Hub.md" opened "Target.md", now opens nothing \(should open "Renamed.md"\)/);
});

test("a delete whose trash copy is cut short: reported", async () => {
  const { ws, c } = await fresh("trash");
  const ev = join(ws, ".trash", "2026-11-24 10.00.00 deleted");
  mkdirSync(join(ev, "Folder"), { recursive: true });
  writeFileSync(join(ev, "Folder/Other.md"), "From a folder");
  rmSync(join(ws, "Folder/Other.md"));
  const f = await c.check({ op: "delete", n: 1 }, { trash: "delete", deleted: new Set(["Folder/Other.md"]) });
  expect(harms(f).join("\n")).toMatch(/changes meaning: "Folder\/Other.md" means something else after going to the trash/);
});

test("a file next to the workspace changes: reported", async () => {
  const { next, c } = await fresh("outside");
  writeFileSync(join(next, "x.md"), "y\n");
  const f = await c.check({ op: "open", n: 1 }, {});
  expect(harms(f).join("\n")).toMatch(new RegExp(HARM.outside));
});

test("the meaning oracle: notation alone isn't a change, a lost escape is", () => {
  expect(compareMeaning("* a\n* b\n", "- a\n- b\n")).toBeNull();
  expect(compareMeaning("a  \nb\n", "a\\\nb\n")).toBeNull();
  expect(compareMeaning("\\*not em\\*\n", "*not em*\n")).not.toBeNull();
  expect(compareMeaning("---\na: 1 # c\n---\nx\n", "---\na: 1\n---\nx\n")).toBeNull();
  expect(compareMeaning("---\na: 1\n---\nx\n", "---\na: 2\n---\nx\n")).not.toBeNull();
});
