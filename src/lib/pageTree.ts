// Turns the raw folder listing into sidebar rows: a page `Name.md` and its
// same-name folder (FORMAT "Pages": fileNames.ts's sameName, so `projects/`
// is `Projects.md`'s when no page owns it by its exact name) become one row
// whose children are the folder's contents. A folder without a page is a
// row of its own. `_assets` folders get no row; only the rows leave them
// out, the listing keeps them. A row shows the page's display title
// (pageTitle.ts); pairing, ids and paths stay on the file name. Rows are in
// the parent page's `order:` (pageOrder.ts; the top level's comes from
// `.notebook-root.md`), then by title, Cyrillic in the Ukrainian order.

import { isReservedPageName, nameKey, sameName } from "./fileNames";
import { readOrder, sortByOrder, type Order } from "./pageOrder";
import { displayTitle, fileNameOf } from "./pageTitle";
import { twinMarks } from "./twins";
import { ASSETS_DIR } from "./workspaceLayout";

export interface TreeEntry {
  name: string;
  /** Workspace-relative, '/'-separated. */
  path: string;
  kind: "file" | "dir";
  children?: TreeEntry[];
  /** A page's frontmatter block, when the page starts with one that ends
   * within its first 4 KB: list_tree reads no more of a page. */
  frontmatter?: string;
  /** Only in a `.trash/` listing: a folder holding a hidden file at any
   * depth (not macOS's .DS_Store or AppleDouble files). Hidden entries are
   * never listed, so this is what makes such a folder restorable: it comes
   * back whole, its hidden files with it. */
  holdsHidden?: boolean;
  /** Only on a file that is a shortcut (a symbolic link): where in the
   * workspace it ends, spelled as on disk, or null when the app doesn't read
   * through it: it leads outside or into a folder the app stays out of
   * (`.notebookignore`), or it is in `.trash/`. */
  shortcut?: string | null;
}

export interface PageNode {
  /** Stable key: the page path, or the folder path for a folder-only row. */
  id: string;
  /** What the row shows: the page's display title, or the folder's name. */
  title: string;
  /** Beside the title, when another row next to it shows the same one (twins.ts). */
  mark?: string;
  /** "Projects.md" when the row has a page. */
  pagePath: string | null;
  /** "Projects" when the row has a same-name folder. */
  folderPath: string | null;
  children: PageNode[];
}

const isPage = (e: TreeEntry) => e.kind === "file" && /\.md$/i.test(e.name);

/** `_assets` in any letter case holds a page's files, at any level. It is
 * left out with everything in it before pages are paired with folders: a
 * page whose folder holds only `_assets/` gets no children, and the
 * `_assets/` next to an `_assets.md` page is never that page's folder. */
const isAssetsFolder = (e: TreeEntry) => e.kind === "dir" && nameKey(e.name) === ASSETS_DIR;

/** What of a folder's `entries` the sidebar shows. */
const shownEntries = (entries: TreeEntry[]) => entries.filter((e) => !e.name.startsWith(".") && !isAssetsFolder(e));

/** Every page that has a row (buildPageTree), without working out the rows. */
export function shownPages(entries: TreeEntry[]): TreeEntry[] {
  return shownEntries(entries).flatMap((e) => (e.kind === "dir" ? shownPages(e.children ?? []) : isPage(e) ? [e] : []));
}

/** `names` grouped by nameKey (NFC, letter case ignored). */
function byKey(names: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const key = nameKey(name);
    const group = groups.get(key);
    if (group) group.push(name);
    else groups.set(key, [name]);
  }
  return groups;
}

/** The rows for a folder's `entries`. `order`: the manual order of these
 * rows, from the page the folder belongs to (or `.notebook-root.md` for the
 * top level); none for a folder without a page. */
export function buildPageTree(entries: TreeEntry[], order: Order = { kind: "none" }): PageNode[] {
  return sortByOrder(
    rowsOf(entries),
    order,
    rowName,
    (node) => node.title,
    // (`Day` before `Day (2)`, when both show `Day`.)
    (node) => node.id.replace(/\.md$/i, ""),
  );
}

