// Pages that are shortcuts (symbolic links), on real files: one the app doesn't
// read (it leads out of the notebook, or into a folder the app stays out of)
// never stops an operation on anything else, and one that leads to another page
// of the notebook is that page, written once.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadSnapshot, planJoin, planRename, type PageOpsStore } from "../src/lib/pageOps.ts";
import { pageOperations, type OpenPages, type Outcome, type PageOps, type PageOpsDeps } from "../src/ui/usePageOps.ts";
import { fsOps } from "./fs-commands.ts";
import { treePaths, writeTree } from "./workspaceTree.ts";

let root = "";
let outside = "";
let stamp = 0;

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
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, `2026-12-22 10.00.0${stamp++}`),
  listTrash: () => fsOps.listTrash(root),
});

/** The operations as the window runs them; `opened`: the page open meanwhile,
 * then every page closed or opened. */
function operations(opened: string[] = [], on = store()): PageOps {
  let open: string | null = opened[0] ?? null;
  const manager: OpenPages = {
    flushAll: async () => true,
    getSnapshot: () => ({ path: open }),
    closeCurrent: async () => {
      opened.push(`close ${open}`);
      open = null;
      return true;
    },
    open: async (page) => {
      opened.push(`open ${page}`);
      open = page;
      return true;
    },
    reopen: async (page) => (open === null ? manager.open(page) : false),
    renamed: () => undefined,
    takeFrontmatter: async () => false,
  };
  const deps: PageOpsDeps = { manager, opening: { current: 0 }, refreshTree: async () => {}, store: on, recoveries: async () => [], journalKept: async () => false };
  return pageOperations(() => deps);
}

const read = (rel: string) => fs.readFile(path.join(root, rel), "utf8");
const done = { kind: "done" };
const question = (outcome: Outcome) => (outcome.kind === "ask" ? outcome.question : null);

const FILES = {
  ".notebookignore": "Code/\n",
  "Code/app/README.md": "[home](../../Home.md) [[Archive]]\n",
  "Home.md": "[a](./Archive.md) [[Archive]] [r](./Notes/Readme.md) [[Readme]]\n",
  "Archive.md": "a\n",
  "Archive/_assets/unused.png": "png",
  "Notes/Plan.md": "p\n",
  "Split/Child.md": "c\n",
};

beforeEach(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-shortcuts-"));
  root = path.join(tmp, "ws");
  outside = path.join(tmp, "elsewhere");
  stamp = 0;
  await writeTree(root, FILES);
  await writeTree(outside, { "Secret.md": "[[Archive]]\n" });
});
afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

describe("a shortcut the app doesn't read stops no operation, and nothing is written through it", () => {
  const SHORTCUTS: [name: string, at: string, to: () => string, target: () => string][] = [
    ["into an ignored folder", "Notes/Readme.md", () => "../Code/app/README.md", () => path.join(root, "Code/app/README.md")],
    ["into an ignored folder, by its whole path", "Notes/Readme.md", () => path.join(root, "Code/app/README.md"), () => path.join(root, "Code/app/README.md")],
    ["that is the ignored folder's own page", "Code/Code.md", () => "app/README.md", () => path.join(root, "Code/app/README.md")],
    ["out of the notebook", "Notes/Readme.md", () => "../../elsewhere/Secret.md", () => path.join(outside, "Secret.md")],
    ["out of the notebook, by its whole path", "Notes/Readme.md", () => path.join(outside, "Secret.md"), () => path.join(outside, "Secret.md")],
  ];
  for (const [name, at, to, target] of SHORTCUTS) {
    test(name, async () => {
      await fs.symlink(to(), path.join(root, at));
      const [link, text] = [await fs.readlink(path.join(root, at)), await fs.readFile(target(), "utf8")];
      const ops = operations();
      expect(await ops.rename("Archive.md", "Old")).toEqual(done);
      expect(await read("Home.md")).toContain("[a](./Old.md) [[Old]]");
      expect(await ops.move("Notes/Plan.md", "top")).toEqual(done);
      expect(await ops.move("Plan.md", { page: "Old.md" })).toEqual(done);
      expect(await ops.join("Split", "Home.md")).toEqual(done);
      expect(await ops.create("top", "New")).toEqual(done);
      // No question about pages that can't be read.
      expect(await ops.remove({ page: "New.md" }, "New")).toMatchObject(done);
      const asked = question(await ops.cleanUpFiles());
      expect(asked?.details[0]).toBe("Old/_assets/unused.png");
      expect(asked?.details.join("\n")).toContain(`A shortcut leads to a file the app doesn't read, so that file may use a file listed here too: “${at}”.`);
      expect(await ops.cleanUpFiles({ files: ["Old/_assets/unused.png"] })).toMatchObject(done);
      expect(await fs.readlink(path.join(root, at))).toBe(link);
      expect(await fs.readFile(target(), "utf8")).toBe(text);
      expect(await treePaths(root)).toContain("Old/Plan.md");
    });
  }

  test("one that was deleted doesn't stop Clean Up either, and the question names it", async () => {
    await fs.symlink("../Code/app/README.md", path.join(root, "Notes/Readme.md"));
    const ops = operations();
    expect(await ops.remove({ page: "Notes/Readme.md" }, "Readme", { confirmed: true })).toMatchObject(done);
    expect(question(await ops.cleanUpFiles())?.details.join("\n")).toContain("“.trash/2026-12-22 10.00.00 deleted/Notes/Readme.md”");
    expect(await ops.cleanUpFiles({ files: ["Archive/_assets/unused.png"] })).toMatchObject(done);
  });
});

