// Finding syntax by its source (inline.ts), and the two remark steps built
// on it (escapes.ts, footnotes.ts), on remark trees parsed in Node.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import {
  inlineRun,
  referenceDecoder,
  remarkInlineSyntax,
  type InlineSyntax,
  type InlineUnit,
  type MdNode,
} from "./inline";
import { remarkKeptEscapes } from "./escapes";
import { remarkInlineFootnotes } from "./footnotes";
import type { RemarkStep } from "./types";

const verbatim = (kind: string) => ({ raw }: { raw: string }): MdNode => ({ type: "verbatim", kind, value: raw });

/** A syntax found by a regex over the run's `text` (bare characters only). */
const byRegex = (kind: string, regex: RegExp): InlineSyntax => ({
  find: (run) => [...run.text.matchAll(regex)].map((m) => ({ start: m.index, end: m.index + m[0].length })),
  replace: verbatim(kind),
});
const wikilinks = byRegex("wikilink", /\[\[[^\]\n\uFFFC]+\]\]/g);
// Like a wikilink, but it may span lines and hold escapes or other nodes.
const braces = byRegex("braces", /\{\{[^}]*\}\}/g);

function parse(text: string, ...steps: (InlineSyntax | RemarkStep)[]): MdNode {
  const processor = unified().use(remarkParse).use(remarkGfm);
  for (const step of steps) processor.use(typeof step === "function" ? (step as never) : (remarkInlineSyntax(step) as never));
  return processor.runSync(processor.parse(text), text) as unknown as MdNode;
}

/** Every verbatim node as `kind: value`, with the types of the nodes it is in. */
function verbatims(tree: MdNode): string[] {
  const found: string[] = [];
  const walk = (node: MdNode, path: string[]) => {
    if (node.type === "verbatim") found.push(`${path.join(">")}: ${node.kind} ${JSON.stringify(node.value)}`);
    node.children?.forEach((child) => walk(child, [...path, node.type]));
  };
  walk(tree, []);
  return found;
}

/** The text nodes' values, in order. */
function texts(tree: MdNode): string[] {
  const found: string[] = [];
  const walk = (node: MdNode) => (node.type === "text" ? found.push(node.value!) : node.children?.forEach(walk));
  walk(tree);
  return found;
}

const decode = referenceDecoder(unified().use(remarkParse));

/** The units of the first block of `text`, as `kind:ch`. */
function units(text: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(text) as unknown as MdNode;
  const run = inlineRun(text, tree.children![0], [tree], decode)!;
  return run.units.map((u: InlineUnit) => `${u.kind}:${u.ch}`);
}

