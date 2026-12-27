// Finding text on the open page (⌘F) and the place a search result is at: what
// is found in every kind of block, what is marked on the screen, where the page
// scrolls, where the caret ends up, and that none of it changes the page. Real
// Crepe, real files, real keys.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { TextSelection } from "@milkdown/kit/prose/state";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { listTree, serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const FILLER = "Просто текст.\n\n".repeat(40);
const CODE = Array.from({ length: 400 }, (_, i) => `const line${i} = ${i};`).join("\n");

const KINDS = `# Кава зранку

Перша **ка**ва, а ще [КАВА](https://example.com/kava) і
за́мок з кави.

- [ ] купити каву
- [[Рецепти/Кава|про каву]]

| напій | ціна |
| --- | --- |
| кава | 5 |
| чай | кава? |

> [!card] Картка
> кава в цитаті

\`\`\`js
const кава = 1; // кава
\`\`\`

![Чашка кави|300](./x.png)

Рядок \`кава\` з кодом.
`;

const LONG = `Початок.

${FILLER}Тут є голка.

${FILLER}\`\`\`js
${CODE}
\`\`\`

${FILLER}Друга голка.
`;

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Kinds.md": KINDS, "Long.md": LONG });
  container = document.createElement("div");
  // A scrolling pane, as .editor-pane is in the app.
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

const finder = () => manager.session!.finder;
const view = () => manager.session!.view!;
const settle = () => new Promise((r) => setTimeout(r, 80));

async function openPage(path: string, text?: string) {
  if (text !== undefined) {
    await ws.writeOutside(path, text);
    manager.setListing(await listTree());
  }
  expect(await manager.open(path)).toBe(true);
  expect(manager.session!.status.state).toBe("clean");
}

/** What is marked on the screen now, in order. */
const marked = (name: "relievo-find" | "relievo-find-current") => {
  const ranges = [...((CSS.highlights.get(name) ?? []) as Iterable<Range>)];
  return ranges.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b)).map((range) => range.toString());
};
const all = () => marked("relievo-find");
const current = () => marked("relievo-find-current");

/** Where what is found is in the pane, in pixels from its top. */
function currentTop(): number {
  const [range] = [...((CSS.highlights.get("relievo-find-current") ?? []) as Iterable<Range>)];
  return range ? range.getBoundingClientRect().top - container.getBoundingClientRect().top : NaN;
}
const inView = () => currentTop() > 0 && currentTop() < container.clientHeight;

