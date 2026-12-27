// Toggles and cards stay as the person left them (lib/keptFolds.ts), in the whole app in
// WebKit: over other pages, a new start and a rename, and never by a byte of a file.

import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = `> [!toggle]- Shut
> Its text.

> [!card|blue]+ Open
> Its text.
>
> > [!toggle]- Inner
> > Deep.

> [!toggle]- Shut
> Another of that name.

> [!card] Not foldable
> Text.
`;
const FILES = { "Page.md": PAGE, "Other.md": "Other.\n" };

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function launch() {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
}
async function end() {
  await act(async () => root.unmount());
  host.remove();
}
beforeEach(async () => {
  ws = await createTestWorkspace(FILES);
  await launch();
});
afterEach(async () => {
  await end();
  await ws.dispose();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));
const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const open = async (name: string) => {
  await expect.poll(rowTitles).toContain(name);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === name)!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(name);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await settle();
};
const blocks = () => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror .callout"));
/** Every block that can be folded, by its title, `-` closed or `+` open. */
const folds = () =>
  blocks()
    .filter((el) => el.classList.contains("is-collapsible"))
    .map((el) => `${el.querySelector(".callout-title")?.textContent?.trim() ?? ""}${el.classList.contains("is-collapsed") ? "-" : "+"}`)
    .join(" ");
const fold = async (nth: number) => {
  await userEvent.click(blocks()[nth].querySelector<HTMLElement>(":scope > .callout-chrome > .callout-fold")!);
  await settle();
};

test("the first time a page opens the file's marks decide", async () => {
  await open("Page");
  expect(folds()).toBe("Shut- Open+ Inner- Shut-");
});

test("what was opened and closed is so again after another page, and after a new start; nothing is written", async () => {
  await open("Page");
  await fold(3);
  await fold(1);
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
  await open("Other");
  await open("Page");
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
  await end();
  await launch();
  await open("Page");
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
  // Back as the marks say, and nothing is remembered of it.
  await fold(3);
  await fold(1);
  await open("Other");
  await open("Page");
  expect(folds()).toBe("Shut- Open+ Inner- Shut-");
  expect(ws.writes()).toEqual([]);
  expect(await ws.read("Page.md")).toBe(PAGE);
});

test("one just made stays open, though its mark says closed, for others", async () => {
  await open("Other");
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
  await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}{Enter}/toggle");
  await settle();
  await userEvent.keyboard("{Enter}Why{Enter}Because.");
  expect(folds()).toBe("Why+");
  await open("Page");
  expect(await ws.read("Other.md")).toBe("Other.\n\n> [!toggle]- Why\n> Because.\n");
  await open("Other");
  expect(folds()).toBe("Why+");
});

test("the page edited around them, here and in another program: each keeps its own", async () => {
  await open("Page");
  await fold(1);
  await fold(3);
  await open("Other");
  await ws.writeOutside("Page.md", `> [!toggle]- New one\n> x\n\nText.\n\n${PAGE.replace("Another of that name.", "Another text.")}`);
  await open("Page");
  expect(folds()).toBe("New one- Shut- Open- Inner- Shut+");
});

test("a mark changed since counts", async () => {
  await open("Page");
  await fold(1);
  expect(folds()).toBe("Shut- Open- Inner- Shut-");
  await open("Other");
  await ws.writeOutside("Page.md", PAGE.replace("[!card|blue]+", "[!card|blue]-").replace("[!toggle]- Inner", "[!toggle]+ Inner"));
  await open("Page");
  expect(folds()).toBe("Shut- Open- Inner+ Shut-");
  await fold(1);
  await open("Other");
  await ws.writeOutside("Page.md", PAGE);
  await open("Page");
  expect(folds()).toBe("Shut- Open+ Inner- Shut-");
});

test("they follow a page that is renamed", async () => {
  await open("Page");
  await fold(0);
  const field = host.querySelector<HTMLElement>(".page-title [contenteditable]")!;
  await userEvent.click(field);
  await userEvent.keyboard("{Meta>}a{/Meta}Renamed{Enter}");
  await expect.poll(rowTitles).toContain("Renamed");
  await open("Other");
  await open("Renamed");
  expect(folds()).toBe("Shut+ Open+ Inner- Shut-");
  // Also one that isn't open while it is renamed.
  await open("Other");
  const row = Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((el) => el.textContent?.includes("Renamed"))!;
  await userEvent.hover(row);
  await userEvent.click(row.querySelector<HTMLElement>(".row-menu")!);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>("[role=menuitem]")).find((el) => el.textContent?.startsWith("Rename"))!);
  await userEvent.keyboard("{Meta>}a{/Meta}Once more{Enter}");
  await expect.poll(rowTitles).toContain("Once more");
  await open("Once more");
  expect(folds()).toBe("Shut+ Open+ Inner- Shut-");
});

test("what ⌘F opened only for a match isn't the person's", async () => {
  await open("Page");
  await userEvent.click(host.querySelector<HTMLElement>(".callout-title")!);
  await userEvent.keyboard("{Meta>}f{/Meta}");
  await expect.poll(() => host.querySelector(".find-bar")).toBeTruthy();
  await userEvent.keyboard("Another");
  await expect.poll(folds).toBe("Shut- Open+ Inner- Shut+");
  await settle();
  await end();
  await launch();
  await open("Page");
  expect(folds()).toBe("Shut- Open+ Inner- Shut-");
});

test("an earlier version taken back, and that undone: each stands as it did (joined with the history)", async () => {
  await ws.writeOutside(".notebook-app/history/Page.md/2026-12-20 09.00.00 +0000 before editing.md", PAGE.replaceAll("Its text.", "Its older text."));
  await open("Page");
  await fold(1);
  await fold(3);
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
  await act(async () => emit(MENU_EVENT, "page-versions"));
  const back = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Take back this version");
  await expect.poll(back, { timeout: 5000 }).toBeTruthy();
  await userEvent.click(back()!);
  await expect.poll(() => ws.read("Page.md"), { timeout: 5000 }).toContain("Its older text.");
  await settle();
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => ws.read("Page.md"), { timeout: 5000 }).toBe(PAGE);
  expect(folds()).toBe("Shut- Open- Inner- Shut+");
});
