// One run: a throwaway HOME, a throwaway workspace (a copy of a fixture
// folder), a sentinel folder next to it, the app started on the workspace
// (its settings written under the throwaway HOME before launch, or, for
// the folder story, picked through "Choose folder…"), and (optionally)
// real Obsidian.

import { cpSync, mkdirSync, mkdtempSync, writeFileSync, appendFileSync, existsSync, rmSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ax } from "./driver.mjs";
import { CraftApp, MouseMovedByHand, Ambiguous, NotFrontmost, presetWorkspace } from "./app.mjs";
import { Checker, settle, HARM } from "./check.mjs";
import { Obsidian } from "./obsidian.mjs";
import { titlesFor, sanitizeName, folderOf, parentOf, takenNames, displayTitle, frontTitle, readText } from "./model.mjs";
import { snapshot } from "./snapshot.mjs";

export const WORK = process.env.RELIEVO_BLACKBOX_WORK || join(tmpdir(), "relievo-blackbox");

let shared = null;
export function sharedAx() {
  if (!shared) shared = new Ax();
  return shared;
}

export class Session {
  constructor(name, { fixture, files, obsidian = true } = {}) {
    mkdirSync(WORK, { recursive: true });
    this.name = name;
    this.root = mkdtempSync(join(WORK, name.replace(/[^\w-]+/g, "_").slice(0, 40) + "-"));
    this.home = join(this.root, "home");
    this.ws = join(this.root, "workspace");
    this.sentinel = join(this.root, "next-to-workspace");
    mkdirSync(this.home, { recursive: true });
    mkdirSync(this.ws, { recursive: true });
    mkdirSync(this.sentinel, { recursive: true });
    writeFileSync(join(this.sentinel, "untouched.md"), "# Next to the workspace\n\nThe app must never change this file.\n");
    if (fixture) {
      // An APFS clone: instant even for the big mixed vault.
      execFileSync("cp", ["-cR", fixture + "/.", this.ws]);
      rmSync(join(this.ws, ".complete"), { force: true });
    }
    for (const [rel, text] of Object.entries(files || {})) {
      mkdirSync(dirname(join(this.ws, rel)), { recursive: true });
      writeFileSync(join(this.ws, rel), text);
    }
    this.useObsidian = obsidian;
    this.logLines = [];
    this.current = null;
    this.step = 0;
  }

  log(...a) {
    const line = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
    this.logLines.push(line);
    if (process.env.BLACKBOX_VERBOSE) console.log(`[${this.name}] ${line}`);
    try {
      appendFileSync(join(this.root, "log.txt"), line + "\n");
    } catch {}
  }

  // pick: open the workspace through "Choose folder…" and the folder panel
  // (the first run's way in) instead of the settings written before launch.
  async start({ format = "decline", pick = false } = {}) {
    this.ax = sharedAx();
    if (this.useObsidian) {
      this.obsidian = new Obsidian(join(this.root, "obsidian"));
      await this.obsidian.start();
    }
    this.checker = new Checker(this.ws, { obsidian: this.obsidian, outside: [this.sentinel], appData: join(this.home, "Library"), log: (...a) => this.log(...a) });
    await this.checker.init();
    this.checker.start();
    this.app = new CraftApp(this.ax, { home: this.home, log: (...a) => this.log(...a) });
    if (pick) {
      // The first run's way in: "Choose folder…" and the folder panel.
      await this.app.launch();
      await this.app.chooseFolder(this.ws, { root: this.root });
    } else {
      // The app opens the workspace it remembers: its settings, written
      // under the throwaway HOME before launch. No panel.
      presetWorkspace({ root: this.root, home: this.home, workspace: this.ws });
      await this.app.launch();
      await this.app.checkOpened(this.ws);
    }
    await sleep(500);
    if (format === "decline") await this.app.declineFormat();
    if (format === "accept") await this.app.acceptFormat();
    await settle(this.ws, { quiet: 800 });
    const f = await this.checker.check({ op: "open workspace", n: 0 }, { obsidian: false });
    this.log("opened workspace", f.length ? f : "");
    return f;
  }

  async stop() {
    let q = { exited: true };
    try {
      if (this.app?.pid) q = await this.app.quit();
    } catch (e) {
      this.app?.kill();
    }
    try {
      this.obsidian?.stop();
    } catch {}
    return q;
  }

