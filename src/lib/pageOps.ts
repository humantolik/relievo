// Page operations (Phase 3; FORMAT "Pages", "File names", "Links",
// "Frontmatter keys", "Trash"): what create, rename, move, delete and
// restore change, worked out from the workspace as it is (a Snapshot), and
// then carried out through the store's checked commands
// (src-tauri/src/pageops.rs: every check happens before anything changes,
// and a failure part way puts back what had changed).
//
// - Names follow fileNames.ts: a typed name is cleaned, `_assets` is
//   refused, a new page with a taken name gets ` (n)`, a rename or move onto
//   a taken name is refused. `title:` follows pageTitle.ts (and may need the
//   person's OK: "ask").
// - Rename and move take the page's same-name folder (and its `_assets`)
//   along, and rewrite every reference the move would break, in every page
//   (linkRewrite.ts), the moved page's own links and link text equal to its
//   old title included. The parent's `order:` follows a rename, and loses
//   the entry when the page moves away (pageOrder.ts; top level in
//   `.notebook-root.md`). All of it is one store call, each write checked
//   against the version read, so a page changed meanwhile stops everything.
// - Pages that can't be read (not UTF-8, iCloud Drive placeholders not
//   downloaded) would keep links that break: a rename or move is refused
//   while there are any, unless the caller says to go on (gap 46).
// - A page that is a shortcut (a symbolic link) never stops anything. One the
//   app doesn't read (it leads out of the workspace, or into a folder the app
//   stays out of) isn't a page that couldn't be read: its text isn't the
//   workspace's. One that leads to another page here is that page under a
//   second name: its links are looked at, and written, once, under the page's
//   own path. Renaming or moving a shortcut moves the shortcut itself; nothing
//   is written through it.
// - Delete never rewrites other pages (FORMAT "Trash"): it says which pages
//   link in and what goes along, so the caller can ask first.
// - Deleted pages follow the page they were under (FORMAT v0.5 "Trash"): a
//   rename or move also moves the entries in `deleted` events that were
//   under the page, inside their event, and rewrites links in deleted pages
//   like in any page.
// - Restore puts a deleted page and its folder back at their relative path,
//   recreating missing folders, never over what is there now and never
//   into a folder of the same name: a taken name gets the first free
//   `Name (n)`, with `title:` and the restored pages' links to it updated,
//   and the caller asks first.
//
// - Join (gap 45): a folder without a page, which another tool split from its
//   page, takes the name of a page next to it that has no folder, when the
//   person picks that page. A folder move, with the links rewritten as for any
//   move; deleted pages under the folder follow it, as if it had been that
//   page's all along. Never automatic.
// - A name a page in another folder has (BB-11, the owner's decision of
//   2026-12-01; sameName.ts): when a new page, a rename or a move would make
//   links that open another page in Obsidian open this one (or a page under
//   it, or a file in its `_assets`), the plan is a question first
//   ("sameName"), naming those pages and links, with a free name to offer when
//   the page itself takes them. Answered "qualify", the plan also adds the
//   folder to those links (not to a tie: which page it opens can't be told);
//   "keep" leaves them. A rename or move never changes such a link otherwise,
//   the page's own included (the rewriter holds them back by the same rule).
// - Reorder (gap 14) writes the order of a page's children into its `order:`,
//   and of the top-level pages into `.notebook-root.md`, made the first time.
//   Nothing moves. An `order:` that isn't a list of names, or YAML that can't
//   be read, refuses it (FORMAT "Frontmatter keys").

import type { PageFile, PageMove, PageRead, PageWrite, TrashEvent, WrittenPage } from "./api";
import type { DuplicatePlan } from "./duplicate";
import { firstFreeName, isNameTaken, isReservedPageName, nameKey, numberedName, pageFileName, portableName, type FolderEntry } from "./fileNames";
import { indexOfPaths, pageFolderOf, pageSubtree, workspaceIndex, type WorkspaceIndex } from "./linkResolver";
import { applyMoves, linksInto, mapPath, mayReferenceMoves, movesForPage, nameFinder, planMoves, rewritePage, withTrash, type Move, type NotUpdated, type Reads, type Reference, type RewriteOptions, type TitleChange } from "./linkRewrite";
import { pageDir } from "./links";
import { splitMarkdownFile } from "./markdownFile";
import { joinInOrder, movedBefore, readOrder, removeFromOrder, renameInOrder, writeOrder, type OrderEdit } from "./pageOrder";
import { displayTitle, fileNameOf, titleOnCreate, titleOnRename, type ReplaceTitle } from "./pageTitle";
import { buildPageTree, rowName, rowNames, type TreeEntry } from "./pageTree";
import { freeName, qualifyLinks, takenLinks, type Change, type PageText, type TakenLink } from "./sameName";

/** The file that holds the order of the top-level pages (FORMAT v0.4). */
export const ROOT_ORDER_FILE = ".notebook-root.md";

/** What a plan is made from (loadSnapshot): reads only. */
export interface PageReader {
  listTree(): Promise<TreeEntry[]>;
  /** The folders the app stays out of (`.notebookignore`): what is in them is
   * never listed, but links lead there. */
  ignoredFolders(): Promise<string[]>;
  readPage(path: string): Promise<PageFile>;
  /** Every page at `paths`, in that order, read in one call; one starting with
   * `.trash/` is a page there (`.trash/<event>/<path>`). */
  readPages(paths: string[]): Promise<PageRead[]>;
  readRootOrder(): Promise<PageFile | null>;
  listTrash(): Promise<TrashEvent[]>;
}

/** What the page operations need from the store (the app's Rust commands,
 * or the tests' copy of them). */
export interface PageOpsStore extends PageReader {
  /** `writes`: pages whose links change with it, checked and written in the
   * same operation (pageops.rs create_page). */
  createPage(path: string, text: string, writes: PageWrite[]): Promise<string>;
  duplicatePage(from: string, to: string, pages: PageWrite[], writes: PageWrite[]): Promise<string>;
  movePages(moves: PageMove[], writes: PageWrite[]): Promise<WrittenPage[]>;
  restorePages(moves: PageMove[], writes: PageWrite[]): Promise<WrittenPage[]>;
  moveToTrash(paths: string[]): Promise<string>;
}

/** A page in `.trash/`, any event's. */
export interface TrashedPage {
  /** Its event's folder (`.trash` itself for entries of unknown origin). */
  folder: string;
  kind: TrashEvent["kind"];
  /** Where a restore puts it back (its path in the event). */
  path: string;
  file: PageFile;
}

/** What `.trash/` holds, as the operations read it. */
export interface TrashSnapshot {
  events: readonly TrashEvent[];
  /** The pages in it that could be read, by their path in `.trash/`
   * (`<folder>/<path>`). */
  pages: ReadonlyMap<string, TrashedPage>;
  /** Those that couldn't, with why. */
  unreadable: ReadonlyMap<string, unknown>;
}

/** The workspace as the operations read it. */
export interface Snapshot {
  entries: readonly TreeEntry[];
  index: WorkspaceIndex;
  /** Every page's text and hash (pages in `_assets` too). */
  pages: ReadonlyMap<string, PageFile>;
  /** Pages that couldn't be read, with why. */
  unreadable: ReadonlyMap<string, unknown>;
  /** The pages left out of `pages` because they are shortcuts, by path: the
   * page that has their text in `pages`, or null when the app doesn't read
   * them (`shortcutsIn`). */
  shortcuts: ReadonlyMap<string, string | null>;
  /** `.notebook-root.md`: null when there's none, "unreadable" when it is
   * there but can't be read (then the top level's order is never written). */
  rootOrder: PageFile | null | "unreadable";
  /** What `.trash/` holds. */
  trash: TrashSnapshot;
  /** The files in `.trash/` that a restore would put back, at those paths
   * (deleted events and entries of unknown origin): links to them keep
   * pointing there through a rename or move. */
  trashed: readonly string[];
}

