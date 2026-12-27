// The helpers the WebKit tests use to look at a workspace. The file
// commands themselves are checked by test/contract/fsContract.test.ts, all
// but what a contract case can't set up on the Mac's own disk (a volume
// without hard links, a case-sensitive one, another program changing files
// between two steps).

import childProcess from "node:child_process";
import nodeFs, { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fsCommands, fsOps, toResult } from "./fs-commands.ts";
import { sha256, treePaths, writeTree } from "./workspaceTree.ts";

const execFile = promisify(childProcess.execFile);

// Browser commands get Vitest's context first; these ones don't use it.
const ctx = {} as Parameters<typeof fsCommands.listDir>[0];

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-helpers-"));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test("listDir fails for a missing folder unless that is fine", async () => {
  await writeTree(root, { "A/b.md": "", "A/.hidden": "", "Moved/x.md": "" });
  expect(await fsCommands.listDir(ctx, path.join(root, "A"))).toEqual([".hidden", "b.md"]);
  await expect(fsCommands.listDir(ctx, path.join(root, "Gone"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fsCommands.listDir(ctx, path.join(root, "Gone"), { missingOk: true })).toEqual([]);
  // missingOk covers only a missing folder, not a file in its place.
  await expect(fsCommands.listDir(ctx, path.join(root, "A/b.md"), { missingOk: true })).rejects.toMatchObject({
    code: "ENOTDIR",
  });
});

