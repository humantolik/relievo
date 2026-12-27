// The tools at work in a thread of their own (worker.ts), so that nothing an agent
// sends, and no page it asks about, can hold the connector up: this side goes on
// answering and noticing that the agent's app has left, and can end the work, whatever
// it is at. A call has a longest time and a most memory; past either it is ended, the
// agent is told what to do instead, and the next call starts a thread anew.

import { Worker } from "node:worker_threads";
import type { ToolResult } from "./protocol.ts";

/** What the thread is started with. */
export interface WorkerSetup {
  relievo: "tools";
  engine: { binary: string; workspace: string; appData: string; client: string };
  notebook: string;
}

export type ToWorker = { id: number; name: string; args: Record<string, unknown>; client: string } | { stop: true };
export type FromWorker = { id: number; result: ToolResult } | { engine: number } | { ended: number };

export interface RunnerLimits {
  /** How long one call may take, in ms. Clients give up on their own after a minute
   * or more: they get this answer before. */
  callMs: number;
  /** How much memory the thread may take, in MB. */
  memoryMb: number;
}
export const LIMITS: RunnerLimits = { callMs: 45_000, memoryMb: 1536 };

const refused = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const TOO_LONG = (ms: number) =>
  refused(`That took longer than ${Math.round(ms / 1000)} s and was stopped. Ask for less: fewer words, one page or the pages under one (under), a section of a page. If you were proposing, my_proposals says whether it was taken in. If small calls stop too, tell the person.`);
const TOO_MUCH = refused("That needed more memory than there is for it and was stopped. Ask for less: the pages under one page (under), or one page. If small calls stop too, tell the person.");
const ENDED = refused("Relievo's connector stopped at that. Try once more; if it stops again, tell the person.");

/** How long a thread gets to end by itself, in ms: one that waits does at once, one
 * that is busy doesn't hear. */
const STOP_MS = 300;

interface Running {
  worker: Worker;
  /** The engine processes it has running: they don't end with a thread that is
   * stopped. (Not those that ended: their numbers may be other programs' now.) */
  engines: Set<number>;
  ended: Promise<void>;
  settle: ((result: ToolResult) => void) | null;
}

export class Runner {
  #file: URL;
  #setup: WorkerSetup;
  #limits: RunnerLimits;
  #running: Running | null = null;
  #next = 1;
  /** When the thread that was stopped last, and its engine, are gone. */
  stopped: Promise<void> = Promise.resolve();

  constructor(file: URL, setup: WorkerSetup, limits: RunnerLimits = LIMITS) {
    this.#file = file;
    this.#setup = setup;
    this.#limits = limits;
  }

  /** Runs one tool (one at a time: protocol.ts). `signal`: whoever asked has gone, or
   * doesn't want it any more. */
  call(name: string, args: Record<string, unknown>, client: string, signal: AbortSignal): Promise<ToolResult> {
    if (signal.aborted) return Promise.resolve(ENDED);
    const running = (this.#running ??= this.#start());
    const id = this.#next++;
    return new Promise((resolve) => {
      const stop = (result: ToolResult) => {
        void this.stop();
        settle(result);
      };
      const timer = setTimeout(() => stop(TOO_LONG(this.#limits.callMs)), this.#limits.callMs);
      const leave = () => stop(ENDED);
      const settle = (result: ToolResult) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", leave);
        running.settle = null;
        resolve(result);
      };
      signal.addEventListener("abort", leave);
      running.settle = settle;
      running.worker.postMessage({ id, name, args, client } satisfies ToWorker);
    });
  }

  /** Ends the thread and its engine, whatever they are at; the next call starts
   * another. Resolves when both are gone. */
  stop(): Promise<void> {
    const running = this.#running;
    this.#running = null;
    if (running) this.stopped = this.#end(running);
    return this.stopped;
  }

  async #end(running: Running): Promise<void> {
    running.worker.postMessage({ stop: true } satisfies ToWorker);
    const timer = setTimeout(() => void running.worker.terminate(), STOP_MS);
    await running.ended;
    clearTimeout(timer);
    for (const pid of running.engines) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ended already.
      }
    }
  }

  #start(): Running {
    const worker = new Worker(this.#file, { workerData: this.#setup, resourceLimits: { maxOldGenerationSizeMb: this.#limits.memoryMb }, stdout: false, stderr: false });
    const running: Running = { worker, engines: new Set(), settle: null, ended: new Promise((resolve) => worker.once("exit", () => resolve())) };
    const ended = (result: ToolResult) => {
      if (this.#running === running) void this.stop();
      running.settle?.(result);
    };
    worker.on("message", (said: FromWorker) => {
      if ("engine" in said) running.engines.add(said.engine);
      else if ("ended" in said) running.engines.delete(said.ended);
      else running.settle?.(said.result);
    });
    worker.on("error", (e: NodeJS.ErrnoException) => {
      process.stderr.write(`relievo connector: the tools stopped: ${e.message}\n`);
      ended(e.code === "ERR_WORKER_OUT_OF_MEMORY" ? TOO_MUCH : ENDED);
    });
    worker.on("exit", () => ended(ENDED));
    return running;
  }
}
