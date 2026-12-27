// Earlier versions of a page (docs/history.md), in the real editor on real
// files: when one is kept, what differs from it, and taking it back. The file
// rules are in test/contract/history.json; the window in
// src/ui/versions.browser.test.tsx.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const PAGE = "# Brief\n\nCouples who plan a wedding.\n\nThe budget.\n\n- [ ] call Owen\n- [ ] send photos\n\nLast line.\n";
const FIRST = "before editing";
const LEFT = "after editing";
const OUTSIDE = "before it was changed outside";

/** A save waits for the disk, which other tests may keep busy. */
const SAVED = { timeout: 5000 };

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Brief.md": PAGE, "Other.md": "Other.\n" });
  container = document.createElement("div");
  container.style.cssText = "width: 800px; height: 500px; overflow-y: auto";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const page = () => container.querySelector(".ProseMirror") as HTMLElement;
const session = () => manager.session!;
const state = () => manager.getSnapshot().status?.state;
const versions = () => ws.versions("Brief.md");

async function open(path = "Brief.md") {
  expect(await manager.open(path)).toBe(true);
}

async function typeInto(text: string, keys: string) {
  const line = Array.from(page().querySelectorAll<HTMLElement>("p")).find((el) => el.textContent?.includes(text))!;
  const box = line.getBoundingClientRect();
  await userEvent.click(line, { position: { x: box.width - 2, y: box.height / 2 } });
  await userEvent.keyboard(keys);
}

async function typeAndSave(text: string, keys: string) {
  const saves = ws.writes().length;
  await typeInto(text, keys);
  await expect.poll(() => (ws.writes().length > saves ? state() : "")).toBe("saved");
}

describe("when a version is kept", () => {
  test("never for looking: opened, clicked in, left", async () => {
    await open();
    await userEvent.click(page().querySelector("h1")!);
    await open("Other.md");
    await open();
    expect(await ws.tree()).toEqual(["Brief.md", "Other.md"]);
    expect(ws.calls.filter((c) => c.cmd === "keep_version")).toEqual([]);
  });

  test("the page before the first edit, once, and as the person leaves it", async () => {
    await open();
    await typeAndSave("The budget.", " Ten.");
    expect(await versions()).toEqual([{ why: FIRST, text: PAGE }]);
    await typeAndSave("The budget.", " Twenty.");
    expect(await versions()).toHaveLength(1);
    await open("Other.md");
    const left = PAGE.replace("The budget.", "The budget. Ten. Twenty.");
    expect(await versions()).toEqual([{ why: FIRST, text: PAGE }, { why: LEFT, text: left }]);
    // Opened again and left as it is: nothing new.
    await open();
    await open("Other.md");
    expect(await versions()).toHaveLength(2);
    // The next sitting starts from a text that is there already.
    await open();
    await typeAndSave("Last line.", "!");
    expect(await versions()).toHaveLength(2);
  });

  test("a paragraph deleted in a second sitting minutes later is in the version before it", async () => {
    await open();
    await typeAndSave("The budget.", " Written just now.");
    await open("Other.md");
    await open();
    await userEvent.tripleClick(Array.from(page().querySelectorAll("p")).find((p) => p.textContent?.includes("just now"))!);
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).not.toContain("just now");
    await open("Other.md");
    expect((await versions()).some(({ text }) => text.includes("Written just now."))).toBe(true);
  });

  test("a page the person wrote and closed, rewritten by an agent: their text is there", async () => {
    await open();
    await typeAndSave("The budget.", " A day's work.");
    const mine = await ws.read("Brief.md");
    await open("Other.md");
    await ws.writeOutside("Brief.md", "Rewritten badly.\n");
    expect((await versions()).map(({ text }) => text)).toContain(mine);
  });

  test("an agent's change of the open page: the text from before it is kept once the page meets it, and theirs before the person's next edit", async () => {
    await open();
    const theirs = PAGE.replace("Last line.", "The agent's line.");
    await ws.writeOutside("Brief.md", theirs);
    await typeInto("The budget.", " Mine.");
    await expect.poll(state, SAVED).toBe("conflict");
    expect(await versions()).toEqual([{ why: OUTSIDE, text: PAGE }]);
    // "Use the other version".
    await manager.reload();
    expect(page().textContent).toContain("The agent's line.");
    await typeAndSave("The budget.", " Mine again.");
    expect(await versions()).toEqual([{ why: OUTSIDE, text: PAGE }, { why: FIRST, text: theirs }]);
  });

  test("Keep mine: the agent's text is an earlier version too, not only in the Trash", async () => {
    await open();
    const theirs = PAGE.replace("Last line.", "The agent's line.");
    await ws.writeOutside("Brief.md", theirs);
    await typeInto("The budget.", " Mine.");
    await expect.poll(state, SAVED).toBe("conflict");
    await manager.keepMine();
    expect(state()).toBe("saved");
    expect(await versions()).toEqual([{ why: OUTSIDE, text: PAGE }, { why: "before your version took its place", text: theirs }]);
  });

  test("a page only looked at, rewritten while another is open, and opened again", async () => {
    await open();
    await open("Other.md");
    await ws.writeOutside("Brief.md", "Rewritten badly.\n");
    await open();
    expect(page().textContent).toBe("Rewritten badly.");
    expect(await versions()).toEqual([{ why: OUTSIDE, text: PAGE }]);
  });

  test("when none can be kept, the page is saved and it is said once", async () => {
    await ws.writeOutside(".notebook-app", "a file where the folder goes\n");
    await open();
    await typeAndSave("The budget.", " Ten.");
    expect(await ws.read("Brief.md")).toContain("The budget. Ten.");
    expect(manager.getSnapshot().note).toMatch(/^Earlier versions of your pages can't be kept: .+ Pages are saved as usual\.$/);
    manager.dismissNote();
    await typeAndSave("The budget.", " Twenty.");
    await open("Other.md");
    expect(manager.getSnapshot().note).toBeNull();
  });

  test("when the first that can't be kept is the one of leaving, the next page says so", async () => {
    await open();
    await typeAndSave("The budget.", " Ten.");
    await ws.setMode(".notebook-app/history/Brief.md", 0o500);
    await open("Other.md");
    expect(manager.getSnapshot().note).toContain("Earlier versions of your pages can't be kept");
    await ws.setMode(".notebook-app/history/Brief.md", 0o700);
  });

  test("a disk that doesn't answer keeps nobody on the page", async () => {
    await open();
    await typeAndSave("The budget.", " Ten.");
    ws.delayKeeping(60_000);
    const started = performance.now();
    await open("Other.md");
    expect(performance.now() - started).toBeLessThan(4000);
    await sleep(0);
  });
});

