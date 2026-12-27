// Node-side commands for browser tests. Tests run inside WebKit, which has
// no file system access, so these run in the Vitest process and touch real
// files in a temp folder.
//
// `fsOps` is a copy of the Rust file code in src-tauri/src/fsops.rs,
// pageops.rs, recovery.rs, ignored.rs, search.rs and version.rs: same path
// checks, hashing, conflict rule, trash events, page operations, recovery files, format
// version (and the read-only refusal) and temp-file-then-rename writes. The
// contract table in test/contract/fs-contract.json keeps the two in step:
// cargo test runs it against the Rust code, test/contract/fsContract.test.ts
// against this copy. Change the table first, then Rust, then this copy.
//
// The `ipc*` browser commands call `fsOps` with "test-stamp" where the Rust
// commands pass the local time (a delete with a stamp shaped like that time
// instead, see TEST_DELETE_STAMP), and with a folder next to the test
// workspace where lib.rs passes the workspace's folder for recovery copies
// in the app's data folder.

import type { BigIntStats, Dirent } from "node:fs";
import nodeFs, { lstatSync, promises as fs, readFileSync, readlinkSync, realpathSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserCommand } from "vitest/node";
import { assetFileName, assetsFolder, isReservedPageName, sameName } from "../src/lib/fileNames.ts";
import { compareFormatVersions, FORMAT_VERSION, isFormatVersion } from "../src/lib/formatVersion.ts";
import type { TextAsk, TextQuery } from "../src/lib/api.ts";
import { headingOver, holds, mayLinkTo, openTasks, type Thing } from "../src/lib/pageFacts.ts";
import type { Span } from "../src/lib/searchQuery.ts";
import { bestLine, findWord, fold, foundOn, loosened, queryWords, searchableText, wordRanges, type Loose, type SearchWord } from "../src/lib/searchText.ts";
import { ASSETS_DIR, FORMAT_FILE, IGNORE_FILE, RECOVERY_DIR, SIDECAR_DIR, TRASH_DIR } from "../src/lib/workspaceLayout.ts";
import type { FsError, KeepWhy, Look, NamingPages, PageRead, AllTasks } from "../src/lib/api.ts";
import * as history from "./history.ts";
import { setBorn, sha256, treePaths, writeTree } from "./workspaceTree.ts";

export type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };

const TEST_STAMP = "test-stamp";
/** A delete's stamp: shaped like the local time lib.rs passes, so that
 * list_trash takes the event for one the app made and a restore puts its
 * entries back at their own paths ("test-stamp deleted" would be an entry of
 * unknown origin, restored inside a folder of that name). */
const TEST_DELETE_STAMP = "2026-01-02 03.04.05";

const invalid = (message: string) => ({ kind: "invalidPath", message });
const io = (message: string) => ({ kind: "io", message });

const isSystemError = (e: unknown): e is NodeJS.ErrnoException =>
  e instanceof Error && typeof (e as NodeJS.ErrnoException).errno === "number";
const isNotFound = (e: unknown) => isSystemError(e) && e.code === "ENOENT";

/** Runs an op the way a Tauri command answers: a value, or an FsError. OS
 * errors become `io`, like Rust's `From<io::Error>`; anything else is a bug
 * in this copy and is thrown. */
export async function toResult<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: fsError(error) };
  }
}

/** What went wrong as an FsError; a bug in this copy is thrown again. */
function fsError(error: unknown): object {
  if (error && typeof error === "object" && "kind" in error) return error;
  if (isSystemError(error)) return io(error.message);
  throw error;
}

/** Like pageops::NOTHING_CHANGED. */
const NOTHING_CHANGED = " Nothing was changed.";

/** Like FsError::HalfDone: an operation failed (`cause`) and `moved` (from, where
 * each is now) and `written` couldn't be put back, workspace-relative. This copy
 * keeps no journal, so none is ever `kept`; with nothing standing, `cause` itself. */
function halfDone(cause: unknown, moved: readonly [string, string][], written: readonly string[] = []): unknown {
  if (moved.length === 0 && written.length === 0) return cause;
  const why = fsError(cause) as FsError;
  // (Not what `named` says of an operation that was put back.)
  return { kind: "halfDone", cause: why.kind === "io" ? io(why.message.replace(NOTHING_CHANGED, "")) : why, moved, written, kept: false };
}

/** Like Rust's Path::exists: follows symlinks, and any error means no. */
const exists = (abs: string) =>
  fs.stat(abs).then(
    () => true,
    () => false,
  );

const isMarkdownName = (name: string) =>
  Buffer.byteLength(name) > 3 && name.slice(-3).replace(/[A-Z]/g, (c) => c.toLowerCase()) === ".md";

/** Like ignored::Folder: a folder `.notebookignore` names, as its line spells
 * it, and its segments folded. */
interface IgnoredFolder {
  line: string;
  key: string[];
}

/** Like ignored::fold: a name as the Mac's disk compares it (canonically equal
 * characters are one, and full case folding: `Straße` is `STRASSE`; a dotless
 * `ı` is no `i`). */
const foldName = (name: string) =>
  [...name.normalize("NFD")]
    .map((c) => c === "ı" ? c : [...c.toLowerCase().toUpperCase()].map((u) => u.toLowerCase()).join(""))
    .join("")
    .normalize("NFC");
const foldPath = (rel: string) => rel.split("/").map(foldName);

/** Like ignored::read_text and ignored::lines: the lines of `.notebookignore`. One
 * that is there but can't be read (a link to nothing or to a file outside too)
 * is an error. Read every time: the Rust side keeps it while its stamp holds. */
function ignoreLines(root: string): string[] {
  const unreadable = (why: unknown) =>
    io(`${IGNORE_FILE}, the list of folders the app stays out of, can't be read (${String(why)}), so nothing in this notebook is opened or changed until it can.`);
  const file = path.join(root, IGNORE_FILE);
  let link: boolean;
  try {
    link = lstatSync(file).isSymbolicLink();
  } catch (e) {
    if (isMissing(e)) return [];
    throw unreadable(e);
  }
  let bytes: Buffer;
  let outside = false;
  try {
    // (.native, as Rust's canonicalize: names as the disk spells them.)
    outside = link && below(realpathSync.native(root), realpathSync.native(file)) === null;
    bytes = outside ? Buffer.alloc(0) : readFileSync(file);
  } catch (e) {
    throw unreadable(e);
  }
  if (outside) throw unreadable("it is a shortcut to a file outside this notebook");
  try {
    // A byte order mark in front is left out by the decoder.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).split(/\r\n|\n|\r/);
  } catch {
    throw unreadable("it isn't UTF-8 text");
  }
}

/** Like ignored::Ignored::read: the folders (and files) `.notebookignore` names. */
const readIgnored = (root: string): IgnoredFolder[] =>
  ignoreLines(root).flatMap((line) => {
    const parts = ignoredPathOf(line);
    const names = !line.trim().startsWith("#") && parts.length > 0 && !parts.includes("..") && !isAppsOwn(parts[0]);
    return names ? [{ line: parts.join("/"), key: parts.map(foldName) }] : [];
  });

/** Like ignored::is_apps_own. */
const isAppsOwn = (first: string) => foldName(first) === TRASH_DIR || foldName(first).startsWith(".notebook");

/** Like ignored::path_of: the segments of the path a line gives. */
function ignoredPathOf(line: string): string[] {
  let p = line.trim();
  const note = /\/\s+#/.exec(p);
  if (note) p = p.slice(0, note.index);
  p = p.replace(/(?:\/\*\*?)+$/, "");
  return p.split("/").filter((part) => part !== "" && part !== ".");
}

/** Like ignored::UnusedLine. */
interface UnusedLine {
  line: number;
  text: string;
  why: "missing" | "pattern" | "note" | "comment" | "parent" | "own" | "whole" | "shortcut";
  to?: string;
}

/** Like ignored::unused: the lines that keep the app out of nothing. */
async function unusedIgnoreLines(root: string): Promise<UnusedLine[]> {
  const folders = readIgnored(root);
  const realRoot = await fs.realpath(root);
  const out: UnusedLine[] = [];
  for (const [at, line] of ignoreLines(root).entries()) {
    const text = line.trim();
    const why = await whyUnused(root, realRoot, folders, text);
    if (why) out.push({ line: at + 1, text, ...why });
  }
  return out;
}

/** Like ignored::why_unused. */
async function whyUnused(root: string, realRoot: string, folders: IgnoredFolder[], line: string): Promise<Pick<UnusedLine, "why" | "to"> | null> {
  if (line === "") return null;
  const parts = ignoredPathOf(line);
  const hidden = parts.some((part) => part.startsWith("."));
  if (line.startsWith("#")) return !hidden && parts.length > 0 && (await onDisk(root, parts)) ? { why: "comment" } : null;
  if (parts.length === 0) return { why: "whole" };
  if (parts.includes("..")) return { why: "parent" };
  if (isAppsOwn(parts[0])) return { why: "own" };
  if (hidden || isHiddenIn(folders, root, parts.join("/"))) return null;
  const place = await onDisk(root, parts);
  if (place === null) return { why: /[*?]/.test(line) || line.startsWith("!") ? "pattern" : /[ \t]#/.test(line) ? "note" : "missing" };
  const real = await fs.realpath(place).then((p) => below(realRoot, p), () => null);
  if (real === null || real === "") return null;
  const open = !real.split("/").some((part) => part.startsWith(".")) && !isIgnored(folders, real) && !isHiddenIn(folders, realRoot, real);
  return open ? { why: "shortcut", to: real } : null;
}

/** Like ignored::on_disk. */
async function onDisk(root: string, parts: readonly string[]): Promise<string | null> {
  const asWritten = path.join(root, ...parts);
  if (await fs.lstat(asWritten).then(() => true, () => false)) return asWritten;
  let at = root;
  for (const part of parts) {
    if (at !== root && !(await fs.lstat(at)).isDirectory()) return null;
    const found = (await fs.readdir(at).catch(() => [] as string[])).find((name) => foldName(name) === foldName(part));
    if (found === undefined) return null;
    at = path.join(at, found);
  }
  return at;
}

/** Like ignored::folders. */
const ignoredFolders = async (root: string) => readIgnored(root).map(({ line }) => line);

/** Like ignored::Ignored::names: whether `rel` is an ignored folder. */
const isIgnored = (folders: IgnoredFolder[], rel: string) => folders.some(({ key }) => sameKey(foldPath(rel), key));

/** Like ignored::Ignored::hides: in an ignored folder, and not its own page. */
function isHiddenIn(folders: IgnoredFolder[], root: string, rel: string): boolean {
  const at = foldPath(rel);
  const ownPage = (key: string[]) => at.length === key.length + 1 && !key.at(-1)!.startsWith(".") && at.at(-1) === `${key.at(-1)}.md` && isListedOwnPage(root, rel);
  return folders.some(({ key }) => at.length > key.length && isWithin(at, key) && !ownPage(key));
}

/** Like ignored::is_listed_own_page: the file the listing shows as the folder's
 * own page, or what the disk takes for it. */
function isListedOwnPage(root: string, rel: string): boolean {
  const parts = rel.split("/");
  const page = parts.pop()!;
  const folder = parts.pop()!;
  const named = page.endsWith(".md") ? page.slice(0, -3) : null;
  if (named === folder) return true;
  const above = path.join(root, ...parts);
  const [there, own] = [path.join(above, folder, page), path.join(above, folder, `${folder}.md`)];
  if (entrySync(there) || entrySync(own)) return isSameEntry(there, own);
  // Neither is there: the folder shows whether the disk takes one name for the other.
  return named !== null && isSameEntry(path.join(above, named), path.join(above, folder));
}

/** What is at `abs` itself (a link not followed), or null. */
function entrySync(abs: string): BigIntStats | null {
  try {
    return lstatSync(abs, { bigint: true });
  } catch {
    return null;
  }
}

/** Like ignored::is_same_entry: whether two paths are one entry of the disk. */
function isSameEntry(a: string, b: string): boolean {
  const [one, other] = [entrySync(a), entrySync(b)];
  return one !== null && other !== null && sameEntry(one, other);
}

/** Like ignored::Ignored::held_by: an ignored folder, or a folder that holds one. */
const holdsIgnored = (folders: IgnoredFolder[], rel: string) => folders.some(({ key }) => isWithin(key, foldPath(rel)));

/** Like FsError::Ignored. */
const ignoredError = (rel: string, folder = false) => ({ kind: "ignored", path: rel, folder });

/** Like ignored::ensure_visible. */
function ensureVisible(root: string, rel: string) {
  const folders = readIgnored(root);
  const isFolder = () => lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory() ?? false;
  if (isHiddenIn(folders, root, rel) || (isIgnored(folders, rel) && !isFolder())) throw ignoredError(rel);
}

/** `inner` relative to `dir`, '/'-separated; null when it isn't in it. */
function below(dir: string, inner: string): string | null {
  const rel = path.relative(dir, inner);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel.split(path.sep).join("/");
}

/** Like ignored::Ignored::leads_through: whether following `rel` goes through
 * an ignored entry that is itself a link, or into an ignored folder and out. */
function leadsThrough(folders: IgnoredFolder[], realRoot: string, rel: string): boolean {
  let at = realRoot;
  let links = 0;
  const toGo = rel.split("/").reverse();
  while (toGo.length > 0) {
    const step = toGo.pop()!;
    if (step === "" || step === ".") continue;
    if (step === "..") {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, step);
    const here = below(realRoot, next) ?? "";
    if (isHiddenIn(folders, realRoot, here)) return true;
    let target: string;
    try {
      target = readlinkSync(next);
    } catch {
      // Back in the notebook by another spelling of its folder.
      at = below(realRoot, next) === null && isSameEntry(next, realRoot) ? realRoot : next;
      continue;
    }
    if (isIgnored(folders, here) || ++links > 32) return true;
    if (path.isAbsolute(target)) at = path.parse(target).root;
    toGo.push(...target.split("/").reverse());
  }
  return false;
}

/** Like ignored::ensure_not_behind. */
function ensureNotBehind(root: string, given: string, realRoot: string, realPath: string) {
  const folders = readIgnored(root);
  const real = below(realRoot, realPath);
  if (real === null || folders.length === 0) return;
  if (isHiddenIn(folders, realRoot, real)) throw ignoredError(real);
  const asGiven = below(root, given);
  if (asGiven === real) return;
  const sameSpellingAside = asGiven !== null && sameKey(foldPath(asGiven), foldPath(real));
  if ((!sameSpellingAside && isIgnored(folders, real)) || asGiven === null || leadsThrough(folders, realRoot, asGiven)) {
    throw ignoredError(real);
  }
}

/** Like fsops::resolve_movable_path and ignored::ensure_movable: an entry
 * that is moved, renamed or deleted, or the place it goes to, counted by
 * where it is once the folders above it are resolved, too. */
async function resolveMovable(root: string, rel: string): Promise<string> {
  const abs = path.join(root, ...checkSegments(rel));
  const folders = readIgnored(root);
  if (folders.length === 0) return abs;
  const above = await deepestExisting(path.dirname(abs));
  const real = await fs.realpath(above).catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
  const place = real === null ? null : below(await fs.realpath(root), path.join(real, path.relative(above, abs)));
  if (holdsIgnored(folders, rel) || (place !== null && holdsIgnored(folders, place))) throw ignoredError(rel, true);
  ensureVisible(root, rel);
  return abs;
}

/** Like ignored::ensure_own_page_is_a_file. */
function ensureOwnPageIsAFile(root: string, rel: string, isDir: boolean) {
  if (!isDir) return;
  const at = foldPath(rel);
  if (readIgnored(root).some(({ key }) => at.length === key.length + 1 && isWithin(at, key) && at.at(-1) === `${key.at(-1)}.md`)) throw ignoredError(rel);
}

/** Like fsops::check_page_path: a page path at all, whatever is on disk. */
function checkPagePath(rel: string) {
  checkSegments(rel);
  if (!isMarkdownName(rel.slice(rel.lastIndexOf("/") + 1))) throw invalid(`not a .md file: ${rel}`);
}

/** Like fsops::resolve_page_path. */
export function resolvePage(root: string, rel: string): string {
  checkPagePath(rel);
  return resolveEntry(root, rel);
}

/** Like fsops::resolve_entry_path: a file or folder path that stays in the
 * workspace, has no hidden segment (so nothing in .trash/ either) and isn't
 * in a folder the app stays out of. */
function resolveEntry(root: string, rel: string): string {
  const parts = checkSegments(rel);
  ensureVisible(root, rel);
  return path.join(root, ...parts);
}

/** Like fsops::checked_segments. */
function checkSegments(rel: string): string[] {
  if (!rel || rel.startsWith("/") || rel.includes("\0")) throw invalid(`not a relative path: ${rel}`);
  const parts = rel.split("/");
  // A leading "." also covers "." and "..".
  if (parts.some((p) => !p || p.startsWith("."))) throw invalid(`bad path segment in ${rel}`);
  return parts;
}

/** Like fsops::is_inside: whether an existing folder (or file) is inside the
 * workspace once symlinks are resolved; fails when either can't be. */
export async function isInside(root: string, p: string): Promise<boolean> {
  const realRoot = await fs.realpath(root);
  const real = await fs.realpath(p);
  return real === realRoot || real.startsWith(realRoot + path.sep);
}

/** Like fsops::ensure_inside: an existing folder (or file) must be inside
 * the workspace once symlinks are resolved, and not in an ignored folder. */
async function ensureInside(root: string, dir: string, missing = "") {
  const realRoot = await fs.realpath(root);
  const real = await fs.realpath(dir);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw invalid("path leaves the workspace");
  ensureNotBehind(root, dir, realRoot, real);
  // Like fsops::ensure_inside_with: the folders to be made in it.
  if (missing !== "") ensureNotBehind(root, path.join(dir, missing), realRoot, path.join(real, missing));
}

/** Like fsops::create_dir_inside: the deepest folder that exists is checked
 * to be inside the workspace before any missing folder is made. */
export async function createDirInside(root: string, dir: string) {
  let existing = dir;
  // lstat: a link counts as existing even when it's broken.
  while (!(await fs.lstat(existing).then(() => true, () => false))) {
    if (path.dirname(existing) === existing) throw invalid("no existing folder above");
    existing = path.dirname(existing);
  }
  await ensureInside(root, existing, path.relative(existing, dir));
  await fs.mkdir(dir, { recursive: true });
  await ensureInside(root, dir);
}

/** Like fsops::page_file: the page, or the file a symlinked page points to;
 * a folder or a link that leads outside the workspace is refused. */
export async function pageFile(root: string, page: string): Promise<string> {
  await ensureInside(root, path.dirname(page));
  if (!(await fs.lstat(page).catch(() => null))?.isSymbolicLink()) return page;
  // The link, not where it ends: it may lead through an entry the app stays out of.
  await ensureInside(root, page);
  return fs.realpath(page);
}

let tempFiles = 0;

/** Like fsops::atomic_write: a temp file next to the target, then renamed
 * over it (pendingWrite). */
async function atomicWrite(target: string, data: string | Buffer) {
  await (await pendingWrite(target, data)).putInPlace();
}

/** Like fsops::replace_unchanged: over a file that must still hold `old`. A
 * version that came out and couldn't go back is kept in `.trash/`. */
async function replaceUnchanged(root: string, target: string, old: Buffer, data: string | Buffer) {
  const pending = await pendingWrite(target, data);
  const left = pending.putOver(old);
  if (!left) return;
  const rel = path.relative(await fs.realpath(root), await fs.realpath(target)).split(path.sep).join("/");
  await saveToTrash(root, rel, "outside version", new Date().toISOString().slice(0, 19).replace("T", " ").replaceAll(":", "."), left).catch(() => undefined);
  throw { kind: "conflict", deleted: false };
}

/** Like fsops::PendingWrite: new bytes for `target` in a temp file next to
 * it (owner-only, like Rust's tempfile), flushed and given the target's
 * permissions and creation date, until `putInPlace` renames them over it;
 * `discard` removes the temp file. Extended attributes aren't copied: Node can't. */
async function pendingWrite(target: string, data: string | Buffer) {
  const tmp = path.join(path.dirname(target), `.notebook-${process.pid}-${++tempFiles}.tmp`);
  const discard = () => fs.rm(tmp, { force: true });
  const handle = await fs.open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const meta = await fs.stat(target).catch(() => null);
    if (meta) {
      await fs.chmod(tmp, meta.mode & 0o7777);
      const { atime, mtime } = await fs.stat(tmp);
      await setBorn(tmp, meta.birthtime, atime, mtime);
    }
  } catch (e) {
    await discard();
    throw e;
  }
  return {
    discard,
    async putInPlace() {
      try {
        await fs.rename(tmp, target);
      } catch (e) {
        await discard();
        throw e;
      }
    },
    /** Like PendingWrite::put_where_nothing_is: a file made there since stays
     * (`conflict`). From the look to the rename nothing waits. (Not by a
     * second name for the temp file: a page made so, and deleted later, isn't
     * heard of by Node's watcher on the Mac.) */
    putWhereNothingIs() {
      try {
        if (nodeFs.existsSync(target)) throw { kind: "conflict", deleted: false };
        nodeFs.renameSync(tmp, target);
      } catch (e) {
        nodeFs.rmSync(tmp, { force: true });
        throw e;
      }
    },
    /** Like PendingWrite::put_over: only while the file still holds `old`, and
     * not while another program has it open for writing. The new text is put
     * in place and what came out is looked at: when it isn't `old`, it goes
     * back. Node can't exchange two files, so the file that is there is given
     * a second name first, and from the look right before to the look at what
     * came out nothing waits: no other write of this process can come in
     * between (another process has the microseconds Rust leaves on a disk
     * that can't exchange files). Resolves to a version that came out and
     * couldn't go back (a newer one is there), for the caller to keep. */
    putOver(old: Buffer): Buffer | null {
      const out = `${tmp}.out`;
      try {
        if (heldOpen.size > 0 && heldOpen.has(fileId(target))) throw { kind: "busy" };
        if (!nodeFs.readFileSync(target).equals(old)) throw { kind: "conflict", deleted: false };
        try {
          nodeFs.linkSync(target, out);
        } catch {
          // A disk without second names (exFAT): the look just made is all.
          nodeFs.renameSync(tmp, target);
          return null;
        }
        nodeFs.renameSync(tmp, target);
        const came = nodeFs.readFileSync(out);
        if (came.equals(old)) return null;
        // Another program's version came out: back it goes, while the page
        // holds this write's text.
        if (nodeFs.readFileSync(target).equals(Buffer.from(data))) {
          nodeFs.renameSync(out, target);
          throw { kind: "conflict", deleted: false };
        }
        return came;
      } catch (e) {
        nodeFs.rmSync(tmp, { force: true });
        throw isNotFound(e) ? { kind: "conflict", deleted: true } : e;
      } finally {
        nodeFs.rmSync(out, { force: true });
      }
    },
  };
}

