// Where two pieces built apart meet in the window (docs/joining.md): each has
// its own tests, and these are for what only shows with both there. Real keys
// in WebKit, real files; only the Tauri bridge is replaced.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { emit } from "@tauri-apps/api/event";
import App, { MENU_EVENT } from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function start(files: Record<string, string>) {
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

const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const press = (letter: string) => userEvent.keyboard(`{${MOD}>}${letter}{/${MOD}}`);
const row = (title: string) => Array.from(host.querySelectorAll<HTMLElement>(".tree-row")).find((r) => r.querySelector(".row-title")?.textContent === title)!;
const editor = () => host.querySelector<HTMLElement>(".ProseMirror")!;
const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;
const pageTitle = () => host.querySelector(".page-title")?.textContent ?? null;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]:not(.search-panel)');
const panel = () => host.querySelector<HTMLElement>(".search-panel");
const paragraph = (text: string) => Array.from(editor().querySelectorAll<HTMLElement>("p")).find((p) => p.textContent?.startsWith(text))!;

function buttonIn(scope: ParentNode | null, label: string): HTMLButtonElement {
  const found = Array.from(scope?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function open(title: string, text: string) {
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(pageTitle).toBe(title);
  await expect.poll(() => editor()?.textContent ?? "").toContain(text);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}

/** Chooses `label` in the "⋯" menu of the row titled `title`. */
async function choose(title: string, label: string) {
  await userEvent.click(row(title).querySelector<HTMLElement>(".row-menu")!);
  await expect.poll(() => host.querySelector('[role="menu"]')).toBeTruthy();
  await userEvent.click(buttonIn(host.querySelector('[role="menu"]'), label));
}

/** The titles of the pages ⌘K finds for `typed`, by name and by text. */
async function found(typed: string): Promise<string[]> {
  await press("k");
  await expect.poll(panel).not.toBeNull();
  await userEvent.fill(panel()!.querySelector("input")!, typed);
  const said = () => host.querySelector('.search-status [role="status"]')?.textContent ?? "";
  await expect.poll(() => said() !== "" && said() !== "Searching…").toBe(true);
  const titles = Array.from(host.querySelectorAll(".search-row .search-title"), (el) => el.textContent ?? "");
  await userEvent.keyboard("{Escape}");
  return titles;
}

describe("the search and the page operations", () => {
  const FILES = { "Brief.md": "The kitchen plan.\n", "Home.md": "See [Brief](./Brief.md).\n", "Notes.md": "Notes.\n" };

  test("a page renamed a moment ago is found by its new name and its text, and not by the old one", async () => {
    await start(FILES);
    expect((await found("brief")).sort()).toEqual(["Brief", "Home"]);
    await choose("Brief", "Rename…");
    await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
    await userEvent.fill(document.activeElement as HTMLInputElement, "Kitchen");
    await userEvent.keyboard("{Enter}");
    await expect.poll(dialog).toBeNull();
    expect(await found("kitchen")).toContain("Kitchen");
    expect(await found("plan")).toEqual(["Kitchen"]);
    expect(await found("brief")).toEqual([]);
  });

  // ⌘K lists the pages again too, so one listing is often asked for while
  // another is on its way.
  test("a listing asked for before a rename and answered after it doesn't bring the old name back", async () => {
    await start(FILES);
    const listings = () => ws.calls.filter((c) => c.cmd === "list_tree").length;
    const before = listings();
    ws.delayListingReplies(1500);
    window.dispatchEvent(new Event("focus"));
    await expect.poll(listings).toBe(before + 1);
    ws.delayListingReplies(0);
    await choose("Brief", "Rename…");
    await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
    await userEvent.fill(document.activeElement as HTMLInputElement, "Kitchen");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => row("Kitchen")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1700));
    expect(row("Kitchen")).toBeTruthy();
    expect(row("Brief")).toBeUndefined();
  });

  test("a page deleted a moment ago isn't found, and is again once it is back", async () => {
    await start({ "Brief.md": "The kitchen plan.\n", "Notes.md": "Notes.\n" });
    await choose("Brief", "Move to Trash");
    await expect.poll(() => row("Brief")).toBeUndefined();
    expect(await found("kitchen")).toEqual([]);
    expect(await found("brief")).toEqual([]);
    await userEvent.click(buttonIn(host, "Trash…"));
    await expect.poll(() => dialog()?.textContent ?? "").toContain("Brief");
    await userEvent.click(buttonIn(dialog(), "Restore"));
    await expect.poll(() => row("Brief")).toBeTruthy();
    await userEvent.click(buttonIn(dialog(), "Done"));
    expect(await found("kitchen")).toEqual(["Brief"]);
    expect(await found("brief")).toEqual(["Brief"]);
  });
});

