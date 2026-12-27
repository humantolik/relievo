// Drives the release build of Relievo the way a person can: what the
// accessibility tree shows (buttons, rows, dialogs, the text area), the
// keyboard, and, where a list needs it, the real mouse. No debug hooks, no
// environment variables the app reads for testing, no Tauri commands.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findAll, label, textOf, center } from "./driver.mjs";
import { displayTitle } from "./model.mjs";
import { pickInPanel } from "./panel.mjs";
import { biggest, describeSeen, sheetProblem } from "../../panelSheet.ts";

export const APP_PATH = process.env.RELIEVO_BLACKBOX_APP || "";

/** The bundle id of the copy the tests launch. Never the installed app's
 * (`io.github.humantolik.relievo`): macOS keeps an app's own preferences (the folder
 * panel's last folder, window sizes) under its bundle id in the person's real
 * Library, whatever HOME says, so a test copy with the installed app's id
 * wrote into the owner's preferences, and its folder panel could start in
 * the owner's notes. */
export const TEST_BUNDLE_ID = "io.github.humantolik.relievo.blackbox";
const INSTALLED = "/Applications/Relievo.app";
const COPIES = join(realpathSync(tmpdir()), "relievo-blackbox-apps");

/** The build named by APP_PATH: an absolute path to a .app that isn't the installed one. */
function checkedBuild(path) {
  if (!isAbsolute(path)) throw new Error(`RELIEVO_BLACKBOX_APP must be an absolute path to a release copy: ${path}`);
  if (!existsSync(join(path, "Contents/MacOS/relievo")))
    throw new Error(`no app at ${path}: build a release copy and set RELIEVO_BLACKBOX_APP to its .app (never /Applications)`);
  const real = realpathSync(path);
  const installed = existsSync(INSTALLED) ? realpathSync(INSTALLED) : null;
  if (/^(\/System\/Volumes\/Data)?\/Applications\//.test(real) || real === installed)
    throw new Error("never drive the installed Relievo.app");
  return real;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let testCopy = null;
/** This process's own copy of the build, in the temp folder, with the test
 * bundle id and an ad-hoc signature (the id is part of what's signed). */
export function testApp() {
  if (testCopy && existsSync(testCopy)) return testCopy;
  const source = checkedBuild(APP_PATH);
  execFileSync("mkdir", ["-p", COPIES]);
  const dir = mkdtempSync(join(COPIES, "copy-"));
  const copy = join(dir, "Relievo.app");
  execFileSync("ditto", [source, copy]);
  execFileSync("plutil", ["-replace", "CFBundleIdentifier", "-string", TEST_BUNDLE_ID, join(copy, "Contents/Info.plist")]);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", copy], { stdio: "ignore" });
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  testCopy = copy;
  return copy;
}

/** Removes the test copy's own preferences, which macOS keeps in the real
 * Library (`defaults delete` leaves an empty file behind). */
export function forgetTestPreferences() {
  spawnSync("defaults", ["delete", TEST_BUNDLE_ID], { stdio: "ignore" });
  rmSync(join(homedir(), "Library/Preferences", `${TEST_BUNDLE_ID}.plist`), { force: true });
}

/** Where the app keeps its settings under `home`. Tauri names the folder
 * after the identifier built into the binary (io.github.humantolik.relievo), not the
 * copy's Info.plist id, and finds it under HOME, which is the session's
 * throwaway one. */
export const settingsFile = (home) => join(home, "Library/Application Support/io.github.humantolik.relievo/settings.json");

const inside = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

/** What the sidebar's top level may show for `folder`: each page's title
 * (FORMAT: `title:` or the file name) and file name, and each folder's
 * name. Generous on purpose: it only has to tell another workspace apart. */
export function topLevelTitles(folder) {
  const out = new Set();
  const add = (t) => out.add(t.normalize("NFC"));
  for (const n of readdirSync(folder)) {
    if (n.startsWith(".")) continue;
    if (n.endsWith(".md")) {
      add(basename(n, ".md"));
      try {
        add(displayTitle(folder, n));
      } catch {}
    } else add(n);
  }
  return out;
}

/** What is wrong with a sidebar whose top-level rows are `top` for a
 * folder whose top level may show `want` (topLevelTitles), or null: a row
 * the folder doesn't hold (another workspace), or nothing listed although
 * the folder holds pages or folders. Letter forms compared in NFC. */
export function openedProblem(want, top) {
  const shown = top.map((t) => t.normalize("NFC"));
  const stray = shown.filter((t) => !want.has(t));
  if (stray.length) return `the sidebar shows ${JSON.stringify(stray.slice(0, 5))}, which the folder doesn't hold`;
  if (want.size && !shown.length) return "the sidebar lists nothing";
  return null;
}

/** Makes the app start on `workspace` without the folder panel: its
 * settings, written before launch under the throwaway `home` (FORMAT keeps
 * the chosen folder in the app's own settings). Refuses unless `home` and
 * `workspace` are both inside the session's `root` (real paths), so it can
 * never write the person's own settings. */
export function presetWorkspace({ root, home, workspace }) {
  const r = realpathSync(root);
  const h = realpathSync(home);
  const w = realpathSync(workspace);
  if (!inside(h, r) || h === r) throw new Error(`the throwaway HOME ${h} isn't inside the session's folder ${r}`);
  if (!inside(w, r)) throw new Error(`the workspace ${w} isn't inside the session's folder ${r}`);
  const file = settingsFile(h);
  if (!inside(file, h)) throw new Error(`the settings ${file} aren't under ${h}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ workspace: w }, null, 2) + "\n");
  return file;
}

/** The commands that make the test copy's open panels start in `dir`:
 * the folder an open panel starts in, as macOS keeps it (bookmark data,
 * NSOSPLastRootDirectory, and the older path, NSNavLastRootDirectory), in
 * the test copy's own domain only, which the run deletes afterwards. */
export function panelSeedCommands(dir, bookmarkHex) {
  if (!isAbsolute(dir)) throw new Error(`the panel's folder must be an absolute path: ${dir}`);
  if (!/^[0-9a-f]+$/.test(bookmarkHex)) throw new Error("the bookmark must be hex");
  return [
    ["write", TEST_BUNDLE_ID, "NSOSPLastRootDirectory", "-data", bookmarkHex],
    ["write", TEST_BUNDLE_ID, "NSNavLastRootDirectory", "-string", dir],
  ];
}

/** Sets where the test copy's next open panel starts (panelSeedCommands). */
export async function seedPanelFolder(ax, dir) {
  const b = await ax.send({ op: "bookmark", file: dir });
  if (!b.ok) throw new Error(`no bookmark for ${dir}: ${b.error}`);
  for (const args of panelSeedCommands(dir, Buffer.from(b.data, "base64").toString("hex"))) {
    if (args[1] !== TEST_BUNDLE_ID) throw new Error(`only the test copy's domain is written, not ${args[1]}`);
    execFileSync("defaults", args);
  }
}

/** Test copies still running (a run cut short): any process whose executable
 * is in a test copy, matched from the start of its command line. */
const strayCopies = () => {
  const r = spawnSync("pgrep", ["-f", `^${escapeRegExp(COPIES)}/copy-[^/]+/Relievo\\.app/Contents/MacOS/relievo`], { encoding: "utf8" });
  return new Set(r.stdout.split("\n").filter(Boolean).map(Number));
};

export class MouseMovedByHand extends Error {
  constructor() {
    super("The mouse moved by something other than the test driver");
    this.name = "MouseMovedByHand";
  }
}

export class NotFrontmost extends Error {}

/** Processes of exactly this executable (anchored: never another app's). */
function pids(exe) {
  const r = spawnSync("pgrep", ["-f", `^${escapeRegExp(exe)}( |$)`], { encoding: "utf8" });
  return new Set(r.stdout.split("\n").filter(Boolean).map(Number));
}

export class CraftApp {
  constructor(ax, { home, log = () => {} }) {
    this.ax = ax;
    this.home = home;
    this.log = log;
    this.app = testApp();
    this.exe = `${this.app}/Contents/MacOS/relievo`;
    this.skipped = [];
  }

  // ---- process ----

  async launch() {
    // Earlier test copies (a run that was cut short) would take keys meant
    // for this one.
    for (const p of new Set([...pids(this.exe), ...strayCopies()])) {
      try {
        process.kill(p, "SIGKILL");
      } catch {}
    }
    await sleep(300);
    const before = pids(this.exe);
    this.pid = undefined;
    execFileSync("open", ["-n", "--env", `HOME=${this.home}`, this.app]);
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !this.pid) {
      const fresh = [...pids(this.exe)].filter((p) => !before.has(p));
      for (const p of fresh) {
        const w = await this.ax.send({ op: "windows", pid: p });
        if ((w.windows || []).some((x) => x.layer === 0)) this.pid = p;
      }
      await sleep(150);
    }
    if (!this.pid) throw new Error("the app did not start");
    await this.waitFor(async () => (await this.webArea()) !== null, 20000, "the app window");
    await this.placeWindow();
    await this.ensureFront();
  }

  // RELIEVO_BLACKBOX_WINDOW_AT="x,y" (global screen points, e.g. on a second
  // display): the window is moved there right after launch.
  async placeWindow() {
    const want = process.env.RELIEVO_BLACKBOX_WINDOW_AT;
    if (!want) return;
    const at = /^(-?\d+),(-?\d+)$/.exec(want);
    if (!at) throw new Error(`RELIEVO_BLACKBOX_WINDOW_AT must be "x,y": ${want}`);
    for (let i = 0; i < 20; i++) {
      try {
        execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose unix id is ${this.pid}) to set position of window 1 to {${at[1]}, ${at[2]}}`]);
        const where = execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose unix id is ${this.pid}) to get position of window 1`]).toString();
        if (where.replace(/\s/g, "") === `${at[1]},${at[2]}`) return;
      } catch {}
      await sleep(250);
    }
    throw new Error(`the window couldn't be moved to ${at[1]},${at[2]}`);
  }

  /** A new open panel of the app's: a window of its own process that
   * wasn't on screen before (`before`: window ids), panel-sized. A sheet is a
   * window of its own to CoreGraphics; its title and layer aren't looked at
   * (the folder panel's title isn't "Open" there, and the panel library sets
   * its own level). */
  async newPanel(before) {
    return ((await this.ax.send({ op: "windows", pid: this.pid })).windows || []).find(
      (w) => !before.has(w.id) && w.f[2] >= 300 && w.f[3] >= 150,
    );
  }

  /** Whether the panel `panel` (from newPanel) is still on screen, by its
   * window id: the one test for "up" and "gone". */
  async panelUp(panel) {
    return ((await this.ax.send({ op: "windows" })).windows || []).some((w) => w.id === panel.id);
  }

  /** The open panel `panel` (from newPanel) must be a sheet on the app's
   * window, never centred on the main display (the owner's rule,
   * 2026-12-01): `sheetProblem` in test/panelSheet.ts judges what is seen,
   * asked again for up to 3 s while a sheet may still be sliding in. Logs
   * every frame, so one run shows where it was. A panel that isn't one is
   * cancelled (Escape, only while the app's process is frontmost) before
   * this fails, or the app couldn't quit. */
  async checkSheet(panel, what) {
    let seen;
    let problem;
    for (let i = 0; i < 12; i++) {
      seen = await this.panelSeen(panel);
      problem = sheetProblem(seen);
      if (!problem) break;
      await sleep(250);
    }
    const where = describeSeen(seen);
    this.log(`${what}: ${where}`);
    if (!problem) return;
    // Escape, through the same checks as every other key (the mouse where
    // the driver left it, the app's own process frontmost; review of
    // blackbox-2): never to whatever else may be in front.
    for (let i = 0; i < 2 && (await this.panelUp(panel)); i++) {
      try {
        await this.key("escape");
      } catch {
        break;
      }
      await sleep(500);
    }
    throw new Error(`${what} ${problem}: ${where}`);
  }

  /** What `checkSheet` judges: the panel's frame now (CoreGraphics, by its
   * window id), the app's window (its biggest normal-layer window other than
   * the panel), the sheets the accessibility tree lists on the app's windows,
   * and the displays. */
  async panelSeen(panel) {
    const mine = (await this.ax.send({ op: "windows", pid: this.pid })).windows || [];
    const now = mine.find((w) => w.id === panel.id) ?? panel;
    const window = biggest(mine.filter((w) => w.id !== panel.id && w.layer === 0).map((w) => w.f));
    const sheets = ((await this.ax.send({ op: "sheets", pid: this.pid })).sheets || []).map((s) => ({ f: s.f, window: s.window }));
    const displays = (await this.ax.send({ op: "displays" })).displays || [];
    return { panel: now.f, window, sheets, displays };
  }

  alive() {
    try {
      process.kill(this.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  async quit() {
    if (!this.pid || !this.alive()) return { exited: true, crashed: !!this.pid };
    const front = await this.ax.send({ op: "front" });
    if (front.pid === this.pid) await this.key("q", ["cmd"]);
    else await this.menu("Relievo", "Quit Relievo");
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && this.alive()) await sleep(200);
    if (this.alive()) {
      this.kill();
      return { exited: false, stuck: true };
    }
    return { exited: true };
  }

  // A menu bar command, chosen through the accessibility tree.
  async menu(top, item) {
    const app = await this.tree([], 1);
    const bar = (app.c || []).find((n) => n.r === "AXMenuBar");
    if (!bar) throw new Error("no menu bar");
    const t = await this.tree(bar.path, 3);
    const mi = findAll(t, (n) => n.r === "AXMenuItem" && n.t === item)[0];
    if (!mi) throw new Error(`no menu item ${item}`);
    const r = await this.ax.send({ op: "press", pid: this.pid, path: mi.path });
    if (!r.ok) throw new Error(`menu ${top} > ${item}: ${r.error}`);
  }

  kill() {
    try {
      process.kill(this.pid, "SIGKILL");
    } catch {}
  }

  // The quit Apple event, to this process only: what the Dock's "Quit"
  // sends, and with `reason` ("rlgo") what loginwindow sends at logout. It
  // logs nobody out. Sent only if this Mac lets the driver send it without a
  // consent prompt (otherwise { sent: false, code }).
  async quitEvent(reason = null, ms = 15000) {
    const r = await this.ax.send({ op: "quitevent", pid: this.pid, reason });
    if (!r.ok) return { sent: false, code: r.code, error: r.error };
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && this.alive()) await sleep(100);
    return { sent: true, exited: !this.alive() };
  }

  // ---- the front window and input ----

  async ensureFront() {
    for (let i = 0; i < 3; i++) {
      const f = await this.ax.send({ op: "front" });
      if (f.pid === this.pid) return;
      // Only when it isn't frontmost already (asking again flips focus).
      try {
        execFileSync("osascript", [
          "-e",
          `tell application "System Events" to set frontmost of (first process whose unix id is ${this.pid}) to true`,
        ]);
      } catch {}
      await sleep(400);
    }
    const f = await this.ax.send({ op: "front" });
    if (f.pid !== this.pid) throw new NotFrontmost(`the app isn't frontmost (front: pid ${f.pid} ${f.name})`);
  }

  async checkMouse() {
    const m = await this.ax.send({ op: "mouse" });
    const ref = m.lastX !== undefined ? { x: m.lastX, y: m.lastY } : this.mouseRest;
    if (!ref) {
      this.mouseRest = { x: m.x, y: m.y };
      return;
    }
    if (Math.abs(ref.x - m.x) > 2 || Math.abs(ref.y - m.y) > 2) throw new MouseMovedByHand();
  }

  async key(k, flags = []) {
    await this.checkMouse();
    await this.ensureFront();
    const r = await this.ax.send({ op: "key", key: k, flags });
    if (!r.ok) throw new Error(r.error);
  }

  async type(text) {
    await this.checkMouse();
    await this.ensureFront();
    await this.ax.send({ op: "type", text, delayMs: 20 });
  }

  async click(x, y, opts = {}) {
    await this.checkMouse();
    await this.ensureFront();
    await this.ax.send({ op: "click", x, y, ...opts });
  }

  async hover(x, y) {
    await this.checkMouse();
    await this.ensureFront();
    await this.ax.send({ op: "move", x, y });
  }

  // A real drag: press at the first point, move through the others, pause,
  // release. (HTML drag and drop in the web view needs real moves.)
  async dragAlong(points, opts = {}) {
    await this.checkMouse();
    await this.ensureFront();
    await this.ax.send({ op: "dragpath", points: points.map((p) => [p.x, p.y]), ...opts });
  }

  async press(node) {
    await this.checkMouse();
    await this.ensureFront();
    const r = await this.ax.send({ op: "press", pid: this.pid, path: node.path });
    if (!r.ok) throw new Error(`AXPress failed on ${label(node)}: ${r.error}`);
  }

  async focus(node) {
    await this.ensureFront();
    await this.ax.send({ op: "setattr", pid: this.pid, path: node.path, name: "AXFocused", value: true });
  }

  async waitFor(fn, ms = 8000, what = "condition") {
    const deadline = Date.now() + ms;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await fn();
        if (last) return last;
      } catch (e) {
        if (e instanceof MouseMovedByHand) throw e;
      }
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  // ---- the tree ----

  async tree(path, depth = 80) {
    const r = await this.ax.send({ op: "tree", pid: this.pid, path, depth });
    if (!r.ok) return null;
    r.tree.path = path;
    findAll(r.tree, () => true); // assigns paths
    return r.tree;
  }

  // The window holding the web content, found fresh each time.
  async webArea() {
    const top = await this.tree([], 6);
    if (!top) return null;
    const wa = findAll(top, (n) => n.r === "AXWebArea")[0];
    if (!wa) return null;
    this.webPath = wa.path;
    return this.tree(wa.path);
  }

  async windowId() {
    const r = await this.ax.send({ op: "windows", pid: this.pid });
    const w = r.windows.filter((w) => w.layer === 0).sort((a, b) => b.f[2] * b.f[3] - a.f[2] * a.f[3])[0];
    return w?.id;
  }

  async screenshot(file) {
    const id = await this.windowId();
    if (!id) return false;
    try {
      execFileSync("screencapture", ["-x", "-o", "-l", String(id), file]);
      return true;
    } catch {
      return false;
    }
  }

  static find(tree, pred) {
    return tree ? findAll(tree, pred) : [];
  }

  async findOne(pred, what, ms = 6000) {
    return this.waitFor(async () => CraftApp.find(await this.webArea(), pred)[0], ms, what);
  }

  async button(title, ms = 6000) {
    return this.findOne((n) => (n.r === "AXButton" || n.r === "AXMenuItem") && label(n) === title, `button "${title}"`, ms);
  }

  // Finds a button by its title and presses it; if the page re-rendered in
  // between (the element is gone), finds it again.
  async pressButton(title, ms = 6000) {
    let last;
    for (let i = 0; i < 3; i++) {
      const b = await this.button(title, ms);
      try {
        await this.press(b);
        return;
      } catch (e) {
        if (e instanceof MouseMovedByHand || e instanceof NotFrontmost) throw e;
        last = e;
        await sleep(300);
      }
    }
    throw last;
  }

  async dialog() {
    return CraftApp.find(await this.webArea(), (n) => n.sr === "AXApplicationDialog")[0] || null;
  }

  // Messages the app shows: alerts, status lines and dialog texts.
  async messages() {
    const wa = await this.webArea();
    return CraftApp.find(wa, (n) => n.sr === "AXApplicationAlert" || n.sr === "AXApplicationStatus").map(textOf).filter(Boolean);
  }

  // ---- workspace folder ----

  // The folder panel, through "Choose folder…" (no folder yet) or "Change
  // folder…": a sheet on the app's window (checkSheet), started in the
  // folder's parent (seedPanelFolder: the test copy's own domain), the
  // folder chosen by typing the start of its name in the panel's list and
  // pressing Open through accessibility (pickInPanel). Never the Go-to
  // sheet (Cmd+Shift+G), which keeps typed paths in the person's own
  // com.apple.finder.
  async chooseFolder(folder, { root }) {
    const parent = dirname(realpathSync(folder));
    if (!inside(parent, realpathSync(root))) throw new Error(`the folder panel is only sent inside the session's folder ${root}, not to ${parent}`);
    const b = await this.waitFor(
      async () =>
        CraftApp.find(await this.webArea(), (n) => n.r === "AXButton" && /^(Choose folder…|Change folder…)$/.test(label(n)))[0],
      10000,
      "the folder button",
    );
    await seedPanelFolder(this.ax, parent);
    const before = new Set(((await this.ax.send({ op: "windows", pid: this.pid })).windows || []).map((w) => w.id));
    await this.press(b);
    const panel = await this.waitFor(async () => this.newPanel(before), 10000, "the folder panel");
    await pickInPanel(this, panel, { dir: parent, name: basename(folder), what: "the folder panel" });
    // The folder that opened must be the one asked for. The app remembers
    // it in its settings, under the throwaway HOME; opening writes nothing,
    // so stopping here leaves any other folder untouched.
    const settings = settingsFile(this.home);
    // It writes the folder's real path (/private/var/… for /var/…).
    const want = [folder, realpathSync(folder)].map((f) => `"${JSON.stringify(f).slice(1, -1)}"`);
    const opened = () => {
      try {
        const text = readFileSync(settings, "utf8");
        return want.some((f) => text.includes(`"workspace": ${f}`));
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 10000;
    while (!opened() && Date.now() < deadline) await sleep(200);
    if (!opened()) {
      this.kill();
      throw new Error(`the folder panel didn't open ${folder}; the app was stopped before doing anything (${settings})`);
    }
    await this.checkOpened(folder);
  }

  /** The app must show `folder`'s pages before anything is done in it: a
   * "Choose folder…" (nothing opened) or a top-level row that isn't one of
   * the folder's pages or folders (another workspace, such as the person's
   * own, if the settings were read from somewhere else) stops the app at
   * once. Nothing has been written then: opening writes nothing. */
  async checkOpened(folder) {
    const want = topLevelTitles(folder);
    const chooser = (wa) => CraftApp.find(wa, (n) => n.r === "AXButton" && label(n) === "Choose folder…")[0];
    const stop = (why) => {
      this.kill();
      return new Error(`the app didn't open ${folder}: ${why}; it was stopped before doing anything`);
    };
    let wa = await this.waitFor(
      async () => {
        const w = await this.webArea();
        return w && (chooser(w) || CraftApp.find(w, (n) => n.sr === "AXLandmarkNavigation" && label(n) === "Pages")[0]) ? w : null;
      },
      20000,
      "the sidebar",
    ).catch(() => null);
    if (!wa) throw stop("no sidebar within 20 s");
    if (chooser(wa)) throw stop('it shows "Choose folder…"');
    let top = [];
    const deadline = Date.now() + (want.size ? 20000 : 1500);
    while (Date.now() < deadline) {
      top = (await this.sidebarRows()).filter((r) => r.depth === 0).map((r) => r.title);
      if (!openedProblem(want, top)) break;
      await sleep(250);
    }
    const problem = openedProblem(want, top);
    if (problem) throw stop(problem);
    this.log(`opened ${folder}: ${top.length} top-level rows`);
  }

  async declineFormat() {
    const b = CraftApp.find(await this.webArea(), (n) => n.r === "AXButton" && label(n) === "No, don't ask again")[0];
    if (b) await this.press(b);
  }

  async acceptFormat() {
    const b = await this.button("Yes");
    await this.press(b);
  }

  // ---- sidebar ----

  async sidebarRoot() {
    const wa = await this.webArea();
    return CraftApp.find(wa, (n) => n.sr === "AXLandmarkNavigation" && label(n) === "Pages")[0] || null;
  }

  async sidebarRows() {
    const nav = await this.sidebarRoot();
    if (!nav) return [];
    const rows = CraftApp.find(nav, (n) => n.r === "AXRow");
    const out = rows.map((r) => {
      const kids = r.c || [];
      const titleBtn = kids.find((k) => k.r === "AXButton" && k.t && k.t !== "Expand" && k.t !== "Collapse") || kids[1];
      const exp = kids.find((k) => k.r === "AXButton" && (k.t === "Expand" || k.t === "Collapse"));
      const menu = kids.find((k) => k.r === "AXPopUpButton");
      return {
        title: titleBtn ? label(titleBtn) : "",
        x: titleBtn?.f?.[0] ?? 0,
        titleBtn,
        expandBtn: exp,
        expanded: exp ? exp.t === "Collapse" : null,
        menu,
        selected: !!r.sel,
      };
    });
    const minX = Math.min(...out.map((r) => r.x));
    for (const r of out) r.depth = Math.round((r.x - minX) / 14);
    return out;
  }

  // titles: the display titles from the top level down to the row.
  async findRow(titles, { expand = true } = {}) {
    // One attempt per level that may need expanding, plus room for a slow re-render.
    for (let attempt = 0; attempt < titles.length + 3; attempt++) {
      const rows = await this.sidebarRows();
      let start = 0;
      let end = rows.length;
      let row = null;
      let ok = true;
      for (let d = 0; d < titles.length; d++) {
        const matches = [];
        for (let i = start; i < end; i++) if (rows[i].depth === d && rows[i].title === titles[d]) matches.push(i);
        if (matches.length !== 1) {
          ok = false;
          row = matches.length > 1 ? "ambiguous" : null;
          break;
        }
        const i = matches[0];
        row = rows[i];
        let j = i + 1;
        while (j < rows.length && rows[j].depth > d) j++;
        if (d < titles.length - 1 && row.expandBtn && row.expanded === false) {
          if (!expand) return null;
          await this.press(row.expandBtn);
          await sleep(350);
          ok = false;
          row = "retry";
          break;
        }
        start = i + 1;
        end = j;
      }
      if (ok) return row;
      if (row === "ambiguous") throw new Ambiguous(titles.join(" / "));
      if (row !== "retry") return null;
    }
    return null;
  }

  async openPage(titles) {
    const row = await this.findRow(titles);
    if (!row) throw new Error(`no sidebar row ${titles.join(" / ")}`);
    await this.press(row.titleBtn);
    const want = titles[titles.length - 1];
    await this.waitFor(async () => {
      const main = CraftApp.find(await this.webArea(), (n) => n.sr === "AXLandmarkMain")[0];
      const h = main && CraftApp.find(main, (n) => n.r === "AXHeading" && n.v === "1")[0];
      return h && label(h) === want && CraftApp.find(main, (n) => n.r === "AXTextArea").length > 0;
    }, 10000, `page "${want}" to open`);
    await sleep(300);
  }

  async rowMenu(titles, item) {
    const row = await this.findRow(titles);
    if (!row) throw new Error(`no sidebar row ${titles.join(" / ")}`);
    const name = titles[titles.length - 1];
    if (row.menu && label(row.menu) !== `Actions for ${name}`) throw new Error(`the row found is "${label(row.menu)}", not ${name}`);
    await this.press(row.menu);
    const menu = await this.findOne((n) => n.r === "AXMenu" && label(n) === `Actions for ${name}`, `the menu for ${name}`, 4000);
    const mi = CraftApp.find(menu, (n) => n.r === "AXMenuItem" && label(n) === item)[0];
    if (!mi) throw new Error(`no ${item} in the menu for ${name}`);
    await this.press(mi);
    await sleep(300);
    // A dialog that follows must be about the page we meant (a re-rendered
    // sidebar must never make us act on another row).
    // (Move to Trash asks only when FORMAT says it must, so no dialog is fine there.)
    if (/…$/.test(item) || item === "Move to Trash") {
      let d = null;
      try {
        d = await this.waitFor(() => this.dialog(), item === "Move to Trash" ? 1500 : 4000, `the ${item} dialog`);
      } catch (e) {
        if (item === "Move to Trash") return null;
        throw e;
      }
      if (!label(d).includes(`“${name}”`)) {
        await this.cancelDialog();
        throw new Error(`the ${item} dialog is "${label(d)}", not about ${name}`);
      }
      return d;
    }
    return null;
  }

  // Presses the dialog's confirm button and waits for the dialog to close;
  // if it stays (a refusal or a follow-up question), returns what it says.
  async finishDialog(confirmTitle, ms = 3000) {
    await this.pressButton(confirmTitle);
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      await sleep(200);
      if (!(await this.dialog())) return { closed: true };
    }
    const d = await this.dialog();
    return d ? { closed: false, title: label(d), texts: textOf(d), dialog: d } : { closed: true };
  }

  // BB-11: a page that would take the name of a page in another folder asks
  // first. The runs answer "Add the folder to the links", so every link keeps
  // opening what it opened, which the oracles check in real Obsidian. `r` is
  // what finishDialog said; `qualified` says whether it was that question
  // (titled after the page or file that takes the links: usePageOps.ts).
  async answerSameName(r) {
    if (r.closed || !/^(Another (page|file) is named|(Pages|Files) in other folders have these names)/.test(r.title ?? "")) return { ...r, qualified: false };
    return { ...(await this.finishDialog("Add the folder to the links")), qualified: true };
  }

  async cancelDialog() {
    for (let i = 0; i < 3; i++) {
      const d = await this.dialog();
      if (!d) return;
      const c = CraftApp.find(d, (n) => n.r === "AXButton" && /^(Cancel|Done|Close|OK)$/.test(label(n)))[0];
      if (c) await this.press(c);
      else await this.key("escape");
      await sleep(300);
    }
  }

  async fillName(name) {
    const field = await this.findOne((n) => n.r === "AXTextField" && label(n) === "Page name", "the name field");
    await this.focus(field);
    await this.key("a", ["cmd"]);
    await this.key("delete");
    await this.type(name);
    await sleep(200);
  }

  async newPage(name) {
    await this.pressButton("New page");
    await this.fillName(name);
    return this.finishDialog("Create");
  }

  async newSubpage(titles, name) {
    await this.rowMenu(titles, "New subpage");
    await this.fillName(name);
    return this.finishDialog("Create");
  }

  async rename(titles, name) {
    await this.rowMenu(titles, "Rename…");
    await this.fillName(name);
    return this.finishDialog("Rename");
  }

  // dest: display titles of the target ("Top level" when null), matched in the
  // list by a unique title.
  async move(titles, destTitle) {
    await this.rowMenu(titles, "Move to…");
    const list = await this.findOne((n) => n.r === "AXList" && label(n) === "Places", "the places list");
    const items = (list.c || []).filter((n) => n.r === "AXStaticText");
    const matches = destTitle === null ? items.filter((n) => /^Top level/.test(label(n))) : items.filter((n) => label(n) === destTitle);
    if (matches.length !== 1) {
      await this.cancelDialog();
      return { skipped: true, why: `${matches.length} places named ${destTitle}` };
    }
    await this.press(matches[0]);
    await sleep(250);
    const sel = CraftApp.find(await this.dialog(), (n) => n.r === "AXStaticText" && n.sel)[0];
    if (!sel || label(sel) !== label(matches[0])) {
      await this.cancelDialog();
      return { skipped: true, why: `could not select ${destTitle}` };
    }
    return this.finishDialog("Move");
  }

  async deletePage(titles) {
    const d = await this.rowMenu(titles, "Move to Trash");
    if (!d) return { closed: true, asked: null };
    const texts = textOf(d);
    const r = await this.finishDialog("Move to Trash");
    return { ...r, asked: texts };
  }

  // The Trash dialog: one entry per event, each with a Restore button.
  async trashEntries() {
    await this.pressButton("Trash…");
    const d = await this.waitFor(() => this.dialog(), 4000, "the trash dialog");
    await sleep(300);
    const dd = await this.dialog();
    const restores = CraftApp.find(dd, (n) => n.r === "AXButton" && /^Restore/.test(label(n)));
    return restores.map((r) => r);
  }

  async restoreEntry(text) {
    await this.pressButton("Trash…");
    await this.waitFor(() => this.dialog(), 4000, "the trash dialog");
    await sleep(300);
    const d = await this.dialog();
    const groups = CraftApp.find(d, (n) => n.r === "AXGroup" && (n.c || []).some((k) => k.r === "AXButton" && /^Restore/.test(label(k))));
    const g = text === undefined ? groups[0] : groups.find((g) => textOf(g).includes(text));
    if (!g) {
      const all = groups.map(textOf);
      await this.cancelDialog();
      return { skipped: true, entries: all };
    }
    const entry = textOf(g);
    const btn = g.c.find((k) => k.r === "AXButton" && /^Restore/.test(label(k)));
    await this.press(btn);
    await sleep(800);
    // A follow-up question (a taken name) or a status line.
    let follow = await this.dialog();
    let asked = follow ? textOf(follow) : "";
    const choice = follow && CraftApp.find(follow, (n) => n.r === "AXButton" && /^Restore as|\(2\)|Restore$/.test(label(n)) && label(n) !== "Restore")[0];
    if (choice) {
      await this.press(choice);
      await sleep(800);
      follow = await this.dialog();
    }
    const status = follow ? textOf(follow) : "";
    await this.cancelDialog();
    return { entry, asked, status };
  }

  // ---- the editor ----

  async editor() {
    const main = CraftApp.find(await this.webArea(), (n) => n.sr === "AXLandmarkMain")[0];
    return main && CraftApp.find(main, (n) => n.r === "AXTextArea")[0];
  }

  async editorText() {
    const e = await this.editor();
    return e?.v ?? null;
  }

  // Puts the keyboard focus in the page's text. AXFocused usually does it;
  // when focus stays elsewhere (a sidebar button), a real click on the first
  // line of text does what a person would do.
  async focusEditor() {
    for (let i = 0; i < 3; i++) {
      const e = await this.waitFor(() => this.editor(), 6000, "the editor");
      await this.focus(e);
      await sleep(150);
      const f = await this.ax.send({ op: "focused", pid: this.pid });
      if (f.el?.r === "AXTextArea") return;
    }
    const e = await this.editor();
    const t = CraftApp.find(e, (n) => n.r === "AXStaticText" && n.f && n.f[1] > 0)[0];
    const [x, y, w, h] = (t || e).f;
    await this.click(x + Math.min(w, 40) / 2, y + Math.min(h, 30) / 2);
    await sleep(200);
    const f = await this.ax.send({ op: "focused", pid: this.pid });
    if (f.el?.r !== "AXTextArea") throw new Error(`the page's text won't take the focus (focus: ${f.el?.r})`);
  }

  // where: "end" | "start" | { line: n } (n lines down from the start, then end of that line)
  async caret(where) {
    await this.focusEditor();
    if (where === "start") await this.key("up", ["cmd"]);
    else if (where === "end") await this.key("down", ["cmd"]);
    else {
      await this.key("up", ["cmd"]);
      for (let i = 0; i < where.line; i++) await this.key("down");
      await this.key("right", ["cmd"]);
    }
    await sleep(100);
  }

  async typeAt(where, text) {
    await this.caret(where);
    await this.type(text);
  }

  async paste(where, text) {
    // The owner's clipboard text comes back afterwards (an image or file on it doesn't).
    const kept = spawnSync("pbpaste", [], { encoding: "utf8" }).stdout ?? "";
    execFileSync("pbcopy", [], { input: text });
    try {
      await this.caret(where);
      await this.key("v", ["cmd"]);
      await sleep(300);
    } finally {
      execFileSync("pbcopy", [], { input: kept });
    }
  }

  async undo() {
    await this.focusEditor();
    await this.key("z", ["cmd"]);
  }

  // When the app refuses to leave a page it can't save (a dialog or a bar),
  // the answer that keeps what was typed ("… keep my edits as a recovery
  // copy", "Keep mine"); never one that discards. Returns the button's
  // label, or null if nothing offered one.
  async keepMyEdits() {
    const wa = await this.webArea();
    const holders = CraftApp.find(wa, (n) => n.sr === "AXApplicationDialog" || n.sr === "AXApplicationAlert" || n.sr === "AXApplicationAlertDialog");
    for (const h of holders) {
      const b = CraftApp.find(h, (n) => n.r === "AXButton" && /keep (my )?edits|recovery copy|keep mine/i.test(label(n)) && !/discard/i.test(label(n)))[0];
      if (b) {
        await this.press(b);
        await sleep(600);
        return label(b);
      }
    }
    return null;
  }

  async conflictBar() {
    const main = CraftApp.find(await this.webArea(), (n) => n.sr === "AXLandmarkMain")[0];
    const alert = main && CraftApp.find(main, (n) => n.sr === "AXApplicationAlert")[0];
    return alert ? { text: textOf(alert), node: alert } : null;
  }

  async conflictChoose(title) {
    const bar = await this.conflictBar();
    if (!bar) return false;
    const b = CraftApp.find(bar.node, (n) => n.r === "AXButton" && label(n) === title)[0];
    if (!b) return false;
    await this.press(b);
    await sleep(500);
    return true;
  }
}

export class Ambiguous extends Error {}

export { center };
