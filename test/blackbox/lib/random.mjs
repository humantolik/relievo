// Seeded random runs: user actions picked by a seeded generator from what the
// workspace holds right now, every invariant checked after each one, and a
// shrinker that cuts a failing run down to the shortest action list that still
// fails the same way. A run's actions are recorded concretely (page paths,
// names, texts), so any subset can be replayed.

import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Session } from "./session.mjs";
import { listItems, titlesFor } from "./model.mjs";
import { settle } from "./check.mjs";
import { MouseMovedByHand } from "./app.mjs";

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    weighted(entries) {
      const total = entries.reduce((s, [, w]) => s + w, 0);
      let r = next() * total;
      for (const [v, w] of entries) if ((r -= w) < 0) return v;
      return entries[entries.length - 1][0];
    },
  };
}

const NAMES = [
  "Alpha", "Beta notes", "Q3: plan", "Нова назва", "what?", "a/b", "Draft #2", " spaced ",
  "CON", "Ideas 🌿", "[x] done", "Links", "Welcome", "Brief", "Archive", "Index", "Ünïcödé", "notes.md",
];

// Only the token survives in what a paste adds, so the meaning oracle can
// take it out again (markup around it is emptied and dropped).
const PASTES = [(t) => t, (t) => `*${t}*`, (t) => `**${t}**`, (t) => `\`${t}\``];

// Picks the next action from the workspace as it is now.
// Weights per profile: "mixed" (everything a person does) and "pageops"
// (renames, moves, nesting, deletes and restores, with a few edits between).
const WEIGHTS = {
  mixed: { open: 14, type: 20, paste: 7, undo: 4, rename: 10, move: 8, newSubpage: 4, newPage: 3, delete: 6, restore: 6, outside: 6 },
  pageops: { open: 4, type: 4, paste: 0, undo: 0, rename: 24, move: 20, newSubpage: 6, newPage: 2, delete: 10, restore: 10, outside: 2 },
};

export function nextAction(r, s, i, tag, profile = "mixed") {
  const items = listItems(s.ws).filter((x) => !x.rel.startsWith("Obsidian Help/Attachments"));
  const pages = items.filter((x) => x.kind === "page").map((x) => x.rel);
  const targets = items.map((x) => x.rel);
  const token = `qz${tag}k${i}x`;
  const hasTrash = existsSync(join(s.ws, ".trash")) && readdirSync(join(s.ws, ".trash")).some((n) => !n.startsWith("."));
  // Pages near what the run already touched come up more often.
  const page = () => (s.current && r.next() < 0.5 ? s.current : r.pick(pages));
  const where = () => r.weighted([["end", 4], ["start", 2], [{ line: 1 + r.int(8) }, 4]]);
  const w = WEIGHTS[profile] || WEIGHTS.mixed;
  const op = r.weighted(Object.entries(w).map(([k, v]) => [k, k === "restore" && !hasTrash ? 0 : v]));
  switch (op) {
    case "open":
      return { op, page: r.pick(pages) };
    case "type":
      return { op, page: page(), where: where(), text: token };
    case "paste":
      return { op, page: page(), where: where(), text: r.pick(PASTES)(token), token };
    case "undo":
      return { op, page: s.current || page() };
    case "rename": {
      const n = r.pick(NAMES);
      return { op, page: page(), name: r.next() < 0.3 ? n : `${n.trim()} ${i}` };
    }
    case "move": {
      const dest = r.next() < 0.2 ? null : r.pick(targets);
      return { op, page: page(), dest };
    }
    case "newSubpage":
      return { op, page: page(), name: `Sub ${i}` };
    case "newPage":
      return { op, name: r.pick(NAMES) };
    case "delete":
      return { op, page: page() };
    case "restore":
      return { op };
    case "outside":
      return { op, page: r.next() < 0.6 && s.current ? s.current : page(), text: `Outside edit ${token}`, token };
    default:
      return { op: "open", page: r.pick(pages) };
  }
}

