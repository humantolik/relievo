// A few short seeded random runs on the mixed vault (sample-workspace, the
// Obsidian Help vault, the CommonMark and GFM spec examples). Every invariant
// is checked after every action. The long campaign (200 actions per run, many
// seeds, shrinking) is `pnpm test:blackbox:long`.

import { rmSync } from "node:fs";
import { test } from "vitest";
import { play } from "./lib/random.mjs";
import { mixedVault } from "./lib/corpus.mjs";
import { AppFailure, bbTest, describeFindings } from "./lib/story.mjs";
import { SEEDED, knownEntry, isTestArtifact } from "./known.mjs";

const COUNT = Number(process.env.BLACKBOX_SEEDED_COUNT || 20);

for (const seed of [101, 202, 303]) {
  bbTest(
    test,
    `seeded run ${seed} (${COUNT} actions on the mixed vault)`,
    async () => {
      const vault = mixedVault();
      const r = await play({ name: `seed-${seed}`, fixture: vault, seed, count: COUNT });
      if (r.interrupted) throw Object.assign(new Error("the mouse moved by hand"), { interrupted: true });
      if (r.error) throw r.error;
      // Findings that are known entries are reported, not failed: each has
      // its own expected-failure repro. Anything else fails the run.
      const known = r.findings.filter((f) => knownEntry(f, r.findings));
      if (known.length) console.log(`seed ${seed} ran into known entries: ${[...new Set(known.map((f) => knownEntry(f, r.findings)))].join(", ")}`);
      const fresh = r.findings.filter((f) => !knownEntry(f, r.findings) && !isTestArtifact(f));
      if (fresh.length)
        throw new AppFailure(fresh, `seed ${seed}: ${fresh.length} new finding(s) (run folder: ${r.session.root}):\n${describeFindings(fresh)}`);
      // Nothing to look at: the run folder goes (a mixed-vault run is ~70 MB).
      if (!r.findings.length) rmSync(r.session.root, { recursive: true, force: true });
    },
    SEEDED[seed] || null,
  );
}
