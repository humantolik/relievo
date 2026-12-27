// Whether what mcp/server.mjs runs is built and newer than what it is built
// from: the server's bundle (`vite build --config mcp/vite.config.ts`, which
// lists its inputs in mcp/dist/inputs.json) and the app's engine (the
// `relievo` binary, `cargo build`). Plain JavaScript: it runs before the
// bundle exists.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const BUNDLE = "mcp/dist/relievo-mcp.mjs";
const INPUTS = "mcp/dist/inputs.json";

const modified = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? null;

/** The first of `files` (relative to `repo`) changed after `builtAt`, or missing; null when none. */
function newerThan(repo, files, builtAt) {
  for (const file of files) {
    const at = modified(path.join(repo, file));
    if (at === null || at > builtAt) return file;
  }
  return null;
}

/** The files the engine binary is built from, relative to `repo` (or leading
 * out of it): cargo's own list next to the binary (`relievo.d`, only what the
 * build reads, so a test-only module doesn't count, while `cargo build` would
 * leave the binary as it is), else every Rust file in `src-tauri/src`. */
export function engineInputs(repo, engine) {
  let depInfo = null;
  try {
    depInfo = readFileSync(`${engine.replace(/\.exe$/i, "")}.d`, "utf8");
  } catch {
    // No list: every Rust file counts.
  }
  if (depInfo !== null) {
    const listed = depInfo.slice(depInfo.indexOf(": ") + 2).replace(/\\\r?\n/g, " ").trim().split(/(?<!\\)\s+/);
    return listed.filter((file) => file !== "").map((file) => path.relative(repo, file.replace(/\\ /g, " ")));
  }
  const files = ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/build.rs"];
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(repo, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".rs")) files.push(rel);
    }
  };
  walk("src-tauri/src");
  return files;
}

/** Why the bundle can't be used as it is, or null. */
export function bundleProblem(repo) {
  const builtAt = modified(path.join(repo, BUNDLE));
  if (builtAt === null) return "the MCP server isn't built yet";
  let inputs;
  try {
    inputs = JSON.parse(readFileSync(path.join(repo, INPUTS), "utf8")).files;
  } catch {
    return `${INPUTS} can't be read`;
  }
  const newer = newerThan(repo, inputs, builtAt);
  return newer === null ? null : `the MCP server was built before ${newer} changed`;
}

/** Why the engine binary this repo builds can't be used as it is, or null. */
export function engineProblem(repo, engine) {
  const builtAt = modified(engine);
  if (builtAt === null) return `the app's engine (${engine}) isn't built yet`;
  const newer = newerThan(repo, engineInputs(repo, engine), builtAt);
  return newer === null ? null : `the app's engine (${engine}) was built before ${newer} changed`;
}
