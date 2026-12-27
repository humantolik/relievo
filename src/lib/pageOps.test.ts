import { describe, expect, test } from "vitest";
import type { PageFile, TrashEvent } from "./api";
import {
  planCreate,
  planDelete,
  planJoin,
  planMove,
  planRename,
  portableRename,
  planReorder,
  planRestore,
  restorablePaths,
  snapshotOf,
  type MovePlan,
  type Snapshot,
  type TrashedPage,
} from "./pageOps";
import { indexOfPaths } from "./linkResolver";
import type { TreeEntry } from "./pageTree";

/** A deleted event's folder. */
const E = ".trash/2026-10-25 14.30.00 deleted";

/** Stands in for the SHA-256 the store gives: the plans only pass it on. */
const hash = (text: string) => `hash of ${JSON.stringify(text)}`;

/** A listing like list_tree's, for `paths` (files; a path ending in "/" is an empty folder). */
function listing(paths: string[]): TreeEntry[] {
  const root: TreeEntry[] = [];
  for (const path of paths) {
    const parts = path.replace(/\/$/, "").split("/");
    let level = root;
    parts.forEach((name, i) => {
      const at = parts.slice(0, i + 1).join("/");
      const isFile = i === parts.length - 1 && !path.endsWith("/");
      let entry = level.find((e) => e.name === name);
      if (!entry) {
        entry = isFile ? { name, path: at, kind: "file" } : { name, path: at, kind: "dir", children: [] };
        level.push(entry);
      }
      level = entry.children ?? [];
    });
  }
  return root;
}

function workspace(files: Record<string, string>, rootOrder: string | null = null, trash: Record<string, Record<string, string>> = {}): Snapshot {
  const pages = new Map<string, PageFile>();
  for (const [path, text] of Object.entries(files)) if (path.endsWith(".md")) pages.set(path, { text, hash: hash(text) });
  // `trash`: by event folder, the event's files at their paths in it.
  const events: TrashEvent[] = Object.entries(trash).map(([folder, held]) => ({
    folder,
    kind: folder === ".trash" ? "unknown" : / deleted( \(\d+\))?$/.test(folder) ? "deleted" : "outsideVersion",
    entries: listing(Object.keys(held)),
  }));
  const trashPages = new Map<string, TrashedPage>();
  for (const [folder, held] of Object.entries(trash)) {
    for (const [path, text] of Object.entries(held)) {
      const event = events.find((e) => e.folder === folder)!;
      if (path.endsWith(".md")) trashPages.set(`${folder}/${path}`, { folder, kind: event.kind, path, file: { text, hash: hash(text) } });
    }
  }
  return snapshotOf(listing(Object.keys(files)), pages, rootOrder === null ? null : { text: rootOrder, hash: hash(rootOrder) }, new Map(), {
    events,
    pages: trashPages,
  });
}

const asMove = (plan: unknown): MovePlan => {
  expect(plan).toMatchObject({ kind: "move" });
  return plan as MovePlan;
};
const written = (plan: MovePlan) => Object.fromEntries(plan.writes.map((w) => [w.path, w.text]));

describe("planCreate", () => {
  const ws = workspace({ "Projects.md": "", "Projects/Brief.md": "", "Inbox.md": "", "Archive/Old.md": "" });

  test("the file name the rules make, with title: when the typed name changed", () => {
    expect(planCreate(ws, "top", "Notes")).toEqual({ kind: "create", path: "Notes.md", text: "" });
    expect(planCreate(ws, "top", "Q1: Plan")).toEqual({ kind: "create", path: "Q1 - Plan.md", text: '---\ntitle: "Q1: Plan"\n---\n' });
  });

  test("a taken name gets (n) and keeps the typed title", () => {
    expect(planCreate(ws, "top", "inbox")).toEqual({ kind: "create", path: "inbox (2).md", text: '---\ntitle: "inbox"\n---\n' });
    // A folder without a page takes the name too.
    expect(planCreate(ws, "top", "Archive")).toMatchObject({ path: "Archive (2).md" });
  });

  test("under a page: into its folder, made when it has none; into a folder without a page", () => {
    expect(planCreate(ws, { page: "Projects.md" }, "Brief")).toMatchObject({ path: "Projects/Brief (2).md" });
    expect(planCreate(ws, { page: "Inbox.md" }, "Idea")).toMatchObject({ path: "Inbox/Idea.md" });
    expect(planCreate(ws, { folder: "Archive" }, "New")).toMatchObject({ path: "Archive/New.md" });
  });

  test("_assets is no page name", () => {
    expect(planCreate(ws, "top", "_Assets")).toEqual({ kind: "reserved" });
  });
});

describe("planRename", () => {
  const files = {
    "Projects.md": '---\norder:\n  - "Inbox"\n  - "Client A"\n---\nSee [the client](Projects/Client%20A.md).\n',
    "Projects/Client A.md": "[me](Client%20A.md)\n",
    "Projects/Client A/Brief.md": "[up](../Client%20A.md) [[Client A]]\n",
    "Projects/Client A/Notes.md": "Nothing to change.\n",
    "Projects/Client A/_assets/photo.png": "png",
    "Projects/Inbox.md": "",
    "Index.md": "[Client A](Projects/Client%20A.md) ![p](Projects/Client%20A/_assets/photo.png)\n",
    "Other.md": "Nothing here.\n",
  };
  const ws = workspace(files);

  test("the page and its folder move; every page whose links break is written, checked against what was read", () => {
    const plan = asMove(planRename(ws, "Projects/Client A.md", "Client B"));
    expect(plan.path).toBe("Projects/Client B.md");
    expect(plan.moves).toEqual([
      { from: "Projects/Client A.md", to: "Projects/Client B.md" },
      { from: "Projects/Client A", to: "Projects/Client B" },
    ]);
    expect(written(plan)).toEqual({
      "Index.md": "[Client B](./Projects/Client%20B.md) ![p](./Projects/Client%20B/_assets/photo.png)\n",
      "Projects/Client A.md": "[me](./Client%20B.md)\n",
      "Projects/Client A/Brief.md": "[up](../Client%20B.md) [[Client B]]\n",
      // Its link and its order: both changes in one write.
      "Projects.md": '---\norder:\n  - "Inbox"\n  - "Client B"\n---\nSee [the client](./Projects/Client%20B.md).\n',
    });
    for (const write of plan.writes) expect(write.expectedHash).toBe(hash(files[write.path as keyof typeof files]));
    // A page that only moves is touched too: an open one must be closed first.
    expect(plan.touched.sort()).toEqual(["Index.md", "Projects.md", "Projects/Client A.md", "Projects/Client A/Brief.md", "Projects/Client A/Notes.md"]);
    expect(plan.notUpdated).toEqual([]);
  });

  test("a typed name the rules change gets title:, and link text follows the title shown", () => {
    const plan = asMove(planRename(ws, "Projects/Client A.md", "Client: B"));
    expect(plan.path).toBe("Projects/Client - B.md");
    expect(written(plan)["Projects/Client A.md"]).toBe('---\ntitle: "Client: B"\n---\n[me](./Client%20-%20B.md)\n');
    expect(written(plan)["Index.md"]).toBe("[Client: B](./Projects/Client%20-%20B.md) ![p](./Projects/Client%20-%20B/_assets/photo.png)\n");
  });

  test("only the title changes: nothing moves, the title: and link text change", () => {
    const titled = workspace({ "Q1 - Plan.md": "", "Index.md": "[Q1 - Plan](Q1%20-%20Plan.md)\n" });
    const plan = asMove(planRename(titled, "Q1 - Plan.md", "Q1: Plan"));
    expect(plan.moves).toEqual([]);
    expect(written(plan)).toEqual({ "Q1 - Plan.md": '---\ntitle: "Q1: Plan"\n---\n', "Index.md": "[Q1: Plan](Q1%20-%20Plan.md)\n" });
  });

  test("a rename that keeps the file name (only title: changes) leaves the parent's order: alone", () => {
    const titled = workspace({ "P.md": "---\norder: [q1 - plan, x]\n---\n", "P/Q1 - Plan.md": "" });
    const plan = asMove(planRename(titled, "P/Q1 - Plan.md", "Q1: Plan"));
    expect(plan.moves).toEqual([]);
    expect(Object.keys(written(plan))).toEqual(["P/Q1 - Plan.md"]);
  });

  test("link text follows the title the page shows after the rename", () => {
    // `title: "Q1: Plan"` is an ordinary property under the old name; under `Q1 - Plan` it is the display title.
    const kept = workspace({ "Old.md": '---\ntitle: "Q1: Plan"\n---\n', "Index.md": "[Old](Old.md)\n" });
    const plan = asMove(planRename(kept, "Old.md", "Q1 - Plan"));
    expect(written(plan)["Index.md"]).toBe("[Q1: Plan](./Q1%20-%20Plan.md)\n");
  });

  test("a .notebook-root.md that can't be read is never written, and stops nothing", () => {
    const top = snapshotOf(listing(["A.md", "B.md"]), new Map([["A.md", { text: "", hash: hash("") }], ["B.md", { text: "", hash: hash("") }]]), "unreadable");
    expect(asMove(planRename(top, "A.md", "Z")).writes).toEqual([]);
  });

  test("a top-level page renames its entry in .notebook-root.md", () => {
    const top = workspace({ "A.md": "", "B.md": "" }, "---\norder: [B, A]\n---\n");
    const plan = asMove(planRename(top, "A.md", "Z"));
    expect(plan.writes).toEqual([{ path: ".notebook-root.md", text: '---\norder: [B, "Z"]\n---\n', expectedHash: hash("---\norder: [B, A]\n---\n") }]);
  });

  test("a taken name is refused; the page's own file and folder don't count", () => {
    expect(planRename(ws, "Projects/Client A.md", "inbox")).toEqual({ kind: "taken", name: "inbox" });
    const plan = asMove(planRename(ws, "Projects/Client A.md", "client a"));
    expect(plan.moves).toEqual([
      { from: "Projects/Client A.md", to: "Projects/client a.md" },
      { from: "Projects/Client A", to: "Projects/client a" },
    ]);
    // The title shown changes too, and with it link text equal to the old one.
    expect(written(plan)["Index.md"]).toBe("[client a](./Projects/client%20a.md) ![p](./Projects/client%20a/_assets/photo.png)\n");
  });

  test("_assets is refused; a title: that is an ordinary property needs the person's OK", () => {
    expect(planRename(ws, "Projects/Client A.md", "_assets")).toEqual({ kind: "reserved" });
    const hugo = workspace({ "Post.md": '---\ntitle: "My post"\n---\n' });
    expect(planRename(hugo, "Post.md", "Q1: Plan")).toEqual({ kind: "ask", property: "My post" });
    expect(written(asMove(planRename(hugo, "Post.md", "Q1: Plan", { replaceTitle: true })))).toEqual({ "Post.md": '---\ntitle: "Q1: Plan"\n---\n' });
  });

  test("links to pages in the trash keep pointing where a restore brings them back", () => {
    const base = workspace({ "Projects/Index.md": "[b](Brief.md)\n", "Archive.md": "" });
    const deleted = { folder: E, kind: "deleted" as const, entries: listing(["Projects/Client A/Brief.md"]) };
    const trash = snapshotOf(base.entries, base.pages, null, new Map(), { events: [deleted] });
    // Without the trash the link to the deleted Brief would be rebased as relative.
    expect(written(asMove(planMove(base, "Projects/Index.md", { page: "Archive.md" })))["Projects/Index.md"]).toBe("[b](../Projects/Brief.md)\n");
    expect(written(asMove(planMove(trash, "Projects/Index.md", { page: "Archive.md" })))["Projects/Index.md"]).toBeUndefined();
  });

  test("pages that can't be read stop a rename unless the caller goes on", () => {
    const unreadable = snapshotOf(ws.entries, ws.pages, null, new Map([["Broken.md", { kind: "notUtf8" }]]));
    expect(planRename(unreadable, "Projects/Client A.md", "Client B")).toEqual({ kind: "unreadable", pages: ["Broken.md"] });
    expect(planRename(unreadable, "Projects/Client A.md", "Client B", { despiteUnreadable: true })).toMatchObject({ kind: "move" });
  });

  test("what a wikilink can't hold is reported", () => {
    // A folder named with # (made outside the app): [[Note]] would need `R#D/Note`.
    const hashy = workspace({ "A/Index.md": "[[Note]]\n", "A/Note.md": "", "B/Note.md": "", "R#D/Other.md": "" });
    const plan = asMove(planMove(hashy, "A/Note.md", { folder: "R#D" }));
    expect(plan.writes).toEqual([]);
    expect(plan.notUpdated).toEqual([{ page: "A/Index.md", reference: { kind: "wikilink", path: "Note", reason: "wikilink-cant-hold-path" } }]);
    // A typed name never holds one: `#` is dropped.
    expect(asMove(planRename(hashy, "A/Note.md", "R#D")).path).toBe("A/RD.md");
  });
});

