// The title edited where it stands (ui/PageTitle.tsx), in the whole app in WebKit
// with real keys: the same rename as Rename…, its questions and its links.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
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
  "Alpha.md": "First line.\n",
  "Alpha/Child.md": "Up to [Alpha](../Alpha.md).\n",
  "Home.md": "To [Alpha](./Alpha.md) and [[Alpha]].\n",
  "Other.md": "Other.\n",
  "Untitled.md": "No name yet.\n",
};

async function start(files: Record<string, string> = FILES) {
  ws = await createTestWorkspace(files);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => rowTitles().length).toBeGreaterThan(0);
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

const rowTitles = () => Array.from(host.querySelectorAll(".row-title")).map((el) => el.textContent);
const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const heading = () => host.querySelector<HTMLElement>(".page-title")!;
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const field = () => host.querySelector<HTMLElement>('.page-title [role="textbox"]')!;
const problem = () => host.querySelector(".page-title-problem")?.textContent ?? null;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const text = () => host.querySelector(".ProseMirror")?.textContent ?? "";
const inText = () => host.querySelector(".ProseMirror")?.contains(document.activeElement) ?? false;
const changes = () => ws.calls.filter((c) => ["write_page", "move_pages", "create_page"].includes(c.cmd));
const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));

async function openRow(name: string) {
  await userEvent.click(row(name));
  await expect.poll(title).toBe(name);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
/** Clicks the title and selects all of it, as a triple click does. */
async function selectTitle() {
  await userEvent.tripleClick(field());
  expect(document.activeElement).toBe(field());
}

describe("typed over", () => {
  test("Enter renames the page with its folder, every link follows, and the next words are its text", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    // Nobody waits for the rename: the sentence goes on right after Enter.
    await userEvent.keyboard("First page{Enter}Typed at once. ");
    await expect.poll(title).toBe("First page");
    await expect.poll(inText).toBe(true);
    await expect.poll(text).toBe("Typed at once. First line.");
    await expect.poll(async () => (await ws.tree()).sort()).toEqual(["First page.md", "First page/Child.md", "Home.md", "Other.md", "Untitled.md"]);
    // (On a line of its own above the text, whatever that begins with.)
    await expect.poll(() => ws.read("First page.md")).toBe("Typed at once. \n\nFirst line.\n");
    expect(await ws.read("Home.md")).toBe("To [First page](./First%20page.md) and [[First page]].\n");
    const links = await commands.linkReferences(ws.root);
    expect(links.map((r) => r.verdict)).toEqual(["ok", "ok", "ok"]);
    expect(rowTitles()).toEqual(["First page", "Home", "Other", "Untitled"]);
  });

  test("Escape takes the old one back, renames nothing and goes to the text", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Something");
    expect(title()).toBe("Something");
    await userEvent.keyboard("{Escape}");
    expect(title()).toBe("Alpha");
    expect(inText()).toBe(true);
    await settle();
    expect(changes()).toEqual([]);
  });

  test("a click in the text renames it, and the caret is where the click was", async () => {
    await start({ ...FILES, "Alpha.md": "One.\n\nTwo.\n" });
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta");
    const second = host.querySelectorAll<HTMLElement>(".ProseMirror p")[1];
    await userEvent.click(second, { position: { x: 200, y: 8 } });
    await expect.poll(() => rowTitles()[0]).toBe("Beta");
    await expect.poll(inText).toBe(true);
    await userEvent.keyboard("!");
    await expect.poll(() => ws.read("Beta.md")).toBe("One.\n\nTwo.!\n");
  });

  /** Keys at a person's pace: the page goes and comes back between them. */
  const typeOn = async (words: string) => {
    for (const key of words) {
      await userEvent.keyboard(key === " " ? "{ }" : key);
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  test("what is typed on after that click is in the text, also while the page is away for its new name", async () => {
    await start({ ...FILES, "Alpha.md": "One.\n\nTwo.\n" });
    ws.delayMoves(300);
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta");
    await userEvent.click(host.querySelectorAll<HTMLElement>(".ProseMirror p")[1], { position: { x: 200, y: 8 } });
    await typeOn(" milk and eggs");
    await expect.poll(() => rowTitles()[0]).toBe("Beta");
    await expect.poll(() => ws.read("Beta.md")).toBe("One.\n\nTwo. milk and eggs\n");
  });

  test("another page opened meanwhile: what was typed for the first is said, and is in no other", async () => {
    await start();
    ws.delayMoves(600);
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!, { position: { x: 200, y: 8 } });
    await expect.poll(() => host.querySelector(".ProseMirror")).toBeNull();
    await typeOn("milk");
    await userEvent.click(row("Other"));
    await expect.poll(rowTitles).toContain("Beta");
    await expect.poll(title).toBe("Other");
    await settle();
    expect(await ws.read("Other.md")).toBe(FILES["Other.md"]);
    expect(host.textContent).toContain("milk");
  });

  test("another page opened after Enter and some words: they are said too", async () => {
    await start();
    ws.delayMoves(600);
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta{Enter}");
    await typeOn("milk");
    await userEvent.click(row("Other"));
    await expect.poll(rowTitles).toContain("Beta");
    await expect.poll(title).toBe("Other");
    await settle();
    expect(await ws.read("Other.md")).toBe(FILES["Other.md"]);
    expect(host.textContent).toContain("“milk” isn't in “Beta”");
  });

  test("another page clicked with the title half typed: it is renamed, and the other page stays open", async () => {
    await start();
    ws.delayMoves(300);
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta");
    await userEvent.click(row("Other"));
    await expect.poll(title).toBe("Other");
    await expect.poll(rowTitles).toContain("Beta");
    await settle();
    expect(title()).toBe("Other");
    expect(await ws.read("Beta.md")).toBe(FILES["Alpha.md"]);
  });

  test("a page opened while the rename is under way isn't left again", async () => {
    await start();
    ws.delayMoves(400);
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta{Enter}");
    await userEvent.click(row("Other"));
    await expect.poll(rowTitles).toContain("Beta");
    await settle();
    expect(title()).toBe("Other");
  });

  test("the title stays on screen while its page is closed for the rename", async () => {
    await start();
    ws.delayMoves(200);
    await openRow("Alpha");
    await selectTitle();
    const seen = new Set<string | null>();
    const watch = new MutationObserver(() => seen.add(title()));
    watch.observe(host, { childList: true, subtree: true, characterData: true });
    await userEvent.keyboard("{Backspace}Beta{Enter}");
    await expect.poll(() => host.querySelector(".page-editor")).not.toBeNull();
    await expect.poll(rowTitles).toContain("Beta");
    await settle();
    watch.disconnect();
    expect(seen).not.toContain(null);
    expect(seen).not.toContain("Alpha");
    expect(host.querySelector(".empty-state")).toBeNull();
  });
});

