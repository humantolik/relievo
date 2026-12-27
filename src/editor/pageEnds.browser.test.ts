// ⌘↓ and ⌘↑ put the caret at the end and the start of the page, wherever
// the page's focus is (black-box BB-09: with the page focused, ⌘↓ on a page
// that ends in a code block left the caret nowhere, and typing did nothing).
// Real key presses; Playwright's WebKit moves the caret for ⌘↓ as macOS does.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Only code.md": "    # foo\n",
    "Code at the end.md": "Text\n\n```\ncode\n```\n",
    "Code at the start.md": "```\ncode\n```\n\nText\n",
    "Code in a quote.md": "> ```\n> code\n> ```\n",
    "Text.md": "First\n\nLast\n",
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** Opens `path` with the keyboard focus on the page itself (not inside a code block), presses `keys`, and gives back what it writes. */
async function pressed(path: string, keys: string): Promise<string> {
  expect(await manager.open(path)).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  expect(document.activeElement).toBe(view.dom);
  await userEvent.keyboard(keys);
  await expect.poll(() => manager.session!.isDirty).toBe(true);
  return manager.session!.currentMarkdown();
}

describe("⌘↓ then typing", () => {
  // The editor keeps an empty line below a code block that ends the page.
  test("on a page that is a code block types on the line below it", async () => {
    expect(await pressed("Only code.md", "{Meta>}{ArrowDown}{/Meta}zz")).toBe("```\n# foo\n```\n\nzz\n");
  });

  // With text above the code block WebKit's own ⌘↓ gets there too: this
  // passes without pageEnds (as do indented code, a code block without a
  // final newline, and a heading or list above it). It pins the result; the
  // cases the fix is needed for are a page that is only code, code in a
  // quote, and ⌘↑ to code at the start (night run nits, 2026-12-01).
  test("on a page that ends in a code block after text types on the line below it (WebKit's own ⌘↓ does too)", async () => {
    expect(await pressed("Code at the end.md", "{Meta>}{ArrowDown}{/Meta}zz")).toBe("Text\n\n```\ncode\n```\n\nzz\n");
  });

  test("on a page that ends in a code block in a quote types below it", async () => {
    expect(await pressed("Code in a quote.md", "{Meta>}{ArrowDown}{/Meta}zz")).toBe("> ```\n> code\n> ```\n\nzz\n");
  });

  // Doesn't need pageEnds either: it pins that the fix leaves text alone.
  test("on a page of text types at its end", async () => {
    expect(await pressed("Text.md", "{Meta>}{ArrowDown}{/Meta}zz")).toBe("First\n\nLastzz\n");
  });
});

describe("⌘↑ then typing", () => {
  test("on a page that starts with a code block types at its start", async () => {
    // The caret starts at the end of the page.
    expect(await manager.open("Code at the start.md")).toBe(true);
    const view = manager.session!.view!;
    (view.dom as HTMLElement).focus();
    await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}{Meta>}{ArrowUp}{/Meta}zz");
    await expect.poll(() => manager.session!.isDirty).toBe(true);
    expect(manager.session!.currentMarkdown()).toBe("```\nzzcode\n```\n\nText\n");
  });
});
