import { describe, expect, test } from "vitest";
import { photoRows, photoShares, tileShape, UNKNOWN_SHAPE } from "./photoRows";

/** mulberry32: a seeded random number whose low bits are random too (.claude/rules/process.md). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WANTED = 3.85;
const LANDSCAPE = 1.5;
const alike = (n: number, shape = LANDSCAPE) => Array.from({ length: n }, () => shape);
const cost = (shapes: number[], rows: number[]) => {
  let at = 0;
  return rows.reduce((all, n) => all + Math.log(shapes.slice(at, (at += n)).reduce((a, b) => a + b, 0) / WANTED) ** 2, 0);
};
/** Every way to break `n` photos into rows. */
const allRows = (n: number): number[][] => (n === 0 ? [[]] : Array.from({ length: n }, (_, i) => i + 1).flatMap((first) => allRows(n - first).map((rest) => [first, ...rest])));

describe("the rows of a photo grid", () => {
  test.each([
    [1, [1]],
    [2, [2]],
    [3, [3]],
    [4, [2, 2]],
    [5, [3, 2]],
    [6, [3, 3]],
    [8, [3, 3, 2]],
  ])("%i photos taken alike stand as %j", (n, rows) => {
    expect(photoRows(alike(n), WANTED).sort()).toEqual([...rows].sort());
  });

  test("no photo, no row", () => expect(photoRows([], WANTED)).toEqual([]));

  test("are the best there are, whatever the photos: no other breaks come nearer to the wanted height", () => {
    const rnd = random(20261223);
    for (let run = 0; run < 400; run++) {
      const shapes = Array.from({ length: 1 + Math.floor(rnd() * 9) }, () => tileShape(0.3 + rnd() * rnd() * 4));
      const rows = photoRows(shapes, WANTED);
      expect(rows.reduce((a, b) => a + b, 0)).toBe(shapes.length);
      const least = Math.min(...allRows(shapes.length).map((other) => cost(shapes, other)));
      expect(cost(shapes, rows)).toBeCloseTo(least, 6);
    }
  });

  test("each is filled, and its photos are equally tall", () => {
    const rnd = random(7);
    for (let run = 0; run < 200; run++) {
      const shapes = Array.from({ length: 2 + Math.floor(rnd() * 30) }, () => 0.5 + rnd() * 2);
      const shares = photoShares(shapes, WANTED);
      for (let at = 0; at < shares.length; at += shares[at].inRow) {
        const row = shares.slice(at, at + shares[at].inRow);
        const filled = row.reduce((all, { of, before }) => all + of + 2 * before, 0);
        expect(filled).toBeCloseTo(1, 6);
        const heights = row.map(({ of }, i) => of / shapes[at + i]);
        for (const height of heights) expect(height).toBeCloseTo(heights[0], 6);
        // Never a sliver, never a wall.
        if (shares.length > row.length) expect(heights[0]).toBeGreaterThan(0.1);
        if (shares.length > row.length) expect(heights[0]).toBeLessThan(1.05);
      }
    }
  });

  test("a tall photo alone is three quarters as tall as the grid is wide, in its middle", () => {
    const [only] = photoShares([2 / 3], WANTED);
    expect(only.of / (2 / 3)).toBeCloseTo(0.75, 6);
    expect(only.before).toBeCloseTo((1 - only.of) / 2, 6);
  });

  test("a thousand photos are no work", () => {
    const shapes = Array.from({ length: 5000 }, (_, i) => 0.6 + (i % 7) / 4);
    const start = performance.now();
    photoRows(shapes, WANTED);
    expect(performance.now() - start).toBeLessThan(200);
  });

  test("a picture whose proportions say nothing has a photo's", () => {
    for (const none of [undefined, 0, NaN, Infinity]) expect(tileShape(none)).toBe(UNKNOWN_SHAPE);
    expect([tileShape(100), tileShape(0.01), tileShape(1.2)]).toEqual([6, 0.25, 1.2]);
  });
});