test("makeWorkspace keeps the recovery folder outside the workspace; removeWorkspace removes both", async () => {
  const made = (await fsCommands.makeWorkspace(ctx, { "Page.md": "x\n" })) as { root: string; recoveryDir: string };
  try {
    expect(path.relative(made.root, made.recoveryDir).startsWith(`..${path.sep}`)).toBe(true);
    expect(await fsCommands.workspaceTree(ctx, made.root)).toEqual(["Page.md"]);
    // Made with the first copy, like the app's.
    await expect(fs.stat(made.recoveryDir)).rejects.toMatchObject({ code: "ENOENT" });
    await writeTree(made.recoveryDir, { "s1.json": "{}" });
  } finally {
    await fsCommands.removeWorkspace(ctx, made.root);
  }
  for (const dir of [made.root, made.recoveryDir, path.dirname(made.root)]) {
    await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

test("workspaceTree lists everything, hidden entries and empty folders included", async () => {
  await writeTree(root, {
    "Page.md": "",
    "Page/_assets/photo.png": "",
    ".trash/Old (outside version x).md": "",
    ".notebook-recovery": { dir: true },
    "Empty": { dir: true },
    "Link.md": { symlink: "Page.md" },
  });
  expect(await fsCommands.workspaceTree(ctx, root)).toEqual([
    ".notebook-recovery/",
    ".trash/Old (outside version x).md",
    "Empty/",
    "Link.md",
    "Page.md",
    "Page/_assets/photo.png",
  ]);
});

describe("trash copies on a volume without hard links", () => {
  // exFAT answers ENOTSUP to a hard link and to a rename that must not
  // replace anything. The contract table runs on the Mac's own disk, which
  // has both, so the fallback is checked here; src-tauri/src/volume_tests.rs
  // runs the Rust code on a real exFAT disk image.
  const notSupported = () => Object.assign(new Error("ENOTSUP: operation not supported"), { code: "ENOTSUP", errno: -45 });
  const copy = ".trash/S unsaved edits/Notes/Brief.md";

  test("the copy is still put in place", async () => {
    const link = vi.spyOn(fs, "link").mockRejectedValue(notSupported());
    try {
      await writeTree(root, { "Notes/Brief.md": "mine\n" });
      expect(await fsOps.saveToTrash(root, "Notes/Brief.md", "unsaved edits", "S", "edits\n")).toBe(copy);
      expect(link).toHaveBeenCalledOnce();
      expect(await treePaths(root)).toEqual([copy, "Notes/Brief.md"]);
      expect(await fs.readFile(path.join(root, copy), "utf8")).toBe("edits\n");
    } finally {
      link.mockRestore();
    }
  });

  test("a file that has the name before the fallback runs stays as it is", async () => {
    const link = vi.spyOn(fs, "link").mockImplementation(async (_from, to) => {
      // Another program makes the file just before the hard link fails.
      await fs.writeFile(to, "theirs\n", { flag: "wx" });
      throw notSupported();
    });
    try {
      await writeTree(root, { "Notes/Brief.md": "mine\n" });
      const saved = await toResult(() => fsOps.saveToTrash(root, "Notes/Brief.md", "unsaved edits", "S", "edits\n"));
      expect(saved).toMatchObject({ ok: false, error: { kind: "io" } });
      expect(await treePaths(root)).toEqual([copy, "Notes/Brief.md"]);
      expect(await fs.readFile(path.join(root, copy), "utf8")).toBe("theirs\n");
    } finally {
      link.mockRestore();
    }
  });

  test("a file another program makes while the copy is put in place is never replaced", async () => {
    const link = vi.spyOn(fs, "link").mockRejectedValue(notSupported());
    const realRename = fs.rename;
    let theirs: "made" | "refused" | undefined;
    const rename = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      // Another program makes a file of that name just before the rename.
      theirs = await fs.writeFile(to, "theirs\n", { flag: "wx" }).then(
        () => "made" as const,
        () => "refused" as const,
      );
      return realRename(from, to);
    });
    try {
      await writeTree(root, { "Notes/Brief.md": "mine\n" });
      expect(await fsOps.saveToTrash(root, "Notes/Brief.md", "unsaved edits", "S", "edits\n")).toBe(copy);
      // The copy had claimed the name already, so the other program can't
      // have a file there that the rename then replaces.
      expect(theirs).toBe("refused");
      expect(await fs.readFile(path.join(root, copy), "utf8")).toBe("edits\n");
    } finally {
      link.mockRestore();
      rename.mockRestore();
    }
  });

  test.each([
    [
      "an empty file another program put in the claim's place",
      (file: string) => fs.rm(file, { force: true }).then(() => fs.writeFile(file, "", { flag: "wx" })),
      "",
    ],
    ["the claim another program wrote into", (file: string) => fs.writeFile(file, "theirs\n"), "theirs\n"],
  ])("when the rename fails, %s stays", async (_label, meddle, left) => {
    const link = vi.spyOn(fs, "link").mockRejectedValue(notSupported());
    const rename = vi.spyOn(fs, "rename").mockImplementation(async (_from, to) => {
      await meddle(String(to));
      throw notSupported();
    });
    try {
      await writeTree(root, { "Notes/Brief.md": "mine\n" });
      await expect(fsOps.saveToTrash(root, "Notes/Brief.md", "unsaved edits", "S", "edits\n")).rejects.toMatchObject({
        code: "ENOTSUP",
      });
      expect(await treePaths(root)).toEqual([copy, "Notes/Brief.md"]);
      expect(await fs.readFile(path.join(root, copy), "utf8")).toBe(left);
    } finally {
      link.mockRestore();
      rename.mockRestore();
    }
  });

  test("when that rename fails too, nothing is left behind", async () => {
    const link = vi.spyOn(fs, "link").mockRejectedValue(notSupported());
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(notSupported());
    try {
      await writeTree(root, { "Notes/Brief.md": "mine\n" });
      await expect(fsOps.saveToTrash(root, "Notes/Brief.md", "unsaved edits", "S", "edits\n")).rejects.toMatchObject({
        code: "ENOTSUP",
      });
      expect(rename).toHaveBeenCalledOnce();
      expect(await treePaths(root)).toEqual(["Notes/Brief.md"]);
    } finally {
      link.mockRestore();
      rename.mockRestore();
    }
  });
});

describe("Keep mine over a page that can't be replaced", () => {
  // The contract table locks the page so that the rename over it fails; here
  // another program also changes files between the two steps, which a
  // contract case can't do (fsops.rs has the Rust side of these tests).
  const page = () => path.join(root, "Page.md");
  const copy = () => path.join(root, ".trash/S outside version/Page.md");

  /** Keep mine over "outside\n", whose rename over the page fails (the page
   * is locked, say) after another program did `meddle`. */
  async function keepMineFailingAfter(meddle: () => void) {
    await writeTree(root, { "Page.md": "outside\n" });
    const realRename = nodeFs.renameSync;
    const rename = vi.spyOn(nodeFs, "renameSync").mockImplementation((from, to) => {
      if (to !== page()) return realRename(from, to);
      meddle();
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM", errno: -1 });
    });
    try {
      const saved = await toResult(() => fsOps.writePage(root, "Page.md", "mine\n", "loaded", true, "S"));
      expect(saved).toMatchObject({ ok: false, error: { kind: "io" } });
      expect(rename).toHaveBeenCalled();
    } finally {
      rename.mockRestore();
    }
  }

  test("its copy in .trash is taken back only while it is the file put there", async () => {
    // Another program puts a file of its own in the copy's place.
    await keepMineFailingAfter(() => {
      nodeFs.writeFileSync(`${copy()}~`, "theirs\n");
      nodeFs.renameSync(`${copy()}~`, copy());
    });
    expect(await treePaths(root)).toEqual([".trash/S outside version/Page.md", "Page.md"]);
    expect(await fs.readFile(copy(), "utf8")).toBe("theirs\n");
    expect(await fs.readFile(page(), "utf8")).toBe("outside\n");
  });

  test("its copy stays when the page changed meanwhile: it may be the only copy of what the page held", async () => {
    await keepMineFailingAfter(() => nodeFs.writeFileSync(page(), "changed again\n"));
    expect(await treePaths(root)).toEqual([".trash/S outside version/Page.md", "Page.md"]);
    expect(await fs.readFile(copy(), "utf8")).toBe("outside\n");
    expect(await fs.readFile(page(), "utf8")).toBe("changed again\n");
  });

  // The attack of 2026-12-22: the copy checked, and then renamed, with room
  // for another write in between. Now the new text is put in place and what
  // came out is looked at, as in Rust (PendingWrite::put_over).
  test("a version written between a save's check and its rename is never replaced", async () => {
    await writeTree(root, { "Page.md": "loaded\n" });
    const realRead = nodeFs.readFileSync;
    let reads = 0;
    // Another program writes into the page right after the save's last look at it.
    const read = vi.spyOn(nodeFs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      const bytes = realRead(file, ...rest);
      if (file === page() && ++reads === 1) nodeFs.appendFileSync(page(), "theirs\n");
      return bytes;
    }) as typeof nodeFs.readFileSync);
    try {
      const saved = await toResult(() => fsOps.writePage(root, "Page.md", "mine\n", sha256("loaded\n"), false, "S"));
      expect(saved).toMatchObject({ ok: false, error: { kind: "conflict", deleted: false } });
    } finally {
      read.mockRestore();
    }
    expect(await fs.readFile(page(), "utf8")).toBe("loaded\ntheirs\n");
    expect(await treePaths(root)).toEqual(["Page.md"]);
  });

  test("a page another program has open for writing isn't saved over", async () => {
    await writeTree(root, { "Page.md": "loaded\n" });
    fsOps.holdOpen(page());
    try {
      expect(await toResult(() => fsOps.writePage(root, "Page.md", "mine\n", sha256("loaded\n"), false, "S"))).toEqual({ ok: false, error: { kind: "busy" } });
    } finally {
      fsOps.holdOpen(page(), false);
    }
    expect(await toResult(() => fsOps.writePage(root, "Page.md", "mine\n", sha256("loaded\n"), false, "S"))).toMatchObject({ ok: true });
    expect(await treePaths(root)).toEqual(["Page.md"]);
  });
});

