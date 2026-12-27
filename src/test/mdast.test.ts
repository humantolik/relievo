// The content comparison used by the round-trip tests must ignore only
// notation, never content, as CommonMark/GFM or Obsidian read it.

import { describe, expect, test } from "vitest";
import { contentTree, obsidianTokens, sameObsidianContent } from "./mdast";

const same = (original: string, written: string) => expect(sameObsidianContent(original, written)).toBeNull();
const different = (original: string, written: string) => expect(sameObsidianContent(original, written)).not.toBeNull();

test("notation differences are equal", () => {
  same("* a\n* b\n", "- a\n- b\n");
  same("__bold__ _it_\n", "**bold** *it*\n");
  same("Title\n=====\n", "# Title\n");
  same("***\n", "---\n");
  same("[t][r]\n\n[r]: https://x.y \"T\"\n", '[t](https://x.y "T")\n');
  same("![a][r]\n\n[r]: i.png\n", "![a](i.png)\n");
  same("<br>\n", "<br />\n");
  same("a<br/>b\n", "a<br />b\n");
  same("a  \nb\n", "a\\\nb\n");
});

test("content differences are not", () => {
  different("![A photo](x.png)\n", "![1.00](x.png)\n");
  different("![a](x.png \"Title\")\n", "![a](x.png)\n");
  different('```py title="x"\nx\n```\n', "```py\nx\n```\n");
  different("[unused]: https://x.y\n\nText\n", "Text\n");
  different("* [ ] a\n", "* [x] a\n");
  different("3. a\n", "1. a\n");
  different("a\nb\n", "a b\n");
  different("| a |\n| :- |\n| b |\n", "| a |\n| - |\n| b |\n");
  different("Привіт\n", "Привит\n");
  // A table cell's `<br>` keeps its spelling (CLAUDE.md Decisions, 2026-10-25).
  different("| a<br>b |\n| - |\n", "| a<br />b |\n| - |\n");
  // A tight list made loose, in a quote or callout too, where remark itself
  // reads the first one as loose (gap 53).
  different("- a\n- b\n\n* c\n", "- a\n\n- b\n\n* c\n");
  different("> - a\n> - b\n>\n> * c\n", "> - a\n>\n> - b\n>\n> * c\n");
  different("> [!note]\n> - a\n> - b\n>\n> * c\n", "> [!note]\n> - a\n>\n> - b\n>\n> * c\n");
  same("> - a\n> - b\n>\n> * c\n", "> * a\n> * b\n>\n> - c\n");
  // Obsidian reads a callout's title line on its own: a `\` that ends it
  // shows there, spaces don't (BB-10). Anywhere else both are a line break.
  different("> [!tip] Title  \n> Body\n", "> [!tip] Title\\\n> Body\n");
  different("> [!tip] Title\\\n> Body\n", "> [!tip] Title  \n> Body\n");
  same("> [!tip] Title  \n> Body\n", "> [!tip] Title   \n> Body\n");
  same("> [!tip] Title\n> Body  \n> more\n", "> [!tip] Title\n> Body\\\n> more\n");
  same("> Quote  \n> more\n", "> Quote\\\n> more\n");
  // A code span's line endings are spaces (CommonMark), but its text isn't (BB-03).
  same("`a\nb  \nc`\n", "`a b   c`\n");
  different("`a\nb`\n", "`a` b\n");
  // A table row with fewer cells than the header gets empty ones (GFM), so
  // writing them is notation; a row's cells past the header's are hidden,
  // but they are text of the file (BB-06).
  same("| a | b |\n| - | - |\n| c |\n", "| a | b |\n| - | - |\n| c |   |\n");
  same("| a | b |\n| - | - |\n| c | d\ne\n", "| a | b |\n| - | - |\n| c | d |\n| e |   |\n");
  different("| a | b |\n| - | - |\n| c | d | e |\n", "| a | b |   |\n| - | - | - |\n| c | d | e |\n");
  different("| a | b |\n| - | - |\n| c | d | e |\n", "| a | b |\n| - | - |\n| c | d |\n");
  same("| a | b |\n| - | - |\n| c | d | e |\n", "| a | b |\n| - | - |\n| c | d | e\n");
  // A quote's blank `>` line inside an item is no blank line between items (BB-08).
  different("* a\n  > b\n  >\n* c\n", "- a\n  > b\n\n- c\n");
  same("* a\n  > b\n  >\n* c\n", "- a\n  > b\n- c\n");
  // Formatting over the same text nests as written (owner, 2026-10-26).
  different("[**a**](x)\n", "**[a](x)**\n");
  different("[==a==](x)\n", "==[a](x)==\n");
  different("~~==a==~~\n", "==~~a~~==\n");
  different("**==a==**\n", "==**a**==\n");
  different("**==a== b**\n", "==**a**== **b**\n");
  // `==` in an image's alt is part of it.
  different("![a ==b== c](x.png)\n", "![a b c](x.png)\n");
});

