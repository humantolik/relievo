// The TypeScript copy of src-tauri/src/history.rs (earlier versions of pages,
// docs/history.md) and of what src-tauri/src/seen.rs remembers, for the WebKit
// tests and the headless app. test/contract/history.json keeps the first in
// step with Rust: change the table first, then Rust, then this copy.

import type { Dirent } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { KeepWhy, PageHistory } from "../src/lib/api.ts";
import { oddIn } from "../src/lib/characters.ts";
import { SIDECAR_DIR, TRASH_DIR } from "../src/lib/workspaceLayout.ts";
import { createDirInside, ensureWritable, fileNumber, findFile, isInside, pageFile, readPage, renameNew, resolvePage } from "./fs-commands.ts";
import { sha256 } from "./workspaceTree.ts";

const HISTORY_DIR = "history";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const EVERY = 15 * MINUTE;
const DRAFT = MINUTE;
const BUSY = 10;
const ALL = 7 * DAY;
const DAILY = 14 * DAY;
const WEEKLY = 90 * DAY;
const ALWAYS = 5;
const MOST_BYTES = 20 * 1024 * 1024;

/** A moment and the time zone it is told in, in minutes east of UTC. */
export interface Moment {
  ms: number;
  zone: number;
}

const two = (n: number) => String(n).padStart(2, "0");
const local = ({ ms, zone }: Moment) => new Date(ms + zone * MINUTE);
/** The day a moment falls on where it was told: days since 1970. */
const dayOf = (at: Moment) => Math.floor((at.ms + at.zone * MINUTE) / DAY);
/** Its week, from Monday (1 January 1970 was a Thursday). */
const weekOf = (at: Moment) => Math.floor((dayOf(at) + 3) / 7);

function stampOf(at: Moment): string {
  const t = local(at);
  const date = `${t.getUTCFullYear()}-${two(t.getUTCMonth() + 1)}-${two(t.getUTCDate())} ${two(t.getUTCHours())}.${two(t.getUTCMinutes())}.${two(t.getUTCSeconds())}`;
  const zone = Math.abs(at.zone);
  return `${date} ${at.zone < 0 ? "-" : "+"}${two(Math.floor(zone / 60))}${two(zone % 60)}`;
}

const STAMP = /^(\d{4})-(\d\d)-(\d\d) (\d\d)\.(\d\d)\.(\d\d) ([+-])(\d\d)(\d\d)/;
const STAMP_LENGTH = "2026-12-22 14.05.12 +0200".length;

/** The moment a file's name starts with. */
export function momentIn(name: string): Moment | null {
  const m = STAMP.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const zone = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  const at = { ms: Date.UTC(y, mo - 1, d, h, mi, s) - zone * MINUTE, zone };
  return stampOf(at) === m[0] ? at : null;
}

/** The clock, which a test can set. */
export const clock: { fixed: Moment | null } = { fixed: null };
export const now = (): Moment => clock.fixed ?? { ms: Date.now(), zone: -new Date().getTimezoneOffset() };

/** Like history::Why::words. */
function words(why: KeepWhy, by?: string | null): string {
  switch (why) {
    case "first":
      return "before editing";
    case "writing":
      return "while editing";
    case "left":
      return "after editing";
    case "outside": {
      const name = by ? program(by) : "";
      return name ? `before ${name} changed it` : "before it was changed outside";
    }
    case "accepted":
      return `before ${program(by ?? "") || "an agent"} changed it`;
    case "mine":
      return "before your version took its place";
    case "gone":
      return "before it was deleted outside";
    case "older":
      return "before an older version was taken back";
  }
}

