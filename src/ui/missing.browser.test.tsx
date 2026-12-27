// What leads nowhere (editor/missingLinks.ts, PageManager, editor/images.ts), in
// the whole app in WebKit: a link to a page that doesn't exist looks different and
// offers to make it, and a picture whose file is gone says so.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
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

const HOME = "A [good one](./Other.md), [a new one](./Ideas/Own%20project.md), **[[Next step]]**, [[Other]], [web](https://example.com/x.md) and ![[gone.png]].\n";

async function start(files: Record<string, string>, open: string) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => row(open)).toBeDefined();
  await userEvent.click(row(open));
  await expect.poll(title).toBe(open);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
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
const missing = () => Array.from(host.querySelectorAll(".ProseMirror .missing-link")).map((el) => el.textContent);
const link = (text: string) => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror :is(a, .wikilink)")).find((el) => el.textContent === text)!;
const note = () => host.querySelector(".page-note .banner-note")?.textContent ?? null;
const action = () => host.querySelector<HTMLElement>(".page-note .note-action");
const writes = () => ws.calls.filter((c) => c.cmd === "write_page");
const listAgain = () => window.dispatchEvent(new Event("focus"));

describe("a link that leads nowhere", () => {
  test("looks different from one that works, by more than its colour; nothing is written", async () => {
    await start({ "Home.md": HOME, "Other.md": "Other.\n" }, "Home");
    await expect.poll(missing).toEqual(["a new one", "Next step", "gone.png"]);
    const [bad, good] = [getComputedStyle(link("a new one")), getComputedStyle(link("good one"))];
    expect(bad.color).not.toBe(good.color);
    expect([bad.textDecorationLine, bad.textDecorationStyle]).toEqual(["underline", "dotted"]);
    expect(good.textDecorationStyle === "dotted" && good.textDecorationLine === "underline").toBe(false);
    expect(getComputedStyle(link("Next step")).textDecorationStyle).toBe("dotted");
    expect(writes()).toEqual([]);
  });

  test("a click offers to make it: right where the link leads, open, with the caret in it", async () => {
    await start({ "Home.md": HOME, "Other.md": "Other.\n" }, "Home");
    await userEvent.click(link("a new one"));
    await expect.poll(note).toBe("There is no page “Ideas/Own project” in this notebook.");
    expect(action()?.textContent).toBe("Create it");
    expect((await ws.tree()).sort()).toEqual(["Home.md", "Other.md"]);
    await userEvent.click(action()!);
    await expect.poll(title).toBe("Own project");
    await expect.poll(() => host.querySelector(".ProseMirror")?.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("First words.");
    await expect.poll(() => ws.read("Ideas/Own project.md")).toBe("First words.\n");
    // The link's bytes are as they were, and it works now.
    expect(await ws.read("Home.md")).toBe(HOME);
    expect((await commands.linkReferences(ws.root)).filter((r) => r.written.includes("Own")).map((r) => r.verdict)).toEqual(["ok"]);
    await userEvent.click(row("Home"));
    await expect.poll(missing).toEqual(["Next step", "gone.png"]);
  });

  // A page that starts with a heading moved up by 12 px at the first press on it: the
  // release was beside the link, which then neither opened nor said anything.
  test("the first click on a page that starts with a heading is on the link too", async () => {
    await start({ "Home.md": "## Monday\n\nSee [[Next step]] first.\n" }, "Home");
    const top = () => host.querySelector(".ProseMirror h2")!.getBoundingClientRect().top;
    const before = top();
    const box = link("Next step").getBoundingClientRect();
    await commands.mouse("move", box.left + 10, box.bottom - 3);
    await commands.mouse("down");
    await new Promise((r) => setTimeout(r, 60));
    await commands.mouse("up");
    await expect.poll(note).toContain("“Next step”");
    // (The note itself stands above the text, and pushes it down.)
    await userEvent.click(host.querySelector<HTMLElement>('.page-note [aria-label="Dismiss"]')!);
    expect(top()).toBe(before);
  });

  test("made by another program meanwhile, it looks right again at the next listing; typed links too", async () => {
    await start({ "Home.md": "[[Next step]]  and more\n", "Other.md": "x\n" }, "Home");
    await expect.poll(missing).toEqual(["Next step"]);
    await ws.writeOutside("Next step.md", "there\n");
    listAgain();
    await expect.poll(missing).toEqual([]);
    const text = host.querySelector<HTMLElement>(".ProseMirror p")!;
    await userEvent.click(text, { position: { x: text.getBoundingClientRect().width - 3, y: 10 } });
    await userEvent.keyboard(" [[[[Nope]]");
    await expect.poll(missing).toEqual(["Nope"]);
    await expect.poll(() => ws.read("Home.md")).toContain("[[Nope]]");
  });

  test("a page in the Trash is offered back instead", async () => {
    await start({ "Home.md": HOME, ".trash/2026-01-02 03.04.05 deleted/Ideas/Own project.md": "It was here.\n" }, "Home");
    await userEvent.click(link("a new one"));
    await expect.poll(() => action()?.textContent).toBe("Restore it from the Trash");
    await userEvent.click(action()!);
    await expect.poll(() => ws.read("Ideas/Own project.md").catch(() => null)).toBe("It was here.\n");
    await expect.poll(missing).not.toContain("a new one");
  });

  test("nothing is offered for a file, nor in a read-only notebook", async () => {
    await start({ "Home.md": "[the pdf](./Report.pdf) and [a page](./New.md) here\n", ".notebook-app/format.json": '{"format": "99.0"}' }, "Home");
    await userEvent.click(link("the pdf"));
    await expect.poll(note).toBe("There is no file “Report.pdf” in this notebook.");
    expect(action()).toBeNull();
    await userEvent.click(link("a page"));
    await expect.poll(note).toBe("There is no page “New” in this notebook.");
    expect(action()).toBeNull();
  });
});

describe("a picture whose file isn't there", () => {
  const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const says = () => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror [data-missing-picture]")).map((el) => el.dataset.missingPicture);

  test("says so with its name, where it would be; one that is there doesn't, and nothing is written", async () => {
    await start({ "Pic.md": `![A cat](./Pic/_assets/%D0%BA%D1%96%D1%82.png)\n\n![](${PIXEL})\n\nText with ![](gone%20one.png) inside.\n` }, "Pic");
    await expect.poll(says).toEqual(["The picture “кіт.png” isn't there", "The picture “gone one.png” isn't there"]);
    const box = host.querySelector<HTMLElement>(".milkdown-image-block[data-missing-picture]")!;
    expect(box.getAttribute("aria-label")).toBe("The picture “кіт.png” isn't there");
    expect(getComputedStyle(box.querySelector(".image-wrapper")!, "::before").content).toContain("кіт.png");
    expect(box.getBoundingClientRect().height).toBeGreaterThan(40);
    // Its caption is still there to read.
    expect(host.querySelector<HTMLInputElement>(".caption-input")?.value).toBe("A cat");
    expect(writes()).toEqual([]);
  });
});