// What Obsidian reads differently while plain remark trees are equal. Each
// pair differs both ways: adding the escape breaks the syntax, dropping it
// creates syntax.
const obsidianBreakage: [name: string, a: string, b: string][] = [
  ["wikilink", "See [[Brief]] and [[Page#Head|alias]].\n", "See \\[\\[Brief]] and \\[\\[Page#Head|alias]].\n"],
  ["embed", "![[photo.png|300]]\n", "!\\[\\[photo.png|300]]\n"],
  ["callout", "> [!card|blue]+ Title\n> body\n", "> \\[!card|blue]+ Title\n> body\n"],
  ["callout over a setext underline", "> [!note]\n> ---\n", "> \\[!note]\n> ---\n"],
  ["nested callout", "> [!card]\n> text\n>\n> > [!toggle]- Inner\n> > more\n", "> [!card]\n> text\n>\n> > \\[!toggle]- Inner\n> > more\n"],
  ["tag", "#project #status/active\n", "\\#project #status/active\n"],
  ["tag in a task", "- [ ] #tag item\n", "* [ ] \\#tag item\n"],
  ["comment", "Text %%hidden%% more.\n", "Text \\%\\%hidden\\%\\% more.\n"],
  ["comment by reference", "Text &#37;&#37;shown&#37;&#37; more.\n", "Text %%shown%% more.\n"],
  ["highlight", "==start== and mid ==hl== text.\n", "\\==start== and mid ==hl== text.\n"],
  ["in-progress task", "- [/] in progress\n", "* \\[/] in progress\n"],
  ["cancelled task", "- [-] cancelled\n", "* \\[-] cancelled\n"],
  ["task status letter case", "- [X] done\n", "- [x] done\n"],
  ["no-break space reference", "Text&nbsp;with&nbsp;nbsp\n", "Text\u00a0with\u00a0nbsp\n"],
  ["zero-width space reference", "a&#8203;b\n", "a\u200bb\n"],
  ["soft hyphen reference", "long&shy;word\n", "long\u00adword\n"],
  ["math braces", "Inline $\\{x\\}$ here.\n", "Inline ${x}$ here.\n"],
  ["math backslashes", "$a \\\\ b$\n", "$a \\ b$\n"],
  ["math underscore", "$c_{3}$ and $c^*$\n", "$c\\_{3}$ and $c^\\*$\n"],
  ["escaped dollar", "\\$x\\$\n", "$x$\n"],
  ["dollar inside math", "$\\$5$\n", "$$5$\n"],
  ["display math", "$$\n\\frac{a}{b} \\\\ c\n$$\n", "$$\n\\frac{a}{b} \\ c\n$$\n"],
  ["display math that remark reads as a list", "$$\n- x\n$$\n", "$$\n* x\n$$\n"],
  ["inline footnote", "Text^[a note] here.\n", "Text^\\[a note] here.\n"],
  ["wikilink before a link's brackets", "see [[Note]](draft) ![[a]](x)\n", "see [\\[Note\\]](draft) ![\\[a\\]](x)\n"],
  ["wikilink with a defined label", "[[a]]\n\n[a]: https://x.y\n", "\\[[a](https://x.y)]\n"],
  ["block id", "A paragraph ^abc123\n", "A paragraph \\^abc123\n"],
  ["single tilde (plain text in Obsidian)", "~single~\n", "~~single~~\n"],
];

describe("Obsidian breakage is a difference", () => {
  test.each(obsidianBreakage)("%s", (_name, a, b) => {
    different(a, b);
    different(b, a);
  });
});