/** Holds back what the worker is asked, so that what happens meanwhile is no luck. */
let release: () => void = () => {};
let asked: string[] = [];
const postMessage = Worker.prototype.postMessage;
function holdWorker() {
  let waiting: (() => void)[] = [];
  asked = [];
  Worker.prototype.postMessage = function (this: Worker, message: unknown) {
    asked.push((message as { name: string }).name);
    waiting.push(() => (postMessage as (message: unknown) => void).call(this, message));
  };
  release = () => {
    for (const go of waiting) go();
    waiting = [];
  };
}
afterEach(() => {
  Worker.prototype.postMessage = postMessage;
});
/** Lets every question to the worker through until `done` holds. */
async function until(done: () => unknown | Promise<unknown>) {
  await expect.poll(async () => {
    release();
    return Boolean(await done());
  }, { timeout: 20_000 }).toBe(true);
}
const titleField = () => host.querySelector<HTMLElement>(".page-title [contenteditable]")!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("an operation the worker takes long over", () => {
  /** Over 300,000 characters: planned in the worker (lib/planning.ts). */
  const BIG = "Words of a long page.\n\n".repeat(16_000);
  const FILES = { "Big.md": BIG, "Alpha.md": "Text.\n", "Home.md": "See [[Alpha]].\n", "Other.md": "Other page.\n" };
  const nameIt = async (name: string) => {
    await userEvent.tripleClick(titleField());
    await userEvent.keyboard(name);
  };

  test("a rename from the title: what is typed after Enter is seen on the page at once, and stays in order", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await nameIt("Kitchen plan");
    await userEvent.keyboard("{Enter}One ");
    await expect.poll(() => asked).toContain("rename");
    // Not worked out yet: the page is still Alpha, and the words are in it.
    await expect.poll(() => editor().textContent).toBe("One Text.");
    expect(row("Alpha")).toBeTruthy();
    await userEvent.keyboard("two ");
    expect(editor().textContent).toBe("One two Text.");
    await until(() => row("Kitchen plan"));
    await userEvent.keyboard("three ");
    await expect.poll(() => ws.read("Kitchen plan.md")).toMatch(/^One two three ?\n\nText\.\n$/);
    expect(await ws.read("Home.md")).toBe("See [[Kitchen plan]].\n");
    expect(pageTitle()).toBe("Kitchen plan");
    expect(await found("kitchen")).toContain("Kitchen plan");
    expect(await found("alpha")).toEqual([]);
  });

  test("⌘K right after Enter: the letters are the search's, and it keeps the keyboard when the rename is done", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await nameIt("Beta");
    await userEvent.keyboard("{Enter}");
    await press("k");
    await expect.poll(() => document.activeElement?.closest(".search-panel")).toBeTruthy();
    await userEvent.keyboard("oth");
    const field = document.activeElement as HTMLInputElement;
    expect(field.value).toBe("oth");
    await sleep(500);
    await userEvent.keyboard("er");
    await until(() => row("Beta"));
    await sleep(100);
    expect([document.activeElement, field.value]).toEqual([field, "other"]);
    expect(await ws.read("Beta.md")).toBe("Text.\n");
  });

  // The review of the joined app, 2026-12-23, 2: the message came up under the
  // fingers, took the next letters, and went with the next space.
  test("what stops one while the person writes stands beside the pages, and no letter goes to it; else it is a dialog", { timeout: 60_000 }, async () => {
    await start({ ...FILES, "Sub/Deep.md": "d\n" });
    await open("Other", "Other page.");
    await userEvent.click(paragraph("Other page."));
    await userEvent.keyboard("{End}");
    holdWorker();
    // (A page made unreadable meanwhile: it can't be copied.)
    const fails = async () => {
      await choose("Alpha", "Duplicate");
      await expect.poll(() => asked).toContain("duplicate");
      await ws.setMode("Alpha.md", 0o000);
    };
    await fails();
    await userEvent.click(paragraph("Other page."));
    await userEvent.keyboard("{End} one two");
    await until(() => host.querySelector(".ops-note"));
    await userEvent.keyboard(" three four");
    expect(dialog()).toBeNull();
    expect(host.querySelector(".ops-note")!.textContent).toContain("“Alpha” wasn't duplicated.");
    expect(editor().textContent).toBe("Other page. one two three four");
    // Without a letter typed since, it is told where the person looks.
    await ws.setMode("Alpha.md", 0o644);
    asked = [];
    await fails();
    await until(dialog);
    expect(dialog()!.textContent).toContain("“Alpha” wasn't duplicated");
    await ws.setMode("Alpha.md", 0o644);
  });

  test("another name typed while the first is worked out is the one the page gets", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await nameIt("Beta");
    await userEvent.click(paragraph("Text."));
    await expect.poll(() => asked).toContain("rename");
    await nameIt("Gamma");
    await userEvent.keyboard("{Enter}");
    await until(() => row("Gamma"));
    await expect.poll(async () => (await ws.tree()).sort()).toEqual(["Big.md", "Gamma.md", "Home.md", "Other.md"]);
    expect(await ws.read("Home.md")).toBe("See [[Gamma]].\n");
    await expect.poll(pageTitle).toBe("Gamma");
  });

  test("another page opened meanwhile has its own title at once, and an error about the first isn't put under it", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await nameIt("Home");
    await userEvent.click(row("Other").querySelector(".row-title")!);
    await expect.poll(() => editor().textContent).toContain("Other page.");
    expect(titleField().textContent).toBe("Other");
    await until(() => host.querySelector(".ops-note"));
    expect(host.querySelector(".ops-note")!.textContent).toContain("“Alpha” wasn't renamed.");
    expect(host.querySelector(".page-title-problem")).toBeNull();
    expect(titleField().textContent).toBe("Other");
    // The same with a name that can be, and a third typed before leaving.
    await open("Alpha", "Text.");
    await nameIt("Beta");
    await userEvent.click(paragraph("Text."));
    await expect.poll(() => asked.filter((name) => name === "rename").length).toBe(2);
    await nameIt("Gamma");
    await userEvent.click(row("Other").querySelector(".row-title")!);
    await expect.poll(() => titleField().textContent).toBe("Other");
    await until(() => row("Gamma"));
    expect([titleField().textContent, pageTitle()]).toEqual(["Other", "Other"]);
    expect((await ws.tree()).sort()).toEqual(["Big.md", "Gamma.md", "Home.md", "Other.md"]);
  });

  test("a rename that waits for another operation, is refused and tried under another name: the right page gets it", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await choose("Other", "Duplicate");
    await expect.poll(() => asked).toContain("duplicate");
    // "Home" is taken; "Gamma" is typed before anything is worked out.
    await nameIt("Home");
    await userEvent.click(paragraph("Text."));
    await nameIt("Gamma");
    await userEvent.keyboard("{Enter}");
    await until(() => row("Gamma"));
    expect((await ws.tree()).sort()).toEqual(["Big.md", "Gamma.md", "Home.md", "Other copy.md", "Other.md"]);
    expect(await ws.read("Gamma.md")).toBe("Text.\n");
  });

  test("a question about a row comes late: Enter and Space press nothing that wasn't read", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Other", "Other page.");
    holdWorker();
    await press("1");
    await userEvent.keyboard("{Home}{ArrowDown}");
    await userEvent.click(row("Alpha"));
    await userEvent.keyboard(`{${MOD}>}{Backspace}{/${MOD}}`);
    await expect.poll(() => asked).toContain("delete");
    await until(dialog);
    expect(dialog()!.textContent).toContain("to the Trash?");
    // (It gets the keyboard right after it is there.)
    await expect.poll(() => document.activeElement?.textContent).toBe("Cancel");
    await userEvent.keyboard(" ");
    await expect.poll(dialog).toBeNull();
    expect(await ws.read("Alpha.md")).toBe("Text.\n");
  });

  test("a copy that is ready late doesn't take the page away from someone who writes", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await choose("Alpha", "Duplicate");
    await expect.poll(() => asked).toContain("duplicate");
    await userEvent.click(paragraph("Text."));
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}} More`);
    await until(() => row("Alpha copy"));
    await userEvent.keyboard(" words");
    expect(pageTitle()).toBe("Alpha");
    expect(host.querySelector(".ops-note")?.textContent).toBe("“Alpha copy” is in the sidebar now.");
    await expect.poll(() => ws.read("Alpha.md")).toBe("Text. More words\n");
    // Asked for with nothing else done, it opens with its name ready to be typed over.
    await choose("Alpha", "Duplicate");
    await until(() => pageTitle() === "Alpha copy 2");
    await expect.poll(() => document.activeElement).toBe(titleField());
  });

  test("nor from someone who just goes on writing where they were", { timeout: 60_000 }, async () => {
    await start(FILES);
    await open("Alpha", "Text.");
    holdWorker();
    await userEvent.click(paragraph("Text."));
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}}`);
    // The menu gives the keyboard back to the page by itself.
    await choose("Alpha", "Duplicate");
    await expect.poll(() => asked).toContain("duplicate");
    await userEvent.keyboard(" One");
    await until(() => row("Alpha copy"));
    await userEvent.keyboard(" two");
    await expect.poll(() => ws.read("Alpha.md")).toBe("Text. One two\n");
    expect(pageTitle()).toBe("Alpha");
  });

  test("a page made from a link gets what was typed meanwhile, also when its name is asked about first", { timeout: 60_000 }, async () => {
    await start({ ...FILES, "Home.md": "See [new](./Ideas/New.md) and [[Fresh]].\n", "Archive/Old/New.md": "old\n", "Plan.md": "[[New]]\n" });
    await open("Home", "See new");
    holdWorker();
    await userEvent.click(Array.from(editor().querySelectorAll("a")).find((a) => a.textContent === "new")!);
    await expect.poll(() => host.querySelector(".page-note")?.textContent).toContain("There is no page");
    await userEvent.click(buttonIn(host, "Create it"));
    await userEvent.keyboard("Typed ahead.");
    await expect.poll(() => asked).toContain("create");
    await until(dialog);
    await userEvent.click(buttonIn(dialog(), "Use this name"));
    await until(() => pageTitle() === "New (2)");
    await expect.poll(() => ws.read("Ideas/New (2).md")).toBe("Typed ahead.\n");
  });

  test("what links here is looked up in a worker of its own, and a rename doesn't wait for it", { timeout: 60_000 }, async () => {
    const files = { ...FILES, "Big.md": BIG + "In a [[Alpha]] line.\n" };
    await start(files);
    holdWorker();
    await open("Alpha", "Text.");
    await expect.poll(() => asked).toEqual(["backlinks"]);
    // The window goes on: Home is only one of the two.
    expect(host.querySelector(".backlinks")).toBeNull();
    await until(() => host.querySelector(".backlinks-summary")?.textContent === "2 pages link here");
  });
});

