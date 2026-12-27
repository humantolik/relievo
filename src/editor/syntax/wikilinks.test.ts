// Wikilinks and embeds (wikilinks.ts) on remark trees parsed in Node.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkInlineFootnotes } from "./footnotes";
import type { MdNode } from "./inline";
import { math } from "./math";
import { keepsBareParen, parsedFirstAgain, remarkWikilinks, wikilinkParts, wikilinkSource } from "./wikilinks";

/** The tree with wikilinks, after the remark steps of other syntax that run before them. */
function parse(text: string, ...before: unknown[]): MdNode {
  const processor = unified().use(remarkParse).use(remarkGfm);
  for (const step of [...before, remarkWikilinks]) processor.use(step as never);
  return processor.runSync(processor.parse(text), text) as unknown as MdNode;
}

/** The types of a paragraph's children, with the value of text, wikilinks and verbatim nodes. */
const inline = (tree: MdNode, index = 0) =>
  tree.children![index].children!.map((n) => (n.value === undefined ? n.type : `${n.type}:${n.value}`));

/** Every wikilink's source, with the types of the nodes it is in. */
function wikilinks(text: string): string[] {
  const found: string[] = [];
  const walk = (node: MdNode, path: string[]) => {
    if (node.type === "wikilink") found.push(`${path.join(">")}: ${node.value}`);
    node.children?.forEach((child) => walk(child, [...path, node.type]));
  };
  walk(parse(text), []);
  return found;
}

describe("wikilinks are found", () => {
  test("every form, with its exact source", () => {
    const forms = [
      "[[Brief]]",
      "[[Brief|the brief]]",
      "[[Brief#Goals]]",
      "[[Brief#^a1b2c3]]",
      "[[#Goals]]",
      "[[Client A/Brief.md|Client A's brief]]",
      "![[photo.png]]",
      "![[photo.png|300]]",
      "![[Brief]]",
    ];
    expect(wikilinks(`a ${forms.join(" b ")} c`)).toEqual(forms.map((f) => `root>paragraph: ${f}`));
  });

  test("in headings, lists, quotes, tasks and table cells", () => {
    const text = "# [[A]]\n\n- [[B]]\n  - ![[c.png]]\n- [ ] [[D]]\n\n> x [[E]]\n> [[F]]\n\n| [[G\\|g]] | ![[h.png\\|300]] |\n| - | - |\n";
    expect(wikilinks(text)).toEqual([
      "root>heading: [[A]]",
      "root>list>listItem>paragraph: [[B]]",
      "root>list>listItem>list>listItem>paragraph: ![[c.png]]",
      "root>list>listItem>paragraph: [[D]]",
      "root>blockquote>paragraph: [[E]]",
      "root>blockquote>paragraph: [[F]]",
      "root>table>tableRow>tableCell: [[G\\|g]]",
      "root>table>tableRow>tableCell: ![[h.png\\|300]]",
    ]);
  });

  test("with markup or escapes inside, kept as written", () => {
    expect(wikilinks("[[a *b* c]] [[a `b` c]] [[a\\#b]] [[a `b\nc` d]]")).toEqual([
      "root>paragraph: [[a *b* c]]",
      "root>paragraph: [[a `b` c]]",
      "root>paragraph: [[a\\#b]]",
      "root>paragraph: [[a `b\nc` d]]",
    ]);
  });

  test("up to the first `]]`, brackets inside included", () => {
    expect(wikilinks("[[a[b]] [[[c]]] [[d]]]")).toEqual([
      "root>paragraph: [[a[b]]",
      "root>paragraph: [[[c]]",
      "root>paragraph: [[d]]",
    ]);
  });

  test("from the first `[[` that closes on its line", () => {
    expect(wikilinks("[[a\n[[b]] [[c [[d]]")).toEqual(["root>paragraph: [[b]]", "root>paragraph: [[c [[d]]"]);
  });

  test("the text around them stays text", () => {
    const tree = parse("Before [[Brief]] after");
    expect(tree.children![0].children!.map((n) => `${n.type}:${n.value}`)).toEqual([
      "text:Before ",
      "wikilink:[[Brief]]",
      "text: after",
    ]);
  });
});