describe("⌘F", () => {
  test("finds what is typed in every kind of block, and marks it", async () => {
    await openPage("Kinds.md");
    finder().begin();
    expect(finder().search("кава")).toEqual({ count: 9, current: 0 });
    // A heading, half in bold, a link, two cells, a callout, code twice, code in a line.
    expect(all()).toEqual(["Кава", "кава", "КАВА", "кава", "кава", "кава", "кава", "кава", "кава"]);
    expect(current()).toEqual(["Кава"]);
    expect(ws.writes()).toEqual([]);
  });

  test("a phrase through formatting and a line break", async () => {
    await openPage("Kinds.md");
    expect(finder().search("перша кава, а").count).toBe(1);
    expect(current()).toEqual(["Перша кава, а"]);
    expect(finder().search("кава і замок").count).toBe(1);
    // Not from one paragraph into another.
    expect(finder().search("зранку перша").count).toBe(0);
  });

  test("letter case, accents and the keyboard layout don't matter, as in the whole search", async () => {
    await openPage("Kinds.md");
    expect(finder().search("ЗАМОК").count).toBe(1);
    expect(current()).toEqual(["за\u0301мок"]);
    expect(finder().search("rfdf").count).toBe(9);
    // In the middle of a word too, unlike the whole search.
    expect(finder().search("аву").count).toBe(2);
    for (const nothing of ["авау", "  ", ""]) {
      expect(finder().search(nothing)).toEqual({ count: 0, current: -1 });
      expect(all()).toEqual([]);
    }
  });

  test("a wikilink by what it shows, a picture by its caption", async () => {
    await openPage("Kinds.md");
    expect(finder().search("про каву").count).toBe(1);
    expect(current()).toEqual(["про каву"]);
    expect(finder().search("Рецепти").count).toBe(0);
    expect(finder().search("чашка").count).toBe(1);
  });

  test("steps through the matches around the page's ends, each brought into view", async () => {
    await openPage("Long.md");
    expect(finder().search("голка")).toEqual({ count: 2, current: 0 });
    await expect.poll(inView).toBe(true);
    const first = container.scrollTop;
    expect(finder().step(1)).toEqual({ count: 2, current: 1 });
    await expect.poll(inView).toBe(true);
    expect(container.scrollTop).toBeGreaterThan(first + 1000);
    expect(finder().step(1)).toEqual({ count: 2, current: 0 });
    await expect.poll(inView).toBe(true);
    expect(finder().step(-1)).toEqual({ count: 2, current: 1 });
    await expect.poll(inView).toBe(true);
  });

  test("of thousands of matches all are counted, and those in view are marked, also after a scroll", async () => {
    await openPage("Letters.md", `${"о".repeat(100)}\n\n`.repeat(60));
    finder().begin();
    expect(finder().search("о")).toEqual({ count: 6000, current: 0 });
    /** The lines whose letters are all marked, and of them those in view. */
    const lines = () => Array.from(view().dom.querySelectorAll("p")).filter((p) => p.textContent);
    const visible = () => lines().filter((p) => p.getBoundingClientRect().top > container.getBoundingClientRect().top && p.getBoundingClientRect().bottom < container.getBoundingClientRect().bottom);
    const markedIn = (p: Element) => [...(CSS.highlights.get("relievo-find") as Iterable<Range>)].filter((range) => p.contains(range.startContainer)).length;
    expect(visible().length).toBeGreaterThan(5);
    const wholly = () => visible().every((p) => markedIn(p) === 100);
    expect(wholly()).toBe(true);
    expect(all().length).toBeLessThan(2500);
    container.scrollTop = 1500;
    expect(visible()).not.toContain(lines()[0]);
    expect(wholly()).toBe(false);
    await expect.poll(wholly).toBe(true);
    finder().step(-1);
    expect(finder().state.current).toBe(5999);
    await expect.poll(inView).toBe(true);
    expect(current()).toEqual(["о"]);
  });

  test("a line of a long code block that wasn't drawn yet", async () => {
    await openPage("Long.md");
    expect(finder().search("line333 ").count).toBe(1);
    await expect.poll(current).toEqual(["line333 "]);
    await expect.poll(inView).toBe(true);
    finder().step(1);
    await settle();
    await expect.poll(current).toEqual(["line333 "]);
    // The editor draws only the lines near the window: the right one is marked.
    const [range] = [...(CSS.highlights.get("relievo-find-current") as Iterable<Range>)];
    expect(range.startContainer.parentElement!.closest(".cm-line")!.textContent).toBe("const line333 = 333;");
  });

  test("starts from the caret when it is in view, else from what is", async () => {
    await openPage("Kinds.md");
    await userEvent.click(view().dom.querySelector("blockquote .callout-title")!);
    finder().begin();
    // The one in that block's text.
    expect(finder().search("кава").current).toBe(5);
    finder().clear();
    await openPage("Long.md");
    container.scrollTop = container.scrollHeight;
    await settle();
    finder().begin();
    expect(finder().search("голка").current).toBe(1);
  });

  test("ended, the match it was at is selected and the page has the keyboard", async () => {
    await openPage("Kinds.md");
    finder().search("перша");
    expect(finder().end()).toBe(true);
    expect(view().hasFocus()).toBe(true);
    expect(document.getSelection()!.toString()).toBe("Перша");
    expect([all(), current()]).toEqual([[], []]);
    await userEvent.keyboard("Друга");
    await expect.poll(() => ws.read("Kinds.md")).toContain("Друга **ка**ва");
  });

  test("ended in a code block, its own editor has the keyboard", async () => {
    await openPage("Kinds.md");
    finder().search("кава = 1");
    expect(finder().end()).toBe(true);
    await userEvent.keyboard("чай = 2");
    await expect.poll(() => ws.read("Kinds.md")).toContain("const чай = 2; // кава");
  });

  test("ended with nothing found, nothing is selected", async () => {
    await openPage("Kinds.md");
    finder().search("немає");
    const before = view().state.selection.toJSON();
    expect(finder().end()).toBe(false);
    expect(view().state.selection.toJSON()).toEqual(before);
    expect(view().hasFocus()).toBe(false);
  });

  test("the page edited while it is searched: what is marked follows", async () => {
    await openPage("Kinds.md");
    const told: unknown[] = [];
    finder().onChange((state) => told.push(state));
    finder().search("зранку");
    expect(all()).toEqual(["зранку"]);
    await userEvent.click(view().dom.querySelector("h1")!);
    await userEvent.keyboard("{End} і зранку");
    await expect.poll(all).toEqual(["зранку", "зранку"]);
    expect(told.at(-1)).toEqual({ count: 2, current: 0 });
  });
});

