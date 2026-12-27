// A title changed by a slip (tester 4, finding 4), in the whole app in WebKit: ⇧⇥ in the
// text never leads into it, Escape drops what was typed there, one ⌘Z after takes the
// rename back to the byte; and F2 is the keyboard's way to the title.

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

// (Its order: and links are written as a person or another program would.)
const FILES = {
  "Поїздка.md": "---\norder:\n  - Що взяти # перше\n  - 'Квитки'\n---\n[Що взяти](Поїздка/Що%20взяти.md) і [[Що взяти|список]].\n",
  "Поїздка/Що взяти.md": "Ковдра\n\nЛіхтарик\n",
  "Поїздка/Що взяти/Аптечка.md": "[up](../Що%20взяти.md)\n",
  "Поїздка/Квитки.md": "x\n",
  "Other.md": "Other.\n",
  "Day.md": "a\n",
  "Day (2).md": '---\ntitle: "Day"\n---\nSecond.\n',
};
const PAGE = "Поїздка/Що взяти.md";

async function start(files: Record<string, string> = FILES) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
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

const row = (id: string) => host.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const field = () => host.querySelector<HTMLElement>('.page-title [role="textbox"]')!;
const text = () => host.querySelector(".ProseMirror")?.textContent ?? "";
const inText = () => host.querySelector(".ProseMirror")?.contains(document.activeElement) ?? false;
const UNDO = "{Meta>}z{/Meta}";
const REDO = "{Meta>}{Shift>}z{/Shift}{/Meta}";
const all = async () => Object.fromEntries(await Promise.all((await ws.tree()).filter((file) => file.endsWith(".md")).map(async (file) => [file, await ws.read(file)])));
const moves = () => ws.calls.filter((c) => c.cmd === "move_pages");

async function openPage(id: string, name: string) {
  const parent = id.includes("/") ? row(`${id.slice(0, id.lastIndexOf("/"))}.md`) : null;
  if (parent && !row(id)) await userEvent.click(parent.querySelector<HTMLElement>('[aria-label="Expand"]')!);
  await expect.poll(() => row(id)).not.toBeNull();
  await userEvent.click(row(id).querySelector<HTMLElement>(".row-title")!);
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
const clickText = () => userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);

test("⇧⇥ in a plain line stays in the text; what Tab put there goes", async () => {
  await start();
  await openPage(PAGE, "Що взяти");
  await clickText();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}!");
  expect(inText()).toBe(true);
  expect([title(), text()]).toEqual(["Що взяти", expect.stringContaining("!")]);
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{Tab}");
  expect(text()).toMatch(/^ {4}\S/);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Shift>}{Tab}{/Shift}");
  expect(text()).toMatch(/^\S/);
  expect(inText()).toBe(true);
  // (Saved here: a page left unsaved saves into the next test.)
  await expect.poll(() => ws.read(PAGE)).toMatch(/^Ковд?.*!/);
});