  // ---- actions (each returns what FORMAT.md lets it change) ----

  exists(rel) {
    return rel !== undefined && rel !== null && existsSync(join(this.ws, rel));
  }

  async ensureOpen(page) {
    if (this.current === page && (await this.app.editor())) return;
    await this.app.openPage(titlesFor(this.ws, page));
    this.current = page;
  }

  subtree(rel) {
    // every file and folder under a page's own folder, plus the page itself
    const out = [rel];
    const folder = folderOf(this.ws, rel);
    if (folder) {
      out.push(folder);
      const walk = (r) => {
        for (const n of readdirSync(join(this.ws, r))) {
          const c = `${r}/${n}`;
          out.push(c);
          if (statSync(join(this.ws, c)).isDirectory()) walk(c);
        }
      };
      walk(folder);
    }
    return out;
  }

  movesFor(oldRel, newRel) {
    const m = new Map();
    const oldBase = oldRel.replace(/\.md$/, "");
    const newBase = newRel.replace(/\.md$/, "");
    for (const r of this.subtree(oldRel)) m.set(r, r === oldRel ? newRel : newBase + r.slice(oldBase.length));
    return m;
  }

  async perform(a) {
    const ws = this.ws;
    const need = (rel) => {
      if (!this.exists(rel)) throw new Skip(`no ${rel}`);
    };
    switch (a.op) {
      case "open": {
        need(a.page);
        await this.ensureOpen(a.page);
        return {};
      }
      case "type":
      case "paste": {
        need(a.page);
        await this.ensureOpen(a.page);
        const shownBefore = await this.app.editorText();
        // The page as it was: a finding that the keys did nothing carries it,
        // so the page that swallowed the keys can be read from the finding.
        const pageText = readText(join(ws, a.page));
        if (a.op === "type") await this.app.typeAt(a.where, a.text);
        else await this.app.paste(a.where, a.text);
        const token = a.token || a.text;
        // Only text the page shows is owed to the file: check the screen first.
        let shown = null;
        for (let i = 0; i < 8; i++) {
          await sleep(150);
          shown = await this.app.editorText();
          if (shown?.includes(token)) break;
        }
        if (shown?.includes(token)) {
          this.checker.addToken(token, a.page);
          return { mayChange: new Set([a.page]) };
        }
        if (shown === shownBefore) return { mayChange: new Set([a.page]), notTyped: "nothing", pageText };
        return { mayChange: new Set([a.page]), notTyped: "garbled", shown: (shown || "").slice(-200) };
      }
      case "undo": {
        need(a.page);
        await this.ensureOpen(a.page);
        await this.app.undo();
        // An undone token may go; it's no longer owed.
        for (const [t, info] of this.checker.tokens) if (info.page === a.page) info.sure = false;
        return { mayChange: new Set([a.page]) };
      }
      case "rename": {
        need(a.page);
        const dir = parentOf(a.page);
        const want = sanitizeName(a.name);
        const newRel = (dir ? dir + "/" : "") + want + ".md";
        const oldTitle = displayTitle(ws, a.page);
        const taken = takenNames(ws, dir, [a.page, a.page.replace(/\.md$/, "")]).has(want.normalize("NFC").toLowerCase());
        const moves = this.movesFor(a.page, newRel);
        const r = await this.app.answerSameName(await this.app.rename(titlesFor(ws, a.page), a.name));
        if (!r.closed) {
          await this.app.cancelDialog();
          return { refused: r.texts, expectRefused: taken, moves: new Map(), noChange: true };
        }
        if (this.current && moves.has(this.current)) this.current = moves.get(this.current);
        return {
          moves,
          rewriteLinks: true,
          // The title the page shows afterwards: what was typed, without the
          // one trailing ".md" FORMAT drops.
          renames: [[oldTitle, a.name.trim().normalize("NFC").replace(/\.md$/, "")]],
          ownedKeys: ["title", "order"],
          order: true,
          trashFollows: true,
          expectRefused: taken,
          predicted: newRel,
          typed: a.name,
        };
      }
      case "move": {
        need(a.page);
        if (a.dest) need(a.dest);
        const destDir = a.dest ? a.dest.replace(/\.md$/, "") : "";
        if (a.dest && (a.dest === a.page || destDir.startsWith(a.page.replace(/\.md$/, "") + "/"))) throw new Skip("move into itself");
        const base = a.page.split("/").pop();
        const newRel = (destDir ? destDir + "/" : "") + base;
        if (newRel === a.page) throw new Skip("already there");
        const taken = takenNames(ws, destDir).has(base.replace(/\.md$/, "").normalize("NFC").toLowerCase());
        const moves = this.movesFor(a.page, newRel);
        const destTitle = a.dest ? titlesFor(ws, a.dest).pop() : null;
        const moved = await this.app.move(titlesFor(ws, a.page), destTitle);
        if (moved.skipped) throw new Skip(moved.why);
        const r = await this.app.answerSameName(moved);
        if (!r.closed) {
          await this.app.cancelDialog();
          return { refused: r.texts, expectRefused: taken, moves: new Map(), noChange: true };
        }
        if (this.current && moves.has(this.current)) this.current = moves.get(this.current);
        return { moves, rewriteLinks: true, ownedKeys: ["order"], order: true, trashFollows: true, expectRefused: taken, predicted: newRel };
      }
      case "delete": {
        need(a.page);
        const deleted = new Set(this.subtree(a.page));
        const r = await this.app.deletePage(titlesFor(ws, a.page));
        if (!r.closed) {
          await this.app.cancelDialog();
          return { refused: r.texts, noChange: true };
        }
        if (this.current && deleted.has(this.current)) this.current = null;
        // FORMAT: it asks first if other pages link into the page or if
        // subpages or files go with it.
        const linkedFrom = Object.entries(this.checker.links || {}).filter(
          ([src, ls]) => !deleted.has(src) && ls.some((l) => l.dest && deleted.has(l.dest)),
        );
        const mustAsk = deleted.size > 1 || linkedFrom.length > 0;
        return { trash: "delete", deleted, asked: r.asked, notAsked: r.asked === null && mustAsk ? `${deleted.size - 1} entries go with it, ${linkedFrom.length} pages link in` : null };
      }
      case "restore": {
        const r = await this.app.restoreEntry(a.entry);
        if (r.skipped) throw new Skip("nothing to restore" + (a.entry ? ` named ${a.entry}` : ""));
        return { trash: "restore", restored: true, created: true, rewriteLinks: true, ownedKeys: ["title"], info: r };
      }
      case "newPage": {
        const r = await this.app.answerSameName(await this.app.newPage(a.name));
        if (!r.closed) {
          await this.app.cancelDialog();
          return { refused: r.texts, noChange: true };
        }
        this.current = null;
        return { created: true, ownedKeys: ["order"], ...(r.qualified ? { rewriteLinks: true } : {}) };
      }
      case "newSubpage": {
        need(a.page);
        const r = await this.app.answerSameName(await this.app.newSubpage(titlesFor(ws, a.page), a.name));
        if (!r.closed) {
          await this.app.cancelDialog();
          return { refused: r.texts, noChange: true };
        }
        this.current = null;
        return { created: true, ownedKeys: ["order"], mayChange: new Set([a.page]), cardFor: a.page, ...(r.qualified ? { rewriteLinks: true } : {}) };
      }
      case "outside": {
        need(a.page);
        appendFileSync(join(ws, a.page), `\n${a.text}\n`);
        this.checker.addToken(a.token || a.text, a.page);
        // The test made this change: it is the new baseline.
        this.checker.snap = snapshot(ws);
        this.checker.prevTexts = this.checker.texts(this.checker.snap);
        return { obsidian: false };
      }
      case "conflict": {
        const bar = await this.app.conflictBar();
        if (!bar) throw new Skip("no conflict bar");
        await this.app.conflictChoose(a.choose);
        // "Keep mine" replaces the page with what the editor holds, "Use the
        // other version" with what is on disk: either way the page's text is
        // judged by where each side went (the token check: the other side must
        // be in .trash/), not by comparing it with the file before.
        const cur = this.current ? [this.current] : [];
        return { trash: "conflict", mayChange: new Set(cur), replaced: new Set(cur) };
      }
      case "relaunch": {
        const q = await this.app.quit();
        if (q.stuck) return { stuck: "the app didn't quit within 15 s" };
        await this.app.launch();
        await sleep(800);
        this.current = null;
        return {};
      }
      default:
        throw new Error("unknown action " + a.op);
    }
  }