describe("the page is typed in while it is searched", () => {
  /** The caret at the start of the page, and what is told of the matches. */
  async function typing() {
    await openPage("Kinds.md");
    const told: unknown[] = [];
    finder().search("кава");
    finder().onChange((state) => told.push(state));
    view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, 1)));
    view().focus();
    return told;
  }

  test("it is looked through again once the typing stops, not on every key", async () => {
    const told = await typing();
    await userEvent.keyboard("кава це ");
    expect(told).toEqual([]);
    await expect.poll(() => told).toEqual([{ count: 10, current: 0 }]);
    await expect.poll(all).toHaveLength(10);
    await settle();
    expect(told).toHaveLength(1);
  });

  test("⌘G right after a key goes to the next match as the page is now", async () => {
    await typing();
    await userEvent.keyboard("Моя ");
    expect(finder().step(1)).toEqual({ count: 9, current: 1 });
    expect(current()).toEqual(["кава"]);
    await userEvent.keyboard("х");
    finder().step(-1);
    expect(current()).toEqual(["Кава"]);
  });

  test("Escape right after a key selects the match as the page is now", async () => {
    await typing();
    await userEvent.keyboard("Моя ");
    expect(finder().end()).toBe(true);
    expect(document.getSelection()!.toString()).toBe("Кава");
    await new Promise((r) => setTimeout(r, 300));
    expect(all()).toEqual([]);
  });
});

