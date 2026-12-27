// A deleted page as it reads, under its row in the Trash: to know which "Untitled" it was
// without putting it back. Only looked at: nothing in `.trash/` is written, no picture is
// asked for, no link leads anywhere, no HTML is run (proposals/ChangedPage.tsx).

import { useEffect, useMemo, useState } from "react";
import { describeError, readPages } from "../lib/api";
import { splitMarkdownFile } from "../lib/markdownFile";
import { fileNameOf } from "../lib/pageTitle";
import { canBeDrawn } from "../lib/proposalPage";
import { PageAsRead } from "./proposals/ChangedPage";
import "./proposals/proposals.css";
import "./TrashedPage.css";

/** The most lines shown: enough to know a page by. */
const MOST_LINES = 400;
/** And the most characters of one that is too long to be drawn. */
const MOST_AS_WRITTEN = 20_000;

/** `path`: in `.trash/`. `isOneOfMany`: others were deleted with it, by name too. */
export function TrashedPage({ path, isOneOfMany }: { path: string; isOneOfMany: boolean }) {
  const [read, setRead] = useState<{ path: string; text?: string; problem?: string } | null>(null);
  useEffect(() => {
    // (Another one may be chosen before this one is read.)
    let isWanted = true;
    readPages([path])
      .then(([page]) => ("error" in page ? { path, problem: describeError(page.error) } : { path, text: page.text }), (e: unknown) => ({ path, problem: describeError(e) }))
      .then((answer) => isWanted && setRead(answer));
    return () => {
      isWanted = false;
    };
  }, [path]);

  const shown = useMemo(() => {
    if (read?.text === undefined) return null;
    const { frontmatter, body } = splitMarkdownFile(read.text);
    const lines = body.split(/\r\n|\r|\n/);
    const said = lines.slice(0, MOST_LINES).join("\n");
    const isDrawn = canBeDrawn(frontmatter + said);
    return {
      // (With its properties, which `PageAsRead` leaves out: without them a page that begins
      // with a divider would lose what is before the next one.)
      text: isDrawn ? frontmatter + said : said.slice(0, MOST_AS_WRITTEN),
      isDrawn,
      isBlank: said.trim() === "",
      hasProperties: frontmatter !== "",
      more: Math.max(0, lines.length - MOST_LINES),
      isCut: !isDrawn && said.length > MOST_AS_WRITTEN,
    };
  }, [read]);
  if (read?.path !== path) return null;
  if (read.problem !== undefined || shown === null) return <p className="trashed-page dialog-text muted">It can’t be read: {read.problem}</p>;
  if (shown.isBlank && shown.more === 0) return <p className="trashed-page dialog-text muted">There is nothing on this page{shown.hasProperties ? " but its properties" : ""}.</p>;
  return (
    <div className="trashed-page" role="region" aria-label="What the page says" tabIndex={0}>
      {isOneOfMany && <p className="muted">This is “{fileNameOf(path)}”.</p>}
      {shown.isDrawn ? <PageAsRead text={shown.text} /> : <p className="as-written">{shown.text}</p>}
      {(shown.more > 0 || shown.isCut) && <p className="muted">{shown.isCut ? "and more: only its beginning is shown" : `and ${shown.more.toLocaleString("en-US")} more lines`}</p>}
    </div>
  );
}
