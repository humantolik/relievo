// All that waits, across the notebook: by page or by agent, each with what it is and
// why. A list that is looked at keeps its rows where they are: what is new waits behind a
// line that says so, and what was decided stays in its place, marked. A page's or an
// agent's proposals can be turned down in one go. There is no such button for a yes: one
// that nobody has looked at is never accepted.

import { useState } from "react";
import type { ProposalSummary } from "../../lib/proposals";
import type { Decided } from "./OneProposal";
import { count, isNamed, overText, pageName, placeOf, whatOf, whenOf, whoOf } from "./proposalTexts";
import { Words } from "./Words";

export type Grouping = "page" | "agent";

export interface ProposalGroup {
  key: string;
  proposals: readonly ProposalSummary[];
}

/** By what they are about or by who made them, in the order the first of each came.
 * `isOpen`: those that wait; the others are at the end, together. */
export function groupsOf(proposals: readonly ProposalSummary[], by: Grouping): ProposalGroup[] {
  const groups = new Map<string, ProposalSummary[]>();
  for (const one of proposals) {
    const key = by === "page" ? one.page.normalize("NFC") : one.client;
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  return [...groups].map(([key, proposals]) => ({ key, proposals }));
}

interface ProposalListProps {
  /** Frozen: as they were when the list was opened, with their states of now. */
  proposals: readonly ProposalSummary[];
  /** The rows in the order they are drawn, for going from one to the next. */
  by: Grouping;
  onBy(by: Grouping): void;
  /** Ids of those decided here. */
  decided: ReadonlyMap<string, Decided>;
  /** How many came since. */
  more: number;
  onMore(): void;
  /** Files that aren't proposals this app can read. */
  unreadable: number;
  problem: string | null;
  /** What came of the last answer to many. */
  note: string | null;
  titleOf(page: string): string;
  onOpen(id: string): void;
  onRejectAll(ids: readonly string[], whose: string): void;
}

export function ProposalList({ proposals, by, onBy, decided, more, onMore, unreadable, problem, note, titleOf, onOpen, onRejectAll }: ProposalListProps) {
  const waits = (one: ProposalSummary) => one.state === "waiting" && !decided.has(one.id);
  const old = proposals.filter((one) => one.state === "outdated" && !decided.has(one.id));
  const [frozenOld] = useState(() => new Set(old.map((one) => one.id)));
  // (One that goes out of date while the list is looked at stays where it is.)
  const now = proposals.filter((one) => !frozenOld.has(one.id));
  const past = proposals.filter((one) => frozenOld.has(one.id));
  const waiting = proposals.filter(waits).length;
  return (
    <div className="proposal-list">
      <header>
        <h1 className="page-title">Proposed changes</h1>
        <p className="said" role="status">
          {waiting === 0 ? "Nothing waits for you." : `${count(waiting, "change")} ${waiting === 1 ? "waits" : "wait"} for you. Your notes are as you left them until you accept one.`}
        </p>
        {now.length > 1 && (
          <p className="as">
            <button type="button" aria-pressed={by === "page"} onClick={() => onBy("page")}>
              By page
            </button>
            <button type="button" aria-pressed={by === "agent"} onClick={() => onBy("agent")}>
              By agent
            </button>
          </p>
        )}
        {/* (Its room is always there, so that no row moves when something comes.) */}
        <p className="more-came" role="status">
          {more > 0 && (
            <button type="button" className="note-action" onClick={onMore}>
              {count(more, "more change")} came in: show {more === 1 ? "it" : "them"}
            </button>
          )}
        </p>
      </header>
      {problem && (
        <p className="banner error" role="alert">
          {problem}
        </p>
      )}
      {note && (
        <p className="banner info" role="status">
          {note}
        </p>
      )}
      {groupsOf(now, by).map((group) => (
        <Group key={group.key} group={group} by={by} waits={waits} decided={decided} titleOf={titleOf} onOpen={onOpen} onRejectAll={onRejectAll} />
      ))}
      {past.length > 0 && (
        <section className="group past" aria-label="Out of date">
          <div className="group-head">
            <h2>Out of date</h2>
            <p>The page changed after these were proposed, so they can't be accepted.</p>
            {old.length > 1 && (
              <button type="button" className="reject-all" onClick={() => onRejectAll(old.map((one) => one.id), "that are out of date")}>
                Reject all {old.length}
              </button>
            )}
          </div>
          <ul>
            {past.map((one) => (
              <ProposalRow key={one.id} one={one} by="agent" decided={decided.get(one.id)} titleOf={titleOf} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      )}
      {unreadable > 0 && <p className="said">{count(unreadable, "file")} among the proposals {unreadable === 1 ? "isn't one" : "aren't ones"} this app can read.</p>}
    </div>
  );
}

interface GroupProps extends Pick<ProposalListProps, "by" | "decided" | "titleOf" | "onOpen" | "onRejectAll"> {
  group: ProposalGroup;
  waits(one: ProposalSummary): boolean;
}

function Group({ group: { proposals }, by, waits, decided, titleOf, onOpen, onRejectAll }: GroupProps) {
  const [first] = proposals;
  const open = proposals.filter(waits);
  const name = by === "page" ? titleOf(first.page) : whoOf(first);
  const texts = open.filter((one) => one.kind === "page").length;
  return (
    <section className="group" aria-label={name}>
      <div className="group-head">
        <h2>
          <Words text={name} />
        </h2>
        <p>
          {by === "page" ? (
            <>
              {placeOf(first.page) !== "" && <Words text={`In ${placeOf(first.page)}`} />}
              {texts > 1 && `${placeOf(first.page) === "" ? "" : ". "}Accepting one of these puts the others out of date.`}
            </>
          ) : isNamed(first.client) ? (
            "The connection you gave this name"
          ) : (
            `What the app calls itself. It connected without a name, first ${whenOf(first.made)}`
          )}
        </p>
        {open.length > 1 && (
          <button type="button" className="reject-all" onClick={() => onRejectAll(open.map((one) => one.id), by === "page" ? `about “${name}”` : `from ${name}`)}>
            Reject all {open.length}
          </button>
        )}
      </div>
      <ul>
        {proposals.map((one) => (
          <ProposalRow key={one.id} one={one} by={by} decided={decided.get(one.id)} titleOf={titleOf} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

function ProposalRow({ one, by, decided, titleOf, onOpen }: { one: ProposalSummary; by: Grouping; decided?: Decided; titleOf(page: string): string; onOpen(id: string): void }) {
  const over = decided ? (decided.verdict === "accepted" ? "Accepted" : "Rejected") : one.state === "outdated" ? "Out of date" : overText(one.state) !== null ? { accepted: "Accepted", partly: "Accepted", rejected: "Rejected", replaced: "Replaced by a newer one", unfinished: "Stopped half way" }[one.state as "accepted"] : null;
  return (
    <li>
      <button type="button" className={`proposal-row${over ? " over" : ""}`} data-proposal={one.id} onClick={() => onOpen(one.id)}>
        <span className="what">
          {by === "agent" && (
            <b>
              <Words text={titleOf(one.page)} />
            </b>
          )}
          <span>
            <Words text={whatOf(one)} />
          </span>
        </span>
        <span className="reason">
          <Words text={`“${one.why}”`} />
        </span>
        <span className="by">
          {by === "page" && <Words text={`${whoOf(one)} · `} />}
          {whenOf(one.made)}
        </span>
        {over && <span className="verdict">{over}</span>}
      </button>
    </li>
  );
}

export { pageName };
