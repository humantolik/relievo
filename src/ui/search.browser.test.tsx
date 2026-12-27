// The search in the whole app: ⌘K's panel (names, text, keys, what it says it
// couldn't search, Escape back to where the person was) and ⌘F's bar. Real keys
// in WebKit, real files; only the Tauri bridge is replaced (the text search is
// test/fs-commands.ts's copy, kept in step with Rust by the contract table).

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import { emit } from "@tauri-apps/api/event";
import App, { MENU_EVENT } from "../App";
import { PageManager } from "../editor/pageManager";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { searchKey } from "./searchKeys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILLER = "Просто текст.\n\n".repeat(40);
const FILES: Record<string, string> = {
  "Рецепти.md": "---\ntags: [кухня]\n---\nЩо готуємо.\n",
  "Рецепти/Сирники.md": `Для сирників.\n\n${FILLER}Додати **ванільний** цукор.\n\n${FILLER}`,
  "Рецепти/Борщ.md": "Буряк і цукор.\n",
  "Привіт.md": "Перша сторінка.\n\nТут кінчається рядок.\n",
  "Code.md": "Intro.\n\n```js\nconst sugar = 1;\nconst salt = 2;\n```\n",
  "Projects/Plan.md": "Ship the search panel.\n",
  ".trash/Gone.md": "цукор\n",
};

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function start(files: Record<string, string> = FILES, setUp?: (ws: TestWorkspace) => void | Promise<void>) {
  ws = await createTestWorkspace(files);
  await setUp?.(ws);
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}

async function restart(files: Record<string, string>, setUp?: (ws: TestWorkspace) => void | Promise<void>) {
  await stop();
  await start(files, setUp);
}

async function stop() {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
}

beforeEach(() => start());
afterEach(stop);

const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const press = (letter: string, shift = false) => userEvent.keyboard(`{${MOD}>}${shift ? "{Shift>}" : ""}${letter}${shift ? "{/Shift}" : ""}{/${MOD}}`);
const panel = () => host.querySelector<HTMLElement>(".search-panel");
const field = () => host.querySelector<HTMLInputElement>(".search-panel input")!;
const status = () => host.querySelector(".search-status")!.textContent;
const said = () => host.querySelector('.search-status [role="status"]')?.textContent ?? "";
const editor = () => host.querySelector<HTMLElement>(".ProseMirror")!;
const pageTitle = () => host.querySelector(".page-title")?.textContent ?? null;
const pane = () => host.querySelector<HTMLElement>(".editor-pane")!;

/** What the panel shows: each section's title, then its rows, marks in [ ]. */
function shown(): string[] {
  const text = (el: Element | null) =>
    Array.from(el?.childNodes ?? [], (node) => (node instanceof Element && node.tagName === "MARK" ? `[${node.textContent}]` : node.textContent)).join("");
  return Array.from(host.querySelectorAll(".search-section-title, .search-row"), (el) => {
    if (el.matches(".search-section-title")) return `# ${el.textContent}`;
    if (el.matches(".search-more")) return el.textContent!;
    const line = el.querySelector(".search-line");
    return text(el.querySelector(".search-title")) + (line ? `: ${text(line)}` : "");
  });
}
const chosen = () => host.querySelector('[role="option"][aria-selected="true"]')?.querySelector(".search-title, .search-more")?.textContent ?? null;

async function openPanel() {
  await press("k");
  await expect.poll(panel).not.toBeNull();
}

/** Types into the panel and waits until the text was searched for it. */
async function searchFor(typed: string) {
  await userEvent.fill(field(), typed);
  await expect.poll(() => said() !== "" && said() !== "Searching…").toBe(true);
}

async function openPage(title: string) {
  await openPanel();
  await searchFor(title);
  await userEvent.keyboard("{Enter}");
  await expect.poll(pageTitle).toBe(title);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
  await expect.poll(() => editor().contains(document.activeElement)).toBe(true);
}

