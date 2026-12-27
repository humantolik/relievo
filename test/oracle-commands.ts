// The independent link oracle (linkOracle.ts) for the WebKit tests: it needs
// Node (Buffer, the files on disk), so it runs on the Vitest side and the
// browser asks for its verdicts as a command.

import type { BrowserCommand } from "vitest/node";
import { scanWorkspace, type Reference } from "./linkOracle.ts";
import { readTree } from "./workspaceTree.ts";

/** Every reference in every page of the workspace at `root`, with its verdict. */
const linkReferences: BrowserCommand<[root: string]> = async (_ctx, root): Promise<Reference[]> => scanWorkspace(await readTree(root));

export const oracleCommands = { linkReferences };
