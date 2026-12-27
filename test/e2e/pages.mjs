// Real-window check of pages and links: real mouse and keys in the running app
// (pnpm tauri dev), real files in a temp workspace. After each page operation
// the workspace's bytes go through the independent link oracle.
//
//   pnpm e2e:pages            every scenario (the mouse moves for a few minutes)
//   pnpm e2e:pages 'rename|move'   only scenarios whose name matches
//   RELIEVO_E2E_HAND=<folder> pnpm e2e:pages '^hand:'
//                             the checks that were done by hand, on a throwaway copy
//                             of sample-workspace (see handRun below); it opens Mail
//
// Needs Accessibility permission for the terminal. Debug builds only. The dev
// app must not be running. It warns out loud and waits 10 seconds first, says when
// it's over, and stops and starts again if the mouse moves by hand. It opens one browser
// tab, for a local address the check itself serves, and uses the clipboard for a
// moment (its text comes back afterwards; an image or file on it doesn't).

import { execFile, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { promises as fs, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { brokenReferences, changesOutside, diffVerdicts, scanWorkspace, workspaceOf } from "../linkOracle.ts";
import { done, interrupted, warn } from "./hands-off.mjs";
import { colourPng } from "./png.mjs";
import { biggest, describeSeen, sheetProblem } from "../panelSheet.ts";

/** The dev app's process, matched on its whole command line (`target/debug/relievo`,
 * as cargo starts it): a bare substring also matched a shell or script that
 * merely mentions it, and the cleanup's `pkill -9` killed the shell running
 * this check (2026-12-01). */
const DEV_APP = "^([^ ]*/)?target/debug/relievo$";
const ONLY = process.argv[2]?.toLowerCase() ?? "";
const WORK = mkdtempSync(path.join(tmpdir(), "relievo-e2e-"));
/** The dev app's recovery folders (one per workspace, recovery.rs), and
 * those there before this run: the run's own temp workspaces leave theirs,
 * which go at the end (the owner, 2026-12-01). The dev app doesn't run beside
 * this check, so a folder that appears meanwhile is this run's. */
const DEV_RECOVERY = path.join(homedir(), "Library/Application Support/io.github.humantolik.relievo.dev/recovery");
const listDevRecovery = () => {
  try {
    return readdirSync(DEV_RECOVERY);
  } catch {
    return [];
  }
};
const RECOVERY_BEFORE = new Set(listDevRecovery());
/** Removes the recovery folders this run's workspaces left (never one that was there before). */
function removeOwnRecoveryFolders() {
  for (const name of listDevRecovery()) {
    if (RECOVERY_BEFORE.has(name) || !/^[0-9a-f]{32}$/.test(name)) continue;
    rmSync(path.join(DEV_RECOVERY, name), { recursive: true, force: true });
  }
}
const WS = path.join(WORK, "ws");
const REPORT = path.join(WORK, "report.json");
// The app's settings for this check: a warning dismissed here stays out of the person's.
const SETTINGS = path.join(WORK, "settings.json");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

const SCROLL_LINES = 6;
const KEY = { down: 125, up: 126, enter: 36, tab: 48, escape: 53, a: 0, c: 8, g: 5, q: 12, v: 9, w: 13, z: 6, left: 123, right: 124, bracketLeft: 33, bracketRight: 30, end: 119, delete: 51 };

// --- The workspace ------------------------------------------------------------

async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
}

async function readTree(root) {
  const out = {};
  async function walk(dir, rel) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), child);
      else out[child] = await fs.readFile(path.join(dir, entry.name));
    }
  }
  await walk(root, "");
  return out;
}

const exists = (rel) => fs.stat(path.join(WS, rel)).then(() => true, () => false);
const read = (rel) => fs.readFile(path.join(WS, rel), "utf8");

/** Every reference in the workspace, outside `.trash/`. */
const references = async () => {
  const all = scanWorkspace(workspaceOf(await readTree(WS)));
  return all.filter((r) => !r.source.startsWith(".trash/"));
};
const assertNoBrokenLinks = async () => {
  const broken = brokenReferences(await references());
  if (broken.length) throw new Error(`broken links: ${broken.map((b) => `${b.source}: ${b.written}`).join("; ")}`);
};

/** What the card scenarios start from: their pages sort after the rows the other
 * scenarios use, and the rest are subpages, so nothing is pushed off screen. */
const V_CARDS = [
  "Cards below.",
  "",
  "[Goals card](V%20Cards/Goals.md)",
  "",
  "[[Goals|Wiki card]]",
  "",
  "> [Quoted card](V%20Cards/Goals.md)",
  "",
  "- [List link](V%20Cards/Goals.md)",
  "",
  "[Heading link](V%20Cards/Goals.md#My%20Goals)",
  "",
  "[Gone card](V%20Cards/Gone.md)",
  "",
].join("\n");

const cardFiles = () => ({
  "V Cards.md": V_CARDS,
  "V Cards/Goals.md": `---\nicon: "🚀"\n---\n[[V Cards|Intro]] %%hidden%% **line**.\n\n[Jump](#My%20Goals)\n\n${"Filler.\n\n".repeat(60)}## My Goals\n\n${"Goal text.\n\n".repeat(60)}`,
  "V Cards/Gone.md": "Gone first line.\n",
  "V Cards/Temp.md": "Temp.\n",
  "V Cards/Holder.md": "Keep.\n\n[Temp card](Temp.md)\n",
  "V Copy.md": "Copy parent.\n",
  "V Copy/Near.md": "Near.\n",
  "V Copy/_assets/c.png": PNG,
  "V Copy/Deep.md":
    "[near](Near.md) [up](../V%20Cards.md#Head) ![pic](_assets/c.png) [[Near]] [site](https://example.com/)\n\n[Card](../V%20Cards.md)\n",
  "V Paste.md": "Paste here.\n",
  "V Drag.md": "[own](V%20Paste.md) one\n\n[goal](#Goal) two\n\nThree.\n",
  "V Ends.md": "Intro.\n\n[Goals card](V%20Cards/Goals.md)\n",
  "V Mid.md": "First.\n\nLast.\n",
  "V Mid Quote.md": "> Quoted.\n\nLast.\n",
  "V Table.md": "| A |\n| - |\n|   |\n\nLast.\n",
  // The [[ picker's own pages (pickerScenarios).
  "V Pick.md": "Pick here.\n",
  "V Pick/Pick Sub.md": "Sub.\n",
});

function workspaceFiles(site) {
  const many = {};
  for (let i = 1; i <= 45; i++) many[`Z${String(i).padStart(3, "0")}.md`] = `Filler ${i}.\n`;
  return {
    ".notebook-app/format.json": '{"format": "0.9"}\n',
    "Home.md": [
      "Para [in paragraph](Target.md) end.",
      "",
      "- item [in list](Target.md)",
      "",
      "> quote [in quote](Target.md)",
      "",
      "| a |",
      "| - |",
      "| [in cell](Target.md) |",
      "",
      "## Head [in heading](Target.md)",
      "",
      "A wikilink [[Target]] here.",
      "",
      `A [website](${site}) link.`,
      "",
      "A [script](javascript:void(0)) link.",
      "",
    ].join("\n"),
    "Target.md": "Target page.\n",
    "Linker.md": '---\ncover: "Rename Me/_assets/p.png"\nup: "[[Rename Me]]"\n---\n[rp](Rename%20Me.md) ![i](Rename%20Me/_assets/p.png) [[Rename Me]] [c](Rename%20Me/Child.md)\n',
    "Rename Me.md": "Rename body.\n",
    "Rename Me/Child.md": "[back](../Rename%20Me.md)\n",
    "Rename Me/_assets/p.png": PNG,
    "Mover.md": "Mover body, [back](Home.md).\n",
    "Mover/Sub.md": "[up](../Mover.md) [home](../Home.md)\n",
    "Mover/_assets/m.png": PNG,
    "Dest.md": "Dest body.\n",
    "Del Me.md": "Delete body.\n",
    "Del Me/Kid.md": "[up](../Del%20Me.md)\n",
    "Del Linker.md": "[d](Del%20Me.md) and [t](Target.md)\n",
    "Parent.md": "Parent body.\n",
    "Parent/Kid Two.md": "[up](../Parent.md)\n",
    "Taken.md": "The old one.\n",
    "Folder Only/Inner.md": "Inner.\n",
    "Typing.md": "Base text.\n",
    "Locked.md": "Locked body.\n",
    "Code.md": "Text above.\n\n```\n    indented\n```\n",
    "Q1 - Plan.md": '---\ntitle: "Q1: Plan"\n---\nPlan body.\n',
    "Pictures.md": "Pictures body.\n",
    // BB-11: [[Twin]] opens Twin Box/Twin.md, the only Twin. They sort after Typing.
    "Twin Hub.md": "Opens [[Twin]] here.\n",
    "Twin Box/Twin.md": "The twin in its box.\n",
    // FORMAT "Names that aren't portable". They sort between the V rows and the Z ones.
    "What Linker.md": "[to it](What?.md), [its heading](./What?.md#Goals), [[What?]] and [sub](What?/Sub.md).\n",
    "What?.md": "A question.\n\n## Goals\n\nGoals text.\n",
    "What?/Sub.md": "[up](../What?.md)\n",
    "Whose.md": "It has the name.\n",
    "Whose?.md": "Its name is taken.\n",
    ...cardFiles(),
    ...many,
  };
}

// --- The app and the input tool -------------------------------------------------

let input;
let inputWaiters = [];
let inputLines = [];
let app;
let appPid;

/** The mouse moved by hand: this run says nothing about the app. */
class MouseMovedByHand extends Error {}
/** A scenario that couldn't run here, for the reason given: neither passed nor failed. */
class Skip extends Error {}
let movedByHand = false;
const stopIfMovedByHand = () => {
  if (movedByHand) throw new MouseMovedByHand("the mouse moved by hand");
};

function startInput() {
  execFileSync("swiftc", ["-O", "test/e2e/input.swift", "-o", path.join(WORK, "input")], { stdio: "inherit" });
  input = spawn(path.join(WORK, "input"), [], { stdio: ["pipe", "pipe", "inherit"] });
  let buffer = "";
  input.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      inputLines.push(line);
      if (line.startsWith("foreign ")) {
        movedByHand = true;
        console.log(`\n    the pointer: ${line}`);
      }
      if (line === "ok") inputWaiters.shift()?.();
      else if (line.startsWith("NO ACCESSIBILITY")) {
        console.error(line);
        process.exit(3);
      }
    }
  });
}

const send = (line) => {
  stopIfMovedByHand();
  return new Promise((resolve) => {
    inputWaiters.push(resolve);
    input.stdin.write(`${line}\n`);
  });
};

const report = async () => {
  try {
    return JSON.parse(await fs.readFile(REPORT, "utf8"));
  } catch {
    return null;
  }
};

const ui = async () => (await report())?.page?.ui ?? null;

/** Waits until `check` (given what's on screen) is truthy, and returns it. */
async function until(what, check, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    stopIfMovedByHand();
    const state = await ui();
    if (state) {
      try {
        last = await check(state);
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
    }
    await sleep(80);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function untilDisk(what, check, timeout = 8000, root = OPEN_FOLDER) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    stopIfMovedByHand();
    if (await check()) return;
    await sleep(100);
  }
  const page = (await ui())?.page;
  const text = page ? await fs.readFile(path.join(root, page), "utf8").catch(() => "(can't be read)") : "";
  // Of a long page the lines that stand alone in it: a text that landed elsewhere is one.
  const lines = text.split("\n").filter((l) => l.trim());
  const odd = lines.filter((l) => lines.indexOf(l) === lines.lastIndexOf(l));
  throw new Error(`timed out waiting for ${what}; ${page} holds ${JSON.stringify(text.length <= 400 ? text : odd.join("\n").slice(0, 400))}`);
}

/** The folder the app was started on: whose page a message shows. */
let OPEN_FOLDER = WS;

/** Starts the app on `workspace` with `open` showing. */
async function launch(workspace, open) {
  OPEN_FOLDER = workspace;
  await fs.rm(REPORT, { force: true });
  const env = { ...process.env, RELIEVO_E2E_WORKSPACE: workspace, RELIEVO_E2E_REPORT: REPORT, RELIEVO_E2E_SETTINGS: SETTINGS };
  if (open) env.RELIEVO_E2E_OPEN = open;
  else delete env.RELIEVO_E2E_OPEN;
  app = spawn("pnpm", ["tauri", "dev", ...windowConfig()], { env, stdio: "ignore", detached: false });
  for (let i = 0; i < 480; i++) {
    const pid = await new Promise((resolve) =>
      execFile("pgrep", ["-f", DEV_APP], (_, out) => resolve(out?.split("\n")[0]?.trim())),
    );
    if (pid && (await report())) {
      appPid = pid;
      await placeWindow();
      return;
    }
    await sleep(500);
  }
  throw new Error("the app didn't start");
}

/** RELIEVO_E2E_WINDOW_AT="x,y" (global screen points, e.g. on a second
 * display): the window is made there (a Tauri config merged at launch: it
 * never shows on the main display first). */
function windowConfig() {
  const want = process.env.RELIEVO_E2E_WINDOW_AT;
  if (!want) return [];
  const at = /^(-?\d+),(-?\d+)(?:,(\d+),(\d+))?$/.exec(want);
  if (!at) throw new Error(`RELIEVO_E2E_WINDOW_AT must be "x,y" or "x,y,width,height": ${want}`);
  const conf = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../src-tauri/tauri.conf.json"), "utf8"));
  const size = at[3] ? { width: Number(at[3]), height: Number(at[4]) } : {};
  const windows = conf.app.windows.map((w, i) => (i === 0 ? { ...w, x: Number(at[1]), y: Number(at[2]), ...size } : w));
  const file = path.join(WORK, "window-config.json");
  writeFileSync(file, JSON.stringify({ app: { windows } }));
  return ["--config", file];
}

/** The same, checked after launch (and moved there if it isn't). */
async function placeWindow() {
  const want = process.env.RELIEVO_E2E_WINDOW_AT;
  if (!want) return;
  const at = /^(-?\d+),(-?\d+)(?:,\d+,\d+)?$/.exec(want);
  if (!at) throw new Error(`RELIEVO_E2E_WINDOW_AT must be "x,y" or "x,y,width,height": ${want}`);
  for (let i = 0; i < 20; i++) {
    const done = await osascript(
      `tell application "System Events" to tell (first process whose unix id is ${appPid}) to if (count of windows) > 0 then set position of window 1 to {${at[1]}, ${at[2]}}`,
    );
    const where = await osascript(`tell application "System Events" to tell (first process whose unix id is ${appPid}) to get position of window 1`);
    if (where.replace(/\s/g, "") === `${at[1]},${at[2]}`) return;
    void done;
    await sleep(250);
  }
  throw new Error(`the window couldn't be moved to ${at[1]},${at[2]}`);
}

async function quit() {
  await new Promise((resolve) =>
    execFile(
      "osascript",
      ["-e", `tell application "System Events" to tell (first process whose unix id is ${appPid}) to click menu item "Quit Relievo" of menu 1 of menu bar item 2 of menu bar 1`],
      () => resolve(),
    ),
  );
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const alive = await new Promise((resolve) => execFile("pgrep", ["-f", DEV_APP], (_, out) => resolve(!!out?.trim())));
    if (!alive) break;
    await sleep(200);
  }
  app?.kill();
  await sleep(500);
}

const osascript = (script) => new Promise((resolve) => execFile("osascript", ["-e", script], (_, out) => resolve(out?.trim() ?? "")));

/** Brings the app to the front. NSRunningApplication.activate() doesn't take
 * it back from another app (macOS 14 on), so a browser the check opened would
 * get every later click. */
async function bringToFront() {
  const front = () => osascript(`tell application "System Events" to get unix id of first process whose frontmost is true`);
  if ((await front()) === String(appPid)) return;
  for (let i = 0; i < 10; i++) {
    await osascript(`tell application "System Events" to set frontmost of (first process whose unix id is ${appPid}) to true`);
    await sleep(400);
    if ((await front()) === String(appPid)) return;
  }
  throw new Error("the app can't be brought to the front");
}

const windowTitle = () =>
  new Promise((resolve) =>
    execFile(
      "osascript",
      ["-e", `tell application "System Events" to tell (first process whose unix id is ${appPid}) to get name of front window`],
      (_, out) => resolve(out?.trim() ?? ""),
    ),
  );

// --- Mouse and keys, in page coordinates ----------------------------------------

/** The app that was in front when this began: it gets the front back at the end. */
let inFront = null;
const rememberFront = async () => void (inFront ??= await osascript(`tell application "System Events" to get unix id of first process whose frontmost is true`));
const giveFrontBack = () => (inFront ? osascript(`tell application "System Events" to set frontmost of (first process whose unix id is ${inFront}) to true`) : null);

let origin = { x: 0, y: 0 };

/** Finds where the page's (0, 0) is on screen by where the page sees the mouse. */
async function calibrate() {
  await bringToFront();
  await sleep(300);
  const reported = await report();
  const guess = { x: reported.contentX, y: reported.contentY };
  const probe = async (x, y) => {
    const before = (await report())?.page?.lastMouse?.seq ?? 0;
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      await send(`move ${guess.x + x} ${guess.y + y}`);
      await sleep(300);
      const seen = (await report())?.page?.lastMouse;
      if (seen && seen.seq > before && seen.type === "mousemove") return { x: guess.x + x - seen.x, y: guess.y + y - seen.y };
    }
    throw new Error("the page doesn't see the mouse");
  };
  for (let i = 0; i < 4; i++) {
    // (Low on the page: a question of macOS's stands over its upper middle.)
    const a = await probe(600, 560);
    const b = await probe(760, 620);
    if (Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1) {
      origin = b;
      return;
    }
    await sleep(300);
  }
  throw new Error("calibration is unstable: was the mouse moved by hand?");
}

