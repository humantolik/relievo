// One resolver for every link in a page (gap 18): where a Markdown link, an
// image, a wikilink or an embed points, read the way Obsidian reads them, so
// display, clicks, cards, embeds, rename and move, the delete warnings and any
// broken-link check all agree.
//
// The order: relative to the page, then from the workspace root, then a name
// only one file in the workspace has (NFC, letter case ignored, `.md`
// optional, and the end of a path matches whole segments, so `Client A/Brief`
// finds `Projects/Client A/Brief.md`). More than one match is "ambiguous"
// (FORMAT "Links"), never a guess. A path that says it is relative (`./`,
// `../`) has only the first step.
//
// The index comes from the `list_tree` listing: files of every kind, so
// images and PDFs count, and the contents of `_assets`. Dot entries aren't
// linkable, at any depth (FORMAT "Workspace"). Pure functions: nothing reads
// the disk.
//
// What is in a folder the app stays out of (`.notebookignore`) is never listed,
// but for the folder's own page. A link into one finds nothing here, and yet
// may work everywhere else: `ignoredPathOf` tells it from a link to nothing.
//
// A `?` in a Markdown link's path is part of a name when the text up to a later
// `?` or the end names a file here (`What?.md`), or, with nothing here to tell,
// ends in `.md` (links.ts's `pathCut`); else the first one starts a query
// (`photo.png?v=2`). FORMAT writes it bare, as Obsidian reads it.
//
// Obsidian itself doesn't show ambiguity (it picks one), and its tie-breaks
// are unchecked: see docs/format-gaps.md, Batch 4.

import { nameKey, sameName } from "./fileNames";
import { decodeSegment, encodeHrefSegment, pageDir, pathEnd, resolvePath } from "./links";
import type { TreeEntry } from "./pageTree";

export interface WorkspaceIndex {
  /** Every linkable file, workspace-relative and spelled as on disk. */
  readonly files: ReadonlySet<string>;
  /** Every folder that isn't a dot entry, spelled as on disk. */
  readonly folders: ReadonlySet<string>;
  /** Files and folders by nameKey of the whole path. */
  readonly filesByKey: ReadonlyMap<string, readonly string[]>;
  readonly foldersByKey: ReadonlyMap<string, readonly string[]>;
  /** Files by nameKey of their last segment, for matching by name. */
  readonly filesByName: ReadonlyMap<string, readonly string[]>;
  /** Names of the folders and of the pages (without `.md`) right in a folder ("" = the root). */
  readonly foldersIn: ReadonlyMap<string, readonly string[]>;
  readonly pagesIn: ReadonlyMap<string, readonly string[]>;
  /** The folders and files the app stays out of, as `.notebookignore` spells them. */
  readonly ignored: readonly string[];
}

export type Resolution =
  /** `via` says which step found it; "self" is a link to a part of the page
   * it is on (`#heading`, `[[#heading]]`). */
  | { status: "found"; path: string; isFolder: boolean; via: "self" | "relative" | "root" | "name" }
  /** Nothing in the workspace, or only something that isn't linkable. */
  | { status: "missing" }
  /** Several files match, sorted by path. */
  | { status: "ambiguous"; candidates: readonly string[] }
  /** A URL, an absolute path or one that climbs out of the workspace. */
  | { status: "outside" };

const MISSING: Resolution = { status: "missing" };
const OUTSIDE: Resolution = { status: "outside" };

const isDotPath = (path: string) => path.split("/").some((segment) => segment.startsWith("."));

function addTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** An index of `files` (workspace-relative) and of `folders`, on top of those
 * the files are in. Dot entries are left out. `ignored`: WorkspaceIndex's. */