describe("a page named _assets holds no pages (FORMAT \"Pages\")", () => {
  const ws = workspace({ "_assets.md": "A page by that name.\n", "_assets/photo.png": "png", "Top.md": "", "Sub/_ASSETS.md": "", "Sub/Far.md": "" });

  test("a new page in it is refused: _assets/ next to it holds its parent's files", () => {
    expect(planCreate(ws, { page: "_assets.md" }, "Child")).toEqual({ kind: "reservedPlace" });
    expect(planCreate(ws, { page: "Sub/_ASSETS.md" }, "Child")).toEqual({ kind: "reservedPlace" });
  });

  test("a move into it too", () => {
    expect(planMove(ws, "Top.md", { page: "_assets.md" })).toEqual({ kind: "reservedPlace" });
    expect(planMove(ws, "Sub/Far.md", { page: "Sub/_ASSETS.md" })).toEqual({ kind: "reservedPlace" });
  });

  test("the page itself still moves, and its neighbours still go elsewhere", () => {
    expect(asMove(planMove(ws, "_assets.md", { page: "Top.md" })).path).toBe("Top/_assets.md");
    expect(planCreate(ws, { page: "Top.md" }, "Child")).toMatchObject({ kind: "create", path: "Top/Child.md" });
  });
});

describe("letter-case twins sharing a level with an order: (a case-sensitive disk)", () => {
  const ws = workspace({ "P.md": "---\norder: [Notes, b]\n---\n", "P/Notes.md": "", "P/notes.md": "", "P/b.md": "", "Q.md": "" });

  test("a move or rename of the twin with no entry leaves the other's", () => {
    expect(written(asMove(planMove(ws, "P/notes.md", { page: "Q.md" })))).toEqual({});
    expect(written(asMove(planRename(ws, "P/notes.md", "zz")))).toEqual({});
  });

  test("of the twin the entry names, changes it", () => {
    expect(written(asMove(planMove(ws, "P/Notes.md", { page: "Q.md" })))).toEqual({ "P.md": "---\norder: [b]\n---\n" });
    expect(written(asMove(planRename(ws, "P/Notes.md", "zz")))).toEqual({ "P.md": '---\norder: ["zz", b]\n---\n' });
  });

  test("at the top level too", () => {
    const top = workspace({ "Notes.md": "", "notes.md": "", "b.md": "", "Q.md": "" }, "---\norder: [Notes, b]\n---\n");
    expect(asMove(planRename(top, "notes.md", "zz")).writes).toEqual([]);
    expect(asMove(planMove(top, "notes.md", { page: "Q.md" })).writes).toEqual([]);
  });

  test("a folder without a page counts as a row: its twin's entry isn't taken by a page", () => {
    const folders = workspace({ "P.md": "---\norder: [Notes, b]\n---\n", "P/Notes/x.md": "", "P/notes.md": "", "P/notes/y.md": "", "P/b.md": "", "Q.md": "" });
    expect(written(asMove(planMove(folders, "P/notes.md", { page: "Q.md" })))).toEqual({});
  });
});

describe("an order: that can't be changed without losing something", () => {
  const text = "---\norder: [Sub, # one\n  Other]\n---\n";
  const ws = workspace({ "P.md": text, "P/Sub.md": "", "P/Other.md": "", "Q.md": "" });

  test("a rename leaves it as it is and says so", () => {
    const plan = asMove(planRename(ws, "P/Sub.md", "Renamed"));
    expect(plan.path).toBe("P/Renamed.md");
    expect(written(plan)).toEqual({});
    expect(plan.orderKept).toBe("P.md");
  });

  test("a move away too", () => {
    const plan = asMove(planMove(ws, "P/Sub.md", { page: "Q.md" }));
    expect(written(plan)).toEqual({});
    expect(plan.orderKept).toBe("P.md");
  });

  test("a join too", () => {
    const joining = workspace({ "P.md": "---\norder: [Work, # one\n  Folder]\n---\n", "P/Work.md": "", "P/Folder/x.md": "" });
    const plan = planJoin(joining, "P/Folder", "P/Work.md") as MovePlan;
    expect(written(plan)).toEqual({});
    expect(plan.orderKept).toBe("P.md");
  });

  test("a reorder is refused", () => {
    expect(planReorder(ws, { page: "P.md" }, "Other", "Sub")).toEqual({ kind: "order", reason: "unsupported" });
  });

  test("an order it can change isn't reported", () => {
    const fine = workspace({ "P.md": "---\norder:\n  # one\n  - Sub\n---\n", "P/Sub.md": "" });
    const plan = asMove(planRename(fine, "P/Sub.md", "Renamed"));
    expect(plan.orderKept).toBeUndefined();
    expect(written(plan)).toEqual({ "P.md": '---\norder:\n  # one\n  - "Renamed"\n---\n' });
  });
});

describe("planMove", () => {
  const ws = workspace({
    "Projects.md": '---\norder: [Client A, Other]\n---\n',
    "Projects/Client A.md": "[top](../Top.md)\n",
    "Projects/Client A/Brief.md": "",
    "Projects/Other.md": "",
    "Archive.md": "",
    "Top.md": "[c](Projects/Client%20A.md)\n",
  });

  test("into another page's folder, made when it has none; the old parent's list loses the entry", () => {
    const plan = asMove(planMove(ws, "Projects/Client A.md", { page: "Archive.md" }));
    expect(plan.moves).toEqual([
      { from: "Projects/Client A.md", to: "Archive/Client A.md" },
      { from: "Projects/Client A", to: "Archive/Client A" },
    ]);
    expect(written(plan)).toEqual({
      "Projects.md": "---\norder: [Other]\n---\n",
      "Top.md": "[c](./Archive/Client%20A.md)\n",
    });
  });

  test("to the top level: the page's own links change depth", () => {
    const plan = asMove(planMove(ws, "Projects/Client A.md", "top"));
    expect(written(plan)["Projects/Client A.md"]).toBe("[top](./Top.md)\n");
  });

  test("not into itself, not onto a taken name; where it is already, nothing", () => {
    expect(planMove(ws, "Projects.md", { page: "Projects/Client A.md" })).toEqual({ kind: "intoItself" });
    // A page without a folder can't go under itself either.
    expect(planMove(ws, "Top.md", { page: "Top.md" })).toEqual({ kind: "intoItself" });
    expect(planMove(ws, "Projects.md", { folder: "Projects" })).toEqual({ kind: "intoItself" });
    const clash = workspace({ "A/Note.md": "", "B/note.md": "" });
    expect(planMove(clash, "A/Note.md", { folder: "B" })).toEqual({ kind: "taken", name: "Note" });
    expect(planMove(ws, "Projects/Other.md", { page: "Projects.md" })).toMatchObject({ kind: "move", moves: [], writes: [] });
  });
});

