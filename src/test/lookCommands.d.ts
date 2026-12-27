// Types for the Node-side commands in test/look-commands.ts.

import "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    emulateMedia: (media: { colorScheme?: "light" | "dark" | null; media?: "print" | null; contrast?: "more" | null }) => Promise<void>;
  }
}