describe("what isn't a rename", () => {
  test("the name it has, in another form or with spaces around it, and no name at all", async () => {
    await start({ "Кафе\u0301.md": "x\n", "Other.md": "y\n" });
    await userEvent.click(host.querySelector<HTMLElement>(".row-title")!);
    await expect.poll(title).not.toBeNull();
    const was = title()!;
    for (const typed of [` ${was.normalize("NFC")} `, "   "]) {
      await selectTitle();
      document.execCommand("insertText", false, typed);
      await userEvent.keyboard("{Enter}");
      await settle();
      expect(title()).toBe(was);
      expect(inText()).toBe(true);
    }
    expect(changes()).toEqual([]);
  });

  test("opening a page and clicking its title", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.click(field());
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await settle();
    expect(changes()).toEqual([]);
  });
});

describe("what stops it", () => {
  test("a taken name is said under the title, which stays as typed to be changed; nothing changes", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Home{Enter}");
    await expect.poll(problem).toBe("“Home” is taken: another page or folder here has that name.");
    expect(title()).toBe("Home");
    expect(document.activeElement).toBe(field());
    expect((await ws.tree()).sort()).toEqual(Object.keys(FILES).sort());
    await userEvent.keyboard(" 2");
    expect(problem()).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.poll(rowTitles).toContain("Home 2");
    expect(problem()).toBeNull();
  });

  test("a taken name with the next words typed at once: they are a line above the text, over none of it (an outside reviewer, 2026-12-24)", async () => {
    await start({ ...FILES, "Alpha.md": "Call Sam today.\n" });
    await openRow("Alpha");
    await userEvent.dblClick(host.querySelector<HTMLElement>(".ProseMirror p")!, { position: { x: 12, y: 8 } });
    expect(document.getSelection()!.toString().trim()).toBe("Call");
    ws.delayReads(20);
    await selectTitle();
    await userEvent.keyboard("Home{Enter}X");
    await expect.poll(problem).toContain("“Home” is taken");
    // The title is still what is being written.
    expect(document.activeElement).toBe(field());
    expect(title()).toBe("Home");
    await expect.poll(() => ws.read("Alpha.md")).toBe("X\n\nCall Sam today.\n");
  });

  test("after a click elsewhere the title is the page's own again, and why is still said", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Home");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await expect.poll(problem).toContain("“Home” is taken");
    expect(title()).toBe("Alpha");
    await openRow("Other");
    expect(problem()).toBeNull();
  });

  test("a name a page in another folder has asks the same question; Cancel keeps the old one", async () => {
    await start({ "Alpha.md": "x\n", "Deep/In/Child.md": "child\n", "Home.md": "[[Child]]\n" });
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Child{Enter}");
    await expect.poll(() => dialog()?.textContent ?? "").toContain("[[Child]]");
    await userEvent.keyboard("{Escape}");
    await expect.poll(dialog).toBeNull();
    expect(title()).toBe("Alpha");
    expect(changes()).toEqual([]);
    // Answered, it goes on, and the person in the text.
    await selectTitle();
    await userEvent.keyboard("Child{Enter}");
    await expect.poll(() => dialog()?.textContent ?? "").toContain("[[Child]]");
    await userEvent.click(Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Add the folder to the links")!);
    await expect.poll(title).toBe("Child");
    await expect.poll(inText).toBe(true);
    expect(await ws.read("Home.md")).toBe("[[In/Child]]\n");
  });

  test("a read-only notebook's title is no field", async () => {
    await start({ ...FILES, ".notebook-app/format.json": '{"format": "99.0"}' });
    await userEvent.click(row("Alpha"));
    await expect.poll(title).toBe("Alpha");
    expect(heading().querySelector("[contenteditable]")).toBeNull();
  });
});

