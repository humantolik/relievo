// The sidebar's "Tasks" (ui/SidebarTasks.tsx): every open task of the notebook by its
// page, in the whole app in WebKit. Which tasks there are and what they are called is
// test/contract's (open_tasks, search-text.json).

import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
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

const filler = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
const FILES = {
  "Home.md": `Call Sam\n\n- [ ] Call Sam\n- [x] done already\n- [/] half **way**\n`,
  "Trip.md": `Buy a ticket\n\n- [ ] Buy a ticket\n\n${filler}\n\n- [ ] Buy a ticket\n- [ ] Pack\n`,
  "Empty.md": "Nothing here.\n",
};

async function start(files: Record<string, string> = FILES, open: string | null = "Home") {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelector(".row-title"), { timeout: 5000 }).not.toBeNull();
  if (open) await openRow(open);
}
beforeEach(async () => {
  await page.viewport(1280, 860);
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  await page.viewport(1280, 860);
});

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const ready = async (name: string) => {
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror p")).not.toBeNull();
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
};
async function openRow(name: string) {
  await userEvent.click(row(name));
  await ready(name);
}
const tab = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(".sidebar-views button")).find((t) => t.textContent === name)!;
const panel = () => host.querySelector<HTMLElement>(".contents-panel");
/** Each page listed, with its tasks. */
const listed = () => Array.from(panel()?.querySelectorAll("section") ?? []).map((s) => [s.querySelector("h2")!.textContent, ...Array.from(s.querySelectorAll(".contents-row"), (r) => r.textContent)]);
const task = (name: string, nth = 0) => Array.from(host.querySelectorAll<HTMLElement>(".contents-row")).filter((r) => r.textContent === name)[nth];
const editor = () => host.querySelector<HTMLElement>(".ProseMirror")!;
const command = (init: KeyboardEventInit) => act(async () => void (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const three = () => command({ key: "3", code: "Digit3", metaKey: true });
const focused = () => (document.activeElement?.matches(".contents-row") ? document.activeElement.textContent : null);
/** Which of the page's list items the caret is in. */
const itemWithCaret = () => {
  const at = document.getSelection()?.anchorNode?.parentElement?.closest("li");
  return Array.from(editor().querySelectorAll("li")).indexOf(at as HTMLLIElement);
};

test("every open task under its page, the open page's first; the tree is there until it is asked for", async () => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(listed).toEqual([["Home", "Call Sam", "half way"], ["Trip", "Buy a ticket", "Buy a ticket", "Pack"]]);
  expect([tab("Pages").ariaPressed, tab("This page").ariaPressed, tab("Tasks").ariaPressed]).toEqual(["false", "false", "true"]);
  expect(host.querySelector<HTMLElement>('[role="tree"]')!.getBoundingClientRect().height).toBe(0);
  // A page's name opens it, and its tasks are the first then.
  await userEvent.click(panel()!.querySelectorAll<HTMLElement>("h2 button")[1]);
  await ready("Trip");
  await expect.poll(() => listed().map(([name]) => name)).toEqual(["Trip", "Home"]);
  await userEvent.click(tab("This page"));
  expect(panel()!.ariaLabel).toBe("This page");
  await userEvent.click(tab("Pages"));
  expect(panel()).toBeNull();
});

test("a click opens the page at that very task, though others and a line read alike", async () => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Buy a ticket", 1)).toBeDefined();
  await userEvent.click(task("Buy a ticket", 1));
  await ready("Trip");
  await expect.poll(itemWithCaret).toBe(1);
  expect(editor().contains(document.activeElement)).toBe(true);
  const pane = host.querySelector(".editor-pane")!.getBoundingClientRect();
  await expect.poll(() => editor().querySelectorAll("li")[1].getBoundingClientRect().bottom - pane.bottom).toBeLessThan(0);
  // On the page that is open already.
  await expect.poll(() => listed()[0][0]).toBe("Trip");
  await userEvent.click(task("Buy a ticket", 0));
  await expect.poll(itemWithCaret).toBe(0);
  expect(await ws.read("Trip.md")).toBe(FILES["Trip.md"]);
});

