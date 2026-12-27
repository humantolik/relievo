// The list of shortcuts (⌘?), the size of the text (⌘+, ⌘−, ⌘0) and Copy as Markdown
// (⇧⌘C), by key, by menu and from ⌘K, in the whole app in WebKit.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, page as browserPage, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { listedName, shortcutGroups, TYPED } from "../lib/shortcuts";
import { TEXT_SIZES } from "../lib/textSize";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const PAGE = `Words of a page.

# One

## A longer heading of the second level that goes over the line

- [ ] a task with [a link](./Other.md)
  - nested

| Column one | Column two | Column three |
| --- | --- | --- |
| some words here | more words here | and here as well |

> [!card|blue]+ A card
> with text

> [!columns]
>
> > [!col]
> > Left side
>
> > [!col]
> > Right side

\`\`\`js
let code = 1;
\`\`\`
`;
const FILES = { "Home.md": PAGE, "Other.md": "Other.\n", "Empty.md": "" };

async function start(prepare?: (ws: TestWorkspace) => void) {
  ws ??= await createTestWorkspace(FILES);
  prepare?.(ws);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}
beforeEach(async () => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  ws = await createTestWorkspace(FILES);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  await browserPage.viewport(1280, 860);
});

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const size = () => parseFloat(getComputedStyle(host.querySelector(".ProseMirror p")!).fontSize);
const menu = (id: string) => act(async () => void (await emit(MENU_EVENT, id)));
/** Long enough for the next one, by another way, not to be the same press (oncePerPress). */
const another = () => new Promise((r) => setTimeout(r, 450));
const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));
async function openPage(name: string) {
  await userEvent.click(row(name));
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
/** A key as a keyboard sends it: Playwright types no ⌘+. */
const press = (init: KeyboardEventInit) =>
  act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
async function fromSearch(typed: string, title: string) {
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await userEvent.keyboard(typed);
  await expect.poll(() => host.querySelector('.search-row[aria-selected="true"]')?.textContent).toBe(title);
  await userEvent.keyboard("{Enter}");
  await settle();
}

describe("the list of shortcuts", () => {
  test("opens by key, by the Help menu and from ⌘K, and has every shortcut of the table with its key", async () => {
    await start();
    await openPage("Home");
    for (const open of [() => press({ key: "?", code: "Slash", metaKey: true, shiftKey: true }), () => menu("shortcuts"), () => fromSearch("клавіші", "Keyboard Shortcuts")]) {
      await open();
      await expect.poll(() => dialog()?.textContent).toContain("Keyboard shortcuts");
      const rows = Array.from(dialog()!.querySelectorAll("dt"), (dt) => [dt.textContent, dt.nextElementSibling!.querySelector("kbd")!.textContent]);
      expect(rows).toEqual([...shortcutGroups().flatMap(({ shortcuts }) => shortcuts.map(({ id, does }) => [does, listedName(id)])), ...TYPED.map(({ keys, does }) => [does, keys.trim()])]);
      await userEvent.keyboard("{Escape}");
      await expect.poll(dialog).toBeNull();
      await another();
    }
    // Everything in it can be seen in a narrow window too.
    await browserPage.viewport(700, 500);
    await menu("shortcuts");
    const [box, groups] = [dialog()!.getBoundingClientRect(), dialog()!.querySelector(".shortcut-groups")!];
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(500);
    expect(groups.scrollWidth).toBeLessThanOrEqual(groups.clientWidth);
    await userEvent.keyboard("{Escape}");
  });

  test.each([
    ["[[[[", () => host.querySelector(".page-picker:not([hidden])")],
    ["/", () => document.querySelector('.milkdown-slash-menu[data-show="true"]')],
    ["[[] ", () => host.querySelector('.ProseMirror [data-item-type="task"], .ProseMirror .label-wrapper .unchecked')],
    ["- ", () => host.querySelector(".ProseMirror ul")],
    ["1. ", () => host.querySelector(".ProseMirror ol")],
    ["# ", () => host.querySelector(".ProseMirror h1")],
    ["> ", () => host.querySelector(".ProseMirror blockquote")],
    ["``` ", () => host.querySelector(".ProseMirror .milkdown-code-block, .ProseMirror pre")],
    ["---", () => host.querySelector(".ProseMirror hr, .ProseMirror .milkdown-hr")],
  ])("what it says of typing holds: %s", async (keys, made) => {
    await start();
    await openPage("Empty");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard(keys);
    await expect.poll(made).not.toBeNull();
    // (Only these are in it.)
    expect(TYPED.map(({ keys }) => keys)).toContain(keys.replace(/\[\[/g, "["));
    await userEvent.keyboard("{Escape}");
    await new Promise((r) => setTimeout(r, 700));
  });
});

describe("the size of the text", () => {
  test("⌘+, ⌘− and ⌘0, on every page, kept in the settings and there at the next start", async () => {
    await start();
    await openPage("Home");
    const [normal, title] = [size(), host.querySelector<HTMLElement>(".page-title")!.getBoundingClientRect().height];
    expect(normal).toBe(16);
    await press({ key: "=", code: "Equal", metaKey: true });
    await press({ key: "+", code: "Equal", metaKey: true, shiftKey: true });
    await expect.poll(size).toBe(18);
    expect(host.querySelector<HTMLElement>(".page-title")!.getBoundingClientRect().height).toBeGreaterThan(title);
    // The window's own words stay.
    expect(getComputedStyle(row("Home")).fontSize).toBe("13px");
    await openPage("Other");
    expect(size()).toBe(18);
    await expect.poll(() => ws.textSizeKept()).toBe(18);
    await act(async () => root.unmount());
    expect(document.documentElement.style.getPropertyValue("--size-text")).toBe("");
    await start();
    await openPage("Home");
    expect(size()).toBe(18);
    await press({ key: "-", code: "Minus", metaKey: true });
    await expect.poll(size).toBe(17);
    await press({ key: "0", code: "Digit0", metaKey: true });
    await expect.poll(size).toBe(16);
    await expect.poll(() => ws.textSizeKept()).toBeNull();
  });

  test("by the View menu and from ⌘K; it stops at both ends; Settings shows it", async () => {
    await start();
    await openPage("Home");
    for (let i = 0; i < 12; i++) await menu("text-larger");
    await expect.poll(size).toBe(TEXT_SIZES.at(-1));
    for (let i = 0; i < 12; i++) await menu("text-smaller");
    await expect.poll(size).toBe(TEXT_SIZES[0]);
    await fromSearch("звичайний розмір", "Normal Text Size");
    await expect.poll(size).toBe(16);
    await menu("settings");
    const button = (name: string) => Array.from(dialog()!.querySelectorAll("button")).find((el) => el.textContent === name)!;
    expect(button("Normal").disabled).toBe(true);
    await userEvent.click(button("Larger"));
    await expect.poll(size).toBe(17);
    expect(dialog()!.querySelector("output")!.textContent).toBe("17 px");
    await userEvent.keyboard("{Escape}");
  });

  test("a size the app doesn't know is the normal one, and one that can't be kept is shown and said", async () => {
    await start((ws) => ws.keepTextSize("huge"));
    await openPage("Home");
    expect(size()).toBe(16);
    ws.failLooks(1);
    await menu("text-larger");
    await expect.poll(size).toBe(17);
    await expect.poll(() => host.textContent).toContain("The choice couldn't be kept");
  });

  test.each(["raised", "plain", "colour"])("at the largest size a page still works in a window of 700 px, in the look %s", async (look) => {
    await start((ws) => {
      ws.keepTextSize(TEXT_SIZES.at(-1));
      ws.keepLook(look);
    });
    await openPage("Home");
    await browserPage.viewport(700, 800);
    await settle();
    expect(size()).toBe(24);
    const pane = host.querySelector<HTMLElement>(".editor-pane")!;
    expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth);
    const editor = host.querySelector(".ProseMirror")!.getBoundingClientRect();
    for (const el of host.querySelectorAll<HTMLElement>(".ProseMirror :is(h1, h2, p, td, th, .callout, .label-wrapper)")) {
      if (!el.checkVisibility() || el.closest(".milkdown-code-block")) continue;
      const box = el.getBoundingClientRect();
      expect(box.right, el.outerHTML.slice(0, 80)).toBeLessThanOrEqual(editor.right + 1);
    }
    // A box and a bullet stand on their line's middle.
    const label = host.querySelector<HTMLElement>(".ProseMirror .label-wrapper")!.getBoundingClientRect();
    const line = document.createRange();
    line.selectNodeContents(host.querySelector(".ProseMirror li p")!);
    const text = line.getClientRects()[0];
    expect(Math.abs((label.top + label.bottom) / 2 - (text.top + text.bottom) / 2)).toBeLessThan(4);
  });
});

describe("Copy as Markdown", () => {
  test("by ⇧⌘C what is selected, by the Edit menu the same, from ⌘K the page", async () => {
    await start();
    await openPage("Home");
    await userEvent.dblClick(host.querySelector<HTMLElement>(".ProseMirror p")!, { position: { x: 12, y: 10 } });
    await userEvent.keyboard("{Meta>}{Shift>}c{/Shift}{/Meta}");
    await expect.poll(() => ws.copiedText()).toBe("Words");
    expect(host.textContent).not.toContain("copied as Markdown");
    await userEvent.keyboard("{ArrowRight}");
    await another();
    await menu("copy-markdown");
    await expect.poll(() => ws.copiedText()).toBe(PAGE);
    await expect.poll(() => host.textContent).toContain("The whole page is copied as Markdown.");
    await openPage("Other");
    await fromSearch("copy as markdown", "Copy as Markdown");
    await expect.poll(() => ws.copiedText()).toBe("Other.\n");
    expect(ws.writes()).toEqual([]);
  });
});

describe("Print…", () => {
  const printed = () => ws.calls.filter(({ cmd }) => cmd === "print_page").map(({ args }) => args.title);

  test("by ⌘P, from the File menu and from ⌘K: the open page, by its name; with none open it says so", async () => {
    await start();
    await menu("print");
    await expect.poll(() => dialog()?.textContent).toContain("Open a page first");
    expect(printed()).toEqual([]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    await openPage("Home");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await another();
    await userEvent.keyboard("{Meta>}p{/Meta}");
    await expect.poll(printed).toEqual(["Home"]);
    await another();
    await menu("print");
    await expect.poll(printed).toEqual(["Home", "Home"]);
    await openPage("Other");
    await fromSearch("друк", "Print “Other”…");
    await expect.poll(printed).toEqual(["Home", "Home", "Other"]);
    expect(ws.writes()).toEqual([]);
  });

  test("on the paper: old notes' lines; no sign of what agents propose, no box as high as the window", async () => {
    await ws.writeOutside("Old.md", "One line\nand the next.\n\n> [!card]\n> Text right below\n> the marker.\n");
    await ws.propose({ page: "Old.md", why: "A word.", text: "Other.\n" });
    await start();
    await openPage("Old");
    await expect.poll(() => host.querySelector(".page-sign")).toBeTruthy();
    await commands.emulateMedia({ colorScheme: "light", media: "print" });
    try {
      const shown = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector)).filter((el) => el.checkVisibility() && el.getBoundingClientRect().height > 0);
      expect(shown(".proposals-sign, .sidebar, .twin-mark")).toEqual([]);
      expect(getComputedStyle(host.querySelector(".pane-room")!).display).toBe("block");
      expect(shown(".ProseMirror p").map((el) => el.innerText.trim()).filter(Boolean)).toEqual(["One line\nand the next.", "Text right below\nthe marker."]);
    } finally {
      await commands.emulateMedia({ colorScheme: null, media: null });
    }
  });
});
