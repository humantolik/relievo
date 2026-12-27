// A small MCP server over stdio, written by hand (the official SDK isn't in
// the offline package store; docs/DECISIONS.md): JSON-RPC 2.0 messages, one
// per line, on stdin and stdout. Only what a tools-only server needs:
// `initialize`, `ping`, `tools/list` and `tools/call`; notifications are
// read and never answered. stdout carries nothing but these messages.
//
// A tool that refuses answers a normal result with `isError: true` (MCP's
// rule: Claude sees why); JSON-RPC errors are for requests that can't be
// handled at all (unknown method or tool, bad JSON).

import type { Readable, Writable } from "node:stream";
import { oneLine, readLines, TOO_LONG } from "./lines.ts";

/** Versions of the protocol this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

export interface Tool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  /** `client`: the name the agent's app gave itself, "" when it gave none. `signal`:
   * nobody waits for the answer any more. */
  call(args: Record<string, unknown>, client: string, signal?: AbortSignal): Promise<ToolResult>;
}

export interface ServerInfo {
  name: string;
  version: string;
  instructions?: string;
}

type Id = string | number | null;
type Message = Record<string, unknown>;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const failure = (id: Id, code: number, message: string): Message => ({ jsonrpc: "2.0", id, error: { code, message } });
const success = (id: Id, result: unknown): Message => ({ jsonrpc: "2.0", id, result });
const isId = (id: unknown): id is Id => (typeof id === "string" && id.length <= 256) || typeof id === "number" || id === null;

/** The most tool calls that wait at once, the one at work among them, and the most
 * messages in one batch: an agent asks for a handful, and a flood would be worked
 * through for hours. */
export const MOST_CALLS = 32;
export const MOST_IN_BATCH = 50;
const TOO_MANY = `Nothing was done: ${MOST_CALLS} calls wait already. Wait for their answers, then ask again.`;

export class McpServer {
  #info: ServerInfo;
  #tools: Map<string, Tool>;
  /** The name its app gave itself, at the first `initialize`: a later one can't
   * make it another's. */
  #client: string | null = null;
  /** Tool calls run one at a time, in the order they came. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Those that wait or run, by the request's id, each to be given up. */
  #calls = new Map<Id, AbortController>();
  #left = false;

  constructor(info: ServerInfo, tools: Tool[]) {
    this.#info = info;
    this.#tools = new Map(tools.map((t) => [t.name, t]));
  }