const centre = (r, dx = 0.5, dy = 0.5) => ({ x: r.x + r.width * dx, y: r.y + r.height * dy });
const onScreen = (p) => `${origin.x + p.x} ${origin.y + p.y}`;
const clickAt = async (p, mods = "") => {
  await send(`click ${onScreen(p)} ${mods}`.trim());
  await sleep(150);
};
const click = (r, mods) => clickAt(centre(r), mods);
const hover = async (r, dx, dy) => {
  await send(`move ${onScreen(centre(r, dx, dy))}`);
  await sleep(150);
};
const key = async (code, mods = "") => {
  await send(`key ${code} ${mods}`.trim());
  await sleep(120);
};
const type = async (text) => {
  await send(`text ${text}`);
  await sleep(150);
};

// --- App actions --------------------------------------------------------------

const row = (state, title) => state.rows.find((r) => r.title === title);

/** The row, scrolled into the tree, once two reports agree where it is: right
 * after an operation the tree is still being listed again, and an old position
 * hits the wrong row. */
let ui_ = null;

/** A click that may come right after typing: macOS's text-correction panel, a
 * window of the app's own by the caret, takes the first click to close itself
 * and the page never sees it. It's clicked again then. `happened` reads `ui_`. */
async function clickAfterTyping(rect, happened) {
  await click(rect);
  await sleep(350);
  ui_ = await ui();
  if (!happened()) await click(rect);
}

/** The block handle's grip once it has stopped moving: it slides 0.2 s to a new
 * block (Crepe's CSS), and a position read on the way misses it. */
async function settledGrip() {
  return until("the block handle to settle", async (s) => {
    if (!s.handleShown || !s.grip) return false;
    await sleep(300);
    const again = await ui();
    return again?.grip && again.grip.y === s.grip.y && again.grip.x === s.grip.x ? again.grip : false;
  });
}

async function rowVisible(title) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    stopIfMovedByHand();
    const s = await ui();
    const r = s && row(s, title);
    if (r?.rect) {
      const top = s.tree.y;
      const bottom = s.tree.y + s.tree.height;
      if (r.rect.y < top || r.rect.y + r.rect.height > bottom) {
        await hover(s.tree);
        await send(`scroll ${r.rect.y < top ? 4 : -4}`);
        await sleep(300);
        continue;
      }
      await sleep(350);
      const again = row(await ui(), title);
      if (again?.rect && again.rect.y === r.rect.y) return again;
      continue;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for the row ${title}`);
}

async function openRow(title, page) {
  const r = await rowVisible(title);
  await clickAfterTyping(r.rect, () => ui_?.page === page);
  await until(`${page} to open`, (s) => s.page === page && (s.status === "clean" || s.status === "saved") && s.editor.length > 0).catch(async (e) => {
    const last = (await report())?.page?.lastMouse;
    throw new Error(`${e.message}; clicked ${JSON.stringify(centre(r.rect))}, the page last saw ${JSON.stringify(last)}`);
  });
  await sleep(300);
}

async function expand(title) {
  const r = await rowVisible(title);
  if (r.toggleLabel === "Expand") {
    await clickAfterTyping(r.toggle, () => row(ui_, title)?.toggleLabel === "Collapse");
    await until(`${title} to expand`, (s) => row(s, title)?.toggleLabel === "Collapse").catch(async (e) => {
      const seen = await report();
      throw new Error(`${e.message}: clicked ${JSON.stringify(centre(r.toggle))}, the page saw ${JSON.stringify(seen?.page?.recentMouse)}, the row is ${JSON.stringify(row(seen?.page?.ui, title))}, under the mouse ${JSON.stringify(seen?.page?.ui?.underMouse)}`);
    });
  }
}

async function collapse(title) {
  const r = await rowVisible(title);
  if (r.toggleLabel !== "Collapse") return;
  await clickAfterTyping(r.toggle, () => row(ui_, title)?.toggleLabel === "Expand");
  await until(`${title} to collapse`, (s) => row(s, title)?.toggleLabel === "Expand");
}

async function chooseInMenu(title, label) {
  const r = await rowVisible(title);
  await hover(r.rect);
  await click(r.menu);
  const item = await until(`the menu of ${title}`, (s) => s.menu?.items.find((i) => i.label === label));
  const opened = (await ui()).menu?.title;
  if (opened !== `Actions for ${title}`) {
    await key(KEY.escape);
    throw new Error(`the wrong row's menu opened: ${opened}`);
  }
  await click(item.rect);
}

/** A real click on the page's last line, then Cmd+Down, to the end of the page.
 * The editor's top is padding: a click there puts the caret at the page's start. */
async function caretAtEnd() {
  // Not a card: a click on one opens its page.
  const state = await ui();
  const isCard = (b) => state?.cards?.some((c) => Math.abs(c.rect.y - b.rect.y) < b.rect.height);
  const blocks = (await report())?.page?.blocks?.filter((b) => b.text && b.rect && !isCard(b)) ?? [];
  const last = blocks.at(-1);
  if (!last) throw new Error("the page has no line to click");
  await clickAt({ x: last.rect.x + last.rect.width - 6, y: last.rect.y + last.rect.height / 2 });
  await key(KEY.down, "cmd");
}

const dialogButton = (label) =>
  until(`the button ${label}`, (s) => s.dialog?.buttons.find((b) => b.label === label && !b.disabled));

/** Replaces the name field's text and confirms with Enter. */
async function enterName(name) {
  await until("the name field", (s) => s.dialog?.input?.focused);
  await key(KEY.a, "cmd");
  await type(name);
  await until("the typed name", (s) => s.dialog?.input?.value === name).catch(async (e) => {
    throw new Error(`${e.message}: the field holds ${JSON.stringify((await ui())?.dialog?.input?.value)}`);
  });
  await key(KEY.enter);
}

/** An operation is over only once its dialog is gone: a dialog left open blocks
 * everything behind it. */
const dialogGone = () =>
  until("the dialog to close", (s) => !s.dialog).catch(async (e) => {
    const s = await ui();
    throw new Error(`${e.message}: ${JSON.stringify({ title: s.dialog?.title, text: s.dialog?.text, buttons: s.dialog?.buttons.map((b) => [b.label, b.disabled]), input: s.dialog?.input })}`);
  });

/** FORMAT "Trash": a delete asks only when pages link in or things go along. */
async function deleteRow(title) {
  await chooseInMenu(title, "Move to Trash");
  await sleep(700);
  if ((await ui()).dialog) await click((await dialogButton("Move to Trash")).rect);
}

const closeDialogs = async () => {
  const s = await ui();
  if (s?.dialog || s?.menu) {
    await key(KEY.escape);
    await sleep(200);
  }
};

/** With RELIEVO_E2E_PICTURES set to a folder: a picture of the app's own window
 * and nothing else on the screen. */
async function windowPicture(name) {
  const folder = process.env.RELIEVO_E2E_PICTURES;
  if (!folder) return;
  await fs.mkdir(folder, { recursive: true });
  const id = await new Promise((resolve) => {
    inputLines = [];
    inputWaiters.push(() => resolve(inputLines.find((l) => l.startsWith("window "))?.split(" ")[1]));
    input.stdin.write(`window ${appPid}\n`);
  });
  if (id) execFileSync("screencapture", ["-x", "-o", "-l", id, path.join(folder, `${name}.png`)]);
}

// --- Scenarios ----------------------------------------------------------------

const results = [];

async function scenario(name, run, { ownLaunch = false } = {}) {
  if (ONLY && !new RegExp(ONLY, "i").test(name)) return;
  process.stdout.write(`  ${name} … `);
  try {
    if (!ownLaunch) await bringToFront();
    await run();
    if (!ownLaunch) await dialogGone();
    results.push({ name, ok: true });
    console.log("ok");
  } catch (e) {
    // Anything may have failed because of it, so it's the run that stops.
    if (movedByHand || e instanceof MouseMovedByHand) throw new MouseMovedByHand("the mouse moved by hand");
    if (e instanceof Skip) {
      results.push({ name, ok: true, skipped: e.message });
      console.log(`skipped: ${e.message}`);
      return;
    }
    results.push({ name, ok: false, message: e.message });
    console.log(`FAILED: ${e.message}`);
    const s = await ui();
    if (s) console.log(`    on screen: page=${s.page} status=${s.status} dialog=${s.dialog?.title ?? "-"} banners=${s.banners.map((b) => b.text.slice(0, 80)).join(" | ") || "-"}`);
    const seen = (await report())?.page;
    if (s) console.log(`    the page: focused=${s.editorFocused} caret=${JSON.stringify(s.caret)} last blocks=${JSON.stringify(s.blocks.slice(-3))} pictures=${JSON.stringify(seen?.images)} last key with Cmd=${JSON.stringify(seen?.lastCommandKey)} mouse=${seen?.recentMouse?.slice(-4).join(" | ")}`);
    await closeDialogs();
  }
}

const equal = (actual, expected, what) => {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};
const ok = (value, what) => {
  if (!value) throw new Error(what);
};

async function linkScenarios(served) {
  for (const [block, text] of [["P", "in paragraph"], ["LI", "in list"], ["BLOCKQUOTE", "in quote"], ["TD", "in cell"], ["H2", "in heading"]]) {
    await scenario(`a link ${text} shows a hand and opens its page`, async () => {
      await openRow("Home", "Home.md");
      const link = await until(`the link ${text}`, (s) => s.links.find((l) => l.text === text));
      await hover(link.rect);
      await until("the hand cursor", (s) => s.underMouse?.cursor === "pointer");
      await click(link.rect);
      await until("Target to open", (s) => s.page === "Target.md");
    });
  }

  await scenario("a wikilink opens its page", async () => {
    await openRow("Home", "Home.md");
    const link = await until("the wikilink", (s) => s.links.find((l) => l.text === "Target"));
    await click(link.rect);
    await until("Target to open", (s) => s.page === "Target.md");
  });

  await scenario("a website opens in the browser, and the app stays where it is", async () => {
    await openRow("Home", "Home.md");
    const before = (await ui()).href;
    const link = await until("the website link", (s) => s.links.find((l) => l.text === "website"));
    served.length = 0;
    await click(link.rect);
    await untilDisk("the browser to ask for the page", async () => served.includes("/hello"), 10000);
    await bringToFront();
    await sleep(500);
    const s = await ui();
    equal(s.page, "Home.md", "the page");
    equal(s.href, before, "the window's address");
  });

  await scenario("a javascript: link does nothing", async () => {
    await openRow("Home", "Home.md");
    const before = (await ui()).href;
    const link = await until("the script link", (s) => s.links.find((l) => l.text === "script"));
    await click(link.rect);
    await sleep(500);
    const s = await ui();
    equal(s.page, "Home.md", "the page");
    equal(s.href, before, "the window's address");
  });

  await scenario("Cmd+click never makes the window navigate", async () => {
    await openRow("Home", "Home.md");
    const before = (await ui()).href;
    const link = await until("the link", (s) => s.links.find((l) => l.text === "in paragraph"));
    await click(link.rect, "cmd");
    await sleep(600);
    equal((await ui()).href, before, "the window's address");
  });

  await scenario("the pencil still edits a link", async () => {
    await openRow("Home", "Home.md");
    const link = await until("the link", (s) => s.links.find((l) => l.text === "in paragraph"));
    // Crepe shows the tooltip only while the editor has focus.
    await clickAt({ x: link.rect.x + link.rect.width + 60, y: link.rect.y + link.rect.height / 2 });
    await hover(link.rect);
    const pencil = await until("the link tooltip's pencil", (s) => s.tooltipEdit);
    await click(pencil);
    await until("the link's field", (s) => s.linkField);
    await key(KEY.escape);
    equal((await ui()).page, "Home.md", "the page");
  });
}

async function navigationScenarios() {
  await scenario("Back and Forward with the buttons", async () => {
    await openRow("Home", "Home.md");
    await openRow("Target", "Target.md");
    const back = (await ui()).nav.find((b) => b.label === "Back");
    await click(back.rect);
    await until("Home again", (s) => s.page === "Home.md");
    const forward = (await ui()).nav.find((b) => b.label === "Forward");
    await click(forward.rect);
    await until("Target again", (s) => s.page === "Target.md");
  });

  await scenario("Cmd+[ and Cmd+] go Back and Forward", async () => {
    await openRow("Home", "Home.md");
    await openRow("Target", "Target.md");
    await key(KEY.bracketLeft, "cmd");
    await until("Home again", (s) => s.page === "Home.md");
    await key(KEY.bracketRight, "cmd");
    await until("Target again", (s) => s.page === "Target.md");
  });

  await scenario("Cmd+[ and Cmd+] go Back and Forward with the Ukrainian layout", async () => {
    inputLines = [];
    await send("layouts");
    const lines = [...inputLines];
    const current = lines.find((l) => l.startsWith("current "))?.slice("current ".length);
    const ukrainian = lines.filter((l) => l.startsWith("layout ")).map((l) => l.slice("layout ".length).split("|")).find(([id, name]) => /ukrain|solovina|\.ua\b/i.test(`${id} ${name}`));
    ok(ukrainian, `no Ukrainian layout is enabled: ${lines.join("; ")}`);
    await send(`layout ${ukrainian[0]}`);
    await sleep(300);
    try {
      await openRow("Home", "Home.md");
      await openRow("Target", "Target.md");
      await key(KEY.bracketLeft, "cmd");
      await until("Home again", (s) => s.page === "Home.md");
      const seen = (await report())?.page?.lastCommandKey;
      console.log(`\n    on ${ukrainian[1]}, the page got ${JSON.stringify(seen)}`);
      equal(seen?.code, "BracketLeft", "the key's position");
      await key(KEY.bracketRight, "cmd");
      await until("Target again", (s) => s.page === "Target.md");
    } finally {
      if (current) await send(`layout ${current}`);
    }
  });

  await scenario("typing in a code block reaches the file", async () => {
    await openRow("Code", "Code.md");
    const line = await until("the code line", (s) => s.code);
    await clickAt({ x: line.x + 60, y: line.y + line.height / 2 });
    await until("the code block to have focus", (s) => s.codeFocused);
    const before = (await ui()).codeText;
    await type("Q");
    await until("the text to change", (s) => s.codeText !== before).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify((await ui()).codeText)}`);
    });
    await untilDisk("the file", async () => (await read("Code.md")).includes("Q"));
    await key(51); // Backspace
    await untilDisk("the file again", async () => !(await read("Code.md")).includes("Q"));
  });

  await scenario("Cmd+[ inside a code block outdents and stays on the page", async () => {
    await openRow("Code", "Code.md");
    const line = await until("the code line", (s) => s.code);
    await clickAt({ x: line.x + 60, y: line.y + line.height / 2 });
    await until("the code block to have focus", (s) => s.codeFocused);
    const before = (await ui()).codeText;
    await key(KEY.bracketLeft, "cmd");
    await until("the line to outdent", (s) => s.codeText !== before).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify((await ui()).codeText)}, focus in the code block: ${(await ui()).codeFocused}`);
    });
    equal((await ui()).page, "Code.md", "the page");
  });
}

async function sidebarScenarios() {
  await scenario("the sidebar arrow is bigger and darker, and always shown", async () => {
    const s = await ui();
    ok(s.arrow, "no arrow in the tree");
    console.log(`\n    arrow: ${JSON.stringify(s.arrow)} icon ${JSON.stringify(s.arrowIcon)}`);
    ok(s.arrowIcon?.width >= 16, `the arrow's icon is ${s.arrowIcon?.width} px wide`);
    equal(s.arrow.visibility, "visible", "visibility");
    ok(Number(s.arrow.opacity) === 1, `opacity ${s.arrow.opacity}`);
    await windowPicture("sidebar");
  });

  await scenario("+ makes a new top-level page", async () => {
    const s = await ui();
    await click(s.newPage);
    await enterName("Brand New");
    await untilDisk("Brand New.md", () => exists("Brand New.md"));
    await until("it to open", (st) => st.page === "Brand New.md");
  });

  await scenario("the row menu makes a subpage", async () => {
    await chooseInMenu("Target", "New subpage");
    await enterName("Sub One");
    await untilDisk("Target/Sub One.md", () => exists("Target/Sub One.md"));
    await until("it to open", (st) => st.page === "Target/Sub One.md");
    equal(await read("Target.md"), "Target page.\n", "the parent's text");
  });

  await scenario("a folder without a page takes a new page", async () => {
    await chooseInMenu("Folder Only", "New page inside");
    await enterName("Fresh");
    await untilDisk("Folder Only/Fresh.md", () => exists("Folder Only/Fresh.md"));
  });

  await scenario("the row menu stays on screen near the bottom and in a scrolled tree", async () => {
    const inside = (menu, s) => menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= s.viewport.width && menu.y + menu.height <= s.viewport.height;
    const lastVisible = (s) => s.rows.filter((r) => r.rect.y + r.rect.height < s.tree.y + s.tree.height - 4).at(-1);
    for (const place of ["at the bottom", "scrolled"]) {
      if (place === "scrolled") {
        const tree = (await ui()).tree;
        await hover(tree);
        await send(`scroll -${SCROLL_LINES}`);
        await sleep(400);
      }
      const s = await ui();
      const r = lastVisible(s);
      await hover(r.rect);
      await click(r.menu);
      const menu = await until(`the menu ${place}`, (st) => st.menu);
      const now = await ui();
      ok(inside(menu.rect, now), `the menu ${place} leaves the window: ${JSON.stringify(menu.rect)} in ${JSON.stringify(now.viewport)}`);
      await key(KEY.escape);
      await until("it to close", (st) => !st.menu);
    }
    await hover((await ui()).tree);
    await send(`scroll ${SCROLL_LINES * 4}`);
    await sleep(400);
  });

  await scenario("a dialog sits above the editor's toolbar, slash menu and block handle", async () => {
    await openRow("Home", "Home.md");
    const block = await until("the editor", (s) => s.editorRect);
    await hover(block, 0.3, 0.05);
    await chooseInMenu("Target", "Rename…");
    await until("the dialog", (s) => s.dialog);
    const s = await ui();
    ok(s.dialog.onTop, "something covers the dialog");
    await key(KEY.escape);
    await until("it to close", (st) => !st.dialog);
  });
}

