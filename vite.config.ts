import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import process from "node:process";

// How micromark reads `&eacute;`: in browsers with an element of the page, which
// a worker doesn't have, so the page operations' worker (src/lib/planWorker.ts)
// couldn't start. The package's other version reads a table, as in Node.
const micromark = createRequire(createRequire(import.meta.url).resolve("micromark"));
const characterReferences = micromark.resolve("decode-named-character-reference");

/** KaTeX brings each of its fonts in three formats; every webview the app runs in reads
 * the smallest. The other two were a tenth of what the app's page weighs. */
const onlyWoff2 = {
  postcssPlugin: "only-woff2",
  AtRule: {
    "font-face": (rule: { walkDecls(name: string, each: (decl: { value: string }) => void): void }) =>
      rule.walkDecls("src", (decl) => {
        const woff2 = decl.value.split(/,\s*(?=url\()/).filter((source) => source.includes("woff2"));
        if (woff2.length > 0) decl.value = woff2.join(", ");
      }),
  },
};

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [onlyWoff2] } },
  resolve: { alias: { "decode-named-character-reference": characterReferences } },

  // Crepe renders some widgets with Vue; these are Vue's build-time flags.
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },

  // Pre-bundle all Milkdown entry points together. Discovering them one by
  // one makes Vite reload mid-run, and two copies of Milkdown's internals
  // then break the editor ("Timer SchemaReady not found").
  optimizeDeps: {
    include: [
      "@milkdown/crepe",
      "@milkdown/kit/component/link-tooltip",
      "@milkdown/kit/core",
      "@milkdown/kit/utils",
      "@milkdown/kit/preset/commonmark",
      "@milkdown/kit/plugin/trailing",
      "@milkdown/kit/plugin/block",
      "@milkdown/kit/plugin/cursor",
      "@milkdown/kit/plugin/upload",
      "@milkdown/kit/preset/gfm",
      "@milkdown/kit/prose",
      "@milkdown/kit/prose/commands",
      "@milkdown/kit/prose/history",
      "@milkdown/kit/prose/inputrules",
      "@milkdown/kit/prose/model",
      "@milkdown/kit/prose/state",
      "@milkdown/kit/prose/tables",
      "@milkdown/kit/prose/transform",
      "@milkdown/kit/prose/view",
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "@tauri-apps/api/window",
      "@tauri-apps/api/mocks",
      // Website links (PageManager); found late, it would reload a test run.
      "@tauri-apps/plugin-opener",
      // The code blocks' colours: the same copies as Crepe's own.
      "@codemirror/language",
      "@lezer/highlight",
      "react",
      "react-dom/client",
      // The frontmatter reader; found late, it would reload a test run too.
      "yaml",
      // The link rewriter's parser; the same goes for it.
      "micromark",
      "micromark-extension-gfm",
      "micromark-util-decode-string",
      // The attack on saving (test/attackSave/) reads files with another reader.
      ...(process.env.VITEST ? ["markdown-it", "@milkdown/kit/prose/schema-list"] : []),
    ],
  },

  // A desktop app loads its bundle from disk; Milkdown with CodeMirror's
  // language modes is simply large.
  build: {
    chunkSizeWarningLimit: 4000,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
});
