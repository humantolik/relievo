// A copy of src-tauri/src/proposals.rs, the window's side of it, for the tests
// that run without Rust: proposals_list, proposal_show, proposal_accept and
// proposal_reject on real files. test/contract/fs-contract.json ("proposals:
// …") holds the two to the same behavior. The connector's side (`propose`) is
// never copied: its tests run the real engine (test/mcp/).

import { createHash } from "node:crypto";
import { existsSync, promises as fs, readdirSync } from "node:fs";
import path from "node:path";
import type { PageFile, PageMove, PageWrite, WrittenPage } from "../src/lib/api.ts";
import { sameName } from "../src/lib/fileNames.ts";
import type { TreeEntry } from "../src/lib/pageTree.ts";
import { chosenText } from "../src/lib/pieces.ts";
import { concernsOf, planFits, sumOf } from "../src/lib/planCheck.ts";
import type { AcceptPart } from "../src/lib/proposals.ts";
import { askedOf, type AcceptedProposal, type ListedProposals, type PageEnd, type Proposal, type ProposalState, type ProposalSummary, type ProposedChange, type ShownProposal } from "../src/lib/proposalView.ts";
import { fsOps } from "./fs-commands.ts";

const FORMAT = 2;
const MOST_DECIDED = 200;
const MOST_REPLACED = 20;
const [DAYS_OUTDATED, DAYS] = [30, 90];
const DECISION = ".decision.json";
const BEFORE = ".before.md";
const TEXT = ".text.md";

/** `<id>.json`: a proposal with the hashes of its texts in their place. */
type Facts = Omit<Proposal, "before" | "text" | "textsGone"> & { text?: string } & Pick<Extract<Proposal, { kind: "page" }>, "version" | "to">;
interface Texts {
  before: string;
  text?: string;
}

interface Decision {
  format: number;
  decision: "accepted" | "rejected";
  at: string;
  page?: string;
  version?: string;
  makes?: { path: string; version?: string }[];
  done: boolean;
  missed?: string[];
  left?: boolean;
  refused?: ProposalSummary["refused"];
}

/** Where a notebook's proposals are, and its journal of an operation that stopped. */
export interface Store {
  folder: string;
  journal: string;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const refused = (why: string) => ({ kind: "proposal", why });
const notFound = (id: string) => ({ kind: "notFound", path: id });
const unreadable = (id: string, why: unknown) => ({ kind: "io", message: `the proposal ${id} can't be read: ${String(why)}` });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const maybeText = (v: unknown): v is string | undefined => v === undefined || isText(v);
const isThere = (file: string) => fs.lstat(file).then(() => true, () => false);

/** The bytes of a real file of the folder; null when there is none. */
async function readFile(file: string): Promise<Buffer | null> {
  const stat = await fs.lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
  if (stat === null) return null;
  if (!stat.isFile()) throw new Error("not a file");
  return fs.readFile(file);
}

function isFacts(v: unknown, id: string): v is Facts {
  if (!isObject(v) || v.format !== FORMAT || v.id !== id || ![v.made, v.by, v.client, v.why, v.page].every(isText) || !(v.replaces === undefined || (Array.isArray(v.replaces) && v.replaces.every(isText)))) return false;
  if (v.kind === "new") return isText(v.text) && maybeText(v.name);
  return v.kind === "page" && isText(v.version) && maybeText(v.text) && maybeText(v.to) && maybeText(v.name);
}

async function load(folder: string, id: string): Promise<{ proposal: Facts; seen: string }> {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) throw notFound(id);
  const bytes = await readFile(path.join(folder, `${id}.json`)).catch((e) => Promise.reject(unreadable(id, e)));
  if (bytes === null) throw notFound(id);
  let proposal: unknown;
  try {
    proposal = JSON.parse(bytes.toString("utf8"));
  } catch (e) {
    throw unreadable(id, e);
  }
  if (!isFacts(proposal, id)) throw unreadable(id, "its form");
  fsOps.checkPagePath(proposal.page);
  fsOps.checkPagePath(pageAfter(proposal));
  return { proposal, seen: sha256(bytes) };
}

