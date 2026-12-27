import { useCallback, useEffect, useRef } from "react";
import { isMac, pressed, shortcutName } from "../lib/shortcuts";
import type { PageManager, PageManagerSnapshot } from "../editor/pageManager";
import type { SessionStatus } from "../editor/pageSession";
import { Back, Forward, SidebarIcon } from "./icons";
import { keepFocus } from "./keepFocus";
import { PageCover } from "./PageCover";
import { PageTitle, type PageTitleHandle } from "./PageTitle";
import { Properties } from "./Properties";
import type { PageHead } from "./usePageHead";
import "./EditorPane.css";

interface EditorPaneProps {
  manager: PageManager;
  snapshot: PageManagerSnapshot;
  /** The open page's title (null when none is open), icon, cover and place; while
   * it is closed to be renamed, what was typed is its title. */
  head: PageHead;
  titleRef?: React.Ref<PageTitleHandle>;
  /** The title was typed over (PageTitle.tsx). */
  onRename: (page: string, typed: string, toText: boolean) => Promise<{ problem: string | null; page: string }>;
  /** Changes the open page's icon (not in a read-only notebook, nor where the app
   * can't write the page's properties). */
  onIcon?: () => void;
  /** Shown first under the page's title (recovery copies of edits that couldn't
   * be saved). */
  top?: React.ReactNode;
  /** Shown with what is said about the page, in view while it is scrolled. */
  pinned?: React.ReactNode;
  /** Shown next: what there is to say about the page itself. */
  notice?: React.ReactNode;
  /** Shown last: hints and questions about the notebook, which can wait. */
  hints?: React.ReactNode;
  /** "Close and keep my edits as a recovery copy", offered after the edits
   * couldn't be moved to .trash/, or a save was refused for a newer format. */
  onCloseKeepingCopy: () => void;
  /** The notebook has no page yet; `newPage` makes the first one (not in a
   * read-only one). */
  empty?: { newPage?: () => void } | null;
  /** The page the person left is about to open. */
  returning?: boolean;
  /** Under the page's text (what links here). */
  below?: React.ReactNode;
  /** In the head's corner: something waits for the person about this page. */
  sign?: React.ReactNode;
  /** Beside Back and Forward: something waits, and the sidebar isn't there to say it. */
  navSign?: React.ReactNode;
  /** Something the person opened stands over the page: it stays as it is, and no key
   * or click gets to it. */
  covered?: boolean;
  /** Hides or shows the sidebar; its button is always there. */
  sidebar?: { shown: boolean; toggle: () => void };
}

function statusLabel(status: SessionStatus | null): string {
  switch (status?.state) {
    case "dirty":
      return "Edited";
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "clean":
      return status.outside ? "Changed outside" : "";
    case "error":
    case "refused":
      return "Not saved";
    default:
      return "";
  }
}

/** Back (-1) or Forward (1) for ⌘[ and ⌘], else null. */
export const navDirection = (e: KeyboardEvent, mac = isMac()): -1 | 1 | null => (pressed(e, "back", mac) ? -1 : pressed(e, "forward", mac) ? 1 : null);

/** Where a keystroke goes to a field of its own (a dialog's name field, the
 * link tooltip, a code block's editor, whose Mod+[ / Mod+] outdent and
 * indent), or a dialog is open: the shortcuts leave it alone. */
function keyIsForSomethingElse(e: KeyboardEvent): boolean {
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest("input, textarea, select, .cm-editor")) return true;
  return document.querySelector('[aria-modal="true"], dialog[open], .proposals-pane') !== null;
}

