// Links into folders the app stays out of (`.notebookignore`), on real files
// and judged by the independent oracle: the listing never holds what is in such
// a folder, so the planner can't look a link's target up, and a page with links
// there must still come out of a rename or move leading to the same files.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { applyPlan, loadSnapshot, planMove, planRename, type MovePlan, type Place, type PageOpsStore } from "../src/lib/pageOps.ts";
import { fsOps } from "./fs-commands.ts";
import { brokenReferences, diffVerdicts, scanWorkspace } from "./linkOracle.ts";
import { readTree, writeTree } from "./workspaceTree.ts";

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
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, "2026-12-22 10.00.00"),
  listTrash: () => fsOps.listTrash(root),
});

/** Every form of a link into `Code/`, on a page in `Projects/`. */
const PLAN = [
  "---",
  'cover: "../Code/app/shot.png"',
  'up: "[[Code/HANDOFF]]"',
  'next: "[[../Code/HANDOFF]]"',
  "---",
  "Relative [a](../Code/app/README.md) [b](../Code/HANDOFF.md#Goals) ![s](../Code/app/shot.png) <img src=\"../Code/app/shot.png\">",
  "",
  "From the root [a](Code/app/README.md) [b](Code/HANDOFF.md) ![s](Code/app/shot.png)",
  "",
  "By name [a](README.md) [b](app/README.md) ![s](shot.png)",
  "",
  "Wikilinks [[Code/app/README]] [[../Code/app/README|r]] [[/Code/app/README]] [[README]] [[app/README]] [[HANDOFF#Goals|h]]",
  "",
  "Embeds ![[shot.png]] ![[../Code/app/shot.png|300]] ![[Code/app/shot.png]]",
  "",
  "The folder [f](../Code/) [f](../Code) [f](Code/), its page [o](../Code/Code.md) [o](Code/Code.md) [[Code/Code]] [[Code]] [[../Code/Code]]",
  "",
  "Spelled otherwise [a](../code/app/readme.md) [b](code/handoff.md)",
  "",
  "By definition [d][d].",
  "",
  "[d]: ../Code/HANDOFF.md",
  "",
].join("\n");

const WORKSPACE = {
  ".notebookignore": "Code/\n",
  "Code/Code.md": "The code. [r](./app/README.md) [r](app/README.md) ![s](app/shot.png) [[./app/README]] [h](HANDOFF.md) [home](../Home.md)\n",
  "Code/HANDOFF.md": "# Goals\n",
  "Code/app/README.md": "[plan](../../Projects/Plan.md)\n",
  "Code/app/shot.png": "png",
  "Home.md":
    "[a](./Code/app/README.md) [b](Code/app/README.md) [c](Code/HANDOFF.md) ![s](Code/app/shot.png) [[Code/app/README]] [[./Code/app/README]] [[README]] [f](Code/) [p](./Projects/Plan.md) [[Plan]]\n",
  "Projects.md": "[p](./Projects/Plan.md) [a](Code/app/README.md)\n",
  "Projects/Plan.md": PLAN,
  "Projects/Plan/Part.md": "[a](../../Code/app/README.md) [b](Code/app/README.md) [[../../Code/HANDOFF]]\n",
  "Archive.md": "a\n",
  "Archive/Old.md": "o\n",
};

beforeEach(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-ignored-"));
  root = path.join(tmp, "ws");
  await writeTree(root, WORKSPACE);
});
afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

/** The references of every page but those in `Code/` other than its own: the
 * app never writes there, so a page that moves leaves their links to it as they
 * were (docs/format-gaps.md). */
const scan = async () => scanWorkspace(await readTree(root)).filter((r) => r.source === "Code/Code.md" || !r.source.startsWith("Code/"));
const code = async () => [...(await readTree(root))].filter(([rel]) => rel.startsWith("Code/") && rel !== "Code/Code.md");

