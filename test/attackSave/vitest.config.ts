// The long attack on saving (full.mjs): the browser project of the repo's own
// config, with the files here that `pnpm test` never picks up.
import { mergeConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import viteConfig from "../../vite.config.ts";
import { fsCommands } from "../fs-commands.ts";

export default mergeConfig(viteConfig, {
  test: {
    include: ["test/attackSave/full/*.attack.ts"],
    maxWorkers: Number(process.env.VITE_ATTACK_SHARDS ?? 4),
    api: { port: Number(process.env.VITEST_BROWSER_PORT ?? 63315), strictPort: true },
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1280, height: 860 },
      instances: [{ browser: "webkit" }],
      commands: fsCommands,
    },
  },
});
