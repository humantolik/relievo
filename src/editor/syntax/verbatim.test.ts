// Verbatim sources written in a table cell (verbatim.ts, cellSource), in
// Node. Typing and pasting them into a cell is in syntax.browser.test.ts.

import { describe, expect, test } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { MdNode } from "./inline";
import { cellSource } from "./verbatim";

/** The cells of a one-row table holding `cell`. */
function cells(cell: string): string[] {
  const text = `| a |\n| - |\n| ${cell} |\n`;
  const [table] = (unified().use(remarkParse).use(remarkGfm).parse(text) as unknown as MdNode).children!;
  return table.children![1].children!.map((c) => text.slice(c.position!.start.offset, c.position!.end.offset));
}

describe("in a table cell", () => {
  test.each([
    ["$|x|$", "$\\vert x\\vert$"],
    ["$P(A|B)$", "$P(A\\vert B)$"],
    ["$\\left| x \\right|_2$", "$\\left\\vert x \\right\\vert_2$"],
    ["$$a|b$$", "$$a\\vert b$$"],
    // `\|` is the norm, and doesn't end the cell; after `\\` (a line break) a `|` does.
    ["$\\|x\\| \\\\|y$", "$\\|x\\| \\\\\\vert y$"],
  ])("math %s keeps its meaning", (source, written) => {
    expect(cellSource("math", source)).toBe(written);
    expect(cells(written)).toEqual([`| ${written} |`]);
  });

  test.each([
    ["^[a|b]", "^[a\\|b]"],
    ["^[[[a|b]]]", "^[[[a\\|b]]]"],
    ["^[a\\|b \\\\|c]", "^[a\\|b \\\\\\|c]"],
  ])("other sources get a backslash before a `|`: %s", (source, written) => {
    expect(cellSource("footnote", source)).toBe(written);
    expect(cells(written)).toEqual([`| ${written} |`]);
  });

  test("a source without a `|` is unchanged", () => {
    expect(cellSource("math", "$x^2$")).toBe("$x^2$");
  });
});