describe("planJoin", () => {
  const split = (extra: Record<string, string> = {}) =>
    workspace({
      "Work.md": "See [c](Projects/Client.md) and [[Projects/Client]] and [[Client]].\n",
      "Projects/Client.md": "[w](../Work.md) ![p](_assets/p.png) [n](Near.md) [s](../Solo.md)\n",
      "Projects/Near.md": "n\n",
      "Projects/_assets/p.png": "png",
      "Solo.md": "[c](Projects/Client.md)\n",
      ...extra,
    });

  test("the folder takes the page's name; links in and out follow; the page moves nowhere", () => {
    const plan = planJoin(split(), "Projects", "Work.md") as MovePlan;
    expect(plan.moves).toEqual([{ from: "Projects", to: "Work", join: true }]);
    expect(plan.path).toBe("Work.md");
    const written = Object.fromEntries(plan.writes.map((w) => [w.path, w.text]));
    expect(written).toEqual({
      "Work.md": "See [c](./Work/Client.md) and [[Work/Client]] and [[Client]].\n",
      "Solo.md": "[c](./Work/Client.md)\n",
    });
    // What it closes: the pages it moves, and those it writes.
    expect([...plan.touched].sort()).toEqual(["Projects/Client.md", "Projects/Near.md", "Solo.md", "Work.md"]);
    expect(plan.notUpdated).toEqual([]);
  });

  test("in a subfolder: a parent's order: leaves one entry", () => {
    const parent = "---\norder:\n  - Work\n  - Projects\n---\nParent.\n";
    const plan = planJoin(workspace({ "Top.md": parent, "Top/Work.md": "w\n", "Top/Projects/x.md": "x\n" }), "Top/Projects", "Top/Work.md") as MovePlan;
    expect(plan.moves).toEqual([{ from: "Top/Projects", to: "Top/Work", join: true }]);
    expect(plan.writes).toEqual([{ path: "Top.md", text: "---\norder:\n  - Work\n---\nParent.\n", expectedHash: hash(parent) }]);
  });

  test("the top level's .notebook-root.md: the page takes the folder's place when it has none", () => {
    const text = "---\norder:\n  - Solo\n  - Projects\n---\n";
    const plan = planJoin(workspace({ "Work.md": "w\n", "Solo.md": "s\n", "Projects/x.md": "x\n" }, text), "Projects", "Work.md") as MovePlan;
    expect(plan.writes).toEqual([{ path: ".notebook-root.md", text: '---\norder:\n  - Solo\n  - "Work"\n---\n', expectedHash: hash(text) }]);
  });

  test("what was deleted under the folder follows it, its links with it", () => {
    const event = { [`Projects/Gone.md`]: "[c](Client.md) [w](../Work.md)\n" };
    const snapshot = workspace({ "Work.md": "[g](Projects/Gone.md)\n", "Projects/Client.md": "c\n" }, null, { [E]: event });
    const plan = planJoin(snapshot, "Projects", "Work.md") as MovePlan;
    expect(plan.trashMoves).toEqual([{ from: `${E}/Projects`, to: `${E}/Work` }]);
    expect(plan.writes.find((w) => w.path === "Work.md")?.text).toBe("[g](./Work/Gone.md)\n");
  });

  test("refused: not a split pair, or gone", () => {
    const notSplit = { kind: "notSplit" };
    // The page has a folder by now.
    expect(planJoin(split({ "Work/Other.md": "o\n" }), "Projects", "Work.md")).toEqual(notSplit);
    // The folder has a page by now, or the page isn't next to it.
    expect(planJoin(split({ "Projects.md": "p\n" }), "Projects", "Work.md")).toEqual(notSplit);
    expect(planJoin(split({ "projects.md": "p\n" }), "Projects", "Work.md")).toEqual(notSplit);
    expect(planJoin(split({ "Deep/Far.md": "f\n" }), "Projects", "Deep/Far.md")).toEqual(notSplit);
    expect(planJoin(split(), "Projects", "Gone.md")).toEqual({ kind: "missing", path: "Gone.md" });
    expect(planJoin(split(), "Nowhere", "Work.md")).toEqual({ kind: "missing", path: "Nowhere" });
    // `_assets/` is never a page's own folder (FORMAT "Pages").
    expect(planJoin(split({ "_assets.md": "a\n" }), "Projects", "_assets.md")).toEqual({ kind: "reserved" });
  });

  test("pages that can't be read stop it unless the caller goes on", () => {
    const snapshot = { ...split(), unreadable: new Map([["Odd.md", { kind: "notUtf8" }]]) };
    expect(planJoin(snapshot, "Projects", "Work.md")).toEqual({ kind: "unreadable", pages: ["Odd.md"] });
    expect(planJoin(snapshot, "Projects", "Work.md", { despiteUnreadable: true })).toMatchObject({ kind: "move" });
  });

  test("a folder whose page can't be read has a page all the same", () => {
    const files = workspace({ "Work.md": "w\n", "Projects.md": "unread\n", "Projects/x.md": "x\n" });
    const pages = new Map(files.pages);
    pages.delete("Projects.md");
    const snapshot = { ...files, pages, unreadable: new Map([["Projects.md", { kind: "notUtf8" }]]) };
    expect(planJoin(snapshot, "Projects", "Work.md", { despiteUnreadable: true })).toEqual({ kind: "notSplit" });
  });
});

describe("planReorder", () => {
  const ROOT = ".notebook-root.md";
  const top = (rootOrder: string | null, files: Record<string, string> = { "A.md": "a\n", "B.md": "b\n", "C.md": "c\n" }) => workspace(files, rootOrder);

  test("the top level's first time makes .notebook-root.md with every row, expecting no file there", () => {
    const plan = planReorder(top(null), "top", "C", "A") as MovePlan;
    expect(plan.kind).toBe("move");
    expect(plan.moves).toEqual([]);
    expect(plan.trashMoves).toEqual([]);
    expect(plan.writes).toEqual([{ path: ROOT, text: '---\norder:\n  - "C"\n  - "A"\n  - "B"\n---\n', expectedHash: "" }]);
    expect(plan.touched).toEqual([ROOT]);
  });

  test("an existing .notebook-root.md is written over the version read, its entries keeping their spelling and comments", () => {
    const text = "---\norder:\n  - 'b'   # first\n  - Gone\n  - A\n---\n";
    const plan = planReorder(top(text), "top", "A", "B") as MovePlan;
    expect(plan.writes).toEqual([{ path: ROOT, text: "---\norder:\n  - A\n  - 'b'   # first\n  - Gone\n  - \"C\"\n---\n", expectedHash: hash(text) }]);
  });

  test("a page's children write its order:, every other byte kept", () => {
    const parent = '---\n# mine\ntags: [x,  y]\ntitle: "P"\n---\nBody.\n';
    const snapshot = workspace({ "P.md": parent, "P/A.md": "", "P/B.md": "", "P/Dir/x.md": "", "Q.md": "" });
    const plan = planReorder(snapshot, { page: "P.md" }, "B", "A") as MovePlan;
    expect(plan.writes).toEqual([
      {
        path: "P.md",
        text: '---\n# mine\ntags: [x,  y]\ntitle: "P"\norder:\n  - "B"\n  - "A"\n  - "Dir"\n---\nBody.\n',
        expectedHash: hash(parent),
      },
    ]);
    expect(plan.touched).toEqual(["P.md"]);
  });

  test("a folder without a page is a row like any other, listed by its name", () => {
    const plan = planReorder(top(null, { "A.md": "", "Dir/x.md": "" }), "top", "Dir", "A") as MovePlan;
    expect(plan.writes[0].text).toBe('---\norder:\n  - "Dir"\n  - "A"\n---\n');
  });

  test("a page's folder spelled in another letter case counts", () => {
    const plan = planReorder(workspace({ "P.md": "", "p/A.md": "", "p/B.md": "" }), { page: "P.md" }, "B", "A") as MovePlan;
    expect(plan.writes[0].text).toBe('---\norder:\n  - "B"\n  - "A"\n---\n');
  });

  test("the rows are those on disk, in the order they show: a row that arrived since keeps its place", () => {
    const text = "---\norder:\n  - C\n  - A\n---\n";
    const plan = planReorder(top(text), "top", "A", "C") as MovePlan;
    expect(plan.writes[0].text).toBe('---\norder:\n  - A\n  - C\n  - "B"\n---\n');
  });

  test("where it already is: nothing to write, and no file is made", () => {
    for (const [moved, before] of [["A", "A"], ["A", "B"], ["C", null]] as const) {
      expect(planReorder(top(null), "top", moved, before)).toEqual({ kind: "move", path: ROOT, moves: [], trashMoves: [], writes: [], notUpdated: [], touched: [] });
    }
  });

  test("an order: that isn't a list of names, or YAML that can't be read, refuses it", () => {
    const refused = { kind: "order", reason: "unusable" };
    for (const text of ["---\norder: 3\n---\n", "---\norder: [a\n---\n", "---\norder:\n  - [a]\n---\n", "+++\ntitle = 'x'\n+++\nBody\n"]) {
      expect(planReorder(workspace({ "P.md": text, "P/A.md": "", "P/B.md": "" }), { page: "P.md" }, "B", "A")).toEqual(refused);
    }
    expect(planReorder(top("---\norder: [a\n---\n"), "top", "B", "A")).toEqual(refused);
    expect(planReorder(top("---\norder: 3\n---\n"), "top", "B", "A")).toEqual(refused);
  });

  test("a .notebook-root.md or a parent that can't be read refuses it", () => {
    const refused = { kind: "order", reason: "unusable" };
    const snapshot = workspace({ "A.md": "", "B.md": "" });
    expect(planReorder({ ...snapshot, rootOrder: "unreadable" }, "top", "B", "A")).toEqual(refused);
    const unreadable = { ...workspace({ "P/A.md": "", "P/B.md": "" }), unreadable: new Map([["P.md", { kind: "notUtf8" }]]) };
    expect(planReorder(unreadable, { page: "P.md" }, "B", "A")).toEqual(refused);
  });

  test("frontmatter the one-key editor refuses refuses it", () => {
    const text = "---\n{order: [A, B]}\n---\n";
    const snapshot = workspace({ "P.md": text, "P/A.md": "", "P/B.md": "" });
    expect(planReorder(snapshot, { page: "P.md" }, "B", "A")).toEqual({ kind: "order", reason: "unsupported" });
  });

  test("a list that would end past what the sidebar reads is refused for a page, never for .notebook-root.md", () => {
    const names = Array.from({ length: 200 }, (_, i) => `A page with quite a long name ${String(i).padStart(3, "0")}`);
    const files = Object.fromEntries(names.map((name) => [`P/${name}.md`, ""]));
    const snapshot = workspace({ "P.md": "", ...files });
    expect(planReorder(snapshot, { page: "P.md" }, names[1], names[0])).toEqual({ kind: "order", reason: "tooLong" });

    const atTop = workspace(Object.fromEntries(names.map((name) => [`${name}.md`, ""])));
    expect((planReorder(atTop, "top", names[1], names[0]) as MovePlan).writes).toHaveLength(1);
  });

  test("a row or a parent that is gone is said by its path", () => {
    expect(planReorder(top(null), "top", "Gone", "A")).toEqual({ kind: "missing", path: "Gone" });
    expect(planReorder(top(null), "top", "A", "Gone")).toEqual({ kind: "missing", path: "Gone" });
    expect(planReorder(top(null), { page: "Gone.md" }, "A", null)).toEqual({ kind: "missing", path: "Gone.md" });
    expect(planReorder(workspace({ "P.md": "", "P/A.md": "" }), { page: "P.md" }, "Gone", null)).toEqual({ kind: "missing", path: "P/Gone" });
  });
});