// A page over 300,000 characters: planned in the worker (lib/planning.ts).
describe("a big notebook, planned in the worker", () => {
  const BIG = "- See [it](./Projects/Client%20A.md) and [[Notes]] here\n".repeat(8000);

  test("a page moved there keeps its links into a folder the app stays out of, and the search finds it at its new place", { timeout: 60_000 }, async () => {
    let asked = 0;
    const ask = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown) {
      asked++;
      (ask as (message: unknown) => void).call(this, message);
    };
    try {
      await start({
        ".notebookignore": "Code/\n",
        "Code/app.md": "secret\n",
        "Big.md": BIG,
        "Notes.md": "Notes.\n",
        "Projects/Client A.md": "Kitchen: [a](Code/app.md), [b](../Code/app.md)\n",
      });
      await userEvent.click(row("Projects").querySelector<HTMLElement>(".disclosure")!);
      await expect.poll(() => row("Client A")).toBeTruthy();
      await choose("Client A", "Move to…");
      await expect.poll(() => dialog()?.querySelector(".move-target")).toBeTruthy();
      await userEvent.click(Array.from(dialog()!.querySelectorAll<HTMLElement>(".move-target")).find((el) => el.textContent?.startsWith("Top level"))!);
      await userEvent.click(buttonIn(dialog(), "Move"));
      await expect.poll(dialog, { timeout: 40_000 }).toBeNull();
      expect(asked).toBe(1);
      expect(await ws.read("Client A.md")).toBe("Kitchen: [a](Code/app.md), [b](./Code/app.md)\n");
      expect(await ws.read("Big.md")).toBe(BIG.replaceAll("./Projects/Client%20A.md", "./Client%20A.md"));
      expect(await found("kitchen")).toEqual(["Client A"]);
      expect(await found("secret")).toEqual([]);
    } finally {
      Worker.prototype.postMessage = ask;
    }
  });
});

