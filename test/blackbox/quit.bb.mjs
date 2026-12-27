// Quit paths other than Cmd+Q (stories.bb.mjs has that one): the Dock
// menu's Quit and logout. Both reach the app as the quit Apple event; the
// driver sends it to the test copy's process only (never by name, never to
// the installed app), and for logout with the reason loginwindow adds
// ("why?" = rlgo, "really log out"). Where this Mac won't let the driver
// send the event without a consent prompt, the Dock's Quit is stood in for
// by NSRunningApplication's terminate, the standard quit request; that it
// is what the Dock sends is an assumption (no run clicked the Dock), so the
// titles say "the standard quit request". Nobody is logged out: the event goes
// to that one process. FORMAT: unsaved edits the app couldn't write are kept
// outside the workspace, in its own data folder; the token oracle looks in
// the workspace, .trash/ and that folder (inside the throwaway HOME).
// And the end nothing can catch: the app killed (SIGKILL) right after
// typing, as a crash or a power loss would end it.

import { test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { story, assert, bbTest } from "./lib/story.mjs";
import { settle } from "./lib/check.mjs";
import { snapshot } from "./lib/snapshot.mjs";
import { textOf } from "./lib/driver.mjs";

const FILES = { "Note.md": "A note with some text.\n", "Other.md": "Another page.\n" };
const read = (s, rel) => readFileSync(join(s.ws, rel), "utf8");

// Types at the end of the page and waits until the page shows it: what a
// person sees before reaching for the Dock.
async function typeSeen(s, page, token) {
  await s.app.typeAt("end", token);
  for (let i = 0; i < 20; i++) {
    if ((await s.app.editorText())?.includes(token)) {
      s.checker.addToken(token, page);
      return;
    }
    await sleep(100);
  }
  throw new Error(`the page doesn't show ${token}`);
}

class CantSend extends Error {
  untestable = true;
}

// The story ran, but not the part it is for: a skip that says why, never a pass.
class NotExercised extends Error {
  untestable = true;
}

// The Dock's Quit: the quit Apple event; if this Mac would ask before
// letting the driver send one, NSRunningApplication's terminate (the
// standard quit request, taken to be what the Dock sends). Logout: only the
// event with its reason will do.
async function quitBySystem(s, reason) {
  let q = await s.app.quitEvent(reason);
  if (!q.sent && !reason) {
    s.log(`the quit Apple event needs consent here (code ${q.code}): NSRunningApplication terminate instead`);
    const t = await s.app.ax.send({ op: "terminate", pid: s.app.pid });
    if (!t.ok) throw new CantSend(`neither the quit Apple event (code ${q.code}) nor terminate could be sent`);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && s.app.alive()) await sleep(100);
    q = { sent: true, exited: !s.app.alive(), via: "terminate" };
  }
  if (!q.sent) throw new CantSend(`this Mac won't let the driver send the quit Apple event with the logout reason without a consent prompt (code ${q.code})`);
  s.log(`quit${q.via ? ` (${q.via})` : " Apple event"}${reason ? ` (why? = ${reason})` : ""}: ${q.exited ? "the app quit" : "the app is still running after 15 s"}`);
  if (!q.exited) {
    // Refused, as for a page it can't save: what does it offer?
    const d = await s.app.dialog();
    const bar = await s.app.conflictBar();
    s.log("the app is still running; on screen:", { dialog: d ? textOf(d) : null, bar: bar?.text ?? null, messages: await s.app.messages() });
    const chose = await s.app.keepMyEdits();
    s.log(`answered: ${chose ?? "nothing offered keeping my edits"}`);
    if (chose) {
      for (let i = 0; i < 100 && s.app.alive(); i++) await sleep(100);
      q.exited = !s.app.alive();
      q.refusedWith = chose;
    }
  }
  return q;
}

// After the quit: every token on disk or in the app's data; then the app
// is started again on the same HOME, and the page (or a recovery offer)
// must show what was typed. True when the page held every token at once.
async function afterQuit(s, step, page, tokens) {
  await settle(s.ws, { quiet: 800 });
  await s.checker.check({ op: step, n: ++s.step }, { mayChange: new Set([page]) });
  const inPage = tokens.filter((t) => read(s, page).includes(t));
  s.log(`after ${step}: in the page ${JSON.stringify(inPage)} of ${JSON.stringify(tokens)}`);
  if (inPage.length === tokens.length) return true;
  await s.app.launch();
  await sleep(1500);
  const d = await s.app.dialog();
  const offer = d ? textOf(d) : (await s.app.messages()).join(" | ");
  s.log("after starting again:", offer);
  if (d) await s.app.cancelDialog();
  await s.app.openPage([page.replace(/\.md$/, "")]);
  const shown = (await s.app.editorText()) ?? "";
  const missing = tokens.filter((t) => !shown.includes(t) && !offer.includes(t));
  assert(
    missing.length === 0 || /recover|unsaved|restore/i.test(offer),
    `after ${step}, ${JSON.stringify(missing)} typed before it isn't in the page and nothing offers it back (on screen: ${offer || "nothing"})`,
    "loses data",
  );
  return false;
}

// The app's own answer to the quit request should take well under the 10 s
// it gives the page (a save is a fraction of a second): a quit that takes
// that long means the page never answered, and its edits were only kept as
// recovery copies.
const QUICK_QUIT_MS = 5000;

