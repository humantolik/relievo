import { describe, expect, test } from "vitest";
import { propertyRows, type PropertyRow } from "./properties";

const rows = (yaml: string) => propertyRows(`---\n${yaml}---\n`);
const row = (yaml: string): PropertyRow => rows(yaml)![0];

describe("what kind of value a property is", () => {
  test.each<[string, Record<string, unknown>]>([
    ["a: в роботі\n", { kind: "text", value: "в роботі" }],
    ['a: "true"\n', { kind: "text", value: "true" }],
    ["a: '2026-12-22'\n", { kind: "text", value: "2026-12-22" }],
    ["a: true\n", { kind: "yesno", value: true }],
    ["a: false # not yet\n", { kind: "yesno", value: false }],
    // Obsidian reads YAML 1.2: these are words.
    ["a: yes\n", { kind: "text", value: "yes" }],
    ["a: 2026-12-22\n", { kind: "date", value: "2026-12-22" }],
    ["a: 2026-12-22T09:30\n", { kind: "date", value: "2026-12-22T09:30" }],
    ["a: 2026-13-45\n", { kind: "text", value: "2026-13-45" }],
    // Days that no calendar has: shown as written, never as another day.
    ["a: 2026-02-30\n", { kind: "text", value: "2026-02-30" }],
    ["a: 2026-04-31\n", { kind: "text", value: "2026-04-31" }],
    ["a: 2026-02-29T10:00\n", { kind: "text", value: "2026-02-29T10:00" }],
    ["a: 2028-02-29\n", { kind: "date", value: "2028-02-29" }],
    ["a: 0000-01-01\n", { kind: "date", value: "0000-01-01" }],
    ["a: 42\n", { kind: "number", value: "42" }],
    ["a: -1.50\n", { kind: "number", value: "-1.50" }],
    ["a: 007\n", { kind: "text", value: "007" }],
    ["a: 555-0119\n", { kind: "text", value: "555-0119" }],
    ["a: [меню, вивіска]\n", { kind: "list", value: ["меню", "вивіска"] }],
    ["a:\n  - one\n  - 2\n", { kind: "list", value: ["one", "2"] }],
    ["a: []\n", { kind: "list", value: [] }],
    ["a:\n", { kind: "empty" }],
    ["a: ~\n", { kind: "text", value: "~" }],
    ["a: |\n  two\n  lines\n", { kind: "text", value: "two\nlines\n" }],
    ["a: {b: 1}\n", { kind: "source", value: "{b: 1}" }],
    ["a:\n  b: 1\n  c:\n    - d\n", { kind: "source", value: "b: 1\nc:\n  - d" }],
    ["a:\n  - [1, 2]\n  - x\n", { kind: "source", value: "- [1, 2]\n- x" }],
  ])("%j", (yaml, wanted) => {
    expect(row(yaml)).toEqual({ key: "a", ...wanted });
  });
});

test("the rows come in the file's order, and one that can't be shown whole doesn't take the others along", () => {
  expect(rows("status: старт\nmap: {b: 1}\ntags: [a]\n")!.map((r) => [r.key, r.kind])).toEqual([["status", "text"], ["map", "source"], ["tags", "list"]]);
});

test("no rows without frontmatter; null for what the app can't read", () => {
  expect(propertyRows("")).toEqual([]);
  expect(propertyRows("---\n# only a comment\n---\n")).toEqual([]);
  for (const bad of ["---\na: [\n---\n", "---\na: 1\na: 2\n---\n", "---\n- a\n---\n", '+++\ntitle = "x"\n+++\n']) expect(propertyRows(bad), bad).toBeNull();
});

test("line endings and a byte order mark change nothing", () => {
  expect(propertyRows("\uFEFF---\r\na: x\r\nb:\r\n  c: 1\r\n  d: 2\r\n---\r\n")).toEqual([{ key: "a", kind: "text", value: "x" }, { key: "b", kind: "source", value: "c: 1\nd: 2" }]);
});
