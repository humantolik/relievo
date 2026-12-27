// The app's open panels (the folder panel, the Image block's "Upload
// file"), driven without the Go-to sheet. ⌘⇧G and a typed "/" or "~" open
// that sheet, and macOS keeps what is typed there in the person's own
// com.apple.finder (GoToField, GoToFieldHistory), whatever HOME says. So
// the panel is made to start in the right folder beforehand (the test
// copy's own domain: seedPanelFolder in app.mjs), and here:
// 1. it must be a sheet on the app's window (app.checkSheet);
// 2. its "Where:" must name that folder, before any key;
// 3. the start of the wanted name (letters and digits only, a prefix no
//    other entry of the folder has) is typed, through the app's own checks
//    (the mouse where the driver left it, the app's process frontmost);
//    then the list with the keyboard focus must be that folder's (every
//    name it shows is one of its entries) with exactly the wanted entry
//    selected;
// 4. its Open button is pressed through accessibility (no key).
// Anything else: Escape (only while the panel is up, and never after the
// mouse moved by hand or another app came to the front), and it fails.
// Seen on this Mac (2026-12-01, probes): the panel opens in column view;
// the column's entries are reachable only as the focused element's
// children (AXGroup: AXImage, AXTextField), not from the sheet's tree.

import { readdirSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findAll, label } from "./driver.mjs";
import { MouseMovedByHand, NotFrontmost } from "./app.mjs";

/** The app's file panel that appeared after `before` (window ids): a new
 * window of the app's own process, at least 300 × 200, at any layer (a
 * sheet's is the panel library's business; `checkSheet` judges where it
 * is). A window of another process is never taken for it: the keys that
 * follow go to the panel, so it must be the app's (review of 2026-12-01: an
 * update dialog or the owner's terminal could have been). */
export async function newPanel(app, before, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const ws = ((await app.ax.send({ op: "windows", pid: app.pid })).windows || []).filter(
      (w) => w.pid === app.pid && !before.has(w.id) && w.f[2] >= 300 && w.f[3] >= 200,
    );
    if (ws.length) return ws[0];
    await sleep(250);
  }
  return null;
}

/** What may be typed into the panel's list to select `name`: the letters
 * and digits it starts with, if no other name the list shows starts so
 * (letter case aside). Never "/" or "~" (each opens the Go-to sheet), a
 * space (Quick Look) or anything else. null when there is no such prefix. */
export function typeToSelectPrefix(name, shown) {
  const run = /^[A-Za-z0-9]+/.exec(name.normalize("NFC"))?.[0];
  if (!run) return null;
  const lower = run.toLowerCase();
  const others = shown.filter((n) => n !== name && n !== displayName(name));
  if (others.some((n) => n.normalize("NFC").toLowerCase().startsWith(lower))) return null;
  return run;
}

// The list may show a file without its extension (Finder's setting).
const displayName = (name) => name.replace(/(?<=.)\.[^./]+$/, "");
const sameEntry = (shown, name) => shown.normalize("NFC") === name.normalize("NFC") || shown.normalize("NFC") === displayName(name).normalize("NFC");

/** The sheet the app shows (the panel), from the app's accessibility tree. */
async function sheetNode(app) {
  const t = await app.tree([], 60);
  return t ? findAll(t, (n) => n.r === "AXSheet")[0] ?? null : null;
}

/** The folder the panel shows: its "Where:" pop-up. */
export async function panelWhere(app) {
  const sheet = await sheetNode(app);
  const where = sheet && findAll(sheet, (n) => n.r === "AXPopUpButton" && n.t === "Where:")[0];
  return where ? String(where.v ?? "") : null;
}

// An entry's name in the panel's list: its text field (a section header,
// such as "Today", has none).
const entryName = (n) => {
  const t = findAll(n, (x) => x.r === "AXTextField" && typeof x.v === "string")[0];
  return t ? t.v : null;
};

/** The panel's list that has the keyboard focus (the column view's
 * current column, 2026-12-01: its entries aren't reachable as children of
 * the sheet, only as the focused element): the names it shows and the
 * selected ones. null when the focus isn't on a list. */