describe("a question that comes while the person types", () => {
  // In a big notebook it comes seconds after it was asked for, as the worker
  // lets the person go on. WebKit gives keys to the selection, which stays in
  // the page when a button gets the keyboard.
  test("takes the keys: none goes into the page behind it, which goes on where it was", async () => {
    await start({ "Notes.md": "Start\n", "_assets/unused.png": "png" });
    await open("Notes", "Start");
    await userEvent.click(paragraph("Start"));
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}} one`);
    await act(async () => emit(MENU_EVENT, "unused-files"));
    await expect.poll(() => dialog()?.textContent ?? "").toContain("unused file");
    await userEvent.keyboard("abc{Backspace}{Delete}");
    const data = new DataTransfer();
    data.setData("text/plain", "pasted");
    editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(editor().textContent).toBe("Start one");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    await userEvent.keyboard(" two");
    await expect.poll(() => ws.read("Notes.md")).toBe("Start one two\n");
  });
});

describe("the search and the keyboard", () => {
  test("a dialog a menu opens over the search panel gives the keyboard back to the page", async () => {
    await start({ "Notes.md": "Start\n", ".trash/Old.md": "old\n" });
    await open("Notes", "Start");
    await userEvent.click(paragraph("Start"));
    await userEvent.keyboard("{End}");
    await press("k");
    await expect.poll(panel).not.toBeNull();
    await act(async () => emit(MENU_EVENT, "empty-trash"));
    await expect.poll(() => dialog()?.textContent ?? "").toContain("Empty the trash?");
    expect(panel()).toBeNull();
    await userEvent.click(buttonIn(dialog(), "Cancel"));
    await expect.poll(dialog).toBeNull();
    await userEvent.keyboard(" and end");
    await expect.poll(() => ws.read("Notes.md")).toBe("Start and end\n");
  });

  // (⌘/ opens it by the key's place, ⌘K and ⌘F by the letter: none takes another's.)
  test.each([["⌘K", "k", ".search-panel"], ["⌘F", "f", ".find-bar"]])("%s over a block's menu, then Escape: the keyboard is back in the block", async (_, letter, opened) => {
    await start({ "Notes.md": "> [!card|blue]+ My plan\n> Text\n" });
    await open("Notes", "My plan");
    await userEvent.click(editor().querySelector<HTMLElement>(".callout-title")!);
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}}`);
    await press("/");
    await expect.poll(() => host.querySelector(".callout-menu")).toBeTruthy();
    await press(letter);
    await expect.poll(() => document.activeElement?.closest(opened)).toBeTruthy();
    expect(host.querySelector(".callout-menu")).toBeNull();
    await userEvent.keyboard("{Escape} two");
    await expect.poll(() => ws.read("Notes.md")).toBe("> [!card|blue]+ My plan two\n> Text\n");
    // ⌘↩ is the block's, also right after the search.
    await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
    await expect.poll(() => editor().querySelector(".is-collapsed")).toBeTruthy();
  });

  test("⌘K over a sidebar row's menu: Escape goes back into it, and a page chosen leaves no menu behind", async () => {
    await start({ "Notes.md": "Start\n", "Other.md": "Other\n" });
    await open("Notes", "Start");
    const menu = () => host.querySelector<HTMLElement>('.row-menu-popup[role="menu"]');
    await userEvent.click(row("Other").querySelector<HTMLElement>(".row-menu")!);
    await expect.poll(menu).toBeTruthy();
    await userEvent.keyboard("{ArrowDown}");
    const item = document.activeElement;
    await press("k");
    await expect.poll(() => document.activeElement?.closest(".search-panel")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(item);
    await press("k");
    await expect.poll(() => document.activeElement?.closest(".search-panel")).toBeTruthy();
    await userEvent.fill(panel()!.querySelector("input")!, "other");
    await expect.poll(() => host.querySelector(".search-row .search-title")?.textContent).toBe("Other");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Other");
    await expect.poll(() => document.activeElement?.closest(".ProseMirror")).toBeTruthy();
    expect(menu()).toBeNull();
  });

  test("a press on the find bar's arrows leaves the keyboard in its field", async () => {
    await start({ "Notes.md": "one two one\n" });
    await open("Notes", "one two");
    await press("f");
    await expect.poll(() => document.activeElement?.closest(".find-bar")).toBeTruthy();
    await userEvent.keyboard("one");
    await expect.poll(() => host.querySelector(".find-count")?.textContent).toBe("1 of 2");
    await userEvent.click(host.querySelector<HTMLElement>('.find-bar [aria-label="Next match"]')!);
    await expect.poll(() => host.querySelector(".find-count")?.textContent).toBe("2 of 2");
    expect(document.activeElement?.closest(".find-bar input")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => host.querySelector(".find-bar")).toBeNull();
  });
});

describe("what is found, and what is said about the page at the top of its pane", () => {
  const LONG = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}${[10, 150, 156].includes(i + 1) ? " needle" : ""}.`).join("\n\n") + "\n";
  const strip = () => host.querySelector<HTMLElement>(".page-messages")!.getBoundingClientRect();
  const scrollTo = (text: string, below: number) => {
    pane().scrollTop += paragraph(text).getBoundingClientRect().top - pane().getBoundingClientRect().top - below;
  };

  /** ⌘F for `typed`, all of it at once: letter by letter the page would go
   * through what each letter finds. */
  async function find(typed: string) {
    await press("f");
    await expect.poll(() => document.activeElement?.closest(".find-bar")).toBeTruthy();
    await userEvent.fill(document.activeElement as HTMLInputElement, typed);
  }
  const count = () => host.querySelector(".find-count")?.textContent;

  /** Long.md, changed outside while it is edited: the bar about it is up. */
  async function conflict() {
    await start({ "Long.md": LONG, "Other.md": "Other.\n" });
    await open("Long", "Line 200.");
    await ws.writeOutside("Long.md", LONG.replace("Line 1.", "Line one."));
    await userEvent.click(paragraph("Line 1."));
    await userEvent.keyboard("{End}!");
    await expect.poll(() => host.querySelector(".banner.warning")).toBeTruthy();
    expect(strip().height).toBeGreaterThan(80);
    // The pane knows of it, and has done scrolling along with it.
    await expect.poll(() => parseFloat(pane().style.scrollPaddingTop)).toBeCloseTo(strip().height, 0);
    await new Promise((r) => setTimeout(r, 50));
  }

  test("⌘F's bar never covers it, wherever the page is scrolled", async () => {
    await conflict();
    await find("line");
    const bar = () => host.querySelector(".find-bar")!.getBoundingClientRect();
    for (const scrollTop of [0, 40, 80, 120, 3000]) {
      // As a person does: until then what was found is kept in view.
      pane().dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      pane().scrollTop = scrollTop;
      await new Promise((r) => setTimeout(r, 60));
      expect(pane().scrollTop).toBe(scrollTop);
      expect(bar().bottom <= strip().top || bar().top >= strip().bottom, `scrolled by ${scrollTop}`).toBe(true);
    }
    await userEvent.click(buttonIn(host, "Keep mine"));
    await expect.poll(() => host.querySelector(".banner.warning")).toBeNull();
    // One line is left (where the other version went), and it goes up to that.
    await expect.poll(() => strip().height).toBeLessThan(60);
    await expect.poll(() => bar().top - strip().bottom).toBeCloseTo(10, 0);
  });

  test("⌘F brings what it finds out from under it", async () => {
    await conflict();
    scrollTo("Line 100.", 70);
    expect(paragraph("Line 100.").getBoundingClientRect().top).toBeLessThan(strip().bottom);
    await find("line 100");
    await expect.poll(count).toBe("1 of 1");
    await expect.poll(() => paragraph("Line 100.").getBoundingClientRect().top).toBeGreaterThanOrEqual(strip().bottom);
    expect(paragraph("Line 100.").getBoundingClientRect().bottom).toBeLessThan(pane().getBoundingClientRect().bottom);
  });

  test("⌘F starts from what is in view, not from what is under it", async () => {
    await conflict();
    scrollTo("Line 150", 40);
    expect(paragraph("Line 150").getBoundingClientRect().bottom).toBeLessThan(strip().bottom);
    expect(paragraph("Line 156").getBoundingClientRect().top).toBeGreaterThan(strip().bottom);
    const { scrollTop } = pane();
    await find("needle");
    await expect.poll(count).toBe("3 of 3");
    await new Promise((r) => setTimeout(r, 100));
    expect(pane().scrollTop).toBe(scrollTop);
  });
});

/** The heading "This page" marks as the one the page is at. */
const markedHeading = () => host.querySelector('.contents [aria-current="location"]')?.textContent ?? null;
const contentsRow = (text: string) => Array.from(host.querySelectorAll<HTMLElement>(".contents-row")).find((el) => el.textContent === text)!;
const closedBlocks = () => Array.from(editor().querySelectorAll(".is-collapsed > .callout-header > .callout-title"), (el) => el.textContent!.trim());
const inPane = (el: Element) => {
  const [box, around] = [el.getBoundingClientRect(), pane().getBoundingClientRect()];
  return box.height > 0 && box.top >= around.top - 1 && box.bottom <= around.bottom + 1;
};
const filler = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i}.`).join("\n\n");