/** Pages another program has open for writing (look::open_for_writing), by
 * their disk and number, as a move takes them along: Node can't ask the system
 * who has one open, so a test says so. (One list for the process: this file may be
 * loaded twice, by Vite's config and by appCode.mjs.) */
const heldOpen = ((globalThis as { relievoHeldOpen?: Set<string> }).relievoHeldOpen ??= new Set<string>());
const fileId = (abs: string) => {
  const { dev, ino } = nodeFs.statSync(abs, { bigint: true });
  return `${dev}:${ino}`;
};

/** Creates `dest` only if it doesn't exist yet. False when it does. */
async function writeNew(dest: string, data: string | Buffer): Promise<boolean> {
  let handle;
  try {
    handle = await fs.open(dest, "wx");
  } catch (e) {
    if (isSystemError(e) && e.code === "EEXIST") return false;
    throw e;
  }
  try {
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
  } catch (e) {
    // Don't leave a partial copy behind.
    await handle.close().catch(() => undefined);
    await fs.rm(dest, { force: true });
    throw e;
  }
  return true;
}

export async function readPage(root: string, rel: string): Promise<{ text: string; hash: string }> {
  return pageContent(await pageFile(root, resolvePage(root, rel)));
}

/** Like look::look_at_page: what another program wrote into the open page, once it is
 * written to its end. Node can't see when a file last changed but by its change time. */
export async function lookAtPage(root: string, rel: string, knownHash: string, waitedMs: number): Promise<Look> {
  let file: string;
  let read: { text: string | null; hash: string; age: number };
  try {
    file = await pageFile(root, resolvePage(root, rel));
    const { ctimeMs } = await fs.stat(file);
    const bytes = await fs.readFile(file);
    const text = bytes.toString("utf8");
    read = { text: Buffer.from(text, "utf8").equals(bytes) ? text : null, hash: sha256(bytes), age: Date.now() - ctimeMs };
  } catch {
    return { kind: "away" };
  }
  if (read.hash === knownHash) return { kind: "same" };
  const patient = waitedMs < 2000;
  if (patient && read.age < 250) return { kind: "notYet" };
  if (heldOpen.size > 0 && heldOpen.has(fileId(file))) return { kind: "notYet", open: true };
  if (patient && read.age < 1000 && !read.text) return { kind: "notYet" };
  return read.text === null ? { kind: "away" } : { kind: "changed", text: read.text, hash: read.hash };
}

/** Like fsops::page_content: what the page in `file` holds. */
async function pageContent(file: string): Promise<{ text: string; hash: string }> {
  const bytes = await fs.readFile(file);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw { kind: "notUtf8" };
  return { text, hash: sha256(bytes) };
}

/** Like look::file_number: a file's number on its disk, which a rename keeps. */
export function fileNumber({ dev, ino, birthtimeNs }: BigIntStats): string {
  return `${dev}:${ino}:${birthtimeNs}`;
}

/** Like look::file_number::find, by looking at every page. */
export async function findFile(root: string, number: string): Promise<string | null> {
  const pages = (entries: readonly TreeEntry[]): string[] => entries.flatMap((e) => (e.kind === "dir" ? pages(e.children ?? []) : isMarkdownName(e.name) ? [e.path] : []));
  for (const rel of pages(await listTree(root))) {
    const meta = await fs.lstat(path.join(root, rel), { bigint: true });
    if (meta.isFile() && meta.nlink === 1n && fileNumber(meta) === number) return rel;
  }
  return null;
}

/** Like fsops::write_page. */
async function writePage(
  root: string,
  rel: string,
  text: string,
  expectedHash: string,
  keepMine: boolean,
  stamp: string,
  /** fsops::write_page_keeping: keeps the version it replaces when it is time;
   * `true`: the first save of a sitting. */
  first?: boolean,
): Promise<{ hash: string; trashed?: string; historyFailed?: string }> {
  await ensureWritable(root);
  const page = resolvePage(root, rel);
  const parent = path.dirname(page);
  if (!(await exists(parent))) {
    // The page's folder was deleted or renamed outside the app.
    if (!keepMine) throw { kind: "conflict", deleted: true };
    await createDirInside(root, parent);
  }
  // Write through a symlinked page instead of replacing the link.
  const target = await pageFile(root, page);

  let current: Buffer | null = null;
  try {
    current = await fs.readFile(target);
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  const matches = current !== null && sha256(current) === expectedHash;
  if (!matches && !keepMine) throw { kind: "conflict", deleted: !current };

  // A folder or volume that can't take the new text fails here, before
  // anything is copied to .trash/.
  const newText = await pendingWrite(target, text);
  const outside = current && !matches ? current : null;
  let copy: TrashCopy | undefined;
  try {
    if (outside) copy = await copyToTrash(root, rel, "outside version", stamp, outside);
  } catch (e) {
    await newText.discard();
    throw e;
  }
  let historyFailed: string | undefined;
  let overTheirs: (() => Promise<void>) | undefined;
  if (first !== undefined && current) {
    const was = current;
    const kept = matches ? history.beforeSave(root, rel, was, first) : history.keepForNow(root, rel, was, "mine").then((takeBack) => void (overTheirs = takeBack));
    await kept.catch((e) => {
      const error = fsError(e) as { kind: string; message?: string };
      historyFailed = error.message ?? error.kind;
    });
  }
  try {
    // Only over the version just checked (or copied): what another program
    // wrote since then is a conflict, never replaced.
    if (current) {
      const left = newText.putOver(current);
      if (left) {
        // A version that came out and couldn't go back: kept where it is found.
        await saveToTrash(root, rel, "outside version", stamp, left).catch(() => undefined);
        throw { kind: "conflict", deleted: false };
      }
    } else newText.putWhereNothingIs();
  } catch (e) {
    await newText.discard();
    // The page is as it was (a locked file, say): while it still holds its
    // outside version, that needs no copy.
    if (copy && outside) await takeBack(copy, target, outside);
    await overTheirs?.();
    throw e;
  }
  return { hash: sha256(text), ...(copy && { trashed: copy.rel }), ...(historyFailed !== undefined && { historyFailed }) };
}

/** What a trash event was; it names the event's folder (fsops::TrashKind). */
export type TrashKind = "outside version" | "unsaved edits" | "deleted";
const TRASH_KINDS: readonly TrashKind[] = ["outside version", "unsaved edits", "deleted"];

/** Like fsops::save_to_trash: `.trash/<stamp> <what>/<rel>`, written with a
 * temp file put in place without replacing anything (writeNewFile); on
 * failure the folders made for it are removed again. */
async function saveToTrash(root: string, rel: string, kind: TrashKind, stamp: string, bytes: Buffer | string) {
  await ensureWritable(root);
  return (await copyToTrash(root, rel, kind, stamp, bytes)).rel;
}

/** Like fsops::TrashCopy: a copy copyToTrash put in .trash/, with what was
 * made for it. */
interface TrashCopy {
  rel: string;
  abs: string;
  /** The copy as it was put there, when that could be seen. */
  placed: BigIntStats | null;
  /** The folders made for it, outermost first. */
  made: string[];
}

/** Like fsops::copy_to_trash: saveToTrash, keeping what takeBack needs. */
async function copyToTrash(
  root: string,
  rel: string,
  kind: TrashKind,
  stamp: string,
  bytes: Buffer | string,
): Promise<TrashCopy> {
  checkPagePath(rel);
  const made: string[] = [];
  let copy: Omit<TrashCopy, "placed">;
  try {
    const event = await newTrashEvent(root, kind, stamp, made);
    const abs = await trashDestination(root, event.abs, rel, made);
    await writeNewFile(abs, bytes);
    copy = { rel: `${event.rel}/${rel}`, abs, made };
  } catch (e) {
    await removeMade(made);
    throw e;
  }
  // Seen through its path, as on the Rust side; as big integers, because
  // a volume's file numbers can be too large for a double (exFAT's are).
  return { ...copy, placed: await fs.lstat(copy.abs, { bigint: true }).catch(() => null) };
}

/** Like fsops::TrashCopy::take_back: removes the copy of `page`'s `bytes`
 * and the folders made for it, but the copy only while `page` still holds
 * those bytes and it is still the file put there. */
async function takeBack(copy: TrashCopy, page: string, bytes: Buffer) {
  const now = await fs.readFile(page).catch(() => null);
  const there = await fs.lstat(copy.abs, { bigint: true }).catch(() => null);
  const stillOurs = copy.placed && there && there.dev === copy.placed.dev && there.ino === copy.placed.ino;
  if (now?.equals(bytes) && stillOurs) await fs.unlink(copy.abs).catch(() => undefined);
  await removeMade(copy.made);
}

/** Like fsops::DELETED_MARKER: what a `deleted` event holds, by relative path. */
const DELETED_MARKER = ".notebook-deleted.json";
const deletedMarker = (paths: readonly string[]) => `${JSON.stringify({ deleted: paths })}\n`;

/** Like pageops::read_deleted_marker. */
async function readDeletedMarker(event: string): Promise<string[] | null> {
  const file = path.join(event, DELETED_MARKER);
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile()) return null;
  try {
    const value: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    const deleted = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as { deleted?: unknown }).deleted : undefined;
    return Array.isArray(deleted) && deleted.every((p) => typeof p === "string") ? deleted : null;
  } catch {
    return null;
  }
}

/** Like fsops::move_to_trash: the entries go into one new `deleted` event,
 * each at its relative path; all are checked first, nothing is replaced,
 * and on failure the ones already moved are put back, or named when they
 * can't be. */
async function moveToTrash(root: string, plannedOn: string, rels: string[], stamp: string): Promise<string> {
  ensureAskedFor(root, plannedOn);
  await ensureWritable(root);
  if (rels.length === 0) throw invalid("nothing to move to the trash");
  const entries: [rel: string, abs: string][] = [];
  for (const rel of rels) {
    const abs = await resolveMovable(root, rel);
    await ensureInside(root, path.dirname(abs));
    // It must be there; a link counts as itself.
    ensureOwnPageIsAFile(root, rel, (await fs.lstat(abs)).isDirectory());
    entries.push([rel, abs]);
  }
  const made: string[] = [];
  const moved: [rel: string, original: string, dest: string][] = [];
  let event: { abs: string; rel: string } | null = null;
  try {
    event = await newTrashEvent(root, "deleted", stamp, made);
    // First, so whatever a stop half way leaves in the event is named.
    await writeNewFile(path.join(event.abs, DELETED_MARKER), deletedMarker(rels));
    for (const [rel, abs] of entries) {
      const dest = await trashDestination(root, event.abs, rel, made);
      await renameNew(abs, dest);
      moved.push([rel, abs, dest]);
    }
    const into = event.rel;
    await history.follow(root, rels.map((rel) => [rel, `${into}/${rel}`]));
    return into;
  } catch (e) {
    const left: string[] = [];
    for (const [rel, original, dest] of moved.reverse()) await renameNew(dest, original).catch(() => left.unshift(rel));
    if (event) {
      const marker = path.join(event.abs, DELETED_MARKER);
      await (left.length === 0 ? fs.unlink(marker) : atomicWrite(marker, deletedMarker(left))).catch(() => undefined);
    }
    await removeMade(made);
    if (left.length > 0) await history.follow(root, left.map((rel) => [rel, `${event!.rel}/${rel}`]));
    throw halfDone(e, left.map((rel) => [rel, `${event!.rel}/${rel}`]));
  }
}

const isExists = (e: unknown) => isSystemError(e) && e.code === "EEXIST";

/** Like fsops::new_trash_event: a new folder `.trash/<stamp> <what>`, or
 * `... (2)`, `(3)`... when taken; `.trash/` made when missing and checked
 * to be a folder inside the workspace. Folders made go into `made`. */
async function newTrashEvent(root: string, kind: TrashKind, stamp: string, made: string[]) {
  if (!TRASH_KINDS.includes(kind)) throw new Error(`unknown trash event ${kind}`);
  const trash = path.join(root, TRASH_DIR);
  try {
    await fs.mkdir(trash);
    made.push(trash);
  } catch (e) {
    if (!isExists(e)) throw e;
  }
  // Through a link: one that leads nowhere isn't a folder either, and one
  // that leads outside gets nothing.
  if (!(await fs.stat(trash).then((s) => s.isDirectory(), () => false))) throw trashError("is not a folder");
  await ensureTrashInside(root, trash);
  await ensureTrashIsNoLink(root);
  const base = `${stamp.replace(/[/:\0]/g, "-")} ${kind}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} (${n})`;
    const abs = `${trash}/${name}`;
    try {
      await fs.mkdir(abs);
    } catch (e) {
      if (isExists(e)) continue;
      throw e;
    }
    made.push(abs);
    return { abs, rel: `${TRASH_DIR}/${name}` };
  }
}

/** Like fsops::trash_destination: makes the folders of `rel` inside the
 * event folder, each after checking where it goes, and returns where `rel`
 * itself goes. */
async function trashDestination(root: string, event: string, rel: string, made: string[]): Promise<string> {
  const parts = rel.split("/");
  const name = parts.pop()!;
  let dir = event;
  for (const part of parts) {
    await ensureTrashInside(root, dir);
    dir = `${dir}/${part}`;
    try {
      await fs.mkdir(dir);
      made.push(dir);
    } catch (e) {
      // Made for an earlier entry of the same event.
      if (!isExists(e)) throw e;
    }
  }
  await ensureTrashInside(root, dir);
  return `${dir}/${name}`;
}

/** Like fsops::ensure_trash_inside: a `.trash/` (or a folder in it) that
 * leads outside the workspace is its own problem, not the page path's. */
async function ensureTrashInside(root: string, dir: string) {
  try {
    await ensureInside(root, dir);
  } catch (e) {
    const kind = e && typeof e === "object" && "kind" in e ? e.kind : undefined;
    if (kind === "ignored") throw trashError("leads into a folder the app stays out of (.notebookignore)");
    if (kind === "invalidPath") throw trashError("leads outside the workspace");
    throw e;
  }
}

