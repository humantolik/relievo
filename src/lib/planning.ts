// Plans a page operation away from the window (planWorker.ts): reading every
// link in a page of megabytes takes seconds, and on the window's own thread it
// took no click or key meanwhile (review of 2026-12-22).
//
// Only for a notebook where it would be felt (`isBig`); in any other, planning
// takes a moment, and in the window nothing can change meanwhile.
//
// A worker that can't start (an old webview, or none at all, as in the unit
// tests) leaves the planning to the window, as it was. One that stops in the
// middle fails the operation, which has changed nothing yet; the next one gets a
// new worker. It goes when it has had nothing to do for a while, with the memory
// the pages took.
//
// While a plan is worked out away, the person goes on typing, so a caller has to
// check that the pages are still as they were planned on (`away`; usePageOps.ts).

import type { BacklinkSearch } from "./backlinks";
import type { Snapshot } from "./pageOps";
import { fileNameOf } from "./pageTitle";
import { runPlanner, type PlanAnswer, type Planners, type PlanRequest } from "./planners";
import { takesMoreThan } from "./showable";

/** Works `name`'s planner out; `away`: not in the window, which went on meanwhile. */
export type Planning = <K extends keyof Planners>(name: K, ...args: Parameters<Planners[K]>) => Promise<{ value: ReturnType<Planners[K]>; away: boolean }>;

type From = Snapshot | BacklinkSearch;
const pagesOf = (from: From): { path: string; text: string }[] =>
  "target" in from ? [...from.pages] : [...[...from.pages].map(([path, { text }]) => ({ path, text })), ...[...from.trash.pages].map(([path, { file }]) => ({ path, text: file.text }))];

/** How much a planner has to read: the longest page, and all of them (`.trash/`
 * too), in characters. The cleanup reads every page for its links and names, the
 * others only for the names of what moves, a quarter of the work. A reorder and an
 * icon read none. */
function toRead(name: keyof Planners, from: From): { page: number; all: number } {
  if (name === "reorder" || name === "icon") return { page: 0, all: 0 };
  const lengths = pagesOf(from).map(({ text }) => text.length);
  const { page, all } = lengths.reduce(({ page, all }, length) => ({ page: Math.max(page, length), all: all + length }), { page: 0, all: 0 });
  return { page, all: name === "unused" || name === "cleanUp" ? 4 * all : all };
}

/** Text whose links take the reader more than about a quarter of a second to find,
 * though it isn't long: a run of 2,000 `[` (measured 2026-12-23; 10,000 take 7 s,
 * and the time goes with the square). */
const ODD = 4_000_000;
const oddPages = (from: From) => pagesOf(from).filter(({ text }) => text.length > 2_000 && takesMoreThan(ODD, text));

/** How long a plan may take. Nobody writes text that takes longer, but a page can hold
 * some, and the operations after it would wait for ever: 20 s, and as much again for
 * every 4 million characters that are read (5 MB of links took 6 s, and 20 MB of notes
 * 23 s, on a busy Mac). */
const PLAN_MS = 20_000;
/** A proposal's text is an agent's: never longer. */
const limitOf = (name: keyof Planners, from: From) => PLAN_MS + (name === "proposal" ? 0 : toRead(name, from).all / 200);

/** Whether planning is felt: about half a second (measured in WebKit, 2026-12-22:
 * a rename 0.5 s with 300,000 characters of links in a page or 4.7 million of
 * notes in all, the cleanup 0.4 s with 0.9 million). */
export function isBig(name: keyof Planners, snapshot: From): boolean {
  const { page, all } = toRead(name, snapshot);
  return page > 300_000 || all > 4_000_000 || (all > 0 && oddPages(snapshot).length > 0);
}

/** Whether it takes more than about a second: then never in the window. */
export function isHuge(name: keyof Planners, snapshot: Snapshot): boolean {
  const { page, all } = toRead(name, snapshot);
  return page > 500_000 || all > 8_000_000 || (all > 0 && oddPages(snapshot).length > 0);
}

/** Plans in the window itself. */
export const planHere: Planning = async (name, ...args) => ({ value: runPlanner(name, args) as never, away: false });

