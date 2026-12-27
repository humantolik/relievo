// Images no page uses any more (PLAN "Empty trash and cleanup", 2026-12-01):
// the files in `_assets` folders that no page links, embeds or names in a
// property, offered to be moved to `.trash/` (never deleted; Restore brings
// them back).
//
// Unknown means used. A file is used when any page might use it, read every
// way the app or real Obsidian would read the page:
// - every reference findReferences finds (Markdown links, images and
//   definitions, wikilinks and embeds, `src`/`href` in HTML, `cover:`,
//   `icon:`, quoted wikilinks in properties), resolved by the app's resolver
//   (a link to a folder uses everything in it; an ambiguous one uses every
//   file it may mean) and by what real Obsidian opens for it (every file of a
//   tie);
// - every text value in the frontmatter (any key, nested too), taken as a
//   path from the page, as a wikilink and as Obsidian would, and every link
//   inside its text; a frontmatter the app can't read is taken line by line;
// - pages in `.trash/` count as users too, from the place a restore puts them
//   back, read against the workspace as it is and as it would be with
//   everything in `.trash/` back: a restore must never come back to a broken
//   image;
// - and a file whose name appears anywhere in any page's text, in whatever form
//   (the owner's rule, gate review of 2026-12-22): in an `obsidian://` or
//   `file://` link, code, a comment, a block a plugin draws, plain text, encoded
//   or not (nameSearch). So a name in use keeps every file of that name, but for one
//   way of using it: a link in a page's text that leads to one other file for
//   certain, for the app and for Obsidian alike, names that file and no other
//   (tester 6: a picture left behind by an undo was kept by one of its name).
// The caller refuses when it can't see every user: a page that can't be read
// (here or in `.trash/`), edits that aren't saved, recovery copies
// (usePageOps.ts). It names the shortcuts and folders the app doesn't read in
// its question instead: they may use a file, and would stop every cleanup.
//
// Only files inside an `_assets` folder (any letter case, at any depth
// below it) that aren't pages are ever offered: files the app put there for a
// page. Images in other places (Obsidian attachment folders) are never offered.

import { readFrontmatter, type YamlValue } from "./frontmatter";
import {
  indexOfPaths,
  namesFile,
  obsidianOpens,
  resolveLinkPath,
  resolvePlainPath,
  resolveWikilink,
  wikilinkPath,
  type Resolution,
  type WorkspaceIndex,
} from "./linkResolver";
import { nameKey } from "./fileNames";
import { onceFor, referencesIn, searchForms, type Reads, type Reference } from "./linkRewrite";
import { splitMarkdownFile } from "./markdownFile";
import type { DeletePlan, Snapshot } from "./pageOps";
import { substringSet } from "./substringSearch";

const isPagePath = (path: string) => /.\.md$/i.test(path.slice(path.lastIndexOf("/") + 1));

/** Whether `path` is a file the cleanup may offer: not a page, inside an
 * `_assets` folder. */
export function inAssetsFolder(path: string): boolean {
  const folders = path.split("/").slice(0, -1);
  return !isPagePath(path) && folders.some((folder) => folder.toLowerCase() === "_assets");
}

/** What a page there may use. */
interface Reader {
  index: WorkspaceIndex;
  /** The files in `folder` at any depth (NFC). */
  under(folder: string): string[];
}

function readerOf(index: WorkspaceIndex): Reader {
  const files = [...index.files].map((file) => file.normalize("NFC"));
  return { index, under: onceFor((folder) => files.filter((file) => file.startsWith(`${folder.normalize("NFC")}/`))) };
}

/** Every file a resolution may mean. */
function filesOf(reader: Reader, found: Resolution): string[] {
  if (found.status === "ambiguous") return [...found.candidates];
  if (found.status !== "found") return [];
  return found.isFolder ? reader.under(found.path) : [found.path];
}

/** A Markdown or HTML path as real Obsidian reads it (`decodeURI`), or null. */
function decodedForObsidian(path: string): string | null {
  try {
    return decodeURI(path);
  } catch {
    return null;
  }
}

