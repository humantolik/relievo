// The sweep: open every page of a corpus once, type a token at its end, and
// check every invariant after each (`pnpm test:blackbox:sweep -- cm|help [--from N] [--limit N]`).
// Each finding is already a one-action repro: "type at the end of this page".

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { warn, done, interrupted } from "../e2e/hands-off.mjs";
import { play } from "./lib/random.mjs";
import { specVault, helpVault } from "./lib/corpus.mjs";
import { listItems } from "./lib/model.mjs";
import { WORK, sharedAx } from "./lib/session.mjs";
import { describeFindings } from "./lib/story.mjs";
import { cleanUpTestLeftovers } from "./lib/cleanup.mjs";

const args = process.argv.slice(2).filter((a) => a !== "--");
const which = args[0] || "cm";
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const from = Number(opt("from", 0));
const limit = Number(opt("limit", 100000));
const chunk = Number(opt("chunk", 60));
const vault = which === "help" ? helpVault() : specVault();
const pages = listItems(vault)
  .filter((i) => i.kind === "page")
  .map((i) => i.rel)
  .filter((r) => (which === "help" ? true : /\/(Example|GFM) \d+\.md$/.test(r)))
  .sort()
  .slice(from, from + limit);

mkdirSync(WORK, { recursive: true });
const out = join(WORK, `sweep-${which}-${Date.now()}.json`);
const summary = { which, from, pages: pages.length, findings: [] };
cleanUpTestLeftovers();
await warn();
try {
  for (let i = 0; i < pages.length; i += chunk) {
    const part = pages.slice(i, i + chunk);
    const actions = part.map((page, j) => ({ op: "type", page, where: "end", text: `qzs${from + i + j}x` }));
    console.log(`pages ${from + i}..${from + i + part.length - 1}`);
    const r = await play({ name: `sweep-${which}-${from + i}`, fixture: vault, actions, obsidian: which === "help", obsidianEveryStep: which === "help" });
    if (r.interrupted) {
      interrupted();
      process.exitCode = 5;
      break;
    }
    if (r.error) console.log("  error:", r.error.message);
    for (const f of r.findings) summary.findings.push({ ...f, folder: r.session.root });
    if (r.findings.length) console.log(describeFindings(r.findings));
    writeFileSync(out, JSON.stringify(summary, null, 2));
  }
} finally {
  sharedAx().close();
  cleanUpTestLeftovers();
  done();
  console.log(`summary: ${out}`);
}
