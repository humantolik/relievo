// The Phase 3 check: page operations on real files in a temp workspace, through
// the planner (src/lib/pageOps.ts) and the TypeScript copy of the Rust
// commands (fs-commands.ts, which the contract table holds to the Rust code),
// judged by the independent link oracle. Create, rename, move and restore break
// no link or image; delete breaks only links into what it deleted, asks first
// where FORMAT says so, and a restore makes them work again.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PageMove } from "../src/lib/api.ts";
import {
  applyPlan,
  eventHolding,
  loadSnapshot,
  planCreate,
  planDelete,
  planJoin,
  planMove,
  planRename,
  planReorder,
  planRestore,
  portableRename,
  type MovePlan,
  type PageOpsStore,
  type Place,
} from "../src/lib/pageOps.ts";
import { linksInto } from "../src/lib/linkRewrite.ts";
import { fsOps } from "./fs-commands.ts";
import { brokenReferences, changesOutside, diffVerdicts, scanWorkspace, type Moves, type Reference } from "./linkOracle.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";
import { readTree, writeTree } from "./workspaceTree.ts";

let root = "";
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
  moveToTrash: (paths) => fsOps.moveToTrash(root, root, paths, `2026-11-03 10.00.0${stamp++}`),
  listTrash: () => fsOps.listTrash(root),
});

beforeEach(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-pageops-"));
  root = path.join(tmp, "ws");
  stamp = 0;
  await writeTree(root, LINK_WORKSPACE);
});
afterEach(async () => {
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});

const scan = async () => scanWorkspace(await readTree(root));
/** What .trash/ holds on disk. The Trash list leaves out an event with
 * nothing left to restore, so an empty list doesn't say it's gone. */
const trashOnDisk = async () => [...(await readTree(root)).keys()].filter((rel) => rel.startsWith(".trash/"));
/** Everything but `.trash/`, the format marker and empty folders, by bytes. */
async function files(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [rel, node] of await readTree(root)) {
    if (rel.startsWith(".trash") || rel.startsWith(".notebook-app/") || node.kind !== "file") continue;
    out[rel] = node.bytes.toString("utf8");
  }
  return out;
}
// The fixture's one link out of the workspace, on purpose.
const broken = (refs: Reference[]) => brokenReferences(refs).filter((r) => r.target !== "../Specs/spec.md");
const asRecord = (moves: PageMove[]): Moves => Object.fromEntries(moves.map((m) => [m.from, m.to]));
/** Markdown links, images, definitions, HTML and plain paths still spelling
 * `Client A` after a rename in letter case only: the oracle folds letter
 * case (as the Mac's disk does), so it can't see them, but a case-sensitive
 * disk, GitHub and VS Code can. Wikilinks match ignoring case anyway. */
const staleCase = (refs: readonly { kind: string; written: string }[]) =>
  refs.filter((r) => !["wikilink", "embed", "frontmatterLink"].includes(r.kind) && /Client( |%20)A/.test(r.written)).map((r) => r.written);


async function relocate(planned: unknown): Promise<MovePlan> {
  expect(planned).toMatchObject({ kind: "move" });
  const plan = planned as MovePlan;
  await applyPlan(store(), plan);
  return plan;
}