/** Like fsops::ensure_trash_is_no_link: a link, wherever it leads, isn't the
 * notebook's own `.trash/`. */
async function ensureTrashIsNoLink(root: string) {
  if (await isLink(path.join(root, TRASH_DIR))) throw trashError("is a shortcut to another folder, so nothing is put there or taken from it");
}

/** Like fsops::is_link: whether the entry at `abs` is a link itself. */
const isLink = (abs: string) =>
  fs.lstat(abs).then(
    (stat) => stat.isSymbolicLink(),
    () => false,
  );

/** Like fsops::trash_error: what is wrong with `.trash/` itself. */
const trashError = (what: string) => io(`${TRASH_DIR}/ ${what}`);

/** Like the failure half of fsops::finish_trash_event: removes the folders
 * made, deepest first, and only empty ones. */
async function removeMade(made: string[]) {
  for (const dir of [...made].reverse()) await fs.rmdir(dir).catch(() => undefined);
}

/** Like fsops::write_new_file: a temp file next to `dest`, flushed, then put
 * there without replacing anything that is there. Rust renames it with a
 * flag that refuses to replace; Node has no such rename, so this links it
 * as `dest`, which fails when `dest` exists. Where the volume can do
 * neither (exFAT has no hard links and refuses that rename), both rename it
 * over an empty file that claims the name first (renameOverClaim). The temp
 * file goes whatever happens. The file is owner-only, or with `shared` (like
 * fsops::write_new_shared_file) gets what an ordinary new file gets: 0666
 * less the umask. */
export async function writeNewFile(dest: string, data: string | Buffer, shared = false) {
  const tmp = path.join(path.dirname(dest), `.notebook-${process.pid}-${++tempFiles}.tmp`);
  const handle = await fs.open(tmp, "wx", shared ? 0o666 : 0o600);
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fs.link(tmp, dest);
    } catch (e) {
      if (isExists(e)) throw e;
      await renameOverClaim(tmp, dest);
    }
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

/** Like fsops::rename_over_claim: an exclusive create claims `to` (it fails
 * when the name is taken), then `from` is renamed over that empty file.
 * Another program that makes a file of that name at the same moment,
 * creating it exclusively, either gets the name first or is refused; one
 * that writes the name without that check (a plain create, or its own temp
 * file renamed over it) can still lose its file to `from`. If the rename
 * fails, the claim is removed, but only while it is still the empty file
 * made here. */
async function renameOverClaim(from: string, to: string) {
  const claim = await fs.open(to, "wx");
  try {
    await fs.rename(from, to);
  } catch (e) {
    await removeClaim(claim, to);
    throw e;
  } finally {
    // Like Rust dropping the file: closing it can't undo the rename.
    await claim.close().catch(() => undefined);
  }
}

/** Like fsops::remove_claim: removes `file` while it is still the empty file
 * `claim` is open on; a file another program put in its place, or wrote
 * into it, stays. */
async function removeClaim(claim: FileHandle, file: string) {
  const [made, there] = await Promise.all([claim.stat().catch(() => null), fs.lstat(file).catch(() => null)]);
  if (made && there?.isFile() && there.size === 0 && there.dev === made.dev && there.ino === made.ino) {
    await fs.unlink(file).catch(() => undefined);
  }
}

/** Like fsops::rename_new: checked, then renamed. */
export async function renameNew(from: string, to: string) {
  const taken = await fs.lstat(to).then(
    () => true,
    (e: unknown) => {
      if (isNotFound(e)) return false;
      throw e;
    },
  );
  if (taken) throw io(`${to} is already there`);
  await fs.rename(from, to);
}

/** Like fsops::decode_attachment: only canonical, padded base64. */
function decodeAttachment(dataBase64: string): Buffer {
  const bytes = Buffer.from(dataBase64, "base64");
  // Node skips what it can't read; canonical base64 has exactly one spelling.
  if (bytes.toString("base64") !== dataBase64) throw io("bad attachment data");
  return bytes;
}

/** Like fsops::folders_and_pages: the folders in `dir` and the names of its
 * pages without `.md`, spelled as on disk (none when it can't be read);
 * links count as what they lead to. */
async function foldersAndPages(dir: string): Promise<{ folders: string[]; pages: string[] }> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const folders: string[] = [];
  const pages: string[] = [];
  for (const d of entries) {
    const target = d.isSymbolicLink() ? await fs.stat(path.join(dir, d.name)).catch(() => null) : null;
    if (d.isDirectory() || target?.isDirectory()) folders.push(d.name);
    else if (isMarkdownName(d.name) && (d.isFile() || target?.isFile())) pages.push(d.name.slice(0, -3));
  }
  return { folders, pages };
}

/** Like fsops::listed_name: the name `page` has in its folder's listing,
 * which can differ from its path in letter case or Unicode form; null when
 * the page isn't there, or is more than one entry (hard links). */
async function listedName(page: string): Promise<string | null> {
  const name = path.basename(page);
  const me = await fs.lstat(page, { bigint: true }).catch(() => null);
  if (!me) return null;
  const entries = await fs.readdir(path.dirname(page), { withFileTypes: true }).catch(() => null);
  if (!entries) return null;
  const same: string[] = [];
  for (const d of entries) {
    if (d.name === name) return d.name;
    if (!isMarkdownName(d.name)) continue;
    const there = await fs.lstat(path.join(path.dirname(page), d.name), { bigint: true }).catch(() => null);
    if (there && there.dev === me.dev && there.ino === me.ino) same.push(d.name);
  }
  return same.length === 1 ? same[0] : null;
}

/** Like fsops::files_folders: the names of the page's same-name folder and
 * of the `_assets` folder in that, as spelled on disk where they exist. */
async function filesFolders(dir: string, stem: string): Promise<{ folder: string; assets: string }> {
  const { folders, pages } = await foldersAndPages(dir);
  const folder = sameName(folders, pages, stem) ?? stem;
  const assets = assetsFolder((await foldersAndPages(path.join(dir, folder))).folders) ?? ASSETS_DIR;
  return { folder, assets };
}

/** Like the save_attachment command: decode, then fsops::save_attachment. */
async function saveAttachment(root: string, pageRel: string, fileName: string, dataBase64: string): Promise<string> {
  const bytes = decodeAttachment(dataBase64);
  await ensureWritable(root);
  const page = resolvePage(root, pageRel);
  const slash = pageRel.lastIndexOf("/");
  // The `_assets/` next to it holds its parent page's files.
  if (isReservedPageName(pageRel.slice(slash + 1, -3))) throw invalid("a page named _assets has no folder for files");
  const dir = path.dirname(page);
  // An ignored folder's own page is part of the notebook, its files aren't:
  // refused before anything in the folder is looked at.
  ensureVisible(root, `${pageRel.slice(0, -3)}/${ASSETS_DIR}`);
  if (await fs.lstat(dir).then(() => true, () => false)) await ensureInside(root, dir);
  const listed = (await listedName(page)) ?? path.basename(page);
  const { folder: folderName, assets: assetsName } = await filesFolders(dir, listed.slice(0, -3));
  const assets = path.join(dir, folderName, assetsName);
  const assetsRel = [pageRel.slice(0, Math.max(slash, 0)), folderName, assetsName].filter(Boolean).join("/");
  await createDirInside(root, assets);
  for (let n = 1; ; n++) {
    const candidate = assetFileName(fileName, n);
    // A name a line of .notebookignore has is taken.
    if (isIgnored(readIgnored(root), `${assetsRel}/${candidate}`)) continue;
    if (await writeNew(path.join(assets, candidate), bytes)) return `${assetsRel}/${candidate}`;
  }
}

interface TreeEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  children?: TreeEntry[];
  /** Like fsops::TreeEntry::holds_hidden: only in a .trash/ listing. */
  holdsHidden?: boolean;
  /** Like fsops::TreeEntry::shortcut: only on a link. */
  shortcut?: string | null;
  frontmatter?: string;
}

const byUtf8 = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Like fsops::HEAD_BYTES. */
const HEAD_BYTES = 4096;

/** Like fsops::Stamp: size, modification time, change time, file number. */
interface Stamp {
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  ino: bigint;
}

interface Head {
  stamp: Stamp;
  frontmatter: string | undefined;
}

const stampOf = ({ size, mtimeNs, ctimeNs, ino }: BigIntStats): Stamp => ({ size, mtimeNs, ctimeNs, ino });

const sameStamp = (a: Stamp, b: Stamp) =>
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.ino === b.ino;

/** Like fsops::SETTLED, in nanoseconds. */
const SETTLED_NS = 2_000_000_000n;

/** Like fsops::HeadCache: one for the test run, as the app has one. */
let heads = new Map<string, Head>();

/** Like fsops::list_tree: folders and .md files, hidden entries skipped,
 * symlinked folders not followed, names in UTF-8 byte order, each page with
 * its frontmatter. */
const listTree = (root: string) => walkWorkspace(root, null);

/** Like fsops::SeenPages: the pages the search looks in, and how many it can't. */
interface SeenPages {
  /** `modified` in nanoseconds, `born` in milliseconds. */
  pages: { path: string; file: string; modified: number; born: number }[];
  inCloud: number;
  unread: number;
  unreadFolders: number;
}

/** Like fsops::is_page_placeholder. */
const isPagePlaceholder = (name: string) => name.startsWith(".") && name.endsWith(".icloud") && isMarkdownName(name.slice(1, -".icloud".length));

/** Like fsops::is_hidden. */
const isHidden = (rel: string) => rel.split("/").some((part) => part.startsWith("."));

/** Like fsops::list_tree, or with `seen` fsops::pages_to_search: the pages to
 * search go there, and none is read. */
async function walkWorkspace(root: string, seen: SeenPages | null): Promise<TreeEntry[]> {
  if (!(await fs.stat(root).then((s) => s.isDirectory(), () => false))) throw { kind: "noWorkspace" };
  // Before any page is looked at (see fsops::settled).
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const found = new Map<string, Head>();
  const ignored = readIgnored(root);
  /** Like fsops::file_entry: files of every kind (links point at images
   * too); a link counts as the file it leads to; a broken one isn't listed. */
  async function fileEntry(abs: string, name: string, p: string, isLink: boolean): Promise<TreeEntry[]> {
    const meta = await fs.stat(abs, { bigint: true }).catch((e: unknown) => {
      if (seen && !isLink && !isNotFound(e) && isMarkdownName(name)) seen.unread++;
      return null;
    });
    if (!meta?.isFile()) return [];
    // A link that leads outside the workspace or into an ignored folder is listed, but never read through.
    const end = isLink ? await shortcutEnd(root, abs) : undefined;
    const unread = isLink && typeof end !== "string";
    const page = isMarkdownName(name) && !unread;
    if (seen && page && !(end != null && isHidden(end))) seen.pages.push({ path: p, file: abs, modified: Number(meta.mtimeNs), born: Number(meta.birthtimeMs) });
    const frontmatter = seen || !page ? undefined : await pageFrontmatter(abs, meta, nowNs, found);
    return [{ name, path: p, kind: "file", ...(frontmatter === undefined ? {} : { frontmatter }), ...(end === undefined ? {} : { shortcut: end }) }];
  }
  /** Like fsops::own_page: all that is listed of an ignored folder. */
  async function ownPage(dir: string, name: string, rel: string): Promise<TreeEntry[]> {
    const wanted = path.join(dir, `${name}.md`);
    const there = await fs.lstat(wanted).catch(() => null);
    if (!there) return [];
    // Spelled as on disk, as every other entry.
    const page = there.isFile() ? path.basename(await fs.realpath(wanted)) : `${name}.md`;
    // Before the page is looked at: a search would have it by then.
    if (isIgnored(ignored, `${rel}/${page}`)) return [];
    return fileEntry(path.join(dir, page), page, `${rel}/${page}`, there.isSymbolicLink());
  }
  async function walk(dir: string, rel: string): Promise<TreeEntry[]> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (seen && !isNotFound(e)) seen.unreadFolders++;
      return []; // a folder that can't be read is listed empty
    }
    const out: TreeEntry[] = [];
    for (const d of entries) {
      if (d.name.startsWith(".")) {
        if (seen && isPagePlaceholder(d.name)) seen.inCloud++;
        continue;
      }
      const p = rel ? `${rel}/${d.name}` : d.name;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (seen && isReservedPageName(d.name)) continue;
        const children = isIgnored(ignored, p) ? await ownPage(abs, d.name, p) : await walk(abs, p);
        out.push({ name: d.name, path: p, kind: "dir", children });
      } else if ((d.isFile() || d.isSymbolicLink()) && !isIgnored(ignored, p)) {
        out.push(...(await fileEntry(abs, d.name, p, d.isSymbolicLink())));
      }
    }
    return out.sort((a, b) => byUtf8(a.name, b.name));
  }
  const tree = await walk(root, "");
  if (!seen) heads = found;
  return tree;
}

/** Like fsops::shortcut_end: where in the workspace a link ends, null when the
 * app doesn't read through it, undefined when that can't be told. */
async function shortcutEnd(root: string, abs: string): Promise<string | null | undefined> {
  try {
    await ensureInside(root, abs);
    return below(await fs.realpath(root), await fs.realpath(abs)) ?? undefined;
  } catch (e) {
    const kind = (e as { kind?: string }).kind;
    return kind === "ignored" || kind === "invalidPath" ? null : undefined;
  }
}

// The search in the pages' text, like src-tauri/src/search.rs, but reading
// every page on every search: what Rust keeps between searches is tested there.

/** Like search::OpenPage. */
interface OpenPage {
  path: string;
  text: string;
}

/** Like search::Hit. */
interface SearchHit {
  path: string;
  line: string;
  cutStart?: true;
  cutEnd?: true;
  settings?: true;
  heading?: string;
  found?: string;
  changed?: number;
  created?: number;
}

/** Like search_text::SHOWN_BEFORE and SHOWN_AFTER. */
const SHOWN_BEFORE = 100;
const SHOWN_AFTER = 300;

/** Like search_text::cut. */
function cutLine(whole: string, at: number): Pick<SearchHit, "line" | "cutStart" | "cutEnd"> {
  const before = Array.from(whole.slice(0, at));
  const after = Array.from(whole.slice(at));
  let start = "";
  let end = "";
  let shown = whole;
  if (before.length > SHOWN_BEFORE) {
    const near = before.slice(-SHOWN_BEFORE).join("");
    const space = near.search(/\s/);
    const kept = space < 0 ? near : near.slice(space);
    start = whole.slice(0, at - kept.length);
    shown = kept + whole.slice(at);
  }
  if (after.length > SHOWN_AFTER) {
    const near = after.slice(0, SHOWN_AFTER).join("");
    const space = /\s\S*$/.exec(near)?.index;
    const kept = space === undefined ? near : near.slice(0, space);
    end = whole.slice(at + kept.length);
    shown = shown.slice(0, shown.length - end.length);
  }
  return {
    line: shown.trim(),
    ...(start.trim() ? { cutStart: true as const } : {}),
    ...(end.trim() ? { cutEnd: true as const } : {}),
  };
}

/** A page as the search sees it: search::Kept. */
interface SearchedPage {
  path: string;
  name: string;
  text: string;
  changed: number;
  created: number;
  holds: Partial<Record<Thing, number>>;
}

/** Like search::Conditions::allow. */
function allowed(query: TextQuery, page: SearchedPage): boolean {
  const when = (spans: readonly Span[] | undefined, at: number) =>
    !spans?.length || spans.some(({ from, to }) => (from == null || at >= from) && (to == null || at < to));
  return (
    (query.has ?? []).every((thing) => page.holds[thing] !== undefined) &&
    when(query.changed, page.changed) &&
    when(query.created, page.created) &&
    (query.inside ?? []).every((places) => places.some((place) => (place.endsWith("/") ? page.path.startsWith(place) : page.path === place))) &&
    (query.among == null || query.among.includes(page.path))
  );
}

/** Like search::Answer. */
function answerTo(query: TextQuery, words: readonly SearchWord[], pages: readonly SearchedPage[]) {
  const made = words.length === 0 && !!query.created?.length;
  const when = (page: SearchedPage) => (made ? page.created : page.changed);
  const matches = pages
    .filter((page) => allowed(query, page))
    .flatMap((page) => {
      const best = words.length === 0 ? null : bestLine(searchableText(page.name, page.text), words);
      return best || words.length === 0 ? [{ page, best }] : [];
    })
    .sort((a, b) => (b.best?.rank ?? 0) - (a.best?.rank ?? 0) || when(b.page) - when(a.page) || byUtf8(a.page.path, b.page.path));
  const hits = (limit: number, of = matches) =>
    of.slice(0, limit).map(({ page, best }): SearchHit => {
      const dates = { ...(query.changed?.length ? { changed: page.changed } : {}), ...(query.created?.length ? { created: page.created } : {}) };
      const line = best?.line ?? (query.has?.[0] === undefined ? undefined : page.holds[query.has[0]]);
      if (line === undefined) return { path: page.path, line: "", ...dates };
      const searched = searchableText(page.name, page.text);
      const whole = searched.text.split("\n")[line];
      const starts = wordRanges(whole, words).map(([from]) => from);
      const heading = headingOver(page.text, line);
      return {
        path: page.path,
        ...cutLine(whole, Math.min(...(starts.length > 0 ? starts : [0]))),
        ...(line < searched.settings ? { settings: true as const } : {}),
        ...(heading === null ? {} : { heading }),
        ...(words.some((word) => word.loose) ? { found: foundOn(fold(whole), words) } : {}),
        ...dates,
      };
    });
  return { matches, hits };
}

/** Like search::loosened. */
function looserWords(query: TextQuery, pages: readonly SearchedPage[], near: boolean): { words: SearchWord[]; loose: Loose } | null {
  const texts = pages.filter((page) => allowed(query, page)).map((page) => fold(searchableText(page.name, page.text).text));
  const any = (word: SearchWord | null): word is SearchWord => word !== null && texts.some((text) => findWord(text, word) >= 0);
  const words: SearchWord[] = [];
  for (const word of queryWords(query.text ?? "")) {
    const middle = loosened(word, "middle");
    const slip = near ? loosened(word, "slip") : null;
    const found = [word, middle, slip].find(any);
    if (!found) return null;
    words.push(found);
  }
  const loose = words.some((word) => word.loose === "slip") ? "slip" : words.some((word) => word.loose) ? "middle" : null;
  return loose && { words, loose };
}