describe("planDelete", () => {
  const ws = workspace({
    "Projects.md": "[c](Projects/Client%20A.md)\n",
    "Projects/Client A.md": "",
    "Projects/Client A/Brief.md": "[up](../Client%20A.md)\n",
    "Projects/Client A/_assets/photo.png": "png",
    "Index.md": "![p](Projects/Client%20A/_assets/photo.png) [[Brief]]\n",
    "Lonely.md": "",
  });

  test("the page and its folder go; what links in and what goes along is told, so the person is asked", () => {
    const plan = planDelete(ws, { page: "Projects/Client A.md" });
    expect(plan.paths).toEqual(["Projects/Client A.md", "Projects/Client A"]);
    expect(plan.incoming.map((i) => [i.page, i.references.map((r) => r.kind)])).toEqual([
      ["Projects.md", ["link"]],
      ["Index.md", ["image", "wikilink"]],
    ]);
    expect(plan.subpages).toEqual(["Projects/Client A/Brief.md"]);
    expect(plan.files).toEqual(["Projects/Client A/_assets/photo.png"]);
    expect(plan.confirm).toBe(true);
  });

  test("a letter-case twin of the page is another page and doesn't go along (a case-sensitive disk)", () => {
    const twins = workspace({ "Notes.md": "", "notes.md": "", "notes/x.md": "" });
    expect(planDelete(twins, { page: "Notes.md" })).toMatchObject({ paths: ["Notes.md"], subpages: [], files: [], confirm: false });
  });

  test("a page nobody links to, with nothing in a folder, goes without a question", () => {
    expect(planDelete(ws, { page: "Lonely.md" })).toMatchObject({ paths: ["Lonely.md"], incoming: [], confirm: false });
  });

  test("a folder without a page", () => {
    const folder = workspace({ "Archive/Old.md": "", "Index.md": "[o](Archive/Old.md)\n" });
    expect(planDelete(folder, { folder: "Archive" })).toMatchObject({ paths: ["Archive"], subpages: ["Archive/Old.md"], confirm: true });
  });
});

test("restorablePaths: what deleted events and entries of unknown origin hold, at the paths a restore uses", () => {
  const events: TrashEvent[] = [
    { folder: ".trash/2026-10-25 14.30.00 deleted", kind: "deleted", entries: listing(["P/A.md", "P/A/x.png"]) },
    { folder: ".trash/2026-10-25 14.31.10 outside version", kind: "outsideVersion", entries: listing(["P/B.md"]) },
    { folder: ".trash", kind: "unknown", entries: listing(["Old.md"]) },
  ];
  expect(restorablePaths(events)).toEqual(["P/A.md", "P/A/x.png", "Old.md"]);
});

