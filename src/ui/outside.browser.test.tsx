// What another program writes into the open page, in the whole app: heard while the
// window can be seen, on coming back to it, and by Refresh. What the page does with it
// is in src/editor/outside.browser.test.ts.

import { emit } from "@tauri-apps/api/event";
import { afterEach, beforeEach, expect, test } from "vitest";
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

beforeEach(async () => {
  ws = await createTestWorkspace({ "Plans.md": "One.\n", "Other.md": "Other.\n" });
  host = document.createElement("div");
  host.style.height = "860px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => row("Plans")).toBeTruthy();
  await act(async () => row("Plans")!.click());
  await expect.poll(text).toBe("One.");
  // (Looked at once it is watched.)
  await expect.poll(looks).toBeGreaterThan(0);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === name);
const text = () => host.querySelector(".editor-host .ProseMirror")?.textContent;
const looks = () => ws.calls.filter(({ cmd }) => cmd === "look_at_page").length;
const said = () => host.querySelector(".save-status")?.textContent;
function visibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

test("heard at once, on coming back, and by Refresh; said quietly", async () => {
  const tells: [string, () => unknown][] = [
    ["Told by the watcher.", () => emit("relievo://page-touched", "Plans.md")],
    ["Back in the app.", () => window.dispatchEvent(new FocusEvent("focus"))],
    ["Refreshed.", () => host.querySelector<HTMLElement>('[aria-label="Refresh"]')!.click()],
  ];
  for (const [line, tell] of tells) {
    await ws.writeOutside("Plans.md", `${line}\n`);
    await act(async () => void (await tell()));
    await expect.poll(text).toBe(line);
    expect(said()).toBe("Changed outside");
  }
  expect(host.querySelector(".page-messages")!.textContent).toBe("");
});

test("nothing is watched while the window is hidden, and it is looked at when it is seen again", async () => {
  try {
    await act(async () => visibility("hidden"));
    await expect.poll(() => ws.watched()).toBe(null);
    await ws.writeOutside("Plans.md", "Written meanwhile.\n");
    const before = looks();
    await new Promise((r) => setTimeout(r, 400));
    expect([looks(), text()]).toEqual([before, "One."]);
    await act(async () => visibility("visible"));
    await expect.poll(text).toBe("Written meanwhile.");
    expect(ws.watched()).toBe("Plans.md");
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
});

test("the page that is open is the one that is watched, however long it takes to let go of the last one", async () => {
  ws.delayUnwatching(200);
  await act(async () => row("Other")!.click());
  await expect.poll(() => ws.watched()).toBe("Other.md");
  await new Promise((r) => setTimeout(r, 300));
  expect(ws.watched()).toBe("Other.md");
  // (Of a page left a moment ago.)
  await act(async () => void (await emit("relievo://page-touched", "Plans.md")));
  await expect.poll(text).toBe("Other.");
});

test("a page's new icon is in the sidebar too", async () => {
  await ws.writeOutside("Plans.md", "---\nicon: 🌿\n---\nOne.\n");
  const listings = () => ws.calls.filter(({ cmd }) => cmd === "list_tree").length;
  const before = listings();
  await act(async () => void (await emit("relievo://page-touched", "Plans.md")));
  await expect.poll(listings).toBeGreaterThan(before);
});
