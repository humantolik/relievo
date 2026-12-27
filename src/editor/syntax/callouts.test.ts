// Callout markers (callouts.ts) on remark trees parsed in Node.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { MdNode } from "./inline";
import { joinTightCallout, remarkCallouts } from "./callouts";
import { remarkKeptEscapes } from "./escapes";

function parse(text: string): MdNode {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCallouts as never)
    .use(remarkKeptEscapes as never);
  return processor.runSync(processor.parse(text), text) as unknown as MdNode;
}

/** Every verbatim node as `path: kind value`. */
function verbatims(tree: MdNode): string[] {
  const found: string[] = [];
  const walk = (node: MdNode, path: string[]) => {
    if (node.type === "verbatim") found.push(`${path.join(">")}: ${node.kind} ${node.value}`);
    node.children?.forEach((child) => walk(child, [...path, node.type]));
  };
  walk(tree, []);
  return found;
}

const markers = (text: string) => verbatims(parse(text)).filter((v) => v.includes(": callout "));

describe("callout markers", () => {
  test("the marker on a quote's first line is kept; the title and body after it stay text", () => {
    const tree = parse("> [!card|blue]+ Main *focus*\n> Body.\n");
    expect(verbatims(tree)).toEqual(["root>blockquote>paragraph: callout [!card|blue]+"]);
    const paragraph = tree.children![0].children![0];
    expect(paragraph.children!.map((n) => n.type)).toEqual(["verbatim", "text", "emphasis", "text"]);
    expect(paragraph.children![1].value).toBe(" Main ");
    expect(paragraph.children![3].value).toBe("\nBody.");
  });

  test("at every nesting level, and in a quote in a list item", () => {
    expect(markers("> [!a]\n> > [!b]-\n> > > [!c|x]+ T\n\n- > [!d] x\n")).toEqual([
      "root>blockquote>paragraph: callout [!a]",
      "root>blockquote>blockquote>paragraph: callout [!b]-",
      "root>blockquote>blockquote>blockquote>paragraph: callout [!c|x]+",
      "root>list>listItem>blockquote>paragraph: callout [!d]",
    ]);
  });

  test("with no space after `>`, capitals, a title that runs on, and a lazy line", () => {
    expect(markers(">[!NOTE]Title\n\n> [!warning]- Lazy\nline\n")).toEqual([
      "root>blockquote>paragraph: callout [!NOTE]",
      "root>blockquote>paragraph: callout [!warning]-",
    ]);
  });

  test("the fold sign only right after the `]`", () => {
    expect(markers("> [!note] - x\n\n> [!note]+- x\n")).toEqual([
      "root>blockquote>paragraph: callout [!note]",
      "root>blockquote>paragraph: callout [!note]+",
    ]);
  });

  test("over a setext underline, where the header is a heading", () => {
    expect(markers("> [!note]\n> ---\n\n> [!tip] T\n> -\n> - b\n\n> > [!info]-\n> > ===\n")).toEqual([
      "root>blockquote>heading: callout [!note]",
      "root>blockquote>heading: callout [!tip]",
      "root>blockquote>blockquote>heading: callout [!info]-",
    ]);
  });

  test("escapes inside the marker are part of it", () => {
    expect(verbatims(parse("> [!a\\|b\\]c] x\n"))).toEqual(["root>blockquote>paragraph: callout [!a\\|b\\]c]"]);
  });

  test("not escaped, not after the first line or paragraph, not outside a quote's own paragraph", () => {
    expect(
      markers(
        [
          "> \\[!escaped]",
          "> a\n> [!second line]",
          "> a\n>\n> [!second paragraph]",
          "> - [!in a list]",
          "> # [!in a heading]",
          "[!no quote]",
          "> x [!not at the start]",
          "> [!a link](u)",
          "> `[!code]`",
          "> [!unclosed\n> ]",
          "> *[!emphasis]*",
          "> \\![!x]",
        ].join("\n\n") + "\n",
      ),
    ).toEqual([]);
  });

  test("the escape before a deliberate `\\[!` is kept as written", () => {
    expect(verbatims(parse("> \\[!escaped] x\n"))).toEqual(["root>blockquote>paragraph: escape \\["]);
  });
});

