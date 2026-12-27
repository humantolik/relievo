// The mixed vault for the seeded random runs: the repo's sample-workspace, the
// public Obsidian Help vault (its `en` folder, pinned to one commit), and every
// CommonMark 0.31.2 spec example plus the GFM extension examples, one file
// each, under section pages that link to them. Downloads are cached in the
// system temp folder; nothing downloaded is ever run.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAMPLE } from "./story.mjs";

export const CACHE = process.env.RELIEVO_BLACKBOX_CACHE || join(tmpdir(), "relievo-blackbox-cache");
export const OBSIDIAN_HELP_COMMIT = "ced32050c0d9d1e1f8d3faa19a8ba8474d75a32d";
const CM_URL = "https://spec.commonmark.org/0.31.2/spec.json";
const GFM_URL = "https://raw.githubusercontent.com/github/cmark-gfm/0.29.0.gfm.13/test/spec.txt";

function download(url, file) {
  if (existsSync(file)) return;
  mkdirSync(CACHE, { recursive: true });
  execFileSync("curl", ["-sSfL", "-o", file + ".part", url]);
  renameSync(file + ".part", file);
}

export function obsidianHelp() {
  const dir = join(CACHE, `obsidian-help-en-${OBSIDIAN_HELP_COMMIT.slice(0, 7)}`);
  if (existsSync(dir)) return dir;
  const tmp = join(CACHE, "obsidian-help-clone");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const git = (...a) => execFileSync("git", a, { cwd: tmp, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/obsidianmd/obsidian-help.git");
  git("config", "core.sparseCheckout", "true");
  writeFileSync(join(tmp, ".git", "info", "sparse-checkout"), "/en/\n");
  git("fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", OBSIDIAN_HELP_COMMIT);
  git("checkout", "-q", "FETCH_HEAD");
  renameSync(join(tmp, "en"), dir);
  rmSync(tmp, { recursive: true, force: true });
  return dir;
}

export function commonmarkExamples() {
  const f = join(CACHE, "commonmark-spec-0.31.2.json");
  download(CM_URL, f);
  return JSON.parse(readFileSync(f, "utf8"));
}

// The GFM spec's own examples for its extensions (tables, task lists,
// strikethrough, autolinks, tag filter); `→` stands for a tab there.
export function gfmExtensionExamples() {
  const f = join(CACHE, "gfm-spec-0.29.0.gfm.13.txt");
  download(GFM_URL, f);
  const lines = readFileSync(f, "utf8").split("\n");
  const out = [];
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const h = /^#{1,6} (.*)$/.exec(lines[i]);
    if (h) section = h[1].replace(/ \(extension\)$/, "");
    const m = /^`{32} example (\S+)/.exec(lines[i]);
    if (!m) continue;
    const md = [];
    i++;
    while (lines[i] !== ".") md.push(lines[i++]);
    while (!/^`{32}$/.test(lines[i])) i++;
    out.push({ markdown: md.map((l) => l.replace(/→/g, "\t")).join("\n") + "\n", ext: m[1], section, example: out.length + 1 });
  }
  return out;
}

const pad = (n) => String(n).padStart(3, "0");

function enc(s) {
  return encodeURI(s).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

// Builds the vault once into the cache; each run clones it (APFS clone).
export function mixedVault({ examples = "all" } = {}) {
  const dir = join(CACHE, `mixed-vault-${examples}`);
  if (existsSync(join(dir, ".complete"))) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(SAMPLE, dir, { recursive: true });
  execFileSync("cp", ["-cR", obsidianHelp(), join(dir, "Obsidian Help")]);
  rmSync(join(dir, "Obsidian Help", ".obsidian"), { recursive: true, force: true });

  const spec = join(dir, "Spec");
  mkdirSync(spec, { recursive: true });
  const write = (rel, text) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  let cm = commonmarkExamples();
  let gfm = gfmExtensionExamples();
  if (examples !== "all") {
    // A fixed spread: every n-th example.
    const every = Math.max(1, Math.round(cm.length / Number(examples)));
    cm = cm.filter((_, i) => i % every === 0);
    gfm = gfm.filter((_, i) => i % 2 === 0);
  }
  const sections = (list, key) => {
    const m = new Map();
    for (const e of list) {
      const s = (e[key] || "Other").replace(/[\\/:*?"<>|#^[\]]/g, "-");
      if (!m.has(s)) m.set(s, []);
      m.get(s).push(e);
    }
    return m;
  };
  const cmSec = sections(cm, "section");
  write("Spec/CommonMark.md", "CommonMark 0.31.2 examples, one page each.\n\n" + [...cmSec.keys()].map((s) => `- [${s}](./CommonMark/${enc(s)}.md)`).join("\n") + "\n");
  for (const [s, list] of cmSec) {
    write(`Spec/CommonMark/${s}.md`, list.map((e) => `- [Example ${pad(e.example)}](./${enc(s)}/Example%20${pad(e.example)}.md)`).join("\n") + "\n");
    for (const e of list) write(`Spec/CommonMark/${s}/Example ${pad(e.example)}.md`, e.markdown);
  }
  const gfmSec = sections(gfm, "section");
  write("Spec/GFM.md", "GFM extension examples, one page each.\n\n" + [...gfmSec.keys()].map((s) => `- [[GFM/${s}|${s}]]`).join("\n") + "\n");
  for (const [s, list] of gfmSec) {
    write(`Spec/GFM/${s}.md`, list.map((e) => `- [[GFM/${s}/GFM ${pad(e.example)}]]`).join("\n") + "\n");
    for (const e of list) write(`Spec/GFM/${s}/GFM ${pad(e.example)}.md`, e.markdown);
  }
  write("Spec.md", "The spec examples: [CommonMark](./Spec/CommonMark.md) and [[Spec/GFM|GFM]].\n");
  writeFileSync(join(dir, ".complete"), "");
  return dir;
}

// A fresh copy for one run (an APFS clone: instant, and the cache stays put).
export function cloneVault(src, dest) {
  rmSync(dest, { recursive: true, force: true });
  execFileSync("cp", ["-cR", src, dest]);
  rmSync(join(dest, ".complete"), { force: true });
}

// Only the spec examples (and their section pages): for the sweep that edits
// every example once.
export function specVault() {
  const dir = join(CACHE, "spec-vault");
  if (existsSync(join(dir, ".complete"))) return dir;
  const mixed = mixedVault();
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("cp", ["-cR", join(mixed, "Spec"), join(dir, "Spec")]);
  execFileSync("cp", ["-c", join(mixed, "Spec.md"), join(dir, "Spec.md")]);
  writeFileSync(join(dir, ".complete"), "");
  return dir;
}

export function helpVault() {
  const dir = join(CACHE, "help-vault");
  if (existsSync(join(dir, ".complete"))) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync("cp", ["-cR", obsidianHelp(), join(dir, "Obsidian Help")]);
  rmSync(join(dir, "Obsidian Help", ".obsidian"), { recursive: true, force: true });
  writeFileSync(join(dir, ".complete"), "");
  return dir;
}