/** The rows of a folder's entries, before they are sorted. */
function rowsOf(entries: TreeEntry[]): PageNode[] {
  const visible = shownEntries(entries);
  const folders = new Map(visible.filter((e) => e.kind === "dir").map((e) => [e.name, e]));
  const pages = visible.filter(isPage);
  const pageName = (page: TreeEntry) => page.name.slice(0, -3);
  // sameName looks at every name it gets, and only names with the same key
  // can pair: each page gets just those, so a big folder stays quick.
  const folderNames = byKey([...folders.keys()]);
  const pageNames = byKey(pages.map(pageName));

  const nodes: PageNode[] = [];
  const pairedFolders = new Set<TreeEntry>();
  for (const e of pages) {
    const name = pageName(e);
    const key = nameKey(name);
    const folderName = sameName(folderNames.get(key) ?? [], pageNames.get(key) ?? [], name);
    const folder = folderName === null ? undefined : folders.get(folderName);
    if (folder) pairedFolders.add(folder);
    nodes.push({
      id: e.path,
      title: displayTitle(name, e.frontmatter ?? ""),
      pagePath: e.path,
      folderPath: folder?.path ?? null,
      children: folder ? buildPageTree(folder.children ?? [], readOrder(e.frontmatter)) : [],
    });
  }
  for (const folder of folders.values()) {
    if (pairedFolders.has(folder)) continue;
    nodes.push({
      id: folder.path,
      title: folder.name,
      pagePath: null,
      folderPath: folder.path,
      children: buildPageTree(folder.children ?? []),
    });
  }
  for (const [node, mark] of twinMarks(nodes, rowName)) node.mark = mark;
  return nodes;
}

/** The names of a folder's rows as `order:` is matched against them (sortByOrder):
 * the order a rename or move looks for a child's entry in. */
export const rowNames = (entries: TreeEntry[]) => rowsOf(entries).map(rowName);

/** A row's name as `order:` lists it: its page's file name, or its folder's. */
export const rowName = (node: PageNode) => (node.pagePath !== null ? fileNameOf(node.pagePath) : node.id.slice(node.id.lastIndexOf("/") + 1));

/** The rows a folder without a page can join among `siblings`, its level's
 * rows (gap 45): pages with no folder of their own, as a pair another tool
 * split would be. `_assets.md` never gets a folder (FORMAT "Pages"). */
export function joinablePages(siblings: readonly PageNode[]): PageNode[] {
  return siblings.filter((node) => node.pagePath !== null && node.folderPath === null && !isReservedPageName(fileNameOf(node.pagePath)));
}

/** Every page in the raw listing (workspace-relative paths), those in
 * `_assets` folders too: what a typed link can name (links.ts typedHref). */
export function pagePaths(entries: TreeEntry[]): string[] {
  return entries
    .filter((e) => !e.name.startsWith("."))
    .flatMap((e) => (e.kind === "dir" ? pagePaths(e.children ?? []) : isPage(e) ? [e.path] : []));
}

/** The row of the page at `pagePath`, if the tree has one. */
export function pageNode(tree: PageNode[], pagePath: string): PageNode | null {
  for (const node of tree) {
    if (node.pagePath === pagePath) return node;
    const inner = pageNode(node.children, pagePath);
    if (inner) return inner;
  }
  return null;
}

/** The row with id `id` and the row it is under (null at the top level). */
export function pageLevel(tree: PageNode[], id: string, parent: PageNode | null = null): { node: PageNode; parent: PageNode | null } | null {
  for (const node of tree) {
    if (node.id === id) return { node, parent };
    const inner = pageLevel(node.children, id, node);
    if (inner) return inner;
  }
  return null;
}

/** Ids of the rows that contain `pagePath`, outermost first. */
export function ancestorIds(tree: PageNode[], pagePath: string): string[] {
  for (const node of tree) {
    if (node.pagePath === pagePath) return [];
    const inner = ancestorIds(node.children, pagePath);
    if (inner.length > 0 || node.children.some((c) => c.pagePath === pagePath)) return [node.id, ...inner];
  }
  return [];
}

const INBOX = new Set(["вхідні", "inbox"]);

/** The page at the top level that is plainly there for what has no place yet, by its
 * name; null without one, or with two. */
export function inboxOf(tree: readonly PageNode[]): PageNode | null {
  const found = tree.filter(({ pagePath, title }) => pagePath && INBOX.has(title.normalize("NFC").trim().toLowerCase()));
  return found.length === 1 ? found[0] : null;
}
