import { expect, test } from "vitest";
import { made, moved, opened, readUsed, usedOften, usedScores, type UsedPages } from "./usedPages";

const NOW = Date.UTC(2026, 11, 22);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test("the pages opened most lately come first, once they were opened a few times", () => {
  const used: UsedPages = {
    "Once.md": [1, NOW],
    "Daily.md": [30, NOW - 3 * HOUR],
    "Today.md": [4, NOW - 60_000],
    "Old.md": [60, NOW - 30 * DAY],
    "Week.md": [40, NOW - 3 * DAY],
  };
  // 30 × 2, 40 × 0.5, 4 × 4, 60 × 0.25.
  expect(usedOften(used, NOW)).toEqual(["Daily.md", "Week.md", "Today.md", "Old.md"]);
  expect(usedScores(used, NOW).get("Once.md")).toBe(4);
});

test("opening a page counts it, and changes nothing else", () => {
  const used: UsedPages = { "A.md": [1, 5] };
  const next = opened(opened(used, "A.md", 10), "B.md", 11);
  expect(next).toEqual({ "A.md": [2, 10], "B.md": [1, 11] });
  expect(used).toEqual({ "A.md": [1, 5] });
});

test("a page that is renamed or moved keeps its count", () => {
  const used: UsedPages = { "Old/A.md": [3, 5], "B.md": [1, 5] };
  expect(moved(used, (page) => page.replace("Old/", "New/"))).toEqual({ "New/A.md": [3, 5], "B.md": [1, 5] });
});

test("a page takes no count of one that was there before it", () => {
  const used: UsedPages = { "A.md": [6, 5], "Gone.md": [1, 3] };
  const rename = (page: string) => (page === "A.md" ? "Gone.md" : page);
  expect(moved(used, rename)).toEqual({ "Gone.md": [6, 5] });
  expect(moved({ "Gone.md": [1, 3], "A.md": [6, 5] }, rename)).toEqual({ "Gone.md": [6, 5] });
  expect(made(used, "Gone.md", 9)).toEqual({ "A.md": [6, 5], "Gone.md": [1, 9] });
});

test("the ones used least go when there are many", () => {
  let used: UsedPages = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`${i}.md`, [i + 1, NOW - DAY * 30] as const]));
  used = opened(used, "New.md", NOW);
  expect(Object.keys(used)).toHaveLength(500);
  expect(used["New.md"]).toEqual([1, NOW]);
  expect(used["599.md"]).toEqual([600, NOW - DAY * 30]);
  expect(used["0.md"]).toBeUndefined();
});

test("what can't be read is no use at all, and stops nothing", () => {
  for (const text of [null, "", "{", "[1]", "3", "null"]) expect(readUsed(text)).toEqual({});
  expect(readUsed('{"A.md":[2,5],"B.md":"x","C.md":[1],"D.md":[1,null]}')).toEqual({ "A.md": [2, 5] });
});
