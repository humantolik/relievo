// FORMAT.md "File names": the title a page shows (Reading), and the
// `title:` the app writes when a page is created or renamed (Writing). The
// sidebar rows, the page header and the window title show the display
// title; pairing a page with its folder, paths and links stay on the file
// name. The rule itself is fileNames.ts's shownTitle; this module reads and
// writes the `title:` key through frontmatter.ts.
//
// The write helpers are for Phase 3's create and rename, which call them
// after the person's action; nothing calls them yet.

import { shownTitle, titleFor } from "./fileNames";
import {
  readFrontmatter,
  removeFrontmatterKey,
  setFrontmatterKey,
  type EditRefusal,
  type FrontmatterEdit,
  type YamlValue,
} from "./frontmatter";

/** The file name of the page at `path` (workspace-relative), without `.md`. */
export const fileNameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** The title the page named `fileName` (without `.md`) shows for the
 * `title:` in `frontmatter` (its frontmatter block, or the whole page), or
 * null when it shows its file name: there is no `title:`, the frontmatter
 * can't be read, or the title doesn't explain the file name and is an
 * ordinary property. */
export function shownTitleOf(fileName: string, frontmatter: string): string | null {
  const title = titleValue(frontmatter);
  return typeof title === "string" ? shownTitle(fileName, title) : null;
}

/** `title:` values read before, by the text they were read from: every
 * sidebar refresh (each time the window gets focus) reads the same
 * frontmatter blocks again, and YAML takes a while for thousands of pages. */
const titleValues = new Map<string, YamlValue | undefined>();
const REMEMBERED_TITLES = 10_000;

function titleValue(text: string): YamlValue | undefined {
  if (titleValues.has(text)) return titleValues.get(text);
  const frontmatter = readFrontmatter(text);
  const title = frontmatter.kind === "settings" ? frontmatter.settings.get("title") : undefined;
  if (titleValues.size >= REMEMBERED_TITLES) titleValues.clear();
  titleValues.set(text, title);
  return title;
}

/** What the page named `fileName` (without `.md`) shows as its title. */
export function displayTitle(fileName: string, frontmatter: string): string {
  return shownTitleOf(fileName, frontmatter) ?? fileName;
}

/** What creating or renaming a page does to its `title:`. */
export type TitleChange =
  /** The page's text to write: the same text when `title:` stays as it is. */
  | { kind: "text"; text: string }
  /** The page's `title:` is an ordinary property (it doesn't explain the old
   * file name), and the new name needs a `title:`: ask the person before
   * replacing `property`, then call again with `replace`. */
  | { kind: "ask"; property: YamlValue }
  /** The frontmatter can't take the change: nothing may be written. */
  | { kind: "refused"; reason: EditRefusal };

/** The person's yes to replacing a `title:` that is a property of its own: to any
 * (`true`), or only to the one they were shown (`propertyKey` of its value). */
export type ReplaceTitle = boolean | { shown: string };

/** What tells one value of a property from another. */
export const propertyKey = (value: unknown): string =>
  JSON.stringify(value, (_key, held: unknown) => (held instanceof Map ? [...held] : typeof held === "bigint" ? `${held}` : held)) ?? "";

const fromEdit = (edit: FrontmatterEdit): TitleChange =>
  edit.ok ? { kind: "text", text: edit.text } : { kind: "refused", reason: edit.reason };

/** A new page's text (`text`, usually empty) with the `title:` it needs:
 * the person typed `typed`, and the page got the file name `fileName`
 * (without `.md`; `Name (2)` when the name was taken). When the rules
 * changed the typed name, `title:` holds the typed title. */
export function titleOnCreate(text: string, typed: string, fileName: string): TitleChange {
  const title = titleFor(typed, fileName);
  return title === null ? { kind: "text", text } : fromEdit(setFrontmatterKey(text, "title", title));
}

/** A renamed page's text: it was named `oldFileName`, the person typed
 * `typed`, and it gets the file name `newFileName` (without `.md`).
 * `title:` is set, changed or removed only while it is absent or is the
 * display title (it explains the old file name). One that is an ordinary
 * property is never changed: when the new name needs a `title:` anyway, the
 * answer is "ask", and `replace` (the person agreed) replaces it. A page
 * whose frontmatter can't be read, or whose front matter is in another
 * format (Hugo's TOML or JSON), keeps its text when the new name needs no
 * `title:`, and is refused when it does. */
export function titleOnRename(
  text: string,
  oldFileName: string,
  typed: string,
  newFileName: string,
  replace: ReplaceTitle = false,
): TitleChange {
  const title = titleFor(typed, newFileName);
  const frontmatter = readFrontmatter(text);
  if (frontmatter.kind === "unreadable" || frontmatter.kind === "foreign") {
    if (title === null) return { kind: "text", text };
    return { kind: "refused", reason: frontmatter.kind === "unreadable" ? "unreadable" : "unsupported" };
  }
  const current = frontmatter.kind === "settings" ? frontmatter.settings.get("title") : undefined;
  const displayed = typeof current === "string" && shownTitle(oldFileName, current) !== null;
  if (current !== undefined && !displayed) {
    // Nothing to replace when it already says what the new name needs.
    if (title === null || current === title) return { kind: "text", text };
    // (Another value by now than the one the person said yes to: they are asked again.)
    if (!replace || (replace !== true && replace.shown !== propertyKey(current))) return { kind: "ask", property: current };
  }
  return fromEdit(title === null ? removeFrontmatterKey(text, "title") : setFrontmatterKey(text, "title", title));
}
