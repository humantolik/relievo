// The page operations' worker as the app ships it (src/lib/planWorker.ts), run
// where there is no `document`, as in a worker. When it can't start, the app
// plans in the window without a word (lib/planning.ts), so a big page would stop
// the window again and nothing else would tell (review of 2026-12-22: micromark's
// browser version reads `&eacute;` with an element of the page).
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { expect, test } from "vitest";
import { build } from "vite";
import { planDelete, snapshotOf } from "../src/lib/pageOps.ts";

test("the built worker starts without a document and plans as the window does", async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-worker-"));
  try {
    await build({ root: path.join(import.meta.dirname, ".."), logLevel: "silent", build: { outDir, emptyOutDir: true } });
    const assets = await fs.readdir(path.join(outDir, "assets"));
    const workers = assets.filter((name) => name.startsWith("planWorker"));
    // Its own file: the window's CSP lets scripts in only from the app.
    expect(workers).toHaveLength(1);

    const said: unknown[] = [];
    const self: { onmessage?: (message: unknown) => void; postMessage(answer: unknown): void } = { postMessage: (answer) => void said.push(answer) };
    const inWorker = { self, console, TextDecoder, TextEncoder, URL, setTimeout, clearTimeout, structuredClone };
    vm.runInNewContext(await fs.readFile(path.join(outDir, "assets", workers[0]), "utf8"), inWorker);
    expect(said).toEqual(["ready"]);

    const file = (text: string) => ({ text, hash: text });
    const snapshot = snapshotOf(
      ["Café.md", "Home.md"].map((name) => ({ name, path: name, kind: "file" })),
      new Map([
        ["Café.md", file("c\n")],
        ["Home.md", file("[c](./Caf&eacute;.md) [[Café]]\n")],
      ]),
    );
    self.onmessage!({ data: { id: 7, name: "delete", args: [snapshot, { page: "Café.md" }] } });
    const planned = planDelete(snapshot, { page: "Café.md" });
    expect(planned.incoming[0].references).toHaveLength(2);
    // (Compared as JSON: its objects are made in the other context.)
    expect(JSON.parse(JSON.stringify(said[1]))).toEqual(JSON.parse(JSON.stringify({ id: 7, value: planned })));
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
}, 120_000);
