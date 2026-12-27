// Builds the connector (an MCP server) into one plain Node file, mcp/dist/relievo-mcp.mjs,
// with the app's TypeScript (src/lib) and its packages inside:
// `pnpm mcp:build` (docs/connector.md). Next to it, inputs.json lists the files it
// was built from, so mcp/server.mjs can tell when it is older than them.

import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const repo = path.resolve(import.meta.dirname, "..");

/** Writes inputs.json: the repo's files in the bundle, plus the package lists. */
function inputsList(): Plugin {
  return {
    name: "relievo-mcp-inputs",
    generateBundle(_options, bundle) {
      const files = new Set<string>(["package.json", "pnpm-lock.yaml", "mcp/vite.config.ts"]);
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          const file = id.split("?")[0];
          if (file.startsWith(`${repo}${path.sep}`) && !file.includes(`${path.sep}node_modules${path.sep}`)) files.add(path.relative(repo, file).split(path.sep).join("/"));
        }
      }
      this.emitFile({ type: "asset", fileName: "inputs.json", source: `${JSON.stringify({ files: [...files].sort() }, null, 1)}\n` });
    },
  };
}

export default defineConfig({
  root: repo,
  publicDir: false,
  logLevel: "warn",
  plugins: [inputsList()],
  build: {
    ssr: path.join(repo, "mcp", "src", "main.ts"),
    outDir: path.join(repo, "mcp", "dist"),
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rollupOptions: { output: { format: "es", entryFileNames: "relievo-mcp.mjs" } },
  },
  // Everything in the one file: the server needs no node_modules at run time.
  // Packages' production builds, as the app's own build takes (micromark's
  // and devlop's development builds carry assertions and debug calls).
  ssr: { noExternal: true, target: "node", resolve: { conditions: ["module", "node", "production"], externalConditions: ["node", "production"] } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