/** A proposal's texts, as its file names them; null once they are gone. */
async function textsOf(folder: string, p: Facts): Promise<Texts | null> {
  const read = async (end: string, hash: string) => {
    const bytes = await readFile(path.join(folder, `${p.id}${end}`)).catch((e) => Promise.reject(unreadable(p.id, e)));
    if (bytes !== null && sha256(bytes) !== hash) throw unreadable(p.id, "its text isn't the one it was made with");
    return bytes === null ? null : bytes.toString("utf8");
  };
  const before = p.kind === "page" ? await read(BEFORE, p.version) : "";
  if (before === null) return null;
  if (p.text === undefined) return { before };
  const text = await read(TEXT, p.text);
  return text === null ? null : { before, text };
}

async function hasTexts(folder: string, p: Facts): Promise<boolean> {
  const ends = [...(p.kind === "page" ? [BEFORE] : []), ...(p.text === undefined ? [] : [TEXT])];
  return (await Promise.all(ends.map((end) => isThere(path.join(folder, `${p.id}${end}`))))).every(Boolean);
}

/** A proposal with its texts in it, or, once they are gone, with `textsGone`. */
function whole({ text: _, ...facts }: Facts, texts: Texts | null): Proposal {
  if (texts === null) return { ...facts, textsGone: true } as Proposal;
  return { ...facts, ...(facts.kind === "page" ? { before: texts.before } : {}), ...(texts.text === undefined ? {} : { text: texts.text }) } as Proposal;
}

async function loadDecision(folder: string, id: string): Promise<Decision | null> {
  const bytes = await readFile(path.join(folder, `${id}${DECISION}`)).catch((e) => Promise.reject(unreadable(id, e)));
  if (bytes === null) return null;
  let d: unknown;
  try {
    d = JSON.parse(bytes.toString("utf8"));
  } catch (e) {
    throw unreadable(id, e);
  }
  const ok = isObject(d) && (d.decision === "accepted" || d.decision === "rejected") && isText(d.at) && typeof d.done === "boolean" && maybeText(d.page) && maybeText(d.version);
  if (!ok) throw unreadable(id, "what was decided");
  return d as unknown as Decision;
}

const pageAfter = (p: Facts) => (p.kind === "page" ? (p.to ?? p.page) : p.page);
const hashAt = (root: string, rel: string) => fsOps.readPage(root, rel).then((page) => page.hash, () => null);

interface Kept {
  proposal: Facts;
  decision: Decision | null;
  replaced: boolean;
}

/** Whose the journal is: null when there is none, "" for another operation's. */
type JournalOf = null | "unknown" | { proposal: string };
async function journalOf(file: string): Promise<JournalOf> {
  if (!(await isThere(file))) return null;
  try {
    const { proposal } = JSON.parse(await fs.readFile(file, "utf8")) as { proposal?: string };
    return { proposal: proposal ?? "" };
  } catch {
    return "unknown";
  }
}

/** Whether all an accept makes is there, under the very names it gives. */
async function wasMade(root: string, { makes = [] }: Decision): Promise<boolean> {
  for (const made of makes) {
    if (!(await isSpelled(root, made.path))) return false;
    if (made.version !== undefined && (await pageNow(root, made.path).catch(() => null))?.hash !== made.version) return false;
  }
  return makes.length > 0;
}

/** Whether the page or the folder a new page goes into is there under another
 * spelling (proposals.rs `is_spelled_otherwise`). */
async function isSpelledOtherwise(root: string, page: string): Promise<boolean> {
  if (!page.includes("/")) return false;
  const above = page.slice(0, page.lastIndexOf("/"));
  let there = false;
  for (const rel of [above, `${above}.md`]) {
    if (!(await isThere(path.join(root, rel)))) continue;
    if (await isSpelled(root, rel)) return false;
    there = true;
  }
  return there;
}

async function isSpelled(root: string, rel: string): Promise<boolean> {
  let dir = root;
  for (const name of rel.split("/")) {
    if (!(await fs.readdir(dir).catch((): string[] => [])).includes(name)) return false;
    dir = path.join(dir, name);
  }
  return true;
}

async function settle(root: string, store: Store, journal: JournalOf, kept: Kept) {
  const { decision } = kept;
  if (!decision || decision.done || (await stateOf(root, kept, journal)).state !== "accepted") return;
  decision.done = true;
  delete decision.makes;
  await decide(store.folder, kept.proposal.id, decision).catch(() => undefined);
}

