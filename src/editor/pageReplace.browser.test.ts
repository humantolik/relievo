// Find and replace on the open page (pageReplace.ts): what is replaced in every kind of
// block, what is left as it is, what the file says after, and that one ⌘Z takes it back.
// Real Crepe, real files.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Plan.md": "p\n" });
  container = document.createElement("div");
  container.style.cssText = "width: 900px; height: 500px; overflow-y: auto; position: relative;";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
  manager.setListing(await listTree());
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

let pages = 0;
async function open(text: string) {
  const path = `Page ${++pages}.md`;
  await ws.writeOutside(path, text);
  expect(await manager.open(path)).toBe(true);
  return path;
}
const session = () => manager.session!;
const now = () => session().currentMarkdown();
const undo = () => session().undo();
/** Replaces all of `typed`; what the file says after it, and how many were left. */
async function all(text: string, typed: string, by: string): Promise<[string, number]> {
  const path = await open(text);
  session().finder.begin();
  session().finder.search(typed, true);
  const { left } = session().replace(typed, by, true)!;
  expect(await manager.closeCurrent()).toBe(true);
  return [await ws.read(path), left];
}

describe("all of them", () => {
  test.each<[string, string, string, string, string]>([
    ["in text, a heading, a list and a task", "# Кава\n\nкава і кава\n\n- кава\n- [ ] кава\n", "кава", "чай", "# Чай\n\nчай і чай\n\n- чай\n- [ ] чай\n"],
    ["in a table and a card, its title too", "| кава | 5 |\n| ---- | - |\n| кава | 6 |\n\n> [!card] Про каву\n> каву\n", "каву", "чай", "| кава | 5 |\n| ---- | - |\n| кава | 6 |\n\n> [!card] Про чай\n> чай\n"],
    ["in code, as typed to the letter", "```js\nconst Tea = tea;\n```\n\nRun `tea` now.\n", "tea", "coffee", "```js\nconst coffee = coffee;\n```\n\nRun `coffee` now.\n"],
    ["in a picture's caption, each time", "![Tea and tea](./x.png)\n", "tea", "milk", "![Milk and milk](./x.png)\n"],
    ["the formatting stays", "A **big** and *big* day, ==big==.\n", "big", "small", "A **small** and *small* day, ==small==.\n"],
    ["over an edge of formatting, it is as its beginning", "A **big** day.\n", "big day", "week", "A **week**.\n"],
    ["with nothing, they are taken out", "One, two, two.\n", ", two", "", "One.\n"],
    ["by what holds it: each once", "a a a\n", "a", "aa", "aa aa aa\n"],
    ["signs are text, not Markdown", "Price: 5\n", "5", "*5*", "Price: \\*5\\*\n"],
    ["a sign that parts a table's cells", "| a | b |\n| - | - |\n| x | y |\n", "x", "1|2", "| a    | b |\n| ---- | - |\n| 1\\|2 | y |\n"],
  ])("%s", async (_name, text, typed, by, expected) => {
    expect(await all(text, typed, by)).toEqual([expected, 0]);
  });

  test("a word keeps its capital, or all of them, when both were typed small; else it is as typed", async () => {
    expect((await all("Tea, tea, TEA.\n", "tea", "green tea"))[0]).toBe("Green tea, green tea, GREEN TEA.\n");
    expect((await all("Tea, tea, TEA.\n", "tea", "iPhone"))[0]).toBe("iPhone, iPhone, iPhone.\n");
    expect((await all("Tea, tea, TEA.\n", "Tea", "milk"))[0]).toBe("milk, milk, milk.\n");
  });

  test("only what has the very letters: the search's looser ones are other words", async () => {
    expect((await all("ґрати, грати, ГРАТИ, грáти\n", "грати", "йти"))[0]).toBe("ґрати, йти, ЙТИ, грáти\n");
    expect((await all("п’ять п'ять пять\n", "п'ять", "сім"))[0]).toBe("сім сім пять\n");
    // Nor what the other keyboard layout would have typed.
    expect((await all("кава\n", "rfdf", "x"))[0]).toBe("кава\n");
  });

  test("where a link leads is never lost: its words change, one that would go whole stays", async () => {
    expect(await all("See [the plan](./Plan.md) now.\n", "plan", "list")).toEqual(["See [the list](./Plan.md) now.\n", 0]);
    expect(await all("See [Plan](./Plan.md) now.\n", "plan", "")).toEqual(["See [Plan](./Plan.md) now.\n", 1]);
    expect(await all("See [Plan](./Plan.md) now. See it.\n", "see plan", "x")).toEqual(["See [Plan](./Plan.md) now. See it.\n", 1]);
    expect(await all("See [the plan](./Plan.md) now.\n", "see the", "a")).toEqual(["A [plan](./Plan.md) now.\n", 0]);
  });

  test("of links alike, or with the word twice, none is lost either, nor one left with a space alone", async () => {
    expect(await all("See [Plan](./Plan.md) and [Plan](./Plan.md).\n", "plan", "")).toEqual(["See [Plan](./Plan.md) and [Plan](./Plan.md).\n", 2]);
    expect(await all("A [haha](./Plan.md) b\n", "ha", "")).toEqual(["A [ha](./Plan.md) b\n", 1]);
    expect(await all("A [ha ha](./Plan.md) b\n", "ha", "")).toEqual(["A [ha](./Plan.md)  b\n", 1]);
    expect(await all("See [Plan](./Plan.md) now.\n", "plan", " ")).toEqual(["See [Plan](./Plan.md) now.\n", 1]);
  });

  test("spaces count as they were typed", async () => {
    expect(await all("a  b, a b\n", "a  b", "c")).toEqual(["c, a b\n", 0]);
    expect((await all("One.  Two. Three.\n", ".  ", ". "))[0]).toBe("One. Two. Three.\n");
  });

  test("an address written with its signs leads where it says after, too", async () => {
    expect((await all("Go <https://old.example/a> now.\n", "old", "new"))[0]).toBe("Go <https://new.example/a> now.\n");
    expect((await all("Go [https://old.example/a](https://old.example/a) now.\n", "old", "new"))[0]).toMatch(/^Go (\[https:\/\/new\.example\/a\]\(https:\/\/new\.example\/a\)|<https:\/\/new\.example\/a>|https:\/\/new\.example\/a) now\.\n$/);
    // One with words of its own keeps where it leads.
    expect((await all("Go [the old one](https://old.example/a) now.\n", "old", "new"))[0]).toBe("Go [the new one](https://old.example/a) now.\n");
  });

  test("a page's name in a wikilink stays, and so does HTML", async () => {
    expect(await all("Plan: [[Plan]] and [[Plan|the plan]].\n", "plan", "list")).toEqual(["List: [[Plan]] and [[Plan|the plan]].\n", 2]);
    expect(await all("a <b>b</b> b\n", "b", "c")).toEqual(["a <b>b</b> c\n".replace("<b>b</b>", "<b>c</b>"), 2]);
  });

  test("a bare address is its own text: it leads where it says after", async () => {
    expect(await all("Go to https://old.example/a now.\n", "old", "new")).toEqual(["Go to https://new.example/a now.\n", 0]);
  });

  test("one ⌘Z takes all of it back, to the byte", async () => {
    const text = "One tea, *tea*.\n\n- tea\n\n![Tea](./x.png)\n\n```\ntea\n```\n";
    const path = await open(text);
    session().finder.search("tea", true);
    expect(session().replace("tea", "milk", true)).toEqual({ done: 5, left: 0 });
    expect(now()).toContain("- milk");
    expect(undo()).toBe(true);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read(path)).toBe(text);
  });

  test("it is an edit: saved, with nothing else in the file changed", async () => {
    const path = await open("* a tea\n* b\n\nSome   words.\n\nTea\n===\n");
    session().finder.search("a tea", true);
    session().replace("a tea", "a cup", true);
    await expect.poll(() => ws.read(path)).toBe("* a cup\n* b\n\nSome   words.\n\nTea\n===\n");
  });

  test("on a long page, in a moment", async () => {
    const path = await open("one two one\n\n".repeat(1500));
    session().finder.search("one", true);
    const from = performance.now();
    expect(session().replace("one", "three", true)).toEqual({ done: 3000, left: 0 });
    expect(performance.now() - from).toBeLessThan(1500);
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read(path)).toBe("three two three\n\n".repeat(1500));
  });
});

