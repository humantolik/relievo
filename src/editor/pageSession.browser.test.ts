// Runs the real Milkdown Crepe in WebKit with real keyboard and mouse
// input (Playwright). Only the bridge to Rust is replaced: page reads and
// writes go to real files in a temp folder, and every write is recorded.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import nativeMd from "../../fixtures/phase1/native.md?raw";
import foreignMd from "../../fixtures/phase1/foreign.md?raw";
import otherMd from "../../fixtures/phase1/other.md?raw";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { editorMarkdown, splitMarkdownFile } from "../lib/markdownFile";
import { TRASH_DIR } from "../lib/workspaceLayout";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager, type SessionTimings } from "./pageManager";
import { PageSession } from "./pageSession";

// The serializer the session uses throws on a page whose Markdown would
// contain `serializerFails.on`, like a bug in a syntax module that throws on
// one construct. Otherwise it is the real one.
const serializerFails = vi.hoisted(() => ({ on: null as string | null }));
// Each call also takes at least `slowSerializer.ms` (a long page).
const slowSerializer = vi.hoisted(() => ({ ms: 0, calls: 0 }));
vi.mock("./editorSetup", async (importOriginal) => {
  const setup = await importOriginal<typeof import("./editorSetup")>();
  const slowOrFailing =
    <A extends unknown[], T>(write: (...args: A) => T, own: (written: T) => string) =>
    (...args: A): T => {
      slowSerializer.calls++;
      const until = performance.now() + slowSerializer.ms;
      while (performance.now() < until) {
        // busy, as a long page keeps the main thread
      }
      const written = write(...args);
      if (serializerFails.on !== null && own(written).includes(serializerFails.on)) throw new Error("serializer exploded");
      return written;
    };
  return {
    ...setup,
    serializeBody: slowOrFailing(setup.serializeBody, (text) => text),
    rememberOpened: slowOrFailing(setup.rememberOpened, (text) => text),
    composeBody: slowOrFailing(setup.composeBody, ({ own }) => own),
  };
});

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

const FILES = {
  "Native.md": nativeMd,
  "Foreign.md": foreignMd,
  "Other.md": otherMd,
};

/** The whole workspace as `ws.tree()` lists it: the starting pages plus `extra`. */
const treeWith = (...extra: string[]) => [...Object.keys(FILES), ...extra].sort();

beforeEach(async () => {
  serializerFails.on = null;
  slowSerializer.ms = 0;
  ws = await createTestWorkspace(FILES);
  container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  vi.restoreAllMocks();
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** Starts over with a manager whose pages use these timings. */
function useTimings(timings: SessionTimings) {
  manager.dispose();
  manager = new PageManager(serializedPageStore(tauriPageStore), timings);
  manager.attach(container);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const editorRoot = () => container.querySelector(".ProseMirror") as HTMLElement;

/** The block element (p, td, li...) whose text includes `text`. */
function block(selector: string, text: string): HTMLElement {
  const match = Array.from(editorRoot().querySelectorAll<HTMLElement>(selector)).find((el) =>
    el.textContent?.includes(text),
  );
  if (!match) throw new Error(`no <${selector}> containing ${JSON.stringify(text)}`);
  return match;
}

/** Clicks at the right end of a one-line block, which puts the caret at its end. */
async function clickEnd(el: HTMLElement) {
  const box = el.getBoundingClientRect();
  await userEvent.click(el, { position: { x: box.width - 2, y: box.height / 2 } });
}

/** Pastes an image file (one copied in Finder) at the end of `el`. */
async function pasteImageAtEnd(el: HTMLElement, name: string) {
  await clickEnd(el);
  const png = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );
  const data = new DataTransfer();
  data.items.add(new File([png], name, { type: "image/png" }));
  editorRoot().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

async function openPage(path: string) {
  expect(await manager.open(path)).toBe(true);
  expect(manager.session?.status.state).toBe("clean");
}

/** Native.md changed outside, then "!" typed: the save is refused and the
 * page stays open with the edit. */
async function conflictWithEdit() {
  await openPage("Native.md");
  await ws.writeOutside("Native.md", "Changed in another app.\n");
  await clickEnd(block("p", "Plain paragraph"));
  await userEvent.keyboard("!");
  expect(await manager.open("Other.md")).toBe(false);
  expect(manager.session!.status.state).toBe("conflict");
}

/** Native.md's text with `typed` at the end of its first paragraph. */
const edited = (typed: string) => nativeMd.replace("and `code`.", `and \`code\`.${typed}`);

describe("while a page loads", () => {
  test("nothing in it can be typed in or clicked, and it opens up once it's ready", async () => {
    const opening = manager.open("Native.md");
    await expect.poll(() => container.querySelector<HTMLElement>(".page-editor")?.inert, { interval: 1 }).toBe(true);
    expect(await opening).toBe(true);
    expect(container.querySelector<HTMLElement>(".page-editor")!.inert).toBe(false);
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
  });

  test("a read-only page opens up too, for its links, but stays read-only", async () => {
    manager.setReadOnly(true);
    expect(await manager.open("Native.md")).toBe(true);
    expect(container.querySelector<HTMLElement>(".page-editor")!.inert).toBe(false);
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");
  });
});

describe("a code block already in the file", () => {
  const CODE = "Above.\n\n```\n    indented\n```\n";
  const content = () => container.querySelector(".cm-content")?.textContent;

  async function openCode(options: { readOnly?: boolean } = {}) {
    await ws.writeOutside("Code.md", CODE);
    if (options.readOnly) manager.setReadOnly(true);
    await openPage("Code.md");
    await expect.poll(content).toBe("    indented");
  }

  test("takes typing, and the edit is saved", async () => {
    await openCode();
    await userEvent.click(container.querySelector(".cm-line")!);
    await userEvent.keyboard("Q");
    await expect.poll(() => content()?.includes("Q")).toBe(true);
    await expect.poll(() => ws.read("Code.md")).toContain("Q");
  });

  test("outdents and indents with Mod+[ and Mod+]", async () => {
    await openCode();
    await userEvent.click(container.querySelector(".cm-line")!);
    const press = (key: string) =>
      container
        .querySelector(".cm-content")!
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, metaKey: navigator.platform.startsWith("Mac"), ctrlKey: !navigator.platform.startsWith("Mac") }));
    press("[");
    await expect.poll(content).toBe("  indented");
    press("]");
    await expect.poll(content).toBe("    indented");
  });

  test("refuses typing on a read-only page", async () => {
    await openCode({ readOnly: true });
    await userEvent.click(container.querySelector(".cm-line")!);
    await userEvent.keyboard("Q");
    await new Promise((r) => setTimeout(r, 300));
    expect(content()).toBe("    indented");
    expect(await ws.read("Code.md")).toBe(CODE);
  });
});

