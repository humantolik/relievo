// A file changed outside while its page is open (FORMAT "Sync & safety":
// external edits are reloaded without losing unsaved work; HANDOFF: they are
// noticed when the app saves). The other program here is the test itself,
// writing, deleting or renaming files the way Finder or Obsidian would; its
// change becomes the new baseline, and the oracles judge what the app does
// after it: nothing typed and nothing written outside may be lost (the
// text tokens), no other page may change, and real Obsidian must still find
// every link.

import { test } from "vitest";
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { story, assert, bbTest } from "./lib/story.mjs";
import { settle } from "./lib/check.mjs";
import { snapshot } from "./lib/snapshot.mjs";

const read = (s, rel) => readFileSync(join(s.ws, rel), "utf8");
const trashEvents = (s) => (existsSync(join(s.ws, ".trash")) ? readdirSync(join(s.ws, ".trash")).filter((n) => !n.startsWith(".")) : []);
const trashCopy = (s, kind, rel) => {
  const ev = trashEvents(s).filter((e) => e.endsWith(` ${kind}`));
  return ev.map((e) => join(s.ws, ".trash", e, rel)).filter(existsSync).map((f) => readFileSync(f, "utf8"));
};

const FILES = {
  "Note.md": "A note with some text.\n\nA second paragraph.\n",
  "Other.md": "Another page.\n",
  "Linker.md": "Linker links [Target](./Target.md) here.\n",
  "Target.md": "The target page.\n",
};

// Another program changed the workspace (the test did it): its change is
// the new baseline for the bytes and meaning oracles and for Obsidian's
// links. `add`: text it wrote, owed to the workspace from now on;
// `forget`: text it removed (not the app's doing).
async function byAnotherProgram(s, what, fn, { add = [], forget = [] } = {}) {
  fn();
  s.log(`another program: ${what}`);
  for (const t of forget) s.checker.tokens.delete(t);
  for (const [t, page] of add) s.checker.addToken(t, page);
  s.checker.snap = snapshot(s.ws);
  s.checker.prevTexts = s.checker.texts(s.checker.snap);
  if (s.obsidian) {
    await s.obsidian.sync(s.ws);
    s.checker.links = await s.obsidian.links();
  }
}

// Types at the end of the open page (whose file may be gone, so not through
// act()); the text is owed to the workspace once the page shows it.
async function typeShown(s, page, token, { caret = true } = {}) {
  if (caret) await s.app.typeAt("end", token);
  else await s.app.type(token);
  for (let i = 0; i < 12; i++) {
    await sleep(150);
    if ((await s.app.editorText())?.includes(token)) {
      s.checker.addToken(token, page);
      return true;
    }
  }
  return false;
}

// What the window says now (bars, alerts, dialogs), for the log and the report.
async function onScreen(s) {
  const bar = await s.app.conflictBar();
  const d = await s.app.dialog();
  return { bar: bar?.text ?? null, dialog: d ? (await import("./lib/driver.mjs")).textOf(d) : null, messages: await s.app.messages() };
}

// Leaves the page for another one, as a person would. If the app refuses
// (a page it can't save), the answer that keeps what was typed is taken,
// and the refusal is logged for the report.
async function leaveFor(s, title, rel) {
  try {
    await s.app.openPage([title]);
  } catch (e) {
    const screen = await onScreen(s);
    s.log(`opening ${title} didn't finish (${e.message}):`, screen);
    const chose = await s.app.keepMyEdits();
    s.log(`answered: ${chose ?? "nothing offered keeping my edits"}`);
    if (!chose) throw e;
    await s.app.openPage([title]);
  }
  s.current = rel;
}

// Quits with Cmd+Q; if the app refuses, keeps the edits the way it offers.
async function quitKeeping(s) {
  await s.app.key("q", ["cmd"]);
  for (let i = 0; i < 30 && s.app.alive(); i++) await sleep(100);
  if (!s.app.alive()) return;
  const screen = await onScreen(s);
  s.log("Cmd+Q didn't quit at once:", screen);
  const chose = await s.app.keepMyEdits();
  s.log(`answered: ${chose ?? "nothing"}`);
  for (let i = 0; i < 100 && s.app.alive(); i++) await sleep(100);
}

