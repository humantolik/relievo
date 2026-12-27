import { defineConfig, mergeConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import viteConfig from "./vite.config.ts";
import { fsCommands } from "./test/fs-commands.ts";
import { lookCommands } from "./test/look-commands.ts";
import { oracleCommands } from "./test/oracle-commands.ts";
import { proposalCommands } from "./test/browser-proposals.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: "unit",
            include: ["src/**/*.test.ts", "test/**/*.test.ts"],
            exclude: ["**/*.browser.test.*"],
            environment: "node",
          },
        },
        {
          extends: true,
          test: {
            name: "browser",
            include: ["src/**/*.browser.test.{ts,tsx}", "test/**/*.browser.test.ts"],
            // Two runs at once (worktrees, parallel agents) each need a port of
            // their own: VITEST_BROWSER_PORT. Vitest 5 reads it here, not in
            // `browser.api` (.claude/rules/editor.md).
            api: { port: Number(process.env.VITEST_BROWSER_PORT ?? 63315), strictPort: true },
            // The editor runs in real WebKit, the engine Tauri uses on macOS.
            browser: {
              enabled: true,
              provider: playwright(),
              headless: true,
              viewport: { width: 1280, height: 860 },
              instances: [{ browser: "webkit" }],
              commands: { ...fsCommands, ...oracleCommands, ...lookCommands, ...proposalCommands },
            },
          },
        },
      ],
    },
  }),
);