test("⌘3 goes there, the arrows move, Enter opens, Escape is the page's", async () => {
  await start();
  await three();
  await expect.poll(focused).toBe("Call Sam");
  await userEvent.keyboard("{ArrowUp}");
  expect(document.activeElement?.textContent).toBe("Home");
  await userEvent.keyboard("{Escape}");
  expect(editor().contains(document.activeElement)).toBe(true);
  await three();
  await expect.poll(focused).toBe("Call Sam");
  await userEvent.keyboard("{End}{Enter}");
  await ready("Trip");
  await expect.poll(itemWithCaret).toBe(2);
  expect(editor().contains(document.activeElement)).toBe(true);
});

test("it follows what is typed and saved, and what another program changed", async () => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Call Sam")).toBeDefined();
  await userEvent.click(editor().querySelector<HTMLElement>("li p")!);
  await userEvent.keyboard("{End} today");
  await expect.poll(() => listed()[0]).toEqual(["Home", "Call Sam today", "half way"]);
  await expect.poll(() => ws.read("Home.md")).toContain("- [ ] Call Sam today");
  await ws.writeOutside("Trip.md", "- [x] Buy a ticket\n");
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await expect.poll(listed).toEqual([["Home", "Call Sam today", "half way"]]);
});

test("the open page's tasks are those on the screen before they are saved", async () => {
  await start();
  ws.delayWrites(3000);
  await userEvent.click(editor().querySelector<HTMLElement>("li p")!);
  await userEvent.keyboard("{End}!");
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => listed()[0]?.[1]).toBe("Call Sam!");
});

test("nothing open is one quiet line, which Escape leaves", async () => {
  await start({ "Empty.md": FILES["Empty.md"] }, "Empty");
  await three();
  await expect.poll(() => panel()!.textContent).toBe("No open tasks");
  expect(panel()!.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(editor().contains(document.activeElement)).toBe(true);
});

test("200 are listed, and how many more there are", async () => {
  const many = (name: string, n: number) => Array.from({ length: n }, (_, i) => `- [ ] ${name} ${i + 1}\n`).join("");
  await start({ "Home.md": many("a", 150), "Trip.md": many("b", 107) });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => panel()!.querySelectorAll(".contents-row").length).toBe(200);
  expect(panel()!.querySelector(".sidebar-note")!.textContent).toBe("and 57 more");
  expect(listed()[1].at(-1)).toBe("b 50");
});

const box = (name: string, nth = 0) => task(name, nth).parentElement!.querySelector<HTMLElement>('[role="checkbox"]')!;
const written = () => ws.writes().map(({ args }) => args.path);
const said = () => host.querySelector(".sidebar")!.textContent!.match(/Nothing was ticked[^]*?since\./)?.[0] ?? null;
/** The pointer leaves the list. */
const leave = () => userEvent.hover(host.querySelector<HTMLElement>(".page-title")!);
/** What a box holds, by its row's place in the list. */
const boxes = () => Array.from(host.querySelectorAll<HTMLElement>('.contents-task [role="checkbox"]'), (b) => b.ariaChecked);
const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
/** A box is clicked by the mouse, and the file read once it is written. */
async function tickBox(of: HTMLElement) {
  await userEvent.click(of);
  await expect.poll(() => of.ariaChecked).toBe("true");
}

