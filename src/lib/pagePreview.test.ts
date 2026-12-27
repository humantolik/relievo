import { describe, expect, test } from "vitest";
import { workOf } from "../test/work";
import { indexOfPaths } from "./linkResolver";
import { beginning, firstLine, fitted, firstLines, pageCover, pageIcon, pagePreview } from "./pagePreview";

describe("firstLine: the page's first line, with its syntax taken off", () => {
  test.each([
    ["a paragraph's first line", "Hello world\nsecond line\n", "Hello world"],
    ["no final newline", "Only line", "Only line"],
    ["after blank lines", "\n\n  \nHello\n", "Hello"],
    ["after frontmatter", "---\ntitle: x\nicon: 🚀\n---\n\nBody\n", "Body"],
    ["frontmatter and nothing else", "---\ntitle: x\n---\n", ""],
    ["an empty page", "", ""],
    ["CRLF", "One\r\nTwo\r\n", "One"],
    ["Ukrainian", "Привіт, **світе**\n", "Привіт, світе"],
    ["a heading", "# The title\n\nBody\n", "The title"],
    ["a setext heading", "The title\n===\n\nBody\n", "The title"],
    ["after a divider", "***\n\nAfter\n", "After"],
    ["a list item", "- item\n- other\n", "item"],
    ["an ordered item", "1. one\n2. two\n", "one"],
    ["a done task", "- [x] done it\n", "done it"],
    ["an open task", "- [ ] to do\n", "to do"],
    ["an in-progress task", "- [/] doing\n", "doing"],
    ["a cancelled task", "- [-] dropped\n", "dropped"],
    ["a quote", "> quoted\n> more\n", "quoted"],
    ["a table's first row", "| a | b |\n| - | - |\n| c | d |\n", "a b"],
    ["a wikilink by its alias", "See [[Brief|the brief]] now\n", "See the brief now"],
    ["a wikilink by its target", "See [[Brief]] now\n", "See Brief now"],
    ["a wikilink to a heading", "See [[Plan#Goals]]\n", "See Plan > Goals"],
    ["a wikilink in a table holds its alias", "| [[Brief\\|hi]] |\n| - |\n", "hi"],
    ["an embed is skipped", "![[photo.png|300]] after\n", "after"],
    ["a line of embeds only is skipped", "![[photo.png]]\n\nNext\n", "Next"],
    ["an image is skipped", "![alt](x.png) text\n", "text"],
    ["a line of images only is skipped", "![alt](x.png)\n\nNext\n", "Next"],
    ["a link by its text", "A [link](x.md \"title\") here\n", "A link here"],
    ["a reference link by its text", "A [link][a] here\n\n[a]: x.md\n", "A link here"],
    ["a definition isn't a line", "[a]: x.md\n\nBody\n", "Body"],
    ["a callout marker with a title", "> [!note] The title\n> Body\n", "The title"],
    ["a folding, colored callout", "> [!card|blue]+ Main focus\n> Body\n", "Main focus"],
    ["a callout without a title", "> [!block|amber]\n> Body\n", "Body"],
    ["a callout without a title, its body apart", "> [!note]\n>\n> Body\n", "Body"],
    ["nested callouts", "> [!columns]\n> > [!col]\n> > Inside\n", "Inside"],
    ["a marker outside a quote stays", "[!note] text\n", "[!note] text"],
    ["an escaped marker stays", "> \\[!note] text\n", "[!note] text"],
    ["an inline comment", "Before %%hidden%% after\n", "Before after"],
    ["a comment at the start", "%%hidden%% shown\n", "shown"],
    ["a comment that is the whole line", "%%hidden%%\n\nNext\n", "Next"],
    ["a comment over several lines", "%%\nhidden\n\nstill\n%%\nShown\n", "Shown"],
    ["a comment around formatting", "%%a *b* c%% shown\n", "shown"],
    ["bold, italic, strikethrough", "**a** *b* _c_ ~~d~~\n", "a b c d"],
    ["a highlight", "A ==marked== word\n", "A marked word"],
    ["a highlight around a wikilink", "==[[Brief]]== x\n", "Brief x"],
    ["code keeps what looks like syntax", "Use `[[x]]` and `%%` and `%%`\n", "Use [[x]] and %% and %%"],
    ["an escape stays what it says", "\\[\\[x]] \\*y\\*\n", "[[x]] *y*"],
    ["a character reference", "Fish &amp; chips\n", "Fish & chips"],
    ["inline HTML is left out, its text stays", '<mark class="blue">text</mark>\n', "text"],
    ["a spacer line is skipped", "<br />\n\nNext\n", "Next"],
    ["an HTML block is skipped", "<div>x</div>\n\nNext\n", "Next"],
    ["a code block is skipped", "```js title=\"x\"\ncode\n```\n\nNext\n", "Next"],
    ["an indented code block is skipped", "    code\n\nNext\n", "Next"],
    ["a math block is skipped", "$$\nx\n$$\n\nNext\n", "Next"],
    ["inline math stays", "So $x$ here\n", "So $x$ here"],
    ["an inline footnote", "Text^[a note] more\n", "Text more"],
    ["a footnote call", "Text[^1] more\n\n[^1]: The note\n", "Text more"],
    ["a footnote definition isn't a line", "[^1]: The note\n\nBody\n", "Body"],
    ["a block id", "The text ^abc-1\n", "The text"],
    ["a line that is only a block id", "^abc-1\n\nNext\n", "Next"],
    ["a tag stays", "#tag text\n", "#tag text"],
    ["a bare URL stays", "See https://x.y/z now\n", "See https://x.y/z now"],
    ["an autolink", "<https://x.y/z>\n", "https://x.y/z"],
    ["a hard break ends the line", "One\\\nTwo\n", "One"],
    ["spaces between lines of syntax are collapsed", "*a*   **b**\n", "a b"],
    ["nothing but syntax: empty", "![[a.png]]\n\n%%x%%\n\n***\n", ""],
  ])("%s", (_, text, expected) => {
    expect(firstLine(text)).toBe(expected);
  });

  test("a very long line is cut", () => {
    const line = firstLine(`${"я".repeat(1000)}\n`);
    expect(line).toBe("я".repeat(200));
  });
});

