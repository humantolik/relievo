// The app's file code for the connector: the app's own binary started as
// `relievo --mcp-engine` (src-tauri/src/engine.rs), one JSON request per line
// each way. Everything read in the notebook goes through it, with the same
// checks as the window's. It has no command that changes the notebook.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import type { FsError, PageFile, PageRead } from "../../src/lib/api.ts";
import type { PageReader } from "../../src/lib/pageOps.ts";
import type { TreeEntry } from "../../src/lib/pageTree.ts";
import type { Proposal, ProposalSummary } from "../../src/lib/proposalView.ts";
import { oneLine, readLines, TOO_LONG } from "./lines.ts";

export interface EngineOptions {
  /** The app's binary (`relievo`). */
  binary: string;
  workspace: string;
  /** The app's data folder: where its crash journal for this workspace lives. */
  appData: string;
  /** Which client this connector is for (proposals.rs `Client::id`): what is its
   * own goes by this, never by a name it gives itself. */
  client: string;
  /** How long one request may take before the engine is taken for stuck and
   * stopped (default one minute: a page may have to come from iCloud Drive). */
  timeoutMs?: number;
  /** Told of each engine process as it starts, so that whoever stops this thread can
   * stop it too. */
  onStart?: (pid: number) => void;
  /** Told once it has ended: the number may be another program's from then on. */
  onEnd?: (pid: number) => void;
}

/** The longest answer kept: a listing of a very large notebook, or a page of
 * many megabytes. */
const LONGEST_ANSWER = 256 * 1024 * 1024;

/** The flag the engine answers to (src-tauri/src/engine.rs `FLAG`). */
export const ENGINE_FLAG = "--mcp-engine";

/** Whether `binary` is an app build that has the engine: its bytes hold the
 * flag. A build from before it would open the app's window instead (with
 * the person's own settings), so it is never started. */
export function hasEngine(binary: string): boolean {
  try {
    return readFileSync(binary).includes(ENGINE_FLAG);
  } catch {
    return false;
  }
}

/** An error the engine answered: the app's `FsError` (`kind`: invalidPath,
 * notUtf8, notDownloaded, io…), `badRequest`, `notText` (a string that isn't
 * valid Unicode), or `engineStopped` when the process ended (twice) or stopped
 * answering. (`engineEnded`, inside Engine: it ended by itself.) */
export interface EngineError {
  kind: string;
  message?: string;
  path?: string;
  /** `tooLarge`: how long the page is, in bytes. */
  size?: number;
  /** `readOnly`: the notebook's format, newer than the app's. */
  format?: string;
  /** `proposal`: why it isn't taken in (proposals.rs `Why`). */
  why?: string;
}

export const isEngineError = (e: unknown): e is EngineError =>
  typeof e === "object" && e !== null && typeof (e as { kind?: unknown }).kind === "string";

export interface WorkspaceFormat {
  marker: string;
  format: string | null;
  readOnly: boolean;
}

/** A page's last modification time, in milliseconds since 1970. */
export interface PageTime {
  path: string;
  modified: number;
}

/** What an agent asks to propose, as the engine takes it (proposals.rs `Draft`). */
export type Draft = { kind: "page"; page: string; version: string; text?: string; to?: string; name?: string } | { kind: "new"; page: string; text: string; name?: string };

export interface Proposed {
  id: string;
  /** The same proposal waited already: this is that one. */
  already: boolean;
  /** How many wait for the person now. */
  waiting: number;
}

/** What the tools read through: the planner's reader (pageOps.ts), plus what
 * the engine tells, and handing a proposal over. Nothing in it changes the
 * notebook, and nothing in it decides about a proposal. */