async function renameScenarios() {
  await scenario("rename: a page others link to, with : in its name", async () => {
    await chooseInMenu("Rename Me", "Rename…");
    await enterName("Renamed: Now");
    await untilDisk("the renamed page", () => exists("Renamed - Now.md"));
    ok(await exists("Renamed - Now/Child.md"), "its subpage didn't move");
    ok(await exists("Renamed - Now/_assets/p.png"), "its image didn't move");
    ok(!(await exists("Rename Me.md")), "the old page is still there");
    ok(/^title: "Renamed: Now"$/m.test(await read("Renamed - Now.md")), "no title: was written");
    const linker = await read("Linker.md");
    ok(!/Rename( |%20)Me/.test(linker), `Linker.md still names the old page: ${linker}`);
    ok(linker.includes('cover: "Renamed - Now/_assets/p.png"'), "cover: didn't follow");
    await assertNoBrokenLinks();
    await until("the row's display title", (s) => row(s, "Renamed: Now"));
    await windowPicture("after-rename");
  });

  await scenario("move: a page with its subpages and images into another page, and back to the top", async () => {
    await chooseInMenu("Mover", "Move to…");
    const option = await until("Dest in the Move dialog", (s) => s.dialog?.options.find((o) => o.label.startsWith("Dest")));
    await click(option.rect);
    await click((await dialogButton("Move")).rect);
    await untilDisk("the moved page", () => exists("Dest/Mover.md"));
    ok(await exists("Dest/Mover/Sub.md"), "its subpage didn't move");
    ok(await exists("Dest/Mover/_assets/m.png"), "its image didn't move");
    equal(await read("Dest/Mover.md"), "Mover body, [back](../Home.md).\n", "its own link");
    await assertNoBrokenLinks();

    await expand("Dest");
    await chooseInMenu("Mover", "Move to…");
    const top = await until("the top level in the Move dialog", (s) => s.dialog?.options.find((o) => /top/i.test(o.label)));
    await click(top.rect);
    await click((await dialogButton("Move")).rect);
    await untilDisk("the page back at the top", () => exists("Mover.md"));
    equal(await read("Mover.md"), "Mover body, [back](./Home.md).\n", "its own link, back");
    await assertNoBrokenLinks();
  });

  await scenario("an edit typed just before a rename is kept, and the page reopens at its new place", async () => {
    await openRow("Typing", "Typing.md");
    const editor = (await ui()).editorRect;
    await caretAtEnd();
    await type("XYZ");
    await chooseInMenu("Typing", "Rename…");
    await enterName("Typing Two");
    await untilDisk("the renamed page", () => exists("Typing Two.md"));
    await until("it to reopen", (s) => s.page === "Typing Two.md");
    ok((await read("Typing Two.md")).includes("XYZ"), "the typed text was lost");
    ok((await ui()).editor.includes("XYZ"), "the editor lost the typed text");
  });
}

const openTrash = async () => {
  const s = await ui();
  await click(s.footer.find((b) => b.label === "Trash…").rect);
  await until("the Trash dialog", (st) => st.dialog?.title === "Trash");
};

const restoreOf = (name) =>
  until(`${name} in the Trash`, (s) => {
    if (!s.dialog?.text.includes(name)) return false;
    return s.dialog.buttons.find((b) => b.label === "Restore" && !b.disabled);
  });

async function trashScenarios() {
  await scenario("delete: it asks first, naming what links in; Restore makes the links work again", async () => {
    const before = await references();
    await chooseInMenu("Del Me", "Move to Trash");
    const dialog = await until("the confirmation", (s) => s.dialog);
    ok(dialog.text.includes("Del Linker"), `the confirmation doesn't name the page linking in: ${dialog.text}`);
    await click((await dialogButton("Move to Trash")).rect);
    await untilDisk("the page to leave", async () => !(await exists("Del Me.md")));
    const trash = await fs.readdir(path.join(WS, ".trash"));
    const held = await Promise.all(trash.map((name) => exists(`.trash/${name}/Del Me.md`)));
    const event = trash.find((name, i) => held[i] && name.endsWith(" deleted"));
    ok(event, `no deleted event in .trash/ holds the page: ${trash}`);
    ok(await exists(`.trash/${event}/Del Me/Kid.md`), "its folder isn't in its event");
    const changes = changesOutside(diffVerdicts(before, await references()), ["Del Me.md", "Del Me"]);
    equal(changes.length, 0, `links broken outside the deleted pages: ${JSON.stringify(changes)}`);
    equal(await read("Del Linker.md"), "[d](Del%20Me.md) and [t](Target.md)\n", "the page linking in");

    await openTrash();
    await click((await restoreOf("Del Me")).rect);
    await until("the restore's note", (s) => s.dialog?.text.includes("is back"));
    await key(KEY.enter);
    await until("Enter to close the dialog", (s) => !s.dialog);
    ok(await exists("Del Me.md"), "the page didn't come back");
    await assertNoBrokenLinks();
  });

  await scenario("restore follows the parent page through a rename", async () => {
    await expand("Parent");
    await deleteRow("Kid Two");
    await untilDisk("the subpage to leave", async () => !(await exists("Parent/Kid Two.md")));
    await chooseInMenu("Parent", "Rename…");
    await enterName("Parent Two");
    await untilDisk("the renamed parent", () => exists("Parent Two.md"));
    await openTrash();
    await click((await restoreOf("Kid Two")).rect);
    await until("the restore's note", (s) => s.dialog?.text.includes("is back"));
    await key(KEY.enter);
    await until("the dialog to close", (s) => !s.dialog);
    ok(await exists("Parent Two/Kid Two.md"), "it didn't come back under the renamed parent");
    equal(await read("Parent Two/Kid Two.md"), "[up](../Parent%20Two.md)\n", "its link to the parent");
    await assertNoBrokenLinks();
  });

  await scenario("a taken name: it asks, Cancel changes nothing, and it comes back as Name (2)", async () => {
    await deleteRow("Taken");
    await untilDisk("the page to leave", async () => !(await exists("Taken.md")));
    await click((await ui()).newPage);
    await enterName("Taken");
    await untilDisk("the new page", () => exists("Taken.md"));
    const fresh = await read("Taken.md");

    await openTrash();
    await click((await restoreOf("Taken")).rect);
    await until("the question", (s) => s.dialog?.text.includes("Taken (2)"));
    await click((await dialogButton("Cancel")).rect);
    await sleep(300);
    ok(!(await exists("Taken (2).md")), "Cancel restored it");
    await click((await restoreOf("Taken")).rect);
    await until("the question", (s) => s.dialog?.text.includes("Taken (2)"));
    await key(KEY.enter);
    await untilDisk("Taken (2).md", () => exists("Taken (2).md"));
    await until("the restore's note", (s) => s.dialog?.text.includes("is back"));
    await key(KEY.enter);
    await until("the dialog to close", (s) => !s.dialog);
    equal(await read("Taken.md"), fresh, "the new page");
    ok((await read("Taken (2).md")).includes("The old one."), "the old text");
    ok(/^title: "?Taken"?$/m.test(await read("Taken (2).md")), "no title: on the restored page");
  });
}

// PLAN "Empty trash and cleanup" (2026-12-01): the File menu's two commands,
// clicked in the real menu bar. Run after the other trash scenarios: Empty
// Trash removes everything .trash/ holds by then.
async function cleanupScenarios() {
  await scenario("File > Clean Up Unused Images… moves only the unused file to .trash/, and Restore brings it back", async () => {
    await fs.mkdir(path.join(WS, "Cleanup/_assets"), { recursive: true });
    await fs.writeFile(path.join(WS, "Cleanup.md"), "![u](Cleanup/_assets/used.png)\n");
    await fs.writeFile(path.join(WS, "Cleanup/_assets/used.png"), "used");
    await fs.writeFile(path.join(WS, "Cleanup/_assets/spare.png"), "spare");
    await menuClick("File", "Clean Up Unused Images…");
    const question = await until("the question", (s) => s.dialog?.text.includes("Cleanup/_assets/spare.png") && s.dialog);
    ok(!question.text.includes("Cleanup/_assets/used.png"), `a used file is offered: ${question.text}`);
    await click((await dialogButton("Move to Trash")).rect);
    await untilDisk("the unused file to leave", async () => !(await exists("Cleanup/_assets/spare.png")));
    ok(await exists("Cleanup/_assets/used.png"), "the used file went too");
    await openTrash();
    await click((await restoreOf("spare.png")).rect);
    await until("the restore's note", (s) => s.dialog?.text.includes("is back"));
    await key(KEY.enter);
    await until("the dialog to close", (s) => !s.dialog);
    equal(await read("Cleanup/_assets/spare.png"), "spare", "the restored file");
    await assertNoBrokenLinks();
  });

  await scenario("File > Empty Trash… asks first; Cancel changes nothing; Empty Trash leaves .trash/ empty and the notebook as it was", async () => {
    await fs.mkdir(path.join(WS, ".trash/Leftover"), { recursive: true });
    await fs.writeFile(path.join(WS, ".trash/Leftover/Old.md"), "old\n");
    const before = await fs.readdir(path.join(WS, ".trash"));
    const outside = (await references()).length;
    await menuClick("File", "Empty Trash…");
    await until("the question", (s) => s.dialog?.title === "Empty the trash?" && s.dialog.text.includes("removed for good"));
    await click((await dialogButton("Cancel")).rect);
    await until("the dialog to close", (s) => !s.dialog);
    equal((await fs.readdir(path.join(WS, ".trash"))).join("|"), before.join("|"), ".trash/ after Cancel");

    await menuClick("File", "Empty Trash…");
    await click((await dialogButton("Empty Trash")).rect);
    await untilDisk(".trash/ to be empty", async () => (await fs.readdir(path.join(WS, ".trash"))).length === 0);
    ok(await exists(".trash"), ".trash/ itself was removed");
    equal((await references()).length, outside, "references outside .trash/");
    await assertNoBrokenLinks();
  });
}

// BB-11, FORMAT "File names": a page that would take the name of a page in
// another folder asks first (the owner's decision of 2026-12-01).
async function sameNameScenarios() {
  const asked = () =>
    // until() returns what the check returns: the screen, not `true`.
    until("the question about the name", (s) => (s.dialog?.title === "Another page is named “Twin”" && s.dialog.input?.focused ? s : null)).catch(async (e) => {
      const d = (await ui()).dialog;
      throw new Error(`${e.message}: ${JSON.stringify({ title: d?.title, text: d?.text, input: d?.input })}`);
    });

  await scenario("same name: a new page named like one in another folder asks first; Enter takes the free name offered", async () => {
    await click((await ui()).newPage);
    await enterName("Twin");
    const s = await asked();
    ok(s.dialog.text.includes("“Twin” would have the same name as “Twin Box/Twin”"), `it doesn't name both pages: ${s.dialog.text}`);
    ok(s.dialog.text.includes("“Twin Hub”: [[Twin]]"), `it doesn't list the link: ${s.dialog.text}`);
    equal(s.dialog.input.value, "Twin (2)", "the name offered");
    equal(
      JSON.stringify(s.dialog.buttons.map((b) => b.label)),
      JSON.stringify(["Use this name", "Add the folder to the links", "Keep the name", "Cancel"]),
      "the answers",
    );
    ok(!(await exists("Twin.md")), "the page was made before the answer");
    await key(KEY.enter);
    await dialogGone();
    await untilDisk("Twin (2).md", () => exists("Twin (2).md"));
    await until("it to open", (st) => st.page === "Twin (2).md");
    equal(await read("Twin Hub.md"), "Opens [[Twin]] here.\n", "the page with the link");
    ok(!(await exists("Twin.md")), "Twin.md was made too");
  });

  await scenario("same name: Cancel makes nothing; Add the folder makes the page and the link keeps opening the old one", async () => {
    await click((await ui()).newPage);
    await enterName("Twin");
    await asked();
    await click((await dialogButton("Cancel")).rect);
    await dialogGone();
    await sleep(300);
    ok(!(await exists("Twin.md")), "Cancel made the page");
    equal(await read("Twin Hub.md"), "Opens [[Twin]] here.\n", "the page with the link, after Cancel");

    await click((await ui()).newPage);
    await enterName("Twin");
    await asked();
    await click((await dialogButton("Add the folder to the links")).rect);
    await dialogGone();
    await untilDisk("Twin.md", () => exists("Twin.md"));
    await until("it to open", (st) => st.page === "Twin.md");
    equal(await read("Twin Hub.md"), "Opens [[Twin Box/Twin]] here.\n", "the page with the link");
    await assertNoBrokenLinks();
    // A click on the link opens the page it opened before.
    await openRow("Twin Hub", "Twin Hub.md");
    const link = await until("the link", (st) => st.links.find((l) => l.text.includes("Twin")));
    await click(link.rect);
    await until("Twin Box/Twin to open", (st) => st.page === "Twin Box/Twin.md");
  });
}

/** The caret in a new block at the end of the open page. */
async function caretInNewBlock() {
  const editor = (await ui()).editorRect;
  await caretAtEnd();
  await key(KEY.enter);
}

/** Types `/page` and picks it with Enter. */
async function choosePage() {
  await type("/page");
  await until("the slash menu with Page", (s) => s.slash?.items.length === 1 && s.slash.items[0].label === "Page").catch(async (e) => {
    throw new Error(`${e.message}: ${JSON.stringify((await ui()).slash)}`);
  });
  await key(KEY.enter);
}

async function cardScenarios() {
  await scenario("cards: a lone link or wikilink draws as a card with icon, title and its page's first three lines; a list item or #heading link doesn't", async () => {
    await openRow("V Cards", "V Cards.md");
    const s = await until("the cards with their first lines", (st) => st.cards.length >= 4 && st.cards[0].line && st);
    equal(s.cards.map((c) => c.title).join(" | "), "Goals card | Wiki card | Quoted card | Gone card", "the cards");
    // Three lines (docs/DECISIONS.md, "A card shows three lines of its page").
    const lines = "Intro line.\nJump\nFiller.";
    equal(s.cards[0].line, lines, "the lines");
    equal(s.cards[0].icon, "🚀", "the icon");
    equal(s.cards[1].line, lines, "a wikilink's card");
    equal(s.cards[2].line, lines, "a card in a quote");
    ok(s.links.some((l) => l.text === "List link"), "the list item's link");
    ok(s.links.some((l) => l.text === "Heading link"), "the #heading link");
    await hover(s.cards[0].rect, 0.8, 0.8);
    await until("the hand cursor", (st) => st.underMouse?.cursor === "pointer");
    await windowPicture("cards");
    equal(await read("V Cards.md"), V_CARDS, "the page");
    equal((await ui()).status, "clean", "the status");
  });

  await scenario("cards: a click anywhere on one opens its page; nothing is written", async () => {
    const before = await read("V Cards/Goals.md");
    await openRow("V Cards", "V Cards.md");
    for (const [title, where] of [["Goals card", [0.1, 0.5]], ["Wiki card", [0.8, 0.8]], ["Quoted card", [0.5, 0.8]]]) {
      const card = await until(`the card ${title}`, (s) => s.cards.find((c) => c.title === title));
      await clickAt(centre(card.rect, ...where));
      await until("Goals to open", (s) => s.page === "V Cards/Goals.md");
      await click((await ui()).nav.find((b) => b.label === "Back").rect);
      await until("the cards again", (s) => s.page === "V Cards.md" && s.cards.length >= 4);
      await sleep(300);
    }
    equal(await read("V Cards.md"), V_CARDS, "the page");
    equal(await read("V Cards/Goals.md"), before, "the page it opened");
  });

  await scenario("cards: a deleted page's card shows as missing, and Restore makes it work again", async () => {
    await expand("V Cards");
    await deleteRow("Gone");
    await untilDisk("the page to leave", async () => !(await exists("V Cards/Gone.md")));
    await openRow("V Cards", "V Cards.md");
    const restore = await until("Restore on the missing card", (s) => {
      const card = s.cards.find((c) => c.title === "Gone card");
      return card?.missing && card.line === "Page not found" && card.buttons.find((b) => b.label === "Restore");
    });
    equal(await read("V Cards.md"), V_CARDS, "the page");
    await windowPicture("card-missing");
    await click(restore.rect);
    await untilDisk("the page to come back", () => exists("V Cards/Gone.md"));
    await until("the card to work again", (s) => {
      const card = s.cards.find((c) => c.title === "Gone card");
      return card && !card.missing && card.line === "Gone first line.";
    });
    await assertNoBrokenLinks();
    equal(await read("V Cards.md"), V_CARDS, "the page");
  });

  await scenario("cards: Remove card takes the link out of the page and nothing else", async () => {
    await expand("V Cards");
    await deleteRow("Temp");
    await untilDisk("the page to leave", async () => !(await exists("V Cards/Temp.md")));
    await openRow("Holder", "V Cards/Holder.md");
    const remove = await until("Remove card", (s) => s.cards.find((c) => c.title === "Temp card")?.buttons.find((b) => b.label === "Remove card"));
    await click(remove.rect);
    await untilDisk("the page to be saved", async () => (await read("V Cards/Holder.md")) === "Keep.\n");
    const trash = await fs.readdir(path.join(WS, ".trash"));
    ok(trash.some((name) => name.endsWith(" deleted")), "the deleted page isn't in .trash/");
    ok(!(await exists("V Cards/Temp.md")), "Remove card restored the page");
  });

  await scenario("cards: text selected and typed around one comes back byte for byte", async () => {
    await openRow("V Cards", "V Cards.md");
    // The last line is a card, and a click on a card opens it: click the first.
    const first = (await report()).page.blocks.find((b) => b.text && b.rect);
    await clickAt({ x: first.rect.x + first.rect.width - 6, y: first.rect.y + first.rect.height / 2 });
    await key(KEY.down, "cmd");
    await type("§");
    await untilDisk("the page", async () => (await read("V Cards.md")).includes("§"));
    await key(51); // Backspace
    await untilDisk("the page again", async () => !(await read("V Cards.md")).includes("§"));
    const now = await read("V Cards.md");
    for (const line of V_CARDS.split("\n")) ok(now.includes(line), `lost from the page: ${line}`);
  });
}

