// Helpers for the user stories: run a story in its own session and fail with
// every finding (the action, the harm, what changed on disk or in Obsidian).

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Session } from "./session.mjs";
import { settle } from "./check.mjs";
import { MouseMovedByHand } from "./app.mjs";
import { interrupted } from "../../e2e/hands-off.mjs";
import { isEntry, KNOWN } from "../known.mjs";

/** Written when a test sees the mouse moved by hand: the rest of the suite
 * is skipped, as the owner's rule says (stop, say so, run again after a new
 * warning). global-setup.mjs removes it before a run. */
export const INTERRUPTED = join(tmpdir(), "relievo-blackbox-interrupted");

// The app did something wrong (as opposed to the harness failing).
export class AppFailure extends Error {
  constructor(findings, message) {
    super(message || describeFindings(findings));
    this.name = "AppFailure";
    this.findings = findings;
  }
}

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
export const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "sample-workspace");

export function describeFindings(findings) {
  return findings
    .map((f) => {
      const step = f.step ? `#${f.step.n} ${JSON.stringify({ ...f.step, n: undefined })}` : "";
      const detail = f.detail === undefined || f.detail === "" ? "" : `\n      ${JSON.stringify(f.detail).slice(0, 700)}`;
      return `  - [${f.harm}] ${f.what}  (${step})${detail}`;
    })
    .join("\n");
}

// Runs body(s) in a fresh session; throws with every finding at the end.
// ignore: findings to leave out (predicate), for stories about one thing.
export async function story(name, opts, body, { ignore = () => false } = {}) {
  const s = new Session(name, opts);
  let harness = null;
  const extra = [];
  try {
    await s.start(opts.start);
    await body(s);
  } catch (e) {
    if (e instanceof AppFailure) extra.push(...e.findings);
    else harness = e;
  }
  let quit = { exited: true };
  try {
    try {
      quit = await s.app?.quit();
    } catch (e) {
      s.app?.kill();
      if (!harness) harness = e;
    }
    if (s.app?.pid && s.checker && !(harness instanceof MouseMovedByHand)) {
      await settle(s.ws, { quiet: 800 });
      const pending = new Set([...s.checker.tokens.values()].map((t) => t.page));
      await s.checker.check({ op: "quit", n: ++s.step }, { mayChange: pending });
    }
  } finally {
    s.obsidian?.stop();
  }
  writeFileSync(join(s.root, "findings.json"), JSON.stringify([...s.checker.findings, ...extra], null, 2));
  if (harness) throw Object.assign(harness, { message: `${harness.message}\n  (run folder: ${s.root})` });
  const found = [...s.checker.findings, ...extra].filter((f) => !ignore(f));
  if (quit?.stuck) found.push({ harm: "stuck", what: "the app didn't quit on Cmd+Q within 15 s" });
  if (found.length) throw new AppFailure(found, `${found.length} finding(s) in "${name}" (run folder: ${s.root}):\n${describeFindings(found)}`);
  // Nothing to look at: the run folder goes (a mixed-vault run is ~70 MB).
  // BLACKBOX_KEEP=1 keeps it (its log.txt says what the app showed).
  if (!s.checker?.findings.length && !extra.length && !process.env.BLACKBOX_KEEP) rmSync(s.root, { recursive: true, force: true });
  return s;
}

// A failed expectation about the app (not about the harness).
export function assert(cond, message, harm = "changes meaning") {
  if (!cond) throw new AppFailure([{ harm, what: message }]);
}

// A test for the suite: an interrupted run (the mouse moved by hand) is
// skipped and said out loud; a known app failure (known: { entry, match })
// passes only while the app still fails that way, and fails loudly once it
// doesn't; a harness error always fails.
//
// An expected failure passes only when every finding is that entry: a
// finding the oracles made after an action must be the entry by its
// recogniser in known.mjs, and any other finding (a story's own assertion,
// or every finding of an entry with no recogniser) must match the entry's
// pattern. A finding of any other kind (data lost, an action that couldn't
// finish) fails the test, so a known entry can't hide a new one.
export function bbTest(test, name, fn, known = null) {
  const title = known ? `${name} [expected failure: ${known.entry}]` : name;
  test(title, async (ctx) => {
    if (existsSync(INTERRUPTED)) {
      ctx.skip();
      return;
    }
    let err = null;
    try {
      await fn();
    } catch (e) {
      err = e;
    }
    // A story that can't be run on this Mac (say, an Apple event it may not
    // send without a consent prompt) is skipped, and says why: never a pass.
    if (err?.untestable) {
      console.log(`skipped "${title}": ${err.message}`);
      ctx.skip();
      return;
    }
    if (err instanceof MouseMovedByHand || err?.interrupted) {
      writeFileSync(INTERRUPTED, `${title}\n`);
      interrupted();
      ctx.skip();
      return;
    }
    if (!known) {
      if (err) throw err;
      return;
    }
    if (!err) throw new Error(`${known.entry} passes now: the app no longer fails this way; take it out of the expected failures`);
    if (!(err instanceof AppFailure)) throw err;
    const recognised = KNOWN.some((k) => k.entry === known.entry);
    const other = err.findings.filter((f) =>
      recognised && f.step ? !isEntry(f, known.entry, err.findings) : !known.match.test(`${f.harm}: ${f.what}`),
    );
    if (other.length) throw new Error(`expected only ${known.entry} (${known.match}), got more:\n${describeFindings(other)}\n\nAll of it:\n${err.message}`);
  });
}