describe("the shortcut itself", () => {
  test("is renamed with the links to it, and no title: is written into the file it leads to", async () => {
    await fs.symlink("../Code/app/README.md", path.join(root, "Notes/Readme.md"));
    expect(await operations().rename("Notes/Readme.md", "Q1: Guide")).toEqual(done);
    expect(await read("Home.md")).toBe("[a](./Archive.md) [[Archive]] [r](./Notes/Q1%20-%20Guide.md) [[Q1 - Guide]]\n");
    expect(await fs.readlink(path.join(root, "Notes/Q1 - Guide.md"))).toBe("../Code/app/README.md");
    expect(await read("Code/app/README.md")).toBe(FILES["Code/app/README.md"]);
  });

  test("moves, when it leads somewhere by a whole path, and is deleted", async () => {
    await fs.symlink(path.join(outside, "Secret.md"), path.join(root, "Notes/Readme.md"));
    const ops = operations();
    expect(await ops.move("Notes/Readme.md", { page: "Archive.md" })).toEqual(done);
    expect(await read("Home.md")).toContain("[r](./Archive/Readme.md)");
    expect(question(await ops.remove({ page: "Archive/Readme.md" }, "Readme"))?.details[0]).toContain("1 page links to it");
    expect(await ops.remove({ page: "Archive/Readme.md" }, "Readme", { confirmed: true })).toMatchObject(done);
    expect(await fs.readFile(path.join(outside, "Secret.md"), "utf8")).toBe("[[Archive]]\n");
  });

  test("a folder can join one, and subpages under one keep their place", async () => {
    await fs.symlink("../Code/app/README.md", path.join(root, "Notes/Readme.md"));
    await writeTree(root, { "Notes/Loose/Part.md": "x\n" });
    expect(planJoin(await loadSnapshot(store()), "Notes/Loose", "Notes/Readme.md")).toMatchObject({ kind: "move", moves: [{ from: "Notes/Loose", to: "Notes/Readme", join: true }] });
    expect(await operations().join("Notes/Loose", "Notes/Readme.md")).toEqual(done);
    expect(await operations().rename("Notes/Readme/Part.md", "Piece")).toEqual(done);
    expect(await read("Notes/Readme/Piece.md")).toBe("x\n");
    // Its order: would be in the file the app doesn't change.
    await writeTree(root, { "Notes/Readme/Other.md": "o\n" });
    expect(await operations().reorder({ page: "Notes/Readme.md" }, "Piece", "Other")).toEqual({
      kind: "failed",
      message: "“Readme” is a shortcut to a file the app doesn't read or change, so its subpages can't be reordered here.",
    });
  });

  test("open while its folder moves, it opens again at its new place", async () => {
    await writeTree(root, { "Notes.md": "n\n" });
    await fs.symlink("../Code/app/README.md", path.join(root, "Notes/Readme.md"));
    const opened = ["Notes/Readme.md"];
    expect(await operations(opened).rename("Notes.md", "Memos")).toEqual(done);
    expect(opened).toEqual(["Notes/Readme.md", "close Notes/Readme.md", "open Memos/Readme.md"]);
  });
});