test("a box ticks its task: on the open page as a click there does, on another that one character of its file", async () => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Buy a ticket", 1)).toBeDefined();
  expect([box("Call Sam").ariaChecked, box("half way").ariaChecked]).toEqual(["false", "mixed"]);
  await tickBox(box("Buy a ticket", 1));
  await expect.poll(() => ws.read("Trip.md")).toBe(FILES["Trip.md"].replace("Line 40.\n\n- [ ]", "Line 40.\n\n- [x]"));
  expect([title(), written()]).toEqual(["Home", ["Trip.md"]]);
  // It stays where it was while the pointer is there, and is gone after.
  expect(listed()).toEqual([["Home", "Call Sam", "half way"], ["Trip", "Buy a ticket", "Buy a ticket", "Pack"]]);
  expect(boxes()).toEqual(["false", "mixed", "false", "true", "false"]);
  await leave();
  await expect.poll(listed).toEqual([["Home", "Call Sam", "half way"], ["Trip", "Buy a ticket", "Pack"]]);
  // By the keys, as in the page: it ticks, and unticks.
  await three();
  await expect.poll(focused).toBe("Call Sam");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(boxes()[0]).toBe("true");
  expect(focused()).toBe("Call Sam");
  await expect.poll(() => ws.read("Home.md")).toBe(FILES["Home.md"].replace("[ ] Call", "[x] Call"));
  // The editor did it: its ⌘Z takes it back.
  await userEvent.keyboard("{Escape}{Meta>}z{/Meta}");
  await expect.poll(() => ws.read("Home.md")).toBe(FILES["Home.md"]);
  await expect.poll(() => listed()[0]).toEqual(["Home", "Call Sam", "half way"]);
});

test.each([
  ["the open page", "half way", "Home.md"],
  ["another page", "Pack", "Trip.md"],
])("a second click unticks a task of %s, byte for byte as it was", async (_, name, file) => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task(name)).toBeDefined();
  await tickBox(box(name));
  await expect.poll(async () => (await ws.read(file)).match(/\[x\]/g)?.length).toBe(file === "Home.md" ? 2 : 1);
  await pause(600);
  await userEvent.click(box(name));
  await expect.poll(() => ws.read(file)).toBe(FILES[file as keyof typeof FILES]);
  expect([box(name).ariaChecked, said()]).toEqual([name === "Pack" ? "false" : "mixed", null]);
});

test.each([60, 200, 400])("a double click, %i ms between, is one tick", async (ms) => {
  await start({ "Home.md": "- [ ] Bread\n- [ ] Milk\n", "Trip.md": "- [ ] Tickets\n- [ ] Pack\n- [ ] Visa\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Tickets")).toBeDefined();
  for (const name of ["Tickets", "Bread"]) {
    const at = box(name).getBoundingClientRect();
    const click = () => (document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2) as HTMLElement).click();
    await userEvent.hover(box(name));
    click();
    await pause(ms);
    click();
  }
  await expect.poll(() => ws.read("Home.md")).toBe("- [x] Bread\n- [ ] Milk\n");
  expect([await ws.read("Trip.md"), written().filter((path) => path === "Trip.md").length]).toEqual(["- [x] Tickets\n- [ ] Pack\n- [ ] Visa\n", 1]);
});

test("the pages keep their places after a tick while the pointer is there", async () => {
  await start({ "Home.md": "Hi\n", ...Object.fromEntries(["A", "B", "C"].map((name) => [`${name}.md`, `- [ ] ${name} one\n- [ ] ${name} two\n`])) });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => listed().length).toBe(3);
  const before = listed();
  const lowest = before[2][1]!;
  const at = box(lowest).getBoundingClientRect();
  await tickBox(box(lowest));
  await pause(600);
  expect(listed()).toEqual(before);
  expect(document.elementFromPoint(at.left + 5, at.top + 5)?.closest("li")?.textContent).toBe(lowest);
  await leave();
  await expect.poll(() => listed().flat()).not.toContain(lowest);
});