  /** The answer to one message (or a batch), or null when none is due. */
  async handle(message: unknown): Promise<Message | Message[] | null> {
    if (Array.isArray(message)) {
      if (message.length === 0) return failure(null, INVALID_REQUEST, "empty batch");
      if (message.length > MOST_IN_BATCH) return failure(null, INVALID_REQUEST, `A batch may hold ${MOST_IN_BATCH} messages at most; nothing of this one was done.`);
      const answers = (await Promise.all(message.map((m) => this.#one(m)))).filter((a): a is Message => a !== null);
      return answers.length > 0 ? answers : null;
    }
    return this.#one(message);
  }

  async #one(message: unknown): Promise<Message | null> {
    if (typeof message !== "object" || message === null || (message as Message).jsonrpc !== "2.0") {
      const id = (message as Message | null)?.id;
      return failure(isId(id) ? id : null, INVALID_REQUEST, "not a JSON-RPC 2.0 message");
    }
    const { id, method, params } = message as Message;
    // A response to a request of ours: this server sends none.
    if (method === undefined) return null;
    if (typeof method !== "string") return id === undefined ? null : failure(isId(id) ? id : null, INVALID_REQUEST, "method must be a string");
    // A notification (`notifications/initialized`…): never answered.
    if (id === undefined) {
      const cancelled = (params as Message | undefined)?.requestId;
      if (method === "notifications/cancelled" && isId(cancelled)) this.#calls.get(cancelled)?.abort();
      return null;
    }
    if (!isId(id)) return failure(null, INVALID_REQUEST, "id must be a string or a number");
    try {
      return await this.#request(id, method, typeof params === "object" && params !== null && !Array.isArray(params) ? (params as Message) : {});
    } catch (e) {
      return failure(id, INTERNAL_ERROR, e instanceof Error ? e.message : String(e));
    }
  }

  async #request(id: Id, method: string, params: Message): Promise<Message> {
    switch (method) {
      case "initialize": {
        const { clientInfo } = params;
        if (typeof clientInfo === "object" && clientInfo !== null && typeof (clientInfo as Message).name === "string") this.#client ??= (clientInfo as { name: string }).name;
        const asked = params.protocolVersion;
        const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return success(id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.#info.name, version: this.#info.version },
          ...(this.#info.instructions ? { instructions: this.#info.instructions } : {}),
        });
      }
      case "ping":
        return success(id, {});
      case "tools/list":
        return success(id, {
          tools: [...this.#tools.values()].map(({ name, title, description, inputSchema, annotations }) => ({
            name,
            ...(title ? { title } : {}),
            description,
            inputSchema,
            ...(annotations ? { annotations } : {}),
          })),
        });
      case "tools/call": {
        const tool = typeof params.name === "string" ? this.#tools.get(params.name) : undefined;
        if (!tool) return failure(id, INVALID_PARAMS, `Unknown tool: ${String(params.name).slice(0, 100)}`);
        const args = params.arguments ?? {};
        if (typeof args !== "object" || args === null || Array.isArray(args)) return failure(id, INVALID_PARAMS, "arguments must be an object");
        if (this.#left || this.#calls.size >= MOST_CALLS || this.#calls.has(id)) return success(id, { content: [{ type: "text", text: this.#calls.has(id) ? "Nothing was done: a call with this id waits already." : TOO_MANY }], isError: true });
        const call = new AbortController();
        this.#calls.set(id, call);
        const run = this.#queue.then(async (): Promise<ToolResult> => {
          if (call.signal.aborted) return { content: [{ type: "text", text: "Nothing was done: the call was taken back." }], isError: true };
          return tool.call(args as Record<string, unknown>, this.#client ?? "", call.signal);
        });
        this.#queue = run.catch(() => undefined).then(() => this.#calls.delete(id));
        return success(id, await run);
      }
      default:
        return failure(id, METHOD_NOT_FOUND, `Method not found: ${method.slice(0, 100)}`);
    }
  }

  /** The agent's app has left: what runs is given up, and nothing that waits is
   * begun. */
  leave(): void {
    this.#left = true;
    for (const call of this.#calls.values()) call.abort();
  }
}

/** The longest message read, in bytes: a proposal's whole text fits. */
export const LONGEST_MESSAGE = 8 * 1024 * 1024;

/** How long what was asked is still answered after the input ended, in ms. (An app
 * that leaves closes it; one that pipes its questions in reads the answers after.) */
const GRACE_MS = 10_000;
/** The most of the answers that wait to be read, in bytes: past it, nothing more is
 * read either, until the app has caught up. */
const MOST_UNREAD = 16 * 1024 * 1024;

/** Serves `server` on `input` and `output` (stdin and stdout) until the input
 * ends and every answer is written, or `graceMs` after it ended, or at once when
 * nobody reads the answers any more. */
export async function serveStdio(server: McpServer, input: Readable, output: Writable, graceMs = GRACE_MS): Promise<void> {
  const writing = new Set<Promise<void>>();
  let unread = 0;
  let gone = () => undefined as void;
  const nobodyReads = new Promise<void>((resolve) => (gone = resolve));
  output.on("error", gone);
  output.on("close", gone);
  const send = (message: Message | Message[]) =>
    new Promise<void>((resolve) => {
      const line = `${oneLine(message)}\n`;
      unread += line.length;
      if (unread > MOST_UNREAD) input.pause();
      output.write(line, (e) => {
        unread -= line.length;
        if (unread <= MOST_UNREAD / 2 && input.isPaused()) input.resume();
        if (e) gone();
        resolve();
      });
    });
  const answer = (work: Promise<void>) => {
    writing.add(work);
    void work.finally(() => writing.delete(work));
  };
  const read = readLines(input, LONGEST_MESSAGE, (line) => {
    if (line === TOO_LONG) {
      answer(send(failure(null, INVALID_REQUEST, `A message may be at most ${LONGEST_MESSAGE / 1024 / 1024} MB; this one was left unread.`)));
      return;
    }
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      answer(send(failure(null, PARSE_ERROR, "Parse error")));
      return;
    }
    // Answered as each finishes: a slow tool doesn't hold up a ping.
    answer(server.handle(message).then((said) => (said === null ? undefined : send(said))));
  });
  await Promise.race([read, nobodyReads]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, graceMs)));
  await Promise.race([Promise.all(writing), nobodyReads, late]);
  clearTimeout(timer);
  server.leave();
}
