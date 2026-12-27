// The page operations' runner (src/ui/usePageOps.ts) on real files in a temp
// workspace, through the TypeScript copy of the Rust commands, with a
// stand-in for PageManager: what it saves and closes first, what it plans
// again when a page changed meanwhile, and what it opens afterwards. The
// dialogs around it are checked in src/ui/pages.browser.test.tsx.

import childProcess from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FsError, PageMove, PageWrite } from "../src/lib/api.ts";
import { loadSnapshot, sameWorkspace, type PageOpsStore } from "../src/lib/pageOps.ts";
import { runPlanner } from "../src/lib/planners.ts";
import type { Planning } from "../src/lib/planning.ts";
import { pageOperations, type OpenPages, type Outcome, type PageOpsDeps, type RenameUndo } from "../src/ui/usePageOps.ts";
import { fsOps } from "./fs-commands.ts";
import { treePaths, writeTree } from "./workspaceTree.ts";

const execFile = promisify(childProcess.execFile);

let root = "";
let stamp = 0;

const FILES = {
  "Notes.md": "See [[Client A]].\n",
  "Projects.md": "Projects overview.\n",
  "Projects/Client A.md": "Client A notes.\n",
  "Projects/Client A/Brief.md": "The brief, from [Client A](../Client%20A.md).\n",
  "Archive/Old.md": "Old page.\n",
};

const fsStore = (): PageOpsStore => ({
  listTree: () => fsOps.listTree(root),
  ignoredFolders: () => fsOps.ignoredFolders(root),
  readPage: (page) => fsOps.readPage(root, page),
  readPages: (pages) => fsOps.readPages(root, pages),
  readRootOrder: () => fsOps.readRootOrder(root),
  createPage: (page, text, writes) => fsOps.createPage(root, root, page, text, writes),
  duplicatePage: (from, to, pages, writes) => fsOps.duplicatePage(root, root, from, to, pages, writes),
  movePages: (moves, writes) => fsOps.movePages(root, root, moves, writes),
  restorePages: (moves, writes) => fsOps.restorePages(root, root, moves, writes),
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, `2026-11-03 10.00.0${stamp++}`),
  listTrash: () => fsOps.listTrash(root),
});

/** A stand-in for PageManager that logs what the runner asks of it. */
function fakeManager(open: string | null = null) {
  const log: string[] = [];
  const manager = {
    path: open,
    flushOk: true,
    closeOk: true,
    /** Runs while the open page closes (a save that closing makes). */
    whileClosing: null as null | (() => Promise<void>),
    flushAll: async () => {
      log.push("flush");
      return manager.flushOk;
    },
    getSnapshot: () => ({ path: manager.path }),
    closeCurrent: async () => {
      log.push(`close ${manager.path}`);
      if (!manager.closeOk) return false;
      await manager.whileClosing?.();
      manager.path = null;
      return true;
    },
    open: async (page: string) => {
      log.push(`open ${page}`);
      manager.path = page;
      return true;
    },
    reopen: async (page: string) => (manager.path === null ? manager.open(page) : false),
    renamed: (moves: readonly PageMove[]) => log.push(`renamed ${moves.map((m) => `${m.from} > ${m.to}`).join(", ")}`),
    /** Whether the open page takes a change to its frontmatter where it is. */
    takes: true,
    takeFrontmatter: async (write: PageWrite, run: () => Promise<string>) => {
      log.push(`take ${write.path}`);
      if (!manager.takes) return false;
      await run();
      return true;
    },
  };
  return { manager, log };
}

function setUp(manager: OpenPages, store: PageOpsStore = fsStore(), extra: Partial<PageOpsDeps> = {}) {
  const deps: PageOpsDeps = { manager, opening: { current: 0 }, refreshTree: async () => {}, store, ...extra };
  return { deps, ops: pageOperations(() => deps) };
}

const read = (rel: string) => fs.readFile(path.join(root, rel), "utf8");
const writeOutside = (rel: string, text: string) => fs.writeFile(path.join(root, rel), text);

beforeEach(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-opsrunner-"));
  root = path.join(tmp, "ws");
  stamp = 0;
  await writeTree(root, FILES);
});
afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

