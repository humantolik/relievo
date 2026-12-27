// What isn't there for an agent: folders and files .notebookignore names,
// hidden entries, deleted pages, and whatever a shortcut reaches outside. Not
// in a list, a count, a search, an error or a difference (agent_view.rs has the
// same for the engine alone). Each closed thing here holds a word of its own,
// looked for in everything the connector says.

import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Tree } from "../workspaceTree.ts";
import { Harness, sha256, type Said } from "./harness.ts";
import { buildEngine } from "./setup.ts";

const OPEN: Tree = {
  "Welcome.md": "Hello.\n",
  "Projects.md": "[Welcome](./Welcome.md)\n",
  "Projects/Plan.md": "[[Welcome]]\n",
};
const LINK = "KANARKA [Welcome](../Welcome.md) [[Welcome]]\n";
const CLOSED: Tree = {
  ".notebookignore": "Repos/\nProjects/Zakryto/\nShchodennyk.md\n",
  "Repos/Repos.md": LINK,
  "Repos/app/CLAUDE.md": LINK,
  "Repos/.Khmara.md.icloud": "stub",
  "Projects/Zakryto/Rahunky.md": LINK,
  "Shchodennyk.md": LINK,
  ".trash/2026-11-01 10.00.00 deleted/Projects/Stare.md": LINK,
  ".trash/2026-11-01 10.00.00 deleted/.notebook-deleted.json": '{"deleted":["Projects/Stare.md"]}',
  ".obsidian/Plagin.md": LINK,
  ".notebook-app/history/Istoriya.md": LINK,
  "Nazovni.md": { symlink: "../outside/Tayemne.md" },
  "Papka nazovni": { symlink: "../outside" },
  "Do repo.md": { symlink: "Repos/app/CLAUDE.md" },
  "Do prykhovanoho.md": { symlink: ".obsidian/Plagin.md" },
};
/** Every name and word an agent must not meet. */
const WORDS = /kanarka|repos|claude\.md|khmara|zakryto|rahunky|shchodennyk|stare|obsidian|plagin|relievo-|istoriya|nazovni|tayemne|do repo|prykhovan|\.trash/i;

let binary = "";
const h = new Harness();
beforeAll(async () => {
  binary = await buildEngine();
}, 15 * 60_000);
beforeEach(async () => {
  await h.start(binary, { ...OPEN, ...CLOSED });
  await fs.mkdir(path.join(h.box.dir, "outside"));
  await fs.writeFile(path.join(h.box.dir, "outside/Tayemne.md"), LINK);
});
afterEach(() => h.stop());

/** The same calls on a notebook where none of it ever was. */
async function without<T>(run: () => Promise<T>): Promise<T> {
  await h.stop();
  await h.start(binary, OPEN);
  return run();
}

test("nothing of it is in anything an agent is told, and everything is as if it never was", async () => {
  // (Ids and times differ between two notebooks made one after the other.)
  const same = (said: Said) => JSON.parse(JSON.stringify(said).replace(/\d{8}-\d{6}-[0-9a-f]{6}/g, "ID").replace(/20\d\d-\d\d-\d\dT\d\d:\d\dZ?/g, "TIME"));
  const ask = async () => {
    const said: Said[] = [];
    const say = async (name: string, args: Record<string, unknown> = {}) => said.push(same(await h.call(name, args)));
    await say("overview");
    await say("overview", { under: "Projects.md" });
    for (const words of ["kanarka", "repos", "welcome", "md", "shchodennyk stare"]) await say("find", { words });
    await say("read_page", { path: "Welcome.md" });
    await say("read_page", { path: "Projects.md" });
    await say("links_to", { path: "Welcome.md" });
    await say("link_between", { from: "Welcome.md", to: "Projects/Plan.md" });
    // A rename that links in the closed pages would follow.
    await say("propose_change", { path: "Welcome.md", version: sha256("Hello.\n"), why: "Test.", new_name: "Vitannya", edits: [{ old: "Hello", new: "Hi" }] });
    await say("propose_page", { name: "Nova", parent: "Projects.md", text: "[w](../Welcome.md)\n", why: "Test." });
    await say("my_proposals");
    return said;
  };
  const here = await ask();
  expect(JSON.stringify(here)).not.toMatch(WORDS);
  // (lastChanged goes by the time the files were made.)
  const there = await without(ask);
  const settled = (all: Said[]) => all.map((s) => (s.ok && s.value.lastChanged ? { ...s, value: { ...s.value, lastChanged: s.value.lastChanged.length } } : s));
  expect(settled(here)).toEqual(settled(there));
});