// Escapes and references the 2026-10-25 Decision keeps as written, in places
// where dropping them creates no syntax (so only that check sees it).
const keptEscapes: [name: string, original: string, written: string][] = [
  ["\\#", "a \\# b\n", "a # b\n"],
  ["\\[", "\\[1] note\n", "[1] note\n"],
  ["\\|", "a \\| b\n", "a | b\n"],
  ["\\^", "a \\^ b\n", "a ^ b\n"],
  ["\\%", "50\\% off\n", "50% off\n"],
  ["\\=", "a \\= b\n", "a = b\n"],
  ["&#37;", "50&#37; off\n", "50% off\n"],
  ["&nbsp; at a line start", "&nbsp;&nbsp;Indented\n", "\u00a0\u00a0Indented\n"],
  ["reference written as a backslash escape", "&#35;1\n", "\\#1\n"],
  ["invisible character written as a reference", "a\u00a0b\n", "a&nbsp;b\n"],
  ["Obsidian character written as a reference", "50% off\n", "50&#37; off\n"],
];

test.each(keptEscapes)("an escape is kept as written: %s", (_name, original, written) => {
  different(original, written);
});

test("notation the owner accepted keeps the content", () => {
  same("- a\n- b\n", "* a\n* b\n");
  same("| a | b |\n|-|:-:|\n| 1 | 2 |\n", "| a | b |\n| - | :-: |\n| 1 | 2 |\n");
  same("_em_ __strong__\n", "*em* **strong**\n");
  same("Title\n=====\n\nSub\n---\n", "# Title\n\n## Sub\n");
  same("~~~py\nx\n~~~\n\n    indented\n", "```py\nx\n```\n\n```\nindented\n```\n");
  same("a\n\n---\n", "a\n\n***\n");
  same("&copy; 2026\n", "© 2026\n");
  // Escape noise: a backslash before a character that starts no syntax.
  same("[1] and a [ ] box\n", "\\[1] and a \\[ ] box\n");
  same("#1 issue\n", "\\#1 issue\n");
  same("a | b\n", "a \\| b\n");
  same("[[unclosed, $5 and $10\n", "\\[\\[unclosed, \\$5 and \\$10\n");
  same("> a\nlazy\n> [!not a callout] b\n", "> a\n> lazy\n> \\[!not a callout] b\n");
  // Obsidian syntax restyled, but intact.
  same("- [/] a\n  - [[Page|alias]] #tag\n", "* [/] a\n  * [[Page|alias]] #tag\n");
  same("> [!note]+ Title\n>body with $x$ and ==hl==\n", "> [!note]+ Title\n> body with $x$ and ==hl==\n");
  same("> $$\n> a \\\\ b\n> $$\n", ">$$\n>a \\\\ b\n>$$\n");
  same("| [[a\\|b]] | x |\n|---|---|\n", "| [[a\\|b]] | x |\n| --- | --- |\n");
  same("Text&nbsp;kept &#37;&#37;\n", "Text&nbsp;kept &#37;&#37;\n");
  same("1) a\n2) b\n", "1. a\n2. b\n");
  // CommonMark reads U+0000 as U+FFFD; matching text with its source must not trip on it.
  same("a\u0000b\n", "a\u0000b\n");
});

// Obsidian reads `[[…]]` before the Markdown syntax around it, so what
// remark alone would read as a link or emphasis there is plain text.
test("Markdown syntax next to a wikilink is read as Obsidian reads it", () => {
  same("[[Note]]\\(draft)\n", "[[Note]](draft)\n");
  same("[[e]][f] and ![[c]](d)\n\n[f]: g\n", "[[e]][f](g) and ![[c]](d)\n");
  same("*a [[b* c]]\n", "\\*a [[b* c]]\n");
});

test("an inline footnote that doesn't close is text", () => {
  same("^[unclosed\n", "^\\[unclosed\n");
  same("a ^[b\n\nc]\n", "a ^\\[b\n\nc]\n");
  // An inline footnote may span lines in its paragraph.
  different("a ^[b\nc]\n", "a ^\\[b\nc]\n");
});

