// Changes an AI agent proposes, for a window that shows them (docs/proposals.md;
// the store is src-tauri/src/proposals.rs).
//
// - `showProposal` reads the notebook as it is now and works out what accepting a
//   proposal, or the pieces the person chose of it, would do (proposalView.ts).
// - `acceptProposal` carries out that very view. Rust holds it to the proposal, to
//   every page's text and to the notebook as they were when it was shown.

import { isFsError, type FsError } from "./api";
import { loadSnapshot, type PageReader } from "./pageOps";
import { planProposal, TOO_SLOW, type Planning } from "./planning";
import { bareView, type AcceptedProposal, type Choice, type ListedProposals, type PageEnd, type ProposalAnswers, type ProposalView, type ShownProposal } from "./proposalView";
import type { PageMove, PageWrite } from "./api";

export type { AcceptedProposal, ChangedPage, ChangeRefusal, Choice, ListedProposals, Proposal, ProposalAnswers, ProposalNotes, ProposalState, ProposalSummary, ProposalView, ProposedChange, ShownProposal, ViewPiece } from "./proposalView";

/** What `proposal_accept` takes: a view, as it was shown. */
export interface AcceptRequest {
  id: string;
  seen: string;
  notebook: string;
  moves: PageMove[];
  writes: PageWrite[];
  /** How every page that names what moves ends (`ShownProposal.follows`). */
  ends: PageEnd[];
  /** The pieces of the change, those that are taken, and whether the new name and
   * place are; missing: all of it. Each piece is from and to in the lines before,
   * then in the proposed ones, counted from 0. */
  part?: AcceptPart;
}
export interface AcceptPart {
  pieces: [number, number, number, number][];
  taken: number[];
  place: boolean;
}

/** What showing and deciding need: the planner's reader and the four commands. */
export interface ProposalStore extends PageReader {
  proposalsList(): Promise<ListedProposals>;
  proposalShow(id: string): Promise<ShownProposal>;
  proposalAccept(accept: AcceptRequest): Promise<AcceptedProposal>;
  proposalReject(id: string): Promise<null>;
}

export const listProposals = (store: ProposalStore) => store.proposalsList();
export const rejectProposal = (store: ProposalStore, id: string) => store.proposalReject(id);

/** One proposal, and all that accepting it would do now; `choice`: the pieces taken
 * of it (all, when left out). Worked out away from the window when it is much, and
 * given up after a while: then the view says so, and can't be accepted. */
export async function showProposal(store: ProposalStore, id: string, answers: ProposalAnswers = {}, choice?: Choice, plan: Planning = planProposal): Promise<ProposalView> {
  // The proposal, and the mark of the notebook, before anything of it is read.
  const shown = await store.proposalShow(id);
  const [snapshot, { proposals }] = await Promise.all([loadSnapshot(store), store.proposalsList()]);
  const waiting = proposals.filter((p) => p.id !== id && p.state === "waiting");
  try {
    return (await plan("proposal", snapshot, shown, waiting, answers, choice)).value;
  } catch (e) {
    // (Who, why and which page can still be told, and the proposal still rejected.)
    const isSlow = e instanceof Error && e.message.includes(TOO_SLOW);
    if (!isSlow) console.error("a proposal couldn't be worked out", e);
    return { ...bareView(shown, answers), refusal: { kind: isSlow ? "tooSlow" : "failed" } };
  }
}

/** What `proposal_accept` is told of the person's choice; nothing when it is all. */
function partOf({ proposal, pieces, choice }: ProposalView): { part?: AcceptPart } {
  if (proposal.kind === "new" || (choice.place && choice.taken.length === pieces.length)) return {};
  return { part: { pieces: pieces.map(({ before, after }) => [...before, ...after]), taken: choice.taken, place: choice.place } };
}

/** Whether an accept was refused because of what changed under the view, and not
 * because nothing can be changed now: the person is shown the new state. */
const isStale = (e: unknown) => isFsError(e) && !["unfinished", "readOnly", "workspaceChanged", "noWorkspace", "halfDone", "busy", "inUse", "io"].includes(e.kind) && !(e.kind === "proposal" && e.why === "plan");

/** Makes the change the person was shown, exactly, and refuses the pieces they
 * didn't take. Rust refuses it when anything the view was made from has changed
 * since. When that changes nothing the person was shown (another page was typed in,
 * say), the view is made again and goes through; otherwise it rejects with Rust's
 * error and, as its `view`, the proposal as it stands now, for the person to look
 * at. */
export async function acceptProposal(store: ProposalStore, view: ProposalView): Promise<AcceptedProposal> {
  if (view.plan === null) throw new Error(`the proposal ${view.proposal.id} can't be accepted as it is`);
  let now = view;
  for (let tries = 1; ; tries++) {
    const { proposal, seen, notebook = "", plan } = now;
    try {
      return await store.proposalAccept({ id: proposal.id, seen, notebook, ...plan!, ...partOf(now) });
    } catch (e) {
      if (!isStale(e)) throw e;
      const again = await showProposal(store, proposal.id, view.answers, view.choice);
      if (tries === 3 || again.plan === null || !showsTheSame(view, again)) throw { ...(e as FsError), view: again };
      now = again;
    }
  }
}

/** Whether two views tell the person the same, and would do the same. (Not by what
 * only Rust reads: the notebook's mark, and how pages that stay as they are end, which
 * is another once a line was typed there.) */
const showsTheSame = (a: ProposalView, b: ProposalView) => {
  const told = ({ notebook: _, follows: __, plan, ...view }: ProposalView) => JSON.stringify([view, plan && { moves: plan.moves, writes: plan.writes }]);
  return told(a) === told(b);
};