describe("pageIcon: frontmatter icon:", () => {
  const index = indexOfPaths(["Projects/Page.md", "Projects/Page/_assets/i.png", "Projects/my icon.png", "root.svg", "Notes.md"]);
  const icon = (value: string) => pageIcon(`---\nicon: ${value}\n---\nBody\n`, "Projects/Page.md", index);

  test.each([
    ["an emoji", "🚀"],
    ["a flag, one as displayed", "🇺🇦"],
    ["three emoji", "🚀🚀🚀"],
    ["an emoji with a skin tone", "👍🏽"],
    ["a joined emoji", "👩‍💻"],
    ["a keycap", "1️⃣"],
  ])("%s is the icon", (_, value) => {
    expect(icon(`"${value}"`)).toEqual({ kind: "emoji", text: value });
  });

  test("a path, relative to the page that holds it, with real spaces", () => {
    expect(icon('"Page/_assets/i.png"')).toEqual({ kind: "image", path: "Projects/Page/_assets/i.png" });
    expect(icon('"my icon.png"')).toEqual({ kind: "image", path: "Projects/my icon.png" });
    expect(icon('"../root.svg"')).toEqual({ kind: "image", path: "root.svg" });
  });

  test("Obsidian's wikilink form", () => {
    expect(icon('"[[Page/_assets/i.png]]"')).toEqual({ kind: "image", path: "Projects/Page/_assets/i.png" });
    expect(icon('"[[root.svg]]"')).toEqual({ kind: "image", path: "root.svg" });
  });

  test.each([
    ["four emoji", "🚀🚀🚀🚀"],
    ["plain text", "rocket"],
    ["a digit", "1"],
    ["text with an emoji", "a🚀"],
    ["a missing file", "missing.png"],
    ["a page", "../Notes.md"],
    ["a website: nothing is fetched for a card", "https://example.com/i.png"],
    ["a path out of the workspace", "../../out.png"],
    ["an empty value", ""],
  ])("%s: no icon", (_, value) => {
    expect(icon(`"${value}"`)).toBeNull();
  });

  test("no icon, unreadable or non-text values: no icon", () => {
    expect(pageIcon("Body\n", "Projects/Page.md", index)).toBeNull();
    expect(pageIcon("---\ntitle: x\n---\n", "Projects/Page.md", index)).toBeNull();
    expect(pageIcon("---\nicon: [\n---\n", "Projects/Page.md", index)).toBeNull();
    expect(pageIcon("---\nicon:\n  - 🚀\n---\n", "Projects/Page.md", index)).toBeNull();
  });
});