export interface NotebookStore extends PageReader {
  readFormat(): Promise<WorkspaceFormat>;
  pageTimes(): Promise<PageTime[]>;
  /** Pages iCloud Drive keeps only in the cloud as `.Name.md.icloud`
   * placeholders: their paths as pages (`Name.md`). */
  placeholders(): Promise<string[]>;
  /** A page for a look at all of them: refused (`notDownloaded`) when iCloud Drive
   * would have to download it first. */
  readHere(path: string): Promise<PageFile>;
  /** `replaces`: a proposal of the same agent's this one takes the place of. */
  propose(by: string, why: string, change: Draft, replaces?: string): Promise<Proposed>;
  myProposals(): Promise<ProposalSummary[]>;
  /** One of those, whole. */
  myProposal(id: string): Promise<Proposal>;
}

interface Pending {
  id: number;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

/** An engine process, and the requests it hasn't answered, in the order sent:
 * its own, so one that ends late can't take another's down with it. */
interface Running {
  child: ChildProcessWithoutNullStreams;
  pending: Pending[];
  /** Why it was stopped, when that was done here. */
  why?: string;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Whether every string in `value` is valid Unicode (no lone surrogate): the
 * engine can't read the request otherwise. */
function wellFormed(value: unknown): boolean {
  if (typeof value === "string") return !LONE_SURROGATE.test(value);
  if (Array.isArray(value)) return value.every(wellFormed);
  if (typeof value === "object" && value !== null) return Object.values(value).every(wellFormed);
  return true;
}

export class Engine {
  #options: EngineOptions;
  #running: Running | null = null;
  #nextId = 1;
  #isOver = false;

  constructor(options: EngineOptions) {
    this.#options = options;
  }

