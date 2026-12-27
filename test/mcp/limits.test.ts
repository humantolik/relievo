// What a client, or a page a stranger wrote, can make the connector spend: memory,
// time, a core after its app has left (attack of 2026-12-22, 6 and 7). The real
// server, as a client starts it; and its tools' thread with small limits.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { BUNDLE } from "../../mcp/freshness.mjs";
import { find, linksTo } from "../../mcp/src/notebook.ts";
import { McpServer, MOST_CALLS, MOST_IN_BATCH, serveStdio, type Tool, type ToolResult } from "../../mcp/src/protocol.ts";
import { Runner, type RunnerLimits } from "../../mcp/src/runner.ts";
import { fold, foldAll, matchPage } from "../../mcp/src/search.ts";
import { searchableText } from "../../src/lib/searchText.ts";
import { Harness, sha256 } from "./harness.ts";
import { buildBundle, buildEngine, REPO } from "./setup.ts";

let binary = "";
const h = new Harness();
beforeAll(async () => {
  binary = await buildEngine();
  await buildBundle();
}, 15 * 60_000);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Ended, and only its number is left. */
const isDead = (pid: number) => {
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() === "" || stdout.trim().startsWith("Z");
};
const until = async (is: () => boolean, ms: number) => {
  const from = Date.now();
  while (!is() && Date.now() - from < ms) await new Promise((resolve) => setTimeout(resolve, 20));
  return is();
};