bbTest(test, "a file changed outside between two bursts of typing: nothing typed or written outside is lost, Keep mine sets the other version aside", async () => {
  await story("outside-while-typing", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Note.md" });
    // The first burst, and at once (its save may still be pending) the other program's write.
    const first = await typeShown(s, "Note.md", "qzwa1x");
    await byAnotherProgram(s, "append to Note.md", () => appendFileSync(join(s.ws, "Note.md"), "\nqzwo1x from another program.\n"), { add: [["qzwo1x", "Note.md"]] });
    const second = await typeShown(s, "Note.md", "qzwa2x", { caret: false });
    assert(first && second, "the typed text doesn't show", "stuck");
    await settle(s.ws);
    const screen = await onScreen(s);
    s.log("after typing around the outside change:", screen);
    await s.checker.check({ op: "type around an outside change", n: ++s.step }, { mayChange: new Set(["Note.md"]) });
    if (screen.bar) {
      await s.act({ op: "conflict", choose: "Keep mine" });
      const page = read(s, "Note.md");
      assert(page.includes("qzwa1x") && page.includes("qzwa2x"), `Keep mine: the page doesn't hold both bursts of typing:\n${page}`, "loses data");
      const other = trashCopy(s, "outside version", "Note.md");
      assert(other.some((t) => t.includes("qzwo1x")), `Keep mine: no outside version in .trash/ holds the other program's text (${trashEvents(s).join(", ")})`, "loses data");
    } else {
      // No question asked: then the page must hold all three.
      const page = read(s, "Note.md");
      assert(["qzwa1x", "qzwa2x", "qzwo1x"].every((t) => page.includes(t)), `no "changed outside" bar, and the page doesn't hold everything:\n${page}`, "loses data");
    }
  });
});

bbTest(test, "a file changed outside twice: each Keep mine or Use the other version sets the right text aside", async () => {
  await story("outside-twice", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Note.md" });
    await s.act({ op: "outside", page: "Note.md", text: "qzt1ox first outside write" , token: "qzt1ox" });
    await sleep(400);
    await s.act({ op: "outside", page: "Note.md", text: "qzt2ox second outside write", token: "qzt2ox" });
    await s.act({ op: "type", page: "Note.md", where: "end", text: "qzt1mx" });
    assert(await s.app.conflictBar(), "no 'changed outside' bar after typing into a page changed twice on disk", "loses data");
    await s.act({ op: "conflict", choose: "Keep mine" });
    const kept = trashCopy(s, "outside version", "Note.md");
    assert(kept.some((t) => t.includes("qzt1ox") && t.includes("qzt2ox")), `the outside version in .trash/ doesn't hold both outside writes (${kept.length} copies)`, "loses data");
    assert(read(s, "Note.md").includes("qzt1mx"), "Keep mine: my text isn't in the page", "loses data");
    // A third write, after the first answer, and another edit.
    await s.act({ op: "outside", page: "Note.md", text: "qzt3ox third outside write", token: "qzt3ox" });
    await s.act({ op: "type", page: "Note.md", where: "end", text: "qzt2mx" });
    assert(await s.app.conflictBar(), "no 'changed outside' bar the second time", "loses data");
    await s.act({ op: "conflict", choose: "Use the other version" });
    const page = read(s, "Note.md");
    assert(page.includes("qzt3ox") && page.includes("qzt1mx"), `Use the other version: the page isn't the version on disk:\n${page}`, "loses data");
    const mine = trashCopy(s, "unsaved edits", "Note.md");
    assert(mine.some((t) => t.includes("qzt2mx")), `the unsaved edits in .trash/ don't hold the second edit (${trashEvents(s).join(", ")})`, "loses data");
    const shown = await s.app.editorText();
    assert(shown?.includes("qzt3ox") && !shown.includes("qzt2mx"), "the page on screen isn't the other version after Use the other version", "changes meaning");
  });
});

bbTest(test, "a page deleted outside while it's open, then typed in: what was typed is kept, nothing else changes", async () => {
  await story("outside-deleted", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Note.md" });
    await s.act({ op: "type", page: "Note.md", where: "end", text: "qzdl1x" });
    await byAnotherProgram(s, "delete Note.md", () => rmSync(join(s.ws, "Note.md")), { forget: ["qzdl1x"] });
    const shown = await typeShown(s, "Note.md", "qzdl2x");
    await settle(s.ws);
    const screen = await onScreen(s);
    s.log("typed into a page deleted outside:", { shown, ...screen, recreated: existsSync(join(s.ws, "Note.md")) });
    await s.checker.check({ op: "type into a page deleted outside", n: ++s.step }, { mayChange: new Set(["Note.md"]), created: true });
    assert(shown, "typing into the page deleted outside showed nothing", "stuck");
    // Another page, then quitting: the typed text must still be somewhere
    // (the page made again, .trash/, or a recovery copy in the app's data).
    await leaveFor(s, "Other", "Other.md");
    await settle(s.ws);
    s.log("after switching away:", { ...(await onScreen(s)), recreated: existsSync(join(s.ws, "Note.md")) });
    await s.checker.check({ op: "switch away from the deleted page", n: ++s.step }, { mayChange: new Set(["Note.md"]), created: true });
    await quitKeeping(s);
    await settle(s.ws, { quiet: 800 });
    await s.checker.check({ op: "quit after the deleted page", n: ++s.step }, { mayChange: new Set(["Note.md"]), created: true });
  });
});