async function relocate(planned: unknown): Promise<MovePlan> {
  expect(planned).toMatchObject({ kind: "move", notUpdated: [] });
  const plan = planned as MovePlan;
  await applyPlan(store(), plan);
  return plan;
}

const moveTo = (page: string, place: Place) => async () => relocate(planMove(await loadSnapshot(store()), page, place));
const renameTo = (page: string, name: string) => async () => relocate(planRename(await loadSnapshot(store()), page, name));

describe("links into a folder the app stays out of lead to the same files after", () => {
  const operations: [name: string, run: () => Promise<MovePlan>][] = [
    ["a rename", renameTo("Projects/Plan.md", "Road map")],
    ["a move to the top level", moveTo("Projects/Plan.md", "top")],
    ["a move under another page", moveTo("Projects/Plan.md", { page: "Archive.md" })],
    ["a move deeper", moveTo("Projects/Plan.md", { page: "Archive/Old.md" })],
    ["a rename of the page above", renameTo("Projects.md", "Work")],
    ["a move of the page above", moveTo("Projects.md", { page: "Archive/Old.md" })],
    ["a move of a page from the top level", moveTo("Home.md", { page: "Projects/Plan.md" })],
    ["a move of the folder's own page out of it", moveTo("Code/Code.md", { page: "Archive/Old.md" })],
  ];
  for (const [name, run] of operations) {
    test(name, async () => {
      const [before, inside] = [await scan(), await code()];
      expect(brokenReferences(before)).toEqual([]);
      const plan = await run();
      const after = await scan();
      expect(brokenReferences(after)).toEqual([]);
      expect(diffVerdicts(before, after, Object.fromEntries(plan.moves.map((m) => [m.from, m.to])))).toEqual([]);
      expect(await code()).toEqual(inside);
    });
  }

  test("there and back again, every page has the bytes it had", async () => {
    const before = await readTree(root);
    await moveTo("Projects.md", { page: "Archive/Old.md" })();
    await moveTo("Archive/Old/Projects.md", "top")();
    const plan = (await readTree(root)).get("Projects/Plan.md");
    // What was relative to the page is written as the app writes links; here it was already.
    expect(plan).toEqual(before.get("Projects/Plan.md"));
  });
});

const textOf = (page: string) => fs.readFile(path.join(root, page), "utf8");

describe("a file a line names", () => {
  test("links to it lead to it after the page that holds them moves, in every form, and aren't touched by a rename beside it", async () => {
    const LINKS = "[a](../Keys.md) [b](Keys.md) ![c](../Vault/shot.png) [d](Vault/shot.png) [[Keys]] [[../Keys]] [[Vault/Deep]] ![[Vault/shot.png]]\n";
    await writeTree(root, { ".notebookignore": "Code/\nKeys.md\nVault/shot.png\nVault/Deep.md\n", "Keys.md": "KEY=1\n", "Vault/shot.png": "png", "Vault/Deep.md": "d\n", "Vault/Open.md": "o\n", "Projects/Links.md": LINKS });
    const before = (await scan()).filter((r) => r.source === "Projects/Links.md");
    expect(before.length).toBe(8);
    expect(brokenReferences(before)).toEqual([]);
    const plan = await moveTo("Projects/Links.md", { page: "Archive/Old.md" })();
    await renameTo("Vault/Open.md", "Shut")();
    const after = (await scan()).filter((r) => r.source === "Archive/Old/Links.md");
    expect(brokenReferences(after)).toEqual([]);
    expect(diffVerdicts(before, after, Object.fromEntries(plan.moves.map((m) => [m.from, m.to])))).toEqual([]);
    expect(await textOf("Archive/Old/Links.md")).toContain("[a](../../Keys.md) [b](Keys.md)");
    expect(await textOf("Keys.md")).toBe("KEY=1\n");
  });
});

