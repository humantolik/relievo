import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { UNTITLED } from "../lib/fileNames";
import type { PageIcon } from "../lib/pagePreview";
import { Smile } from "./icons";
import { PageIconView } from "./PageIconView";
import "./PageTitle.css";

export interface PageTitleHandle {
  /** Puts the caret in the title, all of it selected; `typed`: in its place. */
  edit(typed?: string): void;
  /** Renames to what is typed, as a click elsewhere does, and waits until every rename
   * under way has ended. What couldn't be a name (it is said), else null. */
  settle(): Promise<string | null>;
  /** Whether a name is typed that isn't the page's. */
  isTyped(): boolean;
}

interface PageTitleProps {
  ref?: Ref<PageTitleHandle>;
  /** The page it is the title of; null while that is closed for its rename. */
  page: string | null;
  title: string;
  /** Not in a read-only notebook, nor while the page is closed for an operation. */
  editable: boolean;
  /** Renames `page` to what was typed, as Rename… does. Resolves once that has
   * ended, its question too: to what stopped it, or null, and where the page is now. `toText`: the person
   * goes on in the page's text (Enter). */
  onRename: (page: string, typed: string, toText: boolean) => Promise<{ problem: string | null; page: string }>;
  /** The person is done with the title, and nothing is renamed; `toText`: to go on
   * writing (Enter), else back to where they were (Escape). */
  onLeave: (toText: boolean) => void;
  icon: PageIcon | null;
  /** Changes the icon (FORMAT `icon`); a page without one offers it beside its
   * title, under the pointer. Not in a read-only notebook. */
  onIcon?: () => void;
}

/** The title's first line begins after its icon (up to three emoji wide), the second one
 * under it: by its indent, as WebKit doesn't balance the lines of a text beside a float. */
function makeRoom(icon: HTMLElement | null) {
  if (!icon) return;
  const width = icon.offsetWidth / parseFloat(getComputedStyle(icon).fontSize);
  icon.parentElement?.style.setProperty("--icon-room", `${(width + 0.3).toFixed(3)}em`);
}

/** One line, as a file name is. */
const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ");

function selectAll(field: HTMLElement) {
  document.getSelection()?.selectAllChildren(field);
}

/**
 * The page's title, edited where it stands: Enter renames the page and goes on
 * to its text, a click elsewhere renames it, Escape takes the old one back. What
 * is shown is always the page's title but for what is being typed.
 */
