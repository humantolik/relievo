// A page that would take the name of a page in another folder (black-box
// BB-11; FORMAT "File names", the owner's decision of 2026-12-01).
//
// A link that finds a page by its name alone (`[[Child]]`, `[c](Child.md)`)
// opens, in Obsidian, whichever page of that name Obsidian picks
// (linkResolver.ts, obsidianOpens). A new page, a rename or a move can give a
// page a name that makes Obsidian pick it instead of the page such a link
// opens now: the link then opens another page without its text changing. So
// before such an operation the app asks, listing those links, and only adds
// the folder to them (`[[Child]]` → `[[Target/Child]]`) when the person says
// so (pageOps.ts plans it; the dialog is in src/ui/Dialogs.tsx).
//
// - Only links whose page in Obsidian really changes are listed: a link that
//   opens nothing now (a page the person meant to make), or that would still
//   open the same page, is not. Two paths of the same length tie in
//   Obsidian's pick, and it takes the one it listed first, which the app
//   can't know: a tie that may send a link to the page counts. One rule
//   (linkResolver.ts obsidianTakenBy) for what is listed here and what the
//   rewriter holds back, the moved page's own links included.
// - A link that is a tie now opens one of several pages, and the app can't
//   tell which: it is listed with all of them, and adding a folder would pin
//   it to one the person may never have seen it open, so it stays as it is.
// - The folder is added as the rewriter writes a wikilink's path: the
//   shortest end of the page's path that both Obsidian and the app read as
//   that page, else a relative path. A Markdown link or HTML gets the relative
//   path the app writes (FORMAT "Links"). Everything else in a link stays.
// - Pages in `.trash/` aren't looked at: Obsidian doesn't see them (a rename
//   or move still rewrites their links as before, FORMAT "Trash").
//
// Pure functions: nothing reads the disk.

import { firstFreeName, nameKey, numberedName, pageFileName, type FolderEntry } from "./fileNames";
import {
  namesFile,
  obsidianOpens,
  obsidianTakenBy,
  resolveLinkPath,
  resolveWikilink,
  wikilinkSplitsAtRoot,
  type ObsidianPick,
  type WorkspaceIndex,
} from "./linkResolver";
import { mapPath, nameFinder, onceFor, referencesIn, replacePaths, type Move, type NotUpdated, type Reads, type Reference } from "./linkRewrite";
import { isExternalHref, pageDir, relativeHref } from "./links";

/** A link that would open another page in Obsidian after the operation. */
export interface TakenLink {
  /** The page that holds it, where it is before the operation. */
  page: string;
  /** The link as the person knows it: `[[Child]]`, `![[Child]]`,
   * `up: "[[Child]]"`, `[…](Child.md)`. */
  shown: string;
  /** The page it opens now in Obsidian: one, or, in a tie, those it opens
   * one of by an order the app can't know (sorted). */
  opened: string[];
  /** The file the operation makes or moves that it would open instead (or
   * may, in a tie), at its path after the operation. */
  wouldOpen: string;
  /** Its number in referencesIn of the page's text after the operation. */
  at: number;
  /** Its path with the folder added, or null when no path that opens the page
   * can be written there (a wikilink can't hold `#`, `^`, `[`, `]`, `|`), or
   * when it is a tie now (`opened` has several: which one to keep can't be told). */
  qualified: string | null;
}

/** What an operation changes, as the check needs it. */
export interface Change {
  before: WorkspaceIndex;
  after: WorkspaceIndex;
  /** A rename or move's moves; none for a new page. */
  moves: readonly Move[];
  /** The files the operation makes or moves, at their paths after it. */
  changed: readonly string[];
  /** What the operation has read already, and adds to. */
  reads?: Reads;
}

/** A page's text before and after the operation (its links rewritten). */
export interface PageText {
  path: string;
  before: string;
  after: string;
}

const nfc = (path: string) => path.normalize("NFC");
const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** What Obsidian reads as a link's path: a wikilink's as written, a Markdown
 * link's with `decodeURI` (HANDOFF "What real Obsidian does"; raw HTML reads a
 * bare path as Markdown does). Null for what isn't a link to a file of the
 * workspace (a URL, `cover:` and `icon:`, which are read from the page). */
function obsidianPath(ref: Reference): string | null {
  if (ref.syntax === "wikilink") return ref.path;
  if (ref.syntax !== "href" || isExternalHref(ref.path)) return null;
  try {
    return decodeURI(ref.path);
  } catch {
    return null;
  }
}