describe("firstLines: what a card shows of a page", () => {
  test.each([
    ["three lines, as they come, headings among them", "# Heading\n\nOne\ntwo\n\nThree\n", ["Heading", "One", "two"]],
    ["fewer, when there are fewer", "Only\n", ["Only"]],
    ["none on an empty page", "---\ntitle: x\n---\n", []],
    ["a list's items stand in one line", "- a\n- b\n\n3. c\n\nText\n", ["a · b · c", "Text"]],
    ["a table is what its columns are called", "| a | b |\n| - | - |\n| c | d |\n\nText\n", ["a · b", "Text"]],
    ["a task has its box", "- [x] done\n- [ ] open\n- [/] half\n", ["✓ done", "○ open", "○ half"]],
    ["a list whose items have more lines", "- one\n  two\n\n  three\n", ["one", "two", "three"]],
    ["nested items", "- a\n  - b\n    1. c\n", ["a · b · c"]],
    ["an item that is only a picture gives nothing to the next line", "- ![](x.png)\n\nAfter\n", ["After"]],
    ["what isn't text is skipped", "![](a.png)\n\n```\ncode\n```\n\n%%no%%\n\nYes\n", ["Yes"]],
  ])("%s", (_, text, lines) => {
    expect(firstLines(text)).toEqual(lines);
  });

  test("the card's own name isn't said again under it", () => {
    expect(firstLines("# Brief\n\nText\n\nBrief\n", "brief")).toEqual(["Text", "Brief"]);
    expect(firstLines("# Briefs\n", "Brief")).toEqual(["Briefs"]);
    expect(firstLines("# Brief\n", "Brief")).toEqual([]);
  });

  test("the beginning of a long one is words whole, with a sign that there is more", () => {
    const [long, next] = firstLines(`${"🥑слово ".repeat(40)}\n\nNext\n`);
    expect(beginning(long!, 70)).toMatch(/^(🥑слово )+🥑слово…$/u);
    expect(Array.from(beginning(long!, 70)).length).toBeLessThanOrEqual(70);
    expect([next, beginning("Seventy or less", 70)]).toEqual(["Next", "Seventy or less"]);
    expect(beginning("Господар — Маркіян, печуть удвох", 21)).toBe("Господар — Маркіян…");
    expect(beginning("Не вживати ніде. Зовсім", 18)).toBe("Не вживати ніде…");
    expect(beginning("Донаудампфшиффартсгезелльшафт", 10)).toBe("Донаудамп…");
  });

  test("a card's rows are filled, and none is over", () => {
    expect(fitted(["a", "b", "c", "d"], 10, 3)).toEqual(["a", "b", "c"]);
    expect(fitted(["one two three four", "b", "c"], 10, 3)).toEqual(["one two three four", "b"]);
    expect(fitted(["a", "one two three four five six seven"], 10, 3)).toEqual(["a", "one two three four…"]);
    expect(fitted([], 10, 3)).toEqual([]);
  });

  test("of a long page only its start is read, and more of it when that has no text", () => {
    /** The quickest of a few, so that a busy machine doesn't count. */
    const quickest = (run: () => void) =>
      Math.min(...Array.from({ length: 7 }, () => {
        const from = performance.now();
        run();
        return performance.now() - from;
      }));
    const long = "> a line in a quote with [[a link]]\n".repeat(10_000);
    // (About ten times quicker; the search's first line reads 64 KB.)
    expect(quickest(() => firstLines(long))).toBeLessThan(quickest(() => firstLine(long)) / 3);
    expect(firstLines(`${"![](a.png)\n\n".repeat(600)}Two\n`)).toEqual(["Two"]);
    // A link's address may stand anywhere after it.
    expect(firstLines(`A [link][a] here\n\n${"x\n\n".repeat(3000)}[a]: x.md\n`)[0]).toBe("A link here");
  });

  test("the first of them is the search's first line, but for its mark", () => {
    for (const text of ["# T\n", "- [x] a\n", "> [!card|blue]+ Main\n> Body\n", "1. one\n", "%%a%% b\n"]) {
      expect(firstLines(text)[0]!.replace(/^(•|✓|○|\d+\.) /, "")).toBe(firstLine(text));
    }
  });
});