describe("planRestore", () => {
  const event: TrashEvent = {
    folder: ".trash/2026-10-25 14.30.00 deleted",
    kind: "deleted",
    entries: listing(["Projects/Client A.md", "Projects/Client A/Brief.md"]),
  };

  test("back where it was; a folder that is there is looked into", () => {
    expect(planRestore(workspace({ "Projects.md": "", "Projects/Other.md": "" }), event)).toEqual({
      kind: "restore",
      moves: [
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A.md", to: "Projects/Client A.md" },
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A", to: "Projects/Client A" },
      ],
      writes: [],
      renamed: [],
      untitled: [],
    });
  });

  test("a parent whose empty folder went: the folder comes back, its page stays", () => {
    expect(planRestore(workspace({ "Projects.md": "" }), event)).toEqual({
      kind: "restore",
      moves: [
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A.md", to: "Projects/Client A.md" },
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A", to: "Projects/Client A" },
      ],
      writes: [],
      renamed: [],
      untitled: [],
    });
  });

  test("a folder there in another letter case is that folder, never a twin", () => {
    expect(planRestore(workspace({ "projects/Other.md": "" }), event)).toEqual({
      kind: "restore",
      moves: [
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A.md", to: "projects/Client A.md" },
        { from: ".trash/2026-10-25 14.30.00 deleted/Projects/Client A", to: "projects/Client A" },
      ],
      writes: [],
      renamed: [],
      untitled: [],
    });
  });

  test("a folder that is gone comes back whole", () => {
    expect(planRestore(workspace({ "Index.md": "" }), event)).toEqual({
      kind: "restore",
      moves: [{ from: ".trash/2026-10-25 14.30.00 deleted/Projects", to: "Projects" }],
      writes: [],
      renamed: [],
      untitled: [],
    });
  });

  test("a taken name: the page and its folder come back as Name (2), with title: and their links to it updated", () => {
    const ws = workspace({ "Projects/client a.md": "", "Projects/Client A (2)/x.md": "" }, null, {
      [E]: {
        "Projects/Client A.md": "Brief: [b](Client%20A/Brief.md) [[Client A/Brief]]\n",
        "Projects/Client A/Brief.md": "[up](../Client%20A.md) [[Client A]] [o](../client%20a.md)\n",
        "Projects/Client A/photo.png": "png",
      },
    });
    const restoring = { folder: E, kind: "deleted" as const, entries: ws.trash.events[0].entries };
    const plan = planRestore(ws, restoring);
    // `Client A (2)` is taken by a folder: the first free name is (3).
    expect(plan.moves).toEqual([
      { from: `${E}/Projects/Client A.md`, to: "Projects/Client A (3).md" },
      { from: `${E}/Projects/Client A`, to: "Projects/Client A (3)" },
    ]);
    expect(plan.renamed).toEqual([{ from: "Projects/Client A.md", to: "Projects/Client A (3).md" }]);
    expect(Object.fromEntries(plan.writes.map((w) => [w.path, w.text]))).toEqual({
      [`${E}/Projects/Client A.md`]: '---\ntitle: "Client A"\n---\nBrief: [b](./Client%20A%20%283%29/Brief.md) [[Client A (3)/Brief]]\n',
      // A link to the name the live `client a` has now meant the deleted
      // page itself (it came later), so it follows too.
      [`${E}/Projects/Client A/Brief.md`]: "[up](../Client%20A%20%283%29.md) [[Client A (3)]] [o](../Client%20A%20%283%29.md)\n",
    });
    expect(plan.writes.map((w) => w.expectedHash)).toEqual([
      hash("Brief: [b](Client%20A/Brief.md) [[Client A/Brief]]\n"),
      hash("[up](../Client%20A.md) [[Client A]] [o](../client%20a.md)\n"),
    ]);
  });

  test("a deleted page's folder is never merged into a folder of its name made since", () => {
    const ws = workspace({ "Projects.md": "", "Projects/Client A/Other.md": "" });
    const plan = planRestore(ws, event);
    expect(plan.moves).toEqual([
      { from: `${E}/Projects/Client A.md`, to: "Projects/Client A (2).md" },
      { from: `${E}/Projects/Client A`, to: "Projects/Client A (2)" },
    ]);
    expect(plan.renamed).toEqual([{ from: "Projects/Client A.md", to: "Projects/Client A (2).md" }]);
  });

  test("a file's free name keeps its extension; names given in one restore don't collide", () => {
    const flat: TrashEvent = { folder: ".trash", kind: "unknown", entries: listing(["photo.png", "photo (2).png"]) };
    const plan = planRestore(workspace({ "photo.png": "", "x.md": "" }), flat);
    expect(plan.moves).toEqual([
      { from: ".trash/photo.png", to: "photo (2).png" },
      { from: ".trash/photo (2).png", to: "photo (2) (2).png" },
    ]);
    expect(plan.writes).toEqual([]);
  });

  test("a deleted folder without a page (more than one name in it) comes back whole, never into one of its name", () => {
    const folder: TrashEvent = { ...event, entries: listing(["Notes/photo.png", "Notes/Plan.md", "Notes/Plan/x.md"]) };
    const ws = workspace({ "Notes/photo.png": "", "Notes/x.md": "" });
    expect(planRestore(ws, folder).moves).toEqual([{ from: `${E}/Notes`, to: "Notes (2)" }]);
    // Renaming a page named like it never takes it along either.
    const named = workspace({ "Notes.md": "" }, null, { [E]: { "Notes/photo.png": "", "Notes/Plan.md": "" } });
    expect(asMove(planRename(named, "Notes.md", "Ideas")).trashMoves).toEqual([]);
  });

  test("a page coming back without a folder takes a folder of its name without a page (its subpages came back first)", () => {
    const page: TrashEvent = { ...event, entries: listing(["Projects.md", "Projects/"]) };
    const ws = workspace({ "Projects/Client A.md": "", "Index.md": "" });
    expect(planRestore(ws, page)).toMatchObject({ moves: [{ from: `${E}/Projects.md`, to: "Projects.md" }], renamed: [] });
    // And a folder coming back without its page takes the page of its name that has none.
    const flat: TrashEvent = { folder: ".trash", kind: "unknown", entries: listing(["projects/x.md"]) };
    expect(planRestore(workspace({ "Projects.md": "" }), flat)).toMatchObject({ moves: [{ from: ".trash/projects", to: "Projects" }], renamed: [] });
  });

  test("folders that list as empty (all they hold is hidden) are left out", () => {
    // `.DS_Store` kept `Projects/` in the event after its entry followed a move.
    const left: TrashEvent = { ...event, entries: listing(["Projects/", "Archive/Client A/Brief.md"]) };
    expect(planRestore(workspace({ "Archive.md": "", "Archive/Client A.md": "" }), left).moves).toEqual([
      { from: `${E}/Archive/Client A/Brief.md`, to: "Archive/Client A/Brief.md" },
    ]);
  });

  test("a copy set aside (an outside version) comes back next to its page as Name (2), with title:", () => {
    const O = ".trash/2026-10-25 14.31.10 outside version";
    const ws = workspace({ "Projects/Brief.md": "mine\n" }, null, { [O]: { "Projects/Brief.md": "theirs\n" } });
    const plan = planRestore(ws, ws.trash.events[0]);
    expect(plan.moves).toEqual([{ from: `${O}/Projects/Brief.md`, to: "Projects/Brief (2).md" }]);
    expect(plan.writes).toEqual([{ path: `${O}/Projects/Brief.md`, text: '---\ntitle: "Brief"\n---\ntheirs\n', expectedHash: hash("theirs\n") }]);
  });

  test("an event that says what was deleted: a deleted folder holding one name is never merged", () => {
    // A folder without a page deleted from Projects, holding one page; a folder of its name made since.
    const held = listing(["Projects/Box/A.md"]);
    const ws = workspace({ "Projects.md": "", "Projects/Box/New.md": "" });
    const marked: TrashEvent = { folder: E, kind: "deleted", entries: held, deleted: ["Projects/Box"] };
    expect(planRestore(ws, marked).moves).toEqual([{ from: `${E}/Projects/Box`, to: "Projects/Box (2)" }]);
    // The same page deleted from Box (Box was its parent) comes back into it.
    const page: TrashEvent = { ...marked, deleted: ["Projects/Box/A.md"] };
    expect(planRestore(ws, page).moves).toEqual([{ from: `${E}/Projects/Box/A.md`, to: "Projects/Box/A.md" }]);
    // Without the file (an older event), the layout can't tell: read as a parent.
    expect(planRestore(ws, { ...marked, deleted: undefined }).moves).toEqual(planRestore(ws, page).moves);
    // A file that names nothing in the event is read by the layout too. One that
    // names something there says what was deleted, wherever its other paths are:
    // Clean Up Unused Images… deletes files of several folders in one event (gate
    // review M1; before, paths in two folders were read by the layout).
    expect(planRestore(ws, { ...marked, deleted: ["Elsewhere/Box"] }).moves).toEqual(planRestore(ws, page).moves);
    expect(planRestore(ws, { ...marked, deleted: ["Projects/Box", "Elsewhere/Y"] }).moves).toEqual(planRestore(ws, marked).moves);
  });

  test("a title: that is an ordinary property is kept and said", () => {
    const ws = workspace({ "Notes.md": "" }, null, { [E]: { "Notes.md": '---\ntitle: "Something else"\n---\n' } });
    const plan = planRestore(ws, ws.trash.events[0]);
    expect(plan.renamed).toEqual([{ from: "Notes.md", to: "Notes (2).md" }]);
    expect(plan.untitled).toEqual(["Notes (2).md"]);
    expect(plan.writes).toEqual([]);
  });

  test("entries of unknown origin are what was deleted: a folder of a taken name is never looked into", () => {
    const obsidian: TrashEvent = { folder: ".trash", kind: "unknown", entries: listing(["Ideas/Note.md"]) };
    expect(planRestore(workspace({ "Ideas/Other.md": "" }), obsidian).moves).toEqual([{ from: ".trash/Ideas", to: "Ideas (2)" }]);
  });
});

describe("deleted pages follow the page they were under (FORMAT v0.5)", () => {
  const files = { "Projects.md": "", "Projects/Client A.md": "", "Projects/Client A/Plan.md": "", "Archive.md": "", "Index.md": "[b](Projects/Client%20A/Brief.md)\n" };
  const brief = "[plan](Plan.md) [up](../Client%20A.md) [[Client A]] [i](../../Index.md)\n";

  test("a rename moves the entry inside its deleted folder; links to it and in it follow", () => {
    const ws = workspace(files, null, { [E]: { "Projects/Client A/Brief.md": brief } });
    const plan = asMove(planRename(ws, "Projects/Client A.md", "Client B"));
    expect(plan.trashMoves).toEqual([{ from: `${E}/Projects/Client A`, to: `${E}/Projects/Client B` }]);
    expect(written(plan)["Index.md"]).toBe("[b](./Projects/Client%20B/Brief.md)\n");
    expect(written(plan)[`${E}/Projects/Client A/Brief.md`]).toBe("[plan](Plan.md) [up](../Client%20B.md) [[Client B]] [i](../../Index.md)\n");
    // A deleted page is never open, so never touched.
    expect(plan.touched).not.toContain(`${E}/Projects/Client A/Brief.md`);
  });

  test("a move to another depth: its links climb out from where it goes", () => {
    const ws = workspace({ ...files, "Archive/2024.md": "" }, null, { [E]: { "Projects/Client A/Brief.md": brief } });
    const plan = asMove(planMove(ws, "Projects/Client A.md", { page: "Archive/2024.md" }));
    expect(plan.trashMoves).toEqual([{ from: `${E}/Projects/Client A`, to: `${E}/Archive/2024/Client A` }]);
    expect(written(plan)[`${E}/Projects/Client A/Brief.md`]).toBe("[plan](Plan.md) [up](../Client%20A.md) [[Client A]] [i](../../../Index.md)\n");
  });

  test("a page further up takes it along; one that has no folder any more too", () => {
    const ws = workspace({ "Projects.md": "", "Index.md": "" }, null, { [E]: { "Projects/Client A/Brief.md": "" } });
    expect(asMove(planRename(ws, "Projects.md", "Work")).trashMoves).toEqual([{ from: `${E}/Projects`, to: `${E}/Work` }]);
    // Its only subpage went to .trash/ with its folder: the links climb from where it goes.
    const alone = workspace({ "Client A.md": "", "Archive.md": "", "Index.md": "" }, null, { [E]: { "Client A/Brief.md": "[i](../Index.md) [[Index]]\n" } });
    const plan = asMove(planMove(alone, "Client A.md", { page: "Archive.md" }));
    expect(plan.trashMoves).toEqual([{ from: `${E}/Client A`, to: `${E}/Archive/Client A` }]);
    expect(written(plan)).toEqual({ [`${E}/Client A/Brief.md`]: "[i](../../Index.md) [[Index]]\n" });
  });

  test("not a deleted page's own folder, not out of other events, not onto a taken name", () => {
    const ws = workspace(files, null, {
      // The deleted Client A's own folder: it stays with that page.
      [E]: { "Projects/Client A.md": "", "Projects/Client A/Brief.md": "" },
      ".trash/2026-10-25 14.31.10 outside version": { "Projects/Client A/Plan.md": "" },
      ".trash": { "Projects/Client A/Old.md": "" },
      ".trash/2026-10-25 14.32.00 deleted": { "Projects/Client A/x.md": "", "Projects/client b.md": "" },
    });
    const plan = asMove(planRename(ws, "Projects/Client A.md", "Client B"));
    expect(plan.trashMoves).toEqual([]);
  });

  test("a deleted page never captures a link a live page answers, nor makes it ambiguous", () => {
    const files = { "Projects/Brief.md": "", "Notes/Home.md": "[[Brief]] [b](../Projects/Brief.md)\n" };
    const trashes: Record<string, Record<string, string>>[] = [{ ".trash": { "Brief.md": "" } }, { [E]: { "Archive/Brief.md": "" } }];
    for (const trash of trashes) {
      const plan = asMove(planRename(workspace(files, null, trash), "Projects/Brief.md", "Plan"));
      expect(written(plan)["Notes/Home.md"]).toBe("[[Plan]] [b](../Projects/Plan.md)\n");
    }
  });

  test("each deleted page's links are read with its own event's files only", () => {
    const ws = workspace({ "Projects.md": "" }, null, {
      // Deleted first: a subpage; it follows the new Projects.
      [E]: { "Projects/Client.md": "" },
      // Deleted later: an older Projects with its own Client; it doesn't.
      ".trash/2026-10-25 14.31.00 deleted": { "Projects.md": "[c](Projects/Client.md)\n", "Projects/Client.md": "" },
    });
    const plan = asMove(planRename(ws, "Projects.md", "Work"));
    expect(plan.trashMoves).toEqual([{ from: `${E}/Projects`, to: `${E}/Work` }]);
    expect(written(plan)[".trash/2026-10-25 14.31.00 deleted/Projects.md"]).toBeUndefined();
  });

  test("a folder spelled in another letter case isn't the page's when another page has its exact name", () => {
    const ws = workspace({ "Notes.md": "", "notes.md": "", "notes/Other.md": "" }, null, { [E]: { "notes/X.md": "" } });
    expect(asMove(planRename(ws, "Notes.md", "Ideas")).trashMoves).toEqual([]);
    expect(asMove(planRename(ws, "notes.md", "Ideas")).trashMoves).toEqual([{ from: `${E}/notes`, to: `${E}/Ideas` }]);
    // A page that is a shortcut the app doesn't read is that page too.
    const pages = new Map([...ws.pages].filter(([path]) => path !== "notes.md"));
    const entries = ws.entries.map((e) => (e.path === "notes.md" ? { ...e, shortcut: null } : e));
    const shortcut = snapshotOf(entries, pages, null, new Map(), ws.trash);
    expect(asMove(planRename(shortcut, "Notes.md", "Ideas")).trashMoves).toEqual([]);
  });

  test("what an event says was deleted never follows a page of its name; the folders above it do", () => {
    const files = { "Projects.md": "", "Projects/Box.md": "" };
    const box = { [E]: { "Projects/Box/A.md": "" } };
    const marked = (ws: Snapshot): Snapshot => ({ ...ws, trash: { ...ws.trash, events: [{ ...ws.trash.events[0], deleted: ["Projects/Box"] }] } });
    // Without the file, Box (one name) is read as a parent and follows the page Box.
    expect(asMove(planRename(workspace(files, null, box), "Projects/Box.md", "Crate")).trashMoves).toHaveLength(1);
    expect(asMove(planRename(marked(workspace(files, null, box)), "Projects/Box.md", "Crate")).trashMoves).toEqual([]);
    expect(asMove(planRename(marked(workspace(files, null, box)), "Projects.md", "Work")).trashMoves).toEqual([{ from: `${E}/Projects`, to: `${E}/Work` }]);
  });

  test("nothing inside a deleted page's own folder follows a live page", () => {
    const ws = workspace({ "A.md": "", "A/B.md": "" }, null, { [E]: { "A.md": "", "A/B/C.md": "" } });
    expect(asMove(planRename(ws, "A/B.md", "Y")).trashMoves).toEqual([]);
  });

  test("a rename that keeps the file name moves no folder, not even one in another letter case", () => {
    const ws = workspace({ "Q1 - Plan.md": "", "q1 - plan/x.md": "" });
    expect(asMove(planRename(ws, "Q1 - Plan.md", "Q1: Plan")).moves).toEqual([]);
  });

  test("links into a deleted page that stays where it is are kept pointing at it", () => {
    const ws = workspace({ "A.md": "[o](Old.md)\n", "B.md": "" }, null, { [E]: { "Old.md": "" } });
    const plan = asMove(planMove(ws, "A.md", { page: "B.md" }));
    expect(written(plan)["A.md"]).toBe("[o](../Old.md)\n");
    expect(plan.trashMoves).toEqual([]);
  });
});

