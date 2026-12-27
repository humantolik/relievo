// The folders a headless app works on: always copies in its own temp folder.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** An error whose message is all the tester needs. */
export const expected = (message) => Object.assign(new Error(message), { expected: true });

const LIMIT = { entries: 50_000, bytes: 2 * 1024 ** 3 };

/** Every file, link and empty folder under `root`, hidden ones too, with
 * what tells two versions apart. */
export function contents(root) {
  const out = new Map();
  (function walk(dir, rel) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (entries.length === 0 && rel) out.set(`${rel}/`, { size: 0, hash: "folder" });
    for (const d of entries) {
      const at = path.join(dir, d.name);
      const name = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) walk(at, name);
      else if (d.isSymbolicLink()) out.set(name, { size: 0, hash: `link to ${fs.readlinkSync(at)}` });
      else {
        try {
          const bytes = fs.readFileSync(at);
          out.set(name, { size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") });
        } catch {
          out.set(name, { size: fs.lstatSync(at).size, hash: "can't be read" });
        }
      }
    }
  })(root, "");
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function checkSize(folder) {
  let entries = 0;
  let bytes = 0;
  (function walk(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, d.name);
      if (d.isFile()) bytes += fs.statSync(at).size;
      if (++entries > LIMIT.entries || bytes > LIMIT.bytes) throw expected(`${folder} is too big to copy (over ${LIMIT.entries} files or 2 GB).`);
      if (d.isDirectory()) walk(at);
    }
  })(folder);
}

const newPlace = (session, name) => {
  const place = path.join(session.dir, "folders", String(session.folders.size + 1));
  fs.mkdirSync(place, { recursive: true });
  return path.join(place, name);
};

/** Copies `folder` for the app and returns the copy. A folder that was copied
 * before gives that copy again, as picking a folder twice finds what was
 * done in it; one that is a copy already (or in one) is used as it is. */
export async function copyFolder(session, folder) {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw expected(`${folder} isn't a folder.`);
  const real = fs.realpathSync(folder);
  if (real.startsWith(path.join(session.dir, "folders") + path.sep)) {
    if (!session.folders.has(real)) session.folders.set(real, contents(real));
    return real;
  }
  if (session.copies.has(real)) return session.copies.get(real);
  checkSize(real);
  const copy = newPlace(session, path.basename(folder));
  // Links are copied as they are: one that led out of the folder still does,
  // and the app refuses to write through it.
  await fs.promises.cp(real, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
  session.folders.set(copy, contents(copy));
  session.copies.set(real, copy);
  return copy;
}

/** A new empty folder, as the panel's New Folder button makes. */
export function newFolder(session, name) {
  if (!name || name.includes("/")) throw expected("A folder's name has no /.");
  const made = newPlace(session, name);
  fs.mkdirSync(made);
  session.folders.set(made, new Map());
  return made;
}

/** The absolute path of `rel` in `root`, refused when it (or a link on its
 * way) leads out: nothing outside the copy is ever read or changed. */
export function inside(root, rel) {
  const at = path.resolve(root, rel);
  const real = fs.realpathSync(root);
  let there = at;
  while (!fs.lstatSync(there, { throwIfNoEntry: false })) there = path.dirname(there);
  let target;
  try {
    target = fs.realpathSync(there);
  } catch {
    target = null;
  }
  const isIn = (p) => p !== null && (p === real || p.startsWith(real + path.sep));
  if (at === root || !(at.startsWith(root + path.sep) || at.startsWith(real + path.sep)) || !isIn(target)) throw expected(`${rel} isn't a place in the notes' folder.`);
  return at;
}