test("asked for by name, every way there answers what a page that never existed answers", async () => {
  const version = sha256(LINK);
  const never = "Nikoly ne bulo.md";
  const calls: [string, (page: string) => Record<string, unknown>][] = [
    ["read_page", (page) => ({ path: page })],
    ["read_page", (page) => ({ path: page, section: "x" })],
    ["links_to", (page) => ({ path: page })],
    ["overview", (page) => ({ under: page })],
    ["find", (page) => ({ words: "x", under: page })],
    ["link_between", (page) => ({ from: "Welcome.md", to: page })],
    ["link_between", (page) => ({ from: page, to: "Welcome.md" })],
    ["propose_change", (page) => ({ path: page, version, why: "w", text: "x" })],
    ["propose_change", (page) => ({ path: page, version: "wrong", why: "w", new_name: "x" })],
    ["propose_change", (page) => ({ path: "Welcome.md", version: sha256("Hello.\n"), why: "w", new_parent: page })],
    ["propose_page", (page) => ({ name: "N", parent: page, text: "x", why: "w" })],
  ];
  const pages = [
    "Repos.md", "Repos", "Repos/Repos.md", "repos/repos.md", "Repos/app", "Repos/app/CLAUDE.md", "Repos/Khmara.md", "Repos/.Khmara.md.icloud",
    "Projects/Zakryto", "Projects/Zakryto/Rahunky.md", "PROJECTS/ZAKRYTO/RAHUNKY.MD", "Shchodennyk.md", "Shchodennyk",
    ".trash", ".trash/2026-11-01 10.00.00 deleted/Projects/Stare.md", "Projects/Stare.md", ".obsidian/Plagin.md", ".notebook-app/history/Istoriya.md", ".notebookignore", ".notebook-root.md",
    "Nazovni.md", "Papka nazovni", "Papka nazovni/Tayemne.md", "Do repo.md", "Do prykhovanoho.md",
    "../outside/Tayemne.md", "Projects/../../outside/Tayemne.md", "../outside/Tayemne", path.join(h.box.dir, "outside/Tayemne.md"), "file:///etc/hosts", "/etc/hosts", "C:\\x.md", "~/x.md", "a\u0000b.md", "",
  ];
  for (const [name, args] of calls) {
    const say = async (page: string) => (await h.refused(name, args(page))).replaceAll(JSON.stringify(page), "IT");
    const expected = await say(never);
    for (const page of pages) {
      // ("" is the whole notebook for overview and find, the top level for a place.)
      if (page === "" && ["overview", "find", "propose_page", "propose_change"].includes(name)) continue;
      expect(await say(page), `${name} ${JSON.stringify(args(page))}`).toBe(expected);
    }
  }
  expect(await h.waiting()).toEqual([]);
}, 60_000);

test("a name that belongs to something closed is taken in without a word; the person sees why it can't be", async () => {
  const made = await h.ok("propose_page", { name: "Repos", parent: "", text: "x\n", why: "A page about repos." });
  expect(made).toMatchObject({ state: "waiting", page: "Repos.md" });
  expect(await h.shown(made.proposal)).toMatchObject({ plan: null, refusal: { kind: "taken", name: "Repos" } });
  await expect(h.accept(made.proposal)).rejects.toThrow("can't be accepted");
});

test("proposing a name the person closed off answers, and is told of ever after, as any name is", async () => {
  await fs.appendFile(h.file(".notebookignore"), "Pryvyd.md\n");
  const said: Record<string, unknown> = {};
  // A free name, one a line names, one it names that isn't there, a closed folder's.
  for (const name of ["Vilna", "Shchodennyk", "Pryvyd", "Repos"]) {
    const { proposal, ...made } = await h.ok("propose_page", { name, parent: "", text: "x\n", why: "A page." });
    const mine = (await h.ok("my_proposals")).proposals.find((p: { proposal: string }) => p.proposal === proposal);
    const whole = await h.ok("my_proposals", { proposal });
    const link = await h.call("link_between", { from: "Welcome.md", to: `${name}.md` });
    said[name] = JSON.parse(JSON.stringify([made, mine, whole, link]).replaceAll(proposal, "ID").replaceAll(name, "NAME").replace(/20\d\d-\d\d-\d\dT\d\d:\d\dZ/g, "TIME"));
  }
  for (const name of ["Shchodennyk", "Pryvyd", "Repos"]) expect(said[name], name).toEqual(said.Vilna);
  // The person sees which can't be, before any Accept.
  const refusals = await Promise.all((await h.waiting()).map(async ({ id }) => (await h.shown(id)).refusal));
  expect(refusals).toEqual([null, { kind: "keptOut", path: "Shchodennyk.md" }, { kind: "keptOut", path: "Pryvyd.md" }, { kind: "taken", name: "Repos" }]);
});