/** Like search::first_answered. */
function firstAnswered(queries: readonly TextQuery[], asked: (query: TextQuery) => boolean, pages: readonly SearchedPage[]) {
  for (const [used, query] of queries.entries()) {
    if (!asked(query)) continue;
    const words = queryWords(query.text ?? "").map((word) => (query.forms && loosened(word, "form")) || word);
    const answer = answerTo(query, words, pages);
    if (answer.matches.length > 0) return { used, answer, loose: null };
  }
  return null;
}

/** Like search::answered_loosely. */
function answeredLoosely(query: TextQuery, pages: readonly SearchedPage[], near: boolean) {
  const looser = looserWords(query, pages, near);
  const answer = looser && answerTo(query, looser.words, pages);
  return answer && answer.matches.length > 0 ? { answer, loose: looser.loose } : null;
}

/** Like search::answered_instead, over the pages that `also` doesn't have. */
function answeredInstead(instead: readonly TextQuery[], pages: readonly SearchedPage[], near: boolean): { used: number; answer: ReturnType<typeof answerTo>; loose: Loose | null } | null {
  const worded = (query: TextQuery) => queryWords(query.text ?? "").length > 0;
  const exact = firstAnswered(instead, worded, pages);
  if (exact) return exact;
  for (const [used, query] of instead.entries()) {
    const found = worded(query) && !query.forms ? answeredLoosely(query, pages, near) : null;
    if (found) return { used, ...found };
  }
  return firstAnswered(instead, (query) => !worded(query), pages);
}

/** The pages as the search reads them, and what it can't: SearchCache::refresh. */
async function searchedPages(root: string, open: OpenPage | null | undefined) {
  const seen: SeenPages = { pages: [], inCloud: 0, unread: 0, unreadFolders: 0 };
  await walkWorkspace(root, seen);
  const pages: SearchedPage[] = [];
  let searched = 0;
  for (const page of seen.pages) {
    const bytes = await fs.readFile(page.file).catch((e: unknown) => (isNotFound(e) ? undefined : null));
    if (bytes === undefined) continue;
    const edited = open?.path === page.path;
    const text = edited ? open.text : bytes === null ? undefined : utf8(bytes);
    if (bytes === null || utf8(bytes) === undefined) seen.unread++;
    else searched++;
    if (text === undefined) continue;
    const name = page.path.slice(page.path.lastIndexOf("/") + 1, -3);
    const changed = edited ? Date.now() : Math.floor(page.modified / 1e6);
    pages.push({ path: page.path, name, text, changed, created: Math.min(Math.floor(page.born), Math.floor(page.modified / 1e6)), holds: holds(text) });
  }
  return { pages, counts: { searched, unread: seen.unread, unreadFolders: seen.unreadFolders, inCloud: seen.inCloud } };
}

/** Like search::search_text. */
async function searchText(root: string, ask: TextAsk & { open?: OpenPage | null }) {
  const { pages, counts } = await searchedPages(root, ask.open);
  const queries = ask.queries.map((query): TextQuery => (typeof query === "string" ? { text: query } : query));
  const near = ask.near ?? false;
  const first = firstAnswered(queries, () => true, pages) ?? (queries.length > 0 ? answeredLoosely(queries[0], pages, near) : null);
  const { used, answer, loose } = { used: 0, answer: null, loose: null, ...first };
  const without = (other: ReturnType<typeof answerTo> | null) => pages.filter((page) => !other?.matches.some((match) => match.page === page));
  const also = ask.also ? answerTo(ask.also, queryWords(ask.also.text ?? ""), without(answer)) : null;
  const instead = answer ? null : answeredInstead(ask.instead ?? [], pages, near);
  const left = instead?.answer.matches.filter(({ page }) => !also?.matches.some((match) => match.page === page)) ?? [];
  return {
    used,
    total: answer?.matches.length ?? 0,
    hits: answer?.hits(ask.limit) ?? [],
    ...(loose ? { loose } : {}),
    ...(also ? { also: { total: also.matches.length, hits: also.hits(ask.limit) } } : {}),
    ...(instead && left.length > 0
      ? { instead: { used: instead.used, total: left.length, hits: instead.answer.hits(ask.limit, left), ...(instead.loose ? { loose: instead.loose } : {}) } }
      : {}),
    ...(ask.named && queries.length > 0
      ? { named: ask.named.filter((path) => pages.some((page) => page.path === path && allowed(queries[0], page))) }
      : {}),
    ...counts,
  };
}

/** Like search::open_tasks. */
async function openTasksOf(root: string, first: string | null, open?: OpenPage | null): Promise<AllTasks> {
  const { pages, counts } = await searchedPages(root, open);
  const found = pages
    .map((page) => ({ ...page, tasks: openTasks(page.text) }))
    .filter(({ tasks }) => tasks.length > 0)
    .sort((a, b) => Number(b.path === first) - Number(a.path === first) || b.changed - a.changed || byUtf8(a.path, b.path))
    .map(({ path, text, tasks }) => ({ path, hash: sha256(text), tasks }));
  return { pages: found, unread: counts.unread };
}

/** Like search::pages_linking. */
async function pagesLinking(root: string, names: readonly string[], open?: OpenPage | null): Promise<string[]> {
  const { pages } = await searchedPages(root, open);
  return pages
    .filter(({ text }) => names.some((name) => fold(name) !== "" && mayLinkTo(text, name)))
    .map(({ path }) => path)
    .sort(byUtf8);
}

/** Like search::pages_naming. (The version is made of the pages' text: there is no
 * memory here to spare.) */
async function pagesNaming(root: string, name: string, since?: string | null): Promise<NamingPages> {
  const { pages, counts } = await searchedPages(root, null);
  const { unread, unreadFolders, inCloud } = counts;
  const version = sha256(JSON.stringify([root, pages.map(({ path, text }) => [path, text]), unread]));
  const found = pages.filter(({ text }) => mayLinkTo(text, name)).sort((a, b) => byUtf8(a.path, b.path));
  return { version, unread, unreadFolders, inCloud, ...(since === version ? {} : { pages: found.map(({ path, text }) => ({ path, text })) }) };
}

/** Like fsops::page_frontmatter, without its iCloud check: Node can't see
 * the flag macOS gives a page iCloud Drive hasn't downloaded. */
async function pageFrontmatter(
  page: string,
  meta: BigIntStats,
  nowNs: bigint,
  found: Map<string, Head>,
): Promise<string | undefined> {
  const stamp = stampOf(meta);
  const cached = heads.get(page);
  if (cached && sameStamp(cached.stamp, stamp)) {
    found.set(page, cached);
    return cached.frontmatter;
  }
  const head = await readHead(page);
  if (!head) return undefined;
  const frontmatter = frontmatterBlock(head.bytes, head.whole);
  // Like fsops::settled: kept once modified SETTLED or more before the listing.
  if (nowNs - stamp.mtimeNs >= SETTLED_NS) found.set(page, { stamp, frontmatter });
  return frontmatter;
}

/** Like fsops::read_head: the first HEAD_BYTES of a file, and whether that
 * is all of it; null when it can't be read. */
