// Relative links between pages and their files, written the way the format
// asks: standard Markdown, relative to the page and saying so (`./`, `../`),
// spaces as %20, so the files open the same in Obsidian, VS Code and GitHub.

import { nameKey } from "./fileNames";

/** Characters that would end or confuse a Markdown link destination (FORMAT
 * "Links"). Other characters, Cyrillic included, are written as they are.
 *
 * `$ & + , ; = @` and `:` stay bare: they're valid in a URL path, and Obsidian
 * reads link paths with decodeURI, which leaves their %-forms encoded, so
 * `[x](R%26D.md)` doesn't open `R&D.md` there and a click makes a new page
 * named `R%26D.md` (checked in Obsidian 1.14.5 and 1.15.0, 2026-11-03). `?` stays
 * bare for the same reason: Obsidian opens `What?.md`, though GitHub reads a
 * query there. `#` has the same problem but can't stay bare, since it ends the
 * path everywhere: `%23`, which Obsidian can't open and nothing can there. Typed
 * names drop both (FORMAT "Names that aren't portable"). */
const UNSAFE = /[\s%#()<>[\]`^{}|\\"\u0000-\u001f\u007f]/g;

/** `&` where it would start a character reference: Markdown would read
 * `A&copy;B.md` as `A©B.md`. */
const CHARACTER_REFERENCE = /&(?=[A-Za-z][A-Za-z0-9]{0,31};)/g;

export function encodeHrefSegment(segment: string): string {
  // encodeURIComponent leaves "(" and ")" alone, so ASCII is done by hand.
  return segment
    .replace(UNSAFE, (c) =>
      c.charCodeAt(0) < 128 ? `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}` : encodeURIComponent(c),
    )
    .replace(CHARACTER_REFERENCE, "%26");
}

export function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** "Projects/Client A.md" -> "Projects" ("" at the workspace root). */
export function pageDir(pagePath: string): string {
  return pagePath.split("/").slice(0, -1).join("/");
}

/** "Projects/Client A.md" -> "Projects/Client A": where its subpages and files live. */
export function pageFolder(pagePath: string): string {
  return pagePath.replace(/\.md$/i, "");
}

/** The link a page uses for a workspace file (FORMAT "Links"), e.g. from
 * "Projects/Client A.md" to "Projects/Client A/my photo.png" ->
 * "./Client%20A/my%20photo.png". One going up starts with "../"; any other
 * with "./", at the top level too: every program reads that alike, a file added
 * later can't change where it goes (Obsidian reads a bare path from the
 * workspace root first), and a first segment with ':' (Finder stores a "/"
 * typed in a name as ':') doesn't read as a URL scheme. */
export function relativeHref(fromPage: string, target: string): string {
  const from = pageDir(fromPage).split("/").filter(Boolean);
  const to = target.split("/");
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  const up = from.slice(common).map(() => "..");
  const down = to.slice(common).map(encodeHrefSegment);
  return [...(up.length > 0 ? up : ["."]), ...down].join("/");
}

/** Schemes that make a link external without "//" after them: `mailto:`
 * (bare emails are read as such links), `tel:`, `obsidian:` and `data:`
 * (images). Any other `word:` at the start of a link is part of a relative
 * path, as in `Q1:Q2/photo.png` (see relativeHref). */
const SCHEMES_WITHOUT_SLASHES = new Set(["mailto", "tel", "obsidian", "data"]);

/** A Windows path, `C:\…` or `C:/…`: no URL, and no path in the workspace. */
const WINDOWS_PATH = /^[a-z]:[\\/]/i;

/** True for links that leave the workspace: `scheme://…` URLs, the schemes
 * above, "//host" and absolute paths. */
export function isExternalHref(href: string): boolean {
  if (href.startsWith("/")) return true;
  if (WINDOWS_PATH.test(href)) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1];
  if (scheme === undefined) return false;
  return href.startsWith("//", scheme.length + 1) || SCHEMES_WITHOUT_SLASHES.has(scheme.toLowerCase());
}

/** What a name's last part looks like when it has an extension of its own. */
const HAS_EXTENSION = /\.[a-z0-9]{1,8}$/i;

/**
 * Which of `cuts` a link's path ends at: `cuts` are the texts up to each `?` in
 * it, in order, and the whole path last. The longest that `names` knows is the
 * path. With none of them there to tell, a `?` in a folder's name stays part of
 * it: the text up to the end of its segment is something `names` knows
 * (`What?/gone.png`, while `What?/` or `What?.md` is there). After those, the
 * longest that ends in `.md` is a page's name (a deleted `What?.md` next to a live
 * `What.md`, say), unless the text before the `?` already looks like a file with
 * a query of its own (`Plan.md?x=a.md`, `photo.png?v=2`). Else that `?` starts a
 * query. Without `names` there is no listing to ask: the first `?` starts a query.
 */
