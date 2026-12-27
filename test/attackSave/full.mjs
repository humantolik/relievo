// The long attack on saving (attack.ts): thousands of pages opened, edited, saved
// and opened again in WebKit, with what went wrong told at the end.
//
//   node test/attackSave/full.mjs [runs=4000] [seed=<today>] [mode=random|simple|special] [only=<regex over page names>]
//   node test/attackSave/full.mjs again=<faults.json>   plays the runs of a list again
//   node test/attackSave/full.mjs folder=<path>         a folder of real notes: how many change anywhere but where one word was typed
//   node test/attackSave/full.mjs long                  what typing costs on pages of 40 to 400 KB
//
// A new seed is a new attack; the same one is the same attack. The faults go to
// `out=<folder>` (a temporary one by default) as faults.json, one entry for each,
// with the page, its edits and what was saved. What it finds becomes a case in
// known.browser.test.ts, in its smallest form. The Obsidian Help pages take part
// when they were downloaded (pnpm test:roundtrip-obsidian-help).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..", "..");
const given = Object.fromEntries(process.argv.slice(2).map((arg) => (arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, "1"])));
const out = given.out ? path.resolve(given.out) : mkdtempSync(path.join(tmpdir(), "attack-save-"));
mkdirSync(out, { recursive: true });
for (const file of readdirSync(out)) if (/^shard\d+\.json$/.test(file)) rmSync(path.join(out, file));
const seed = given.seed ?? new Date().toISOString().slice(0, 10).replaceAll("-", "");
if (given.folder) {
  // The notes are only read here; the runs work on copies in a temporary workspace.
  const pages = readdirSync(given.folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => ({ page: path.relative(given.folder, file), bytes: readFileSync(file) }))
    .filter(({ bytes }) => isUtf8(bytes))
    .map(({ page, bytes }) => ({ page, text: bytes.toString("utf8") }));
  const texts = new Set();
  const once = pages.filter(({ text }) => !texts.has(text) && texts.add(text));
  writeFileSync(path.join(out, "folder.json"), JSON.stringify(once));
}
const files = given.long ? "longPages" : "shard";
const { status } = spawnSync(path.join(root, "node_modules/.bin/vitest"), ["run", "--config", "test/attackSave/vitest.config.ts", files], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_ATTACK_OUT: out,
    VITE_ATTACK_SEED: seed,
    VITE_ATTACK_RUNS: given.runs ?? "4000",
    VITE_ATTACK_MODE: given.mode ?? "random",
    VITE_ATTACK_GENERATED: given.generated ?? "400",
    ...(given.only && { VITE_ATTACK_ONLY: given.only }),
    ...(given.folder && { VITE_ATTACK_FOLDER: path.join(out, "folder.json") }),
    ...(given.again && { VITE_ATTACK_AGAIN: path.resolve(given.again) }),
  },
});
if (given.long) {
  console.table(JSON.parse(readFileSync(path.join(out, "long.json"), "utf8")));
  process.exit(status ?? 1);
}
const counts = {};
const faults = [];
let done = 0;
for (const file of readdirSync(out).filter((name) => /^shard\d+\.json$/.test(name))) {
  const shard = JSON.parse(readFileSync(path.join(out, file), "utf8"));
  done += shard.done;
  faults.push(...shard.faults);
  for (const [name, n] of Object.entries(shard.counts)) counts[name] = (counts[name] ?? 0) + n;
}
writeFileSync(path.join(out, "faults.json"), JSON.stringify(faults, null, 1));
if (given.folder) {
  const results = readdirSync(out)
    .filter((name) => /^shard\d+\.json$/.test(name))
    .flatMap((name) => JSON.parse(readFileSync(path.join(out, name), "utf8")).results);
  writeFileSync(path.join(out, "changed.json"), JSON.stringify(results, null, 1));
  const pagesIn = (place) => new Set(results.filter((result) => result.place === place).map(({ page }) => page));
  const elsewhere = pagesIn("elsewhere");
  console.log(`\n${done} pages, one word typed at three places in each:`);
  console.log(`  ${pagesIn("block").size} had more changed in the block it was typed into (its notation)`);
  console.log(`  ${elsewhere.size} had something changed elsewhere`);
  for (const { page, detail } of results.filter((result) => result.place === "elsewhere").slice(0, 10)) console.log(`    ${page}: ${detail.slice(0, 300)}`);
  console.log(`All of it: ${path.join(out, "changed.json")}`);
  process.exit(status || (elsewhere.size ? 1 : 0));
}
const kinds = Map.groupBy(faults, ({ check }) => check);
console.log(`\n${done} runs, seed ${seed}:`, counts);
for (const [check, list] of kinds) {
  console.log(`\n${check}: ${list.length}`);
  // The smallest first: the ones to look at.
  const size = ({ file, edits }) => file.length + JSON.stringify(edits).length;
  for (const { page, file, edits, saved, detail } of list.sort((a, b) => size(a) - size(b)).slice(0, 3)) {
    console.log(`  ${page} ${JSON.stringify(file).slice(0, 200)}\n    ${JSON.stringify(edits).slice(0, 300)}\n    saved ${JSON.stringify(saved).slice(0, 200)}\n    ${detail.slice(0, 300)}`);
  }
}
console.log(`\n${faults.length} faults, in ${path.join(out, "faults.json")}`);
process.exit(status || (faults.length ? 1 : 0));
