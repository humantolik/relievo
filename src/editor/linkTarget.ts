// What a clicked link opens (the owner's Phase 3 request, FORMAT "Links"):
// a page in the app, a website or mail address in the system's own app, or
// nothing, with a short note that says why. Pure: the index is the sidebar's
// last listing (linkResolver.ts), nothing reads the disk.

import type { TrashEvent } from "../lib/api";
import { isReservedPageName, nameKey, pageFileName } from "../lib/fileNames";
import { ignoredPathOf, indexOfPaths, linkPathOf, resolveHrefIn, resolveMarkdownLink, resolveWikilink, wikilinkPath, type WorkspaceIndex } from "../lib/linkResolver";
import { encodeHrefSegment, isExternalHref } from "../lib/links";
import { eventHolding, restorablePaths } from "../lib/pageOps";
import { fileNameOf } from "../lib/pageTitle";
import { wikilinkParts } from "./syntax/wikilinks";

/** A link the person clicked, as the page holds it. */
export type ClickedLink =
  /** A Markdown link or autolink: its destination as Markdown reads it
   * (still %-encoded). */
  | { kind: "markdown"; href: string }
  /** A wikilink (not an embed): its whole source, `[[…]]`. */
  | { kind: "wikilink"; source: string };

export type LinkTarget =
  /** A page of the workspace, spelled as on disk; `fragment` is what comes
   * after `#`, as written (headings.ts finds the heading it names). */
  | { kind: "page"; path: string; fragment: string }
  /** A place on the page the link is on (`#heading`, `[[#heading]]`). */
  | { kind: "self"; fragment: string }
  /** A website or mail address, as the browser should get it. */
  | { kind: "web"; url: string }
  /** A workspace file that isn't a page (a PDF, an image). */
  | { kind: "file"; path: string }
  | { kind: "folder"; path: string }
  /** In a folder the app stays out of (`.notebookignore`): something may well be
   * there, so it isn't missing, and nothing is offered in its place. */
  | { kind: "ignored"; path: string }
  /** `name`: what the link names, for the note. */
  | { kind: "missing"; name: string }
  | { kind: "ambiguous"; name: string; candidates: readonly string[] }
  /** An absolute path, a Windows path, or one that climbs out of the workspace. */
  | { kind: "outside"; href: string }
  /** A scheme that is never opened (`javascript:`, `file:`, `obsidian:`,
   * `data:`, `tel:`…): only websites and mail addresses leave the app. */
  | { kind: "refused"; href: string };

/** The schemes that open outside the app. Each must be in the opener's scope
 * in src-tauri/capabilities/default.json too. */
const WEB = /^(?:https?:\/\/|mailto:)/i;
const WEB_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Something that reads as a URL scheme (`javascript:`), not a Windows drive. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WINDOWS_PATH = /^[a-z]:[\\/]/i;

/** The URL to hand the browser for a website or mail link, or null. Only a
 * destination that starts with one of the web schemes itself counts: no
 * whitespace or control characters before it, which a browser would skip. */
