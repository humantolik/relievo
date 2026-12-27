// "Duplicate": a copy of a page next to it, with its subpages, pictures and other
// files (last week's plan as the start of this week's). Worked out on a snapshot
// like the other page operations (pageOps.ts); the `duplicate_page` command
// (src-tauri/src/pageops/duplicate.rs) checks it and carries it out.
//
// - The copy is called `Name copy`, then `Name copy 2`, …: two rows that read
//   alike in the sidebar would be told apart by nothing.
// - In the copy, a link to something that was copied leads to its copy, and any
//   other link leads where it led. It is the rewrite of a rename, but with the
//   original still there: `[[Monday]]` alone would then find two pages, so it gets
//   its folder.
// - No other page is changed without asking. The copy has files of the same names
//   as the original, so a link elsewhere that finds one of them by its name alone
//   would match both: those are listed, and get their folder once the person says
//   so (sharedLinks).
// - The original is never written, nor is the parent's `order:`: FORMAT says how a
//   page not in it is placed.

import { nameKey, numberedName, pageFileName } from "./fileNames";
import { indexOfPaths, pageFolderOf } from "./linkResolver";
import { mapPath, movesForPage, rewritePage, withTrash, type Reads } from "./linkRewrite";
import { pageDir } from "./links";
import { splitMarkdownFile } from "./markdownFile";
import { displayTitle, fileNameOf, titleOnRename } from "./pageTitle";
import type { PageWrite } from "./api";
import type { MovePlan, Refusal, Snapshot } from "./pageOps";
import { qualifyLinks, sharedLinks, type TakenLink } from "./sameName";
import type { TreeEntry } from "./pageTree";

export interface DuplicatePlan {
  kind: "duplicate";
  /** The page, and its copy. */
  from: string;
  path: string;
  /** Every page the copy gets, by the original's path, with the copy's text. */
  pages: PageWrite[];
  /** Pages whose links get their folder. */
  writes: PageWrite[];
  notUpdated: MovePlan["notUpdated"];
}

export type DuplicateRefusal =
  | Refusal
  /** Something in it leads elsewhere, and a copy of it would too. */
  | { kind: "shortcut"; path: string }
  /** Links on other pages would match the copy's files too: ask first. */
  | { kind: "sharedLinks"; links: TakenLink[] };

const nfc = (path: string) => path.normalize("NFC");
const isUnder = (path: string, root: string) => nfc(path) === nfc(root) || nfc(path).startsWith(`${nfc(root)}/`);

/** The entries right in folder `dir`. */
function entriesOf(entries: readonly TreeEntry[], dir: string): readonly TreeEntry[] {
  return dir.split("/").filter(Boolean).reduce<readonly TreeEntry[]>((at, name) => at.find((e) => e.kind === "dir" && e.name === name)?.children ?? [], entries);
}
const everyFile = (entries: readonly TreeEntry[]): TreeEntry[] => entries.flatMap((e) => (e.kind === "dir" ? everyFile(e.children ?? []) : [e]));

/** `Name copy`, or the first `Name copy 2`, … whose file name nothing there has, with
 * that name. A title so long that its name is cut before the "copy" would be called
 * the same for ever: its name gets a number then, as a new page with a taken name does. */
function copyName(title: string, siblings: readonly TreeEntry[]): { typed: string; name: string } {
  const taken = new Set(siblings.map((e) => nameKey(e.kind === "dir" ? e.name : e.name.replace(/\.md$/i, ""))));
  const base = /^(.*\S) copy(?: \d+)?$/.exec(title)?.[1] ?? title;
  let last = pageFileName(base);
  for (let n = 1; ; n++) {
    const typed = n === 1 ? `${base} copy` : `${base} copy ${n}`;
    const name = pageFileName(typed);
    if (name === last) break;
    if (!taken.has(nameKey(name))) return { typed, name };
    last = name;
  }
  const typed = `${base} copy`;
  for (let n = 2; ; n++) {
    const name = numberedName(pageFileName(typed), n);
    if (!taken.has(nameKey(name))) return { typed, name };
  }
}

/** A copy of `page`; `addFolders`: the person said the links that would match both
 * get their folder. */
export function planDuplicate(snapshot: Snapshot, page: string, addFolders = false): DuplicatePlan | DuplicateRefusal {
  const { index } = snapshot;
  if (snapshot.shortcuts.has(page)) return { kind: "shortcut", path: page };
  const folder = pageFolderOf(index, page);
  const inside = folder === null ? [] : everyFile(entriesOf(snapshot.entries, folder));
  const leading = inside.find((e) => e.shortcut !== undefined);
  if (leading) return { kind: "shortcut", path: leading.path };
  const goes = (path: string) => nfc(path) === nfc(page) || (folder !== null && isUnder(path, folder));
  const unreadable = [...snapshot.unreadable.keys()].filter(goes);
  if (unreadable.length > 0) return { kind: "unreadable", pages: unreadable };
  const own = snapshot.pages.get(page);
  if (!own) return { kind: "missing", path: page };

  const dir = pageDir(page);
  const oldName = fileNameOf(page);
  const oldTitle = displayTitle(oldName, splitMarkdownFile(own.text).frontmatter);
  const { typed, name: newName } = copyName(oldTitle, entriesOf(snapshot.entries, dir));
  const path = dir === "" ? `${newName}.md` : `${dir}/${newName}.md`;
  // A `title:` the name can't do without, where the page's properties can take it;
  // one that is a property of its own, or YAML the app can't read, stays.
  const titled = titleOnRename(own.text, oldName, typed, newName);
  const ownText = titled.kind === "text" ? titled.text : own.text;
  const newTitle = displayTitle(newName, splitMarkdownFile(ownText).frontmatter);

  // The copies come next to what is there.
  const moves = movesForPage(index, page, path);
  const originals = [...index.files].filter(goes);
  const copies = originals.map((file) => mapPath(file, moves));
  const folders = [...index.folders].filter((f) => folder !== null && isUnder(f, folder)).map((f) => mapPath(f, moves));
  const after = indexOfPaths([...index.files, ...copies], [...index.folders, ...folders], index.ignored);
  const plan = withTrash({ before: index, after, moves, titles: new Map([[nameKey(page), { from: oldTitle, to: newTitle }]]) }, snapshot.trashed);

  const reads: Reads = new Map();
  const pages: PageWrite[] = [];
  const notUpdated: MovePlan["notUpdated"] = [];
  for (const [at, file] of snapshot.pages) {
    if (!goes(at)) continue;
    const rewritten = rewritePage(at === page ? ownText : file.text, at, plan, undefined, { reads });
    for (const reference of rewritten.notUpdated) notUpdated.push({ page: mapPath(at, moves), reference });
    pages.push({ path: at, text: rewritten.text, expectedHash: file.hash });
  }

  const links = sharedLinks(index, after, copies, snapshot.pages, reads);
  if (links.length > 0 && !addFolders) return { kind: "sharedLinks", links };
  const writes: PageWrite[] = [];
  for (const [at, file] of snapshot.pages) {
    const here = links.filter((link) => link.page === at);
    if (here.length === 0) continue;
    const done = qualifyLinks(file.text, after, at, here, reads);
    for (const reference of done.notUpdated) notUpdated.push({ page: at, reference });
    if (done.text !== file.text) writes.push({ path: at, text: done.text, expectedHash: file.hash });
  }
  // A page of the original that changes is copied as it was read.
  return { kind: "duplicate", from: page, path, pages, writes, notUpdated };
}
