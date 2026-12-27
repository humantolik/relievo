// The public copy: what scripts/public.txt lists of a commit, with no history, in a folder.
// Then it is looked through, and nothing is left to luck: a word of the person's, a key, a
// link to a file that isn't there, a file nobody decided about. Publishes nothing.
//   node scripts/export.mjs <new folder> [commit]
// Words that must not be in it are read from `.private-words` beside this repository's
// .git (one per line, never committed), and from this computer: account, host, git e-mail.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const [out, commit = "HEAD"] = process.argv.slice(2);
if (!out || existsSync(out)) throw new Error("node scripts/export.mjs <a folder that isn't there yet> [commit]");
const git = (...args) => execFileSync("git", ["-C", root, ...args], { maxBuffer: 1 << 29 });
const problems = [];
const mail = () => (spawnSync("git", ["-C", root, "config", "user.email"], { encoding: "utf8" }).stdout ?? "").trim().split("@")[0].split("+")[0];
/** Looked at by a person, and found to tell nothing. */
const SEEN = new Set(["THIRD-PARTY-NOTICES.txt", "pnpm-lock.yaml", "src-tauri/Cargo.lock", "scripts/export.mjs"]);

const rules = readFileSync(join(root, "scripts/public.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const says = (rule, file) => (rule.endsWith("/") ? file.startsWith(rule) : file === rule);
const all = git("ls-tree", "-r", "-z", "--name-only", commit).toString().split("\0").filter(Boolean);
const taken = all.filter((f) => rules.some((r) => !r.startsWith("-") && says(r, f)) && !rules.some((r) => r.startsWith("-") && says(r.slice(1).trim(), f)));
const left = all.filter((f) => !taken.includes(f));
for (const file of taken) {
  mkdirSync(dirname(join(out, file)), { recursive: true });
  const [mode] = git("ls-tree", commit, "--", file).toString().split(" ");
  if (mode === "120000") throw new Error(`a shortcut: ${file}`);
  writeFileSync(join(out, file), git("cat-file", "blob", `${commit}:${file}`), { mode: mode === "100755" ? 0o755 : 0o644 });
}

// Words of the person and of this computer.
const own = join(git("rev-parse", "--path-format=absolute", "--git-common-dir").toString().trim(), "..", ".private-words");
const words = [userInfo().username, homedir(), hostname().replace(/\.local$/, ""), mail(), ...(existsSync(own) ? readFileSync(own, "utf8").split("\n") : (problems.push(`no list of private words at ${own}`), []))].map((w) => w.trim().toLowerCase()).filter((w) => w.length > 2);
const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
/** What a picture's file holds beside the picture: words, places, a camera's notes. */
function beside(bytes) {
  const found = [];
  if (bytes.readUInt32BE(0) === 0x89504e47) {
    for (let at = 8; at + 8 <= bytes.length; ) {
      const kind = bytes.toString("latin1", at + 4, at + 8);
      if (!/^(IHDR|PLTE|IDAT|IEND|tRNS|sRGB|gAMA|cHRM|pHYs|iCCP|sBIT|bKGD|cICP)$/.test(kind)) found.push(kind);
      at += 12 + bytes.readUInt32BE(at);
    }
  } else if (bytes.readUInt16BE(0) === 0xffd8) {
    for (let at = 2; bytes[at] === 0xff && bytes[at + 1] !== 0xda; at += 2 + bytes.readUInt16BE(at + 2)) {
      const kind = bytes[at + 1];
      if (kind === 0xfe || (kind >= 0xe1 && kind <= 0xef && kind !== 0xe2 && kind !== 0xee)) found.push(`segment ${kind.toString(16)}`);
    }
  } else if (/Exif|eXIf|tEXt|iTXt|zTXt|xmpmeta|GPS/.test(bytes.toString("latin1"))) found.push("metadata");
  return found;
}

/** What tells of a person whoever they are, and pictures that say more than they show. */
function tells(name, bytes, text) {
  const out = [];
  const raw = bytes.toString("latin1");
  if (/\.(heic|heif|pdf|tiff?|docx?|pages|mov|mp4|m4a|wav|zip)$/i.test(name)) out.push(["a kind of file this can't look into", "look at it, and name it in SEEN if it may go"]);
  if (/\.(png|jpe?g|webp|icns|ico)$/i.test(name)) {
    const more = beside(bytes);
    if (more.length > 0 && !SEEN.has(name)) out.push(["a picture that says more than it shows", more.join(", ")]);
    return out;
  }
  const looks = [
    ["an e-mail address", /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, /@(?:[\w-]+\.)*(?:example(?:\.\w+)?|localhost|bar\.baz|b\.co|x\.org|home\.md|evil\.\w+|Bar\.baz[\w.-]*|2x\.png|anthropic\.com|users\.noreply\.github\.com|\d[\w.-]*)$/i],
    ["a person's folder", /\/(?:Users|home)\/([\w.-]+)/g, /\/(?:me|someone|you|user|name)$/],
    ["a chat or a session", /claude\.ai\/\S+|\bthr_[a-z0-9]{10}\b|chatgpt\.com\/\S+/g, /^$/],
    ["a telephone number", /(?<![\w.\/-])(?:\+?1[ .-])?\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])/g, /555/],
    ["a key marked as no key", /gitleaks:allow/g, /^$/],
  ];
  if (SEEN.has(name)) return out;
  for (const [what, look, fine] of looks) for (const [found] of text.matchAll(look)) if (!fine.test(found)) out.push([what, found]);
  if (raw.startsWith("\xff\xfe") || raw.startsWith("\xfe\xff")) out.push(["UTF-16", "words can't be looked for in it"]);
  return out;
}

