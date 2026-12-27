import { useEffect, useMemo, useRef, useState } from "react";
import type { PageManager } from "../editor/pageManager";
import { pagesNaming } from "../lib/api";
import { backlinksTo, type Backlink } from "../lib/backlinks";
import { isBig, lookUpAway } from "../lib/planning";
import { fileNameOf } from "../lib/pageTitle";
import type { PageNode } from "../lib/pageTree";

/** After a page is opened or the notebook listed: the page itself comes first. */
const LATER_MS = 250;
const NONE: LinksHere = { links: [], unread: 0, unreadFolders: 0 };

export interface LinksHere {
  /** null: they couldn't be worked out. */
  links: readonly Backlink[] | null;
  /** The pages that couldn't be read, those only in iCloud too, and the folders. */
  unread: number;
  unreadFolders: number;
}

const titlesIn = (nodes: readonly PageNode[]): [string, string][] =>
  nodes.flatMap((node) => [...(node.pagePath === null ? [] : [[node.pagePath, node.title] as [string, string]]), ...titlesIn(node.children)]);

/** What links to the open page (lib/backlinks.ts), looked up again whenever the
 * notebook is listed (`listings` counts them). None while it isn't known. */
export function useBacklinks(manager: PageManager, page: string | null, tree: readonly PageNode[], listings: number): LinksHere {
  const [found, setFound] = useState<{ page: string; here: LinksHere } | null>(null);
  /** The last answer: while no page has changed since, it isn't worked out again. */
  const last = useRef<{ asked: string; version: string; links: LinksHere["links"] } | null>(null);
  const titles = useMemo(() => new Map(titlesIn(tree)), [tree]);
  /** The one that is looked up in the worker now: the next waits, and of several
   * that wait only the last is looked up. */
  const running = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (page === null) return;
    let late = false;
    const timer = setTimeout(() => {
      const rest = () => new Promise<boolean>((done) => setTimeout(() => done(!late)));
      const { index } = manager;
      // (What a link leads to depends on what is there, and its page is told by its title.)
      const asked = [page, ...index.files, ...index.folders, "", ...titles.values()].join("\n");
      const known = last.current?.asked === asked ? last.current : null;
      const lookUp = async (pages: { path: string; text: string }[]): Promise<readonly Backlink[] | null> => {
        const search = { target: page, index, pages, titles };
        // (A page of megabytes takes seconds to read for its links.)
        if (!isBig("backlinks", search)) return backlinksTo(search, rest);
        await running.current;
        if (late) return null;
        const found = lookUpAway("backlinks", search).then(({ value }) => value);
        running.current = found.catch(() => undefined);
        return found;
      };
      void (async () => {
        const { version, pages, unread, unreadFolders, inCloud } = await pagesNaming(fileNameOf(page), known?.version ?? null);
        // null: nobody waits for it any more; "failed": it took too long (planning.ts).
        const links = pages ? await lookUp(pages).catch(() => "failed" as const) : known!.links;
        if (links === null && pages) return;
        const here = links === "failed" ? null : links;
        if (version !== null) last.current = { asked, version, links: here };
        if (!late) setFound({ page, here: { links: here, unread: unread + inCloud, unreadFolders } });
      })().catch(() => undefined);
    }, LATER_MS);
    return () => {
      late = true;
      clearTimeout(timer);
    };
  }, [manager, page, titles, listings]);
  return found !== null && found.page === page ? found.here : NONE;
}