function pagesIn(entries: readonly TreeEntry[]): TreeEntry[] {
  return entries.flatMap((e) =>
    e.name.startsWith(".") ? [] : e.kind === "dir" ? pagesIn(e.children ?? []) : /.\.md$/i.test(e.name) ? [e] : [],
  );
}

/** Snapshot.shortcuts of a listing. Of several that lead to one file no page is
 * listed for (a hidden one), the first stands for it, and is in `pages`. */
function shortcutsIn(entries: readonly TreeEntry[]): Map<string, string | null> {
  const pages = pagesIn(entries);
  const standsFor = new Map(pages.filter((e) => e.shortcut === undefined).map((e) => [e.path.normalize("NFC"), e.path]));
  const out = new Map<string, string | null>();
  for (const { path, shortcut } of pages) {
    if (shortcut === undefined) continue;
    const page = shortcut === null ? null : standsFor.get(shortcut.normalize("NFC"));
    if (page !== undefined) out.set(path, page);
    else if (shortcut !== null) standsFor.set(shortcut.normalize("NFC"), path);
  }
  return out;
}

/** The text and hash of the page at `path`, also of a shortcut to one here;
 * undefined when it wasn't read or isn't there. */
export function fileOf(snapshot: Snapshot, path: string): PageFile | undefined {
  return snapshot.pages.get(snapshot.shortcuts.get(path) ?? path);
}

/** Whether a page is listed at `path`: read, unreadable or a shortcut. */
export function isListedPage(snapshot: Snapshot, path: string): boolean {
  return snapshot.pages.has(path) || snapshot.unreadable.has(path) || snapshot.shortcuts.has(path);
}

/** A snapshot from `entries` (a listing) and the pages' texts. */
export function snapshotOf(
  entries: readonly TreeEntry[],
  pages: ReadonlyMap<string, PageFile>,
  rootOrder: Snapshot["rootOrder"] = null,
  unreadable: ReadonlyMap<string, unknown> = new Map(),
  trash: Partial<TrashSnapshot> = {},
  ignored: readonly string[] = [],
): Snapshot {
  const full = { events: trash.events ?? [], pages: trash.pages ?? new Map(), unreadable: trash.unreadable ?? new Map() };
  const index = workspaceIndex([...entries], ignored);
  return { entries, index, pages, unreadable, shortcuts: shortcutsIn(entries), rootOrder, trash: full, trashed: restorablePaths(full.events) };
}

const filesIn = (list: readonly TreeEntry[]): string[] => list.flatMap((e) => (e.kind === "dir" ? filesIn(e.children ?? []) : [e.path]));
const isRestorable = (event: TrashEvent) => event.kind === "deleted" || event.kind === "unknown";

/** The files a restore of `events` would put back, at those paths. */
export function restorablePaths(events: readonly TrashEvent[]): string[] {
  return events.filter(isRestorable).flatMap((e) => filesIn(e.entries));
}

/** What a restore takes back to bring back the page at `path` (a path a restore
 * puts it back to): the newest event that holds it, whole, as the Trash dialog
 * restores it; of entries of unknown origin, the one that holds it. */
export function eventHolding(events: readonly TrashEvent[], path: string): TrashEvent | null {
  const holds = (entry: TreeEntry) => filesIn([entry]).includes(path);
  for (const event of [...events].filter(isRestorable).reverse()) {
    if (!event.entries.some(holds)) continue;
    return event.kind === "unknown" ? { ...event, entries: event.entries.filter(holds) } : event;
  }
  return null;
}

/** Reads the workspace: the listing, every page, `.notebook-root.md` and the
 * trash. All of it from the disk for every operation, in a few calls whatever the
 * number of pages (each is a round trip to Rust; one for each page made an
 * operation take seconds): a link a page got a moment ago is never missed. */
export async function loadSnapshot(store: PageReader): Promise<Snapshot> {
  // None of the last two blocks an operation: an unreadable root order is never
  // written, without the trash's list links to trashed pages are read as
  // missing, and a deleted page that can't be read keeps its text.
  const [entries, ignored, rootOrder, events] = await Promise.all([
    store.listTree(),
    store.ignoredFolders(),
    store.readRootOrder().catch(() => "unreadable" as const),
    store.listTrash().catch((): TrashEvent[] => []),
  ]);
  // (No shortcut: one here is another page's text, or never read, and one in
  // `.trash/` is never read.)
  const shortcuts = shortcutsIn(entries);
  const live = pagesIn(entries).flatMap(({ path }) => (shortcuts.has(path) ? [] : [path]));
  const trashed = events.flatMap((event) =>
    pagesIn(event.entries).flatMap(({ path, shortcut }) =>
      shortcut === undefined ? [{ at: `${event.folder}/${path}`, folder: event.folder, kind: event.kind, path }] : [],
    ),
  );
  const read = await store.readPages([...live, ...trashed.map(({ at }) => at)]);
  const pages = new Map<string, PageFile>();
  const unreadable = new Map<string, unknown>();
  live.forEach((path, i) => {
    const page = read[i];
    if ("error" in page) unreadable.set(path, page.error);
    else pages.set(path, page);
  });
  const trashPages = new Map<string, TrashedPage>();
  const trashUnreadable = new Map<string, unknown>();
  trashed.forEach(({ at, ...page }, i) => {
    const file = read[live.length + i];
    if ("error" in file) trashUnreadable.set(at, file.error);
    else trashPages.set(at, { ...page, file });
  });
  return snapshotOf(entries, pages, rootOrder, unreadable, { events, pages: trashPages, unreadable: trashUnreadable }, ignored);
}

/** Whether two readings of the workspace found the same: every page (those in
 * `.trash/` too) with the same bytes, the same files and folders, shortcuts that
 * lead where they did, and the same folders to stay out of. (A page that can't
 * be read any more is missing from the pages.) */
export function sameWorkspace(a: Snapshot, b: Snapshot): boolean {
  const order = ({ rootOrder }: Snapshot) => (rootOrder === null || rootOrder === "unreadable" ? rootOrder : rootOrder.hash);
  const same = <T>(one: ReadonlyMap<string, T>, other: ReadonlyMap<string, T>, by: (value: T) => unknown) =>
    one.size === other.size && [...one].every(([path, value]) => other.has(path) && by(value) === by(other.get(path)!));
  const all = (one: ReadonlySet<string>, other: ReadonlySet<string>) => one.size === other.size && [...one].every((path) => other.has(path));
  return (
    same(a.pages, b.pages, (page) => page.hash) &&
    same(a.trash.pages, b.trash.pages, (page) => page.file.hash) &&
    order(a) === order(b) &&
    all(a.index.files, b.index.files) &&
    all(a.index.folders, b.index.folders) &&
    all(new Set(a.index.ignored), new Set(b.index.ignored)) &&
    same(a.shortcuts, b.shortcuts, (page) => page) &&
    all(new Set(a.trashed), new Set(b.trashed))
  );
}