async function slashPageScenarios() {
  await scenario("/page: cancelling the dialog leaves everything as it was", async () => {
    await openRow("V Paste", "V Paste.md");
    await caretInNewBlock();
    await choosePage();
    await until("the name field", (s) => s.dialog?.input?.focused);
    await key(KEY.escape);
    await until("it to close", (s) => !s.dialog);
    await sleep(900);
    equal(await read("V Paste.md"), "Paste here.\n", "the page");
    ok(!(await exists("V Paste")), "a folder was made");
    equal((await ui()).page, "V Paste.md", "the page open");
    // The next scenario starts from the file, without this one's empty block.
    await openRow("Target", "Target.md");
  });

  await scenario("/page: makes the subpage, inserts its card at the cursor, and stays on the page", async () => {
    await openRow("V Paste", "V Paste.md");
    await caretInNewBlock();
    await choosePage();
    await enterName("Fresh Sub");
    await untilDisk("the subpage", () => exists("V Paste/Fresh Sub.md"));
    await dialogGone();
    await until("its card", (s) => s.cards.find((c) => c.title === "Fresh Sub"));
    equal((await ui()).page, "V Paste.md", "the page open");
    await untilDisk("the page to be saved", async () => (await read("V Paste.md")) === "Paste here.\n\n[Fresh Sub](./V%20Paste/Fresh%20Sub.md)\n");
    await until("its row", (s) => row(s, "Fresh Sub"));
    await type("After");
    await untilDisk("typing after the card", async () => (await read("V Paste.md")).endsWith("[Fresh Sub](./V%20Paste/Fresh%20Sub.md)\n\nAfter\n"));
    await assertNoBrokenLinks();
    const card = (await ui()).cards.find((c) => c.title === "Fresh Sub");
    await clickAt(centre(card.rect, 0.8, 0.8));
    await until("the subpage to open", (s) => s.page === "V Paste/Fresh Sub.md");
  });

  await scenario("/page: in the middle of a page, what is typed next is a block of its own", async () => {
    await openRow("V Mid", "V Mid.md");
    const first = await until("the first block", (s) => s.blocks.find((b) => b.text === "First."));
    await clickAt(centre(first.rect, 0.9, 0.5));
    await key(KEY.enter);
    await choosePage();
    await enterName("Mid Sub");
    await dialogGone();
    await untilDisk("the card with no blank line saved", async () => (await read("V Mid.md")) === "First.\n\n[Mid Sub](./V%20Mid/Mid%20Sub.md)\n\nLast.\n");
    await type("typed");
    await untilDisk("the typing", async () => (await read("V Mid.md")) === "First.\n\n[Mid Sub](./V%20Mid/Mid%20Sub.md)\n\ntyped\n\nLast.\n");
  });

  await scenario("/page: at the end of a quote, what is typed next stays in the quote", async () => {
    await openRow("V Mid Quote", "V Mid Quote.md");
    const quote = await until("the quote", (s) => s.blocks.find((b) => b.text === "Quoted."));
    await clickAt(centre(quote.rect, 0.9, 0.5));
    await key(KEY.enter);
    await choosePage();
    await enterName("Quote Sub");
    await dialogGone();
    await until("its card", (s) => s.cards.find((c) => c.title === "Quote Sub"));
    await type("zzz");
    await untilDisk("the typing", async () => (await read("V Mid Quote.md")) === "> Quoted.\n>\n> [Quote Sub](./V%20Mid%20Quote/Quote%20Sub.md)\n>\n> zzz\n\nLast.\n");
  });

  await scenario("/page: in a table cell, what is typed next stays in the cell, outside the link", async () => {
    await openRow("V Table", "V Table.md");
    const table = await until("the table", (s) => s.blocks.find((b) => b.text.startsWith("A")));
    // The row under the header, where the empty cell is.
    await clickAt(centre(table.rect, 0.3, 0.75));
    // Stock Crepe sets a cell's selection a frame after the click.
    await sleep(100);
    await choosePage();
    await enterName("Cell Sub");
    await dialogGone();
    await untilDisk("the link in the cell", async () => (await read("V Table.md")).includes("| [Cell Sub](./V%20Table/Cell%20Sub.md) |"));
    await type("typed");
    await untilDisk("the typing", async () => {
      const text = await read("V Table.md");
      return text.includes("| [Cell Sub](./V%20Table/Cell%20Sub.md)typed |") && text.endsWith("\n\nLast.\n");
    });
  });

  await scenario("a page ending in a card: a click below it gives a line to type on, and the card stays a card", async () => {
    const text = await read("V Ends.md");
    await openRow("V Ends", "V Ends.md");
    await until("the card", (s) => s.cards.find((c) => c.title === "Goals card"));
    const editor = (await ui()).editorRect;
    await clickAt({ x: editor.x + editor.width / 2, y: editor.y + editor.height - 6 });
    // A click is no edit.
    await sleep(900);
    equal(await read("V Ends.md"), text, "the page after the click");
    equal((await ui()).page, "V Ends.md", "the page open");
    await type("typed");
    await untilDisk("the typing", async () => (await read("V Ends.md")) === `${text}\ntyped\n`);
    await until("the card still there", (s) => s.cards.find((c) => c.title === "Goals card"));
  });
}

/** Types `before`, `[[` and `query`, and waits for the picker to show what it finds.
 * Never right after a link: typed there, text would go into the link. */
async function openPicker(before, query, check = (p) => p.options.length > 0) {
  await type(`${before}[[${query}`);
  return until(`the page picker for "${query}"`, (s) => s.picker && check(s.picker) && s.picker).catch(async (e) => {
    throw new Error(`${e.message}: ${JSON.stringify((await ui()).picker)}`);
  });
}

/** The oracle's verdicts on the links in `page`. */
const linksIn = async (page) => (await references()).filter((r) => r.source === page);

async function pickerScenarios() {
  await scenario("[[ picker: it lists pages under the caret; Enter picks; the saved link is relative and the oracle finds it", async () => {
    await openRow("V Pick", "V Pick.md");
    await caretAtEnd();
    const picker = await openPicker(" ", "goals", (p) => p.options[0]?.title === "Goals");
    // Under the caret's line itself (its bottom), as the WebKit test checks;
    // the paragraph's top let a list that covers the line pass.
    const { caret } = await ui();
    ok(caret && picker.rect.y >= caret.bottom - 1, `the list isn't under the line: ${JSON.stringify([picker.rect, caret])}`);
    equal(picker.activeDescendant, picker.options[0].id, "the editor's aria-activedescendant");
    await windowPicture("page-picker");
    await key(KEY.enter);
    await until("the picker to close", (s) => !s.picker);
    await untilDisk("the link", async () => (await read("V Pick.md")) === "Pick here. [Goals](./V%20Cards/Goals.md)\n");
    const [link] = await linksIn("V Pick.md");
    equal(`${link.verdict} ${link.target} ${link.reach}`, "ok V Cards/Goals.md relative", "the oracle");
    await type(" next");
    await untilDisk("typing after it, outside the link", async () => (await read("V Pick.md")) === "Pick here. [Goals](./V%20Cards/Goals.md) next\n");
    await assertNoBrokenLinks();
  });

  await scenario("[[ picker: a click picks; a page named What? gets its ? bare", async () => {
    await openRow("V Pick", "V Pick.md");
    await caretAtEnd();
    // The line ends in " next", plain text.
    const picker = await openPicker(" ", "what", (p) => p.options.some((o) => o.title === "What?"));
    const what = picker.options.find((o) => o.title === "What?");
    await clickAfterTyping(what.rect, () => !ui_?.picker);
    await until("the picker to close", (s) => !s.picker);
    await untilDisk("the link", async () => (await read("V Pick.md")).endsWith(" next [What?](./What?.md)\n"));
    equal((await ui()).editorFocused, true, "the editor keeps the focus");
    const link = (await linksIn("V Pick.md")).find((r) => r.written === "./What?.md");
    equal(`${link?.verdict} ${link?.target}`, "ok What?.md", "the oracle");
  });

  await scenario("[[ picker: arrows move through the list and Enter picks the one they are on", async () => {
    await openRow("V Pick", "V Pick.md");
    // The line ends in a link: a line of its own.
    await caretInNewBlock();
    const picker = await openPicker("", "", (p) => p.options.length >= 3);
    await key(KEY.down);
    await key(KEY.down);
    await key(KEY.up);
    await key(KEY.down);
    const active = await until("the third page active", (s) => s.picker?.options[2]?.active && s.picker);
    const chosen = active.options[2];
    equal(chosen.path, picker.options[2].path, "the list changed under the keys");
    equal(active.activeDescendant, chosen.id, "the editor's aria-activedescendant");
    await key(KEY.enter);
    await until("the picker to close", (s) => !s.picker);
    await untilDisk("the link", async () => (await linksIn("V Pick.md")).some((r) => r.target === chosen.path && r.verdict === "ok"));
    ok((await read("V Pick.md")).includes(`[${chosen.title}](`), "the link's text isn't the page's title");
    await assertNoBrokenLinks();
  });

  await scenario("[[ picker: Escape closes it and leaves the typed text; typing on doesn't open it again", async () => {
    await openRow("V Pick", "V Pick.md");
    await caretInNewBlock();
    await openPicker("", "zz", (p) => p.empty === "No matching pages");
    await key(KEY.escape);
    await until("the picker to close", (s) => !s.picker);
    await type("z");
    await sleep(500);
    equal((await ui()).picker, null, "the picker after typing on");
    await untilDisk("the typed text", async () => (await read("V Pick.md")).endsWith("\n\n\\[\\[zzz\n"));
  });

  await scenario("[[ picker: not after ^ (a footnote to Obsidian); with the caret moved back into the query, Enter takes all of it", async () => {
    await openRow("V Pick", "V Pick.md");
    const toGoals = async () => (await linksIn("V Pick.md")).filter((r) => r.target === "V Cards/Goals.md" && r.verdict === "ok").length;
    const before = await toGoals();
    await caretInNewBlock();
    await type("2^[[");
    await sleep(500);
    equal((await ui()).picker, null, "the picker after ^[[");
    await openPicker(" ", "goals", (p) => p.options[0]?.title === "Goals");
    await key(KEY.left);
    await key(KEY.left);
    await sleep(300);
    equal((await ui()).picker?.options[0]?.title, "Goals", "the first page with the caret back in the query");
    await key(KEY.enter);
    await until("the picker to close", (s) => !s.picker);
    // No "ls" left after the link, and no `^[` right before it.
    await untilDisk("the link", async () => (await read("V Pick.md")).endsWith(" [Goals](./V%20Cards/Goals.md)\n"));
    ok(!(await read("V Pick.md")).includes("^[Goals"), "a ^ right before the link");
    equal(await toGoals(), before + 1, "the oracle's links to Goals");
  });

  await scenario("[[ picker: from a subpage the link goes up with ../", async () => {
    await expand("V Pick");
    // Its own title: openRow takes the first row with it, and V Copy has a Deep.
    await openRow("Pick Sub", "V Pick/Pick Sub.md");
    await caretAtEnd();
    await openPicker(" ", "target", (p) => p.options[0]?.title === "Target");
    await key(KEY.enter);
    await untilDisk("the link", async () => (await read("V Pick/Pick Sub.md")) === "Sub. [Target](../Target.md)\n");
    const [link] = await linksIn("V Pick/Pick Sub.md");
    equal(`${link.verdict} ${link.target} ${link.reach}`, "ok Target.md relative", "the oracle");
  });
}

async function pasteScenarios() {
  await scenario("paste: links, images and cards copied from another folder's page still point where they did", async () => {
    const kept = execFileSync("pbpaste", { encoding: "utf8" });
    try {
      await expand("V Copy");
      await openRow("Deep", "V Copy/Deep.md");
      const editor = (await ui()).editorRect;
      await clickAt({ x: editor.x + editor.width * 0.8, y: editor.y + 14 });
      await key(KEY.a, "cmd");
      await key(KEY.c, "cmd");
      await sleep(300);
      await openRow("V Paste", "V Paste.md");
      await caretInNewBlock();
      await key(KEY.v, "cmd");
      const expected = [
        "[near](./V%20Copy/Near.md)",
        "[up](./V%20Cards.md#Head)",
        "![pic](./V%20Copy/_assets/c.png)",
        "[[Near]]",
        "[site](https://example.com/)",
        "[Card](./V%20Cards.md)",
      ];
      await untilDisk("the pasted text", async () => (await read("V Paste.md")).includes("[Card]"), 6000);
      const pasted = await read("V Paste.md");
      for (const part of expected) ok(pasted.includes(part), `not in the page: ${part}\n${pasted}`);
      await until("the pasted card", (s) => s.cards.find((c) => c.title === "Card"));
      await assertNoBrokenLinks();
      ok(await exists("V Copy/_assets/c.png"), "the image moved");
    } finally {
      execFileSync("pbcopy", { input: kept });
    }
  });

  await scenario("paste: a block dragged by its handle afterwards keeps its links", async () => {
    const kept = execFileSync("pbpaste", { encoding: "utf8" });
    try {
      await expand("V Copy");
      await openRow("Deep", "V Copy/Deep.md");
      const from = (await ui()).editorRect;
      await clickAt({ x: from.x + from.width * 0.8, y: from.y + 14 });
      await key(KEY.a, "cmd");
      await key(KEY.c, "cmd");
      await sleep(300);
      await openRow("V Drag", "V Drag.md");
      await caretInNewBlock();
      await key(KEY.v, "cmd");
      await untilDisk("the pasted text", async () => (await read("V Drag.md")).includes("[Card]"), 6000);
      const [one, two] = (await until("the blocks", (s) => s.blocks.length > 3 && s.blocks)).filter((b) => b.text);
      await hover(one.rect, 0.35, 0.5);
      const grip = await settledGrip();
      await dragBetween(centre(grip), centre(two.rect, 0.4, 0.85));
      await untilDisk("the block moved", async () => (await read("V Drag.md")).startsWith("[goal](#Goal) two\n\n[own](V%20Paste.md) one\n"), 6000);
      await assertNoBrokenLinks();
    } finally {
      execFileSync("pbcopy", { input: kept });
    }
  });
}