// Plays a run. With `actions` it replays them; otherwise it generates `count`.
export async function play({ name, fixture, seed = 1, count = 20, actions = null, obsidian = true, obsidianEveryStep = false, stopAtFirst = false, onStep, profile = "mixed" }) {
  const s = new Session(name, { fixture, obsidian });
  s.obsidianEveryStep = obsidianEveryStep;
  const done = [];
  const doneSteps = [];
  let interrupted = false;
  let error = null;
  try {
    await s.start();
    const r = rng(seed);
    const n = actions ? actions.length : count;
    for (let i = 0; i < n; i++) {
      // A conflict bar left open is answered first, as a person would.
      let a = actions ? actions[i] : nextAction(r, s, i, seed.toString(36), profile);
      if (!actions && (await s.app.conflictBar())) a = { op: "conflict", choose: r.next() < 0.5 ? "Keep mine" : "Use the other version" };
      const res = await s.act(a);
      if (!res.skipped) {
        done.push(a);
        doneSteps.push(s.step);
      }
      onStep?.(i, a, res);
      if (stopAtFirst && res.findings?.length) break;
      if (!s.app.alive()) break;
    }
  } catch (e) {
    if (e instanceof MouseMovedByHand) interrupted = true;
    else error = e;
  }
  let quit = { exited: true };
  try {
    quit = await s.app?.quit();
    if (s.app?.pid) {
      await settle(s.ws, { quiet: 800 });
      const pending = new Set([...s.checker.tokens.values()].map((t) => t.page));
      await s.checker.check({ op: "quit", n: ++s.step }, { mayChange: pending });
    }
  } catch (e) {
    s.app?.kill();
    error = error || e;
  } finally {
    s.obsidian?.stop();
  }
  if (quit?.stuck) s.checker.findings.push({ step: { op: "quit" }, harm: "stuck", what: "the app didn't quit on Cmd+Q within 15 s" });
  try {
    writeFileSync(join(s.root, "findings.json"), JSON.stringify(s.checker.findings, null, 2));
    writeFileSync(join(s.root, "actions.json"), JSON.stringify(done, null, 2));
  } catch {}
  return { session: s, findings: s.checker.findings, actions: done, steps: doneSteps, interrupted, error };
}

// A finding's kind, without the run-specific parts (tokens, numbers, paths).
export function signature(f) {
  return `${f.harm}|${f.step?.op}|${f.what.replace(/"[^"]*"/g, '""').replace(/qz\w+/g, "T").replace(/\d+/g, "N")}`;
}

// Shrinking: most failures come from the last few actions, so first find the
// shortest suffix that still fails (1, 2, 4, … actions before the failing
// one), then delta-debug inside it. Each try is a fresh session.
export async function shrink({ name, fixture, actions, sig, budget = 40, log = () => {}, obsidian = true }) {
  let tries = 0;
  const fails = async (list) => {
    tries++;
    const res = await play({ name: `${name}-shrink${tries}`, fixture, actions: list, obsidian });
    if (res.interrupted) throw new MouseMovedByHand();
    const ok = res.findings.some((f) => signature(f) === sig);
    log(`shrink try ${tries}: ${list.length} actions -> ${ok ? "still fails" : "passes"}`);
    return ok;
  };
  let best = actions;
  for (let k = 1; k < actions.length && tries < budget; k *= 2) {
    const suffix = actions.slice(actions.length - k);
    if (await fails(suffix)) {
      best = suffix;
      break;
    }
  }
  let n = 2;
  while (best.length > 1 && tries < budget) {
    const chunk = Math.ceil(best.length / n);
    let reduced = false;
    for (let i = 0; i < best.length && tries < budget; i += chunk) {
      const candidate = best.slice(0, i).concat(best.slice(i + chunk));
      if (candidate.length && (await fails(candidate))) {
        best = candidate;
        n = Math.max(n - 1, 2);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (chunk === 1) break;
      n = Math.min(best.length, n * 2);
    }
  }
  return { actions: best, tries };
}

export { titlesFor };
