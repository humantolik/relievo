import { describe, expect, test } from "vitest";
import { substringSet } from "./substringSearch";

const naive = (needles: readonly string[], text: string) => needles.some((n) => text.includes(n));

describe("substringSet answers what includes() answers", () => {
  test("a few cases by hand", () => {
    const set = substringSet(["he", "she", "his", "hers"]);
    expect(set.foundIn("ushers")).toBe(true);
    expect(set.foundIn("ahishers")).toBe(true);
    expect(set.foundIn("h")).toBe(false);
    expect(set.foundIn("")).toBe(false);
    // A needle that is only found through a fail link.
    expect(substringSet(["abcd", "bce"]).foundIn("abce")).toBe(true);
    expect(substringSet(["aab"]).foundIn("aaab")).toBe(true);
    expect(substringSet([]).foundIn("anything")).toBe(false);
    expect(substringSet([""]).foundIn("")).toBe(true);
    // Every one it holds, those inside or at the end of another too.
    expect([...set.allIn("ushers")].sort()).toEqual(["he", "hers", "she"]);
    expect([...substringSet(["", "a"]).allIn("b")]).toEqual([""]);
    // Code units, as includes() matches: half of a surrogate pair counts.
    expect(substringSet(["\ud83d"]).foundIn("\u{1F600}")).toBe(true);
    expect(substringSet(["\u00e9"]).foundIn("e\u0301")).toBe(false);
  });

  test("random needles and texts, against includes()", () => {
    // mulberry32: an LCG's low bits repeat too soon for rnd(2).
    let seed = 1;
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    // Few letters, so needles overlap and share prefixes and suffixes.
    const alphabet = ["a", "b", "c", "\u00e9", "e\u0301", "\u{1F600}", " ", "%"];
    const word = (letters: number, max: number) => Array.from({ length: rnd(max) + 1 }, () => alphabet[rnd(letters)]).join("");
    let differ = 0;
    let found = 0;
    let texts = 0;
    for (let round = 0; round < 4000; round++) {
      const letters = round % 2 === 0 ? 2 : alphabet.length;
      const needles = Array.from({ length: rnd(4) + 1 }, () => word(letters, 6));
      const set = substringSet(needles);
      for (let t = 0; t < 10; t++) {
        // Pieces of the needles and some letters: near misses, needles that
        // end inside another, overlapping starts.
        const text = Array.from({ length: rnd(4) + 1 }, () => {
          const needle = needles[rnd(needles.length)];
          return rnd(3) === 0 ? word(letters, 3) : needle.slice(rnd(needle.length), rnd(needle.length + 1) + 1);
        }).join("");
        const want = naive(needles, text);
        if (set.foundIn(text) !== want) differ++;
        if ([...set.allIn(text)].sort().join("|") !== [...new Set(needles.filter((n) => text.includes(n)))].sort().join("|")) differ++;
        if (want) found++;
        texts++;
      }
    }
    expect(differ).toBe(0);
    // Both answers came up often.
    expect(found).toBeGreaterThan(texts / 5);
    expect(found).toBeLessThan((texts * 4) / 5);
  });
});
