import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { lineDiff } from "../src/lib/lineDiff.ts";
import { isTangled, LONGEST_LINE, MOST_LINES, whyNotShowable } from "../src/lib/showable.ts";

const of = (unit: string, length = 200_000) => unit.repeat(Math.ceil(length / unit.length));

test("text that would hold the Markdown reader up for minutes is told from any other, at once", () => {
  const from = performance.now();
  // (Each took from 5 s to minutes at this length; attack of 2026-12-22, 5.)
  for (const unit of ["[a]", "[a][b]", "[^a]", "]", "<a ", "<a ]> `", "*a", "~a ", "[a](b"]) expect(isTangled(of(unit)), unit).toBe(true);
  // Long pages people have: words, links in lists and in running text, tables, code.
  for (const unit of ["word ", "- [x](./y.md)\n", "[x](./y.md) and ", "[[Page]], ", "| [a](b.md) | `c` |\n", "**bold** and _more_ ", "- [ ] task\n", "https://a.example/b ", "<b>x</b> ", "    let a = b[c][d];\n"]) {
    expect(isTangled(of(unit, 1_000_000)), unit).toBe(false);
  }
  expect(performance.now() - from).toBeLessThan(5000);
});

test("no page of the notebooks here is", () => {
  const root = new URL("../", import.meta.url);
  const pages = ["sample-workspace/", "test/headless/notebook/", "docs/", "fixtures/blocks/"].flatMap((dir) =>
    readdirSync(new URL(dir, root), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".md")).map((name) => new URL(dir + name.split("/").map(encodeURIComponent).join("/"), root)),
  );
  expect(pages.length).toBeGreaterThan(50);
  expect(pages.filter((page) => isTangled(readFileSync(page, "utf8"))).map(String)).toEqual([]);
});

test("a change too big to look through, and lines that are too long, by the lines that show", () => {
  const lines = (n: number, end = "\n") => Array.from({ length: n }, (_, i) => `Line ${i}${end}`).join("");
  const why = (before: string, after: string) => whyNotShowable(lineDiff(before, after), []);
  expect(why("", lines(MOST_LINES))).toBeNull();
  expect(why("", lines(MOST_LINES + 1))).toEqual({ kind: "tooBig", lines: MOST_LINES + 1 });
  // Line ends alone, on any number of lines, are one thing to know.
  expect(why(lines(3 * MOST_LINES), lines(3 * MOST_LINES, "\r\n"))).toBeNull();
  expect(why("a\n", `a\n${"x".repeat(LONGEST_LINE)}\n`)).toBeNull();
  expect(why("a\n", `a\n${"x".repeat(LONGEST_LINE + 1)}\n`)).toEqual({ kind: "longLine", line: 2, characters: LONGEST_LINE + 1 });
  // One the page has already isn't the agent's.
  expect(why(`${"x".repeat(LONGEST_LINE + 1)}\na\n`, `${"x".repeat(LONGEST_LINE + 1)}\nb\n`)).toBeNull();
});
