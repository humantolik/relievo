// Carries out what the person decided about an agent's proposals (docs/proposals.md),
// in its turn with the page operations (usePageOps.ts), since an accept is one:
//
// 1. The open page is saved first, whichever it is: an accept knows nothing of what is
//    typed and not saved. One that can't be saved stops it.
// 2. The open page is closed for it when it changes or moves, and opened again where it
//    is, also when nothing came of it.
// 3. What is accepted is the view that was on the screen, and nothing is planned again
//    here: when the notebook isn't as it was shown, the answer brings the proposal as it
//    stands now, for the person to look at (`view`).
//
// 4. Taking an accept back is the page's version from right before it (docs/history.md),
//    the very one, found by what it says: nothing is offered when there is none. In the
//    open page it is an edit, as in the window of earlier versions; what the page held is
//    kept as a version either way, and a page that isn't open is left as it is when it
//    can't be.
//
// Only the window calls this, from a button the person presses. There is no other way to
// accept: no command of ⌘K, no menu, no tool.

import { describeError, isFsError, pageHistory, readVersion, tauriPageStore, tauriProposalStore } from "../../lib/api";
import { indexOfPaths } from "../../lib/linkResolver";
import { mapPath } from "../../lib/linkRewrite";
import { acceptProposal, rejectProposal, type ProposalStore } from "../../lib/proposals";
import type { ProposalView } from "../../lib/proposalView";
import { textToday } from "../../lib/versionText";
import type { PageOpsDeps } from "../usePageOps";

export type Accepting =
  /** `page`: where the page is now. `version`: what it said before is kept as this one;
   * null when the accept didn't change what a page says, or there is none. */
  | { kind: "done"; page: string; version: string | null }
  /** Nothing was changed (but for `halfDone`, which says what was). `view`: the proposal
   * as it stands now, when what the person saw isn't so any more. */
  | { kind: "failed"; message: string; view?: ProposalView }
  /** Another folder was opened meanwhile. */
  | { kind: "dropped" };

export type TakingBack =
  /** `notKept`: why what the page held couldn't be kept as a version. */
  | { kind: "done"; notKept: string | null }
  | { kind: "failed"; message: string }
  | { kind: "dropped" };

export interface Rejecting {
  /** Turned down, by id; `gone`: there was nothing left to turn down. */
  rejected: string[];
  gone: string[];
  /** What stopped it, and how many it didn't get to. */
  problem: { message: string; left: number } | null;
}

export interface ProposalDecisions {
  acceptProposal(view: ProposalView): Promise<Accepting>;
  /** The page says again what it said in `version` (Accepting). */
  takeBack(page: string, version: string): Promise<TakingBack>;
  /** Turns down the proposals with these ids, and no others. */
  rejectProposals(ids: readonly string[]): Promise<Rejecting>;
}

interface Turn {
  deps: () => PageOpsDeps;
  /** Runs one operation after another. */
  serial<T>(job: () => Promise<T>): Promise<T>;
  /** Tells what stopped it; one that left a record also brings that up. */
  tell(e: unknown): string;
}

const NOT_SAVED = "The open page has edits that can't be saved yet, so nothing was changed.";
/** How many versions are looked at for the one an accept kept: it is the newest, but for
 * what is kept in the same moments. */
const NEWEST = 5;

/** The version of the page at `page` that says `text`, if there is one. */
async function versionOf(page: string, text: string): Promise<string | null> {
  const { versions } = await pageHistory(page).catch(() => ({ versions: [] }));
  for (const { id } of versions.slice(0, NEWEST)) {
    if ((await readVersion(page, id).catch(() => null))?.text === text) return id;
  }
  return null;
}

const same = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");

