// Oracle 1: bytes on disk. A snapshot is every entry under a folder (dot
// entries included) with its kind, size, inode, mtime and, when asked, the
// sha-256 of its bytes. Nothing here knows how the app stores anything.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export function snapshot(root, { hash = true } = {}) {
  const out = new Map();
  const walk = (rel) => {
    const abs = rel ? join(root, rel) : root;
    let names;
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(join(root, r));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        out.set(r, { kind: "dir" });
        walk(r);
      } else if (st.isSymbolicLink()) {
        out.set(r, { kind: "link", target: readlinkSync(join(root, r)) });
      } else {
        const e = { kind: "file", size: st.size, ino: st.ino, mtime: st.mtimeMs };
        if (hash) e.sha = sha(join(root, r));
        out.set(r, e);
      }
    }
  };
  walk("");
  return out;
}

export function sha(abs) {
  try {
    return createHash("sha256").update(readFileSync(abs)).digest("hex");
  } catch {
    return null;
  }
}

// A cheap fingerprint to tell when the app has stopped writing.
export function fingerprint(root) {
  const s = snapshot(root, { hash: false });
  return [...s].map(([k, v]) => `${k}|${v.kind}|${v.size ?? ""}|${v.ino ?? ""}|${v.mtime ?? ""}`).sort().join("\n");
}

export function diff(a, b) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, v] of b) {
    const old = a.get(k);
    if (!old) added.push(k);
    else if (old.kind !== v.kind || (v.kind === "file" && old.sha !== v.sha) || (v.kind === "link" && old.target !== v.target))
      changed.push(k);
  }
  for (const k of a.keys()) if (!b.has(k)) removed.push(k);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}