// GFM's autolink transform links `www.` after a `.` or `-` once the parse
// is done, with no source positions; they are placed from the source.
test("a URL found inside text doesn't stop the rest of its block being compared", () => {
  same("a.www.x.y $a$ \\#c\n", "a.[www.x.y](http://www.x.y) $a$ \\#c\n");
  different("a.www.x.y $a$\n", "a.[www.x.y](http://www.x.y) \\$a$\n");
  different("> -www.x.y\n> \\#c\n", "> -[www.x.y](http://www.x.y)\n> #c\n");
  // An escape inside keeps it text, as GFM reads it (micromark's own HTML,
  // markdown-it), though remark links it after the parse (BB-07). A typed
  // URL is saved so (`https\://x.y`), and `<a\+@b.c>` is no autolink.
  different("> [!note] see https\\://x.y $a$\n", "> [!note] see https://x.y $a$\n");
  same("> [!note] see https\\://x.y $a$\n", "> [!note] see https\\://x.y $a$\n");
  different("> [!note] see https\\://x.y $a$\n", "> \\[!note] see https\\://x.y \\$a$\n");
  different("<foo\\+@bar.example.com>\n", "<<foo+@bar.example.com>>\n");
  same("<foo\\+@bar.example.com>\n", "\\<foo+\\@bar.example.com>\n");
  different("see me\\@x.y\n", "see me@x.y\n");
  same("see www\\.x.y and me\\@x.y\n", "see www\\.x.y and me\\@x.y\n");
  same("a.www.x.y/&amp;z \\#c\n", "a.[www.x.y/\\&z](http://www.x.y/&z) \\#c\n");
});

test("an autolink is one piece, as the app reads it: references in its URL don't stop the compare", () => {
  same("see https://x.y/a&amp;b ok $a$\n", "see https://x.y/a&amp;b ok $a$\n");
  same("see <https://x.y/a&amp;b> ok\n", "see <https://x.y/a&amp;b> ok\n");
  // Syntax inside one isn't syntax (the app never finds it there), so
  // turning it into a link with text is a difference.
  different("see <https://x.y/$a$> ok\n", "see [https://x.y/$a$](https://x.y/$a$) ok\n");
});

test("a byte order mark isn't content, and the rest is still compared", () => {
  same("\ufeff[[a]] b\n", "\ufeff[[a]] b\n");
  same("\ufeff# A\n", "# A\n");
  different("\ufeff[[a]] b\n", "\ufeff\\[\\[a]] b\n");
});

describe("the tree reads Obsidian syntax from the source", () => {
  const node = (text: string, ...path: number[]) =>
    path.reduce((n: { children?: unknown[] }, i) => n.children![i] as { children?: unknown[] }, contentTree(text)) as Record<string, unknown>;

  test("a callout marker on a quote's first line", () => {
    expect(node("> [!card|blue]+ Title\n> body\n", 0).callout).toBe("[!card|blue]+");
    expect(node("> [!a]\n>\n> > [!toggle]- Inner\n", 0, 1).callout).toBe("[!toggle]-");
    expect(node("> \\[!card|blue]+ Title\n", 0).callout).toBeUndefined();
    expect(node("> text\n> [!note]\n", 0).callout).toBeUndefined();
    expect(node("> [!note]\n> ---\n", 0).callout).toBe("[!note]");
    expect(node("> # [!note]\n", 0).callout).toBeUndefined();
  });

  test("a task's status character as written", () => {
    const list = node("- [/] a\n- [X] b\n- [ ] c\n- \\[/] d\n- [[x]]\n", 0).children as Record<string, unknown>[];
    expect(list.map((item) => item.status)).toEqual(["/", "X", " ", undefined, undefined]);
  });

  test("tokens in paragraphs, headings and table cells", () => {
    expect(node("See [[a*b*]] ![[p.png|300]] #tag ==x== %%c%% ^[n] $\\{x\\}$ $$y$$ $5 ^id-1\n", 0).obsidian).toEqual([
      "[[a*b*]]",
      "![[p.png|300]]",
      "#tag",
      "==",
      "==",
      "%%",
      "%%",
      "^[",
      "$\\{x\\}$",
      "$$y$$",
      "^id-1",
    ]);
    expect(node("\\[\\[a]] \\#tag \\=\\=x \\%\\% ^\\[n] \\$x\\$ `[[code]]`\n", 0).obsidian).toBeUndefined();
    expect(node("## Plan #tag\n", 0).obsidian).toEqual(["#tag"]);
    expect(node("| [[a\\|b]] |\n|---|\n", 0, 0, 0).obsidian).toEqual(["[[a\\|b]]"]);
    expect(node("see [[Note]](draft), $[[a]]$ and ^[x] ^[y\n", 0).obsidian).toEqual(["[[Note]]", "$[[a]]$", "^["]);
  });
});