describe("a rename from the title", () => {
  /** The words the tester typed, and a click back into the text. */
  async function slip(words = "ще щось ") {
    await openPage(PAGE, "Що взяти");
    await userEvent.click(field());
    await userEvent.keyboard(`{Meta>}{ArrowLeft}{/Meta}${words}`);
    await clickText();
    await expect.poll(() => title()).toBe(`${words}Що взяти`);
    await expect.poll(async () => (await ws.tree()).includes(`Поїздка/${words}Що взяти.md`)).toBe(true);
    await expect.poll(inText).toBe(true);
  }

  test("goes with one ⌘Z, every file as it was to the byte; ⇧⌘Z makes it again", async () => {
    await start();
    const before = await all();
    await slip();
    const renamed = await all();
    expect(renamed).not.toEqual(before);
    await userEvent.keyboard(UNDO);
    await expect.poll(title).toBe("Що взяти");
    expect(await all()).toEqual(before);
    // (The title says it, in view.)
    expect(host.querySelector(".sidebar")!.textContent).not.toContain("again");
    await expect.poll(inText).toBe(true);
    // No further than that.
    await userEvent.keyboard(UNDO);
    expect(moves()).toHaveLength(2);
    await userEvent.keyboard(REDO);
    await expect.poll(title).toBe("ще щось Що взяти");
    expect(await all()).toEqual(renamed);
    await expect.poll(inText).toBe(true);
    await userEvent.keyboard(UNDO);
    await expect.poll(title).toBe("Що взяти");
    expect(await all()).toEqual(before);
    // The app's own doing, all of it: no page has a version "before it was changed outside".
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 400));
    const versions = await Promise.all(Object.keys(before).map(async (page) => (await ws.versions(page)).map(({ why }) => why)));
    expect(versions.flat().filter((why) => /outside/.test(why))).toEqual([]);
  });

  test("what was typed after it goes first, then the name", async () => {
    await start();
    const before = await all();
    await slip();
    await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta} і мапа");
    await expect.poll(() => ws.read("Поїздка/ще щось Що взяти.md")).toBe("Ковдра\n\nЛіхтарик і мапа\n");
    await userEvent.keyboard(UNDO);
    await expect.poll(text).not.toContain("мапа");
    expect(title()).toBe("ще щось Що взяти");
    for (let i = 0; i < 4 && moves().length < 2; i++) {
      await userEvent.keyboard(UNDO);
      await new Promise((r) => setTimeout(r, 80));
    }
    await expect.poll(title).toBe("Що взяти");
    await expect.poll(all).toEqual(before);
  });

  test("a page changed meanwhile keeps its change, and its links follow back", async () => {
    await start();
    await slip();
    const now = await ws.read("Поїздка.md");
    await ws.writeOutside("Поїздка.md", `${now}Ще [раз](Поїздка/%D1%89%D0%B5%20щось%20Що%20взяти.md).\n`);
    await ws.writeOutside("Other.md", "[новий](./Поїздка/ще%20щось%20Що%20взяти.md)\n");
    await userEvent.keyboard(UNDO);
    await expect.poll(title).toBe("Що взяти");
    // (What was added outside meanwhile is there.)
    expect(await ws.read("Поїздка.md")).toMatch(/Ще \[раз\]\(.*Що%20взяти\.md\)\.\n$/);
    expect(await ws.read("Other.md")).toBe("[новий](./Поїздка/Що%20взяти.md)\n");
    expect((await commands.linkReferences(ws.root)).filter((r) => r.verdict !== "ok")).toEqual([]);
  });

  test("isn't made again once something was typed after it was taken back", async () => {
    await start();
    await slip();
    await userEvent.keyboard(UNDO);
    await expect.poll(title).toBe("Що взяти");
    await expect.poll(inText).toBe(true);
    await userEvent.keyboard("x");
    await expect.poll(() => ws.read(PAGE)).toContain("x");
    await userEvent.keyboard(REDO);
    await new Promise((r) => setTimeout(r, 200));
    expect(title()).toBe("Що взяти");
    expect(moves()).toHaveLength(2);
  });

  test("a page told apart only by its file's name gets that very name back", async () => {
    await start();
    const before = await all();
    await openPage("Day (2).md", "Day");
    await userEvent.click(field());
    await userEvent.keyboard("{Meta>}{ArrowRight}{/Meta} two{Enter}");
    await expect.poll(async () => (await ws.tree()).includes("Day two.md")).toBe(true);
    await expect.poll(inText).toBe(true);
    await userEvent.keyboard(UNDO);
    await expect.poll(async () => (await ws.tree()).includes("Day (2).md")).toBe(true);
    await expect.poll(title).toBe("Day");
    expect(await all()).toEqual(before);
  });

  test("isn't taken back from another page, by a held key, or in a dialog's field", async () => {
    await start();
    await slip();
    host.querySelector(".ProseMirror")!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, repeat: true, bubbles: true, cancelable: true }));
    await openPage("Other.md", "Other");
    await clickText();
    await userEvent.keyboard(UNDO);
    await openPage("Поїздка/ще щось Що взяти.md", "ще щось Що взяти");
    await clickText();
    await userEvent.keyboard(UNDO);
    await new Promise((r) => setTimeout(r, 150));
    expect(moves()).toHaveLength(1);
  });
});

describe("F2", () => {
  test("from the text and from the open page's row takes the keyboard to the title, all of it selected", async () => {
    await start();
    await openPage("Other.md", "Other");
    for (const from of [clickText, () => userEvent.click(row("Other.md").querySelector<HTMLElement>(".row-title")!)]) {
      await from();
      await userEvent.keyboard("{F2}");
      expect(document.activeElement).toBe(field());
      expect(document.getSelection()!.toString().trim()).toBe("Other");
      await userEvent.keyboard("{Escape}");
      await expect.poll(inText).toBe(true);
    }
    // Pressed again in it: ready to be typed over once more.
    await userEvent.keyboard("{F2}{ArrowRight}{F2}Renamed{Enter}");
    await expect.poll(title).toBe("Renamed");
    await expect.poll(async () => (await ws.tree()).includes("Renamed.md")).toBe(true);
  });

  test("on another page's row asks for that page's name", async () => {
    await start();
    await openPage("Other.md", "Other");
    await userEvent.keyboard("{Meta>}1{/Meta}");
    await expect.poll(() => document.activeElement?.closest("[data-row-id]")).not.toBeNull();
    row("Day.md").focus();
    await userEvent.keyboard("{F2}");
    await expect.poll(() => host.querySelector('[role="dialog"]')?.textContent).toContain("Rename “Day”");
    await userEvent.keyboard("{Escape}");
  });
});