async function readHead(file: string): Promise<{ bytes: Buffer; whole: boolean } | null> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, "r");
    const buffer = Buffer.alloc(HEAD_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return { bytes: buffer.subarray(0, Math.min(length, HEAD_BYTES)), whole: length <= HEAD_BYTES };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Like fsops::frontmatter_block: the frontmatter at the start of `bytes`
 * (after a BOM), from the opening fence to the end of the closing fence
 * line, as markdownFile.ts splits it; undefined when there is none, when it
 * isn't UTF-8, or when it doesn't end within `bytes`. */
function frontmatterBlock(head: Buffer, whole: boolean): string | undefined {
  const bytes = head.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? head.subarray(3) : head;
  const isFence = (line: Buffer) =>
    line.subarray(0, 3).toString("latin1") === "---" && line.subarray(3).every((b) => b === 0x20 || b === 0x09);
  let start = 0;
  for (let lf = bytes.indexOf(0x0a); lf !== -1; lf = bytes.indexOf(0x0a, start)) {
    const line = bytes.subarray(start, lf);
    const fence = isFence(line.at(-1) === 0x0d ? line.subarray(0, -1) : line);
    if (start === 0 && !fence) return undefined;
    if (start > 0 && fence) return utf8(bytes.subarray(0, lf + 1));
    start = lf + 1;
  }
  // The last line has no line break.
  return start > 0 && whole && isFence(bytes.subarray(start)) ? utf8(bytes) : undefined;
}

/** Like Rust's str::from_utf8: the text, or undefined for bytes that aren't UTF-8. */
function utf8(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

// Page operations, like src-tauri/src/pageops.rs: a new page, moves of
// pages and folders with the writes of the pages whose links they change
// (one checked operation), the same from .trash/ back into the workspace,
// what .trash/ holds, and .notebook-root.md.

/** The order of the top-level pages (FORMAT v0.4), like
 * pageops::ROOT_ORDER_FILE. It starts with a dot, so no page path can name
 * it: a write names it exactly. */
const ROOT_ORDER_FILE = ".notebook-root.md";

/** A file or folder that moves (pageops::PageMove, api.ts PageMove). */
interface PageMove {
  from: string;
  to: string;
  join?: boolean;
}

/** A page's new text (pageops::PageWrite): `path` where the page is before
 * the moves, `expectedHash` of the version read, or "" for a file that
 * must not be there yet. */
interface PageWrite {
  path: string;
  text: string;
  expectedHash: string;
}

/** A page an operation wrote, at its path after the moves (pageops::WrittenPage). */
interface WrittenPage {
  path: string;
  hash: string;
}

const notFound = (rel: string) => ({ kind: "notFound", path: rel });
const alreadyExists = (rel: string) => ({ kind: "alreadyExists", path: rel });
const fileInTheWay = (rel: string) => io(`${JSON.stringify(rel)} can't be made: a file is in the way`);

/** Like pageops::is_missing: nothing is at a path, or a file stands where a
 * folder on the way should be. */
const isMissing = (e: unknown) => isSystemError(e) && (e.code === "ENOENT" || e.code === "ENOTDIR");

/** Like pageops::key: a path segment as names are compared, NFC, then lowercase. */
const segmentKey = (segment: string) => segment.normalize("NFC").toLowerCase();

/** Like pageops::name_key: a name as FORMAT "File names" compares it, one
 * trailing `.md` left out first (lowercasing `ΟΔΟΣ.md` whole would give a
 * medial σ), then segmentKey: `Notes.md`, `notes` and `NOTES.MD` are one name.
 * The `.md` goes by the rule page paths use (isMarkdownName), whatever comes
 * before it, a line break too. */
function nameKey(name: string): string {
  return segmentKey(isMarkdownName(name) ? name.slice(0, -3) : name);
}

/** Like pageops::entry_name_key: a page's name without `.md`, a folder's whole. */
const entryNameKey = (name: string, isDir: boolean) => (isDir ? segmentKey(name) : nameKey(name));

/** Like pageops::path_key: each segment keyed (segmentKey); `.md` stays, so a page
 * and its same-name folder are two paths. */
const pathKey = (rel: string) => rel.split("/").map(segmentKey);

/** Like pageops::spelled_key: each segment in NFC, letter case kept. A
 * write's path is matched to the moves this way: both come from one
 * listing, spelled as on disk, and on a case-sensitive disk `notes.md` is
 * another page than `Notes.md`. */
const spelledKey = (rel: string) => rel.split("/").map((segment) => segment.normalize("NFC"));

/** Like pageops::is_within: path key `inner` is `outer` or inside it. */
const isWithin = (inner: readonly string[], outer: readonly string[]) =>
  inner.length >= outer.length && outer.every((segment, i) => inner[i] === segment);

const sameKey = (a: readonly string[], b: readonly string[]) => a.length === b.length && isWithin(a, b);

const lastSegment = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);

/** Like pageops::same_entry: the same volume and file number. */
const sameEntry = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

/** What is at `abs` itself (a link counts as itself), or null when it is missing. */
async function entryAt(abs: string): Promise<BigIntStats | null> {
  try {
    return await fs.lstat(abs, { bigint: true });
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/** Like pageops::deepest_existing: the deepest of `abs` and the folders
 * above it that exists (a link counts even when it leads nowhere). */
async function deepestExisting(abs: string): Promise<string> {
  let existing = abs;
  while (!(await fs.lstat(existing).then(() => true, () => false))) {
    if (path.dirname(existing) === existing) break;
    existing = path.dirname(existing);
  }
  return existing;
}

/** Like pageops::check_new_folder: the first of the folders missing on the
 * way to `dir` is never made when the folder above it holds another folder
 * with its whole name (NFC, letter case ignored), as a case-sensitive
 * disk lets `projects/` sit next to `Projects/`. A page of that name doesn't count. The error names
 * the folder that would have been made. */
async function checkNewFolder(root: string, dir: string) {
  const existing = await deepestExisting(dir);
  if (existing === dir) return;
  const first = path.relative(existing, dir).split(path.sep)[0];
  // A file in the way fails when the folders are made.
  if (!(await isDirectory(existing))) return;
  await ensureInside(root, existing);
  const wanted = segmentKey(first);
  if ((await listing(root, existing)).some((entry) => entry.isDir && segmentKey(entry.name) === wanted)) {
    throw alreadyExists(path.relative(root, path.join(existing, first)).split(path.sep).join("/"));
  }
}

/** Like pageops::make_dirs: createDirInside, never next to a folder of the
 * first missing one's name (checkNewFolder, checked again here: an earlier
 * move of the operation may have made or renamed one), resolving to the
 * folders it made, outermost first; if that fails, they are removed again. */
async function makeDirs(root: string, dir: string): Promise<string[]> {
  await checkNewFolder(root, dir);
  const missing: string[] = [];
  for (let folder = dir; !(await fs.lstat(folder).then(() => true, () => false)); folder = path.dirname(folder)) {
    missing.unshift(folder);
    if (path.dirname(folder) === folder) break;
  }
  try {
    await createDirInside(root, dir);
  } catch (e) {
    await removeMade(missing);
    throw e;
  }
  return missing;
}

/** Like pageops::Listed: an entry of a folder's listing as the name rules see it. */
interface Listed {
  name: string;
  /** A folder, or a link that leads to one. */
  isDir: boolean;
  /** The entry itself (a link not followed), when it could be seen. */
  meta: BigIntStats | null;
}

/** Like pageops::listing: the entries of `dir` that can take a name (dot
 * entries aren't part of the notebook). */
async function listing(root: string, dir: string): Promise<Listed[]> {
  // An ignored folder isn't read: only its own page's name counts there.
  if (isIgnored(readIgnored(root), below(root, dir) ?? "")) {
    const name = `${path.basename(dir)}.md`;
    const meta = await entryAt(path.join(dir, name));
    return meta ? [{ name, isDir: meta.isDirectory(), meta }] : [];
  }
  const out: Listed[] = [];
  for (const name of await fs.readdir(dir)) {
    if (name.startsWith(".")) continue;
    const abs = path.join(dir, name);
    out.push({
      name,
      isDir: await isDirectory(abs),
      meta: await fs.lstat(abs, { bigint: true }).catch(() => null),
    });
  }
  return out;
}

/** Like pageops::create_page: a new page with `text`, never over anything.
 * A page in its folder with the page's name key takes the name; a file that
 * isn't a page doesn't, nor does a folder (it becomes the page's folder). Missing folders on the way are
 * made, only inside the workspace, and never next to a folder that has the
 * first one's name. `writes` (pages there in the workspace whose links get
 * their folder, BB-11) are checked as move_pages checks them and written
 * first; if the page can't be made, they are put back. Resolves to the
 * text's hash. */
async function createPage(root: string, plannedOn: string, rel: string, text: string, writes: readonly PageWrite[] = []): Promise<string> {
  ensureAskedFor(root, plannedOn);
  await ensureWritable(root);
  const page = resolvePage(root, rel);
  const dir = path.dirname(page);
  // Before anything in it is read: a folder link that leads outside is
  // never listed, and nothing is made through it.
  const existing = await deepestExisting(dir);
  await ensureInside(root, existing);
  if (!(await isDirectory(existing))) throw fileInTheWay(rel);
  if (existing === dir) {
    const wanted = nameKey(lastSegment(rel));
    if ((await listing(root, dir)).some((entry) => isMarkdownName(entry.name) && !entry.isDir && nameKey(entry.name) === wanted)) throw alreadyExists(rel);
  }
  for (const w of writes) {
    if (w.expectedHash === "" || w.path === ROOT_ORDER_FILE || w.path.startsWith(TRASH_PREFIX)) {
      throw invalid(`${w.path} isn't a page in the workspace that a new page's links can change`);
    }
  }
  const [, checked] = await planPageOperation(root, [], writes, "workspace");
  const done = new Done();
  let made: string[] = [];
  try {
    await applyPageOperation(root, [], checked, done);
    made = await makeDirs(root, dir);
    await writeNewFile(page, text, true);
  } catch (e) {
    await removeMade(made);
    const stands = await done.undo(root);
    // The step that never replaces found the name taken meanwhile.
    const taken = await fs.lstat(page).then(() => true, () => false);
    throw halfDone(taken ? alreadyExists(rel) : e, stands.moved, stands.written);
  }
  return sha256(text);
}

/** Like pageops::duplicate_page: a copy of the page `from`, with its folder, as
 * `to` next to it. `pages`: every page the copy gets, by the original's path, with
 * the copy's text. The folder is made under a temp name, then named, then the
 * page is made; whatever fails leaves nothing. (This copy keeps no journal.) */
async function duplicatePage(root: string, plannedOn: string, from: string, to: string, pages: readonly PageWrite[], writes: readonly PageWrite[]): Promise<string> {
  ensureAskedFor(root, plannedOn);
  await ensureWritable(root);
  const page = resolvePage(root, from);
  const copy = resolvePage(root, to);
  const dir = path.dirname(page);
  if (path.dirname(copy) !== dir) throw invalid(`${to} isn't next to ${from}`);
  if (!(await exists(dir))) throw { kind: "notFound", path: from };
  await ensureInside(root, dir);
  const meta = await fs.lstat(page).catch((e: unknown) => {
    if (isMissing(e)) throw { kind: "notFound", path: from };
    throw e;
  });
  const rel = (abs: string) => path.relative(root, abs).split(path.sep).join("/");
  const cantCopy = (what: string, why: string) => io(`“${what}” ${why}, so it can't be copied. Nothing was changed.`);
  const shortcut = (what: string) => cantCopy(what, "is a shortcut to another file");
  if (meta.isSymbolicLink()) throw shortcut(from);
  if (!meta.isFile()) throw invalid(`${from} isn't a page`);
  const wanted = nameKey(lastSegment(to));
  if ((await listing(root, dir)).some((entry) => entryNameKey(entry.name, entry.isDir) === wanted)) throw alreadyExists(to);
  const { folders, pages: names } = await foldersAndPages(dir);
  const folderName = sameName(folders, names, lastSegment(from).slice(0, -3));
  const folder = folderName === null ? null : path.join(dir, folderName);
  if (folder !== null) await resolveMovable(root, rel(folder));
  for (const w of writes) {
    if (w.expectedHash === "" || w.path === ROOT_ORDER_FILE || w.path.startsWith(TRASH_PREFIX)) {
      throw invalid(`${w.path} isn't a page in the workspace that a copy's links can change`);
    }
  }
  const [, checked] = await planPageOperation(root, [], writes, "workspace");
  const texts = new Map(pages.map((p) => [path.join(root, p.path), p]));
  const textFor = async (original: string): Promise<string> => {
    const given = texts.get(original);
    if (!given || (await pageContent(original)).hash !== given.expectedHash) throw { kind: "conflict", deleted: false };
    return given.text;
  };
  const text = await textFor(page);
  /** Copies what `at` holds into `target`; whether it held anything. */
  const copyFolder = async (at: string, target: string): Promise<boolean> => {
    let any = false;
    for (const entry of await fs.readdir(at, { withFileTypes: true })) {
      const original = path.join(at, entry.name);
      if (entry.name.startsWith(".")) {
        if (entry.name.endsWith(".icloud")) throw { kind: "notDownloaded" };
        continue;
      }
      any = true;
      const place = path.join(target, entry.name);
      if (entry.isSymbolicLink()) throw shortcut(rel(original));
      if (entry.isDirectory()) {
        await fs.mkdir(place);
        await copyFolder(original, place);
      } else if (isMarkdownName(entry.name)) await writeNewFile(place, await textFor(original), true);
      else await fs.copyFile(original, place);
    }
    return any;
  };

  const temp = path.join(dir, `.notebook-${process.pid}-${++tempFiles}.tmp`);
  const itsFolder = copy.slice(0, -3);
  const done = new Done();
  try {
    let any = false;
    if (folder !== null) {
      await fs.mkdir(temp, { mode: (await fs.stat(folder)).mode & 0o7777 });
      any = await copyFolder(folder, temp);
    }
    await applyPageOperation(root, [], checked, done);
    if (any) await renameNew(temp, itsFolder);
    try {
      await writeNewFile(copy, text, true);
    } catch (e) {
      if (any) await renameNew(itsFolder, temp);
      throw e;
    }
  } catch (e) {
    const stands = await done.undo(root);
    throw halfDone(e, stands.moved, stands.written);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
  await history.copy(root, [[from, to], ...(folder === null ? [] : [[rel(folder), rel(itsFolder)] as [string, string]])]);
  return sha256(text);
}

/** A move, checked (pageops::Move). */
interface CheckedMove {
  fromRel: string;
  toRel: string;
  from: string;
  to: string;
  fromKey: string[];
  toKey: string[];
  /** `from` as spelled (spelledKey), for the writes. */
  fromSpelled: string[];
  /** `to` is the `from` entry itself: a rename in letter case or Unicode
   * form only, on a disk that ignores those. */
  sameEntry: boolean;
  /** PageMove's `join`. */
  join: boolean;
}

/** A write, checked (pageops::Write). */
interface CheckedWrite {
  afterRel: string;
  after: string;
  text: string;
  expectedHash: string;
}

/** Like pageops::move_pages. */
const movePages = async (root: string, plannedOn: string, moves: readonly PageMove[], writes: readonly PageWrite[]) => {
  ensureAskedFor(root, plannedOn);
  return runPageOperation(root, moves, writes, "workspace");
};

/** Like pageops::restore_pages: move_pages for entries in .trash/ going
 * back into the workspace; afterwards the folders in .trash/ it left empty
 * are removed, up to the event's folder. */
const restorePages = async (root: string, plannedOn: string, moves: readonly PageMove[], writes: readonly PageWrite[]) => {
  ensureAskedFor(root, plannedOn);
  return runPageOperation(root, moves, writes, "trash");
};

/** Like pageops::run: every check (planPageOperation), then the moves and
 * the writes; a step that fails puts back what was done, and what can't be put
 * back is named (halfDone). */
async function runPageOperation(
  root: string,
  moves: readonly PageMove[],
  writes: readonly PageWrite[],
  sources: "workspace" | "trash",
): Promise<WrittenPage[]> {
  await ensureWritable(root);
  const [planned, plannedWrites] = await planPageOperation(root, moves, writes, sources);
  const done = new Done();
  let written: WrittenPage[];
  try {
    written = await applyPageOperation(root, planned, plannedWrites, done);
  } catch (e) {
    const stands = await done.undo(root);
    throw halfDone(asNamedNow(e, planned), stands.moved, stands.written);
  }
  // After a restore, or after entries followed their page.
  await tidyTrash(root, planned);
  await removeEmptiedFolders(root, planned);
  await history.follow(root, planned.map((mv) => [mv.fromRel, mv.toRel]));
  return written;
}

/** Like pageops::plan: every check, before anything changes. */
async function planPageOperation(
  root: string,
  moves: readonly PageMove[],
  writes: readonly PageWrite[],
  sources: "workspace" | "trash",
): Promise<[CheckedMove[], CheckedWrite[]]> {
  const planned: CheckedMove[] = [];
  for (const m of moves) {
    const inOneFolder = sameKey(spelledKey(m.from).slice(0, -1), spelledKey(m.to).slice(0, -1));
    if (m.join && (m.from.startsWith(TRASH_PREFIX) || !inOneFolder)) {
      throw invalid(`${m.from} can only join a page next to it in the workspace`);
    }
    let from: string;
    let to: string;
    if (sources === "workspace" && m.from.startsWith(TRASH_PREFIX)) {
      // An entry following the page it was under: inside its own deleted
      // folder, never anywhere else.
      const event = deletedEvent(m.from);
      if (event === null || event !== deletedEvent(m.to)) throw invalid(`${m.from} can only move inside its own deleted folder in ${TRASH_DIR}/`);
      [from, to] = [await trashEntryPath(root, m.from), await trashEntryPath(root, m.to)];
    } else {
      [from, to] = [sources === "workspace" ? await resolveMovable(root, m.from) : await trashEntryPath(root, m.from), await resolveMovable(root, m.to)];
    }
    planned.push({
      fromRel: m.from,
      toRel: m.to,
      from,
      to,
      fromKey: pathKey(m.from),
      toKey: pathKey(m.to),
      fromSpelled: spelledKey(m.from),
      sameEntry: false,
      join: m.join ?? false,
    });
  }
  checkRelations(planned);

  const checked: [before: string, write: PageWrite, afterRel: string, after: string][] = [];
  for (const w of writes) {
    const before = await writePath(root, w.path, sources, planned);
    const afterRel = mapPath(w.path, planned);
    checked.push([before, w, afterRel, await writePath(root, afterRel, "workspace", [])]);
  }

  const found: BigIntStats[] = [];
  for (const mv of planned) {
    const meta = await entryInside(root, mv.from);
    if (!meta) throw notFound(mv.fromRel);
    for (const rel of [mv.fromRel, mv.toRel].filter((rel) => !rel.startsWith(TRASH_PREFIX))) ensureOwnPageIsAFile(root, rel, meta.isDirectory());
    found.push(meta);
  }
  for (const [i, mv] of planned.entries()) {
    await checkTarget(root, mv, found[i], found, sources === "trash");
    await checkLinks(mv, found[i]);
  }

  const plannedWrites: CheckedWrite[] = [];
  for (const [before, w, afterRel, after] of checked) {
    await checkVersion(root, before, w.expectedHash);
    plannedWrites.push({ afterRel, after, text: w.text, expectedHash: w.expectedHash });
  }
  return [planned, plannedWrites];
}

/** How a path in `.trash/` starts. */
const TRASH_PREFIX = `${TRASH_DIR}/`;

/** Like pageops::deleted_event. */
function deletedEvent(rel: string): string | null {
  if (!rel.startsWith(TRASH_PREFIX)) return null;
  const rest = rel.slice(TRASH_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash === -1 || slash === rest.length - 1) return null;
  const event = rest.slice(0, slash);
  return EVENT_NAME.exec(event)?.[1] === "deleted" ? event : null;
}

/** Like pageops::read_pages: each page, in `.trash/` too, or why it can't be read. */
async function readPages(root: string, rels: readonly string[]): Promise<PageRead[]> {
  const out: PageRead[] = [];
  for (const rel of rels) {
    const read = await toResult(() => (rel.startsWith(TRASH_PREFIX) ? readTrashPage(root, rel) : readPage(root, rel)));
    out.push(read.ok ? read.value : { error: read.error as FsError });
  }
  return out;
}

/** Like pageops::read_trash_page. */
async function readTrashPage(root: string, rel: string): Promise<{ text: string; hash: string }> {
  return pageContent(await trashPagePath(root, rel));
}

/** Like pageops::trash_entry_path: `.trash/<rest>`, `<rest>` a path with no
 * empty or hidden segment (so not `.trash` itself, nothing hidden inside it, no
 * `..`), refused when `.trash` or a folder on the way is a link. */
async function trashEntryPath(root: string, rel: string): Promise<string> {
  if (!rel.startsWith(TRASH_PREFIX)) throw invalid(`not in ${TRASH_PREFIX}: ${rel}`);
  const parts = checkSegments(rel.slice(TRASH_PREFIX.length));
  await checkTrashFolder(root);
  let abs = path.join(root, TRASH_DIR);
  for (const part of parts) {
    if (await isLink(abs)) throw throughLink(rel);
    abs = path.join(abs, part);
  }
  return abs;
}

/** Like pageops::trash_page_path: for a page read or written there, never a link itself. */
async function trashPagePath(root: string, rel: string): Promise<string> {
  const abs = await trashEntryPath(root, rel);
  checkPagePath(rel.slice(TRASH_PREFIX.length));
  if (await isLink(abs)) throw throughLink(rel);
  return abs;
}

const throughLink = (rel: string) => invalid(`${rel} is, or is behind, a shortcut: nothing in ${TRASH_PREFIX} is read or taken through one`);

/** Like pageops::check_relations: an entry moved twice (or with a folder it
 * is in), two entries moved to one place, a folder moved into itself, an
 * entry moved into a folder that moves too. */
function checkRelations(moves: readonly CheckedMove[]) {
  for (const [i, a] of moves.entries()) {
    if (a.toKey.length > a.fromKey.length && isWithin(a.toKey, a.fromKey)) {
      throw invalid(`${a.fromRel} can't move into itself (${a.toRel})`);
    }
    for (const b of moves.slice(i + 1)) {
      if (isWithin(a.fromKey, b.fromKey) || isWithin(b.fromKey, a.fromKey)) {
        throw invalid(`${a.fromRel} and ${b.fromRel} can't both move`);
      }
      if (isWithin(a.toKey, b.fromKey) || isWithin(b.toKey, a.fromKey)) {
        throw invalid(`${a.fromRel} and ${b.fromRel} can't move into what moves`);
      }
      if (sameKey(a.toKey, b.toKey)) throw invalid(`${a.fromRel} and ${b.fromRel} can't both move to ${b.toRel}`);
    }
  }
}

/** Like pageops::write_path: a page in the workspace, or `.notebook-root.md`
 * at its root; in a restore (`restored` holds its moves), also a page
 * inside one of the entries that come back from .trash/. */
async function writePath(root: string, rel: string, sources: "workspace" | "trash", moves: readonly CheckedMove[]): Promise<string> {
  if (rel === ROOT_ORDER_FILE) return path.join(root, ROOT_ORDER_FILE);
  if (rel.startsWith(TRASH_PREFIX)) {
    // In a restore, as mapPath matches it: one that doesn't come back stays refused.
    const spelled = spelledKey(rel);
    const allowed = sources === "trash" ? moves.some((mv) => isWithin(spelled, mv.fromSpelled)) : deletedEvent(rel) !== null;
    if (allowed) return trashPagePath(root, rel);
  }
  return resolvePage(root, rel);
}

/** Like pageops::map_path: where the moves put `rel`. The move whose
 * `from` is `rel` or a folder above it (the most specific one) has that
 * part replaced by its `to`; the rest keeps its own spelling. Paths are
 * matched as spelled (spelledKey): letter case counts. */
function mapPath(rel: string, moves: readonly CheckedMove[]): string {
  const spelled = spelledKey(rel);
  let best: CheckedMove | undefined;
  for (const mv of moves) {
    if (isWithin(spelled, mv.fromSpelled) && (!best || mv.fromSpelled.length >= best.fromSpelled.length)) best = mv;
  }
  if (!best) return rel;
  return [best.toRel, ...rel.split("/").slice(best.fromSpelled.length)].join("/");
}

/** Like pageops::check_trash_folder: .trash/ must be a folder of the
 * workspace's own, no link to one; a missing one has nothing in it. */
async function checkTrashFolder(root: string) {
  const trash = path.join(root, TRASH_DIR);
  if (!(await entryAt(trash))) return;
  if (!(await isDirectory(trash)) || !(await isInside(root, trash).catch(() => false))) {
    throw invalid(`${TRASH_DIR}/ is not a folder in the workspace`);
  }
  await ensureInside(root, trash);
  await ensureTrashIsNoLink(root);
}

/** Like pageops::entry_inside: the entry at `abs` itself, after checking
 * that its folder is inside the workspace once links are resolved; null
 * when it isn't there. */
async function entryInside(root: string, abs: string): Promise<BigIntStats | null> {
  try {
    await fs.realpath(path.dirname(abs));
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
  await ensureInside(root, path.dirname(abs));
  return entryAt(abs);
}

/** Like pageops::check_target: inside the workspace, never onto an entry
 * that is there (other than `from` itself, renamed in letter case or
 * Unicode form on a disk that ignores those), never onto a name another
 * entry in that folder has, never into a missing folder whose name another
 * folder has (checkNewFolder). The names of the entries the operation moves
 * (`sources`) don't count as taken, nor does that of a file that isn't a
 * page, but in a restore (`pairs`). */
async function checkTarget(root: string, mv: CheckedMove, own: BigIntStats, sources: readonly BigIntStats[], pairs: boolean) {
  if (mv.join && !own.isDirectory()) throw invalid(`${mv.fromRel} is no folder to join a page`);
  const dir = path.dirname(mv.to);
  const existing = await deepestExisting(dir);
  await ensureInside(root, existing);
  if (!(await isDirectory(existing))) throw fileInTheWay(mv.toRel);
  // The folder is made by the move, so nothing in it is taken; its own
  // name may be.
  if (existing !== dir) return checkNewFolder(root, dir);
  const there = await entryAt(mv.to);
  if (there) {
    // A hard link under another name is another entry.
    if (!(sameEntry(there, own) && sameKey(mv.toKey, mv.fromKey))) throw alreadyExists(mv.toRel);
    mv.sameEntry = true;
  }
  const name = lastSegment(mv.toRel);
  const wanted = entryNameKey(name, own.isDirectory());
  let joinedPage = false;
  for (const entry of await listing(root, dir)) {
    const movesToo = entry.meta !== null && sources.some((source) => sameEntry(entry.meta!, source));
    // In a restore, or a folder joining a page, a page and a folder of one
    // name are a pair, not a clash.
    const pair = (pairs || mv.join) && own.isDirectory() !== entry.isDir && isMarkdownName(own.isDirectory() ? entry.name : name);
    const takesNames = pairs || entry.isDir || isMarkdownName(entry.name);
    if (takesNames && entryNameKey(entry.name, entry.isDir) === wanted) {
      if (!movesToo && !pair) throw alreadyExists(mv.toRel);
      joinedPage ||= pair;
    }
  }
  if (mv.join && !joinedPage) throw notFound(`${mv.toRel}.md`);
}

/** Like pageops::check_links: a move never breaks a link. A move keeps a
 * link's target as written, so in another folder a link with a relative
 * target leads somewhere else, and so does one inside a moved folder whose
 * target leads out of that folder. A move within one folder (a rename)
 * keeps them working, as does a restore into the folder the entry has in
 * its event (origin). */
async function checkLinks(mv: CheckedMove, own: BigIntStats) {
  const folder = (rel: string) => spelledKey(rel).slice(0, -1);
  if (sameKey(folder(origin(mv.fromRel)), folder(origin(mv.toRel)))) return;
  if (own.isSymbolicLink()) {
    if (!path.isAbsolute(await fs.readlink(mv.from))) {
      throw invalid(`${mv.fromRel} can't move to another folder: it is a link with a relative target, which would break`);
    }
  } else if (own.isDirectory()) {
    const link = await linkLeadingOut(mv.from, mv.fromRel, 0);
    if (link !== null) {
      throw invalid(
        `${mv.fromRel} can't move to another folder: the link ${link} in it has a relative target that leads out of it, which would break`,
      );
    }
  }
}

/** Like pageops::origin: where a move's entry is now, relative to the
 * folder whose layout it keeps: the workspace, or in .trash/ its event's
 * folder (.trash/ itself for an entry of unknown origin). */
function origin(rel: string): string {
  if (!rel.startsWith(TRASH_PREFIX)) return rel;
  const rest = rel.slice(TRASH_PREFIX.length);
  const slash = rest.indexOf("/");
  return slash !== -1 && EVENT_NAME.test(rest.slice(0, slash)) ? rest.slice(slash + 1) : rest;
}

/** Like pageops::link_leading_out: the first link at any depth inside
 * folder `dir` (`rel` is its path, for the message) whose relative target
 * leads out of `dir`; `depth` counts the folders between `dir` and the one
 * looked into. Links are never followed. */
async function linkLeadingOut(dir: string, rel: string, depth: number): Promise<string | null> {
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, d.name);
    const p = `${rel}/${d.name}`;
    if (d.isSymbolicLink()) {
      if (leadsOut(await fs.readlink(abs), depth)) return p;
    } else if (d.isDirectory()) {
      const link = await linkLeadingOut(abs, p, depth + 1);
      if (link !== null) return link;
    }
  }
  return null;
}

/** Like pageops::leads_out: whether a link's `target`, followed from a
 * folder `depth` folders inside the moved one, climbs out of it on the way.
 * An absolute target leads to the same place wherever the link is. */
function leadsOut(target: string, depth: number): boolean {
  if (path.isAbsolute(target)) return false;
  let level = depth;
  for (const part of target.split("/")) {
    if (part === "..") {
      if (level === 0) return true;
      level -= 1;
    } else if (part !== "" && part !== ".") level += 1;
  }
  return false;
}

/** Like pageops::page_bytes: what the page at `page` holds now and the
 * file that holds it (through a symlinked page); null when it, or its
 * folder, is gone (deleted or renamed outside the app, as writePage takes it). */
async function pageBytes(root: string, page: string): Promise<{ file: string; bytes: Buffer } | null> {
  if (!(await exists(path.dirname(page)))) return null;
  const file = await pageFile(root, page);
  try {
    return { file, bytes: await fs.readFile(file) };
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/** Like pageops::check_version: the file at `page` must be the version the
 * app read (its bytes hash to `expectedHash`), or for "", not be there yet. */
async function checkVersion(root: string, page: string, expectedHash: string) {
  if (expectedHash === "") {
    const parent = path.dirname(page);
    if (await exists(parent)) await ensureInside(root, parent);
    if (await entryAt(page)) throw { kind: "conflict", deleted: false };
    return;
  }
  const now = await pageBytes(root, page);
  if (!now) throw { kind: "conflict", deleted: true };
  if (sha256(now.bytes) !== expectedHash) throw { kind: "conflict", deleted: false };
}

/** Like pageops::Done: what an operation has done so far, to put back when
 * a step fails. */
class Done {
  /** Folders made for the moves, in the order they were made. */
  made: string[] = [];
  /** Moves carried out: from, to, and whether through a temp name. */
  moved: [from: string, to: string, throughTemp: boolean][] = [];
  written: (
    | { kind: "replaced"; file: string; old: Buffer; text: string }
    | { kind: "made"; file: string; made: BigIntStats | null }
  )[] = [];

  /** Puts back what was done, the last step first; only what is still as
   * the operation left it (anything changed since is newer, and stays).
   * Resolves to what couldn't be put back, workspace-relative (pageops::Stands).
   * (Not copied: an entry left under a rename's temp name.) */
  async undo(root: string): Promise<{ moved: [string, string][]; written: string[] }> {
    const rel = (abs: string) => path.relative(root, abs).split(path.sep).join("/");
    const moved: [string, string][] = [];
    let written: string[] = [];
    const works = (step: Promise<unknown>) => step.then(() => true, () => false);
    for (const w of [...this.written].reverse()) {
      let back = true;
      if (w.kind === "replaced") {
        const now = await fs.readFile(w.file).catch(() => null);
        if (!now) back = false;
        else if (now.equals(Buffer.from(w.text, "utf8"))) back = await works(replaceUnchanged(root, w.file, now, w.old));
      } else {
        const there = await fs.lstat(w.file, { bigint: true }).catch(() => null);
        if (w.made && there && sameEntry(w.made, there)) back = await works(fs.unlink(w.file));
      }
      if (!back) written.unshift(w.file);
    }
    for (const [from, to, throughTemp] of [...this.moved].reverse()) {
      // Never over something that took the old place meanwhile: the entry
      // then stays where it went.
      if (await works(throughTemp ? renameThroughTemp(to, from) : renameNew(to, from))) {
        // A page in it that kept its new text went back with it.
        written = written.map((page) => (page === to || page.startsWith(to + path.sep) ? from + page.slice(to.length) : page));
      } else moved.unshift([rel(from), rel(to)]);
    }
    await removeMade(this.made);
    return { moved, written: written.map(rel) };
  }
}

/** Like pageops::named: a step the disk refuses is told with its entry. */
async function named(rel: string, step: string, work: Promise<void>): Promise<void> {
  try {
    await work;
  } catch (e) {
    if ((e as { kind?: string }).kind === "busy") throw { kind: "busy", path: rel };
    const message = isSystemError(e) ? e.message : (e as { kind?: string }).kind === "io" ? (e as { message: string }).message : null;
    if (message === null) throw e;
    throw io(`“${rel}” can't be ${step} (${message}).${NOTHING_CHANGED} If it is locked, or the folder it is in can't be changed (Get Info in Finder), allow it, then try again.`);
  }
}

/** Like pageops::as_named_now: the page another program has open, by its name now. */
function asNamedNow(e: unknown, moves: readonly CheckedMove[]): unknown {
  const { kind, path: at } = (e ?? {}) as { kind?: string; path?: string };
  if (kind !== "busy" || at === undefined) return e;
  const mv = moves.find(({ toRel }) => at === toRel || at.startsWith(`${toRel}/`));
  return mv ? { kind, path: mv.fromRel + at.slice(mv.toRel.length) } : e;
}

/** Like pageops::apply: the moves in order, then the writes; each step goes
 * into `done` as soon as it is made. */
async function applyPageOperation(
  root: string,
  moves: readonly CheckedMove[],
  writes: readonly CheckedWrite[],
  done: Done,
): Promise<WrittenPage[]> {
  for (const mv of moves) {
    done.made.push(...(await makeDirs(root, path.dirname(mv.to))));
    await named(mv.fromRel, "moved", mv.sameEntry ? renameThroughTemp(mv.from, mv.to) : renameNew(mv.from, mv.to));
    done.moved.push([mv.from, mv.to, mv.sameEntry]);
  }
  await followMarkers(root, moves, done);
  const written: WrittenPage[] = [];
  for (const w of writes) {
    if (w.expectedHash === "") {
      // Only into a folder inside the workspace; the step that never
      // replaces refuses a file that got there meanwhile.
      await pageFile(root, w.after);
      await named(w.afterRel, "made", writeNewFile(w.after, w.text, true));
      done.written.push({ kind: "made", file: w.after, made: await fs.lstat(w.after, { bigint: true }).catch(() => null) });
    } else {
      // Checked again where the moves put it: its bytes moved with it.
      const now = await pageBytes(root, w.after);
      if (!now) throw { kind: "conflict", deleted: true };
      if (sha256(now.bytes) !== w.expectedHash) throw { kind: "conflict", deleted: false };
      await named(w.afterRel, "changed", replaceUnchanged(root, now.file, now.bytes, w.text));
      done.written.push({ kind: "replaced", file: now.file, old: now.bytes, text: w.text });
    }
    written.push({ path: w.afterRel, hash: sha256(w.text) });
  }
  return written;
}

/** Like pageops::rename_through_temp: `from` to `to` where `to` is the same
 * entry (a rename in letter case or Unicode form only), through a temp
 * name in the same folder; if the second step fails, the entry goes back
 * to `from`. */
async function renameThroughTemp(from: string, to: string) {
  // Like tempfile's make_in with rename_onto_free_name: a name that is
  // there, another one.
  let temp: string;
  do temp = path.join(path.dirname(from), `.notebook-${process.pid}-${++tempFiles}.tmp`);
  while (await entryAt(temp));
  await fs.rename(from, temp);
  try {
    await renameNew(temp, to);
  } catch (e) {
    await renameNew(temp, from).catch(() => undefined);
    throw e;
  }
}

/** Like pageops::remove_emptied_folders: after a move, the folder each moved
 * entry left goes when it's completely empty, then the one above it if that
 * empties it, up to the workspace. rmdir refuses one that holds anything. */
async function removeEmptiedFolders(root: string, moves: readonly CheckedMove[]) {
  for (const mv of moves) {
    if (mv.fromRel.startsWith(TRASH_PREFIX)) continue;
    for (let dir = path.dirname(mv.from); dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
      // Not a folder the app stays out of, left empty by its own page's move.
      if (isIgnored(readIgnored(root), below(root, dir) ?? "")) break;
      if (!(await fs.rmdir(dir).then(() => true, () => false))) break;
    }
  }
}

/** Like pageops::tidy_trash: after a restore, the folders above each
 * restored entry inside .trash/ are removed while empty, up to and
 * including the event's folder, never .trash/ itself. Then each event the
 * app made that a restore took from goes whole once it holds no file. */
async function tidyTrash(root: string, moves: readonly CheckedMove[]) {
  if (!moves.some((mv) => mv.fromRel.startsWith(TRASH_PREFIX))) return;
  const trash = path.join(root, TRASH_DIR);
  for (const mv of moves) {
    for (let dir = path.dirname(mv.from); dir.startsWith(trash + path.sep); dir = path.dirname(dir)) {
      if (path.dirname(dir) === trash && (await holdsOnlyMarker(dir))) {
        await fs.unlink(path.join(dir, DELETED_MARKER)).catch(() => undefined);
        await fs.unlink(path.join(dir, MARKER_SIDECAR)).catch(() => undefined);
      }
      if (!(await fs.rmdir(dir).then(() => true, () => false))) break;
      await removeAppleDoubleOf(path.dirname(dir), path.basename(dir));
    }
  }
  const restored = new Set<string>();
  for (const mv of moves) {
    if (mv.toRel.startsWith(TRASH_PREFIX) || !mv.fromRel.startsWith(TRASH_PREFIX)) continue;
    const rest = mv.fromRel.slice(TRASH_PREFIX.length);
    const slash = rest.indexOf("/");
    if (slash !== -1 && EVENT_NAME.test(rest.slice(0, slash))) restored.add(rest.slice(0, slash));
  }
  for (const event of [...restored].sort()) await removeRestoredEvent(path.join(trash, event));
}

/** Like pageops::remove_restored_event: an event that holds no file at any
 * depth, besides its marker, goes whole, its folders and marker with it. */
async function removeRestoredEvent(event: string) {
  if (!(await fs.lstat(event).then((s) => s.isDirectory(), () => false)) || !(await holdsNoFile(event, true))) return;
  // What the delete took along stays (core rule 3); without a marker
  // nothing tells it from the folders that only held its place.
  const deleted = await readDeletedMarker(event);
  if (deleted === null) return;
  await removeFoldersIn(event, "", deleted);
  if (await holdsOnlyMarker(event)) {
    await fs.unlink(path.join(event, DELETED_MARKER)).catch(() => undefined);
    await fs.unlink(path.join(event, MARKER_SIDECAR)).catch(() => undefined);
  }
  await fs.rmdir(event).catch(() => undefined);
}

/** Like pageops::holds_no_file: only folders at any depth (a link is never
 * one); at an event's top its marker file and its sidecar don't count, nor
 * anywhere the `._<name>` file macOS keeps next to an entry `<name>`. */
async function holdsNoFile(dir: string, top: boolean): Promise<boolean> {
  const read = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (read === null) return false;
  const names = new Set(read.map((d) => d.name));
  for (const d of read) {
    if (d.isFile()) {
      const ofEntry = d.name.startsWith("._") && names.has(d.name.slice(2)) && (await isAppleDouble(path.join(dir, d.name)));
      if (ofEntry || (top && (d.name === DELETED_MARKER || d.name === MARKER_SIDECAR))) continue;
      return false;
    }
    if (!d.isDirectory() || !(await holdsNoFile(path.join(dir, d.name), false))) return false;
  }
  return true;
}

/** Like pageops::remove_folders_in: the empty folders in `dir` (whose
 * event-relative path is `rel`), deepest first, each with the AppleDouble
 * file macOS may keep next to it; never what the marker names as deleted,
 * nor anything inside it. */
async function removeFoldersIn(dir: string, rel: string, deleted: readonly string[]) {
  const read = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const d of read) {
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (takenAlong(p, deleted) || !d.isDirectory()) continue;
    await removeFoldersIn(path.join(dir, d.name), p, deleted);
    if (!(await fs.rmdir(path.join(dir, d.name)).then(() => true, () => false))) continue;
    await removeAppleDoubleOf(dir, d.name);
  }
}

/** Like pageops::taken_along. */
const takenAlong = (p: string, deleted: readonly string[]) => deleted.some((d) => p === d || p.startsWith(`${d}/`));

/** Like pageops::remove_apple_double_of. */
async function removeAppleDoubleOf(dir: string, name: string) {
  const sidecar = path.join(dir, `._${name}`);
  if (await isAppleDouble(sidecar)) await fs.unlink(sidecar).catch(() => undefined);
}

/** Like pageops::is_apple_double: a file starting with 00 05 16 07. */
async function isAppleDouble(file: string): Promise<boolean> {
  if (!(await fs.lstat(file).then((s) => s.isFile(), () => false))) return false;
  const handle = await fs.open(file, "r").catch(() => null);
  if (handle === null) return false;
  try {
    const magic = Buffer.alloc(4);
    const { bytesRead } = await handle.read(magic, 0, 4, 0);
    return bytesRead === 4 && magic.equals(Buffer.from([0x00, 0x05, 0x16, 0x07]));
  } finally {
    await handle.close();
  }
}

/** Like pageops::not_the_persons: .DS_Store, and a `._…` file that is
 * AppleDouble (only such names are ever opened). */
const notThePersons = async (dir: string, name: string) =>
  name === ".DS_Store" || (name.startsWith("._") && (await isAppleDouble(path.join(dir, name))));

/** Like pageops::counts_as_hidden_file. */
async function countsAsHiddenFile(dir: string, d: Dirent): Promise<boolean> {
  if (await notThePersons(dir, d.name)) return false;
  return d.isDirectory() ? holdsAnyFile(path.join(dir, d.name)) : true;
}

/** Like pageops::holds_any_file. */
async function holdsAnyFile(dir: string): Promise<boolean> {
  const read = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (read === null) return false;
  for (const d of read) {
    if (await notThePersons(dir, d.name)) continue;
    if (d.isDirectory() ? await holdsAnyFile(path.join(dir, d.name)) : true) return true;
  }
  return false;
}

/** Like pageops::marker_sidecar: what macOS keeps next to a marker on exFAT. */
const MARKER_SIDECAR = `._${DELETED_MARKER}`;

/** Like pageops::holds_only_marker. */
async function holdsOnlyMarker(dir: string): Promise<boolean> {
  const read = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  const held = read?.filter((entry) => entry.name !== MARKER_SIDECAR) ?? null;
  return held !== null && held.length === 1 && held[0].name === DELETED_MARKER && held[0].isFile();
}

/** Like pageops::follow_markers: the paths in the DELETED_MARKER of each
 * deleted event entries moved in follow them; one that can't be read stays. */
async function followMarkers(root: string, moves: readonly CheckedMove[], done: Done) {
  const events = [...new Set(moves.map((mv) => deletedEvent(mv.fromRel)).filter((e): e is string => e !== null))].sort();
  for (const event of events) {
    const folder = path.join(root, TRASH_DIR, event);
    const paths = await readDeletedMarker(folder);
    if (paths === null) continue;
    const prefix = `${TRASH_PREFIX}${event}/`;
    const followed = paths.map((p) => {
      const mapped = mapPath(`${prefix}${p}`, moves);
      return mapped.startsWith(prefix) ? mapped.slice(prefix.length) : mapped;
    });
    if (followed.every((p, i) => p === paths[i])) continue;
    const file = path.join(folder, DELETED_MARKER);
    const old = await fs.readFile(file);
    const text = deletedMarker(followed);
    await atomicWrite(file, text);
    done.written.push({ kind: "replaced", file, old, text });
  }
}

/** One event in .trash/ (pageops::TrashEvent, api.ts TrashEvent). */
interface TrashEvent {
  folder: string;
  kind: "deleted" | "outsideVersion" | "unsavedEdits" | "unknown";
  entries: TreeEntry[];
  deleted?: string[];
}

/** The kind of event each trash event label names, as list_trash gives it. */
const EVENT_KINDS: Record<TrashKind, TrashEvent["kind"]> = {
  deleted: "deleted",
  "outside version": "outsideVersion",
  "unsaved edits": "unsavedEdits",
};

/** Like pageops::event_kind: the names the app gives its event folders,
 * `YYYY-MM-DD HH.MM.SS <what>`, optionally with ` (n)`. */
const EVENT_NAME = new RegExp(
  `^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}\\.[0-9]{2}\\.[0-9]{2} (${TRASH_KINDS.join("|")})(?: \\([0-9]+\\))?$`,
);

/** Like pageops::list_trash: each event folder the app made, with what it
 * holds, sorted by folder; every other top-level entry goes into one event
 * of unknown origin, `.trash` itself, when there is any. An event that
 * lists no file at any depth is left out. Reads only. A
 * .trash that isn't a folder of the workspace's own (a file, or a link,
 * wherever it leads), or can't be read, lists nothing. */
async function listTrash(root: string): Promise<TrashEvent[]> {
  const trash = path.join(root, TRASH_DIR);
  if (!(await isDirectory(trash)) || (await isLink(trash))) return [];
  await ensureInside(root, trash);
  let read: Dirent[];
  try {
    read = await fs.readdir(trash, { withFileTypes: true });
  } catch {
    return [];
  }
  const events: TrashEvent[] = [];
  const unknown: TreeEntry[] = [];
  for (const d of read) {
    if (d.name.startsWith(".")) continue;
    // A link is never an event's folder.
    const label = d.isDirectory() ? EVENT_NAME.exec(d.name)?.[1] : undefined;
    if (label === undefined) unknown.push(await trashEntry(trash, d, ""));
    else {
      const entries = await trashEntries(path.join(trash, d.name), "");
      const kind = EVENT_KINDS[label as TrashKind];
      const deleted = kind === "deleted" ? await readDeletedMarker(path.join(trash, d.name)) : null;
      events.push({ folder: `${TRASH_DIR}/${d.name}`, kind, entries, ...(deleted ? { deleted } : {}) });
    }
  }
  if (unknown.length > 0) {
    events.push({ folder: TRASH_DIR, kind: "unknown", entries: unknown.sort((a, b) => byUtf8(a.name, b.name)) });
  }
  return events.filter((e) => listsAFile(e.entries) || listsHidden(e.entries)).sort((a, b) => byUtf8(a.folder, b.folder));
}

/** Like pageops::lists_hidden. */
const listsHidden = (entries: readonly TreeEntry[]): boolean =>
  entries.some((e) => e.holdsHidden === true || listsHidden(e.children ?? []));

/** Like pageops::lists_a_file: a file (a link counts) at any depth. */
const listsAFile = (entries: readonly TreeEntry[]): boolean =>
  entries.some((e) => e.kind === "file" || listsAFile(e.children ?? []));

/** Like pageops::trash_entries: the entries of folder `dir` in .trash/,
 * recursively, sorted by name, their paths relative to the event's folder
 * (`rel` is `dir`'s). Hidden entries are left out; a folder that can't be
 * read lists nothing. */
async function trashEntries(dir: string, rel: string): Promise<TreeEntry[]> {
  return (await trashLevel(dir, rel))[0];
}

/** Like pageops::trash_level. */
async function trashLevel(dir: string, rel: string): Promise<[TreeEntry[], boolean]> {
  let read: Dirent[];
  try {
    read = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [[], false];
  }
  const out: TreeEntry[] = [];
  let hidden = false;
  for (const d of read) {
    if (d.name.startsWith(".")) hidden = hidden || (await countsAsHiddenFile(dir, d));
    else out.push(await trashEntry(dir, d, rel));
  }
  return [out.sort((a, b) => byUtf8(a.name, b.name)), hidden];
}

/** Like pageops::trash_entry: one entry of folder `dir` in .trash/, whose
 * relative path is `rel`. A link is listed as a file and never followed. */
async function trashEntry(dir: string, d: Dirent, rel: string): Promise<TreeEntry> {
  const p = rel ? `${rel}/${d.name}` : d.name;
  if (!d.isDirectory()) return { name: d.name, path: p, kind: "file", ...(d.isSymbolicLink() ? { shortcut: null } : {}) };
  const [children, hiddenHere] = await trashLevel(path.join(dir, d.name), p);
  const holdsHidden = hiddenHere || children.some((c) => c.holdsHidden === true);
  return { name: d.name, path: p, kind: "dir", children, ...(holdsHidden ? { holdsHidden } : {}) };
}

/** Like pageops::read_root_order: `.notebook-root.md`'s text and the hash of
 * its bytes, or null when there is none. A link is read through only while
 * it leads inside the workspace. Reads only. */
async function readRootOrder(root: string): Promise<{ text: string; hash: string } | null> {
  const file = path.join(root, ROOT_ORDER_FILE);
  if (!(await entryAt(file))) return null;
  const target = await pageFile(root, file);
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(target);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw { kind: "notUtf8" };
  return { text, hash: sha256(bytes) };
}

interface RecoveryCopy {
  id: string;
  path: string;
  text: string;
  baseHash: string;
  savedAtMs: number;
}

const isRecoveryId = (id: string) => /^[A-Za-z0-9-]{1,64}$/.test(id);

/** Like recovery::file_name. */
function recoveryName(id: string): string {
  if (!isRecoveryId(id)) throw invalid(`bad recovery id ${id}`);
  return `${id}.json`;
}

/** Like recovery::folders: the workspace's folder in the app's data folder
 * (`copies`), then its old one, only when that is inside the workspace. */
async function recoveryFolders(root: string, copies: string): Promise<string[]> {
  const old = path.join(root, RECOVERY_DIR);
  const inside = await ensureInside(root, old).then(
    () => true,
    () => false,
  );
  return inside && !(await isLink(old)) ? [copies, old] : [copies];
}

/** Like recovery::locate: the app's copy of `id`, or else the old one. */
async function locateRecovery(root: string, copies: string, id: string): Promise<string | null> {
  const name = recoveryName(id);
  for (const folder of await recoveryFolders(root, copies)) {
    const file = path.join(folder, name);
    try {
      if (!(await fs.lstat(file)).isSymbolicLink()) return file;
    } catch (e) {
      if (!(isSystemError(e) && (e.code === "ENOENT" || e.code === "ENOTDIR"))) throw e;
    }
  }
  return null;
}

const RECOVERY_FIELDS = ["id", "path", "text", "baseHash", "savedAtMs"];
const U64_MAX = 18446744073709551615n;

/** The keys at the top level of a valid JSON object, in order and with
 * repeats (JSON.parse keeps only the last of a repeated key). */
function topLevelKeys(text: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (depth === 1 && /^\s*:/.test(text.slice(end + 1))) keys.push(JSON.parse(text.slice(i, end + 1)));
      i = end;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return keys;
}

/** Like recovery::load: every field with its type, as serde reads it into
 * `Recovery` (extra fields are ignored, a field given twice is refused, and
 * savedAtMs is a u64: digits only, no fraction or exponent), and a path
 * that is a page path in the workspace. */
async function loadRecovery(file: string): Promise<RecoveryCopy> {
  const bytes = await fs.readFile(file);
  let copy: Record<string, unknown>;
  // The source text of each savedAtMs, by the object it sits in.
  const timeSources = new Map<object, string>();
  let keys: string[];
  try {
    const text = bytes.toString("utf8");
    // serde_json refuses bytes that aren't UTF-8; Node would replace them.
    if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("not UTF-8");
    copy = JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
      if (key === "savedAtMs" && context?.source !== undefined) timeSources.set(this, context.source);
      return value;
    });
    keys = topLevelKeys(text);
  } catch (e) {
    throw io(`unreadable recovery copy: ${String(e)}`);
  }
  const time = typeof copy === "object" && copy !== null ? timeSources.get(copy) : undefined;
  const complete =
    typeof copy === "object" &&
    copy !== null &&
    !Array.isArray(copy) &&
    ["id", "path", "text", "baseHash"].every((k) => typeof copy[k] === "string") &&
    time !== undefined &&
    /^(0|[1-9][0-9]*)$/.test(time) &&
    BigInt(time) <= U64_MAX &&
    RECOVERY_FIELDS.every((k) => keys.filter((key) => key === k).length === 1);
  if (!complete) throw io("unreadable recovery copy: missing or mistyped fields");
  checkPagePath(copy.path as string);
  return copy as unknown as RecoveryCopy;
}

/** Like recovery::write: into the app's data folder (`copies`) only, whatever
 * refuses the page's own save. */
async function writeRecovery(
  copies: string,
  id: string,
  rel: string,
  text: string,
  baseHash: string,
): Promise<null> {
  checkPagePath(rel);
  const file = path.join(copies, recoveryName(id));
  await fs.mkdir(copies, { recursive: true });
  const copy: RecoveryCopy = { id, path: rel, text, baseHash, savedAtMs: Date.now() };
  await atomicWrite(file, JSON.stringify(copy, null, 2));
  return null;
}

/** Like recovery::saved_in_page: the page holds the copy's text already. */
async function savedInPage(root: string, copy: RecoveryCopy): Promise<boolean> {
  const page = await readPage(root, copy.path).catch(() => null);
  return page?.text === copy.text;
}

/** Like recovery::list: copies waiting for a decision from both folders,
 * oldest first, without their text, each id once (the app's copy first).
 * Copies that can't be read or used are skipped (they stay on disk), and so
 * are copies whose page holds their text already. */
async function listRecoveries(root: string, copies: string): Promise<{ id: string; path: string; savedAtMs: number }[]> {
  const seen = new Set<string>();
  const out: { id: string; path: string; savedAtMs: number }[] = [];
  for (const folder of await recoveryFolders(root, copies)) {
    let names: string[];
    try {
      names = await fs.readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!name.endsWith(".json") || !isRecoveryId(id) || seen.has(id) || (await isLink(path.join(folder, name)))) continue;
      seen.add(id);
      try {
        const copy = await loadRecovery(path.join(folder, name));
        if (await savedInPage(root, copy)) continue;
        out.push({ id, path: copy.path, savedAtMs: copy.savedAtMs });
      } catch {
        // skipped, like on the Rust side
      }
    }
  }
  return out.sort((a, b) => a.savedAtMs - b.savedAtMs);
}

async function removeFile(file: string) {
  try {
    await fs.unlink(file);
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
}

/** Like recovery::remove: only a copy in the app's data folder. */
async function removeRecovery(copies: string, id: string): Promise<null> {
  await removeFile(path.join(copies, recoveryName(id)));
  return null;
}

/** Like recovery::trash: once the edits are in .trash/, a copy that can't
 * be removed stays (it is offered again at the next launch). */
async function trashRecovery(root: string, copies: string, id: string, stamp: string): Promise<string | null> {
  await ensureWritable(root);
  const file = await locateRecovery(root, copies, id);
  if (!file) return null;
  const copy = await loadRecovery(file);
  const trashed = await saveToTrash(root, copy.path, "unsaved edits", stamp, copy.text);
  await removeFile(file).catch(() => undefined);
  return trashed;
}

/** Like recovery::trash_edits: the page's text into .trash/, then copy `id`
 * dropped from the app's data folder if it is there and can be. */
async function trashEdits(root: string, copies: string, id: string, rel: string, text: string, stamp: string) {
  await ensureWritable(root);
  const file = path.join(copies, recoveryName(id));
  const trashed = await saveToTrash(root, rel, "unsaved edits", stamp, text);
  await removeFile(file).catch(() => undefined);
  return trashed;
}

/** Like recovery::restore: a page that holds the copy's text already is
 * left as it is, and once the page holds it, a copy that can't be removed
 * stays (it is offered again at the next launch). */
async function restoreRecovery(root: string, copies: string, id: string, stamp: string, first?: boolean) {
  await ensureWritable(root);
  const file = await locateRecovery(root, copies, id);
  if (!file) throw io(`recovery copy ${id} is gone`);
  const copy = await loadRecovery(file);
  const page = await readPage(root, copy.path).catch(() => null);
  // Keep mine would put the copy's own text in .trash/ first.
  const write =
    page?.text === copy.text
      ? { hash: page.hash }
      : await writePage(root, copy.path, copy.text, copy.baseHash, true, stamp, first);
  await removeFile(file).catch(() => undefined);
  return { path: copy.path, write };
}

/** What a workspace's format is taken to be (version::WorkspaceFormat). */
interface WorkspaceFormat {
  marker: "missing" | "unreadable" | "inaccessible" | "found";
  format: string | null;
  readOnly: boolean;
}

/** What .notebook-app/format.json holds (version::Read). */
type MarkerRead =
  | { kind: "missing" }
  | { kind: "unreadable" }
  | { kind: "inaccessible"; error: NodeJS.ErrnoException }
  | { kind: "found"; version: string };

const isDirectory = (abs: string) =>
  fs.stat(abs).then(
    (s) => s.isDirectory(),
    () => false,
  );

/** Like version::read_marker: reads .notebook-app/format.json, writing nothing;
 * links are followed only as far as they stay inside the workspace. */
async function readMarker(root: string): Promise<MarkerRead> {
  const dir = path.join(root, SIDECAR_DIR);
  const file = path.join(dir, FORMAT_FILE);
  for (const p of [dir, file]) {
    let link: boolean;
    try {
      // lstat: a link counts as there even when it leads nowhere.
      link = (await fs.lstat(p)).isSymbolicLink();
    } catch (e) {
      return isNotFound(e) ? { kind: "missing" } : unreadableOrInaccessible(e);
    }
    let inside: boolean;
    try {
      inside = await isInside(root, p);
    } catch (e) {
      return unreadableOrInaccessible(e);
    }
    if (!inside) return { kind: "unreadable" };
    // A link may also lead into a folder the app stays out of.
    if (link && !(await ensureInside(root, p).then(() => true, () => false))) return { kind: "unreadable" };
  }
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(file);
  } catch (e) {
    return unreadableOrInaccessible(e);
  }
  const version = versionIn(bytes);
  return version ? { kind: "found", version } : { kind: "unreadable" };
}

/** Like version::unreadable_or_inaccessible: an error that says no file is
 * there to read (a link that leads to nothing, a folder in place of the
 * file, `.notebook-app` a file) means the marker names no version; any other
 * means something may be there that can't be read. */
function unreadableOrInaccessible(e: unknown): MarkerRead {
  if (!isSystemError(e)) throw e;
  const noFileThere = ["ENOENT", "ENOTDIR", "EISDIR"].includes(e.code ?? "");
  return noFileThere ? { kind: "unreadable" } : { kind: "inaccessible", error: e };
}

/** Like version::version_in: `format`, a string that is a version, in a JSON
 * object; a byte-order mark before it is skipped, other keys are ignored,
 * and of a key given twice the last counts. What serde_json refuses
 * anywhere in the file is refused here too: bytes that aren't UTF-8, a lone
 * surrogate escape, a number too big for a double. */
function versionIn(bytes: Buffer): string | null {
  let text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) return null;
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  const lone = (s: string) => /\p{Cs}/u.test(s);
  let json: unknown;
  try {
    json = JSON.parse(text, (key, value: unknown) => {
      if (lone(key) || (typeof value === "string" && lone(value))) throw new Error("not Unicode");
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error("number out of range");
      return value;
    });
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const version = (json as Record<string, unknown>).format;
  return typeof version === "string" && isFormatVersion(version) ? version : null;
}

const isNewer = (version: string) => compareFormatVersions(version, FORMAT_VERSION) === 1;

/** Like version::format_of. */
function formatOf(read: MarkerRead): WorkspaceFormat {
  switch (read.kind) {
    case "found":
      return { marker: "found", format: read.version, readOnly: isNewer(read.version) };
    case "inaccessible":
      return { marker: "inaccessible", format: null, readOnly: true };
    default:
      return { marker: read.kind, format: FORMAT_VERSION, readOnly: false };
  }
}

/** Like version::read: only reads. */
async function readFormat(root: string): Promise<WorkspaceFormat> {
  if (!(await isDirectory(root))) throw { kind: "noWorkspace" };
  return formatOf(await readMarker(root));
}

/** Like version::ensure_writable: every op that changes the workspace calls
 * it first; a workspace with a newer format is refused, and so is one whose
 * file can't be read. */
export async function ensureWritable(root: string) {
  const read = await readMarker(root);
  if (read.kind === "found" && isNewer(read.version)) throw { kind: "readOnly", format: read.version };
  if (read.kind === "inaccessible") {
    throw io(
      `The notebook's version file ${SIDECAR_DIR}/${FORMAT_FILE} can't be read (${read.error.message}), so nothing in the notebook is changed for now.`,
    );
  }
}

/** Like version::ensure_asked_for: what was asked about another folder than
 * the open workspace (an answer to the format question, a page operation
 * planned on it) is refused. Paths compare as
 * Rust's `Path` does, part by part (`a/b/` and `a/./b` are `a/b`). */
function ensureAskedFor(root: string, askedFor: string) {
  const parts = (p: string) =>
    JSON.stringify([p.startsWith("/"), ...p.split("/").filter((s, i) => s !== "" && (s !== "." || i === 0))]);
  if (parts(askedFor) !== parts(root)) throw { kind: "workspaceChanged" };
}

/** Like version::write: only into the folder the question was asked about;
 * never over anything that is there; `.notebook-app/` made when missing, only
 * inside the workspace, and removed again if the file can't be put there. */
async function writeFormat(root: string, askedFor: string): Promise<WorkspaceFormat> {
  ensureAskedFor(root, askedFor);
  if (!(await isDirectory(root))) throw { kind: "noWorkspace" };
  const there = await readMarker(root);
  if (there.kind !== "missing") return formatOf(there);
  const dir = path.join(root, SIDECAR_DIR);
  const made = !(await fs.lstat(dir).then(
    () => true,
    () => false,
  ));
  try {
    await createDirInside(root, dir);
    await writeNewFile(path.join(dir, FORMAT_FILE), `{"format": "${FORMAT_VERSION}"}\n`, true);
  } catch (e) {
    // Only while it is empty: rmdir refuses any other.
    if (made) await fs.rmdir(dir).catch(() => undefined);
    throw e;
  }
  return formatOf({ kind: "found", version: FORMAT_VERSION });
}

/** The copy of the Rust commands. Each takes the workspace root first
 * (the recovery ones also the workspace's folder in the app's data folder);
 * failures are thrown as FsError objects or OS errors (see `toResult`). */
// --- Empty Trash: a copy of trash.rs ---------------------------------------

/** Like trash::counted: how a file in `.trash/` counts, by its name alone. */
function trashCounted(name: string): "page" | "file" | null {
  const appsOwn = name === DELETED_MARKER || (name.startsWith(".notebook-") && name.endsWith(".tmp"));
  if (name === ".DS_Store" || name.startsWith("._") || appsOwn) return null;
  const shown = name.startsWith(".") && name.endsWith(".icloud") ? name.slice(1, -".icloud".length) : name;
  return isMarkdownName(shown) ? "page" : "file";
}

interface TrashTally {
  pages: number;
  files: number;
}

function tallyAdd(tally: TrashTally, name: string) {
  const counted = trashCounted(name);
  if (counted === "page") tally.pages++;
  else if (counted === "file") tally.files++;
}

/** Like trash::trash_folder: the workspace's own `.trash` folder, or null;
 * a link (wherever it leads) or anything else that isn't a folder is refused. */
async function ownTrashFolder(root: string): Promise<string | null> {
  if (!(await isDirectory(root))) throw { kind: "noWorkspace" };
  const trash = path.join(root, TRASH_DIR);
  let stat;
  try {
    stat = await fs.lstat(trash);
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
  if (stat.isSymbolicLink()) throw io(`${TRASH_DIR}/ is a link: only a .trash folder of the workspace's own is emptied`);
  if (!stat.isDirectory()) throw io(`${TRASH_DIR}/ is not a folder`);
  return trash;
}

/** Like trash::count_in: folders are walked, links never. */
async function countTrashIn(dir: string, tally: TrashTally) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[]);
  for (const d of entries) {
    if (d.isDirectory()) await countTrashIn(path.join(dir, d.name), tally);
    else tallyAdd(tally, d.name);
  }
}

