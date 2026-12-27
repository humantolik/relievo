// An older version of a page (docs/history.md) as it would be today, had the
// page held that text all along: a rename or move since then has changed the
// links in the page, and belongs to the notebook, not to the text. Pure.
//
// - Links follow every move made since the version was kept, by the rewriter
//   the moves themselves used (linkRewrite.ts), one after another.
// - `title:`, while it is the page's name, and `order:` are today's: a page's
//   name and the order of its subpages are changed in the sidebar, and taking
//   back a text undoes neither.

import type { PageHistory } from "./api";
import { nameKey, shownTitle } from "./fileNames";
import { readFrontmatter, removeFrontmatterKey, setFrontmatterKey, type AppKey, type FrontmatterEdit, type YamlValue } from "./frontmatter";
import { indexOfPaths, type WorkspaceIndex } from "./linkResolver";
import { mapPath, nameFinder, planMoves, rewritePage, type Move, type TitleChange } from "./linkRewrite";
import { fileNameOf, shownTitleOf } from "./pageTitle";

type Moves = PageHistory["moves"];

/** The moves made since `at`, the latest first, as they would be undone. One
 * in the same second came after: a page is left right before it moves. */
const undone = (at: number, moves: Moves): Move[][] =>
  moves
    .filter((made) => made.at >= at)
    .map((made) => made.moves.map(([from, to]) => ({ from: to, to: from })))
    .reverse();

/** Where the page that is at `page` now was at `at`. */
export const pathThen = (page: string, at: number, moves: Moves): string => undone(at, moves).reduce((path, back) => mapPath(path, back), page);

/** `text`, which the page now at `page` held at `at`, with its links following
 * what moved since. `index`: the notebook as it is now. */
export function followMoves(text: string, page: string, at: number, moves: Moves, index: WorkspaceIndex): string {
  const back = undone(at, moves);
  let on = pathThen(page, at, moves);
  // From the oldest on: `back` without its last n, undone, is the notebook then.
  for (let n = back.length; n > 0; n--) {
    const made = back[n - 1].map(({ from, to }) => ({ from: to, to: from }));
    const onNew = mapPath(on, made);
    const names = made.map(({ from }) => from.slice(from.lastIndexOf("/") + 1));
    // (A page that names nothing that moved has no link to change.)
    if (onNew !== on || nameFinder(names)(text)) {
      const then = (path: string) => back.slice(0, n).reduce((p, moves) => mapPath(p, moves), path);
      const before = indexOfPaths([...index.files].map(then), [...index.folders].map(then));
      const titles = new Map<string, TitleChange>();
      for (const { from, to } of made) {
        if (/\.md$/i.test(from) && fileNameOf(from) !== fileNameOf(to)) titles.set(from, { from: fileNameOf(from), to: fileNameOf(to) });
      }
      text = rewritePage(text, on, planMoves(before, made, titles), onNew).text;
    }
    on = onNew;
  }
  return text;
}

/** What the version of the page at `page` kept at `at` said, as it would be today: its
 * links follow what moved since, and it has the page's name of `now`, the page as it is
 * (or its frontmatter alone). */
export function textToday(text: string, page: string, at: number, moves: Moves, index: WorkspaceIndex, now: string): string {
  return withTodaysName(followMoves(text, page, at, moves, index), now, fileNameOf(pathThen(page, at, moves)), fileNameOf(page));
}

/** `text` with the name and the order of subpages the page has now, in `now`.
 * `nameThen`, `nameNow`: its file names, without `.md`. */
export function withTodaysName(text: string, now: string, nameThen: string, nameNow: string): string {
  const settings = (page: string): ReadonlyMap<string, YamlValue> => {
    const read = readFrontmatter(page);
    return read.kind === "settings" ? read.settings : new Map();
  };
  const [was, is] = [settings(text), settings(now)];
  /** `key` as `value`: undefined, not there. What can't be changed stays. */
  const put = (page: string, key: AppKey, value: YamlValue | undefined): string => {
    let edit: FrontmatterEdit | null = null;
    if (value === undefined || value === null) edit = removeFrontmatterKey(page, key);
    else if (typeof value === "string") edit = setFrontmatterKey(page, key, value);
    else if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) edit = setFrontmatterKey(page, key, value);
    return edit?.ok ? edit.text : page;
  };
  const title = was.get("title");
  const wasItsName = typeof title === "string" && shownTitle(nameThen, title) !== null;
  if (shownTitleOf(nameNow, now) !== null) text = put(text, "title", is.get("title"));
  else if (wasItsName && nameKey(nameThen) !== nameKey(nameNow)) text = put(text, "title", undefined);
  return is.has("order") || was.has("order") ? put(text, "order", is.get("order")) : text;
}
