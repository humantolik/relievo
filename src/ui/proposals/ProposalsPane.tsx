// What agents propose, over the page (docs/proposals.md): the list of all that waits, or
// one of them. The page underneath stays as it is, with its caret and its place, and gets
// no key meanwhile. Comes only when the person asks for it.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ProposalSummary } from "../../lib/proposals";
import { pressed } from "../../lib/shortcuts";
import { Back } from "../icons";
import type { ProposalDecisions } from "./decisions";
import { OneProposal, type Decided } from "./OneProposal";
import { groupsOf, ProposalList, type Grouping } from "./ProposalList";
import { count, pageName, rejectedText } from "./proposalTexts";
import type { Proposals } from "./useProposals";
import { Words } from "./Words";
import "./proposals.css";

interface ProposalsPaneProps {
  workspace: string;
  proposals: Proposals;
  /** Opened from a page's sign: only what is about that page, the first one shown. */
  page: string | null;
  save(): Promise<boolean>;
  decisions: ProposalDecisions;
  readOnly: boolean;
  /** The note about an operation that stopped half way, when there is one. */
  unfinished: ReactNode;
  /** With its mark, when another page beside it has the same name. */
  titleOf(page: string): string | null;
  markOf(page: string): string | undefined;
  within(page: string): readonly string[];
  /** Asks before many are turned down; resolves to whether to. */
  confirm(title: string, details: string[], label: string): Promise<boolean>;
  onOpenPage(page: string): void;
  onClose(): void;
}

/** What can still be decided or is worth a look. */
const isOpen = ({ state }: ProposalSummary) => state === "waiting" || state === "outdated" || state === "unfinished";