describe("one by one", () => {
  test("the one it is at, and on to the next, never into what was just written", async () => {
    await open("a b a b a\n");
    const { finder } = session();
    finder.begin();
    expect(finder.search("a", true)).toEqual({ count: 3, current: 0 });
    expect(session().replace("a", "aa", false)).toEqual({ done: 1, left: 0 });
    expect(now()).toBe("aa b a b a\n");
    expect(finder.state).toEqual({ count: 4, current: 2 });
    finder.step(1);
    session().replace("a", "x", false);
    expect(now()).toBe("aa b a b x\n");
    // Around the page's end.
    expect(finder.state).toEqual({ count: 3, current: 0 });
  });

  test("one that has to stay is passed over", async () => {
    await open("[[Plan]] plan\n");
    const { finder } = session();
    finder.search("plan", true);
    expect(session().replace("plan", "list", false)).toEqual({ done: 0, left: 1 });
    expect(finder.state.current).toBe(1);
    expect(session().replace("plan", "list", false)).toEqual({ done: 1, left: 0 });
    expect(now()).toBe("[[Plan]] list\n");
  });

  test("in a caption, that one place of it", async () => {
    await open("![tea, tea, tea](./x.png)\n");
    const { finder } = session();
    finder.search("tea", true);
    finder.step(1);
    session().replace("tea", "milk", false);
    expect(now()).toBe("![tea, milk, tea](./x.png)\n");
    expect(finder.state).toEqual({ count: 2, current: 1 });
  });

  test("a page that can't be changed isn't", async () => {
    manager.setReadOnly(true);
    const path = await open("tea\n");
    session().finder.search("tea", true);
    expect(session().replace("tea", "milk", true)).toBeNull();
    expect(now()).toBe("tea\n");
    expect(await manager.closeCurrent()).toBe(true);
    expect(await ws.read(path)).toBe("tea\n");
  });
});
