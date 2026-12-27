// A page's icon, set or taken off by the person (FORMAT "Frontmatter keys", `icon`,
// which the app may write). Only that key's text changes, through the one-key
// editor, as a page operation without moves: the page stays open where it is
// (usePageOps.ts, frontmatterOf), as for a reorder.

import { removeFrontmatterKey, setFrontmatterKey } from "./frontmatter";
import { fileOf, isListedPage, type MovePlan, type Refusal, type Snapshot } from "./pageOps";

/** `icon`: an emoji (FORMAT: 1 to 3), or null for none. */
export function planIcon(snapshot: Snapshot, page: string, icon: string | null): MovePlan | Refusal {
  const file = fileOf(snapshot, page);
  if (!file) return isListedPage(snapshot, page) ? { kind: "unreadable", pages: [page] } : { kind: "missing", path: page };
  const edit = icon === null ? removeFrontmatterKey(file.text, "icon") : setFrontmatterKey(file.text, "icon", icon);
  if (!edit.ok) return { kind: "title", reason: edit.reason };
  // (A shortcut's text is the page's it leads to.)
  const at = snapshot.shortcuts.get(page) ?? page;
  const writes = edit.text === file.text ? [] : [{ path: at, text: edit.text, expectedHash: file.hash }];
  return { kind: "move", path: page, moves: [], trashMoves: [], writes, notUpdated: [], touched: writes.map((w) => w.path) };
}
