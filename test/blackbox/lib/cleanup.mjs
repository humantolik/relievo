// What a run leaves in the person's real Library whatever HOME says, and
// how it is taken out again, at the start and at the end of every run
// (docs/DECISIONS.md): the test copy's own data, named by its bundle id
// (io.github.humantolik.relievo.blackbox, never the installed app's): its defaults domain
// and preferences file, WebKit's website data, caches, HTTP storage and
// saved window state. Exact paths built from that one id, no patterns.
//
// Nothing else is touched. The suite never uses the open panels' Go-to
// sheet (Cmd+Shift+G), which keeps what was typed in the person's
// com.apple.finder (GoToField, GoToFieldHistory), so there is nothing of
// the suite's there to take out, and that domain is never written.

import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TEST_BUNDLE_ID, forgetTestPreferences } from "./app.mjs";

/** The test copy's own folders in `home`'s Library: exact paths built from
 * TEST_BUNDLE_ID only, never a pattern, never the installed app's. */
export function testCachePaths({ home = homedir(), id = TEST_BUNDLE_ID } = {}) {
  if (id !== TEST_BUNDLE_ID) throw new Error(`only the test copy's folders are removed, not ${id}'s`);
  return ["WebKit", "Caches", "HTTPStorages"].map((d) => join(home, "Library", d, id)).concat(join(home, "Library/Saved Application State", `${id}.savedState`));
}

/** Removes the test copy's own folders in `home`'s Library (testCachePaths). */
export function forgetTestCaches({ home = homedir(), id = TEST_BUNDLE_ID } = {}) {
  for (const p of testCachePaths({ home, id })) if (existsSync(p)) rmSync(p, { recursive: true, force: true });
}

/** Everything above, at the start and at the end of a run. Never throws:
 * says what it couldn't do. */
export function cleanUpTestLeftovers(log = console.log) {
  for (const [what, fn] of [
    ["the test copy's preferences", forgetTestPreferences],
    ["the test copy's folders in Library", forgetTestCaches],
  ]) {
    try {
      fn();
    } catch (e) {
      log(`couldn't remove ${what}: ${e.message}`);
    }
  }
}