/** The link as the person knows it. */
function shownAs(ref: Reference): string {
  switch (ref.kind) {
    case "wikilink":
      return `[[${ref.raw}]]`;
    case "embed":
      return `![[${ref.raw}]]`;
    case "image":
      return `![…](${ref.raw})`;
    case "definition":
      return `[…]: ${ref.raw}`;
    case "html":
      return `<… "${ref.raw}">`;
    case "link":
      return `[…](${ref.raw})`;
    default:
      return `${ref.key ?? ""}: "[[${ref.raw}]]"`;
  }
}

/** The links in `pages` that Obsidian would send to a file the operation
 * makes or moves instead of the page they open now. */
export function takenLinks(change: Change, pages: Iterable<PageText>): TakenLink[] {
  const changed = new Set(change.changed.map(nfc));
  const mayName = nameFinder(new Set(change.changed.map(lastSegment)));
  const taken: TakenLink[] = [];
  for (const page of pages) {
    // Only a page that names one of them can hold such a link.
    if (!mayName(page.after)) continue;
    const onNew = mapPath(page.path, change.moves);
    const before = referencesIn(page.before, namesFile(change.before, page.path), change.reads);
    const after = referencesIn(page.after, namesFile(change.after, onNew), change.reads);
    // The rewriter changes path parts only, so the references pair up.
    if (before.length !== after.length) continue;
    /** What takes a link like `ref`, and its path with the folder added. */
    const takenBy = onceFor((link) => {
      const [was, now, ref] = JSON.parse(link) as [string, string, Pick<Reference, "syntax" | "path">];
      const found = obsidianTakenBy(change.before, page.path, was, change.after, onNew, now, (p) => mapPath(p, change.moves), changed);
      if (found === null) return null;
      const { opened, wouldOpen } = found;
      const tie = opened.tied.length > 1;
      return { opened: opened.tied, wouldOpen, qualified: tie ? null : qualify(change.after, onNew, ref, mapPath(opened.tied[0], change.moves)) };
    });
    after.forEach((ref, at) => {
      const [was, now] = [obsidianPath(before[at]), obsidianPath(ref)];
      if (was === null || now === null) return;
      const found = takenBy(JSON.stringify([was, now, { syntax: ref.syntax, path: ref.path }]));
      if (found === null) return;
      taken.push({ page: page.path, shown: shownAs(before[at]), opened: [...found.opened], wouldOpen: found.wouldOpen, at, qualified: found.qualified });
    });
  }
  return taken;
}

/** The links on `pages` (as they are) that find a file by its name alone, and
 * would find its copy too once `copies` are there: the app would call them
 * ambiguous, or Obsidian open the copy. Each with the path that keeps it. */
export function sharedLinks(before: WorkspaceIndex, after: WorkspaceIndex, copies: readonly string[], pages: ReadonlyMap<string, { text: string }>, reads?: Reads): TakenLink[] {
  const mayName = nameFinder(new Set(copies.map(lastSegment)));
  const shared: TakenLink[] = [];
  for (const [page, { text }] of pages) {
    if (!mayName(text)) continue;
    // (Where a link leads takes a look at every file: each place once.)
    const findIn = (index: WorkspaceIndex) => ({ wikilink: onceFor((path) => resolveWikilink(index, page, path)), other: onceFor((path) => resolveLinkPath(index, page, path)) });
    const [inBefore, inAfter] = [findIn(before), findIn(after)];
    const [pickBefore, pickAfter] = [onceFor((path) => obsidianOpens(before, page, path)), onceFor((path) => obsidianOpens(after, page, path))];
    referencesIn(text, namesFile(before, page), reads).forEach((ref, at) => {
      const path = obsidianPath(ref);
      if (path === null) return;
      const by = ref.syntax === "wikilink" ? "wikilink" : "other";
      const [was, now] = [inBefore[by](ref.path), inAfter[by](ref.path)];
      if (was.status !== "found") return;
      const same = now.status === "found" && nfc(now.path) === nfc(was.path);
      const [picked, pick] = [pickBefore(path), pickAfter(path)];
      const sameInObsidian = picked.path === null || (pick.tied.length === 1 && pick.path === picked.path);
      if (same && sameInObsidian) return;
      shared.push({ page, shown: shownAs(ref), opened: [was.path], wouldOpen: now.status === "ambiguous" ? (now.candidates.find((c) => nfc(c) !== nfc(was.path)) ?? was.path) : (pick.path ?? was.path), at, qualified: qualify(after, page, ref, was.path) });
    });
  }
  return shared;
}