async function stateOf(root: string, { proposal, decision, replaced }: Kept, journal: JournalOf): Promise<{ state: ProposalState; decided?: string }> {
  if (decision?.decision === "rejected") return { state: "rejected", decided: decision.at };
  if (decision) {
    const begun = !decision.done || decision.left === true;
    if (begun && journal !== null && (journal === "unknown" || journal.proposal === proposal.id)) return { state: "unfinished", decided: decision.at };
    if (decision.left || (decision.missed ?? []).length > 0) return { state: "partly", decided: decision.at };
    if (decision.done || (await wasMade(root, decision))) return { state: "accepted", decided: decision.at };
  }
  if (replaced) return { state: "replaced" };
  // (Under that very name: see proposals.rs.)
  const stands =
    proposal.kind === "page"
      ? (await hashAt(root, proposal.page)) === proposal.version && (await isSpelled(root, proposal.page))
      : !(await isThere(path.join(root, proposal.page))) && !(await isSpelledOtherwise(root, proposal.page));
  return { state: stands ? "waiting" : "outdated" };
}

async function all(folder: string): Promise<{ found: Kept[]; broken: string[] }> {
  const names = await fs.readdir(folder).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const found: Kept[] = [];
  const broken: string[] = [];
  for (const name of names) {
    if (name.startsWith(".") || [DECISION, BEFORE, TEXT].some((end) => name.endsWith(end))) continue;
    try {
      if (!name.endsWith(".json")) throw new Error("no proposal");
      const id = name.slice(0, -".json".length);
      found.push({ proposal: (await load(folder, id)).proposal, decision: await loadDecision(folder, id), replaced: false });
    } catch {
      broken.push(name);
    }
  }
  const gone = new Set(found.flatMap(({ proposal: p }) => (p.replaces ?? []).map((old) => `${old}\n${p.client}`)));
  for (const one of found) one.replaced = gone.has(`${one.proposal.id}\n${one.proposal.client}`) || (one.decision === null && !(await hasTexts(folder, one.proposal)));
  const key = ({ proposal }: { proposal: Facts }) => `${proposal.made}\n${proposal.id}`;
  found.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return { found, broken: broken.sort() };
}

async function one(root: string, store: Store, journal: JournalOf, id: string): Promise<Kept & { seen: string }> {
  const { folder } = store;
  const loaded = await load(folder, id);
  const decision = await loadDecision(folder, id);
  const { found } = await all(folder);
  const kept = { ...loaded, decision, replaced: found.some((k) => k.proposal.id === id && k.replaced) };
  await settle(root, store, journal, kept);
  return kept;
}

async function ensureUndecided(root: string, journal: JournalOf, kept: Kept) {
  const { state } = await stateOf(root, kept, journal);
  if (state === "unfinished") throw { kind: "unfinished" };
  if (state === "accepted" || state === "partly" || state === "rejected") throw refused("decided");
  if (state === "replaced") throw refused("replaced");
}

async function list(root: string, store: Store): Promise<ListedProposals> {
  const { found, broken } = await all(store.folder);
  const journal = await journalOf(store.journal);
  const proposals: ProposalSummary[] = [];
  for (const kept of found) {
    await settle(root, store, journal, kept);
    const p = kept.proposal;
    const { id, made, by, client, why, kind, page } = p;
    const change = { ...(p.to === undefined ? {} : { to: p.to }), ...(p.name === undefined ? {} : { name: p.name }) };
    const state = await stateOf(root, kept, journal);
    const missed = state.state === "partly" && kept.decision?.missed?.length ? { missed: kept.decision.missed } : {};
    const left = ["accepted", "partly", "unfinished"].includes(state.state) && kept.decision?.refused ? { refused: kept.decision.refused } : {};
    proposals.push({ id, ...state, made, by, client, why, kind, page, text: p.text !== undefined, ...change, ...missed, ...left });
  }
  return { proposals, unreadable: broken };
}

async function show(root: string, store: Store, id: string): Promise<ShownProposal> {
  const journal = await journalOf(store.journal);
  const kept = await one(root, store, journal, id);
  const state = await stateOf(root, kept, journal);
  const open = state.state === "waiting" || state.state === "outdated";
  const look = open ? await lookOver(root, kept.proposal) : null;
  const follows = look && look.follows.length > 0 ? { follows: look.follows.map(({ page }) => page) } : {};
  return { proposal: whole(kept.proposal, await textsOf(store.folder, kept.proposal)), ...state, seen: kept.seen, ...(look ? { notebook: look.mark, ...follows, wayBack: true } : {}) };
}

