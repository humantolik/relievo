// The connector's two pipes under what can go wrong on them: characters that
// some programs take for a line's end, messages that are broken or huge, an
// engine that ends, hangs or answers nonsense in the middle of a call.

import { promises as fs } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { LineSplitter, oneLine, TOO_LONG } from "../../mcp/src/lines.ts";
import { LONGEST_MESSAGE, McpServer, serveStdio, type Tool } from "../../mcp/src/protocol.ts";
import { Harness } from "./harness.ts";
import { buildEngine } from "./setup.ts";

// Not written as escapes in text: see .claude/rules/process.md.
const [NEL, LS, PS, BOM] = [0x85, 0x2028, 0x2029, 0xfeff].map((c) => String.fromCharCode(c));

describe("lines", () => {
  const split = (chunks: Buffer[], longest = 100) => {
    const lines: (string | typeof TOO_LONG)[] = [];
    const splitter = new LineSplitter(longest, (line) => lines.push(line));
    for (const chunk of chunks) splitter.push(chunk);
    splitter.end();
    return lines;
  };

  test("a line ends at a line feed only, however the bytes come in", () => {
    const text = `a${LS}b${PS}c${NEL}d\u000b\u000c\r\nкотик 🐈\n\nlast`;
    const bytes = Buffer.from(text);
    const expected = [`a${LS}b${PS}c${NEL}d\u000b\u000c\r`, "котик 🐈", "", "last"];
    expect(split([bytes])).toEqual(expected);
    expect(split([...bytes].map((byte) => Buffer.from([byte])))).toEqual(expected);
  });

  test("a line that is too long is told, and the next one is whole", () => {
    expect(split([Buffer.from("x".repeat(60)), Buffer.from(`${"x".repeat(60)}\nnext\n`)])).toEqual([TOO_LONG, "next"]);
    expect(split([Buffer.from("x".repeat(100)), Buffer.from("\n")])).toEqual(["x".repeat(100)]);
  });

  test("what is sent has none of the characters some reader breaks a line at, and reads back the same", () => {
    const value = { text: `a${NEL}${LS}${PS}${BOM}\nb"\\u2028` };
    const line = oneLine(value);
    expect([...line].filter((c) => [NEL, LS, PS, BOM, "\n", "\r"].includes(c))).toEqual([]);
    expect(JSON.parse(line)).toEqual(value);
  });
});

describe("what an agent's app sends", () => {
  const echo: Tool = {
    name: "echo",
    description: "Says it back.",
    inputSchema: { type: "object" },
    call: async (args) => ({ content: [{ type: "text", text: String(args.say) }] }),
  };
  /** The answers to raw bytes on the server's input. */
  async function answers(...chunks: (string | Buffer)[]): Promise<any[]> {
    const [input, output] = [new PassThrough(), new PassThrough()];
    let out = "";
    output.on("data", (chunk) => (out += chunk));
    const served = serveStdio(new McpServer({ name: "t", version: "1" }, [echo]), input, output);
    for (const chunk of chunks) input.write(chunk);
    input.end();
    await served;
    return out.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
  }
  const ping = '{"jsonrpc":"2.0","id":9,"method":"ping"}\n';
  const pong = { jsonrpc: "2.0", id: 9, result: {} };

  test("a message holding U+2028, U+2029 or U+0085 is one message", async () => {
    const say = `one${LS}two${PS}three${NEL}four`;
    expect(await answers(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "echo", arguments: { say } } })}\n`)).toEqual([
      { jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: say }] } },
    ]);
  });

  test("broken messages are each answered or left, and the one after is answered", async () => {
    for (const bad of ["not json", "{", "null", "[]", "[null, 1]", '"ping"', "1e999", "{}", '{"jsonrpc":"2.0","id":{"a":1},"method":"ping"}', '{"jsonrpc":"2.0","id":1,"method":5}', '{"jsonrpc":"2.0","id":1,"method":"tools/call"}', '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":7}', '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"__proto__"}}', '{"jsonrpc":"2.0","id":1,"method":"initialize","params":null}', "\u0000"]) {
      const got = await answers(`${bad}\n`, ping);
      expect(got.at(-1), bad).toEqual(pong);
      expect(got.length, bad).toBeLessThanOrEqual(2);
    }
    const bytes = await answers(Buffer.from([0xff, 0xfe, 0x0a]), ping);
    expect(bytes).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, pong]);
  });

  test("a huge message is refused without being kept, and the next one is answered", async () => {
    const piece = Buffer.alloc(1024 * 1024, "x");
    const got = await answers('{"jsonrpc":"2.0","id":1,"method":"', ...Array.from({ length: LONGEST_MESSAGE / piece.length + 1 }, () => piece), '"}\n', ping);
    expect(got).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32600, message: expect.stringContaining("at most 8 MB") } }, pong]);
  });

  test("a deeply nested message doesn't end the server", async () => {
    const depth = 200_000;
    const got = await answers(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"say":${"[".repeat(depth)}${"]".repeat(depth)}}}}\n`, ping);
    expect(got.some((message) => message.id === 9)).toBe(true);
  });
});

