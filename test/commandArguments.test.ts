// What the window asks of Rust (every `invoke`, most of them in lib/api.ts) against
// the commands themselves (lib.rs). Tauri drops an argument a command doesn't name without a word, and the
// window's tests run a TypeScript copy of the commands, so a new part of a search
// could be asked for, tested and never arrive in the app.

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The arguments each command of lib.rs names, as JavaScript gives them; what Tauri hands it itself is left out. */
function named(): Map<string, string[]> {
  const rust = readFileSync(file("../src-tauri/src/lib.rs"), "utf8");
  const commands = new Map<string, string[]>();
  for (const [, name, list] of rust.matchAll(/#\[tauri::command[^\]]*\]\s*(?:pub )?(?:async )?fn (\w+)(?:<[^(]*>)?\(([^]*?)\)\s*(?:->|\{)/g)) {
    // (Commas between arguments, not in a type's `<…>`.)
    const args = list.replace(/<[^<>]*(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>[^<>]*)*>/g, (type) => type.replace(/,/g, " ")).split(",");
    commands.set(
      name,
      args
        .map((arg) => /^\s*(?:mut )?(\w+):\s*([^]*)$/.exec(arg))
        .filter((arg) => arg !== null && !/^(?:tauri::)?(?:State|AppHandle|WebviewWindow|Webview|Window)\b/.test(arg[2].trim()))
        .map((arg) => arg![1].replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())),
    );
  }
  return commands;
}

/** Every `invoke` of the window: the command, and each part of what it is given, spread objects too. */
function given(): { command: string; args: { name: string; optional: boolean }[] }[] {
  const paths = readdirSync(file("../src"), { recursive: true, encoding: "utf8" })
    // (e2e.ts drives the real window from Rust, with commands of debug builds: e2e.rs.)
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.|^test\/|^e2e\.ts$/.test(path))
    .map((path) => file(`../src/${path}`))
    .filter((path) => /\binvoke[<(]/.test(readFileSync(path, "utf8")));
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(file("../tsconfig.json"), ts.sys.readFile).config, ts.sys, file(".."));
  const program = ts.createProgram(paths, { ...config.options, noEmit: true });
  const types = program.getTypeChecker();
  const found: ReturnType<typeof given> = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === "invoke") {
      const [command, args] = node.arguments;
      if (!ts.isStringLiteralLike(command)) throw new Error(`An invoke whose command isn't written out: ${node.getText()}`);
      found.push({
        command: command.text,
        args: args ? types.getPropertiesOfType(types.getTypeAtLocation(args)).map((part) => ({ name: part.name, optional: (part.flags & ts.SymbolFlags.Optional) !== 0 })) : [],
      });
    }
    ts.forEachChild(node, visit);
  };
  expect(paths.length).toBeGreaterThan(3);
  for (const path of paths) visit(program.getSourceFile(path)!);
  return found;
}

test("every part of what the window asks is one the command names, and none is missing", () => {
  const commands = named();
  const asked = given();
  expect(asked.length).toBeGreaterThan(30);
  expect(asked.map(({ command }) => command)).toEqual(expect.arrayContaining(["write_look", "write_place", "choose_appearance", "proposal_accept"]));
  // The search is where parts are added.
  expect(asked.find(({ command }) => command === "search_text")!.args.map(({ name }) => name)).toEqual(expect.arrayContaining(["queries", "limit", "open"]));
  // Of an accept, a choice of pieces that got lost would be all of them.
  expect(asked.find(({ command }) => command === "proposal_accept")!.args.map(({ name }) => name)).toEqual(expect.arrayContaining(["seen", "notebook", "ends", "part"]));
  for (const { command, args } of asked) {
    expect(commands.has(command), command).toBe(true);
    expect(args.map(({ name }) => name).sort(), command).toEqual([...commands.get(command)!].sort());
  }
}, 60_000);
