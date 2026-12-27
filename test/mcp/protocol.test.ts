// The MCP protocol: the hand-written JSON-RPC handling (mcp/src/protocol.ts)
// in the process, then the real server over stdio as Claude starts it
// (`node mcp/server.mjs --workspace …`, a child process), and the launcher's
// checks that what it runs is built from the code as it is.

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { bundleProblem, engineInputs, engineProblem } from "../../mcp/freshness.mjs";
import { defaultAppData, parseArgs } from "../../mcp/src/main.ts";
import { McpServer, PROTOCOL_VERSIONS, type Tool } from "../../mcp/src/protocol.ts";
import { buildBundle, buildEngine, REPO, sandbox, type Sandbox } from "./setup.ts";

const echo: Tool = {
  name: "echo",
  description: "Says it back.",
  inputSchema: { type: "object", properties: { say: { type: "string" } } },
  call: async (args) => (args.say === "no" ? { content: [{ type: "text", text: "refused" }], isError: true } : { content: [{ type: "text", text: String(args.say) }] }),
};
const server = () => new McpServer({ name: "test", version: "1", instructions: "Be kind." }, [echo]);
const rpc = (id: number | string, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });

describe("JSON-RPC handling", () => {
  test("initialize answers the version asked for when it knows it, else its newest", async () => {
    for (const version of PROTOCOL_VERSIONS) {
      const answer = await server().handle(rpc(1, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "c", version: "1" } }));
      expect(answer).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "test", version: "1" }, instructions: "Be kind." },
      });
    }
    const newer = await server().handle(rpc(2, "initialize", { protocolVersion: "2099-01-01" }));
    expect(newer).toMatchObject({ result: { protocolVersion: PROTOCOL_VERSIONS[0] } });
  });

  test("tools/list and tools/call; a refusal is a result with isError", async () => {
    const s = server();
    expect(await s.handle(rpc(1, "tools/list"))).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "echo", description: "Says it back.", inputSchema: echo.inputSchema }] } });
    expect(await s.handle(rpc(2, "tools/call", { name: "echo", arguments: { say: "hi" } }))).toEqual({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "hi" }] } });
    expect(await s.handle(rpc(3, "tools/call", { name: "echo", arguments: { say: "no" } }))).toMatchObject({ result: { isError: true } });
    expect(await s.handle(rpc(4, "tools/call", { name: "delete_page", arguments: {} }))).toMatchObject({ id: 4, error: { code: -32602 } });
    expect(await s.handle(rpc(5, "tools/call", { name: "echo", arguments: [1] }))).toMatchObject({ id: 5, error: { code: -32602 } });
  });

  test("tool calls run one at a time, in the order they came, while a ping is answered at once", async () => {
    const log: string[] = [];
    const tool = (name: string, ms: number): Tool => ({
      name,
      description: name,
      inputSchema: { type: "object" },
      call: async () => {
        log.push(`${name} start`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${name} end`);
        return { content: [{ type: "text", text: name }] };
      },
    });
    const s = new McpServer({ name: "t", version: "1" }, [tool("slow", 50), tool("fast", 0)]);
    const slow = s.handle(rpc(1, "tools/call", { name: "slow" }));
    const fast = s.handle(rpc(2, "tools/call", { name: "fast" }));
    expect(await s.handle(rpc(3, "ping"))).toMatchObject({ result: {} });
    expect(log).toEqual(["slow start"]);
    await Promise.all([slow, fast]);
    expect(log).toEqual(["slow start", "slow end", "fast start", "fast end"]);
  });

  test("ping, unknown methods, notifications, responses, bad messages and batches", async () => {
    const s = server();
    expect(await s.handle(rpc("p", "ping"))).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
    expect(await s.handle(rpc(1, "resources/list"))).toMatchObject({ id: 1, error: { code: -32601 } });
    expect(await s.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(await s.handle({ jsonrpc: "2.0", method: "tools/call", params: { name: "echo" } })).toBeNull();
    expect(await s.handle({ jsonrpc: "2.0", id: 9, result: {} })).toBeNull();
    expect(await s.handle({ id: 1, method: "ping" })).toMatchObject({ id: 1, error: { code: -32600 } });
    expect(await s.handle("ping")).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await s.handle([rpc(1, "ping"), { jsonrpc: "2.0", method: "notifications/x" }, rpc(2, "nope")])).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "Method not found: nope" } },
    ]);
  });
});

describe("the server over stdio, as Claude starts it", () => {
  let box: Sandbox | undefined;
  let binary = "";
  beforeAll(async () => {
    await buildBundle();
    binary = await buildEngine();
  }, 15 * 60_000);

  test("the bundle holds the packages' production builds, even built from a test run (NODE_ENV=test)", async () => {
    const bundle = await fs.readFile(path.join(REPO, "mcp", "dist", "relievo-mcp.mjs"), "utf8");
    expect(bundle).toContain("node_modules/micromark/lib/");
    expect(bundle).not.toContain("node_modules/micromark/dev/");
  });
  afterEach(async () => {
    if (box) await fs.rm(box.dir, { recursive: true, force: true });
    box = undefined;
  });

  /** The server started as Claude starts it, on a fresh copy of the notebook. */
  async function start(extra: string[] = []) {
    box = await sandbox();
    const child = spawn(process.execPath, [path.join(REPO, "mcp", "server.mjs"), "--workspace", box.workspace, "--app-data", box.appData, "--engine", binary, ...extra], { stdio: ["pipe", "pipe", "pipe"] });
    const lines: string[] = [];
    const waiting = new Map<unknown, (m: any) => void>();
    createInterface({ input: child.stdout }).on("line", (line) => {
      lines.push(line);
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    });
    const stderr = { text: "" };
    child.stderr.on("data", (d) => (stderr.text += d));
    const ask = (id: number, method: string, params?: unknown) =>
      new Promise<any>((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify(rpc(id, method, params))}\n`);
      });
    const end = async () => {
      const exit = new Promise<number | null>((resolve) => child.on("close", resolve));
      child.stdin.end();
      return exit;
    };
    return { child, lines, ask, stderr, end, workspace: box.workspace };
  }

  test("what an agent gets at the start: eight tools, none that accepts, writes or deletes, and short instructions", async () => {
    const { ask, end, lines, child, workspace } = await start();
    const init = await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vitest", version: "1" } });
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "relievo" }, capabilities: { tools: {} } });
    // Some clients cut instructions and descriptions at 2,048 characters.
    expect(init.result.instructions.length).toBeLessThan(2048);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const { tools } = (await ask(2, "tools/list")).result;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(["overview", "find", "read_page", "links_to", "link_between", "propose_change", "propose_page", "my_proposals"]);
    expect(JSON.stringify(tools).length).toBeLessThan(9000);
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeLessThan(1000);
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: !tool.name.startsWith("propose"), destructiveHint: false, openWorldHint: false });
    }

    const read = await ask(3, "tools/call", { name: "read_page", arguments: { path: "Welcome.md" } });
    // What it is first, the page's own text last, as a part of its own.
    expect(read.result.content).toHaveLength(2);
    expect(read.result.content[1].text).toBe(await fs.readFile(path.join(workspace, "Welcome.md"), "utf8"));
    const made = await ask(4, "tools/call", { name: "propose_page", arguments: { name: "From an agent", parent: "", text: "Hello.\n", why: "Test." } });
    expect(JSON.parse(made.result.content[0].text)).toMatchObject({ state: "waiting" });
    await expect(fs.stat(path.join(workspace, "From an agent.md"))).rejects.toThrow();
    // By the name the client gave itself.
    const [key] = await fs.readdir(path.join(box!.appData, "proposals"));
    const [file] = await fs.readdir(path.join(box!.appData, "proposals", key));
    expect(JSON.parse(await fs.readFile(path.join(box!.appData, "proposals", key, file), "utf8"))).toMatchObject({ by: "vitest", page: "From an agent.md" });

    child.stdin.write("this is not json\n");
    expect((await ask(7, "ping")).result).toEqual({});
    expect(await end()).toBe(0);
    // stdout held only JSON-RPC messages: the answers, and the parse error.
    for (const line of lines) expect(JSON.parse(line).jsonrpc).toBe("2.0");
    expect(lines.map((l) => JSON.parse(l)).filter((m) => m.id === null)).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }]);
  });

  test("a notebook folder that isn't there: a message on stderr, nothing on stdout", async () => {
    box = await sandbox();
    const child = spawn(process.execPath, [path.join(REPO, "mcp", "server.mjs"), "--workspace", path.join(box.dir, "nowhere"), "--app-data", box.appData]);
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("isn't there");
  });
});

