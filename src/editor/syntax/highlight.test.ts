// Saving `=` next to and inside highlights (escapeEquals in highlight.ts), in
// Node: a tree as the editor makes it goes through the step, is written the
// way remark-stringify writes these few nodes (nothing else in them needs
// escaping), and is read back with the app's parser, which must find the
// same highlights. Typing and pasting are checked in syntax.browser.test.ts.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { escapeEquals, remarkHighlight } from "./highlight";
import type { MdNode } from "./inline";

type Child = MdNode | string;
const node = (type: string, extra: object = {}) => (...children: Child[]): MdNode => ({
  type,
  ...extra,
  children: children.map((c) => (typeof c === "string" ? { type: "text", value: c } : c)),
});
const paragraph = node("paragraph");
const hl = node("highlight");
const strong = node("strong");
const em = node("emphasis");
const link = node("link", { url: "x.md" });

/** How remark-stringify writes these nodes. */
function write(tree: MdNode): string {
  const inner = () => (tree.children ?? []).map(write).join("");
  if (tree.type === "text" || tree.type === "verbatim") return tree.value!;
  if (tree.type === "highlight") return `==${inner()}==`;
  if (tree.type === "strong") return `**${inner()}**`;
  if (tree.type === "emphasis") return `*${inner()}*`;
  if (tree.type === "link") return `[${inner()}](${tree.url})`;
  return inner();
}

/** Inline content with the formatting shown as tags, so two trees can be compared. */
function shown(tree: MdNode): string {
  const inner = (tree.children ?? []).map(shown).join("");
  const tags: Record<string, string> = { highlight: "mark", strong: "b", emphasis: "i", link: "a" };
  return tree.type === "text" ? tree.value! : tags[tree.type] ? `<${tags[tree.type]}>${inner}</${tags[tree.type]}>` : inner;
}

/** The first paragraph of `markdown`, read as the app reads it. */
function read(markdown: string): MdNode {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkHighlight as never);
  return (processor.parse(markdown) as unknown as MdNode).children![0];
}

/** What a paragraph is written as after the step; it must read back as the same content. */
function saved(block: MdNode): string {
  const before = shown(block);
  const tree: MdNode = { type: "root", children: [block] };
  escapeEquals(tree);
  const markdown = write(tree);
  expect(shown(read(markdown)), markdown).toBe(before);
  return markdown;
}

describe("text `==` the parser would pair gets its first `=` escaped (`&#61;` inside a highlight)", () => {
  test.each([
    ["`==text==`", paragraph("==x=="), "\\==x=="],
    ["two of them", paragraph("==a== and ==b=="), "\\==a== and \\==b=="],
    ["across formatting", paragraph("==a ", em("b"), " c=="), "\\==a *b* c=="],
    ["nested in each other", paragraph("==a ==b== c=="), "\\==a \\==b== c=="],
    ["inside a highlight", paragraph(hl("a ==b== c")), "==a &#61;=b&#61;= c=="],
    ["an opening one inside a highlight", paragraph(hl("a ==b")), "==a &#61;=b=="],
    ["one that would close a highlight from inside", paragraph(hl("a== b")), "==a&#61;= b=="],
    ["before a highlight that is inside a word", paragraph("==x Intra", hl("word"), "s"), "\\==x Intra==word==s"],
  ])("%s", (_name, block, written) => {
    expect(saved(block)).toBe(written);
  });
});

describe("a highlight's `==` still reads as one", () => {
  test.each([
    ["text ending in `=` before it", paragraph("a=", hl("b")), "a\\===b=="],
    ["text ending in `==` before it", paragraph("a==", hl("b")), "a=\\===b=="],
    ["text starting with `=` after it", paragraph(hl("b"), "=c"), "==b==\\=c"],
    ["a highlight of text that ends in `=`", paragraph("x ", hl("a="), " c"), "x ==a&#61;== c"],
    ["a highlight of text that starts with `=`", paragraph("x ", hl("=a"), " c"), "x ==&#61;a== c"],
    ["a highlight of `==`", paragraph(hl("==")), "==&#61;&#61;=="],
    ["a highlight of `=`", paragraph("x ", hl("="), " c"), "x ==&#61;== c"],
    ["a highlight ending in `==`", paragraph("x ", hl("a=="), " c"), "x ==a=&#61;== c"],
    ["a highlight ending in `===`", paragraph("x ", hl("a==="), " c"), "x ==a&#61;=&#61;== c"],
    // A `==` between a letter and punctuation can't open or close.
    ["a letter right after `=` at the end", paragraph("x ", hl("a="), "b c"), "x ==a&#61;==&#x62; c"],
    ["a letter right before `=` at the start", paragraph("x", hl("=a"), " c"), "&#x78;==&#61;a== c"],
    ["bold between letters", paragraph("x", hl(strong("a")), "y"), "&#x78;==**a**==&#x79;"],
    ["in a link's text", paragraph(link(hl("a="))), "[==a&#61;==](x.md)"],
    ["a link inside a highlight, with `==` in its text", paragraph(hl("x ", link("a ==b== c"), " y")), "==x [a &#61;=b&#61;= c](x.md) y=="],
  ])("%s", (_name, block, written) => {
    expect(saved(block)).toBe(written);
  });
});

describe("text that pairs with nothing stays as it is", () => {
  test.each([
    ["spaced", paragraph("== spaced == and a == b")],
    ["one `==` each", paragraph("x==y and ==z")],
    ["three `=`", paragraph("a ===b=== c")],
    ["highlights", paragraph("Intra", hl("word"), "s and ", hl(strong("bold"), " text"), ".")],
    // A link's text is read on its own.
    ["a `==` in a link's text and one after it", paragraph(link("a==b"), " c==")],
  ])("%s", (_name, block) => {
    const markdown = write(block);
    expect(saved(block)).toBe(markdown);
  });
});
