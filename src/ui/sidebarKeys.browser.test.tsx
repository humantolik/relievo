// The sidebar by keyboard, what it shows of a page (its icon), and which rows come
// into view (ui/Sidebar.tsx), in the whole app in WebKit with real keys.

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

const FILES = {
  "Alpha.md": "Alpha text.\n",
  "Beta.md": "Beta text.\n",
  "Beta/Inside.md": "Inside.\n",
  "Beta/Other.md": "Other.\n",
  "Gamma.md": "Gamma.\n",
  "Loose/In.md": "In.\n",
};

async function start(files: Record<string, string> = FILES, height = "700px") {
  ws = await createTestWorkspace(files);
  host.style.height = height;
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === name)!;
/** The row that has the keyboard. */
const at = () => document.activeElement?.closest(".tree-row")?.querySelector(".row-title")?.textContent ?? null;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const inText = () => host.querySelector(".ProseMirror")?.contains(document.activeElement) ?? false;
const dialogTitle = () => host.querySelector(".dialog-title")?.textContent ?? null;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));
const command = (init: KeyboardEventInit) => act(async () => void (document.activeElement ?? window).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
const openRow = async (name: string) => {
  await userEvent.click(row(name).querySelector<HTMLElement>(".row-title")!);
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror p")).not.toBeNull();
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
};
const inView = (name: string) => {
  const [box, tree] = [row(name).getBoundingClientRect(), host.querySelector(".tree")!.getBoundingClientRect()];
  return box.top >= tree.top - 1 && box.bottom <= tree.bottom + 1;
};

describe("the arrows", () => {
  test("go from row to row, open and close a branch, and into it and out", async () => {
    await start();
    await openRow("Alpha");
    // The row clicked has the keyboard.
    expect(at()).toBe("Alpha");
    const walk = async (keys: string) => {
      await userEvent.keyboard(keys);
      await settle();
      return at();
    };
    expect(await walk("{ArrowDown}")).toBe("Beta");
    expect(rowTitles()).not.toContain("Inside");
    expect(await walk("{ArrowRight}")).toBe("Beta");
    expect(rowTitles()).toContain("Inside");
    expect(await walk("{ArrowRight}")).toBe("Inside");
    expect(await walk("{ArrowDown}{ArrowDown}")).toBe("Gamma");
    expect(await walk("{ArrowUp}")).toBe("Other");
    expect(await walk("{ArrowLeft}")).toBe("Beta");
    expect(await walk("{ArrowLeft}")).toBe("Beta");
    expect(rowTitles()).not.toContain("Inside");
    expect(await walk("{End}")).toBe("Loose");
    expect(await walk("{ArrowDown}")).toBe("Loose");
    expect(await walk("{Home}")).toBe("Alpha");
    // None of it opened anything.
    expect(title()).toBe("Alpha");
  });

  test("one row at a time is where Tab stops, with its name, level and state for VoiceOver", async () => {
    await start();
    await openRow("Beta");
    const items = Array.from(host.querySelectorAll('[role="tree"] [role="treeitem"]'));
    expect(items.filter((el) => (el as HTMLElement).tabIndex === 0).map((el) => el.getAttribute("aria-label"))).toEqual(["Beta"]);
    expect(host.querySelectorAll('.tree button[tabindex="0"], .tree button:not([tabindex])')).toHaveLength(0);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    const inside = row("Inside");
    expect([inside.getAttribute("aria-level"), inside.getAttribute("aria-selected"), inside.getAttribute("aria-expanded")]).toEqual(["2", "false", null]);
    expect([row("Beta").getAttribute("aria-selected"), row("Beta").getAttribute("aria-expanded")]).toEqual(["true", "true"]);
  });
});

describe("keys on a row", () => {
  test("Enter opens the page and goes on in its text; Space opens it and stays", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.keyboard("{ArrowDown} ");
    await expect.poll(title).toBe("Beta");
    await settle();
    expect(at()).toBe("Beta");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.poll(title).toBe("Gamma");
    await expect.poll(inText).toBe(true);
    await userEvent.keyboard("Hi. ");
    await expect.poll(() => ws.read("Gamma.md")).toBe("Hi. Gamma.\n");
  });

  test("Enter on a folder without a page opens its branch", async () => {
    await start();
    await openRow("Gamma");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(rowTitles()).toContain("In");
    expect(title()).toBe("Gamma");
  });

  test("⌘1 brings the keyboard to the open page's row, also from the text and with the sidebar hidden; Escape gives it back", async () => {
    await start();
    await openRow("Gamma");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Hide sidebar"]')!);
    expect(inText()).toBe(true);
    await command({ key: "1", code: "Digit1", metaKey: true });
    expect(at()).toBe("Gamma");
    await userEvent.keyboard("{Escape}");
    expect(inText()).toBe(true);
  });

  test("F2 renames, and the keyboard is at the renamed row", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.keyboard("{ArrowDown}{F2}");
    await expect.poll(dialogTitle).toBe("Rename “Beta”");
    await userEvent.keyboard("Zeta{Enter}");
    await expect.poll(rowTitles).toEqual(["Alpha", "Gamma", "Loose", "Zeta"]);
    await expect.poll(at).toBe("Zeta");
    await userEvent.keyboard("{ArrowUp}");
    expect(at()).toBe("Loose");
  });

  test("⌘⌫ moves a page to the Trash, asking where Move to Trash asks, and the keyboard goes to the next row", async () => {
    await start();
    await openRow("Alpha");
    await command({ key: "Backspace", code: "Backspace", metaKey: true });
    await expect.poll(rowTitles).toEqual(["Beta", "Gamma", "Loose"]);
    await expect.poll(at).toBe("Beta");
    // With subpages it asks first.
    await command({ key: "Backspace", code: "Backspace", metaKey: true });
    await expect.poll(dialogTitle).toContain("“Beta”");
    await userEvent.keyboard("{Enter}");
    await expect.poll(rowTitles).toEqual(["Gamma", "Loose"]);
    await expect.poll(at).toBe("Gamma");
    expect((await ws.tree()).filter((f) => !f.startsWith(".trash/")).sort()).toEqual(["Gamma.md", "Loose/In.md"]);
  });

  test("⌘⌫ in the page's text is the text's", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await command({ key: "Backspace", code: "Backspace", metaKey: true });
    await settle();
    expect(rowTitles()).toContain("Alpha");
    expect(ws.calls.some((c) => c.cmd === "move_to_trash")).toBe(false);
  });

  test("⌃⏎ opens the row's menu, which says the shortcuts; Escape comes back to the row", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    const items = () => Array.from(host.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items().map((el) => [el.textContent, el.dataset.keys ?? ""])).toEqual(expect.arrayContaining([["Rename…", "F2"], ["Move to Trash", "⌘⌫"]]));
    expect(document.activeElement).toBe(items()[0]);
    await userEvent.keyboard("{Escape}");
    expect(at()).toBe("Alpha");
    await userEvent.keyboard("{ArrowDown}");
    expect(at()).toBe("Beta");
  });

  test("in a read-only notebook only what changes nothing", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}' });
    await openRow("Alpha");
    await userEvent.keyboard("{F2}");
    await command({ key: "Backspace", code: "Backspace", metaKey: true });
    await settle();
    expect(dialogTitle()).toBeNull();
    expect(ws.calls.some((c) => c.cmd === "move_to_trash")).toBe(false);
    await userEvent.keyboard("{ArrowDown}");
    expect(at()).toBe("Beta");
  });
});