describe("portableRename: what the note on a page offers (FORMAT \"Names that aren't portable\")", () => {
  const offer = (page: string, ...others: string[]) => portableRename(indexOfPaths([page, ...others]), page);

  test("nothing for a portable name, whatever else it holds", () => {
    expect(offer("Notes.md")).toBeNull();
    expect(offer("Who?/Notes.md")).toBeNull();
    expect(offer("Q1:Q2.md")).toBeNull();
  });

  test("the new name, by the rules", () => {
    expect(offer("What?.md")).toEqual({ name: "What", blocked: null });
    expect(offer("Plans/A[1].md")).toEqual({ name: "A(1)", blocked: null });
    expect(offer("Plans/nul?.md")).toEqual({ name: "nul_", blocked: null });
  });

  test("its own file and folder aren't what takes it", () => {
    expect(offer("What?.md", "What?/Sub.md", "What?/_assets/p.png")).toEqual({ name: "What", blocked: null });
  });

  test.each([
    ["a page", "What.md"],
    ["a page in another letter case", "WHAT.md"],
    ["a page in another Unicode form", "Plans/Caf\u00e9.md"],
    ["a folder", "What/Sub.md"],
  ])("taken by %s, in the same folder only", (_, other) => {
    const page = other.startsWith("Plans/") ? "Plans/Cafe\u0301?.md" : "What?.md";
    const name = other.startsWith("Plans/") ? "Café" : "What";
    expect(offer(page, other)).toEqual({ name, blocked: "taken" });
    expect(offer(page, `Elsewhere/${other}`)).toEqual({ name, blocked: null });
  });

  test("not taken by a file that isn't a page, nor by a hidden entry", () => {
    expect(offer("What?.md", "What", "What.png", ".trash/What.md")).toEqual({ name: "What", blocked: null });
  });

  test("_assets is refused", () => {
    expect(offer("_assets?.md")).toEqual({ name: "_assets", blocked: "reserved" });
  });

  test("the plan agrees: a rename onto that name goes, or is refused, the same way", () => {
    const free = workspace({ "What?.md": "x\n" });
    expect(portableRename(free.index, "What?.md")?.blocked).toBeNull();
    expect(asMove(planRename(free, "What?.md", "What?")).path).toBe("What.md");
    const taken = workspace({ "What?.md": "x\n", "What/Sub.md": "y\n" });
    expect(portableRename(taken.index, "What?.md")?.blocked).toBe("taken");
    expect(planRename(taken, "What?.md", "What?")).toEqual({ kind: "taken", name: "What" });
    const reserved = workspace({ "_assets?.md": "x\n" });
    expect(portableRename(reserved.index, "_assets?.md")?.blocked).toBe("reserved");
    expect(planRename(reserved, "_assets?.md", "_assets?")).toEqual({ kind: "reserved" });
  });
});

// linkRewrite.ts's header: a link to something missing moves along when it was
// inside what moved, a folder whose name holds a `?` too.
describe("a link to something missing under a folder with a ?", () => {
  const rename = (top: string) =>
    written(asMove(planRename(workspace({ "What?.md": "", "What?/Sub.md": "", "Top.md": top }), "What?.md", "What?")))["Top.md"];

  test.each<[string, string, string]>([
    ["a page, as the app writes it", "[a](./What?/Gone.md)\n", "[a](./What/Gone.md)\n"],
    ["a page, bare", "[a](What?/Gone.md)\n", "[a](./What/Gone.md)\n"],
    ["an image", "![a](./What?/_assets/gone.png)\n", "![a](./What/_assets/gone.png)\n"],
    ["an image with a query", "![a](./What?/gone.png?v=2)\n", "![a](./What/gone.png?v=2)\n"],
    ["HTML", '<img src="./What?/gone.png">\n', '<img src="./What/gone.png">\n'],
    ["written %3F", "[a](./What%3F/Gone.md)\n", "[a](./What/Gone.md)\n"],
    ["two levels down", "![a](./What?/deep/er/gone.png)\n", "![a](./What/deep/er/gone.png)\n"],
  ])("%s", (_, top, expected) => {
    expect(rename(top)).toBe(expected);
  });

  test("a folder named without a ? follows the same way", () => {
    const ws = workspace({ "Client A.md": "", "Client A/Sub.md": "", "Top.md": "[a](./Client%20A/Gone.md)\n" });
    expect(written(asMove(planRename(ws, "Client A.md", "Client B")))["Top.md"]).toBe("[a](./Client%20B/Gone.md)\n");
  });

  test("a ? in no name is a query, and what follows it stays", () => {
    expect(rename("![a](./photo.png?x=./What?/gone.png) [b](./Other?/Gone.png)\n")).toBeUndefined();
  });
});