// (Found by the reviewer of 2026-12-24: the list read lines, the page was a document,
// and the two were matched by number.)
test("a tick is of that very task of the open page, whatever stands above it", async () => {
  await start({ "Home.md": "- [>] Water the plants\n- [!] Passport\n\n## Tuesday\n\n- [ ] Water the plants\n- [ ] Tickets\n- [ ] Pay AT&amp;T\n- [ ] Read <https://example.com/a>\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(listed).toEqual([["Home", "Water the plants", "Tickets", "Pay AT&T", "Read https://example.com/a"]]);
  for (const name of listed()[0].slice(1)) await tickBox(box(name!));
  // (A line that is changed is written the app's way: `\\&`.)
  await expect.poll(() => ws.read("Home.md")).toBe("- [>] Water the plants\n- [!] Passport\n\n## Tuesday\n\n- [x] Water the plants\n- [x] Tickets\n- [x] Pay AT\\&T\n- [x] Read <https://example.com/a>\n");
  expect(said()).toBeNull();
});

test("ticked on the page, then in the list at once: each its own day", async () => {
  const text = "Mon\n\n- [ ] Run\n\nTue\n\n- [ ] Run\n\nWed\n\n- [ ] Run\n";
  await start({ "Home.md": text });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run", 2)).toBeDefined();
  const tuesday = box("Run", 1);
  await userEvent.click(editor().querySelectorAll<HTMLElement>(".label-wrapper")[0]);
  tuesday.click();
  await expect.poll(() => ws.read("Home.md")).toBe("Mon\n\n- [x] Run\n\nTue\n\n- [x] Run\n\nWed\n\n- [ ] Run\n");
});

test("words typed above a moment ago move the task, and the tick goes with it", async () => {
  await start({ "Home.md": "Intro\n\n- [ ] Run\n- [ ] Run\n- [ ] Run\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run", 2)).toBeDefined();
  await userEvent.click(editor().querySelector<HTMLElement>("p")!);
  await userEvent.keyboard("{End} and more words than before");
  box("Run", 1).click();
  await expect.poll(() => ws.read("Home.md")).toBe("Intro and more words than before\n\n- [ ] Run\n- [x] Run\n- [ ] Run\n");
});

test("what isn't a task by the Markdown reader is never written to", async () => {
  // (The last is code inside an item: listed, as the list reads lines.)
  const text = "<!-- how to:\n- [ ] copy this line\n-->\n\nExample:\n\n    - [ ] sample\n\n- one\n\n      - [ ] code in an item\n";
  await start({ "Home.md": "Hi\n", "Guide.md": text });
  await userEvent.click(tab("Tasks"));
  await expect.poll(listed).toEqual([["Guide", "code in an item"]]);
  await userEvent.click(box("code in an item"));
  await expect.poll(() => host.querySelector(".sidebar")!.textContent).toContain("Nothing was ticked. It is part of an example on that page, not a task.");
  expect([await ws.read("Guide.md"), written()]).toEqual([text, []]);
});

test("a page that changed since isn't ticked: it is said, and the list is as it is now", async () => {
  await start();
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Pack")).toBeDefined();
  const now = "- [ ] Something else\n- [ ] Pack\n";
  await ws.writeOutside("Trip.md", now);
  await userEvent.click(box("Pack"));
  await expect.poll(said).toBe("Nothing was ticked: “Trip” has changed since.");
  await expect.poll(() => listed()[1]).toEqual(["Trip", "Something else", "Pack"]);
  expect([await ws.read("Trip.md"), written()]).toEqual([now, []]);
  await pause(600);
  await userEvent.click(box("Pack"));
  await expect.poll(() => ws.read("Trip.md")).toBe("- [ ] Something else\n- [x] Pack\n");
});

test("a task with a wikilink is gone to and ticked by what it reads", async () => {
  await start({ ...FILES, "Home.md": "- [ ] see [[Trip|there]] now\n- [ ] [[Trip]]\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => listed()[0]).toEqual(["Home", "see there now", "Trip"]);
  await userEvent.click(task("Trip"));
  await expect.poll(itemWithCaret).toBe(1);
  await userEvent.click(box("Trip"));
  await expect.poll(() => ws.read("Home.md")).toBe("- [ ] see [[Trip|there]] now\n- [x] [[Trip]]\n");
});

// (The reviewer's of 2026-12-25: three days with the same task each.)
const WEEK = "Mon\n\n- [ ] Run\n\nTue\n\n- [ ] Run\n\nWed\n\n- [ ] Run\n";
async function week(files: Record<string, string> = {}, open = "Home") {
  await start({ "Home.md": "Hi\n", "Week.md": WEEK, ...files }, open);
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run", 2)).toBeDefined();
}

test.each([false, true])("a page another program changed since it was listed: nothing is ticked, not a task like it (listed again: %s)", async (again) => {
  await week({ "Trip.md": "- [ ] Pack\n" });
  if (again) await tickBox(box("Pack"));
  const now = WEEK.replace("Mon\n\n- [ ] Run\n\n", "");
  await ws.writeOutside("Week.md", now);
  if (again) {
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await pause(500);
  }
  await userEvent.click(box("Run", 1));
  await expect.poll(said).toBe("Nothing was ticked: “Week” has changed since.");
  expect(await ws.read("Week.md")).toBe(now);
  await expect.poll(() => listed().find(([name]) => name === "Week")).toEqual(["Week", "Run", "Run"]);
});

test.each([
  ["the open page", "Week"],
  ["another page", "Home"],
])("the words of a task on %s lead to that very one, a ticked one above it or not", async (_, open) => {
  await week({}, open);
  await tickBox(box("Run"));
  await userEvent.click(task("Run", 1));
  await ready("Week");
  await expect.poll(itemWithCaret).toBe(1);
});

test("so do they where the list has one more: an example inside an item", async () => {
  await start({ "Home.md": "Hi\n", "Week.md": `- one\n\n      - [ ] Run\n\n${WEEK}` });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run", 3)).toBeDefined();
  await userEvent.click(task("Run", 1));
  await ready("Week");
  await expect.poll(itemWithCaret).toBe(1);
});

test("a ticked task another program took out: a second click on its row changes no other one", async () => {
  await start({ "Home.md": "- [ ] Run\n- [x] Pay the rent\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run")).toBeDefined();
  await tickBox(box("Run"));
  await expect.poll(() => ws.read("Home.md")).toBe("- [x] Run\n- [x] Pay the rent\n");
  await ws.writeOutside("Home.md", "- [x] Pay the rent\n");
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await expect.poll(() => editor().textContent).not.toContain("Run");
  if (task("Run")) await userEvent.click(box("Run"));
  await pause(900);
  expect(await ws.read("Home.md")).toBe("- [x] Pay the rent\n");
});

test("two boxes clicked one right after the other are both ticked, however long a write takes", async () => {
  await start({ "Home.md": "Hi\n", "Trip.md": "- [ ] Tickets\n- [ ] Pack\n- [ ] Visa\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Visa")).toBeDefined();
  ws.delayWrites(250);
  await userEvent.hover(box("Pack"));
  await act(async () => box("Tickets").click());
  await act(async () => box("Visa").click());
  expect(boxes()).toEqual(["true", "false", "true"]);
  await expect.poll(() => ws.read("Trip.md")).toBe("- [x] Tickets\n- [ ] Pack\n- [x] Visa\n");
  expect(said()).toBeNull();
});

test("while a tick is written the open page's rows follow the page, and the next tick is of its own row", async () => {
  await start({ "Home.md": "- [ ] Run\n- [ ] Run\n- [ ] Run\n", "Trip.md": "- [ ] Pack\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Pack")).toBeDefined();
  ws.delayWrites(600);
  await userEvent.hover(box("Pack"));
  box("Pack").click();
  await ws.writeOutside("Home.md", "- [ ] New\n- [ ] Run\n- [ ] Run\n- [ ] Run\n");
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await expect.poll(() => listed()[0]).toEqual(["Home", "New", "Run", "Run", "Run"]);
  expect(box("Pack").ariaChecked).toBe("true");
  box("Run", 2).click();
  await expect.poll(() => ws.read("Home.md"), { timeout: 4000 }).toBe("- [ ] New\n- [ ] Run\n- [ ] Run\n- [x] Run\n");
  expect(await ws.read("Trip.md")).toBe("- [x] Pack\n");
});

// (The second look of 2026-12-25.)
test("ticked in the list, unticked on its page, ticked in the list again", async () => {
  await start({ "Home.md": "Hi\n", "Trip.md": "- [ ] Pack\n- [ ] Visa\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Pack")).toBeDefined();
  await tickBox(box("Pack"));
  await expect.poll(() => ws.read("Trip.md")).toBe("- [x] Pack\n- [ ] Visa\n");
  await ws.writeOutside("Trip.md", "- [ ] Pack\n- [ ] Visa\n");
  await leave();
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await expect.poll(() => box("Pack")?.ariaChecked).toBe("false");
  await pause(500);
  await tickBox(box("Pack"));
  await expect.poll(() => ws.read("Trip.md")).toBe("- [x] Pack\n- [ ] Visa\n");
  expect(said()).toBeNull();
});

test("a page opened while ticks on it wait opens with them", async () => {
  await start({ "Home.md": "Hi\n", "Trip.md": "- [ ] Tickets\n- [ ] Pack\n- [ ] Visa\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Visa")).toBeDefined();
  ws.delayWrites(300);
  await userEvent.hover(box("Pack"));
  await act(async () => box("Tickets").click());
  await act(async () => box("Visa").click());
  await userEvent.click(task("Pack"));
  await ready("Trip");
  expect(await ws.read("Trip.md")).toBe("- [x] Tickets\n- [ ] Pack\n- [x] Visa\n");
  expect(said()).toBeNull();
});

test("a task whose nested line was changed since is still that task", async () => {
  await start({ "Home.md": "- [ ] Pack\n  - shirts\n- [ ] Run\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Run")).toBeDefined();
  const nested = Array.from(editor().querySelectorAll<HTMLElement>("li p")).find((p) => p.textContent === "shirts")!;
  await userEvent.click(nested);
  await pause(100);
  await userEvent.keyboard("{End}");
  await tickBox(box("Run"));
  await userEvent.keyboard(" and socks");
  await userEvent.click(box("Pack"));
  await expect.poll(() => ws.read("Home.md")).toBe("- [x] Pack\n  - shirts and socks\n- [x] Run\n");
  expect(said()).toBeNull();
});

test("⌘↩ held down is one tick", async () => {
  await start({ "Home.md": "Hi\n", "Trip.md": "- [ ] Pack\n" });
  await three();
  await expect.poll(focused).toBe("Pack");
  for (const repeat of [false, ...Array<boolean>(8).fill(true)]) {
    await command({ key: "Enter", code: "Enter", metaKey: true, repeat });
    await pause(90);
  }
  expect(boxes()).toEqual(["true"]);
  await expect.poll(() => ws.read("Trip.md")).toBe("- [x] Pack\n");
  expect(written()).toEqual(["Trip.md"]);
});

test("the first task of a file that begins with a byte order mark", async () => {
  await start({ "Home.md": "Hi\n", "Trip.md": "\ufeff- [ ] Pack\r\n- [ ] Visa\r\n" });
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => task("Pack")).toBeDefined();
  await tickBox(box("Pack"));
  await expect.poll(() => ws.read("Trip.md")).toBe("\ufeff- [x] Pack\r\n- [ ] Visa\r\n");
});

test("a page that can't be read is said", async () => {
  await start({ "Home.md": "- [ ] Bread\n", "Trip.md": "- [ ] Pack\n" });
  await ws.setMode("Trip.md", 0o000);
  await userEvent.click(tab("Tasks"));
  await expect.poll(() => panel()!.querySelector(".sidebar-note")?.textContent).toBe("1 page can’t be read");
  await ws.setMode("Trip.md", 0o644);
});

test("⌘K opens it by its name; what is a condition of the search too finds the pages first", async () => {
  await start();
  await command({ key: "k", code: "KeyK", metaKey: true });
  await userEvent.keyboard("open tasks");
  const options = () => Array.from(document.querySelectorAll('[role="option"]'), (option) => option.textContent ?? "");
  await expect.poll(() => options().findIndex((option) => option.includes("Open Tasks"))).toBeGreaterThan(1);
  await userEvent.keyboard("{Meta>}a{/Meta}");
  await userEvent.keyboard("список справ");
  await expect.poll(() => document.querySelector('[role="option"]')?.textContent).toContain("Open Tasks");
  await userEvent.keyboard("{Enter}");
  await expect.poll(focused).toBe("Call Sam");
});
