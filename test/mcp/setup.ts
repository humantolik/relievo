// Shared setup for the MCP server's tests: the app's engine binary built from
// this checkout, and a temp copy of sample-workspace as committed (`git
// archive HEAD`, never the working copy, which holds the owner's own edits),
// with an app data folder of its own (never the app's real one).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleProblem, engineProblem } from "../../mcp/freshness.mjs";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BUILT = path.join(REPO, "src-tauri", "target", "debug", process.platform === "win32" ? "relievo.exe" : "relievo");

/** Builds the app binary the engine is, when it is older than its sources
 * (without the network: a missing crate is a failure to see, not to download),
 * and gives a copy of its own to run. On macOS every `cargo build` and `cargo
 * test`, an up-to-date one too, removes the binary and copies it again, which
 * takes it away from under a test that is just starting it. */
export const buildEngine = (): Promise<string> =>
  alone("engine", async () => {
    if (engineProblem(REPO, BUILT) !== null) execFileSync("cargo", ["build", "--offline", "--manifest-path", path.join(REPO, "src-tauri", "Cargo.toml")], { stdio: ["ignore", "ignore", "pipe"], timeout: 15 * 60_000 });
    const bytes = await fs.readFile(BUILT);
    const dir = path.join(REPO, "src-tauri", "target", "connector-tests");
    const copy = path.join(dir, `relievo-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`);
    await fs.mkdir(dir, { recursive: true });
    for (const name of await fs.readdir(dir)) {
      const old = path.join(dir, name);
      if (old !== copy && Date.now() - (await fs.stat(old)).mtimeMs > 60 * 60_000) await fs.rm(old, { force: true });
    }
    if (!(await fs.stat(copy).then(() => true, () => false))) {
      await fs.copyFile(BUILT, `${copy}.new`);
      await fs.chmod(`${copy}.new`, 0o755);
      await fs.rename(`${copy}.new`, copy);
    }
    await fs.utimes(copy, new Date(), new Date());
    return copy;
  });

/** Builds the server's bundle (mcp/dist), as `pnpm mcp:build` does, when it is
 * older than its sources. */
export const buildBundle = (): Promise<void> =>
  alone("bundle", async () => {
    if (bundleProblem(REPO) === null) return;
    execFileSync(path.join(REPO, "node_modules", ".bin", "vite"), ["build", "--config", path.join(REPO, "mcp", "vite.config.ts")], {
      cwd: REPO,
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 5 * 60_000,
    });
  });

/** Runs `work` while no other test file of this checkout runs its `what`: they
 * run at once, and one builds while the others wait. */
async function alone<T>(what: string, work: () => Promise<T>): Promise<T> {
  const lock = path.join(os.tmpdir(), `relievo-${what}-${createHash("sha256").update(REPO).digest("hex").slice(0, 16)}`);
  for (;;) {
    try {
      await fs.writeFile(lock, String(process.pid), { flag: "wx" });
      break;
    } catch {
      // (Left by a run that was killed: its process isn't there any more.)
      const holder = Number(await fs.readFile(lock, "utf8").catch(() => ""));
      if (holder > 0 && !isRunning(holder)) await fs.rm(lock, { force: true });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await work();
  } finally {
    await fs.rm(lock, { force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface Sandbox {
  /** The temp folder holding both. */
  dir: string;
  /** The notebook: sample-workspace as committed. */
  workspace: string;
  /** The app's data folder for this test (the journal goes here). */
  appData: string;
}

export async function sandbox(): Promise<Sandbox> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-mcp-"));
  const archive = execFileSync("git", ["archive", "--format=tar", "HEAD", "sample-workspace"], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  const appData = path.join(dir, "app-data");
  await fs.mkdir(appData);
  return { dir, workspace: path.join(dir, "sample-workspace"), appData };
}
