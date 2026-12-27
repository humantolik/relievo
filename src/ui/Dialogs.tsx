// The page operations' dialogs: a page name (create, rename), where a page
// moves to, the page a folder joins, a question (a delete to confirm, a title: to replace, pages
// that can't be read), a message, and the trash. Plain in-app overlays:
// Escape cancels, Enter confirms, focus starts in the dialog and stays in
// it, and goes back where it was when the dialog closes.
//
// A dialog runs its operation (usePageOps.ts) and shows what comes back: a
// message keeps it open, a question is shown in it and its answer runs the
// operation again, and "done" closes it.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { describeError, type TrashEvent } from "../lib/api";
import { isReservedPageName } from "../lib/fileNames";
import type { Place } from "../lib/pageOps";
import { fileNameOf } from "../lib/pageTitle";
import { pickable } from "../lib/pageSearch";
import type { PageNode } from "../lib/pageTree";
import { pageDir } from "../lib/links";
import { toldApart } from "../lib/twins";
import { PlacePicker, type PlaceOption } from "./PlacePicker";
import { ChevronDown } from "./icons";
import { TrashedPage } from "./TrashedPage";
import { trashPageOf, trashSummary, type Answers, type Outcome, type Question } from "./usePageOps";
import { useSlow } from "./useSlow";

// (Of radio buttons Tab stops at the chosen one; the arrows go to the others.)
const FOCUSABLE = 'button:not([disabled]), input:not([disabled], [type="radio"]:not(:checked)), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  title: string;
  onCancel: () => void;
  /** An operation is running: it can't be cancelled half way, so Escape
   * and a click outside wait for it. */
  busy?: boolean;
  children: React.ReactNode;
  className?: string;
}

const EDITS = ["beforeinput", "paste", "cut"];

/** A modal box: Escape cancels, Tab stays inside, and focus goes back to
 * where it was once it closes. One is open at a time. */