export function pathCut(cuts: readonly string[], names?: (path: string) => boolean): number {
  if (!names) return 0;
  const last = cuts.length - 1;
  for (let cut = last; cut > 0; cut--) if (names(cuts[cut])) return cut;
  const whole = cuts[last];
  let first = 0;
  while (first < last) {
    const slash = whole.indexOf("/", cuts[first].length);
    if (slash < 0 || !names(whole.slice(0, slash))) break;
    first++;
  }
  const head = cuts[first];
  if (head !== "" && !HAS_EXTENSION.test(head.slice(head.lastIndexOf("/") + 1))) {
    for (let cut = last; cut > first; cut--) if (/\.md$/i.test(cuts[cut])) return cut;
  }
  return first;
}

/**
 * Where a link's path part ends in `href`. The first `#` always ends it. A `?`
 * belongs to the path when pathCut says so (`names` takes the text whole, as
 * written), so a bare `What?.md` is a name; else the first `?` starts a query
 * (`photo.png?v=2`). Without a listing to ask, nothing names a file.
 */
export function pathEnd(href: string, names?: (path: string) => boolean): number {
  const hash = href.indexOf("#");
  const end = hash < 0 ? href.length : hash;
  const marks: number[] = [];
  for (let at = href.indexOf("?"); at >= 0 && at < end; at = href.indexOf("?", at + 1)) marks.push(at);
  if (marks.length === 0) return end;
  const ends = [...marks, end];
  return ends[pathCut(ends.map((at) => href.slice(0, at)), names)];
}

/** The workspace-relative path a page's relative link points to, or null for
 * external links, Windows paths and links that climb out of the workspace.
 * This has no listing, so a `?` always starts a query: for a link that may name
 * a page like `What?.md`, ask linkResolver.ts, which has one (`resolveHrefIn`). */
export function resolveHref(fromPage: string, href: string): string | null {
  if (isExternalHref(href) || WINDOWS_PATH.test(href)) return null;
  return resolvePath(fromPage, href.slice(0, pathEnd(href)));
}

/** What resolveHref does with a link's path, its `?query#fragment` cut off:
 * here `path` is taken whole, so `#` and `?` are part of a name. */
export function resolvePath(fromPage: string, path: string): string | null {
  if (!path || isExternalHref(path) || WINDOWS_PATH.test(path)) return null;
  const parts = pageDir(fromPage).split("/").filter(Boolean);
  for (const raw of path.split("/")) {
    const segment = decodeSegment(raw);
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

/** Whether a workspace-relative path is one of the workspace's pages. */
export type PageLookup = (path: string) => boolean;

/** A PageLookup for the pages at `paths` (workspace-relative), matched as
 * names are: NFC, letter case ignored. */
export function pageLookup(paths: Iterable<string>): PageLookup {
  const keys = new Set(Array.from(paths, nameKey));
  return (path) => keys.has(nameKey(path));
}

/**
 * The link to store for one the person typed or pasted (Crepe's link
 * tooltip, an image's link field): a path that resolves into the workspace
 * is written as relativeHref writes it, keeping a final "/" and its
 * `?query#fragment` (spaces there as %20). Its first `?` or `#` starts that
 * part, unless `isPage` (the workspace's pages, when the caller knows them)
 * says the text up to a later one, or the whole text, names a page: then
 * the ones before are part of the page's name (`File #1.md` is written
 * `./File%20%231.md`). Anything else, such as a URL (`obsidian:`, `file:` and
 * `data:` ones too), a Windows path, a link that climbs out of the
 * workspace or a `#heading` on this page, is kept as typed; editorSetup.ts
 * stores it even where Crepe's tooltip would store it empty.
 */
export function typedHref(fromPage: string, typed: string, isPage: PageLookup = () => false): string {
  const href = typed.trim();
  const encodeRest = (rest: string) => rest.replace(/\s/g, encodeHrefSegment);
  // The whole text, or the longest text up to a "?" or "#", that names a page.
  const marks = Array.from(href.matchAll(/[?#]/g), (match) => match.index);
  if (marks.length > 0) {
    for (const cut of [href.length, ...marks.reverse()]) {
      const page = resolvePath(fromPage, href.slice(0, cut));
      if (page && isPage(page)) return relativeHref(fromPage, page) + encodeRest(href.slice(cut));
    }
  }
  const target = resolveHref(fromPage, href);
  // "" is the workspace folder itself.
  if (!target) return typed;
  const cut = href.search(/[?#]/);
  const path = cut === -1 ? href : href.slice(0, cut);
  const rest = cut === -1 ? "" : href.slice(cut);
  return relativeHref(fromPage, target) + (path.endsWith("/") ? "/" : "") + encodeRest(rest);
}