/** The listing's entries right in folder `dir` ("" = the root). */
function listedIn(entries: readonly TreeEntry[], dir: string): readonly TreeEntry[] {
  if (dir === "") return entries;
  const [first, ...rest] = dir.split("/");
  const folder = entries.find((e) => e.kind === "dir" && e.name === first);
  return folder ? listedIn(folder.children ?? [], rest.join("/")) : [];
}

/** The entries right in folder `dir` ("" = the root), as the listing has them. */
function entriesIn(entries: readonly TreeEntry[], dir: string): FolderEntry[] {
  return listedIn(entries, dir)
    .filter((e) => dir !== "" || !e.name.startsWith("."))
    .map(({ name, kind }) => ({ name, kind }));
}

const join = (dir: string, name: string) => (dir === "" ? name : `${dir}/${name}`);
/** Paths as the listing spells them, by NFC: on a case-sensitive disk a
 * letter-case twin is another page. */
const isUnder = (path: string, root: string) => {
  const [p, r] = [path.normalize("NFC"), root.normalize("NFC")];
  return p === r || p.startsWith(`${r}/`);
};

/** Where a new or moved page goes: under a page (into its same-name folder,
 * made when it has none), into a folder without a page, or the top level. */
export type Place = { page: string } | { folder: string } | "top";

/** A page named `_assets` has no folder (FORMAT "Pages"): the `_assets/` next to
 * it holds its parent's files, and a page put there wouldn't show. */
const holdsNoPages = (place: Place) => place !== "top" && "page" in place && isReservedPageName(fileNameOf(place.page));

/** The folder a Place puts pages in. */
export function folderOf(snapshot: Snapshot, place: Place): string {
  if (place === "top") return "";
  if ("folder" in place) return place.folder;
  return pageFolderOf(snapshot.index, place.page) ?? place.page.replace(/\.md$/i, "");
}

/** The file that stands where folder `dir` would go, or null: a file that isn't
 * a page doesn't take a page's name (`License.md` next to `LICENSE`; FORMAT "File
 * names"), but on a disk that ignores letter case it does take its folder's. */
const fileInPlaceOf = (index: WorkspaceIndex, dir: string): string | null =>
  dir === "" || index.folders.has(dir) ? null : (index.filesByKey.get(nameKey(dir))?.[0] ?? null);

/** Why an operation can't be planned. */
export type Refusal =
  | { kind: "reserved" } // the name `_assets`
  | { kind: "reservedPlace" } // into a page named `_assets`, which has no folder
  | { kind: "filePlace"; file: string } // into a page whose folder can't be made: `file` is there
  | { kind: "taken"; name: string; file?: string } // a rename or move onto a taken name (`file`: one the page's folder would land on)
  | { kind: "intoItself" } // a move into the page's own folder
  | { kind: "unreadable"; pages: string[] } // pages whose links would break
  | { kind: "title"; reason: string } // the frontmatter can't take the new title:
  | { kind: "missing"; path: string } // the page isn't in the snapshot
  | { kind: "notSplit" } // a join: the folder has a page by now, or the page a folder
  | { kind: "order"; reason: OrderRefusal } // this level can't be reordered
  | { kind: "sameName"; clash: SameNameClash }; // the person is asked first (BB-11)

/** A page that would take the name of a page in another folder, so that links
 * which open that page in Obsidian would open this one instead (sameName.ts).
 * The file that takes a link (its `wouldOpen`) is the page itself, or, for a
 * rename or move, may be a page under it or a file in its `_assets`. */
export interface SameNameClash {
  /** The page the operation makes, renames or moves, where it is after it. */
  page: string;
  /** The pages those links open now (all of a tie's). */
  others: string[];
  links: TakenLink[];
  /** A name to offer instead, free in the page's folder and in the workspace;
   * null when a file under the page takes a link, since another name for the
   * page wouldn't change that file's name. */
  suggestion: string | null;
}

/** What the person answered: add the folder to those links, or leave them. */
export type SameNameAnswer = "qualify" | "keep";

/** Why a level can't be reordered: its `order:` isn't a list of names or its
 * YAML (or its file) can't be read; its page is a shortcut the app doesn't
 * read; its frontmatter is in a form the one-key editor refuses; or the list
 * would end past what the sidebar reads. */
export type OrderRefusal = "unusable" | "shortcut" | "unsupported" | "tooLong";

export interface CreatePlan {
  kind: "create";
  path: string;
  text: string;
  /** Pages whose links get the folder added (a "qualify" answer), written in
   * the same checked operation; none otherwise. */
  writes?: PageWrite[];
  /** Links that couldn't take their folder, by page. */
  notUpdated?: MovePlan["notUpdated"];
}

/** A new page named `typed` at `place`: the file name the rules make of
 * it, ` (n)` when it is taken, and `title:` when the name changed. */
export function planCreate(snapshot: Snapshot, place: Place, typed: string, options: { sameName?: SameNameAnswer } = {}): CreatePlan | Refusal {
  const name = pageFileName(typed);
  if (isReservedPageName(name)) return { kind: "reserved" };
  if (holdsNoPages(place)) return { kind: "reservedPlace" };
  const dir = folderOf(snapshot, place);
  const inPlace = fileInPlaceOf(snapshot.index, dir);
  if (inPlace !== null) return { kind: "filePlace", file: inPlace };
  const fileName = firstFreeName(name, entriesIn(snapshot.entries, dir));
  const titled = titleOnCreate("", typed, fileName);
  if (titled.kind !== "text") return { kind: "title", reason: titled.kind === "refused" ? titled.reason : "ask" };
  return planCreateAt(snapshot, join(dir, `${fileName}.md`), titled.text, typed, options);
}

/** A new page at exactly `path` with exactly `text`; `typed`: the name to
 * offer another one for, when it would take links (BB-11). */
export function planCreateAt(snapshot: Snapshot, path: string, text: string, typed: string, options: { sameName?: SameNameAnswer } = {}): CreatePlan | Refusal {
  const dir = pageDir(path);
  if (isNameTaken(fileNameOf(path), entriesIn(snapshot.entries, dir))) return { kind: "taken", name: fileNameOf(path) };
  const plan: CreatePlan = { kind: "create", path, text };
  const change: Change = {
    before: snapshot.index,
    after: indexOfPaths([...snapshot.index.files, path], snapshot.index.folders, snapshot.index.ignored),
    moves: [],
    changed: [path],
    reads: new Map(),
  };
  const taken = takenLinks(change, pageTexts(snapshot, new Map()));
  if (taken.length === 0 || options.sameName === "keep") return plan;
  if (options.sameName !== "qualify") return { kind: "sameName", clash: clashOf(snapshot, path, taken, { dir, typed, own: [] }) };
  const texts: Rewrites["texts"] = new Map();
  const notUpdated = addFolders(snapshot, change, taken, texts);
  const writes = [...texts].map(([at, { file, text }]) => ({ path: at, text, expectedHash: file.hash }));
  return { ...plan, writes, ...(notUpdated.length > 0 ? { notUpdated } : {}) };
}

/** The live pages' texts, before and after the operation (`edited`: what it
 * writes, by page path before). */
function pageTexts(snapshot: Snapshot, edited: ReadonlyMap<string, string>): PageText[] {
  return [...snapshot.pages].map(([path, file]) => ({ path, before: file.text, after: edited.get(path) ?? file.text }));
}

/** What a clash question says: `naming`, the folder the page gets its name in,
 * the name typed (or the page's), and the page's own entries there (a rename).
 * Another name is offered only when the page itself takes every link: a free
 * name can't take one, while a page under it keeps its own name. */