export function indexOfPaths(files: Iterable<string>, folders: Iterable<string> = [], ignored: readonly string[] = []): WorkspaceIndex {
  const fileSet = new Set<string>();
  const folderSet = new Set<string>();
  const filesByKey = new Map<string, string[]>();
  const foldersByKey = new Map<string, string[]>();
  const filesByName = new Map<string, string[]>();
  const foldersIn = new Map<string, string[]>();
  const pagesIn = new Map<string, string[]>();

  const addFolder = (folder: string) => {
    if (folder === "" || folderSet.has(folder)) return;
    folderSet.add(folder);
    addTo(foldersByKey, nameKey(folder), folder);
    addTo(foldersIn, pageDir(folder), folder.slice(folder.lastIndexOf("/") + 1));
    addFolder(pageDir(folder));
  };
  for (const file of files) {
    if (isDotPath(file) || fileSet.has(file)) continue;
    fileSet.add(file);
    addTo(filesByKey, nameKey(file), file);
    const name = file.slice(file.lastIndexOf("/") + 1);
    addTo(filesByName, nameKey(name), file);
    if (/.\.md$/i.test(name)) addTo(pagesIn, pageDir(file), name.slice(0, -3));
    addFolder(pageDir(file));
  }
  for (const folder of folders) if (!isDotPath(folder)) addFolder(folder);
  return { files: fileSet, folders: folderSet, filesByKey, foldersByKey, filesByName, foldersIn, pagesIn, ignored };
}

/** The index of a `list_tree` listing; `ignored`: what `ignored_folders` gives. */
export function workspaceIndex(entries: readonly TreeEntry[], ignored: readonly string[] = []): WorkspaceIndex {
  const files: string[] = [];
  const folders: string[] = [];
  const walk = (list: readonly TreeEntry[]) => {
    for (const entry of list) {
      if (entry.kind === "file") files.push(entry.path);
      else {
        folders.push(entry.path);
        walk(entry.children ?? []);
      }
    }
  };
  walk(entries);
  return indexOfPaths(files, folders, ignored);
}

/** Whether `path`, which nothing listed is at, is in a folder the app stays
 * out of, or a file it stays out of (as a wikilink names it too, without
 * `.md`), so something may be there. The folder's own page is listed when it is
 * there, and so is the folder; neither is when the ignored entry is a file, or
 * a shortcut, through which the app reads nothing. */
export function isInIgnored(index: WorkspaceIndex, path: string): boolean {
  if (index.ignored.length === 0) return false;
  const key = nameKey(path);
  return index.ignored.some((folder) => {
    const at = nameKey(folder);
    const ownPage = `${at}/${at.slice(at.lastIndexOf("/") + 1)}.md`;
    if (key === at || `${key}.md` === at || key === ownPage) return !index.foldersByKey.has(at);
    return key.startsWith(`${at}/`);
  });
}

/** Where a link's path (whole and %-encoded) that finds nothing leads in a
 * folder the app stays out of: relative to the page, else from the root. Null
 * when it names no place in one. */
export function ignoredPathOf(index: WorkspaceIndex, fromPage: string, path: string): string | null {
  if (index.ignored.length === 0) return null;
  const places = saysRelative(path) ? [resolvePath(fromPage, path)] : [resolvePath(fromPage, path), resolvePath("", path)];
  return places.find((place) => place !== null && isInIgnored(index, place)) ?? null;
}

type Found = Extract<Resolution, { status: "found" }>;
type Lookup = { path: string; isFolder: boolean } | Extract<Resolution, { status: "ambiguous" }>;

/** The one path spelled like `path` in `paths` (those with its nameKey): the
 * one equal after NFC when there are several, else they are ambiguous. */
function narrowed(paths: readonly string[] | undefined, path: string, isFolder: boolean): Lookup | null {
  if (!paths) return null;
  if (paths.length === 1) return { path: paths[0], isFolder };
  const wanted = path.normalize("NFC");
  const equal = paths.filter((p) => p.normalize("NFC") === wanted);
  if (equal.length === 1) return { path: equal[0], isFolder };
  return { status: "ambiguous", candidates: [...(equal.length > 1 ? equal : paths)].sort() };
}

type Wanted = "file" | "folder" | "any";

/** The file or folder at exactly `path`, in this order: the spelling as it
 * is, with `.md` (when `orPage`), then the same in another letter case or
 * Unicode form; then a folder. */
function lookup(index: WorkspaceIndex, path: string, wanted: Wanted, orPage = true): Lookup | null {
  if (path === "") return null;
  if (wanted !== "folder") {
    const tries = orPage ? [path, `${path}.md`] : [path];
    for (const p of tries) if (index.files.has(p)) return { path: p, isFolder: false };
    for (const p of tries) {
      const match = narrowed(index.filesByKey.get(nameKey(p)), p, false);
      if (match) return match;
    }
  }
  if (wanted !== "file") {
    if (index.folders.has(path)) return { path, isFolder: true };
    return narrowed(index.foldersByKey.get(nameKey(path)), path, true);
  }
  return null;
}