/** Like history::program. */
function program(name: string): string {
  const odd = new Set(oddIn(name).map(({ code }) => String.fromCodePoint(parseInt(code.slice(2), 16))));
  const fit = Array.from(name, (c) => (/[\p{Cc}/\\:*?"<>|]/u.test(c) || odd.has(c) ? " " : c)).join("");
  const words = Array.from(fit.split(/\s+/u).filter(Boolean).join(" ")).slice(0, 60);
  while (Buffer.byteLength(words.join("")) > 120) words.pop();
  return words.join("").trimEnd();
}

const isWriting = (why: KeepWhy) => why === "first" || why === "writing" || why === "left";

interface Version {
  name: string;
  at: Moment;
}

function versionNamed(name: string): Version | null {
  const at = momentIn(name);
  return at && /^ .+\.md$/s.test(name.slice(STAMP_LENGTH)) ? { name, at } : null;
}

const whyOf = ({ name }: Version) => name.slice(STAMP_LENGTH + 1, -3).replace(/ (?:\(\d+\)|\d+)$/, "");

const there = (abs: string) =>
  fs.lstat(abs, { bigint: true }).then(
    (stat) => stat,
    () => null,
  );
const isFolder = (abs: string) =>
  fs.stat(abs).then(
    (stat) => stat.isDirectory(),
    () => false,
  );
const entriesOf = (dir: string) => fs.readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[]);

async function historyOf(root: string): Promise<string | null> {
  const dir = path.join(root, SIDECAR_DIR, HISTORY_DIR);
  return (await isFolder(dir)) && (await isInside(root, dir).catch(() => false)) ? dir : null;
}

async function folderOf(root: string, rel: string): Promise<string> {
  const page = resolvePage(root, rel);
  if (await fs.stat(path.dirname(page)).then(() => true, () => false)) await pageFile(root, page);
  return path.join(root, SIDECAR_DIR, HISTORY_DIR, ...rel.split("/"));
}

async function versionsIn(dir: string): Promise<Version[]> {
  const found = (await entriesOf(dir)).filter((d) => d.isFile()).flatMap((d) => versionNamed(d.name) ?? []);
  return found.sort((a, b) => a.at.ms - b.at.ms || Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
}

async function versionsOf(root: string, rel: string): Promise<Version[]> {
  const dir = await folderOf(root, rel);
  return (await historyOf(root)) ? versionsIn(dir) : [];
}

async function holds(dir: string, version: Version, text: Buffer): Promise<boolean> {
  const file = path.join(dir, version.name);
  return (await there(file))?.size === BigInt(text.length) && (await fs.readFile(file).then((bytes) => bytes.equals(text), () => false));
}

export async function keep(root: string, rel: string, text: Buffer | string, why: KeepWhy, by: string | null = null, when = now()): Promise<null> {
  await keepForNow(root, rel, text, why, by, when);
  return null;
}

const noneIn = new Set<string>();
/** Like history::keep_none. */
export function keepNone(root: string, none: boolean) {
  if (none) noneIn.add(root);
  else noneIn.delete(root);
}

/** Like history::keep_for_now; what it resolves to is Kept::take_back. */
export async function keepForNow(root: string, rel: string, text: Buffer | string, why: KeepWhy, by: string | null = null, when = now()): Promise<() => Promise<void>> {
  await ensureWritable(root);
  const bytes = Buffer.from(text as string);
  const nothing = async () => undefined;
  if (bytes.length === 0 || noneIn.has(root)) return folderOf(root, rel).then(() => nothing);
  const dir = await folderOf(root, rel);
  const versions = await versionsOf(root, rel);
  const at = after(versions, when);
  for (let i = versions.length - 1; i >= 0; i--) {
    if (!(await holds(dir, versions[i], bytes))) continue;
    if (i + 1 === versions.length && isWriting(why)) return nothing;
    const old = path.join(dir, versions[i].name);
    const file = await place(dir, words(why, by), at, (to) => renameNew(old, to)).catch(() => null);
    if (file !== null) return () => renameNew(file, old).catch(() => undefined);
    break;
  }
  const made: string[] = [];
  for (let at = dir; !(await there(at)); at = path.dirname(at)) made.push(at);
  await createDirInside(root, dir);
  const file = await place(dir, words(why, by), at, (to) => writeNew(to, bytes));
  await clean(dir, at);
  return async () => {
    await fs.unlink(file).catch(() => undefined);
    for (const dir of made) await fs.rmdir(dir).catch(() => undefined);
  };
}

/** Like history::after. */
function after(versions: readonly Version[], at: Moment): Moment {
  const newest = versions[versions.length - 1]?.at.ms;
  const ahead = newest === undefined ? NaN : newest - at.ms;
  return ahead >= -1000 && ahead < MINUTE ? { ms: newest + 1000, zone: at.zone } : at;
}

/** (Not flushed to disk, as Rust does: the tests' disk is never pulled out.) */
const writeNew = (to: string, data: Buffer | string) => fs.writeFile(to, data, { flag: "wx" });

async function place(dir: string, why: string, at: Moment, put: (to: string) => Promise<unknown>): Promise<string> {
  for (let n = 1; ; n++) {
    const to = path.join(dir, `${stampOf(at)} ${why}${n === 1 ? "" : ` (${n})`}.md`);
    if (await there(to)) continue;
    await put(to);
    return to;
  }
}

/** Like history::before_save. */
export async function beforeSave(root: string, rel: string, text: Buffer, first: boolean, at = now()) {
  if (!first) {
    const last = (await versionsOf(root, rel)).at(-1)?.at.ms;
    if (!isDue(last ?? (await fs.stat(path.join(root, rel))).birthtimeMs, at)) return;
  }
  await keep(root, rel, text, first ? "first" : "writing", null, at);
}

function isDue(last: number | undefined, at: Moment): boolean {
  if (last === undefined) return true;
  const age = at.ms - last;
  return age >= EVERY || age < -MINUTE;
}

/** Like history::before_outside. `stood`: in ms. */
export async function beforeOutside(root: string, rel: string, text: string, by: string | null, stood: number | null, at = now()) {
  if (stood !== null) {
    const versions = await versionsOf(root, rel);
    if ((stood < DRAFT || versions.filter((v) => at.ms - v.at.ms < 60 * MINUTE).length >= BUSY) && !isDue(versions.at(-1)?.at.ms, at)) return;
  }
  await keep(root, rel, text, "outside", by, at);
}

export async function keepPage(root: string, rel: string, why: KeepWhy, by: string | null = null): Promise<null> {
  await ensureWritable(root);
  return keep(root, rel, await fs.readFile(await pageFile(root, resolvePage(root, rel))), why, by);
}

// --- Looking ---------------------------------------------------------------------

export async function pageHistory(root: string, rel: string): Promise<PageHistory> {
  const dir = await folderOf(root, rel);
  const history = await historyOf(root);
  if (!history) return { versions: [], moves: [] };
  const page = await fs.readFile(resolvePage(root, rel)).catch(() => null);
  const versions = await versionsIn(dir);
  const moves = versions.length > 0 ? await movesSince(history, rel, versions[0].at.ms) : [];
  const listed: PageHistory["versions"] = [];
  for (const v of versions.reverse()) listed.push({ id: v.name, at: v.at.ms, why: whyOf(v), ...(page && (await holds(dir, v, page)) && { same: true }) });
  return { versions: listed, moves };
}

type Pairs = [from: string, to: string][];

/** Like history::moves_since. */
async function movesSince(history: string, rel: string, since: number): Promise<PageHistory["moves"]> {
  const written: { at: number; moves?: Pairs; copies?: Pairs }[] = [];
  for (const { at, file } of await movesFiles(history)) {
    if (at.ms < since) continue;
    try {
      const { moves, copies } = JSON.parse(await fs.readFile(file, "utf8")) as { moves?: Pairs; copies?: Pairs };
      if ([moves ?? [], copies ?? []].every(Array.isArray)) written.push({ at: at.ms, moves, copies });
    } catch {
      // Not the app's, or damaged.
    }
  }
  let page = rel;
  const out: PageHistory["moves"] = [];
  for (const { at, moves = [], copies = [] } of written.sort((a, b) => a.at - b.at).reverse()) {
    for (const [list, always] of [[copies, false], [moves, true]] as const) {
      const move = list.find(([, to]) => page === to || page.startsWith(`${to}/`));
      if ((always && list.length > 0) || move) out.push({ at, moves: list });
      if (move) page = move[0] + page.slice(move[1].length);
    }
  }
  return out.reverse();
}

async function movesFiles(history: string): Promise<{ at: Moment; file: string }[]> {
  return (await entriesOf(history)).flatMap((d) => {
    const at = d.isFile() && /^ moves.*\.json$/s.test(d.name.slice(STAMP_LENGTH)) ? momentIn(d.name) : null;
    return at ? [{ at, file: path.join(history, d.name) }] : [];
  });
}

export async function readVersion(root: string, rel: string, id: string): Promise<{ text: string; hash: string }> {
  const noVersion = { kind: "invalidPath", message: `not a version: ${id}` };
  if (id.includes("/") || !versionNamed(id)) throw noVersion;
  const file = path.join(await folderOf(root, rel), id);
  const stat = await there(file);
  if (!stat) throw { kind: "notFound", path: id };
  if (!stat.isFile() || !(await historyOf(root))) throw noVersion;
  const bytes = await fs.readFile(file);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw { kind: "notUtf8" };
  return { text, hash: sha256(bytes) };
}

// --- Following -------------------------------------------------------------------

export async function follow(root: string, moves: readonly (readonly [from: string, to: string])[], at = now()): Promise<null> {
  const history = await historyOf(root);
  if (!history || !(await ensureWritable(root).then(() => true, () => false))) return null;
  const noted: [string, string][] = [];
  let ms = at.ms;
  for (const [from, to] of moves) {
    if (!(await bringPage(root, history, from, to))) continue;
    // (One kept a second ahead, as the page was left for the move.)
    ms = Math.max(ms, (await versionsIn(path.join(history, to))).at(-1)?.at.ms ?? 0);
    const [a, b] = [outOfTrash(from), outOfTrash(to)];
    if (a !== b && !noted.some(([from, to]) => from === a && to === b)) noted.push([a, b]);
  }
  await note(history, { moves: noted }, { ms, zone: at.zone });
  return null;
}

/** Like history::copy. */
export async function copy(root: string, copies: Pairs, at = now()): Promise<null> {
  const history = await historyOf(root);
  if (!history || !(await ensureWritable(root).then(() => true, () => false))) return null;
  let any = false;
  for (const [from, to] of copies) if (isPlain(from) && isPlain(to)) any = (await copyVersions(root, path.join(history, from), path.join(history, to))) || any;
  if (any) await note(history, { copies }, at);
  return null;
}

async function copyVersions(root: string, from: string, to: string): Promise<boolean> {
  let any = false;
  for (const d of await entriesOf(from)) {
    const target = path.join(to, d.name);
    if (d.isDirectory()) any = (await copyVersions(root, path.join(from, d.name), target)) || any;
    else if (d.isFile() && versionNamed(d.name) && !(await there(target))) {
      await createDirInside(root, to);
      await fs.copyFile(path.join(from, d.name), target);
      any = true;
    }
  }
  return any;
}

/** Like history::follow_outside. */
export async function followOutside(root: string, pages: readonly (readonly [from: string, to: string])[], at = now()): Promise<null> {
  const history = await historyOf(root);
  if (!history || !(await ensureWritable(root).then(() => true, () => false))) return null;
  const noted = new Map<string, [string, string]>();
  for (const [from, to] of pages) {
    if (!(await bringPage(root, history, from, to))) continue;
    const whole = await highestMoved(root, from, to);
    noted.set(whole.join("\0"), whole);
  }
  await note(history, { moves: [...noted.values()] }, at);
  return null;
}

async function highestMoved(root: string, from: string, to: string): Promise<[string, string]> {
  const [old, now] = [path.posix.dirname(from), path.posix.dirname(to)];
  if (old === "." || now === "." || old === now || path.posix.basename(from) !== path.posix.basename(to)) return [from, to];
  const [a, b] = [await there(path.join(root, old)), await there(path.join(root, now))];
  if (a && b && (a.dev !== b.dev || a.ino !== b.ino)) return [from, to];
  return highestMoved(root, old, now);
}

async function bringPage(root: string, history: string, from: string, to: string): Promise<boolean> {
  if (!isPlain(from) || !isPlain(to)) return false;
  await bring(root, path.join(history, from), path.join(history, to));
  await removeEmptied(history, path.dirname(path.join(history, from)));
  return true;
}

const isPlain = (rel: string) => rel !== "" && rel.split("/").every((part) => part !== "" && part !== "." && part !== "..");

async function note(history: string, moved: { moves: Pairs } | { copies: Pairs }, at: Moment) {
  for (let n = 1; Object.values(moved).flat().length > 0; n++) {
    const file = path.join(history, `${stampOf(at)} moves${n === 1 ? "" : ` (${n})`}.json`);
    if (await there(file)) continue;
    await writeNew(file, `${JSON.stringify(moved)}\n`).catch(() => undefined);
    return;
  }
}

/** Like history::out_of_trash. */
function outOfTrash(rel: string): string {
  if (!rel.startsWith(`${TRASH_DIR}/`)) return rel;
  const [, , ...place] = rel.split("/");
  return place.length > 0 ? place.join("/") : rel;
}

async function bring(root: string, from: string, to: string) {
  const own = await there(from);
  if (!own) return;
  const taken = await there(to);
  if (!taken || (taken.dev === own.dev && taken.ino === own.ino)) {
    await createDirInside(root, path.dirname(to)).then(() => fs.rename(from, to)).catch(() => undefined);
    return;
  }
  if (own.isDirectory() && taken.isDirectory()) {
    for (const d of await entriesOf(from)) await bring(root, path.join(from, d.name), path.join(to, d.name));
    await fs.rmdir(from).catch(() => undefined);
    return;
  }
  const stem = to.replace(/\.md$/, "");
  for (let n = 2; n < 100; n++) if (await renameNew(from, `${stem} (${n}).md`).then(() => true, () => false)) return;
}

async function removeEmptied(history: string, dir: string) {
  for (let at = dir; at.startsWith(history + path.sep); at = path.dirname(at)) {
    if ((await fs.rmdir(at).then(() => false, () => true)) && (await there(at))) return;
  }
}

/** Like history::forget_trashed. */
export async function forgetTrashed(root: string, name: string) {
  const history = await historyOf(root);
  if (!history) return;
  const trash = path.join(history, TRASH_DIR);
  if (!(await isInside(root, trash).catch(() => false))) return;
  await fs.rm(path.join(trash, name), { recursive: true, force: true }).catch(() => undefined);
  await removeEmptied(history, trash);
}

// --- Cleaning --------------------------------------------------------------------

export async function cleanAll(root: string, at = now()): Promise<null> {
  await ensureWritable(root);
  const history = await historyOf(root);
  if (!history) return null;
  let oldest = Infinity;
  const folders = [history];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    for (const d of await entriesOf(dir)) if (d.isDirectory()) folders.push(path.join(dir, d.name));
    if (dir !== history) oldest = Math.min(oldest, await clean(dir, at));
  }
  for (const moves of await movesFiles(history)) if (moves.at.ms < oldest) await fs.unlink(moves.file).catch(() => undefined);
  return null;
}

/** The moment of the oldest version left. */
async function clean(dir: string, at: Moment): Promise<number> {
  const versions = await versionsIn(dir);
  const sizes = await Promise.all(versions.map((v) => fs.lstat(path.join(dir, v.name)).then((stat) => stat.size, () => 0)));
  const gone = tooOld(versions.map((v) => v.at), sizes, at);
  for (const i of gone) await fs.unlink(path.join(dir, versions[i].name)).catch(() => undefined);
  return versions.find((_, i) => !gone.has(i))?.at.ms ?? Infinity;
}

function tooOld(at: readonly Moment[], sizes: readonly number[], when: Moment): Set<number> {
  const gone = new Set<number>();
  const mayGo = Math.max(0, at.length - ALWAYS);
  const differs = (of: (at: Moment) => number, i: number, j: number) => j < 0 || of(at[j]) !== of(at[i]);
  for (let i = 0; i < mayGo; i++) {
    const age = when.ms - at[i].ms;
    const stays = age < ALL || (age < DAILY && (differs(dayOf, i, i - 1) || differs(dayOf, i, i + 1))) || (age < WEEKLY && differs(weekOf, i, i + 1));
    if (!stays) gone.add(i);
  }
  let bytes = sizes.reduce((sum, size, i) => (gone.has(i) ? sum : sum + size), 0);
  for (let i = 0; i < mayGo; i++) {
    if (bytes > MOST_BYTES && !gone.has(i)) {
      gone.add(i);
      bytes -= sizes[i];
    }
  }
  return gone;
}

// --- What the app remembers of its pages (seen.rs and lib.rs) ----------------------

interface SeenPage {
  text: string;
  /** Since when it is another program's text. */
  outside: number | null;
  file: string | null;
  /** Its file's stamp when it was read; null: it is read again at the next look. */
  stamp: string | null;
}

type Moves = readonly (readonly [from: string, to: string])[];
type Failure = { kind?: string; message?: string; deleted?: boolean };

/** The texts of one open notebook's pages, as the app last read or saved them,
 * and what it does when another program replaced one. */
export class Seen {
  #pages = new Map<string, SeenPage>();
  #trouble: { why: string | null } | null = null;

  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** AppState::read_page, after it read `text`. */
  async read(rel: string, text: string) {
    const known = this.#pages.get(rel);
    if (known && known.text !== text) return this.lookAgain(rel);
    await this.#put(rel, text, null, known?.outside ?? null);
  }

  /** Seen::look_again: what a watcher would tell the app of (docs/history.md). */
  async lookAgain(rel: string) {
    const known = this.#pages.get(rel);
    if (!known) return;
    const stamp = await this.#stamp(rel);
    let text: string;
    try {
      text = (await readPage(this.root, rel)).text;
    } catch (e) {
      if ((e as Failure).kind !== "notUtf8") return;
      this.#pages.delete(rel);
      return this.#kept(beforeOutside(this.root, rel, known.text, null, null));
    }
    if (this.#pages.get(rel) !== known) return;
    if (text === known.text) return void (known.stamp = stamp);
    await this.#put(rel, text, stamp, Date.now());
    await this.#kept(beforeOutside(this.root, rel, known.text, null, known.outside === null ? null : Date.now() - known.outside));
  }

  /** Seen::look_at_all. */
  async lookAtAll() {
    for (const rel of await this.#changed()) await this.lookAgain(rel);
  }

  /** AppState::write_page: `save` writes `text` over the page. */
  async write<T extends { historyFailed?: string }>(rel: string, text: string, keepMine: boolean, save: () => Promise<T>): Promise<T> {
    const lookOutside = async () => ((await there(path.join(this.root, rel))) ? this.lookAgain(rel) : this.#deletedOutside(rel));
    if (keepMine) await lookOutside();
    let written: T;
    try {
      written = await save();
    } catch (e) {
      if ((e as Failure).kind === "conflict") await lookOutside();
      throw e;
    }
    await this.#put(rel, text, null, null);
    const { historyFailed, ...rest } = written;
    await this.#kept(historyFailed === undefined ? Promise.resolve() : Promise.reject({ kind: "io", message: historyFailed }));
    const trouble = this.takeTrouble();
    return (trouble === null ? rest : { ...rest, historyFailed: trouble }) as T;
  }

  /** AppState::keep_version. */
  async keep(rel: string, why: KeepWhy): Promise<string | null> {
    await this.lookAgain(rel);
    let failed: string | null = null;
    if ((await there(path.join(this.root, rel))) !== null) {
      const outcome = keepPage(this.root, rel, why);
      failed = await outcome.then(() => null, (e: Failure) => e.message ?? String(e.kind));
      await this.#kept(outcome);
    }
    const untold = this.takeTrouble();
    return why === "older" ? failed : untold;
  }

  /** AppState::operate; `moves`: what it moved, or how to tell from what it
   * resolved to. */
  async operate<T>(moves: Moves | ((done: T) => Moves), work: () => Promise<T>): Promise<T> {
    await this.lookAtAll();
    try {
      const done = await work();
      this.#moved(typeof moves === "function" ? moves(done) : moves);
      return done;
    } finally {
      for (const rel of await this.#changed()) {
        const stamp = await this.#stamp(rel);
        const page = await readPage(this.root, rel).catch(() => null);
        if (page) await this.#put(rel, page.text, stamp, null);
      }
    }
  }

  #moved(moves: Moves) {
    for (const [from, to] of moves) {
      for (const [rel, page] of [...this.#pages]) {
        if (rel !== from && !rel.startsWith(`${from}/`)) continue;
        this.#pages.delete(rel);
        this.#pages.set(to + rel.slice(from.length), page);
      }
    }
  }

  /** AppState::look_around, run after every listing. (Rust also follows pages
   * renamed outside that it only listed.) */
  async lookAround() {
    const moves: [string, string][] = [];
    for (const [rel, page] of [...this.#pages]) {
      if (await there(path.join(this.root, rel))) continue;
      const now = page.file === null || rel.startsWith(".") ? null : await findFile(this.root, page.file);
      if (now !== null) moves.push([rel, now]);
      else if (rel.startsWith(".")) this.#pages.delete(rel);
      else await this.#deletedOutside(rel);
    }
    if (moves.length > 0) {
      await followOutside(this.root, moves);
      this.#moved(moves);
    }
    await this.lookAtAll();
  }

  takeTrouble(): string | null {
    const why = this.#trouble?.why ?? null;
    if (this.#trouble) this.#trouble.why = null;
    return why;
  }

  async #deletedOutside(rel: string) {
    const known = this.#pages.get(rel);
    this.#pages.delete(rel);
    if (known) await this.#kept(keep(this.root, rel, known.text, "gone"));
  }

  async #put(rel: string, text: string, stamp: string | null, outside: number | null) {
    const stat = await there(path.join(this.root, rel));
    this.#pages.set(rel, { text, outside, file: stat?.isFile() ? fileNumber(stat) : null, stamp });
  }

  async #stamp(rel: string): Promise<string | null> {
    const stat = await fs.stat(path.join(this.root, rel), { bigint: true }).catch(() => null);
    return stat?.isFile() ? [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].join(" ") : null;
  }

  /** The pages whose files aren't known to be what they were. */
  async #changed(): Promise<string[]> {
    const changed: string[] = [];
    for (const [rel, page] of [...this.#pages]) {
      if (rel.startsWith(".")) continue;
      const now = await this.#stamp(rel);
      if (now !== null && now !== page.stamp) changed.push(rel);
    }
    return changed;
  }

  async #kept(outcome: Promise<unknown>) {
    await outcome.catch((e: Failure) => {
      if (e.kind !== "readOnly" && e.kind !== "ignored") this.#trouble ??= { why: e.message ?? String(e.kind) };
    });
  }
}