function clashOf(snapshot: Snapshot, page: string, taken: TakenLink[], naming: { dir: string; typed: string; own: readonly string[] }): SameNameClash {
  const here = entriesIn(snapshot.entries, naming.dir).filter((e) => !naming.own.includes(e.name));
  const itself = taken.every((t) => t.wouldOpen.normalize("NFC") === page.normalize("NFC"));
  return {
    page,
    others: [...new Set(taken.flatMap((t) => t.opened))].sort(),
    links: taken,
    suggestion: itself ? freeName(snapshot.index, here, naming.typed) : null,
  };
}

/** Adds the folder to the links in `taken` (a "qualify" answer), into `texts`
 * (the plan's new texts by page path before). What couldn't take it comes back. */
function addFolders(snapshot: Snapshot, change: Change, taken: readonly TakenLink[], texts: Rewrites["texts"]): MovePlan["notUpdated"] {
  const notUpdated: MovePlan["notUpdated"] = [];
  for (const page of new Set(taken.map((t) => t.page))) {
    const file = snapshot.pages.get(page)!;
    const current = texts.get(page)?.text ?? file.text;
    const done = qualifyLinks(current, change.after, mapPath(page, change.moves), taken.filter((t) => t.page === page), change.reads);
    for (const reference of done.notUpdated) notUpdated.push({ page, reference });
    if (done.text !== file.text) texts.set(page, { file, text: done.text });
  }
  return notUpdated;
}

export interface MovePlan {
  kind: "move";
  /** The page's path after the operation. */
  path: string;
  moves: PageMove[];
  /** Entries in `.trash/` that follow the page, inside their event. */
  trashMoves: PageMove[];
  /** Pages in the workspace and in `.trash/` whose links change. */
  writes: PageWrite[];
  /** References the rewrite had to leave as they were, by page. */
  notUpdated: { page: string; reference: NotUpdated }[];
  /** Every page path (before) the plan moves or writes: an open one must be
   * saved and closed first, then reopened at its new path. */
  touched: string[];
  /** The page or `.notebook-root.md` whose `order:` should have changed, but
   * can't without losing something in it: the old name stays listed there. */
  orderKept?: string;
}

/** The page whose same-name folder is `dir`, or null (a folder without a
 * page, or the root). */
function pageOfFolder(snapshot: Snapshot, dir: string): string | null {
  if (dir === "") return null;
  for (const page of [...snapshot.pages.keys(), ...snapshot.shortcuts.keys()]) {
    if (pageDir(page) === pageDir(dir) && pageFolderOf(snapshot.index, page) === dir) return page;
  }
  return null;
}

/** The text holding the order of the rows in folder `dir`: its page's, or
 * `.notebook-root.md` for the top level; null when there's none. */
function orderHolder(snapshot: Snapshot, dir: string): { path: string; file: PageFile | null } | null {
  if (dir === "") return snapshot.rootOrder === "unreadable" ? null : { path: ROOT_ORDER_FILE, file: snapshot.rootOrder };
  const page = pageOfFolder(snapshot, dir);
  // A shortcut's: in the page it leads to, written under that page's path.
  return page === null ? null : { path: snapshot.shortcuts.get(page) ?? page, file: fileOf(snapshot, page) ?? null };
}

interface RelocateOptions {
  /** The person agreed to replace a `title:` that is an ordinary property. */
  replaceTitle?: ReplaceTitle;
  /** Go on although some pages can't be read. */
  despiteUnreadable?: boolean;
  /** What the person answered to a SameNameClash. */
  sameName?: SameNameAnswer;
  /** The page's new text, changed in the same operation (a proposal,
   * proposals.ts), as it is where the page is now: its links follow. */
  text?: string;
}

/** What renaming or moving `page` to `newPath` changes. `typed`: the name
 * the person typed (a rename), or null (a move: the name stays). */
function planRelocate(
  snapshot: Snapshot,
  page: string,
  newPath: string,
  typed: string | null,
  options: RelocateOptions,
  naming: { dir: string; typed: string; own: readonly string[] },
): MovePlan | Refusal | { kind: "ask"; property: unknown } {
  const shortcut = snapshot.shortcuts.has(page);
  const own = fileOf(snapshot, page) ?? (shortcut ? { text: "", hash: "" } : null);
  if (!own) return { kind: "missing", path: page };
  if (snapshot.unreadable.size > 0 && !options.despiteUnreadable) return { kind: "unreadable", pages: [...snapshot.unreadable.keys()] };

  const oldName = fileNameOf(page);
  const newName = fileNameOf(newPath);
  // The page's own text first: its `title:` (a rename only).
  let ownText = options.text ?? own.text;
  const titles = new Map<string, TitleChange>();
  if (typed !== null) {
    // (Never through a shortcut: the text is another file's.)
    if (!shortcut) {
      const titled = titleOnRename(ownText, oldName, typed, newName, options.replaceTitle);
      if (titled.kind === "ask") return { kind: "ask", property: titled.property };
      if (titled.kind === "refused") return { kind: "title", reason: titled.reason };
      ownText = titled.text;
    }
    const oldTitle = displayTitle(oldName, splitMarkdownFile(own.text).frontmatter);
    // As the page will show it: a `title:` kept as an ordinary property may
    // become the display title under the new name.
    const newTitle = displayTitle(newName, splitMarkdownFile(ownText).frontmatter);
    if (oldTitle !== newTitle) titles.set(page, { from: oldTitle, to: newTitle });
  }

  // A rename that keeps the file name (only `title:` changes) moves
  // nothing, not even a folder spelled in another letter case.
  const moves = newPath === page ? [] : movesForPage(snapshot.index, page, newPath).filter((m) => m.from !== m.to);
  const onto = moves.filter((m) => m.from !== page).map((folder) => fileInPlaceOf(snapshot.index, folder.to)).find((file) => file !== null);
  if (onto) return { kind: "taken", name: newName, file: onto };
  const following = newPath === page ? { trashMoves: [], follow: new Map<string, Move[]>() } : followingEntries(snapshot, page, newPath);
  const reads: Reads = new Map();
  const changes = rewrites(snapshot, moves, following, titles, new Map([[page, ownText]]), { holdCaptured: true, reads });

  // Links that open another page of the name it takes (BB-11).
  if (moves.length > 0) {
    const files = [...snapshot.index.files].filter((file) => moves.some((m) => isUnder(file, m.from)));
    const change: Change = { before: snapshot.index, after: applyMoves(snapshot.index, moves), moves, changed: files.map((file) => mapPath(file, moves)), reads };
    const taken = takenLinks(change, pageTexts(snapshot, new Map([...changes.texts].map(([at, { text }]) => [at, text]))));
    if (taken.length > 0 && options.sameName === undefined) return { kind: "sameName", clash: clashOf(snapshot, newPath, taken, naming) };
    if (taken.length > 0 && options.sameName === "qualify") changes.notUpdated.push(...addFolders(snapshot, change, taken, changes.texts));
  }

  // The parent's `order:`: a rename changes the entry; a move removes it
  // from the old parent (the new one lists it after its listed rows).
  const oldDir = pageDir(page);
  const holder = orderHolder(snapshot, oldDir);
  const rows = rowNames([...listedIn(snapshot.entries, oldDir)]);
  const orderKept =
    holder?.file && newPath !== page
      ? withOrderEdit(changes, holder, (current) => (pageDir(newPath) === oldDir ? renameInOrder(current, oldName, newName, rows) : removeFromOrder(current, oldName, rows)))
      : null;
  return movePlan(snapshot, newPath, moves, following.trashMoves, changes, orderKept);
}