describe("\"This page\" and closed blocks", () => {
  const PAGE = `# First\n\n${filler(30)}\n\n> [!card]- Closed card\n> ## Hidden plan\n> - [ ] hidden task\n>\n> > [!toggle]- Deeper\n> > ### Deepest\n\n${filler(30)}\n\n# Last\n\n${filler(3)}\n`;

  test("going to a heading or a task in a closed one opens the blocks it is in, and it is in view", async () => {
    await start({ "Plan.md": PAGE });
    await open("Plan", "Line 0.");
    await press("2");
    await expect.poll(() => contentsRow("Deepest")).toBeTruthy();
    expect(closedBlocks()).toEqual(["Closed card", "Deeper"]);
    await userEvent.click(contentsRow("hidden task"));
    await expect.poll(closedBlocks).toEqual(["Deeper"]);
    await expect.poll(() => inPane(Array.from(editor().querySelectorAll("li")).find((li) => li.textContent?.includes("hidden task"))!)).toBe(true);
    await userEvent.click(contentsRow("Deepest"));
    await expect.poll(closedBlocks).toEqual([]);
    await expect.poll(() => inPane(editor().querySelector("h3")!)).toBe(true);
    await userEvent.keyboard("X");
    await expect.poll(() => ws.read("Plan.md")).toContain("> > ### XDeepest");
    // The blocks stay as the file says: opening isn't an edit.
    expect(await ws.read("Plan.md")).toContain("> [!card]- Closed card");
  });

  test("a heading nobody sees isn't where the page is, until its block has gone by", async () => {
    await start({ "Plan.md": PAGE });
    await open("Plan", "Line 0.");
    await press("2");
    await expect.poll(() => contentsRow("First")).toBeTruthy();
    // (At the very top it is above its first heading.)
    expect(markedHeading()).toBeNull();
    pane().scrollTop = 400;
    await expect.poll(markedHeading).toBe("First");
    await sleep(80);
    expect(markedHeading()).toBe("First");
    const card = editor().querySelector(".callout")!;
    pane().scrollTop += card.getBoundingClientRect().bottom - pane().getBoundingClientRect().top + 200;
    await expect.poll(markedHeading).toBe("Deepest");
    pane().scrollTop = pane().scrollHeight;
    await expect.poll(markedHeading).toBe("Last");
  });

  test("what links here from a closed block opens that block at the line", async () => {
    await start({ "Brief.md": "The brief.\n", "Plan.md": `${filler(40)}\n\n> [!card|blue]- Closed card\n> See [the brief](./Brief.md) first.\n` });
    await open("Brief", "The brief.");
    await expect.poll(() => host.querySelector(".backlinks-summary")?.textContent).toBe("1 page links here");
    await userEvent.click(host.querySelector(".backlinks-summary")!);
    expect(host.querySelector(".backlinks-line")!.textContent).toBe("See the brief first.");
    await userEvent.click(host.querySelector(".backlinks-line")!);
    await expect.poll(pageTitle).toBe("Plan");
    await expect.poll(closedBlocks).toEqual([]);
    await expect.poll(() => inPane(editor().querySelector(".callout a")!)).toBe(true);
  });
});