describe("an ignored entry that is itself a shortcut", () => {
  // A line may name a shortcut. The
  // oracle never follows a link, so where each path leads is asked of the disk.
  const LINKS = "[a](../Layer/Keys/CLAUDE.md) [b](Layer/Keys/CLAUDE.md) [c](../Layer/Keys/Keys.md) [d](Layer/Keys/Keys.md) [e](../Layer/Keys/) [f](Layer/Keys/) ![[../Layer/Keys/CLAUDE.md]] [[Layer/Keys/CLAUDE.md]]\n";
  beforeEach(async () => {
    const outside = path.join(path.dirname(root), "claude");
    await writeTree(outside, { "CLAUDE.md": "keys\n", "Keys.md": "keys\n" });
    await writeTree(root, { ".notebookignore": "Code/\nLayer/Keys/\n", "Layer/Layer.md": "l\n", "Projects/Keys.md": LINKS });
    await fs.symlink(outside, path.join(root, "Layer/Keys"));
  });

  /** What each link on `page` leads to: relative to it, else from the root. */
  async function leadTo(page: string): Promise<(string | null)[]> {
    const paths = [...(await textOf(page)).matchAll(/\]\(([^)]*)\)|\[\[([^\]]*)\]\]/g)].map((m) => decodeURI(m[1] ?? m[2]));
    const real = (from: string, to: string) => fs.realpath(path.join(root, from, to)).catch(() => null);
    return Promise.all(paths.map(async (to) => (await real(path.dirname(page), to)) ?? (/^\.\.?\//.test(to) ? null : real("", to))));
  }

  for (const [name, place, to] of [
    ["the top level", "top", "Keys.md"],
    ["deeper", { page: "Archive/Old.md" }, "Archive/Old/Keys.md"],
  ] as [string, Place, string][]) {
    test(`links through it lead to the same files after a move to ${name}`, async () => {
      const before = await leadTo("Projects/Keys.md");
      expect(before.length).toBe(8);
      expect(before).not.toContain(null);
      await moveTo("Projects/Keys.md", place)();
      expect(await leadTo(to)).toEqual(before);
    });
  }
});

describe("beside a folder the app stays out of", () => {
  test("a path into it is never taken for a file whose path only ends alike", async () => {
    await writeTree(root, { "Marble/Code/app/README.md": "another\n" });
    await renameTo("Marble/Code/app/README.md", "Guide")();
    expect(await textOf("Projects/Plan.md")).toContain("From the root [a](Code/app/README.md) [b](Code/HANDOFF.md) ![s](Code/app/shot.png)");
  });

  test("a link to something missing in a folder that moves still moves along", async () => {
    await writeTree(root, { "Projects/Plan.md": "[later](Plan/Later.md) [gone](./Gone.md)\n" });
    await renameTo("Projects/Plan.md", "Road")();
    expect(await textOf("Projects/Road.md")).toBe("[later](./Road/Later.md) [gone](./Gone.md)\n");
    await moveTo("Projects/Road.md", "top")();
    expect(await textOf("Road.md")).toBe("[later](./Road/Later.md) [gone](./Projects/Gone.md)\n");
  });

  test("a path from the root into it stays so next to a folder of the same name", async () => {
    // Read from its page, `Code/HANDOFF.md` would be in Projects/Code/, which is there but has no such file.
    await writeTree(root, { "Projects/Code/Other.md": "o\n", "Projects/Plan.md": "[b](Code/HANDOFF.md) [o](Code/Other.md)\n" });
    await moveTo("Projects/Plan.md", { page: "Archive/Old.md" })();
    expect(await textOf("Archive/Old/Plan.md")).toBe("[b](Code/HANDOFF.md) [o](../../Projects/Code/Other.md)\n");
  });

  test("a cover written from the root into it stays as it is", async () => {
    await writeTree(root, { "Projects/Plan.md": '---\ncover: "Code/app/shot.png"\nicon: "../Code/app/shot.png"\n---\n' });
    await moveTo("Projects/Plan.md", { page: "Archive/Old.md" })();
    expect(await textOf("Archive/Old/Plan.md")).toBe('---\ncover: "Code/app/shot.png"\nicon: "../../Code/app/shot.png"\n---\n');
  });
});