/** Adds what `edit` makes of the holder's text to `changes`; the holder's path
 * when it can't be changed. */
function withOrderEdit(changes: Rewrites, holder: { path: string; file: PageFile | null }, edit: (text: string) => OrderEdit): string | null {
  const file = holder.file!;
  const made = edit(changes.texts.get(holder.path)?.text ?? file.text);
  if (!made.ok) return holder.path;
  if (made.text !== file.text) changes.texts.set(holder.path, { file, text: made.text });
  return null;
}

/** What moves change in the pages, before the parent's `order:`. */
interface Rewrites {
  /** New texts by page path (before the moves), from the version read. */
  texts: Map<string, { file: PageFile; text: string }>;
  notUpdated: MovePlan["notUpdated"];
  /** Deleted pages' new texts. */
  trashWrites: PageWrite[];
}

/** Every page's references after `moves`, each from its text (or the one in
 * `edited`, as an operation already changed it); `following`: what follows in
 * `.trash/`. */
function rewrites(
  snapshot: Snapshot,
  moves: readonly PageMove[],
  following: { trashMoves: PageMove[]; follow: Map<string, Move[]> },
  titles: ReadonlyMap<string, TitleChange>,
  edited: ReadonlyMap<string, string>,
  options: RewriteOptions = {},
): Rewrites {
  const { trashMoves, follow } = following;
  const plan = planMoves(snapshot.index, moves, titles, snapshot.trashed, [...follow.values()].flat());
  const texts: Rewrites["texts"] = new Map();
  const notUpdated: MovePlan["notUpdated"] = [];
  for (const [path, file] of snapshot.pages) {
    const text = edited.get(path) ?? file.text;
    // Only pages that can name what moves are parsed (gap check item 6).
    if (!mayReferenceMoves(text, path, plan)) {
      if (text !== file.text) texts.set(path, { file, text });
      continue;
    }
    const rewritten = rewritePage(text, path, plan, undefined, options);
    for (const reference of rewritten.notUpdated) notUpdated.push({ page: path, reference });
    if (rewritten.text !== file.text) texts.set(path, { file, text: rewritten.text });
  }
  // Deleted pages, like any page, where they are after the moves, each
  // read with its own event's files only; what their rewrite leaves is not
  // told (nobody sees them).
  const trashWrites: PageWrite[] = [];
  const pagesByEvent = new Map<string, [string, TrashedPage][]>();
  for (const entry of snapshot.trash.pages) {
    if (entry[1].kind === "deleted") pagesByEvent.set(entry[1].folder, [...(pagesByEvent.get(entry[1].folder) ?? []), entry]);
  }
  for (const event of snapshot.trash.events) {
    const pages = pagesByEvent.get(event.folder);
    if (!pages) continue;
    const eventPlan = withTrash(plan, filesIn(event.entries), follow.get(event.folder) ?? []);
    for (const [at, trashed] of pages) {
      const after = mapPath(at, trashMoves).slice(trashed.folder.length + 1);
      if (!mayReferenceMoves(trashed.file.text, trashed.path, eventPlan, after)) continue;
      const rewritten = rewritePage(trashed.file.text, trashed.path, eventPlan, after);
      if (rewritten.text !== trashed.file.text) trashWrites.push({ path: at, text: rewritten.text, expectedHash: trashed.file.hash });
    }
  }
  return { texts, notUpdated, trashWrites };
}

/** `written`, and the shortcuts that lead to one of them: an open one shows
 * the file that changes. */
function withShortcuts(snapshot: Snapshot, written: ReadonlySet<string>): string[] {
  return [...written, ...[...snapshot.shortcuts].filter(([, page]) => page !== null && written.has(page)).map(([path]) => path)];
}

/** The plan that carries out `moves` and what they change. */
function movePlan(snapshot: Snapshot, path: string, moves: PageMove[], trashMoves: PageMove[], changes: Rewrites, orderKept: string | null): MovePlan {
  const writes = [...changes.texts].map(([at, { file, text }]) => ({ path: at, text, expectedHash: file.hash }));
  const written = new Set(writes.map((w) => w.path));
  const moving = [...snapshot.pages.keys(), ...snapshot.shortcuts.keys()].filter((p) => moves.some((m) => isUnder(p, m.from)));
  const touched = [...new Set([...withShortcuts(snapshot, written), ...moving])];
  const plan: MovePlan = { kind: "move", path, moves, trashMoves, writes: [...writes, ...changes.trashWrites], notUpdated: changes.notUpdated, touched };
  return orderKept === null ? plan : { ...plan, orderKept };
}

/** The dir in `list` named `name`: the same spelling after NFC first, else
 * one that differs in letter case only. */
const dirNamed = <T extends FolderEntry>(list: readonly T[], name: string): T | undefined =>
  list.find((e) => e.kind === "dir" && e.name.normalize("NFC") === name.normalize("NFC")) ??
  list.find((e) => e.kind === "dir" && nameKey(e.name) === nameKey(name));

/** A name as a folder compares it (FORMAT "File names"; pageops.rs
 * `entry_name_key`): a folder's whole name, a file's without `.md`. */
const entryKey = (e: FolderEntry) => nameKey(e.kind === "file" && /.\.md$/i.test(e.name) ? e.name.slice(0, -3) : e.name);

/** The entries that hold a file at some depth: a folder `.trash/` lists as
 * empty (all it holds is hidden, a `.DS_Store` say) holds nothing to restore. */
function holding(list: readonly TreeEntry[]): TreeEntry[] {
  return list.flatMap((e) => {
    if (e.kind === "file") return [e];
    const children = holding(e.children ?? []);
    return children.length > 0 ? [{ ...e, children }] : [];
  });
}

/** The entries of a level by name: a page and its folder share one, every
 * other file has its own (FORMAT "File names"). */
function nameGroups(list: readonly TreeEntry[]): TreeEntry[][] {
  const groups = new Map<string, TreeEntry[]>();
  for (const entry of list) {
    const key = entry.kind === "file" && !/.\.md$/i.test(entry.name) ? `file ${nameKey(entry.name)}` : entryKey(entry);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  // The page first.
  return [...groups.values()].map((members) => members.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "file" ? -1 : 1)));
}

/** In an event the app made, the folders above what it holds (they were
 * not deleted, and only hold the place), by their path in it. A deleted event
 * says what was deleted (`deleted`, FORMAT v0.5): the folders above it, which
 * are several branches when files of several pages went together (Clean Up
 * Unused Images…). Without that (an event made before, or one whose file can't
 * be read or doesn't match it), each is the only entry of its level and holds
 * one name (the next such folder, the deleted page with its folder, or the
 * copy): a folder without a page holding more than one name was deleted itself,
 * one holding a single name can't be told from a parent. Entries of unknown
 * origin are what was deleted themselves. */
function parentsIn(event: TrashEvent): ReadonlySet<string> {
  if (event.kind === "unknown") return new Set();
  const marked = event.kind === "deleted" ? markedParents(event) : null;
  if (marked) return marked;
  const parents = new Set<string>();
  let level = holding(event.entries);
  while (level.length === 1 && level[0].kind === "dir" && nameGroups(level[0].children ?? []).length === 1) {
    parents.add(level[0].path);
    level = level[0].children ?? [];
  }
  return parents;
}

/** The folders above what a deleted event says was deleted, but none that was
 * deleted itself; null when it says nothing, or names nothing whose folder is
 * in the event. */