describe("one page doesn't end a search", () => {
  afterEach(() => h.stop());

  test("a page of 64 MB, and one of zeros, are named as not read; the rest is found", async () => {
    await h.start(binary, { "Welcome.md": "Hi needle\n" });
    for (const [name, size] of [["Dump.md", 60], ["Clipped.md", 64]] as const) {
      const file = await fs.open(h.file(name), "w");
      await file.truncate(size * 1024 * 1024);
      await file.close();
    }
    const from = Date.now();
    const said = await h.ok("find", { words: "needle" });
    expect(Date.now() - from).toBeLessThan(20_000);
    expect(said).toMatchObject({ found: 1, notRead: { pages: 2, first: ["Clipped.md", "Dump.md"] } });
    expect(await h.refused("read_page", { path: "Dump.md" })).toContain("60 MB long, more than can be read here (8 MB)");
    expect(await h.ok("links_to", { path: "Welcome.md" })).toMatchObject({ count: 0, notRead: { pages: 2 } });
  });

  test("a page made to hold the Markdown reader up is named as not read by links_to, and by nothing waited for", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n", "Home.md": "[Welcome](./Welcome.md)\n", "Brackets.md": "[a]".repeat(70_000), "Links.md": "- [x](./y.md)\n".repeat(160_000) });
    const from = Date.now();
    expect(await h.ok("links_to", { path: "Welcome.md" })).toMatchObject({ count: 1, notRead: { pages: 2, first: ["Brackets.md", "Links.md"] } });
    expect(await h.refused("propose_page", { name: "Mine", parent: "", text: "[a]".repeat(70_000), why: "Notes." })).toContain("line 1 of the text is 210000 characters long");
    expect(await h.refused("propose_page", { name: "Mine", parent: "", text: Array.from({ length: 1200 }, () => "[a](b".repeat(9)).join("\n"), why: "Notes." })).toContain("very long stretches of brackets");
    expect(Date.now() - from).toBeLessThan(8000);
  });

  test("a page of a megabyte rewritten line by line: the agent hears that it is too much, in plain words", async () => {
    await h.start(binary, { "Long.md": "x\n".repeat(500_000) });
    const { version } = await h.read("Long.md").catch(async () => ({ version: sha256(await h.bytes("Long.md")) }));
    const text = Array.from({ length: 500_000 }, (_, i) => (i % 2 === 0 ? "x" : "y")).join("\n");
    expect(await h.refused("propose_change", { path: "Long.md", version, text, why: "Every other line." })).toMatch(/^Nothing was proposed: it changes \d+ lines, and a person can look through 5000 at most/);
    // (Four seconds on a quiet Mac.)
  }, 30_000);

  test("a search that takes too long answers with what it has, and says so", async () => {
    await h.start(binary, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${String(i).padStart(2, "0")}.md`, "needle ".repeat(20_000)])));
    const said = await find(h.store, { words: "needle" }, 1);
    expect(said).toMatchObject({ stopped: expect.stringMatching(/^This took too long: \d+ of 60 pages weren't looked at/) });
    const links = await linksTo(h.store, { path: "Page 00.md" }, 1);
    // (Most of them: it did stop there.)
    expect(Number(/^This took too long: (\d+) of 60 pages weren't looked at/.exec(String(links.stopped))?.[1])).toBeGreaterThan(30);
  });

  test("more words than a few are refused, and nothing is looked for", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n" });
    expect(await h.refused("find", { words: Array.from({ length: 13 }, (_, i) => `w${i}`).join(" ") })).toContain("13 words; find takes 12 at most");
    expect(await h.refused("find", { words: "lorem ".repeat(200_000) })).toContain("200 is the most");
  });
});

/** mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("a page looked through piece by piece gives what it gives as a whole", () => {
  const next = random(20261222);
  const bits = ["needle", "Need", "le", " ", "  ", "\n", "caf\u00e9", "cafe\u0301", "a", "aa", "\ud83d\udc08", "stra\u00dfe", "\u03c2", "needle needle", "x"];
  let found = 0;
  for (let i = 0; i < 3000; i++) {
    const text = Array.from({ length: Math.floor(next() * 60) }, () => bits[Math.floor(next() * bits.length)]).join("");
    const query = ["needle", "needle needle", "aa", "cafe", "le need", "strasse x", "a a"][Math.floor(next() * 7)];
    const said = matchPage("T", "T", text, query, 80, Infinity);
    expect(matchPage("T", "T", text, query, 80, 7 + Math.floor(next() * 40)), JSON.stringify([text, query])).toEqual(said);
    if (said !== null) found++;
  }
  expect(found).toBeGreaterThan(1000);
});

test("letters fold alike with and without their places, whatever they are", () => {
  const next = random(20261223);
  const bits = ["a", " ", "\n", "\r\n", "\t", "\u00a0", "\u00a8", "\u00b4", "\ufeff", "\u00ad", "\u0301", "\u00b2", "\ufb01", "\u1e9e", "\u03a3", "\u0404", "\u0491", "\u2019", "\u0149", "\u0130", "\ud55c", "\ud83d\udc08"];
  for (let i = 0; i < 5000; i++) {
    const text = Array.from({ length: Math.floor(next() * 12) }, () => bits[Math.floor(next() * bits.length)]).join("");
    const { text: folded, from } = fold(text);
    expect(folded, JSON.stringify(text)).toBe(foldAll(text));
    expect(from).toHaveLength(folded.length + 1);
    expect(foldAll(folded), JSON.stringify(text)).toBe(folded);
  }
});

// An agent is asked for "the page about …" by somebody who finds it with \u2318K.
test("what \u2318K finds for some words, an agent finds too", () => {
  const { lines } = JSON.parse(readFileSync(new URL("../contract/search-text.json", import.meta.url), "utf8")) as { lines: { query: string; file: string; line: number | null }[] };
  const found = lines.filter(({ line }) => line !== null);
  expect(found.length).toBeGreaterThan(20);
  for (const { query, file } of found) expect(matchPage("Page", "Page", searchableText("Page", file).text, query)?.all, JSON.stringify([query, file])).toBe(true);
});

/** The real server, as a client starts it. */
class Client {
  child: ChildProcessWithoutNullStreams;
  out = "";
  err = "";
  code: number | null | undefined;
  constructor(engine = binary) {
    this.child = spawn(process.execPath, [path.join(REPO, "mcp", "server.mjs"), "--workspace", h.box.workspace, "--app-data", h.box.appData, "--engine", engine], { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (chunk) => (this.out += chunk));
    this.child.stderr.on("data", (chunk) => (this.err += chunk));
    this.child.stdin.on("error", () => undefined);
    this.child.on("close", (code) => (this.code = code));
  }
  say = (message: unknown) => this.child.stdin.write(`${JSON.stringify(message)}\n`);
  call = (id: number, name: string, args: unknown = {}) => this.say({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  answers = (): any[] => this.out.split("\n").slice(0, -1).map((line) => JSON.parse(line));
  async answer(id: number, ms = 20_000): Promise<any> {
    await until(() => this.answers().some((a) => a.id === id), ms);
    return this.answers().find((a) => a.id === id);
  }
}

/** The engine, which writes its process number down, and with `hangs` never answers. */
async function told(hangs: boolean): Promise<{ engine: string; pids(): Promise<number[]> }> {
  const [engine, list] = [path.join(h.box.dir, "engine"), path.join(h.box.dir, "pids")];
  await fs.writeFile(engine, `#!/bin/sh\n# --mcp-engine\necho $$ >> ${JSON.stringify(list)}\nexec ${hangs ? "sleep 600" : `${JSON.stringify(binary)} "$@"`}\n`);
  await fs.chmod(engine, 0o755);
  return { engine, pids: async () => (await fs.readFile(list, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number) };
}

describe("work ends with whoever asked for it", () => {
  afterEach(() => h.stop());
  const pages = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`Page ${i}.md`, "lorem ipsum dolor ".repeat(600)]));

  test("a batch of sixty thousand is refused at once, and the server ends with its client", async () => {
    await h.start(binary, pages);
    const client = new Client();
    client.say(Array.from({ length: 60_000 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "find", arguments: { words: "lorem" } } })));
    expect(await until(() => client.answers().length > 0, 10_000)).toBe(true);
    expect(client.answers()).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32600, message: `A batch may hold ${MOST_IN_BATCH} messages at most; nothing of this one was done.` } }]);
    client.child.stdin.end();
    expect(await until(() => client.code !== undefined, 5000)).toBe(true);
    expect(client.code).toBe(0);
  }, 30_000);

  test("a flood of calls: some wait, the rest are told to; the app leaves, and in a moment nothing works on", async () => {
    await h.start(binary, pages);
    const { engine, pids } = await told(false);
    const client = new Client(engine);
    for (let i = 0; i < 500; i++) client.call(i, "find", { words: "lorem ipsum" });
    expect(await until(() => client.answers().some((a) => a.result && !a.result.isError), 20_000)).toBe(true);
    const refused = client.answers().filter((a) => a.result.isError);
    expect(refused.length).toBeGreaterThan(400);
    expect(refused[0].result.content[0].text).toBe(`Nothing was done: ${MOST_CALLS} calls wait already. Wait for their answers, then ask again.`);
    client.child.stdin.end();
    client.child.stdout.destroy();
    expect(await until(() => client.code !== undefined, 5000)).toBe(true);
    for (const pid of await pids()) expect(await until(() => !isAlive(pid), 2000)).toBe(true);
  }, 60_000);

  test("its engine hangs and the app leaves: both are gone, without waiting for an answer", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n" });
    const { engine, pids } = await told(true);
    const client = new Client(engine);
    client.call(1, "overview");
    await until(() => client.err.includes("serving"), 5000);
    let running: number[] = [];
    while ((running = await pids()).length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    client.child.stdin.end();
    client.child.stdout.destroy();
    client.child.kill("SIGCONT");
    expect(await until(() => client.code !== undefined, 15_000)).toBe(true);
    for (const pid of running) expect(await until(() => !isAlive(pid), 2000)).toBe(true);
  }, 40_000);

  test("what was asked before the input ended is still answered", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n" });
    const client = new Client();
    for (let i = 1; i <= 5; i++) client.call(i, "read_page", { path: "Welcome.md" });
    client.child.stdin.end();
    expect(await until(() => client.code !== undefined, 15_000)).toBe(true);
    expect(client.answers().map((a) => [a.id, a.result.isError ?? false])).toEqual([1, 2, 3, 4, 5].map((id) => [id, false]));
  }, 30_000);

  test("a call taken back is ended, and the next one is done", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n" });
    const { engine, pids } = await told(true);
    const client = new Client(engine);
    client.call(1, "overview");
    let running: number[] = [];
    while ((running = await pids()).length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    await fs.writeFile(engine, `#!/bin/sh\n# --mcp-engine\nexec ${JSON.stringify(binary)} "$@"\n`);
    client.say({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
    client.call(2, "read_page", { path: "Welcome.md" });
    expect((await client.answer(2)).result.isError).toBeUndefined();
    expect(await until(() => !isAlive(running[0]), 2000)).toBe(true);
    client.child.stdin.end();
    await until(() => client.code !== undefined, 10_000);
  }, 40_000);
});