export function webUrl(href: string): string | null {
  if (!WEB.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  return WEB_PROTOCOLS.has(url.protocol) ? url.href : null;
}

const isPage = (path: string) => /.\.md$/i.test(path.slice(path.lastIndexOf("/") + 1));

/** Where a clicked link on `fromPage` leads. */
export function linkTarget(index: WorkspaceIndex, fromPage: string, link: ClickedLink): LinkTarget {
  if (link.kind === "wikilink") {
    const { target, subpath } = wikilinkParts(link.source);
    const name = wikilinkPath(target);
    const found = resolveWikilink(index, fromPage, target);
    switch (found.status) {
      case "found":
        return foundTarget(found.path, found.isFolder, fromPage, subpath);
      case "ambiguous":
        return { kind: "ambiguous", name, candidates: found.candidates };
      case "outside":
        return { kind: "outside", href: name };
      case "missing": {
        const path = name.startsWith("/") ? ignoredPathOf(index, "", encodedPath(name.replace(/^\/+/, ""))) : ignoredPathOf(index, fromPage, encodedPath(name));
        return path === null ? { kind: "missing", name } : { kind: "ignored", path };
      }
    }
  }

  const href = link.href.trim();
  const url = webUrl(href);
  if (url !== null) return { kind: "web", url };
  const hash = href.indexOf("#");
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  const found = resolveMarkdownLink(index, fromPage, href);
  switch (found.status) {
    case "found":
      return foundTarget(found.path, found.isFolder, fromPage, fragment);
    case "ambiguous":
      return { kind: "ambiguous", name: resolveHrefIn(index, fromPage, href) ?? href, candidates: found.candidates };
    case "outside":
      // `//host` and `scheme://` are URLs; an absolute path, a Windows path
      // or `../` above the workspace is a place on this computer.
      if (!WINDOWS_PATH.test(href) && (href.startsWith("//") || (isExternalHref(href) && !href.startsWith("/")))) {
        return { kind: "refused", href };
      }
      return { kind: "outside", href };
    case "missing": {
      const path = ignoredPathOf(index, fromPage, linkPathOf(index, fromPage, href));
      if (path !== null) return { kind: "ignored", path };
      // No page has that name, and it reads as a URL scheme the app doesn't
      // open (`javascript:alert(1)`): it is no page either way.
      if (SCHEME.test(href) && !WINDOWS_PATH.test(href)) return { kind: "refused", href };
      return { kind: "missing", name: resolveHrefIn(index, fromPage, href) ?? href };
    }
  }
}

/** A wikilink's path as a link's: %-encoded. */
const encodedPath = (path: string) => path.split("/").map(encodeHrefSegment).join("/");

function foundTarget(path: string, isFolder: boolean, fromPage: string, fragment: string): LinkTarget {
  if (isFolder) return { kind: "folder", path };
  if (!isPage(path)) return { kind: "file", path };
  if (path === fromPage) return { kind: "self", fragment };
  return { kind: "page", path, fragment };
}

/** What a lone link in a paragraph draws as (FORMAT "Subpage cards"). */
export type CardTarget =
  | { kind: "page"; path: string }
  /** It names a page that isn't there. */
  | { kind: "missing"; name: string }
  | { kind: "ambiguous"; name: string; candidates: readonly string[] }
  /** Nothing is known yet: no listing has come. */
  | { kind: "unknown" };

/** What a link names on `fromPage`, without a heading or a block. */
function linkPath(index: WorkspaceIndex, fromPage: string, link: ClickedLink): string {
  if (link.kind === "markdown") return linkPathOf(index, fromPage, link.href.trim());
  return wikilinkPath(wikilinkParts(link.source).target);
}

/** Whether a link points into a page: a `#heading` or a `^block`. */
function pointsIntoPage(link: ClickedLink): boolean {
  if (link.kind === "markdown") return /#./.test(link.href);
  const { target, subpath } = wikilinkParts(link.source);
  return subpath !== "" || target.includes("^");
}

const beforeFragment = (href: string) => href.split("#", 1)[0];
const endsInMd = (path: string) => /\.md$/i.test(path);

/** Whether a link to something that isn't there names a page: a Markdown link
 * says `.md`, before a query or at its very end (with nothing there to tell,
 * `What?.md`, deleted say, is read as a page's name, not as a query on `What`),
 * and a wikilink says `.md` or no extension at all. */
function namesPage(link: ClickedLink): boolean {
  if (link.kind === "markdown") {
    const path = beforeFragment(link.href.trim());
    return endsInMd(path) || endsInMd(path.split("?", 1)[0]);
  }
  const path = wikilinkPath(wikilinkParts(link.source).target);
  const name = path.slice(path.lastIndexOf("/") + 1);
  return /\.md$/i.test(name) || !/\.[a-z0-9]{1,8}$/i.test(name);
}

/**
 * What a lone link on `fromPage` draws as, or null when it stays a plain link:
 * FORMAT's card is a link to a `.md` file, in the workspace, and not to a
 * `#heading` or `^block`. A card may point anywhere in the workspace, the page
 * it is on too.
 */
export function cardTarget(index: WorkspaceIndex, fromPage: string, link: ClickedLink): CardTarget | null {
  if (linkPath(index, fromPage, link) === "" || pointsIntoPage(link)) return null;
  const target = linkTarget(index, fromPage, link);
  switch (target.kind) {
    case "page":
      return { kind: "page", path: target.path };
    case "self":
      return { kind: "page", path: fromPage };
    case "missing":
      return namesPage(link) ? { kind: "missing", name: target.name } : null;
    case "ambiguous":
      return target.candidates.some(isPage) ? { kind: "ambiguous", name: target.name, candidates: target.candidates } : null;
    default:
      return null;
  }
}

/**
 * Where to make the page a link on `fromPage` names, so that the link then opens
 * it: right where a Markdown link or a wikilink with folders points; a wikilink
 * with a name alone (`[[New idea]]`) leaves the place open, and the page goes next
 * to the one it is linked from. Null when the link names no page, or one that
 * can't be made so: a name FORMAT's rules would change (`What?.md`), a place
 * outside, hidden or kept for files, one the app stays out of.
 */
export function pageToMake(index: WorkspaceIndex, fromPage: string, link: ClickedLink): string | null {
  if (linkTarget(index, fromPage, link).kind !== "missing" || !namesPage(link)) return null;
  let named: string | null;
  if (link.kind === "markdown") named = resolveHrefIn(index, fromPage, link.href.trim());
  else {
    const path = wikilinkPath(wikilinkParts(link.source).target);
    if (path.startsWith("/")) named = path.replace(/^\/+/, "");
    else named = path.includes("/") && !/^\.\.?\//.test(path) ? path : resolveHrefIn(index, fromPage, encodedPath(path));
  }
  if (named === null) return null;
  const folders = named.split("/");
  const name = fileNameOf(folders.pop()!);
  if (folders.some((folder) => folder === "" || folder.startsWith(".") || isReservedPageName(folder)) || isReservedPageName(name) || pageFileName(name) !== name.normalize("NFC")) return null;
  // As the folder is spelled on disk.
  const dir = folders.join("/");
  const place = dir === "" ? "" : `${index.foldersByKey.get(nameKey(dir))?.[0] ?? dir}/`;
  const page = `${place}${name}.md`;
  const then = linkTarget(indexOfPaths([...index.files, page], index.folders, index.ignored), fromPage, link);
  return then.kind === "page" && then.path === page ? page : null;
}

/** What a restore takes back to bring back the page a link on `fromPage` names:
 * the link read as if what `.trash/` holds were in the workspace, at the paths a
 * restore puts it back to. Null when the trash doesn't have it, or has several. */
export function trashEventFor(events: readonly TrashEvent[], fromPage: string, link: ClickedLink): TrashEvent | null {
  const found = linkTarget(indexOfPaths(restorablePaths(events)), fromPage, link);
  return found.kind === "page" ? eventHolding(events, found.path) : null;
}

/** How a list of paths is named in a note: the first few, then how many more. */
function listed(paths: readonly string[], shown = 4): string {
  const head = paths.slice(0, shown).join(", ");
  return paths.length > shown ? `${head} and ${paths.length - shown} more` : head;
}

/** The note shown for a link that doesn't open a page or a website, or null
 * when nothing needs saying. */
export function linkNote(target: LinkTarget): string | null {
  switch (target.kind) {
    case "page":
    case "web":
    case "self":
      return null;
    case "missing":
      return `There is no ${/\.(?!md$)[a-z0-9]{1,8}$/i.test(target.name) ? "file" : "page"} “${target.name.replace(/\.md$/i, "")}” in this notebook.`;
    case "ignored":
      return `The app stays out of ${target.path} (.notebookignore), so it isn't opened here.`;
    case "ambiguous":
      return `"${target.name}" matches more than one page: ${listed(target.candidates)}.`;
    case "file":
      return `${target.path} isn't a page. Opening other files from a link isn't supported yet.`;
    case "folder":
      return `${target.path} is a folder, not a page.`;
    case "outside":
      return `This link leads outside the notebook: ${target.href}`;
    case "refused":
      return `Links like this aren't opened: ${target.href}`;
  }
}
