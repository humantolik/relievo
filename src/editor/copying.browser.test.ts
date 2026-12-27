// What leaves the page with ⌘C, ⌘X and Copy as Markdown, and what comes back
// (copying.ts, plainText.ts), in the real editor.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { AllSelection, TextSelection } from "@milkdown/kit/prose/state";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { markdownBehind } from "./copying";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "" });
  container = document.createElement("div");
  container.className = "editor-host";
  container.style.width = "800px";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

const view = () => manager.session!.view!;
async function open(page: string) {
  expect(await manager.closeCurrent()).toBe(true);
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  view().focus();
}
function place(text: string, after = false) {
  let at = -1;
  view().state.doc.descendants((node, pos) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (at < 0 && index >= 0) at = pos + index + (after ? text.length : 0);
  });
  expect(at).toBeGreaterThan(0);
  return at;
}
const select = (from: number, to = from) => view().dispatch(view().state.tr.setSelection(TextSelection.create(view().state.doc, from, to)));
const selectAll = () => view().dispatch(view().state.tr.setSelection(new AllSelection(view().state.doc)));
/** ⌘C or ⌘X as the page gets it. */
function take(kind: "copy" | "cut" = "copy") {
  const clipboardData = new DataTransfer();
  view().dom.dispatchEvent(new ClipboardEvent(kind, { clipboardData, bubbles: true, cancelable: true }));
  return { text: clipboardData.getData("text/plain"), html: clipboardData.getData("text/html") };
}
async function paste(data: { text?: string; html?: string }) {
  await userEvent.keyboard("{Shift}");
  const clipboardData = new DataTransfer();
  if (data.html) clipboardData.setData("text/html", data.html);
  if (data.text) clipboardData.setData("text/plain", data.text);
  view().dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}

const WEEK = `## Понеділок

- [ ] [Планерка](../Зустрічі/2026-03-09%20Планерка.md)
- [x] [[Сирники|сирники]] для *Ніни*
- [-] кава
- [/] звіт
  - нотатки
  - ще

Сайт: <https://bluepencil.example/>, [наш](https://x.example/a?b=1) і <me@x.example>.
`;

describe("the plain text another app gets", () => {
  test.each([
    [
      "a week with tasks and links",
      WEEK,
      "Понеділок\n\n☐ Планерка\n☑ сирники для Ніни\n☒ кава\n☐ звіт\n  - нотатки\n  - ще\n\nСайт: https://bluepencil.example/, наш (https://x.example/a?b=1) і me@x.example.",
    ],
    ["lists", "- a\n- b\n  1. x\n  2. y\n\n3. three\n4. four\n", "- a\n- b\n  1. x\n  2. y\n\n3. three\n4. four"],
    ["lines of one paragraph, and of an item", "One\nTwo\\\nThree\n\n- a\n  b\n- c\n", "One\nTwo\nThree\n\n- a\n  b\n- c"],
    ["formatting", "**b** *i* `c` ~~s~~ ==h== \\* &amp; 2 * 3\n", "b i c s h * & 2 * 3"],
    ["a quote and a card, title first", "> Said.\n\n> [!card|blue]+ Title\n> Body **b**\n>\n> - [ ] t\n", "Said.\n\nTitle\nBody b\n\n☐ t"],
    ["a card without a title, and columns", "> [!block|amber]\n> Note\n\n> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n", "Note\n\nLeft\n\nRight"],
    ["a table, as a spreadsheet gives it", "| a | b |\n| - | - |\n| **1** | x<br>y |\n", "a\tb\n1\tx y"],
    ["code, as it is", "```js\nlet a = 1;\n\n  b();\n```\n", "let a = 1;\n\n  b();"],
    ["pictures: their captions", "![A bridge|300](a.png)\n\n![[b.png|300]]\n\n![](c.png)\n\nend\n", "A bridge\n\nend"],
    ["a divider, a footnote, raw HTML", "a[^1]\n\n***\n\n<!-- note -->\n\nx <b>y</b>\n\n[^1]: Foot\n", "a[1]\n\nx y\n\n[1] Foot"],
  ])("%s", async (_what, page, text) => {
    await open(page);
    selectAll();
    expect(take().text).toBe(text);
  });

  test("words out of a line are those words, without the line's dash, box or sign", async () => {
    await open(`${WEEK}\n# Heading\n`);
    select(place("для"), place("Ніни", true));
    expect(take().text).toBe("для Ніни");
    select(place("ead"), place("ead") + 3);
    expect(take().text).toBe("ead");
    // Half of one item and the next one: only the whole one has its sign.
    select(place("Ніни"), place("кава", true));
    expect(take().text).toBe("Ніни\n☒ кава");
  });

  test("one cut out of a bullet, the address in it", async () => {
    await open("- Сайт: <https://bluepencil.example/>\n");
    select(place(": "), place("https://bluepencil.example/", true));
    expect(take("cut").text).toBe(": https://bluepencil.example/");
    await expect.poll(() => manager.session!.currentMarkdown()).toBe("- Сайт\n");
  });
});

