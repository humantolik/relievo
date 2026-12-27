// The invariant checker. After each action it compares the workspace before
// and after (oracle 1), the meaning of every file that changed (oracle 2) and
// where every link goes in real Obsidian (oracle 3), against what FORMAT.md
// says the action may do. It returns findings, each with the harm it does to
// the owner's files.

import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, posix } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { snapshot, diff, fingerprint } from "./snapshot.mjs";
import { compareMeaning, splitFrontmatter, htmlLinks } from "./meaning.mjs";

export const HARM = {
  loses: "loses data",
  meaning: "changes meaning",
  links: "breaks links",
  hides: "hides data",
  crash: "crash",
  stuck: "stuck",
  cosmetic: "cosmetic",
  outside: "changes files outside the workspace",
};

export async function settle(ws, { quiet = 1300, max = 20000 } = {}) {
  const deadline = Date.now() + max;
  let last = fingerprint(ws);
  let since = Date.now();
  while (Date.now() < deadline) {
    await sleep(200);
    const now = fingerprint(ws);
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quiet) return true;
  }
  return false;
}

const isTrash = (p) => p.startsWith(".trash/");
const isMd = (p) => p.endsWith(".md");

export class Checker {
  constructor(ws, { obsidian = null, outside = [], appData = null, log = () => {} } = {}) {
    this.ws = ws;
    this.appData = appData; // the app's own data folder (unsaved edits it couldn't write)
    this.obsidian = obsidian;
    this.outside = outside; // folders next to the workspace that must not change
    this.log = log;
    this.tokens = new Map(); // token -> { page, sure }
    this.findings = [];
    this.snap = snapshot(ws);
    this.outsideSnaps = outside.map((d) => snapshot(d));
    this.links = null;
  }

  async init() {
    if (this.obsidian) {
      await this.obsidian.sync(this.ws);
      this.links = await this.obsidian.links();
    }
  }

  read(snapMap, rel) {
    return snapMap.contents?.get(rel) ?? null;
  }

  text(rel) {
    try {
      return readFileSync(join(this.ws, rel), "utf8");
    } catch {
      return null;
    }
  }

  addToken(token, page, sure = true) {
    this.tokens.set(token, { page, sure });
  }

