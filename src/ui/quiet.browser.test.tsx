// An app nobody touches does nothing: no timer of its own, no frame asked for, no
// question to Rust, no animation, nothing written. What a Mac pays for it then is
// WebKit's own (the caret's blinking). Measured in the real window by
// test/perf/weight.mjs; here is what would bring the cost back.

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

/** Everything that was asked to run later, and each run of an interval, by where it was asked from. */
const asked: string[] = [];
const real = { setTimeout: window.setTimeout, setInterval: window.setInterval, requestAnimationFrame: window.requestAnimationFrame };
const rest = (ms: number) => new Promise((r) => real.setTimeout.call(window, r, ms));

beforeEach(async () => {
  ws = await createTestWorkspace({
    "Day.md": "Morning.\n\n- [ ] Buy milk\n\n> [!card|blue]+ A card\n> with a line\n\n[Plans](Plans.md)\n\n```js\nconst a = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n",
    "Plans.md": "Plans.\n",
  });
  for (const name of ["setTimeout", "setInterval", "requestAnimationFrame"] as const) {
    (window as unknown as Record<string, unknown>)[name] = (work: (...given: unknown[]) => void, ...args: unknown[]) => {
      const from = `${name} ${new Error().stack?.split("\n").slice(1, 4).join(" < ")}`;
      asked.push(from);
      // (An interval is asked for once, and runs again and again.)
      const again = name === "setInterval" ? (...given: unknown[]) => (asked.push(from), work(...given)) : work;
      return (real[name] as (...a: unknown[]) => number).call(window, again, ...args);
    };
  }
});
afterEach(async () => {
  Object.assign(window, real);
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

test("with a page open and the caret in it, nothing runs, nothing is asked and nothing is written", async () => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  const row = () => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === "Day");
  await expect.poll(row).toBeTruthy();
  await userEvent.click(row()!);
  await expect.poll(() => host.querySelector(".ProseMirror")?.textContent).toContain("Morning.");
  await userEvent.click(host.querySelector(".ProseMirror p")!);
  await userEvent.keyboard("!");
  await expect.poll(() => ws.read("Day.md")).toContain("!");
  // What was begun by that ends: the last look at the page's contents, the copies.
  await act(() => rest(4000));

  asked.length = 0;
  const calls = ws.calls.length;
  await rest(5000);
  expect(asked).toEqual([]);
  expect(ws.calls.slice(calls).map((c) => c.cmd)).toEqual([]);
  expect(document.getAnimations().filter((a) => a.playState === "running")).toEqual([]);
});