// HANDOFF "What real Obsidian does": a bare path that matches both next to the
// page and at the root opens the root's. So a rename or move that makes that
// happen has to say `./`, or the link opens another page there. When the page
// that takes the link is the one renamed or moved (not one it links to), the
// person is asked first since BB-11 (2026-12-01), and `./` comes with "qualify".
describe("a bare link that a rename or move would leave matching at the root too", () => {
  test("renamed next to the page, to a name the root has", () => {
    const ws = workspace({
      "Brief.md": "root\n",
      "Projects.md": "",
      "Projects/Old.md": "near\n",
      "Projects/Index.md": '---\nup: "[[Old]]"\n---\n[[Old]] [[Old#h|al]] ![[Old.md]] [m](Old.md) ![i](Old.md)\n',
    });
    expect(written(asMove(planRename(ws, "Projects/Old.md", "Brief")))).toEqual({
      "Projects/Index.md": '---\nup: "[[./Brief]]"\n---\n[[./Brief]] [[./Brief#h|al]] ![[./Brief.md]] [m](./Brief.md) ![i](./Brief.md)\n',
    });
  });

  test("a page renamed at the root, to the name of one next to the link", () => {
    const ws = workspace({
      "Old.md": "root\n",
      "Projects.md": "",
      "Projects/Brief.md": "near\n",
      "Projects/Index.md": '---\nup: "[[Brief]]"\n---\n[b](Brief.md) [[Brief]]\n',
    });
    expect(planRename(ws, "Old.md", "Brief")).toMatchObject({ kind: "sameName", clash: { page: "Brief.md", others: ["Projects/Brief.md"] } });
    expect(written(asMove(planRename(ws, "Old.md", "Brief", { sameName: "qualify" })))).toEqual({
      "Projects/Index.md": '---\nup: "[[./Brief]]"\n---\n[b](./Brief.md) [[./Brief]]\n',
    });
    expect(written(asMove(planRename(ws, "Old.md", "Brief", { sameName: "keep" })))).toEqual({});
  });

  test("a page moved to the top level", () => {
    const ws = workspace({
      "Archive/Brief.md": "moved\n",
      "Projects.md": "",
      "Projects/Brief.md": "near\n",
      "Projects/Index.md": "[b](Brief.md) [[Projects/Brief]] [[Brief]]\n",
    });
    expect(planMove(ws, "Archive/Brief.md", "top")).toMatchObject({ kind: "sameName" });
    expect(written(asMove(planMove(ws, "Archive/Brief.md", "top", { sameName: "qualify" })))).toEqual({
      "Projects/Index.md": "[b](./Brief.md) [[Projects/Brief]] [[./Brief]]\n",
    });
  });

  test("the note's Rename of What?.md, with a What.md next to the link", () => {
    const ws = workspace({
      "What?.md": "root\n",
      "Projects.md": "",
      "Projects/What.md": "near\n",
      "Projects/Index.md": "[b](What.md)\n",
    });
    expect(written(asMove(planRename(ws, "What?.md", "What?", { sameName: "qualify" })))).toMatchObject({
      "Projects/Index.md": "[b](./What.md)\n",
    });
  });

  test("a folder that lands at the root: what goes below it says ./ too", () => {
    const ws = workspace({
      "Old.md": "",
      "Old/New/a.png": "png",
      "Projects.md": "",
      "Projects/Other/New/a.png": "png",
      "Projects/Index.md": '![a](Other/New/a.png) <img src="Other/New/a.png">\n',
    });
    expect(written(asMove(planRename(ws, "Old.md", "Other", { sameName: "qualify" })))).toEqual({
      "Projects/Index.md": '![a](./Other/New/a.png) <img src="./Other/New/a.png">\n',
    });
  });

  test("one that matched at the root before the operation stays as it is: the operation didn't do that", () => {
    const ws = workspace({
      "Brief.md": "root\n",
      "Other.md": "",
      "Projects.md": "",
      "Projects/Brief.md": "near\n",
      "Projects/Index.md": "[b](Brief.md) [[Brief]] ![[Brief.md]]\n",
    });
    expect(written(asMove(planRename(ws, "Other.md", "Another")))).toEqual({});
  });

  test("a link that names a file at the root keeps doing so", () => {
    const ws = workspace({
      "Brief.md": "root\n",
      "Projects.md": "",
      "Projects/Old.md": "near\n",
      "Projects/Index.md": "[[Projects/Old]] [m](Projects/Old.md)\n",
      "Top.md": "[[Old]] [b](Brief.md)\n",
    });
    // Neither of these can be taken by the root: they are spelled from it.
    expect(written(asMove(planRename(ws, "Projects/Old.md", "Brief")))).toEqual({
      "Projects/Index.md": "[[Projects/Brief]] [m](Projects/Brief.md)\n",
      "Top.md": "[[Projects/Brief]] [b](Brief.md)\n",
    });
  });
});

// BB-11 (docs/blackbox-report-2026-11-24.md), the owner's decision of
// 2026-12-01: a page that would take the name of a page in another folder
// asks first when links that open that page in Obsidian would open it instead.
describe("a name a page in another folder has (BB-11)", () => {
  const hub = "Child: [Child](./Target/Child.md) and [[Child]]\n";
  const ws = workspace({ "Hub.md": hub, "Target.md": "", "Target/Child.md": "child\n", "Draft.md": "d\n" });

  test("a new page named like it asks first, naming both pages and the links that would change", () => {
    expect(planCreate(ws, "top", "Child")).toMatchObject({
      kind: "sameName",
      clash: {
        page: "Child.md",
        others: ["Target/Child.md"],
        links: [{ page: "Hub.md", shown: "[[Child]]", opened: ["Target/Child.md"], wouldOpen: "Child.md", qualified: "Target/Child" }],
        suggestion: "Child (2)",
      },
    });
  });

  test("answered: the folder goes into those links in the same operation, or they are left", () => {
    expect(planCreate(ws, "top", "Child", { sameName: "qualify" })).toEqual({
      kind: "create",
      path: "Child.md",
      text: "",
      writes: [{ path: "Hub.md", text: "Child: [Child](./Target/Child.md) and [[Target/Child]]\n", expectedHash: hash(hub) }],
    });
    expect(planCreate(ws, "top", "Child", { sameName: "keep" })).toEqual({ kind: "create", path: "Child.md", text: "" });
  });

  test("no question when no link would open another page", () => {
    // A longer path than Target/Child.md: Obsidian keeps opening that one.
    expect(planCreate(ws, { folder: "Deep/Er" }, "Child")).toMatchObject({ kind: "create", path: "Deep/Er/Child.md" });
    // A link to nothing that the new page will answer is what it was made for.
    const missing = workspace({ "Hub.md": "[[Plan]] [p](Plan.md)\n" });
    expect(planCreate(missing, "top", "Plan")).toMatchObject({ kind: "create" });
    // A name nothing links to.
    expect(planCreate(ws, "top", "Other")).toMatchObject({ kind: "create" });
  });

  test("a path as long as the one a link opens may take it: Obsidian picks the one it listed first", () => {
    // (Sorted after Target/Child.md, so only the tie lists it.)
    expect(planCreate(ws, { folder: "Zzzzzz" }, "Child")).toMatchObject({ kind: "sameName", clash: { page: "Zzzzzz/Child.md" } });
  });

  test("a subpage takes it too when its path is shorter (/page, New subpage)", () => {
    expect(planCreate(ws, { page: "Hub.md" }, "Child")).toMatchObject({ kind: "sameName", clash: { page: "Hub/Child.md", links: [{ page: "Hub.md" }] } });
  });

  test("every kind of link that names it alone; the rest of each link stays", () => {
    const text = '---\nup: "[[Child]]"\n---\n![[Child#Goals|x]] [[child|alias]] [c](Child.md) ![i](Child.md#h) [[Target/Child]] [d](./Target/Child.md)\n';
    const many = workspace({ "Hub.md": text, "Target/Child.md": "" });
    const asked = planCreate(many, "top", "Child");
    expect(asked).toMatchObject({ kind: "sameName" });
    expect((asked as { clash: { links: { shown: string }[] } }).clash.links.map((l) => l.shown)).toEqual([
      "![[Child]]",
      "[[child]]",
      "[…](Child.md)",
      "![…](Child.md)",
      'up: "[[Child]]"',
    ]);
    expect(planCreate(many, "top", "Child", { sameName: "qualify" })).toMatchObject({
      writes: [
        {
          path: "Hub.md",
          text: '---\nup: "[[Target/Child]]"\n---\n![[Target/Child#Goals|x]] [[Target/Child|alias]] [c](./Target/Child.md) ![i](./Target/Child.md#h) [[Target/Child]] [d](./Target/Child.md)\n',
        },
      ],
    });
  });

  test("a link next to a page that the root would take gets ./", () => {
    const near = workspace({ "Sub.md": "", "Sub/Child.md": "", "Sub/Page.md": "[[Child]]\n" });
    expect(planCreate(near, "top", "Child", { sameName: "qualify" })).toMatchObject({ writes: [{ path: "Sub/Page.md", text: "[[./Child]]\n" }] });
  });

  test("the name offered is free in the folder and in the whole workspace", () => {
    const taken = workspace({ "Hub.md": hub, "Target/Child.md": "", "Other/Child (2).md": "", "Child (3)/x.png": "" });
    expect(planCreate(taken, "top", "Child")).toMatchObject({ clash: { suggestion: "Child (4)" } });
  });

  test("a rename asks too; today's silent rewrite comes only with qualify", () => {
    expect(planRename(ws, "Draft.md", "Child")).toMatchObject({ kind: "sameName", clash: { page: "Child.md", others: ["Target/Child.md"], suggestion: "Child (2)" } });
    expect(written(asMove(planRename(ws, "Draft.md", "Child", { sameName: "qualify" })))).toEqual({ "Hub.md": "Child: [Child](./Target/Child.md) and [[Target/Child]]\n" });
    const kept = asMove(planRename(ws, "Draft.md", "Child", { sameName: "keep" }));
    expect(kept.moves).toEqual([{ from: "Draft.md", to: "Child.md" }]);
    expect(written(kept)).toEqual({});
  });

  test("a rename that Obsidian keeps the link through asks nothing, and the link still gets its folder for the app", () => {
    // Deep/Er/Child.md is longer than Target/Child.md: Obsidian keeps opening
    // that one, but the app would read [[Child]] as ambiguous (as on main).
    const deep = workspace({ "Hub.md": hub, "Target/Child.md": "", "Deep/Er/Draft.md": "d\n" });
    const plan = asMove(planRename(deep, "Deep/Er/Draft.md", "Child"));
    expect(written(plan)).toEqual({ "Hub.md": "Child: [Child](./Target/Child.md) and [[Target/Child]]\n" });
  });

  test("a move asks too, and can move it under another name", () => {
    const away = workspace({ "Hub.md": hub, "Target/Child.md": "", "Archive/Child.md": "a\n" });
    expect(planMove(away, "Archive/Child.md", "top")).toMatchObject({ kind: "sameName", clash: { page: "Child.md", suggestion: "Child (2)" } });
    expect(written(asMove(planMove(away, "Archive/Child.md", "top", { sameName: "qualify" })))).toEqual({ "Hub.md": "Child: [Child](./Target/Child.md) and [[Target/Child]]\n" });
    const renamed = asMove(planMove(away, "Archive/Child.md", "top", { name: "Child (2)" }));
    expect(renamed.moves).toEqual([{ from: "Archive/Child.md", to: "Child (2).md" }]);
    expect(written(renamed)).toEqual({});
    expect(planMove(away, "Archive/Child.md", "top", { name: "Hub" })).toEqual({ kind: "taken", name: "Hub" });
  });

  test("a link the moved page opened before, from a tie, isn't listed: it may still open it", () => {
    // (Sorted after Target/Child.md, so only the tie keeps it from being listed.)
    const tie = workspace({ "Hub.md": "[[Child]]\n", "Target/Child.md": "", "Zzzzzz/Child.md": "" });
    expect(planMove(tie, "Zzzzzz/Child.md", "top")).toMatchObject({ kind: "move" });
  });
});

