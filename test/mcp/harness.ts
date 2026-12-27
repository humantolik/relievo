// The connector's tests' common ground: a temp notebook with an app data folder
// of its own, the real engine on it, the tools as one agent's app gets them,
// and the person on the other side, who sees and decides about proposals with
// the window's own code (src/lib/proposals.ts).
//
// Every call through `call` is held to the connector's one promise: whatever
// it is asked, the notebook stays as it was, to the byte and the time stamp,
// and the app's data folder gets at most one new proposal.

import { createHash } from "node:crypto";
import { promises as fs, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { Engine, type NotebookStore } from "../../mcp/src/engine.ts";
import { notebookTools } from "../../mcp/src/tools.ts";
import { acceptProposal, listProposals, rejectProposal, showProposal, type ProposalAnswers, type ProposalStore } from "../../src/lib/proposals.ts";
import { fsOps } from "../fs-commands.ts";
import { proposalOps } from "../proposal-commands.ts";
import { writeTree, type Tree } from "../workspaceTree.ts";
import { sandbox, type Sandbox } from "./setup.ts";

export const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

/** Everything under `dir`, hidden too: what it is, its bytes, mode, times and
 * file number. */
export async function whole(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (abs: string, rel: string) => {
    const stat = await fs.lstat(abs, { bigint: true });
    const held = stat.isSymbolicLink() ? await fs.readlink(abs) : stat.isFile() ? sha256(await fs.readFile(abs)) : "";
    out.set(rel, [stat.isDirectory() ? "dir" : "", held, stat.mode, stat.mtimeNs, stat.ctimeNs, stat.ino].join(" "));
    if (stat.isDirectory()) for (const name of await fs.readdir(abs)) await walk(path.join(abs, name), rel === "" ? name : `${rel}/${name}`);
  };
  await walk(dir, "");
  return out;
}

export type Said = { ok: true; value: any; text?: string } | { ok: false; text: string };

export class Harness {
  box!: Sandbox;
  engine!: Engine;
  store!: NotebookStore;
  /** The name the agent's app gives itself. */
  client = "claude-code";
  /** What the person started its connector with (`--client`). */
  key = "claude-code";

  /** On a copy of sample-workspace, or on a notebook made of `files`. */
  async start(binary: string, files?: Tree): Promise<void> {
    this.client = this.key = "claude-code";
    if (files === undefined) this.box = await sandbox();
    else {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-mcp-"));
      this.box = { dir, workspace: path.join(dir, "Notes"), appData: path.join(dir, "app-data") };
      await writeTree(this.box.workspace, files);
      await fs.mkdir(this.box.appData);
    }
    this.useEngine(binary);
  }

  /** Starts (another) engine on the same notebook. */
  useEngine(binary: string, timeoutMs?: number): void {
    this.engine = new Engine({ binary, workspace: this.box.workspace, appData: this.box.appData, client: this.key, ...(timeoutMs ? { timeoutMs } : {}) });
    this.store = this.engine.store();
  }

  async stop(): Promise<void> {
    await this.engine.close();
    await fs.rm(this.box.dir, { recursive: true, force: true });
  }

  tools() {
    return notebookTools(this.store, path.basename(this.box.workspace));
  }

  /** Calls a tool: its JSON answer (`text`: a page's), or its refusal. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<Said> {
    const tool = this.tools().find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    const [notebook, data] = [await whole(this.box.workspace), await whole(this.box.appData)];
    const result = await tool.call(args, this.client);
    expect(await whole(this.box.workspace), `${name} changed the notebook`).toEqual(notebook);
    const now = await whole(this.box.appData);
    const added = [...now].filter(([rel, is]) => !data.has(rel) && !is.startsWith("dir")).map(([rel]) => rel);
    const made = new Set(added.map((rel) => rel.replace(/\.json$|\.before\.md$|\.text\.md$/, "")));
    expect(made.size, `${name} left ${added.join(", ")}`).toBeLessThanOrEqual(name.startsWith("propose") && !result.isError ? 1 : 0);
    for (const id of made) expect(id).toMatch(/^proposals\/[0-9a-f]{32}\/[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/);
    // (Of a proposal its own agent has replaced, the texts go.)
    const goes = (rel: string) => args.replaces !== undefined && rel.includes(String(args.replaces)) && rel.endsWith(".md") && !now.has(rel);
    for (const [rel, was] of data) if (!was.startsWith("dir") && !goes(rel)) expect(now.get(rel), rel).toBe(was);

    const [first, second] = result.content.map((c) => c.text);
    if (result.isError) return { ok: false, text: first };
    return { ok: true, value: JSON.parse(first), ...(second === undefined ? {} : { text: second }) };
  }

  async ok(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const said = await this.call(name, args);
    if (!said.ok) throw new Error(`${name} refused: ${said.text}`);
    return said.value;
  }

  async refused(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const said = await this.call(name, args);
    if (said.ok) throw new Error(`${name} wasn't refused: ${JSON.stringify(said.value)}`);
    return said.text;
  }

  /** A page as an agent reads it: its version and text. */
  async read(page: string): Promise<{ version: string; text: string }> {
    const said = await this.call("read_page", { path: page });
    if (!said.ok) throw new Error(said.text);
    return { version: said.value.version, text: said.text! };
  }

  file = (rel: string) => path.join(this.box.workspace, ...rel.split("/"));
  bytes = (rel: string) => fs.readFile(this.file(rel), "utf8");

  // --- The person, in the window ---

  /** Where this notebook's proposals are, worked out as docs/proposals.md says. */
  get folder(): string {
    return path.join(this.box.appData, "proposals", sha256(realpathSync.native(this.box.workspace)).slice(0, 32));
  }

  get window(): ProposalStore {
    const root = this.box.workspace;
    const kept = { folder: this.folder, journal: path.join(this.box.appData, "journal", `${path.basename(this.folder)}.json`) };
    const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
    return {
      listTree: () => fsOps.listTree(root),
      ignoredFolders: () => fsOps.ignoredFolders(root),
      readPage: (page) => fsOps.readPage(root, page),
      readRootOrder: () => fsOps.readRootOrder(root),
      listTrash: () => fsOps.listTrash(root),
      readPages: (pages) => fsOps.readPages(root, pages),
      proposalsList: () => proposalOps.list(root, kept),
      proposalShow: (id) => proposalOps.show(root, kept, id),
      proposalAccept: ({ id, seen, notebook, moves, writes, ends, part }) => proposalOps.accept(root, root, kept, id, seen, notebook, moves, writes, ends, part, now()),
      proposalReject: (id) => proposalOps.reject(root, root, kept, id, now()),
    };
  }

  waiting = async () => (await listProposals(this.window)).proposals;
  shown = (id: string, answers?: ProposalAnswers) => showProposal(this.window, id, answers);
  accept = async (id: string, answers?: ProposalAnswers) => acceptProposal(this.window, await this.shown(id, answers));
  reject = (id: string) => rejectProposal(this.window, id);
}