describe("rename and move break nothing", () => {
  // Each with where the page must end up, so a plan that moves it elsewhere, or nowhere, fails.
  const cases: { name: string; to: string; run: () => Promise<MovePlan> }[] = [
    { name: "rename a page with a folder", to: "Projects/Client B.md", run: async () => relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client B")) },
    { name: "rename to a name the rules change", to: "Projects/Client - B.md", run: async () => relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client: B")) },
    { name: "rename a subpage", to: "Projects/Client A/Plan.md", run: async () => relocate(planRename(await loadSnapshot(store()), "Projects/Client A/Brief.md", "Plan")) },
    { name: "rename in letter case only", to: "Projects/client a.md", run: async () => relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "client a")) },
    { name: "rename a page named in Cyrillic", to: "Мої нотатки.md", run: async () => relocate(planRename(await loadSnapshot(store()), "Нотатки.md", "Мої нотатки")) },
    ...(
      [
        ["move it under another page", { page: "Archive.md" }, "Archive/Client A.md"],
        ["move it to the top level", "top", "Client A.md"],
        ["move it into a page without a folder", { page: "Top.md" }, "Top/Client A.md"],
        ["move it deeper", { page: "Archive/Note.md" }, "Archive/Note/Client A.md"],
      ] as [string, Place, string][]
    ).map(([name, place, to]) => ({ name, to, run: async () => relocate(planMove(await loadSnapshot(store()), "Projects/Client A.md", place)) })),
    { name: "move a page without a folder under another", to: "Projects/Top.md", run: async () => relocate(planMove(await loadSnapshot(store()), "Top.md", { page: "Projects.md" })) },
  ];
  for (const { name, to, run } of cases) {
    test(name, async () => {
      const before = await scan();
      expect(broken(before)).toEqual([]);
      const plan = await run();
      expect(plan.path).toBe(to);
      expect((await readTree(root)).has(to)).toBe(true);
      const after = await scan();
      expect(broken(after)).toEqual([]);
      if (name === "rename in letter case only") {
        expect(staleCase(before).length).toBeGreaterThan(5);
        expect(staleCase(after)).toEqual([]);
      }
      // Link text that equals a renamed page's old title follows it: a
      // wikilink's alias is not changed (`suffix` would show it).
      expect(diffVerdicts(before, after, asRecord(plan.moves))).toEqual([]);
      expect(plan.notUpdated).toEqual([]);
    });
  }

  test("a second rename right after reads the new state and still breaks nothing", async () => {
    const before = await scan();
    const first = await relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client B"));
    const second = await relocate(planMove(await loadSnapshot(store()), "Projects/Client B.md", { page: "Archive.md" }));
    const after = await scan();
    expect(broken(after)).toEqual([]);
    const moves = { ...asRecord(first.moves) };
    // Compose the two: A → B → Archive/B.
    for (const [from, to] of Object.entries(moves)) moves[from] = asRecord(second.moves)[to] ?? to;
    expect(diffVerdicts(before, after, moves)).toEqual([]);
  });
});

// Gate review, 2026-12-22 (gate1-data-safety.md, finding 1). The oracle reads
// any `word:` as a URL; the app's own list of schemes is short (format-gaps,
// item 11), so what it takes for a relative path must still not be rewritten.
describe("a move leaves another app's link as the file has it", () => {
  const ADDRESSES = [
    "spotify:track:6rqhFgbbKwnb9MLmUQDhG6",
    "sms:+15551234567",
    "facetime:anna@example.com",
    "message:%3Cabc.123@mail.example.com%3E",
    "magnet:?xt=urn:btih:c12fe1c06bba254a9dc9f519b335aa7c1367a88a",
    "geo:40.7128,-74.0060",
    "doi:10.1000/182",
    "msteams:/l/meetup-join/19%3ameeting",
    "onenote:https://d.docs.live.net/x/Notes.one",
  ];
  /** Moves Projects/Elsewhere.md, holding `text`, to the top level: its new text. */
  async function moved(text: string): Promise<string> {
    await writeTree(root, { "Projects/Elsewhere.md": text });
    const before = await scan();
    const plan = await relocate(planMove(await loadSnapshot(store()), "Projects/Elsewhere.md", "top"));
    expect(plan.notUpdated).toEqual([]);
    const now = (await files())["Elsewhere.md"];
    if (now === text) expect(diffVerdicts(before, await scan(), asRecord(plan.moves))).toEqual([]);
    return now;
  }

  test.each(ADDRESSES)("[x](%s)", async (address) => {
    const text = `[x](${address})\n`;
    expect(await moved(text)).toBe(text);
  });

  test("as an image, in a link definition and in HTML", async () => {
    const text = '![i](cid:part1.abc@example.com)\n\n[r]\n\n[r]: spotify:album:1a2b\n\n<a href="sms:+15551234567">text me</a>\n';
    expect(await moved(text)).toBe(text);
  });

  test("on a deleted page that comes back under a new name with its folder", async () => {
    const text = "[x](spotify:track:6rq)\n";
    await writeTree(root, { "Box/A.md": text, "Box/B.md": "b\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { folder: "Box" }));
    await writeTree(root, { "Box/New.md": "new\n" });
    const [event] = await fsOps.listTrash(root);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event));
    expect((await files())["Box (2)/A.md"]).toBe(text);
  });
});

