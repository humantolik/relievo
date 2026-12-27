// Oracle 3: real Obsidian. It runs from /Applications/Obsidian.app with a
// throwaway profile (--user-data-dir) whose obsidian.json names one throwaway
// vault, and is driven only through its remote-debugging port: no mouse, no
// keyboard, no plugin. The owner's own vaults and settings are never opened.
//
// The vault is a mirror folder: before each check the workspace is copied
// into it (rsync --delete), Obsidian's watcher picks the change up, and once
// its metadata cache has caught up with every file we ask Obsidian where each
// link, embed and property link in each note goes.

import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const BIN = "/Applications/Obsidian.app/Contents/MacOS/Obsidian";

export class Obsidian {
  constructor(root, port = 9333 + Math.floor(Math.random() * 400)) {
    this.root = root;
    this.port = port;
    this.vault = join(root, "vault");
    this.profile = join(root, "profile");
  }

  async start({ keepVault = false } = {}) {
    if (!keepVault) rmSync(this.root, { recursive: true, force: true });
    else rmSync(this.profile, { recursive: true, force: true });
    this.ws = null;
    mkdirSync(this.vault, { recursive: true });
    mkdirSync(this.profile, { recursive: true });
    // An empty .obsidian keeps Obsidian from asking anything about the vault.
    mkdirSync(join(this.vault, ".obsidian"), { recursive: true });
    writeFileSync(
      join(this.vault, ".obsidian", "app.json"),
      JSON.stringify({ alwaysUpdateLinks: false, newLinkFormat: "relative", useMarkdownLinks: true }),
    );
    writeFileSync(
      join(this.profile, "obsidian.json"),
      JSON.stringify({
        vaults: { b1ac6b0c5e7a1d2f: { path: this.vault, ts: Date.now(), open: true } },
        updateDisabled: true,
      }),
    );
    // RELIEVO_OBSIDIAN_WINDOW_AT="x,y": Obsidian opens its window there (e.g.
    // on a second display), from the window state it keeps per vault.
    const at = /^(-?\d+),(-?\d+)$/.exec(process.env.RELIEVO_OBSIDIAN_WINDOW_AT ?? "");
  if (process.env.RELIEVO_OBSIDIAN_WINDOW_AT && !at) throw new Error(`RELIEVO_OBSIDIAN_WINDOW_AT must be "x,y": ${process.env.RELIEVO_OBSIDIAN_WINDOW_AT}`);
    if (at)
      writeFileSync(
        join(this.profile, "b1ac6b0c5e7a1d2f.json"),
        JSON.stringify({ x: Number(at[1]), y: Number(at[2]), width: 1200, height: 800, isMaximized: false, devTools: false, zoom: 0 }),
      );
    this.proc = spawn(BIN, [`--user-data-dir=${this.profile}`, `--remote-debugging-port=${this.port}`], {
      stdio: "ignore",
      detached: true,
    });
    this.pid = this.proc.pid;
    this.proc.unref();
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json();
        const page = list.find((p) => p.type === "page" && /index\.html/.test(p.url));
        if (page) {
          await this.connect(page.webSocketDebuggerUrl);
          const ok = await this.eval(`!!(window.app && app.workspace && app.workspace.layoutReady && app.metadataCache)`);
          if (ok) break;
        }
      } catch {}
      await sleep(500);
    }
    if (!this.ws) throw new Error("Obsidian did not start");
    // Keep it out of the way: hide its window (by process id, never by name).
    try {
      execFileSync("osascript", [
        "-e",
        `tell application "System Events" to set visible of (first process whose unix id is ${this.pid}) to false`,
      ]);
    } catch {}
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      if (this.ws) {
        try {
          this.ws.close();
        } catch {}
      }
      const ws = new WebSocket(url);
      this.nextId = 1;
      this.pending = new Map();
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          p(msg);
        }
      };
      ws.onopen = () => {
        this.ws = ws;
        resolve();
      };
      ws.onerror = (e) => reject(e);
    });
  }

  async eval(expression) {
    const id = this.nextId++;
    const p = new Promise((resolve) => this.pending.set(id, resolve));
    this.ws.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
    const msg = await p;
    if (msg.result?.exceptionDetails) throw new Error("Obsidian eval: " + JSON.stringify(msg.result.exceptionDetails).slice(0, 500));
    return msg.result?.result?.value;
  }

  // Copy the workspace into the vault and wait for Obsidian to read it all.
  // Its file watcher can miss a burst of renames; if it hasn't caught up in
  // 30 s, start it again on the same vault (it reads everything afresh).
  async sync(workspace) {
    try {
      return await this.syncOnce(workspace);
    } catch (e) {
      this.stop();
      await sleep(500);
      await this.start({ keepVault: true });
      return await this.syncOnce(workspace);
    }
  }

  async syncOnce(workspace) {
    execFileSync("rsync", ["-a", "--delete", "--exclude=/.obsidian", "--exclude=/.trash", workspace + "/", this.vault + "/"]);
    const files = execFileSync("find", [".", "-type", "f", "-not", "-path", "./.*", "-not", "-path", "*/.*"], {
      cwd: this.vault,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean)
      .map((f) => f.replace(/^\.\//, "").normalize("NFC"))
      .sort();
    const deadline = Date.now() + 30_000;
    let last = "";
    let agreed = false;
    while (Date.now() < deadline) {
      const state = await this.eval(`(() => {
        const files = app.vault.getFiles().map(f => f.path.normalize("NFC")).sort();
        const stale = app.vault.getMarkdownFiles().filter(f => {
          const c = app.metadataCache.fileCache[f.path];
          return !c || c.mtime !== f.stat.mtime || c.size !== f.stat.size || !app.metadataCache.getFileCache(f);
        }).map(f => f.path);
        return JSON.stringify({ files, stale, busy: app.metadataCache.inProgressTaskCount || 0 });
      })()`);
      const s = JSON.parse(state);
      if (JSON.stringify(s.files) === JSON.stringify(files) && s.stale.length === 0 && s.busy === 0) {
        // Caught up twice in a row, 400 ms apart, before anyone asks.
        if (agreed) return;
        agreed = true;
        await sleep(400);
        continue;
      }
      agreed = false;
      last = state;
      await sleep(250);
    }
    throw new Error("Obsidian did not catch up with the vault: " + last.slice(0, 800));
  }

  // Every link in every note, in file order, with where Obsidian sends it.
  async links() {
    const json = await this.eval(`(() => {
      const out = {};
      const headingOk = (dest, sub) => {
        if (!sub) return null;
        const c = app.metadataCache.getFileCache(dest) || {};
        if (sub.startsWith("^")) return !!(c.blocks && c.blocks[sub.slice(1).toLowerCase()]);
        const norm = (s) => s.replace(/[#|^:%\\[\\]]/g, " ").replace(/\\s+/g, " ").trim().toLowerCase();
        const want = sub.split("#").filter(Boolean).pop() || "";
        return (c.headings || []).some(h => norm(h.heading) === norm(want));
      };
      for (const f of app.vault.getMarkdownFiles()) {
        const c = app.metadataCache.getFileCache(f) || {};
        const all = [];
        for (const l of c.links || []) all.push({ kind: "link", l, off: l.position.start.offset });
        for (const l of c.embeds || []) all.push({ kind: "embed", l, off: l.position.start.offset });
        (c.frontmatterLinks || []).forEach((l, i) => all.push({ kind: "prop:" + l.key, l, off: -1000 + i }));
        all.sort((a, b) => a.off - b.off);
        out[f.path.normalize("NFC")] = all.map(({ kind, l }) => {
          const hash = l.link.indexOf("#");
          const path = hash >= 0 ? l.link.slice(0, hash) : l.link;
          const sub = hash >= 0 ? l.link.slice(hash + 1) : "";
          const dest = path === "" ? f : app.metadataCache.getFirstLinkpathDest(path, f.path);
          return {
            kind,
            original: l.original,
            text: l.displayText ?? null,
            dest: dest ? dest.path.normalize("NFC") : null,
            sub,
            subOk: dest ? headingOk(dest, sub) : null,
          };
        });
      }
      return JSON.stringify(out);
    })()`);
    return JSON.parse(json);
  }

  stop() {
    try {
      this.ws?.close();
    } catch {}
    if (this.pid) {
      try {
        process.kill(this.pid, "SIGKILL");
      } catch {}
      // Its helpers (renderer, GPU) are children of the same process group.
      try {
        process.kill(-this.pid, "SIGKILL");
      } catch {}
    }
  }
}