describe("taking back", () => {
  const difference = (version: string) => session().compareWith(version)!;
  const parts = (version: string) => difference(version).rows.filter((row) => row.kind === "part");
  const text = (blocks: readonly { textContent: string }[]) => blocks.map((block) => block.textContent).join("|");

  test("one part: the paragraph is there again, nothing else changed, ⌘Z takes it out, and the page of before is a version", async () => {
    await open();
    await typeAndSave("The budget.", " Ten.");
    const paragraph = Array.from(page().querySelectorAll("p")).find((p) => p.textContent === "Couples who plan a wedding.")!;
    await userEvent.tripleClick(paragraph);
    await userEvent.keyboard("{Backspace}{Backspace}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).not.toContain("Couples");
    const before = await ws.read("Brief.md");
    const [gone, edited] = parts(PAGE);
    expect([text(gone.was), text(gone.is), text(edited.was), text(edited.is)]).toEqual(["Couples who plan a wedding.", "", "The budget.", "The budget. Ten."]);
    expect(await session().takeBack(difference(PAGE), parts(PAGE)[0])).toEqual({ notKept: null });
    const after = PAGE.replace("The budget.", "The budget. Ten.");
    expect(await ws.read("Brief.md")).toBe(after);
    expect((await versions()).at(-1)).toEqual({ why: "before an older version was taken back", text: before });
    expect(session().undo()).toBe(true);
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(before);
  });

  test("all of it: to the byte, properties and line ends too, and undone to the byte", async () => {
    // Written by another program, in a style the app doesn't write.
    const version = '---\r\nstatus: old\r\n---\r\n\r\nBrief\r\n=====\r\n\r\n* one\r\n* two\r\n\r\n10) ten';
    const rewritten = "---\nstatus: new\ntags: [a]\n---\n# Bad\n\n+ all\n+ wrong\n";
    await ws.writeOutside("Brief.md", rewritten);
    await open();
    expect(difference(version).properties).toEqual({ was: "---\r\nstatus: old\r\n---\r\n\r\n", is: "---\nstatus: new\ntags: [a]\n---\n" });
    expect(await session().takeBack(difference(version), "all")).toEqual({ notKept: null });
    expect(await ws.read("Brief.md")).toBe(version);
    expect(manager.getSnapshot().frontmatter).toBe("---\r\nstatus: old\r\n---\r\n\r\n");
    expect(difference(version)).toMatchObject({ properties: null, rows: [{ kind: "same" }] });
    page().focus();
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(rewritten);
    expect(manager.getSnapshot().frontmatter).toBe("---\nstatus: new\ntags: [a]\n---\n");
    await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(version);
    // Typed on after it, the page is saved as any page is.
    await typeAndSave("two", "!");
    expect(await ws.read("Brief.md")).toContain("two!");
  });

  test.each([
    ["bullets, line ends and links of its own", "# Brief\r\n\r\n* one [x][1]\r\n* two\r\n\r\n__Bold__ line\r\n\r\nLast.\r\n\r\n[1]: https://a.example\r\n"],
    ["cards and columns", "> [!card|blue]+ Plan\n> * one\n> * two\n\n> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n\nLast.\n"],
  ])("what is edited after it is all that is written again, and undone it is the page of before: %s", async (_what, older) => {
    await open();
    expect(await session().takeBack(difference(older), "all")).toEqual({ notKept: null });
    expect(await ws.read("Brief.md")).toBe(older);
    await typeAndSave("Last.", " More.");
    expect(await ws.read("Brief.md")).toBe(older.replace("Last.", "Last. More."));
    // The edit, then all of the version.
    session().undo();
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(older);
    session().undo();
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(PAGE);
    await typeAndSave("Last line.", " Mine.");
    expect(await ws.read("Brief.md")).toBe(PAGE.replace("Last line.", "Last line. Mine."));
  });

  test("any page from anywhere, to the byte, and undone to the byte", async () => {
    const pages = Object.entries({
      ...import.meta.glob<string>("../../fixtures/blocks/*.md", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob<string>("../../fixtures/foreign/*.md", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob<string>("../../fixtures/frontmatter/*.md", { query: "?raw", import: "default", eager: true }),
    });
    expect(pages.length).toBeGreaterThan(40);
    await open();
    const wrong: string[] = [];
    for (const [file, text] of pages) {
      await session().takeBack(difference(text), "all");
      if ((await ws.read("Brief.md")) !== text) wrong.push(`taken back: ${file}`);
      session().undo();
      await session().flush();
      if ((await ws.read("Brief.md")) !== PAGE) wrong.push(`undone: ${file}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  test("the recovery copy of an edit made after it has the version's own text too", async () => {
    await open();
    const older = "* one\n* two\n\nLast.\n";
    await session().takeBack(difference(older), "all");
    ws.failWrites(100);
    await typeInto("Last.", " More.");
    await expect.poll(async () => ws.calls.filter((c) => c.cmd === "write_recovery").at(-1)?.args.text, SAVED).toBe(older.replace("Last.", "Last. More."));
  });

  test("the properties alone, a page without any too", async () => {
    await open();
    const version = `---\nstatus: old\n---\n${PAGE.replace("Last line.", "Another.")}`;
    expect(await session().takeBack(difference(version), "properties")).toEqual({ notKept: null });
    expect(await ws.read("Brief.md")).toBe(`---\nstatus: old\n---\n${PAGE}`);
    expect(session().undo()).toBe(true);
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(PAGE);
  });

  test("the properties alone, from a version that ends right at its closing fence (an outside reviewer, 2026-12-24)", async () => {
    await ws.writeOutside("Brief.md", `---\nstatus: new\n---\n${PAGE}`);
    await open();
    expect(await session().takeBack(difference("---\nstatus: old\n---"), "properties")).toEqual({ notKept: null });
    expect(await ws.read("Brief.md")).toBe(`---\nstatus: old\n---\n${PAGE}`);
  });

  test("right after typing in the same place, ⌘Z brings back what was typed, not what was before it", async () => {
    await open();
    const line = Array.from(page().querySelectorAll<HTMLElement>("p")).find((p) => p.textContent === "The budget.")!;
    await userEvent.click(line, { position: { x: line.getBoundingClientRect().width - 2, y: 10 } });
    // Keys and taking back within the half second that makes one step of undo.
    const view = session().view!;
    await userEvent.keyboard("!");
    const typed = performance.now();
    expect(await session().takeBack(difference(PAGE), "all")).toEqual({ notKept: null });
    expect(performance.now() - typed).toBeLessThan(500);
    expect(view.state.doc.textContent).toContain("The budget.call Owen");
    expect(session().undo()).toBe(true);
    expect(view.state.doc.textContent).toContain("The budget.!call Owen");
  });

  test("typing goes on after it, and the caret stays where the person was", async () => {
    await open();
    await typeAndSave("Last line.", " Mine.");
    await session().takeBack(difference(PAGE.replace("Couples who plan", "People who plan")), parts(PAGE.replace("Couples who plan", "People who plan"))[0]);
    await userEvent.keyboard("!");
    await expect.poll(() => ws.read("Brief.md"), SAVED).toBe(PAGE.replace("Couples who plan", "People who plan").replace("Last line.", "Last line. Mine.!"));
  });

  test("not into a page that changed since it was compared, nor one with a question open", async () => {
    await open();
    const old = difference("Another text.\n");
    await typeAndSave("Last line.", " And more.");
    expect(await session().takeBack(old, "all")).toBeNull();
    expect(await ws.read("Brief.md")).toContain("And more.");
    await ws.writeOutside("Brief.md", "Theirs.\n");
    await typeInto("Last line.", " Mine.");
    await expect.poll(state, SAVED).toBe("conflict");
    expect(await session().takeBack(difference(PAGE), "all")).toBeNull();
  });
});