// Obsidian reads a wikilink before the Markdown syntax around it.
describe("Markdown syntax next to them doesn't take them", () => {
  test("brackets right after aren't a link's URL", () => {
    expect(inline(parse("see [[Note]](draft) and ![[a]](x)"))).toEqual([
      "text:see ",
      "wikilink:[[Note]]",
      "text:(draft) and ",
      "wikilink:![[a]]",
      "text:(x)",
    ]);
  });

  test("a link label defined with the same name doesn't make them a link, and the definition stays unused", () => {
    const tree = parse("[[a]] and ![[a]]\n\n[a]: https://x.y\n");
    expect(inline(tree)).toEqual(["wikilink:[[a]]", "text: and ", "wikilink:![[a]]"]);
    expect(tree.children![1].type).toBe("definition");
  });

  test("emphasis, code and bare URLs can't cross into them", () => {
    expect(inline(parse("*a [[b* c]] and [[d `e]] f`"))).toEqual([
      "text:*a ",
      "wikilink:[[b* c]]",
      "text: and ",
      "wikilink:[[d `e]]",
      "text: f`",
    ]);
    // Code that starts first is code.
    expect(inline(parse("`g [[h` i]]"))).toEqual(["inlineCode:g [[h", "text: i]]"]);
    expect(wikilinks("[[https://x.y|site]] [[www.x.y]] [[a@b.co]]")).toEqual([
      "root>paragraph: [[https://x.y|site]]",
      "root>paragraph: [[www.x.y]]",
      "root>paragraph: [[a@b.co]]",
    ]);
  });

  test("inside a link's text they are still wikilinks", () => {
    expect(wikilinks("[see [[a]] here](x.md)")).toEqual(["root>paragraph>link: [[a]]"]);
  });

  // Obsidian reads left to right: syntax that starts before a `[[` and
  // closes inside it is read first.
  test("an inline footnote that opens with one keeps it inside", () => {
    expect(inline(parse("A note^[[[Brief]] says so] here.", remarkInlineFootnotes))).toEqual([
      "text:A note",
      "verbatim:^[[[Brief]] says so]",
      "text: here.",
    ]);
    // After an escaped `^` there is no footnote.
    expect(inline(parse("\\^[[a]](x)", remarkInlineFootnotes))).toEqual(["text:^", "wikilink:[[a]]", "text:(x)"]);
  });

  test("math that opens before one and closes inside it is math", () => {
    expect(inline(parse("$a [[b$ c]] and [[d $x$ e]]", ...math.remark!))).toEqual([
      "verbatim:$a [[b$",
      "text: c]] and ",
      "wikilink:[[d $x$ e]]",
    ]);
  });

  test("math that opened before one but closed before it doesn't stop it", () => {
    expect(inline(parse("$x$ [[a$b]](y) $z$", ...math.remark!))).toEqual([
      "verbatim:$x$",
      "text: ",
      "wikilink:[[a$b]]",
      "text:(y) ",
      "verbatim:$z$",
    ]);
    expect(inline(parse("[$a$](x) and $$b$$\nc [[d$e]](f)", ...math.remark!))).toEqual([
      "link",
      "text: and ",
      "verbatim:$$b$$",
      "text:\nc ",
      "wikilink:[[d$e]]",
      "text:(f)",
    ]);
    // Still open: a `$` before a space doesn't close, nor one before a digit.
    expect(inline(parse("$a $ and $5 [[b$c]]", ...math.remark!))).toEqual(["verbatim:$a $ and $5 [[b$", "text:c]]"]);
    expect(inline(parse("$a$5 [[b$c]]", ...math.remark!))).toEqual(["verbatim:$a$5 [[b$", "text:c]]"]);
    expect(inline(parse("$$a\nb [[c$$d]]", ...math.remark!))).toEqual(["verbatim:$$a\nb [[c$$", "text:d]]"]);
    // An image is one piece to math: a `$` in its alt text opens nothing.
    expect(inline(parse("![a $b](x.png) [[c$d]](e)", ...math.remark!))).toEqual([
      "image",
      "text: ",
      "wikilink:[[c$d]]",
      "text:(e)",
    ]);
  });

  test("a `$` that can't open or close math doesn't stop them", () => {
    expect(inline(parse("$5 and [[Price $]](x)", ...math.remark!))).toEqual([
      "text:$5 and ",
      "wikilink:[[Price $]]",
      "text:(x)",
    ]);
    expect(inline(parse("5 $ off, [[a$b]](y) and \\$c [[d$e]](z)", ...math.remark!))).toEqual([
      "text:5 $ off, ",
      "wikilink:[[a$b]]",
      "text:(y) and $c ",
      "wikilink:[[d$e]]",
      "text:(z)",
    ]);
  });
});

describe("what isn't a wikilink", () => {
  test.each([
    ["in inline code", "`[[Brief]]`"],
    ["in a code block", "```\n[[Brief]]\n```"],
    ["escaped", "\\[\\[Brief]] and \\[[Brief]] and [\\[Brief]] and [[Brief\\]\\]"],
    ["empty", "[[]]"],
    ["over two lines", "[[Bri\nef]]"],
    ["over two lines of a quote, in code", "> [[a `b\n> c` d]]"],
    ["in a link's URL", "[x](a[[b]].md)"],
  ])("%s", (_name, text) => {
    expect(wikilinks(text)).toEqual([]);
  });

  test("an escaped `!` isn't part of an embed", () => {
    expect(wikilinks("\\![[photo.png]]")).toEqual(["root>paragraph: [[photo.png]]"]);
  });
});

