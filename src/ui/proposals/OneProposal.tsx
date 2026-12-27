// One proposal on the screen: who asks and why, the change in its page, what a picture
// of the page can't show, and the two answers (docs/proposals.md, "What the window must
// show or do").
//
// - Accept takes the view that is drawn, and only that one: it is off while a choice is
//   being worked out, and after anything changed under the view until the person has
//   asked to see it as it is now.
// - The answers stand at the window's bottom edge, always in the same place; what they
//   say grows upwards. After an answer nothing stands where they were.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { describeError, tauriProposalStore } from "../../lib/api";
import { linesOf } from "../../lib/lineDiff";
import { canBeDrawn, followUps, pageOf } from "../../lib/proposalPage";
import { showProposal, type Choice, type ProposalAnswers, type ProposalSummary, type ProposalView } from "../../lib/proposals";
import { refusalText, saidOf, type Said } from "../../lib/proposalWords";
import { pressed, shortcutName } from "../../lib/shortcuts";
import { ChangedLines, ChangedPage, rowKey, TakeOrRefuse, type Note } from "./ChangedPage";
import type { ProposalDecisions } from "./decisions";
import { acceptedText, acceptLabel, count, nextStep, ORDER, overText, pageName, placeOf, placeSays, takenBackText, whenOf } from "./proposalTexts";
import { Words } from "./Words";

/** What became of it here. */
export interface Decided {
  verdict: "accepted" | "rejected";
  text: string;
  /** Where the page is, to open it. */
  page: string | null;
  /** Takes the accept back; what to say then. Not there when it can't be, or was. */
  takeBack?: () => Promise<Decided>;
  /** Why it wasn't taken back. */
  problem?: string;
}

interface OneProposalProps {
  id: string;
  workspace: string;
  /** As the list has it now: it may have been decided elsewhere, or the page changed. */
  summary: ProposalSummary | undefined;
  /** Saves the open page; false while it can't be saved. */
  save(): Promise<boolean>;
  decisions: ProposalDecisions;
  readOnly: boolean;
  /** Decided here before, in this look through the list. */
  decided: Decided | undefined;
  onDecided(id: string, decided: Decided): void;
  /** What to do after an answer. */
  after: ReactNode;
  /** The titles of the pages a page is inside, outermost first. */
  within(page: string): readonly string[];
  /** What tells a page from another one of its name beside it: `(2)`. */
  markOf(page: string): string | undefined;
}

const TOO_MUCH = new Set(["tooBig", "longLine", "tooOdd", "tangled"]);
/** Of a change nobody can look through, this many lines are shown. */
const FIRST = 200;
const LONGEST = 2000;