describe("a header with the next block right below it", () => {
  /** The `tight` flag of each callout marker, in order. */
  const tight = (text: string) => {
    const found: boolean[] = [];
    const walk = (node: MdNode) => {
      if (node.type === "verbatim" && node.kind === "callout") found.push(node.tight === true);
      node.children?.forEach(walk);
    };
    walk(parse(text));
    return found;
  };

  test("is marked tight; one with a blank line or no next block isn't", () => {
    expect(tight("> [!note]\n> - a\n\n> [!card]+ T\n>\n> - a\n\n> [!x] Alone\n\n> > [!toggle]- T\n> > > [!col]\n")).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  test("a multi-line header is tight to what follows its last line", () => {
    expect(tight("> [!note] Title\n> lazy\nline\n> - a\n")).toEqual([true]);
  });

  test("a setext header keeps its underline as written; one that isn't setext has none", () => {
    const underlines: unknown[] = [];
    const walk = (node: MdNode) => {
      if (node.type === "verbatim" && node.kind === "callout") underlines.push(node.setext);
      node.children?.forEach(walk);
    };
    walk(parse("> [!note]\n> ---  \n> text\n\n- > > [!tip]\n  > >    =\n\n> [!plain]\n> - a\n"));
    expect(underlines).toEqual(["---  ", "=", undefined]);
    expect(tight("> [!note]\n> ---\n> text\n\n> [!note]\n> ---\n\n> text\n")).toEqual([true, false]);
  });

  const quote = (marker: MdNode, next: MdNode): MdNode => ({
    type: "blockquote",
    children: [{ type: "paragraph", children: [marker, { type: "text", value: " T" }] }, next],
  });
  const join = (q: MdNode) => joinTightCallout(q.children![0] as never, q.children![1] as never, q as never, {} as never);
  const marker = { type: "verbatim", kind: "callout", value: "[!note]", tight: true };
  const item = (children: MdNode[]) => ({ type: "listItem", children });
  const text = { type: "paragraph", children: [{ type: "text", value: "a" }] };
  // Milkdown keeps an HTML block as the only content of a paragraph.
  const html = (value: string) => ({ type: "paragraph", children: [{ type: "html", value }] });

  test("is joined without a blank line to a block that can start right below a paragraph", () => {
    for (const next of [
      { type: "list", ordered: false, children: [item([text])] },
      { type: "list", ordered: true, start: 1, children: [item([text])] },
      { type: "blockquote", children: [text] },
      { type: "code", lang: "js", value: "x" },
      { type: "heading", depth: 2, children: [] },
      { type: "table", children: [] },
      { type: "thematicBreak" },
      ...["<div>x</div>", "</DIV>", "<hr/>", "<pre>", "<script\n", "<!-- c -->", "<?php", "<!DOCTYPE html>", "<![CDATA[x]]>"].map(html),
    ]) {
      expect(join(quote(marker, next)), JSON.stringify(next)).toBe(0);
    }
  });

  test("but not to one that would join the header's paragraph, or when it wasn't tight", () => {
    for (const next of [
      text,
      { type: "list", ordered: true, start: 3, children: [item([text])] },
      { type: "list", ordered: false, children: [item([])] },
      // HTML that only starts a block after a blank line, or isn't a block start.
      ...["<span>x</span>", "<custom-tag>", "</pre>", "<divx>", "<pre/>", "<![cdata[x]]>"].map(html),
    ]) {
      expect(join(quote(marker, next)), JSON.stringify(next)).toBeUndefined();
    }
    expect(join(quote({ ...marker, tight: false }, { type: "blockquote", children: [text] }))).toBeUndefined();
    expect(join(quote({ ...marker, kind: "escape" }, { type: "blockquote", children: [text] }))).toBeUndefined();
  });

  test("a setext header is joined without a blank line to any block", () => {
    const setext = (next: MdNode): MdNode => ({
      type: "blockquote",
      children: [{ type: "setextHeading", depth: 2, underline: "---", children: [marker] }, next],
    });
    for (const next of [text, html("<span>x</span>"), { type: "list", ordered: true, start: 3, children: [item([text])] }]) {
      expect(join(setext(next)), JSON.stringify(next)).toBe(0);
    }
  });
});
