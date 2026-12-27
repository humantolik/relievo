// Which piece of a page is which, before and after an edit: its blocks
// (keptSource.ts) and its lines (markdownFile.ts).

/** Up to how many pairs `align` compares one by one. */
const ALIGNED_ONE_BY_ONE = 1_000_000;

/**
 * Which of `was` each of `now` is, by `same`: the longest run of them that kept
 * its order. -1: none.
 */
export function align<T, U>(now: readonly T[], was: readonly U[], same: (a: T, b: U) => boolean): number[] {
  const found = now.map(() => -1);
  let start = 0;
  while (start < now.length && start < was.length && same(now[start], was[start])) found[start] = start++;
  let end = 0;
  while (end < now.length - start && end < was.length - start && same(now[now.length - 1 - end], was[was.length - 1 - end])) {
    end++;
    found[now.length - end] = was.length - end;
  }
  const [n, m] = [now.length - start - end, was.length - start - end];
  if (n === 0 || m === 0 || n * m > ALIGNED_ONE_BY_ONE) return found;
  const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = same(now[start + i], was[start + j]) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (same(now[start + i], was[start + j])) found[start + i++] = start + j++;
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return found;
}

/** The same for the blocks or lines of a page, which may be thousands: between what
 * stands once on both sides and kept its order, only the rest is compared one by one. */
export function alignKeys(now: readonly string[], was: readonly string[]): number[] {
  const found = align(now, was, (a, b) => a === b);
  const left = now.map((_, i) => i).filter((i) => found[i] < 0);
  const taken = new Set(found);
  const free = was.map((_, j) => j).filter((j) => !taken.has(j));
  if (left.length * free.length <= ALIGNED_ONE_BY_ONE) return found;
  const once = (keys: readonly string[], places: readonly number[]) => {
    const at = new Map<string, number>();
    for (const i of places) at.set(keys[i], at.has(keys[i]) ? -1 : i);
    return at;
  };
  const [here, there] = [once(now, left), once(was, free)];
  // The longest run of them in order: `best[n]` ends the best one of n + 1.
  const pairs = left.flatMap((i): [number, number][] => {
    const j = here.get(now[i]) === i ? (there.get(now[i]) ?? -1) : -1;
    return j < 0 ? [] : [[i, j]];
  });
  const best: number[] = [];
  const before = pairs.map(() => -1);
  pairs.forEach(([, j], p) => {
    let [low, high] = [0, best.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[best[middle]][1] < j) low = middle + 1;
      else high = middle;
    }
    before[p] = low > 0 ? best[low - 1] : -1;
    best[low] = p;
  });
  const anchors: [number, number][] = [];
  for (let p = best.at(-1) ?? -1; p >= 0; p = before[p]) anchors.unshift(pairs[p]);
  if (anchors.length === 0) return found;
  let [i, j] = [left[0], free[0]];
  for (const [toI, toJ] of [...anchors, [left.at(-1)! + 1, free.at(-1)! + 1]]) {
    const start = j;
    alignKeys(now.slice(i, toI), was.slice(j, toJ)).forEach((of, k) => (found[i + k] = of < 0 ? -1 : start + of));
    if (toI <= left.at(-1)!) found[toI] = toJ;
    [i, j] = [toI + 1, toJ + 1];
  }
  return found;
}