/** Like trash::contents. */
async function trashContents(root: string): Promise<{ entries: string[]; each: number[]; pages: number; files: number }> {
  const tally = { pages: 0, files: 0 };
  const held: [name: string, count: number][] = [];
  const trash = await ownTrashFolder(root);
  if (trash !== null) {
    for (const d of await fs.readdir(trash, { withFileTypes: true })) {
      const before = tally.pages + tally.files;
      if (d.isDirectory()) await countTrashIn(path.join(trash, d.name), tally);
      else tallyAdd(tally, d.name);
      held.push([d.name, tally.pages + tally.files - before]);
    }
  }
  held.sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return { entries: held.map(([name]) => name), each: held.map(([, count]) => count), ...tally };
}

/** Like trash::remove_entry: a file or link is removed itself, a folder after
 * everything in it, while it is still a folder inside `.trash/`. */
async function removeTrashEntry(abs: string, isDir: boolean, realTrash: string, removed: TrashTally) {
  if (isDir) {
    const stat = await fs.lstat(abs).catch(() => null);
    const real = await fs.realpath(abs).catch(() => null);
    const stillOurs = stat !== null && stat.isDirectory() && real !== null && real !== realTrash && real.startsWith(realTrash + path.sep);
    if (!stillOurs) {
      if (stat !== null && !stat.isDirectory()) await removeTrashFile(abs, removed);
      return;
    }
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => [] as Dirent[]);
    for (const d of entries) await removeTrashEntry(path.join(abs, d.name), d.isDirectory(), realTrash, removed);
    await fs.rmdir(abs).catch(() => undefined);
  } else {
    await removeTrashFile(abs, removed);
  }
}

