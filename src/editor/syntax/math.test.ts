// Math (math.ts) and highlight (highlight.ts) as remark reads them, and the
// dollars a save escapes in text (dollarsToEscape), in Node. How they are
// saved is checked on the fixtures (roundTrip.browser.test.ts) and by typing
// (syntax.browser.test.ts).

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkHighlight } from "./highlight";
import type { MdNode } from "./inline";
import { closedMathBlock, dollarsToEscape, findMath, math } from "./math";

function parse(text: string): MdNode {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkHighlight as never);
  for (const step of math.remark!) processor.use(step as never);
  return processor.runSync(processor.parse(text), text) as unknown as MdNode;
}

/** The tree without positions, as `type(children)` / `type"value"`, one block per entry. */
function shape(node: MdNode): string {
  if (node.type === "verbatim") return `${node.kind}${JSON.stringify(node.value)}`;
  if (node.type === "text" || node.type === "mathBlock" || node.type === "inlineCode") {
    return `${node.type}${JSON.stringify(node.value)}`;
  }
  return `${node.type}(${(node.children ?? []).map(shape).join(" ")})`;
}
const blocks = (text: string) => parse(text).children!.map(shape);

/** The math found in a line of bare characters. */
const mathIn = (text: string) =>
  findMath({ units: [...text].map((ch, offset) => ({ kind: "bare" as const, ch, raw: ch, offset })) }).map(
    ({ start, end }) => text.slice(start, end),
  );

describe("inline math by Obsidian's rules", () => {
  test.each([
    ["Energy $E = mc^2$.", ["$E = mc^2$"]],
    ["It costs $5 and $10 together.", []],
    ["From 5$ to 10$, or $ 5 and $ 10.", []],
    ["$ x$ and $y $", []],
    ["$a$5", []],
    ["$a$ 5", ["$a$"]],
    ["$$x^2$$ and $$ a b $$", ["$$x^2$$", "$$ a b $$"]],
    ["$$ unclosed and $x$", ["$x$"]],
    ["$a\n\nb$", []],
    ["$a\nb$", ["$a\nb$"]],
  ])("%j", (text, found) => {
    expect(mathIn(text)).toEqual(found);
  });

  test("becomes a verbatim node, escapes and markup inside included", () => {
    expect(blocks("A $\\{x \\mid x > 0\\}$, $c_{3}$, $a *b* c$ and $\\$5$.")).toEqual([
      'paragraph(text"A " math"$\\\\{x \\\\mid x > 0\\\\}$" text", " math"$c_{3}$" text", " math"$a *b* c$" text" and " math"$\\\\$5$" text".")',
    ]);
  });

  test("an escaped dollar isn't math, and code isn't either", () => {
    expect(blocks("\\$x$ and `$y$`")).toEqual(['paragraph(text"$x$ and " inlineCode"$y$")']);
  });

  test("inline in a list item and a quote", () => {
    expect(blocks("- with $x_1 + x_2$\n\n> $\\alpha$")).toEqual([
      'list(listItem(paragraph(text"with " math"$x_1 + x_2$")))',
      'blockquote(paragraph(math"$\\\\alpha$"))',
    ]);
  });
});

describe("dollars in text escaped on save", () => {
  interface Block {
    /** The block's math, as ranges of `text`. */
    math?: [number, number][];
    /** Other kept pieces (their source can't be escaped). */
    kept?: [number, number][];
    /** Whether a reopen could make a span math (same parent, writable). */
    replaceable?: boolean;
  }

  /** The indexes of `text` to escape; every character is a bare unit. */
  const escapes = (text: string, { math = [], kept = [], replaceable = true }: Block = {}) => {
    const fixed = (k: number) => [...math, ...kept].some(([a, b]) => k >= a && k < b);
    const units = [...text].map((ch, k) => ({ kind: "bare" as const, ch, raw: ch, offset: fixed(k) ? -1 : k }));
    return dollarsToEscape(units, math.map(([start, end]) => ({ start, end })), () => replaceable);
  };

  test.each([
    ["$x$", {}, [0]],
    ["It costs $5 and $10, or $ 5.", {}, []],
    ["$$x$$ and $y$", {}, [0, 1, 10]],
    ["$a $x$ keeps the math", { math: [[3, 6]] }, [0]],
    ["$$x$ is a dollar, then math", { math: [[1, 4]] }, [0]],
    ["$a b$ that a reopen leaves as text", { replaceable: false }, []],
    ["$a $x$ still takes the math's dollars", { math: [[3, 6]], replaceable: false }, [0]],
    ["[[a$b]]c$, the closing one when the opening is kept", { kept: [[0, 7]] }, [8]],
  ] as [string, Block, number[]][])("%j", (text, block, expected) => {
    expect(escapes(text, block)).toEqual(expected);
  });
});

