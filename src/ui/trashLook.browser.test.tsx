// Looking into a deleted page from the Trash before it is put back (TrashedPage.tsx): the
// whole app on made-up files; nothing in `.trash/` may change by it.

import { afterEach, beforeEach, expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;
const first = ".trash/2026-11-03 09.00.00 deleted";
const second = ".trash/2026-11-03 08.00.00 deleted";
const FILES: Record<string, string> = {
  "Notes.md": "Notes.\n",
  [`${first}/Untitled.md`]: '---\nstatus: secret\n---\n# Trip to Lviv\n\nBuy **tickets**, see [the plan](./Plan.md).\n\n- [x] passport\n- [ ] hotel\n\n![Map](https://evil.example/map.png)\n\n<img src="https://evil.example/2.png">\n',
  [`${first}/Untitled/Day one.md`]: "Day one.\n",
  [`${first}/.notebook-deleted.json`]: '{"deleted":["Untitled.md","Untitled"]}',
  [`${second}/Untitled.md`]: "Shopping list.\n",
  [`${second}/.notebook-deleted.json`]: '{"deleted":["Untitled.md"]}',
  ".trash/2026-11-03 07.00.00 deleted/photo.png": "png",
  ".trash/2026-11-03 07.00.00 deleted/.notebook-deleted.json": '{"deleted":["photo.png"]}',
};
beforeEach(() => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]')!;
const names = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button.trash-name"));
const shown = () => Array.from(dialog().querySelectorAll(".trashed-page"), (el) => el.textContent!.replace(/\s+/g, " ").trim());
async function start(files = FILES) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  const button = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".sidebar-footer button")).find((b) => b.textContent === "Trash…");
  await expect.poll(button, { timeout: 5000 }).toBeTruthy();
  await userEvent.click(button()!);
  await expect.poll(() => host.querySelectorAll(".trash-item").length, { timeout: 5000 }).toBeGreaterThan(0);
}

test("a click on its name shows the page as it reads, another click closes it, and nothing changes", async () => {
  await start();
  const before = await Promise.all((await ws.tree()).map(async (rel) => [rel, await ws.snapshot(rel).catch(() => null)]));
  // (An image has nothing to look into.)
  expect(names().map((b) => b.textContent)).toEqual(["Untitled", "Untitled"]);
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0] ?? "").toContain("Trip to Lviv");
  expect(shown()[0]).toContain("Buy tickets, see the plan");
  expect(shown()[0]).not.toContain("secret");
  expect(dialog().querySelector('.trashed-page [role="heading"]')!.textContent).toBe("Trip to Lviv");
  expect(dialog().querySelectorAll(".trashed-page .box")).toHaveLength(2);
  // Nothing of it is asked for, and no link leads anywhere.
  expect(dialog().querySelectorAll(".trashed-page :is(img, a, iframe, script)")).toHaveLength(0);
  await userEvent.click(names()[0]);
  expect(shown()).toEqual([]);
  expect(await Promise.all((await ws.tree()).map(async (rel) => [rel, await ws.snapshot(rel).catch(() => null)]))).toEqual(before);
});

test("↓ and ↑ go from name to name, and what is shown goes along", async () => {
  await start();
  names()[0].focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => shown()[0] ?? "").toContain("Trip to Lviv");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(shown).toEqual(["Shopping list."]);
  expect(document.activeElement).toBe(names()[1]);
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => shown()[0] ?? "").toContain("Trip to Lviv");
});

test("of two chosen quickly only the last one shows; one that can't be read says so; Restore works from there", async () => {
  await start();
  ws.delayReads(200);
  await userEvent.click(names()[0]);
  await userEvent.click(names()[1]);
  await new Promise((r) => setTimeout(r, 700));
  expect(shown()).toEqual(["Shopping list."]);
  ws.delayReads(0);
  await ws.setMode(`${first}/Untitled.md`, 0o000);
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0] ?? "").toContain("It can’t be read");
  await ws.setMode(`${first}/Untitled.md`, 0o644);
  await userEvent.click(names()[1]);
  await expect.poll(shown).toEqual(["Shopping list."]);
  await userEvent.click(Array.from(dialog().querySelectorAll("button")).filter((b) => b.textContent === "Restore")[1]);
  await expect.poll(() => ws.read("Untitled.md").catch(() => null)).toBe("Shopping list.\n");
});

test("a very long one shows its beginning", async () => {
  await start({ ...FILES, [`${second}/Untitled.md`]: "Line.\n\n".repeat(5000) });
  await userEvent.click(names()[1]);
  await expect.poll(() => shown()[0] ?? "").toContain("and 9,601 more lines");
  expect(dialog().querySelectorAll(".trashed-page .page-line")).toHaveLength(200);
});

const deleted = (text: string, more: Record<string, string> = {}, names = ["Page.md"]) => ({
  "Notes.md": "Notes.\n",
  ".trash/2026-11-03 08.00.00 deleted/Page.md": text,
  ".trash/2026-11-03 08.00.00 deleted/.notebook-deleted.json": JSON.stringify({ deleted: names }),
  ...more,
});

// (The reviewer's of 2026-12-25: the properties were cut off twice.)
test("a page with properties that begins with a divider loses no words; one of properties only says so", async () => {
  await start(deleted("---\nstatus: a\n---\n\n---\nImportant words\n\n---\nrest\n"));
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0] ?? "").toContain("rest");
  expect(shown()[0]).toContain("Important words");
  expect(shown()[0]).not.toContain("status");
  await act(async () => root.unmount());
  await ws.dispose();
  await start(deleted("---\nstatus: a\n---\n"));
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0]).toBe("There is nothing on this page but its properties.");
});

test("one too long to be drawn says that only its beginning is shown; of two deleted at once it is said which is shown", async () => {
  await start(deleted(`${"word ".repeat(70_000)}THE END\n`));
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0] ?? "").toContain("and more: only its beginning is shown");
  await act(async () => root.unmount());
  await ws.dispose();
  await start(deleted("First words\n", { ".trash/2026-11-03 08.00.00 deleted/Other.md": "Second words\n" }, ["Page.md", "Other.md"]));
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0]).toBe("This is “Other”.Second words");
});

test.each(["dark", "light"] as const)("its picture, %s", async (scheme) => {
  await commands.emulateMedia({ colorScheme: scheme });
  await start();
  await userEvent.click(names()[0]);
  await expect.poll(() => shown()[0] ?? "").toContain("Trip to Lviv");
  if (import.meta.env.VITE_PICTURES) await page.screenshot({ path: `../../.vitest/pictures/trash-${scheme}.png` });
  await commands.emulateMedia({ colorScheme: null });
});