async function headingScenarios() {
  const headingNearTop = (s) => {
    const heading = s.headings.find((h) => h.text === "My Goals");
    return heading?.rect && heading.rect.y >= -2 && heading.rect.y < s.viewport.height * 0.3 && heading;
  };

  await scenario("#heading: a clicked link opens the page scrolled to it", async () => {
    await openRow("V Cards", "V Cards.md");
    const link = await until("the link", (s) => s.links.find((l) => l.text === "Heading link"));
    await click(link.rect);
    await until("the page", (s) => s.page === "V Cards/Goals.md");
    await until("the heading near the top", headingNearTop).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify((await ui()).headings)}`);
    });
  });

  await scenario("#heading: a link on the same page scrolls there", async () => {
    // Opened afresh: the scenario before left it scrolled.
    await openRow("V Cards", "V Cards.md");
    await expand("V Cards");
    await openRow("Goals", "V Cards/Goals.md");
    await sleep(300);
    const top = await ui();
    ok(!headingNearTop(top), "the heading is on screen before the click");
    const link = top.links.find((l) => l.text === "Jump");
    await click(link.rect);
    await until("the heading near the top", headingNearTop);
    equal((await ui()).page, "V Cards/Goals.md", "the page");
    equal(await read("V Cards/Goals.md").then((t) => t.includes("[Jump](#My%20Goals)")), true, "the page's text");
  });
}

async function otherScenarios() {
  await scenario("the window's title shows a page's display title", async () => {
    await openRow("Q1: Plan", "Q1 - Plan.md");
    await untilDisk("the title", async () => (await windowTitle()).includes("Q1: Plan"));
  });

  await scenario("a pasted screenshot goes to the page's _assets and is shown", async () => {
    const image = path.join(WORK, "shot.png");
    await fs.writeFile(image, PNG);
    // The person's clipboard comes back afterwards (its text; not images or files).
    const kept = execFileSync("pbpaste", { encoding: "utf8" });
    await send(`image ${image}`);
    try {
      await openRow("Pictures", "Pictures.md");
      const editor = (await ui()).editorRect;
      await clickAt({ x: editor.x + editor.width * 0.8, y: editor.y + 14 });
      await key(KEY.v, "cmd");
      await untilDisk("the image file", async () => {
        const files = await fs.readdir(path.join(WS, "Pictures/_assets")).catch(() => []);
        return files.some((f) => f.endsWith(".png") || f.endsWith(".tiff"));
      }, 10000);
      await untilDisk("the image in the text", async () => (await read("Pictures.md")).includes("](./Pictures/_assets/"), 10000);
      await until("the image to show", async () => (await report())?.page?.images?.some((i) => i.loaded));
    } finally {
      execFileSync("pbcopy", { input: kept });
    }
  });

  await scenario("a write that fails: the bar says so, and Discard puts the edits in .trash", async () => {
    await openRow("Locked", "Locked.md");
    execFileSync("chflags", ["uchg", path.join(WS, "Locked.md")]);
    try {
      const editor = (await ui()).editorRect;
      await caretAtEnd();
      await type("Q");
      const discard = await until("the error bar", (s) => s.banners.flatMap((b) => b.buttons).find((b) => /Discard/.test(b.label)), 12000);
      await click(discard.rect);
      await until("the edits to go", (s) => !s.editor.includes("Q") || s.banners.some((b) => /\.trash/.test(b.text)));
    } finally {
      execFileSync("chflags", ["nouchg", path.join(WS, "Locked.md")]);
    }
    const trash = await fs.readdir(path.join(WS, ".trash"));
    const event = trash.find((name) => name.endsWith(" unsaved edits"));
    ok(event, `no unsaved edits in .trash/: ${trash}`);
    ok((await read(`.trash/${event}/Locked.md`)).includes("Q"), "the edits aren't in .trash");
    equal(await read("Locked.md"), "Locked body.\n", "the page");
  });

  await scenario("a write that fails, restored: the unsaved edits come back as Name (2), never over the page", async () => {
    const page = await read("Locked.md");
    await openTrash();
    await click((await restoreOf("Locked")).rect);
    await until("the question", (s) => s.dialog?.text.includes("Locked (2)"));
    await key(KEY.enter);
    await untilDisk("Locked (2).md", () => exists("Locked (2).md"));
    await until("the restore's note", (s) => s.dialog?.text.includes("is back"));
    await key(KEY.enter);
    await until("the dialog to close", (s) => !s.dialog);
    equal(await read("Locked.md"), page, "the page");
    ok((await read("Locked (2).md")).includes("Q"), "the edits aren't in Locked (2).md");
    ok(/^title: "?Locked"?$/m.test(await read("Locked (2).md")), "no title: on the restored copy");
  });
}

async function secondLaunchScenarios() {
  await scenario("a newer format opens read-only: a banner, nothing saved, links still open", async () => {
    const dir = path.join(WORK, "newer");
    await writeTree(dir, { ".notebook-app/format.json": '{"format": "9.9"}\n', "Home.md": "[to](Target.md) text.\n", "Target.md": "Target.\n" });
    await launch(dir, "Home.md");
    await calibrate();
    try {
      await until("the banner", (s) => s.banners.some((b) => /read-only/.test(b.text)) || s.editable === "false");
      await until("a read-only editor", (s) => s.editable === "false");
      const editor = (await ui()).editorRect;
      await clickAt({ x: editor.x + editor.width * 0.8, y: editor.y + 10 });
      await type("nope");
      await sleep(1200);
      equal(await fs.readFile(path.join(dir, "Home.md"), "utf8"), "[to](Target.md) text.\n", "the page");
      const link = await until("the link", (s) => s.links.find((l) => l.text === "to"));
      await click(link.rect);
      await until("Target to open", (s) => s.page === "Target.md");
    } finally {
      await quit();
    }
  }, { ownLaunch: true });

  await scenario("the format question: Yes writes .notebook-app/format.json", async () => {
    const dir = path.join(WORK, "unmarked");
    await writeTree(dir, { "Home.md": "Home.\n" });
    await launch(dir, "Home.md");
    await calibrate();
    try {
      const yes = await until("the question", (s) => s.banners.flatMap((b) => b.buttons).find((b) => b.label === "Yes"));
      equal(await fs.stat(path.join(dir, ".notebook-app")).then(() => true, () => false), false, "written before the answer");
      await click(yes.rect);
      await untilDisk("the marker", async () => fs.stat(path.join(dir, ".notebook-app/format.json")).then(() => true, () => false));
      equal(await fs.readFile(path.join(dir, "Home.md"), "utf8"), "Home.\n", "the page");
    } finally {
      await quit();
    }
  }, { ownLaunch: true });
}

// --- When saving fails (gap check 2026-11-17, item 9b; night run 2026-11-24) ----
//
// Each runs on a workspace of its own, with a launch of its own: a page the
// app can't save keeps it from quitting, so nothing here may leak into the
// next scenario. A locked file (`chflags uchg`) or a folder without write
// permission makes the write fail; unlocking lets it through.

const MARKED = { ".notebook-app/format.json": '{"format": "0.9"}\n' };
const appAlive = () => new Promise((resolve) => execFile("pgrep", ["-f", DEV_APP], (_, out) => resolve(!!out?.trim())));
/** Clicks an item of the app's menu bar (System Events; `menu` is the bar
 * item's name, or its index), and throws when it can't: a request that never
 * reached the app must not pass as one it refused. */
const menuClick = (menu, item) =>
  new Promise((resolve, reject) => {
    const bar = typeof menu === "number" ? `menu bar item ${menu}` : `menu bar item "${menu}"`;
    execFile(
      "osascript",
      ["-e", `tell application "System Events" to tell (first process whose unix id is ${appPid}) to click menu item "${item}" of menu 1 of ${bar} of menu bar 1`],
      (error, _out, errOut) => (error ? reject(new Error(`the menu item ${item}: ${String(errOut || error.message).trim()}`)) : resolve()),
    );
  });
const chooseQuit = () => menuClick(2, "Quit Relievo");
/** Closes the window as File (or Window) > Close Window does. */
const chooseCloseWindow = () => menuClick("File", "Close Window").catch(() => menuClick("Window", "Close Window"));
const readIn = (dir, rel) => fs.readFile(path.join(dir, rel), "utf8");
/** The folder the dev app keeps `dir`'s recovery copies in (recovery.rs). */
const recoveryFolder = (dir) =>
  path.join(homedir(), "Library/Application Support/io.github.humantolik.relievo.dev/recovery", createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 32));

/** Every file under `root` (relative paths), dot entries included. */
async function filesUnder(root) {
  const out = [];
  const walk = async (rel) => {
    for (const entry of await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else out.push(child);
    }
  };
  await walk("");
  return out;
}

/** A click the page is sure to have got: right after typing, macOS's text
 * panel by the caret takes the first click, so it's clicked again then. */
async function clickReached(rect) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = (await report())?.page?.lastMouse?.seq ?? 0;
    await click(rect);
    const end = Date.now() + 900;
    while (Date.now() < end) {
      const m = (await report())?.page?.lastMouse;
      if (m && m.seq > before && m.type === "click") return;
      await sleep(80);
    }
  }
  throw new Error("the page never got the click");
}

/** The window is there and its page still reports (a closed window's last
 * report stays in the file, so its age is checked too). */
async function windowStillOpen() {
  const title = await windowTitle();
  const age = Date.now() - (await fs.stat(REPORT)).mtimeMs;
  return title !== "" && age < 1500;
}

/** Launches the app on a new workspace `name` holding `files`, with `open`
 * showing, runs `body(dir)`, and quits. Whatever `body` locks it must unlock
 * (in a finally); if the app still runs after Quit it is killed, so the next
 * launch finds no app. */
async function ownWorkspace(name, files, open, body) {
  // A folder of its own on every run: a run started again after the mouse
  // moved by hand mustn't find this one's files, settings or recovery copies.
  const dir = path.join(WORK, `${name}-${runNumber}`);
  await writeTree(dir, files);
  try {
    await launch(dir, open);
    await calibrate();
    await until(`${open} to open`, (s) => s.page === open && s.editor.length > 0, 15000);
    await body(dir);
  } finally {
    if (await appAlive()) await quit();
    else {
      app?.kill();
      await sleep(500);
    }
    if (await appAlive()) {
      try {
        execFileSync("pkill", ["-9", "-f", DEV_APP]);
      } catch {
        // gone meanwhile
      }
      await sleep(500);
    }
  }
}

/** Types `text` at the end of the open page with `file` (absolute) locked,
 * and waits for the error bar. */
async function typeIntoLocked(file, text) {
  execFileSync("chflags", ["uchg", file]);
  await caretAtEnd();
  await type(text);
  await bannerButton("Try again", 12000);
}

async function saveFailureScenarios() {
  await scenario("the format question: No, don't ask again writes nothing, and the next launch doesn't ask", async () => {
    const dir = path.join(WORK, `unmarked-no-${runNumber}`);
    await writeTree(dir, { "Home.md": "Home.\n" });
    try {
      await launch(dir, "Home.md");
      await calibrate();
      const no = await until("the question", (s) => s.banners.flatMap((b) => b.buttons).find((b) => b.label === "No, don't ask again"));
      await click(no.rect);
      await until("the question to go", (s) => !s.banners.some((b) => b.buttons.some((x) => x.label === "No, don't ask again")));
      await sleep(800);
    } finally {
      await quit();
    }
    equal(await fs.stat(path.join(dir, ".notebook-app")).then(() => true, () => false), false, ".notebook-app/ written after No");
    equal(await readIn(dir, "Home.md"), "Home.\n", "the page");
    try {
      await launch(dir, "Home.md");
      await calibrate();
      await until("the page", (s) => s.page === "Home.md" && s.editor.length > 0, 15000);
      await sleep(2500);
      ok(!(await ui()).banners.some((b) => b.buttons.some((x) => x.label === "Yes")), "the question was asked again");
    } finally {
      await quit();
    }
    equal(await fs.stat(path.join(dir, ".notebook-app")).then(() => true, () => false), false, ".notebook-app/ written on the next launch");
  }, { ownLaunch: true });

  await scenario("a write that fails: Try again saves the edits once the file can be written", async () => {
    await ownWorkspace("try-again", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      const file = path.join(dir, "Page.md");
      let failedAt;
      try {
        await typeIntoLocked(file, "Q");
        failedAt = Date.now();
        equal(await readIn(dir, "Page.md"), "Page body.\n", "the page while locked");
      } finally {
        execFileSync("chflags", ["nouchg", file]);
      }
      const clickedAt = Date.now();
      // The click comes well before the retry 5 s after the failure, and the
      // save right after the click: so it was the button, not the retry.
      ok(clickedAt - failedAt < 2000, `clicked only ${clickedAt - failedAt} ms after the failure`);
      await clickReached((await bannerButton("Try again")).rect);
      await untilDisk("the edits", async () => (await readIn(dir, "Page.md")) === "Page body.Q\n");
      ok(Date.now() - clickedAt < 2000, `saved only ${Date.now() - clickedAt} ms after the click`);
      await until("the bar to go", (s) => s.status !== "error" && !s.banners.some((b) => b.buttons.some((x) => x.label === "Try again")));
    });
  }, { ownLaunch: true });

  await scenario("a write that fails is tried again by itself every few seconds", async () => {
    await ownWorkspace("retry", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      const file = path.join(dir, "Page.md");
      try {
        await typeIntoLocked(file, "R");
        await sleep(1000);
        equal(await readIn(dir, "Page.md"), "Page body.\n", "the page while locked");
      } finally {
        execFileSync("chflags", ["nouchg", file]);
      }
      // Nothing clicked: the retry saves it.
      await untilDisk("the retry", async () => (await readIn(dir, "Page.md")) === "Page body.R\n", 12000);
      await until("the bar to go", (s) => s.status !== "error");
    });
  }, { ownLaunch: true });

  await scenario("a write into a folder that can't be written to: the bar says so, and Try again saves once it can", async () => {
    await ownWorkspace("folder-locked", { ...MARKED, "Shelf/Book.md": "Book body.\n" }, "Shelf/Book.md", async (dir) => {
      const folder = path.join(dir, "Shelf");
      await fs.chmod(folder, 0o555);
      let failedAt;
      try {
        await caretAtEnd();
        await type("F");
        await bannerButton("Try again", 12000);
        failedAt = Date.now();
        equal(await readIn(dir, "Shelf/Book.md"), "Book body.\n", "the page while its folder is read-only");
        ok((await ui()).editor.includes("Book body.F"), "the edits left the screen");
      } finally {
        await fs.chmod(folder, 0o755);
      }
      const clickedAt = Date.now();
      // The click comes well before the retry 5 s after the failure, and the
      // save right after the click: so it was the button, not the retry.
      ok(clickedAt - failedAt < 2000, `clicked only ${clickedAt - failedAt} ms after the failure`);
      await clickReached((await bannerButton("Try again")).rect);
      await untilDisk("the edits", async () => (await readIn(dir, "Shelf/Book.md")) === "Book body.F\n");
      ok(Date.now() - clickedAt < 2000, `saved only ${Date.now() - clickedAt} ms after the click`);
      equal((await filesUnder(folder)).sort().join(","), "Book.md", "what the folder holds");
    });
  }, { ownLaunch: true });

  await scenario("Quit is refused while the edits can't be saved; once they can, Quit saves them first", async () => {
    await ownWorkspace("quit", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      const file = path.join(dir, "Page.md");
      try {
        await typeIntoLocked(file, "Q");
        await chooseQuit();
        // Longer than the Rust side's 10 s fallback, which quits a window that doesn't answer.
        await sleep(11500);
        ok(await appAlive(), "the app quit with edits it couldn't save");
        await until("the edits and the bar still there", (s) => s.status === "error" && s.editor.includes("Page body.Q"));
        equal(await readIn(dir, "Page.md"), "Page body.\n", "the page while locked");
      } finally {
        execFileSync("chflags", ["nouchg", file]);
      }
      await caretAtEnd();
      await type("R");
      // Quit right away: whether the autosave or Quit's own save writes "R",
      // it must be on disk when the app is gone.
      await bringToFront();
      await key(KEY.q, "cmd");
      const end = Date.now() + 15000;
      while ((await appAlive()) && Date.now() < end) await sleep(200);
      ok(!(await appAlive()), "the app didn't quit once it could save");
      equal(await readIn(dir, "Page.md"), "Page body.QR\n", "the page after Quit");
    });
  }, { ownLaunch: true });

  await scenario("closing the window is refused while the edits can't be saved", async () => {
    await ownWorkspace("close-window", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      const file = path.join(dir, "Page.md");
      try {
        await typeIntoLocked(file, "W");
        await chooseCloseWindow();
        await sleep(2000);
        ok(await windowStillOpen(), "the window closed with edits it couldn't save");
        await until("the edits and the bar still there", (s) => s.status === "error" && s.editor.includes("Page body.W"));
      } finally {
        execFileSync("chflags", ["nouchg", file]);
      }
      await clickReached((await bannerButton("Try again")).rect);
      await untilDisk("the edits", async () => (await readIn(dir, "Page.md")) === "Page body.W\n");
    });
  }, { ownLaunch: true });

  await scenario("opening another page is refused while the edits can't be saved", async () => {
    await ownWorkspace("switch", { ...MARKED, "Page.md": "Page body.\n", "Other.md": "Other body.\n" }, "Page.md", async (dir) => {
      const file = path.join(dir, "Page.md");
      try {
        await typeIntoLocked(file, "S");
        await clickReached((await rowVisible("Other")).rect);
        await sleep(1500);
        const s = await ui();
        equal(s.page, "Page.md", "the open page");
        ok(s.editor.includes("Page body.S"), "the edits left the screen");
        equal(s.status, "error", "the page's state");
      } finally {
        execFileSync("chflags", ["nouchg", file]);
      }
      await clickReached((await bannerButton("Try again")).rect);
      await untilDisk("the edits", async () => (await readIn(dir, "Page.md")) === "Page body.S\n");
      await openRow("Other", "Other.md");
    });
  }, { ownLaunch: true });

  await scenario("an outside change, then Keep mine: my edits are saved, and the other version goes to .trash", async () => {
    await ownWorkspace("keep-mine", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      await caretAtEnd();
      await type("A");
      await untilDisk("the first edit", async () => (await readIn(dir, "Page.md")) === "Page body.A\n");
      await fs.writeFile(path.join(dir, "Page.md"), "Page body.A\n\nOutside line.\n");
      await caretAtEnd();
      await type("B");
      await clickReached((await bannerButton("Keep mine", 12000)).rect);
      await untilDisk("mine", async () => !(await readIn(dir, "Page.md")).includes("Outside line."));
      const mine = await readIn(dir, "Page.md");
      ok(mine.includes("A") && mine.includes("B"), `my edits aren't in the page: ${JSON.stringify(mine)}`);
      const trashed = await filesUnder(path.join(dir, ".trash"));
      const held = await Promise.all(trashed.map(async (f) => (await readIn(dir, `.trash/${f}`).catch(() => "")) === "Page body.A\n\nOutside line.\n"));
      ok(held.some(Boolean), `the other version isn't in .trash/: ${trashed}`);
      await until("the note", (s) => s.banners.some((b) => /other version is in the Trash/.test(b.text)));
    });
  }, { ownLaunch: true });

  await scenario("a workspace marked newer while a page is open: nothing more is written, and the edits go into a recovery copy", async () => {
    let copies;
    try {
    await ownWorkspace("newer-meanwhile", { ...MARKED, "Page.md": "Page body.\n" }, "Page.md", async (dir) => {
      copies = recoveryFolder(dir);
      await caretAtEnd();
      await type("A");
      await untilDisk("the first edit", async () => (await readIn(dir, "Page.md")) === "Page body.A\n");
      await fs.writeFile(path.join(dir, ".notebook-app/format.json"), '{"format": "9.9"}\n');
      await type("B");
      await until("the refusal", (s) => s.status === "refused" && s.banners.some((b) => /newer/.test(b.text)), 12000);
      await until("a read-only page", (s) => s.editable === "false");
      await sleep(1500);
      equal(await readIn(dir, "Page.md"), "Page body.A\n", "the page after the refusal");
      await clickReached((await bannerButton("Close and keep my edits as a recovery copy", 8000)).rect);
      await until("the page to close", (s) => s.page !== "Page.md");
      const kept = await Promise.all((await filesUnder(copies)).map(async (f) => JSON.parse(await fs.readFile(path.join(copies, f), "utf8")).text));
      ok(kept.includes("Page body.AB\n"), `the edits aren't in a recovery copy: ${JSON.stringify(kept)}`);
      equal(await readIn(dir, "Page.md"), "Page body.A\n", "the page after closing");
    });
    } finally {
      // The recovery copy lives in the dev app's data folder, not the workspace.
      if (copies) await fs.rm(copies, { recursive: true, force: true });
    }
  }, { ownLaunch: true });

  await scenario("Discard my edits while .trash/ can't be written: nothing is dropped, and a recovery copy brings them back", async () => {
    let copies;
    try {
    await ownWorkspace("discard-refused", { ...MARKED, "Page.md": "Page body.\n", ".trash/.keep": "" }, "Page.md", async (dir) => {
      copies = recoveryFolder(dir);
      const locked = [path.join(dir, "Page.md"), path.join(dir, ".trash")];
      try {
        execFileSync("chflags", ["uchg", path.join(dir, ".trash")]);
        await typeIntoLocked(path.join(dir, "Page.md"), " Kept");
        await clickReached((await bannerButton("Discard my edits")).rect);
        await sleep(1200);
        const s = await ui();
        equal(s.page, "Page.md", "the open page");
        ok(s.editor.includes("Page body. Kept"), "the edits left the screen");
        equal((await filesUnder(path.join(dir, ".trash"))).join(","), ".keep", "what .trash/ holds");
        await clickReached((await bannerButton("Close and keep my edits as a recovery copy", 8000)).rect);
        await until("the page to close, its copy offered", (s) => s.page !== "Page.md" && s.banners.some((b) => b.text.includes("Page") && b.buttons.some((x) => x.label === "Restore")));
        equal(await readIn(dir, "Page.md"), "Page body.\n", "the page while locked");
      } finally {
        execFileSync("chflags", ["nouchg", ...locked]);
      }
      const banner = (await ui()).banners.find((b) => b.buttons.some((x) => x.label === "Restore"));
      await clickReached(banner.buttons.find((b) => b.label === "Restore").rect);
      await untilDisk("the edits in the page", async () => (await readIn(dir, "Page.md")) === "Page body. Kept\n");
      await until("the copy to go", (s) => !s.banners.some((b) => b.buttons.some((x) => x.label === "Restore")));
    });
    } finally {
      if (copies) await fs.rm(copies, { recursive: true, force: true });
    }
  }, { ownLaunch: true });
}