function quitStory(title, name, { reason = null, pauseMs = 0, known = null }) {
  bbTest(test, title, async () => {
    {
      await story(name, { files: FILES, obsidian: false }, async (s) => {
        await s.act({ op: "open", page: "Note.md" });
        await typeSeen(s, "Note.md", `qz${name.replace(/\W/g, "")}x`);
        if (pauseMs) await sleep(pauseMs);
        const sent = Date.now();
        const q = await quitBySystem(s, reason);
        const took = Date.now() - sent;
        assert(q.exited, `the app didn't quit on the ${reason ? "logout" : "Dock's"} quit within 15 s`, "stuck");
        const step = reason ? "logout" : "Dock quit";
        const saved = await afterQuit(s, step, "Note.md", [...s.checker.tokens.keys()]);
        // Since BB-13 the quit waits for the page to save: a recovery copy
        // alone (what a crash leaves) means the app didn't wait.
        assert(saved, `after ${step}, what was typed isn't in Note.md: the app didn't wait for the page to save`, "loses data");
        assert(took < QUICK_QUIT_MS, `the ${step} took ${took} ms: the page didn't answer, the app quit at its time limit`, "stuck");
      });
    }
  }, known);
}

// BB-13, found 2026-12-01: the quit request ~0.1 s after the text showed
// lost it (not in the page, no recovery copy, nothing offered after starting
// again), where Cmd+Q at once kept it (stories.bb.mjs). Fixed on branch
// bb13-quit-save: the system's quit request waits for the page to save,
// and every unsaved edit has a recovery copy at once.
quitStory("the standard quit request (the Dock's Quit) as soon as the typed text shows: it's kept", "dock-quit-at-once", {});
quitStory("the standard quit request (the Dock's Quit) a second after typing: it's saved", "dock-quit-1s", { pauseMs: 1000 });
quitStory("logout as soon as the typed text shows: it's kept", "logout-at-once", { reason: "rlgo" });
quitStory("logout a second after typing: it's saved", "logout-1s", { reason: "rlgo", pauseMs: 1000 });

// Judged by the token oracle only (the page, .trash/ or the app's data
// folder); it doesn't start the app again to see a recovery offer.
bbTest(test, "the standard quit request (the Dock's Quit) while the 'changed outside' bar holds my edits: what I typed and what was written outside are both still on disk", async () => {
  {
    await story("dock-quit-conflict", { files: FILES, obsidian: false }, async (s) => {
      await s.act({ op: "open", page: "Note.md" });
      await s.act({ op: "outside", page: "Note.md", text: "qzdqox written outside", token: "qzdqox" });
      await s.act({ op: "type", page: "Note.md", where: "end", text: "qzdqmx" });
      assert(await s.app.conflictBar(), "no 'changed outside' bar after typing into a page changed on disk", "loses data");
      const q = await quitBySystem(s, null);
      assert(q.exited, "the app didn't quit on the Dock's quit within 15 s", "stuck");
      await settle(s.ws, { quiet: 800 });
      // Both sides must be somewhere: the outside text in the page, my text
      // in the page, .trash/ or the app's data folder.
      await s.checker.check({ op: "Dock quit with the bar", n: ++s.step }, { mayChange: new Set(["Note.md"]) });
      s.log("app data after the quit:", [...snapshot(join(s.home, "Library"), { hash: false }).keys()].filter((k) => !/WebKit|Caches|Saved Application State|HTTPStorages|Cookies/.test(k)));
    });
  }
});

// The end nothing can catch (BB-13's other half): the app is killed as soon
// as the typed text shows, as a crash or a power loss would end it. What was
// typed must be on disk (the page, or its recovery copy in the app's data
// folder), offered when the app starts again, and Restore must put it into
// the page. (A kill within a few milliseconds of the last key could still
// miss that key: its copy is written on its way to the disk; reading the
// page's text back through the accessibility tree takes longer than that.)
bbTest(test, "the app is killed as soon as the typed text shows: it's offered when the app starts again", async () => {
  {
    await story("crash-at-once", { files: FILES, obsidian: false }, async (s) => {
      await s.act({ op: "open", page: "Note.md" });
      const token = "qzcrashatoncex";
      await typeSeen(s, "Note.md", token);
      s.app.kill();
      for (let i = 0; i < 50 && s.app.alive(); i++) await sleep(100);
      assert(!s.app.alive(), "the app is still running 5 s after SIGKILL", "stuck");
      await settle(s.ws, { quiet: 800 });
      // On disk somewhere: the page, .trash/ or the app's data folder.
      await s.checker.check({ op: "crash", n: ++s.step }, { mayChange: new Set(["Note.md"]) });
      if (read(s, "Note.md").includes(token)) {
        // The autosave beat the kill (reading the page back was slow): the
        // copy, the offer after a restart and Restore weren't exercised.
        s.log("the page was saved before the kill: its recovery copy wasn't needed this time");
        if (s.checker.findings.length === 0) {
          throw new NotExercised("the page was saved before the kill, so its recovery copy, the offer after a restart and Restore weren't exercised; run it again");
        }
        return;
      }
      s.log("app data after the kill:", [...snapshot(join(s.home, "Library"), { hash: false }).keys()].filter((k) => /recovery/.test(k)));
      await s.app.launch();
      await sleep(1500);
      const offer = (await s.app.messages()).join(" | ");
      s.log("after starting again:", offer);
      assert(/recovery cop/i.test(offer) && /\bNote\b/.test(offer), `after the kill, "${token}" typed before it isn't offered back (on screen: ${offer || "nothing"})`, "loses data");
      await s.app.pressButton("Restore");
      await settle(s.ws);
      assert(read(s, "Note.md").includes(token), `Restore didn't put "${token}" into Note.md:\n${read(s, "Note.md")}`, "loses data");
    });
  }
});
