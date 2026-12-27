// The quiet signs that something waits: how many in the sidebar, a dot on a page's row,
// a small button in the page's head. None of them moves anything on the screen when it
// comes, makes a sound or opens anything by itself.

import { Pencil } from "../icons";
import type { PageNode } from "../../lib/pageTree";
import type { ProposalSummary } from "../../lib/proposals";
import { count as counted } from "./proposalTexts";
import "./proposals.css";

export function ProposalsSign({ count, onOpen }: { count: number; onOpen: () => void }) {
  return (
    <button type="button" className="proposals-sign" onClick={onOpen}>
      <Pencil />
      <span>{count === 1 ? "Proposed change" : "Proposed changes"}</span>
      <span className="proposals-count">{count}</span>
    </button>
  );
}

/** The same beside Back and Forward, while the sidebar isn't there. */
export function NavSign({ count, onOpen }: { count: number; onOpen: () => void }) {
  const said = `${counted(count, "proposed change")} ${count === 1 ? "waits" : "wait"}`;
  return (
    <button type="button" className="proposals-sign nav-sign" aria-label={said} title={said} onClick={onOpen}>
      <Pencil />
      <span className="proposals-count">{count}</span>
    </button>
  );
}

/** On the page it is about. */
export function PageSign({ waiting, outdated, onOpen }: { waiting: readonly ProposalSummary[]; outdated: number; onOpen: () => void }) {
  if (waiting.length === 0 && outdated === 0) return null;
  const said = waiting.length > 0 ? `${counted(waiting.length, "change")} proposed` : `${counted(outdated, "proposal")} out of date`;
  return (
    <button type="button" className={`proposals-sign page-sign${waiting.length > 0 ? "" : " old"}`} title={waiting.length > 0 ? "See what an agent proposes for this page" : "The page changed since: see what was proposed"} onClick={onOpen}>
      <Pencil />
      {said}
    </button>
  );
}

/** Whether something waits for the page of a row, or, while its rows are folded, for one
 * inside of it. */
export function waitingAt(node: PageNode, isOpen: boolean, pages?: ReadonlyMap<string, readonly unknown[]>): { here: boolean; said: string } | null {
  if (!pages || pages.size === 0) return null;
  const here = node.pagePath === null ? 0 : (pages.get(node.pagePath)?.length ?? 0);
  if (here > 0) return { here: true, said: `${counted(here, "proposed change")} ${here === 1 ? "waits" : "wait"}` };
  if (isOpen) return null;
  const inside = (nodes: readonly PageNode[]): number => nodes.reduce((sum, one) => sum + (one.pagePath === null ? 0 : (pages.get(one.pagePath)?.length ?? 0)) + inside(one.children), 0);
  const n = inside(node.children);
  return n === 0 ? null : { here: false, said: `${counted(n, "proposed change")} inside` };
}