describe("a new page", () => {
  test("⌘N makes it next to the page the person is at, + at the top level", async () => {
    await start();
    await userEvent.click(row("Beta").querySelector<HTMLElement>(".disclosure")!);
    await openRow("Inside");
    await command({ key: "n", code: "KeyN", metaKey: true });
    await expect.poll(dialogTitle).toBe("New page in “Beta”");
    await userEvent.keyboard("Next to it{Enter}");
    await expect.poll(async () => (await ws.tree()).includes("Beta/Next to it.md")).toBe(true);
    await expect.poll(dialogTitle).toBeNull();
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar [aria-label="New page"]')!);
    await expect.poll(dialogTitle).toBe("New page");
  });

  test("comes into view in a long sidebar, once: scrolled away from, it stays away", async () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${String(i + 1).padStart(2, "0")}.md`, "x\n"]));
    await start({ ...many, ".notebook-root.md": `---\norder:\n${Object.keys(many).map((f) => `  - "${f.slice(0, -3)}"\n`).join("")}---\n` });
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar [aria-label="New page"]')!);
    await expect.poll(dialogTitle).toBe("New page");
    await userEvent.keyboard("Ideas{Enter}");
    await expect.poll(title).toBe("Ideas");
    expect(rowTitles().at(-1)).toBe("Ideas");
    await expect.poll(() => inView("Ideas")).toBe(true);
    host.querySelector(".tree")!.scrollTop = 0;
    await ws.writeOutside("Zz.md", "from outside\n");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(rowTitles).toContain("Zz");
    await settle();
    expect(host.querySelector(".tree")!.scrollTop).toBe(0);
  });
});

test("the page left is in view in the sidebar when the app opens there", async () => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${String(i + 1).padStart(2, "0")}.md`, "x\n"]));
  ws = await createTestWorkspace(many);
  ws.leaveAt({ page: "Page 55.md" });
  host.style.height = "500px";
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(title).toBe("Page 55");
  await expect.poll(() => inView("Page 55")).toBe(true);
});

