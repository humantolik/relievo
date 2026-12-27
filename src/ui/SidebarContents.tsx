import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PageManager } from "../editor/pageManager";
import type { PageIcon } from "../lib/pagePreview";
import type { PageNode } from "../lib/pageTree";
import { listKeys } from "./listKeys";
import { PageIconView } from "./PageIconView";
import "./SidebarContents.css";

/** The most tasks listed: more is a page to open, not a list to look at. */
const MOST_TASKS = 30;

interface SidebarContentsProps {
  manager: PageManager;
  /** The open page's row: its subpages. */
  row: PageNode | null;
  icons: ReadonlyMap<string, PageIcon>;
  onOpen: (page: string) => void;
  /** A place on the page was gone to. */
  onWent: () => void;
  /** Escape. */
  onLeave: () => void;
}

/** The sidebar's "This page": the open page's headings, its subpages and its tasks
 * not done yet; a click goes there. The heading the page is at is marked, as it is
 * scrolled. Shown only when the person asks for it: the tree is what the sidebar
 * is. */
export function SidebarContents({ manager, row, icons, onOpen, onWent, onLeave }: SidebarContentsProps) {
  const contents = useSyncExternalStore(manager.subscribeContents, manager.getContents);
  const { headings, tasks } = contents;
  const list = useRef<HTMLDivElement>(null);

  // (Known from the start: ⌘2 gives that heading the keyboard.)
  const [at, setAt] = useState(() => manager.headingInView());
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      setAt(manager.headingInView());
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    // (Scrolling doesn't bubble.)
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      cancelAnimationFrame(frame);
    };
  }, [manager, contents]);
  useEffect(() => {
    list.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const go = (pos: number) => {
    if (manager.goToPart(pos)) onWent();
  };

  const top = Math.min(...headings.map((h) => h.level));
  const subpages = row?.children ?? [];
  if (headings.length + subpages.length + tasks.length === 0) {
    return <p className="sidebar-note">This page has no headings, subpages or open tasks.</p>;
  }
  return (
    <div ref={list} className="contents" onKeyDown={(e) => listKeys(e, list.current, onLeave)}>
      {headings.length > 0 && (
        <ul aria-label="Headings">
          {headings.map(({ pos, text, level }, i) => (
            <li key={pos}>
              <button type="button" className="contents-row" aria-current={i === at ? "location" : undefined} style={{ paddingLeft: 10 + (level - top) * 14 }} title={text} onClick={() => go(pos)}>
                {text}
              </button>
            </li>
          ))}
        </ul>
      )}
      {subpages.length > 0 && (
        <>
          <h2 id="contents-subpages">Subpages</h2>
          <ul aria-labelledby="contents-subpages">
            {subpages.map((node) => {
              const icon = node.pagePath === null ? undefined : icons.get(node.pagePath);
              return (
                <li key={node.id}>
                  <button type="button" className="contents-row" disabled={node.pagePath === null} title={node.title} onClick={() => node.pagePath !== null && onOpen(node.pagePath)}>
                    {icon && (
                      <span className="contents-icon" aria-hidden="true">
                        <PageIconView icon={icon} />
                      </span>
                    )}
                    {node.title}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {tasks.length > 0 && (
        <>
          <h2 id="contents-tasks">To do</h2>
          <ul aria-labelledby="contents-tasks">
            {tasks.slice(0, MOST_TASKS).map(({ pos, text }) => (
              <li key={pos}>
                <button type="button" className="contents-row" title={text} onClick={() => go(pos)}>
                  {text}
                </button>
              </li>
            ))}
          </ul>
          {tasks.length > MOST_TASKS && <p className="sidebar-note">and {tasks.length - MOST_TASKS} more</p>}
        </>
      )}
    </div>
  );
}