describe("the tools' own thread", () => {
  let runner: Runner | null = null;
  afterEach(async () => {
    await runner?.stop();
    await h.stop();
  });
  const start = (engine: string, limits: RunnerLimits) =>
    (runner = new Runner(new URL(pathToFileURL(path.join(REPO, BUNDLE)).href), { relievo: "tools", engine: { binary: engine, workspace: h.box.workspace, appData: h.box.appData, client: "c" }, notebook: "Notes" }, limits));
  const say = (result: ToolResult) => result.content[0].text;
  const never = new AbortController().signal;

  test("a call past its time is ended, engine and all, and the next one is done", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n" });
    const { engine, pids } = await told(true);
    const tools = start(engine, { callMs: 2000, memoryMb: 1536 });
    const from = Date.now();
    const said = await tools.call("overview", {}, "a", never);
    expect(Date.now() - from).toBeLessThan(5000);
    expect([said.isError, say(said)]).toEqual([true, expect.stringContaining("That took longer than 2 s and was stopped. Ask for less")]);
    for (const pid of await pids()) expect(await until(() => !isAlive(pid), 2000)).toBe(true);
    await fs.writeFile(engine, `#!/bin/sh\n# --mcp-engine\nexec ${JSON.stringify(binary)} "$@"\n`);
    expect((await tools.call("read_page", { path: "Welcome.md" }, "a", never)).isError).toBeUndefined();
  }, 40_000);

  /** A thread that says `said`, then works on and never hears. */
  async function deaf(said: string): Promise<Runner> {
    const file = path.join(h.box.dir, "deaf.mjs");
    await fs.writeFile(file, `import { parentPort } from "node:worker_threads";\nimport { spawn } from "node:child_process";\nparentPort.on("message", () => {\n  ${said}\n  const from = Date.now(); while (Date.now() - from < 20_000);\n});\n`);
    return (runner = new Runner(pathToFileURL(file), { relievo: "tools", engine: { binary, workspace: "", appData: "", client: "c" }, notebook: "" }, { callMs: 700, memoryMb: 200 }));
  }
  /** Another program, that lives until it is stopped. */
  const another = () => {
    const child = spawn("/bin/sleep", ["600"]);
    return { pid: child.pid!, stop: () => child.kill("SIGKILL") };
  };

  test("a thread too busy to hear is ended all the same, and an engine that doesn't leave by itself", async () => {
    await h.start(binary, {});
    const engine = another();
    const tools = await deaf(`parentPort.postMessage({ engine: ${engine.pid} });`);
    const from = Date.now();
    expect(say(await tools.call("overview", {}, "a", never))).toContain("was stopped");
    await tools.stopped;
    expect(Date.now() - from).toBeLessThan(5000);
    expect(await until(() => isDead(engine.pid), 2000)).toBe(true);
  }, 30_000);

  test("an engine that has ended isn't stopped again: its number may be another program's", async () => {
    await h.start(binary, {});
    const other = another();
    const tools = await deaf(`parentPort.postMessage({ engine: ${other.pid} }); parentPort.postMessage({ ended: ${other.pid} });`);
    await tools.call("overview", {}, "a", never);
    await tools.stopped;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(isDead(other.pid)).toBe(false);
    other.stop();
  }, 30_000);

  test("one that needs more memory than there is for it is ended, not the server, and the next one is done", async () => {
    await h.start(binary, { "Welcome.md": "Hi\n", ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`Long ${i}.md`, "\u0438 word\n".repeat(270_000)])) });
    const tools = start(binary, { callMs: 40_000, memoryMb: 64 });
    const { version } = await h.read("Welcome.md");
    const said = await tools.call("propose_change", { path: "Welcome.md", version, new_name: "Hello", why: "Test." }, "a", never);
    expect([said.isError, say(said)]).toEqual([true, expect.stringContaining("more memory than there is for it")]);
    expect((await tools.call("read_page", { path: "Welcome.md" }, "a", never)).isError).toBeUndefined();
  }, 60_000);
});

test("an app that doesn't read its answers is not read from either, until it does", async () => {
  const big: Tool = { name: "big", description: "", inputSchema: { type: "object" }, call: async () => ({ content: [{ type: "text", text: "x".repeat(4 * 1024 * 1024) }] }) };
  const [input, output] = [new PassThrough(), new PassThrough({ highWaterMark: 1024 })];
  const served = serveStdio(new McpServer({ name: "t", version: "1" }, [big]), input, output);
  for (let id = 0; id < 20; id++) input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "big" } })}\n`);
  await until(() => input.isPaused(), 5000);
  expect(input.isPaused()).toBe(true);
  let read = "";
  output.on("data", (chunk) => (read += String(chunk).includes("\n") ? "." : ""));
  expect(await until(() => read.length >= 20, 20_000)).toBe(true);
  expect(input.isPaused()).toBe(false);
  input.end();
  await served;
}, 40_000);
