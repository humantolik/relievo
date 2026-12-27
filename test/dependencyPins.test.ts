// The editor's fixes rely on Milkdown's, ProseMirror's and micromark's
// internals (CLAUDE.md lessons; gap check 2026-11-17, item 10e), so those
// packages are pinned to exact versions: a range would let one `pnpm add` or
// `pnpm update` move them under the round-trip tests' feet.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";

const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string>>;
const workspace = parse(readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8")) as { overrides?: Record<string, string> };
const lock = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");

const pinned = (name: string) => /^@milkdown\/|^prosemirror-|^micromark/.test(name);
const exact = /^\d+\.\d+\.\d+$/;

test("Milkdown and micromark are direct dependencies at exact versions", () => {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const ranged = Object.entries(deps).filter(([name, version]) => pinned(name) && !exact.test(version));
  expect(ranged).toEqual([]);
  expect(Object.keys(deps).filter(pinned).length).toBeGreaterThanOrEqual(4);
});

test("every Milkdown, ProseMirror and micromark package in the lockfile is pinned by an override at its locked version", () => {
  const locked = new Map<string, Set<string>>();
  for (const m of lock.matchAll(/^ {2}'?((?:@milkdown\/[a-z-]+)|(?:prosemirror-[a-z-]+)|(?:micromark[a-z-]*))@(\d[^'():]*)/gm)) {
    locked.set(m[1], (locked.get(m[1]) ?? new Set()).add(m[2]));
  }
  expect(locked.size).toBeGreaterThan(20);
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const problems: string[] = [];
  for (const [name, versions] of locked) {
    if (versions.size !== 1) problems.push(`${name}: locked at ${[...versions].join(", ")}`);
    const want = deps[name] ?? workspace.overrides?.[name];
    if (want !== [...versions][0]) problems.push(`${name}: locked ${[...versions][0]}, pinned ${want ?? "nowhere"}`);
  }
  expect(problems).toEqual([]);
});
