// Runs the table in search-queries.json against src/lib/searchQuery.ts: what is
// typed in the search panel, and how it is read. The table's "about" field
// describes its format.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { buildPageTree, type TreeEntry } from "../../src/lib/pageTree.ts";
import { fold } from "../../src/lib/searchText.ts";
import { sameNoun } from "../../src/lib/nounForms.ts";
import { literalQuery, looserText, pathTo, placesOf, readQuery, withoutCondition, type Condition, type Reading } from "../../src/lib/searchQuery.ts";

type Note = { why: string };
type Row = [string, string, ...(string | Note)[]];
const table = JSON.parse(readFileSync(new URL("./search-queries.json", import.meta.url), "utf8")) as {
  notebook: string[];
  phrases: Row[];
  plain: string[];
  strata: Row[];
  looser: [string, string | null][];
  nouns: [string, string, boolean][];
};

/** The listing of `paths`, as list_tree gives it. */
function listing(paths: readonly string[], above = ""): TreeEntry[] {
  const names = [...new Set(paths.map((path) => path.split("/")[0]))];
  return names.map((name): TreeEntry => {
    const inside = paths.filter((path) => path.startsWith(`${name}/`)).map((path) => path.slice(name.length + 1));
    const path = above + name;
    return inside.length > 0 ? { name, path, kind: "dir", children: listing(inside, `${path}/`) } : { name, path, kind: "file" };
  });
}

const now = new Date(2026, 11, 22, 15, 0);
const places = placesOf(buildPageTree(listing(table.notebook)));
const read = (typed: string) => readQuery(typed, places, now);

