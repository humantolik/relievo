// Whole workspace trees for tests: set one up from a plain description, and
// read back everything on disk, hidden entries included, so a test can see
// what an operation left behind. The tree format is the one described in
// test/contract/fs-contract.json ("about"); src-tauri/src/contract_tests.rs
// has the same helpers for the Rust side.

import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

export type Tree = Record<string, unknown>;

/** What a path holds on disk. Folders with entries are implied by them,
 * so only empty ones are listed. */
export type Node =
  | { kind: "file"; bytes: Buffer; mode: number; /** Seconds since 1970. */ born?: number }
  | { kind: "emptyDir" }
  | { kind: "symlink"; target: string };

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Replaces every {"$hash": text} with the SHA-256 hex of the text, and
 * every {"$text": parts} with the text its parts make. */
export function resolve(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolve);
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && typeof value.$hash === "string") return sha256(value.$hash);
  if (keys.length === 1 && Array.isArray(value.$text)) return value.$text.map(textPart).join("");
  return Object.fromEntries(keys.map((k) => [k, resolve(value[k])]));
}

/** One part of a {"$text": parts}: a string, or [string, n] for the string
 * n times. */
function textPart(part: unknown): string {
  if (typeof part === "string") return part;
  if (Array.isArray(part) && part.length === 2 && typeof part[0] === "string" && Number.isInteger(part[1])) {
    return part[0].repeat(part[1]);
  }
  throw new Error(`bad $text part ${JSON.stringify(part)}`);
}

/** Deep equality, key order ignored, except that {"$any": "number"} or
 * {"$any": "string"} matches any value of that type. */
export function matches(expected: unknown, actual: unknown): boolean {
  if (isObject(expected) && Object.keys(expected).length === 1 && typeof expected.$any === "string") {
    if (expected.$any !== "number" && expected.$any !== "string") throw new Error(`unknown $any ${expected.$any}`);
    return typeof actual === expected.$any;
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(e, actual[i]));
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return false;
    const keys = Object.keys(expected);
    return keys.length === Object.keys(actual).length && keys.every((k) => Object.hasOwn(actual, k) && matches(expected[k], actual[k]));
  }
  return expected === actual;
}

/** Exact text, except that each `{{digits}}` matches a run of digits. */
function matchesPattern(pattern: string, text: string): boolean {
  const [first, ...parts] = pattern.split("{{digits}}");
  if (!text.startsWith(first)) return false;
  let rest = text.slice(first.length);
  for (const part of parts) {
    const digits = /^[0-9]*/.exec(rest)![0].length;
    if (digits === 0 || !rest.startsWith(part, digits)) return false;
    rest = rest.slice(digits + part.length);
  }
  return rest === "";
}

const modeOf = (entry: unknown): number | undefined =>
  isObject(entry) && typeof entry.mode === "string" ? parseInt(entry.mode, 8) : undefined;

const bornOf = (entry: unknown): number | undefined => (isObject(entry) && typeof entry.born === "number" ? entry.born : undefined);

const isDirEntry = (entry: unknown) => isObject(entry) && entry.dir === true;

const execFile = promisify(childProcess.execFile);

/** Gives the file at `abs` the creation date `born`, with these other times. Node
 * can't set it, but the Mac's disk never lets a file be made after it was last
 * changed: a change time before the creation date takes that date with it, and
 * setting the change time again leaves it. (Linux keeps its own.) */
export async function setBorn(abs: string, born: Date, atime: Date, mtime: Date): Promise<void> {
  await fs.utimes(abs, atime, born);
  await fs.utimes(abs, atime, mtime);
}

/** Sets up `tree` in `dir`. Resolves to whether it locked a file (see
 * `unlockTree`). */
export async function writeTree(dir: string, tree: Tree): Promise<boolean> {
  await fs.mkdir(dir, { recursive: true });
  const modes: [string, number][] = [];
  const locked: string[] = [];
  const denied: [string, string][] = [];
  for (const [rel, entry] of Object.entries(tree)) {
    const abs = path.join(dir, ...rel.split("/"));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    if (typeof entry === "string") await fs.writeFile(abs, entry);
    else if (isObject(entry) && typeof entry.text === "string") await fs.writeFile(abs, entry.text);
    else if (isObject(entry) && typeof entry.base64 === "string") await fs.writeFile(abs, Buffer.from(entry.base64, "base64"));
    else if (isObject(entry) && "json" in entry) await fs.writeFile(abs, JSON.stringify(resolve(entry.json), null, 2));
    else if (isDirEntry(entry)) await fs.mkdir(abs, { recursive: true });
    else if (isObject(entry) && typeof entry.symlink === "string") await fs.symlink(entry.symlink, abs);
    else throw new Error(`${rel}: can't set up ${JSON.stringify(entry)}`);
    const born = bornOf(entry);
    if (born !== undefined) {
      const { atime, mtime } = await fs.stat(abs);
      await setBorn(abs, new Date(born * 1000), atime, mtime);
    }
    const mode = modeOf(entry);
    if (mode !== undefined) modes.push([abs, mode]);
    if (isObject(entry) && entry.locked === true) locked.push(abs);
    if (isObject(entry) && typeof entry.deny === "string") denied.push([abs, entry.deny]);
  }
  // Deepest first, so a folder made unreadable is changed last.
  modes.sort((a, b) => b[0].split(path.sep).length - a[0].split(path.sep).length);
  for (const [abs, mode] of modes) await fs.chmod(abs, mode);
  for (const [abs, right] of denied) await execFile("/bin/chmod", ["+a", `everyone deny ${right}`, abs]);
  // After the modes: a locked file's mode can't be changed either.
  if (locked.length > 0) await execFile("chflags", ["uchg", ...locked]);
  return locked.length > 0;
}