// --- A page named with a ? (FORMAT "Names that aren't portable") -----------------

const portableNote = (s) => s.banners.find((b) => b.text.startsWith("This page's file name has"));

async function portableScenarios() {
  await scenario("a page named What?: a bare link opens it and a card opens it; nothing is written", async () => {
    const linker = await read("What Linker.md");
    const page = await read("What?.md");
    await openRow("What Linker", "What Linker.md");
    const bare = await until("the link", (s) => s.links.find((l) => l.text === "to it"));
    await clickAt(centre(bare.rect));
    await until("the page to open", (s) => s.page === "What?.md" && s.status === "clean");
    equal(await read("What Linker.md"), linker, "the page with the link");
    equal(await read("What?.md"), page, "the page");
    await openRow("What Linker", "What Linker.md");
    const heading = await until("the link to a heading", (s) => s.links.find((l) => l.text === "its heading"));
    await clickAt(centre(heading.rect));
    await until("the page to open at the heading", (s) => s.page === "What?.md");
    await assertNoBrokenLinks();
  });

  await scenario("the note on What?: it says why, the button names the new name, and showing it writes nothing", async () => {
    const page = await read("What?.md");
    await openRow("What?", "What?.md");
    const note = await until("the note", (s) => portableNote(s));
    ok(note.text.includes("some programs can't open a link to such a name"), `the note says: ${note.text}`);
    ok(note.text.includes("has a “?” in it"), `the note says: ${note.text}`);
    equal(note.buttons.map((b) => b.label).join(", "), "Rename to “What”", "the button");
    await windowPicture("portable-note");
    await sleep(800);
    equal(await read("What?.md"), page, "the page");
    equal(await exists("What.md"), false, "a renamed page");
  });

  await scenario("/page and an image on What?: the links start with ./, the ? is bare, the card and the image show", async () => {
    await openRow("What?", "What?.md");
    await caretInNewBlock();
    await choosePage();
    await enterName("Kid");
    await untilDisk("the subpage", () => exists("What?/Kid.md"));
    await dialogGone();
    await untilDisk("the card's link", async () => (await read("What?.md")).endsWith("[Kid](./What?/Kid.md)\n"));
    await until("its card", (s) => s.cards.find((c) => c.title === "Kid"));

    const image = path.join(WORK, "question.png");
    await fs.writeFile(image, PNG);
    // The person's clipboard comes back afterwards (its text; not images or files).
    const kept = execFileSync("pbpaste", { encoding: "utf8" });
    await send(`image ${image}`);
    try {
      await caretInNewBlock();
      await key(KEY.v, "cmd");
      await untilDisk("the image in the text", async () => (await read("What?.md")).includes("](./What?/_assets/"), 10000);
      await until("the image to show", async () => (await report())?.page?.images?.some((i) => i.loaded));
    } finally {
      execFileSync("pbcopy", { input: kept });
    }
    await assertNoBrokenLinks();

    // A card with a ? in its link opens too.
    const card = await until("the card", (s) => s.cards.find((c) => c.title === "Kid"));
    await clickAt(centre(card.rect, 0.8, 0.8));
    await until("the subpage to open", (s) => s.page === "What?/Kid.md");
  });

  await scenario("Rename on the note: title: keeps What?, every link follows, the page opens at its new place, and the image still shows", async () => {
    await openRow("What?", "What?.md");
    const before = scanWorkspace(workspaceOf(await readTree(WS)));
    const note = await until("the note", (s) => portableNote(s));
    await click(note.buttons[0].rect);
    await untilDisk("the renamed page", () => exists("What.md"));
    await until("the page at its new place", (s) => s.page === "What.md" && (s.status === "clean" || s.status === "saved"));
    equal((await ui()).pageTitle, "What?", "the title shown");
    await until("the note gone", (s) => !portableNote(s));
    await until("the image to show", async () => (await report())?.page?.images?.some((i) => i.loaded));
    ok(/^title: "What\?"$/m.test(await read("What.md")), "no title: was written");
    ok(!(await exists("What?.md")), "the old page is still there");
    ok(await exists("What/Sub.md"), "its subpage didn't move");
    ok(await exists("What/Kid.md"), "its new subpage didn't move");
    equal(await read("What Linker.md"), "[to it](./What.md), [its heading](./What.md#Goals), [[What]] and [sub](./What/Sub.md).\n", "the page with the links");
    equal(await read("What/Sub.md"), "[up](../What.md)\n", "its subpage");
    ok((await read("What.md")).includes("[Kid](./What/Kid.md)"), "its card");
    await until("the row, under its title", (s) => row(s, "What?"));
    await assertNoBrokenLinks();
    const after = scanWorkspace(workspaceOf(await readTree(WS)));
    equal(diffVerdicts(before, after, { "What?.md": "What.md", "What?": "What" }).length, 0, "references that changed meaning");
    await windowPicture("portable-renamed");
  });

  await scenario("the note on a page whose new name is taken: it says so, with no button, and nothing changes", async () => {
    const page = await read("Whose?.md");
    await openRow("Whose?", "Whose?.md");
    const note = await until("the note", (s) => portableNote(s));
    ok(note.text.includes("can't be renamed to “Whose”"), `the note says: ${note.text}`);
    equal(note.buttons.length, 0, "buttons");
    equal(await read("Whose?.md"), page, "the page");
    equal(await read("Whose.md"), "It has the name.\n", "the page with the name");
  });
}

// --- Drag to reorder, joining a split page, the vault warning --------------------
//
// In a workspace of their own, inside a vault: a reorder changes the order of
// the rows every other scenario looks for.

const VAULT = path.join(WORK, "vault");
const STAGE = path.join(VAULT, "notes");
const PARENT_FRONTMATTER = '---\n# keep me\ntags: [a,  b]\nnote: "x"\n---\n';

const PHOTOS = "Trip.\n\n> [!gallery]\n> ![](Photos/_assets/a.png)\n> ![](Photos/_assets/b.png)\n> ![](Photos/_assets/c.png)\n\n- [ ] Packed\n";

const stageFiles = () => ({
  ".notebook-app/format.json": '{"format": "0.9"}\n',
  "Alpha.md": "Alpha.\n",
  "Beta.md": "Beta.\n",
  "Gamma.md": "Gamma.\n",
  "Order Parent.md": `${PARENT_FRONTMATTER}Parent text.\n`,
  "Order Parent/One.md": "One.\n",
  "Order Parent/Three.md": "Three.\n",
  "Order Parent/Two.md": "Two.\n",
  "Long Parent.md": `${"Filler line.\n\n".repeat(120)}Near the end.\n\n${"Filler line.\n\n".repeat(20)}`,
  "Long Parent/One.md": "One.\n",
  "Long Parent/Two.md": "Two.\n",
  "Bad Order.md": "---\norder: 3\n---\nBad.\n",
  "Bad Order/A.md": "A.\n",
  "Bad Order/B.md": "B.\n",
  "Loose/In A.md": "In A.\n",
  "Loose/In B.md": "In B.\n",
  "Work.md": "The [kid](Old%20Name/Kid.md), [[Old Name/Kid]] and ![p](Old%20Name/_assets/p.png).\n",
  "Old Name/Kid.md": "Back to [work](../Work.md), ![p](_assets/p.png) and [alpha](../Alpha.md).\n",
  "Old Name/_assets/p.png": PNG,
  "Whole.md": "Whole.\n",
  "Whole/Far/Deep.md": "Deep.\n",
  "Whole/Far.md": "Far.\n",
  "Whole/Inner/x.md": "x\n",
  "Photos.md": PHOTOS,
  "Photos/_assets/a.png": colourPng(300, 200, [214, 69, 65]),
  "Photos/_assets/b.png": colourPng(200, 200, [64, 145, 108]),
  "Photos/_assets/c.png": colourPng(300, 200, [69, 123, 214]),
  "Quick.md": "First.\n\n- [ ] Buy milk\n\nLast.\n",
});

const inStage = (rel) => path.join(STAGE, rel);
const stageRead = (rel) => fs.readFile(inStage(rel), "utf8");
const stageHas = (rel) => fs.stat(inStage(rel)).then(() => true, () => false);

/** A real press at `from`, moves to `to`, and the release; `during`, if any, looks
 * at the screen before the release. */
async function dragBetween(from, to, during) {
  await send(`press ${onScreen(from)}`);
  await send(`dragto ${onScreen(to)}`);
  await sleep(300);
  try {
    await during?.();
  } finally {
    await send(`release ${onScreen(to)}`);
    await sleep(300);
  }
}

const inRow = (r, dy = 0.5) => centre(r.rect, 0.5, dy);
const rowTitles = (s) => s.rows.map((r) => r.title);