/** The files whose path ends in `path`, whole segments only, `.md` optional. */
function byName(index: WorkspaceIndex, path: string): Lookup | null {
  const key = nameKey(path);
  const name = key.slice(key.lastIndexOf("/") + 1);
  const matches = (file: string) => {
    const fileKey = nameKey(file);
    return [key, `${key}.md`].some((end) => fileKey === end || fileKey.endsWith(`/${end}`));
  };
  const candidates = [...(index.filesByName.get(name) ?? []), ...(index.filesByName.get(`${name}.md`) ?? [])].filter(matches);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { path: candidates[0], isFolder: false };
  return { status: "ambiguous", candidates: candidates.sort() };
}

const result = (match: Lookup, via: Found["via"]): Resolution => ("status" in match ? match : { status: "found", ...match, via });

/** Whether a path says itself that it is relative: a `.` or `..` segment. */
const saysRelative = (path: string) => path.split("/").some((raw) => /^\.\.?$/.test(decodeSegment(raw)));

/** The steps, for a path as resolvePath takes it: whole and %-encoded. */
function resolveInOrder(index: WorkspaceIndex, fromPage: string, path: string, wanted: Wanted): Resolution {
  const relative = resolvePath(fromPage, path);
  if (relative === null) return OUTSIDE;
  const toFolder = path.endsWith("/");
  const inFolder: Wanted = toFolder ? "folder" : wanted;
  const near = toFolder && wanted === "file" ? null : lookup(index, relative, inFolder);
  if (near) return result(near, "relative");
  if (saysRelative(path)) return MISSING;
  const fromRoot = resolvePath("", path);
  if (fromRoot === null) return OUTSIDE;
  const atRoot = toFolder && wanted === "file" ? null : lookup(index, fromRoot, inFolder);
  if (atRoot) return result(atRoot, "root");
  // A path into a folder the app stays out of isn't one to look for elsewhere.
  if (toFolder || fromRoot === "" || isInIgnored(index, fromRoot)) return MISSING;
  const named = byName(index, fromRoot);
  return named ? result(named, "name") : MISSING;
}

const self = (fromPage: string): Resolution => ({ status: "found", path: fromPage, isFolder: false, via: "self" });

/** Whether a bare path finds one thing next to the page and another from the
 * root. The app goes by the one next to the page, as GitHub and VS Code do; real
 * Obsidian opens the root's (HANDOFF.md, "What real Obsidian does"). Only `./`
 * reads alike in all of them. */
function splitsAtRoot(index: WorkspaceIndex, fromPage: string, path: string, wanted: Wanted): boolean {
  if (saysRelative(path) || (path.endsWith("/") && wanted === "file")) return false;
  const [relative, fromRoot] = [resolvePath(fromPage, path), resolvePath("", path)];
  if (relative === null || fromRoot === null || relative === fromRoot) return false;
  const inFolder: Wanted = path.endsWith("/") ? "folder" : wanted;
  const [near, atRoot] = [lookup(index, relative, inFolder), lookup(index, fromRoot, inFolder)];
  if (!near || !atRoot) return false;
  return !("path" in near && "path" in atRoot && near.path === atRoot.path);
}

/** splitsAtRoot for a link's path part, taken whole. */
export const linkSplitsAtRoot = (index: WorkspaceIndex, fromPage: string, path: string): boolean => splitsAtRoot(index, fromPage, path, "any");

/** splitsAtRoot for a wikilink's path. A leading `/` means the root alone. */
export function wikilinkSplitsAtRoot(index: WorkspaceIndex, fromPage: string, target: string): boolean {
  const path = wikilinkPath(target);
  return path !== "" && !path.startsWith("/") && splitsAtRoot(index, fromPage, asHref(path), "file");
}

/** resolveMarkdownLink for a link's path part, taken whole: what `linkPathOf`
 * cut off, or what a rewrite writes. */
export function resolveLinkPath(index: WorkspaceIndex, fromPage: string, path: string): Resolution {
  return path === "" ? self(fromPage) : resolveInOrder(index, fromPage, path, "any");
}

/** Whether a link's path, taken whole, names something in the workspace. */
export const namesFile =
  (index: WorkspaceIndex, fromPage: string) =>
  (path: string): boolean => {
    const { status } = resolveLinkPath(index, fromPage, path);
    return status === "found" || status === "ambiguous";
  };

