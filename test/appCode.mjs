// The app's own code (src/) in plain Node: it names its files without `.ts` and has
// TypeScript that is more than types, which the app's build takes and Node by itself
// doesn't. For what isn't run by Vite: the headless app, and the Node side of the
// WebKit tests (vitest.config.ts).

import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP = new URL("../src/", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    const file = specifier.startsWith(".") && context.parentURL?.startsWith("file:") ? new URL(`${specifier}.ts`, context.parentURL) : null;
    return next(file && existsSync(fileURLToPath(file)) ? file.href : specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(APP)) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

/** The window's commands for proposals, on real files. */
export const { proposalOps } = await import("./proposal-commands.ts");
