// Pictures from outside the app, the way a person brings them in: a PNG
// file made in a temp folder (each one different, so its bytes can be found
// again), a Finder window on the second display to drag it from, the
// clipboard holding it as a screenshot does. (The app's open panel is
// lib/panel.mjs.)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";
import { findAll, label } from "./driver.mjs";

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};

/** A small valid PNG (stripes in a color from `seed`), with `token` in a
 * text chunk so no two test pictures share their bytes. */
export function makePng(file, { token = "", seed = 1, w = 96, h = 64 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      const stripe = Math.floor((x + y) / 8) % 2;
      row[1 + x * 3] = stripe ? (seed * 53) % 256 : 240;
      row[2 + x * 3] = stripe ? (seed * 97) % 256 : 240;
      row[3 + x * 3] = stripe ? (seed * 151) % 256 : 240;
    }
    rows.push(row);
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("tEXt", Buffer.from(`Comment\0${token || `relievo-blackbox-${seed}`}`, "latin1")),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  writeFileSync(file, png);
  return sha256(png);
}

/** What adding a picture to `page` may change (for the Checker): that
 * page (its text and its links, judged by the image stories themselves),
 * and one new file, the picture at `rel`. Any other new file (a second
 * copy elsewhere, a new page) is reported. */
export const pictureAdded = (page, rel) => ({
  mayChange: new Set([page]),
  replaced: new Set([page]),
  linksMayChange: new Set([page]),
  newFiles: new Set([rel]),
});

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
export const fileSha = (file) => sha256(readFileSync(file));

const osa = (script) => execFileSync("osascript", ["-e", script], { encoding: "utf8" }).trim();
const q = (s) => JSON.stringify(s); // an AppleScript string literal (no control characters here)

/** Opens a Finder window on `dir` at `bounds` [x1, y1, x2, y2] (global
 * points, on the second display), in list view. Returns its id. */
export function openFinderWindow(dir, bounds) {
  // The folder is made an alias outside Finder's tell block (inside it,
  // Finder itself gets the POSIX file object and refuses it: -10010).
  return Number(
    osa(`set p to (POSIX file ${q(dir)}) as alias
    tell application "Finder"
      set w to make new Finder window to p
      set bounds of w to {${bounds.join(", ")}}
      set current view of w to list view
      return id of w
    end tell`),
  );
}

export function closeFinderWindow(id) {
  try {
    osa(`tell application "Finder" to close window id ${id}`);
  } catch {}
}

export function finderPid() {
  return Number(execFileSync("pgrep", ["-x", "Finder"], { encoding: "utf8" }).split("\n")[0]);
}

/** Where a file's name shows in a Finder window inside `bounds`, found in
 * Finder's accessibility tree. */
export async function finderItem(ax, name, bounds) {
  const pid = finderPid();
  for (let i = 0; i < 30; i++) {
    const r = await ax.send({ op: "tree", pid, path: [], depth: 30 });
    if (r.ok) {
      const hits = findAll(r.tree, (n) => n.f && (n.v === name || label(n) === name) && /AXTextField|AXStaticText|AXImage|AXCell/.test(n.r))
        .filter((n) => n.f[0] >= bounds[0] && n.f[0] < bounds[2] && n.f[1] >= bounds[1] && n.f[1] < bounds[3]);
      if (hits.length) {
        const [x, y, w, h] = hits[0].f;
        return { x: x + Math.min(w, 60) / 2, y: y + h / 2 };
      }
    }
    await sleep(300);
  }
  throw new Error(`${name} isn't shown in the Finder window`);
}

/** The app's own windows, by id (to tell a panel that appears afterwards). */
export async function appWindowIds(app) {
  return new Set(((await app.ax.send({ op: "windows", pid: app.pid })).windows || []).map((w) => w.id));
}