export function EditorPane({ manager, snapshot, head: { title, icon, cover, within, waiting }, titleRef, onRename, onIcon, top, pinned, notice, hints, onCloseKeepingCopy, empty, returning, below, sidebar, sign, navSign, covered = false }: EditorPaneProps) {
  // The host element must stay the same across renders: editors live in it.
  const host = useCallback((el: HTMLDivElement | null) => manager.attach(el), [manager]);
  const { path, status, frontmatter, blocked, stayedOpen, unsaved, note, noteAction, canCloseKeepingCopy, recoveryCopyFailed, readOnly } = snapshot;
  const { canGoBack, canGoForward } = snapshot;

  // Mod+[ and Mod+]. Caught before the editor: Milkdown's own Mod+[ and
  // Mod+] would lift or sink a list item (Tab and Shift+Tab still do).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const direction = navDirection(e);
      if (direction === null || keyIsForSomethingElse(e)) return;
      e.preventDefault();
      e.stopPropagation();
      void (direction < 0 ? manager.back() : manager.forward());
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [manager]);
  /** What was refused while the edits can't be saved. */
  const stays = stayedOpen ? "closing Relievo" : blocked ? "opening another page" : null;

  // What is said about the page stays in view at the pane's top edge while the
  // page is scrolled. It comes and goes above the text, which mustn't jump by its
  // height: newer WebKits see to that themselves (overflow-anchor), in others the
  // pane is scrolled along. And it never comes over the line being written.
  // The hints under it give way to it and come back: they count too.
  // Under the bar of Back and Forward, where that stands over the page (EditorPane.css).
  const bar = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const notices = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = messages.current;
    const under = notices.current;
    const pane = el?.closest<HTMLElement>(".editor-pane");
    if (!el || !under || !pane) return;
    let height = 0;
    const observer = new ResizeObserver(() => {
      const grown = el.offsetHeight + under.offsetHeight - height;
      height = el.offsetHeight + under.offsetHeight;
      const over = bar.current?.offsetHeight ?? 0;
      el.style.top = `${over}px`;
      // A heading a link leads to is scrolled to below them, and so is the caret.
      pane.style.scrollPaddingTop = `${over + el.offsetHeight}px`;
      manager.cover(over + el.offsetHeight);
      const edge = pane.getBoundingClientRect().top + over;
      if (grown === 0 || el.getBoundingClientRect().top > edge + 1) return;
      if (getComputedStyle(pane).getPropertyValue("overflow-anchor") !== "auto") pane.scrollTop += grown;
      const caret = manager.session?.caretTop ?? null;
      const covered = caret === null || caret < edge ? 0 : el.getBoundingClientRect().bottom + 8 - caret;
      if (covered > 0) pane.scrollTop -= covered;
    });
    observer.observe(el);
    observer.observe(under);
    if (bar.current) observer.observe(bar.current, { box: "border-box" });
    return () => observer.disconnect();
  }, [manager]);
  const urgent = Boolean(pinned) || status?.state === "conflict" || status?.state === "error" || status?.state === "refused";
  const keepAsCopy = canCloseKeepingCopy && (
    <button type="button" onClick={onCloseKeepingCopy}>
      Close and keep my edits as a recovery copy
    </button>
  );

  // Files let go beside or below the text go into the page too. The editor has
  // taken those let go on it by now.
  const onFiles = (e: React.DragEvent) => {
    if (e.defaultPrevented || !e.dataTransfer.types.includes("Files") || !manager.session?.takesFiles) return;
    e.preventDefault();
    if (e.type === "drop") manager.session.dropFiles(Array.from(e.dataTransfer.files), { x: e.clientX, y: e.clientY });
  };

  return (
    <main className="editor-pane" inert={covered} onMouseDown={keepFocus} onDragOver={onFiles} onDrop={onFiles}>
      <div ref={bar} className="page-nav">
        {sidebar && (
          <button
            type="button"
            className="icon-button sidebar-button"
            aria-label={sidebar.shown ? "Hide sidebar" : "Show sidebar"}
            title={`${sidebar.shown ? "Hide" : "Show"} sidebar (${shortcutName("sidebar")})`}
            onClick={sidebar.toggle}
          >
            <SidebarIcon />
          </button>
        )}
        {(path || canGoBack || canGoForward) && (
          <nav aria-label="History">
            <button
              type="button"
              className="icon-button"
              aria-label="Back"
              title={`Back (${shortcutName("back")})`}
              disabled={!canGoBack}
              onClick={() => void manager.back()}
            >
              <Back />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Forward"
              title={`Forward (${shortcutName("forward")})`}
              disabled={!canGoForward}
              onClick={() => void manager.forward()}
            >
              <Forward />
            </button>
          </nav>
        )}
        {navSign}
      </div>
      <div className={title === null && !returning ? "page none" : "page"}>
        {title !== null && cover && <PageCover key={cover.kind === "web" ? cover.url : cover.path} cover={cover} />}
        {title !== null && (
          <header className="page-header">
            {sign}
            {within.length > 0 && (
              <p className="page-path">
                <span className="unseen">In </span>
                {within.join("  ›  ")}
              </p>
            )}
            <span className={`save-status ${status?.state ?? ""}`} role="status" title={status?.outside ? "Another program changed this page. What it held before is in Earlier versions." : undefined}>
              {readOnly && status?.state === "clean" ? "Read-only" : statusLabel(status)}
            </span>
            <PageTitle ref={titleRef} page={path} title={title} editable={!readOnly && !waiting} onRename={onRename} onLeave={(toText) => (toText ? manager.focusAbove() : manager.focus())} icon={icon} onIcon={onIcon} />
          </header>
        )}

        <div ref={messages} className="page-messages">
          {pinned}
          {status?.state === "conflict" && (
            <div className="banner warning" role="alert">
              <p>
                {status.deleted
                  ? "This page was deleted outside Relievo."
                  : "This page was changed outside Relievo."}{" "}
                Your latest edits are not saved yet.
                {stays && ` Choose what to keep before ${stays}.`}
              </p>
              {status.message && <p className="error">Saving failed: {status.message}</p>}
              <div className="banner-actions">
                <button type="button" className="primary" onClick={() => void manager.keepMine()}>
                  Keep mine
                </button>
                <button type="button" onClick={() => void manager.reload()}>
                  {status.deleted ? "Discard my edits" : "Use the other version"}
                </button>
                {keepAsCopy}
              </div>
              <p className="banner-note">
                {status.deleted
                  ? "Keep mine saves the page again."
                  : "Keep mine first moves the other version to the Trash."}
              </p>
            </div>
          )}

          {status?.state === "error" && (
            <div className="banner error" role="alert">
              <p>{status.message}</p>
              {unsaved && (
                <p>
                  Your edits are kept here and saving is retried every few seconds.
                  {stays && ` They have to be saved or discarded before ${stays}.`}
                </p>
              )}
              <div className="banner-actions">
                <button type="button" className="primary" onClick={() => void manager.retry()}>
                  Try again
                </button>
                {unsaved && (
                  <button type="button" onClick={() => void manager.reload()}>
                    Discard my edits
                  </button>
                )}
                {unsaved && keepAsCopy}
              </div>
            </div>
          )}

          {status?.state === "refused" && (
            // Another device marked the workspace with a newer format: neither
            // Try again nor Discard my edits (into .trash/) could work now.
            <div className="banner error" role="alert">
              <p>{status.message}</p>
              {canCloseKeepingCopy ? (
                <>
                  <p>
                    {recoveryCopyFailed
                      ? "Their recovery copy couldn't be saved, so your edits stay on this page for now."
                      : "Your edits are kept in a recovery copy."}
                    {stays && ` Close the page keeping them before ${stays}.`}
                  </p>
                  <div className="banner-actions">{keepAsCopy}</div>
                </>
              ) : (
                <p>Your edits stay on this page.</p>
              )}
            </div>
          )}

          {status?.state === "saved" && status.trashed && (
            <div className="page-note" role="status">
              <p className="banner-note">The other version is in the Trash.</p>
            </div>
          )}
          {note && (
            <div className="page-note" role="status">
              <p className="banner-note">{note}</p>
              {noteAction && (
                <button
                  type="button"
                  className="note-action"
                  onClick={() => {
                    manager.dismissNote();
                    noteAction.run();
                  }}
                >
                  {noteAction.label}
                </button>
              )}
              <button type="button" className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={() => manager.dismissNote()}>
                ×
              </button>
            </div>
          )}
        </div>
        {/* Hints and questions wait while something above needs an answer, and
            come one at a time (styles.css); nothing about edits ever waits. */}
        <div ref={notices} className={`page-notices${urgent ? " waiting" : ""}`}>
          {top}
          {notice}
          {hints}
        </div>
        {!path && title === null && !returning && (
          <div className="empty-state">
            <p>{empty ? "No pages here yet." : sidebar?.shown === false ? `Choose a page in the sidebar (${shortcutName("pages")}).` : "Choose a page on the left."}</p>
            {empty?.newPage && (
              <button type="button" className="primary" onClick={empty.newPage}>
                New page
              </button>
            )}
          </div>
        )}

        {frontmatter && <Properties raw={frontmatter} title={title} icon={icon} onIcon={onIcon} />}

        <div ref={host} className="editor-host" />
        {path && below}
      </div>
    </main>
  );
}