describe("the engine in the middle of a call", () => {
  let binary = "";
  const h = new Harness();
  beforeAll(async () => {
    binary = await buildEngine();
  }, 15 * 60_000);
  beforeEach(() => h.start(binary));
  afterEach(() => h.stop());

  /** The real engine, with `javascript` run on each request (`request`, and
   * `n`, how many came since this script was first started) before it is
   * passed on; it may `pass()`, `say(text)` or `end()`. */
  async function misbehaving(javascript: string): Promise<string> {
    const script = path.join(h.box.dir, `engine-${Math.random().toString(36).slice(2)}.mjs`);
    await fs.writeFile(
      script,
      `#!${process.execPath}
// --mcp-engine
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const child = spawn(${JSON.stringify(binary)}, process.argv.slice(2), { stdio: ["pipe", "pipe", "inherit"] });
child.stdout.on("data", (chunk) => process.stdout.write(chunk));
child.on("close", () => process.exit(0));
let rest = "";
process.stdin.on("data", (chunk) => {
  rest += chunk;
  for (let at = rest.indexOf("\\n"); at !== -1; at = rest.indexOf("\\n")) {
    const line = rest.slice(0, at);
    rest = rest.slice(at + 1);
    const request = JSON.parse(line);
    appendFileSync(${JSON.stringify(`${script}.count`)}, ".");
    const n = readFileSync(${JSON.stringify(`${script}.count`)}, "utf8").length;
    const pass = () => child.stdin.write(line + "\\n");
    const say = (text) => process.stdout.write(text + "\\n");
    const end = () => process.kill(process.pid, "SIGKILL");
    ${javascript}
  }
});
process.stdin.on("end", () => child.stdin.end());
`,
    );
    await fs.chmod(script, 0o755);
    return script;
  }
  const use = async (javascript: string, timeoutMs?: number) => {
    await h.engine.close();
    h.useEngine(await misbehaving(javascript), timeoutMs);
  };

  test("one that ends is started again, and the call is answered all the same", async () => {
    await use("n === 1 ? end() : pass();");
    expect((await h.store.readPage("Welcome.md")).text).toBe(await h.bytes("Welcome.md"));
  });

  test("one that ends every time: the call is refused, and a later one works", async () => {
    await use("n <= 2 ? end() : pass();");
    await expect(h.store.readPage("Welcome.md")).rejects.toMatchObject({ kind: "engineStopped" });
    expect((await h.store.readPage("Welcome.md")).text).toBe(await h.bytes("Welcome.md"));
  });

  test("one that hangs is stopped after the time allowed, not asked again, and the next call works", async () => {
    await use("if (n > 1) pass();", 2000);
    const from = Date.now();
    await expect(h.store.readPage("Welcome.md")).rejects.toMatchObject({ kind: "engineStopped", message: expect.stringContaining("didn't answer") });
    expect(Date.now() - from).toBeLessThan(10_000);
    expect((await h.store.readPage("Welcome.md")).text).toBe(await h.bytes("Welcome.md"));
  });

  test("one that says something that is no answer is stopped; the next call gets its own answer", async () => {
    for (const nonsense of ["null", "7", "not json", '{"id":999,"ok":{"text":"another page"}}', "{}"]) {
      await use(`n === 1 ? (say(${JSON.stringify(nonsense)}), pass()) : pass();`);
      await expect(h.store.readPage("Welcome.md"), nonsense).rejects.toMatchObject({ kind: "engineStopped" });
      expect((await h.store.readPage("Welcome.md")).text, nonsense).toBe(await h.bytes("Welcome.md"));
    }
  });

  test("calls waiting on one that ends don't take the ones after it down", async () => {
    await use("n <= 3 ? (n === 3 && end()) : pass();");
    const [a, b, c] = await Promise.all(["Welcome.md", "Projects.md", "Welcome.md"].map((page) => h.store.readPage(page)));
    expect([a.text, b.text, c.text]).toEqual([await h.bytes("Welcome.md"), await h.bytes("Projects.md"), await h.bytes("Welcome.md")]);
  });

  test("a page holding those characters, and a `null` between two of them, is read like any other", async () => {
    const text = `clipped${LS}null${LS}text${PS}${NEL}end\n`;
    await fs.writeFile(h.file("Clip.md"), text);
    expect((await h.store.readPage("Clip.md")).text).toBe(text);
    expect((await h.store.readPage("Welcome.md")).text).toBe(await h.bytes("Welcome.md"));
  });

  test("a binary without the engine is never started: an older app would open its window", async () => {
    const old = path.join(h.box.dir, "old-app");
    await fs.writeFile(old, `#!/bin/sh\ntouch ${JSON.stringify(path.join(h.box.dir, "started"))}\n`);
    await fs.chmod(old, 0o755);
    await h.engine.close();
    h.useEngine(old);
    await expect(h.store.listTree()).rejects.toMatchObject({ kind: "engineStopped", message: "it isn't built" });
    await expect(fs.stat(path.join(h.box.dir, "started"))).rejects.toThrow();
  });
});
