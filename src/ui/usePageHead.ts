import { useLayoutEffect, useMemo, useRef } from "react";
import { iconHue, type Hue } from "../lib/iconHue";
import type { WorkspaceIndex } from "../lib/linkResolver";
import { pageCover, pageIcon, type PageCover, type PageIcon } from "../lib/pagePreview";
import { ancestorIds, pageLevel, type PageNode } from "../lib/pageTree";
import { useIconHues } from "./useIconHues";

/** What stands over the open page's text, and what colour the window has. */
export interface PageHead {
  title: string | null;
  icon: PageIcon | null;
  cover: PageCover | null;
  /** The titles of the pages it is inside, outermost first. */
  within: readonly string[];
  /** Its section's hue. */
  hue: Hue | null;
  /** The page is closed for a moment: nothing can be typed here. (Not for a rename
   * from the title, which takes the next name.) */
  waiting: boolean;
}

const NO_HEAD: PageHead = { title: null, icon: null, cover: null, within: [], hue: null, waiting: false };

interface PageHeadProps {
  path: string | null;
  title: string | null;
  frontmatter: string;
  /** The page's text isn't there yet: its icon and cover are those of its row, so
   * nothing moves once it is. */
  loading: boolean;
  tree: PageNode[];
  icons: ReadonlyMap<string, PageIcon>;
  covers: ReadonlyMap<string, PageCover>;
  index: WorkspaceIndex;
  /** The page is closed only for a moment, for its rename or another operation: the
   * window doesn't change meanwhile. */
  held: boolean;
}

export function usePageHead({ path, title, frontmatter, loading, tree, icons, covers, index, held }: PageHeadProps): PageHead {
  const last = useRef(NO_HEAD);
  const head = useMemo((): PageHead => {
    if (path === null) return held && last.current.title !== null ? { ...last.current, waiting: true } : NO_HEAD;
    const inside = ancestorIds(tree, path);
    const section = pageLevel(tree, inside[0] ?? path)?.node ?? null;
    // (One emoji, drawn once: the window has its colour from the first moment.)
    const sign = section?.pagePath ? icons.get(section.pagePath) : undefined;
    return {
      title,
      icon: loading ? (icons.get(path) ?? null) : pageIcon(frontmatter, path, index),
      cover: loading ? (covers.get(path) ?? null) : pageCover(frontmatter, path, index),
      within: inside.map((id) => pageLevel(tree, id)!.node.title),
      hue: sign?.kind === "emoji" ? iconHue(sign.text) : null,
      waiting: false,
    };
  }, [path, title, frontmatter, loading, tree, icons, covers, index, held]);
  useLayoutEffect(() => {
    last.current = head;
  }, [head]);
  return head;
}

/** The hue of each section, by its row's id. */
export function useSectionHues(tree: readonly PageNode[], icons: ReadonlyMap<string, PageIcon>): ReadonlyMap<string, Hue> {
  const signs = useMemo(() => {
    const found = new Map<string, string>();
    for (const { id, pagePath } of tree) {
      const icon = pagePath === null ? undefined : icons.get(pagePath);
      if (icon?.kind === "emoji") found.set(id, icon.text);
    }
    return found;
  }, [tree, icons]);
  const hues = useIconHues(useMemo(() => [...signs.values()], [signs]));
  return useMemo(() => {
    const found = new Map<string, Hue>();
    for (const [id, emoji] of signs) {
      const hue = hues.get(emoji);
      if (hue) found.set(id, hue);
    }
    return found;
  }, [signs, hues]);
}