describe("inline units", () => {
  test("escapes and character references are told apart from bare characters", () => {
    expect(units("a\\#&#37;&copy;&foo;\\\\b")).toEqual([
      "bare:a",
      "escaped:#",
      "escaped:%",
      "escaped:©",
      ..."&foo;".split("").map((c) => `bare:${c}`),
      "escaped:\\",
      "bare:b",
    ]);
  });

  test("code, images and the markup of links and emphasis are opaque", () => {
    expect(units("`c` ![i](x.png) [l](u) *e*")).toEqual([
      "opaque:`c`",
      "bare: ",
      "opaque:![i](x.png)",
      "bare: ",
      "opaque:[",
      "bare:l",
      "opaque:](u)",
      "bare: ",
      "opaque:*",
      "bare:e",
      "opaque:*",
    ]);
  });

  test("an autolink, `<…>` or a bare URL, is one opaque unit", () => {
    expect(units("<https://x.y/$a$> https://x.y/[[b]] www.x.y/c <me@x.y> d@x.y")).toEqual([
      "opaque:<https://x.y/$a$>",
      "bare: ",
      "opaque:https://x.y/[[b",
      "bare:]",
      "bare:]",
      "bare: ",
      "opaque:www.x.y/c",
      "bare: ",
      "opaque:<me@x.y>",
      "bare: ",
      "opaque:d@x.y",
    ]);
  });

  test("a quote's prefix on later lines isn't a unit; line breaks are bare", () => {
    expect(units("> a\n> b\\\n> c").map((u) => u.replace("\n", "⏎"))).toEqual([
      "bare:a",
      "bare:⏎",
      "bare:b",
      "bare:⏎",
      "bare:c",
    ]);
  });

  test("a URL GFM finds in text after the parse (no positions) is placed, so the block is read", () => {
    const url = "opaque:www.x.y";
    expect(units("a.www.x.y \\#c $a$")).toEqual(["bare:a", "bare:.", url, "bare: ", "escaped:#", "bare:c", "bare: ", "bare:$", "bare:a", "bare:$"]);
    expect(units("# H a.www.x.y \\#t ##")).toEqual(["bare:H", "bare: ", "bare:a", "bare:.", url, "bare: ", "escaped:#", "bare:t"]);
    expect(units("*-www.x.y* b")).toEqual(["opaque:*", "bare:-", url, "opaque:*", "bare: ", "bare:b"]);
    expect(units("> q a.www.x.y $a\n>  next www.p.q").map((u) => u.replace("\n", "⏎"))).toEqual([
      ..."q a.".split("").map((c) => `bare:${c}`),
      url,
      ..." $a⏎next ".split("").map((c) => `bare:${c.replace("\n", "⏎")}`),
      "opaque:www.p.q",
    ]);
    const table = unified().use(remarkParse).use(remarkGfm).parse("| h |\n| - |\n| a.www.x.y $m$ |") as unknown as MdNode;
    const cell = table.children![0].children![1].children![0];
    expect(inlineRun("| h |\n| - |\n| a.www.x.y $m$ |", cell, [], decode)?.text).toBe("a.￼ $m$");
  });

  // A typed URL is saved `https\://x.y`; GFM still links the text it stands for.
  test("so is one written with escapes or references", () => {
    const bare = (text: string) => text.split("").map((c) => `bare:${c}`);
    expect(units("see https\\://x.y \\#c")).toEqual([...bare("see "), "opaque:https\\://x.y", "bare: ", "escaped:#", "bare:c"]);
    expect(units("a www\\.x.y $a$")).toEqual([...bare("a "), "opaque:www\\.x.y", ...bare(" $a$")]);
    expect(units("see a\\@b.co $a$")).toEqual([...bare("see "), "opaque:a\\@b.co", ...bare(" $a$")]);
    expect(units("a.www.x.y/\\_z $a$")).toEqual([...bare("a."), "opaque:www.x.y/\\_z", ...bare(" $a$")]);
    expect(units("a.www.x.y/&amp;z $a$")).toEqual([...bare("a."), "opaque:www.x.y/&amp;z", ...bare(" $a$")]);
  });

  test("a block with a node that has no position can't be read", () => {
    const block: MdNode = { type: "paragraph", children: [{ type: "text", value: "x" }] };
    expect(inlineRun("x", block, [], decode)).toBeNull();
  });

  test("references are read by the parser, whitespace ones too", () => {
    expect(decode("&nbsp;")).toBe("\u00A0");
    expect(decode("&Tab;")).toBe("\t");
    expect(decode("&#0;")).toBe("\uFFFD");
    expect(decode("&ThickSpace;")).toBe("\u205F\u200A");
    expect(decode("&foo;")).toBeNull();
  });
});