// From the review of BB-11 (2026-12-01): what the first version got wrong.
describe("a name a page in another folder has: the review's cases", () => {
  const takenBy = (plan: unknown) =>
    (plan as { clash: { links: { page: string; shown: string; wouldOpen: string }[] } }).clash.links.map((l) => [l.page, l.shown, l.wouldOpen]).sort();

  test("the renamed page's own link that it would take asks too, and changes only with qualify", () => {
    const own = workspace({ "Notes.md": "", "Notes/Draft.md": "see [[Child]]\n", "Target.md": "", "Target/Child.md": "child\n" });
    // In Obsidian [[Child]] on Notes/Child.md opens Notes/Child.md: the page itself.
    expect(planRename(own, "Notes/Draft.md", "Child")).toMatchObject({ kind: "sameName", clash: { page: "Notes/Child.md", others: ["Target/Child.md"] } });
    expect(takenBy(planRename(own, "Notes/Draft.md", "Child"))).toEqual([["Notes/Draft.md", "[[Child]]", "Notes/Child.md"]]);
    expect(written(asMove(planRename(own, "Notes/Draft.md", "Child", { sameName: "keep" })))).toEqual({});
    expect(written(asMove(planRename(own, "Notes/Draft.md", "Child", { sameName: "qualify" })))).toEqual({ "Notes/Draft.md": "see [[Target/Child]]\n" });

    // With another page's link too, both are listed, and "keep" leaves both.
    const both = workspace({ "Notes.md": "", "Notes/Draft.md": "see [[Child]]\n", "Target/Child.md": "", "Hub.md": "[[Child]]\n" });
    expect(takenBy(planRename(both, "Notes/Draft.md", "Child"))).toEqual([
      ["Hub.md", "[[Child]]", "Notes/Child.md"],
      ["Notes/Draft.md", "[[Child]]", "Notes/Child.md"],
    ]);
    expect(written(asMove(planRename(both, "Notes/Draft.md", "Child", { sameName: "keep" })))).toEqual({});
  });

  test("a subpage moved with the page that would take a link asks too", () => {
    const sub = workspace({ "Draft.md": "", "Draft/Sub.md": "[[Child]]\n", "Target/Child.md": "" });
    // Child/Sub.md's [[Child]]: Child.md, at that path from the root.
    expect(takenBy(planRename(sub, "Draft.md", "Child"))).toEqual([["Draft/Sub.md", "[[Child]]", "Child.md"]]);
    expect(written(asMove(planRename(sub, "Draft.md", "Child", { sameName: "keep" })))).toEqual({});
  });

  test("a moved page's links that Obsidian would send to a page that doesn't move are still rewritten without asking", () => {
    const moved = workspace({
      "Notes/Draft.md": "[[Sub/Child]] [t](../Target/Child.md)\n",
      "Notes/Sub/Child.md": "",
      "Other/Deep/Sub/Child.md": "",
      "Target/Child.md": "",
    });
    // On Other/Deep/Draft.md, [[Sub/Child]] would open Other/Deep/Sub/Child.md,
    // and ../Target/Child.md nothing: the page moved, nothing took a name.
    expect(written(asMove(planMove(moved, "Notes/Draft.md", { folder: "Other/Deep" })))).toEqual({
      "Notes/Draft.md": "[[Notes/Sub/Child]] [t](../../Target/Child.md)\n",
    });
  });

  test("a subpage that comes with the moved page takes the name: the question names it, and offers no other name", () => {
    // Targettt/Child.md (17 characters) is shorter than Deep/Er/Box/Child.md,
    // longer than Box/Child.md: the move makes Obsidian open the subpage.
    const box = workspace({ "Hub.md": "[[Child]]\n", "Targettt/Child.md": "", "Deep/Er/Box.md": "", "Deep/Er/Box/Child.md": "" });
    expect(planMove(box, "Deep/Er/Box.md", "top")).toMatchObject({
      kind: "sameName",
      clash: { page: "Box.md", others: ["Targettt/Child.md"], links: [{ page: "Hub.md", wouldOpen: "Box/Child.md" }], suggestion: null },
    });
    // A rename that shortens the page's name does it too.
    const long = workspace({ "Hub.md": "[[Child]]\n", "Targettt/Child.md": "", "Deep/Boxxxxxxxx.md": "", "Deep/Boxxxxxxxx/Child.md": "" });
    expect(planRename(long, "Deep/Boxxxxxxxx.md", "B")).toMatchObject({ kind: "sameName", clash: { page: "Deep/B.md", suggestion: null } });
    // So does a file in its _assets.
    const image = workspace({ "Hub.md": "![[photo.png]]\n", "Targettttttttt/photo.png": "png", "Deep/Er/Box.md": "", "Deep/Er/Box/_assets/photo.png": "png" });
    expect(planMove(image, "Deep/Er/Box.md", "top")).toMatchObject({
      kind: "sameName",
      clash: { page: "Box.md", links: [{ shown: "![[photo.png]]", wouldOpen: "Box/_assets/photo.png" }], suggestion: null },
    });
  });

  test("the page itself and a subpage both take links: no other name is offered", () => {
    // Moved to the top, Child.md takes [[Child]] and Child/Kid.md (12
    // characters) takes [[Kid]] from Target/Kid.md (13).
    const both = workspace({ "Hub.md": "[[Child]] [[Kid]]\n", "Target/Child.md": "", "Target/Kid.md": "", "Deep/Er/Child.md": "", "Deep/Er/Child/Kid.md": "" });
    const asked = planMove(both, "Deep/Er/Child.md", "top");
    expect(asked).toMatchObject({ kind: "sameName", clash: { page: "Child.md", others: ["Target/Child.md", "Target/Kid.md"], suggestion: null } });
    expect(takenBy(asked)).toEqual([
      ["Hub.md", "[[Child]]", "Child.md"],
      ["Hub.md", "[[Kid]]", "Child/Kid.md"],
    ]);
  });

  test("the name offered never asks the same question again", () => {
    const ws = workspace({ "Hub.md": "[[Child]]\n", "Target/Child.md": "", "Draft.md": "", "Archive/Child.md": "" });
    const offered = (plan: unknown) => (plan as { clash: { suggestion: string } }).clash.suggestion;
    expect(planCreate(ws, "top", offered(planCreate(ws, "top", "Child")))).toMatchObject({ kind: "create" });
    expect(planRename(ws, "Draft.md", offered(planRename(ws, "Draft.md", "Child")))).toMatchObject({ kind: "move" });
    const name = offered(planMove(ws, "Archive/Child.md", "top"));
    expect(planMove(ws, "Archive/Child.md", "top", { name })).toMatchObject({ kind: "move" });
  });

  test("a link that is a tie now is listed with every page it may open, and qualify leaves it as it is", () => {
    // Alpha/Child.md and Gamma/Child.md are as long: Obsidian opens the one it
    // listed first, which the app can't know.
    const text = "[[Child]] [c](Child.md) [[Solo]]\n";
    const tie = workspace({ "Hub.md": text, "Alpha/Child.md": "", "Gamma/Child.md": "", "Target/Solo.md": "", "Draft.md": "" });
    expect(planCreate(tie, "top", "Child")).toMatchObject({
      kind: "sameName",
      clash: {
        others: ["Alpha/Child.md", "Gamma/Child.md"],
        links: [
          { shown: "[[Child]]", opened: ["Alpha/Child.md", "Gamma/Child.md"], qualified: null },
          { shown: "[…](Child.md)", opened: ["Alpha/Child.md", "Gamma/Child.md"], qualified: null },
        ],
      },
    });
    const made = planCreate(tie, "top", "Child", { sameName: "qualify" });
    expect(made).toMatchObject({ kind: "create", path: "Child.md" });
    expect((made as { writes?: unknown[] }).writes ?? []).toEqual([]);
    expect((made as { notUpdated?: unknown[] }).notUpdated).toEqual([
      { page: "Hub.md", reference: { kind: "wikilink", path: "Child", reason: "obsidian-tie" } },
      { page: "Hub.md", reference: { kind: "link", path: "Child.md", reason: "obsidian-tie" } },
    ]);
    // A link on the same page that opens one page still gets its folder (a rename).
    const solo = planRename(tie, "Draft.md", "Solo", { sameName: "qualify" });
    expect(written(asMove(solo))).toEqual({ "Hub.md": "[[Child]] [c](Child.md) [[Target/Solo]]\n" });
  });
});