describe("a page without a name", () => {
  test("its title is an invitation: a click takes it whole, and what is typed is the name", async () => {
    await start();
    await openRow("Untitled");
    expect(heading().classList.contains("unnamed")).toBe(true);
    const pale = getComputedStyle(field()).color;
    await userEvent.click(field());
    await userEvent.keyboard("Shopping");
    // What is typed is a name, not the invitation.
    expect(getComputedStyle(field()).color).not.toBe(pale);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rowTitles).toContain("Shopping");
    expect(heading().classList.contains("unnamed")).toBe(false);
    expect(await ws.read("Shopping.md")).toBe("No name yet.\n");
  });

  test("made without a name, it has the caret in its title, also for what is typed at once", async () => {
    await start({ "Alpha.md": "x\n" });
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(dialog).not.toBeNull();
    await userEvent.keyboard("{Enter}Ideas");
    await expect.poll(title).toBe("Ideas");
    expect(document.activeElement).toBe(field());
    await userEvent.keyboard(" for spring{Enter}The first one.");
    await expect.poll(rowTitles).toContain("Ideas for spring");
    await expect.poll(() => ws.read("Ideas for spring.md")).toBe("The first one.\n");
  });

  test("made with a name, what is typed at once is its text", async () => {
    await start({ "Alpha.md": "x\n" });
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(dialog).not.toBeNull();
    await userEvent.keyboard("Ideas{Enter}One.{Enter}Two");
    await expect.poll(title).toBe("Ideas");
    await expect.poll(() => ws.read("Ideas.md")).toBe("One.\n\nTwo\n");
  });
});

describe("Enter in the title", () => {
  test("starts a line above the text, whatever that begins with; left empty it isn't in the file", async () => {
    await start({ "Alpha.md": "# Monday\n\n- [ ] tea\n" });
    await openRow("Alpha");
    await userEvent.click(field());
    await userEvent.keyboard("{Enter}");
    expect(inText()).toBe(true);
    // A second time: the same line, not one more.
    await userEvent.click(field());
    await userEvent.keyboard("{Enter}");
    expect(Array.from(host.querySelector(".ProseMirror")!.children, (el) => el.tagName).filter((tag) => tag !== "DIV")).toEqual(["P", "H1", "UL", "P"]);
    await settle();
    expect(changes()).toEqual([]);
    await userEvent.keyboard("Before it.");
    await expect.poll(() => ws.read("Alpha.md")).toBe("Before it.\n\n# Monday\n\n- [ ] tea\n");
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => ws.read("Alpha.md")).toBe("# Monday\n\n- [ ] tea\n");
  });

  test("Escape goes back to where the caret was", async () => {
    await start({ "Alpha.md": "One\n\nTwo\n" });
    await openRow("Alpha");
    await userEvent.click(host.querySelectorAll<HTMLElement>(".ProseMirror p")[1]);
    await userEvent.keyboard("{F2}{Escape}{Meta>}{ArrowRight}{/Meta}!");
    await expect.poll(() => ws.read("Alpha.md")).toBe("One\n\nTwo!\n");
  });
});

test("a long name wraps, and a pasted one is one line of plain text", async () => {
  await start();
  await openRow("Alpha");
  await selectTitle();
  const data = new DataTransfer();
  data.setData("text/plain", "Two\nlines");
  data.setData("text/html", "<b>Two</b><br>lines");
  field().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  expect(title()).toBe("Two lines");
  expect(field().children).toHaveLength(0);
});