describe("the window's shortcuts over what else takes keys", () => {
  const CARD = { "Notes.md": "> [!card|blue]+ My plan\n> Text\n\n## Part\n", "Other.md": "Other.\n" };
  const inTitleOfCard = async () => {
    await start(CARD);
    await open("Notes", "My plan");
    await userEvent.click(editor().querySelector<HTMLElement>(".callout-title")!);
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}}`);
  };

  test("⌘N over a block's menu, then Escape: the keyboard is back in the block", async () => {
    await inTitleOfCard();
    await press("/");
    await expect.poll(() => host.querySelector(".callout-menu")).toBeTruthy();
    await press("n");
    await expect.poll(dialog).toBeTruthy();
    expect(host.querySelector(".callout-menu")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    await userEvent.keyboard(" two");
    await expect.poll(() => ws.read("Notes.md")).toBe("> [!card|blue]+ My plan two\n> Text\n\n## Part\n");
  });

  test.each([["⌘1", "1", ".tree"], ["⌘2", "2", ".contents"]])("%s over a block's menu and over ⌘F's bar takes the keyboard to the sidebar; Escape gives it back to the text", async (_, key, place) => {
    await inTitleOfCard();
    await press("/");
    await expect.poll(() => host.querySelector(".callout-menu")).toBeTruthy();
    await press(key);
    await expect.poll(() => document.activeElement?.closest(place)).toBeTruthy();
    expect(host.querySelector(".callout-menu")).toBeNull();
    await press("1");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard(" two");
    await expect.poll(() => ws.read("Notes.md")).toBe("> [!card|blue]+ My plan two\n> Text\n\n## Part\n");
    await press("f");
    await expect.poll(() => document.activeElement?.closest(".find-bar")).toBeTruthy();
    await press("1");
    await expect.poll(() => document.activeElement?.closest(".tree")).toBeTruthy();
    // ⌘F, from there too, is the open page's.
    await press("f");
    await expect.poll(() => document.activeElement?.closest(".find-bar")).toBeTruthy();
  });

  test("⌘↩ is the block's, ⌃⏎ the row's, ⌘⌫ and ⌘D in the title are the title's", async () => {
    await inTitleOfCard();
    await userEvent.keyboard(`{${MOD}>}{Enter}{/${MOD}}`);
    await expect.poll(closedBlocks).toEqual(["My plan"]);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    await userEvent.click(titleField());
    await userEvent.keyboard(`{${MOD}>}{ArrowRight}{/${MOD}}{${MOD}>}{Backspace}{/${MOD}}`);
    await press("d");
    await sleep(100);
    expect(titleField().textContent).toBe("");
    await userEvent.keyboard("{Escape}");
    await sleep(100);
    expect((await ws.tree()).sort()).toEqual(["Notes.md", "Other.md"]);
    expect(pageTitle()).toBe("Notes");
  });

  test("while the search or a dialog is up they do nothing", async () => {
    await inTitleOfCard();
    await press("k");
    await expect.poll(panel).toBeTruthy();
    for (const key of ["1", "2", "n"]) await press(key);
    await userEvent.keyboard(`{Control>}{Meta>}s{/Meta}{/Control}`);
    expect(document.activeElement?.closest(".search-panel")).toBeTruthy();
    expect(dialog()).toBeNull();
    expect(host.querySelector<HTMLElement>(".sidebar")!.hidden).toBe(false);
  });

  // The row has the keyboard, so it was given back to the row when the menu went.
  test.each([
    ["opened with the keyboard", async () => {
      await press("1");
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
    }],
    ["opened with the mouse while writing", async () => void (await userEvent.click(row("Other").querySelector<HTMLElement>(".row-menu")!))],
  ])("a row's menu %s, then ⌘K and a page: its text has the keyboard", async (_, openMenu) => {
    await inTitleOfCard();
    await openMenu();
    await expect.poll(() => host.querySelector(".row-menu-popup")).toBeTruthy();
    await press("k");
    await expect.poll(panel).toBeTruthy();
    await userEvent.fill(panel()!.querySelector("input")!, "other");
    await expect.poll(() => host.querySelector(".search-row .search-title")?.textContent).toBe("Other");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Other");
    await expect.poll(() => host.querySelector(".row-menu-popup")).toBeNull();
    await sleep(60);
    expect(editor().contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("New ");
    await expect.poll(() => ws.read("Other.md")).toBe("New Other.\n");
  });

  test("⌘K with the title half typed renames the page, as a click elsewhere does, and the search keeps the keyboard", async () => {
    await start(CARD);
    await open("Notes", "My plan");
    await userEvent.tripleClick(titleField());
    await userEvent.keyboard("Plans");
    await press("k");
    await expect.poll(() => row("Plans")).toBeTruthy();
    expect(document.activeElement?.closest(".search-panel")).toBeTruthy();
    await userEvent.keyboard("plans");
    await expect.poll(() => host.querySelector(".search-row .search-title")?.textContent).toBe("Plans");
  });
});

describe("folders the app stays out of, in the frame around the page", () => {
  const FILES = {
    ".notebookignore": "Code/\nProjects/Build/\n",
    "Code/Code.md": "The code: [in](./app/README.md)\n",
    "Code/app/README.md": "To [Plan](../../Plan.md)\n",
    "Plan.md": "Plan.\n",
    "Projects.md": "[[Nope]] [code](./Code/app/README.md) [[Plan]]\n",
    "Projects/Build/out.md": "To [[Plan]]\n",
    "Projects/Sub.md": "Sub.\n",
  };
  const paths = async () => (await ws.tree()).sort();
  const says = () => dialog()?.textContent ?? "";

  test("a link into one isn't grey, and no page in one is told to link here", async () => {
    await start(FILES);
    await open("Projects", "Nope");
    expect(Array.from(editor().querySelectorAll(".missing-link"), (el) => el.textContent)).toEqual(["Nope"]);
    await open("Plan", "Plan.");
    await expect.poll(() => host.querySelector(".backlinks-summary")?.textContent).toBe("1 page links here");
  });

  test("a page made next to its own page, moved into it or copied with one inside is refused, says why and leaves nothing", async () => {
    await start(FILES);
    const before = await paths();
    await choose("Projects", "Duplicate");
    await expect.poll(says).toContain("The app stays out of “Projects”, or of something in it");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row("Code").querySelector<HTMLElement>(".disclosure")!);
    const own = () => host.querySelector<HTMLElement>('[data-row-id="Code/Code.md"]');
    await expect.poll(own).toBeTruthy();
    await userEvent.click(own()!.querySelector(".row-title")!);
    await expect.poll(() => editor()?.textContent ?? "").toContain("The code");
    await press("n");
    await expect.poll(says).toContain("New page in “Code”");
    await userEvent.keyboard("New one{Enter}");
    await expect.poll(says).toContain("The app stays out of “Code/New one.md”");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    expect(await paths()).toEqual(before);
    // "This page" of its own page lists nothing of what is inside.
    await press("2");
    await expect.poll(() => host.querySelector(".contents-panel")?.textContent).toBe("This page has no headings, subpages or open tasks.");
  });

  test("the page the person left, in one by now or gone: nothing opens and nothing is said; its own page opens", async () => {
    ws = await createTestWorkspace(FILES);
    const relaunch = async () => {
      root = createRoot(host);
      await act(async () => root.render(<StrictMode><App /></StrictMode>));
      await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
      await expect.poll(() => host.querySelector(".empty-state, .page-title")).toBeTruthy();
      await sleep(100);
    };
    for (const page of ["Code/app/README.md", "Projects/Build/out.md", "Projects/Gone.md"]) {
      ws.leaveAt({ page, block: 2, open: ["Projects.md", "Code"] });
      await relaunch();
      expect(host.querySelector(".empty-state")?.textContent, page).toBe("Choose a page on the left.");
      expect(host.querySelector(".page-note, .ops-note, .error")?.textContent ?? null, page).toBeNull();
      expect(row("Sub"), page).toBeTruthy();
      await act(async () => root.unmount());
    }
    ws.leaveAt({ page: "Code/Code.md", open: ["Code"] });
    await relaunch();
    await expect.poll(pageTitle).toBe("Code");
  });
});

/** Each section's title in the panel, then its rows: title, (heading it stands under), line. */
const shownInSearch = () =>
  Array.from(host.querySelectorAll(".search-section-title, .search-row"), (el) => {
    if (el.matches(".search-section-title")) return `# ${el.textContent}`;
    const [heading, line] = [".search-heading", ".search-line"].map((part) => el.querySelector(part)?.textContent);
    return `${el.querySelector(".search-title")?.textContent}${heading ? ` (${heading})` : ""}${line ? `: ${line}` : ""}`;
  });
