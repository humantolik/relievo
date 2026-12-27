// Opt-in timing (RELIEVO_PERF=1): moving a page whose folder holds 2,000
// files, in a workspace of 10,000 pages (the review of safe-renames,
// 2026-11-24: the rename pre-filter looked for every name in the moved folder
// in every page, one search per name, which was slower than parsing every
// page). The workspace is generated in a temp folder, not committed. Prints
// where the time goes. Asserts that the pre-filter over every page takes far
// less than parsing every page would (measured on a sample here, so the
// check holds on a slower machine too), and a generous bound on the planning.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { mayReferenceMoves, movesForPage, planMoves, rewritePage } from "../../src/lib/linkRewrite.ts";
import { loadSnapshot, planMove, type MovePlan, type PageOpsStore } from "../../src/lib/pageOps.ts";
import { fsOps } from "../fs-commands.ts";

/** "Big.md" with "Big/" holding 1,900 pages and 100 images; 8,000 other
 * pages, 200 of which link into "Big/". */
async function generate(root: string): Promise<{ bytes: number }> {
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const words = "the a notes plan client brief idea draft meeting review budget design build week month list task follow up".split(" ");
  const para = (n: number) => Array.from({ length: n }, () => words[rnd(words.length)]).join(" ") + ".";
  const enc = (p: string) => p.split("/").map((s) => s.replace(/ /g, "%20")).join("/");
  const rel = (from: string, to: string) => {
    let r = path.posix.relative(path.posix.dirname(from), to);
    if (!r.startsWith("..")) r = `./${r}`;
    return enc(r);
  };
  const inBig: string[] = [];
  for (let i = 0; i < 1900; i++) inBig.push(`Big/Entry ${String(i).padStart(4, "0")} ${words[i % words.length]}.md`);
  const images: string[] = [];
  for (let i = 0; i < 100; i++) images.push(`Big/_assets/Picture ${String(i).padStart(3, "0")}.png`);
  const others: string[] = [];
  for (let a = 0; a < 80; a++) {
    const area = `Area ${String(a).padStart(3, "0")}`;
    others.push(`${area}.md`);
    for (let i = 0; i < 99; i++) others.push(`${area}/Note ${String(i).padStart(3, "0")}.md`);
  }
  const linkers = new Set<string>();
  while (linkers.size < 200) linkers.add(others[rnd(others.length)]);
  const pages = ["Big.md", ...inBig, ...others];
  let bytes = 0;
  const write = async (p: string, text: string | Buffer) => {
    bytes += typeof text === "string" ? Buffer.byteLength(text) : text.length;
    await fs.mkdir(path.join(root, path.dirname(p)), { recursive: true });
    await fs.writeFile(path.join(root, p), text);
  };
  for (const p of pages) {
    const lines = [`# ${path.posix.basename(p, ".md")}`, ""];
    for (let k = 0; k < 6; k++) lines.push(para(20 + rnd(40)), "");
    for (let k = 0; k < 3; k++) {
      const t = others[rnd(others.length)];
      if (t !== p) lines.push(`- See [${path.posix.basename(t, ".md")}](${rel(p, t)})`);
    }
    if (p.startsWith("Big/")) lines.push("", `![pic](${rel(p, images[rnd(images.length)])})`);
    if (linkers.has(p)) {
      const t = inBig[rnd(inBig.length)];
      lines.push("", `Related: [${path.posix.basename(t, ".md")}](${rel(p, t)}) and [[${path.posix.basename(t, ".md")}]].`);
    }
    await write(p, lines.join("\n") + "\n");
  }
  for (const image of images) await write(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { bytes };
}

test.runIf(process.env.RELIEVO_PERF === "1")("moving a page whose folder holds 2,000 files", { timeout: 600_000 }, async () => {
  const root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "relievo-perf-")), "ws");
  const { bytes } = await generate(root);
  const store: PageOpsStore = {
    listTree: () => fsOps.listTree(root),
    ignoredFolders: () => fsOps.ignoredFolders(root),
    readPage: (page) => fsOps.readPage(root, page),
    readPages: (pages) => fsOps.readPages(root, pages),
    readRootOrder: () => fsOps.readRootOrder(root),
    createPage: () => Promise.reject(new Error("no")),
    duplicatePage: () => Promise.reject(new Error("no")),
    movePages: () => Promise.reject(new Error("no")),
    restorePages: () => Promise.reject(new Error("no")),
    moveToTrash: () => Promise.reject(new Error("no")),
    listTrash: () => fsOps.listTrash(root),
  };
  try {
    const t0 = performance.now();
    const snapshot = await loadSnapshot(store);
    const t1 = performance.now();
    const plan = planMove(snapshot, "Big.md", { page: "Area 040.md" }) as MovePlan;
    const t2 = performance.now();
    // The pre-filter on its own, over every page, against parsing every page
    // (from a sample of 500 pages parsed).
    const linkPlan = planMoves(snapshot.index, movesForPage(snapshot.index, "Big.md", "Area 040/Big.md"));
    const pages = [...snapshot.pages];
    const t3 = performance.now();
    let kept = 0;
    for (const [page, file] of pages) if (mayReferenceMoves(file.text, page, linkPlan)) kept++;
    const t4 = performance.now();
    const sample = pages.filter((_, i) => i % Math.ceil(pages.length / 500) === 0);
    for (const [page, file] of sample) rewritePage(file.text, page, linkPlan);
    const t5 = performance.now();
    const parseEveryPageMs = ((t5 - t4) / sample.length) * pages.length;
    console.log(
      "PERF",
      JSON.stringify({
        pages: snapshot.pages.size,
        megabytes: +(bytes / 1e6).toFixed(1),
        loadSnapshotMs: Math.round(t1 - t0),
        planMoveMs: Math.round(t2 - t1),
        writes: plan.writes?.length,
        preFilterMs: Math.round(t4 - t3),
        preFilterKept: kept,
        parseEveryPageMs: Math.round(parseEveryPageMs),
      }),
    );
    expect(t4 - t3).toBeLessThan(parseEveryPageMs / 4);
    // The 200 pages that link into Big/, and Big's own pages (their links
    // out of it change).
    expect(plan.kind).toBe("move");
    expect(plan.writes.length).toBeGreaterThanOrEqual(200);
    expect(t2 - t1).toBeLessThan(10_000);
  } finally {
    await fs.rm(path.dirname(root), { recursive: true, force: true });
  }
});