describe("joining a page split from its folder", () => {
  /** Another tool renames the page and leaves its folder behind. */
  const splitOutside = (from: string, to: string) => fs.rename(path.join(root, from), path.join(root, to));

  test("every link into and out of the folder keeps working, and the page gets its subpages", async () => {
    await splitOutside("Projects/Client A.md", "Projects/Client Z.md");
    const before = await scan();
    const refs = await relocate(planJoin(await loadSnapshot(store()), "Projects/Client A", "Projects/Client Z.md"));
    expect(refs.path).toBe("Projects/Client Z.md");
    const tree = await readTree(root);
    expect(tree.has("Projects/Client Z/Brief.md")).toBe(true);
    expect(tree.has("Projects/Client Z/_assets/photo.png")).toBe(true);
    expect([...tree.keys()].filter((f) => f.startsWith("Projects/Client A"))).toEqual([]);
    const after = await scan();
    expect(diffVerdicts(before, after, asRecord(refs.moves))).toEqual([]);
    expect(refs.notUpdated).toEqual([]);
    // Nothing that worked broke; what the other tool broke stays as it was.
    expect(broken(after).length).toBe(broken(before).length);
    // The planner pairs them now: moving the page takes the folder along.
    const snapshot = await loadSnapshot(store());
    const moved = (await relocate(planMove(snapshot, "Projects/Client Z.md", "top"))).moves;
    expect(moved.map((m) => m.to)).toEqual(["Client Z.md", "Client Z"]);
  });

  test("a top-level pair, with what was deleted under the folder: a restore lands in the page's folder", async () => {
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Other.md" }));
    await splitOutside("Projects.md", "Work.md");
    const before = await scan();
    const plan = await relocate(planJoin(await loadSnapshot(store()), "Projects", "Work.md"));
    expect(plan.trashMoves.length).toBe(1);
    const live = (refs: Reference[]) => refs.filter((r) => !r.source.startsWith(".trash/"));
    expect(diffVerdicts(live(before), live(await scan()), asRecord(plan.moves))).toEqual([]);

    const snapshot = await loadSnapshot(store());
    const [event] = snapshot.trash.events.filter((e) => e.kind === "deleted");
    await applyPlan(store(), planRestore(snapshot, event));
    expect((await readTree(root)).has("Work/Other.md")).toBe(true);
    expect((await readTree(root)).has("Projects")).toBe(false);
  });

  test("a join planned and then overtaken by another tool: nothing moves, nothing is written", async () => {
    await splitOutside("Projects.md", "Work.md");
    const plan = planJoin(await loadSnapshot(store()), "Projects", "Work.md") as MovePlan;
    const filesBefore = await files();
    await writeTree(root, { "Work/New.md": "made meanwhile\n" });
    await expect(applyPlan(store(), plan)).rejects.toMatchObject({ kind: "alreadyExists" });
    expect(await files()).toEqual({ ...filesBefore, "Work/New.md": "made meanwhile\n" });
  });
});

describe("reorder", () => {
  test("changes no reference anywhere, and a parent's text only in its order:", async () => {
    const before = await scan();
    const filesBefore = await files();
    const parent = filesBefore["Projects.md"];
    const snapshot = await loadSnapshot(store());
    const plan = planReorder(snapshot, { page: "Projects.md" }, "Client A", null) as MovePlan;
    expect(plan.writes.map((w) => w.path)).toEqual(["Projects.md"]);
    await applyPlan(store(), plan);
    const topPlan = planReorder(await loadSnapshot(store()), "top", "Top", "Archive") as MovePlan;
    expect(topPlan.writes[0].expectedHash).toBe("");
    await applyPlan(store(), topPlan);

    const after = await scan();
    expect(diffVerdicts(before, after)).toEqual([]);
    expect(broken(after)).toEqual([]);
    const filesAfter = await files();
    expect(filesAfter[".notebook-root.md"]).toContain('"Top"');
    expect(filesAfter["Projects.md"].replace(/^order:\n(  - .*\n)+/m, "").replace(/^---\n---\n/, "")).toBe(parent);
    const { "Projects.md": _p, ".notebook-root.md": _r, ...rest } = filesAfter;
    const { "Projects.md": _q, ...restBefore } = filesBefore;
    expect(rest).toEqual(restBefore);
  });
});

describe("create", () => {
  test("a new page breaks nothing and takes a free name", async () => {
    const before = await scan();
    const plan = planCreate(await loadSnapshot(store()), { page: "Projects.md" }, "Other");
    expect(plan).toMatchObject({ kind: "create", path: "Projects/Other (2).md", text: '---\ntitle: "Other"\n---\n' });
    await applyPlan(store(), plan as never);
    expect((await files())["Projects/Other (2).md"]).toBe('---\ntitle: "Other"\n---\n');
    expect(diffVerdicts(before, await scan())).toEqual([]);
  });

  test("a subpage of a page without a folder gets the folder", async () => {
    await applyPlan(store(), planCreate(await loadSnapshot(store()), { page: "Top.md" }, "Child") as never);
    expect((await files())["Top/Child.md"]).toBe("");
  });
});