/** ⌘K, `typed` in it, and its answer; the panel stays. */
async function ask(typed: string): Promise<string[]> {
  if (!panel()) await press("k");
  await expect.poll(panel).not.toBeNull();
  await userEvent.fill(panel()!.querySelector("input")!, typed);
  const said = () => host.querySelector('.search-status [role="status"]')?.textContent ?? "";
  await expect.poll(() => said() !== "" && said() !== "Searching…").toBe(true);
  return shownInSearch();
}

describe("the search that understands, and the callout blocks", () => {
  const FILES = {
    "Board.md": "> [!columns]\n> > [!col]\n> > Text\n>\n> > [!col]\n> > > [!toggle|blue]- Later\n> > > - [x] bought\n> > > - [/] paint the wall\n",
    "Album.md": "> [!card|amber]+ Trip\n> > [!gallery]\n> > ![](https://images.example.com/one.jpg)\n",
    "Prices.md": "> [!columns]\n> > [!col]\n> > | Item | Price |\n> > |---|---|\n> > | Tiles | 12 |\n>\n> > [!col]\n",
    "Done.md": "> [!card] All\n> - [x] done\n",
    "Words.md": "A card, a toggle and a col walk into a gallery.\n",
  };

  test("tasks, pictures and tables in them are found, with the line and the block's title, never its marker", async () => {
    await start(FILES);
    expect(await ask("з відкритими задачами")).toEqual(["# Matching pages", "Board (Later): paint the wall"]);
    expect(await ask("with photos")).toEqual(["# Matching pages", "Album (Trip): A picture without a caption"]);
    expect(await ask("з таблицею")).toEqual(["# Matching pages", expect.stringMatching(/^Prices: .*Item.*Price/)]);
    // (The condition's own word is no block's marker.)
    expect((await ask("toggle")).join()).not.toMatch(/Board/);
  });

  test("a task found in a closed one: Enter opens the page and the block it is in", async () => {
    await start(FILES);
    await ask("open tasks");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Board");
    await expect.poll(() => editor()?.textContent ?? "").toContain("paint the wall");
    await expect.poll(closedBlocks).toEqual([]);
    await expect.poll(() => inPane(paragraph("paint the wall"))).toBe(true);
  });
});

describe("the search that understands, and folders the app stays out of", () => {
  const FILES = {
    ".notebookignore": "Code/\nProjects/Build/\n",
    "Code/Code.md": "The code: [in](./app/README.md)\n",
    "Code/app/README.md": "To [Plan](../../Plan.md)\n\n- [ ] secret\n",
    "Plan.md": "Plan.\n",
    "Projects.md": "[[Plan]]\n",
    "Projects/Build/out.md": "To [[Plan]]\n\n- [ ] built\n",
    "Projects/Sub.md": "Sub.\n\n- [ ] mine\n",
    "Projects/To build.md": { symlink: "Build/out.md" },
  };

  test("nothing in one is in a folder, has tasks, links anywhere or is a place", async () => {
    await start(FILES as unknown as Record<string, string>);
    expect(await ask("projects/")).toEqual(["# Inside", "Sub"]);
    expect(await ask("with open tasks")).toEqual(["# Matching pages", "Sub: mine"]);
    expect(await ask("with open tasks in Projects")).toEqual(["# Matching pages", "Sub: mine"]);
    expect(await ask("links to Plan")).toEqual(["# Matching pages", expect.stringMatching(/^Projects/)]);
    // No such place, so these are words, and no page has them.
    expect(await ask("with open tasks in Build")).toEqual(["# Without “in Build”", "Sub: mine"]);
    expect((await ask("code/app/")).join()).not.toMatch(/README|secret/);
  });
});