describe("pageCover", () => {
  const index = indexOfPaths(["A.md", "Area/B.md", "Area/B/_assets/c d.jpg", "top.png", "Doc.pdf"]);
  const page = (yaml: string) => `---\n${yaml}\n---\nText.\n`;
  test.each([
    ["a plain path from the page", "Area/B.md", 'cover: "B/_assets/c d.jpg"', { kind: "image", path: "Area/B/_assets/c d.jpg", y: 50 }],
    ["Obsidian's form", "A.md", 'cover: "[[c d.jpg]]"', { kind: "image", path: "Area/B/_assets/c d.jpg", y: 50 }],
    ["a picture from the web", "A.md", "cover: https://b.example/x.jpg", { kind: "web", url: "https://b.example/x.jpg", y: 50 }],
    ["where `cover-y` says", "A.md", 'cover: top.png\ncover-y: "62"', { kind: "image", path: "top.png", y: 62 }],
    ["with a sign too", "A.md", "cover: top.png\ncover-y: 12.5 %", { kind: "image", path: "top.png", y: 12.5 }],
    ["never past an edge", "A.md", "cover: top.png\ncover-y: 250", { kind: "image", path: "top.png", y: 100 }],
    ["nor before one", "A.md", "cover: top.png\ncover-y: -3", { kind: "image", path: "top.png", y: 0 }],
    ["the middle, when that is no number", "A.md", "cover: top.png\ncover-y: low", { kind: "image", path: "top.png", y: 50 }],
    ["none that isn't there", "A.md", "cover: nowhere.png", null],
    ["none that is no picture", "A.md", "cover: Doc.pdf", null],
    ["none of a list", "A.md", "cover: [top.png]", null],
    ["none of a script's address", "A.md", 'cover: "javascript:alert(1)"', null],
    ["none without the key", "A.md", "icon: 🥑", null],
  ])("%s", (_, path, yaml, cover) => {
    expect(pageCover(page(yaml), path, index)).toEqual(cover);
  });
});

test("pagePreview: the icon and the first lines", () => {
  const index = indexOfPaths(["A.md"]);
  expect(pagePreview('---\nicon: "🚀"\n---\n[[Brief|Hi]] there\n', "A.md", index)).toEqual({
    icon: { kind: "emoji", text: "🚀" },
    lines: ["Hi there"],
  });
  expect(pagePreview("", "A.md", index)).toEqual({ icon: null, lines: [] });
});

// Review of 2026-12-22: a card read the whole page it points to, in the window,
// for one line. Work is counted, not timed.
describe("a big page", () => {
  const big = (lines: number) => `# [The *plan*][plan] and [[Notes|notes]]\n\n${"word word word\n".repeat(lines)}\n[plan]: ./Plan.md\n`;

  test("its first line costs the same however long it is, a definition at its end counted in", () => {
    const [once, four] = [20_000, 80_000].map((lines) => workOf(() => expect(firstLine(big(lines))).toBe("The plan and notes")).elements);
    expect(four / once).toBeLessThan(1.5);
  });

  test("one whose first text comes far down still shows it", () => {
    expect(firstLine(`\`\`\`\n${"code\n".repeat(30_000)}\`\`\`\n\nThe text.\n`)).toBe("The text.");
  });
});