const names = new Set(files.map((f) => relative(out, f).normalize("NFC")));
for (const file of files) {
  const name = relative(out, file).normalize("NFC");
  const bytes = readFileSync(file);
  const text = bytes.toString("utf8").normalize("NFC");
  const low = `${name}\n${text}`.toLowerCase();
  for (const word of new Set(words)) {
    for (let at = low.indexOf(word), n = 0; at >= 0 && n < 3; at = low.indexOf(word, at + 1), n++) problems.push(`${name}: “${word}”: ${low.slice(Math.max(0, at - 40), at + word.length + 30).replace(/\s+/g, " ")}`);
  }
  for (const [what, found] of tells(name, bytes, text)) problems.push(`${name}: ${what}: ${found}`);
  if (/\.md$/.test(name) && !/^(fixtures|sample-workspace|docs\/pictures\/notebook|test\/(headless\/notebook|blackbox\/fixtures))\//.test(name)) {
    const words = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, "");
    const links = [...words.matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g), ...words.matchAll(/(?:src|srcset|href)="(?!https?:|#)([^"\s]+)"/g)];
    for (const [, to] of links) {
      const at = normalize(join(dirname(name), decodeURIComponent(to.split("#")[0])));
      if (at.startsWith("..") || names.has(at) || [...names].some((n) => n.startsWith(`${at.replace(/\/$/, "")}/`))) continue;
      problems.push(`${name}: a link to ${to}, which isn't there`);
    }
  }
}
const keys = spawnSync("gitleaks", ["dir", out, "--no-banner", "--redact", "--exit-code", "3"], { encoding: "utf8" });
if (keys.error) problems.push("gitleaks isn't here: keys weren't looked for");
else if (keys.status !== 0) problems.push(`gitleaks: ${keys.stderr.trim().split("\n").at(-1)}`);

console.log(`${taken.length} files of ${git("rev-parse", "--short", commit).toString().trim()} in ${out}; ${left.length} left out: ${[...new Set(left.map((f) => f.split("/").slice(0, 2).join("/")))].join(", ")}`);
for (const p of problems) console.error(`NO: ${p}`);
process.exitCode = problems.length ? 1 : 0;