describe("the page before this one, and what the frame remembers", () => {
  const FILES = { "Alpha.md": "Alpha.\n", "Beta.md": "Beta.\n", "Gamma.md": "Gamma.\n" };

  // (The kept place and what is kept of the pages used most are read each in its own time.)
  test.each([0, 300])("⌘K and Enter go back and forth after a restart too, from the page the app was left at (%i ms)", async (late) => {
    await start(FILES);
    await open("Alpha", "Alpha.");
    await open("Beta", "Beta.");
    await expect.poll(() => ws.placeLeft()?.page).toBe("Beta.md");
    const counted = () => ws.calls.filter(({ cmd }) => cmd === "keep_used_pages").length;
    await expect.poll(counted).toBe(2);
    ws.delayUsedPages(late);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<StrictMode><App /></StrictMode>));
    await expect.poll(pageTitle).toBe("Beta");
    await sleep(late + 200);
    // It came back by itself: nobody opened it once more.
    expect(counted()).toBe(2);
    for (const page of ["Alpha", "Beta", "Alpha"]) {
      await press("k");
      await expect.poll(() => shownInSearch()[1]).toBe(page);
      await userEvent.keyboard("{Enter}");
      await expect.poll(pageTitle).toBe(page);
    }
  });

  test("with the title half typed, ⌘K and Enter at once: the page is renamed, and the one before it opens", async () => {
    await start(FILES);
    await open("Alpha", "Alpha.");
    await open("Beta", "Beta.");
    await userEvent.tripleClick(titleField());
    await userEvent.keyboard("Betty");
    await press("k");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Alpha");
    await expect.poll(async () => (await ws.tree()).sort()).toEqual(["Alpha.md", "Betty.md", "Gamma.md"]);
    // It is the page before this one under its new name.
    await press("k");
    await expect.poll(() => shownInSearch()[1]).toBe("Betty");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Betty");
    expect(host.querySelector(".page-note, .ops-note")?.textContent ?? null).toBeNull();
  });

  test("the open page moved to the Trash and put back is in the list again", async () => {
    await start(FILES);
    await open("Alpha", "Alpha.");
    await open("Beta", "Beta.");
    await choose("Beta", "Move to Trash");
    await expect.poll(() => row("Beta")).toBeUndefined();
    await userEvent.click(buttonIn(host, "Trash…"));
    await expect.poll(() => dialog()?.textContent ?? "").toContain("Beta");
    await userEvent.click(buttonIn(dialog(), "Restore"));
    await expect.poll(() => row("Beta")).toBeTruthy();
    await userEvent.click(buttonIn(dialog(), "Done"));
    // (Restore may have opened it: then another page is the open one.)
    if (pageTitle() === "Beta") await open("Alpha", "Alpha.");
    await press("k");
    await expect.poll(() => shownInSearch()).toContain("Beta");
  });

  test("another folder with a page of the same name: with none open there, it is in the list", async () => {
    await start(FILES);
    await open("Beta", "Beta.");
    await ws.pickOther({ "Beta.md": "The other one.\n", "Delta.md": "Delta.\n" });
    await userEvent.click(Array.from(host.querySelectorAll<HTMLElement>(".sidebar-footer button")).find((b) => b.textContent?.startsWith("Change folder"))!);
    await expect.poll(() => row("Delta")).toBeTruthy();
    expect(pageTitle()).toBeNull();
    await press("k");
    await expect.poll(() => shownInSearch().slice(1).sort()).toEqual(["Beta", "Delta"]);
  });

  test("while that rename is under way, the page being renamed is never its own previous one", async () => {
    await start(FILES);
    await open("Alpha", "Alpha.");
    await open("Beta", "Beta.");
    // The rename is done on the disk, and the page closed, a while before the rows are listed anew.
    ws.delayListings(700);
    await userEvent.tripleClick(titleField());
    await userEvent.keyboard("Betty");
    await press("k");
    const seen = new Set<string>();
    const look = () => void seen.add(shownInSearch()[1] ?? "");
    const watch = new MutationObserver(look);
    watch.observe(host, { childList: true, characterData: true, subtree: true });
    look();
    await expect.poll(() => row("Betty"), { timeout: 5000 }).toBeTruthy();
    await expect.poll(() => ws.placeLeft()?.page).toBe("Betty.md");
    watch.disconnect();
    expect([...seen].filter((title) => title !== "")).toEqual(["Alpha"]);
  });

  test("with the panel open while the title's rename is done, its commands and its rows have the new name", async () => {
    await start(FILES);
    await open("Alpha", "Alpha.");
    await open("Beta", "Beta.");
    await userEvent.tripleClick(titleField());
    await userEvent.keyboard("Betty");
    await press("k");
    await userEvent.keyboard("rename");
    await expect.poll(() => shownInSearch().join()).toContain("Rename “Betty”…");
    await ask("bet");
    await expect.poll(() => shownInSearch()).toContain("Betty");
    expect(shownInSearch()).not.toContain("Beta");
  });

  test("the frame's own commands are there: a copy of the page, and the sidebar", async () => {
    await start(FILES);
    await open("Beta", "Beta.");
    await ask("дублювати");
    await userEvent.keyboard("{Enter}");
    await expect.poll(async () => (await ws.tree()).length).toBe(4);
    await expect.poll(pageTitle).toMatch(/Beta/);
    const sidebar = () => host.querySelector(".sidebar");
    const was = sidebar()?.getBoundingClientRect().width ?? 0;
    await ask("hide sidebar");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => sidebar()?.getBoundingClientRect().width ?? 0).not.toBe(was);
  });
});

// The save writes only over the version it read and never under another program's
// pen (connector); what is written is the page's own text but for what changed
// (editing).
describe("a page another program is writing", () => {
  const CARD = "> [!card|blue]+ Plan\n> *   kept as it is\n\nLast\n";

  test("isn't saved over, says so, and is saved by itself once that program is done, but for the line typed byte for byte", async () => {
    await start({ "Brief.md": CARD, "Notes.md": "Notes.\n" });
    await open("Brief", "Last");
    await ws.holdOpen("Brief.md");
    await userEvent.click(paragraph("Last"));
    await userEvent.keyboard("{End} one");
    await expect.poll(() => host.textContent, { timeout: 5000 }).toContain("Another program is writing this page.");
    expect(await ws.read("Brief.md")).toBe(CARD);
    expect((await ws.recoveries()).map((copy) => (copy as { text: string }).text)).toEqual([CARD.replace("Last", "Last one")]);
    // Leaving the page keeps it open with its text, as with any save that fails.
    await userEvent.click(row("Notes").querySelector(".row-title")!);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(paragraph("Last")?.textContent).toBe("Last one");
    await ws.holdOpen("Brief.md", false);
    await expect.poll(() => ws.read("Brief.md"), { timeout: 15_000 }).toBe(CARD.replace("Last", "Last one"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
  }, 30_000);

  test("stops a rename that would write it, which says which page it is and leaves everything as it was", async () => {
    await start({ "Brief.md": "Plan.\n", "Home.md": "See [Brief](./Brief.md).\n" });
    const before = await ws.tree();
    await ws.holdOpen("Home.md");
    const rename = async () => {
      await choose("Brief", "Rename…");
      await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
      await userEvent.fill(document.activeElement as HTMLInputElement, "Kitchen");
      await userEvent.keyboard("{Enter}");
    };
    await rename();
    await expect.poll(() => dialog()?.textContent ?? "").toContain("Another program is writing “Home” right now. Nothing was changed. Try again when it is done.");
    expect(await ws.tree()).toEqual(before);
    await ws.holdOpen("Home.md", false);
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    await rename();
    await expect.poll(() => row("Kitchen")).toBeTruthy();
    expect(await ws.read("Home.md")).toBe("See [Kitchen](./Kitchen.md).\n");
  });
});