/** What Rust gives of a line: the file's, without where inner links lead. */
describe("the place a search result is at", () => {
  /** The caret is right before `text`. */
  const caretBefore = (text: string) => {
    const { from, empty } = view().state.selection;
    expect(empty).toBe(true);
    const { doc } = view().state;
    expect(doc.textBetween(from, Math.min(doc.content.size, from + text.length), "\n", (leaf) => leaf.type.spec.leafText?.(leaf) ?? "")).toBe(text);
  };

  test.each([
    ["a heading", "# Кава зранку", "кава", "Кава", ["Кава"]],
    ["a paragraph with formatting", "Перша **ка**ва, а ще [КАВА](https://example.com/kava) і", "кава", "кава", ["кава", "КАВА"]],
    ["the second line of a paragraph", "за\u0301мок з кави.", "кав замок", "за\u0301мок", ["за\u0301мок", "кав"]],
    ["a list item", "- [ ] купити каву", "каву", "каву", ["каву"]],
    ["a table row, not the first with the word", "| чай | кава? |", "кава чай", "чай", ["чай", "кава"]],
    ["a callout", "> кава в цитаті", "кава", "кава", ["кава"]],
    ["code", "const кава = 1; // кава", "кава", "кава", ["кава", "кава"]],
    ["code in a line", "Рядок `кава` з кодом.", "кава", "кава", ["кава"]],
  ])("%s", async (_what, line, query, caret, marks) => {
    await openPage("Kinds.md");
    expect(finder().showPlace(line, query)).toBe(true);
    expect(current()).toEqual(marks);
    caretBefore(caret);
    expect(view().hasFocus() || view().dom.contains(document.activeElement)).toBe(true);
    await settle();
    expect(current()).toEqual(marks);
  });

  test("of lines alike the one that is the file's, and of the same ones the first", async () => {
    await openPage("Many.md", "- купити каву\n- випити каву\n- купити каву і чай\n\nкаву\n\nкаву\n");
    const at = (line: string) => {
      expect(finder().showPlace(line, "каву")).toBe(true);
      return view().state.doc.resolve(view().state.selection.from).parent.textContent;
    };
    expect(at("- випити каву")).toBe("випити каву");
    expect(at("- купити каву і чай")).toBe("купити каву і чай");
    expect(at("каву")).toBe("каву");
    const first = view().state.selection.from;
    expect(view().state.doc.textBetween(first, view().state.doc.content.size, "|")).toBe("каву|каву");
  });

  test("a line that has the words before one that is more like the file's without them", async () => {
    const line = "- [кава](https://example.com/list/of/all/drinks)";
    await openPage("Links.md", `example com list of all drinks\n\n${line}\n`);
    expect(finder().showPlace(line, "кава")).toBe(true);
    expect(current()).toEqual(["кава"]);
  });

  test("what isn't shown on the page (where a link leads): its line, without marks on words", async () => {
    await openPage("Kinds.md");
    expect(finder().showPlace("- [[Рецепти/Кава|про каву]]", "рецепти")).toBe(true);
    expect(view().state.doc.resolve(view().state.selection.from).parent.type.name).toBe("paragraph");
    expect(view().state.doc.nodeAt(view().state.selection.from)!.type.name).toBe("wikilink");
  });

  test("a line the page doesn't have (any more): false, and nothing moves", async () => {
    await openPage("Long.md");
    const before = view().state.selection.toJSON();
    expect(finder().showPlace("зовсім інше речення", "інше")).toBe(false);
    expect(container.scrollTop).toBe(0);
    expect(view().state.selection.toJSON()).toEqual(before);
    expect(current()).toEqual([]);
  });

  test("the page opens there, in view, and is saved only once it is edited", async () => {
    const before = await ws.snapshot("Long.md");
    expect(await manager.openFound("Long.md", "Друга голка.", "голка")).toBe(true);
    await expect.poll(inView).toBe(true);
    expect(current()).toEqual(["голка"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot("Long.md")).toEqual(before);
    expect(current()).toEqual([]);

    await manager.openFound("Long.md", "Друга голка.", "голка");
    await expect.poll(inView).toBe(true);
    // Nothing is selected, so a key replaces nothing; and the marks go.
    await userEvent.keyboard("гостра ");
    expect(current()).toEqual([]);
    await expect.poll(() => ws.read("Long.md")).toContain("Друга гостра голка.");
    expect(await ws.read("Long.md")).toBe(LONG.replace("Друга голка", "Друга гостра голка"));
  });

  test("a line of a long code block", async () => {
    await manager.openFound("Long.md", "const line333 = 333;", "line333");
    await expect.poll(current).toEqual(["line333"]);
    await expect.poll(inView).toBe(true);
    await userEvent.keyboard("my_");
    await expect.poll(() => ws.read("Long.md")).toContain("const my_line333 = 333;");
  });

  test("without a line the page opens at its top with the keyboard", async () => {
    await manager.openFound("Long.md", null, "голка");
    expect(view().hasFocus()).toBe(true);
    expect(container.scrollTop).toBe(0);
    expect(current()).toEqual([]);
    await userEvent.keyboard("На ");
    await expect.poll(() => ws.read("Long.md")).toMatch(/^На Початок\./);
  });

  test("a key pressed alone keeps the marks, a click takes them", async () => {
    await openPage("Kinds.md");
    finder().showPlace("- [ ] купити каву", "каву");
    await userEvent.keyboard("{Meta}");
    expect(current()).toEqual(["каву"]);
    await userEvent.click(view().dom.querySelector("h1")!);
    expect(current()).toEqual([]);
  });

  test("a page open read-only is shown there too", async () => {
    manager.setReadOnly(true);
    expect(await manager.openFound("Long.md", "Друга голка.", "голка")).toBe(true);
    await expect.poll(inView).toBe(true);
    expect(current()).toEqual(["голка"]);
    await userEvent.keyboard("x");
    expect(ws.writes()).toEqual([]);
    expect(manager.session!.isDirty).toBe(false);
  });
});

describe("in callout blocks", () => {
  const BLOCKS = `> [!card|blue]- Перша картка
> Сховане слово: кульбаба.
>
> > [!toggle]- Ще глибше
> > І тут кульбаба.

Між ними.

> [!toggle]- Друга
> - кульбаба третя

> [!card]+ Відкрита
> Нічого.
`;
  /** The titles of the blocks that are closed on screen. */
  const closed = () => Array.from(view().dom.querySelectorAll(".is-collapsed > .callout-header > .callout-title"), (el) => el.textContent!.trim());
  const shown = () => {
    const [range] = [...((CSS.highlights.get("relievo-find-current") ?? []) as Iterable<Range>)];
    return (range?.getBoundingClientRect().height ?? 0) > 0 && inView();
  };
  beforeEach(() => openPage("Blocks.md", BLOCKS));

  test("a match in a closed one opens it, and it closes again when the next match is elsewhere", async () => {
    expect(closed()).toEqual(["Перша картка", "Ще глибше", "Друга"]);
    expect(finder().search("кульбаба")).toEqual({ count: 3, current: 0 });
    expect([closed(), shown()]).toEqual([["Ще глибше", "Друга"], true]);
    finder().step(1);
    expect([closed(), shown()]).toEqual([["Друга"], true]);
    finder().step(1);
    expect([closed(), shown()]).toEqual([["Перша картка", "Ще глибше"], true]);
    finder().step(-1);
    expect([closed(), shown()]).toEqual([["Друга"], true]);
    // The one it ends in stays open, with the match selected.
    expect(finder().end()).toBe(true);
    expect(closed()).toEqual(["Друга"]);
    expect(document.getSelection()!.toString()).toBe("кульбаба");
  });

  test("nothing found in the end, all are as they were, and the page isn't written", async () => {
    const before = await ws.snapshot("Blocks.md");
    // The person opens one: it is theirs, and stays so.
    await userEvent.click(view().dom.querySelectorAll<HTMLElement>(".callout-fold")[2]!);
    expect(closed()).toEqual(["Перша картка", "Ще глибше"]);
    finder().begin();
    finder().search("кульбаба");
    finder().step(1);
    finder().search("кульбабаа");
    expect(closed()).toEqual(["Перша картка", "Ще глибше"]);
    expect(finder().end()).toBe(false);
    expect(closed()).toEqual(["Перша картка", "Ще глибше"]);
    expect(await manager.closeCurrent()).toBe(true);
    expect(ws.writes()).toEqual([]);
    expect(await ws.snapshot("Blocks.md")).toEqual(before);
  });

  test("what the file says of a block, its kind and colour, isn't text of the page", () => {
    for (const word of ["card", "blue", "toggle", "[!"]) expect(finder().search(word).count, word).toBe(0);
    expect(finder().search("картка").count).toBe(1);
  });

  test("one that begins no block is text as any other", async () => {
    await openPage("Text.md", "> [!note]x\n");
    expect(finder().search("note").count).toBe(1);
  });

  test("a search result in closed ones opens those it is in, marked and in view, and no other", async () => {
    await manager.openFound("Kinds.md", null, "");
    expect(await manager.openFound("Blocks.md", "> > І тут кульбаба.", "кульбаба")).toBe(true);
    await expect.poll(shown).toBe(true);
    expect(current()).toEqual(["кульбаба"]);
    expect(closed()).toEqual(["Друга"]);
    await userEvent.keyboard("жовта ");
    await expect.poll(() => ws.read("Blocks.md")).toBe(BLOCKS.replace("тут кульбаба", "тут жовта кульбаба"));
    expect(closed()).toEqual(["Друга"]);
  });
});

test("the pages opened last come first, each once, and follow a rename", async () => {
  await openPage("Kinds.md");
  await openPage("Long.md");
  await openPage("Kinds.md");
  expect(manager.recent).toEqual(["Kinds.md", "Long.md"]);
  await manager.back();
  expect(manager.recent).toEqual(["Long.md", "Kinds.md"]);
  await manager.renamed([{ from: "Long.md", to: "New/Longer.md" }]);
  expect(manager.recent).toEqual(["New/Longer.md", "Kinds.md"]);
  await manager.clearHistory();
  expect(manager.recent).toEqual([]);
});

test("the text of a page with edits that aren't saved is what it shows", async () => {
  manager.dispose();
  manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 60_000 });
  manager.attach(container);
  await openPage("Set.md", "---\ntags: [a]\n---\nТекст\n");
  expect(manager.unsavedPage()).toBeNull();
  await userEvent.click(view().dom.querySelector("p")!);
  await userEvent.keyboard("{End} і ще");
  expect(manager.unsavedPage()).toEqual({ path: "Set.md", text: "---\ntags: [a]\n---\nТекст і ще\n" });
  await userEvent.keyboard("!");
  expect(manager.unsavedPage()?.text).toContain("і ще!");
  await manager.flushAll();
  expect(manager.unsavedPage()).toBeNull();
});