/** Why a plan wasn't worked out, in the error it is refused with. */
export const TOO_SLOW = "it took too long";
/** The same, with the pages whose text is to blame. */
function tooSlow(from: From): string {
  const names = oddPages(from).map(({ path }) => `“${fileNameOf(path)}”`);
  if (names.length === 0) return TOO_SLOW;
  return `${TOO_SLOW}: the text of ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""} is made so that its links can't be read`;
}

/** How long a worker may take to start, and stays without work. */
const START_MS = 5_000;
const IDLE_MS = 30_000;

interface Running {
  worker: Worker;
  waiting: Map<number, { resolve(value: unknown): void; reject(error: Error): void }>;
  idle?: ReturnType<typeof setTimeout>;
  gone?: boolean;
}

const makeWorker = () => new Worker(new URL("./planWorker.ts", import.meta.url), { type: "module" });

/** A planning of its own, with a worker of its own. (`make`: the tests' one.) */
export function planningIn(make: (() => Worker) | null): Planning {
  /** The worker, once it said it is there; null when none can start. */
  let running: Promise<Running | null> | null = make ? null : Promise.resolve(null);
  let asked = 0;

  const start = () =>
    new Promise<Running | null>((resolve) => {
      let worker: Worker;
      try {
        worker = make!();
      } catch {
        return resolve(null);
      }
      const self: Running = { worker, waiting: new Map() };
      const cannotStart = () => {
        worker.terminate();
        resolve(null);
      };
      const timer = setTimeout(cannotStart, START_MS);
      worker.onerror = (e) => {
        e.preventDefault();
        clearTimeout(timer);
        cannotStart();
      };
      worker.onmessage = ({ data }: MessageEvent<PlanAnswer>) => {
        if (data === "ready") {
          clearTimeout(timer);
          worker.onerror = (e) => {
            e.preventDefault();
            end(self, e.message);
          };
          return resolve(self);
        }
        const asker = self.waiting.get(data.id);
        self.waiting.delete(data.id);
        if ("error" in data) asker?.reject(new Error(`This couldn't be worked out: ${data.error} Nothing was changed.`));
        else asker?.resolve(data.value);
      };
    });

  /** Lets the worker go, and the next plan makes another; whoever waits for it
   * is told, and `why`. */
  const end = (self: Running, why?: string) => {
    if (self.gone) return;
    self.gone = true;
    self.worker.terminate();
    running = null;
    clearTimeout(self.idle);
    for (const { reject } of self.waiting.values()) reject(new Error(`This couldn't be worked out${why ? ` (${why})` : ""}. Nothing was changed.`));
  };

  return async (name, ...args) => {
    // (A proposal's text isn't in the snapshot, and is nobody's the person knows.)
    const self = name === "proposal" || isBig(name, args[0]) ? await (running ??= start()) : null;
    if (!self) return planHere(name, ...args);
    clearTimeout(self.idle);
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const id = ++asked;
        const timer = setTimeout(() => end(self, name === "proposal" ? TOO_SLOW : tooSlow(args[0])), limitOf(name, args[0]));
        const settled = <T>(done: (value: T) => void) => (value: T) => (clearTimeout(timer), done(value));
        self.waiting.set(id, { resolve: settled(resolve), reject: settled(reject) });
        self.worker.postMessage({ id, name, args } satisfies PlanRequest);
      });
      return { value: value as never, away: true };
    } finally {
      if (!self.gone && self.waiting.size === 0) self.idle = setTimeout(() => end(self), IDLE_MS);
    }
  };
}

/** One at a time: whoever asks waits until the one before is done, and only then does
 * its time start. */
export function oneAtATime(plan: Planning): Planning {
  let last: Promise<unknown> = Promise.resolve();
  return (name, ...args) => {
    const next = last.then(() => plan(name, ...args));
    last = next.catch(() => undefined);
    return next;
  };
}

const make = typeof Worker === "undefined" ? null : makeWorker;
/** The app's. */
export const planAway: Planning = planningIn(make);
/** For what is only looked up: a worker of its own, so that no rename waits for it. */
export const lookUpAway: Planning = planningIn(make);
/** For what agents propose, a worker of its own: one that takes too long is ended with
 * all that wait for it, and that is never a rename of the person's. */
export const planProposal: Planning = oneAtATime(planningIn(make));