describe("the HTML", () => {
  test("has boxes and links as any page on the web, and no marker of a block", async () => {
    await open(`${WEEK}\n> [!card]+ T\n> b\n`);
    selectAll();
    const dom = document.createElement("div");
    dom.innerHTML = take().html;
    expect(Array.from(dom.querySelectorAll<HTMLInputElement>("li > input[type=checkbox]:first-child"), (box) => box.checked)).toEqual([false, true, true, false]);
    expect(dom.querySelector("a.internal-link")?.outerHTML).toContain('href="%D0%A1%D0%B8%D1%80%D0%BD%D0%B8%D0%BA%D0%B8"');
    expect(dom.textContent).not.toMatch(/\[!|\[ \]|\]\(/);
  });

  test("brings everything back in this app, to the byte", async () => {
    const page = `${WEEK}\n> [!card|blue]+ T\n> b **c**\n>\n> - [/] half\n\n![[лого.png|120]]\n\n[[A#b|c]] [see [[Page]] now](https://x.example) and [[D]](e) $x$ ^[note [[F]]]\n`;
    await open(page);
    selectAll();
    const copied = take();
    await open("x\n");
    selectAll();
    await userEvent.keyboard("{Backspace}");
    await paste(copied);
    expect(manager.session!.currentMarkdown()).toBe(page.replace("](e)", "]\\(e)"));
  });
});

describe("Copy as Markdown", () => {
  test("is the page's own text when nothing is selected, with its properties", async () => {
    await open(`---\ntags: [a]\n---\n${WEEK}`);
    expect(manager.session!.markdownToCopy()).toEqual({ text: `---\ntags: [a]\n---\n${WEEK}`, whole: true });
  });

  test("is what is selected; words out of a line are only those", async () => {
    await open(WEEK);
    select(place("для"), place("Ніни", true));
    expect(manager.session!.markdownToCopy()).toEqual({ text: "для *Ніни*", whole: false });
    select(place("Планерка"), place("кава", true));
    expect(manager.session!.markdownToCopy().text).toBe("- [ ] [Планерка](../Зустрічі/2026-03-09%20Планерка.md)\n- [x] [[Сирники|сирники]] для *Ніни*\n- [-] кава\n");
  });

  test("of lines in a card is those lines; of a card, the card", async () => {
    await open("> [!card|blue]+ T\n>\n> - a\n> - b\n\nend\n");
    select(place("a"), place("b", true));
    expect(manager.session!.markdownToCopy().text).toBe("- a\n- b\n");
    selectAll();
    expect(manager.session!.markdownToCopy().text).toContain("> [!card|blue]+");
  });
});

describe("a copy from Obsidian, whose HTML is drawn from its Markdown", () => {
  const MARKDOWN = "Див. [[Сирники|сирники]]\n\n> [!card|blue]+ T\n> b\n\n- [/] half\n- [ ] todo\n";
  const HTML = '<p dir="auto">Див. <a data-href="Сирники" href="Сирники" class="internal-link">сирники</a></p><div data-callout="card" class="callout"><div class="callout-title">T</div><div class="callout-content"><p>b</p></div></div><ul class="contains-task-list"><li data-task="/" class="task-list-item"><input type="checkbox" checked>half</li><li class="task-list-item"><input type="checkbox">todo</li></ul>';

  test("is pasted as that Markdown", async () => {
    await open("");
    await paste({ html: HTML, text: MARKDOWN });
    expect(manager.session!.currentMarkdown()).toBe(MARKDOWN);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    expect(manager.session!.currentMarkdown().trim()).toBe("");
  });

  test("into a code block it is left to the code block", async () => {
    await open("```\nlet a;\n```\n");
    await expect.poll(() => container.querySelector(".cm-content")).not.toBeNull();
    await userEvent.click(container.querySelector<HTMLElement>(".cm-content")!);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", HTML);
    clipboardData.setData("text/plain", "[[x]]");
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    let pastes = 0;
    view().dom.addEventListener("paste", () => pastes++, true);
    document.activeElement!.dispatchEvent(event);
    expect(pastes).toBe(1);
  });

  test.each([
    ["a page about Markdown, whose signs are in its words", "<p>Write [[Page]] or == x</p>", "Write [[Page]] or == x", false],
    ["a web page", "<ul><li>a</li></ul>", "a", false],
    ["a list whose HTML says as much", "<ul><li>a <b>b</b></li></ul>", "- a **b**", false],
    ["this app's own copy", '<p data-pm-slice="1 1 []">[a]</p>', "[[a]]", false],
    ["plain text alone", "", "[[a]]", false],
    ["a page whose code shows such a sign on one line", "<h1>T</h1><pre>- [ ] one</pre><p>x <a href='a'>y</a></p>", "T\n- [ ] one\nx y", false],
    ["a wikilink drawn as a link", '<a href="a">a</a>', "[[a]]", true],
  ])("not taken for one: %s", (_what, html, text, is) => {
    expect(markdownBehind(html, text)).toBe(is);
  });
});