/** Clears the locks `writeTree` set under `dir`, so it can be removed. */
export async function unlockTree(dir: string): Promise<void> {
  await execFile("chflags", ["-R", "nouchg", dir]);
}

export async function readTree(dir: string): Promise<Map<string, Node>> {
  const out = new Map<string, Node>();
  async function walk(abs: string, rel: string) {
    // Folder modes are only set up, never compared: make it readable first.
    const { mode } = await fs.lstat(abs);
    if ((mode & 0o700) !== 0o700) await fs.chmod(abs, (mode | 0o700) & 0o7777);
    const names = await fs.readdir(abs);
    if (names.length === 0 && rel) out.set(rel, { kind: "emptyDir" });
    for (const name of names) {
      const childAbs = path.join(abs, name);
      const child = rel ? `${rel}/${name}` : name;
      const stat = await fs.lstat(childAbs);
      if (stat.isSymbolicLink()) out.set(child, { kind: "symlink", target: await fs.readlink(childAbs) });
      else if (stat.isDirectory()) await walk(childAbs, child);
      else {
        // A page the owner can't read is a real case (write_page must refuse
        // it): read it anyway, keeping the mode it had.
        const mode = stat.mode & 0o7777;
        if (!(mode & 0o400)) await fs.chmod(childAbs, mode | 0o400);
        const bytes = await fs.readFile(childAbs);
        if (!(mode & 0o400)) await fs.chmod(childAbs, mode);
        out.set(child, { kind: "file", bytes, mode, born: Math.floor(stat.birthtimeMs / 1000) });
      }
    }
  }
  await walk(dir, "");
  return out;
}

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Every file, symlink and empty folder (with a trailing '/') under `dir`,
 * hidden ones included, as '/'-separated relative paths in code point order. */
export async function treePaths(dir: string): Promise<string[]> {
  const tree = await readTree(dir);
  return [...tree].map(([rel, node]) => (node.kind === "emptyDir" ? `${rel}/` : rel)).sort(byCodePoint);
}

function describe(node: Node): string {
  if (node.kind === "emptyDir") return "empty folder";
  if (node.kind === "symlink") return `symlink to ${JSON.stringify(node.target)}`;
  const text = node.bytes.toString("utf8");
  const shown = Buffer.from(text, "utf8").equals(node.bytes) ? JSON.stringify(text) : `base64 ${node.bytes.toString("base64")}`;
  return `file ${shown} mode ${node.mode.toString(8).padStart(4, "0")} born ${node.born}`;
}

function entryMatches(entry: unknown, node: Node): boolean {
  if (node.kind === "emptyDir") return isDirEntry(entry);
  if (node.kind === "symlink") return isObject(entry) && entry.symlink === node.target;
  if (typeof entry === "string") return node.bytes.equals(Buffer.from(entry, "utf8"));
  if (!isObject(entry)) return false;
  const mode = modeOf(entry);
  if (mode !== undefined && mode !== node.mode) return false;
  const born = bornOf(entry);
  if (born !== undefined && born !== node.born) return false;
  const text = node.bytes.toString("utf8");
  const utf8 = Buffer.from(text, "utf8").equals(node.bytes);
  if (typeof entry.text === "string") return node.bytes.equals(Buffer.from(entry.text, "utf8"));
  if (typeof entry.base64 === "string") return node.bytes.equals(Buffer.from(entry.base64, "base64"));
  if (typeof entry.pattern === "string") return utf8 && matchesPattern(entry.pattern, text);
  if ("json" in entry) {
    try {
      return utf8 && matches(resolve(entry.json), JSON.parse(text));
    } catch {
      return false;
    }
  }
  return false;
}

/** What differs between an expected tree and the one on disk, one line each. */
export function compareTree(label: string, expected: Tree, actual: Map<string, Node>): string[] {
  const problems: string[] = [];
  const keys = Object.keys(expected);
  // A folder entry with entries under it only carried a mode: it's implied.
  const implied = (rel: string) => keys.some((k) => k.startsWith(`${rel}/`));
  for (const [rel, entry] of Object.entries(expected)) {
    if (isDirEntry(entry) && implied(rel)) continue;
    const node = actual.get(rel);
    if (!node) problems.push(`${label}: missing ${JSON.stringify(rel)} (${JSON.stringify(entry)})`);
    else if (!entryMatches(entry, node)) {
      problems.push(`${label}: ${JSON.stringify(rel)} is ${describe(node)}, expected ${JSON.stringify(entry)}`);
    }
  }
  for (const [rel, node] of actual) {
    // hasOwn, not `in`: a stray file named like `constructor` must count.
    if (!Object.hasOwn(expected, rel)) problems.push(`${label}: unexpected ${JSON.stringify(rel)} (${describe(node)})`);
  }
  return problems;
}