/** What a plan is worked out from, as one hash, and the pages it has to answer for,
 * each with the sum of its text (proposals.rs `look_over`). */
async function lookOver(root: string, p: Facts | ProposedChange): Promise<{ mark: string; follows: PageEnd[] }> {
  const follows: PageEnd[] = [];
  const lines: string[] = [];
  const add = (what: string, at: string, says: string | null) => void lines.push(JSON.stringify([what, at, says]));
  const pages: string[] = [];
  const shortcuts = new Set<string>();
  const collect = (entries: readonly TreeEntry[], above: string) => {
    for (const e of entries) {
      const at = `${above}${e.path}`;
      if (e.kind === "dir") add("folder", at, null);
      else if (e.shortcut === undefined) add("file", at, null);
      else add("shortcut", at, e.shortcut);
      if (e.kind !== "dir" && /.\.md$/i.test(e.name) && e.shortcut !== null) pages.push(at);
      if (e.shortcut !== undefined) shortcuts.add(at);
      collect(e.children ?? [], above);
    }
  };
  add("rules", "", await fs.readFile(path.join(root, ".notebookignore")).then(sha256, () => null));
  const files: string[] = [];
  const filesIn = (entries: readonly TreeEntry[]) => entries.forEach((e) => (e.kind === "dir" ? filesIn(e.children ?? []) : void files.push(e.path)));
  const tree = await fsOps.listTree(root);
  collect(tree, "");
  filesIn(tree);
  const concerns = concernsOf({ page: p.page, isNew: p.kind === "new", ...(p.kind === "page" && p.to !== undefined ? { to: p.to } : {}), ...(p.name === undefined ? {} : { name: p.name }) }, files);
  const lookAt = (page: string, text: string | undefined) => {
    if (text !== undefined && concerns?.(page, text)) follows.push({ page, sum: sumOf(text) });
  };
  if (p.kind === "new" || p.to !== undefined || p.name !== undefined) {
    const order = await fsOps.readRootOrder(root).catch(() => null);
    lookAt(".notebook-root.md", order?.text);
    add("order", "", order?.hash ?? null);
    for (const event of await fsOps.listTrash(root)) {
      add("event", event.folder, event.deleted === undefined ? null : JSON.stringify(event.deleted));
      collect(event.entries, `${event.folder}/`);
    }
    const read = await fsOps.readPages(root, pages);
    pages.forEach((page, i) => {
      const one = read[i];
      if ("text" in one && !shortcuts.has(page)) lookAt(page, one.text);
      add("page", page, "hash" in one ? one.hash : null);
    });
  }
  const mark = sha256(lines.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).join("\n"));
  return { mark, follows };
}

const decide = (folder: string, id: string, decision: Decision) => fsOps.atomicWrite(path.join(folder, `${id}${DECISION}`), JSON.stringify(decision, null, 2));

