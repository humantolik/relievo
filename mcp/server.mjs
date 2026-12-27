#!/usr/bin/env node
// Relievo's connector for AI agents, an MCP server (docs/connector.md):
//
//   node <repo>/mcp/server.mjs --workspace <notebook folder>
//       [--app-data <the app's data folder>] [--engine <relievo binary>]
//
// It speaks MCP on stdin and stdout. Build it first, and again after the code
// changes: `pnpm mcp:build` (the server's bundle and the app's binary, whose
// file code reads the notebook). It refuses to start on
// an older build and says so on stderr.

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUNDLE, bundleProblem, engineProblem } from "./freshness.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);

// With --engine the person picked the binary; otherwise it is this repo's build.
const ownEngine = !argv.includes("--engine");
const engine = path.join(repo, "src-tauri", "target", "debug", process.platform === "win32" ? "relievo.exe" : "relievo");
const problem = bundleProblem(repo) ?? (ownEngine ? engineProblem(repo, engine) : null);
if (problem !== null) {
  process.stderr.write(`relievo connector: ${problem}. Run \`pnpm mcp:build\` in ${repo}, then start it again.\n`);
  process.exit(1);
}

const { main } = await import(pathToFileURL(path.join(repo, BUNDLE)).href);
process.exitCode = await main(argv, { repo });