describe("remarkInlineSyntax", () => {
  test("only bare text matches: not an escaped bracket, code, a link URL or image alt text", () => {
    const tree = parse("[[a]] \\[[b]] [\\[c]] `[[d]]` [x](<[[e]]>) ![[[f]]](p.png)\n", wikilinks);
    expect(verbatims(tree)).toEqual(['root>paragraph: wikilink "[[a]]"']);
  });

  test("text around a match is kept, with what it was escaped as", () => {
    const tree = parse("x \\* [[a]] &amp; [[b]]y\n", wikilinks);
    expect(verbatims(tree)).toHaveLength(2);
    expect(texts(tree)).toEqual(["x * ", " & ", "y"]);
  });

  test("nothing inside an autolink matches", () => {
    const tree = parse("<https://x.y/[[a]]> <https://x.y/{{b}}> https://x.y/{{c}} [[d]]\n", wikilinks, braces);
    expect(verbatims(tree)).toEqual(['root>paragraph: wikilink "[[d]]"']);
  });

  test("inside emphasis or a link the match is replaced there", () => {
    expect(verbatims(parse("*a [[b]] c* and [d [[e]]](x.md)\n", wikilinks))).toEqual([
      'root>paragraph>emphasis: wikilink "[[b]]"',
      'root>paragraph>link: wikilink "[[e]]"',
    ]);
  });

  test("a match may cover whole nodes and escapes", () => {
    expect(verbatims(parse("{{a *b* \\} `c`}} d\n", braces))).toEqual(['root>paragraph: braces "{{a *b* \\\\} `c`}}"']);
  });

  test("a match across the edge of emphasis is left as it is", () => {
    const text = "*a {{b* c}}\n";
    expect(parse(text, braces)).toEqual(parse(text));
  });

  test("a match over several lines in a quote or list is written without their prefix", () => {
    expect(verbatims(parse("> a {{b\n> c}} d\n", braces))).toEqual(['root>blockquote>paragraph: braces "{{b\\nc}}"']);
    expect(verbatims(parse("- a {{b\n  c}}\n", braces))).toEqual(['root>list>listItem>paragraph: braces "{{b\\nc}}"']);
  });

  test("at the top level it is written as it is, indentation and all", () => {
    expect(verbatims(parse("a {{b\n    # c}} d\n", braces))).toEqual(['root>paragraph: braces "{{b\\n    # c}}"']);
  });

  test("but not in a quote when a later line would start a block without its indentation", () => {
    const text = "> a {{b\n>     # c}} d\n";
    expect(parse(text, braces)).toEqual(parse(text));
  });

  test("but not when code inside it spans those lines (its prefix can't be taken out)", () => {
    const text = "> a {{b `c\n> d` e}}\n";
    expect(parse(text, braces)).toEqual(parse(text));
  });

  test("table cells are searched, and `\\|` stays as written", () => {
    const anyLink = byRegex("wikilink", /\[\[[^\]\n]+\]\]/g);
    expect(verbatims(parse("| a |\n| - |\n| [[b\\|c]] |\n", anyLink))).toEqual([
      'root>table>tableRow>tableCell: wikilink "[[b\\\\|c]]"',
    ]);
  });

  test("a later step sees an earlier step's nodes as opaque, and still finds its own", () => {
    const tree = parse("{{[[a]]}}[[b]] {{c}}\n", braces, wikilinks);
    expect(verbatims(tree)).toEqual(['root>paragraph: braces "{{[[a]]}}"', 'root>paragraph: wikilink "[[b]]"', 'root>paragraph: braces "{{c}}"']);
  });

  test("replaced nodes and split text get their source positions", () => {
    const tree = parse("ab {{c}} de\n", braces);
    const [before, node, after] = tree.children![0].children!;
    expect([before, node, after].map((n) => [n.position!.start.offset, n.position!.end.offset])).toEqual([
      [0, 3],
      [3, 8],
      [8, 11],
    ]);
    expect(node.position!.start).toMatchObject({ line: 1, column: 4 });
  });

  test("a match at the start of a task's text on the line below its box leaves no empty text node", () => {
    // GFM starts that text node on the line's indentation, which isn't a unit:
    // an empty node there makes ProseMirror throw on every open.
    for (const text of ["- [x]\n  [[a]] b", "> - [/]\n>   [[a]] b", "- [x] \n  b [[a]]"]) {
      const tree = parse(text, wikilinks);
      expect(verbatims(tree), text).toHaveLength(1);
      expect(texts(tree), text).not.toContain("");
    }
  });

  test("overlapping or out-of-order ranges from `find` are skipped", () => {
    const sloppy: InlineSyntax = {
      find: () => [
        { start: 0, end: 2 },
        { start: 1, end: 3 },
        { start: 0, end: 1 },
        { start: 4, end: 4 },
      ],
      replace: verbatim("x"),
    };
    expect(verbatims(parse("abcdef\n", sloppy))).toEqual(['root>paragraph: x "ab"']);
  });
});

describe("kept escapes", () => {
  test("Obsidian characters and invisible references stay as written; others don't", () => {
    const tree = parse("\\#a \\$ \\% \\= \\[ \\^ \\| \\* \\> &#37; &num; &nbsp; &#8203; &shy; &copy; &amp;\n", remarkKeptEscapes);
    expect(verbatims(tree).map((v) => v.replace("root>paragraph: ", ""))).toEqual([
      'escape "\\\\#"',
      'escape "\\\\$"',
      'escape "\\\\%"',
      'escape "\\\\="',
      'escape "\\\\["',
      'escape "\\\\^"',
      'escape "\\\\|"',
      'charRef "&#37;"',
      'charRef "&num;"',
      'charRef "&nbsp;"',
      'charRef "&#8203;"',
      'charRef "&shy;"',
    ]);
    expect(texts(tree).join("")).toContain("* > ");
    expect(texts(tree).join("")).toContain("© &");
  });

  test("an autolink's text is literal, and the rest of its paragraph is still read", () => {
    const tree = parse("<https://a.com/?a&amp;b\\#c> https://b.com/&amp; \\#d\n", remarkKeptEscapes);
    expect(verbatims(tree)).toEqual(['root>paragraph: escape "\\\\#"']);
  });

  test("not in code", () => {
    expect(verbatims(parse("`\\# &#37;`\n\n```\n\\# &#37;\n```\n", remarkKeptEscapes))).toEqual([]);
  });
});

describe("inline footnotes", () => {
  const footnotes = (text: string) =>
    verbatims(parse(text, remarkInlineFootnotes)).map((v) => v.replace(/^[^:]*: footnote /, ""));

  test("run from a bare `^[` to its matching bare `]`", () => {
    expect(footnotes("a^[b [c] d]e and ^[x `]` y \\] z] and ^[*em*]\n")).toEqual([
      '"^[b [c] d]"',
      '"^[x `]` y \\\\] z]"',
      '"^[*em*]"',
    ]);
  });

  test("an escaped or unclosed one isn't one, but one inside an unclosed one is", () => {
    expect(footnotes("\\^[a] ^\\[b] ^[open ^[inner] still open\n")).toEqual(['"^[inner]"']);
  });
});