/** Every file a reference on `page` may mean, to the app and to Obsidian. */
function usedByReference(reader: Reader, page: string, ref: Pick<Reference, "syntax" | "path">): string[] {
  const found =
    ref.syntax === "wikilink"
      ? resolveWikilink(reader.index, page, ref.path)
      : ref.syntax === "plain"
        ? resolvePlainPath(reader.index, page, ref.path)
        : resolveLinkPath(reader.index, page, ref.path);
  const linkpath = ref.syntax === "wikilink" ? wikilinkPath(ref.path) : ref.syntax === "plain" ? ref.path : decodedForObsidian(ref.path);
  const obsidian = linkpath === null ? [] : obsidianOpens(reader.index, page, linkpath).tied;
  return [...filesOf(reader, found), ...obsidian];
}

/** Every file a text value in the frontmatter of `page` may name: the whole
 * value as one path or wikilink, and every link inside its text, read as a
 * page's text is (`"[[a.png]], [[b.png]]"`, `"see ![x](a.png)"`). */
function usedByValue(reader: Reader, page: string, raw: string): string[] {
  const value = raw.trim();
  if (value === "") return [];
  const inner = /^!?\[\[([^\]]*)\]\]$/.exec(value)?.[1]?.split(/[|#]/)[0] ?? value;
  const inside = /[[<]/.test(value) ? referencesIn(value, namesFile(reader.index, page)) : [];
  return [
    ...filesOf(reader, resolvePlainPath(reader.index, page, inner)),
    ...filesOf(reader, resolveWikilink(reader.index, page, inner)),
    ...obsidianOpens(reader.index, page, wikilinkPath(inner)).tied,
    ...inside.flatMap((ref) => usedByReference(reader, page, ref)),
  ];
}

/** The text values in a page's frontmatter: every value the YAML holds (keys
 * of nested mappings too), or, when the app can't read it, each line's value
 * as written. */
function frontmatterValues(text: string): string[] {
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind === "settings") {
    const out: string[] = [];
    const walk = (value: YamlValue) => {
      if (typeof value === "string") out.push(value);
      else if (Array.isArray(value)) (value as readonly YamlValue[]).forEach(walk);
      else if (value instanceof Map)
        for (const [key, inner] of value) {
          walk(key);
          walk(inner);
        }
    };
    for (const value of frontmatter.settings.values()) walk(value);
    return out;
  }
  if (frontmatter.kind !== "unreadable") return [];
  return splitMarkdownFile(text)
    .frontmatter.split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:-\s+)?(?:[^:'"]*:\s+)?/, "").replace(/^['"]|['"]$/g, ""))
    .filter((value) => value !== "" && value !== "---");
}

/** Adds every file the page `text` (at `page`) may use to `used`, as `reader` resolves. */
function addUsed(used: Set<string>, reader: Reader, page: string, text: string, reads?: Reads) {
  // Each place once, however often the page links to it.
  const places = new Map(referencesIn(text, namesFile(reader.index, page), reads).map(({ syntax, path }) => [`${syntax} ${path}`, { syntax, path }]));
  for (const ref of places.values()) {
    for (const file of usedByReference(reader, page, ref)) used.add(file.normalize("NFC"));
  }
  for (const value of frontmatterValues(text)) {
    for (const file of usedByValue(reader, page, value)) used.add(file.normalize("NFC"));
  }
}

/** What a name can have between its letters where a text spells it: a space as
 * `+` or `\ `, a line it is wrapped over, in a quote too. Left out of the name and
 * of the text alike. */
const loose = (text: string) => text.replace(/[\s\\+>]+/g, "");

/** %-encoding decoded, also next to bytes that aren't UTF-8. */
const percentDecoded = (text: string) =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => new TextDecoder().decode(Uint8Array.from(run.slice(1).split("%"), (hex) => parseInt(hex, 16))));

/** Which of `names` (file names) a page's text holds, letter case and Unicode form
 * ignored, in any form: as written, with Markdown's, YAML's and %-escapes decoded
 * (searchForms), %-encoded more than once (a path inside another link's address),
 * and `loose`. It may say a name that is only part of another one: the cleanup then
 * keeps a file it could have offered, never the other way round. */
