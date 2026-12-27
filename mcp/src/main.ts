// Relievo's connector for AI agents, an MCP server:
// `node mcp/server.mjs --workspace <folder>` (docs/connector.md).
// mcp/server.mjs checks that this bundle and the app's engine are built, then
// calls `main`.

import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { isMainThread, workerData } from "node:worker_threads";
import type { NotebookStore } from "./engine.ts";
import { McpServer, serveStdio, type Tool } from "./protocol.ts";
import { Runner, type WorkerSetup } from "./runner.ts";
import { INSTRUCTIONS, notebookTools } from "./tools.ts";
import { serveTools } from "./worker.ts";

export const SERVER_NAME = "relievo";
export const SERVER_VERSION = "0.2.0";

/** The data folder of the installed app (Tauri's app data folder for
 * `io.github.humantolik.relievo`): where the window finds what agents propose. */
export function defaultAppData(platform = process.platform, env = process.env, home = os.homedir()): string {
  const id = "io.github.humantolik.relievo";
  if (platform === "darwin") return path.join(home, "Library", "Application Support", id);
  if (platform === "win32") return path.join(env.APPDATA ?? path.join(home, "AppData", "Roaming"), id);
  return path.join(env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), id);
}

/** The app binary this repo builds (`pnpm mcp:build`). */
export const defaultEngine = (repo: string, platform = process.platform) =>
  path.join(repo, "src-tauri", "target", "debug", platform === "win32" ? "relievo.exe" : "relievo");

export interface Options {
  workspace: string;
  appData: string;
  engine: string;
  /** The name the person gave this client when they set it up, or a secret of this
   * one start: then it is told only of what it proposed since. */
  client: string;
}

/** A client's name, as the person writes it: letters of any script, digits, spaces
 * and `. _ -`. (A secret's `:` is in none, so a name can't pass for one.) */
const CLIENT = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,63}$/u;

const USAGE =
  "usage: node mcp/server.mjs --workspace <notebook folder> [--client <a name for this client>] [--app-data <the app's data folder>] [--engine <relievo binary>]";

/** The command line, with the defaults filled in; throws a message for stderr. */
export function parseArgs(argv: readonly string[], repo: string): Options {
  const given: Partial<Record<"workspace" | "app-data" | "engine" | "client", string>> = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const name = flag.replace(/^--/, "");
    if (!flag.startsWith("--") || !["workspace", "app-data", "engine", "client"].includes(name)) throw new Error(`unknown argument ${JSON.stringify(flag)}\n${USAGE}`);
    const value = argv[++i];
    if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${flag} needs a value\n${USAGE}`);
    given[name as keyof typeof given] = value;
  }
  if (!given.workspace) throw new Error(`--workspace is required\n${USAGE}`);
  if (given.client !== undefined && !CLIENT.test(given.client)) throw new Error(`--client is a name of up to 64 letters, digits, spaces and . _ -\n${USAGE}`);
  const workspace = path.resolve(given.workspace);
  if (!statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`the notebook folder ${workspace} isn't there`);
  return {
    workspace,
    appData: path.resolve(given["app-data"] ?? defaultAppData()),
    engine: path.resolve(given.engine ?? defaultEngine(repo)),
    client: given.client ?? `start:${randomUUID()}`,
  };
}

export async function main(argv: readonly string[], context: { repo: string }): Promise<number> {
  // stdout is the MCP channel: only the protocol writes there (`channel`);
  // anything else written to stdout (a package's console.dir, say) goes to stderr.
  const toStdout = process.stdout.write.bind(process.stdout) as (chunk: unknown, callback: (e?: Error | null) => void) => boolean;
  process.stdout.write = ((chunk: never, ...rest: never[]) => process.stderr.write(chunk, ...rest)) as typeof process.stdout.write;
  // The agent's app closed its end: nothing left to say.
  process.stdout.on("error", () => undefined);
  // (The error goes on to whoever writes, and the stream ends with it.)
  const channel = new Writable({ decodeStrings: false, write: (chunk, _encoding, callback) => void toStdout(chunk, callback) });
  let options: Options;
  try {
    options = parseArgs(argv, context.repo);
  } catch (e) {
    process.stderr.write(`relievo connector: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const notebook = path.basename(options.workspace);
  const setup: WorkerSetup = { relievo: "tools", engine: { binary: options.engine, workspace: options.workspace, appData: options.appData, client: options.client }, notebook };
  // This very bundle, started again as the thread the tools run in (below).
  const runner = new Runner(new URL(import.meta.url), setup);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION, instructions: INSTRUCTIONS }, toolsOf(runner, notebook));
  process.stderr.write(`relievo connector: serving ${options.workspace}\n`);
  await serveStdio(server, process.stdin, channel);
  await runner.stop();
  // (Stdin may still be open: nobody reads the answers.)
  process.stdin.destroy();
  return 0;
}

/** The tools as an agent is told of them, each run by `runner`. */
export const toolsOf = (runner: Runner, notebook: string): Tool[] =>
  notebookTools({} as NotebookStore, notebook).map((tool) => ({ ...tool, call: (args, client, signal = new AbortController().signal) => runner.call(tool.name, args, client, signal) }));

if (!isMainThread && (workerData as WorkerSetup | null)?.relievo === "tools") serveTools(workerData as WorkerSetup);
