// The black-box suite: its own Vitest config (node, one file at a time, one
// screen), separate from the repo's unit and WebKit projects. Its files end in
// .bb.mjs so `pnpm test` never picks them up.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Not `new URL(...).pathname`: it keeps the %-encoding (`/%C3%A9/` for `é`), a folder that doesn't exist.
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: [process.env.BLACKBOX_INCLUDE || "test/blackbox/**/*.bb.mjs"],
    environment: "node",
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 15 * 60_000,
    hookTimeout: 120_000,
    globalSetup: ["test/blackbox/global-setup.mjs"],
    reporters: ["default"],
  },
});
