// Node-side commands for the tests of the look (src/look.browser.test.tsx):
// the look macOS asks for, printing, and the size of the window.

import type { BrowserCommand } from "vitest/node";

interface Media {
  colorScheme?: "light" | "dark" | null;
  media?: "print" | null;
  contrast?: "more" | null;
}

/** What the system asks of the page: light or dark, screen or paper, more contrast. */
const emulateMedia: BrowserCommand<[media: Media]> = async ({ page }, media) => page.emulateMedia(media);

export const lookCommands = { emulateMedia };