function markedParents(event: TrashEvent): ReadonlySet<string> | null {
  const deleted = (event.deleted ?? []).map((path) => path.normalize("NFC"));
  const wasDeleted = new Set(deleted);
  const parents = new Set<string>();
  let matches = false;
  for (const dir of new Set(deleted.map(pageDir))) {
    const above: string[] = [];
    let level = event.entries;
    for (const segment of dir === "" ? [] : dir.split("/")) {
      const entry = level.find((e) => e.kind === "dir" && e.name.normalize("NFC") === segment);
      if (!entry || wasDeleted.has(entry.path.normalize("NFC"))) break;
      above.push(entry.path);
      level = entry.children ?? [];
    }
    if (dir !== "" && above.length < dir.split("/").length) continue;
    matches = true;
    for (const path of above) parents.add(path);
  }
  return matches ? parents : null;
}

/** What follows a page going from `from` to `to` (FORMAT v0.5 "Trash"): in
 * each `deleted` event with a folder at the page's folder's path (the folder it
 * has, or would have) above what was deleted (`parentsIn`), that folder moves to
 * the new one's, inside the event; not onto a name taken in the event. A
 * folder spelled in another letter case isn't the page's when another page
 * has its exact name (FORMAT "Pages"). `trashMoves` are in `.trash/`;
 * `follow`, by event, are the files they move, at the paths a restore uses. */
function followingEntries(snapshot: Snapshot, from: string, to: string): { trashMoves: PageMove[]; follow: Map<string, Move[]> } {
  const trashMoves: PageMove[] = [];
  const follow = new Map<string, Move[]>();
  const sourcePath = pageFolderOf(snapshot.index, from) ?? from.replace(/\.md$/i, "");
  const source = sourcePath.split("/");
  const target = to.replace(/\.md$/i, "").split("/");
  const livePages = new Set([...snapshot.pages.keys(), ...snapshot.unreadable.keys(), ...snapshot.shortcuts.keys()].map((p) => p.normalize("NFC")));
  for (const event of snapshot.trash.events) {
    if (event.kind !== "deleted") continue;
    const parents = parentsIn(event);
    let own: TreeEntry | undefined;
    let level: readonly TreeEntry[] = event.entries;
    for (const segment of source) {
      own = dirNamed(level.filter((e) => parents.has(e.path)), segment);
      if (!own) break;
      level = own.children ?? [];
    }
    if (!own) continue;
    if (own.name.normalize("NFC") !== source[source.length - 1].normalize("NFC")) {
      const twin = join(pageDir(sourcePath), `${own.name}.md`).normalize("NFC");
      if (livePages.has(twin) && twin !== from.normalize("NFC")) continue;
    }
    // Where it goes in the event: folders that are there keep their spelling.
    let into: readonly TreeEntry[] | null = event.entries;
    const spelled: string[] = [];
    for (const segment of target.slice(0, -1)) {
      const dir: TreeEntry | undefined = into === null ? undefined : dirNamed(into, segment);
      spelled.push(dir?.name ?? segment);
      into = dir ? (dir.children ?? []) : null;
    }
    const name = target[target.length - 1];
    if (into?.some((e) => e.path !== own.path && entryKey(e) === nameKey(name))) continue;
    const dest = [...spelled, name].join("/");
    if (dest === own.path) continue;
    trashMoves.push({ from: `${event.folder}/${own.path}`, to: `${event.folder}/${dest}` });
    const files = filesIn(event.entries).filter((file) => file.startsWith(`${own.path}/`));
    follow.set(event.folder, files.map((file) => ({ from: file, to: dest + file.slice(own.path.length) })));
  }
  return { trashMoves, follow };
}

/** Renaming `page` to what the person typed. `fileName`: the one it had, when a rename is taken back (`Name (2)`, titled `Name`). */
export function planRename(snapshot: Snapshot, page: string, typed: string, options: RelocateOptions & { fileName?: string } = {}) {
  const name = options.fileName ?? pageFileName(typed);
  if (isReservedPageName(name)) return { kind: "reserved" } as const;
  const dir = pageDir(page);
  const folder = pageFolderOf(snapshot.index, page);
  const own = [page.slice(page.lastIndexOf("/") + 1), ...(folder === null ? [] : [folder.slice(folder.lastIndexOf("/") + 1)])];
  if (isNameTaken(name, entriesIn(snapshot.entries, dir), own)) return { kind: "taken", name } as const;
  return planRelocate(snapshot, page, join(dir, `${name}.md`), typed, options, { dir, typed, own });
}

/** Moving `page` (with its folder) to `place`, keeping its name, or taking
 * `options.name` (another name the person chose, typed: as a rename names it). */
export function planMove(snapshot: Snapshot, page: string, place: Place, options: RelocateOptions & { name?: string } = {}) {
  if (holdsNoPages(place)) return { kind: "reservedPlace" } as const;
  const dir = folderOf(snapshot, place);
  const inPlace = fileInPlaceOf(snapshot.index, dir);
  if (inPlace !== null) return { kind: "filePlace", file: inPlace } as const;
  // Its folder, or the one it would get (a page without one moved under itself).
  const own = [...pageSubtree(snapshot.index, page), page.replace(/\.md$/i, "")];
  if (own.some((root) => isUnder(dir, root))) return { kind: "intoItself" } as const;
  if (nameKey(dir) === nameKey(pageDir(page))) return { kind: "move", path: page, moves: [], trashMoves: [], writes: [], notUpdated: [], touched: [] } as MovePlan;
  const typed = options.name ?? null;
  const name = typed === null ? fileNameOf(page) : pageFileName(typed);
  // (An `_assets.md` made elsewhere stays a page that moves: FORMAT "Pages".)
  if (typed !== null && isReservedPageName(name)) return { kind: "reserved" } as const;
  if (isNameTaken(name, entriesIn(snapshot.entries, dir))) return { kind: "taken", name } as const;
  return planRelocate(snapshot, page, join(dir, `${name}.md`), typed, options, { dir, typed: typed ?? fileNameOf(page), own: [] });
}

/** FORMAT "Names that aren't portable": what the note on `page` offers, by the
 * listing in `index`, or null when its name is portable. `blocked`: why Rename
 * (planRename, which reads the disk again) would change nothing. The name it
 * gives never holds what the page's own does, so its own file and folder can't
 * be what takes it. */
export interface PortableRename {
  /** The file name Rename gives it, without `.md`. */
  name: string;
  blocked: "taken" | "reserved" | null;
}

export function portableRename(index: WorkspaceIndex, page: string): PortableRename | null {
  const name = portableName(fileNameOf(page));
  if (name === null) return null;
  if (isReservedPageName(name)) return { name, blocked: "reserved" };
  const dir = pageDir(page);
  const entries: FolderEntry[] = [
    ...(index.pagesIn.get(dir) ?? []).map((n): FolderEntry => ({ name: `${n}.md`, kind: "file" })),
    ...(index.foldersIn.get(dir) ?? []).map((n): FolderEntry => ({ name: n, kind: "dir" })),
  ];
  const folderBlocked = pageFolderOf(index, page) !== null && fileInPlaceOf(index, join(dir, name)) !== null;
  return { name, blocked: folderBlocked || isNameTaken(name, entries) ? "taken" : null };
}

/** Joining `folder`, a folder without a page, with `page`, a page next to it
 * without a folder (a pair another tool split): the folder takes the page's
 * name. The page itself moves nowhere. */