export function proposalDecisions({ deps, serial, tell }: Turn): ProposalDecisions {
  const storeNow = (): ProposalStore | null => {
    const { workspace, proposals } = deps();
    return proposals ?? (workspace ? tauriProposalStore(workspace) : null);
  };

  return {
    acceptProposal: (view) => {
      const store = storeNow();
      const { opening } = deps();
      const asked = opening.current;
      const moved = () => opening.current !== asked;
      if (!store) return Promise.resolve({ kind: "dropped" });
      return serial(async (): Promise<Accepting> => {
        const { manager, refreshTree, onMoved, onAway } = deps();
        if (moved()) return { kind: "dropped" };
        /** The open page, once closed for this. */
        let closed: string | null = null;
        let answer: Accepting | null = null;
        const isThere = (page: string) => store.readPage(page).then(() => true, () => false);
        try {
          let edits: number | undefined;
          do {
            // (Again, when something was typed while it was saved.)
            edits = manager.edits;
            if (!(await manager.flushAll())) return { kind: "failed", message: NOT_SAVED };
            if (moved()) return { kind: "dropped" };
            const open = manager.getSnapshot().path;
            if (closed === null && open !== null && isTouched(view, open)) {
              onAway?.(true);
              if (!(await manager.closeCurrent())) return { kind: "failed", message: NOT_SAVED };
              closed = open;
            }
          } while (manager.edits !== edits);
          if (moved()) return { kind: "dropped" };
          const accepting = acceptProposal(store, view);
          if (view.moves.length > 0) manager.moving?.(view.moves, accepting.then(() => true, () => false));
          const { page } = await accepting;
          // (Only a change of the text is taken back by it: a name or place isn't.)
          const { proposal, choice } = view;
          const version = proposal.kind === "page" && choice.taken.length > 0 ? await versionOf(page, proposal.before) : null;
          answer = { kind: "done", page, version };
          if (moved()) return { kind: "dropped" };
          if (view.moves.length > 0) {
            onMoved?.(view.moves);
            manager.renamed(view.moves);
          }
          return answer;
        } catch (e) {
          if (isFsError(e) && e.kind === "workspaceChanged") return { kind: "dropped" };
          const now = (e as { view?: ProposalView }).view;
          return { kind: "failed", message: said(tell(e)), ...(now ? { view: now } : {}) };
        } finally {
          if (!moved()) {
            await refreshTree();
            if (closed !== null && !moved()) {
              // (One that stopped half way may have moved it all the same.)
              const goes = mapPath(closed, view.moves);
              const at = answer?.kind === "done" || !(await isThere(closed)) ? goes : closed;
              if (!moved()) await manager.reopen(at);
            }
          }
          onAway?.(false);
        }
      });
    },

    takeBack: (page, version) => {
      const { opening } = deps();
      const asked = opening.current;
      const moved = () => opening.current !== asked;
      const failed = (message: string): TakingBack => ({ kind: "failed", message: said(message) });
      return serial(async (): Promise<TakingBack> => {
        const { manager, refreshTree } = deps();
        if (moved()) return { kind: "dropped" };
        try {
          if (!(await manager.flushAll())) return failed(NOT_SAVED);
          const { versions, moves } = await pageHistory(page);
          const kept = versions.find(({ id }) => id === version);
          if (!kept) return failed("The version from before this change isn't there any more.");
          const [{ text }, now] = [await readVersion(page, version), await tauriPageStore.readPage(page)];
          if (moved()) return { kind: "dropped" };
          const then = textToday(text, page, kept.at, moves, manager.index ?? indexOfPaths([], []), now.text);
          const { path } = manager.getSnapshot();
          if (path !== null && same(path, page)) {
            const difference = manager.session?.compareWith(then);
            const taken = difference && (await manager.session?.takeBack(difference, "all"));
            return taken ? { kind: "done", ...taken } : failed("The page changed at this very moment, or has a question to answer first.");
          }
          // (Another program may have written into it since. No ⌘Z brings that back here:
          // it is written over only once it is kept.)
          const notKept = await tauriPageStore.keepVersion(page, "older").catch(describeError);
          if (notKept !== null) return failed(`What the page says now couldn't be kept as a version: ${notKept}${/[.!?]$/.test(notKept) ? "" : "."}`);
          await tauriPageStore.writePage(page, then, now.hash, false, false);
          await refreshTree();
          return { kind: "done", notKept };
        } catch (e) {
          return moved() || (isFsError(e) && e.kind === "workspaceChanged") ? { kind: "dropped" } : failed(tell(e));
        }
      });
    },

    rejectProposals: (ids) => {
      const store = storeNow();
      const { opening } = deps();
      const asked = opening.current;
      const done: Rejecting = { rejected: [], gone: [], problem: null };
      if (!store) return Promise.resolve(done);
      return serial(async () => {
        for (const [i, id] of ids.entries()) {
          if (opening.current !== asked) break;
          try {
            await rejectProposal(store, id);
            done.rejected.push(id);
          } catch (e) {
            if (isFsError(e) && e.kind === "workspaceChanged") break;
            if (isFsError(e) && (e.kind === "notFound" || (e.kind === "proposal" && (e.why === "decided" || e.why === "replaced")))) {
              done.gone.push(id);
              continue;
            }
            // (Whatever stops one stops the next: each would wait for it again.)
            done.problem = { message: said(tell(e)), left: ids.length - i };
            break;
          }
        }
        return done;
      });
    },
  };
}

/** Whether accepting `view` writes or moves the page at `open`. */
function isTouched({ plan, proposal }: ProposalView, open: string): boolean {
  if (plan === null) return false;
  return same(proposal.page, open) || plan.writes.some(({ path }) => same(path, open)) || mapPath(open, plan.moves) !== open;
}

/** Every refusal but the one half way changed nothing, and says so. */
const said = (message: string) => (/nothing was changed|half way/i.test(message) ? message : `${message} Nothing was changed.`);
