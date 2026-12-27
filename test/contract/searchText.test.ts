// Runs the table in search-text.json against src/lib/searchText.ts.
// src-tauri/src/search_text.rs runs the same table (but the keyboard layouts)
// against the Rust copy, so a page's text and its name are searched by the
// same rules. The table's "about" field describes its format.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { headingOver, holds, mayLinkTo, openTasks, remarked } from "../../src/lib/pageFacts.ts";
import {
  bestLine,
  findWord,
  fold,
  foldWithMap,
  foundOn,
  loosened,
  markedParts,
  queryWords,
  searchableText,
  wrongLayout,
  type Loose,
  type SearchWord,
} from "../../src/lib/searchText.ts";

type Word = string | { sign: string } | { phrase: string; open?: true };
const table = JSON.parse(readFileSync(new URL("./search-text.json", import.meta.url), "utf8")) as {
  fold: [string, string][];
  words: { query: string; words: Word[] }[];
  searchable: [string, string, string][];
  lines: { query: string; file: string; line: number | null; rank?: number; marked?: string }[];
  loose: [string, string, Loose, number | null, number?, string?][];
  holds: [string, Record<string, number>][];
  tasks: [string, [number, string, string][]][];
  headings: [string, number, string | null][];
  links: [string, string, boolean][];
  ukrainian: [string, string[]][];
  latin: [string, string[]][];
};
const asTable = (words: SearchWord[]): Word[] =>
  words.map((w) => (w.sign ? { sign: w.text } : w.phrase ? { phrase: w.text, ...(w.phrase.open ? { open: true as const } : {}) } : w.text));

test("the table has its cases", () => {
  expect(table.fold.length).toBeGreaterThan(12);
  expect(table.words.length).toBeGreaterThan(10);
  expect(table.searchable.length).toBeGreaterThan(12);
  expect(table.lines.length).toBeGreaterThan(25);
  expect(table.loose.length).toBeGreaterThan(12);
  expect(table.holds.length).toBeGreaterThan(20);
  expect(table.tasks.length).toBeGreaterThan(8);
  expect(table.headings.length).toBeGreaterThan(15);
  expect(table.links.length).toBeGreaterThan(8);
  expect(table.ukrainian.length + table.latin.length).toBeGreaterThan(12);
});

test.each(table.fold)("fold %j", (text, folded) => {
  expect(fold(text)).toBe(folded);
  expect(foldWithMap(text).folded).toBe(folded);
  // What is folded already stays as it is.
  expect(fold(folded)).toBe(folded);
});

test.each(table.words)("words of $query", ({ query, words }) => {
  expect(asTable(queryWords(query))).toEqual(words);
});

test.each(table.searchable)("searchable text of %j: %j", (name, file, kept) => {
  expect(searchableText(name, file).text).toBe(kept);
});

describe("lines", () => {
  test.each(table.lines)("$query in $file", ({ query, file, line, rank, marked }) => {
    const words = queryWords(query);
    const searched = searchableText("Page", file);
    const best = bestLine(searched, words);
    expect(best && { line: best.line, rank: best.rank }).toEqual(line === null ? null : { line, rank });
    if (line === null) return;
    const shown = searched.text.split("\n")[line];
    expect(markedParts(shown, words).map((p) => (p.marked ? `[${p.text}]` : p.text)).join("")).toBe(marked);
  });
});

test.each(table.loose)("%j in %j, found by its %s", (query, file, loose, line, rank, found) => {
  const searched = searchableText("Page", file);
  const text = fold(searched.text);
  const words = queryWords(query).map((word) => (loose !== "form" && findWord(text, word) >= 0 ? word : loosened(word, loose)));
  const best = words.includes(null) ? null : bestLine(searched, words as SearchWord[]);
  expect(best && { line: best.line, rank: best.rank }).toEqual(line === null ? null : { line, rank });
  if (best) expect(foundOn(text.split("\n")[best.line], words as SearchWord[])).toBe(found);
});

test.each(table.holds)("%j has %j", (file, things) => {
  expect(holds(file)).toEqual(things);
});

test.each(table.tasks)("%j has the open tasks %j", (file, tasks) => {
  expect(openTasks(file).map(({ line, mark, text }) => [line, mark, text])).toEqual(tasks);
});

test("the open tasks are those the search's condition finds, and none is longer than a row needs", () => {
  for (const [file, things] of table.holds) expect(openTasks(file)[0]?.line, file).toBe(things.openTasks);
  expect(openTasks(`- [ ] ${"ї".repeat(1000)}`)[0].text).toBe("ї".repeat(300));
});

test("ticking changes the one character in the task's box, whatever ends the lines, and only while it is that task", () => {
  const file = "\ufeff---\r\na: 1\r\n---\rfirst\n> 1. [/]\r\n>   two **words** \n- [ ] two words\n```\n- [ ] code\n```";
  const [first, second] = openTasks(file);
  expect(remarked(file, first, "x")).toBe(file.replace("[/]", "[x]"));
  expect(remarked(file, second, "x")).toBe(file.replace("[ ] two", "[x] two"));
  for (const [text] of table.tasks) {
    for (const task of openTasks(text)) {
      const then = remarked(text, task, "x")!;
      expect([then.length, Array.from(then).filter((c, i) => c !== Array.from(text)[i])]).toEqual([text.length, ["x"]]);
      expect(openTasks(then)).toEqual(openTasks(text).filter(({ line }) => line !== task.line));
    }
  }
  expect(remarked(`new\n${file}`, second, "x")).toBeNull();
  expect(remarked(file.replace("two words", "two worlds"), second, "x")).toBeNull();
  expect(remarked(file.replace("[ ] two", "[x] two"), second, "x")).toBeNull();
  expect(remarked(file.replace("[ ] two", "[x] two"), { ...second, mark: "x" }, " ")).toBe(file);
  expect(remarked("", second, "x")).toBeNull();
  expect(remarked("\ufeff- [ ] a", { line: 0, text: "a", mark: " " }, "x")).toBe("\ufeff- [x] a");
});

test.each(table.headings)("in %j line %i stands under %j", (file, line, heading) => {
  expect(headingOver(file, line)).toBe(heading);
});

test.each(table.links)("%j may link to %j: %j", (file, name, may) => {
  expect(mayLinkTo(file, name)).toBe(may);
});

test.each([...table.ukrainian, ...table.latin])("%j typed with the other layout on", (typed, meant) => {
  expect(wrongLayout(typed)).toEqual(meant);
});