export function planJoin(snapshot: Snapshot, folder: string, page: string, options: Pick<RelocateOptions, "despiteUnreadable"> = {}): MovePlan | Refusal {
  const { index } = snapshot;
  if (!isListedPage(snapshot, page)) return { kind: "missing", path: page };
  if (!index.folders.has(folder)) return { kind: "missing", path: folder };
  const name = fileNameOf(page);
  if (isReservedPageName(name)) return { kind: "reserved" };
  const dir = pageDir(folder);
  const hasPage = (index.pagesIn.get(dir) ?? []).some((other) => pageFolderOf(index, join(dir, `${other}.md`)) === folder);
  if (pageDir(page) !== dir || hasPage || pageFolderOf(index, page) !== null) return { kind: "notSplit" };
  const onto = fileInPlaceOf(index, join(dir, name));
  if (onto !== null) return { kind: "taken", name, file: onto };
  if (snapshot.unreadable.size > 0 && !options.despiteUnreadable) return { kind: "unreadable", pages: [...snapshot.unreadable.keys()] };

  const moves: PageMove[] = [{ from: folder, to: join(dir, name), join: true }];
  // What was deleted under the folder follows, as under a page that moves.
  const following = followingEntries(snapshot, `${folder}.md`, page);
  const changes = rewrites(snapshot, moves, following, new Map(), new Map());

  const holder = orderHolder(snapshot, dir);
  const orderKept = holder?.file ? withOrderEdit(changes, holder, (current) => joinInOrder(current, fileNameOf(`${folder}.md`), name, rowNames([...listedIn(snapshot.entries, dir)]))) : null;
  return movePlan(snapshot, page, moves, following.trashMoves, changes, orderKept);
}

/** How much of a page `list_tree` reads for the sidebar (fsops::HEAD_BYTES):
 * frontmatter that ends later isn't seen, so its `order:` wouldn't show. */
const LISTED_BYTES = 4096;

function endsWithinListing(text: string): boolean {
  const { bom, frontmatter } = splitMarkdownFile(text);
  // The closing fence's line break isn't counted by trimEnd, CRLF at most.
  return new TextEncoder().encode(bom + frontmatter.trimEnd()).length + 2 <= LISTED_BYTES;
}

/** Moving the row named `moved` (rowName) right before the row named `before`,
 * or last when that is null, among the children of `parent` (a page) or the
 * top-level rows. Every row gets its place in the new list (writeOrder). The
 * rows are those on disk now, in the order they show, so what arrived since
 * the sidebar was listed keeps its place. */
export function planReorder(snapshot: Snapshot, parent: { page: string } | "top", moved: string, before: string | null): MovePlan | Refusal {
  const top = parent === "top";
  if (!top && !fileOf(snapshot, parent.page)) {
    if (snapshot.shortcuts.get(parent.page) === null) return { kind: "order", reason: "shortcut" };
    return isListedPage(snapshot, parent.page) ? { kind: "order", reason: "unusable" } : { kind: "missing", path: parent.page };
  }
  if (snapshot.rootOrder === "unreadable" && top) return { kind: "order", reason: "unusable" };
  const file = top ? (snapshot.rootOrder as PageFile | null) : fileOf(snapshot, parent.page)!;
  const text = file?.text ?? "";

  const dir = top ? "" : pageFolderOf(snapshot.index, parent.page);
  const names = buildPageTree(dir === null ? [] : [...listedIn(snapshot.entries, dir)], readOrder(text)).map(rowName);
  const gone = [moved, ...(before === null ? [] : [before])].find((name) => !names.includes(name));
  if (gone !== undefined) return { kind: "missing", path: dir ? join(dir, gone) : gone };

  const path = top ? ROOT_ORDER_FILE : parent.page;
  const next = movedBefore(names, moved, before);
  const same = next.every((name, i) => name === names[i]);
  const nothing: MovePlan = { kind: "move", path, moves: [], trashMoves: [], writes: [], notUpdated: [], touched: [] };
  if (same) return nothing;
  const edit = writeOrder(text, next);
  if (!edit.ok) return { kind: "order", reason: edit.reason === "unreadable" ? "unusable" : edit.reason };
  if (!top && !endsWithinListing(edit.text)) return { kind: "order", reason: "tooLong" };
  const page = top ? path : (snapshot.shortcuts.get(path) ?? path);
  return { ...nothing, writes: [{ path, text: edit.text, expectedHash: file?.hash ?? "" }], touched: [...new Set([path, ...withShortcuts(snapshot, new Set([page]))])] };
}

export interface DeletePlan {
  kind: "delete";
  /** What goes to `.trash/`: the page and its folder, or a folder alone. */
  paths: string[];
  /** References from other pages into what goes. */
  incoming: { page: string; references: Reference[] }[];
  /** Pages and other files that go along, inside the folder. */
  subpages: string[];
  files: string[];
  /** FORMAT "Trash": ask first when anything links in or anything goes along. */
  confirm: boolean;
}

/** Deleting a page (with its folder), or a folder without a page. */
export function planDelete(snapshot: Snapshot, target: { page: string } | { folder: string }): DeletePlan {
  const paths = "page" in target ? pageSubtree(snapshot.index, target.page) : [target.folder];
  const inside = (path: string) => paths.some((root) => isUnder(path, root));
  const incoming: DeletePlan["incoming"] = [];
  // Only pages that can name something that goes are parsed, as for a rename
  // (mayReferenceMoves): parsing every one froze the window for seconds.
  const goes = (path: string) => paths.some((root) => isUnder(nameKey(path), nameKey(root)));
  const named = [...paths, ...[...snapshot.index.files, ...snapshot.index.folders].filter(goes)].map((path) => path.slice(path.lastIndexOf("/") + 1));
  const mayLinkIn = nameFinder(named);
  for (const [page, file] of snapshot.pages) {
    if (!mayLinkIn(file.text)) continue;
    // (linksInto gives nothing for a page inside what goes.)
    const references = linksInto(file.text, page, snapshot.index, paths);
    if (references.length > 0) incoming.push({ page, references });
  }
  const along = [...snapshot.index.files].filter((file) => inside(file) && !("page" in target && file === target.page));
  const subpages = along.filter((file) => /\.md$/i.test(file));
  const files = along.filter((file) => !/\.md$/i.test(file));
  return { kind: "delete", paths, incoming, subpages, files, confirm: incoming.length > 0 || along.length > 0 };
}

export interface RestorePlan {
  kind: "restore";
  moves: PageMove[];
  /** Restored pages' new texts (when something comes back under a free
   * name: its `title:` and the restored pages' links to it), by their path
   * in `.trash/`. */
  writes: PageWrite[];
  /** What comes back under a free name because its name is taken, with
   * where it was and where it goes (a page and its folder are one entry,
   * the page's). FORMAT "Trash": the caller asks first. */
  renamed: { from: string; to: string }[];
  /** Pages among those whose `title:` is an ordinary property: it is kept,
   * so they show their new file name. */
  untitled: string[];
}

/** `name (n)`, before the extension for a file that isn't a page. */
function numbered(entry: TreeEntry, n: number): string {
  if (entry.kind === "dir") return numberedName(entry.name, n);
  const extension = /.(\.[^.]+)$/.exec(entry.name)?.[1] ?? "";
  return numberedName(entry.name.slice(0, entry.name.length - extension.length), n) + extension;
}

/** The folder of `dir` (whose entries are `here`) that a deleted entry's folder
 * `name` is now: as spelled on disk, or as the page whose folder it was has it
 * when only the page is left (its folder went, empty); null when neither is. */