describe("a shortcut to another page of the notebook", () => {
  beforeEach(async () => {
    await writeTree(root, { "Projects/Plan.md": '---\norder:\n  - B\n  - A\n---\n[a](../Archive.md) [[Archive]]\n', "Projects/Plan/A.md": "a\n", "Projects/Plan/B.md": "b\n" });
    await fs.symlink("Projects/Plan.md", path.join(root, "Today.md"));
  });

  test("the page's links are updated once, under its own path", async () => {
    const plan = planRename(await loadSnapshot(store()), "Archive.md", "Old");
    expect(plan).toMatchObject({ kind: "move", writes: [{ path: "Home.md" }, { path: "Projects/Plan.md" }] });
    expect(await operations().rename("Archive.md", "Old")).toEqual(done);
    expect(await read("Projects/Plan.md")).toContain("[a](../Old.md) [[Old]]");
    expect(await read("Today.md")).toBe(await read("Projects/Plan.md"));
    expect((await fs.lstat(path.join(root, "Today.md"))).isSymbolicLink()).toBe(true);
  });

  test("open under the shortcut's name, it is closed first and opened again after", async () => {
    const opened = ["Today.md"];
    let listed = 0;
    const counting: PageOpsStore = { ...store(), listTree: () => (listed++, fsOps.listTree(root)) };
    expect(await operations(opened, counting).rename("Archive.md", "Old")).toEqual(done);
    expect(opened).toEqual(["Today.md", "close Today.md", "open Today.md"]);
    // Closing it saved nothing, so nothing was planned again.
    expect(listed).toBe(1);
  });

  test("the shortcut's own rename asks nothing about the page's title: property, and leaves the page as it is", async () => {
    await writeTree(root, { "Projects/Plan.md": "---\ntitle: Something else\n---\n[[Archive]]\n" });
    expect(await operations().rename("Today.md", "Q1: Now")).toEqual(done);
    expect(await fs.readlink(path.join(root, "Q1 - Now.md"))).toBe("Projects/Plan.md");
    expect(await read("Projects/Plan.md")).toBe("---\ntitle: Something else\n---\n[[Archive]]\n");
  });

  test("a rename under the shortcut's row follows in the page's order: and its links, in one write", async () => {
    await writeTree(root, { "Today/B.md": "b2\n", "Projects/Plan.md": "---\norder:\n  - B\n---\n[b](../Today/B.md)\n" });
    expect(await operations().rename("Today/B.md", "Second")).toEqual(done);
    expect(await read("Projects/Plan.md")).toBe('---\norder:\n  - "Second"\n---\n[b](../Today/Second.md)\n');
  });

  test("a subpage's rename follows in the page's order:, and so does a reorder from the shortcut's row", async () => {
    await writeTree(root, { "Today/A.md": "a2\n", "Today/C.md": "c\n" });
    expect(await operations().rename("Projects/Plan/A.md", "First")).toEqual(done);
    expect(await read("Projects/Plan.md")).toContain('- B\n  - "First"\n');
    const opened = ["Projects/Plan.md"];
    expect(await operations(opened).reorder({ page: "Today.md" }, "C", "A")).toEqual(done);
    expect(await read("Projects/Plan.md")).toMatch(/- "?C"?\n {2}- "?A"?\n/);
    expect(opened).toEqual(["Projects/Plan.md", "close Projects/Plan.md", "open Projects/Plan.md"]);
  });

  test("an image it uses from where the shortcut is isn't offered by Clean Up", async () => {
    await writeTree(root, { "Projects/Plan.md": "![x](./Today/_assets/x.png)\n", "Today/_assets/x.png": "png" });
    const asked = question(await operations().cleanUpFiles());
    expect(asked?.details).toContain("Archive/_assets/unused.png");
    expect(asked?.details.join("\n")).not.toContain("x.png");
    expect(asked?.details.join("\n")).not.toContain("shortcut");
  });

  test("nor is one in a folder it links to from there, which names no file", async () => {
    await writeTree(root, { "Projects/Plan.md": "[all](./Today/_assets/)\n", "Today/_assets/x.png": "png" });
    const asked = question(await operations().cleanUpFiles());
    expect(asked?.details).toContain("Archive/_assets/unused.png");
    expect(asked?.details.join("\n")).not.toContain("x.png");
  });

  test("two shortcuts to one hidden file: its links are updated once", async () => {
    await writeTree(root, { ".hidden/x.md": "[[Archive]]\n" });
    await fs.symlink(".hidden/x.md", path.join(root, "One.md"));
    await fs.symlink(".hidden/x.md", path.join(root, "Two.md"));
    expect(await operations().rename("Archive.md", "Old")).toEqual(done);
    expect(await read(".hidden/x.md")).toBe("[[Old]]\n");
  });
});