export function Dialog({ title, onCancel, busy = false, children, className }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const cancel = useRef(onCancel);
  const working = useRef(busy);
  const slow = useSlow(busy);
  useEffect(() => {
    cancel.current = busy ? () => {} : onCancel;
    working.current = busy;
  });

  useEffect(() => {
    const before = document.activeElement;
    // The field, or the button Enter should press; else the first button.
    const first =
      box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    // On the document, so they work wherever focus went (a button that
    // turned disabled while busy loses it).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel.current();
        return;
      }
      // No control has focus: Enter still confirms. Either the button it was
      // on went away, or a click left it on the box itself, as any click on a
      // button does in WebKit. Not while the dialog is working.
      const active = document.activeElement;
      if (e.key === "Enter" && box.current && (active === box.current || !box.current.contains(active))) {
        e.preventDefault();
        e.stopPropagation();
        if (!working.current) box.current.querySelector("form")?.requestSubmit();
        return;
      }
      if (e.key !== "Tab" || !box.current) return;
      const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        // Busy, every button disabled: focus stays in the box.
        e.preventDefault();
        box.current.focus();
        return;
      }
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at === items.length - 1 || at === -1 ? 0 : at + 1;
      e.preventDefault();
      items[next].focus();
    };
    // WebKit leaves the selection in the page when a button gets the keyboard,
    // and gives what is typed, deleted or pasted to the selection: none of it is
    // for the page behind the dialog.
    const onEdit = (e: Event) => {
      if (e.target instanceof Node && box.current?.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKeyDown, true);
    for (const type of EDITS) document.addEventListener(type, onEdit, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      for (const type of EDITS) document.removeEventListener(type, onEdit, true);
      // (Not scrolled to: the page would go to its top.)
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel.current();
      }}
    >
      <div
        ref={box}
        className={`dialog${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h2 className="dialog-title" id={titleId}>
          {title}
        </h2>
        {children}
        {slow && (
          <p className="dialog-text muted dialog-working" role="status">
            Working…
          </p>
        )}
      </div>
    </div>
  );
}

/** Runs an operation and keeps what it said: busy, a message, a question. */
export function useOperation(onDone: (outcome: Outcome) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<{ question: Question; answers: Answers } | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  // Set here too: StrictMode runs an effect's cleanup once at mount, and a ref
  // left false would make every dialog stay busy after its work is done.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const start = useCallback(
    async (run: (answers: Answers) => Promise<Outcome>, answers: Answers = {}) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      setError(null);
      let outcome: Outcome;
      try {
        outcome = await run(answers);
      } catch (e) {
        outcome = { kind: "failed", message: describeError(e) };
      }
      running.current = false;
      if (!alive.current) return;
      setBusy(false);
      if (outcome.kind === "ask") {
        setQuestion({ question: outcome.question, answers: { ...answers, ...outcome.question.answer } });
      } else if (outcome.kind === "failed") {
        setError(outcome.message);
      } else {
        onDone(outcome);
      }
    },
    [onDone],
  );

  return { busy, error, question, start, clearError: () => setError(null) };
}

export function ErrorText({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p className="dialog-error" role="alert">
      {text}
    </p>
  );
}

interface QuestionBodyProps {
  question: Question;
  busy: boolean;
  error: string | null;
  /** The person answered: `extra` goes over the answers so far. */
  onAnswer: (extra: Answers) => void;
  onCancel: () => void;
}

/** A question's text and its two buttons; the confirm button has focus,
 * so Enter confirms; Cancel has it when the question comes late, and not in
 * the dialog the person waits in: a space or Enter meant for the page or the
 * sidebar would answer what nobody has read. A question about a name another folder's page has
 * (BB-11) has four answers. */
function QuestionBody(props: QuestionBodyProps) {
  const { question, busy, error, onAnswer, onCancel } = props;
  const [cancelFirst] = useState(() => question.late === true && !document.activeElement?.closest('[aria-modal="true"]'));
  // Its own state per question: a later one (another name that clashes too)
  // starts from its own suggestion.
  if (question.sameName) return <SameNameBody key={`${question.title}\n${question.sameName.suggestion}`} {...props} />;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onAnswer({});
      }}
    >
      {question.message && <p className="dialog-text">{question.message}</p>}
      {question.details.length > 0 && (
        <ul className="dialog-details">
          {question.details.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <ErrorText text={error} />
      <div className="dialog-actions">
        <button type="button" onClick={onCancel} disabled={busy} data-autofocus={cancelFirst || undefined}>
          Cancel
        </button>
        <button type="submit" className={question.danger ? "primary danger" : "primary"} disabled={busy} data-autofocus={!cancelFirst || undefined}>
          {question.confirmLabel}
        </button>
      </div>
    </form>
  );
}

/** BB-11, FORMAT "File names": a page would take the name of a page in another
 * folder, and the links listed would open it in Obsidian instead. Another name
 * (prefilled with a free one; Enter takes it), the folder added to those links,
 * the name kept with the links left, or Cancel. When a file that comes with the
 * page takes the links, no name is offered: Cancel is the default then, so
 * Enter changes nothing. */
function SameNameBody({ question, busy, error, onAnswer, onCancel }: QuestionBodyProps) {
  const suggestion = question.sameName?.suggestion ?? null;
  const [name, setName] = useState(suggestion ?? "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.select();
  }, []);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (suggestion === null) onCancel();
        else onAnswer({ otherName: name, sameName: undefined });
      }}
    >
      <p className="dialog-text">{question.message}</p>
      <ul className="dialog-details">
        {question.details.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {question.sameName?.note && <p className="dialog-text">{question.sameName.note}</p>}
      {suggestion !== null && (
        <div className="dialog-actions same-name-row">
          <input
            ref={input}
            className="dialog-input"
            value={name}
            aria-label="Another name"
            placeholder="Untitled"
            readOnly={busy}
            spellCheck={false}
            data-autofocus
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="primary" disabled={busy}>
            {question.confirmLabel}
          </button>
        </div>
      )}
      <ErrorText text={error} />
      <div className="dialog-actions same-name-choices">
        <button type="button" onClick={() => onAnswer({ sameName: "qualify" })} disabled={busy}>
          Add the folder to the links
        </button>
        <button type="button" onClick={() => onAnswer({ sameName: "keep" })} disabled={busy}>
          Keep the name
        </button>
        {suggestion === null ? (
          <button type="submit" disabled={busy} data-autofocus>
            Cancel
          </button>
        ) : (
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

interface NameDialogProps {
  title: string;
  confirmLabel: string;
  initial: string;
  run: (name: string, answers: Answers) => Promise<Outcome>;
  onClose: (outcome?: Outcome) => void;
}

/** Asks for a page's name (create, rename). */
export function NameDialog({ title, confirmLabel, initial, run, onClose }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const op = useOperation(onClose);

  useEffect(() => {
    input.current?.select();
  }, []);

  if (op.question) {
    return (
      <Dialog key="question" title={op.question.question.title} onCancel={() => onClose()} busy={op.busy}>
        <QuestionBody
          question={op.question.question}
          busy={op.busy}
          error={op.error}
          onAnswer={(extra) => void op.start((answers) => run(name, answers), { ...op.question!.answers, ...extra })}
          onCancel={() => onClose()}
        />
      </Dialog>
    );
  }

  return (
    <Dialog key="name" title={title} onCancel={() => onClose()} busy={op.busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void op.start((answers) => run(name, answers));
        }}
      >
        <input
          ref={input}
          className="dialog-input"
          value={name}
          aria-label="Page name"
          placeholder="Untitled"
          readOnly={op.busy}
          spellCheck={false}
          data-autofocus
          onChange={(e) => {
            setName(e.target.value);
            op.clearError();
          }}
        />
        <ErrorText text={op.error} />
        <div className="dialog-actions">
          <button type="button" onClick={() => onClose()} disabled={op.busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={op.busy}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

interface QuestionDialogProps {
  question: Question;
  /** What has been answered so far (the question's own answer is added on confirm). */
  answers?: Answers;
  run: (answers: Answers) => Promise<Outcome>;
  onClose: (outcome?: Outcome) => void;
}

/** A question an operation asked before any dialog was open (a delete to
 * confirm); confirming runs it again with the answer. */
export function QuestionDialog({ question, answers = {}, run, onClose }: QuestionDialogProps) {
  const op = useOperation(onClose);
  const shown = op.question ?? { question, answers: { ...answers, ...question.answer } };
  return (
    <Dialog
      key={shown.question.title}
      title={shown.question.title}
      onCancel={() => onClose()}
      busy={op.busy}
      className={shown.question.danger ? "danger" : undefined}
    >
      <QuestionBody
        question={shown.question}
        busy={op.busy}
        error={op.error}
        onAnswer={(extra) => void op.start(run, { ...shown.answers, ...extra })}
        onCancel={() => onClose()}
      />
    </Dialog>
  );
}

/** A message with OK. */
export function MessageDialog({ title, message, onClose }: { title: string; message: string; onClose: () => void }) {
  return (
    <Dialog title={title} onCancel={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onClose();
        }}
      >
        <p className="dialog-text" role="alert">
          {message}
        </p>
        <div className="dialog-actions">
          <button type="submit" className="primary" data-autofocus>
            OK
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A place a page can move to, as the Move dialog lists it. */
interface Target extends PlaceOption {
  place: Place;
}

/** The rows as move targets, in the sidebar's order, under "Top level". */
function moveTargets(tree: readonly PageNode[], page: string): Target[] {
  const dir = pageDir(page);
  const walk = (nodes: readonly PageNode[], depth: number, inside: boolean): Target[] =>
    nodes.flatMap((node) => {
      const isPage = node.pagePath === page;
      const within = inside || isPage;
      const place: Place = node.pagePath !== null ? { page: node.pagePath } : { folder: node.folderPath ?? node.id };
      const target: Target = {
        ...pickable(node.id, node.title, node.mark),
        key: node.id,
        place,
        depth,
        inside: within,
        here: dir !== "" && node.folderPath === dir,
        reserved: node.pagePath !== null && isReservedPageName(fileNameOf(node.pagePath)),
      };
      return [target, ...walk(node.children, depth + 1, within)];
    });
  return [{ ...pickable("", "Top level"), key: "", place: "top", depth: 0, inside: false, here: dir === "", reserved: false }, ...walk(tree, 1, false)];
}

interface MoveDialogProps {
  node: PageNode;
  tree: readonly PageNode[];
  /** The rows pages were moved into last, by id, the last one first ("" the top level). */
  last: readonly string[];
  run: (place: Place, answers: Answers) => Promise<Outcome>;
  onClose: (outcome?: Outcome) => void;
}

/** A list to pick one of. It takes focus first, so Enter does nothing until
 * one is picked; arrows pick one. Focus follows the pick, also on a click
 * (WebKit doesn't focus a clicked button), so Enter runs what shows picked. */
function PickList<T extends { key: string; title: string }>({
  label,
  options,
  picked,
  busy,
  onPick,
  onRun,
}: {
  label: string;
  options: readonly T[];
  picked: T | null;
  busy: boolean;
  onPick: (option: T) => void;
  onRun: (option: T) => void;
}) {
  return (
    <div
      className="move-targets"
      role="listbox"
      aria-label={label}
      tabIndex={-1}
      data-autofocus
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".move-target:not(:disabled)"));
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = at === -1 ? (e.key === "ArrowDown" ? 0 : buttons.length - 1) : at + (e.key === "ArrowDown" ? 1 : -1);
        const button = buttons[next];
        if (!button) return;
        button.focus();
        const option = options.find((o) => o.key === button.dataset.key);
        if (option) onPick(option);
      }}
    >
      {options.map((option) => {
        return (
          <button
            key={option.key}
            type="button"
            role="option"
            data-key={option.key}
            aria-selected={picked?.key === option.key}
            className={`move-target${picked?.key === option.key ? " picked" : ""}`}
            disabled={busy}
            onClick={(e) => {
              e.currentTarget.focus();
              onPick(option);
            }}
            onKeyDown={(e) => {
              // Enter runs the one that has focus (and shows picked).
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                onPick(option);
                onRun(option);
              }
            }}
            onDoubleClick={() => onRun(option)}
          >
            {option.title}
          </button>
        );
      })}
    </div>
  );
}

/** Picks where a page moves to: the top level, a page (into its folder),
 * or a folder without a page. The page itself and its subpages can't be
 * picked, nor where it is now. */
export function MoveDialog({ node, tree, last, run, onClose }: MoveDialogProps) {
  const page = node.pagePath ?? "";
  const targets = useMemo(() => moveTargets(tree, page), [tree, page]);
  const [picked, setPicked] = useState<Target | null>(null);
  const op = useOperation(onClose);

  if (op.question) {
    return (
      <Dialog key="question" title={op.question.question.title} onCancel={() => onClose()} busy={op.busy}>
        <QuestionBody
          question={op.question.question}
          busy={op.busy}
          error={op.error}
          onAnswer={(extra) => picked && void op.start((answers) => run(picked.place, answers), { ...op.question!.answers, ...extra })}
          onCancel={() => onClose()}
        />
      </Dialog>
    );
  }

  const start = (target: Target) => void op.start((answers) => run(target.place, answers));
  return (
    <Dialog key="move" title={`Move “${toldApart(node)}” to…`} onCancel={() => onClose()} busy={op.busy} className="move-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) start(picked);
        }}
      >
        <PlacePicker
          places={targets}
          last={last}
          picked={picked}
          busy={op.busy}
          onPick={(place) => {
            setPicked(place as Target | null);
            op.clearError();
          }}
          onRun={(place) => start(place as Target)}
        />
        <ErrorText text={op.error} />
        <div className="dialog-actions">
          <button type="button" onClick={() => onClose()} disabled={op.busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!picked || op.busy}>
            Move
          </button>
        </div>
      </form>
    </Dialog>
  );
}

interface JoinDialogProps {
  /** The row of a folder without a page. */
  folder: PageNode;
  /** The pages next to it without a folder. */
  pages: readonly PageNode[];
  run: (page: string, answers: Answers) => Promise<Outcome>;
  onClose: (outcome?: Outcome) => void;
}

/** Picks the page a folder without a page becomes the folder of (gap 45):
 * another tool may have renamed the page and left its folder behind. */
export function JoinDialog({ folder, pages, run, onClose }: JoinDialogProps) {
  const options = pages.map((page) => ({ key: page.id, title: page.title, page: page.pagePath ?? "" }));
  const [picked, setPicked] = useState<(typeof options)[number] | null>(null);
  const op = useOperation(onClose);

  if (op.question) {
    return (
      <Dialog key="question" title={op.question.question.title} onCancel={() => onClose()} busy={op.busy}>
        <QuestionBody
          question={op.question.question}
          busy={op.busy}
          error={op.error}
          onAnswer={(extra) => picked && void op.start((answers) => run(picked.page, answers), { ...op.question!.answers, ...extra })}
          onCancel={() => onClose()}
        />
      </Dialog>
    );
  }

  const start = (option: (typeof options)[number]) => void op.start((answers) => run(option.page, answers));
  return (
    <Dialog key="join" title={`Join “${folder.title}” with a page`} onCancel={() => onClose()} busy={op.busy} className="move-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (picked) start(picked);
        }}
      >
        <p className="dialog-text">
          What's in this folder becomes the subpages and files of the page you pick. The folder takes that page's name, and
          links to what's in it are updated.
        </p>
        <PickList
          label="Pages"
          options={options}
          picked={picked}
          busy={op.busy}
          onPick={(option) => {
            setPicked(option);
            op.clearError();
          }}
          onRun={start}
        />
        <ErrorText text={op.error} />
        <div className="dialog-actions">
          <button type="button" onClick={() => onClose()} disabled={op.busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!picked || op.busy}>
            Join
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const KIND_LABELS: Record<TrashEvent["kind"], string> = {
  deleted: "Deleted",
  outsideVersion: "Outside version",
  unsavedEdits: "Unsaved edits",
  unknown: "Not put there by Relievo",
};

/** When an event happened, from its folder's name (`YYYY-MM-DD HH.MM.SS …`). `exactly`: to the second. */
export function trashTime(folder: string, exactly = false): string | null {
  const m = /(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2})/.exec(folder.slice(folder.lastIndexOf("/") + 1));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi, s);
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: exactly ? "medium" : "short" });
}

/** One restorable thing: an event the app made, or one entry of the
 * entries of unknown origin. */
interface TrashItem {
  key: string;
  event: TrashEvent;
  label: string;
  time: string | null;
}

function trashItems(events: readonly TrashEvent[]): TrashItem[] {
  const made = events.filter((e) => e.kind !== "unknown").reverse(); // newest first
  const unknown = events.filter((e) => e.kind === "unknown");
  // (Two versions set aside in one minute read alike without their seconds.)
  const minutes = made.map((event) => trashTime(event.folder));
  const timeOf = (event: TrashEvent, i: number) => trashTime(event.folder, minutes.indexOf(minutes[i]) !== minutes.lastIndexOf(minutes[i]));
  return [
    ...made.map((event, i) => ({ key: event.folder, event, label: KIND_LABELS[event.kind], time: timeOf(event, i) })),
    ...unknown.flatMap((event) =>
      event.entries.map((entry) => ({
        key: `${event.folder}/${entry.path}`,
        event: { ...event, entries: [entry] },
        label: KIND_LABELS.unknown,
        time: null,
      })),
    ),
  ];
}

interface TrashDialogProps {
  list: () => Promise<TrashEvent[]>;
  restore: (event: TrashEvent, answers?: Answers) => Promise<Outcome>;
  /** Empty Trash…: the app asks first, in a dialog of its own. */
  onEmpty?: () => void;
  onClose: () => void;
}

/** What `.trash/` holds, by event, each with Restore. */
export function TrashDialog({ list, restore, onEmpty, onClose }: TrashDialogProps) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  /** A question a restore asked (a taken name), shown in its row. */
  const [asking, setAsking] = useState<{ key: string; question: Question } | null>(null);
  // The Restore button that had focus is gone: Enter now answers the question.
  const focusConfirm = useCallback((group: HTMLDivElement | null) => group?.querySelector<HTMLButtonElement>("button.primary")?.focus(), []);
  const [busy, setBusy] = useState<string | null>(null);
  /** The one looked into, by its key. */
  const [open, setOpen] = useState<string | null>(null);
  const alive = useRef(true);
  // Set here too: StrictMode runs an effect's cleanup once at mount, and a ref
  // left false would make every dialog stay busy after its work is done.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const events = await list();
      if (!alive.current) return;
      setItems(trashItems(events));
      setListError(null);
    } catch (e) {
      if (alive.current) setListError(describeError(e));
    }
  }, [list]);

  useEffect(() => {
    void load();
  }, [load]);

  const put = async (item: TrashItem, name: string, answers?: Answers) => {
    if (busy) return;
    setBusy(item.key);
    setFailure(null);
    setRestored(null);
    setAsking(null);
    const outcome = await restore(item.event, answers).catch((e): Outcome => ({ kind: "failed", message: describeError(e) }));
    if (!alive.current) return;
    setBusy(null);
    if (outcome.kind === "failed") setFailure({ key: item.key, message: outcome.message });
    else if (outcome.kind === "ask") setAsking({ key: item.key, question: outcome.question });
    else if (outcome.kind === "done") {
      await load();
      if (alive.current) setRestored(outcome.note ? `“${name}” is back. ${outcome.note}` : `“${name}” is back.`);
    }
  };

  return (
    <Dialog title="Trash" onCancel={onClose} busy={busy !== null} className="trash-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // A restore under way has something to say: its question, or that it failed.
          if (busy === null) onClose();
        }}
      >
        <ErrorText text={listError} />
        {items === null && !listError && <p className="dialog-text muted">Looking in the Trash…</p>}
        {items !== null && items.length === 0 && <p className="dialog-text muted">The Trash is empty.</p>}
        {items !== null && items.length > 0 && (
          <ul
            className="trash-list"
            onKeyDown={(e) => {
              // From name to name; what is looked into goes along.
              const names = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button.trash-name"));
              const at = names.indexOf(document.activeElement as HTMLButtonElement);
              const to = at < 0 ? undefined : names[at + (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : NaN)];
              if (!to) return;
              e.preventDefault();
              to.focus();
              if (open !== null) setOpen(to.dataset.key!);
            }}
          >
            {items.map((item) => {
              const summary = trashSummary(item.event.entries, item.event.deleted);
              const name = summary.main.join(", ");
              const page = trashPageOf(item.event);
              return (
                <li key={item.key} className="trash-item">
                  <div className="trash-what">
                    {page === null ? (
                      <span className="trash-name">{name}</span>
                    ) : (
                      <button type="button" className="trash-name" data-key={item.key} aria-expanded={open === item.key} title="Look into it" onClick={() => setOpen(open === item.key ? null : item.key)}>
                        {name}
                        <ChevronDown />
                      </button>
                    )}
                    {summary.along && <span className="trash-along"> with {summary.along}</span>}
                    <div className="trash-meta">
                      {item.label}
                      {item.time && ` · ${item.time}`}
                    </div>
                    {failure?.key === item.key && <ErrorText text={failure.message} />}
                    {asking?.key === item.key && (
                      <div className="trash-question" role="group" aria-label={asking.question.title} ref={focusConfirm}>
                        <p className="dialog-text">{asking.question.title}</p>
                        {asking.question.details.map((d) => (
                          <p key={d} className="dialog-text muted">
                            {d}
                          </p>
                        ))}
                        <div className="dialog-actions">
                          <button type="button" disabled={busy !== null} onClick={() => setAsking(null)}>
                            Cancel
                          </button>
                          <button type="button" className="primary" disabled={busy !== null} onClick={() => void put(item, name, asking.question.answer)}>
                            {asking.question.confirmLabel}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {asking?.key !== item.key && (
                    <button type="button" disabled={busy !== null} onClick={() => void put(item, name)}>
                      Restore
                    </button>
                  )}
                  {page !== null && open === item.key && <TrashedPage path={page} isOneOfMany={summary.main.length > 1} />}
                </li>
              );
            })}
          </ul>
        )}
        {restored && (
          <p className="dialog-text" role="status">
            {restored}
          </p>
        )}
        <div className="dialog-actions">
          {onEmpty && items !== null && (
            <button type="button" className="danger empty-trash" disabled={busy !== null} onClick={onEmpty}>
              Empty Trash…
            </button>
          )}
          <button type="submit" className="primary" disabled={busy !== null} data-autofocus>
            Done
          </button>
        </div>
      </form>
    </Dialog>
  );
}
