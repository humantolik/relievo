import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { describeError, tauriProposalStore } from "../../lib/api";
import { listProposals, type ListedProposals, type ProposalSummary } from "../../lib/proposals";

export interface Proposals {
  /** What agents have proposed about the open notebook; null until it was listed. */
  listed: ListedProposals | null;
  /** Why they couldn't be listed. */
  problem: string | null;
  /** Those that wait for the person, by the page they are about. */
  waiting: ReadonlyMap<string, readonly ProposalSummary[]>;
  count: number;
  /** Looks again. Whoever learns that something was proposed calls this (a watcher of
   * the proposals' folder, once there is one). */
  refresh(): Promise<void>;
}

const NONE: ReadonlyMap<string, readonly ProposalSummary[]> = new Map();
const EMPTY: ListedProposals = { proposals: [], unreadable: [] };

/** The proposals of the open notebook, listed again whenever one of `nudges` changes:
 * the notebook was listed (as when the window gets the focus), a page was opened or
 * saved. Nothing asks by a clock. */
export function useProposals(workspace: string | null | undefined, opening: MutableRefObject<number>, nudges: readonly unknown[]): Proposals {
  const [{ listed, problem, waiting, count }, setState] = useState<Omit<Proposals, "refresh">>({ listed: null, problem: null, waiting: NONE, count: 0 });
  const [asked, newest] = [useRef(0), useRef(0)];
  const last = useRef("");

  const refresh = useCallback(async () => {
    if (!workspace) return;
    const folder = opening.current;
    const nth = ++asked.current;
    const [now, why] = await listProposals(tauriProposalStore(workspace)).then(
      (found): [ListedProposals, string | null] => [found, null],
      (e: unknown): [ListedProposals, string | null] => [EMPTY, describeError(e)],
    );
    if (opening.current !== folder || nth < newest.current) return;
    newest.current = nth;
    // (What was known stays, with why there is nothing newer.)
    if (why !== null) {
      last.current = "";
      return setState((before) => ({ ...before, problem: why }));
    }
    // (Most looks find what the last one did: nothing is drawn again.)
    const text = JSON.stringify([folder, now]);
    if (text === last.current) return;
    last.current = text;
    const wait = now.proposals.filter(({ state }) => state === "waiting");
    const by = new Map<string, ProposalSummary[]>();
    for (const one of wait) by.set(one.page, [...(by.get(one.page) ?? []), one]);
    setState({ listed: now, problem: null, waiting: by, count: wait.length });
  }, [workspace, opening, asked, newest]);

  useEffect(() => {
    if (!workspace) {
      last.current = "";
      setState({ listed: null, problem: null, waiting: NONE, count: 0 });
    }
  }, [workspace]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the nudges are what asks
  useEffect(() => void refresh(), [refresh, ...nudges]);

  return { listed, problem, waiting, count, refresh };
}