  // expect: {
  //   moves: Map(oldRel -> newRel)       files that move (page ops)
  //   mayChange: Set(rel)                files whose meaning may change (edited)
  //   rewriteLinks: true                 any page may get link paths rewritten
  //   renames: [[oldTitle,newTitle]]     link text that may follow a rename
  //   ownedKeys: ['title','order']       frontmatter keys the app may write
  //   ownedIn: Set(rel)                  ... only in these files (else in any)
  //   trash: 'delete'|'restore'|'conflict'|null
  //   deleted: Set(rel)                  pages/folders that go to the trash
  //   created: true                      new pages may appear (anywhere)
  //   newFiles: Set(rel)                 the only new files that may appear
  // }
  async check(step, expect = {}) {
    const found = [];
    const add = (harm, what, detail) => found.push({ step, harm, what, detail });
    const after = snapshot(this.ws);
    const d = diff(this.snap, after);
    const moves = expect.moves || new Map();
    const movedTo = new Set(moves.values());
    const allowedNew = new Set([...movedTo, ...(expect.newFiles || [])]);
    const prevText = (rel) => this.prevTexts.get(rel) ?? null;

    // Nothing disappears except into .trash/ or by a move the action makes.
    for (const r of d.removed) {
      const e = this.snap.get(r);
      if (e.kind === "dir") continue;
      if (moves.has(r)) {
        if (!after.has(moves.get(r))) add(HARM.loses, `"${r}" moved but is not at "${moves.get(r)}"`, "");
        continue;
      }
      const textOf = (snapMap, rel) => (snapMap === this.snap ? this.prevTexts.get(rel) : this.text(rel)) ?? null;
      // Two versions of one file: the same bytes, or (where links may be
      // rewritten, or title: added) the same meaning.
      const sameFile = (oldRel, newRel, why) => {
        if (this.snap.get(oldRel)?.sha === after.get(newRel)?.sha) return true;
        if (!isMd(oldRel)) {
          add(HARM.loses, `"${oldRel}" came out of ${why} with other bytes as "${newRel}"`, "");
          return false;
        }
        const m = compareMeaning(textOf(this.snap, oldRel) ?? "", this.text(newRel) ?? "", {
          tokens: [...this.tokens.keys()],
          maskLinks: true,
          renames: expect.renames || [],
          ownedKeys: ["title"],
        });
        if (m) add(HARM.meaning, `"${oldRel}" means something else after ${why} (now "${newRel}")`, m);
        else if (expect.trash === "delete") add(HARM.cosmetic, `"${oldRel}" was rewritten on its way to the trash (meaning kept)`, newRel);
        return true;
      };
      if (isTrash(r) && (expect.trash === "restore" || expect.trashFollows)) {
        // Out of the trash (restore) or along with a renamed parent: the same
        // file must be somewhere else now.
        const tail = r.split("/").slice(2).join("/");
        const base = r.split("/").pop();
        const cand =
          d.added.find((a) => !isTrash(a) && a === tail) ||
          d.added.find((a) => after.get(a)?.sha === e.sha) ||
          d.added.find((a) => a.split("/").pop() === base && (isTrash(a) ? expect.trashFollows : true)) ||
          d.added.find((a) => !isTrash(a) && a.split("/").pop().replace(/ \(\d+\)(\.md)?$/, "$1") === base);
        if (!cand) {
          if (base === ".notebook-deleted.json" && expect.trash === "restore") continue;
          add(HARM.loses, `"${r}" left the trash and isn't anywhere now`, step.op);
          continue;
        }
        allowedNew.add(cand);
        sameFile(r, cand, step.op);
        continue;
      }
      const inTrash = d.added.find((a) => isTrash(a) && a.endsWith("/" + r));
      if (inTrash && (expect.trash === "delete" || expect.trash === "conflict")) {
        allowedNew.add(inTrash);
        sameFile(r, inTrash, `going to the trash`);
        continue;
      }
      if (inTrash) {
        add(HARM.hides, `"${r}" went to the trash although the action was ${step.op}`, inTrash);
        continue;
      }
      // A move the model didn't predict: look for the same bytes elsewhere.
      const same = d.added.find((a) => after.get(a)?.sha === e.sha);
      if (same) {
        add(expect.loose ? HARM.cosmetic : HARM.links, `"${r}" moved to "${same}", which the action didn't ask for`, "");
        allowedNew.add(same);
        continue;
      }
      add(HARM.loses, `"${r}" disappeared`, `${step.op}`);
    }

    // Files that changed or appeared: judged by meaning.
    for (const r of [...d.changed, ...d.added]) {
      const e = after.get(r);
      if (!e || e.kind !== "file") continue;
      const was = this.snap.has(r) ? r : [...moves].find(([, n]) => n === r)?.[0];
      if (/(^|\/)\.notebook-[^/]*\.tmp$/.test(r)) {
        add(HARM.cosmetic, `temp file left behind: ${r}`, "");
        continue;
      }
      if (isTrash(r)) {
        if (expect.trash || expect.trashFollows) continue;
        if (d.added.includes(r)) add(HARM.hides, `new file in .trash/ after ${step.op}: ${r}`, "");
        continue;
      }
      if (r.startsWith(".notebook-app/") || r === ".notebook-root.md") {
        if (r === ".notebook-root.md" && !expect.order) add(HARM.cosmetic, `.notebook-root.md written by ${step.op}`, "");
        continue;
      }
      if (!was) {
        if (allowedNew.has(r) || expect.created || (expect.trash === "restore" && d.removed.some((x) => isTrash(x) && x.endsWith("/" + r)))) continue;
        if (expect.restoredAs && d.removed.some((x) => isTrash(x))) continue;
        add(HARM.cosmetic, `new file "${r}" after ${step.op}`, "");
        continue;
      }
      if (!isMd(r)) {
        if (this.snap.get(was)?.sha !== e.sha) add(HARM.loses, `non-page file "${r}" changed`, step.op);
        continue;
      }
      const before = prevText(was);
      const now = this.text(r);
      if (before === null || now === null) continue;
      if (before === now) continue;
      if (expect.replaced?.has(was)) continue;
      const edited = expect.mayChange?.has(was) || expect.mayChange?.has(r);
      const tokens = [...this.tokens.keys()];
      const owned = expect.ownedIn && !expect.ownedIn.has(was) && !expect.ownedIn.has(r) ? [] : expect.ownedKeys || [];
      const opts = {
        tokens,
        maskLinks: !!expect.rewriteLinks,
        renames: expect.renames || [],
        ownedKeys: owned,
      };
      const m = compareMeaning(before, now, opts);
      if (m) {
        add(HARM.meaning, `the meaning of "${r}" changed (${m.what})`, m);
      } else if (!edited && !expect.rewriteLinks && !owned.length) {
        add(HARM.cosmetic, `"${r}" was rewritten though nobody edited it (meaning kept)`, firstLineDiff(before, now));
      } else if (!edited && expect.rewriteLinks && !linksDiffer(splitFrontmatter(before).body, splitFrontmatter(now).body) && splitFrontmatter(before).body !== splitFrontmatter(now).body) {
        add(HARM.cosmetic, `"${r}" was rewritten by ${step.op} beyond its links (meaning kept)`, firstLineDiff(before, now));
      }
      if (expect.rewriteLinks) for (const f of htmlLinkFindings(before, now, was, r, moves)) add(HARM.links, f.what, f.detail);
    }

    // Every token typed, pasted or written outside is still somewhere.
    const all = this.allText(after);
    for (const [tok, info] of this.tokens) {
      if (!all.includes(tok)) {
        if (info.sure) add(HARM.loses, `text "${tok}" (typed in "${info.page}") is gone from the workspace`, step.op);
        this.tokens.delete(tok);
      }
    }

    // Nothing outside the workspace changes.
    this.outside.forEach((dir, i) => {
      const od = diff(this.outsideSnaps[i], snapshot(dir));
      if (od.added.length || od.removed.length || od.changed.length) add(HARM.outside, `files changed next to the workspace`, od);
    });

    // Obsidian: every link still opens the file it opened.
    if (this.obsidian && (expect.obsidian ?? true)) {
      await this.obsidian.sync(this.ws);
      const links = await this.obsidian.links();
      // A restore brings pages back: a link may go back to one of them.
      const back = expect.trash === "restore" ? new Set(d.added.filter((a) => !isTrash(a))) : new Set();
      for (const f of this.linkFindings(this.links, links, { ...expect, back }, step)) found.push(f);
      this.links = links;
    }

    this.snap = after;
    this.prevTexts = this.texts(after);
    this.findings.push(...found);
    return found;
  }

