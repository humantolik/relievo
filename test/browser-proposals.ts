// The window's commands for proposals in the WebKit tests (src/test/workspace.ts), and
// what a connector and another program do there. proposal-commands.ts is only loaded
// when a test asks for it: it needs the app's own code (appCode.mjs), which Vite's
// config can't load.

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { BrowserCommand } from "vitest/node";
import type { AcceptRequest } from "../src/lib/proposals.ts";
import type { Proposing } from "../src/test/proposing.ts";
import { fsOps, inTurn, seenOf, toResult } from "./fs-commands.ts";
import type { proposalOps, Store } from "./proposal-commands.ts";

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const ops = async () => ((await import(new URL("./appCode.mjs", import.meta.url).href)) as { proposalOps: typeof proposalOps }).proposalOps;

const storeIn = (appData: string): Store => ({ folder: path.join(appData, "proposals", "workspace"), journal: path.join(appData, "journal", "workspace.json") });

const ipcProposal: BrowserCommand<[root: string, appData: string, cmd: string, args: Record<string, unknown>]> = (_ctx, root, appData, cmd, args) => {
  const [store, at] = [storeIn(appData), new Date().toISOString().replace(/\.\d+Z$/, "Z")];
  const { workspace, id, seen, notebook, moves, writes, ends, part } = args as unknown as AcceptRequest & { workspace: string };
  return toResult<unknown>(async () => {
    const { list, show, accept, reject } = await ops();
    if (cmd === "proposals_list") return list(root, store);
    if (cmd === "proposal_show") return show(root, store, id);
    if (cmd === "proposal_accept") {
      const work = () => accept(root, workspace, store, id, seen, notebook, moves, writes, ends, part, at);
      return inTurn(root, () => seenOf(root).operate(moves.map(({ from, to }) => [from, to]), work));
    }
    if (cmd === "proposal_reject") return reject(root, workspace, store, id, at);
    throw new Error(`no command ${cmd}`);
  });
};

const putProposal: BrowserCommand<[root: string, appData: string, proposal: Proposing]> = async (_ctx, root, appData, { page, why, text, to, name, by = "claude-code", client = by, replaces, made = new Date().toISOString() }) => {
  const { folder } = storeIn(appData);
  await fs.mkdir(folder, { recursive: true });
  const before = await fs.readFile(path.join(root, page), "utf8").catch(() => null);
  const id = `test-${(await fs.readdir(folder)).filter((file) => file.endsWith(".json")).length + 1}`;
  const facts = { format: 2, id, made, by, client, why, page, ...(replaces === undefined ? {} : { replaces }), ...(text === undefined ? {} : { text: sha256(text) }), ...(name === undefined ? {} : { name }) };
  if (text !== undefined) await fs.writeFile(path.join(folder, `${id}.text.md`), text);
  if (before !== null) await fs.writeFile(path.join(folder, `${id}.before.md`), before);
  await fs.writeFile(path.join(folder, `${id}.json`), JSON.stringify(before === null ? { ...facts, kind: "new" } : { ...facts, kind: "page", version: sha256(before), ...(to === undefined ? {} : { to }) }));
  return id;
};

const holdOpen: BrowserCommand<[abs: string, held: boolean]> = (_ctx, abs, held) => fsOps.holdOpen(abs, held);

export const proposalCommands = { ipcProposal, putProposal, holdOpen };