/** The path part of a Markdown link's destination, as written: its `#fragment`
 * and `?query` cut off, a `?` kept when it is part of a name here (links.ts,
 * `pathEnd`). */
export function linkPathOf(index: WorkspaceIndex, fromPage: string, href: string): string {
  return href.slice(0, pathEnd(href, namesFile(index, fromPage)));
}

/** Where a Markdown link or image on `fromPage` points. `href` is the
 * destination as Markdown reads it (backslash escapes and character references
 * decoded): still %-encoded, `?query` and `#fragment` allowed. A link can
 * reach a folder; a page of that name comes first, unless the link ends in
 * `/`. */
export function resolveMarkdownLink(index: WorkspaceIndex, fromPage: string, href: string): Resolution {
  return resolveLinkPath(index, fromPage, linkPathOf(index, fromPage, href));
}

/** links.ts's resolveHref with the listing at hand: the path a link names
 * relative to its page, whether or not anything is there, a `?` in a name kept. */
export function resolveHrefIn(index: WorkspaceIndex, fromPage: string, href: string): string | null {
  return resolvePath(fromPage, linkPathOf(index, fromPage, href));
}

/** A path taken as written, in the form resolvePath takes. */
const asHref = (path: string) => path.split("/").map(encodeHrefSegment).join("/");

/** A wikilink's path part: what comes before a `^block`, without spaces at
 * its ends. `target` is wikilinkParts's `target` (editor/syntax/wikilinks.ts),
 * or what comes before the first `#` or `|`. Typed names never hold a `^`
 * (FORMAT "File names": Obsidian can't link to them). */
export function wikilinkPath(target: string): string {
  const block = target.indexOf("^");
  return (block < 0 ? target : target.slice(0, block)).trim();
}

/** Where a wikilink or embed on `fromPage` points. Nothing in it is decoded;
 * a leading `/` means the root; only files count. */
export function resolveWikilink(index: WorkspaceIndex, fromPage: string, target: string): Resolution {
  const path = wikilinkPath(target);
  if (path === "") return self(fromPage);
  if (path.startsWith("/")) {
    const fromRoot = resolvePath("", asHref(path.replace(/^\/+/, "")));
    if (fromRoot === null) return OUTSIDE;
    const match = lookup(index, fromRoot, "file");
    return match ? result(match, "root") : MISSING;
  }
  return resolveInOrder(index, fromPage, asHref(path), "file");
}

/** Where a plain path in `cover:` or `icon:` on `fromPage` points (FORMAT
 * "Frontmatter keys"): relative to the page, taken whole, with real spaces. */
export function resolvePlainPath(index: WorkspaceIndex, fromPage: string, value: string): Resolution {
  if (value === "") return MISSING;
  const relative = resolvePath(fromPage, asHref(value));
  if (relative === null) return OUTSIDE;
  const match = lookup(index, relative, "file", false);
  return match ? result(match, "relative") : MISSING;
}

/** The page's same-name folder as spelled on disk (FORMAT "Pages"), or null. */
export function pageFolderOf(index: WorkspaceIndex, pagePath: string): string | null {
  const dir = pageDir(pagePath);
  const name = pagePath.slice(pagePath.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const folder = sameName(index.foldersIn.get(dir) ?? [], index.pagesIn.get(dir) ?? [], name);
  if (folder === null) return null;
  return dir === "" ? folder : `${dir}/${folder}`;
}

/** What goes with a page when it moves or is deleted: the page, and its
 * folder (with `_assets`) when it has one. */
export function pageSubtree(index: WorkspaceIndex, pagePath: string): string[] {
  const folder = pageFolderOf(index, pagePath);
  return folder === null ? [pagePath] : [pagePath, folder];
}

// ---------------------------------------------------------------------------
// What real Obsidian opens (BB-11)

/** Which file real Obsidian opens for a link. */
export interface ObsidianPick {
  /** The file, or null when it opens none (a click there makes a new page). */
  path: string | null;
  /** Every file it may open: `path` and those whose paths are as long, which
   * Obsidian tells apart only by the order it listed them in (not known here). */
  tied: readonly string[];
}

const NOTHING: ObsidianPick = { path: null, tied: [] };
const lastOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Which file real Obsidian opens for `linkpath` on `fromPage`: a wikilink's
 * path (wikilinkPath), or a Markdown link's path as Obsidian decodes it. Its own
 * `getLinkpathDest`, read from the installed Obsidian's code on 2026-12-01
 * (the parts the app relies on are checked in a real run by `pnpm e2e:obsidian`):
 * 1. The files with the link's last name (with `.md` added, unless a file has
 *    the name as written); none, nothing. A bare name only one file has opens it.
 * 2. `./` and `../` paths: the file at that path from the page, if there.
 * 3. The file at that path from the root (a leading `/` allows nothing else).
 * 4. Else those whose path ends in it (as text, not whole segments): first those
 *    whose path starts with the page's folder (as text too), then the others,
 *    each shortest path first.
 * Letter case doesn't count (the app also ignores Unicode form). Unlike the
 * app's resolver it never says "ambiguous": the app shows such a link so, while
 * Obsidian picks one.
 */