describe("uploads on a case-sensitive volume", () => {
  // Only a case-sensitive volume can hold `Notes.md` and `notes.md` side by
  // side; the Mac's own disk can't, so the listing of the workspace shows
  // `notes.md` too. There `Notes/` and `notes/` are one folder, so only the
  // path returned (the link the page writes) tells them apart;
  // src-tauri/src/volume_tests.rs checks the files on a case-sensitive disk
  // image.
  test("a folder named exactly like another page is that page's, never its letter-case twin's", async () => {
    await writeTree(root, { "Notes.md": "", "notes/Child.md": "" });
    const readdir = fs.readdir;
    const twin = { name: "notes.md", isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false };
    const listing = vi.spyOn(fs, "readdir").mockImplementation((async (dir: string, options: never) => {
      const entries = await readdir(dir, options);
      return dir === root ? [...entries, twin] : entries;
    }) as never);
    try {
      expect(await fsOps.saveAttachment(root, "Notes.md", "a.png", "b25l")).toBe("Notes/_assets/a.png");
      expect(await fsOps.saveAttachment(root, "notes.md", "b.png", "dHdv")).toBe("notes/_assets/b.png");
      expect(listing).toHaveBeenCalledWith(root, { withFileTypes: true });
    } finally {
      listing.mockRestore();
    }
  });
});