test("a page opened while the sidebar was hidden is in view once it is back", async () => {
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${String(i + 1).padStart(2, "0")}.md`, i === 0 ? "[far](./Page%2055.md)\n" : "x\n"]));
  await start(many, "500px");
  await openRow("Page 01");
  await command({ key: "s", code: "KeyS", metaKey: true, ctrlKey: true });
  await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror a")!);
  await expect.poll(title).toBe("Page 55");
  await command({ key: "s", code: "KeyS", metaKey: true, ctrlKey: true });
  await expect.poll(() => inView("Page 55")).toBe(true);
});

// (Since the two looks the list shows names and each section's chip, as the owner
// chose from the pictures; `--icons-in-list` brings the icons back.)
test("a section's chip stands before its name and opens it too; its icon, an emoji or a picture, only where the look shows icons", async () => {
  await start({
    "Emoji.md": '---\nicon: "🥐"\n---\nx\n',
    "Picture.md": '---\nicon: "Picture/_assets/logo.png"\n---\nx\n',
    "Picture/_assets/logo.png": "png",
    "Word.md": "---\nicon: star\n---\nx\n",
    "Plain.md": "icon: not frontmatter\n",
  });
  // (The tests' bridge has no protocol for files.)
  Object.assign((window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__, { convertFileSrc: (path: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(path)}` });
  await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Hide sidebar"]')!);
  await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Show sidebar"]')!);
  const icon = (name: string) => row(name).querySelector(".row-icon");
  expect(rowTitles()).toEqual(["Emoji", "Picture", "Plain", "Word"]);
  expect(icon("Emoji")!.textContent).toBe("🥐");
  expect(icon("Emoji")!.getAttribute("aria-hidden")).toBe("true");
  expect(decodeURIComponent(icon("Picture")!.querySelector("img")!.src)).toContain("Picture/_assets/logo.png");
  expect([icon("Word"), icon("Plain")]).toEqual([null, null]);
  expect(getComputedStyle(icon("Emoji")!).display).toBe("none");
  expect(host.querySelectorAll('.section-sign[aria-hidden="true"]')).toHaveLength(4);
  await userEvent.click(row("Emoji").querySelector<HTMLElement>(".section-sign")!);
  await expect.poll(title).toBe("Emoji");
  document.documentElement.style.setProperty("--icons-in-list", "inline-flex");
  try {
    expect(icon("Picture")!.getBoundingClientRect().right).toBeLessThanOrEqual(row("Picture").querySelector(".row-title")!.getBoundingClientRect().left);
    await userEvent.click(icon("Picture") as HTMLElement);
    await expect.poll(title).toBe("Picture");
  } finally {
    document.documentElement.style.removeProperty("--icons-in-list");
  }
});
