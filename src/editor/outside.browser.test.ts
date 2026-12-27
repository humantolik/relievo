// What another program writes into the open page, in the real editor on real files:
// shown when nothing is unsaved, with the caret and the scroll where they were, and
// never taken in while something is. In the whole app: src/ui/outside.browser.test.tsx.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

// (Written as another program writes: `*` bullets, a line of two spaces' width.)
const PAGE = "---\nstatus: draft\n---\n# Brief\n\nCouples who plan a wedding.\n\nThe budget.\n\n* [ ] call Owen\n* [ ] send photos\n\nLast line.\n";
const OUTSIDE = "before it was changed outside";
const SAVED = { timeout: 5000 };

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Brief.md": PAGE, "Other.md": "Other.\n" });
  container = document.createElement("div");
  container.style.cssText = "width: 800px; height: 300px; overflow-y: auto";
  document.body.appendChild(container);
  // (Saves come when a test asks for them, or long after the last key.)
  manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 400 });
  manager.attach(container);
  await manager.open("Brief.md");
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = () => container.querySelector(".ProseMirror") as HTMLElement;
const status = () => manager.getSnapshot().status;
const line = (text: string) => Array.from(page().querySelectorAll<HTMLElement>("p")).find((el) => el.textContent?.includes(text))!;
/** The words before and after the caret, by the browser's own selection. */
function caret(): string {
  const { focusNode, focusOffset } = document.getSelection()!;
  const text = focusNode?.textContent ?? "";
  return `${text.slice(0, focusOffset)}|${text.slice(focusOffset)}`;
}
/** Puts the caret after `before` in its line. */
async function caretAfter(before: string) {
  const el = line(before);
  await userEvent.click(el);
  const node = Array.from(el.childNodes).find((n) => n.textContent?.includes(before))!;
  document.getSelection()!.collapse(node, node.textContent!.indexOf(before) + before.length);
  await sleep(50);
}
async function type(text: string, keys: string) {
  await caretAfter(text);
  await userEvent.keyboard(keys);
}
const written = (from: string, to: string, text = PAGE) => text.replace(from, to);
/** Another program writes the page, and the window hears of it. */
async function outside(text: string) {
  await ws.writeOutside("Brief.md", text);
  await manager.lookOutside();
}