const stageScenarios = () => [
  ["vault: a workspace inside a vault is warned, with the vault root recommended; nothing is written", async () => {
    const banner = await until("the warning", (s) => s.banners.find((b) => /Obsidian vault/.test(b.text)));
    ok(banner.text.includes("“vault”"), `the vault isn't named: ${banner.text}`);
    ok(banner.text.includes("vault's own folder"), `the vault root isn't recommended: ${banner.text}`);
    ok(banner.buttons.some((b) => b.label === "Dismiss"), "no Dismiss button");
    equal(JSON.stringify((await fs.readdir(VAULT)).sort()), JSON.stringify([".obsidian", "notes"]), "the vault's folder");
    equal(JSON.stringify(await fs.readdir(path.join(VAULT, ".obsidian"))), JSON.stringify(["app.json"]), "its .obsidian");
    equal(JSON.stringify(Object.keys(await readTree(STAGE)).sort()), JSON.stringify(Object.keys(stageFiles()).sort()), "the workspace");
  }],

  ["vault: it blocks nothing, and Dismiss remembers it in the app's settings", async () => {
    await openRow("Beta", "Beta.md");
    const banner = await until("the warning", (s) => s.banners.find((b) => /Obsidian vault/.test(b.text)));
    await click(banner.buttons.find((b) => b.label === "Dismiss").rect);
    await until("the warning to go", (s) => !s.banners.some((b) => /Obsidian vault/.test(b.text)));
    await untilDisk("the setting", async () => {
      const saved = await fs.readFile(SETTINGS, "utf8").catch(() => "{}");
      return JSON.parse(saved).vaultWarningDismissed?.includes(await fs.realpath(STAGE));
    });
    equal(await stageRead("Beta.md"), "Beta.\n", "the page");
    equal(JSON.stringify(Object.keys(await readTree(STAGE)).sort()), JSON.stringify(Object.keys(stageFiles()).sort()), "the workspace");
  }],

  ["drag: a top-level row lands where the line shows, and .notebook-root.md is made", async () => {
    const before = rowTitles(await ui());
    const alpha = await rowVisible("Alpha");
    const gamma = await rowVisible("Gamma");
    await dragBetween(inRow(gamma), inRow(alpha, 0.25), async () => {
      const line = await until("the drop line", (s) => s.dropLine);
      ok(Math.abs(line.y - alpha.rect.y) < 8, `the line is at ${line.y}, Alpha at ${alpha.rect.y}`);
      ok(row(await ui(), "Gamma").dragged, "the dragged row isn't marked");
      equal(await stageHas(".notebook-root.md"), false, "written before the release");
      equal(JSON.stringify(rowTitles(await ui())), JSON.stringify(before), "the rows, before the release");
    });
    await untilDisk(".notebook-root.md", () => stageHas(".notebook-root.md"));
    await until("the row to move", (s) => rowTitles(s).indexOf("Gamma") === 0 && rowTitles(s).indexOf("Alpha") === 1);
    const text = await stageRead(".notebook-root.md");
    ok(/^---\norder:\n {2}- "Gamma"\n {2}- "Alpha"\n/.test(text), `.notebook-root.md holds ${JSON.stringify(text)}`);
    ok(!(await ui()).dropLine, "the line is still there");
  }],

  ["drag: a subpage writes its parent's order:, every other byte staying", async () => {
    await expand("Order Parent");
    const one = await rowVisible("One");
    const two = await rowVisible("Two");
    await dragBetween(inRow(two), inRow(one, 0.25), () => until("the drop line", (s) => s.dropLine));
    await untilDisk("the parent's order:", async () => (await stageRead("Order Parent.md")).includes("order:"));
    equal(
      await stageRead("Order Parent.md"),
      `${PARENT_FRONTMATTER.slice(0, -4)}order:\n  - "Two"\n  - "One"\n  - "Three"\n---\nParent text.\n`,
      "the parent",
    );
    await until("the rows to follow", (s) => rowTitles(s).indexOf("Two") + 1 === rowTitles(s).indexOf("One"));
  }],

  ["drag: the open parent, with text just typed: saved first, still open, and it goes on saving", async () => {
    await expand("Order Parent");
    await openRow("Order Parent", "Order Parent.md");
    const editor = (await ui()).editorRect;
    await clickAt({ x: editor.x + editor.width * 0.8, y: editor.y + 10 });
    await type(" typed");
    const one = await rowVisible("One");
    const three = await rowVisible("Three");
    await dragBetween(inRow(three), inRow(one, 0.25));
    await untilDisk("the text and the order", async () => {
      const text = await stageRead("Order Parent.md");
      return text.includes("typed") && /order:\n(?: {2}- .*\n)* {2}- "Three"\n {2}- "One"\n/.test(text);
    });
    await until("it to be open again", (s) => s.page === "Order Parent.md" && s.editor.includes("typed") && s.status !== "loading");
    await until("its properties to show the order", (s) => s.properties?.includes("Three"));
    await sleep(400);
    const now = (await ui()).editorRect;
    await clickAt({ x: now.x + now.width * 0.8, y: now.y + 10 });
    await type(" more");
    await untilDisk("the next edit", async () => (await stageRead("Order Parent.md")).includes("more"));
    const s = await ui();
    ok(!s.banners.some((b) => /changed/i.test(b.text)), `a conflict: ${s.banners.map((b) => b.text).join(" | ")}`);
    ok((await stageRead("Order Parent.md")).includes('- "Three"\n  - "One"'), "the order: is gone");
  }],

  ["drag: the open parent keeps its scroll, its caret and what Cmd+Z undoes", async () => {
    await expand("Long Parent");
    await openRow("Long Parent", "Long Parent.md");
    // The middle of the window: the editor is far taller than it.
    const { viewport } = await ui();
    await send(`move ${onScreen({ x: viewport.width * 0.6, y: viewport.height / 2 })}`);
    const nearOf = (s) => s.blocks.find((b) => b.text === "Near the end.");
    const near = await until("the block near the end on screen", async (s) => {
      const block = nearOf(s);
      if (block?.rect && block.rect.y > 0 && block.rect.y < s.viewport.height * 0.8) {
        // The page scrolls on for a while after the wheel: only a place that stays is one to click.
        await sleep(400);
        return nearOf(await ui())?.rect?.y === block.rect.y ? block : false;
      }
      await send("scroll -30");
      await sleep(200);
      return false;
    }, 30_000);
    await clickAt(centre(near.rect, 0.9, 0.5));
    await type(" typed");
    await untilDisk("the text", async () => (await stageRead("Long Parent.md")).includes("Near the end. typed"));
    const before = await ui();
    ok(before.paneScroll > 500, `the page isn't scrolled: ${before.paneScroll}`);
    // macOS's text panel by the caret would take the press that starts the drag.
    await key(KEY.escape);
    await sleep(600);
    const one = await rowVisible("One");
    const two = await rowVisible("Two");
    await dragBetween(inRow(two), inRow(one, 0.25), () => until("the drop line", (s) => s.dropLine));
    await untilDisk("the order", async () => (await stageRead("Long Parent.md")).startsWith('---\norder:\n  - "Two"\n  - "One"\n---\n'));
    await sleep(400);
    const after = await ui();
    // The first order: adds a Properties row above the text, and the scroll
    // position changes with it so the text stays where it is on screen.
    const where = (state) => state.blocks.find((b) => b.text?.startsWith("Near the end"))?.rect?.y;
    ok(Math.abs(where(after) - where(before)) <= 2, `the text moved on screen: ${where(before)} to ${where(after)}`);
    ok(after.editorFocused, "focus left the page");
    ok(!after.banners.some((b) => /changed/i.test(b.text)), `a conflict: ${after.banners.map((b) => b.text).join(" | ")}`);
    await type("!");
    await untilDisk("typing goes on at the caret", async () => (await stageRead("Long Parent.md")).includes("Near the end. typed!"));
    for (let i = 0; i < 3; i++) await key(KEY.z, "cmd");
    await untilDisk("Cmd+Z undoing what was typed before the drag", async () => !(await stageRead("Long Parent.md")).includes("typed"));
    ok((await stageRead("Long Parent.md")).startsWith('---\norder:\n  - "Two"'), "the order: is gone");
  }],

  ["drag: an order: that isn't a list is explained, and the page stays as it is", async () => {
    const before = await stageRead("Bad Order.md");
    await expand("Bad Order");
    const a = await rowVisible("A");
    const b = await rowVisible("B");
    await dragBetween(inRow(b), inRow(a, 0.25));
    await until("the message", (s) => /can't be reordered/.test(s.dialog?.text ?? ""));
    await key(KEY.escape);
    await dialogGone();
    equal(await stageRead("Bad Order.md"), before, "the page");
  }],

  ["drag: a page let go on another page goes inside it, its links following, and below every row it comes back to the top", async () => {
    await expand("Order Parent");
    const scan = async () => scanWorkspace(workspaceOf(await readTree(STAGE)));
    const before = await scan();
    const rootBefore = await stageRead(".notebook-root.md").catch(() => null);
    const three = await rowVisible("Three");
    const beta = await rowVisible("Beta");
    // On another level the whole row takes it, near its edge too.
    await dragBetween(inRow(three), inRow(beta, 0.25), async () => {
      const s = await until("the page that takes it to say so", (st) => row(st, "Beta").takes && st);
      ok(row(s, "Three").dragged, "the row isn't being dragged");
      ok(!s.dropLine, "a line between rows, on another level");
      equal(s.rows.filter((r) => r.takes).length, 1, "rows that take it");
      equal(await stageHas("Beta/Three.md"), false, "moved before the release");
      await windowPicture("drop-inside");
    });
    await untilDisk("the page inside Beta", () => stageHas("Beta/Three.md"));
    equal(await stageHas("Order Parent/Three.md"), false, "the page at its old place");
    equal(await stageRead("Beta/Three.md"), "Three.\n", "the page");
    equal(await stageRead(".notebook-root.md").catch(() => null), rootBefore, ".notebook-root.md");
    equal(diffVerdicts(before, await scan(), { "Order Parent/Three.md": "Beta/Three.md" }).length, 0, "references that changed meaning");
    equal(brokenReferences(await scan()).length, 0, "broken links");
    await dialogGone();
    // Out again: let go below every row.
    // (Room for that: the other rows closed.)
    for (const r of (await ui()).rows.filter((r) => r.toggleLabel === "Collapse")) await collapse(r.title);
    await expand("Beta");
    const inside = await rowVisible("Three");
    const { tree, rows } = await ui();
    const last = rows.at(-1).rect;
    const below = last.y + last.height + 24;
    ok(below < tree.y + tree.height - 30, `no room below the rows: the last ends at ${last.y + last.height}, the list at ${tree.y + tree.height}`);
    await dragBetween(inRow(inside), { x: last.x + 40, y: below }, () => until("the list to say it takes it", (s) => s.treeTakes));
    await untilDisk("the page at the top level", () => stageHas("Three.md"));
    equal(await stageHas("Beta/Three.md"), false, "the page inside Beta");
    await dialogGone();
  }],

  ["drag: a subpage of a folder without a page has no order to change, but goes inside a page", async () => {
    await expand("Loose");
    const a = await rowVisible("In A");
    const b = await rowVisible("In B");
    // Between the two there is nothing to land on: the folder has no file to hold
    // an order. The row under the mouse takes the page instead, and says so.
    await dragBetween(inRow(b), inRow(a, 0.25), async () => {
      const s = await until("the page that takes it to say so", (st) => row(st, "In A").takes && st);
      ok(!s.dropLine, "a line");
      await key(KEY.escape);
      await until("the mark to go", (st) => !row(st, "In A").takes);
    });
    await sleep(300);
    equal(await stageHas("Loose/In B.md"), true, "In B after Escape");
    equal(await stageHas("Loose.md"), false, "a page for the folder");
    await dragBetween(inRow(await rowVisible("In B")), inRow(await rowVisible("In A")));
    await untilDisk("In B inside In A", () => stageHas("Loose/In A/In B.md"));
    equal(await stageHas("Loose/In B.md"), false, "In B at its old place");
    equal(await stageHas("Loose.md"), false, "a page for the folder");
    await dialogGone();
  }],

  ["drag: a click still opens a page; a drag let go on its own row doesn't", async () => {
    await openRow("Alpha", "Alpha.md");
    const beta = await rowVisible("Beta");
    const home = inRow(beta);
    await send(`press ${onScreen(home)}`);
    await send(`dragto ${onScreen({ x: home.x, y: home.y + 8 })}`);
    await send(`dragto ${onScreen(home)}`);
    await sleep(200);
    ok(row(await ui(), "Beta").dragged, "it isn't being dragged");
    await send(`release ${onScreen(home)}`);
    await sleep(500);
    equal((await ui()).page, "Alpha.md", "the open page");
    await openRow("Beta", "Beta.md");
  }],

  ["drag: Escape calls it off", async () => {
    const before = await stageRead(".notebook-root.md").catch(() => null);
    const gamma = await rowVisible("Gamma");
    const beta = await rowVisible("Beta");
    await dragBetween(inRow(beta), inRow(gamma, 0.25), async () => {
      await until("the drop line", (s) => s.dropLine);
      await key(KEY.escape);
      await until("the line to go", (s) => !s.dropLine);
    });
    await sleep(400);
    equal(await stageRead(".notebook-root.md").catch(() => null), before, ".notebook-root.md");
  }],

  ["blocks: a photo is dragged to another place in its grid, with a mark where it lands; the next click on a box ticks it", async () => {
    await openRow("Photos", "Photos.md");
    const s = await until("the three photos", async (st) => st.photos.length === 3 && st.photos.every((p) => p.rect?.width > 40) && (await report()).page.images.filter((i) => i.loaded).length === 3 && st);
    const [first, , last] = s.photos;
    await sleep(400);
    await dragBetween(centre(first.rect), centre(last.rect, 0.85, 0.5), async () => {
      const { photoMark } = await until("the mark", (st) => st.photoMark && st);
      ok(Math.abs(photoMark.x - (last.rect.x + last.rect.width)) < 12, `the mark is at ${photoMark.x}, the last photo ends at ${last.rect.x + last.rect.width}`);
      await windowPicture("photo-drag");
    });
    await untilDisk("the photos in their new order", async () => (await stageRead("Photos.md")) === PHOTOS.replace("> ![](Photos/_assets/a.png)\n", "").replace("c.png)\n", "c.png)\n> ![](Photos/_assets/a.png)\n"));
    ok(!(await ui()).photoMark, "the mark is still there");
    const box = await until("the box", (st) => st.boxes[0]?.rect && st.boxes[0]);
    await click(box.rect);
    await sleep(300);
    console.log(`\n    the page saw: ${(await report()).page.recentMouse.slice(-8).join(" | ")}`);
    await untilDisk("the box ticked by the first click", async () => (await stageRead("Photos.md")).endsWith("- [x] Packed\n"), 5000);
  }],

  ["blocks: ⌃⌘ with the arrows moves the photo that was clicked, and macOS does nothing with them", async () => {
    await openRow("Photos", "Photos.md");
    const photos = await until("the three photos", async (st) => st.photos.length === 3 && st.photos.every((p) => p.rect?.width > 40) && st.photos);
    const order = async () => [...(await stageRead("Photos.md")).matchAll(/([abc])\.png/g)].map((m) => m[1]).join("");
    const was = await order();
    await clickAt(centre(photos[2].rect, 0.6, 0.5));
    await until("the photo selected", (st) => st.photoSelected);
    await key(KEY.left, "cmd ctrl");
    await untilDisk("the photo one place back", async () => (await order()) === was[0] + was[2] + was[1]);
    await key(KEY.right, "cmd ctrl");
    await untilDisk("the photo at its place again", async () => (await order()) === was);
    await bringToFront();
  }],

  ["blocks: the last one goes above the first in one quick move, and the next click on a box ticks it", async () => {
    await openRow("Quick", "Quick.md");
    const block = async (text) => (await until(`the block ${text}`, (s) => s.blocks.find((b) => b.text === text))).rect;
    await hover(await block("Last."), 0.1, 0.5);
    const grip = await settledGrip();
    const first = await block("First.");
    await send(`press ${onScreen(centre(grip))}`);
    await send(`dragto ${onScreen({ x: first.x + 40, y: first.y + 3 })} quick`);
    await send(`release ${onScreen({ x: first.x + 40, y: first.y + 3 })}`);
    await untilDisk("the last block first", async () => (await stageRead("Quick.md")).startsWith("Last.\n\nFirst.\n"));
    const box = await until("the box", (s) => s.boxes[0]?.rect && s.boxes[0]);
    await click(box.rect);
    const saw = (await report()).page.recentMouse.slice(-8);
    console.log(`\n    the page saw: ${saw.join(" | ")}`);
    await untilDisk("the box ticked by the first click", async () => (await stageRead("Quick.md")) === "Last.\n\nFirst.\n\n- [x] Buy milk\n", 5000);
  }],

  ["join: it isn't offered where no page next to the folder lacks a folder", async () => {
    await expand("Whole");
    const inner = await rowVisible("Inner");
    await hover(inner.rect);
    await click(inner.menu);
    const items = await until("the menu", (s) => s.menu?.items);
    await key(KEY.escape);
    ok(!items.some((i) => i.label === "Join with a page…"), `offered: ${items.map((i) => i.label).join(", ")}`);
  }],

  ["join: a folder without a page joins the page next to it, every link working", async () => {
    const scan = async () => scanWorkspace(workspaceOf(await readTree(STAGE)));
    const before = await scan();
    equal(brokenReferences(before).length, 0, "broken links before");
    await chooseInMenu("Old Name", "Join with a page…");
    const option = await until("the page in the list", (s) => s.dialog?.options.find((o) => o.label === "Work"));
    equal((await ui()).dialog.options.some((o) => o.label === "Whole"), false, "a page with a folder is listed");
    await click(option.rect);
    await click((await dialogButton("Join")).rect);
    await dialogGone();
    await untilDisk("the folder under its new name", () => stageHas("Work/Kid.md"));
    equal(await stageHas("Old Name"), false, "the old folder");
    equal(await stageHas("Work/_assets/p.png"), true, "the folder's files");
    equal(await stageRead("Work.md"), "The [kid](./Work/Kid.md), [[Work/Kid]] and ![p](./Work/_assets/p.png).\n", "the page");
    const after = await scan();
    equal(brokenReferences(after).length, 0, "broken links after");
    equal(diffVerdicts(before, after, { "Old Name": "Work" }).length, 0, "references that changed meaning");
    await until("one row, its subpage under it", (s) => !row(s, "Old Name") && row(s, "Kid") && row(s, "Work")?.toggleLabel === "Collapse");
    await openRow("Kid", "Work/Kid.md");
  }],
];

async function stageRun() {
  const list = stageScenarios();
  const wanted = (name) => !ONLY || new RegExp(ONLY, "i").test(name);
  if (list.some(([name]) => wanted(name))) {
    await writeTree(VAULT, { ".obsidian/app.json": "{}\n" });
    await writeTree(STAGE, stageFiles());
    await launch(STAGE, "Alpha.md");
    await calibrate();
    console.log("Drag to reorder, joining a split page, the vault warning:");
    for (const [name, run] of list) await scenario(name, run);
    await quit();
  }

  await scenario("vault: once dismissed, the next launch stays quiet", async () => {
    await writeTree(VAULT, { ".obsidian/app.json": "{}\n" });
    await writeTree(STAGE, { "Alpha.md": "Alpha.\n" });
    await fs.writeFile(SETTINGS, JSON.stringify({ vaultWarningDismissed: [await fs.realpath(STAGE)] }));
    await launch(STAGE, "Alpha.md");
    try {
      await until("the page", (s) => s.page === "Alpha.md" && s.status === "clean");
      await sleep(1000);
      const s = await ui();
      ok(!s.banners.some((b) => /Obsidian vault/.test(b.text)), "warned again");
    } finally {
      await quit();
    }
  }, { ownLaunch: true });

  await scenario("vault: a workspace with its own .obsidian and none above isn't warned", async () => {
    const dir = path.join(WORK, "own vault");
    await writeTree(dir, { ".obsidian/app.json": "{}\n", ".notebook-app/format.json": '{"format": "0.9"}\n', "Home.md": "Home.\n" });
    await launch(dir, "Home.md");
    try {
      await until("the page", (s) => s.page === "Home.md" && s.status === "clean");
      await sleep(1000);
      const s = await ui();
      ok(!s.banners.some((b) => /Obsidian vault/.test(b.text)), `warned: ${s.banners.map((b) => b.text).join(" | ")}`);
    } finally {
      await quit();
    }
  }, { ownLaunch: true });
}

// --- The checks that were done by hand ----------------------------------------
//
// On a throwaway copy of sample-workspace named by RELIEVO_E2E_HAND (they change
// it), set up as for the hand checks: `Close and keep test.md`, `Renamed Note.md`
// and a recovery copy for `Old Note.md` in the app's data folder. Skipped without it.
// Not reached: an image dropped from Finder (a real drag from another app).

const HAND = process.env.RELIEVO_E2E_HAND ? path.resolve(process.env.RELIEVO_E2E_HAND) : null;
const handPath = (rel) => path.join(HAND, rel);
const handRead = (rel) => fs.readFile(handPath(rel), "utf8");
const handHas = (rel) => fs.stat(handPath(rel)).then(() => true, () => false);
const handScan = async () => scanWorkspace(workspaceOf(await readTree(HAND))).filter((r) => !r.source.startsWith(".trash/"));
/** What the folder's .trash/ holds on disk besides the `unsaved edits` that
 * "Use the other version" sets aside on purpose. Read on disk: the Trash list
 * leaves out an event with nothing to restore, so it can't tell. */
const handTrashLeft = async () =>
  (await fs.readdir(handPath(".trash")).catch(() => [])).filter((name) => !name.startsWith(".") && !/ unsaved edits( \(\d+\))?$/.test(name));

const START = path.join(WORK, "hand start");
const startFiles = () => ({
  ".notebook-app/format.json": '{"format": "0.9"}\n',
  "Start.md": "[write to nobody](mailto:nobody@example.com)\n\n[Other](./Other.md)\n",
  "Other.md": "Other.\n",
});

const systemEvents = (what) => osascript(`tell application "System Events" to ${what}`);
const windowCount = async (pid) => Number(await systemEvents(`count windows of (first process whose unix id is ${pid})`)) || 0;
const frontmost = () => systemEvents("get name of first process whose frontmost is true");
const running = (name) => new Promise((resolve) => execFile("pgrep", ["-x", name], (_, out) => resolve(!!out?.trim())));

/** The button `label` in the banners. */
const bannerButton = (label, timeout) =>
  until(`the button ${label}`, (s) => s.banners.flatMap((b) => b.buttons).find((b) => b.label === label && !b.disabled), timeout);

/** The Restore of the Trash dialog's row for `name` (its last part). */
const restoreRow = (name) =>
  until(`${name}'s row in the Trash`, (s) =>
    s.dialog?.trash?.find((t) => (t.name === name || t.name.endsWith(`/${name}`)) && t.restore && !t.restore.disabled)?.restore,
  ).catch(async (e) => {
    throw new Error(`${e.message}: the rows are ${JSON.stringify((await ui())?.dialog?.trash?.map((t) => t.name))}`);
  });

const restoredNote = async (name) => {
  await until(`the note that ${name} is back`, (s) => s.dialog?.text.includes(`${name}” is back`));
};

/** Every window on screen, at every layer, as the input tool lists them. */
async function windowsOnScreen() {
  inputLines = [];
  await send("windows");
  return inputLines.filter((l) => l.startsWith("win ")).map((l) => {
    const [head, owner, title] = l.slice(4).split("|");
    const [id, pid, size, layer, at] = head.split(" ");
    const [width, height] = size.split("x").map(Number);
    const [x, y] = at.split(",").map(Number);
    return { id, pid, x, y, width, height, layer, owner, title };
  });
}

/** The lines `command` makes the input tool print that start with `tag`, as numbers. */
async function inputNumbers(command, tag) {
  inputLines = [];
  await send(command);
  return inputLines.filter((l) => l.startsWith(`${tag} `)).map((l) => l.slice(tag.length + 1).split("|").map((part) => part.split(" ").map(Number)));
}

/** The folder panel ("Change folder…"): a big window of the app's that wasn't
 * on screen before the click (a sheet is a window of its own to
 * CoreGraphics; its layer isn't looked at). While it's up the page's report
 * stands still. Resolves to the panel once it shows. */
const panelShown = (shown, before, timeout = 10000) => {
  const known = new Set(before.map((w) => w.id));
  const panel = async () => (await windowsOnScreen()).find((w) => !known.has(w.id) && w.pid === String(appPid) && w.height > 200);
  return untilDisk(shown ? "the folder panel" : "the folder panel to close", async () => !!(await panel()) === shown, timeout)
    .then(async () => {
      if (!shown) return null;
      const found = await panel();
      console.log(`\n    the panel: ${JSON.stringify(found)}`);
      return found;
    })
    .catch(async (e) => {
      const fresh = (await windowsOnScreen()).filter((w) => !known.has(w.id));
      const age = Date.now() - (await fs.stat(REPORT)).mtimeMs;
      const seen = (await report())?.page?.recentMouse?.slice(-5);
      const app = (await windowsOnScreen()).filter((w) => w.pid === String(appPid));
      throw new Error(`${e.message}: in front ${await frontmost()}, new windows ${JSON.stringify(fresh)}, the app's ${JSON.stringify(app)}, the report is ${Math.round(age)} ms old, the page saw ${JSON.stringify(seen)}`);
    });
};

/** The open panel must be a sheet on the app's window, never centred on the
 * main display (the owner's rule, 2026-12-01): `sheetProblem` in
 * test/panelSheet.ts judges what is seen, asked again for up to 3 s while a
 * sheet may still be sliding in. The caller's scenario closes the panel when
 * this fails. */
async function panelIsSheet(panel) {
  ok(panel, "the folder panel, still up");
  const frame = (w) => [w.x, w.y, w.width, w.height];
  let seen;
  let problem;
  for (let i = 0; i < 12; i++) {
    const mine = (await windowsOnScreen()).filter((w) => w.pid === String(appPid));
    const now = mine.find((w) => w.id === panel.id) ?? panel;
    const window = biggest(mine.filter((w) => w.id !== panel.id && w.layer === "0").map(frame));
    const sheets = (await inputNumbers(`sheets ${appPid}`, "sheet")).map(([f, window]) => ({ f, window }));
    const displays = (await inputNumbers("displays", "display")).map(([d]) => d);
    seen = { panel: frame(now), window, sheets, displays };
    problem = sheetProblem(seen);
    if (!problem) break;
    await sleep(250);
  }
  const where = describeSeen(seen);
  console.log(`\n    ${where}`);
  ok(!problem, `the folder panel ${problem}: ${where}`);
}

async function changeFolderScenarios() {
  await scenario("hand: a middle click on a link does nothing: the window doesn't navigate and no window opens", async () => {
    await until("Start", (s) => s.page === "Start.md");
    const link = await until("the link", (s) => s.links.find((l) => l.text === "Other"));
    const before = (await ui()).href;
    const windows = await windowCount(appPid);
    await send(`middle ${onScreen(centre(link.rect))}`);
    await sleep(1000);
    const seen = (await report())?.page?.recentMouse ?? [];
    ok(seen.some((m) => /^mousedown A\..* button=1$/.test(m)), `the page never got the middle button on the link: ${JSON.stringify(seen)}`);
    console.log(`\n    the page got: ${seen.filter((m) => /button=1/.test(m)).join("; ")}`);
    const s = await ui();
    equal(s.page, "Start.md", "the page");
    equal(s.href, before, "the window's address");
    equal(await windowCount(appPid), windows, "the app's windows");
    equal(await frontmost(), (await systemEvents(`get name of (first process whose unix id is ${appPid})`)), "the app in front");
  });

  await scenario("hand: a mailto: link opens Mail with a new message; nothing is sent, and the window stays where it is", async () => {
    if (await running("Mail")) throw new Skip("Mail is already open, and it isn't touched then");
    const link = await until("the mailto link", (s) => s.links.find((l) => l.text === "write to nobody"));
    const before = (await ui()).href;
    await click(link.rect);
    try {
      await untilDisk("Mail in front", async () => (await frontmost()) === "Mail", 30000);
      const message = await new Promise((resolve, reject) => {
        const end = Date.now() + 20000;
        const look = async () => {
          const front = await systemEvents('get name of front window of process "Mail"');
          if (/nobody@example\.com|new message/i.test(front)) return resolve(front);
          if (Date.now() > end) return reject(new Error(`no new message in front in Mail; its front window is ${JSON.stringify(front)}`));
          setTimeout(look, 300);
        };
        look();
      });
      console.log(`\n    Mail's front window: ${JSON.stringify(message)}`);
    } finally {
      // Close the new message without saving it, then quit Mail (it wasn't open):
      // keys only, never Enter, and Cmd+Q only once no message window is left.
      if ((await frontmost()) === "Mail") {
        const front = await systemEvents('get name of front window of process "Mail"');
        if (/nobody@example\.com|new message/i.test(front)) {
          await key(KEY.w, "cmd");
          await sleep(1200);
          if ((await systemEvents('exists sheet 1 of front window of process "Mail"')) === "true") {
            await key(KEY.delete, "cmd"); // "Don't Save"
            await sleep(1000);
          }
        }
        const names = await systemEvents('get name of every window of process "Mail"');
        if (/nobody@example\.com|new message/i.test(names)) throw new Error(`the new message in Mail is still open (${names}); left for the owner`);
        if ((await frontmost()) === "Mail") await key(KEY.q, "cmd");
        await untilDisk("Mail to quit", async () => !(await running("Mail")), 15000).catch(() => console.log("\n    Mail is still open"));
      }
      await bringToFront();
    }
    const s = await ui();
    equal(s.page, "Start.md", "the page");
    equal(s.href, before, "the window's address");
  });

  await scenario("hand: Change folder…: the folder panel is a sheet on the app's window, and Cancel keeps the open folder and this check's settings", async () => {
    try {
      await changeFolderCancel();
    } catch (e) {
      // A folder panel left up would keep the app from quitting.
      await key(KEY.escape);
      await sleep(500);
      await key(KEY.escape);
      throw e;
    }
  });

  // Picking the test folder in the panel needs the panel to show it, and
  // nothing here can send it there: the Go-to sheet (Cmd+Shift+G) keeps
  // every typed path in the person's real com.apple.finder (a run of this
  // check put its temp path there, 2026-12-01), and where the panel starts
  // is kept in the dev app's own defaults (io.github.humantolik.relievo.dev, the
  // owner's dev builds' domain), which a check must not write. The
  // black-box suite picks folders and files in the panel instead, on a
  // copy with its own domain (test/blackbox: chooseFolder, pickInPanel).
  // The hand checks below open the test folder by launching on it.
  await scenario("hand: Change folder…: the test folder picked in the panel opens with its recovery copy, remembered only in this check's settings", async () => {
    throw new Skip("the panel can't be sent to the test folder without the Go-to sheet or writing the dev app's own defaults; the black-box suite's folder story picks a folder in the panel");
  });
}

async function changeFolderCancel() {
  const settingsBefore = await fs.readFile(SETTINGS, "utf8").catch(() => null);
  const change = async () => (await until("Change folder…", (s) => s.footer.find((b) => b.label === "Change folder…"))).rect;
  const before = await windowsOnScreen();
  await click(await change());
  await panelIsSheet(await panelShown(true, before));
  await sleep(500);
  await key(KEY.escape);
  await panelShown(false, before);
  await sleep(500);
  const s = await ui();
  equal(s.page, "Start.md", "the page after Cancel");
  ok(row(s, "Other"), "the rows after Cancel");
  equal(await fs.readFile(SETTINGS, "utf8").catch(() => null), settingsBefore, "the settings after Cancel");
}

async function handFolderScenarios() {
  await scenario("hand: a recovery copy of a page renamed since: Restore asks first, Cancel makes nothing, and the answer makes the old page again with the edits", async () => {
    const renamed = await handRead("Renamed Note.md");
    const banner = await until("the recovery copy", (s) => s.banners.find((b) => b.text.includes("Old Note") && b.buttons.some((x) => x.label === "Restore")));
    equal(banner.buttons.filter((b) => b.label === "Restore").length, 1, "recovery copies offered");
    await click(banner.buttons.find((b) => b.label === "Restore").rect);
    await until("the question", (s) => s.dialog?.text.includes("isn't there any more"));
    await click((await dialogButton("Cancel")).rect);
    await dialogGone();
    await sleep(600);
    equal(await handHas("Old Note.md"), false, "a page made after Cancel");
    const again = await until("the recovery copy again", (s) => s.banners.flatMap((b) => b.buttons).find((x) => x.label === "Restore"));
    await click(again.rect);
    await click((await dialogButton("Restore at the old place")).rect);
    await untilDisk("Old Note.md", () => handHas("Old Note.md"));
    equal(await handRead("Old Note.md"), "This page used to be called Old Note.\n\nThese are the edits kept in the recovery copy.\n", "the restored page");
    equal(await handRead("Renamed Note.md"), renamed, "the renamed page");
    await until("the copy to go", (s) => !s.banners.some((b) => b.text.includes("Old Note") && b.buttons.some((x) => x.label === "Restore")));
  });

  await scenario("hand: an outside edit to the open page, then Use the other version: it shows, and my edits go to .trash", async () => {
    await openRow("Нотатки", "Нотатки.md");
    const theirs = `${await handRead("Нотатки.md")}\nOutside line.\n`;
    await fs.writeFile(handPath("Нотатки.md"), theirs);
    await caretAtEnd();
    await type("Mine");
    const use = await bannerButton("Use the other version", 12000);
    await click(use.rect);
    await until("the other version on screen", (s) => s.editor.includes("Outside line.") && !s.editor.includes("Mine"));
    await sleep(800);
    equal(await handRead("Нотатки.md"), theirs, "the page");
    const events = (await fs.readdir(handPath(".trash"))).filter((n) => n.endsWith(" unsaved edits"));
    const held = await Promise.all(events.map(async (n) => ((await handRead(`.trash/${n}/Нотатки.md`).catch(() => "")).includes("Mine") ? n : null)));
    ok(held.some(Boolean), `my edits aren't in .trash/: ${events}`);
  });

  await scenario("hand: Close and keep my edits as a recovery copy, then Restore puts them into the page", async () => {
    await openRow("Close and keep test", "Close and keep test.md");
    const original = await handRead("Close and keep test.md");
    const locked = [handPath("Close and keep test.md"), handPath(".trash")];
    execFileSync("chflags", ["uchg", ...locked]);
    try {
      await caretAtEnd();
      await type(" Kept");
      await click((await bannerButton("Discard my edits", 12000)).rect);
      await click((await bannerButton("Close and keep my edits as a recovery copy", 12000)).rect);
      await until("the page to close, its copy offered", (s) => s.page !== "Close and keep test.md" && s.banners.some((b) => b.text.includes("Close and keep test") && b.buttons.some((x) => x.label === "Restore")));
      equal(await handRead("Close and keep test.md"), original, "the page while locked");
    } finally {
      execFileSync("chflags", ["nouchg", ...locked]);
    }
    const banner = (await ui()).banners.find((b) => b.text.includes("Close and keep test"));
    equal(banner.buttons.filter((b) => b.label === "Restore").length, 1, "recovery copies offered");
    await click(banner.buttons.find((b) => b.label === "Restore").rect);
    await untilDisk("the edits in the page", async () => (await handRead("Close and keep test.md")).includes("Kept"));
    await until("the page open with them", (s) => s.page === "Close and keep test.md" && s.editor.includes("Kept"));
    await until("the copy to go", (s) => !s.banners.some((b) => b.text.includes("Close and keep test") && b.buttons.some((x) => x.label === "Restore")));
  });

  await scenario("hand: restore after the parent was moved into another page: the subpage comes back under its new place", async () => {
    const before = await handScan();
    await expand("Projects");
    await expand("Client A");
    await deleteRow("Brief");
    await untilDisk("Brief to leave", async () => !(await handHas("Projects/Client A/Brief.md")));
    await dialogGone();
    await chooseInMenu("Client A", "Move to…");
    const option = await until("Нотатки in the Move dialog", (s) => s.dialog?.options.find((o) => o.label.startsWith("Нотатки")));
    await click(option.rect);
    await click((await dialogButton("Move")).rect);
    await untilDisk("the moved page", () => handHas("Нотатки/Client A.md"));
    await dialogGone();
    await openTrash();
    await click((await restoreRow("Brief")).rect);
    await restoredNote("Brief");
    await key(KEY.enter);
    await dialogGone();
    ok(await handHas("Нотатки/Client A/Brief.md"), "Brief didn't come back under Client A's new place");
    ok(await handHas("Нотатки/Client A/Brief/sketch.png"), "its image didn't come back with it");
    ok(!(await handHas("Projects/Client A")), "Client A's old folder is back");
    equal((await handTrashLeft()).join(" | "), "", "left in .trash/ after the restore");
    const after = await handScan();
    equal(brokenReferences(after).length, brokenReferences(before).length, "broken links");
    equal(diffVerdicts(before, after, { "Projects/Client A.md": "Нотатки/Client A.md", "Projects/Client A": "Нотатки/Client A" }).length, 0, "references that changed meaning");
  });

  await scenario("hand: restoring a subpage before its parent: each comes back to its old place, and the parent takes its folder", async () => {
    const before = await handScan();
    await expand("Projects");
    await deleteRow("Client B");
    await untilDisk("Client B to leave", async () => !(await handHas("Projects/Client B.md")));
    await dialogGone();
    await deleteRow("Projects");
    await untilDisk("Projects to leave", async () => !(await handHas("Projects.md")));
    await dialogGone();
    await openTrash();
    await click((await restoreRow("Client B")).rect);
    await restoredNote("Client B");
    ok(await handHas("Projects/Client B.md"), "Client B isn't back at its old place");
    equal(await handHas("Projects.md"), false, "the parent came back with it");
    await click((await restoreRow("Projects")).rect);
    await restoredNote("Projects");
    await key(KEY.enter);
    await dialogGone();
    ok(await handHas("Projects.md"), "Projects isn't back");
    ok(await handHas("Projects/Client B.md"), "Client B isn't in its folder");
    ok(!(await handHas("Projects (2).md")) && !(await handHas("Projects (2)")), "Projects came back as Projects (2)");
    // The parent's emptied folder, which its delete took along, stays in its
    // event with the marker (core rule 3; gap check 2026-11-17, item 1a).
    const left = await handTrashLeft();
    ok(left.length <= 1, `left in .trash/ after both restores: ${left.join(" | ")}`);
    for (const event of left) {
      const held = (await fs.readdir(handPath(`.trash/${event}`))).filter((name) => !name.startsWith("._")).sort();
      equal(held.join(" | "), ".notebook-deleted.json | Projects", `the parent's event ${event}`);
      equal((await fs.readdir(handPath(`.trash/${event}/Projects`))).filter((name) => !name.startsWith("._")).length, 0, "its folder holds nothing");
    }
    const after = await handScan();
    equal(diffVerdicts(before, after).length, 0, "references that changed meaning");
    await until("Projects with a subpage again", (s) => row(s, "Projects")?.toggleLabel);
  });
}

async function handRun() {
  if (ONLY && !/hand/i.test(ONLY)) return;
  if (!HAND) {
    console.log("The checks that were done by hand: skipped, RELIEVO_E2E_HAND names no folder.");
    return;
  }
  const real = path.join(process.env.HOME, "Library/Application Support/io.github.humantolik.relievo/settings.json");
  const realBefore = await fs.readFile(real, "utf8").catch(() => null);
  console.log("The checks that were done by hand:");
  await writeTree(START, startFiles());
  await launch(START, "Start.md");
  await calibrate();
  try {
    await changeFolderScenarios();
  } finally {
    await quit();
  }
  await launch(HAND, "Renamed Note.md");
  await calibrate();
  try {
    await handFolderScenarios();
  } finally {
    await quit();
  }
  equal(await fs.readFile(real, "utf8").catch(() => null), realBefore, "the person's own settings");
}

// --- Running it -----------------------------------------------------------------

/** Which run this is (main tries again after the mouse moved by hand). */
let runNumber = 0;

async function oneRun() {
  runNumber++;
  results.length = 0;
  movedByHand = false;
  const running = await new Promise((resolve) => execFile("pgrep", ["-f", DEV_APP], (_, out) => resolve(!!out?.trim())));
  if (running) throw new Error("Relievo (dev) is already running; quit it first.");

  const served = [];
  const server = createServer((req, res) => {
    served.push(req.url);
    res.setHeader("content-type", "text/html");
    res.end("<title>Relievo check</title>This tab was opened by the check pnpm e2e:pages. You can close it.");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${server.address().port}/hello`;

  await writeTree(WS, workspaceFiles(site));
  startInput();
  inputLines = [];
  await send("screen");
  const blocked = inputLines.find((l) => l.startsWith("screen "));
  if (blocked) throw new Error(`The ${blocked}: no window can come to the front. Unlock the Mac and run this again.`);
  await launch(WS, "Home.md");
  await calibrate();
  await until("the first page", (s) => s.page === "Home.md" && s.status === "clean");

  console.log("Pages and links in the real window:");
  await sidebarScenarios();
  await linkScenarios(served);
  await navigationScenarios();
  await cardScenarios();
  await slashPageScenarios();
  await pickerScenarios();
  await pasteScenarios();
  await headingScenarios();
  await renameScenarios();
  await sameNameScenarios();
  await portableScenarios();
  await trashScenarios();
  await otherScenarios();
  await cleanupScenarios();
  await quit();
  await secondLaunchScenarios();
  await saveFailureScenarios();
  await stageRun();
  await handRun();

  server.close();
  input.stdin.end();
  const failed = results.filter((r) => !r.ok);
  const skipped = results.filter((r) => r.skipped);
  console.log(`\n${results.length - failed.length - skipped.length} of ${results.length} passed${skipped.length ? `, ${skipped.length} skipped` : ""}.`);
  for (const k of skipped) console.log(`SKIPPED: ${k.name}\n      ${k.skipped}`);
  for (const f of failed) console.log(`FAIL: ${f.name}\n      ${f.message}`);
  return failed.length ? 1 : 0;
}

/** Runs until a run isn't interrupted, with a new warning each time. */
async function main() {
  await rememberFront();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await warn();
    try {
      return await oneRun();
    } catch (e) {
      if (!(e instanceof MouseMovedByHand)) throw e;
      interrupted();
      await quit().catch(() => undefined);
      input?.kill();
      inputLines = [];
      inputWaiters = [];
      await fs.rm(WS, { recursive: true, force: true });
    }
  }
  console.error("Stopped: the mouse moved by hand in 3 runs. This isn't an app failure.");
  return 4;
}

main()
  .then(async (code) => {
    await giveFrontBack();
    done();
    removeOwnRecoveryFolders();
    rmSync(WORK, { recursive: true, force: true });
    process.exit(code);
  })
  .catch(async (e) => {
    console.error(e.message);
    app?.kill();
    await giveFrontBack();
    done();
    removeOwnRecoveryFolders();
    process.exit(2);
  });