describe("the launcher runs only what is built from the code as it is", () => {
  let dir = "";
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const touch = async (file: string, seconds: number) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "x");
    const at = new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
    await fs.utimes(file, at, at);
  };

  test("the bundle: missing, older than an input, or fresh", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-fresh-"));
    expect(bundleProblem(dir)).toContain("isn't built");
    await touch(path.join(dir, "src/lib/a.ts"), 10);
    await touch(path.join(dir, "mcp/dist/relievo-mcp.mjs"), 20);
    await fs.writeFile(path.join(dir, "mcp/dist/inputs.json"), JSON.stringify({ files: ["src/lib/a.ts"] }));
    expect(bundleProblem(dir)).toBeNull();
    await touch(path.join(dir, "src/lib/a.ts"), 30);
    expect(bundleProblem(dir)).toContain("src/lib/a.ts");
    await fs.writeFile(path.join(dir, "mcp/dist/inputs.json"), JSON.stringify({ files: ["src/lib/gone.ts"] }));
    expect(bundleProblem(dir)).toContain("gone.ts");
  });

  test("the engine: missing, older than a Rust file, or fresh", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-fresh-"));
    const engine = path.join(dir, "src-tauri/target/debug/relievo");
    for (const f of ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/build.rs", "src-tauri/src/lib.rs", "src-tauri/src/deep/x.rs"]) await touch(path.join(dir, f), 10);
    expect(engineProblem(dir, engine)).toContain("isn't built");
    await touch(engine, 20);
    expect(engineProblem(dir, engine)).toBeNull();
    await touch(path.join(dir, "src-tauri/src/deep/x.rs"), 30);
    expect(engineProblem(dir, engine)).toContain("src-tauri/src/deep/x.rs");
  });

  test("the engine's inputs are cargo's own list when there is one: a test-only module doesn't count", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-fresh-"));
    const engine = path.join(dir, "src-tauri/target/debug/relievo");
    for (const f of ["src-tauri/src/lib.rs", "src-tauri/src/volume_tests.rs", "src-tauri/my dir/x.rs"]) await touch(path.join(dir, f), 10);
    await touch(engine, 20);
    await fs.writeFile(`${engine}.d`, `${engine}: ${path.join(dir, "src-tauri/src/lib.rs")} ${path.join(dir, "src-tauri/my\\ dir/x.rs")}\n`);
    expect(engineInputs(dir, engine)).toEqual(["src-tauri/src/lib.rs", "src-tauri/my dir/x.rs"]);
    // cargo build wouldn't touch the binary for this one: it must not make it stale.
    await touch(path.join(dir, "src-tauri/src/volume_tests.rs"), 30);
    expect(engineProblem(dir, engine)).toBeNull();
    await touch(path.join(dir, "src-tauri/my dir/x.rs"), 30);
    expect(engineProblem(dir, engine)).toContain("src-tauri/my dir/x.rs");
  });

  test("arguments and the app's data folder", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-args-"));
    expect(parseArgs(["--workspace", dir], "/repo")).toEqual({
      workspace: dir,
      appData: defaultAppData(),
      engine: "/repo/src-tauri/target/debug/relievo",
      client: expect.stringMatching(/^start:[0-9a-f-]{36}$/),
    });
    // Another start is another client, unless the person named it.
    expect(parseArgs(["--workspace", dir], "/repo").client).not.toBe(parseArgs(["--workspace", dir], "/repo").client);
    expect(parseArgs(["--workspace", dir, "--client", "Claude Code"], "/repo").client).toBe("Claude Code");
    for (const bad of ["start:0b9c", "a/b", " x", "x".repeat(65), "a\u202eb"]) expect(() => parseArgs(["--workspace", dir, "--client", bad], "/repo"), bad).toThrow("--client is a name");
    expect(parseArgs(["--workspace", dir, "--app-data", "/tmp/a", "--engine", "/bin/e"], "/repo")).toMatchObject({ appData: "/tmp/a", engine: "/bin/e" });
    expect(() => parseArgs(["--workspace", dir, "--allow-writes"], "/repo")).toThrow("unknown argument");
    expect(() => parseArgs([], "/repo")).toThrow("--workspace is required");
    expect(() => parseArgs(["--workspace"], "/repo")).toThrow("needs a value");
    expect(() => parseArgs(["--workspace", dir, "--delete"], "/repo")).toThrow("unknown argument");
    expect(() => parseArgs(["--workspace", path.join(dir, "nope")], "/repo")).toThrow("isn't there");
    expect(defaultAppData("darwin", {}, "/Users/me")).toBe("/Users/me/Library/Application Support/io.github.humantolik.relievo");
    expect(defaultAppData("linux", {}, "/home/me")).toBe("/home/me/.local/share/io.github.humantolik.relievo");
    expect(defaultAppData("linux", { XDG_DATA_HOME: "/data" }, "/home/me")).toBe("/data/io.github.humantolik.relievo");
  });
});