bbTest(test, "a page renamed outside while it's open, then typed in: what was typed is kept, the renamed file keeps its text", async () => {
  await story("outside-renamed", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Note.md" });
    await s.act({ op: "type", page: "Note.md", where: "end", text: "qzrn1x" });
    await byAnotherProgram(s, "rename Note.md to Renamed elsewhere.md", () => renameSync(join(s.ws, "Note.md"), join(s.ws, "Renamed elsewhere.md")));
    const shown = await typeShown(s, "Note.md", "qzrn2x");
    await settle(s.ws);
    const screen = await onScreen(s);
    s.log("typed into a page renamed outside:", { shown, ...screen, recreated: existsSync(join(s.ws, "Note.md")) });
    // "Renamed elsewhere.md" may change only by gaining what was typed.
    await s.checker.check({ op: "type into a page renamed outside", n: ++s.step }, { mayChange: new Set(["Note.md", "Renamed elsewhere.md"]), created: true });
    assert(shown, "typing into the page renamed outside showed nothing", "stuck");
    assert(read(s, "Renamed elsewhere.md").includes("qzrn1x"), "the file renamed outside lost its text", "loses data");
    await leaveFor(s, "Other", "Other.md");
    await settle(s.ws);
    s.log("after switching away:", { ...(await onScreen(s)), recreated: existsSync(join(s.ws, "Note.md")), files: readdirSync(s.ws) });
    await s.checker.check({ op: "switch away from the renamed page", n: ++s.step }, { mayChange: new Set(["Note.md", "Renamed elsewhere.md"]), created: true });
    await quitKeeping(s);
    await settle(s.ws, { quiet: 800 });
    await s.checker.check({ op: "quit after the renamed page", n: ++s.step }, { mayChange: new Set(["Note.md", "Renamed elsewhere.md"]), created: true });
  });
});

bbTest(test, "a page that links to the open page is changed outside, then the open page is renamed: the outside text stays and every link follows", async () => {
  await story("outside-linker-rename", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Linker.md" });
    await s.act({ op: "open", page: "Target.md" });
    await byAnotherProgram(
      s,
      "add text and two more links to Linker.md",
      () => appendFileSync(join(s.ws, "Linker.md"), "\nqzlk1x added outside, with [again](./Target.md) and [[Target]].\n"),
      { add: [["qzlk1x", "Linker.md"]] },
    );
    await s.act({ op: "rename", page: "Target.md", name: "Target moved" });
    const linker = read(s, "Linker.md");
    assert(linker.includes("qzlk1x"), `the rename rewrote Linker.md from an old copy: the text added outside is gone:\n${linker}`, "loses data");
    assert(!linker.includes("](./Target.md)"), `Linker.md still links ./Target.md:\n${linker}`, "breaks links");
    await s.act({ op: "open", page: "Linker.md" });
    const shown = await s.app.editorText();
    assert(shown?.includes("qzlk1x"), "Linker shows its old text, without what was added outside", "hides data");
  });
});

bbTest(test, "the open page is changed outside, then a page it links to is renamed, then I type in it: nothing written outside is lost, its links follow", async () => {
  await story("outside-open-linker-rename", { files: FILES }, async (s) => {
    await s.act({ op: "open", page: "Target.md" });
    await s.act({ op: "open", page: "Linker.md" });
    await byAnotherProgram(
      s,
      "add text and a link to the open Linker.md",
      () => appendFileSync(join(s.ws, "Linker.md"), "\nqzlk2x added outside, with [again](./Target.md).\n"),
      { add: [["qzlk2x", "Linker.md"]] },
    );
    await s.act({ op: "rename", page: "Target.md", name: "Target moved" });
    assert(read(s, "Linker.md").includes("qzlk2x"), "the rename lost the text added outside to Linker.md", "loses data");
    const r = await s.act({ op: "type", page: "Linker.md", where: "end", text: "qzlk3x" });
    const screen = await onScreen(s);
    s.log("typed into Linker after the rename:", screen);
    if (screen.bar) await s.act({ op: "conflict", choose: "Keep mine" });
    const linker = read(s, "Linker.md");
    assert(linker.includes("qzlk3x"), `my text isn't in Linker.md:\n${linker}`, "loses data");
    assert(!/\]\(\.\/Target\.md\)/.test(linker), `Linker.md links ./Target.md again (an old copy was saved over the rename):\n${linker}`, "breaks links");
    void r;
  });
});