// Gate review, 2026-12-22 (gate1-format.md M2): the planner said such a name is
// free and the command refused it. FORMAT "File names" (the owner kept it): a name
// is taken by "another page or folder", so the file doesn't take it.
describe("a file that isn't a page, named like the page (LICENSE, report.pdf)", () => {
  const cases: [file: string, name: string][] = [
    ["LICENSE", "License"],
    ["report.pdf", "report.pdf"],
  ];

  test.each(cases)("%s: a new page “%s” is made under that name", async (file, name) => {
    await writeTree(root, { [file]: "not a page\n" });
    const plan = planCreate(await loadSnapshot(store()), "top", name);
    if (plan.kind !== "create") throw new Error(`refused: ${plan.kind}`);
    expect(plan.path).toBe(`${name}.md`);
    await applyPlan(store(), plan);
    const now = await files();
    expect(now[plan.path]).toBe(plan.text);
    expect(now[file]).toBe("not a page\n");
  });

  test.each(cases)("%s: a rename to “%s” goes, and so does a move next to it", async (file, name) => {
    await writeTree(root, { [file]: "not a page\n", [`Sub/${file}`]: "nor this\n", "Sub/x.md": "x\n" });
    await relocate(planRename(await loadSnapshot(store()), "Top.md", name));
    await relocate(planMove(await loadSnapshot(store()), `${name}.md`, { folder: "Sub" }));
    const now = await files();
    expect(now[`Sub/${name}.md`]).toBeDefined();
    expect([now[file], now[`Sub/${file}`]]).toEqual(["not a page\n", "nor this\n"]);
  });

  test("the note on a page whose name isn't portable offers Rename, which works", async () => {
    await writeTree(root, { "LICENSE?.md": "x\n", LICENSE: "not a page\n" });
    const snapshot = await loadSnapshot(store());
    expect(portableRename(snapshot.index, "LICENSE?.md")).toEqual({ name: "LICENSE", blocked: null });
    await relocate(planRename(snapshot, "LICENSE?.md", "LICENSE?"));
    expect((await files())["LICENSE.md"]).toBeDefined();
  });

  // The Mac's disk has one name for the file and the page's folder: what would
  // put the folder there is refused by the plan, before anything runs.
  test("a page with a folder can't take the name, nor can a folder join such a page, or a page go under one", async () => {
    await writeTree(root, {
      LICENSE: "not a page\n",
      "Box.md": "b\n",
      "Box/Sub.md": "s\n",
      "License?.md": "x\n",
      "License?/Sub.md": "s\n",
      "Deep/License.md": "l\n",
      "Deep/License/Sub.md": "s\n",
    });
    const taken = { kind: "taken", name: "License", file: "LICENSE" };
    let snapshot = await loadSnapshot(store());
    expect(planRename(snapshot, "Box.md", "License")).toEqual(taken);
    expect(planMove(snapshot, "Deep/License.md", "top")).toEqual(taken);
    expect(portableRename(snapshot.index, "License?.md")).toEqual({ name: "License", blocked: "taken" });

    await writeTree(root, { "License.md": "l\n", "Split/Sub.md": "s\n" });
    snapshot = await loadSnapshot(store());
    const noRoom = { kind: "filePlace", file: "LICENSE" };
    expect(planJoin(snapshot, "Split", "License.md")).toEqual(taken);
    expect(planCreate(snapshot, { page: "License.md" }, "New")).toEqual(noRoom);
    expect(planMove(snapshot, "Top.md", { page: "License.md" })).toEqual(noRoom);
  });

  test("a deleted page comes back next to it as “License (2)”: a restore counts files too (FORMAT “Trash”)", async () => {
    await writeTree(root, { "License.md": "l\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "License.md" }));
    await writeTree(root, { LICENSE: "not a page\n" });
    const [event] = await fsOps.listTrash(root);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event));
    expect((await files())["License (2).md"]).toBe('---\ntitle: "License"\n---\nl\n');
  });
});

