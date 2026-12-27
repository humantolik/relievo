// The headless app (test/headless) stands in for the Rust side. Its own check
// takes minutes and is run by hand, so what makes a tester's app go blank or
// wrong at once is asked here: a command or a menu item of lib.rs it doesn't
// know, and a picture it shows though the app wouldn't.

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tauriProposalStore } from "../src/lib/api.ts";
import { acceptProposal, listProposals, rejectProposal, showProposal } from "../src/lib/proposals.ts";
import { sha256, writeTree } from "./workspaceTree.ts";

interface BridgeModule {
  createBridge(options: { appData: string; host: object }): {
    commands: string[];
    openFolder(root: string): Promise<void>;
    invoke(cmd: string, args: object): Promise<{ ok: boolean; value?: unknown; error?: unknown }>;
  };
  workspaceFile(root: string, uriPath: string): Promise<{ body: Buffer; contentType: string }>;
}
const { createBridge, workspaceFile } = (await import(new URL("./headless/bridge.mjs", import.meta.url).href)) as BridgeModule;
const read = (file: string) => fs.readFile(new URL(file, import.meta.url), "utf8");

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relievo-headless-test-"));
});
afterEach(() => (vi.unstubAllGlobals(), fs.rm(root, { recursive: true, force: true })));

test("it answers every command lib.rs offers, and no others", async () => {
  const listed = /generate_handler!\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]\)/.exec(await read("../src-tauri/src/lib.rs"))![1];
  const offered = listed
    .replace(/#\[[^\]]*\]/g, "")
    .split(",")
    .map((command) => command.trim())
    .filter((command) => command && !command.startsWith("e2e::"));
  expect(offered.length).toBeGreaterThan(30);
  const answered = createBridge({ appData: "", host: {} }).commands.filter((command) => !command.startsWith("plugin:"));
  expect(answered.sort()).toEqual(offered.sort());
});

test("it loads in Node by itself, as the headless app starts it", async () => {
  // (Here Vite takes what Node doesn't: imports without `.ts`, and more of TypeScript than types.)
  const bridge = new URL("./headless/bridge.mjs", import.meta.url).href;
  const said = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `import { createBridge } from ${JSON.stringify(bridge)}; console.log(typeof createBridge);`]);
  expect(said.stdout.trim()).toBe("function");
});

test("`menu` has every item of the menus the page is told of", async () => {
  const ids = [...(await read("../src-tauri/src/lib.rs")).matchAll(/^const \w+_MENU_ID: &str = "([^"]+)"/gm)].map((m) => m[1]).filter((id) => id !== "relievo-quit");
  expect(ids).toContain("search");
  const known = /const item = \{([^}]*)\}\[choice\]/.exec(await read("./headless/commands.mjs"))![1];
  expect([...known.matchAll(/: "([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(ids.sort());
});

test("edits that can't be saved are kept, offered and put back", async () => {
  await writeTree(root, { "ws/Page.md": "old\n" });
  const bridge = createBridge({ appData: path.join(root, "app-data"), host: {} });
  await bridge.openFolder(path.join(root, "ws"));
  expect(await bridge.invoke("write_recovery", { id: "s1", path: "Page.md", text: "typed\n", baseHash: "x" })).toEqual({ ok: true, value: null });
  expect(await bridge.invoke("list_recoveries", {})).toMatchObject({ ok: true, value: [{ id: "s1", path: "Page.md" }] });
  expect(await bridge.invoke("restore_recovery", { id: "s1" })).toMatchObject({ ok: true });
  expect(await fs.readFile(path.join(root, "ws/Page.md"), "utf8")).toBe("typed\n");
});

test("a picture shows as in the app: none hidden, outside, or that the app stays out of", async () => {
  await writeTree(root, {
    ws: { dir: true },
    "ws/.notebookignore": "Code/\nSecret.png\n",
    "ws/Work/_assets/a b.png": "a",
    "ws/Code/app/b.png": "b",
    "ws/Secret.png": "s",
    "ws/.hidden/c.png": "c",
    "ws/To code.png": { symlink: "Code/app/b.png" },
    "ws/Out.png": { symlink: "../out.png" },
    "out.png": "o",
  });
  const shown = (file: string) => workspaceFile(path.join(root, "ws"), `/${encodeURIComponent(file)}`).then(({ body, contentType }) => `${body.toString()} ${contentType}`);
  expect(await shown("Work/_assets/a b.png")).toBe("a image/png");
  for (const file of ["Code/app/b.png", "Secret.png", ".hidden/c.png", "To code.png", "Out.png", "Work/_assets"]) {
    await expect(shown(file), file).rejects.toMatchObject({ kind: expect.any(String) as string });
  }
});

test("what an agent proposed is listed, shown, taken in part and turned down, by the calls the window has for it", async () => {
  const [before, text] = ["one\n\ntwo\n\nthree\n", "ONE\n\ntwo\n\nTHREE\n"];
  await writeTree(root, { "ws/Page.md": before });
  const ws = await fs.realpath(path.join(root, "ws"));
  const facts = (id: string, rest: object) => JSON.stringify({ format: 2, id, made: new Date().toISOString(), by: "agent", client: "agent", why: "Louder.", ...rest });
  await writeTree(path.join(root, `app-data/proposals/${sha256(ws).slice(0, 32)}`), {
    "a-1.json": facts("a-1", { kind: "page", page: "Page.md", version: sha256(before), text: sha256(text) }),
    "a-1.before.md": before,
    "a-1.text.md": text,
    "a-2.json": facts("a-2", { kind: "new", page: "New.md", text: sha256("n\n") }),
    "a-2.text.md": "n\n",
  });
  const bridge = createBridge({ appData: path.join(root, "app-data"), host: {} });
  await bridge.openFolder(ws);
  const invoke = async (cmd: string, args: object) => {
    // (As Tauri sends them: a part left out isn't there.)
    const answer = await bridge.invoke(cmd, JSON.parse(JSON.stringify(args)) as object);
    if (!answer.ok) throw answer.error;
    return answer.value;
  };
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  const store = tauriProposalStore(ws);
  const states = async () => (await listProposals(store)).proposals.map(({ id, state }) => `${id} ${state}`);
  expect(await states()).toEqual(["a-1 waiting", "a-2 waiting"]);
  const whole = await showProposal(store, "a-1");
  expect(whole.pieces).toHaveLength(2);
  await acceptProposal(store, await showProposal(store, "a-1", {}, { taken: [1], place: true }));
  expect(await fs.readFile(path.join(ws, "Page.md"), "utf8")).toBe("one\n\ntwo\n\nTHREE\n");
  // Shown before that accept: it isn't what is there now.
  await expect(acceptProposal(store, whole)).rejects.toMatchObject({ kind: "proposal", why: "decided" });
  await rejectProposal(store, "a-2");
  expect(await states()).toEqual(["a-1 accepted", "a-2 rejected"]);
  expect((await fs.readdir(ws)).sort()).toEqual([".notebook-app", "Page.md"]);
  // The page as it was before the one that was taken in.
  expect(await fs.readdir(path.join(ws, ".notebook-app/history/Page.md"))).toEqual([expect.stringMatching(/ before .+ changed it\.md$/)]);
});
