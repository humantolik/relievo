// The long random campaign: `pnpm test:blackbox:long [--seeds 1,2,3] [--count 200] [--minutes 120] [--shrink]`.
// `--shrink-run <run folder> --finding <index> [--budget n]` shrinks one
// finding of a run already played (its actions.json, findings.json and
// log.txt) instead, and writes `shrunk-<index>.json` into that folder.
// Each seed plays `count` actions on a fresh copy of the mixed vault, with
// every invariant checked after every action. Each new kind of failure is
// shrunk (with --shrink) to its shortest action list and written to
// test/blackbox/repros/candidates/ for review. A summary goes to
// $RELIEVO_BLACKBOX_WORK/campaign-<time>.json.

import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { warn, done, interrupted } from "../e2e/hands-off.mjs";
import { play, shrink, signature } from "./lib/random.mjs";
import { mixedVault, helpVault } from "./lib/corpus.mjs";
import { WORK, sharedAx } from "./lib/session.mjs";
import { cleanUpTestLeftovers } from "./lib/cleanup.mjs";
import { describeFindings } from "./lib/story.mjs";
import { knownEntry, isTestArtifact } from "./known.mjs";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const seeds = opt("seeds", "1001,1002,1003,1004,1005,1006,1007,1008").split(",").map(Number);
const count = Number(opt("count", 200));
const minutes = Number(opt("minutes", 240));
const doShrink = args.includes("--shrink");
const profile = opt("profile", "mixed");
const vaultName = opt("vault", "mixed");
const here = dirname(fileURLToPath(import.meta.url));
const candidates = join(here, "repros", "candidates");
mkdirSync(candidates, { recursive: true });
mkdirSync(WORK, { recursive: true });

// Shrinking one finding of a finished run.
if (opt("shrink-run")) {
  const folder = opt("shrink-run");
  const idx = Number(opt("finding", 0));
  const findings = JSON.parse(readFileSync(join(folder, "findings.json"), "utf8"));
  const played = JSON.parse(readFileSync(join(folder, "actions.json"), "utf8"));
  const f = findings[idx];
  const sig = signature(f);
  // The step number each played action got (skipped ones got a number too).
  const steps = readFileSync(join(folder, "log.txt"), "utf8")
    .split("\n")
    .map((l) => /^#(\d+) (?!skipped|the workspace kept changing)/.exec(l))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  const upTo = played.filter((_, i) => (steps[i] ?? Infinity) <= (f.step?.n ?? Infinity));
  console.log(`${f.harm}: ${f.what}\n${upTo.length} of ${played.length} actions; signature ${sig}`);
  cleanUpTestLeftovers();
  await warn();
  try {
    const vault = vaultName === "help" ? helpVault() : mixedVault();
    const r = await shrink({ name: "shrink-run", fixture: vault, actions: upTo, sig, budget: Number(opt("budget", 12)), log: (m) => console.log("   ", m) });
    const file = join(folder, `shrunk-${idx}.json`);
    writeFileSync(file, JSON.stringify({ title: f.what, harm: f.harm, signature: sig, vault: vaultName, actions: r.actions }, null, 2) + "\n");
    console.log(`${r.actions.length} actions after ${r.tries} tries: ${file}`);
  } catch (e) {
    console.log(`shrink stopped: ${e.message}`);
    if (e.name === "MouseMovedByHand") {
      interrupted();
      process.exitCode = 5;
    }
  } finally {
    sharedAx().close();
    cleanUpTestLeftovers();
    done();
  }
  process.exit();
}

const started = Date.now();
const summary = { started: new Date().toISOString(), count, runs: [], kinds: {} };
const out = join(WORK, `campaign-${Date.now()}.json`);
const save = () => writeFileSync(out, JSON.stringify(summary, null, 2));

cleanUpTestLeftovers();
await warn();
try {
  const vault = vaultName === "help" ? helpVault() : mixedVault();
  let stopped = false;
  for (const seed of seeds) {
    if (Date.now() - started > minutes * 60_000) break;
    const t0 = Date.now();
    console.log(`seed ${seed}: ${count} actions`);
    const r = await play({
      name: `campaign-${seed}`,
      fixture: vault,
      seed,
      count,
      profile,
      onStep: (i, a, res) => {
        if (res.findings?.length) console.log(`  #${i + 1} ${JSON.stringify(a)}\n${describeFindings(res.findings)}`);
      },
    });
    if (r.interrupted) {
      interrupted();
      process.exitCode = 5;
      break;
    }
    const run = {
      seed,
      seconds: Math.round((Date.now() - t0) / 1000),
      played: r.actions.length,
      folder: r.session.root,
      error: r.error?.message,
      findings: r.findings.map((f) => ({ ...f, sig: signature(f) })),
    };
    summary.runs.push(run);
    save();
    console.log(`seed ${seed}: ${run.played} actions in ${run.seconds}s, ${r.findings.length} finding(s)${r.error ? `, error: ${r.error.message}` : ""}`);
    for (const f of r.findings) {
      if (isTestArtifact(f)) continue;
      const sig = signature(f);
      const k = (summary.kinds[sig] ||= { count: 0, example: f, seeds: [] });
      k.count++;
      if (!k.seeds.includes(seed)) k.seeds.push(seed);
      k.known = knownEntry(f, r.findings);
      // Known entries already have their shortest repro.
      if (k.known || !doShrink || k.shrunk || k.shrinking) continue;
      // Shrink each new kind once, from the actions up to where it showed.
      k.shrinking = true;
      const last = f.step?.n ?? Infinity;
      const upTo = r.actions.filter((_, i) => r.steps[i] <= last);
      console.log(`  shrinking ${sig} from ${upTo.length} actions`);
      try {
        const s = await shrink({ name: `shrink-${seed}`, fixture: vault, actions: upTo, sig, budget: Number(opt("budget", 30)), log: (m) => console.log("   ", m) });
        k.shrunk = s.actions;
        const file = join(candidates, `seed${seed}-${Object.keys(summary.kinds).length}.json`);
        if (!existsSync(file))
          writeFileSync(file, JSON.stringify({ title: f.what, harm: f.harm, signature: sig, vault: vaultName, seed, actions: s.actions }, null, 2) + "\n");
      } catch (e) {
        console.log(`  shrink stopped: ${e.message}`);
        if (e.name === "MouseMovedByHand") {
          interrupted();
          process.exitCode = 5;
          stopped = true;
          break;
        }
      }
      save();
    }
    // The mouse moved by hand while shrinking: no more seeds without a new warning.
    if (stopped) break;
  }
} finally {
  save();
  sharedAx().close();
  cleanUpTestLeftovers();
  done();
  console.log(`summary: ${out}`);
}