export function OneProposal({ id, workspace, summary, save, decisions, readOnly, decided, onDecided, after, within, markOf }: OneProposalProps) {
  const store = useMemo(() => tauriProposalStore(workspace), [workspace]);
  const [view, setView] = useState<ProposalView | null>(null);
  /** What the person has chosen and is being worked out. */
  const [asking, setAsking] = useState<{ choice?: Choice; answers: ProposalAnswers } | null>({ answers: {} });
  /** Why it can't be shown, or what stopped an answer. */
  const [problem, setProblem] = useState<string | null>(null);
  /** The view on the screen isn't so any more; `now`: how it stands, when that is known. */
  const [stale, setStale] = useState<{ message: string; now?: ProposalView } | null>(null);
  const [deciding, setDeciding] = useState<"accept" | "reject" | null>(null);
  const sheet = useRef<HTMLDivElement>(null);

  /** Counts what was asked for: only the last answer counts. */
  const nth = useRef(0);
  const show = useCallback(
    async (answers: ProposalAnswers, choice?: Choice) => {
      const mine = ++nth.current;
      setAsking({ answers, ...(choice ? { choice } : {}) });
      setProblem(null);
      try {
        const now = await showProposal(store, id, answers, choice);
        if (nth.current !== mine) return;
        setView(now);
        setStale(null);
      } catch (e) {
        if (nth.current === mine) setProblem(describeError(e));
      }
      if (nth.current === mine) setAsking(null);
    },
    [store, id],
  );
  useEffect(() => {
    // (What is typed and not saved would be compared with an older page.)
    const [asked, first] = [nth, ++nth.current];
    void save().then(() => {
      if (asked.current === first) void show({});
    });
    return () => void asked.current++;
  }, [save, show]);

  // The view that is drawn: set once it is on the screen, and all that is ever accepted.
  const drawn = useRef<ProposalView | null>(null);
  useLayoutEffect(() => {
    drawn.current = view;
  }, [view]);
  /** One answer at a time, from the first press on. */
  const locked = useRef(false);

  // Something else happened to it meanwhile: said, never drawn over what is looked at.
  // (Only when the list has news of it: the view may know before the list does.)
  const state = summary?.state;
  const known = useRef(state);
  useEffect(() => {
    if (!view || known.current === state) return;
    known.current = state;
    if (decided || deciding || !state || state === view.state) return;
    setStale((was) => was ?? { message: overText(state) ?? (state === "outdated" ? "The page has changed since you were shown this." : "This has changed since you were shown it.") });
  }, [state, view, decided, deciding]);

  /** What is said once it is accepted, with the way back when there is one. */
  const accepted = (from: ProposalView, page: string, version: string | null, problem?: string): Decided => ({
    verdict: "accepted",
    text: acceptedText(from, page, version !== null),
    page,
    ...(problem === undefined ? {} : { problem }),
    ...(version === null
      ? {}
      : {
          takeBack: async () => {
            const answer = await decisions.takeBack(page, version);
            if (answer.kind === "done") return { verdict: "accepted", text: takenBackText(from, page, answer.notKept), page };
            return accepted(from, page, version, answer.kind === "failed" ? answer.message : undefined);
          },
        }),
  });
  const accept = async (from: ProposalView) => {
    if (locked.current || drawn.current !== from || from.plan === null) return;
    locked.current = true;
    setDeciding("accept");
    setProblem(null);
    const answer = await decisions.acceptProposal(from);
    locked.current = false;
    setDeciding(null);
    if (answer.kind === "done") onDecided(id, accepted(from, answer.page, answer.version));
    else if (answer.kind === "failed" && answer.view) setStale({ message: answer.message, now: answer.view });
    else if (answer.kind === "failed") setProblem(answer.message);
  };
  const reject = async () => {
    if (locked.current) return;
    locked.current = true;
    setDeciding("reject");
    setProblem(null);
    const { rejected, gone, problem } = await decisions.rejectProposals([id]);
    locked.current = false;
    setDeciding(null);
    if (problem) setProblem(problem.message);
    else if (rejected.length > 0) onDecided(id, { verdict: "rejected", text: "Rejected. Nothing in your notes changed, and the agent can see that you said no.", page: null });
    else if (gone.length > 0) setStale({ message: "There was nothing left to reject: it was decided or replaced meanwhile." });
  };
  const lookAgain = () => {
    if (stale?.now) {
      setView(stale.now);
      setStale(null);
    } else void show(view?.answers ?? {}, view?.choice);
    sheet.current?.focus({ preventScroll: true });
  };

  // --- What is drawn: the same for every choice ---------------------------------------
  const proposal = view?.proposal;
  const before = proposal?.kind === "page" ? (proposal.before ?? "") : "";
  const proposed = proposal?.text ?? before;
  const cutIn = view?.pieces.length ?? 0;
  const seen = view?.seen;
  // (`pieces` are cut from the two texts: what is taken of them is told apart.)
  const page = useMemo(() => {
    if (!view || cutIn === 0) return null;
    const isPage = canBeDrawn(before, proposed);
    return { stretches: pageOf(isPage ? before : "", isPage ? proposed : "", isPage ? view.pieces : []), isPage, lines: { before: linesOf(before), proposed: linesOf(proposed) } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, cutIn, before, proposed]);
  const choice = asking?.choice ?? view?.choice;
  const taken = useMemo(() => new Set(choice?.taken ?? []), [choice]);
  const follow = useMemo(() => (view && (cutIn > 0 || view.plan) ? followUps(view, before, proposed) : null), [view, cutIn, before, proposed]);
  const { above, notes, besideFollows, numberOf } = useMemo(() => placed(view, page?.stretches ?? [], follow), [view, page, follow]);

  const single = view !== null && view.pieces.length + (view.place ? 1 : 0) <= 1;
  const choose = useCallback((next: Choice) => void show(view?.answers ?? {}, next), [show, view]);
  // (Always from what was chosen last, also while that is being worked out.)
  const latest = useRef(choice);
  latest.current = choice;
  const take = useCallback(
    (piece: number, isTaken: boolean) => {
      const { taken = [], place = true } = latest.current ?? {};
      choose({ taken: (isTaken ? [...taken, piece] : taken.filter((one) => one !== piece)).sort((a, b) => a - b), place });
    },
    [choose],
  );

  // --- The keyboard: from change to change ----------------------------------------------
  const step = useCallback((by: 1 | -1) => {
    const all = Array.from(sheet.current?.querySelectorAll<HTMLElement>("[data-piece]") ?? []);
    // (With one change the arrows scroll, as on any page.)
    if (all.length < 2) return false;
    const at = all.findIndex((el) => el.contains(document.activeElement));
    const next = all[at < 0 ? (by > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, at + by))];
    const button = next.querySelector<HTMLElement>('[aria-pressed="true"]') ?? next;
    if (button === next) next.tabIndex = -1;
    button.focus({ preventScroll: true });
    next.scrollIntoView({ block: next.offsetHeight > (sheet.current?.clientHeight ?? 0) ? "start" : "center" });
    return true;
  }, []);
  const isOver = view !== null && !decided && overText(view.state) !== null;
  const canAccept = view !== null && view.plan !== null && !asking && !stale && !decided && !deciding && !readOnly && !isOver;
  const canReject = !decided && !deciding && !isOver && (view !== null || problem !== null);
  const keys = useRef({ accept: () => {}, reject: () => {} });
  keys.current = { accept: () => canAccept && void accept(view), reject: () => canReject && void reject() };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('[aria-modal="true"]')) return;
      const buttons = Array.from(document.activeElement?.closest("[data-piece]")?.querySelectorAll<HTMLElement>(".take-or-refuse button") ?? []);
      const inPane = document.activeElement === document.body || sheet.current?.closest(".proposals-pane")?.contains(document.activeElement);
      if (!inPane) return;
      if (pressed(e, "each-change")) {
        if (!step(e.key === "ArrowDown" ? 1 : -1)) return;
      } else if (buttons.length === 2 && pressed(e, "take-or-refuse")) {
        const button = buttons[e.key === "ArrowLeft" ? 0 : 1];
        button.focus({ preventScroll: true });
        button.click();
      } else if (pressed(e, "accept")) !e.repeat && keys.current.accept();
      else if (pressed(e, "reject")) !e.repeat && keys.current.reject();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [step]);

  // The keyboard goes to what comes next once it is decided, never to an answer.
  const next = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (decided) next.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [decided]);

  /** A second press of a double click is no answer of its own. */
  const once = (run: () => void) => (e: React.MouseEvent) => e.detail <= 1 && run();

  const where = view?.page ?? summary?.page ?? "";
  const isNew = (proposal?.kind ?? summary?.kind) === "new";
  const title = view?.title ?? pageName(where);
  const mark = isNew || (view?.place && choice?.place) ? undefined : markOf(where);
  const who = above.filter((said) => said.at === "who");
  const by = summary ?? proposal;
  const inside = within(where);
  const marks = view && !single && !decided && !isOver;
  const chosen = taken.size + (choice?.place && view?.place ? 1 : 0);
  const all = cutIn + (view?.place ? 1 : 0);

  return (
    <>
      <div className="proposals-scroll" ref={sheet} tabIndex={-1} aria-label={`What is proposed for “${title}”`} role="region">
        <article className={`proposal${decided ? " decided" : ""}`} aria-busy={asking !== null}>
          {by && (
            <div className="who">
              <p className="why">
                <span className="why-label">
                  <span>{by.client.startsWith("start:") ? "An app" : <Words text={by.client} />} asks, in its own words</span>
                  <time>{whenOf(by.made)}</time>
                </span>
                <q>
                  <Words text={by.why} />
                </q>
              </p>
              <p className="said">
                {who.map(({ text }) => (
                  <Words key={text} text={text} />
                ))}
              </p>
            </div>
          )}
          <header>
            <p className="page-path">
              {isNew && <span className="new-page">New page</span>}
              {(inside.length > 0 || placeOf(where) !== "") && <Words text={`In ${inside.length > 0 ? inside.join("  ›  ") : placeOf(where)}`} />}
            </p>
            <h1 className="page-title">
              <Words text={title} />
              {mark && <span className="twin-mark"> {mark}</span>}
            </h1>
            {/* (With no name proposed, what is said of one stands here all the same.) */}
            {!view?.place && <Notes notes={above.filter((said) => said.at === "name")} />}
          </header>

          {problem && !view && (
            <div className="banner error" role="alert">
              <p>This can't be shown: {problem}</p>
              <p className="banner-note">Your notes are as they were. You can reject it all the same.</p>
            </div>
          )}
          {!view && !problem && <p className="working" role="status">Working out what this does…</p>}

          {view && isOver && <p className="banner info" role="status">{overText(view.state)}</p>}
          {view && !isOver && view.refusal && (
            <div className="banner warning cannot" role="status">
              <p>
                <Words text={refusalText(view.refusal, view)} />
              </p>
              {nextStep(view) && <p>{nextStep(view)}</p>}
              <Questions view={view} busy={asking !== null || deciding !== null} onAnswer={(answers) => void show({ ...view.answers, ...answers }, view.choice)} />
            </div>
          )}
          {view && Object.keys(view.answers).length > 0 && (
            <p className="banner info answered">
              <span>{answeredText(view.answers)}</span>
              <button type="button" className="note-action" disabled={asking !== null || deciding !== null} onClick={() => void show({}, view.choice)}>
                Ask me again
              </button>
            </p>
          )}
          <Notes notes={above.filter((said) => said.at === "top")} />

          {view?.place && (
            <section className={`piece place ${choice?.place ? "taken" : "refused"}`} aria-label="The new name or place" data-piece="place">
              <div className="piece-head">
                <p>
                  <b>{view.place.name !== undefined || pageName(view.place.from) !== pageName(view.place.to) ? "The page's name" : "The page's place"}</b>{" "}
                  <span>
                    <Words text={placeSays(view.place)} />
                  </span>
                </p>
                {!single && !decided && !isOver && <TakeOrRefuse what="The new name or place" isTaken={choice?.place ?? true} onTake={(place) => choose({ taken: latest.current?.taken ?? [], place })} />}
              </div>
              <Notes notes={above.filter((said) => said.at === "name")} />
            </section>
          )}
          {follow && follow.lines.length > 0 && (
            <section className="follows" aria-label="What Relievo changes on the page">
              <p>Because the page gets a new name or place, Relievo also changes this on it, so that its title and links stay right:</p>
              <ChangedLines difference={follow.lines} />
              <Notes notes={besideFollows} />
            </section>
          )}
          {view && view.plan && cutIn === 0 && proposal?.kind === "page" && <p className="said">{proposal.text === undefined ? "What the page says stays as it is." : "The page is as it was."}</p>}

          {page && page.isPage && (
            <ChangedPage stretches={page.stretches} taken={taken} onTake={marks ? take : null} notes={notes} numberOf={numberOf} lines={page.lines} />
          )}
          {view && page && !page.isPage && <LongPieces view={view} taken={taken} onTake={marks ? take : null} />}
          {view && cutIn === 0 && view.refusal && view.difference.some((line) => line.kind !== "same") && <FirstLines view={view} />}

          {view && view.others.length > 0 && <Others view={view} />}
        </article>
      </div>

      <div className="proposals-bar">
        {decided ? (
          <div className="outcome" ref={next}>
            <p role="status">
              <Words text={decided.text} />
            </p>
            {decided.problem && (
              <p className="said warns" role="alert">
                It wasn't taken back. {decided.problem}
              </p>
            )}
            {after}
          </div>
        ) : (
          <>
            <div className="beside" aria-live="polite">
              {stale && (
                <p className="said warns stale" role="alert">
                  <span>{stale.message}</span>
                  <button type="button" className="note-action" onClick={lookAgain}>
                    Show it as it is now
                  </button>
                </p>
              )}
              {problem && view && (
                <p className="said warns" role="alert">
                  {problem}
                </p>
              )}
              {readOnly && <p className="said">This notebook is open read-only (it has a newer format than this app), so nothing in it is changed. You can still reject this.</p>}
              {canAcceptWords(view, readOnly) && above.filter((said) => said.at === "accept").map(({ text }) => <p key={text} className="said"><Words text={text} /></p>)}
            </div>
            <div className="answers">
              {marks ? (
                <span className="chosen-count">
                  <button type="button" className="icon-button" aria-label="Previous change" title="Previous change (↑)" onClick={() => step(-1)}>
                    ↑
                  </button>
                  <button type="button" className="icon-button" aria-label="Next change" title="Next change (↓)" onClick={() => step(1)}>
                    ↓
                  </button>
                  <span role="status">{asking ? "Working it out…" : `${chosen} of ${all} taken`}</span>
                  <button type="button" className="link-button" disabled={chosen === all} onClick={() => choose({ taken: view.pieces.map((_, i) => i), place: true })}>
                    Take all
                  </button>
                  <button type="button" className="link-button" disabled={chosen === 0} onClick={() => choose({ taken: [], place: false })}>
                    Take none
                  </button>
                </span>
              ) : (
                <span className="chosen-count" role="status">
                  {asking && view ? "Working it out…" : ""}
                </span>
              )}
              {isOver ? (
                after
              ) : (
                <>
                  <button type="button" className="reject" disabled={!canReject} title={`Reject all of it (${shortcutName("reject")})`} onClick={once(() => void reject())}>
                    {deciding === "reject" ? "Rejecting…" : "Reject"}
                  </button>
                  <button type="button" className="primary accept" disabled={!canAccept} title={shortcutName("accept")} onClick={once(() => view && void accept(view))}>
                    {deciding === "accept" ? "Accepting…" : view ? acceptLabel({ ...view, choice: choice ?? view.choice }) : "Accept"}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}

const canAcceptWords = (view: ProposalView | null, readOnly: boolean) => view !== null && view.plan !== null && !readOnly;

/** Where each thing that is said stands: beside the line it is about, when that line is
 * drawn as one that changes, else above the page with its number. */
function placed(view: ProposalView | null, stretches: ReturnType<typeof pageOf>, follow: ReturnType<typeof followUps> | null) {
  const notes = new Map<string, Note[]>();
  const above: Said[] = [];
  const besideFollows: Said[] = [];
  const numbers = new Map<number, number>();
  if (!view) return { above, notes, besideFollows, numberOf: (_: number): number | null => null };
  const drawn = new Set(stretches.flatMap((stretch) => (stretch.piece === null ? [] : stretch.rows.map(rowKey))));
  const said = saidOf(view);
  // (The first is why it can't be accepted: it has a place of its own.)
  if (view.refusal !== null) said.shift();
  for (const one of said) {
    const { at, text, warns } = one;
    if (typeof at !== "number") {
      above.push(one);
      continue;
    }
    const place = follow?.placeOf(at);
    const key = place && place !== "follow" ? rowKey(place) : null;
    if (key !== null && drawn.has(key)) notes.set(key, [...(notes.get(key) ?? []), { text, ...(warns ? { warns } : {}) }]);
    else if (place === "follow") besideFollows.push(one);
    else above.push({ at: "top", text: `Line ${at}: ${text}`, ...(warns ? { warns } : {}) });
  }
  const last = linesOf(view.text ?? "").length || linesOf(view.proposal.text ?? "").length;
  if (follow) {
    for (let line = 1; line <= last; line++) {
      const place = follow.placeOf(line);
      if (place && place !== "follow" && place.now !== undefined) numbers.set(place.now, line);
    }
  }
  return { above, notes, besideFollows, numberOf: (now: number) => numbers.get(now) ?? null };
}

function Notes({ notes }: { notes: readonly Said[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="notes">
      {notes.map(({ text, warns }) => (
        <p key={text} className={`said${warns ? " warns" : ""}`} role="note">
          <Words text={text} />
        </p>
      ))}
    </div>
  );
}

/** The three refusals that are questions, each with its answers. */
function Questions({ view: { refusal }, busy, onAnswer }: { view: ProposalView; busy: boolean; onAnswer: (answers: ProposalAnswers) => void }) {
  const answers: [string, ProposalAnswers][] =
    refusal?.kind === "sameName"
      ? [
          ["Add the folder to those links", { sameName: "qualify" }],
          ["Leave those links as they are", { sameName: "keep" }],
        ]
      : refusal?.kind === "ask"
        ? [["Replace that property", { replaceTitle: true }]]
        : refusal?.kind === "unreadable"
          ? [["Go on without them", { despiteUnreadable: true }]]
          : [];
  if (answers.length === 0) return null;
  return (
    <div className="banner-actions">
      {answers.map(([label, answer]) => (
        <button key={label} type="button" disabled={busy} onClick={() => onAnswer(answer)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const answeredText = ({ sameName, replaceTitle, despiteUnreadable }: ProposalAnswers) =>
  `You said: ${[
    sameName === "qualify" && "add the folder to the links that would open it",
    sameName === "keep" && "leave the links that would open it as they are",
    replaceTitle && "replace the property title:",
    despiteUnreadable && "go on without the pages that can't be read",
  ]
    .filter(Boolean)
    .join("; ")}.`;

/** The other pages that change, each by its name, its lines a click away. */
function Others({ view }: { view: ProposalView }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  return (
    <section className="others" aria-label="Other pages that change">
      <h2>{view.others.length === 1 ? "One other page changes" : `${view.others.length} other pages change`}</h2>
      <ul>
        {view.others.map(({ page, to, deleted, difference }) => {
          const lines = difference.filter((line) => line.kind !== "same");
          const isOpen = open.has(page);
          return (
            <li key={page}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen((was) => (was.has(page) ? new Set([...was].filter((one) => one !== page)) : new Set([...was, page])))}>
                <b>
                  <Words text={pageName(page)} />
                </b>
                <span>
                  <Words text={[page === ORDER ? "" : page, deleted ? "a deleted page" : "", to ? `goes to ${to}` : ""].filter(Boolean).join(", ")} />
                </span>
                <span className="how-many">{`${isOpen ? "Hide" : "Show"} ${count(lines.filter((line) => line.kind === "added").length || lines.length, "line")}`}</span>
              </button>
              {isOpen && <ChangedLines difference={lines} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A page too long to be drawn: its pieces by the lines of the file. */
function LongPieces({ view, taken, onTake }: { view: ProposalView; taken: ReadonlySet<number>; onTake: ((piece: number, take: boolean) => void) | null }) {
  return (
    <div className="changed-page as-lines">
      <p className="said">This page is too long to be drawn, so what changes is shown as the lines of its file. All other lines stay as they are.</p>
      {view.pieces.map((piece, i) => {
        const isTaken = taken.has(i);
        const label = view.pieces.length === 1 ? "The change" : `Change ${i + 1} of ${view.pieces.length}`;
        return (
          <section key={i} className={`piece ${isTaken ? "taken" : "refused"}`} aria-label={label} data-piece={i}>
            <div className="piece-head">
              <p>
                <b>{label}</b>
              </p>
              {onTake && <TakeOrRefuse what={label} isTaken={isTaken} onTake={(take) => onTake(i, take)} />}
            </div>
            <ChangedLines difference={piece.lines} />
          </section>
        );
      })}
    </div>
  );
}

/** Of a change that is too much to look through: its first lines, and how many there are. */
function FirstLines({ view }: { view: ProposalView }) {
  const changed = view.difference.filter((line) => line.kind !== "same");
  const first = changed.slice(0, FIRST);
  return (
    <section className="first-lines" aria-label="The first lines of it">
      {(changed.length > first.length || TOO_MUCH.has(view.refusal?.kind ?? "")) && (
        <p className="said">{changed.length > first.length ? `The first ${first.length} of ${count(changed.length, "line")} that change:` : `The ${count(changed.length, "line")} that ${changed.length === 1 ? "changes" : "change"}:`}</p>
      )}
      <ChangedLines difference={first.map((line) => (line.text.length > LONGEST ? { ...line, text: `${line.text.slice(0, LONGEST)}… (${(line.text.length - LONGEST).toLocaleString("en-US")} more characters)` } : line))} />
    </section>
  );
}