// Gate review, 2026-12-22 (gate1-window.md, W5): every operation reads the whole
// workspace, one call for each page before.
describe("what an operation reads", () => {
  test("comes in as many calls for many pages, in .trash/ too, as for few", async () => {
    const calls = async () => {
      const made: string[] = [];
      await loadSnapshot(new Proxy(store(), { get: (target, key) => (made.push(String(key)), Reflect.get(target, key)) }));
      return made.sort();
    };
    const few = await calls();
    expect(few).toEqual(["ignoredFolders", "listTrash", "listTree", "readPages", "readRootOrder"]);
    const more = Array.from({ length: 40 }, (_, i) => [[`More/P${i}.md`, "x\n"], [`.trash/2026-11-03 09.00.00 deleted/T${i}.md`, "t\n"]]).flat();
    await writeTree(root, Object.fromEntries(more));
    expect(await calls()).toEqual(few);
    const { pages, trash } = await loadSnapshot(store());
    expect([pages.get("More/P39.md")?.text, trash.pages.get(".trash/2026-11-03 09.00.00 deleted/T39.md")?.file.text]).toEqual(["x\n", "t\n"]);
  });

  test("is what is on the disk now, also of a page another program changed keeping its size and dates", async () => {
    // What a cache that goes by them would miss (`cp -p`, a sync), and the link in it with it.
    const page = path.join(root, "Late.md");
    const write = async (text: string) => {
      await fs.writeFile(page, text);
      await fs.utimes(page, 1_790_000_000, 1_790_000_000);
      const { size, mtimeMs } = await fs.stat(page);
      return { size, mtimeMs };
    };
    const first = await write("See [[xxxxx xxx]].\n");
    expect((await loadSnapshot(store())).pages.get("Late.md")?.text).toBe("See [[xxxxx xxx]].\n");
    expect(await write("See [[Projects]].\n ")).toEqual(first);
    await relocate(planRename(await loadSnapshot(store()), "Projects.md", "Work"));
    expect((await files())["Late.md"]).toBe("See [[Work]].\n ");
  });

  test("a page that can't be read is told apart, and the others are read", async () => {
    await writeTree(root, { "Bad.md": { base64: "/w==" }, "After.md": "after\n" });
    const { pages, unreadable } = await loadSnapshot(store());
    expect([...unreadable]).toEqual([["Bad.md", { kind: "notUtf8" }]]);
    expect(pages.get("After.md")?.text).toBe("after\n");
    expect(pages.has("Bad.md")).toBe(false);
  });
});

describe("delete and restore", () => {
  test("the links a delete lists are those of every page parsed, for any page or folder", async () => {
    // It parses only the pages that name something that goes.
    await writeTree(root, {
      "Links.md": "[a](Projects/Client%2520A.md) [b](./Projects%2FClient%20A/) [c](Projects/Cli&#101;nt\\ A.md) <a href='Projects/./Client%20A/Brief'>x</a> [d](Projects/)\n",
      "Props.md": '---\nup: "[[Cli\\u0065nt A]]"\ncover: Projects/Client A/_assets/photo.png\n---\n',
    });
    const snapshot = await loadSnapshot(store());
    const { index } = snapshot;
    const targets = [...[...snapshot.pages.keys()].map((page) => ({ page })), ...[...index.folders].map((folder) => ({ folder }))];
    let listed = 0;
    for (const target of targets) {
      const plan = planDelete(snapshot, target);
      const all = [...snapshot.pages].map(([page, file]) => ({ page, references: linksInto(file.text, page, index, plan.paths) })).filter((p) => p.references.length > 0);
      expect(plan.incoming, JSON.stringify(target)).toEqual(all);
      listed += all.length;
    }
    expect(listed).toBeGreaterThan(targets.length);
  });

  test("delete breaks only links into what went, asks first, and a restore makes them work again", async () => {
    const before = await scan();
    const filesBefore = await files();
    const plan = planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" });
    expect(plan.paths).toEqual(["Projects/Client A.md", "Projects/Client A"]);
    expect(plan.confirm).toBe(true);
    expect(plan.incoming.map((i) => i.page).sort()).toEqual(["Archive/Note.md", "Index.md", "Projects.md", "Projects/Other.md", "Top.md", "Нотатки.md"]);
    await applyPlan(store(), plan);

    const afterDelete = await scan();
    const changes = diffVerdicts(before, afterDelete);
    expect(changesOutside(changes, plan.paths)).toEqual([]);
    // What linked in now shows as missing: one change for each reference the warning listed.
    const listed = plan.incoming.reduce((n, i) => n + i.references.length, 0);
    expect(changes.filter((c) => c.what === "verdict" && c.after?.verdict === "missing")).toHaveLength(listed);
    // Nothing else was written.
    const left = await files();
    for (const [rel, text] of Object.entries(left)) expect(text, rel).toBe(filesBefore[rel]);

    const [event] = await fsOps.listTrash(root);
    expect(event).toMatchObject({ kind: "deleted" });
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore).toMatchObject({ kind: "restore" });
    await applyPlan(store(), restore as never);
    expect(await files()).toEqual(filesBefore);
    expect(diffVerdicts(before, await scan())).toEqual([]);
    expect(await trashOnDisk()).toEqual([]);
  });

  test("delete, then move a page that links to it, then restore: its links work again", async () => {
    const before = await scan();
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" }));
    // Projects/Other.md links to it by a relative path, a root-relative one and by name.
    await relocate(planMove(await loadSnapshot(store()), "Projects/Other.md", "top"));
    const [event] = await fsOps.listTrash(root);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event) as never);
    const after = await scan();
    expect(broken(after)).toEqual([]);
    expect(diffVerdicts(before, after, { "Projects/Other.md": "Other.md" })).toEqual([]);
  });

  test("a lone page nobody links to goes without a question", async () => {
    await writeTree(root, { "Lonely.md": "x\n" });
    expect(planDelete(await loadSnapshot(store()), { page: "Lonely.md" })).toMatchObject({ confirm: false, incoming: [] });
  });

  test("a restore never goes over a page made meanwhile: it comes back as Name (2), its links working", async () => {
    const before = await scan();
    const filesBefore = await files();
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" }));
    await applyPlan(store(), planCreate(await loadSnapshot(store()), { page: "Projects.md" }, "Client A") as never);
    const [event] = await fsOps.listTrash(root);
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([{ from: "Projects/Client A.md", to: "Projects/Client A (2).md" }]);
    await applyPlan(store(), restore);
    const after = await scan();
    // The new page is as it was made; what came back links where it did,
    // itself now under its new name, and shows its old title.
    expect((await files())["Projects/Client A.md"]).toBe("");
    const moved = { "Projects/Client A.md": "Projects/Client A (2).md", "Projects/Client A": "Projects/Client A (2)" };
    const inside = (r: { source: string }) => r.source.startsWith("Projects/Client A (2)");
    expect(broken(after).filter(inside)).toEqual([]);
    const mine = (refs: Reference[]) => refs.filter((r) => r.source.startsWith("Projects/Client A"));
    expect(diffVerdicts(mine(before), after.filter(inside), moved)).toEqual([]);
    expect((await files())["Projects/Client A (2).md"]).toMatch(/^---\n(.*\n)*title: "Client A"\n(.*\n)*---\n/);
    expect(Object.keys(await files()).filter((f) => f.startsWith("Projects/Client A (2)/")).sort()).toEqual(
      Object.keys(filesBefore).filter((f) => f.startsWith("Projects/Client A/")).map((f) => f.replace("Client A/", "Client A (2)/")).sort(),
    );
  });
});