function nameSearch(names: Iterable<string>): (text: string) => string[] {
  const byForm = new Map<string, string[]>();
  for (const name of names) {
    const form = loose(nameKey(name));
    byForm.set(form, [...(byForm.get(form) ?? []), name]);
  }
  const wanted = substringSet(byForm.keys());
  return (text) => {
    const forms = new Set<string>();
    for (let form of searchForms(text)) {
      for (let decoded = 0; decoded < 3; decoded++) {
        forms.add(loose(form));
        // (Six forms of a big page take long enough once.)
        if (!/%[0-9a-f]{2}/i.test(form)) break;
        form = nameKey(percentDecoded(form));
      }
    }
    return [...forms].flatMap((form) => [...wanted.allIn(form)]).flatMap((form) => byForm.get(form)!);
  };
}

/** What stands in the place of a link's path: nothing a file's name can hold, or `loose` takes out. */
const MASK = "\u0001";

/** `text` without the paths of its links that lead to one file for certain, however
 * each of `readers` resolves them from `page`. */
function withoutCertainLinks(text: string, page: string, readers: readonly Reader[]): string {
  let out = "";
  let from = 0;
  const links = referencesIn(text, namesFile(readers[0].index, page)).flatMap((ref) => (ref.range ? [{ ...ref, range: ref.range }] : []));
  for (const ref of links.sort((a, b) => a.range.start - b.range.start)) {
    const files = new Set(readers.flatMap((reader) => usedByReference(reader, page, ref)).map((file) => file.normalize("NFC")));
    if (files.size !== 1 || ref.range.start < from) continue;
    out += text.slice(from, ref.range.start) + MASK;
    from = ref.range.end;
  }
  return out + text.slice(from);
}

/** The files in `_assets` folders no page uses (see the top), sorted. Pages in
 * `.trash/` count from where a restore puts them back. */
export function unusedFiles(snapshot: Snapshot): string[] {
  const live = readerOf(snapshot.index);
  // The workspace with everything in `.trash/` back where a restore puts it.
  const restored = readerOf(indexOfPaths([...snapshot.index.files, ...snapshot.trashed], snapshot.index.folders, snapshot.index.ignored));
  const used = new Set<string>();
  for (const [page, file] of snapshot.pages) addUsed(used, live, page, file.text);
  // A shortcut to a page here: its relative links lead elsewhere from there.
  for (const [page, to] of snapshot.shortcuts) if (to !== null) addUsed(used, live, page, snapshot.pages.get(to)?.text ?? "");
  for (const trashed of snapshot.trash.pages.values()) {
    const reads: Reads = new Map();
    addUsed(used, live, trashed.path, trashed.file.text, reads);
    // As withTrash reads a deleted page (linkRewrite.ts). No case is known
    // where only this finds a file; it is read as a restore would read it.
    addUsed(used, restored, trashed.path, trashed.file.text, reads);
  }
  const unused = [...snapshot.index.files].filter((file) => inAssetsFolder(file) && !used.has(file.normalize("NFC")));
  const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
  const named = nameSearch(new Set(unused.map(nameOf)));
  /** The names in a page's text, but for its links to one file for certain. */
  const namesIn = (text: string, page: string, readers: readonly Reader[]) => (named(text).length === 0 ? [] : named(withoutCertainLinks(text, page, readers)));
  // (A page a shortcut leads to is read from there too, where its links may lead elsewhere.)
  const twice = new Set(snapshot.shortcuts.values());
  const appear = new Set([
    ...[...snapshot.pages].flatMap(([page, { text }]) => (twice.has(page) ? named(text) : namesIn(text, page, [live]))),
    ...[...snapshot.trash.pages.values()].flatMap(({ path, file }) => namesIn(file.text, path, [live, restored])),
  ]);
  return unused.filter((file) => !appear.has(nameOf(file))).sort();
}

/** The cleanup's delete (FORMAT "Trash": one `deleted` event, so one Restore
 * brings them all back): the files unused now, of those the person confirmed
 * (`confirmed`; all of them when it is left out), or null when there are none.
 * Planned again after the confirmation, a file a page started using meanwhile
 * stays. */
export function planCleanUp(snapshot: Snapshot, confirmed?: readonly string[]): DeletePlan | null {
  const unused = unusedFiles(snapshot);
  const wanted = confirmed && new Set(confirmed.map((path) => path.normalize("NFC")));
  const paths = wanted ? unused.filter((file) => wanted.has(file.normalize("NFC"))) : unused;
  if (paths.length === 0) return null;
  return { kind: "delete", paths, incoming: [], subpages: [], files: paths, confirm: false };
}