  texts(snap) {
    const m = new Map();
    for (const [k, v] of snap) if (v.kind === "file" && isMd(k)) m.set(k, this.text(k));
    return m;
  }

  allText(snap) {
    let s = "";
    for (const [k, v] of snap) if (v.kind === "file" && (isMd(k) || k.endsWith(".json"))) s += this.text(k) + "\n";
    // FORMAT: unsaved edits the app couldn't write are kept outside the
    // workspace, in the app's own data folder (here inside the throwaway HOME).
    if (this.appData && existsSync(this.appData)) {
      for (const [k, v] of snapshot(this.appData, { hash: false })) {
        if (v.kind !== "file" || v.size > 5_000_000) continue;
        try {
          s += readFileSync(join(this.appData, k), "utf8") + "\n";
        } catch {}
      }
    }
    return s;
  }

  linkFindings(before, after, expect, step) {
    const out = [];
    if (!before) return out;
    const moves = expect.moves || new Map();
    const map = (p) => (p === null ? null : moves.get(p) ?? p);
    const deleted = expect.deleted || new Set();
    for (const [src, list] of Object.entries(before)) {
      if (deleted.has(src)) continue;
      const nsrc = map(src);
      const now = after[nsrc];
      if (!now) {
        out.push({ step, harm: HARM.links, what: `"${src}" is gone from Obsidian's view after ${step.op}`, detail: nsrc });
        continue;
      }
      // Typing a token never adds or removes a link: only a paste of another
      // page's text may (expect.linksMayChange).
      const edited = expect.linksMayChange?.has(src);
      if (now.length !== list.length) {
        // Same files opened, only Obsidian's count differs (a reference link
        // written inline, an escaped destination): not a broken link.
        const opened = (xs) => xs.map((x) => x.dest).filter(Boolean).map((d) => map(d)).sort().join("\n");
        const openedNow = (xs) => xs.map((x) => x.dest).filter(Boolean).sort().join("\n");
        if (opened(list.filter((x) => !deleted.has(x.dest))) === openedNow(now)) continue;
        if (!edited)
          out.push({ step, harm: HARM.links, what: `"${nsrc}" has ${now.length} links in Obsidian, had ${list.length}`, detail: { before: list.map((l) => l.original), after: now.map((l) => l.original) } });
        continue;
      }
      list.forEach((l, i) => {
        const n = now[i];
        if (l.dest === null) {
          if (n.dest !== null && !expect.restored && !expect.created)
            out.push({ step, harm: HARM.cosmetic, what: `a broken link in "${nsrc}" now opens "${n.dest}"`, detail: { before: l.original, after: n.original } });
          return;
        }
        if (deleted.has(l.dest)) return;
        const want = map(l.dest);
        if (n.dest !== want && expect.back?.has(n.dest)) return;
        if (n.dest !== want) {
          out.push({ step, harm: HARM.links, what: `link in "${nsrc}" opened "${l.dest}", now ${n.dest === null ? "opens nothing" : `opens "${n.dest}"`}${want !== l.dest ? ` (should open "${want}")` : ""}`, detail: { before: l.original, after: n.original } });
        } else if (l.subOk === true && n.subOk === false) {
          out.push({ step, harm: HARM.links, what: `heading link in "${nsrc}" no longer finds its heading`, detail: { before: l.original, after: n.original, dest: n.dest, sub: l.sub } });
        }
      });
    }
    return out;
  }