describe("opening and closing without edits never writes", () => {
  test.each([
    ["Native.md", nativeMd],
    ["Foreign.md", foreignMd],
  ])("%s: open, then close", async (path, original) => {
    const before = await ws.snapshot(path);
    await openPage(path);

    const body = editorMarkdown(splitMarkdownFile(original));
    if (path === "Native.md") {
      // Native style: Milkdown gives back exactly the same text.
      expect(manager.session!.currentMarkdown()).toBe(body);
    } else {
      // Foreign style: Milkdown would rewrite it, so only the guard keeps the file as is.
      expect(manager.session!.currentMarkdown()).not.toBe(body);
    }

    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot(path)).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("open one page, then switch to others", async () => {
    const before = await Promise.all(["Native.md", "Foreign.md", "Other.md"].map((p) => ws.snapshot(p)));
    await openPage("Foreign.md");
    await openPage("Native.md");
    await openPage("Other.md");
    await openPage("Foreign.md");
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await Promise.all(["Native.md", "Foreign.md", "Other.md"].map((p) => ws.snapshot(p)))).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test.each(["Native.md", "Foreign.md"])("%s: clicks, arrow keys and selecting text are not edits", async (path) => {
    const before = await ws.snapshot(path);
    await openPage(path);

    await userEvent.click(editorRoot().querySelector("h1, h2")!);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowRight}{ArrowUp}");
    await userEvent.click(editorRoot().querySelector("td")!);
    await userEvent.dblClick(editorRoot().querySelector("p")!);
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
    // The end of the document is where Milkdown adds its trailing paragraph.
    await userEvent.click(editorRoot().lastElementChild as HTMLElement);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await manager.flushAll();
    await new Promise((r) => setTimeout(r, 700));

    expect(manager.session!.isDirty).toBe(false);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot(path)).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("changes the editor makes by itself are not edits", async () => {
    const before = await ws.snapshot("Foreign.md");
    await openPage("Foreign.md");
    const view = manager.session!.view!;

    // No user input at all: e.g. a plugin reacting to something on its own.
    view.dispatch(view.state.tr.insertText("by itself ", 1));
    expect(manager.session!.isDirty).toBe(false);

    // Right after a click (user input, but not an edit), plugin housekeeping
    // and plugin follow-up changes still don't count.
    await userEvent.click(block("p", "Текст з"));
    view.dispatch(view.state.tr.insertText("housekeeping ", 1).setMeta("addToHistory", false));
    view.dispatch(view.state.tr.insertText("appended ", 1).setMeta("appendedTransaction", view.state.tr));
    expect(manager.session!.isDirty).toBe(false);

    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot("Foreign.md")).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test.each(["Native.md", "Foreign.md"])("%s: an edit that is undone writes nothing", async (path) => {
    const before = await ws.snapshot(path);
    await openPage(path);
    await clickEnd(block("p", path === "Native.md" ? "Plain paragraph" : "Текст з"));
    await userEvent.keyboard("!");
    expect(manager.session!.isDirty).toBe(true);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot(path)).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });
});

describe("real edits are saved", () => {
  test("one letter, closed sooner than the 500 ms autosave", async () => {
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    expect(ws.writes()).toEqual([]); // autosave hasn't fired yet

    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("one letter, then switching page right away", async () => {
    await openPage("Native.md");
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("!");
    expect(ws.writes()).toEqual([]);

    await openPage("Other.md");
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("Last paragraph.", "Last paragraph.!"));
  });

  test("one letter is autosaved after a pause", async () => {
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("saved");
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("an edit is saved before the window closes", async () => {
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    expect(await manager.flushAll()).toBe(true);
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
  });

  test("ticking a checkbox", async () => {
    await openPage("Native.md");
    const item = block("li", "open task");
    await userEvent.click(item.querySelector(".label-wrapper")!);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("- [ ] open task", "- [x] open task"));
  });

  test("editing a table cell", async () => {
    await openPage("Native.md");
    await clickEnd(block("td", "apple"));
    await userEvent.keyboard("s");
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(1);
    const table = "| Name   | Value |\n| ------ | ----- |\n| apples | 1     |\n";
    expect(await ws.read("Native.md")).toBe(
      nativeMd.replace(/\| Name {2}[\s\S]*?\| apple \| 1 {5}\|\n/, table),
    );
  });

  test("an edit in a foreign-style file keeps frontmatter and content", async () => {
    await openPage("Foreign.md");
    await clickEnd(block("p", "Текст з"));
    await userEvent.keyboard("!");
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toHaveLength(1);

    const saved = await ws.read("Foreign.md");
    const { frontmatter } = splitMarkdownFile(foreignMd);
    expect(saved.startsWith(frontmatter)).toBe(true);
    expect(saved).toContain("Текст з __жирним__ і _курсивом_.!");
    for (const words of ["Зустріч", "пункт один", "пункт два", "задача", "зроблено", "перший", "другий", "Кава", "50", "новий рядок", "код"]) {
      expect(saved).toContain(words);
    }
    expect(saved).toContain("[x] зроблено");
    expect(saved).toContain("[ ] задача");
  });
});

describe("changes made outside the app", () => {
  async function editAfterOutsideChange() {
    await openPage("Native.md");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    // The save is refused, so the page stays open with the edit.
    expect(await manager.open("Other.md")).toBe(false);
    expect(manager.session!.path).toBe("Native.md");
    expect(manager.session!.status).toMatchObject({ state: "conflict", deleted: false });
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
  }

  test("are not overwritten", async () => {
    await editAfterOutsideChange();
    expect(await manager.flushAll()).toBe(false);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
  });

  test("Keep mine moves the outside version to .trash/ first", async () => {
    await editAfterOutsideChange();
    await manager.keepMine();
    expect(manager.session!.status).toMatchObject({ state: "saved", trashed: ".trash/test-stamp outside version/Native.md" });
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.read(".trash/test-stamp outside version/Native.md")).toBe("Changed in another app.\n");
    expect(await manager.open("Other.md")).toBe(true);
  });

  test("Reload shows the outside version and writes nothing", async () => {
    await editAfterOutsideChange();
    const writesBefore = ws.writes().length;
    await manager.reload();
    expect(manager.session!.status.state).toBe("clean");
    expect(editorRoot().textContent).toContain("Changed in another app.");
    expect(await manager.open("Other.md")).toBe(true);
    expect(ws.writes()).toHaveLength(writesBefore);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
  });
});

describe("failures", () => {
  test("a failed write keeps the edit and retries after a pause, not in a loop", async () => {
    manager.dispose();
    // Short timings: the autosave fires at the 300 ms cap, fails, and the
    // retry must still wait its own 400 ms instead of going again at once.
    manager = new PageManager(serializedPageStore(tauriPageStore), { maxWaitMs: 300, retryMs: 400 });
    manager.attach(container);
    await openPage("Native.md");
    ws.failWrites(2);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");

    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("error");
    expect(manager.session!.status.message).toBe("No space left on device");
    expect(ws.writes()).toHaveLength(1);
    // Typing while the retry is pending doesn't start a write per keystroke.
    await userEvent.keyboard("?");
    await new Promise((r) => setTimeout(r, 150));
    expect(ws.writes()).toHaveLength(1);
    expect(manager.session!.status.state).toBe("error");

    // Switching pages tries again; it fails, so the page stays open.
    expect(await manager.open("Other.md")).toBe(false);
    expect(ws.writes()).toHaveLength(2);

    await expect.poll(() => manager.session!.status.state, { timeout: 3000 }).toBe("saved");
    expect(ws.writes()).toHaveLength(3);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!?"));
    expect(await manager.open("Other.md")).toBe(true);
  });

  test("a failed Keep mine keeps the choice on screen and can be tried again", async () => {
    await openPage("Native.md");
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    expect(await manager.open("Other.md")).toBe(false);

    ws.failWrites(1);
    await manager.keepMine();
    expect(manager.session!.status).toMatchObject({ state: "conflict", message: "No space left on device" });
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");

    await manager.keepMine();
    expect(manager.session!.status.state).toBe("saved");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await manager.open("Other.md")).toBe(true);
  });

  test("typing while the closing save is being written still saves everything", async () => {
    await openPage("Native.md");
    ws.delayWrites(300);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    const switching = manager.open("Other.md");
    await new Promise((r) => setTimeout(r, 100)); // the first write is in flight
    await userEvent.keyboard("?");
    expect(await switching).toBe(true);
    expect(manager.session!.path).toBe("Other.md");
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!?"));
  });

  test("closing a page while it is still loading leaves nothing behind", async () => {
    const before = await ws.snapshot("Foreign.md");
    const store = serializedPageStore(tauriPageStore);
    for (const delay of [0, 1, 5, 15, 30, 60, 120]) {
      const session = new PageSession({ path: "Foreign.md", store, container });
      await new Promise((r) => setTimeout(r, delay));
      session.destroy();
      await session.ready;
      expect(session.status.state).not.toBe("error");
      expect(container.querySelector(".page-editor")).toBeNull();
    }
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot("Foreign.md")).toEqual(before);
    expect(await ws.tree()).toEqual(treeWith());
  });
});

describe("a recovery copy of every unsaved edit (BB-13)", () => {
  const copies = () => ws.recoveries().then((r) => r.map((c) => c.text));
  const copyCalls = () => ws.calls.filter((c) => c.cmd === "write_recovery" || c.cmd === "remove_recovery");

  test("each edit goes into the copy at once, before the page is saved, and the copy goes once it is", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    await userEvent.keyboard("?");
    await expect.poll(copies).toEqual([edited("!?")]);
    const [copy] = await ws.recoveries();
    expect(copy).toMatchObject({ id: manager.session!.recoveryId, path: "Native.md" });
    // The page itself is never written in the background.
    expect(ws.writes()).toEqual([]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(await ws.tree()).toEqual(treeWith());

    // Saved, and the copy is gone by the time saving says so (a quit right
    // after leaves none behind), however long its removal takes.
    ws.delayRecoveryRemovals(300);
    expect(await manager.flushAll()).toBe(true);
    expect(await ws.read("Native.md")).toBe(edited("!?"));
    expect(await ws.recoveries()).toEqual([]);

    // The next edit makes a copy again.
    await userEvent.keyboard("#");
    await expect.poll(copies).toEqual([edited("!?#")]);
  });

  test("a page closed as if the app died keeps its last edit in the copy", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!?");
    await expect.poll(copies).toEqual([edited("!?")]);
    manager.dispose();
    await sleep(300);
    expect(await copies()).toEqual([edited("!?")]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
  });

  test("an edit made while a save is under way stays in the copy after that save", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    ws.delayWrites(600);
    const saving = manager.session!.flush();
    await expect.poll(() => manager.session!.status.state).toBe("saving");
    await userEvent.keyboard("?");
    await saving;
    expect(await ws.read("Native.md")).toBe(edited("!"));
    expect(manager.session!.isDirty).toBe(true);
    await sleep(300);
    expect(await copies()).toEqual([edited("!?")]);
    // Based on what that save wrote, so a Restore after a crash doesn't set
    // the app's own save aside as an outside version.
    const sha256 = async (text: string) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    await expect.poll(() => ws.recoveries().then((r) => r[0]?.baseHash)).toBe(await sha256(edited("!")));
    ws.delayWrites(0);
    expect(await manager.flushAll()).toBe(true);
    expect(await ws.recoveries()).toEqual([]);
  });

  test("a copy removed and a copy written never cross: the newest wish wins, in order", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    // Saved: the copy is to go. A slow removal is still under way when the
    // next edit comes, so that edit's copy is written after it.
    ws.delayRecoveryRemovals(500);
    await manager.session!.flush();
    await expect.poll(() => copyCalls().at(-1)?.cmd).toBe("remove_recovery");
    await userEvent.keyboard("?");
    await expect.poll(copies, { timeout: 3000 }).toEqual([edited("!?")]);
    const order = copyCalls().map((c) => c.cmd);
    expect(order.lastIndexOf("remove_recovery")).toBeLessThan(order.lastIndexOf("write_recovery"));
    // Long after the slow removal has landed, the newer copy is still there.
    await sleep(900);
    expect(await copies()).toEqual([edited("!?")]);
  });

  test("typing faster than a copy is written makes one write per round trip, with the latest text", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    ws.delayRecoveryWrites(400);
    await userEvent.keyboard("abcdef");
    await expect.poll(copies, { timeout: 3000 }).toEqual([edited("abcdef")]);
    const writes = ws.calls.filter((c) => c.cmd === "write_recovery");
    expect(writes.length).toBeLessThanOrEqual(3);
    expect(writes.at(-1)?.args.text).toBe(edited("abcdef"));
  });

  test("a frontmatter write a page operation hands over goes into the copy of unsaved edits", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    const text = `---\norder:\n  - "Child"\n---\n${nativeMd}`;
    const sha256 = async (t: string) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const took = await manager.session!.takeFrontmatter({ path: "Native.md", text, expectedHash: await sha256(nativeMd) }, async () => {
      await ws.writeOutside("Native.md", text);
      return sha256(text);
    });
    expect(took).toBe(true);
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => [c.text, c.baseHash]))).toEqual([
      [`---\norder:\n  - "Child"\n---\n${edited("!")}`, await sha256(text)],
    ]);
  });

  test("on a long page, the copy takes a small share of the time: not a serialization per key", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    // Each serialization takes 40 ms, as on a page of some 60 KB.
    slowSerializer.ms = 40;
    slowSerializer.calls = 0;
    for (const key of "abcdefgh") {
      await userEvent.keyboard(key);
      await sleep(60);
    }
    // Eight keys over some 0.8 s: at most one copy per 4 × 40 ms.
    expect(slowSerializer.calls).toBeLessThanOrEqual(6);
    // The last of them is in the copy soon after.
    await expect.poll(copies, { timeout: 3000 }).toEqual([edited("abcdefgh")]);
    slowSerializer.ms = 0;
  });

  test("on a long page, saving right after typing doesn't wait out the copy's pause", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    // A page that takes 250 ms to turn into Markdown: after its copy, the
    // next one waits some 1 s.
    slowSerializer.ms = 250;
    await userEvent.keyboard("!");
    await expect.poll(copies, { timeout: 3000 }).toEqual([edited("!")]);
    slowSerializer.ms = 0;
    await userEvent.keyboard("?");
    // The save puts the "?" into the page: the copy goes at once, not once
    // that pause is over.
    const started = performance.now();
    expect(await manager.flushAll()).toBe(true);
    expect(performance.now() - started).toBeLessThan(400);
    expect(await ws.read("Native.md")).toBe(edited("!?"));
    expect(await ws.recoveries()).toEqual([]);
  });

  test("a key typed while closing waits for the copy to go is saved too, and the page closes", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    ws.delayRecoveryRemovals(400);
    const switching = manager.open("Other.md");
    // Saved; closing waits for the copy's slow removal, and a key comes.
    await expect.poll(() => copyCalls().at(-1)?.cmd).toBe("remove_recovery");
    await userEvent.keyboard("?");
    expect(await switching).toBe(true);
    expect(manager.session!.path).toBe("Other.md");
    expect(await ws.read("Native.md")).toBe(edited("!?"));
    expect(await ws.recoveries()).toEqual([]);
  });

  test("a page opened and closed without an edit makes no copy", async () => {
    await openPage("Native.md");
    expect(await manager.open("Other.md")).toBe(true);
    expect(copyCalls()).toEqual([]);
    expect(await ws.recoveries()).toEqual([]);
  });
});

