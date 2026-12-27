// FORMAT.md "File names": the file name the app makes of a name the person
// types (new page, /page, rename), whether the page then needs a `title:`,
// whether a page's `title:` is shown as its title, the first free
// `Name (n)` in a folder, and the names of files added to a page. Also
// which folder is a page's same-name folder, and which folder in it holds
// the page's files ("Pages"), and what "Names that aren't portable" says of a
// name. Pure functions: callers list the folder and do the file work.
//
// src-tauri/src/names.rs has the Rust copy of the rules for files added to
// a page and of the folder lookups (save_attachment applies them).
// test/contract/file-names.json is run against both
// (test/contract/fileNames.test.ts, cargo test): they must agree on every
// case in it, and each rule they share has cases there, so a rule changed
// in one copy only fails a test.

// With its extension: the Vitest config loads this file (through
// test/fs-commands.ts), and Vite's config loader doesn't add one.
import { ASSETS_DIR } from "./workspaceLayout.ts";

/** Longest name in UTF-8 bytes, without `.md` (or a file's extension) and
 * with any ` (n)` included: well under the 255-byte limit of macOS file
 * systems. */
export const MAX_NAME_BYTES = 200;

/** What a name becomes when the rules leave nothing of it. */
export const UNTITLED = "Untitled";

/** Characters a file name can't hold, and those Obsidian can't link to. */
const REPLACED: Record<string, string> = { "/": "-", "\\": "-", "|": "-", ":": " -", '"': "'", "[": "(", "]": ")" };
const DROPPED = new Set(["*", "?", "<", ">", "#", "^"]);
/** Tabs and line breaks (a CRLF is one break). They become spaces. */
const BREAKS = /\r\n|[\t\n\v\f\r\u0085\u2028\u2029]/g;
/** Control characters, dropped. Lone surrogates aren't characters at all
 * (no file system or Rust string can hold them). */
const UNWANTED = /^[\p{Cc}\p{Cs}]$/u;

/** Unicode White_Space, as Rust's char::is_whitespace has it. JavaScript's
 * \s differs: it also matches U+FEFF and misses U+0085. */
const SPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const SPACES_AT_ENDS = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "gu");
const SPACES_AND_DOTS_AT_ENDS = new RegExp(`^[${SPACE}.]+|[${SPACE}.]+$`, "gu");
const SPACES_AND_DOTS_AT_END = new RegExp(`[${SPACE}.]+$`, "u");

/** A name Windows reserves (FORMAT "File names"), in any letter case, alone
 * or before a dot; spaces before that dot don't count. Only ASCII digits and
 * the three Latin-1 superscripts count after `COM` and `LPT`, as on Windows. */
const RESERVED = new RegExp(`^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[0-9¹²³])(?=[${SPACE}]*(?:\\.|$))`, "iu");

/** `name` with `_` right after a part Windows reserves: `con.v2` -> `con_.v2`. */
const markReserved = (name: string) => name.replace(RESERVED, "$&_");

/** A file's extension: the last dot and 1 to 16 ASCII letters or digits. */
const EXTENSION = /\.[A-Za-z0-9]{1,16}$/;

/** Tabs and line breaks become spaces, other control characters are
 * dropped: the part of the character rules a `title:` gets too. */
function cleanControls(text: string): string {
  let out = "";
  for (const c of text.replace(BREAKS, " ")) if (!UNWANTED.test(c)) out += c;
  return out;
}

function mapCharacters(name: string): string {
  let out = "";
  for (const c of cleanControls(name)) {
    if (Object.hasOwn(REPLACED, c)) out += REPLACED[c];
    else if (!DROPPED.has(c)) out += c;
  }
  return out;
}

const trimSpaces = (text: string) => text.replace(SPACES_AT_ENDS, "");

/** Spaces at both ends go, and so do dots at the start (a name never
 * becomes hidden) and at the end. */
const trimName = (name: string) => name.replace(SPACES_AND_DOTS_AT_ENDS, "");

/** The character rules, NFC included. Can leave "". */
const cleanName = (name: string) => trimName(mapCharacters(name).normalize("NFC"));