export function PageTitle({ ref, page, title, editable, onRename, onLeave, icon, onIcon }: PageTitleProps) {
  const field = useRef<HTMLSpanElement>(null);
  /** What is typed, not yet renamed to, and for which page. */
  const draft = useRef<{ page: string; typed: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  /** The one that is being renamed to. */
  const renaming = useRef<{ page: string; typed: string } | null>(null);
  /** Enter was pressed again meanwhile. */
  const enterAgain = useRef(false);
  /** The rename that began last, until it has ended. */
  const running = useRef<Promise<unknown>>(Promise.resolve());
  /** What the last one couldn't make a name. */
  const refused = useRef<string | null>(null);
  /** Another name typed meanwhile, for a page that isn't the open one now. */
  const newerElsewhere = useRef<{ page: string; typed: string } | null>(null);
  const latest = useRef({ page, title, onRename });
  useLayoutEffect(() => {
    latest.current = { page, title, onRename };
  });

  /** Shows the page's own title again. */
  const showTitle = () => {
    draft.current = null;
    field.current?.removeAttribute("data-typed");
    if (field.current && field.current.textContent !== latest.current.title) field.current.textContent = latest.current.title;
  };
  const rename = (toText: boolean) => {
    // (The one under way sees to what is typed meanwhile.)
    if (!busy.current) running.current = renameNow(toText);
  };
  const renameNow = async (toText: boolean) => {
    const wanted = draft.current;
    if (!wanted || busy.current) return;
    busy.current = true;
    renaming.current = wanted;
    enterAgain.current = false;
    const { problem: stopped, page: now } = await latest.current.onRename(wanted.page, wanted.typed.trim(), toText);
    busy.current = false;
    refused.current = stopped === null ? null : wanted.typed;
    // In a big notebook that takes seconds: another name typed meanwhile is the
    // one that counts, for the page where it is now.
    const newer = newerElsewhere.current ?? draft.current;
    newerElsewhere.current = null;
    if (newer && newer !== wanted) {
      const next = { page: newer.page === wanted.page ? now : newer.page, typed: newer.typed };
      if (next.page !== latest.current.page) {
        running.current = latest.current.onRename(next.page, next.typed.trim(), false);
        return;
      }
      draft.current = next;
      if (enterAgain.current || document.activeElement !== field.current) {
        await renameNow(enterAgain.current);
        return;
      }
      return setProblem(null);
    }
    // What can't be stays to be changed while the person is still at it.
    if (stopped === null || document.activeElement !== field.current) showTitle();
    setProblem(stopped);
  };
  /** Nothing to rename to: no name at all, or the one it has. */
  const isSame = (typed: string) => typed.trim() === "" || typed.trim().normalize("NFC") === latest.current.title.trim().normalize("NFC");
  const finish = (toText: boolean) => {
    if (busy.current) {
      if (toText) enterAgain.current = true;
      return;
    }
    if (draft.current && !isSame(draft.current.typed)) return rename(toText);
    showTitle();
    if (toText) onLeave(true);
  };

  useLayoutEffect(() => {
    // Closed for something else than its rename: a name half typed is no name, and
    // nothing is renamed to it, now or once a page is open again.
    if (page === null && !busy.current) showTitle();
    // Opened while a rename is worked out: the field is this page's now, unless
    // the person is typing in it (its own page is back under its new name).
    if (busy.current && page !== null && draft.current && draft.current.page !== page && document.activeElement !== field.current) {
      if (draft.current !== renaming.current) newerElsewhere.current = draft.current;
      showTitle();
    }
    // Another page was opened with the title half typed: it is still renamed.
    if (draft.current && page !== null && draft.current.page !== page && !busy.current) {
      const { page: left, typed } = draft.current;
      draft.current = null;
      if (typed.trim() !== "") running.current = latest.current.onRename(left, typed.trim(), false);
    }
    if (page !== null) setProblem(null);
  }, [page]);
  useLayoutEffect(() => {
    if (!draft.current) showTitle();
  }, [title, page]);

  useImperativeHandle(ref, () => ({
    edit: (typed) => {
      const el = field.current;
      if (!el || !el.isContentEditable) return;
      el.focus();
      selectAll(el);
      if (typed) document.execCommand("insertText", false, oneLine(typed));
    },
    isTyped: () => draft.current !== null && !isSame(draft.current.typed),
    settle: async () => {
      // (One may begin as another ends.)
      const ended = async () => {
        for (let now: unknown = null; now !== running.current; ) await (now = running.current);
      };
      refused.current = null;
      await ended();
      if (draft.current && !isSame(draft.current.typed)) {
        rename(false);
        await ended();
      }
      return refused.current;
    },
  }));

  const unnamed = title === UNTITLED;
  const shown = icon && <PageIconView icon={icon} />;
  // (Another icon is another element, and is measured again.)
  const key = icon ? JSON.stringify(icon) : "none";
  const still = shown && (
    <span key={key} ref={makeRoom} className="page-icon" aria-hidden="true">
      {shown}
    </span>
  );
  if (!editable) {
    return (
      <>
        {still}
        <h1 className="page-title">{title}</h1>
      </>
    );
  }
  return (
    <>
    {page === null || !onIcon ? still : (
      <button key={key} ref={shown ? makeRoom : undefined} type="button" className={shown ? "page-icon" : "page-icon icon-button none"} aria-label={shown ? "Change the icon" : "Add an icon"} title={shown ? "Change the icon" : "Add an icon"} onClick={onIcon}>
        {shown ?? <Smile />}
      </button>
    )}
    <div className="page-title-box">
      <h1 className={`page-title${unnamed ? " unnamed" : ""}`}>
        <span
          ref={field}
          // Text and nothing else: no bold, no pasted looks.
          contentEditable="plaintext-only"
          suppressContentEditableWarning
          role="textbox"
          aria-label="Page title"
          aria-invalid={problem !== null || undefined}
          data-placeholder={UNTITLED}
          spellCheck={false}
          onInput={(e) => {
            const el = e.currentTarget;
            const typed = oneLine(el.textContent ?? "");
            // (WebKit leaves a line break behind, and the invitation wouldn't show.)
            if (typed === "" && el.firstChild) el.replaceChildren();
            el.toggleAttribute("data-typed", typed !== "");
            const at = (busy.current ? page : null) ?? draft.current?.page ?? page;
            if (at !== null) draft.current = { page: at, typed };
            setProblem(null);
          }}
          onPaste={(e) => {
            e.preventDefault();
            document.execCommand("insertText", false, oneLine(e.clipboardData.getData("text/plain")));
          }}
          onKeyDown={(e) => {
            // Enter that picks a word in an input method isn't the person's Enter.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (busy.current) return;
              setProblem(null);
              showTitle();
              onLeave(false);
            }
          }}
          onMouseUp={(e) => {
            // An invitation is replaced by what is typed.
            if (unnamed && !draft.current && document.getSelection()?.isCollapsed) selectAll(e.currentTarget);
          }}
          onBlur={(e) => {
            // (The whole window lost the keyboard: the person comes back to it.)
            if (document.activeElement !== e.currentTarget) finish(false);
          }}
        />
      </h1>
      {problem && (
        <p className="page-title-problem error" role="alert">
          {problem}
        </p>
      )}
    </div>
    </>
  );
}
