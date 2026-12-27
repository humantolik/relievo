// Which photos of a grid stand in a row together, so that every photo keeps its
// proportions, a row's photos are equally tall, and every row is as wide as the
// grid, the last one too.
//
// A row's height is the grid's width over the sum of its photos' proportions
// (width / height), so the only choice is where the rows break. They are broken
// where the heights come nearest to the wanted one over all rows together, the
// way a paragraph's lines are broken in TeX and rows in react-photo-album (MIT,
// Igor Danchenko, src/layouts/rows.ts: the shortest path through the breaks);
// filling row by row leaves a last one with a hole or a giant in it. Nothing here
// is measured in pixels: the same photos have the same rows on a screen and on
// paper.

/** What a photo's proportions count as at the most and at the least: a strip has a
 * tile of its own that it doesn't fill. */
export const NARROWEST = 0.25;
export const WIDEST = 6;

/** The proportions of a photo that isn't known yet, or has none (a name, a link's card). */
export const UNKNOWN_SHAPE = 1.5;

export const tileShape = (shape: number | undefined): number =>
  shape !== undefined && shape > 0 && Number.isFinite(shape) ? Math.min(WIDEST, Math.max(NARROWEST, shape)) : UNKNOWN_SHAPE;

/**
 * How many of the photos with these proportions stand in each row, in order.
 * `wanted`: the sum of proportions a row should come near to (3.85: a row about a
 * quarter as tall as the grid is wide).
 */
export function photoRows(shapes: readonly number[], wanted: number): number[] {
  const n = shapes.length;
  /** The least cost of the first `i` photos, and how many stand in their last row. */
  const best = [0, ...shapes.map(() => Infinity)];
  const lastRow = [0, ...shapes.map(() => 0)];
  for (let end = 1; end <= n; end++) {
    let sum = 0;
    for (let start = end - 1; start >= 0; start--) {
      sum += shapes[start];
      // A row twice as low as wanted is as far off as one twice as tall.
      const cost = best[start] + Math.log(sum / wanted) ** 2;
      if (cost < best[end] - 1e-9) [best[end], lastRow[end]] = [cost, end - start];
      if (sum > wanted * 4) break;
    }
  }
  const rows: number[] = [];
  for (let end = n; end > 0; end -= lastRow[end]) rows.unshift(lastRow[end]);
  return rows;
}

/** One photo's place in its row. */
export interface Share {
  /** How many photos its row has. */
  inRow: number;
  /** Its part of the row's width, without the gaps. */
  of: number;
  /** The part of the row left free before it: only where one row isn't filled. */
  before: number;
}

/** The least a row's proportions add up to when it is the only one: a grid of one
 * tall photo isn't as tall as that photo as wide as the page. */
const LONE_ROW = 4 / 3;

/** Every photo's part of its row, in order. */
export function photoShares(shapes: readonly number[], wanted: number): Share[] {
  const rows = photoRows(shapes, wanted);
  let at = 0;
  return rows.flatMap((inRow) => {
    const row = shapes.slice(at, (at += inRow));
    const sum = row.reduce((a, b) => a + b, 0);
    const whole = rows.length === 1 ? Math.max(sum, LONE_ROW) : sum;
    return row.map((shape, i) => ({ inRow, of: shape / whole, before: i === 0 ? (1 - sum / whole) / 2 : 0 }));
  });
}