async function accept(
  root: string,
  plannedOn: string,
  store: Store,
  id: string,
  seen: string,
  notebook: string,
  moves: readonly PageMove[],
  writes: readonly PageWrite[],
  ends: readonly PageEnd[],
  part: AcceptPart | undefined,
  at: string,
): Promise<AcceptedProposal> {
  fsOps.ensureAskedFor(root, plannedOn);
  await fsOps.ensureWritable(root);
  const { folder } = store;
  const journal = await journalOf(store.journal);
  const kept = await one(root, store, journal, id);
  const { proposal } = kept;
  await ensureUndecided(root, journal, kept);
  if (kept.seen !== seen) throw refused("notAsShown");
  if (proposal.kind === "page") {
    const now = await pageNow(root, proposal.page);
    if (now?.hash !== proposal.version) throw { kind: "conflict", deleted: now === null };
  }
  const texts = await textsOf(folder, proposal);
  if (texts === null) throw unreadable(id, "its text isn't there");
  const taken = part === undefined ? whole(proposal, texts) : takenOf(proposal, texts, part);
  await checkPlan(root, taken, texts.before, moves, writes);
  if (journal !== null) throw { kind: "unfinished" };
  if ((await lookOver(root, proposal)).mark !== notebook) throw refused("changed");
  // Of every page that names what moves, the plan says how it ends, and it ends so.
  const { follows } = await lookOver(root, taken);
  const said = new Map(ends.map(({ page, sum }) => [page, sum]));
  const holds = ({ page, sum }: PageEnd) => {
    const written = writes.find((w) => w.path === page);
    return written ? sumOf(written.text) : sum;
  };
  if (!follows.every((one) => said.get(one.page) === holds(one))) throw refused("plan");

  const own = writes.find((w) => w.path === proposal.page);
  const version = proposal.kind === "new" ? proposal.text! : own ? sha256(own.text) : proposal.version;
  const page = taken.kind === "page" ? (taken.to ?? taken.page) : taken.page;
  const named = proposal.to !== undefined || proposal.name !== undefined;
  const left = part && { of: part.pieces.length, pieces: part.pieces.filter((_, i) => !part.taken.includes(i)), place: !part.place && named };
  const decision: Decision = { format: FORMAT, decision: "accepted", at, page, version, done: false, ...(left ? { refused: left } : {}) };
  await decide(folder, id, decision);
  let written: WrittenPage[];
  let takeBack: (() => Promise<void>) | undefined;
  try {
    if (proposal.kind === "page" && own) {
      takeBack = await fsOps.keepForNow(root, proposal.page, texts.before, "accepted", proposal.by).catch((e: { message?: string }) => {
        throw { kind: "io", message: `“${proposal.page}” couldn't be kept as it is now, for Earlier versions (${e.message})` };
      });
    }
    written =
      proposal.kind === "page"
        ? await fsOps.movePages(root, plannedOn, moves, writes)
        : [{ path: page, hash: await fsOps.createPage(root, plannedOn, page, texts.text!, writes) }, ...writes.map((w) => ({ path: w.path, hash: sha256(w.text) }))];
  } catch (e) {
    await takeBack?.();
    await fs.rm(path.join(folder, `${id}${DECISION}`), { force: true });
    throw e;
  }
  await decide(folder, id, { ...decision, done: true }).catch(() => undefined);
  await tidy(root, store, at);
  return { page, version, written };
}

/** Refuses a plan that does something else than the proposal says; every page it
 * writes has to be the version it was planned on. */
async function checkPlan(root: string, p: ProposedChange, was: string, moves: readonly PageMove[], writes: readonly PageWrite[]): Promise<void> {
  const texts = new Map<string, string>();
  for (const w of writes.filter((w) => w.path !== p.page)) {
    const page = await pageNow(root, w.path);
    if (w.expectedHash !== "" && page?.hash !== w.expectedHash) throw { kind: "conflict", deleted: page === null };
    texts.set(w.path, page?.text ?? "");
  }
  const at = (rel: string) => path.join(root, rel);
  const before = {
    text: (page: string) => texts.get(page),
    has: (rel: string) => existsSync(at(rel)),
    folderOf: (page: string) => {
      const above = page.slice(0, page.lastIndexOf("/") + 1);
      const inside = readdirSync(at(above), { withFileTypes: true });
      const pages = inside.filter((e) => !e.isDirectory() && /\.md$/i.test(e.name)).map((e) => e.name.slice(0, -3));
      const found = sameName(inside.filter((e) => e.isDirectory()).map((e) => e.name), pages, page.slice(above.length, -3));
      return found === null ? null : above + found;
    },
  };
  if (!planFits(before, askedOf(p, was), moves, writes)) throw refused("plan");
}

/** The proposal with only what is taken of it (proposals.rs `taken_of`). */
function takenOf(p: Facts, { before, text }: Texts, { pieces, taken, place }: AcceptPart): ProposedChange {
  if (p.kind === "new" || (text === undefined && pieces.length + taken.length > 0)) throw refused("plan");
  const cut = pieces.map(([a, b, c, d]) => ({ before: [a, b] as [number, number], after: [c, d] as [number, number] }));
  const chosen = text === undefined ? before : chosenText(before, text, cut, taken);
  if (chosen === null) throw refused("plan");
  const goes = place && (p.to !== undefined || p.name !== undefined);
  if (chosen === before && !goes) throw refused("nothing");
  return { kind: "page", page: p.page, version: p.version, ...(chosen === before ? {} : { text: chosen }), ...(goes && p.to !== undefined ? { to: p.to } : {}), ...(goes && p.name !== undefined ? { name: p.name } : {}) };
}

