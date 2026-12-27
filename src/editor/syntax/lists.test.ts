// List looseness read from the source (lists.ts): the same as remark's at
// the top level, where remark gets it right, and the same inside a quote or
// callout, where it doesn't.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { MdNode } from "./inline";
import { spreadFromSource } from "./lists";

const processor = unified().use(remarkParse).use(remarkGfm);
const parse = (text: string) => processor.parse(text) as unknown as MdNode;

/** `L` for a list, `I` for an item, with 1 when spread, in document order (`topLevel`: not in quotes). */
function spreads(tree: MdNode, topLevel = false): string {
  const found: string[] = [];
  const walk = (node: MdNode) => {
    if (topLevel && node.type === "blockquote") return;
    if (node.type === "list") found.push(`L${node.spread ? 1 : 0}`);
    if (node.type === "listItem") found.push(`I${node.spread ? 1 : 0}`);
    node.children?.forEach(walk);
  };
  walk(tree);
  return found.join(" ");
}

const stock = (text: string, topLevel = false) => spreads(parse(text), topLevel);
const fromSource = (text: string, topLevel = false) => {
  const tree = parse(text);
  spreadFromSource(tree, text);
  return spreads(tree, topLevel);
};

const inQuote = (text: string) => text.replace(/^(.*)$/gm, (line) => (line ? `> ${line}` : ">")).replace(/>\n$/, "\n");
const inCallout = (text: string) => `> [!note]\n${inQuote(text)}`;

const samples = [
  "- a\n- b\n",
  "- a\n\n- b\n",
  "- a\n- b\n\n* [ ] c\n",
  "- a\n- b\n\n* [ ] c\n* [x] d\n\n- e\n",
  "- a\n  - b\n\n- c\n",
  "- a\n\n  b\n- c\n",
  "- a\n  - b\n\n  c\n- d\n",
  "- a\n- b\n\n  c\n",
  "- a\n\n\n- b\n",
  "1. a\n2. b\n\n3. c\n",
  "1. a\n2. b\n\ntext\n",
  "- a\n  > q\n\n- b\n",
  "- a\n  b\n\n- c\n",
  "- a\n  ```\n  x\n\n  y\n  ```\n- b\n",
  "- a\n- b\n\nx\n",
  "- a\n- \n- b\n",
  "- a\n  - b\n  - c\n\n  - d\n- e\n",
  // A quote's own blank `>` line isn't a blank line between items or
  // blocks (black-box BB-08, CommonMark example 320).
  "* a\n  > b\n  >\n* c\n",
  "- a\n  > b\n  >\n  c\n- d\n",
  "- a\n  > b\n  >\n\n- c\n",
  "- a\n  > b\n  > > c\n  > >\n  > d\n- e\n",
];

const fixtures = Object.entries(
  import.meta.glob(["../../../fixtures/blocks/*.md", "../../../fixtures/foreign/*.md"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>,
)
  .map(([path, text]) => [path.replace("../../../fixtures/", ""), text] as const)
  .filter(([, text]) => /^\s*(?:[*+-]|\d+[.)])\s/m.test(text));

describe("at the top level it is what remark reads", () => {
  test.each(samples)("%j", (text) => {
    expect(fromSource(text)).toBe(stock(text));
  });

  // Their lists in quotes are left out: remark reads some of those wrong
  // (blocks/syntax-interactions.md has one on purpose).
  test.each(fixtures)("%s", (_path, text) => {
    expect(fromSource(text, true)).toBe(stock(text, true));
  });
});

describe("in a quote or callout it is what remark reads at the top level", () => {
  test("remark itself reads a tight list followed by another list in a quote as loose", () => {
    const text = "- a\n- b\n\n* [ ] c\n";
    expect(stock(inQuote(text))).not.toBe(stock(text));
  });

  test.each(samples)("%j", (text) => {
    expect(fromSource(inQuote(text))).toBe(stock(text));
    expect(fromSource(inCallout(text))).toBe(stock(text));
    expect(fromSource(inQuote(inQuote(text)))).toBe(stock(text));
  });
});

test("nodes without a position keep their spread", () => {
  const paragraphs = () => [{ type: "paragraph" }, { type: "paragraph" }];
  const tree: MdNode = {
    type: "root",
    children: [
      {
        type: "list",
        spread: true,
        children: [
          { type: "listItem", spread: true, children: paragraphs() },
          { type: "listItem", spread: false, children: paragraphs() },
        ],
      },
    ],
  };
  spreadFromSource(tree, "");
  expect(spreads(tree)).toBe("L1 I1 I0");
});