  // Before the first action: remember each page's text.
  start() {
    this.prevTexts = this.texts(this.snap);
  }
}

// Raw HTML links (`<a href>`, `<img src>`) through a page operation. The
// meaning check masks their values then, and Obsidian is taken not to index
// them (its link cache lists Markdown links and embeds; not checked for
// HTML), so they are judged here. FORMAT doesn't say the app rewrites them; one it
// rewrites must still point where it pointed: the old value resolved from
// the page's old folder, mapped through the moves, is where the new value
// resolved from its new folder must go (a target that doesn't exist
// included: campaign 3001 step 134 rebased `href="**"`). A web address,
// an absolute path or a `#fragment` must stay as it was.
function htmlLinkFindings(before, now, oldRel, newRel, moves) {
  const a = htmlLinks(before);
  const b = htmlLinks(now);
  if (a.length !== b.length) return [{ what: `"${newRel}" has ${b.length} HTML links (href/src), had ${a.length}`, detail: { before: a, after: b } }];
  const out = [];
  a.forEach((v, i) => {
    const w = b[i];
    if (v === w) return;
    const from = htmlTarget(v, dirOf(oldRel));
    const to = htmlTarget(w, dirOf(newRel));
    const want = from.external ? null : mapMoved(from.path, moves);
    if (from.external || to.external || want !== to.path || from.rest !== to.rest)
      out.push({ what: `an HTML link in "${newRel}" pointed at "${want ?? v}", now at "${to.path ?? w}"`, detail: { before: v, after: w } });
  });
  return out;
}

const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

// Where an href/src value goes from a page in `dir`: a workspace path
// (%-decoded, NFC, `.` and `..` resolved), and its `?query#fragment`.
function htmlTarget(value, dir) {
  if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(value)) return { external: true };
  const cut = value.search(/[?#]/);
  const raw = cut < 0 ? value : value.slice(0, cut);
  let path = raw;
  try {
    path = decodeURIComponent(raw);
  } catch {}
  path = posix.normalize(posix.join(dir || ".", path.normalize("NFC"))).replace(/\/$/, "");
  return { path, rest: cut < 0 ? "" : value.slice(cut) };
}

// A path after the moves: its own entry, or under the longest moved folder.
function mapMoved(path, moves) {
  let best = null;
  for (const [from, to] of moves) {
    const f = from.normalize("NFC");
    if (path === f) return to.normalize("NFC");
    if (path.startsWith(f + "/") && (!best || f.length > best[0].length)) best = [f, to.normalize("NFC")];
  }
  return best ? best[1] + path.slice(best[0].length) : path;
}

function linksDiffer(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  if (la.length !== lb.length) return true;
  for (let i = 0; i < la.length; i++) {
    if (la[i] === lb[i]) continue;
    // A line holding a link: Markdown, wikilink, a front-matter key, or an
    // HTML href/src (the app rebases those on a move too, keeping where they
    // point: campaign 3001 step 134).
    if (!/\]\(|\[\[|\b(href|src)=/.test(la[i]) && !/^\w[\w-]*:/.test(la[i])) return false;
  }
  return true;
}

export function firstLineDiff(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  for (let i = 0; i < Math.max(la.length, lb.length); i++)
    if (la[i] !== lb[i]) return { line: i + 1, before: la[i] ?? null, after: lb[i] ?? null };
  return null;
}

export function saveFindings(file, findings) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(findings, null, 2));
}

export { existsSync };
