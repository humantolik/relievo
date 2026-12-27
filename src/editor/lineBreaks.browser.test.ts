// Marked text over several lines (lineBreaks.ts), in the real editor with real
// keys: each line keeps its own markers and its own ending in the file.

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "" });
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

async function open(page: string) {
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  manager.session!.view!.focus();
}

const META = (key: string) => `{Meta>}${key}{/Meta}`;

test.each([
  ["lines of a paragraph", "One\nTwo\nThree\n", "**One**\n**Two**\n**Three**\n"],
  ["of every paragraph, not only the first", "One\nTwo\n\nThree\nFour\n", "**One**\n**Two**\n\n**Three**\n**Four**\n"],
  ["a card's title and body", "> [!card]+ Title\n> Body\n> More\n", "> [!card]+ **Title**\n> **Body**\n> **More**\n"],
  ["a second block's title and body", "> [!card]+ A\n> B\n\n> [!toggle]+ C\n> D\n", "> [!card]+ **A**\n> **B**\n\n> [!toggle]+ **C**\n> **D**\n"],
  ["lines ended with \\", "One\\\nTwo\n", "**One**\\\n**Two**\n"],
  ["a title ended with spaces", "> [!note] A  \n> B\n", "> [!note] **A**  \n> **B**\n"],
])("all in bold: %s", async (_what, page, written) => {
  await open(page);
  await userEvent.keyboard(META("a"));
  await userEvent.keyboard(META("b"));
  expect(manager.session!.currentMarkdown()).toBe(written);
  await userEvent.keyboard(META("z"));
  expect(manager.session!.currentMarkdown()).toBe(page);
  await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  expect(manager.session!.currentMarkdown()).toBe(written);
  expect(await manager.closeCurrent()).toBe(true);
  expect(await manager.open("Page.md")).toBe(true);
  expect(manager.session!.currentMarkdown()).toBe(written);
});

test("Shift+Enter in bold text ends the bold on its line and starts it again on the next", async () => {
  await open("**OneTwo**\n");
  await userEvent.keyboard(META("{ArrowUp}"));
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{Shift>}{Enter}{/Shift}");
  expect(manager.session!.currentMarkdown()).toBe("**One**\\\n**Two**\n");
});

test("bold the file has around a line ending comes back with undo, just as it was", async () => {
  const page = "**One\nTwo**\n";
  await open(page);
  await userEvent.keyboard(META("a"));
  await userEvent.keyboard(META("i"));
  expect(manager.session!.currentMarkdown()).not.toBe(page);
  await userEvent.keyboard(META("z"));
  expect(manager.session!.currentMarkdown()).toBe(page);
});
