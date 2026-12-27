// A page's icon by its title, picked, changed and taken off (ui/IconDialog.tsx,
// lib/pageIconPlan.ts), and its properties shown by kind (ui/Properties.tsx), in
// the whole app in WebKit.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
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

const BAKERY = `---
# who pays
status: в роботі
icon: "🥐"   # the owner's choice
since: 2026-03-16
active: true
rate: 120
tags: [меню,  вивіска]
contact:
  name: Маркіян
notes:
---
The bakery.
`;

async function start(files: Record<string, string>, open: string) {
  ws = await createTestWorkspace(files);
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

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === name)!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
async function openRow(name: string) {
  await userEvent.click(row(name).querySelector<HTMLElement>(".row-title")!);
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
const icon = () => host.querySelector<HTMLElement>(".page-icon");
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string, scope: ParentNode = host) => Array.from(scope.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent === label || b.getAttribute("aria-label") === label)!;

describe("the icon", () => {
  test("changed by its button: only its value changes in the file, and the page stays as it is", async () => {
    await start({ "Bakery.md": BAKERY }, "Bakery");
    expect(icon()?.textContent).toBe("🥐");
    // Words not saved yet, and the caret, are still there after it.
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("New: ");
    const editor = host.querySelector(".ProseMirror");
    await userEvent.click(icon()!);
    await expect.poll(dialog).not.toBeNull();
    await userEvent.click(button("🎯", dialog()!));
    await expect.poll(dialog).toBeNull();
    await expect.poll(() => icon()?.textContent).toBe("🎯");
    expect(host.querySelector(".ProseMirror")).toBe(editor);
    await expect.poll(() => row("Bakery").querySelector(".row-icon")?.textContent).toBe("🎯");
    const words = host.querySelector(".ProseMirror")!.textContent;
    await expect.poll(() => ws.read("Bakery.md")).toBe(BAKERY.replace("🥐", "🎯").replace("The bakery.", words!));
    expect(words).toContain("New: ");
  });

  test("added to a page without properties, beside its title; taken off again, the file is as it was", async () => {
    await start({ "Plain.md": "Plain.\n" }, "Plain");
    await userEvent.click(button("Add an icon"));
    await expect.poll(dialog).not.toBeNull();
    // Typed, as from the Mac's own panel.
    expect(document.activeElement).toBe(dialog()!.querySelector("input"));
    await userEvent.fill(dialog()!.querySelector("input")!, "🇺🇦");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => icon()?.textContent).toBe("🇺🇦");
    expect(await ws.read("Plain.md")).toBe('---\nicon: "🇺🇦"\n---\nPlain.\n');
    await userEvent.click(icon()!);
    await expect.poll(dialog).not.toBeNull();
    await userEvent.click(button("No icon", dialog()!));
    await expect.poll(() => icon()?.classList.contains("none")).toBe(true);
    expect(await ws.read("Plain.md")).toBe("Plain.\n");
  });

  test("from a row's menu, of a page that isn't open", async () => {
    await start({ "Plain.md": "Plain.\n", "Other.md": "Other.\n" }, "Plain");
    await userEvent.click(row("Other").querySelector<HTMLElement>(".row-menu")!);
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Icon…")!);
    await expect.poll(dialog).not.toBeNull();
    await userEvent.keyboard("{ArrowDown}{ArrowRight}{Enter}");
    await expect.poll(() => row("Other").querySelector(".row-icon")?.textContent).toBe("📒");
    expect(title()).toBe("Plain");
  });

  test("what isn't an emoji is refused, and Cancel changes nothing", async () => {
    await start({ "Plain.md": "Plain.\n" }, "Plain");
    await userEvent.click(button("Add an icon"));
    await expect.poll(dialog).not.toBeNull();
    await userEvent.keyboard("star{Enter}");
    await expect.poll(() => dialog()?.textContent).toContain("An icon is an emoji, up to three of them.");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("Plain.md")).toBe("Plain.\n");
  });

  test.each<[string, Record<string, string>]>([
    ["properties the app can't read", { "P.md": "---\na: [\n---\nText.\n" }],
    ["another program's front matter", { "P.md": '+++\ntitle = "x"\n+++\nText.\n' }],
    ["a read-only notebook", { "P.md": BAKERY, ".notebook-app/format.json": '{"format": "99.0"}' }],
  ])("%s: no button offers to change it", async (_, files) => {
    await start(files, "P");
    await userEvent.click(host.querySelector<HTMLElement>(".properties summary")!);
    expect([button("Add an icon"), button("Change the icon"), button("Change…")]).toEqual([undefined, undefined, undefined]);
    expect(await ws.read("P.md")).toBe(files["P.md"]);
  });
});

describe("the properties", () => {
  test("each by its kind; one that can't be a row's value is shown as written, and nothing but the icon looks as if it could be changed", async () => {
    await start({ "Bakery.md": BAKERY }, "Bakery");
    await userEvent.click(host.querySelector<HTMLElement>(".properties summary")!);
    const shown = Array.from(host.querySelectorAll<HTMLElement>(".properties dl > div"), (el) => [el.querySelector("dt")!.textContent, el.dataset.kind, el.querySelector("dd")!.textContent]);
    const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(2026, 2, 16));
    expect(shown).toEqual([
      ["status", "text", "в роботі"],
      ["icon", "text", "🥐Change…"],
      ["since", "date", day],
      ["active", "yesno", "Yes"],
      ["rate", "number", "120"],
      ["tags", "list", "менювивіска"],
      ["contact", "source", "name: Маркіян"],
      ["notes", "empty", "empty"],
    ]);
    expect(host.querySelectorAll(".properties :is(input, select, textarea, [contenteditable], [role])")).toHaveLength(0);
    expect(Array.from(host.querySelectorAll(".properties button"), (b) => b.textContent)).toEqual(["Change…"]);
    expect(await ws.read("Bakery.md")).toBe(BAKERY);
  });

  test("a day no calendar has is shown as written, and the page opens", async () => {
    await start({ "P.md": "---\ndue: 2026-02-30\nyear0: 0000-01-01\nlate: 9999-12-31 23:59:59\n---\nText.\n" }, "P");
    expect(host.querySelector(".ProseMirror")?.textContent).toBe("Text.");
    expect(host.querySelector('[data-kind="text"] dd')?.textContent).toBe("2026-02-30");
  });

  test("those the app can't read are shown as they are, and it says why", async () => {
    await start({ "P.md": "---\na: [\n---\nText.\n" }, "P");
    await userEvent.click(host.querySelector<HTMLElement>(".properties summary")!);
    expect(host.querySelector(".properties pre")?.textContent).toBe("a: [");
    expect(host.querySelector(".properties")?.textContent).toContain("leaves them alone");
  });
});
