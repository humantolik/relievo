// Every failure the random runs found, shrunk to its shortest action list and
// kept as a fixed test (test/blackbox/repros/*.json). Each one names its entry
// in docs/blackbox-report-2026-11-24.md and is an expected failure: it passes
// while the app still fails that way and fails loudly once it doesn't.

import { test } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { play, signature } from "./lib/random.mjs";
import { mixedVault, specVault, helpVault } from "./lib/corpus.mjs";
import { AppFailure, bbTest, describeFindings, FIXTURES, SAMPLE } from "./lib/story.mjs";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "repros");
const repros = (existsSync(DIR) ? readdirSync(DIR) : [])
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ file: f, ...JSON.parse(readFileSync(join(DIR, f), "utf8")) }));

const vaultFor = (v) =>
  ({ mixed: mixedVault, spec: specVault, help: helpVault })[v]?.() ?? (v === "sample" ? SAMPLE : join(FIXTURES, v));

for (const r of repros) {
  bbTest(
    test,
    `${r.title} (${r.actions.length} actions, ${r.file})`,
    async () => {
      const res = await play({ name: r.file.replace(/\.json$/, ""), fixture: vaultFor(r.vault), actions: r.actions, obsidian: r.obsidian !== false });
      if (res.interrupted) throw Object.assign(new Error("the mouse moved by hand"), { interrupted: true });
      if (res.error) throw res.error;
      if (res.findings.length)
        throw new AppFailure(res.findings, `(run folder: ${res.session.root}):\n${describeFindings(res.findings)}`);
    },
    r.entry ? { entry: r.entry, match: new RegExp(r.match) } : null,
  );
}

void signature;
if (!repros.length) test("no shrunk repros yet", () => {});