export function ProposalsPane({ workspace, proposals, page, save, decisions, readOnly, unfinished, titleOf, markOf, within, confirm, onOpenPage, onClose }: ProposalsPaneProps) {
  const { listed, problem, refresh } = proposals;
  const all = useMemo(() => listed?.proposals ?? [], [listed]);
  /** Only what is about this page; null: all of the notebook's. */
  const [scope, setScope] = useState(page);
  /** The ones on the screen: those there were when this was opened, in their places,
   * until the person asks for what came since. */
  const [ids, setIds] = useState<readonly string[]>(() => all.filter((one) => isOpen(one) && (page === null || one.page === page)).map((one) => one.id));
  const [known, setKnown] = useState<ReadonlyMap<string, ProposalSummary>>(() => new Map(all.map((one) => [one.id, one])));
  const [by, setBy] = useState<Grouping>("page");
  const [decided, setDecided] = useState<ReadonlyMap<string, Decided>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  /** The one that is shown; null: the list. */
  const [current, setCurrent] = useState<string | null>(() => (page === null ? null : (ids.find((id) => known.get(id)?.state === "waiting") ?? ids[0] ?? null)));
  const pane = useRef<HTMLElement>(null);

  // (One that is gone from the store by now keeps its row as it was last.)
  useEffect(() => setKnown((was) => new Map([...was, ...all.map((one): [string, ProposalSummary] => [one.id, one])])), [all]);
  const shown = ids.flatMap((id) => known.get(id) ?? []);
  const news = all.filter((one) => one.state === "waiting" && !ids.includes(one.id) && !decided.has(one.id));
  /** In the order the list has them. */
  const order = useMemo(() => {
    const [now, past] = [shown.filter((one) => one.state !== "outdated"), shown.filter((one) => one.state === "outdated")];
    return [...groupsOf(now, by).flatMap((group) => group.proposals), ...past].map((one) => one.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it was when one was opened: decided ones keep their places
  }, [ids, by, current === null]);

  const at = current === null ? -1 : order.indexOf(current);
  const undecided = (id: string) => !decided.has(id) && known.get(id)?.state === "waiting";
  const next = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at))].find(undecided) ?? null;

  const go = useCallback((id: string | null) => {
    setCurrent(id);
    setNote(null);
  }, []);
  // The keyboard is in what is shown: its first piece is an arrow away, and no answer
  // is ever chosen by itself.
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (current !== null) pane.current?.querySelector<HTMLElement>(".proposals-scroll")?.focus({ preventScroll: true });
    else {
      const row = last.current === null ? null : pane.current?.querySelector<HTMLElement>(`[data-proposal="${CSS.escape(last.current)}"]`);
      (row ?? pane.current?.querySelector<HTMLElement>(".proposals-scroll"))?.focus();
    }
    last.current = current;
  }, [current]);

  const toList = () => {
    setScope(null);
    setIds((was) => [...was, ...all.filter((one) => isOpen(one) && !was.includes(one.id)).map((one) => one.id)]);
    go(null);
  };
  const leaves = current === null || scope !== null;
  const back = useCallback(() => (leaves ? onClose() : go(null)), [leaves, go, onClose]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('[aria-modal="true"]')) return;
      const isBack = pressed(e, "back");
      const inPane = document.activeElement === document.body || pane.current?.contains(document.activeElement);
      if (!isBack && !(e.key === "Escape" && inPane)) return;
      e.preventDefault();
      e.stopPropagation();
      back();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [back]);

  const onDecided = useCallback(
    (id: string, what: Decided) => {
      setDecided((was) => new Map([...was, [id, what]]));
      void refresh();
    },
    [refresh],
  );
  const rejectAll = async (which: readonly string[], whose: string) => {
    const reasons = which.slice(0, 6).map((id) => `${pageName(known.get(id)!.page)}: “${known.get(id)!.why}”`);
    const details = [...reasons, ...(which.length > reasons.length ? [`and ${which.length - reasons.length} more`] : [])];
    if (!(await confirm(`Reject the ${which.length} proposals ${whose}?`, details, `Reject all ${which.length}`))) return;
    const { rejected, gone, problem } = await decisions.rejectProposals(which);
    setDecided((was) => new Map([...was, ...rejected.map((id): [string, Decided] => [id, { verdict: "rejected", text: "Rejected. Nothing in your notes changed, and the agent can see that you said no.", page: null }])]));
    setNote([rejectedText(rejected.length, gone.length), problem && `${count(problem.left, "proposal")} ${problem.left === 1 ? "is" : "are"} left. ${problem.message}`].filter(Boolean).join(" "));
    void refresh();
  };
  const showNews = () => {
    setIds((was) => [...was, ...news.map((one) => one.id)]);
  };

  const name = (path: string) => titleOf(path) ?? pageName(path);
  const nextOne = next === null ? null : known.get(next)!;
  const outcome = current === null ? undefined : decided.get(current);
  const [takingBack, setTakingBack] = useState(false);
  const takeBack = async (id: string, back: () => Promise<Decided>) => {
    if (takingBack) return;
    setTakingBack(true);
    const now = await back();
    setTakingBack(false);
    onDecided(id, now);
  };
  const after = (
    <div className="after">
      {nextOne ? (
        <button type="button" className="next" onClick={() => go(next)}>
          Next: <Words text={name(nextOne.page)} />
        </button>
      ) : (
        <button type="button" className="next" onClick={onClose}>
          Done
        </button>
      )}
      {outcome?.page && (
        <button type="button" onClick={() => onOpenPage(outcome.page!)}>
          Open the page
        </button>
      )}
      {outcome?.takeBack && !readOnly && (
        <button type="button" disabled={takingBack} onClick={() => void takeBack(current!, outcome.takeBack!)}>
          {takingBack ? "Taking it back…" : "Take back"}
        </button>
      )}
    </div>
  );

  return (
    <main className="proposals-pane" ref={pane} aria-label="Proposed changes">
      <div className="proposals-top">
        <button type="button" className="icon-button" aria-label={leaves ? "Back to the page" : "All proposals"} title={leaves ? "Back to the page (Esc)" : "All proposals (Esc)"} onClick={back}>
          <Back />
        </button>
        {scope !== null && proposals.count > shown.filter((one) => one.state === "waiting").length && (
          <button type="button" className="link-button" onClick={toList}>
            All {proposals.count} that wait
          </button>
        )}
        {current !== null && order.length > 1 && (
          <span className="position">
            {at + 1} of {order.length}
          </span>
        )}
        {current !== null && order.length > 1 && (
          <span className="around">
            <button type="button" className="link-button" disabled={at <= 0} onClick={() => go(order[at - 1])}>
              Previous
            </button>
            <button type="button" className="link-button" disabled={at < 0 || at >= order.length - 1} onClick={() => go(order[at + 1])}>
              Skip
            </button>
          </span>
        )}
        <span className="room" />
        <button type="button" className="link-button close" onClick={onClose}>
          Close
        </button>
      </div>
      {unfinished}
      {current === null ? (
        <div className="proposals-scroll" tabIndex={-1} role="region" aria-label="Proposed changes">
          <article className="proposal">
            <ProposalList
              proposals={shown}
              by={by}
              onBy={setBy}
              decided={decided}
              more={news.length}
              onMore={showNews}
              unreadable={listed?.unreadable.length ?? 0}
              problem={problem}
              note={note}
              titleOf={name}
              onOpen={go}
              onRejectAll={(which, whose) => void rejectAll(which, whose)}
            />
          </article>
        </div>
      ) : (
        <OneProposal
          key={current}
          id={current}
          workspace={workspace}
          summary={known.get(current)}
          save={save}
          decisions={decisions}
          readOnly={readOnly}
          decided={outcome}
          onDecided={onDecided}
          after={after}
          within={within}
          markOf={markOf}
        />
      )}
    </main>
  );
}
