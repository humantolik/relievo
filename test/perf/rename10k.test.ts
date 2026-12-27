// Opt-in timing (RELIEVO_PERF=1): a rename on 10,000 pages, 200 of which
// link to the renamed one (gap check 2026-11-17, item 6; night run
// 2026-11-24, step 5). The workspace is generated in a temp folder, not
// committed. Prints where the time goes; asserts only a generous bound.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { applyPlan, loadSnapshot, planRename, type MovePlan, type PageOpsStore } from "../../src/lib/pageOps.ts";
import { fsOps } from "../fs-commands.ts";

async function generate(root: string): Promise<{ hub: string; bytes: number }> {
  let seed = 42;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const words = "the a notes plan client brief idea draft meeting review budget design build week month list task follow up".split(" ");
  const para = (n: number) => Array.from({ length: n }, () => words[rnd(words.length)]).join(" ") + ".";
  const enc = (p: string) => p.split("/").map((s) => s.replace(/ /g, "%20")).join("/");
  const pages: string[] = [];
  for (let a = 0; a < 100; a++) {
    const area = `Area ${String(a).padStart(3, "0")}`;
    pages.push(`${area}.md`);
    for (let i = 0; i < 99; i++) pages.push(`${area}/Note ${String(i).padStart(3, "0")}.md`);
  }
  const hub = "Area 050/Note 050.md";
  const rel = (from: string, to: string) => {
    let r = path.posix.relative(path.posix.dirname(from), to);
    if (!r.startsWith("..")) r = `./${r}`;
    return enc(r);
  };
  const linkers = new Set<string>();
  while (linkers.size < 200) {
    const p = pages[rnd(pages.length)];
    if (p !== hub) linkers.add(p);
  }
  let bytes = 0;
  for (const p of pages) {
    const lines = [`# ${path.posix.basename(p, ".md")}`, ""];
    for (let k = 0; k < 6; k++) lines.push(para(20 + rnd(40)), "");
    for (let k = 0; k < 3; k++) {
      const t = pages[rnd(pages.length)];
      if (t !== hub) lines.push(`- See [${path.posix.basename(t, ".md")}](${rel(p, t)})`);
    }
    if (linkers.has(p)) lines.push("", `Related: [Note 050](${rel(p, hub)}) and [[Area 050/Note 050]].`);
    const text = lines.join("\n") + "\n";
    bytes += Buffer.byteLength(text);
    await fs.mkdir(path.join(root, path.dirname(p)), { recursive: true });
    await fs.writeFile(path.join(root, p), text);
  }
  return { hub, bytes };
}

test.runIf(process.env.RELIEVO_PERF === "1")("a rename on 10,000 pages", { timeout: 600_000 }, async () => {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-perf-")), "ws");
  const { hub, bytes } = await generate(root);
  let reads = 0;
  // Set inside the store's callback: `as` keeps TypeScript from narrowing it to null.
  let captured = null as { moves: unknown[]; writes: unknown[] } | null;
  const store = (): PageOpsStore => ({
    listTree: () => fsOps.listTree(root),
    ignoredFolders: () => fsOps.ignoredFolders(root),
    readPage: (page) => fsOps.readPage(root, page),
    readPages: (pages) => ((reads += pages.length), fsOps.readPages(root, pages)),
    readRootOrder: () => fsOps.readRootOrder(root),
    createPage: () => Promise.reject(new Error("no")),
    duplicatePage: () => Promise.reject(new Error("no")),
    movePages: async (moves, writes) => {
      captured = { moves, writes };
      return [];
    },
    restorePages: () => Promise.reject(new Error("no")),
    moveToTrash: () => Promise.reject(new Error("no")),
    listTrash: () => fsOps.listTrash(root),
  });
  const t0 = performance.now();
  const snapshot = await loadSnapshot(store());
  const t1 = performance.now();
  const plan = planRename(snapshot, hub, "Hub renamed") as MovePlan;
  const t2 = performance.now();
  await applyPlan(store(), plan).catch(() => undefined);
  console.log(
    "PERF",
    JSON.stringify({ pages: 10000, megabytes: +(bytes / 1e6).toFixed(1), reads, loadSnapshotMs: Math.round(t1 - t0), planRenameMs: Math.round(t2 - t1), writes: captured?.writes.length }),
  );
  expect(captured?.writes.length).toBeGreaterThanOrEqual(200);
  expect(t2 - t1).toBeLessThan(3000);
  await fs.rm(path.dirname(root), { recursive: true, force: true });
});
