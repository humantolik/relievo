// "What links here" at a page's end (ui/Backlinks.tsx, ui/useBacklinks.ts), in the
// whole app in WebKit. Which links count, test/backlinks.test.ts asks.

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

const LONG = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of it.`).join("\n\n");
const FILES = {
  "Bakery.md": "The bakery.\n",
  "Home.md": `${LONG}\n\nFar down: [the bakery](./Bakery.md) on Main street.\n`,
  "Clients.md": "- [[Bakery]] in progress\n- [[Bakery]] in progress\n- [Bakery](./Bakery.md) twice\n",
  "Lonely.md": "Nobody links here, `[[Lonely]]` or not.\n",
};

async function start(open: string, files: Record<string, string> = FILES, left?: Record<string, unknown>) {
  ws = await createTestWorkspace(files);
  if (left) ws.leaveAt(left);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => row(open)).toBeDefined();
  await openRow(open);
}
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

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
async function openRow(name: string) {
  await userEvent.click(row(name));
  await expect.poll(title).toBe(name);
}
const summary = () => host.querySelector<HTMLElement>(".backlinks-summary");
const listed = () => Array.from(host.querySelectorAll(".backlinks li"), (li) => Array.from(li.querySelectorAll("button"), (b) => b.textContent));
const asked = () => ws.calls.filter((c) => c.cmd === "pages_naming").length;

test("one quiet line, closed; open, the pages and their lines, and a line leads to its place", async () => {
  await start("Bakery");
  await expect.poll(() => summary()?.textContent).toBe("2 pages link here");
  expect(summary()!.getAttribute("aria-expanded")).toBe("false");
  expect(listed()).toEqual([]);
  await userEvent.click(summary()!);
  expect(listed()).toEqual([["Clients", "Bakery in progress", "Bakery twice"], ["Home", "Far down: the bakery on Main street."]]);
  await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>(".backlinks-line")).at(-1)!);
  await expect.poll(title).toBe("Home");
  const line = () => Array.from(host.querySelectorAll(".ProseMirror p")).find((p) => p.textContent?.startsWith("Far down"))?.getBoundingClientRect();
  await expect.poll(() => (line()?.top ?? 9999) < 700 && (line()?.top ?? -1) > 0).toBe(true);
  // Nothing was written to show any of it.
  expect(ws.calls.filter((c) => /write_page|move|create/.test(c.cmd))).toEqual([]);
});

test("nothing at all where nothing links; open on one page, it is open on the next", async () => {
  await start("Lonely");
  await expect.poll(asked).toBeGreaterThan(0);
  await new Promise((r) => setTimeout(r, 200));
  expect(host.querySelector(".backlinks")).toBeNull();
  await openRow("Bakery");
  await expect.poll(summary).not.toBeNull();
  await userEvent.click(summary()!);
  // (Never another page's, not for a moment.)
  let wrong = 0;
  const watch = new MutationObserver(() => (wrong += Number(title() === "Lonely" && host.querySelector(".backlinks") !== null)));
  watch.observe(host, { childList: true, subtree: true, characterData: true });
  await openRow("Lonely");
  await new Promise((r) => setTimeout(r, 400));
  watch.disconnect();
  expect([wrong, host.querySelector(".backlinks")]).toEqual([0, null]);
  await openRow("Bakery");
  await expect.poll(() => listed().length).toBe(2);
});

test("an answer about the page before that comes late changes nothing", async () => {
  await start("Lonely");
  await expect.poll(asked).toBeGreaterThan(0);
  ws.delayNextNaming(900);
  const before = asked();
  await openRow("Clients");
  await expect.poll(asked).toBeGreaterThan(before);
  await openRow("Bakery");
  await expect.poll(() => summary()?.textContent).toBe("2 pages link here");
  await new Promise((r) => setTimeout(r, 1000));
  expect(summary()?.textContent).toBe("2 pages link here");
});

test("a link made or taken out by another program shows with the next listing", async () => {
  await start("Lonely");
  await ws.writeOutside("Home.md", "Now [[Lonely]] is linked.\n");
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => summary()?.textContent).toBe("1 page links here");
  await ws.writeOutside("Home.md", "Not any more.\n");
  window.dispatchEvent(new Event("focus"));
  await expect.poll(summary).toBeNull();
});

// The review of the joined app, 2026-12-23, 5 and 6.
test("back in the window with nothing changed, no page is read for it again; and what is there now counts", async () => {
  await start("Bakery");
  await expect.poll(() => summary()?.textContent).toBe("2 pages link here");
  const since = () => ws.calls.filter((c) => c.cmd === "pages_naming").map((c) => c.args.since);
  const back = async () => {
    const before = asked();
    window.dispatchEvent(new Event("focus"));
    await expect.poll(asked).toBeGreaterThan(before);
    await new Promise((r) => setTimeout(r, 150));
  };
  await back();
  expect(since().at(-1)).toEqual(expect.any(String));
  expect(summary()?.textContent).toBe("2 pages link here");
});

test("a page that comes while the notebook is being listed counts with the next listing, though no page has changed since", async () => {
  await start("Deep", { "Sub.md": "s\n", "Sub/Deep.md": "d\n", "To it.md": "See [[Deep]].\n" }, { page: "Sub/Deep.md", open: ["Sub.md"] });
  await expect.poll(() => summary()?.textContent).toBe("1 page links here");
  const before = asked();
  ws.delayListingReplies(600);
  window.dispatchEvent(new Event("focus"));
  await new Promise((r) => setTimeout(r, 200));
  await ws.writeOutside("Other/Deep.md", "Another.\n");
  await expect.poll(asked).toBeGreaterThan(before);
  await new Promise((r) => setTimeout(r, 200));
  ws.delayListingReplies(0);
  window.dispatchEvent(new Event("focus"));
  // `[[Deep]]` may mean either now.
  await expect.poll(summary).toBeNull();
});

test("pages it couldn't read are told, also where nothing is found", async () => {
  await start("Lonely");
  await expect.poll(asked).toBeGreaterThan(0);
  await ws.setMode("Home.md", 0o000);
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => summary()?.textContent).toBe("No page links here (1 page couldn’t be read)");
  expect(host.querySelector(".backlinks button")).toBeNull();
  await openRow("Bakery");
  await expect.poll(() => summary()?.textContent).toBe("1 page links here (1 page couldn’t be read)");
  await ws.setMode("Home.md", 0o644);
  window.dispatchEvent(new Event("focus"));
  await expect.poll(() => summary()?.textContent).toBe("2 pages link here");
});