function utf8Length(text: string): number {
  let bytes = 0;
  for (const c of text) {
    const code = c.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** `name` cut to at most `max` UTF-8 bytes at a character boundary, then
 * cleaned again (the cut can leave a space or a dot at the end, or just a
 * name Windows reserves). */
function cut(name: string, max: number): string {
  if (utf8Length(name) <= max) return name;
  let kept = "";
  let bytes = 0;
  for (const c of name) {
    bytes += utf8Length(c);
    if (bytes > max) break;
    kept += c;
  }
  return markReserved(trimName(kept)) || UNTITLED;
}

/** What the person typed, with tabs and line breaks as spaces and other
 * control characters dropped, without spaces at the ends and without one
 * trailing `.md` (typing "Brief.md" means the page "Brief"). The control
 * characters go first, so one typed after the `.md` doesn't keep it. */
const typedName = (typed: string) => trimSpaces(trimSpaces(cleanControls(typed)).replace(/\.md$/i, ""));

/** The file name (without `.md`) the rules make of a typed page name.
 * Callers refuse it when `isReservedPageName` says so. */
export function pageFileName(typed: string): string {
  return cut(markReserved(cleanName(typedName(typed))) || UNTITLED, MAX_NAME_BYTES);
}

/** FORMAT "Names that aren't portable": what no link reads alike in every
 * program. Only these six: other characters the rules replace (`:` for one) stay
 * in a name made by another program, and get no note. */
const NOT_PORTABLE = /[?#^[\]|]/g;

/** Those of the six that a page's file name holds, in the order they first come. */
export function notPortableIn(fileName: string): string[] {
  return [...new Set(fileName.match(NOT_PORTABLE))];
}

/** What Rename makes of a page's file name (without `.md`) that isn't portable:
 * the rules applied to it as if it were typed; null for a portable name. */
export function portableName(fileName: string): string | null {
  return notPortableIn(fileName).length > 0 ? pageFileName(fileName) : null;
}

/** `_assets` in any letter case holds a page's files; it is never a page
 * name. */
export function isReservedPageName(name: string): boolean {
  return name.toLowerCase() === ASSETS_DIR;
}

/** A typed title cleaned like a name only as far as control characters go
 * (owner, 2026-10-26): a typed `.md` left out, tabs and line breaks turned
 * into spaces, other control characters dropped, then NFC and trimmed.
 * Nothing else is replaced, so `/`, `:` or `#` stay in it. */
export function cleanTitle(typed: string): string {
  return trimSpaces(typedName(typed).normalize("NFC"));
}

/** The `title:` a page created or renamed from `typed` needs once its file
 * name is `fileName` (without `.md`): the typed title (`cleanTitle`) when
 * the file name differs from it, else null. */
export function titleFor(typed: string, fileName: string): string | null {
  const title = cleanTitle(typed);
  return title !== "" && title !== fileName ? title : null;
}

/** FORMAT "File names", Reading: the title a page whose file name is
 * `fileName` (without `.md`) shows for its `title:` value `title`. That is
 * the title (as `cleanTitle` has it) when the file name is what the rules
 * make of it, with or without a ` (n)` suffix; null when the file name is
 * shown instead and `title:` is an ordinary property. The file name is
 * compared in NFC, as names are ("Pages"). */
export function shownTitle(fileName: string, title: string): string | null {
  const shown = cleanTitle(title);
  if (shown === "") return null;
  const made = pageFileName(title);
  const name = fileName.normalize("NFC");
  if (name === made) return shown;
  const suffix = / \(([1-9][0-9]*)\)$/.exec(name);
  return suffix !== null && name === numberedName(made, Number(suffix[1])) ? shown : null;
}

/** `name (n)` for n > 1 (`name` itself for 1), cut so that the whole stays
 * within MAX_NAME_BYTES. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const suffix = ` (${n})`;
  return cut(name, MAX_NAME_BYTES - utf8Length(suffix)) + suffix;
}

/** An entry of a folder listing, as list_tree gives it. */
export interface FolderEntry {
  name: string;
  kind: "file" | "dir";
}

/** Names are compared after NFC, ignoring letter case: two names with the
 * same key are the same name to a case-insensitive disk. */
export const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

/** The names a page can't take in a folder: its pages' names (without
 * `.md`) and its folders' names. Entries named in `ignore` (the page's own
 * file and folder, on a rename) don't count. */
function takenKeys(entries: Iterable<FolderEntry>, ignore: Iterable<string>): Set<string> {
  const skip = new Set(ignore);
  const keys = new Set<string>();
  for (const entry of entries) {
    if (skip.has(entry.name)) continue;
    if (entry.kind === "dir") keys.add(nameKey(entry.name));
    else if (/.\.md$/i.test(entry.name)) keys.add(nameKey(entry.name.slice(0, -3)));
  }
  return keys;
}

/** Whether another page or folder in the folder has `name` (a rename or
 * move onto it is refused). */
export function isNameTaken(name: string, entries: Iterable<FolderEntry>, ignore: Iterable<string> = []): boolean {
  return takenKeys(entries, ignore).has(nameKey(name));
}

/** The first of `name`, `name (2)`, `name (3)`… that no page or folder in
 * the folder has (a new page). */
export function firstFreeName(name: string, entries: Iterable<FolderEntry>, ignore: Iterable<string> = []): string {
  const taken = takenKeys(entries, ignore);
  for (let n = 1; ; n++) {
    const candidate = numberedName(name, n);
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

/** Of the folder names in `folders` (the folders next to page `name`), the
 * page's same-name folder (FORMAT "Pages"): equal after NFC (the exact
 * spelling first), else the only one that differs just in letter case and
 * isn't another page's. `pages` are the names (without `.md`) of the pages
 * in the same folder: a folder whose name equals one of them after NFC
 * belongs to that page, never to a letter-case twin (owner, 2026-10-26: with
 * `Notes.md`, `notes.md` and only `notes/`, `Notes.md` has no folder yet).
 * Null when there is none, when several differ in letter case only, and for
 * a page named `_assets`: the `_assets/` next to it holds its parent page's
 * files, so deleting, moving or renaming the page must leave that alone.
 * Links use the folder's spelling on disk. */
export function sameName(folders: readonly string[], pages: readonly string[], name: string): string | null {
  return isReservedPageName(name) ? null : matchingFolder(folders, name, pages);
}

/** Of the folder names in `folders` (the folders in a page's same-name
 * folder), the one that holds the page's files: `_assets`, else the only
 * one that differs from it just in letter case, as spelled on disk. */
export function assetsFolder(folders: readonly string[]): string | null {
  return matchingFolder(folders, ASSETS_DIR, []);
}

/** The folder in `folders` named `name`: equal after NFC (the exact
 * spelling first), else the only one that differs just in letter case,
 * leaving out folders named like one of `owners` after NFC. */
function matchingFolder(folders: readonly string[], name: string, owners: readonly string[]): string | null {
  const wanted = name.normalize("NFC");
  const equal = folders.find((f) => f === name) ?? folders.find((f) => f.normalize("NFC") === wanted);
  if (equal !== undefined) return equal;
  const owned = new Set(owners.map((owner) => owner.normalize("NFC")));
  const folded = folders.filter((f) => nameKey(f) === nameKey(name) && !owned.has(f.normalize("NFC")));
  return folded.length === 1 ? folded[0] : null;
}

/** The name a file added to a page is stored under: the same character and
 * reserved-name rules as a page name, with the extension kept; `n` > 1 gives
 * the n-th try for a taken name, `photo (2).png`. */
export function assetFileName(original: string, n = 1): string {
  const whole = mapCharacters(original).normalize("NFC").replace(SPACES_AND_DOTS_AT_END, "");
  const extension = EXTENSION.exec(whole)?.[0] ?? "";
  const stem = markReserved(trimName(whole.slice(0, whole.length - extension.length))) || UNTITLED;
  return (n > 1 ? numberedName(stem, n) : cut(stem, MAX_NAME_BYTES)) + extension;
}

/** WebKit and Chromium name image data pasted from the clipboard (a
 * screenshot, say) "image.png" ("image.tiff", "image.jpeg"…): it has no
 * name of its own. */
const UNNAMED_PASTE = /^image\.(png|tiff?|jpe?g|gif|heic|webp|bmp)$/i;
const TYPE_EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/svg+xml": "svg" };

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The name for a file pasted into a page: an image without a name of its
 * own gets a unique `Pasted image <YYYYMMDDHHmmss>.png` (local time, as
 * Obsidian names them); a real file name, such as a file copied in Finder,
 * is kept. */
export function pastedFileName(name: string, type: string, now: Date): string {
  const unnamed = UNNAMED_PASTE.exec(name);
  if (name !== "" && !unnamed) return name;
  const extension =
    unnamed?.[1] ??
    (Object.hasOwn(TYPE_EXTENSIONS, type) ? TYPE_EXTENSIONS[type] : /^image\/([a-z0-9]{1,16})$/i.exec(type)?.[1]) ??
    "png";
  const stamp =
    pad(now.getFullYear(), 4) +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds());
  return `Pasted image ${stamp}.${extension.toLowerCase()}`;
}