describe("the shortcuts", () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

  test("⌘K, ⌘F, ⌘G and ⇧⌘G, with the Ukrainian layout on too, and nothing near them", () => {
    expect(searchKey(key({ key: "k", code: "KeyK", metaKey: true }), true)).toBe("search");
    expect(searchKey(key({ key: "л", code: "KeyK", metaKey: true }), true)).toBe("search");
    expect(searchKey(key({ key: "а", code: "KeyF", metaKey: true }), true)).toBe("find");
    expect(searchKey(key({ key: "п", code: "KeyG", metaKey: true }), true)).toBe("next");
    expect(searchKey(key({ key: "П", code: "KeyG", metaKey: true, shiftKey: true }), true)).toBe("previous");
    // On Dvorak the letter is on another key.
    expect(searchKey(key({ key: "k", code: "KeyV", metaKey: true }), true)).toBe("search");
    expect(searchKey(key({ key: "t", code: "KeyK", metaKey: true }), true)).toBeNull();
    // The Mac's own caret keys, and other shortcuts.
    expect(searchKey(key({ key: "k", code: "KeyK", ctrlKey: true }), true)).toBeNull();
    expect(searchKey(key({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(searchKey(key({ key: "ƒ", code: "KeyF", metaKey: true, altKey: true }), true)).toBe("replace");
    expect(searchKey(key({ key: "k", code: "KeyK" }), true)).toBeNull();
    expect(searchKey(key({ key: "k", code: "KeyK", ctrlKey: true }), false)).toBe("search");
  });

  test("not over a dialog", async () => {
    await openPage("Привіт");
    await userEvent.click(host.querySelector('button[aria-label="New page"]')!);
    await press("k");
    await press("f");
    expect(panel()).toBeNull();
    expect(host.querySelector(".find-bar")).toBeNull();
    await userEvent.keyboard("{Escape}");
  });

  test("the menus' Search… and Find on Page…, the same as the shortcuts, twice too", async () => {
    await act(async () => emit(MENU_EVENT, "search"));
    await act(async () => emit(MENU_EVENT, "search"));
    expect(document.querySelectorAll(".search-panel")).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await openPage("Привіт");
    await act(async () => emit(MENU_EVENT, "find-on-page"));
    expect(document.activeElement).toBe(host.querySelector(".find-bar input"));
    await act(async () => emit(MENU_EVENT, "find-on-page"));
    expect(document.querySelectorAll(".find-bar")).toHaveLength(1);
  });

  test("the sidebar's button, and the shortcut again selects what is typed", async () => {
    await userEvent.click(host.querySelector('button[aria-label="Search"]')!);
    await searchFor("цукор");
    await press("k");
    expect(field().selectionStart).toBe(0);
    expect(field().selectionEnd).toBe(5);
    expect(document.querySelectorAll(".search-panel")).toHaveLength(1);
  });
});

describe("the panel", () => {
  test("nothing typed: the pages opened last, then those changed last, not the open one", async () => {
    await openPanel();
    await expect.poll(() => shown().length).toBe(7);
    expect(shown()[0]).toBe("# Recent");
    await userEvent.keyboard("{Escape}");
    await openPage("Сирники");
    await openPage("Борщ");
    await openPage("Привіт");
    await openPanel();
    expect(shown().slice(0, 3)).toEqual(["# Recent", "Борщ", "Сирники"]);
    await expect.poll(() => shown().length).toBe(6);
    expect(shown()).not.toContain("Привіт");
    // So Enter goes back and forth between two pages.
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Борщ");
  });

  test("pages by name first, then by their text, the line and the word marked", async () => {
    await openPanel();
    await searchFor("сирник");
    expect(shown()).toEqual(["# Pages", "[Сирник]и", "# In the text", "Сирники: Для [сирник]ів."]);
    await searchFor("цукор");
    expect(shown()[0]).toBe("# In the text");
    expect(shown().slice(1).sort()).toEqual(["Борщ: Буряк і [цукор].", "Сирники: Додати ванільний [цукор]."]);
    // The folder a page is in.
    expect(Array.from(host.querySelectorAll(".search-folder"), (el) => el.textContent)).toEqual(["Рецепти", "Рецепти"]);
    expect(said()).toBe("2 pages by text");
    expect(status()).toContain("6 pages searched");
  });

  test("arrows and Enter open the page at the place found, ready to type", async () => {
    await openPanel();
    await searchFor("цукор ванільний");
    expect(chosen()).toBe("Сирники");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Сирники");
    expect(panel()).toBeNull();
    await expect.poll(() => pane().scrollTop).toBeGreaterThan(500);
    const marks = () => [...((CSS.highlights.get("relievo-find-current") ?? []) as Iterable<Range>)].map((r) => r.toString());
    await expect.poll(marks).toEqual(["ванільний", "цукор"]);
    await userEvent.keyboard("справжній ");
    await expect.poll(() => ws.read("Рецепти/Сирники.md")).toContain("Додати справжній **ванільний** цукор.");
  });

  test("the arrows go around, the row chosen is the one Enter opens", async () => {
    await openPanel();
    await searchFor("сирник");
    expect(chosen()).toBe("Сирники");
    await userEvent.keyboard("{ArrowUp}");
    expect(host.querySelector('[aria-selected="true"]')!.classList.contains("search-text-row")).toBe(true);
    await userEvent.keyboard("{ArrowDown}");
    expect(host.querySelector('[aria-selected="true"]')!.classList.contains("search-text-row")).toBe(false);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.poll(pageTitle).toBe("Сирники");
  });

  test("⌘K again while the page is still opening: the page doesn't take the keyboard from it", async () => {
    ws.delayReads(500);
    await openPanel();
    await searchFor("цукор ванільний");
    await userEvent.keyboard("{Enter}");
    await openPanel();
    await userEvent.keyboard("бо");
    await expect.poll(pageTitle).toBe("Сирники");
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert, { timeout: 3000 }).toBe(false);
    await new Promise((r) => setTimeout(r, 150));
    expect(document.activeElement).toBe(field());
    await userEvent.keyboard("рщ");
    expect(field().value).toBe("борщ");
    expect(ws.writes()).toEqual([]);
  });

  test("the wrong keyboard layout, in names and in the text, and it says so", async () => {
    await openPanel();
    await searchFor("ghbdsn");
    expect(shown()).toEqual(["# Pages", "[Привіт]"]);
    expect(said()).toBe("Shown for “привіт”: 1 page by name");
    await searchFor("werjh");
    expect(shown().slice(1).sort()).toEqual(["Борщ: Буряк і [цукор].", "Сирники: Додати ванільний [цукор]."]);
    expect(said()).toBe("Shown for “цукор”: 2 pages by text");
  });

  test("a slip of a letter in a name, after what the text has", async () => {
    await openPanel();
    await searchFor("сриники");
    expect(shown()).toEqual(["# Similar names", "Сирники"]);
    expect(said()).toBe("1 similar name");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Сирники");
  });

  test("nothing found is said only once the text was searched", async () => {
    await openPanel();
    await expect.poll(() => shown().length).toBeGreaterThan(1);
    ws.delaySearches(700);
    await userEvent.fill(field(), "немаєтакого");
    await expect.poll(status, { timeout: 600 }).toContain("Searching…");
    expect(panel()!.textContent).not.toContain("Nothing found");
    await expect.poll(() => panel()!.textContent, { timeout: 3000 }).toContain("Nothing found for “немаєтакого”");
    expect(status()).toContain("6 pages searched");
  });

  test("Enter waits for the answer to what is typed now", async () => {
    await openPanel();
    await searchFor("цук");
    ws.delaySearches(300);
    await userEvent.fill(field(), "ship the");
    // The rows still answer "цук".
    await userEvent.keyboard("{Enter}");
    expect(panel()).not.toBeNull();
    await expect.poll(pageTitle, { timeout: 3000 }).toBe("Plan");
  });

  test("an edit made a moment ago is found, saved or not", async () => {
    await openPage("Привіт");
    ws.delayWrites(2500);
    await userEvent.click(Array.from(editor().querySelectorAll("p")).at(-1)!);
    await userEvent.keyboard("{End} Щойнонаписане");
    await openPanel();
    await searchFor("щойнонаписане");
    expect(shown()).toEqual(["# In the text", "Привіт: Тут кінчається рядок. [Щойнонаписане]"]);
    expect(await ws.read("Привіт.md")).not.toContain("Щойнонаписане");
    // (A page that still has something to save would save it in the next test.)
    await expect.poll(() => ws.read("Привіт.md"), { timeout: 5000 }).toContain("Щойнонаписане");
  });

  test("what another program does to the pages shows in the next answer", async () => {
    await openPanel();
    await searchFor("цукор");
    expect(shown()).toHaveLength(3);
    // The pages are the same, one has another text.
    await ws.writeOutside("Рецепти/Борщ.md", "Буряк і сіль.\n");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(shown).toEqual(["# In the text", "Сирники: Додати ванільний [цукор]."]);
    await ws.writeOutside("Нова.md", "Нова: цукор.\n");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => shown().slice(1).sort()).toEqual(["Нова: Нова: [цукор].", "Сирники: Додати ванільний [цукор]."]);
  });

  test("says what it couldn't search, always", async () => {
    await restart(
      {
        ...FILES,
        "Locked.md": "цукор\n",
        ".Away.md.icloud": "x",
        "Secret.md": { symlink: "../secret.md" } as unknown as string,
        "Dropped.md": { symlink: ".trash/Gone.md" } as unknown as string,
      },
      async (ws) => {
        await ws.writeOutside("../secret.md", "цукор\n");
        await ws.setMode("Locked.md", 0);
      },
    );
    await openPanel();
    await searchFor("цукор");
    expect(shown()).toHaveLength(3);
    const missed = "Not searched: 1 page only in iCloud, 1 page that can’t be read";
    expect(status()).toContain(missed);
    expect(status()).toContain("6 pages searched");
    // A link out of the notebook and one to a deleted page have a row in the
    // sidebar, but are never found.
    for (const name of ["secret", "dropped", "gone"]) {
      await searchFor(name);
      expect(panel()!.textContent).toContain("Nothing found");
      expect(status()).toContain(missed);
    }
    await searchFor("locked");
    expect(shown()).toEqual(["# Pages", "[Locked]"]);
  });

  test("a search that can't be made says why, names are still found", async () => {
    await ws.writeOutside(".notebookignore", "Code\n");
    await openPanel();
    await expect.poll(() => shown().length).toBeGreaterThan(1);
    await ws.setMode(".notebookignore", 0);
    await userEvent.fill(field(), "Привіт");
    await expect.poll(status).toMatch(/^The text wasn’t searched: .*\.notebookignore/);
    expect(shown()).toEqual(["# Pages", "[Привіт]"]);
    await userEvent.fill(field(), "немаєтакого");
    await expect.poll(status).toMatch(/^The text wasn’t searched/);
    expect(panel()!.textContent).not.toContain("Nothing found");
  });

  test("long lists are cut, and the rest is one key away", async () => {
    await restart(Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`Notes/Note ${i + 1}.md`, "спільне слово\n"])));
    await openPanel();
    await searchFor("note");
    // (Their folder has no page, and is found by its name too.)
    expect(shown()).toEqual(["# Pages", ...[1, 2, 3, 4, 5, 6].map((n) => `[Note] ${n}`), "Show more (84 left)", "# Folders", "[Note]s"]);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{Enter}");
    expect(shown()).toHaveLength(1 + 56 + 1 + 2);
    expect(chosen()).toBe("Note 7");
    await searchFor("спільне");
    expect(shown().at(-1)).toBe("Show more (70 left)");
    expect(said()).toBe("90 pages by text");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    await expect.poll(() => shown().at(-1)).toBe("Show more (20 left)");
  });

  test("the chosen row stays in view, the first one with its section's title", async () => {
    await restart(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Note ${i + 1}.md`, "спільне слово\n"])));
    await openPanel();
    await searchFor("спільне");
    const list = host.querySelector<HTMLElement>(".search-results")!;
    const visible = () => {
      const box = list.getBoundingClientRect();
      const row = list.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
      return row.top >= box.top && row.bottom <= box.bottom;
    };
    for (let i = 0; i < 20; i++) {
      await userEvent.keyboard("{ArrowDown}");
      expect(visible()).toBe(true);
    }
    expect(list.scrollTop).toBeGreaterThan(100);
    await userEvent.keyboard("{PageUp}{PageUp}{PageUp}");
    expect(list.scrollTop).toBe(0);
  });

  test("a click opens a row, a click beside the panel closes it", async () => {
    await openPanel();
    await searchFor("цукор");
    await userEvent.click(host.querySelectorAll(".search-row")[1]);
    await expect.poll(pageTitle).toMatch(/Борщ|Сирники/);
    await openPanel();
    await userEvent.click(host.querySelector(".search-layer")!, { position: { x: 5, y: 5 } });
    expect(panel()).toBeNull();
  });

  test("a match in the page's settings: they are shown, opened", async () => {
    await openPanel();
    await searchFor("кухня");
    expect(shown()).toEqual(["# In the text", "Рецепти: tags: [[кухня]]"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Рецепти");
    await expect.poll(() => host.querySelector<HTMLDetailsElement>(".properties")?.open).toBe(true);
  });

  test("a screen reader hears a combobox, its results and the one chosen", async () => {
    await openPanel();
    await searchFor("сирник");
    const input = field();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(input.getAttribute("aria-controls")!)!;
    expect(list.getAttribute("role")).toBe("listbox");
    expect(Array.from(list.querySelectorAll('[role="group"]'), (group) => group.getAttribute("aria-label"))).toEqual(["Pages", "In the text"]);
    const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!)!;
    expect(active().getAttribute("aria-label")).toBe("Сирники, in Рецепти");
    expect(active().getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{ArrowDown}");
    expect(active().getAttribute("aria-label")).toBe("Сирники, in Рецепти: Для сирників.");
    expect(document.activeElement).toBe(input);
    // Tab has nowhere to go: the keyboard stays in the panel.
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(input);
    expect(said()).toBe("1 page by name, 1 by text");
    await searchFor("немаєтакого");
    expect(said()).toBe("Nothing found");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  });

  test("searching writes nothing, in the notebook or beside it", async () => {
    const before = await ws.tree();
    await openPage("Сирники");
    await openPanel();
    await searchFor("цукор");
    await userEvent.keyboard("{Enter}");
    await openPanel();
    await searchFor("plan");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Plan");
    expect(await ws.tree()).toEqual(before);
    // (Where the person is in the notebook is kept by the app, outside it: the page
    // opened, and nothing of what was looked for.)
    const places = ws.calls.filter((c) => c.cmd === "write_place");
    expect(JSON.stringify(places)).not.toMatch(/цукор|query/);
    expect(ws.calls.filter((c) => !places.includes(c) && /write|move|create|save|restore|trash_e|remove/.test(c.cmd))).toEqual([]);
  });
});

describe("Escape goes back exactly where the person was", () => {
  /** The caret: the text it is in and how far. */
  const caret = () => {
    const selection = document.getSelection()!;
    return { text: selection.anchorNode?.textContent, offset: selection.anchorOffset, collapsed: selection.isCollapsed };
  };

  test("in the page: the caret and the scroll", async () => {
    await openPage("Сирники");
    const line = Array.from(editor().querySelectorAll("p")).find((p) => p.textContent === "Додати ванільний цукор.")!;
    line.scrollIntoView({ block: "center" });
    await userEvent.click(line, { position: { x: 40, y: 12 } });
    const was = caret();
    expect(was).toMatchObject({ text: "Додати ", collapsed: true });
    expect(was.offset).toBeGreaterThan(0);
    const scroll = pane().scrollTop;
    expect(scroll).toBeGreaterThan(300);
    await openPanel();
    await searchFor("борщ");
    await userEvent.keyboard("{ArrowDown}{Escape}");
    expect(panel()).toBeNull();
    expect(pane().scrollTop).toBe(scroll);
    expect(caret()).toEqual(was);
    await userEvent.keyboard("X");
    const typed = `${"Додати".slice(0, was.offset)}X${"Додати".slice(was.offset)}`;
    await expect.poll(() => ws.read("Рецепти/Сирники.md")).toContain(`${typed} **ванільний** цукор.`);
    expect(Math.abs(pane().scrollTop - scroll)).toBeLessThan(3);
  });

  test("from the sidebar's button too", async () => {
    await openPage("Привіт");
    await userEvent.click(Array.from(editor().querySelectorAll("p")).at(-1)!, { position: { x: 1, y: 12 } });
    await userEvent.click(host.querySelector('button[aria-label="Search"]')!);
    await searchFor("борщ");
    await userEvent.keyboard("{Escape}Ось");
    await expect.poll(() => ws.read("Привіт.md")).toContain("\nОсьТут кінчається");
  });

  test("a page scrolled away from its caret", async () => {
    await openPage("Сирники");
    await userEvent.click(editor().querySelector("p")!);
    pane().scrollTop = 1200;
    await openPanel();
    await searchFor("борщ");
    await userEvent.keyboard("{Escape}");
    await new Promise((r) => setTimeout(r, 100));
    expect(pane().scrollTop).toBe(1200);
    expect(editor().contains(document.activeElement)).toBe(true);
  });

  test("a selection in the page", async () => {
    await openPage("Привіт");
    await userEvent.dblClick(editor().querySelector("p")!, { position: { x: 15, y: 10 } });
    expect(document.getSelection()!.toString().trim()).toBe("Перша");
    await openPanel();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.getSelection()!.toString().trim()).toBe("Перша");
    await userEvent.keyboard("Друга");
    await expect.poll(() => ws.read("Привіт.md")).toMatch(/^Друга сторінка\./);
  });

  test("in a code block", async () => {
    await openPage("Code");
    await expect.poll(() => host.querySelectorAll(".cm-line").length).toBe(2);
    await userEvent.click(host.querySelectorAll(".cm-line")[1]);
    await userEvent.keyboard("{Home}{ArrowRight}{ArrowRight}");
    await openPanel();
    await searchFor("sugar");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("X");
    await expect.poll(() => ws.read("Code.md")).toContain("coXnst salt = 2;");
  });

  test("in ⌘F's field", async () => {
    await openPage("Привіт");
    await press("f");
    await userEvent.keyboard("рядок");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await openPanel();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("X");
    expect(host.querySelector<HTMLInputElement>(".find-bar input")!.value).toBe("рядXок");
  });

  test("a page with edits that can't be saved stays, and says why", async () => {
    await openPage("Привіт");
    await userEvent.click(editor().querySelector("p")!);
    await userEvent.keyboard("{End} моє");
    await ws.writeOutside("Привіт.md", "Чуже.\n");
    await expect.poll(() => host.querySelector(".banner.warning")).not.toBeNull();
    await openPanel();
    await searchFor("борщ");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.querySelector(".banner.warning")!.textContent).toContain("Choose what to keep");
    expect(pageTitle()).toBe("Привіт");
    expect(editor().contains(document.activeElement)).toBe(true);
  });
});

describe("⌘F", () => {
  const bar = () => host.querySelector<HTMLElement>(".find-bar");
  const found = () => host.querySelector(".find-count")?.textContent;

  test("finds as it is typed, Enter and ⌘G step, Escape leaves the match selected", async () => {
    await openPage("Сирники");
    await press("f");
    expect(document.activeElement).toBe(bar()!.querySelector("input"));
    await userEvent.keyboard("просто");
    expect(found()).toBe("1 of 80");
    await userEvent.keyboard("{Enter}");
    expect(found()).toBe("2 of 80");
    await press("g");
    expect(found()).toBe("3 of 80");
    await press("g", true);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}{Shift>}{Enter}{/Shift}");
    expect(found()).toBe("80 of 80");
    await userEvent.fill(bar()!.querySelector("input")!, "немає");
    expect(found()).toBe("Not found");
    await userEvent.fill(bar()!.querySelector("input")!, "ванільний");
    expect(found()).toBe("1 of 1");
    await userEvent.keyboard("{Escape}");
    expect(bar()).toBeNull();
    expect(document.getSelection()!.toString()).toBe("ванільний");
    // Next time it is there, selected, to be found again or typed over.
    await press("f");
    const input = bar()!.querySelector("input")!;
    expect([input.value, input.selectionStart, input.selectionEnd, found()]).toEqual(["ванільний", 0, 9, "1 of 1"]);
    expect(ws.writes()).toEqual([]);
  });

  test("in a code block it is the page's, not the block's own", async () => {
    await openPage("Code");
    await expect.poll(() => host.querySelectorAll(".cm-line").length).toBe(2);
    await userEvent.click(host.querySelectorAll(".cm-line")[1]);
    await press("f");
    expect(host.querySelector(".cm-panel")).toBeNull();
    await userEvent.keyboard("intro");
    expect(found()).toBe("1 of 1");
  });

  test("Escape with nothing found goes back to the caret; Done closes it", async () => {
    await openPage("Привіт");
    await userEvent.click(Array.from(editor().querySelectorAll("p")).at(-1)!, { position: { x: 1, y: 12 } });
    await press("f");
    await userEvent.keyboard("немає{Escape}Ось");
    await expect.poll(() => ws.read("Привіт.md")).toContain("\nОсьТут кінчається");
    await press("f");
    await userEvent.click(bar()!.querySelector(".find-done")!);
    expect(bar()).toBeNull();
  });

  test("Escape with nothing found scrolls back from where the search had gone", async () => {
    await openPage("Сирники");
    await userEvent.click(editor().querySelector("p")!);
    pane().scrollTop = 100;
    await press("f");
    await userEvent.keyboard("ванільний");
    await expect.poll(() => pane().scrollTop).toBeGreaterThan(500);
    await userEvent.keyboard("що{Escape}");
    expect(bar()).toBeNull();
    expect(pane().scrollTop).toBe(100);
  });

  test("goes with the page it was on; without a page the whole notebook is searched", async () => {
    await press("f");
    await expect.poll(panel).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await openPage("Plan");
    await press("f");
    await userEvent.click(Array.from(host.querySelectorAll(".row-title")).find((el) => el.textContent === "Привіт")!);
    await expect.poll(pageTitle).toBe("Привіт");
    expect(bar()).toBeNull();
    await press("f");
    await userEvent.fill(bar()!.querySelector("input")!, "рядок");
    await openPanel();
    await searchFor("борщ");
    await userEvent.keyboard("{Enter}");
    await expect.poll(pageTitle).toBe("Борщ");
    expect(bar()).toBeNull();
    expect(CSS.highlights.has("relievo-find")).toBe(false);
  });
});

test("the pages are read for the search a moment after the sidebar is there, once", async () => {
  const searches = () => ws.calls.filter((c) => c.cmd === "search_text").map((c) => c.args);
  expect(searches()).toEqual([]);
  await expect.poll(searches, { timeout: 3000 }).toEqual([{ queries: [], limit: 0, open: null }]);
  window.dispatchEvent(new Event("focus"));
  await new Promise((r) => setTimeout(r, 1300));
  expect(searches()).toHaveLength(1);
});

test("a listing that is the one before isn't worked out again", async () => {
  const setListing = vi.spyOn(PageManager.prototype, "setListing");
  const listings = () => ws.calls.filter((c) => c.cmd === "list_tree").length;
  const again = async () => {
    const before = listings();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await expect.poll(listings).toBe(before + 1);
      await new Promise((r) => setTimeout(r, 100));
    });
  };
  await again();
  expect(setListing).not.toHaveBeenCalled();
  await ws.writeOutside("Нова.md", "Нова.\n");
  await again();
  expect(setListing).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".tree")!.textContent).toContain("Нова");
  setListing.mockRestore();
});