describe("a page with nothing unsaved", () => {
  test("shows what was written, says so, writes nothing, and keeps what it held", async () => {
    await outside(written("The budget.", "The budget is 120.\n\nPaid in June."));
    expect(page().textContent).toContain("The budget is 120.");
    expect(page().textContent).toContain("Paid in June.");
    expect(status()).toEqual({ state: "clean", outside: true });
    expect(await ws.versions("Brief.md")).toEqual([{ why: OUTSIDE, text: PAGE }]);
    await sleep(600);
    expect(ws.writes()).toEqual([]);
    // Left and opened again: still nothing to write.
    await manager.open("Other.md");
    expect(ws.writes()).toEqual([]);
  });

  test("an edit after that changes only its own line of the other program's file", async () => {
    const theirs = written("The budget.", "The budget is __120__.\n\n+ one\n+ two");
    await outside(theirs);
    await type("Couples who plan", "ned");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(written("Couples who plan", "Couples who planned", theirs));
    // What the other program had written is kept before the person's words are in.
    expect((await ws.versions("Brief.md")).map((v) => v.text)).toEqual([PAGE, theirs]);
  });

  test("going back by hand to what the page held before is saved, not taken for nothing to save", async () => {
    await outside(written("The budget.", "The budget"));
    await type("The budget", ".");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(PAGE);
  });

  test("its properties are the file's", async () => {
    await outside(written("status: draft", "status: done"));
    expect(manager.getSnapshot().frontmatter).toContain("status: done");
    await type("Last line", "s");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(written("status: draft", "status: done", written("Last line", "Last lines")));
  });

  test("the caret stays with its words: other lines changed, its own line did, it moved down", async () => {
    await caretAfter("Couples who plan");
    await outside(written("The budget.", "The budget is 120."));
    expect(caret()).toBe("Couples who plan| a wedding.");
    await outside(written("Couples who plan a wedding.", "First.\n\nCouples who plan a wedding in Rome."));
    expect(caret()).toBe("Couples who plan| a wedding in Rome.");
    await userEvent.keyboard("ned");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toContain("Couples who planned a wedding in Rome.");
  });

  test("a space just typed at a line's end is still there for the next word", async () => {
    await type("The budget.", " Ten ");
    await expect.poll(() => status()?.state, SAVED).toBe("saved");
    const saved = await ws.read("Brief.md");
    await outside(written("Last line.", "The end.", saved));
    await userEvent.keyboard("more");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toContain("The budget. Ten more\n");
  });

  test("the lines in view stay where they are when something is written above them", async () => {
    const long = `${PAGE}\n${Array.from({ length: 40 }, (_, i) => `Line ${i}.`).join("\n\n")}\n`;
    await outside(long);
    const at = () => line("Line 20.").getBoundingClientRect().top;
    line("Line 20.").scrollIntoView();
    const before = at();
    await outside(written("The budget.", "The budget.\n\nOne.\n\nTwo.\n\nThree.", long));
    expect(page().textContent).toContain("Three.");
    expect(Math.abs(at() - before)).toBeLessThan(2);
  });

  test("⌘Z after it takes back the person's last words, and none of the other program's", async () => {
    await type("Couples who plan", "ned");
    await expect.poll(() => status()?.state, SAVED).toBe("saved");
    const theirs = written("The budget.", "The budget is 120.", await ws.read("Brief.md"));
    await outside(theirs);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(written("The budget.", "The budget is 120."));
  });

  test("a file that is still being written is shown when that ends, and not before", async () => {
    const half = written("The budget.", "The bud");
    await ws.writeOutside("Brief.md", half);
    await ws.holdOpen("Brief.md");
    await manager.lookOutside();
    expect(page().textContent).toContain("The budget.");
    await ws.holdOpen("Brief.md", false);
    await outside(written("The budget.", "The budget is 120."));
    expect(page().textContent).toContain("The budget is 120.");
  });

  test("one deleted outside stays on the page, as it was", async () => {
    await ws.renameOutside("Brief.md", "Gone.md");
    await manager.lookOutside();
    expect(page().textContent).toContain("The budget.");
    expect(status()).toEqual({ state: "clean" });
  });

  test("its own saves are nothing new", async () => {
    await type("Last line", "s");
    await expect.poll(() => status()?.state, SAVED).toBe("saved");
    await manager.lookOutside();
    expect(status()?.outside).toBeUndefined();
    expect(status()?.state).toBe("saved");
  });

  test("where an older version was taken back, it is read again whole", async () => {
    const session = manager.session!;
    await session.takeBack(session.compareWith(written("Last line.", "Older."))!, "all");
    await outside(written("The budget.", "The budget is 120."));
    await expect.poll(() => page()?.textContent, SAVED).toContain("The budget is 120.");
    expect(manager.session).not.toBe(session);
    await expect.poll(status).toEqual({ state: "clean", outside: true });
    expect(await ws.read("Brief.md")).toBe(written("The budget.", "The budget is 120."));
  });
});

describe("a page with something unsaved stays as it is", () => {
  const theirs = written("Last line.", "Their line.");
  /** Nothing of theirs is on the page, theirs is on the disk, and the person is asked. */
  async function asked(mine: string) {
    await expect.poll(() => status()?.state, SAVED).toBe("conflict");
    expect(page().textContent).toContain(mine);
    expect(page().textContent).not.toContain("Their line.");
    expect(await ws.read("Brief.md")).toBe(theirs);
    await manager.reload();
    expect(page().textContent).toContain("Their line.");
  }

  test("typed before it was written", async () => {
    await type("The budget", " mine");
    await outside(theirs);
    await asked("The budget mine.");
  });

  test("typed while it is being asked what was written", async () => {
    await caretAfter("The budget");
    ws.delayLooks(300);
    await ws.writeOutside("Brief.md", theirs);
    await sleep(300);
    const looking = manager.lookOutside();
    await sleep(100);
    await userEvent.keyboard(" mine");
    await looking;
    await asked("The budget mine.");
  });

  test("in the middle of a word of an input method, and it is shown right after", async () => {
    await caretAfter("The budget");
    page().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await outside(theirs);
    expect(page().textContent).not.toContain("Their line.");
    page().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await expect.poll(() => page().textContent, SAVED).toContain("Their line.");
  });

  test("a change that was undone leaves nothing unsaved: then it is shown", async () => {
    await type("The budget", "x");
    await outside(theirs);
    expect(page().textContent).not.toContain("Their line.");
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => page().textContent, SAVED).toContain("Their line.");
    expect(await ws.read("Brief.md")).toBe(theirs);
  });

  test("edits of an earlier run that wait for the person", async () => {
    manager.setRecovering(["Brief.md"]);
    await outside(theirs);
    expect(page().textContent).not.toContain("Their line.");
    manager.setRecovering([]);
    await manager.lookOutside();
    expect(page().textContent).toContain("Their line.");
  });
});