describe("one page that can't be read stops a rename, and the person is told which and why", () => {
  const refusal = async (store: PageOpsStore = fsStore()) => {
    const before = await treePaths(root);
    const outcome = await setUp(fakeManager().manager, store).ops.rename("Projects/Client A.md", "Client B");
    expect(await treePaths(root)).toEqual(before);
    expect(outcome.kind).toBe("failed");
    return (outcome as { message: string }).message;
  };

  test("not UTF-8", async () => {
    await fs.writeFile(path.join(root, "Odd.md"), Buffer.from([0xff, 0xfe]));
    expect(await refusal()).toBe(
      "1 page can't be read, so its links can't be updated: “Odd.md” (it isn't UTF-8 text). Nothing was changed. Save it as UTF-8 text, or move it out of this folder. Then try again.",
    );
  });

  test("no permission", async () => {
    await fs.chmod(path.join(root, "Archive/Old.md"), 0o000);
    const said = await refusal();
    expect(said).toMatch(/“Archive\/Old\.md” \(the Mac doesn't let the app read it: .*permission denied/i);
    expect(said).toContain("Nothing was changed. Allow reading it in Finder (Get Info, Sharing & Permissions). Then try again.");
    expect(said).not.toContain("iCloud");
  });

  test("only in iCloud Drive, and one that fails otherwise", async () => {
    const store = fsStore();
    const errors: Record<string, FsError> = { "Notes.md": { kind: "notDownloaded" }, "Archive/Old.md": { kind: "io", message: "Input/output error (os error 5)" } };
    const said = await refusal({ ...store, readPages: async (pages) => (await store.readPages(pages)).map((read, i) => (pages[i] in errors ? { error: errors[pages[i]] } : read)) });
    expect(said).toBe(
      "2 pages can't be read, so their links can't be updated: “Archive/Old.md” (Input/output error (os error 5)), “Notes.md” (it's only in iCloud Drive and couldn't be downloaded). Nothing was changed. " +
        "Open it in another app to see what's wrong with it. Go online, or download it in Finder. Then try again.",
    );
  });

  test("many: the first five by name", async () => {
    for (let n = 1; n <= 7; n++) await fs.writeFile(path.join(root, `Odd ${n}.md`), Buffer.from([0xff]));
    expect(await refusal()).toMatch(/^7 pages can't be read, so their links .*“Odd 5\.md” \(it isn't UTF-8 text\), and 2 more\. Nothing/);
  });

  test("a delete isn't stopped, but asks first and says whose links aren't counted", async () => {
    await fs.writeFile(path.join(root, "Odd.md"), Buffer.from([0xff, 0xfe]));
    const asked = await setUp(fakeManager().manager).ops.remove({ page: "Archive/Old.md" }, "Old");
    expect(asked).toMatchObject({ kind: "ask", question: { details: ["1 page can't be read, so links from it aren't counted: “Odd.md” (it isn't UTF-8 text).", expect.any(String)] } });
  });

  test("Clean Up Unused Images… says it of a page in .trash/ too", async () => {
    const event = ".trash/2026-11-03 09.00.00 deleted";
    await writeTree(root, { [`${event}/Gone.md`]: "x\n" });
    await fs.writeFile(path.join(root, event, "Gone.md"), Buffer.from([0xff]));
    const outcome = await setUp(fakeManager().manager).ops.cleanUpFiles();
    expect(outcome).toMatchObject({ kind: "failed", message: expect.stringContaining(`“${event}/Gone.md” (it isn't UTF-8 text). Nothing was moved. Save it as UTF-8 text`) });
  });
});

describe("one page that can't be changed stops a rename that would change it, and is named", () => {
  test.skipIf(process.platform !== "darwin")("a page locked in Finder, and nothing was changed", async () => {
    const locked = path.join(root, "Notes.md");
    await execFile("chflags", ["uchg", locked]);
    try {
      const before = await treePaths(root);
      const outcome = await setUp(fakeManager().manager).ops.rename("Projects/Client A.md", "Client B");
      expect(outcome).toEqual({ kind: "failed", message: expect.stringMatching(/^“Notes\.md” can't be changed \(.*not permitted.*\)\. Nothing was changed\. If it is locked/) });
      expect(await treePaths(root)).toEqual(before);
      expect(await read("Notes.md")).toBe(FILES["Notes.md"]);
      expect(await read("Projects/Client A/Brief.md")).toBe(FILES["Projects/Client A/Brief.md"]);
      // The locked page itself.
      expect(await setUp(fakeManager().manager).ops.rename("Notes.md", "Memos")).toEqual({ kind: "failed", message: expect.stringMatching(/^“Notes\.md” can't be moved \(/) });
    } finally {
      await execFile("chflags", ["nouchg", locked]);
    }
  });
});

describe("a page changed meanwhile", () => {
  test("is planned once more, and the second try updates its links too", async () => {
    const store = fsStore();
    let calls = 0;
    const changing: PageOpsStore = {
      ...store,
      movePages: async (moves, writes) => {
        // Another app edits Notes.md after it was read, once.
        if (calls++ === 0) await writeOutside("Notes.md", "See [[Client A]] and [Client A](Projects/Client%20A.md).\n");
        return store.movePages(moves, writes);
      },
    };
    const { manager } = fakeManager();
    const { ops } = setUp(manager, changing);

    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(calls).toBe(2);
    expect(await read("Notes.md")).toBe("See [[Client B]] and [Client B](./Projects/Client%20B.md).\n");
    expect(await read("Projects/Client B/Brief.md")).toBe("The brief, from [Client B](../Client%20B.md).\n");
  });

  test("again on the second try: the error is shown and nothing has moved", async () => {
    const store = fsStore();
    let n = 0;
    const changing: PageOpsStore = {
      ...store,
      movePages: async (moves, writes) => {
        await writeOutside("Notes.md", `Changed ${n++}: [[Client A]].\n`);
        return store.movePages(moves, writes);
      },
    };
    const { manager } = fakeManager();
    const { ops } = setUp(manager, changing);

    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({
      kind: "failed",
      message: "The file was changed outside the app.",
    });
    expect(n).toBe(2);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });
});

describe("the open page", () => {
  test("is saved first, closed for a plan that moves it, and opened at its new path", async () => {
    const { manager, log } = fakeManager("Projects/Client A.md");
    const { ops } = setUp(manager);
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(log).toEqual([
      "flush",
      "close Projects/Client A.md",
      "renamed Projects/Client A.md > Projects/Client B.md, Projects/Client A > Projects/Client B",
      "open Projects/Client B.md",
    ]);
  });

  test("is closed for a plan that only rewrites it, and opened again where it is", async () => {
    const { manager, log } = fakeManager("Notes.md");
    const { ops } = setUp(manager);
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(log.filter((l) => !l.startsWith("renamed"))).toEqual(["flush", "close Notes.md", "open Notes.md"]);
    expect(await read("Notes.md")).toBe("See [[Client B]].\n");
  });

  test("a page the plan doesn't touch stays open", async () => {
    const { manager, log } = fakeManager("Archive/Old.md");
    const { ops } = setUp(manager);
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(log.filter((l) => !l.startsWith("renamed"))).toEqual(["flush"]);
  });

  test("when closing it saves an edit, it is planned on the saved text, with no conflict", async () => {
    const store = fsStore();
    let moved = 0;
    const counting: PageOpsStore = { ...store, movePages: (m, w) => (moved++, store.movePages(m, w)) };
    const { manager } = fakeManager("Notes.md");
    manager.whileClosing = () => writeOutside("Notes.md", "See [[Client A]], typed just now: [[Client A|A]].\n");
    const { ops } = setUp(manager, counting);

    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(moved).toBe(1);
    expect(await read("Notes.md")).toBe("See [[Client B]], typed just now: [[Client B|A]].\n");
  });

  test("edits that can't be saved stop it before anything is read", async () => {
    const store = fsStore();
    let listed = 0;
    const counting: PageOpsStore = { ...store, listTree: () => (listed++, store.listTree()) };
    const { manager, log } = fakeManager("Notes.md");
    manager.flushOk = false;
    const { ops } = setUp(manager, counting);

    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({
      kind: "failed",
      message: "The open page has edits that can't be saved yet, so nothing was changed.",
    });
    expect(listed).toBe(0);
    expect(log).toEqual(["flush"]);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test("a page that can't be closed stops it, and nothing changes", async () => {
    const { manager, log } = fakeManager("Notes.md");
    manager.closeOk = false;
    const { ops } = setUp(manager);
    expect((await ops.rename("Projects/Client A.md", "Client B")).kind).toBe("failed");
    expect(log).toEqual(["flush", "close Notes.md"]);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test("closed for an operation that then fails is opened again where it was", async () => {
    const store = fsStore();
    const failing: PageOpsStore = {
      ...store,
      movePages: async () => {
        throw { kind: "io", message: "No space left on device" };
      },
    };
    const { manager, log } = fakeManager("Projects/Client A.md");
    const { ops } = setUp(manager, failing);
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "failed", message: "No space left on device" });
    expect(log).toEqual(["flush", "close Projects/Client A.md", "open Projects/Client A.md"]);
  });

  // Gate review, 2026-12-22 (gate1-data-safety.md, finding 2): a step failed and
  // so did putting the page back, as when the disk goes away half way (the cargo
  // test an_operation_that_cant_be_put_back_… has the command itself do it).
  test("closed for an operation that failed half way: the sidebar is listed again, and the page isn't opened at a path it left", async () => {
    const store = fsStore();
    const halfDone: PageOpsStore = {
      ...store,
      movePages: async (moves) => {
        await fs.rename(path.join(root, moves[0].from), path.join(root, moves[0].to));
        throw { kind: "io", message: "No space left on device" };
      },
    };
    const { manager, log } = fakeManager("Projects/Client A.md");
    let listed = 0;
    const { ops } = setUp(manager, halfDone, { refreshTree: async () => void listed++ });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toMatchObject({ kind: "failed" });
    expect(await treePaths(root)).toContain("Projects/Client B.md");
    expect.soft(listed).toBeGreaterThan(0);
    expect.soft(log).not.toContain("open Projects/Client A.md");
    expect.soft(log.at(-1)).toBe("open Projects/Client B.md");
  });

  // A folder that lets entries out and none in stands in for a disk that goes
  // away half way (the contract table's "deny").
  const deny = { dir: true, deny: "add_file" };
  test.runIf(process.platform === "darwin")("a move that couldn't be put back says what moved, and shows its kept record", async () => {
    await writeTree(root, { Locked: deny, "Locked/A.md": "a\n", "Home.md": "[A](./Locked/A.md)\n", Zed: deny, "Zed/Other.md": "[A](../Locked/A.md)\n" });
    const store = fsStore();
    // The app's command keeps the journal then (pageops.rs run); the copy has none.
    const journaled: PageOpsStore = {
      ...store,
      movePages: (moves, writes) => store.movePages(moves, writes).catch((e) => Promise.reject(e.kind === "halfDone" ? { ...e, kept: true } : e)),
    };
    const { manager, log } = fakeManager("Locked/A.md");
    let shown = 0;
    const { ops } = setUp(manager, journaled, { onUnfinished: () => void shown++ });
    const outcome = await ops.move("Locked/A.md", "top");
    expect(outcome).toMatchObject({ kind: "failed" });
    const { message } = outcome as Extract<Outcome, { kind: "failed" }>;
    expect(message).toMatch(/^It stopped half way, and what was done couldn't be put back: .*permission denied.*\. Moved already: “Locked\/A\.md” \(now “A\.md”\)\. The rest is recorded: /);
    expect(message).toContain("“Zed/Other.md” can't be changed");
    expect(message).not.toContain("Nothing was changed");
    expect(message).not.toContain("Changed already"); // Home.md was put back
    expect(await read("Home.md")).toBe("[A](./Locked/A.md)\n");
    expect(shown).toBe(1);
    expect(log.at(-1)).toBe("open A.md");
  });

  test.runIf(process.platform === "darwin")("a delete that couldn't be put back says so, and its event says what it holds", async () => {
    // A folder that can't be written can't go to another folder either.
    await writeTree(root, { Locked: deny, "Locked/A.md": "a\n", "Locked/A/Sub.md": "s\n", "Locked/A": { dir: true, mode: "0500" } });
    const { manager, log } = fakeManager("Locked/A.md");
    let listed = 0;
    const { ops } = setUp(manager, undefined, { refreshTree: async () => void listed++ });
    const outcome = await ops.remove({ page: "Locked/A.md" }, "A", { confirmed: true });
    expect(outcome).toMatchObject({ kind: "failed", message: expect.stringMatching(/Moved already: “Locked\/A\.md” \(now “\.trash\/[^”]+ deleted\/Locked\/A\.md”\)\. Trash… puts back what is in the Trash\.$/) });
    expect(listed).toBeGreaterThan(0);
    expect(log.filter((entry) => entry.startsWith("open"))).toEqual([]);
    const [event] = await ops.listTrash();
    expect(event.deleted).toEqual(["Locked/A.md"]);
    await fs.chmod(path.join(root, "Locked/A"), 0o700); // so it can be removed
  });

  test("deleted with its parent is closed, and nothing is open afterwards", async () => {
    const { manager, log } = fakeManager("Projects/Client A/Brief.md");
    const { ops } = setUp(manager);
    // Brief goes along with Client A, and Notes links in: it asks first.
    const asked = await ops.remove({ page: "Projects/Client A.md" }, "Client A");
    expect(asked.kind).toBe("ask");
    expect(log).toEqual(["flush"]);
    expect(await ops.remove({ page: "Projects/Client A.md" }, "Client A", { confirmed: true })).toMatchObject({ kind: "done" });
    expect(log).toEqual(["flush", "flush", "close Projects/Client A/Brief.md"]);
    expect(manager.path).toBeNull();
    expect(await read(".trash/2026-11-03 10.00.00 deleted/Projects/Client A/Brief.md")).toBe(FILES["Projects/Client A/Brief.md"]);
  });
});

describe("afterwards", () => {
  test("a new page is opened; the listing is refreshed first", async () => {
    const { manager, log } = fakeManager("Notes.md");
    const { ops } = setUp(manager, fsStore(), {
      refreshTree: async () => {
        log.push("listed");
      },
    });
    expect(await ops.create({ page: "Notes.md" }, "Child")).toEqual({ kind: "done" });
    expect(log).toEqual(["flush", "listed", "open Notes/Child.md"]);
    expect(await read("Notes/Child.md")).toBe("");
  });

  test("a moved page's row is shown, and expanded rows follow the move", async () => {
    const shown: string[] = [];
    const moved: PageMove[][] = [];
    const { manager } = fakeManager();
    const { ops } = setUp(manager, fsStore(), { reveal: (p) => shown.push(p), onMoved: (m) => moved.push([...m]) });
    expect(await ops.move("Projects/Client A.md", { page: "Notes.md" })).toEqual({ kind: "done" });
    expect(shown).toEqual(["Notes/Client A.md"]);
    expect(moved).toEqual([
      [
        { from: "Projects/Client A.md", to: "Notes/Client A.md" },
        { from: "Projects/Client A", to: "Notes/Client A" },
      ],
    ]);
  });
});

describe("join", () => {
  const SPLIT = { "Work.md": "See [c](Split/Inner.md).\n", "Split/Inner.md": "Inner.\n" };

  test("the open page in the folder is saved, closed, and opened where it went; its row is shown; Back and Forward follow", async () => {
    await writeTree(root, SPLIT);
    const { manager, log } = fakeManager("Split/Inner.md");
    const shown: string[] = [];
    const moved: string[] = [];
    const { ops } = setUp(manager, fsStore(), {
      reveal: (page) => shown.push(page),
      onMoved: (moves) => moved.push(...moves.map((m) => `${m.from} > ${m.to}`)),
    });
    expect(await ops.join("Split", "Work.md")).toEqual({ kind: "done" });
    expect(await read("Work/Inner.md")).toBe("Inner.\n");
    expect(await read("Work.md")).toBe("See [c](./Work/Inner.md).\n");
    expect(log).toEqual(["flush", "close Split/Inner.md", "renamed Split > Work", "open Work/Inner.md"]);
    expect(shown).toEqual(["Work/Inner.md"]);
    expect(moved).toEqual(["Split > Work"]);
  });

  test("a page that isn't touched stays open", async () => {
    await writeTree(root, SPLIT);
    const { manager, log } = fakeManager("Notes.md");
    const { ops } = setUp(manager);
    expect(await ops.join("Split", "Work.md")).toEqual({ kind: "done" });
    expect(log).toEqual(["flush", "renamed Split > Work"]);
  });

  test("what can't be joined any more is said, and nothing changes", async () => {
    await writeTree(root, { ...SPLIT, "Work/Own.md": "Own.\n" });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    const before = await treePaths(root);
    const outcome = await ops.join("Split", "Work.md");
    expect(outcome).toMatchObject({ kind: "failed" });
    expect((outcome as { message: string }).message).toContain("can't be joined any more");
    expect(await treePaths(root)).toEqual(before);
  });

  test("pages that can't be read: named, and nothing is done (no going on)", async () => {
    await writeTree(root, SPLIT);
    await fs.writeFile(path.join(root, "Odd.md"), Buffer.from([0xff, 0xfe]));
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    const refused = await ops.join("Split", "Work.md");
    expect(refused).toMatchObject({ kind: "failed" });
    expect((refused as { message: string }).message).toContain("“Odd.md”");
    await expect(read("Work/Inner.md")).rejects.toThrow();
  });

  test("a page made there meanwhile stops it, planned again, and it says why", async () => {
    await writeTree(root, SPLIT);
    const store = fsStore();
    const racing: PageOpsStore = {
      ...store,
      movePages: async (moves, writes) => {
        await writeTree(root, { "Work/New.md": "new\n" });
        return store.movePages(moves, writes);
      },
    };
    const { manager } = fakeManager();
    const { ops } = setUp(manager, racing);
    const outcome = await ops.join("Split", "Work.md");
    expect((outcome as { message: string }).message).toContain("can't be joined any more");
    expect(await read("Split/Inner.md")).toBe("Inner.\n");
    expect(await read("Work.md")).toBe(SPLIT["Work.md"]);
  });
});

test("a rename that can't change its parent's order: without losing something says so, and loses nothing", async () => {
  const text = "---\norder: [Client A, # the main one\n  Other]\n---\nProjects overview.\n";
  await writeOutside("Projects.md", text);
  const { manager } = fakeManager();
  const { ops } = setUp(manager);
  const outcome = await ops.rename("Projects/Client A.md", "Client B");
  expect(outcome).toMatchObject({ kind: "done", note: expect.stringContaining("Projects") });
  expect((outcome as { note: string }).note).toContain("The order of pages kept in “Projects” can't be changed");
  expect(await read("Projects.md")).toBe(text);
  expect(await read("Projects/Client B.md")).toBe("Client A notes.\n");
});

test("a page named _assets: a new subpage or a move into it is refused, saying why, with nothing made", async () => {
  await writeTree(root, { "_assets.md": "A page.\n", "_assets/p.png": "png" });
  const { manager } = fakeManager();
  const { ops } = setUp(manager);
  const before = await treePaths(root);
  for (const outcome of [await ops.create({ page: "_assets.md" }, "Child"), await ops.createSubpage("_assets.md", "Child"), await ops.move("Notes.md", { page: "_assets.md" })]) {
    expect(outcome).toMatchObject({ kind: "failed", message: expect.stringContaining("images and files") });
  }
  expect(await treePaths(root)).toEqual(before);
});

describe("links that couldn't follow", () => {
  const SPLIT = {
    "File #1.md": "A page named with a #.\n",
    "Split/Sub.md": "Sub.\n",
    "Index.md": "See [[Split/Sub]] and [sub](Split/Sub.md).\n",
    "Loose.md": "Loose.\n",
    "Far/Loose2.md": "Far.\n",
  };

  test("a join asks first, with nothing changed; its answer goes on, and says so", async () => {
    await writeTree(root, SPLIT);
    const { manager, log } = fakeManager();
    const { ops } = setUp(manager);
    const outcome = await ops.join("Split", "File #1.md");
    expect(outcome).toMatchObject({ kind: "ask", question: { confirmLabel: "Go on", danger: false, answer: { despiteLinks: true } } });
    const question = (outcome as Extract<Outcome, { kind: "ask" }>).question;
    expect(question.message).toContain("1 link");
    expect(question.message).toContain("Index");
    expect(question.details.join(" ")).toContain("# ^ [ ] |");
    expect(log).toEqual(["flush"]);
    expect(await read("Index.md")).toBe(SPLIT["Index.md"]);
    expect(await treePaths(root)).toContain("Split/Sub.md");

    expect(await ops.join("Split", "File #1.md", question.answer)).toMatchObject({ kind: "done", note: expect.stringContaining("1 link") });
    expect(await read("Index.md")).toBe("See [[Split/Sub]] and [sub](./File%20%231/Sub.md).\n");
    expect(await read("File #1/Sub.md")).toBe("Sub.\n");
  });

  test("a property the app can't edit asks too, and doesn't blame wikilinks", async () => {
    await writeTree(root, { ...SPLIT, "Index.md": '---\nup: &x "[[Split/Sub]]"\nother: *x\n---\nText.\n' });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    const outcome = await ops.rename("Split/Sub.md", "Renamed");
    expect(outcome).toMatchObject({ kind: "ask", question: { details: [], answer: { despiteLinks: true } } });
    expect(await read("Split/Sub.md")).toBe("Sub.\n");
  });

  test("a move into such a page too", async () => {
    await writeTree(root, { ...SPLIT, "Index.md": "See [[Far/Loose2]].\n" });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    const outcome = await ops.move("Far/Loose2.md", { page: "File #1.md" });
    expect(outcome.kind).toBe("ask");
    expect(await read("Far/Loose2.md")).toBe("Far.\n");
    await ops.move("Far/Loose2.md", { page: "File #1.md" }, { despiteLinks: true });
    expect(await read("File #1/Loose2.md")).toBe("Far.\n");
  });

  test("with nothing to say it doesn't ask", async () => {
    await writeTree(root, { ...SPLIT, "Index.md": "See [sub](Split/Sub.md).\n" });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    expect(await ops.join("Split", "File #1.md")).toEqual({ kind: "done" });
    expect(await read("Index.md")).toBe("See [sub](./File%20%231/Sub.md).\n");
  });

  test("a wikilink that finds its page by name alone keeps working, so it isn't asked about", async () => {
    await writeTree(root, { ...SPLIT, "Index.md": "See [[Sub]].\n" });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    expect(await ops.join("Split", "File #1.md")).toEqual({ kind: "done" });
    expect(await read("Index.md")).toBe("See [[Sub]].\n");
  });

  test("a page that can't be read stops it before the question about links", async () => {
    await writeTree(root, SPLIT);
    const store = fsStore();
    const { manager } = fakeManager();
    const { ops } = setUp(manager, {
      ...store,
      readPages: async (pages) => (await store.readPages(pages)).map((read, i) => (pages[i] === "Loose.md" ? { error: { kind: "notUtf8" } } : read)),
    });
    const first = await ops.join("Split", "File #1.md");
    expect(first).toMatchObject({ kind: "failed" });
    expect((first as { message: string }).message).toContain("“Loose.md”");
  });
});

describe("reorder", () => {
  test("the page open whose order: is written takes it where it is: saved first, then written, and never closed", async () => {
    const { manager, log } = fakeManager("Projects.md");
    const { ops } = setUp(manager);
    await writeOutside("Projects/Another.md", "Another.\n");
    expect(await ops.reorder({ page: "Projects.md" }, "Client A", "Another")).toEqual({ kind: "done" });
    expect(log).toEqual(["flush", "take Projects.md"]);
    expect(await read("Projects.md")).toContain('order:\n  - "Client A"\n  - "Another"\n');
  });

  test("a page open that can't take its order: where it is: saved first, closed, written, opened again", async () => {
    const { manager, log } = fakeManager("Projects.md");
    manager.takes = false;
    await writeTree(root, { "Projects/Another.md": "Another.\n" });
    const { ops } = setUp(manager);
    expect(await ops.reorder({ page: "Projects.md" }, "Client A", "Another")).toEqual({ kind: "done" });
    expect(await read("Projects.md")).toBe('---\norder:\n  - "Client A"\n  - "Another"\n---\nProjects overview.\n');
    expect(log).toEqual(["flush", "take Projects.md", "close Projects.md", "open Projects.md"]);
  });

  test("another page stays open, untouched", async () => {
    const { manager, log } = fakeManager("Notes.md");
    const { ops } = setUp(manager);
    expect(await ops.reorder("top", "Projects", "Archive")).toEqual({ kind: "done" });
    expect(await read(".notebook-root.md")).toBe('---\norder:\n  - "Projects"\n  - "Archive"\n  - "Notes"\n---\n');
    expect(log).toEqual(["flush"]);
  });

  test("where it already is, nothing closes or is written", async () => {
    const { manager, log } = fakeManager("Projects.md");
    const { ops } = setUp(manager);
    expect(await ops.reorder("top", "Archive", "Notes")).toEqual({ kind: "done" });
    expect(log).toEqual(["flush"]);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test("a .notebook-root.md another device made meanwhile isn't replaced: it is read and planned again", async () => {
    const store = fsStore();
    let calls = 0;
    const racing: PageOpsStore = {
      ...store,
      movePages: async (moves, writes) => {
        if (calls++ === 0) await writeOutside(".notebook-root.md", "---\norder:\n  - Notes\n  - Archive\n---\n");
        return store.movePages(moves, writes);
      },
    };
    const { manager } = fakeManager();
    const { ops } = setUp(manager, racing);
    expect(await ops.reorder("top", "Projects", "Archive")).toEqual({ kind: "done" });
    expect(calls).toBe(2);
    expect(await read(".notebook-root.md")).toBe('---\norder:\n  - Notes\n  - "Projects"\n  - Archive\n---\n');
  });

  test("a page changed meanwhile: its edit stays and the order goes on top of it", async () => {
    await writeOutside("Projects.md", "---\ntitle: x\n---\nOne.\n");
    await writeTree(root, { "Projects/Another.md": "Another.\n" });
    const store = fsStore();
    let calls = 0;
    const racing: PageOpsStore = {
      ...store,
      movePages: async (moves, writes) => {
        if (calls++ === 0) await writeOutside("Projects.md", "---\ntitle: x\n---\nChanged.\n");
        return store.movePages(moves, writes);
      },
    };
    const { manager } = fakeManager();
    const { ops } = setUp(manager, racing);
    expect(await ops.reorder({ page: "Projects.md" }, "Client A", "Another")).toEqual({ kind: "done" });
    expect(await read("Projects.md")).toBe('---\ntitle: x\norder:\n  - "Client A"\n  - "Another"\n---\nChanged.\n');
  });

  test("what stops it is said, and the page closed for nothing isn't", async () => {
    await writeOutside("Projects.md", "---\norder: 3\n---\nBody.\n");
    await writeTree(root, { "Projects/Another.md": "Another.\n" });
    const { manager, log } = fakeManager("Projects.md");
    const { ops } = setUp(manager);
    const outcome = await ops.reorder({ page: "Projects.md" }, "Client A", "Another");
    expect(outcome).toMatchObject({ kind: "failed" });
    expect((outcome as { message: string }).message).toContain("“Projects” has properties that can't be read, or an order in them that isn't a list of names");
    expect(log).toEqual(["flush"]);
    await writeOutside(".notebook-root.md", "---\norder: 3\n---\n");
    const atTop = await ops.reorder("top", "Projects", "Archive");
    expect((atTop as { message: string }).message).toContain(".notebook-root.md has properties that can't be read, or an order in them that isn't a list of names");
    expect((atTop as { message: string }).message).toContain("the top-level pages");
    expect(await read(".notebook-root.md")).toBe("---\norder: 3\n---\n");
  });

  test("a read-only workspace refuses it in the command too", async () => {
    await writeTree(root, { ".notebook-app/format.json": '{"format": "0.99"}' });
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    expect(await ops.reorder("top", "Projects", "Archive")).toMatchObject({ kind: "failed" });
    await expect(read(".notebook-root.md")).rejects.toThrow();
  });
});

describe("another folder opened meanwhile", () => {
  test("stops it before anything changes, and nothing is said or opened", async () => {
    const { manager, log } = fakeManager();
    const store = fsStore();
    const opening = { current: 0 };
    const slow: PageOpsStore = {
      ...store,
      listTree: async () => {
        // "Change folder…" picks another folder while the workspace is read.
        opening.current++;
        return store.listTree();
      },
    };
    const { ops } = setUp(manager, slow, { opening });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "dropped" });
    expect(await ops.create("top", "New")).toEqual({ kind: "dropped" });
    expect(log).toEqual(["flush", "flush"]);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test("an operation waiting its turn stays with the folder open when it was asked", async () => {
    const { manager, log } = fakeManager();
    const store = fsStore();
    const opening = { current: 0 };
    let release = () => {};
    const held: PageOpsStore = {
      ...store,
      createPage: async (page, text, writes) => {
        await new Promise<void>((resolve) => (release = resolve));
        return store.createPage(page, text, writes);
      },
    };
    const { ops } = setUp(manager, held, { opening });
    const first = ops.create("top", "First");
    // Asked while the first still runs; its turn comes after another folder opened.
    const second = ops.create("top", "Second");
    // The first has come as far as its command.
    await new Promise((r) => setTimeout(r, 100));
    opening.current++;
    release();
    expect(await first).toEqual({ kind: "dropped" });
    expect(await second).toEqual({ kind: "dropped" });
    await expect(read("Second.md")).rejects.toThrow();
    expect(log).toEqual(["flush"]);
  });

  test("the command refuses what was planned on the folder that was open: neither folder changes, nothing is said or opened", async () => {
    // "Change folder…" finishes after the plan was made, before the app knows:
    // the commands act on the folder open then, and the plan names the old one.
    const other = `${root}-other`;
    await writeTree(other, FILES);
    const planned = root;
    let open = root;
    const store: PageOpsStore = {
      ...fsStore(),
      listTree: async () => {
        const listed = await fsOps.listTree(root);
        open = other;
        return listed;
      },
      createPage: (page, text, writes) => fsOps.createPage(open, planned, page, text, writes),
      movePages: (moves, writes) => fsOps.movePages(open, planned, moves, writes),
      restorePages: (moves, writes) => fsOps.restorePages(open, planned, moves, writes),
      moveToTrash: (paths) => fsOps.moveToTrash(open, planned, paths, "2026-11-03 10.00.00"),
    };
    const { manager, log } = fakeManager("Notes.md");
    const { ops } = setUp(manager, store);
    const files = [...Object.keys(FILES)].sort();

    expect(await ops.create("top", "New")).toEqual({ kind: "dropped" });
    open = root;
    expect(await ops.rename("Notes.md", "Ideas")).toEqual({ kind: "dropped" });
    open = root;
    expect(await ops.remove({ page: "Archive/Old.md" }, "Old")).toEqual({ kind: "dropped" });

    expect(await treePaths(root)).toEqual(files);
    expect(await treePaths(other)).toEqual(files);
    // The open page was closed for the rename: it belonged to the old folder.
    expect(log).toContain("close Notes.md");
    expect(log.filter((l) => l.startsWith("open "))).toEqual([]);
    await fs.rm(other, { recursive: true, force: true });
  });
});

test("a delete or rename never closes the open page's letter-case twin (a case-sensitive disk)", async () => {
  // In memory: a Mac's disk can't hold both names.
  const trashed: string[][] = [];
  const twins: PageOpsStore = {
    listTree: async () => [
      { name: "Notes.md", path: "Notes.md", kind: "file" },
      { name: "notes.md", path: "notes.md", kind: "file" },
    ],
    ignoredFolders: async () => [],
    readPage: async () => ({ text: "", hash: "h" }),
    readPages: async (pages) => pages.map(() => ({ text: "", hash: "h" })),
    readRootOrder: async () => null,
    createPage: async () => "h",
    duplicatePage: async () => "",
    movePages: async () => [],
    restorePages: async () => [],
    moveToTrash: async (paths) => {
      trashed.push(paths);
      return ".trash/x deleted";
    },
    listTrash: async () => [],
  };
  const { manager, log } = fakeManager("Notes.md");
  const { ops } = setUp(manager, twins);
  expect(await ops.remove({ page: "notes.md" }, "notes")).toMatchObject({ kind: "done" });
  expect(trashed).toEqual([["notes.md"]]);
  expect(log).not.toContain("close Notes.md");
  // Nor does a rename of the twin.
  expect(await ops.rename("notes.md", "Ideas")).toMatchObject({ kind: "done" });
  expect(log).not.toContain("close Notes.md");
});

describe("restore", () => {
  test("puts an event back; where its name is taken since, asks first and then restores it as Name (2)", async () => {
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    await ops.remove({ page: "Archive/Old.md" }, "Old");
    const [event] = await ops.listTrash();
    await writeOutside("Archive/old.md", "A new one.\n");
    const before = await treePaths(root);
    expect(await ops.restore(event)).toEqual({
      kind: "ask",
      question: {
        title: "Restore as “Old (2)”?",
        message: "",
        details: ["“Old” is taken there now, so it comes back as “Old (2)”.", "Nothing that is there now is changed."],
        confirmLabel: "Restore as “Old (2)”",
        danger: false,
        answer: { renameTaken: true },
      },
    });
    // Asking changed nothing.
    expect(await treePaths(root)).toEqual(before);
    expect(await ops.restore(event, { renameTaken: true })).toEqual({ kind: "done", note: "Back as “Old (2)”." });
    expect(await read("Archive/old.md")).toBe("A new one.\n");
    expect(await read("Archive/Old (2).md")).toBe('---\ntitle: "Old"\n---\nOld page.\n');
  });

  test("puts an event back where it was when the name is free", async () => {
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    await ops.remove({ page: "Archive/Old.md" }, "Old");
    const [event] = await ops.listTrash();
    expect(await ops.restore(event)).toEqual({ kind: "done" });
    expect(await read("Archive/Old.md")).toBe("Old page.\n");
  });

  test("of an event listed before its pages followed a rename goes by where they are now", async () => {
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    // A folder without a page that holds one: only the event's own account tells
    // it from a folder above what was deleted.
    await writeTree(root, { "Projects/Box/A.md": "a\n" });
    await ops.remove({ folder: "Projects/Box" }, "Box", { confirmed: true });
    const [event] = await ops.listTrash();
    await ops.rename("Projects.md", "Work");
    await writeTree(root, { "Work/Box/New.md": "new\n" });
    const [now] = await ops.listTrash();
    expect([event.deleted, now.deleted]).toEqual([["Projects/Box"], ["Work/Box"]]);
    expect(await ops.restore({ ...now, deleted: event.deleted })).toMatchObject({ kind: "ask", question: { title: "Restore as “Box (2)”?" } });
  });

  test("of an event that isn't in .trash/ any more says so", async () => {
    const { manager } = fakeManager();
    const { ops } = setUp(manager);
    await ops.remove({ page: "Archive/Old.md" }, "Old");
    const [event] = await ops.listTrash();
    expect(await ops.restore(event)).toEqual({ kind: "done" });
    expect(await ops.restore(event)).toEqual({ kind: "failed", message: "It isn't in the Trash any more." });
  });
});

// Review of 2026-12-22: a page of megabytes that holds thousands of the links a
// new name takes. Its title was read from its whole text for each of them, and
// the dialog listed them all.
test("a question about thousands of links lists some, says how many more, and reads their page's title once", async () => {
  const links = 3000;
  await writeTree(root, { "Big.md": "See [[Client A]].\n".repeat(links) });
  const match = vi.spyOn(String.prototype, "match");
  const outcome = await setUp(fakeManager().manager).ops.create("top", "Client A");
  const readings = match.mock.contexts.filter((text) => String(text).length > links).length;
  match.mockRestore();
  if (outcome.kind !== "ask") throw new Error(JSON.stringify(outcome));
  const { message, details } = outcome.question;
  expect(message).toContain(`${links + 1} links that open it now`);
  expect(details).toHaveLength(201);
  expect(details[0]).toBe("“Big”: [[Client A]]");
  expect(details[200]).toBe(`and ${links + 1 - 200} more`);
  expect(readings).toBeLessThan(10);
});

// Review of 2026-12-22: a big notebook is planned away from the window
// (lib/planning.ts), so the person goes on typing while a plan is worked out,
// and the plan knows nothing of it.
describe("while a plan is worked out away from the window", () => {
  /** A planning like the worker's, during which `meanwhile` happens. */
  const during = (meanwhile: (time: number) => Promise<void>) => {
    let times = 0;
    const planning: Planning = async (name, ...args) => {
      await meanwhile(++times);
      return { value: runPlanner(name, args) as never, away: true };
    };
    return { planning, times: () => times };
  };

  test("a link typed meanwhile to the page that is renamed follows it", async () => {
    // The save the runner asks for writes what was typed.
    const { manager } = fakeManager("Notes.md");
    const { planning, times } = during(async (time) => {
      if (time > 1) return;
      manager.flushAll = async () => {
        manager.flushAll = async () => true;
        await writeOutside("Projects.md", "Typed: [[Client A]] and [it](./Projects/Client%20A.md).\n");
        return true;
      };
    });
    const { ops } = setUp(manager, fsStore(), { planning });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(times()).toBe(2);
    expect(await read("Projects.md")).toBe("Typed: [[Client B]] and [it](./Projects/Client%20B.md).\n");
  });

  test("an image linked meanwhile isn't cleaned up", async () => {
    await writeTree(root, { "_assets/one.png": "1", "_assets/two.png": "2" });
    const { planning } = during((time) => (time === 1 ? writeOutside("Notes.md", "Now ![x](./_assets/one.png)\n") : Promise.resolve()));
    const { ops } = setUp(fakeManager().manager, fsStore(), { planning, recoveries: async () => [], journalKept: async () => false });
    expect(await ops.cleanUpFiles({ files: ["_assets/one.png", "_assets/two.png"] })).toMatchObject({ kind: "done", note: expect.stringContaining("1 unused file ") });
    expect(await treePaths(root)).toContain("_assets/one.png");
    expect(await treePaths(root)).not.toContain("_assets/two.png");
  });

  test("edits that can't be saved stop it", async () => {
    const { manager } = fakeManager("Notes.md");
    const { planning } = during(async () => void (manager.flushOk = false));
    const { ops } = setUp(manager, fsStore(), { planning });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "failed", message: "The open page has edits that can't be saved yet, so nothing was changed." });
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test("someone who goes on typing doesn't stop it: the last try is made in the window", async () => {
    const { planning, times } = during((time) => writeOutside("Notes.md", `Typing ${time}, [[Client A]]\n`));
    const { ops } = setUp(fakeManager().manager, fsStore(), { planning });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(times()).toBe(3);
    expect(await read("Notes.md")).toBe("Typing 3, [[Client B]]\n");
  });

  test("but not with a page so big that the window would stand still: it says so and changes nothing", async () => {
    await writeTree(root, { "Huge.md": "word ".repeat(250_000) });
    const { planning, times } = during((time) => writeOutside("Notes.md", `Typing ${time}, [[Client A]]\n`));
    const { ops } = setUp(fakeManager().manager, fsStore(), { planning });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({
      kind: "failed",
      message: "Pages kept changing while this was worked out, so nothing was changed. Try again.",
    });
    expect(times()).toBe(4);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES), "Huge.md"].sort());
  });

  test("the page manager is told what moves while it does, and whether it did", async () => {
    const { manager } = fakeManager();
    const told: string[] = [];
    const watched: OpenPages = { ...manager, moving: (moves, done) => (told.push(moves[0].to), void done.then((did) => told.push(String(did)))) };
    const store = fsStore();
    const { ops } = setUp(watched, { ...store, movePages: async (moves, writes) => (told.push("moves"), store.movePages(moves, writes)) });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(told).toEqual(["moves", "Projects/Client B.md", "true"]);
    const { ops: failing } = setUp(watched, { ...store, movePages: () => Promise.reject({ kind: "io", message: "no" }) });
    await failing.rename("Projects/Client B.md", "Client C");
    expect(told.slice(3)).toEqual(["Projects/Client C.md", "false"]);
  });

  /** The person typing in the open page, `type` by `type`; what they typed is on the disk once it is saved. */
  function person(page: string) {
    const { manager } = fakeManager(page);
    const typed = { text: null as string | null, at: -1, edits: 0, pauses: [] as number[] };
    const typing = {
      pause: async (ms: number) => void typed.pauses.push(ms),
      since: (at: number) => typed.at >= at,
    };
    const opened: OpenPages = {
      ...manager,
      get edits() {
        return typed.edits;
      },
      flushAll: async () => {
        if (typed.text !== null) await writeOutside(page, typed.text);
        typed.text = null;
        return true;
      },
    };
    const type = (text: string) => void ([typed.text, typed.at, typed.edits] = [text, performance.now(), typed.edits + 1]);
    return { manager: opened, typing, type, pauses: typed.pauses };
  }

  // The review of the joined app, 2026-12-23, 1: the disk was read once more after the
  // plan, and what was typed in that time was in no plan.
  test.each([
    [true, false],
    [true, true],
    [false, false],
    [false, true],
  ])("a link typed while the notebook is read for the last time follows too (planned away: %s, saved by itself meanwhile: %s)", async (away, saved) => {
    // (A page the plan doesn't touch, so it stays open.)
    const { manager, typing, type } = person("Archive/Old.md");
    const store = fsStore();
    let reads = 0;
    const slow: PageOpsStore = {
      ...store,
      readPages: async (pages) => {
        const read = await store.readPages(pages);
        if (++reads === (away ? 2 : 1)) {
          type("Now [[Client A]].\n");
          if (saved) await manager.flushAll();
        }
        return read;
      },
    };
    const planning: Planning = async (name, ...args) => ({ value: runPlanner(name, args) as never, away });
    const { ops } = setUp(manager, slow, { planning, typing });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(await read("Archive/Old.md")).toBe("Now [[Client B]].\n");
  });

  test("typing uses up no tries, however big a page is: it is planned again after each pause", async () => {
    await writeTree(root, { "Huge.md": "word ".repeat(250_000) });
    const { manager, typing, type, pauses } = person("Notes.md");
    const { planning, times } = during(async (time) => void (time < 8 && type(`Typing ${time}, [[Client A]]\n`)));
    const { ops } = setUp(manager, fsStore(), { planning, typing });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "done" });
    expect(times()).toBe(8);
    expect(pauses).toEqual(Array(7).fill(700));
    expect(await read("Notes.md")).toBe("Typing 7, [[Client B]]\n");
  });

  test("somebody who never pauses is told after a minute", async () => {
    await writeTree(root, { "Huge.md": "word ".repeat(250_000) });
    const { manager, typing, type } = person("Notes.md");
    let minute = 0;
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + minute);
    const { planning, times } = during(async (time) => (type(`Typing ${time}\n`), void (minute += 9_000)));
    const { ops } = setUp(manager, fsStore(), { planning, typing });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toMatchObject({ kind: "failed", message: expect.stringContaining("Pages kept changing") });
    clock.mockRestore();
    expect(times()).toBe(7);
    expect(await treePaths(root)).toEqual([...Object.keys(FILES), "Huge.md"].sort());
  });

  test("a question isn't put under the fingers of somebody who is typing", async () => {
    const { manager, typing, pauses } = person("Notes.md");
    const { planning } = during(async () => {});
    const { ops } = setUp(manager, fsStore(), { planning, typing });
    // (Pages under it go along: that is asked first.)
    expect(await ops.remove({ page: "Projects/Client A.md" }, "Client A")).toMatchObject({ kind: "ask", question: { late: true } });
    expect(pauses).toEqual([700]);
  });

  test("nor one that is late because the disk is slow, with nothing planned away", async () => {
    const { manager, typing, type, pauses } = person("Notes.md");
    const store = fsStore();
    const slow: PageOpsStore = { ...store, listTree: async () => (type("Typing.\n"), store.listTree()) };
    const { ops } = setUp(manager, slow, { typing });
    expect(await ops.remove({ page: "Projects/Client A.md" }, "Client A")).toMatchObject({ kind: "ask", question: { late: true } });
    expect(pauses).toEqual([700]);
    // Nobody typed: it is asked at once, as ever.
    const { ops: quiet } = setUp(person("Notes.md").manager, store, { typing: { pause: async () => void pauses.push(0), since: () => false } });
    expect(await quiet.remove({ page: "Projects/Client A.md" }, "Client A")).toMatchObject({ kind: "ask", question: expect.not.objectContaining({ late: true }) });
    expect(pauses).toEqual([700]);
  });

  test("another folder opened meanwhile: nothing is changed or said", async () => {
    const { planning } = during(async () => void deps.opening.current++);
    const { ops, deps } = setUp(fakeManager().manager, fsStore(), { planning });
    expect(await ops.rename("Projects/Client A.md", "Client B")).toEqual({ kind: "dropped" });
    expect(await treePaths(root)).toEqual([...Object.keys(FILES)].sort());
  });

  test.each<[string, () => Promise<void>]>([
    ["a page's text", () => writeOutside("Notes.md", "other\n")],
    ["a new page", () => writeOutside("New.md", "new\n")],
    ["a new empty folder", async () => void (await fs.mkdir(path.join(root, "Empty")))],
    ["a new image", async () => void (await writeTree(root, { "Archive/shot.png": "png" }))],
    ["a file in the trash", () => writeOutside(".trash/2026-11-01 10.00.00 deleted/photo.png", "png")],
    ["a page gone", () => fs.rm(path.join(root, "Archive/Old.md"))],
    ["the top level's order", () => writeOutside(".notebook-root.md", "---\norder: [Notes]\n---\n")],
    ["a deleted page's text", () => writeOutside(".trash/2026-11-01 10.00.00 deleted/Gone.md", "other\n")],
    ["the folders the app stays out of", () => writeOutside(".notebookignore", "Code/\n")],
    ["where a shortcut leads", async () => {
      await fs.rm(path.join(root, "Short.md"));
      await fs.symlink("Archive/Old.md", path.join(root, "Short.md"));
    }],
    ["a page that can't be read any more", () => fs.writeFile(path.join(root, "Notes.md"), new Uint8Array([0xff, 0xfe, 0x00]))],
  ])("%s, changed meanwhile, is seen", async (_, change) => {
    await writeTree(root, { ".trash/2026-11-01 10.00.00 deleted/Gone.md": "gone\n" });
    await fs.symlink("Notes.md", path.join(root, "Short.md"));
    const store = fsStore();
    const before = await loadSnapshot(store);
    expect(sameWorkspace(before, await loadSnapshot(store))).toBe(true);
    await change();
    expect(sameWorkspace(before, await loadSnapshot(store))).toBe(false);
  });
});

test("a rename taken back under another name leaves every link on the page it opened (an outside reviewer, 2026-12-24)", async () => {
  await writeTree(root, { "A.md": "The page.\n", "Ref.md": "[A](./A.md) and [[A]]\n" });
  let undo: RenameUndo | undefined;
  const { ops } = setUp(fakeManager("A.md").manager, fsStore(), { onRenamed: (made) => (undo = made) });
  expect(await ops.rename("A.md", "B")).toMatchObject({ kind: "done" });
  expect(await read("Ref.md")).toBe("[B](./B.md) and [[B]]\n");
  expect(await ops.undoRename(undo!, { otherName: "C" })).toMatchObject({ kind: "done" });
  expect(await read("C.md")).toBe("The page.\n");
  expect(await read("Ref.md")).toBe("[C](./C.md) and [[C]]\n");
});