// (Code review, 2026-12-25: a name typed and not yet entered, and words typed while the
// page is closed for its rename, were nowhere when the app ended.)
describe.each([
  ["the app's Quit", "relievo://quit-requested", { system: false }, "exit_app"],
  ["the system's quit", "relievo://quit-requested", { system: true }, "exit_app"],
  ["closing the window", "tauri://close-requested", null, "plugin:window|destroy"],
])("%s with something typed that is in no file yet", (_, event, payload, end) => {
  const quit = () => emit(event, payload);
  const ended = () => ws.calls.some((c) => c.cmd === end);
  const order = () => ws.calls.map((c) => c.cmd).filter((cmd) => ["write_page", "move_pages", end].includes(cmd));

  test("a name half typed is the page's name, once its text is safe", async () => {
    await start();
    await openRow("Alpha");
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!);
    await userEvent.keyboard("{End} More.");
    await selectTitle();
    await userEvent.keyboard("Beta");
    ws.delayMoves(200);
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect((await ws.tree()).sort()).toEqual(["Beta.md", "Beta/Child.md", "Home.md", "Other.md", "Untitled.md"]);
    expect(await ws.read("Beta.md")).toBe("First line. More.\n");
    expect(await ws.read("Home.md")).toBe("To [Beta](./Beta.md) and [[Beta]].\n");
    expect(order()[0]).toBe("write_page");
    // The next start opens the page under its new name.
    expect(JSON.stringify(ws.calls.filter((c) => c.cmd === "write_place").at(-1)?.args ?? null)).toContain("Beta.md");
    expect(order().at(-1)).toBe(end);
  });

  test("the words typed right after Enter are in the page", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    ws.delayMoves(300);
    await userEvent.keyboard("Beta{Enter}Typed at once.");
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect(await ws.read("Beta.md")).toBe("Typed at once.\n\nFirst line.\n");
  });

  test("the words typed while a new page is being made are in it", async () => {
    await start({ "Alpha.md": "x\n" });
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(dialog).not.toBeNull();
    ws.delayListings(150);
    await userEvent.keyboard("Ideas{Enter}One.");
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect(await ws.read("Ideas.md")).toBe("One.\n");
  });

  test("a taken name keeps the app open and is said, with the name still there; asked again, it ends", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Other");
    await quit();
    await expect.poll(problem).not.toBeNull();
    await settle();
    // (Pressed twice in a row it is one wish: nobody could read it yet.)
    await quit();
    await settle();
    expect([ended(), title()]).toEqual([false, "Other"]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect((await ws.tree()).sort()).toEqual(Object.keys(FILES).sort());
  });

  test("a name that needs an answer keeps the app open with the question; asked again, it ends", async () => {
    await start({ "Alpha.md": "x\n", "Deep/In/Child.md": "child\n", "Home.md": "[[Child]]\n" });
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Child");
    await quit();
    await expect.poll(dialog).not.toBeNull();
    await settle();
    expect(ended()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
  });

  test("asked twice at once, it ends after the rename, not before", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Beta");
    ws.delayMoves(400);
    void quit();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect((await ws.tree()).sort()).toContain("Beta.md");
    expect(order().indexOf("move_pages")).toBeLessThan(order().indexOf(end));
  });

  test("words typed for a page without a name are its name", async () => {
    await start({ "Alpha.md": "x\n" });
    await userEvent.click(host.querySelector<HTMLElement>('.sidebar button[aria-label="New page"]')!);
    await expect.poll(dialog).not.toBeNull();
    ws.delayListings(150);
    await userEvent.keyboard("{Enter}Ideas");
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect((await ws.tree()).sort()).toEqual(["Alpha.md", "Ideas.md"]);
  });

  test("a question answered: it ends once that rename is done", async () => {
    await start({ "Alpha.md": "x\n", "Deep/In/Child.md": "child\n", "Home.md": "[[Child]]\n" });
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("Child");
    await quit();
    await expect.poll(dialog).not.toBeNull();
    ws.delayMoves(500);
    await userEvent.click(Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Add the folder to the links")!);
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect(await ws.tree()).toContain("Child.md");
    expect(order().indexOf("move_pages")).toBeLessThan(order().indexOf(end));
  });

  test("a title left empty, or as it is, holds nothing", async () => {
    await start();
    await openRow("Alpha");
    await selectTitle();
    await userEvent.keyboard("{Backspace}");
    await quit();
    await expect.poll(ended, { timeout: 5000 }).toBe(true);
    expect(changes()).toEqual([]);
  });
});