describe("recovery copies of edits that can't be saved", () => {
  const sha256 = async (text: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

  test("a conflict keeps the unsaved text on disk, updated on every change", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([
      nativeMd.replace("and `code`.", "and `code`.!"),
    ]);
    const [copy] = await ws.recoveries();
    expect(copy).toMatchObject({ id: manager.session!.recoveryId, path: "Native.md", baseHash: await sha256(nativeMd) });
    // The copy is kept outside the workspace, in the app's own data folder.
    expect(await ws.tree()).toEqual(treeWith());

    await userEvent.keyboard("?");
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([
      nativeMd.replace("and `code`.", "and `code`.!?"),
    ]);
    expect(ws.writes()).toHaveLength(1); // only the refused save; the copy is not the page

    await manager.keepMine();
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!?"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp outside version/Native.md`));
  });

  test("a failed write keeps a copy until the retry succeeds", async () => {
    manager.dispose();
    manager = new PageManager(serializedPageStore(tauriPageStore), { retryMs: 600 });
    manager.attach(container);
    await openPage("Native.md");
    ws.failWrites(1);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    expect(await manager.flushAll()).toBe(false);
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);

    await expect.poll(() => manager.session!.status.state, { timeout: 3000 }).toBe("saved");
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.read("Native.md")).toBe(nativeMd.replace("and `code`.", "and `code`.!"));
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("normal saving leaves no copy and nothing in the workspace", async () => {
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("saved");
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("a copy that newer unsaved text went into is not removed", async () => {
    manager.dispose();
    manager = new PageManager(serializedPageStore(tauriPageStore), { retryMs: 300 });
    manager.attach(container);
    await openPage("Native.md");
    ws.delayRecoveryWrites(1500);
    ws.failWrites(1);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    // The autosave fails (a slow recovery write starts), then the retry
    // succeeds, so that copy is to be removed once its write lands...
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("error");
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("saved");
    // ...but before it lands, a new edit can't be saved (a conflict, which
    // has no retries that would write the copy again).
    await ws.writeOutside("Native.md", "Changed in another app.\n");
    await userEvent.keyboard("?");
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("conflict");
    await new Promise((r) => setTimeout(r, 3500)); // every slow copy write has landed
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!?")]);
  }, 15000);

  test("discarding the edits keeps them in .trash/", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    await userEvent.keyboard("?");
    await manager.reload();

    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(
      nativeMd.replace("and `code`.", "and `code`.!?"),
    );
    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("edits that can't be moved to .trash/ stay on the page and in their copy, and the page says so", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    ws.failTrashRecoveries(1);
    await manager.reload();

    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    expect(manager.session!.status.state).toBe("conflict");
    expect(manager.session!.isDirty).toBe(true);
    expect(editorRoot().textContent).toContain("code.!");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([nativeMd.replace("and `code`.", "and `code`.!")]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await manager.open("Other.md")).toBe(false);

    // Still the person's page: more typing goes into the copy too.
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("?");
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([
      nativeMd.replace("and `code`.", "and `code`.!?"),
    ]);
    ws.failTrashRecoveries(1);
    await manager.reload();
    expect(manager.session!.isDirty).toBe(true);

    // Once .trash/ takes them, they go there as usual, typing or not.
    await manager.reload();
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(
      nativeMd.replace("and `code`.", "and `code`.!?"),
    );
    expect(manager.session!.status.state).toBe("clean");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("the page can't be typed in while its edits are being moved to .trash/", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    ws.delayTrashRecoveries(600);
    ws.failTrashRecoveries(1);
    const discarding = manager.reload();
    await expect.poll(() => ws.calls.some((c) => c.cmd === "trash_recovery")).toBe(true);

    // Typing while the move is under way changes nothing (another block
    // than the last click, so it can't count as a double click).
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("?");
    expect(editorRoot().textContent).not.toContain("Last paragraph.?");

    // The move fails: the page is the person's again, as it was.
    await discarding;
    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expect(editorRoot().textContent).toContain("code.!");
    expect(editorRoot().textContent).not.toContain("Last paragraph.?");
    expect(manager.session!.isDirty).toBe(true);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("discarded edits whose copy couldn't be written go to .trash/ from the page's own text", async () => {
    await ws.blockAppData();
    await conflictWithEdit();
    await userEvent.keyboard("?");
    await manager.reload();

    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!?"));
    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    expect(manager.session!.status.state).toBe("clean");
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("when the copy's latest write failed, .trash/ gets the page's text, not the older copy", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
    ws.failRecoveryWrites(100);
    await userEvent.keyboard("?");
    await manager.reload();

    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!?"));
    // The older copy is dropped with the rest.
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("edits that neither .trash/ nor a recovery copy can take stay on the page, and the page says so", async () => {
    await ws.dispose();
    ws = await createTestWorkspace({ ...FILES, [TRASH_DIR]: "a file, not a folder\n" });
    await ws.blockAppData();
    await conflictWithEdit();
    await manager.reload();

    expect(manager.getSnapshot().note).toMatch(
      /^Your edits can't be kept anywhere: the Trash can't take them \(\.trash\/ is not a folder\), and their recovery copy couldn't be saved \(.*not a directory.*\)\. They stay on this page until that is fixed\.$/,
    );
    expect(manager.session!.status.state).toBe("conflict");
    expect(manager.session!.isDirty).toBe(true);
    expect(editorRoot().textContent).toContain("code.!");
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expect(await manager.open("Other.md")).toBe(false);
    // No copy holds them, so the page can't be closed keeping one.
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(false);
    expect(await manager.closeKeepingCopy()).toBe(false);
    expect(manager.session!.path).toBe("Native.md");
    expect(editorRoot().textContent).toContain("code.!");
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith(TRASH_DIR));
  });

  test("discarded edits still reach .trash/ when their copy is removed outside the app meanwhile", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    ws.delayTrashRecoveries(500);
    const discarding = manager.reload();
    await expect.poll(() => ws.calls.some((c) => c.cmd === "trash_recovery")).toBe(true);
    await ws.removeRecoveryOutside(manager.session!.recoveryId);
    await discarding;

    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    expect(manager.session!.status.state).toBe("clean");
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("a second Use the other version, clicked while the first is under way, changes nothing", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    ws.delayTrashRecoveries(300);
    await Promise.all([manager.reload(), manager.reload()]);

    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    // Opened, then read again once.
    expect(ws.calls.filter((c) => c.cmd === "read_page")).toHaveLength(2);
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("Close and keep, clicked while a second discard is under way, does nothing once that discard works", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    ws.failTrashRecoveries(1);
    await manager.reload();
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);

    const asked = vi.spyOn(PageSession.prototype, "closeKeepingCopy");
    ws.delayTrashRecoveries(300);
    const discarding = manager.reload();
    const closing = manager.closeKeepingCopy();
    await discarding;
    expect(await closing).toBe(false);
    // The page it was clicked for is gone; the one opened in its place isn't asked.
    expect(asked).not.toHaveBeenCalled();
    expect(manager.getSnapshot()).toMatchObject({
      path: "Native.md",
      note: "Your discarded edits are in the Trash.",
    });
    expect(manager.session!.status.state).toBe("clean");
    expect(editorRoot().textContent).toContain("Changed in another app.");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });
});

describe("while edits are being put somewhere, nothing is saved (a write that keeps failing)", () => {
  /** Native.md with "!" typed while page writes fail: the save fails, it
   * is retried every `retryMs`, and a recovery copy holds the edit. */
  async function errorWithEdit(retryMs: number) {
    useTimings({ retryMs });
    await openPage("Native.md");
    ws.failWrites(1000);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("error");
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
  }

  test("a retry doesn't write the copy again after Discard my edits moved it to .trash/", async () => {
    await errorWithEdit(250);
    ws.delayTrashRecoveries(1000);
    const discarding = manager.reload();
    await expect.poll(() => ws.calls.some((c) => c.cmd === "trash_recovery")).toBe(true);
    const writes = ws.writes().length;
    // A copy written during the move would land after it.
    ws.delayRecoveryWrites(1500);
    await discarding;

    expect(ws.writes()).toHaveLength(writes);
    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    await sleep(2000); // a copy written during the move has landed by now
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  }, 15000);

  test("a retry that would work isn't made while Discard my edits moves them to .trash/", async () => {
    await errorWithEdit(600);
    // Right after a retry failed, writes work again.
    const writes = ws.writes().length;
    await expect.poll(() => ws.writes().length, { timeout: 2000 }).toBe(writes + 1);
    ws.failWrites(0);
    ws.delayTrashRecoveries(1500);
    await manager.reload();

    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    expect(ws.writes()).toHaveLength(writes + 1);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(editorRoot().textContent).not.toContain("code.!");
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  }, 15000);

  test("Try again, clicked while Discard my edits moves them to .trash/, writes nothing", async () => {
    await errorWithEdit(10000);
    ws.failWrites(0);
    ws.delayTrashRecoveries(500);
    const discarding = manager.reload();
    await expect.poll(() => ws.calls.some((c) => c.cmd === "trash_recovery")).toBe(true);
    await manager.retry();
    await discarding;

    expect(ws.writes()).toHaveLength(1);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(manager.getSnapshot().note).toBe("Your discarded edits are in the Trash.");
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("after a failed Discard my edits, saving is retried again", async () => {
    await errorWithEdit(300);
    ws.failTrashRecoveries(1);
    await manager.reload();
    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    ws.failWrites(0);

    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("saved");
    expect(await ws.read("Native.md")).toBe(edited("!"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("edits typed while a retry was written are autosaved after a failed Discard my edits", async () => {
    await errorWithEdit(10000);
    ws.failWrites(0);
    ws.delayWrites(600);
    const retrying = manager.retry();
    // More typing while that write is under way.
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("?");
    ws.failTrashRecoveries(1);
    // Waits for the write (it works, the "?" isn't in it), then fails to move the rest.
    await manager.reload();
    await retrying;
    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45)",
    );
    ws.delayWrites(0);

    await expect.poll(() => manager.session!.status.state, { timeout: 2000 }).toBe("saved");
    expect(await ws.read("Native.md")).toBe(edited("!").replace("Last paragraph.", "Last paragraph.?"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
  });

  test("a write under way when Discard my edits is clicked ends first: if it works, the note says so", async () => {
    await errorWithEdit(10000);
    ws.failWrites(0);
    ws.delayWrites(600);
    void manager.retry();
    await expect.poll(() => ws.writes().length).toBe(2);
    await manager.reload();

    expect(manager.getSnapshot().note).toBe("Your edits were saved before they could be discarded.");
    expect(manager.session!.status.state).toBe("clean");
    expect(editorRoot().textContent).toContain("code.!");
    expect(await ws.read("Native.md")).toBe(edited("!"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("Close and keep stops the retry: the page isn't saved after it closed, and the copy stays", async () => {
    await errorWithEdit(1500);
    ws.failTrashRecoveries(1);
    await manager.reload();
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    // Writes work again, and the copy's next write is slow: closing waits
    // for it longer than the retry waits.
    ws.failWrites(0);
    ws.delayRecoveryWrites(2500);
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("?");
    const writes = ws.writes().length;
    expect(await manager.closeKeepingCopy()).toBe(true);

    const withQuestion = edited("!").replace("Last paragraph.", "Last paragraph.?");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([withQuestion]);
    await sleep(2000); // longer than the retry
    expect(ws.writes()).toHaveLength(writes);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([withQuestion]);
    expect(await ws.tree()).toEqual(treeWith());
  }, 15000);

  test("a write under way when Close and keep is clicked ends first: if it works, the page stays open", async () => {
    await errorWithEdit(10000);
    ws.failTrashRecoveries(1);
    await manager.reload();
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    ws.failWrites(0);
    ws.delayWrites(600);
    void manager.retry();
    await expect.poll(() => ws.writes().length).toBe(2);

    expect(await manager.closeKeepingCopy()).toBe(false);
    expect(manager.getSnapshot()).toMatchObject({
      path: "Native.md",
      note: "Your edits were saved in the meantime, so the page stays open.",
      canCloseKeepingCopy: false,
    });
    expect(manager.session!.status.state).toBe("saved");
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expect(await ws.read("Native.md")).toBe(edited("!"));
    await expect.poll(() => ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith());
  });
});

describe("a page the editor can't turn into Markdown", () => {
  // Gate review, 2026-12-22 (gate1-data-safety.md, finding 5). No real file is
  // known to do this: the mock stands for a syntax module's bug.
  test("already when it is opened: what is typed in it isn't dropped without a word", async () => {
    serializerFails.on = "Plain paragraph";
    await manager.open("Native.md");
    expect(manager.session!.status.state).toBe("error");
    editorRoot()?.focus();
    await userEvent.keyboard("LOST");
    const typed = editorRoot()?.textContent?.includes("LOST") ?? false;
    const closed = await manager.closeCurrent();
    const kept = (await ws.recoveries()).length > 0;
    // Either it can't be typed in, or it stays open, or a copy is kept.
    expect({ typed, closed, kept }).not.toEqual({ typed: true, closed: true, kept: false });
  });

  test("can still be discarded, and the note says its edits couldn't be kept", async () => {
    await openPage("Native.md");
    serializerFails.on = "`code`.!";
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.session!.status, { timeout: 2000 }).toEqual({
      state: "error",
      message: "Couldn't turn the page into Markdown: serializer exploded",
    });
    expect(await manager.open("Other.md")).toBe(false);

    await manager.reload();
    expect(manager.getSnapshot().note).toBe(
      "Your discarded edits couldn't be kept: the page couldn't be turned into Markdown (serializer exploded).",
    );
    expect(manager.session!.status.state).toBe("clean");
    expect(editorRoot().textContent).not.toContain("code.!");
    expect(await manager.open("Other.md")).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("its recovery copy goes to .trash/, and the note says the newest changes aren't in it", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
    serializerFails.on = "`code`.!?";
    await userEvent.keyboard("?");
    await manager.reload();

    expect(manager.getSnapshot().note).toBe(
      "Your discarded edits are in the Trash, except the newest changes: the page couldn't be turned into Markdown (serializer exploded).",
    );
    expect(await ws.read(".trash/test-stamp unsaved edits/Native.md")).toBe(edited("!"));
    expect(manager.session!.status.state).toBe("clean");
    expect(await ws.recoveries()).toEqual([]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith(`${TRASH_DIR}/test-stamp unsaved edits/Native.md`));
  });

  test("when .trash/ can't take its copy, the note says what can't be kept, and the page can be closed keeping the copy", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
    serializerFails.on = "`code`.!?";
    await userEvent.keyboard("?");
    ws.failTrashRecoveries(1);
    await manager.reload();

    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be moved to the Trash, so they are still here: Operation not supported (os error 45). Their newest changes can't be turned into Markdown (serializer exploded), so they can't be kept at all.",
    );
    expect(manager.session!.status.state).toBe("conflict");
    expect(editorRoot().textContent).toContain("code.!?");
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    expect(await manager.closeKeepingCopy()).toBe(true);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith());
  });
});

// The Dock's Quit, logout, shutdown: what can't be saved may stay in its
// recovery copy, but only when the copy holds it (PageSession.keepForQuit).
describe("the system's quit request with edits that can't be saved (BB-13)", () => {
  const copies = () => ws.recoveries().then((r) => r.map((c) => c.text));

  test("writes the copy again when its last write failed, then lets the app quit", async () => {
    await conflictWithEdit();
    await expect.poll(copies).toEqual([edited("!")]);
    // Every copy write of the "!" has landed (the edit's and the conflict's).
    await sleep(300);
    // The next copy write fails once (a passing disk error): the copy on
    // disk misses the "?".
    ws.failRecoveryWrites(1);
    await userEvent.keyboard("?");
    await expect.poll(() => manager.session!.recoveryCopyFailed).toBe(true);
    expect(await copies()).toEqual([edited("!")]);

    expect(await manager.keepForQuit()).toBe(true);
    expect(await copies()).toEqual([edited("!?")]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("refuses when the newest edits can't be turned into Markdown, though the copy holds the older ones", async () => {
    useTimings({ autosaveMs: 60_000, maxWaitMs: 60_000 });
    await openPage("Native.md");
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(copies).toEqual([edited("!")]);
    serializerFails.on = "`code`.!?";
    await userEvent.keyboard("?");

    expect(await manager.keepForQuit()).toBe(false);
    expect(manager.getSnapshot().note).toBe(
      "Relievo didn't quit: your edits couldn't be saved or kept as a recovery copy, so they are still here.",
    );
    expect(editorRoot().textContent).toContain("code.!?");
    expect(await copies()).toEqual([edited("!")]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
  });
});

describe("closing a page whose discarded edits .trash/ can't take", () => {
  beforeEach(async () => {
    // .trash is a file, so nothing can go there (like a read-only volume).
    await ws.dispose();
    ws = await createTestWorkspace({ ...FILES, [TRASH_DIR]: "a file, not a folder\n" });
  });

  test("keeps the edits in their recovery copy, and the person can leave the page", async () => {
    await conflictWithEdit();
    await userEvent.keyboard("?");
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!?")]);
    // Offered only once discarding them has failed.
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(false);
    await manager.reload();
    expect(manager.getSnapshot().note).toMatch(/^Your edits couldn't be moved to the Trash, so they are still here: /);
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);

    expect(await manager.closeKeepingCopy()).toBe(true);
    expect(manager.session).toBeNull();
    expect(manager.getSnapshot()).toMatchObject({ path: null, blocked: false, note: null, canCloseKeepingCopy: false });
    expect(await ws.recoveries()).toEqual([expect.objectContaining({ path: "Native.md", text: edited("!?") })]);
    // Off the page: another page opens, and window close and Quit go ahead.
    expect(await manager.open("Other.md")).toBe(true);
    expect(await manager.flushAll()).toBe(true);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!?")]);
    expect(await ws.read("Native.md")).toBe("Changed in another app.\n");
    expect(await ws.tree()).toEqual(treeWith(TRASH_DIR));
  });

  test("is refused while the copy doesn't hold the latest edits", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    await manager.reload();
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);

    // The next two copy writes fail: the copy on disk misses the "?". (Each
    // edit goes into another block: clicks at one spot within 500 ms would
    // count as a double or triple click.)
    const withQuestion = edited("!").replace("Last paragraph.", "Last paragraph.?");
    ws.failRecoveryWrites(2);
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("?");
    await expect.poll(() => manager.getSnapshot().canCloseKeepingCopy).toBe(false);
    expect(await manager.closeKeepingCopy()).toBe(false);
    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be kept as a recovery copy, so they are still here: No space left on device",
    );
    expect(manager.session!.isDirty).toBe(true);
    expect(editorRoot().textContent).toContain("Last paragraph.?");
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);

    // Once a copy write works again, so does closing.
    await clickEnd(block("p", "A quote line"));
    await userEvent.keyboard("x");
    await expect.poll(() => manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    expect(await manager.closeKeepingCopy()).toBe(true);
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([withQuestion.replace("A quote line", "A quote linex")]);
    expect(await ws.tree()).toEqual(treeWith(TRASH_DIR));
  });

  test("does nothing before discarding the edits has failed", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(false);

    expect(await manager.closeKeepingCopy()).toBe(false);
    expect(manager.getSnapshot()).toMatchObject({ path: "Native.md", note: null });
    expect(manager.session!.isDirty).toBe(true);
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
  });

  test("an image still being added goes into the copy first", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.length)).toBe(1);
    await manager.reload();
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    ws.delayUploads(500);
    await pasteImageAtEnd(block("p", "Last paragraph"), "photo.png");

    expect(await manager.closeKeepingCopy()).toBe(true);
    const [copy] = await ws.recoveries();
    expect(copy.text).toContain("](./Native/_assets/photo.png)");
    expect(copy.text).toContain("and `code`.!");
    expect(await ws.tree()).toEqual(treeWith(TRASH_DIR, "Native/_assets/photo.png"));
  });

  test("discarding first brings the copy up to date, so it holds the latest edits when .trash/ fails", async () => {
    await conflictWithEdit();
    await expect.poll(() => ws.recoveries().then((r) => r.map((c) => c.text))).toEqual([edited("!")]);
    // Every copy write of the "!" has landed (the edit's and the conflict's).
    await sleep(300);
    const copyWrites = () => ws.calls.filter((c) => c.cmd === "write_recovery").length;
    const before = copyWrites();
    // The copy's next write fails: the copy on disk misses the "?".
    ws.failRecoveryWrites(1);
    await clickEnd(block("p", "Last paragraph"));
    await userEvent.keyboard("?");
    await expect.poll(copyWrites).toBe(before + 1);
    await manager.reload();

    const withQuestion = edited("!").replace("Last paragraph.", "Last paragraph.?");
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([withQuestion]);
    expect(manager.getSnapshot().note).toMatch(/^Your edits couldn't be moved to the Trash, so they are still here: /);
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
  });
});

// FORMAT "Version": the pages of a workspace with a newer format open
// read-only (the app sets this when it opens the workspace).
describe("a read-only page", () => {
  test("is never editable, and neither typing, Keep mine, Try again nor closing writes anything", async () => {
    manager.setReadOnly(true);
    expect(await manager.open("Native.md")).toBe(true);
    expect(manager.session?.status.state).toBe("clean");
    expect(manager.getSnapshot().readOnly).toBe(true);
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");

    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await sleep(700);
    expect(editorRoot().textContent).not.toContain("code.!");
    // Keep mine writes without looking for edits first.
    await manager.keepMine();
    await manager.retry();
    expect(await manager.flushAll()).toBe(true);
    expect(await manager.open("Other.md")).toBe(true);

    expect(ws.calls.filter((c) => c.cmd !== "read_page")).toEqual([]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(await ws.tree()).toEqual(treeWith());
  });

  test("applies to pages opened after it is set; the open page stays as it was opened", async () => {
    await openPage("Native.md");
    manager.setReadOnly(true);
    // The open page still takes an edit, shows as editable and saves it.
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.getSnapshot().status?.state).toBe("dirty");
    expect(manager.getSnapshot().readOnly).toBe(false);
    expect(await manager.open("Other.md")).toBe(true);
    expect(await ws.read("Native.md")).toBe(edited("!"));

    expect(manager.getSnapshot().readOnly).toBe(true);
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");
    manager.setReadOnly(false);
    expect(await manager.open("Native.md")).toBe(true);
    expect(manager.getSnapshot().readOnly).toBe(false);
    expect(editorRoot().getAttribute("contenteditable")).toBe("true");
  });
});

// The version file can't be read for a while (an iCloud Drive file not
// downloaded while offline, say; no permission stands in for that here):
// its version may be newer, so Rust writes nothing until it can be read.
describe("a save while the version file can't be read", () => {
  test("fails like any write and is tried again, and goes through once the file can be read", async () => {
    useTimings({ retryMs: 100 });
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.9"}\n');
    await openPage("Native.md");
    await ws.setMode(".notebook-app/format.json", 0o000);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");

    await expect.poll(() => manager.getSnapshot().status?.state).toBe("error");
    expect(manager.getSnapshot().status?.message).toMatch(
      /^The notebook's version file \.notebook-app\/format\.json can't be read \(.+\), so nothing in the notebook is changed for now\.$/,
    );
    await expect.poll(() => ws.writes().length).toBeGreaterThan(2);
    expect(await ws.read("Native.md")).toBe(nativeMd);

    await ws.setMode(".notebook-app/format.json", 0o644);
    await expect.poll(() => manager.getSnapshot().status?.state).toBe("saved");
    expect(await ws.read("Native.md")).toBe(edited("!"));
  });
});

// Another device marks the workspace with a newer format while a page is
// open here, so Rust refuses the page's next write (FORMAT "Version").
describe("a save refused because the workspace now has a newer format", () => {
  test("stops: the page turns read-only, nothing is tried again, and the edits stay in their recovery copy", async () => {
    // A failed write would be tried again every 100 ms here.
    useTimings({ retryMs: 100 });
    await openPage("Native.md");
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");

    await expect.poll(() => manager.getSnapshot().status?.state).toBe("refused");
    expect(manager.getSnapshot().status).toEqual({
      state: "refused",
      format: "0.10",
      message: "Another device marked this notebook with a newer format (0.10), so this page can't be saved here.",
    });
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");
    expect(editorRoot().textContent).toContain("code.!");
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);
    await expect.poll(async () => (await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
    expect(manager.getSnapshot().recoveryCopyFailed).toBe(false);

    await sleep(500);
    // Neither opening another page nor saving everything writes it.
    expect(await manager.open("Other.md")).toBe(false);
    expect(await manager.flushAll()).toBe(false);
    expect(ws.writes()).toHaveLength(1);

    // Closed keeping the edits: the copy stays, and the page is as it was.
    expect(await manager.closeKeepingCopy()).toBe(true);
    expect(manager.getSnapshot().path).toBeNull();
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(ws.writes()).toHaveLength(1);
  });

  test("when no recovery copy can be saved either, closing keeping it is still offered, refused until the copy can be saved", async () => {
    useTimings({ retryMs: 100 });
    await openPage("Native.md");
    await ws.writeOutside(".notebook-app/format.json", '{"format": "0.10"}\n');
    ws.failRecoveryWrites(1000);
    await clickEnd(block("p", "Plain paragraph"));
    await userEvent.keyboard("!");
    await expect.poll(() => manager.getSnapshot().status?.state).toBe("refused");
    // The copy was tried (on the edit, and again when the save was refused).
    await expect.poll(() => ws.calls.filter((c) => c.cmd === "write_recovery").length).toBeGreaterThanOrEqual(1);
    // The page's only way off stays offered; the banner says the copy failed.
    await expect.poll(() => manager.getSnapshot().recoveryCopyFailed).toBe(true);
    expect(manager.getSnapshot().canCloseKeepingCopy).toBe(true);

    expect(await manager.closeKeepingCopy()).toBe(false);
    expect(manager.getSnapshot().note).toBe(
      "Your edits couldn't be kept as a recovery copy, so they are still here: No space left on device",
    );
    expect(manager.getSnapshot().path).toBe("Native.md");
    expect(editorRoot().getAttribute("contenteditable")).toBe("false");
    expect(editorRoot().textContent).toContain("code.!");
    await sleep(300);
    expect(ws.writes()).toHaveLength(1);

    // Once the copy can be saved, closing keeps the edits there.
    ws.failRecoveryWrites(0);
    expect(await manager.closeKeepingCopy()).toBe(true);
    expect(manager.getSnapshot().path).toBeNull();
    expect((await ws.recoveries()).map((c) => c.text)).toEqual([edited("!")]);
    expect(await ws.read("Native.md")).toBe(nativeMd);
    expect(ws.writes()).toHaveLength(1);
  });
});

describe("a hold that came to nothing", () => {
  const [FIRST, SECOND] = Object.keys(FILES).filter((path) => path.endsWith(".md"));

  test("the page closed during it opens again", async () => {
    expect(await manager.open(FIRST)).toBe(true);
    const release = manager.hold();
    expect(await manager.closeCurrent()).toBe(true);
    release();
    expect(await manager.reopenHeld()).toBe(true);
    expect(manager.getSnapshot().path).toBe(FIRST);
  });

  test("a page asked for during it comes before that", async () => {
    expect(await manager.open(FIRST)).toBe(true);
    const release = manager.hold();
    expect(await manager.closeCurrent()).toBe(true);
    expect(await manager.open(SECOND)).toBe(false);
    release();
    expect(await manager.reopenHeld()).toBe(true);
    expect(manager.getSnapshot().path).toBe(SECOND);
  });

  test("a page opened since stays", async () => {
    expect(await manager.open(FIRST)).toBe(true);
    const release = manager.hold();
    expect(await manager.closeCurrent()).toBe(true);
    release();
    expect(await manager.open(SECOND)).toBe(true);
    expect(await manager.reopenHeld()).toBe(false);
    expect(manager.getSnapshot().path).toBe(SECOND);
  });

  test("twice in a row: the second has nothing to open", async () => {
    expect(await manager.open(FIRST)).toBe(true);
    const release = manager.hold();
    expect(await manager.closeCurrent()).toBe(true);
    release();
    expect(await manager.reopenHeld()).toBe(true);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await manager.reopenHeld()).toBe(false);
    expect(manager.getSnapshot().path).toBeNull();
  });
});