describe("math blocks", () => {
  test("lines inside aren't read as Markdown", () => {
    expect(blocks("$$\n- x + y\n> z\n# not a heading\n$$\n\nAfter")).toEqual([
      'mathBlock"$$\\n- x + y\\n> z\\n# not a heading\\n$$"',
      'paragraph(text"After")',
    ]);
  });

  test("the closing `$$` may end a line of math, and an escaped one doesn't close", () => {
    expect(blocks("$$\na \\$$\nb$$\nc")).toEqual(['mathBlock"$$\\na \\\\$$\\nb$$"', 'paragraph(text"c")']);
  });

  test("in a quote and in a list item, without their prefixes", () => {
    expect(blocks("> $$\n> - x\n> $$\n\n- item\n\n  $$\n  # y\n  $$")).toEqual([
      'blockquote(mathBlock"$$\\n- x\\n$$")',
      'list(listItem(paragraph(text"item") mathBlock"$$\\n# y\\n$$"))',
    ]);
  });

  test("one that starts a list item is inline math in the item's paragraph, its lines still not Markdown", () => {
    expect(blocks("- $$\n  - x\n  $$\n\n1. $$\n   y\n   $$")).toEqual([
      'list(listItem(paragraph(math"$$\\n- x\\n$$")))',
      'list(listItem(paragraph(math"$$\\ny\\n$$")))',
    ]);
    // An item that starts with a blank line: the first line goes after the marker.
    expect(blocks("-\n   $$\n   x\n   $$")).toEqual(['list(listItem(paragraph(math"$$\\n x\\n $$")))']);
    // Later in the item it is still a block.
    expect(blocks("- a\n\n  $$\n  x\n  $$")).toEqual(['list(listItem(paragraph(text"a") mathBlock"$$\\nx\\n$$"))']);
  });

  test("an unclosed block ends at a blank line or the end of its quote", () => {
    expect(blocks("$$\n- x\n\n- y")).toEqual(['mathBlock"$$\\n- x"', 'list(listItem(paragraph(text"y")))']);
    expect(blocks("> $$\n> x\n>\n> y")).toEqual(['blockquote(mathBlock"$$\\nx" paragraph(text"y"))']);
    expect(blocks("> $$\n> x\n- y")).toEqual(['blockquote(mathBlock"$$\\nx")', 'list(listItem(paragraph(text"y")))']);
  });

  // Obsidian and remark read the block's lines as a paragraph, which a line
  // without the quote's `>` or the item's indent still continues.
  test("a lazy line belongs to it where it would continue a paragraph", () => {
    expect(blocks("> $$\n> x\ny\n> $$\n> z")).toEqual(['blockquote(mathBlock"$$\\nx\\ny\\n$$" paragraph(text"z"))']);
    expect(blocks("- $$\n  x\n$$")).toEqual(['list(listItem(paragraph(math"$$\\nx\\n$$")))']);
    expect(blocks("- a\n\n  $$\n  x\n $$")).toEqual(['list(listItem(paragraph(text"a") mathBlock"$$\\nx\\n $$"))']);
    expect(blocks("> $$\n> x\n===\n    # y")).toEqual(['blockquote(mathBlock"$$\\nx\\n===\\n    # y")']);
    // Not where it would start a heading, a divider or a fence.
    expect(blocks("> $$\n> x\n# y")).toEqual(['blockquote(mathBlock"$$\\nx")', 'heading(text"y")']);
    expect(blocks("> $$\n> x\n---")).toEqual(['blockquote(mathBlock"$$\\nx")', "thematicBreak()"]);
    expect(blocks("> $$\n> x\n```\ny")).toEqual(['blockquote(mathBlock"$$\\nx")', "code()"]);
  });

  test("only a `$$` line at the start of a block opens one", () => {
    // In a paragraph, three dollars, or text after it: inline math.
    expect(blocks("Text\n$$\nx\n$$")).toEqual(['paragraph(text"Text\\n" math"$$\\nx\\n$$")']);
    expect(blocks("$$$\nx\n$$$")).toEqual(['paragraph(math"$$$\\nx\\n$$" text"$")']);
    expect(blocks("$$x\ny$$")).toEqual(['paragraph(math"$$x\\ny$$")']);
  });

  test("an indented one keeps its indent as the start of its first line; four spaces are code", () => {
    expect(blocks("  $$\n  - x\n  $$")).toEqual(['mathBlock"  $$\\n  - x\\n  $$"']);
    expect(blocks("- a\n\n   $$\n   x\n   $$\n\n> b\n>\n>  $$\n>  y\n>  $$")).toEqual([
      'list(listItem(paragraph(text"a") mathBlock" $$\\n x\\n $$"))',
      'blockquote(paragraph(text"b") mathBlock" $$\\n y\\n $$")',
    ]);
    expect(parse("    $$\n    x\n    $$").children).toMatchObject([{ type: "code", value: "$$\nx\n$$" }]);
  });

  test("one with the next block right below its last line is tight", () => {
    const tight = (text: string) => parse(text).children!.map((n) => n.tight ?? n.children?.[0]?.children?.[0]?.tight);
    expect(tight("$$\nx\n$$\ntext\n\n$$\ny\n$$\n\nz")).toEqual([true, undefined, undefined, undefined]);
    expect(tight("$$\nx\n$$\n$$\ny\n$$")).toEqual([true, undefined]);
    // At a list item's start it is the inline math that remembers it.
    const item = parse("- $$\n  x\n  $$\n  text").children![0].children![0];
    expect(item.children![0].children![0]).toMatchObject({ type: "verbatim", kind: "math", tight: true });
  });

  test.each([
    ["$$\nx\n$$", true],
    ["  $$\nx\n   $$", true],
    ["    $$\nx\n$$", false],
    ["$$  \nx\ny$$ ", true],
    ["$$\nx", false],
    ["$$\nx \\$$", false],
    ["$$\nx$$\ny\n$$", false],
    ["$$\nx\n\n$$", false],
    ["$$x\n$$", false],
    ["$$", false],
  ])("%j is a block its last line closes: %s", (value, closed) => {
    expect(closedMathBlock(value)).toBe(closed);
  });

  test("a `$$` block's source positions cover its lines", () => {
    const text = "Before\n\n$$\nx\n$$\n";
    const node = parse(text).children![1];
    expect(text.slice(node.position!.start.offset, node.position!.end.offset)).toBe("$$\nx\n$$");
  });
});

