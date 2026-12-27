// THIRD-PARTY-NOTICES.txt: whose code is inside the app, and on what terms. Made anew for
// each release (scripts/release.sh) from what really goes in: the Rust crates of the macOS
// build, and the npm packages Vite put into the page.
//   node scripts/notices.mjs           writes it
//   node scripts/notices.mjs --check   fails if it isn't up to date
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(root, "THIRD-PARTY-NOTICES.txt");
const isLicence = (name) => /^(licen[cs]e|copying|notice|unlicense|copyright)/i.test(name);

/** The licence files in a package's folder. */
function texts(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && isLicence(e.name) && !/\.(rs|js|ts)$/.test(e.name))
    .map((e) => readFileSync(join(dir, e.name), "utf8").replace(/\r\n/g, "\n").trim())
    .filter(Boolean);
}

/** The crates in the macOS app: not what only builds it or tests it. */
function crates() {
  const manifest = join(root, "src-tauri/Cargo.toml");
  const inApp = new Set(
    execFileSync("cargo", ["tree", "--manifest-path", manifest, "--locked", "-e", "normal,no-proc-macro", "--target", "aarch64-apple-darwin", "--prefix", "none", "-f", "{p}"], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" ").slice(0, 2).join(" ")),
  );
  const { packages, workspace_members } = JSON.parse(
    execFileSync("cargo", ["metadata", "--manifest-path", manifest, "--locked", "--format-version", "1"], { encoding: "utf8", maxBuffer: 1 << 28 }),
  );
  return packages
    .filter((p) => inApp.has(`${p.name} v${p.version}`) && !workspace_members.includes(p.id))
    .map((p) => ({ name: p.name, version: p.version, licence: p.license ?? "see its licence", from: p.repository?.replace(/\.git$/, "") ?? `https://crates.io/crates/${p.name}`, by: p.authors.map((a) => a.replace(/ *<[^>]*>/, "")).join(", "), texts: texts(dirname(p.manifest_path)) }));
}

/** The npm packages whose code or styles are in the built page. */
async function packages() {
  const dirs = new Set();
  const result = await build({ root, logLevel: "error", build: { write: false, sourcemap: false }, plugins: [{ name: "whose", generateBundle: (_, bundle) => void Object.values(bundle).forEach((c) => Object.keys(c.modules ?? {}).forEach((id) => dirs.add(id))) , moduleParsed: (m) => void dirs.add(m.id) }] });
  void result;
  const found = new Map();
  for (const id of dirs) {
    const file = id.replace(/^\0/, "").split("?")[0];
    const at = file.lastIndexOf("/node_modules/");
    if (at < 0) continue;
    const parts = file.slice(at + 14).split("/");
    const dir = file.slice(0, at + 14) + parts.slice(0, parts[0].startsWith("@") ? 2 : 1).join("/");
    if (!existsSync(join(dir, "package.json"))) continue;
    const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const repo = typeof p.repository === "string" ? p.repository : p.repository?.url;
    found.set(`${p.name} ${p.version}`, { name: p.name, version: p.version, licence: p.license ?? "see its licence", from: (repo ?? `https://www.npmjs.com/package/${p.name}`).replace(/^git\+/, "").replace(/^git:/, "https:").replace(/\.git$/, ""), texts: texts(dir) });
  }
  return [...found.values()];
}

const all = [...crates(), ...(await packages())].sort((a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en"));
const strata = readFileSync(join(root, "docs/licenses/strata-files.txt"), "utf8").trim();
// (The fonts say so in themselves: names 0 and 13 of each file.)
const ofl = readFileSync(join(root, "docs/licenses/OFL-1.1.txt"), "utf8").trim();
const fonts = "Copyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)\nCopyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>),\nwith Reserved Font Names KaTeX_AMS, KaTeX_Caligraphic, KaTeX_Fraktur, KaTeX_Main,\nKaTeX_Math, KaTeX_SansSerif, KaTeX_Script, KaTeX_Size1, KaTeX_Size2, KaTeX_Size3,\nKaTeX_Size4, KaTeX_Typewriter.\n\nThis Font Software is licensed under the SIL Open Font License, Version 1.1.";
all.push({ name: "KaTeX fonts", version: "", licence: "OFL-1.1", from: "https://github.com/KaTeX/katex-fonts", texts: [`${fonts}\n\n${ofl}`] });
const letters = "Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif)\n\nThis Font Software is licensed under the SIL Open Font License, Version 1.1.";
all.push({ name: "Instrument Serif (the outlines of the app's name on its first screen)", version: "", licence: "OFL-1.1", from: "https://github.com/Instrument/instrument-serif", texts: [`${letters}\n\n${ofl}`] });
all.push({ name: "Material Symbols (the icon of a page, and Milkdown's own)", version: "", licence: "Apache-2.0", from: "https://github.com/google/material-design-icons", by: "Google LLC", texts: [] });
all.push({ name: "Strata Files (parts of the search, rewritten)", version: "dac4b32", licence: "MIT", from: "https://github.com/cristipufu/strata-files", texts: [strata] });

// The same words once, with everyone they are said by.
const byText = new Map();
for (const part of all) for (const text of part.texts) byText.set(text, [...(byText.get(text) ?? []), `${part.name} ${part.version}`]);
const bare = all.filter((part) => part.texts.length === 0);
const line = "-".repeat(78);
const out = [
  "Third-party notices",
  "",
  `The app is made with the work of others: ${all.length} parts, listed here with their licences.`,
  "The Rust standard library is in it too (MIT OR Apache-2.0, https://github.com/rust-lang/rust).",
  "Parts under MPL-2.0 are used unchanged; their source is at the address given.",
  "",
  ...all.map((p) => `${p.name} ${p.version} | ${p.licence} | ${p.from}`),
  "",
  ...(bare.length ? ["These come without a licence file of their own; the licence is the one they name above,\nand its words are further down (MIT, Apache-2.0, BSD-3-Clause, MPL-2.0):", ...bare.map((p) => `  ${p.name} ${p.version}${p.by ? `, by ${p.by}` : ""}`), ""] : []),
  ...[...byText].flatMap(([text, who]) => [line, ...wrap(who.join(", ")), line, "", text, ""]),
].join("\n");

function wrap(text) {
  return text.split(" ").reduce((lines, word) => ((lines.at(-1) + " " + word).length > 78 ? [...lines, word] : [...lines.slice(0, -1), `${lines.at(-1)} ${word}`.trim()]), [""]);
}

if (process.argv.includes("--check")) {
  if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== `${out.trimEnd()}\n`) {
    console.error("THIRD-PARTY-NOTICES.txt is out of date: node scripts/notices.mjs");
    process.exit(1);
  }
} else writeFileSync(OUT, `${out.trimEnd()}\n`);
console.log(`${all.length} parts, ${byText.size} different texts, ${bare.length} without a file`);
