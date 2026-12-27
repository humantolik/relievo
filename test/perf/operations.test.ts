// Opt-in timing (RELIEVO_PERF=1): what a new page, a rename, a reorder and a
// delete cost before the commands carry them out, on 1,000 and 5,000 pages
// (gate review W5, 2026-12-22): the calls the snapshot makes (each a round trip
// to Rust in the app), and the planning, which runs on the window's own thread.
// The reading itself is timed in Rust (src-tauri/src/perf_tests.rs): here it is
// the test copy's. Prints; asserts only that the reads don't grow with the pages.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { loadSnapshot, planCreate, planDelete, planRename, planReorder, type PageOpsStore, type Snapshot } from "../../src/lib/pageOps.ts";
import { fsOps } from "../fs-commands.ts";

async function generate(root: string, count: number) {
  const words = "the a notes plan client brief idea draft meeting review budget design build week month".split(" ");
  const name = (i: number) => {
    const area = `Area ${String(Math.floor(i / 100)).padStart(3, "0")}`;
    return i % 100 === 0 ? `${area}.md` : `${area}/Note ${String(i % 100).padStart(3, "0")}.md`;
  };
  for (let i = 0; i < count; i++) {
    const lines = [`# Page ${i}`, ""];
    for (let k = 0; k < 6; k++) lines.push(Array.from({ length: 38 }, (_, w) => words[(i * 7 + k * 13 + w * 5) % words.length]).join(" ") + ".", "");
    for (let k = 1; k <= 3; k++) lines.push(`- See [it](${i % 100 === 0 ? "./" : "../"}${name((i * 31 + k * 977) % count).replaceAll(" ", "%20")})`);
    // 2 in 100 pages link to the one that is renamed or deleted.
    if (i % 50 === 1) lines.push("", "Related: [[Area 003/Note 050]].");
    const file = path.join(root, name(i));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, lines.join("\n") + "\n");
  }
}

test.runIf(process.env.RELIEVO_PERF === "1").each([1000, 5000])("page operations on %d pages", { timeout: 600_000 }, async (count) => {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-perf-")), "ws");
  await generate(root, count);
  let calls = 0;
  const no = () => Promise.reject(new Error("no"));
  const store = new Proxy(
    {
      listTree: () => fsOps.listTree(root),
      ignoredFolders: () => fsOps.ignoredFolders(root),
      readPage: (page) => fsOps.readPage(root, page),
      readPages: (pages) => fsOps.readPages(root, pages),
      readRootOrder: () => fsOps.readRootOrder(root),
      createPage: no,
      duplicatePage: no,
      movePages: no,
      restorePages: no,
      moveToTrash: no,
      listTrash: () => fsOps.listTrash(root),
    } satisfies PageOpsStore,
    { get: (target, key) => (calls++, Reflect.get(target, key)) },
  ) as PageOpsStore;
  const t = performance.now();
  const snapshot = await loadSnapshot(store);
  const loaded = performance.now() - t;
  const hub = "Area 003/Note 050.md";
  const plans: Record<string, (s: Snapshot) => unknown> = {
    create: (s) => planCreate(s, "top", "A new page"),
    rename: (s) => planRename(s, hub, "Hub renamed"),
    reorder: (s) => planReorder(s, "top", "Area 005", "Area 002"),
    delete: (s) => planDelete(s, { page: hub }),
  };
  const times: Record<string, number> = {};
  for (const [name, plan] of Object.entries(plans)) {
    // The best of three: the first one also warms the engine up.
    times[name] = Math.min(
      ...[0, 1, 2].map(() => {
        const from = performance.now();
        plan(snapshot);
        return Math.round(performance.now() - from);
      }),
    );
  }
  console.log("PERF", JSON.stringify({ pages: count, calls, loadedMs: Math.round(loaded), planMs: times }));
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});
