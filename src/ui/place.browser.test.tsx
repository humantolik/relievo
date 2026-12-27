// The app opens where the person left (lib/place.ts, ui/usePlace.ts): the page,
// how far it is scrolled, the open branches, in the whole app in WebKit. The app
// is ended and started again on the same folder; what is kept between goes through
// the commands Rust answers (src-tauri/src/place.rs).

import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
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

const LONG = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}, with a few words in it.\n`).join("\n");
const FILES = {
  "Alpha.md": "Alpha.\n",
  "Clients.md": "Clients.\n",
  "Clients/Bakery.md": "Bakery.\n",
  "Clients/Bakery/Brief.md": LONG,
  "Plans.md": "Plans.\n",
  "Plans/Week.md": "Week.\n",
};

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
});
afterEach(async () => {
  await end();
  await ws.dispose();
});

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === name)!;
const expand = (name: string) => userEvent.click(row(name).querySelector<HTMLElement>(".disclosure")!);
const openRow = async (name: string) => {
  await userEvent.click(row(name).querySelector<HTMLElement>(".row-title")!);
  await expect.poll(title).toBe(name);
};
/** The paragraph at the pane's top edge, and where it starts. */
const atTop = () => {
  const edge = pane().getBoundingClientRect().top;
  const blocks = Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror > p"));
  const first = blocks.find((p) => p.getBoundingClientRect().bottom > edge);
  return first ? [first.textContent, Math.round(first.getBoundingClientRect().top - edge)] : null;
};
const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));

test("the same page, scrolled as it was, and the same open branches, also after a crash", async () => {
  await launch();
  await expand("Clients");
  await expand("Bakery");
  await openRow("Brief");
  await settle();
  pane().scrollTop = 777;
  const [text, top] = atTop()!;
  expect(text).toMatch(/^Paragraph \d+/);
  const rows = rowTitles();
  // Kept while the app runs, with no quit to do it.
  await expect.poll(() => ws.placeLeft()?.block).toBeGreaterThan(5);
  await end();

  await launch();
  await expect.poll(title).toBe("Brief");
  await expect.poll(atTop).toEqual([text, top]);
  expect(rowTitles()).toEqual(rows);
  // Going back there is no step in the history, and changes nothing on the disk.
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.disabled).toBe(true);
  expect(ws.calls.filter((c) => ["write_page", "move_pages", "create_page"].includes(c.cmd))).toEqual([]);
  expect((await ws.tree()).sort()).toEqual(Object.keys(FILES).sort());
});

test("nothing says to choose a page while the one that was left is on its way", async () => {
  ws.leaveAt({ page: "Plans/Week.md" });
  ws.delayListings(300);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const said: string[] = [];
  const watch = new MutationObserver(() => said.push(host.querySelector(".empty-state")?.textContent ?? ""));
  watch.observe(host, { childList: true, subtree: true });
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(title).toBe("Week");
  watch.disconnect();
  expect(said.join("")).toBe("");
});

test("a branch the person closed over the open page stays closed", async () => {
  ws.leaveAt({ page: "Clients/Bakery/Brief.md", open: ["Clients.md"] });
  await launch();
  await expect.poll(title).toBe("Brief");
  await settle();
  expect(rowTitles()).toEqual(["Alpha", "Clients", "Bakery", "Plans"]);
  // The place is read once (twice under StrictMode), not again for what came of it.
  expect(ws.calls.filter((c) => c.cmd === "read_place").length).toBeLessThanOrEqual(2);
});

test("a page that is gone since opens nothing, and says nothing of it", async () => {
  ws.leaveAt({ page: "Clients/Gone.md", block: 3, open: ["Clients.md", "Clients/Gone.md"] });
  await launch();
  await expect.poll(() => host.querySelector(".empty-state")?.textContent).toBe("Choose a page on the left.");
  expect(title()).toBeNull();
  expect(host.querySelector(".page-note")).toBeNull();
  expect(rowTitles()).toContain("Bakery");
});

test("a page renamed is still where the person is", async () => {
  await launch();
  await openRow("Alpha");
  await expect.poll(() => ws.placeLeft()?.page).toBe("Alpha.md");
  await userEvent.click(row("Alpha").querySelector<HTMLElement>(".row-menu")!);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent?.startsWith("Rename"))!);
  await userEvent.keyboard("First{Enter}");
  await expect.poll(title).toBe("First");
  await expect.poll(() => ws.placeLeft()?.page).toBe("First.md");
  // Never "none", which a crash in the middle would have left.
  const written = ws.calls.filter((c) => c.cmd === "write_place").map((c) => (c.args.place as { page: string | null }).page);
  expect(written).not.toContain(null);
});

test("another folder has a place of its own", async () => {
  const other = await ws.pickOther({ "One.md": "One.\n", "Two.md": "Two.\n" });
  ws.leaveAt({ page: "Two.md" }, other);
  await launch();
  await openRow("Alpha");
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>(".sidebar-footer button")).find((b) => b.textContent?.startsWith("Change folder"))!);
  await expect.poll(title).toBe("Two");
  expect(ws.placeLeft()?.page).toBe("Alpha.md");
  expect(ws.placeLeft(other)?.page).toBe("Two.md");
});

test("quitting writes the place first, and never waits long for it", async () => {
  await launch();
  await openRow("Alpha");
  ws.delayPlaceWrites(5000);
  const { emit } = await import("@tauri-apps/api/event");
  const asked = performance.now();
  await emit("relievo://quit-requested", { system: false });
  await expect.poll(() => ws.calls.some((c) => c.cmd === "exit_app"), { timeout: 3000 }).toBe(true);
  expect(performance.now() - asked).toBeLessThan(2000);
  expect(ws.calls.some((c) => c.cmd === "write_place")).toBe(true);
});