const two = (n: number) => String(n).padStart(2, "0");
/** A moment as the table has it. */
function moment(at: number | null): string {
  if (at === null) return "";
  const d = new Date(at);
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return d.getHours() + d.getMinutes() === 0 ? day : `${day}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

function asTable(condition: Condition): string {
  switch (condition.kind) {
    case "changed":
    case "created":
      return `${condition.kind} ${condition.spans.map((span) => `${moment(span.from)}..${moment(span.to)}`).join(" or ")}`;
    case "has":
      return `has ${condition.thing}`;
    case "in":
      return `in ${condition.places.map((place) => place.folder).join(" + ")}`;
    case "links":
      return `links ${condition.pages.map((page) => page.path).join(" + ")}`;
  }
}

test("the table has its cases", () => {
  expect(table.phrases.length).toBeGreaterThan(120);
  expect(table.plain.length).toBeGreaterThan(70);
  expect(table.strata.length).toBeGreaterThan(10);
  expect(table.looser.length).toBeGreaterThan(15);
  expect(table.nouns.length).toBeGreaterThan(25);
});

describe("conditions", () => {
  test.each([...table.phrases, ...table.strata].map((row) => [row[0], row] as const))("%j", (typed, row) => {
    const reading = read(typed);
    const conditions = row.slice(2).filter((cell) => typeof cell === "string");
    expect({ text: reading.text, conditions: reading.conditions.map(asTable) }).toEqual({ text: row[1], conditions });
  });
});

test.each(table.plain)("%j stays ordinary words", (typed) => {
  const reading = read(typed);
  expect(reading.conditions.map(asTable)).toEqual([]);
  expect(reading.text).toBe(typed.trim());
});

test.each(table.nouns)("%j and %j: the same word, %j", (name, typed, same) => {
  expect(sameNoun(fold(typed), fold(name))).toBe(same);
});

test.each(table.looser)("when nothing has %j, %j is looked for", (text, looser) => {
  expect(looserText(text)).toBe(looser);
});

/** Each condition's words can be taken away, and the others stay as they were. */
function goesAlone(reading: Reading) {
  for (const condition of reading.conditions) {
    const rest = read(withoutCondition(reading, condition));
    const others = reading.conditions.filter((other) => other !== condition);
    expect(rest.conditions.map(asTable), `“${reading.typed}” without “${asTable(condition)}”: “${rest.typed}”`).toEqual(others.map(asTable));
    expect(rest.text).toBe(reading.text);
  }
}

/** Every word is in one condition, or in what is looked for. */
function allThere(reading: Reading) {
  const { typed } = reading;
  const covered = Array.from(typed, () => false);
  for (const { at } of reading.conditions)
    for (let i = at[0]; i < at[1]; i++) {
      expect(covered[i], `“${typed}”: two conditions of one word`).toBe(false);
      covered[i] = true;
    }
  const left = Array.from(typed, (_, i) => (covered[i] ? " " : typed[i])).join("").replace(/\s+/g, " ").trim();
  expect(reading.text, typed).toBe(left);
}

test("a condition goes with its words, and nothing else does", () => {
  for (const [typed] of table.phrases) {
    goesAlone(read(typed));
    allThere(read(typed));
  }
});

test("every word typed is in a condition that is shown, or looked for", () => {
  // mulberry32 (.claude/rules/process.md).
  let seed = 5;
  const below = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const words = [...new Set([...table.phrases.map((row) => row[0]), ...table.plain, ...table.strata.map((row) => row[0])].flatMap((typed) => typed.split(/\s+/)))].filter(Boolean);
  for (let round = 0; round < 20_000; round++) {
    allThere(read(Array.from({ length: 1 + below(8) }, () => words[below(words.length)]).join(" ")));
  }
});

test("a place is gone into, and named, whatever its title", () => {
  const names = ["Кафе «Світло»", "«Світло» і Ко", 'The "Oak" bar', "Лист „до“ неї", "20 рецептів", "R&D", "a", "🎉 Свята", "3.5", "Клієнти", "Що далі?"];
  // (A title may have a slash: `title:` in the page, `-` in its file's name.)
  const titled = [...names.map((name) => [name, name]), ["2025-26 сезон", "2025/26 сезон"], ["Q1-Q2", "Q1/Q2"], ["1-2", "1/2"]];
  const inside = (above: string): TreeEntry[] =>
    titled.flatMap(([name, title]): TreeEntry[] => [
      { name: `${name}.md`, path: `${above}${name}.md`, kind: "file", frontmatter: name === title ? undefined : `---\ntitle: "${title}"\n---\n` },
      { name, path: `${above}${name}`, kind: "dir", children: [{ name: "x.md", path: `${above}${name}/x.md`, kind: "file" }] },
    ]);
  const deep: TreeEntry = { name: "Робота", path: "Робота", kind: "dir", children: inside("Робота/") };
  const here = placesOf(buildPageTree([...inside(""), deep]));
  expect(here.places).toHaveLength(2 * titled.length + 1);
  for (const place of here.places) {
    const reading = readQuery(pathTo(place), here, now);
    expect(reading.conditions.map(asTable), pathTo(place)).toEqual([`in ${place.node.folderPath}`]);
    expect(reading.text).toBe("");
  }
  for (const [name, title] of titled) {
    if (name === "🎉 Свята") continue; // (Its words alone are "Свята".)
    // Both that are called so, in either order.
    const found = (typed: string) => readQuery(typed, here, now).conditions.map((condition) => asTable(condition).replace(/^\w+ /, "").split(" + ").sort());
    const both = [name, `Робота/${name}`];
    expect(found(`у ${title}`), title).toEqual([[...both].sort()]);
    expect(found(`посилання на ${title}`), title).toEqual([both.map((path) => `${path}.md`).sort()]);
  }
});

test("what is looked for as words, too: the conditions' own words, next to each other", () => {
  expect(literalQuery(read("змінене вчора"))).toBe('"змінене вчора"');
  expect(literalQuery(read("кава, змінена вчора, у «Клієнти»"))).toBe('кава "змінена вчора" "у Клієнти"');
  expect(literalQuery(read("кава"))).toBeNull();
  // A path with something after it may be no path at all.
  expect(literalQuery(read("Клієнти/кава"))).toBe('"Клієнти/кава');
  expect(literalQuery(read("and/or"))).toBe('"and/or');
  expect(literalQuery(read("Клієнти/"))).toBeNull();
  expect(literalQuery(read("Клієнти/ змінене вчора"))).toBe('"змінене вчора"');
});