async function removeTrashFile(abs: string, removed: TrashTally) {
  const gone = await fs.unlink(abs).then(
    () => true,
    () => false,
  );
  if (gone) tallyAdd(removed, path.basename(abs));
}

/** Like trash::left_in: the pages and files left under an entry, links not followed. */
async function leftInTrash(abs: string, rel: string, out: string[]) {
  const stat = await fs.lstat(abs).catch(() => null);
  if (stat === null) return;
  if (!stat.isDirectory()) {
    if (trashCounted(path.basename(rel)) !== null) out.push(rel);
    return;
  }
  let names: string[];
  try {
    names = await fs.readdir(abs);
  } catch {
    out.push(rel);
    return;
  }
  for (const name of names) await leftInTrash(path.join(abs, name), `${rel}/${name}`, out);
}

/** Like trash::empty. */
async function emptyTrash(
  root: string,
  plannedOn: string,
  entries: readonly string[],
  journal: string | null,
): Promise<{ pages: number; files: number; left: string[] }> {
  ensureAskedFor(root, plannedOn);
  await ensureWritable(root);
  if (journal !== null) {
    const kept = await fs.lstat(journal).then(
      () => true,
      (e) => {
        if (isNotFound(e)) return false;
        throw e;
      },
    );
    if (kept) throw { kind: "unfinished" };
  }
  for (const name of entries) {
    if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\0")) {
      throw invalid(`not an entry in ${TRASH_DIR}/: ${JSON.stringify(name)}`);
    }
  }
  const names = [...new Set(entries)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const removed = { pages: 0, files: 0 };
  const left: string[] = [];
  const trash = await ownTrashFolder(root);
  if (trash === null) return { ...removed, left };
  const realTrash = await fs.realpath(trash);
  for (const name of names) {
    const abs = path.join(trash, name);
    const stat = await fs.lstat(abs).catch(() => null);
    if (stat === null) continue;
    await removeTrashEntry(abs, stat.isDirectory(), realTrash, removed);
  }
  for (const name of names) {
    const abs = path.join(trash, name);
    if ((await fs.lstat(abs).catch(() => null)) === null) {
      await history.forgetTrashed(root, name);
      continue;
    }
    const rel = `${TRASH_DIR}/${name}`;
    const before = left.length;
    await leftInTrash(abs, rel, left);
    if (left.length === before) left.push(rel);
  }
  left.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return { ...removed, left };
}