/** What the page at `rel` holds, `.notebook-root.md` and pages in `.trash/` too. */
async function pageNow(root: string, rel: string): Promise<PageFile | null> {
  const read = rel === ".notebook-root.md" ? fsOps.readRootOrder(root) : rel.startsWith(".trash/") ? fsOps.readTrashPage(root, rel) : fsOps.readPage(root, rel);
  return read.catch(async (e: unknown) => {
    const gone = !(isObject(e) && isText(e.kind)) || e.kind === "notFound" || e.kind === "io";
    if (gone && !(await isThere(path.join(root, rel)))) return null;
    throw e;
  });
}

async function reject(root: string, plannedOn: string, store: Store, id: string, at: string): Promise<null> {
  fsOps.ensureAskedFor(root, plannedOn);
  const { folder } = store;
  const journal = await journalOf(store.journal);
  await ensureUndecided(root, journal, await one(root, store, journal, id));
  await decide(folder, id, { format: FORMAT, decision: "rejected", at, done: true });
  await tidy(root, store, at);
  return null;
}

/** Lets go what nobody needs any more (proposals.rs `tidy`). */
async function tidy(root: string, store: Store, at: string): Promise<void> {
  const { folder } = store;
  const { found } = await all(folder);
  const journal = await journalOf(store.journal);
  const isOlder = ({ proposal }: Kept, than: number) => (Date.parse(at) - Date.parse(proposal.made)) / 86_400_000 >= than;
  const oldest = (kept: Kept[], when: (k: Kept) => string, most: number) =>
    kept.map((k) => `${when(k)}\n${k.proposal.id}`).sort().slice(0, Math.max(0, kept.length - most)).map((key) => key.split("\n")[1]);
  const isDone = (k: Kept) => k.decision?.done === true;
  const gone = new Set([
    ...oldest(found.filter(isDone), (k) => k.decision!.at, MOST_DECIDED),
    ...oldest(found.filter((k) => !isDone(k) && k.replaced), (k) => k.proposal.made, MOST_REPLACED),
  ]);
  const ignored = await fsOps.ignoredFolders(root).catch((): string[] => []);
  for (const kept of found) {
    const { id, kind, page } = kept.proposal;
    if (journal !== null && journal !== "unknown" && journal.proposal === id) continue;
    const isClosed = kind === "page" && ignored.some((path) => `${page}/`.toLowerCase().startsWith(`${path.replace(/\/$/, "")}/`.toLowerCase()));
    if (isClosed || isOlder(kept, DAYS) || (isOlder(kept, DAYS_OUTDATED) && (await stateOf(root, kept, journal)).state === "outdated")) gone.add(id);
  }
  const remove = (name: string) => fs.rm(path.join(folder, name), { force: true });
  for (const kept of found) {
    const { id } = kept.proposal;
    if (gone.has(id)) await remove(`${id}.json`);
    if (gone.has(id) || kept.replaced || isDone(kept)) for (const end of [BEFORE, TEXT]) await remove(`${id}${end}`);
  }
  for (const name of await fs.readdir(folder)) {
    const end = [DECISION, BEFORE, TEXT].find((end) => name.endsWith(end));
    if (end !== undefined && !(await isThere(path.join(folder, `${name.slice(0, -end.length)}.json`)))) await remove(name);
  }
}

/** The four commands as functions, for the contract table and other tests. */
/** What a window that makes no mistake says of the pages that have to follow
 * (proposals.rs `ends_of`). */
async function endsOf(root: string, store: Store, id: string, writes: readonly PageWrite[]): Promise<PageEnd[]> {
  const { follows = [] } = await show(root, store, id).catch(() => ({ follows: [] as string[] }));
  const holds = async (page: string) => writes.find((w) => w.path === page)?.text ?? (await fs.readFile(path.join(root, page), "utf8").catch(() => ""));
  return Promise.all(follows.map(async (page) => ({ page, sum: sumOf(await holds(page)) })));
}

export const proposalOps = { list, show, accept, reject, endsOf };