describe("the parts of a wikilink", () => {
  test.each([
    ["[[Brief]]", { embed: false, target: "Brief", subpath: "", alias: null }, "Brief"],
    ["[[Brief|the brief]]", { embed: false, target: "Brief", subpath: "", alias: "the brief" }, "the brief"],
    ["[[Brief\\|the brief]]", { embed: false, target: "Brief", subpath: "", alias: "the brief" }, "the brief"],
    ["[[Brief#Goals]]", { embed: false, target: "Brief", subpath: "Goals", alias: null }, "Brief > Goals"],
    ["[[Brief#^a1b2c3]]", { embed: false, target: "Brief", subpath: "^a1b2c3", alias: null }, "Brief > ^a1b2c3"],
    ["[[#Goals|g]]", { embed: false, target: "", subpath: "Goals", alias: "g" }, "g"],
    ["[[#Goals]]", { embed: false, target: "", subpath: "Goals", alias: null }, "Goals"],
    ["![[photo.png|300]]", { embed: true, target: "photo.png", subpath: "", alias: "300" }, "photo.png"],
    ["![[Brief#Goals]]", { embed: true, target: "Brief", subpath: "Goals", alias: null }, "Brief > Goals"],
  ])("%s", (source, parts, label) => {
    expect(wikilinkParts(source)).toEqual({ ...parts, label });
  });
});

describe("the source written back", () => {
  test("is the source, outside a table", () => {
    expect(wikilinkSource("[[a|b]]", false)).toBe("[[a|b]]");
    expect(wikilinkSource("[[a\\|b]]", false)).toBe("[[a\\|b]]");
  });

  test("has every `|` escaped in a table cell, so it doesn't split the cell", () => {
    expect(wikilinkSource("![[a|b|c]]", true)).toBe("![[a\\|b\\|c]]");
    expect(wikilinkSource("[[a\\|b]]", true)).toBe("[[a\\|b]]");
  });

  // A bare `(` right after a wikilink the parser reads first again can stay
  // bare; after one it may leave to the remark step, where `[[a]](x)` could
  // be read as a link, it is escaped.
  test("is read by the parser again, unless it may be left to the remark step", () => {
    const wikilink = (value: string) => ({ type: "wikilink", value });
    expect(parsedFirstAgain(wikilink("[[Note]]"), { type: "text", value: "see " })).toBe(true);
    expect(parsedFirstAgain(wikilink("![[a]]"), undefined)).toBe(true);
    // A `$` that can't close math (after a space, before a digit) doesn't matter.
    expect(parsedFirstAgain(wikilink("[[Price $]]"), { type: "text", value: "$5 and " })).toBe(true);
    expect(parsedFirstAgain(wikilink("[[a$5]]"), { type: "text", value: "$5 and " })).toBe(true);
    expect(parsedFirstAgain(wikilink("[[a$b]]"), { type: "text", value: "$5 and " })).toBe(false);
    expect(parsedFirstAgain(wikilink("[[a$]]"), undefined)).toBe(false);
    expect(parsedFirstAgain(wikilink("[[a]]"), { type: "text", value: "x^" })).toBe(false);
    expect(parsedFirstAgain(wikilink("[[a]]"), { type: "verbatim", kind: "escape", value: "\\^" })).toBe(true);
  });

  // Other Markdown readers read `[[a]](x)` as a link: a `(` after one stays
  // bare only where the file had a bare one.
  test("knows whether the file has a bare `(` right after it", () => {
    const tree = parse("[[a]](x) [[b]]\\(y) [[c]]&#40;z) ![[d]](w) [[e]] (v)\n\n| [[f]](u) |\n| - |\n");
    const marked: string[] = [];
    const walk = (node: MdNode) => {
      if (node.type === "wikilink") marked.push(`${node.value} ${node.bareParen === true}`);
      node.children?.forEach(walk);
    };
    walk(tree);
    expect(marked).toEqual(["[[a]] true", "[[b]] false", "[[c]] false", "![[d]] true", "[[e]] false", "[[f]] true"]);
    const wikilink = (value: string, bareParen?: boolean) => ({ type: "wikilink", value, bareParen });
    expect(keepsBareParen(wikilink("[[a]]", true), undefined)).toBe(true);
    expect(keepsBareParen(wikilink("[[a]]"), undefined)).toBe(false);
    expect(keepsBareParen(wikilink("[[a]]", true), { type: "text", value: "x^" })).toBe(false);
  });
});