function folderThere(snapshot: Snapshot, here: readonly FolderEntry[], dir: string, name: string): string | null {
  const folder = dirNamed(here, name);
  if (folder) return folder.name;
  const page = here.find((e) => e.kind === "file" && /.\.md$/i.test(e.name) && nameKey(e.name.slice(0, -3)) === nameKey(name));
  return page && !snapshot.index.filesByKey.has(nameKey(join(dir, name))) ? page.name.slice(0, -3) : null;
}

/** Putting `event`'s entries back, each at its relative path (FORMAT
 * "Trash"). In a deleted event, the folders above what was deleted
 * (`parentsIn`) are walked while the workspace has them (or the page whose
 * folder one is), spelled as on disk; every other entry goes back whole. A
 * page and its folder share a name. Where that name (or a file's) is
 * taken, by what is there or by what comes back with it, they come back
 * under the first free `Name (n)`, the page with `title:`, and the
 * restored pages' links to them follow. Nothing is merged: only a page
 * coming back without a folder next to a folder of its name without a
 * page (its subpages were restored first), or a folder coming back next to
 * a page of its name without one, takes the other as its own. Folders that
 * list as empty are left where they are. */
export function planRestore(snapshot: Snapshot, event: TrashEvent): RestorePlan {
  const parents = parentsIn(event);
  /** What goes back, as names go back: into the folder `dir` of the workspace,
   * from the folder `at` of the event, all of a folder's at once. */
  const places: { list: TreeEntry[]; dir: string; at: string }[] = [];
  const walk = (level: readonly TreeEntry[], dir: string, at: string) => {
    const here = entriesIn(snapshot.entries, dir);
    const whole: TreeEntry[] = [];
    for (const entry of level) {
      const into = parents.has(entry.path) ? folderThere(snapshot, here, dir, entry.name) : null;
      if (into === null) whole.push(entry);
      else walk(entry.children ?? [], join(dir, into), join(at, entry.name));
    }
    const list = holding(whole);
    // A folder whose only files are hidden (`holdsHidden`, list_trash) comes
    // back whole, with them, unless it is a page's own folder: that one stays
    // in .trash/ as before, so its page can take a live folder of its name
    // (its subpages came back first) and is never split from them.
    for (const e of whole) {
      if (e.kind !== "dir" || !e.holdsHidden || list.some((l) => l.kind === "dir" && l.name === e.name)) continue;
      const ownPage = level.some((f) => f.kind === "file" && /.\.md$/i.test(f.name) && nameKey(f.name.slice(0, -3)) === nameKey(e.name));
      if (!ownPage) list.push({ ...e, children: [] });
    }
    places.push({ list, dir, at });
  };
  walk(event.entries, "", "");

  /** The names given to what goes back, by folder. */
  const given = new Set<string>();
  const moves: PageMove[] = [];
  const renamed: RestorePlan["renamed"] = [];
  /** Files coming back under a new name, from and to their path in the event. */
  const virtual: Move[] = [];
  /** Pages coming back under a new name, by their path in the event. */
  const renamedPages = new Map<string, { dir: string; name: string }>();
  const groups = places.flatMap(({ list, dir, at }) => {
    const here = entriesIn(snapshot.entries, dir);
    return nameGroups(list).map((members) => ({ members, dir, at, here }));
  });
  for (const { members, dir, at, here } of groups) {
    const hasPage = members.some((m) => m.kind === "file" && /.\.md$/i.test(m.name));
    const hasDir = members.some((m) => m.kind === "dir");
    /** Whether `m` can go back as `name`, and the name it then gets. */
    const place = (m: TreeEntry, name: string): string | null => {
      const key = entryKey({ name, kind: m.kind });
      if (given.has(join(dir, key))) return null;
      const there = here.filter((e) => entryKey(e) === key);
      if (there.length === 0) return name;
      const livePage = there.find((e) => e.kind === "file" && /.\.md$/i.test(e.name));
      const liveDir = there.find((e) => e.kind === "dir");
      if (there.length !== 1) return null;
      // A page without a folder next to a folder of its name without a page.
      if (m.kind === "file" && !hasDir && liveDir) return name;
      // A folder without a page next to a page of its name without a folder:
      // spelled as the page, so it is that page's.
      if (m.kind === "dir" && !hasPage && livePage) return livePage.name.slice(0, -3);
      return null;
    };
    let n = 1;
    let names: (string | null)[] = [];
    for (; ; n++) {
      names = members.map((m) => place(m, numbered(m, n)));
      if (names.every((name) => name !== null)) break;
    }
    members.forEach((m, i) => {
      const name = names[i]!;
      given.add(join(dir, entryKey({ name, kind: m.kind })));
      moves.push({ from: `${event.folder}/${m.path}`, to: join(dir, name) });
      if (n === 1) return;
      const to = join(at, name);
      if (m.kind === "file" && /.\.md$/i.test(m.name)) renamedPages.set(m.path, { dir, name });
      if (m.kind === "file") virtual.push({ from: m.path, to });
      else for (const file of filesIn(m.children ?? [])) virtual.push({ from: file, to: to + file.slice(m.path.length) });
    });
    if (n > 1) renamed.push({ from: join(dir, members[0].name), to: join(dir, names[0]!) });
  }

  // Every page that comes back, when something comes back under a new name.
  const writes: PageWrite[] = [];
  const untitled: string[] = [];
  if (virtual.length > 0) {
    const files = places.flatMap(({ list }) => filesIn(list));
    // The workspace as the deleted pages knew it: a file there now at a
    // path one of them had (in another letter case, say) came later.
    const theirs = new Set(files.map(nameKey));
    const known = indexOfPaths([...[...snapshot.index.files].filter((f) => !theirs.has(nameKey(f))), ...files], snapshot.index.folders, snapshot.index.ignored);
    const plan = planMoves(known, virtual);
    for (const path of files) {
      const trashed = snapshot.trash.pages.get(`${event.folder}/${path}`);
      if (!trashed) continue;
      let text = rewritePage(trashed.file.text, path, plan).text;
      const renamedTo = renamedPages.get(path);
      if (renamedTo !== undefined) {
        // As a new page with a taken name: `title:` keeps the old title.
        const [oldName, newName] = [fileNameOf(path), renamedTo.name.slice(0, -3)];
        const titled = titleOnRename(text, oldName, displayTitle(oldName, splitMarkdownFile(text).frontmatter), newName);
        if (titled.kind === "text") text = titled.text;
        else untitled.push(join(renamedTo.dir, `${newName}.md`));
      }
      if (text !== trashed.file.text) writes.push({ path: `${event.folder}/${path}`, text, expectedHash: trashed.file.hash });
    }
  }
  return { kind: "restore", moves, writes, renamed, untitled };
}

/** Carries out a plan. Resolves to the pages written (move) or made (create). */
export async function applyPlan(store: PageOpsStore, plan: CreatePlan | DuplicatePlan | MovePlan | DeletePlan | RestorePlan): Promise<WrittenPage[]> {
  switch (plan.kind) {
    case "create":
      return [{ path: plan.path, hash: await store.createPage(plan.path, plan.text, plan.writes ?? []) }];
    case "duplicate":
      return [{ path: plan.path, hash: await store.duplicatePage(plan.from, plan.path, plan.pages, plan.writes) }];
    case "move": {
      const moves = [...plan.moves, ...plan.trashMoves];
      return moves.length === 0 && plan.writes.length === 0 ? [] : store.movePages(moves, plan.writes);
    }
    case "delete":
      await store.moveToTrash(plan.paths);
      return [];
    case "restore":
      return store.restorePages(plan.moves, plan.writes);
  }
}