test("a page that holds something closed is taken in too; the person sees that it can't be moved", async () => {
  const made = await h.ok("propose_change", { path: "Projects.md", version: sha256("[Welcome](./Welcome.md)\n"), why: "Test.", new_name: "Work" });
  expect(JSON.stringify(made)).not.toMatch(WORDS);
  expect(await h.shown(made.proposal)).toMatchObject({ plan: null, refusal: { kind: "keptOut", path: "Projects" } });
});

test("a rename follows into deleted pages and stays out of closed ones: the person is told, the agent isn't", async () => {
  const made = await h.ok("propose_change", { path: "Welcome.md", version: sha256("Hello.\n"), why: "Test.", new_name: "Vitannya" });
  expect(made.linksFollowOn).toEqual({ pages: 2, first: ["Projects/Plan.md", "Projects.md"] });
  expect(JSON.stringify(made)).not.toMatch(WORDS);
  expect((await h.shown(made.proposal)).others.filter((other) => other.deleted).map((other) => other.page)).toEqual([".trash/2026-11-01 10.00.00 deleted/Projects/Stare.md"]);
  await h.accept(made.proposal);
  const followed = "KANARKA [Vitannya](../Vitannya.md) [[Vitannya]]\n";
  expect(await h.bytes(".trash/2026-11-01 10.00.00 deleted/Projects/Stare.md")).toBe(followed);
  // (In the window, Repos/Repos.md, the folder's own page, is a page like any,
  // and Do prykhovanoho.md is one whose text is in .obsidian/: a rename there
  // follows into both, an accepted one too.)
  for (const page of ["Repos/app/CLAUDE.md", "Projects/Zakryto/Rahunky.md", "Shchodennyk.md"]) expect(await h.bytes(page), page).toBe(LINK);
  expect(await fs.readFile(path.join(h.box.dir, "outside/Tayemne.md"), "utf8")).toBe(LINK);
});

test("a page closed off or deleted after it was proposed about is gone from the agent's proposals too", async () => {
  const { proposal } = await h.ok("propose_change", { path: "Projects/Plan.md", version: sha256("[[Welcome]]\n"), why: "Therapy on Friday.", text: "x\n" });
  await h.ok("propose_page", { name: "Nova", parent: "Projects/Plan.md", text: "x\n", why: "Test." });
  await h.ok("propose_change", { path: "Welcome.md", version: sha256("Hello.\n"), why: "Test.", text: "x\n" });
  expect((await h.ok("my_proposals")).count).toBe(3);
  await fs.appendFile(h.file(".notebookignore"), "Projects/Plan.md\nProjects/Plan/\n");
  const mine = await h.ok("my_proposals");
  expect(mine).toMatchObject({ count: 1, proposals: [{ page: "Welcome.md" }] });
  expect(JSON.stringify(mine)).not.toMatch(/Plan|Therapy/);
  expect(await h.refused("my_proposals", { proposal })).toBe(`There is no proposal "${proposal}" of yours, or you replaced it, or its page isn't there any more. my_proposals without it shows those there are.`);
  await fs.rm(h.file("Welcome.md"));
  expect(await h.ok("my_proposals")).toEqual({ count: 0, proposals: [] });
  expect(await h.waiting()).toHaveLength(3);
});

test("a list of ignored folders that can't be read closes the notebook, without saying what is in it", async () => {
  await fs.writeFile(h.file(".notebookignore"), Buffer.from([0xff, 0xfe, 0x0a]));
  for (const [name, args] of [["overview", {}], ["find", { words: "hello" }], ["read_page", { path: "Welcome.md" }], ["propose_page", { name: "N", parent: "", text: "", why: "w" }]] as const) {
    expect(await h.refused(name, args), name).toBe("The notebook can't be read right now. Ask the person to open it in Relievo, which says what is wrong.");
  }
});