/** Whether this disk keeps names `a` and `b` apart: the Mac's doesn't when
 * they differ only in letter case or Unicode form. */
async function tellsApart(a: string, b: string): Promise<boolean> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-names-"));
  try {
    await fs.writeFile(path.join(dir, a), "");
    return await fs.lstat(path.join(dir, b)).then(
      () => false,
      () => true,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
/** "Мій" in NFD: its й as и and a combining breve. */
const MIJ_NFD = "\u041c\u0456\u0438\u0306";
const tellsCase = await tellsApart("Notes.md", "notes.md");
const tellsForm = await tellsApart(MIJ_NFD, "Мій");

// ignored::is_listed_own_page: the disk says which file is the own page.
describe("an ignored folder's own page", () => {
  test.skipIf(tellsCase)("is found under any spelling the disk takes for it, there or to be made", async () => {
    await writeTree(root, { ".notebookignore": "Code/\nPlain/\n", "Code/code.md": "c\n", "Plain/x.txt": "" });
    for (const spelled of ["Code/code.md", "Code/Code.md", "Code/CODE.MD"]) expect((await fsOps.readPage(root, spelled)).text).toBe("c\n");
    await fsOps.createPage(root, root, "Plain/plain.md", "made\n");
    expect((await fsOps.readPage(root, "Plain/Plain.md")).text).toBe("made\n");
  });
  test.skipIf(!tellsCase)("is only the listed file, where the disk tells letter case apart", async () => {
    await writeTree(root, { ".notebookignore": "Code/\nPlain/\n", "Code/Code.md": "own\n", "Code/code.md": "another\n", "Plain/x.txt": "" });
    expect((await fsOps.readPage(root, "Code/Code.md")).text).toBe("own\n");
    await expect(fsOps.readPage(root, "Code/code.md")).rejects.toMatchObject({ kind: "ignored" });
    await expect(fsOps.createPage(root, root, "Plain/plain.md", "made\n")).rejects.toMatchObject({ kind: "ignored" });
  });
});

/** ignored::leads_through, as ignored.rs's test of this name. */
test.skipIf(tellsCase)("nothing is read through an ignored link by another spelling of the notebook's folder", async () => {
  const above = path.join(await fs.realpath(root), "Above");
  const ws = path.join(above, "ws");
  await writeTree(ws, { "Pictures/c.md": "pic\n", ".notebookignore": "Shortcut/\n", "list": "Shortcut/\n" });
  await fs.symlink("Pictures", path.join(ws, "Shortcut"));
  for (const to of [path.join(above, "WS/Shortcut"), "../WS/Shortcut", "../../ABOVE/Ws/shortcut"]) {
    await fs.symlink(to, path.join(ws, "Alias"));
    await expect(fsOps.readPage(ws, "Alias/c.md"), to).rejects.toMatchObject({ kind: "ignored" });
    await fs.rm(path.join(ws, "Alias"));
  }
  await fs.symlink("../WS/Pictures/c.md", path.join(ws, "Open.md"));
  expect((await fsOps.readPage(ws, "Open.md")).text).toBe("pic\n");
  // The list itself may be such a link, to a file in the notebook.
  await fs.rm(path.join(ws, ".notebookignore"));
  await fs.symlink(path.join(above, "WS/list"), path.join(ws, ".notebookignore"));
  expect(await fsOps.ignoredFolders(ws)).toEqual(["Shortcut"]);
});

describe("page operations on a disk that tells letter case or Unicode form apart", () => {
  // Like pageops.rs's tests of the same names. Only such a disk holds
  // `Notes.md` next to `notes.md`, or `projects/` next to `Projects/`; on the
  // Mac's own disk they are one entry, so these are skipped there (the
  // contract table has what that disk does).
  test.skipIf(!tellsCase)("a write to a letter-case twin of a moved page stays where it is", async () => {
    await writeTree(root, { "Notes.md": "N\n", "notes.md": "n\n" });
    expect(
      await fsOps.movePages(root, root, [{ from: "Notes.md", to: "Archive/Notes.md" }], [
        { path: "notes.md", text: "n2\n", expectedHash: sha256("n\n") },
      ]),
    ).toEqual([{ path: "notes.md", hash: sha256("n2\n") }]);
    expect(await treePaths(root)).toEqual(["Archive/Notes.md", "notes.md"]);
    expect(await fs.readFile(path.join(root, "Archive/Notes.md"), "utf8")).toBe("N\n");
    expect(await fs.readFile(path.join(root, "notes.md"), "utf8")).toBe("n2\n");
  });

  test.skipIf(!tellsCase && !tellsForm)(
    "a missing folder is never made next to its letter-case or Unicode twin",
    async () => {
      const event = ".trash/2026-10-25 14.30.00 deleted";
      await writeTree(root, {
        "projects/Old.md": "o\n",
        [`${MIJ_NFD}/Old.md`]: "o\n",
        "A.md": "a\n",
        [`${event}/Projects/B.md`]: "b\n",
      });
      const before = await treePaths(root);
      const twins = [...(tellsCase ? ["Projects"] : []), ...(tellsForm ? ["Мій"] : [])];
      for (const twin of twins) {
        const refused = { ok: false, error: { kind: "alreadyExists", path: twin } };
        expect(await toResult(() => fsOps.createPage(root, root, `${twin}/New.md`, ""))).toEqual(refused);
        expect(await toResult(() => fsOps.createPage(root, root, `${twin}/Deep/New.md`, ""))).toEqual(refused);
        expect(await toResult(() => fsOps.movePages(root, root, [{ from: "A.md", to: `${twin}/A.md` }], []))).toEqual(refused);
        const back = { from: `${event}/Projects/B.md`, to: `${twin}/B.md` };
        expect(await toResult(() => fsOps.restorePages(root, root, [back], []))).toEqual(refused);
        expect(await treePaths(root)).toEqual(before);
      }
      if (!tellsCase) return;
      // A folder an earlier move of the same operation makes counts too.
      await writeTree(root, { "X/x.md": "x\n" });
      const moves = [
        { from: "X", to: "Work" },
        { from: "A.md", to: "work/A.md" },
      ];
      expect(await toResult(() => fsOps.movePages(root, root, moves, []))).toEqual({
        ok: false,
        error: { kind: "alreadyExists", path: "work" },
      });
      expect((await treePaths(root)).sort()).toEqual([...before, "X/x.md"].sort());
      // A page of the name doesn't stop it: the folder becomes its folder.
      await writeTree(root, { "Plans.md": "p\n" });
      expect(await fsOps.createPage(root, root, "plans/New.md", "")).toBe(sha256(""));
    },
  );
});

// Like fsops.rs's tests of the same names: what a refresh reads again
// depends on what an earlier listing kept, which a contract case (one
// listing in a fresh folder) can't show.
describe("the frontmatter cache of listings", () => {
  const frontmatterOf = async (name: string) =>
    (await fsOps.listTree(root)).find((entry) => entry.name === name)?.frontmatter;
  const block = (title: string) => `---\ntitle: ${title}\n---\n`;
  /** An hour ago, a whole second (utimes can't set the nanoseconds a write
   * leaves): long enough for a listing to keep what it read. */
  const anHourAgo = () => new Date(Math.floor(Date.now() / 1000) * 1000 - 3600_000);
  /** How often the listings opened `file` since `open` was spied on. */
  const opens = (open: { mock: { calls: unknown[][] } }, file: string) =>
    open.mock.calls.filter(([opened]) => opened === file).length;

  let page: string;
  beforeEach(async () => {
    page = path.join(root, "Plan.md");
    await writeTree(root, { "Plan.md": block("One"), "Other.md": "" });
    const old = anHourAgo();
    await fs.utimes(page, old, old);
    await fs.utimes(path.join(root, "Other.md"), old, old);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("a refresh reads again only pages that changed", async () => {
    const old = (await fs.stat(page)).mtime;
    const open = vi.spyOn(fs, "open");
    expect(await frontmatterOf("Plan.md")).toBe(block("One"));
    // Nothing changed: the page isn't read again.
    expect(await frontmatterOf("Plan.md")).toBe(block("One"));
    expect(opens(open, page)).toBe(1);

    // Another program writes the same size and sets the time back, as
    // `cp -p`, `rsync -t`, `touch -r` or a backup restore do: the change
    // time tells.
    await fs.writeFile(page, block("Two"));
    await fs.utimes(page, old, old);
    expect(await frontmatterOf("Plan.md")).toBe(block("Two"));

    // The same through a temp file renamed over it.
    const temp = path.join(root, "Plan.tmp");
    await fs.writeFile(temp, block("Six"));
    await fs.utimes(temp, old, old);
    await fs.rename(temp, page);
    expect(await frontmatterOf("Plan.md")).toBe(block("Six"));
  });

  // On the Mac's own disk every write changes the change time, so each
  // part of the stamp is changed here in what the listing sees.
  test.each(["size", "mtimeNs", "ctimeNs", "ino"] as const)("a page whose %s differs is read again", async (part) => {
    const real = fs.stat;
    let changed = false;
    vi.spyOn(fs, "stat").mockImplementation((async (file: string, options: never) => {
      const meta = await real(file, options);
      if (file !== page || !changed) return meta;
      const other = Object.assign(Object.create(Object.getPrototypeOf(meta)), meta);
      other[part] += 1n;
      return other;
    }) as never);
    const open = vi.spyOn(fs, "open");
    expect(await frontmatterOf("Plan.md")).toBe(block("One"));
    changed = true;
    expect(await frontmatterOf("Plan.md")).toBe(block("One"));
    expect(opens(open, page)).toBe(2);
  });

  // On FAT and exFAT a second write within the same 2 s can leave every part
  // of the stamp as the first one did (fsops::SETTLED).
  test("a page modified less than 2 s before a listing is read again by the next one", async () => {
    const open = vi.spyOn(fs, "open");
    const listedTwice = async (modified: Date) => {
      await fs.utimes(page, modified, modified);
      const before = opens(open, page);
      expect(await frontmatterOf("Plan.md")).toBe(block("One"));
      expect(await frontmatterOf("Plan.md")).toBe(block("One"));
      return opens(open, page) - before;
    };
    expect(await listedTwice(new Date())).toBe(2);
    expect(await listedTwice(new Date(Date.now() - 1500))).toBe(2);
    // A time ahead of the clock (another device's, a camera's).
    expect(await listedTwice(new Date(Date.now() + 3600_000))).toBe(2);
    expect(await listedTwice(new Date(Date.now() - 3000))).toBe(1);
  });

  test("a page that could not be read is tried again", async () => {
    // Nothing about the page changes in between, so only not keeping what
    // failed makes the next listing read it.
    const real = fs.open;
    let failed = false;
    vi.spyOn(fs, "open").mockImplementation((async (file: string, flags: never) => {
      if (file !== page || failed) return real(file, flags);
      failed = true;
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", errno: -13 });
    }) as never);
    expect(await frontmatterOf("Plan.md")).toBeUndefined();
    expect(await frontmatterOf("Plan.md")).toBe(block("One"));
  });
});

describe("the format marker", () => {
  // What the contract table can't pin: a mode that depends on the umask, a
  // folder that takes a subfolder but no file, and a marker that can't be
  // read for a while. version.rs has the same tests for the Rust code.
  test("gets the permissions of an ordinary new file, not a temp file's owner-only ones", async () => {
    // Other programs and devices read it too. An ordinary file made here
    // shows what the umask leaves, whatever it is.
    await fs.writeFile(path.join(root, "ordinary.txt"), "x");
    await fsOps.writeFormat(root, root);
    const mode = async (rel: string) => (await fs.stat(path.join(root, rel))).mode & 0o777;
    expect(await mode(".notebook-app/format.json")).toBe(await mode("ordinary.txt"));
  });

  // `chmod +a` (macOS ACLs) only exists on the Mac.
  test.skipIf(process.platform !== "darwin")("a .notebook-app folder made for a marker that fails is removed again", async () => {
    // An inherited ACL lets the folder be made but not a file in it, so the
    // marker fails after .notebook-app/ was made for it.
    const notes = path.join(root, "Notes");
    await fs.mkdir(notes);
    await execFile("chmod", ["+a", "everyone deny add_file,directory_inherit", notes]);
    try {
      expect(await toResult(() => fsOps.writeFormat(notes, notes))).toMatchObject({ ok: false, error: { kind: "io" } });
    } finally {
      await execFile("chmod", ["-N", notes]);
    }
    expect(await fs.readdir(notes)).toEqual([]);
  });

  test("a newer marker that can't be read for a while still stops every change", async () => {
    // As an iCloud Drive file that isn't downloaded while offline, or a disk
    // or network error, would; no permission stands in for them.
    await writeTree(root, { "Page.md": "loaded\n", ".notebook-app/format.json": '{"format": "9.0"}\n' });
    const marker = path.join(root, ".notebook-app/format.json");
    const write = () => toResult(() => fsOps.writePage(root, "Page.md", "mine\n", sha256("loaded\n"), false, "S"));
    const newer = { ok: false, error: { kind: "readOnly", format: "9.0" } };
    expect(await write()).toEqual(newer);

    await fs.chmod(marker, 0o000);
    try {
      expect(await fsOps.readFormat(root)).toEqual({ marker: "inaccessible", format: null, readOnly: true });
      expect(await write()).toEqual({
        ok: false,
        error: { kind: "io", message: expect.stringMatching(/^The notebook's version file \.notebook-app\/format\.json can't be read \(/) },
      });
    } finally {
      await fs.chmod(marker, 0o644);
    }
    // Read again by every change: once it can be read, it counts again.
    expect(await write()).toEqual(newer);
    expect(await fs.readFile(path.join(root, "Page.md"), "utf8")).toBe("loaded\n");
  });
});
