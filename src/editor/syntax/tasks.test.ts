// Reading task statuses (tasks.ts) on remark trees parsed in Node. The
// editor side (display, clicks, typing, copy and paste) is in
// syntax.browser.test.ts; whole files in the round-trip fixtures.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkKeptEscapes } from "./escapes";
import type { MdNode } from "./inline";
import { isClosed, remarkTaskStatus } from "./tasks";

function parse(text: string): MdNode {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkTaskStatus as never)
    .use(remarkKeptEscapes as never);
  return processor.runSync(processor.parse(text), text) as unknown as MdNode;
}

/** Every list item as `status checked | its first paragraph's text`. */
function items(text: string): string[] {
  const found: string[] = [];
  const textOf = (node: MdNode): string =>
    node.type === "text"
      ? node.value!
      : node.type === "inlineCode"
        ? `\`${node.value}\``
        : node.type === "verbatim"
          ? `{${node.value}}`
          : (node.children ?? []).map(textOf).join("");
  const walk = (node: MdNode) => {
    if (node.type === "listItem") {
      const head = node.children?.[0];
      found.push(`${JSON.stringify(node.status ?? null)} ${node.checked ?? null} | ${head ? textOf(head) : ""}`);
    }
    node.children?.forEach(walk);
  };
  walk(parse(text));
  return found;
}

describe("task statuses", () => {
  test("any character in the box is the status; x, X and - close the task", () => {
    expect(items("- [ ] a\n- [x] b\n- [X] c\n- [/] d\n- [-] e\n- [>] f\n- [?] g\n- [🔥] h\n")).toEqual([
      '" " false | a',
      '"x" true | b',
      '"X" true | c',
      '"/" false | d',
      '"-" true | e',
      '">" false | f',
      '"?" false | g',
      '"🔥" false | h',
    ]);
    expect(["x", "X", "-"].every(isClosed)).toBe(true);
    expect([" ", "/", ">", "!"].some(isClosed)).toBe(false);
  });

  test("whatever GFM moved, the status of its boxes is read from the source", () => {
    // Text after the box, formatting right after it, a line break after it.
    expect(items("- [X] *a*\n- [X]\n  b\n* [X] ![i](i.png)\n")).toEqual(['"X" true | a', '"X" true | b', '"X" true | ']);
    // A space before the line break, a URL GFM found in the text (no
    // position), in a quote, and a box on the line after the marker.
    expect(items("- [X] \n  c\n- [X] a.www.x.y\n\n> - [X] \n>   d\n\n-\n  [X] e\n")).toEqual([
      '"X" true | c',
      '"X" true | a.www.x.y',
      '"X" true | d',
      '"X" true | e',
    ]);
  });

  test("in ordered lists, quotes and nested lists", () => {
    expect(items("1. [/] a\n\n> - [-] b\n\n- [/] c\n\t- [!] d\n")).toEqual([
      '"/" false | a',
      '"-" true | b',
      '"/" false | c',
      '"!" false | d',
    ]);
  });

  test("the box and one space after it leave the text, the rest of it stays", () => {
    expect(items("- [/]  two spaces\n- [/]\ttab\n- [/] \\# kept\n")).toEqual([
      '"/" false |  two spaces',
      '"/" false | tab',
      '"/" false | {\\#} kept',
    ]);
  });

  test("not a task: escaped, no space after, more than one character, not at the start", () => {
    expect(items("- \\[/] a\n- [\\/] b\n- [/]c\n- [ab] d\n- x [/] e\n- `[/]` f\n- [[/] g\n- \\[ ]\n")).toEqual([
      "null null | {\\[}/] a",
      "null null | [/] b",
      "null null | [/]c",
      "null null | [ab] d",
      "null null | x [/] e",
      "null null | `[/]` f",
      "null null | [[/] g",
      "null null | {\\[} ]",
    ]);
  });

  test("a box with nothing after it on the item's first line is an empty task", () => {
    expect(items("- [ ]\n- [x] \n- [/]\n> - [-]  \n\n1. [ ]\n- [ ]\n  - b\n- [?]\n  c\n")).toEqual([
      '" " false | ',
      '"x" true | ',
      '"/" false | ',
      '"-" true | ',
      '" " false | ',
      '" " false | ',
      'null null | b',
      '"?" false | c',
    ]);
  });

  const tails = (text: string) => {
    const found: unknown[] = [];
    const walk = (node: MdNode) => {
      if (node.type === "listItem") found.push(node.boxTail);
      node.children?.forEach(walk);
    };
    walk(parse(text));
    return found;
  };

  test("an empty task keeps what follows its box on the line", () => {
    // GFM reads `[ ] <br />` (Milkdown then empties the paragraph); a `<br>`
    // on the next line goes on the box's line; a task with text has none.
    expect(tails("- [ ]\n- [x] \n- [/]\t \n- [ ] <br />\n- [x]\n  <br>\n- [ ] a\n- [/] b\n")).toEqual([
      "",
      " ",
      "\t ",
      " <br />",
      " <br>",
      undefined,
      undefined,
    ]);
  });

  test("a task with text keeps a line break or a tab after its box, not a space", () => {
    const text = "- [X] \n  a\n- [/]\n  b\n- [x]\t\n  c\n- [?]  \n  d\n- [/]\\\n  e\n- [/]\tf\n- [x]\tg\n- [/] h\n- [x]  i\n";
    expect(tails(text)).toEqual([" \n", "\n", "\t\n", "  \n", "\\\n", "\t", "\t", undefined, undefined]);
    expect(tails("> - [-] \t\n>   a\n\n1. [X]\n   b\n")).toEqual([" \t\n", "\n"]);
  });

  test("only a list item's first paragraph has a box", () => {
    expect(items("- a\n\n  [/] b\n")).toEqual(["null null | a"]);
    expect(parse("[/] a\n").children![0].children![0].value).toBe("[/] a");
  });
});
