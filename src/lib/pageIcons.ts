// The icons and covers of the pages in a listing, for the sidebar and for a page
// that is just being opened: from the frontmatter each page is listed with
// (list_tree). Only pages that have such a line are parsed.

import type { WorkspaceIndex } from "./linkResolver";
import { pageCover, pageIcon, type PageCover, type PageIcon } from "./pagePreview";
import { shownPages, type TreeEntry } from "./pageTree";

const HAS_ICON = /^\s*["']?icon["']?\s*:/m;

export function pageIcons(entries: TreeEntry[], index: WorkspaceIndex): ReadonlyMap<string, PageIcon> {
  const icons = new Map<string, PageIcon>();
  for (const { path, frontmatter } of shownPages(entries)) {
    if (!frontmatter || !HAS_ICON.test(frontmatter)) continue;
    const icon = pageIcon(frontmatter, path, index);
    if (icon) icons.set(path, icon);
  }
  return icons;
}

const HAS_COVER = /^\s*["']?cover["']?\s*:/m;

export function pageCovers(entries: TreeEntry[], index: WorkspaceIndex): ReadonlyMap<string, PageCover> {
  const covers = new Map<string, PageCover>();
  for (const { path, frontmatter } of shownPages(entries)) {
    if (!frontmatter || !HAS_COVER.test(frontmatter)) continue;
    const cover = pageCover(frontmatter, path, index);
    if (cover) covers.set(path, cover);
  }
  return covers;
}
