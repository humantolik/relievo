// Where running headless apps are written down, so that the short-lived
// client finds the one it is told to use, and the leftovers of one that was
// killed go: one folder per app in the temp folder, made by its server, with
// everything it uses (the copied notes, the app's own data, session.json).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BASE = path.join(fs.realpathSync(os.tmpdir()), "relievo-headless");

export const folderOf = (name) => path.join(BASE, name);
export const crashNote = (name) => path.join(BASE, `${name}.crash.txt`);

export const isName = (name) => /^[a-z0-9][a-z0-9-]{0,30}$/i.test(name ?? "");

export function readSession(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folderOf(name), "session.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Whether `pid` is a headless app's server (a pid can be given to another
 * program once its own is gone). */
function serverRuns(pid) {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).includes("headless/server.mjs");
  } catch {
    return false;
  }
}

export function removeFolder(dir) {
  if (path.dirname(dir) !== BASE) throw new Error(`refusing to remove ${dir}`);
  // A folder copied without the right to write in it can't be emptied.
  const open = (at) => {
    fs.chmodSync(at, 0o700);
    for (const d of fs.readdirSync(at, { withFileTypes: true })) if (d.isDirectory()) open(path.join(at, d.name));
  };
  try {
    open(dir);
  } catch {
    // Gone already.
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

/** The apps that run now; what a killed one left is removed. */
export function runningSessions() {
  const running = [];
  for (const d of fs.existsSync(BASE) ? fs.readdirSync(BASE, { withFileTypes: true }) : []) {
    if (!d.isDirectory()) {
      // The note of one that ended by itself, for a day.
      if (Date.now() - fs.statSync(path.join(BASE, d.name)).mtimeMs > 86_400_000) fs.rmSync(path.join(BASE, d.name), { force: true });
      continue;
    }
    const session = readSession(d.name);
    if (session && serverRuns(session.pid)) running.push({ name: d.name, ...session });
    // Without a session.json yet: one that is starting now.
    else if (session || Date.now() - fs.statSync(folderOf(d.name)).mtimeMs > 120_000) removeFolder(folderOf(d.name));
  }
  return running;
}