describe("highlight", () => {
  test.each([
    ["==Starts== a line", ['paragraph(highlight(text"Starts") text" a line")']],
    ["Intra==word==s", ['paragraph(text"Intra" highlight(text"word") text"s")']],
    ["==**bold** and *it*==.", ['paragraph(highlight(strong(text"bold") text" and " emphasis(text"it")) text".")']],
    ["a\n==next line==", ['paragraph(text"a\\n" highlight(text"next line"))']],
    ["==over\ntwo lines==", ['paragraph(highlight(text"over\\ntwo lines"))']],
    ["\\===after an escaped one==", ['paragraph(text"=" highlight(text"after an escaped one"))']],
    ["|a|\n|-|\n|==cell==|", ['table(tableRow(tableCell(text"a")) tableRow(tableCell(highlight(text"cell"))))']],
  ])("%j is a highlight", (text, expected) => {
    expect(blocks(text)).toEqual(expected);
  });

  test.each(["a == b", "== a ==", "a == b==", "===a===", "\\==a==", "=a="])("%j is text", (text) => {
    expect(JSON.stringify(blocks(text))).not.toContain("highlight");
  });

  test("a heading underline is still one", () => {
    expect(blocks("Title\n==")).toEqual(['heading(text"Title")']);
  });

  test.each([
    ["![a ==b== c](x.png)", "a ==b== c"],
    // Other markup is dropped from an alt, as CommonMark does.
    ["![a ==*b*== c](x.png)", "a ==b== c"],
    ["![a \\===b==](x.png)", "a ===b=="],
    ["[![a ==b==](x.png)](y.md)", "a ==b=="],
    ["==![a ==b==](x.png)==", "a ==b=="],
  ])("%j keeps the `==` in an image's alt", (text, alt) => {
    let found: unknown;
    const visit = (node: MdNode) => (node.type === "image" ? (found = node.alt) : node.children?.forEach(visit));
    visit(parse(text));
    expect(found).toBe(alt);
  });

  test("a highlight around an image or in a link's text is still one", () => {
    expect(blocks("==![a](x.png)== [==b==](y.md)")).toEqual([
      'paragraph(highlight(image()) text" " link(highlight(text"b")))',
    ]);
  });
});
