// Pages that show one name are told apart wherever one could be taken for the other
// (lib/twins.ts), in the whole app in WebKit: the sidebar, the search, the `[[` picker,
// "links here", the questions, and the Trash's versions of one minute.

import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const FILES = {
  "Week 14.md": "First [home](./Home.md).\n",
  "Week 14 (2).md": '---\ntitle: "Week 14"\n---\nTwin [home](./Home.md).\n',
  "Week 14 (2)/Plan.md": "p [home](../Home.md)\n",
  "Plan.md": "[home](./Home.md)\n",
  "Alone (2).md": '---\ntitle: "Alone"\n---\nx\n',
  "Home.md": "Here. [w](./Week%2014%20(2).md)\n",
};

beforeEach(async () => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  ws = await createTestWorkspace(FILES);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const row = (id: string) => host.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)!;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
async function openPage(id: string) {
  await userEvent.click(row(id).querySelector<HTMLElement>(".row-title")!);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}

test("in the sidebar the second one has its number, beside a name cut short too; one alone has none", async () => {
  const rows = Array.from(host.querySelectorAll<HTMLElement>('[role="treeitem"]'), (el) => [el.getAttribute("aria-label"), el.querySelector(".twin-mark")?.textContent ?? null]);
  expect(rows).toEqual([["Alone", null], ["Home", null], ["Plan", null], ["Week 14", null], ["Week 14 (2)", "(2)"]]);
  const mark = row("Week 14 (2).md").querySelector<HTMLElement>(".twin-mark")!;
  const [name, at, menu] = [row("Week 14 (2).md").querySelector(".row-title")!, mark, row("Week 14 (2).md").querySelector(".row-menu")!].map((el) => el.getBoundingClientRect());
  expect(at.left - name.right).toBeLessThan(4);
  expect(at.right).toBeLessThan(menu.left + 30);
  expect(getComputedStyle(mark).color).not.toBe(getComputedStyle(row("Week 14 (2).md").querySelector(".row-title")!).color);
});

test("the questions name the one they are about", async () => {
  row("Week 14 (2).md").focus();
  await userEvent.keyboard("{F2}");
  await expect.poll(() => dialog()?.textContent).toContain("Rename “Week 14 (2)”");
  expect(dialog()!.querySelector("input")!.value).toBe("Week 14");
  await userEvent.keyboard("{Escape}");
  await expect.poll(dialog).toBeNull();
  row("Week 14 (2).md").focus();
  await userEvent.keyboard("{Meta>}{Backspace}{/Meta}");
  await expect.poll(() => dialog()?.textContent).toContain("Move “Week 14 (2)” to the Trash?");
  await userEvent.keyboard("{Escape}");
});

test("earlier versions name the one they are of (joined with the history)", async () => {
  await openPage("Week 14 (2).md");
  await act(async () => emit(MENU_EVENT, "page-versions"));
  await expect.poll(() => dialog()?.querySelector(".dialog-title")?.textContent).toBe("Earlier versions of “Week 14 (2)”");
  await userEvent.keyboard("{Escape}");
});

test("the search, the [[ picker and links here tell them apart", async () => {
  await openPage("Home.md");
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
  await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta} [[[[week");
  const picked = () => Array.from(host.querySelectorAll(".page-picker-option"), (el) => el.textContent);
  // (The third is found by its folder, which it shows.)
  await expect.poll(picked).toEqual(["Week 14", "Week 14 (2)", "PlanWeek 14 (2)"]);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.poll(() => ws.read("Home.md")).toContain("[Week 14](./Week%2014%20%282%29.md)");
  await userEvent.click(host.querySelector<HTMLElement>(".backlinks-summary")!);
  const pages = () => Array.from(host.querySelectorAll(".backlinks-page"), (el) => el.textContent);
  await expect.poll(() => pages().sort()).toEqual(["Plan in Week 14 (2)", "Plan top level", "Week 14", "Week 14 (2)"]);
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard("week 14");
  const found = () => Array.from(host.querySelectorAll('.search-row[role="option"]'), (el) => el.getAttribute("aria-label"));
  await expect.poll(found).toContain("Week 14 (2), has pages inside");
  expect(found()).toContain("Week 14");
  await userEvent.keyboard("{Escape}");
});

test("versions set aside in one minute have their seconds", async () => {
  for (const [stamp, text] of [["10.00.05", "a"], ["10.00.40", "b"], ["11.30.00", "c"]]) await ws.writeOutside(`.trash/2026-12-23 ${stamp} outside version/Home.md`, text);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>("button")).find((el) => el.textContent?.includes("Trash…"))!);
  await expect.poll(() => dialog()?.textContent).toContain("Home");
  const times = Array.from(dialog()!.textContent!.matchAll(/\d+:\d+(?::\d+)?/g), ([time]) => time);
  expect(times).toEqual(["11:30", "10:00:40", "10:00:05"]);
  await commands.mouse("move", 0, 0);
});