describe("the lexer reads the same tokens from the source alone", () => {
  test.each([
    ["wikilinks", "[[a]] ![[b|300]] [[c\n]]\n", ["[[a]]", "![[b|300]]"]],
    ["tags", "#a #1 #b/c x#d # e\n", ["#a", "#b/c"]],
    ["markers", "==a== %%b%% ^[c]\n", ["==", "==", "%%", "%%", "^["]],
    ["inline footnotes that close", "^[a ^[b] ^[c\n\nd] ^[e\nf] ^[[g]]\n", ["^[", "^[", "^["]],
    ["an unclosed `^[` before a wikilink", "^[[a[b]]\n", ["[[a[b]]"]],
    ["math rules", "$5 and $10\n\n$x$ and $ y$ and $z$1\n\n$$\na\n$$\n", ["$x$", "$$\na\n$$"]],
    ["math stops at a blank line", "$$\na\n\nb\n$$\n", []],
    ["math in a quote", "> $$\n> a\n> $$\n", ["$$\na\n$$"]],
    ["block ids", "a ^id1\nb ^id2 c\n^id3\n", ["^id1", "^id3"]],
    ["callouts", "> [!a]+ T\n>\n> > [!b]- U\n\n> text\n> [!no]\n>\n> [!no]\n", ["> [!a]+", "> [!b]-"]],
    ["tasks", "- [/] a\n* [-] b\n1. [x] c\n  - [ ] d\n> - [>] e\n- \\[/] f\n", ["- [/]", "- [-]", "- [x]", "- [ ]", "- [>]"]],
    ["markers only where a quote or list item starts", "a\n    - [x] b\n\n> a\nlazy\n> [!c]\n", []],
    ["escapes and references", "\\[\\[a]] \\#b &#37;&#37; \\$c\\$ \\=\\=\n", []],
    ["not in code or frontmatter", "---\nup: \"[[x]]\"\n---\n\n`[[a]]` ```%%``` b\n\n```\n- [x] ==c==\n```\n\n    $d$\n", []],
    ["not in setext underlines", "Title\n=====\n", []],
  ])("%s", (_name, text, tokens) => {
    expect(obsidianTokens(text)).toEqual(tokens);
  });
});

// The spec round trip types a token into a page, saves it, and compares
// with the token taken out of what the file reads as (`typed`).
describe("text a test typed is taken out of what the written file reads as", () => {
  const typed = (original: string, written: string) => sameObsidianContent(original, written, { typed: "qz" });
  test("where it joined text, code, emphasis, a link's text or a tag", () => {
    for (const [original, written] of [
      ["*foo*\n", "*fooqz*\n"],
      ["`a`\n", "`aqz`\n"],
      ["```\na\n```\n", "```\naqz\n```\n"],
      ["<https://x.y>\n", "[https://x.yqz](https://x.y)\n"],
      ["#tag\n", "#tagqz\n"],
      ["![x](a.png)\n", "![x](a.png)\n\nqz\n"],
    ]) {
      expect(typed(original, written), `${original} → ${written}`).toBeNull();
    }
  });

  test("even where taking it out of the source would change what the rest reads as", () => {
    // `[a\](u)` is no link: its `\]` is an escaped bracket.
    expect(sameObsidianContent("[a\\\\](u)\n", "[a\\](u)\n")).not.toBeNull();
    expect(typed("[a\\\\](u)\n", "[a\\qz](u)\n")).toBeNull();
  });

  test("kept escapes after it keep their place", () => {
    expect(typed("a\\#b\n", "aqz\\#b\n")).toBeNull();
    expect(typed("a\\#b\n", "aqz#b\n")).not.toBeNull();
  });

  test("every other change still counts", () => {
    expect(typed("*foo*\n", "fooqz\n")).not.toBeNull();
    expect(typed("`a\nb`\n", "`a` bqz\n")).not.toBeNull();
    expect(typed("a\n", "a\n")).toBeNull();
  });
});