describe("a deleted page follows the page it was under (FORMAT v0.5)", () => {
  const cases: { name: string; run: () => Promise<MovePlan>; moves: Moves }[] = [
    {
      name: "rename the parent",
      run: async () => relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client B")),
      moves: { "Projects/Client A.md": "Projects/Client B.md", "Projects/Client A": "Projects/Client B" },
    },
    {
      name: "move the parent deeper",
      run: async () => {
        await applyPlan(store(), planCreate(await loadSnapshot(store()), { page: "Archive.md" }, "2024") as never);
        return relocate(planMove(await loadSnapshot(store()), "Projects/Client A.md", { page: "Archive/2024.md" }));
      },
      moves: { "Projects/Client A.md": "Archive/2024/Client A.md", "Projects/Client A": "Archive/2024/Client A" },
    },
    {
      name: "rename a page further up",
      run: async () => relocate(planRename(await loadSnapshot(store()), "Projects.md", "Work")),
      moves: { "Projects.md": "Work.md", Projects: "Work" },
    },
  ];
  for (const c of cases) {
    test(`delete a subpage, ${c.name}, restore: it is back in its parent's new place, every link working`, async () => {
      const before = await scan();
      await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A/Brief.md" }));
      await c.run();
      const [event] = await fsOps.listTrash(root);
      const restore = planRestore(await loadSnapshot(store()), event);
      expect(restore.renamed).toEqual([]);
      await applyPlan(store(), restore);
      const after = await scan();
      expect(broken(after)).toEqual([]);
      expect(diffVerdicts(before, after, c.moves)).toEqual([]);
      expect(await trashOnDisk()).toEqual([]);
    });
  }

  test("a subpage restored before its deleted parent: the parent comes back to its folder, links working", async () => {
    const before = await scan();
    // Archive's folder holds only Note, so the parent's delete takes an emptied folder.
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Archive/Note.md" }));
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Archive.md" }));
    const [child, parent] = await fsOps.listTrash(root);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), child));
    const restore = planRestore(await loadSnapshot(store()), parent);
    expect(restore.renamed).toEqual([]);
    await applyPlan(store(), restore);
    const after = await scan();
    expect(broken(after)).toEqual([]);
    expect(diffVerdicts(before, after)).toEqual([]);
    // The parent's empty folder, which its delete took along, stays in its
    // event with the marker that names it (core rule 3; gap check
    // 2026-11-17, item 1a). The Trash list leaves such an event out: there's
    // nothing in it to restore.
    const left = await trashOnDisk();
    expect(left.filter((rel) => !rel.endsWith("/.notebook-deleted.json")).map((rel) => rel.replace(/^\.trash\/[^/]+ deleted\//, ""))).toEqual(["Archive"]);
    expect(await fsOps.listTrash(root)).toEqual([]);
  });

  test("a page's own folder whose only file left is hidden doesn't split the page from its subpage on restore", async () => {
    // Review of the night run's step 1: a hidden-only folder that is a page's
    // own folder stays out of the restore, as before, so the page takes the
    // live folder of its name (its subpage came back first).
    await writeTree(root, { "Code.md": "code\n", "Code/Code notes.md": "notes\n", "Code/.gitignore": "x\n", "Home.md": "[Code](./Code.md)\n" });
    const before = await scan();
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Code/Code notes.md" }));
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Code.md" }));
    const [child, parent] = await fsOps.listTrash(root);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), child));
    const restore = planRestore(await loadSnapshot(store()), parent);
    expect(restore.renamed).toEqual([]);
    await applyPlan(store(), restore);
    const live = [...(await readTree(root)).keys()].filter((k) => !k.startsWith(".trash"));
    expect(live).toEqual(expect.arrayContaining(["Code.md", "Code/Code notes.md", "Home.md"]));
    expect(live.filter((k) => k.startsWith("Code (2)"))).toEqual([]);
    expect(broken(await scan())).toEqual([]);
    expect(diffVerdicts(before, await scan())).toEqual([]);
    // The hidden file stays in the parent's event, which the Trash now lists.
    expect((await trashOnDisk()).some((rel) => rel.endsWith("/Code/.gitignore"))).toBe(true);
  });

  // FORMAT "Trash" says such folders are left in .trash/. The owner kept this
  // instead (gate review M3, 2026-12-22): nothing the person deleted is stuck
  // there. The sentence FORMAT needs waits in docs/format-gaps.md.
  test("a folder whose only files are hidden: the Trash lists it, and Restore brings it back whole", async () => {
    await writeTree(root, { "Ideas/.private.md": "mine\n", "Ideas/.obsidian/workspace.json": "{}\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { folder: "Ideas" }));
    const events = await fsOps.listTrash(root);
    const event = events.find((e) => e.entries.some((entry) => entry.name === "Ideas"));
    expect(event?.entries).toEqual([{ name: "Ideas", path: "Ideas", kind: "dir", children: [], holdsHidden: true }]);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event!));
    expect((await readTree(root)).get("Ideas/.private.md")).toMatchObject({ kind: "file" });
    expect((await readTree(root)).get("Ideas/.obsidian/workspace.json")).toMatchObject({ kind: "file" });
    expect(await trashOnDisk()).toEqual([]);
  });

  test("such a folder inside another goes back into it, and not into a “(2)” of the folder above", async () => {
    await writeTree(root, { "Box/A.md": "a\n", "Box/Ideas/.private.md": "mine\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { folder: "Box/Ideas" }));
    const [event] = await fsOps.listTrash(root);
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore).toMatchObject({ moves: [{ to: "Box/Ideas" }], renamed: [] });
    await applyPlan(store(), restore);
    expect((await readTree(root)).get("Box/Ideas/.private.md")).toMatchObject({ kind: "file" });
    expect(await trashOnDisk()).toEqual([]);
  });

  test("a deleted folder without a page is never merged into a new one of its name", async () => {
    await writeTree(root, { "Box/A.md": "a\n", "Box/B.md": "[a](A.md)\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { folder: "Box" }));
    await applyPlan(store(), planCreate(await loadSnapshot(store()), { folder: "Box" }, "A") as never);
    const [event] = await fsOps.listTrash(root);
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([{ from: "Box", to: "Box (2)" }]);
    await applyPlan(store(), restore);
    const now = await files();
    expect([now["Box/A.md"], now["Box (2)/A.md"], now["Box (2)/B.md"]]).toEqual(["", "a\n", "[a](A.md)\n"]);
  });

  test("a deleted folder holding a single page is never merged into a new one of its name (the event says what was deleted)", async () => {
    await writeTree(root, { "Box/A.md": "a\n" });
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { folder: "Box" }));
    const [event] = await fsOps.listTrash(root);
    expect(event.deleted).toEqual(["Box"]);
    await writeTree(root, { "Box/New.md": "new\n" });
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([{ from: "Box", to: "Box (2)" }]);
    await applyPlan(store(), restore);
    const now = await files();
    expect([now["Box/New.md"], now["Box (2)/A.md"], now["Box/A.md"]]).toEqual(["new\n", "a\n", undefined]);
    // Its event is gone, its .notebook-deleted.json with it.
    expect(await trashOnDisk()).toEqual([]);
  });

  test("the event's account of what was deleted follows with its entries", async () => {
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A/Brief.md" }));
    await relocate(planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client B"));
    const [event] = await fsOps.listTrash(root);
    expect(event.deleted).toEqual(["Projects/Client B/Brief.md"]);
  });

  test("a hidden file left in an event's folder after a follow changes nothing", async () => {
    const before = await scan();
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A/Brief.md" }));
    const [deleted] = await fsOps.listTrash(root);
    await fs.writeFile(path.join(root, deleted.folder, "Projects/.DS_Store"), "x");
    await relocate(planMove(await loadSnapshot(store()), "Projects/Client A.md", { page: "Archive.md" }));
    const [event] = await fsOps.listTrash(root);
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.moves.map((m) => m.to)).toEqual(["Archive/Client A/Brief.md"]);
    await applyPlan(store(), restore);
    const after = await scan();
    expect(broken(after)).toEqual([]);
    expect(diffVerdicts(before, after, { "Projects/Client A.md": "Archive/Client A.md", "Projects/Client A": "Archive/Client A" })).toEqual([]);
  });

  test("a copy set aside comes back next to its page as Name (2), with title:", async () => {
    await writeTree(root, { ".trash/2026-11-03 09.00.00 outside version/Projects/Other.md": "theirs\n" });
    const event = (await fsOps.listTrash(root)).find((e) => e.kind === "outsideVersion")!;
    const restore = planRestore(await loadSnapshot(store()), event);
    expect(restore.renamed).toEqual([{ from: "Projects/Other.md", to: "Projects/Other (2).md" }]);
    await applyPlan(store(), restore);
    expect((await files())["Projects/Other (2).md"]).toBe('---\ntitle: "Other"\n---\ntheirs\n');
  });

  // FORMAT "Trash": restore takes back what went in that one delete.
  test("a subpage deleted on its own comes back alone, its deleted parent staying in .trash/", async () => {
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A/Brief.md" }));
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" }));
    const [own, parent] = await fsOps.listTrash(root);
    expect(own.deleted).toEqual(["Projects/Client A/Brief.md"]);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), own));
    const back = Object.keys(await files());
    expect(back).toContain("Projects/Client A/Brief.md");
    expect(back).not.toContain("Projects/Client A.md");
    expect((await fsOps.listTrash(root)).map((e) => e.folder)).toEqual([parent.folder]);
  });

  test("a subpage deleted together with its parent brings the parent back", async () => {
    const before = await files();
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" }));
    const [event] = await fsOps.listTrash(root);
    // Asked for by a link to the subpage, it is the same one event.
    expect(eventHolding([event], "Projects/Client A/Brief.md")).toBe(event);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), event));
    expect(await files()).toEqual(before);
    expect(await trashOnDisk()).toEqual([]);
  });

  test("a parent that is gone: the old path", async () => {
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A/Brief.md" }));
    await applyPlan(store(), planDelete(await loadSnapshot(store()), { page: "Projects/Client A.md" }));
    // Restored on its own, the subpage goes back to the old path.
    const events = await fsOps.listTrash(root);
    expect(events.map((e) => e.entries.map((x) => x.path))).toEqual([["Projects"], ["Projects"]]);
    await applyPlan(store(), planRestore(await loadSnapshot(store()), events[0]));
    expect(Object.keys(await files())).toContain("Projects/Client A/Brief.md");
  });
});