export async function focusedList(app) {
  const f = await app.ax.send({ op: "focused", pid: app.pid, depth: 3 });
  if (!f?.el || !["AXList", "AXOutline", "AXTable"].includes(f.el.r)) return null;
  const names = [...new Set((f.el.c || []).map(entryName).filter((n) => n !== null))];
  const selected = [...new Set((f.selected || []).map(entryName).filter((n) => n !== null))];
  return { names, selected };
}

/** Chooses `name` in `dir` in the app's open panel `panel` (from
 * newPanel), as the header says. Waits for the panel to close. */
export async function pickInPanel(app, panel, { dir, name, what = "the panel", wait = sleep }) {
  const up = () => app.panelUp(panel);
  try {
    if (!(await up())) throw new Error(`${what} isn't open`);
    await app.checkSheet(panel, what);
    // 2. It shows `dir`: its "Where:" names it (before any key).
    const want = basename(dir).normalize("NFC");
    let where = null;
    for (let i = 0; i < 16 && where !== want; i++) {
      if (i) await wait(250);
      where = (await panelWhere(app))?.normalize("NFC") ?? null;
    }
    if (where !== want) {
      try {
        app.log?.(`${what}: the sheet: ${JSON.stringify(await sheetNode(app)).slice(0, 20000)}`);
      } catch {}
      throw new Error(`${what} doesn't show ${dir}: it shows ${JSON.stringify(where)}`);
    }
    // 3. Type-to-select, only letters and digits, a prefix no other entry
    // of the folder has.
    const entries = readdirSync(dir).filter((n) => !n.startsWith("."));
    const prefix = typeToSelectPrefix(name, entries);
    if (!prefix) throw new Error(`${what}: "${name}" can't be selected by typing letters or digits among ${JSON.stringify(entries)}`);
    if (!(await up())) throw new Error(`${what} isn't open any more (before typing)`);
    await app.type(prefix);
    // The list with the focus must be that folder's (every name it shows
    // is one of its entries), with exactly the wanted one selected.
    let seen = null;
    const right = (l) => l && l.names.some((n) => sameEntry(n, name)) && l.names.every((n) => entries.some((e) => sameEntry(n, e))) && l.selected.length === 1 && sameEntry(l.selected[0], name);
    for (let i = 0; i < 12; i++) {
      await wait(250);
      seen = await focusedList(app);
      if (right(seen)) break;
    }
    if (!right(seen)) {
      // What the panel showed, for the run's log: one failed run explains itself.
      try {
        app.log?.(`${what}: the focused element: ${JSON.stringify(await app.ax.send({ op: "focused", pid: app.pid, depth: 5 })).slice(0, 20000)}`);
        app.log?.(`${what}: the sheet: ${JSON.stringify(await sheetNode(app)).slice(0, 20000)}`);
      } catch {}
      throw new Error(`${what}: after typing "${prefix}" the list shows ${JSON.stringify(seen?.names?.slice(0, 12) ?? null)} with ${JSON.stringify(seen?.selected ?? null)} selected, not "${name}" in ${dir}`);
    }
    // 4. Open, through accessibility.
    const sheet = await sheetNode(app);
    const open = sheet && findAll(sheet, (n) => n.r === "AXButton" && label(n) === "Open")[0];
    if (!open || open.dis) throw new Error(`${what}: no Open button to press${open ? " (it is disabled)" : ""}`);
    if (!(await up())) throw new Error(`${what} isn't open any more (before Open)`);
    await app.press(open);
    for (let i = 0; i < 24; i++) {
      await wait(250);
      if (!(await up())) return;
    }
    throw new Error(`${what} didn't close after Open`);
  } catch (e) {
    if (!(e instanceof MouseMovedByHand) && !(e instanceof NotFrontmost)) {
      for (let i = 0; i < 3 && (await up()); i++) {
        try {
          await app.key("escape");
        } catch {
          break;
        }
        await wait(400);
      }
    }
    throw e;
  }
}
