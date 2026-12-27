// What a person adds is where they can see it, in the whole app, whose pane
// scrolls (tester 1, findings 7 and 8).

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

/** 480 × 640, drawn a moment after it is asked for, as any file is. */
const TALL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640"><rect width="480" height="640" fill="#abc"/></svg>')}`;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  ws = await createTestWorkspace({ "Long.md": Array.from({ length: 30 }, (_, i) => `Line ${i + 1}.\n`).join("\n") });
  (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: () => string } }).__TAURI_INTERNALS__.convertFileSrc = () => TALL;
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
  await userEvent.click(host.querySelector(".row-title")!);
  await expect.poll(() => lines().length).toBeGreaterThan(29);
  await userEvent.click(lines()[0]);
  await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}");
});

afterEach(async () => {
  // The page outlives the unmounted app, and would save into the next test's folder.
  await expect.poll(() => host.querySelector(".save-status")?.textContent, { timeout: 5000 }).not.toMatch(/Edited|Saving/);
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
const editor = () => host.querySelector<HTMLElement>(".ProseMirror")!;
const lines = () => Array.from(editor()?.querySelectorAll<HTMLElement>(":scope > p") ?? []);
const line = (text: string) => lines().find((el) => el.textContent === text)!.getBoundingClientRect();
const bottom = () => pane().getBoundingClientRect().bottom;

test("the line being written at the end of a page keeps room under it", async () => {
  for (let i = 0; i < 4; i++) await userEvent.keyboard(`{Enter}more ${i}`);
  expect(bottom() - line("more 3").bottom).toBeGreaterThan(60);
});

test("a pasted picture is in view, and so is what is typed under it", async () => {
  await userEvent.keyboard("{Enter}");
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array([137])], "tall.png", { type: "image/png" }));
  editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  await expect.poll(() => editor().querySelector<HTMLImageElement>(".milkdown-image-block img")?.naturalHeight).toBe(640);
  await new Promise((r) => setTimeout(r, 200));
  const picture = editor().querySelector(".milkdown-image-block")!.getBoundingClientRect();
  expect(picture.height).toBeGreaterThan(300);
  expect(picture.bottom).toBeLessThan(bottom());
  await userEvent.keyboard("under it");
  expect(line("under it").top).toBeGreaterThanOrEqual(editor().querySelector(".milkdown-image-block")!.getBoundingClientRect().bottom);
  expect(line("under it").bottom).toBeLessThan(bottom());
});

test("a table from the / menu is in view, the whole of it", async () => {
  await userEvent.keyboard("{Enter}/table");
  await expect.poll(() => host.querySelector<HTMLElement>(".milkdown-slash-menu")?.dataset.show).toBe("true");
  await new Promise((r) => setTimeout(r, 50));
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => editor().querySelectorAll("tr").length).toBe(3);
  await new Promise((r) => setTimeout(r, 100));
  expect(bottom() - editor().querySelector(".milkdown-table-block")!.getBoundingClientRect().bottom).toBeGreaterThan(30);
});

test("a picture let go below the page's text is added at its end", async () => {
  const box = pane().getBoundingClientRect();
  pane().scrollTop = pane().scrollHeight;
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array([137])], "tall.png", { type: "image/png" }));
  // (Beside the text: the room below it is the editor's own.)
  const at = { clientX: box.left + 16, clientY: box.bottom - 10 };
  const under = document.elementFromPoint(at.clientX, at.clientY)!;
  expect(editor().contains(under), "the editor isn't under the mouse there").toBe(false);
  const over = new DragEvent("dragover", { ...at, dataTransfer: data, bubbles: true, cancelable: true });
  under.dispatchEvent(over);
  expect(over.defaultPrevented).toBe(true);
  under.dispatchEvent(new DragEvent("drop", { ...at, dataTransfer: data, bubbles: true, cancelable: true }));
  await expect.poll(() => ws.read("Long.md"), { timeout: 4000 }).toMatch(/Line 30\.\n\n!\[\]\(\.\/Long\/_assets\/tall\.png\)\n$/);
});
