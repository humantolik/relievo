import { useRef } from "react";
import { flushSync } from "react-dom";
import type { PageIcon } from "../lib/pagePreview";
import { ChevronRight } from "./icons";
import { PageIconView } from "./PageIconView";
import type { LinksHere } from "./useBacklinks";
import "./Backlinks.css";

/** The lines shown of one page. */
const MOST_LINES = 3;

interface BacklinksProps {
  here: LinksHere;
  /** What tells pages of one name apart, by path: a mark (`(2)`), the folder each is in. */
  apart: ReadonlyMap<string, { mark?: string; folder?: string }>;
  icons: ReadonlyMap<string, PageIcon>;
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Opens the page that links, at the line (null: at its top). */
  onOpen: (page: string, line: { line: string; shown: string } | null) => void;
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/** "What links here", one quiet line at the page's end that opens to the pages and
 * their lines, and says how many pages it couldn't look in; nothing at all when
 * nothing does and all could be read. */
export function Backlinks({ here: { links, unread, unreadFolders }, apart, icons, open, onToggle, onOpen }: BacklinksProps) {
  const section = useRef<HTMLElement>(null);
  const missed = [unread > 0 && count(unread, "page"), unreadFolders > 0 && count(unreadFolders, "folder")].filter(Boolean).join(" and ");
  const notRead = missed && ` (${missed} couldn’t be read)`;
  if (links === null || (links.length === 0 && missed)) {
    return (
      <section className="backlinks" aria-label="What links here">
        <p className="backlinks-summary">{links === null ? "What links here couldn’t be worked out" : `No page links here${notRead}`}</p>
      </section>
    );
  }
  if (links.length === 0) return null;
  const toggle = () => {
    flushSync(() => onToggle(!open));
    // It is at the page's end: what opened is below the window's edge.
    if (!open) section.current?.scrollIntoView({ block: "nearest" });
  };
  return (
    <section ref={section} className="backlinks" aria-label="What links here">
      <button type="button" className="backlinks-summary" aria-expanded={open} onClick={toggle}>
        <ChevronRight className={open ? "open" : undefined} />
        {links.length === 1 ? "1 page links here" : `${links.length} pages link here`}
        {notRead}
      </button>
      {open && (
        <ul>
          {links.map(({ page, title, lines }) => {
            const icon = icons.get(page);
            const { mark, folder } = apart.get(page) ?? {};
            return (
              <li key={page}>
                <button type="button" className="backlinks-page" title={page} onClick={() => onOpen(page, null)}>
                  {icon && (
                    <span className="backlinks-icon" aria-hidden="true">
                      <PageIconView icon={icon} />
                    </span>
                  )}
                  {title}
                  {mark && <span className="twin-mark"> {mark}</span>}
                  {folder !== undefined && <span className="twin-mark twin-place"> {folder === "" ? "top level" : `in ${folder}`}</span>}
                </button>
                {lines.slice(0, MOST_LINES).map(({ line, shown }) => (
                  <button key={line ?? shown} type="button" className="backlinks-line" onClick={() => onOpen(page, line === null ? null : { line, shown })}>
                    {line === null ? `Property: ${shown}` : shown}
                  </button>
                ))}
                {lines.length > MOST_LINES && <p>and {lines.length - MOST_LINES} more</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
