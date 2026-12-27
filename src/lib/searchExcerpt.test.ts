import { describe, expect, test } from "vitest";
import type { TextHit } from "./api";
import { excerpt, plainHeading } from "./searchExcerpt";

const shown = (line: string, query: string, more: Partial<TextHit> = {}) =>
  excerpt({ path: "A.md", line, ...more }, query)
    .map((part) => (part.marked ? `[${part.text}]` : part.text))
    .join("");

describe("the line a result shows", () => {
  test.each([
    ["a task", "- [ ] **Купити** каву", "кав", "Купити [кав]у"],
    ["a heading", "## План на _завтра_", "завтра", "План на [завтра]"],
    ["a callout", "> [!card|blue]+ Кава зранку", "кава", "[Кава] зранку"],
    ["a quote in a list", "  - > кава", "кава", "[кава]"],
    ["a link inside the notebook, its target left out", "see [Brief]() and ![photo|300]() here", "brief", "see [Brief] and photo here"],
    ["a link to a website", "see [the site](https://example.com/a) here", "site here", "see the [site] [here]"],
    ["only in a link's address", "- see [the site](https://example.com/a) here", "example", "see [the site](https://[example].com/a) here"],
    ["a wikilink", "про [[Рецепти/Кава|каву]] тут", "каву", "про [каву] тут"],
    ["a picture's caption", "![Чашка кави|300](https://example.com/x.png)", "кави", "Чашка [кави]"],
    ["a table's row", "| кава | [[A\\|b]] | 5 грн |", "кава", "[кава] · b · 5 грн"],
    ["escapes", "a snake\\_case \\# b", "snake case", "a [snake]_[case] # b"],
    ["code", "    let кава = [1];", "кава", "let [кава] = [1];"],
    ["html alone", "<div>кава</div>", "кава", "<div>[кава]</div>"],
    ["a cut that begins in a link", "ава](https://example.com/x) і чай", "чай", "ава і [чай]"],
    ["formatting inside the word", "**ка**ва", "кава", "[кава]"],
    ["spaces", "a   b\tкава", "кава", "a b [кава]"],
  ])("%s", (_what, line, query, expected) => {
    expect(shown(line, query)).toBe(expected);
  });

  test("a page's settings as they are written", () => {
    expect(shown("tags: [кухня, кава]", "кава", { settings: true })).toBe("tags: [кухня, [кава]]");
    expect(shown("  - кава", "кава", { settings: true })).toBe("- [кава]");
  });

  test.each([
    ["a task", "- [ ] **Купити** каву", "Купити каву"],
    ["a picture's caption", "![Чашка кави|300]() і текст", "Чашка кави і текст"],
    ["an embedded picture, by its file", "![[Чашка.png|120]]", "Чашка.png"],
    ["a picture without a caption", "![]()", "A picture without a caption"],
    ["one from the web, in a card's photo grid", "> > ![](https://example.com/one.jpg)", "A picture without a caption"],
    ["a table's first row", "| Що | Ціна |", "Що · Ціна"],
  ])("shown for what it is, without words: %s", (_what, line, expected) => {
    expect(shown(line, "")).toBe(expected);
  });

  test("a word found loosely: the one that is there is marked", () => {
    expect(shown("стара порибалка", "рибалка", { found: "порибалка" })).toBe("стара [порибалка]");
  });

  test("a phrase is marked whole", () => {
    expect(shown("дуже **добрий** ранок, ранок", '"добрий ранок"')).toBe("дуже [добрий ранок], ранок");
  });

  test("a heading as it reads", () => {
    expect(plainHeading("**Ціни** на [сайт]()")).toBe("Ціни на сайт");
    expect(plainHeading("1. Перше")).toBe("1. Перше");
  });

  test("what was found is near the start, cut between words", () => {
    const line = `${"слово ".repeat(12)}кава ${"далі ".repeat(80)}`;
    const text = shown(line, "кава");
    expect(text.startsWith("…слово слово слово слово слово слово [кава] далі")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBeLessThan(260);
    // One long word before it isn't cut in the middle.
    expect(shown(`${"x".repeat(90)}/кава`, "кава")).toBe("…[кава]");
  });

  test("a line the search had to cut says so", () => {
    expect(shown("і кава", "кава", { cutStart: true })).toBe("…і [кава]");
    expect(shown("кава і", "кава", { cutEnd: true })).toBe("[кава] і…");
  });
});