describe("what stops an operation", () => {
  test("a page changed after it was read: nothing moves, nothing is written", async () => {
    const plan = planRename(await loadSnapshot(store()), "Projects/Client A.md", "Client B") as MovePlan;
    const filesBefore = await files();
    await fs.writeFile(path.join(root, "Index.md"), "changed outside\n");
    await expect(applyPlan(store(), plan)).rejects.toMatchObject({ kind: "conflict" });
    expect(await files()).toEqual({ ...filesBefore, "Index.md": "changed outside\n" });
  });

  test("a .notebook-root.md that can't be read stops nothing and is never written", async () => {
    await fs.writeFile(path.join(root, ".notebook-root.md"), Buffer.from([0x2d, 0xff, 0xfe]));
    await relocate(planRename(await loadSnapshot(store()), "Top.md", "Top 2"));
    expect(await fs.readFile(path.join(root, ".notebook-root.md"))).toEqual(Buffer.from([0x2d, 0xff, 0xfe]));
    expect(broken(await scan())).toEqual([]);
  });

  test("pages that can't be read stop a rename until the person goes on", async () => {
    await fs.writeFile(path.join(root, "Broken.md"), Buffer.from([0xff, 0xfe, 0x00]));
    const snapshot = await loadSnapshot(store());
    expect(planRename(snapshot, "Projects/Client A.md", "Client B")).toEqual({ kind: "unreadable", pages: ["Broken.md"] });
    await relocate(planRename(snapshot, "Projects/Client A.md", "Client B", { despiteUnreadable: true }));
    expect(broken(await scan()).filter((r) => r.source !== "Broken.md")).toEqual([]);
  });
});
