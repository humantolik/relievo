// Downloads the public Obsidian Help vault into .cache/obsidian-help (ignored
// by git; it has no license, so it isn't copied into the repo), for the round
// trip in src/editor/specRoundTrip.browser.test.ts. Once there, every Vitest
// run on this machine includes it. It is pinned to one commit (the black-box
// tests use the same), so fixtures/spec/known-failures.json, which lists
// pages of it, means the same on every machine; a cache at another commit is
// fetched again. To move to a newer vault, change COMMIT and update the list.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

const COMMIT = "ced32050c0d9d1e1f8d3faa19a8ba8474d75a32d";
const dir = path.join(import.meta.dirname, "..", ".cache", "obsidian-help");
const at = () => {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim();
  } catch {
    return null;
  }
};
if (existsSync(dir) && at() !== COMMIT) rmSync(dir, { recursive: true, force: true });
if (!existsSync(dir)) {
  execFileSync("git", ["init", "--quiet", dir]);
  execFileSync("git", ["-C", dir, "fetch", "--quiet", "--depth", "1", "https://github.com/obsidianmd/obsidian-help", COMMIT], { stdio: "inherit" });
  execFileSync("git", ["-C", dir, "checkout", "--quiet", "FETCH_HEAD"]);
}
console.log(`Obsidian Help vault at ${dir} (${execFileSync("git", ["-C", dir, "log", "-1", "--format=%h %ad", "--date=short"]).toString().trim()})`);