  // Run one action and check every invariant after it.
  async act(a) {
    const n = ++this.step;
    const step = { n, ...a };
    let expect;
    try {
      expect = await this.perform(a);
    } catch (e) {
      if (e instanceof Skip || e instanceof Ambiguous) {
        this.log(`#${n} skipped`, a, e.message);
        return { skipped: true, findings: [] };
      }
      if (e instanceof MouseMovedByHand || e instanceof NotFrontmost) throw e;
      const crashed = this.app?.pid && !this.app.alive();
      const shot = join(this.root, `step-${n}.png`);
      if (!crashed) await this.app.screenshot(shot);
      this.log(`#${n} error`, a, e.message);
      const f = { step, harm: crashed ? HARM.crash : HARM.stuck, what: crashed ? "the app quit during the action" : `the action could not finish: ${e.message}`, detail: shot };
      try {
        await this.app.cancelDialog();
      } catch {}
      await settle(this.ws, { quiet: 800 });
      const more = await this.checker.check(step, { mayChange: new Set(this.current ? [this.current] : []), loose: true });
      this.checker.findings.push(f);
      return { error: e, findings: [f, ...more] };
    }
    const quiet = await settle(this.ws);
    if (!quiet) this.log(`#${n} the workspace kept changing for 20 s`);
    // Opening a page can't move a link's target: real Obsidian is asked
    // after every other action (so a broken link is pinned on the action
    // that broke it), and at the end.
    if (["open"].includes(a.op) && expect.obsidian === undefined && !this.obsidianEveryStep) expect.obsidian = false;
    const found = await this.checker.check(step, expect);
    // Rename/move refusals: compare with FORMAT's rule for taken names.
    if (expect.refused !== undefined && !expect.expectRefused && (a.op === "rename" || a.op === "move")) {
      const f = { step, harm: HARM.cosmetic, what: `${a.op} refused although the name looks free`, detail: expect.refused };
      found.push(f);
      this.checker.findings.push(f);
    }
    if (expect.predicted && !expect.refused) {
      if (!existsSync(join(this.ws, expect.predicted))) {
        const f = { step, harm: HARM.cosmetic, what: `${a.op}: "${expect.predicted}" isn't there afterwards`, detail: expect };
        found.push(f);
        this.checker.findings.push(f);
      } else if (expect.typed !== undefined) {
        const typed = expect.typed.trim().normalize("NFC").replace(/\.md$/, "");
        const t = frontTitle(readText(join(this.ws, expect.predicted)));
        const want = sanitizeName(typed) === typed ? null : typed.replace(/[\t\r\n]/g, " ");
        if ((t ?? null) !== want) {
          const f = { step, harm: HARM.cosmetic, what: `rename to "${typed}": title: is ${JSON.stringify(t)}, FORMAT says ${JSON.stringify(want)}`, detail: "" };
          found.push(f);
          this.checker.findings.push(f);
        }
      }
    }
    if (expect.notAsked) {
      const f = { step, harm: HARM.cosmetic, what: `deleted without asking, although ${expect.notAsked} (FORMAT: it asks first)`, detail: "" };
      found.push(f);
      this.checker.findings.push(f);
    }
    if (expect.notTyped) {
      const where = JSON.stringify(a.where);
      const f =
        expect.notTyped === "nothing"
          ? { step, harm: HARM.stuck, what: `${a.op === "paste" ? "pasting" : "typing"} at ${where} did nothing: the page doesn't show the text`, detail: { pageText: expect.pageText } }
          : { step, harm: HARM.meaning, what: `${a.op === "paste" ? "pasted" : "typed"} text arrived garbled at ${where}: the page shows other text`, detail: expect.shown };
      found.push(f);
      this.checker.findings.push(f);
    }
    if (this.app.pid && !this.app.alive()) {
      const f = { step, harm: HARM.crash, what: "the app is gone after the action", detail: "" };
      found.push(f);
      this.checker.findings.push(f);
    }
    this.log(`#${n}`, a, found.length ? found.map((f) => `${f.harm}: ${f.what}`) : "ok");
    return { findings: found, expect };
  }
}

export class Skip extends Error {}
