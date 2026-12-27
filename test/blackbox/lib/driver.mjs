// Talks to the Swift accessibility driver (driver/ax.swift): builds it once
// into a cache folder keyed by its source hash, keeps one process running,
// and sends it one JSON command per line.

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..", "driver", "ax.swift");

export function buildDriver() {
  const src = readFileSync(SRC);
  const hash = createHash("sha256").update(src).digest("hex").slice(0, 16);
  const dir = join(tmpdir(), "relievo-blackbox-driver");
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, `ax-${hash}`);
  if (!existsSync(bin)) execFileSync("swiftc", ["-O", "-o", bin, SRC], { stdio: "inherit" });
  return bin;
}

export class Ax {
  constructor() {
    this.bin = buildDriver();
    this.proc = spawn(this.bin, [], { stdio: ["pipe", "pipe", "inherit"] });
    this.queue = [];
    this.rl = createInterface({ input: this.proc.stdout });
    this.rl.on("line", (line) => {
      const waiter = this.queue.shift();
      if (!waiter) return;
      try {
        waiter.resolve(JSON.parse(line));
      } catch (e) {
        waiter.reject(e);
      }
    });
    this.proc.on("exit", () => {
      for (const w of this.queue.splice(0)) w.reject(new Error("ax driver exited"));
    });
  }

  send(cmd) {
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.proc.stdin.write(JSON.stringify(cmd) + "\n");
    });
  }

  close() {
    try {
      this.proc.stdin.end();
      this.proc.kill();
    } catch {}
  }
}

// Walk a tree returned by the driver, giving each node its path.
export function* walk(node, path = []) {
  node.path = path;
  yield node;
  const kids = node.c || [];
  for (let i = 0; i < kids.length; i++) yield* walk(kids[i], path.concat(i));
}

export function findAll(tree, pred) {
  const out = [];
  for (const n of walk(tree, tree.path || [])) if (pred(n)) out.push(n);
  return out;
}

export function label(n) {
  return n.t || n.d || n.v || "";
}

export function center(n) {
  const [x, y, w, h] = n.f;
  return { x: x + w / 2, y: y + h / 2 };
}

// All the text under a node, in tree order (static texts' values).
export function textOf(n) {
  const parts = [];
  for (const m of walk(n, n.path || [])) if (m.r === "AXStaticText" && m.v) parts.push(m.v);
  return parts.join("");
}