  /** Sends one request; resolves to its `ok`, rejects with its `error`. When
   * the engine ends before it answers, the request is sent once more, to a new
   * one: reading twice is harmless, and a proposal made twice is one proposal.
   * An engine that took too long isn't asked again. */
  async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!wellFormed(args)) throw { kind: "notText", message: "a text or path holds a broken character (half of a surrogate pair)" } satisfies EngineError;
    try {
      return await this.#send<T>(cmd, args);
    } catch (e) {
      if (!isEngineError(e) || e.kind !== "engineEnded") throw e;
    }
    return this.#send<T>(cmd, args).catch((e: unknown) => {
      throw isEngineError(e) && e.kind === "engineEnded" ? ({ ...e, kind: "engineStopped" } satisfies EngineError) : e;
    });
  }

  #send<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
    let engine: Running;
    try {
      engine = this.#engine();
    } catch (e) {
      return Promise.reject({ kind: "engineStopped", message: e instanceof Error ? e.message : String(e) } satisfies EngineError);
    }
    const id = this.#nextId++;
    const timeoutMs = this.#options.timeoutMs ?? 60_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.#stop(engine, `it didn't answer in ${timeoutMs / 1000} s`), timeoutMs);
      engine.pending.push({ id, resolve: resolve as (value: unknown) => void, reject, timer });
      engine.child.stdin.write(`${oneLine({ ...args, id, cmd })}\n`);
    });
  }

  /** Ends the engine; requests still waiting are refused. */
  async close(): Promise<void> {
    const engine = this.#running;
    if (!engine) return;
    this.#running = null;
    const ended = new Promise((resolve) => engine.child.once("close", resolve));
    engine.child.stdin.end();
    await ended;
  }

  /** Ends the engine whatever it is at, for good: none is started again. */
  async kill(): Promise<void> {
    this.#isOver = true;
    const engine = this.#running;
    if (!engine) return;
    const ended = new Promise((resolve) => engine.child.once("close", resolve));
    engine.child.kill("SIGKILL");
    await ended;
  }

  /** Stops an engine that can't be used any more; the next request starts a new one. */
  #stop(engine: Running, why: string): void {
    process.stderr.write(`relievo connector: stopping the engine: ${why}\n`);
    engine.why = why;
    if (this.#running === engine) this.#running = null;
    engine.child.kill("SIGKILL");
  }

  /** The engine process, started when there is none (or the last one ended). */
  #engine(): Running {
    if (this.#isOver) throw new Error("the connector is stopping");
    if (this.#running) return this.#running;
    const { binary, workspace, appData, client } = this.#options;
    if (!hasEngine(binary)) {
      // (Where it is isn't told to an agent.)
      process.stderr.write(`relievo connector: ${binary} isn't a Relievo build with the connector's engine (${ENGINE_FLAG}); run \`pnpm mcp:build\`\n`);
      throw new Error("it isn't built");
    }
    const child = spawn(binary, [ENGINE_FLAG, "--workspace", workspace, "--app-data", appData, "--client", client], { stdio: ["pipe", "pipe", "pipe"] });
    const engine: Running = { child, pending: [] };
    this.#running = engine;
    const { pid } = child;
    if (pid !== undefined) {
      this.#options.onStart?.(pid);
      child.on("exit", () => this.#options.onEnd?.(pid));
    }
    // What the engine says on stderr goes to ours: stdout is the MCP channel.
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.stdin.on("error", () => undefined);
    void readLines(child.stdout, LONGEST_ANSWER, (line) => this.#answer(engine, line));
    const ended = (kind: string, why: string) => {
      if (this.#running === engine) this.#running = null;
      for (const pending of engine.pending.splice(0)) {
        clearTimeout(pending.timer);
        pending.reject({ kind, message: why } satisfies EngineError);
      }
    };
    child.on("exit", () => {
      if (this.#running === engine) this.#running = null;
    });
    child.on("error", (e) => {
      process.stderr.write(`relievo connector: the engine couldn't be started: ${e.message}\n`);
      ended("engineStopped", "it couldn't be started");
    });
    child.on("close", (code, signal) => ended(engine.why === undefined ? "engineEnded" : "engineStopped", engine.why ?? `it ended (${signal ?? `exit code ${code}`})`));
    return engine;
  }

  /** The engine answers in the order asked, and a request it couldn't read has
   * no id. Anything else means the two are out of step: nothing it says after
   * that can be told apart, so it is stopped. */
  #answer(engine: Running, line: string | typeof TOO_LONG): void {
    const pending = engine.pending[0];
    if (!pending || engine.why !== undefined) return;
    let answer: { id?: unknown; ok?: unknown; error?: unknown } | null = null;
    if (line !== TOO_LONG) {
      try {
        const said: unknown = JSON.parse(line);
        if (typeof said === "object" && said !== null && ("ok" in said || "error" in said)) answer = said;
      } catch {
        // Not JSON: as anything else that is no answer.
      }
    }
    if (answer === null || (answer.id !== pending.id && answer.id !== null)) {
      this.#stop(engine, "it said something that is no answer");
      return;
    }
    engine.pending.shift();
    clearTimeout(pending.timer);
    if ("error" in answer) pending.reject(answer.error);
    else pending.resolve(answer.ok);
  }

  /** The store the tools use. */
  store(): NotebookStore {
    return {
      listTree: () => this.request<TreeEntry[]>("listTree"),
      // The engine lists nothing of an ignored folder and doesn't say that
      // there is one.
      ignoredFolders: () => Promise.resolve([]),
      readPage: (path) => this.request<PageFile>("readPage", { path }),
      readRootOrder: () => this.request<PageFile | null>("readRootOrder"),
      // (No page in `.trash/` is among them: what the person deleted is no
      // part of the notebook here, and the engine has no command for it.)
      readPages: async (paths) => {
        const read: PageRead[] = [];
        for (const path of paths) read.push(await this.request<PageFile>("readPage", { path, onlyHere: true }).catch((error: FsError) => ({ error })));
        return read;
      },
      readHere: (path) => this.request<PageFile>("readPage", { path, onlyHere: true }),
      listTrash: () => Promise.resolve([]),
      readFormat: () => this.request<WorkspaceFormat>("readFormat"),
      pageTimes: () => this.request<PageTime[]>("pageTimes"),
      placeholders: () => this.request<string[]>("placeholders"),
      propose: (by, why, change, replaces) => this.request<Proposed>("propose", { by, why, change, ...(replaces === undefined ? {} : { replaces }) }),
      myProposals: () => this.request<ProposalSummary[]>("myProposals"),
      // (`id` is the request's own.)
      myProposal: (id) => this.request<Proposal>("myProposal", { proposal: id }),
    };
  }
}