export function obsidianOpens(index: WorkspaceIndex, fromPage: string, linkpath: string): ObsidianPick {
  if (linkpath === "") return { path: fromPage, tied: [fromPage] };
  const one = (path: string): ObsidianPick => ({ path, tied: [path] });
  let wanted = nameKey(linkpath);
  let name = lastOf(wanted);
  let named = name.includes(".") ? index.filesByName.get(name) : undefined;
  if (!named?.length) {
    wanted = nameKey(`${linkpath}.md`);
    name = lastOf(wanted);
    named = index.filesByName.get(name);
  }
  if (!named?.length) return NOTHING;
  if (name === wanted && named.length === 1) return one(named[0]);
  const at = (path: string) => named!.find((file) => nameKey(file) === path);
  let folder = nameKey(dirOf(fromPage));
  if (wanted.startsWith("./") || wanted.startsWith("../")) {
    if (wanted.startsWith("./../")) wanted = wanted.slice(2);
    if (wanted.startsWith("./")) wanted = wanted.slice(2);
    else
      while (wanted.startsWith("../")) {
        wanted = wanted.slice(3);
        folder = dirOf(folder);
      }
    if (folder !== "") folder += "/";
    wanted = folder + wanted;
    const relative = at(wanted);
    if (relative) return one(relative);
  }
  if (wanted.startsWith("/")) wanted = wanted.slice(1);
  const fromRoot = at(wanted);
  if (fromRoot) return one(fromRoot);
  if (linkpath.startsWith("/")) return NOTHING;
  const ending = named.filter((file) => nameKey(file).endsWith(wanted));
  const near = ending.filter((file) => nameKey(file).startsWith(folder));
  const group = near.length > 0 ? near : ending;
  if (group.length === 0) return NOTHING;
  const shortest = Math.min(...group.map((file) => file.length));
  const tied = group.filter((file) => file.length === shortest).sort();
  return { path: tied[0], tied };
}

/** A link that an operation makes real Obsidian open another file for. */
export interface ObsidianTaken {
  /** What it opens now (before the operation). */
  opened: ObsidianPick;
  /** The file the operation makes or moves that it would open, or may open
   * in a tie, at its path after the operation. */
  wouldOpen: string;
}

/**
 * Whether an operation that makes or moves files makes real Obsidian open one
 * of them for a link instead of the file it opens now (BB-11): `was`, the
 * link's path read on `on` in `before`; `now`, its path read on `onNew` in
 * `after`; `map`, where a file is after the operation; `changed`, the files it
 * makes or moves, at their paths after it (NFC). Null when the link opens
 * nothing now (it may be waiting for that file), or would open the same file,
 * or one of those it could open now in a tie. The rewriter holds back what
 * this says (linkRewrite.ts) and the page operations ask about it
 * (sameName.ts): one rule, so a link is never held without being asked about.
 */
export function obsidianTakenBy(
  before: WorkspaceIndex,
  on: string,
  was: string,
  after: WorkspaceIndex,
  onNew: string,
  now: string,
  map: (path: string) => string,
  changed: ReadonlySet<string>,
): ObsidianTaken | null {
  const opened = obsidianOpens(before, on, was);
  if (opened.path === null) return null;
  const nfc = (path: string) => path.normalize("NFC");
  const could = new Set(opened.tied.map((path) => nfc(map(path))));
  const wouldOpen = obsidianOpens(after, onNew, now).tied.find((path) => changed.has(nfc(path)) && !could.has(nfc(path)));
  return wouldOpen === undefined ? null : { opened, wouldOpen };
}