const unique = (pick: ObsidianPick, path: string) => pick.tied.length === 1 && pick.path === path;
/** What a wikilink's path can't hold (FORMAT "File names"). */
const CANT_HOLD = /[#|^[\]\r\n]/;

/** The path `ref` on `on` gets so that it opens `target` (both after the
 * operation), in Obsidian and in the app, or null. */
function qualify(index: WorkspaceIndex, on: string, ref: Pick<Reference, "syntax" | "path">, target: string): string | null {
  if (ref.syntax === "href") {
    const omitMd = /\.md$/i.test(target) && !/\.md$/i.test(lastSegment(decodeURIComponentSafe(ref.path)));
    const href = relativeHref(on, target);
    return omitMd ? href.replace(/\.md$/i, "") : href;
  }
  const omitMd = /\.md$/i.test(target) && !/\.md$/i.test(lastSegment(ref.path));
  const strip = (p: string) => (omitMd ? p.replace(/\.md$/i, "") : p);
  const relative = () => {
    const from = pageDir(on).split("/").filter(Boolean);
    const to = target.split("/");
    let common = 0;
    while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
    const p = strip([...from.slice(common).map(() => ".."), ...to.slice(common)].join("/"));
    return p.startsWith("../") ? p : `./${p}`;
  };
  const candidates: string[] = [];
  if (ref.path.startsWith("/")) candidates.push(`/${strip(target)}`);
  else if (ref.path.split("/").some((s) => s === "." || s === "..")) candidates.push(relative());
  else {
    const segments = target.split("/");
    const written = ref.path.split("/").filter(Boolean).length;
    for (let k = written; k <= segments.length; k++) candidates.push(strip(segments.slice(-k).join("/")));
    candidates.push(relative());
  }
  // As the rewriter picks one: the first the app reads as that page, or the
  // relative path when Obsidian's root would take that one; and Obsidian must
  // open that page too.
  for (const candidate of candidates) {
    const app = resolveWikilink(index, on, candidate);
    if (app.status !== "found" || nfc(app.path) !== nfc(target)) continue;
    const written = wikilinkSplitsAtRoot(index, on, candidate) ? relative() : candidate;
    if (!CANT_HOLD.test(written) && unique(obsidianOpens(index, on, written), target)) return written;
  }
  return null;
}

function decodeURIComponentSafe(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** `text` (a page's after the operation, at `on` then) with the folder added
 * to `links` (takenLinks' for that page). Links that can't take it stay, and
 * are reported: a tie now as "obsidian-tie", else as a wikilink that can't
 * hold the path. */
export function qualifyLinks(text: string, index: WorkspaceIndex, on: string, links: readonly TakenLink[], reads?: Reads): { text: string; notUpdated: NotUpdated[] } {
  const paths = new Map<number, string>();
  const notUpdated: NotUpdated[] = [];
  const refs = referencesIn(text, namesFile(index, on), reads);
  for (const link of links) {
    const ref = refs[link.at];
    if (link.opened.length > 1) notUpdated.push({ kind: ref.kind, path: ref.path, reason: "obsidian-tie" });
    else if (link.qualified === null) notUpdated.push({ kind: ref.kind, path: ref.path, reason: "wikilink-cant-hold-path" });
    else paths.set(link.at, link.qualified);
  }
  const replaced = replacePaths(text, paths, namesFile(index, on), reads);
  return { text: replaced.text, notUpdated: [...notUpdated, ...replaced.notUpdated] };
}

/**
 * A name to offer instead of `typed` for a page in folder `dir` (whose entries
 * are `here`, without the page's own when it is renamed): `typed (2)`,
 * `typed (3)`, …, the first whose file name no file in the workspace has (so it
 * takes no link from any page) and that is free in `dir`.
 */
export function freeName(index: WorkspaceIndex, here: readonly FolderEntry[], typed: string): string {
  const base = typed.trim();
  for (let n = 2; ; n++) {
    // (A long one is cut in front of the number, or every name would be the same.)
    const file = numberedName(pageFileName(base), n);
    const name = pageFileName(`${base} (${n})`) === file ? `${base} (${n})` : file;
    if (index.filesByName.has(nameKey(`${file}.md`))) continue;
    if (firstFreeName(file, here) !== file) continue;
    return name;
  }
}
