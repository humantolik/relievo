import { describe, expect, test } from "vitest";
import { findHeading, headingKey, headingParts, type PageHeading } from "./headings";

describe("headingKey: as Obsidian compares headings", () => {
  test.each([
    ["My Goals", "my goals"],
    ["  My   Goals ", "my goals"],
    ["My: Goals?", "my goals"],
    ["**Bold** goal", "bold goal"],
    ["[[Target|x]] here", "target x here"],
    ["Цілі: 2026", "цілі 2026"],
    // Not punctuation to Obsidian.
    ["a_b-c'd", "a_b-c'd"],
  ])("%s", (text, key) => {
    expect(headingKey(text)).toBe(key);
  });
});

describe("headingParts: what a fragment names", () => {
  const md = { kind: "markdown", href: "x" } as const;
  const wiki = { kind: "wikilink", source: "[[x]]" } as const;

  test.each<[string, string[]]>([
    ["My%20Goals", ["My Goals"]],
    ["My Goals", ["My Goals"]],
    ["%D0%A6%D1%96%D0%BB%D1%96", ["Цілі"]],
    ["Part#Goals", ["Part", "Goals"]],
    ["", []],
    ["^block", []],
    ["%5Eblock", []],
    // decodeURI leaves it encoded, and it stays one name.
    ["a%23b", ["a%23b"]],
    // A broken escape is taken as written.
    ["100%", ["100%"]],
  ])("of a Markdown link: %s", (fragment, parts) => {
    expect(headingParts(md, fragment)).toEqual(parts);
  });

  test("a wikilink's isn't decoded", () => {
    expect(headingParts(wiki, "My%20Goals")).toEqual(["My%20Goals"]);
    expect(headingParts(wiki, "Part#Goals")).toEqual(["Part", "Goals"]);
    expect(headingParts(wiki, "^block")).toEqual([]);
  });
});

describe("findHeading", () => {
  const h = (level: number, ...texts: string[]): PageHeading => ({ level, texts });
  const page = [h(1, "Intro"), h(2, "Goals"), h(1, "Part"), h(2, "Goals"), h(3, "Deep"), h(2, "Again: Part")];

  test.each<[string, string[], number]>([
    ["the first of a name", ["Goals"], 1],
    ["in another letter case, without its punctuation", ["again part"], 5],
    ["under another: the one under it", ["Part", "Goals"], 3],
    ["two levels down", ["Part", "Deep"], 4],
    ["three parts", ["Part", "Goals", "Deep"], 4],
    ["a part that isn't deeper isn't found", ["Goals", "Part"], -1],
    ["no such heading", ["Nothing"], -1],
    ["nothing asked", [], -1],
  ])("%s", (_, parts, index) => {
    expect(findHeading(page, parts)).toBe(index);
  });

  test("by any of its texts: as shown or as written", () => {
    expect(findHeading([h(2, "x y", "_x_ y")], ["_x_ y"])).toBe(0);
    expect(findHeading([h(2, "x y", "_x_ y")], ["x y"])).toBe(0);
  });

  test("a heading that doesn't match doesn't count as a level", () => {
    expect(findHeading([h(3, "Other"), h(2, "Goals")], ["Goals"])).toBe(1);
  });
});