/** Where the file the page shows as `rel` is, by media::workspace_file's rules
 * (the headless app serves pictures with it). */
async function shownFile(root: string, rel: string): Promise<string> {
  const file = resolveEntry(root, rel);
  await ensureInside(root, file);
  const real = await fs.realpath(file);
  if (!(await fs.stat(real)).isFile()) throw invalid(rel);
  return real;
}

export const fsOps = {
  shownFile,
  /** Another program opens the page at `abs` for writing, or closes it. */
  holdOpen: (abs: string, held = true) => void (held ? heldOpen.add(fileId(abs)) : heldOpen.delete(fileId(abs))),
  readPage,
  lookAtPage,
  writePage,
  readFormat,
  writeFormat,
  enclosingVault,
  saveAttachment,
  saveToTrash,
  moveToTrash,
  listTree,
  ignoredFolders,
  searchText,
  pagesNaming,
  pagesLinking,
  openTasksOf,
  unusedIgnoreLines,
  createPage,
  duplicatePage,
  movePages,
  restorePages,
  readPages,
  readTrashPage,
  listTrash,
  trashContents,
  emptyTrash,
  readRootOrder,
  writeRecovery,
  listRecoveries,
  removeRecovery,
  trashRecovery,
  trashEdits,
  restoreRecovery,
  checkPagePath,
  ensureAskedFor,
  ensureWritable,
  atomicWrite,
  ...history,
};

/** A temp folder holding a test workspace, and next to it the folder lib.rs
 * would keep its recovery copies in (made with the first copy). */
const makeWorkspace: BrowserCommand<[files: Record<string, string>]> = async (_ctx, files) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-test-"));
  const root = path.join(base, "workspace");
  await writeTree(root, files);
  return { root, recoveryDir: path.join(base, "app-data", "recovery", "workspace") };
};

const removeWorkspace: BrowserCommand<[root: string]> = async (_ctx, root) => {
  const base = path.dirname(root);
  if (!base.startsWith(path.join(os.tmpdir(), "relievo-test-"))) throw new Error(`refusing to remove ${base}`);
  // A last write from the test can still be landing; retry instead of failing.
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
};

/** Bytes as base64 (exact) plus mtime with full precision. */
const fileSnapshot: BrowserCommand<[abs: string]> = async (_ctx, abs) => {
  const [bytes, stat] = await Promise.all([fs.readFile(abs), fs.stat(abs, { bigint: true })]);
  return { base64: bytes.toString("base64"), mtimeNs: stat.mtimeNs.toString(), ino: stat.ino.toString() };
};

const readText: BrowserCommand<[abs: string]> = async (_ctx, abs) => fs.readFile(abs, "utf8");

/** Writes a file as another program would, making its folder when missing. */
/** Another program renames a file. */
const renameFile: BrowserCommand<[from: string, to: string]> = (_ctx, from, to) => fs.rename(from, to);
const writeText: BrowserCommand<[abs: string, text: string]> = async (_ctx, abs, text) => {
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, text, "utf8");
};

const setMode: BrowserCommand<[abs: string, mode: number]> = async (_ctx, abs, mode) => {
  await fs.chmod(abs, mode);
};

/** Gives a file the time it was changed last, and made (ms). */
const setTimes: BrowserCommand<[abs: string, changed: number, made: number]> = (_ctx, abs, changed, made) =>
  setBorn(abs, new Date(made), new Date(changed), new Date(changed));

/** A folder's entry names, sorted. A missing folder is an error unless
 * `missingOk`, so a check for "nothing in X" can't pass because X moved. */
const listDir: BrowserCommand<[abs: string, options?: { missingOk?: boolean }]> = async (_ctx, abs, options) => {
  try {
    return (await fs.readdir(abs)).sort();
  } catch (e) {
    if (options?.missingOk && isNotFound(e)) return [];
    throw e;
  }
};

const workspaceTree: BrowserCommand<[root: string]> = (_ctx, root) => treePaths(root);

const readBase64: BrowserCommand<[abs: string]> = async (_ctx, abs) => (await fs.readFile(abs)).toString("base64");

/** What the app remembers of each open workspace (seen.rs). */
const seenIn = new Map<string, history.Seen>();
export function seenOf(root: string): history.Seen {
  let seen = seenIn.get(root);
  if (!seen) seenIn.set(root, (seen = new history.Seen(root)));
  return seen;
}

/** Commands that change pages run one at a time, as under the app's page lock. */
const turns = new Map<string, Promise<unknown>>();
export function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
  const run = (turns.get(root) ?? Promise.resolve()).then(work, work);
  const ended = run.then(() => undefined, () => undefined).then(() => void (turns.get(root) === ended && turns.delete(root)));
  turns.set(root, ended);
  return run;
}

/** The app opens the workspace anew: it remembers nothing of it. */
const forgetSeen: BrowserCommand<[root: string]> = async (_ctx, root) => void seenIn.delete(root);

const ipcReadPage: BrowserCommand<[root: string, rel: string]> = (_ctx, root, rel) =>
  toResult(async () => {
    const page = await readPage(root, rel);
    await inTurn(root, () => seenOf(root).read(rel, page.text));
    return page;
  });

const ipcLookAtPage: BrowserCommand<[root: string, rel: string, knownHash: string, waitedMs: number]> = (_ctx, root, rel, knownHash, waitedMs) =>
  toResult(async () => {
    const look = await lookAtPage(root, rel, knownHash, waitedMs);
    if (look.kind === "changed") await inTurn(root, () => seenOf(root).lookAgain(rel));
    return look;
  });

const ipcWritePage: BrowserCommand<
  [root: string, rel: string, text: string, expectedHash: string, keepMine: boolean, first: boolean]
> = (_ctx, root, rel, text, expectedHash, keepMine, first) =>
  toResult(() => inTurn(root, () => seenOf(root).write(rel, text, keepMine, () => writePage(root, rel, text, expectedHash, keepMine, TEST_STAMP, first))));

const ipcPageHistory: BrowserCommand<[root: string, rel: string]> = (_ctx, root, rel) => toResult(() => history.pageHistory(root, rel));
const ipcReadVersion: BrowserCommand<[root: string, rel: string, id: string]> = (_ctx, root, rel, id) => toResult(() => history.readVersion(root, rel, id));
const ipcKeepVersion: BrowserCommand<[root: string, rel: string, why: KeepWhy]> = (_ctx, root, rel, why) => toResult(() => inTurn(root, () => seenOf(root).keep(rel, why)));

const ipcSaveAttachment: BrowserCommand<[root: string, page: string, name: string, dataBase64: string]> = (
  _ctx,
  root,
  page,
  name,
  dataBase64,
) => toResult(() => saveAttachment(root, page, name, dataBase64));

const ipcCreatePage: BrowserCommand<[root: string, workspace: string, rel: string, text: string, writes: PageWrite[]]> = (_ctx, root, workspace, rel, text, writes) =>
  operated(root, [], () => createPage(root, workspace, rel, text, writes ?? []));

const ipcPagesNaming: BrowserCommand<[root: string, name: string, since: string | null]> = (_ctx, root, name, since) => toResult(() => pagesNaming(root, name, since));

const ipcDuplicatePage: BrowserCommand<[root: string, workspace: string, from: string, to: string, pages: PageWrite[], writes: PageWrite[]]> = (_ctx, root, workspace, from, to, pages, writes) =>
  operated(root, [], () => duplicatePage(root, workspace, from, to, pages, writes));

const ipcMovePages: BrowserCommand<[root: string, workspace: string, moves: PageMove[], writes: PageWrite[]]> = (
  _ctx,
  root,
  workspace,
  moves,
  writes,
) => operated(root, fromAndTo(moves), () => movePages(root, workspace, moves, writes));

const fromAndTo = (moves: readonly PageMove[]) => moves.map(({ from, to }): [string, string] => [from, to]);

/** A page operation, and what the app remembers after it (AppState::operate). */
const operated = <T>(root: string, moves: [string, string][] | ((done: T) => [string, string][]), run: () => Promise<T>) =>
  toResult(() => inTurn(root, () => seenOf(root).operate<T>(moves, run)));

const ipcRestorePages: BrowserCommand<[root: string, workspace: string, moves: PageMove[], writes: PageWrite[]]> = (
  _ctx,
  root,
  workspace,
  moves,
  writes,
) => operated(root, fromAndTo(moves), () => restorePages(root, workspace, moves, writes));

const ipcMoveToTrash: BrowserCommand<[root: string, workspace: string, paths: string[]]> = (_ctx, root, workspace, paths) =>
  operated<string>(root, (event) => paths.map((rel): [string, string] => [rel, `${event}/${rel}`]), () => moveToTrash(root, workspace, paths, TEST_DELETE_STAMP));

const ipcListTrash: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => listTrash(root));

const ipcTrashContents: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => trashContents(root));

/** `journal`: the file a kept journal would be (lib.rs passes the
 * workspace's in the app's data folder), or null. */
const ipcEmptyTrash: BrowserCommand<[root: string, workspace: string, entries: string[], journal: string | null]> = (
  _ctx,
  root,
  workspace,
  entries,
  journal,
) => toResult(() => emptyTrash(root, workspace, entries, journal));

const ipcReadRootOrder: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => readRootOrder(root));

const ipcReadPages: BrowserCommand<[root: string, rels: string[]]> = (_ctx, root, rels) => toResult(() => readPages(root, rels));

const ipcListTree: BrowserCommand<[root: string]> = (_ctx, root) =>
  toResult(async () => {
    const entries = await listTree(root);
    // (While something is being changed: at the next listing, as in the app.)
    if (!turns.has(root)) await inTurn(root, () => seenOf(root).lookAround()).catch(() => undefined);
    return entries;
  });

const ipcIgnoredFolders: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => ignoredFolders(root));

const ipcSearchText: BrowserCommand<[root: string, ask: TextAsk & { open?: OpenPage | null }]> = (_ctx, root, ask) => toResult(() => searchText(root, ask));

const ipcOpenTasks: BrowserCommand<[root: string, first: string | null, open: OpenPage | null]> = (_ctx, root, first, open) => toResult(() => openTasksOf(root, first, open));
const ipcPagesLinking: BrowserCommand<[root: string, names: string[], open: OpenPage | null]> = (_ctx, root, names, open) =>
  toResult(() => pagesLinking(root, names, open));

const ipcUnusedIgnoreLines: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => unusedIgnoreLines(root));

const ipcReadFormat: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => readFormat(root));

const ipcWriteFormat: BrowserCommand<[root: string, workspace: string]> = (_ctx, root, workspace) =>
  toResult(() => writeFormat(root, workspace));

/** The check lib.rs's decline_format makes before it remembers the "no"
 * (the bridge keeps the answers itself, as settings.rs does outside the
 * workspace). */
/** What lib.rs's decline_format and accept_format tell the history. */
const ipcKeepNone: BrowserCommand<[root: string, none: boolean]> = (_ctx, root, none) => toResult(async () => void history.keepNone(root, none));
const ipcEnsureAskedFor: BrowserCommand<[root: string, workspace: string]> = (_ctx, root, workspace) =>
  toResult(async () => ensureAskedFor(root, workspace));

/** version::ensure_writable, which pageops.rs runs before it looks for a kept
 * journal (the bridge fakes the journal; `src/test/workspace.ts`). */
const ipcEnsureWritable: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => ensureWritable(root));

const ipcWriteRecovery: BrowserCommand<
  [copies: string, id: string, rel: string, text: string, baseHash: string]
> = (_ctx, copies, id, rel, text, baseHash) => toResult(() => writeRecovery(copies, id, rel, text, baseHash));

const ipcListRecoveries: BrowserCommand<[root: string, copies: string]> = (_ctx, root, copies) =>
  toResult(() => listRecoveries(root, copies));

const ipcRemoveRecovery: BrowserCommand<[copies: string, id: string]> = (_ctx, copies, id) =>
  toResult(() => removeRecovery(copies, id));

const ipcTrashRecovery: BrowserCommand<[root: string, copies: string, id: string]> = (_ctx, root, copies, id) =>
  toResult(() => trashRecovery(root, copies, id, TEST_STAMP));

const ipcTrashEdits: BrowserCommand<[root: string, copies: string, id: string, rel: string, text: string]> = (
  _ctx,
  root,
  copies,
  id,
  rel,
  text,
) => toResult(() => trashEdits(root, copies, id, rel, text, TEST_STAMP));

const ipcRestoreRecovery: BrowserCommand<[root: string, copies: string, id: string]> = (_ctx, root, copies, id) =>
  operated(root, [], () => restoreRecovery(root, copies, id, TEST_STAMP, true));

/** Like vault::enclosing: the nearest folder above the workspace that holds
 * an `.obsidian` folder, by where the workspace really is. */
async function enclosingVault(root: string): Promise<string | null> {
  const real = await fs.realpath(root).catch(() => null);
  if (real === null) return null;
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    if (await isDirectory(path.join(dir, ".obsidian"))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

const ipcEnclosingVault: BrowserCommand<[root: string]> = (_ctx, root) => toResult(() => enclosingVault(root));

/** The real mouse, one step at a time, at page coordinates in the test's
 * frame: for what a test must see in the middle of a drag. */
const mouse: BrowserCommand<[action: "move" | "down" | "up", x?: number, y?: number]> = async (ctx, action, x = 0, y = 0) => {
  const { page, iframe } = ctx as unknown as {
    page: { mouse: { move(x: number, y: number): Promise<void>; down(): Promise<void>; up(): Promise<void> } };
    iframe: { owner(): { boundingBox(): Promise<{ x: number; y: number } | null> } };
  };
  if (action === "down") return page.mouse.down();
  if (action === "up") return page.mouse.up();
  const frame = await iframe.owner().boundingBox();
  return page.mouse.move((frame?.x ?? 0) + x, (frame?.y ?? 0) + y);
};

export const fsCommands = {
  mouse,
  ipcEnclosingVault,
  makeWorkspace,
  removeWorkspace,
  fileSnapshot,
  readText,
  writeText,
  renameFile,
  setMode,
  setTimes,
  listDir,
  workspaceTree,
  ipcReadPage,
  ipcLookAtPage,
  ipcWritePage,
  ipcPageHistory,
  ipcReadVersion,
  ipcKeepVersion,
  forgetSeen,
  ipcListTree,
  ipcIgnoredFolders,
  ipcSearchText,
  ipcPagesLinking,
  ipcOpenTasks,
  ipcUnusedIgnoreLines,
  ipcReadFormat,
  ipcWriteFormat,
  ipcKeepNone,
  ipcEnsureAskedFor,
  ipcEnsureWritable,
  ipcWriteRecovery,
  ipcListRecoveries,
  ipcRemoveRecovery,
  ipcTrashRecovery,
  ipcTrashEdits,
  ipcRestoreRecovery,
  ipcSaveAttachment,
  ipcCreatePage,
  ipcDuplicatePage,
  ipcPagesNaming,
  ipcMovePages,
  ipcRestorePages,
  ipcMoveToTrash,
  ipcListTrash,
  ipcTrashContents,
  ipcEmptyTrash,
  ipcReadRootOrder,
  ipcReadPages,
  readBase64,
};
