// The difference between two versions of a page, line by line, whole: every line
// of both, so what a person says yes to is all there. And the pieces of it, each
// of which they can take or leave (pieces.ts).
//
// - Lines are matched by how they look (`lookOf`): a line that differs only in what
//   nobody sees (its line end, spaces at its end, characters that don't show, the
//   form its letters are written in) is told as `alike`, so that one changed digit
//   isn't lost among three hundred lines whose ends changed.
// - Lines that are there once in both hold the rest in place (patience diff);
//   between them, Myers' algorithm finds the shortest way. So a page changed in a
//   thousand places is still told place by place.
// - Inside a changed line, `spans` says which part of it changed.

import { withoutHidden } from "./characters";

/** One line of the difference. Its text is without the `\n`, and with
 * everything else: a `\r` before it, spaces at its end. */
export interface DiffLine {
  kind: "same" | "removed" | "added";
  text: string;
  /** Its number, from 1, in the version before and in the one after. */
  before?: number;
  after?: number;
  /** The version's last line, with no `\n` at its end. */
  unended?: true;
  /** Removed or added: the line next to it in the other version looks just the
   * same. */
  alike?: true;
  /** Removed or added, where part of the line stays: what changed in it, from and
   * to, in characters of `text`. */
  spans?: [from: number, to: number][];
}

/** A line of one version that is one of the other's: by its place in each. */
type Pair = [a: number, b: number];

/** The most differences looked for between two places that hold. Past it, all
 * between them is told as removed, then added. */
const MOST = 1000;

/** How much looking one difference may cost, in steps of `myers` (some 20 million a
 * second): texts can be made to need very many. What is left is told more coarsely. */
interface Effort {
  left: number;
}
const effort = (): Effort => ({ left: 10_000_000 });

/** The longest common run of `a` and `b` in [a0, a1) and [b0, b1), as pairs in
 * order (Myers); null past `most` differences. */
function myers(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number, most: number): Pair[] | null {
  const [n, m] = [a1 - a0, b1 - b0];
  const v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  for (let d = 0; d <= Math.min(n + m, most); d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
      let x = down ? (v.get(k + 1) ?? 0) : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) return back(trace, n, m).map(([x, y]) => [a0 + x, b0 + y]);
    }
  }
  return null;
}

/** The pairs on the way Myers found, from its trace. */
function back(trace: readonly Map<number, number>[], n: number, m: number): Pair[] {
  const pairs: Pair[] = [];
  let [x, y] = [n, m];
  for (let d = trace.length - 1; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = v.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) pairs.push([--x, --y]);
    if (down) y--;
    else x--;
  }
  while (x > 0 && y > 0) pairs.push([--x, --y]);
  return pairs.reverse();
}

/** Which items of `a` are which of `b`, in order, by equal texts. */
function matched(a: readonly string[], b: readonly string[], effort: Effort): Pair[] {
  const pairs: Pair[] = [];
  // (Each round goes over what is left once; texts made to need very many rounds
  // are told more coarsely.)
  let work = 30 * (a.length + b.length) + 1000;
  const todo: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (todo.length > 0) {
    let [a0, a1, b0, b1] = todo.pop()!;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs.push([a0++, b0++]);
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) pairs.push([--a1, --b1]);
    if (a0 === a1 || b0 === b1) continue;
    work -= a1 - a0 + b1 - b0;
    if (work < 0) continue;
    const holds = onceInBoth(a, b, a0, a1, b0, b1);
    if (holds.length === 0) {
      const most = Math.min(MOST, a1 - a0 + b1 - b0);
      if (effort.left > 0) for (const pair of myers(a, b, a0, a1, b0, b1, most) ?? []) pairs.push(pair);
      effort.left -= (most * most) / 2;
      continue;
    }
    let [fromA, fromB] = [a0, b0];
    for (const [x, y] of holds) {
      pairs.push([x, y]);
      todo.push([fromA, x, fromB, y]);
      [fromA, fromB] = [x + 1, y + 1];
    }
    todo.push([fromA, a1, fromB, b1]);
  }
  return pairs.sort((p, q) => p[0] - q[0]);
}

/** The items that are there once in both ranges, as many as keep their order. */
function onceInBoth(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): Pair[] {
  const once = (list: readonly string[], from: number, to: number) => {
    const at = new Map<string, number>();
    for (let i = from; i < to; i++) at.set(list[i], at.has(list[i]) ? -1 : i);
    return at;
  };
  const inB = once(b, b0, b1);
  const both: Pair[] = [];
  for (const [text, x] of once(a, a0, a1)) {
    const y = inB.get(text) ?? -1;
    // (A blank line holds nothing in place.)
    if (x >= 0 && y >= 0 && text !== "") both.push([x, y]);
  }
  both.sort((p, q) => p[0] - q[0]);
  // The longest run with rising places in `b`.
  const [ends, before]: [number[], number[]] = [[], []];
  both.forEach(([, y], i) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (both[ends[mid]][1] < y) low = mid + 1;
      else high = mid;
    }
    before[i] = low > 0 ? ends[low - 1] : -1;
    ends[low] = i;
  });
  const run: Pair[] = [];
  for (let i = ends.length > 0 ? ends[ends.length - 1] : -1; i >= 0; i = before[i]) run.push(both[i]);
  return run.reverse();
}

/** A text's lines, each with its `\n`, so a last line without one differs from
 * one with it. */
export const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** A line as it looks: without its end and the spaces before that, without what
 * doesn't show, every space the ordinary one, and letters in one form. */
const lookOf = (line: string) => withoutHidden(line.trimEnd()).trimEnd().normalize("NFC");

/** Every line of `before` and `after`, in order: kept, removed or added. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const [a, b] = [linesOf(before), linesOf(after)];
  const out: DiffLine[] = [];
  const line = (kind: DiffLine["kind"], x: number, y: number): DiffLine => {
    const text = kind === "added" ? b[y] : a[x];
    const ended = text.endsWith("\n");
    return {
      kind,
      text: ended ? text.slice(0, -1) : text,
      ...(kind === "added" ? {} : { before: x + 1 }),
      ...(kind === "removed" ? {} : { after: y + 1 }),
      ...(ended ? {} : { unended: true as const }),
    };
  };
  let [x, y] = [0, 0];
  const inside = effort();
  const changed = (toX: number, toY: number) => {
    const [removed, added] = [a.slice(x, toX).map((_, i) => line("removed", x + i, 0)), b.slice(y, toY).map((_, i) => line("added", 0, y + i))];
    // Lines next to each other are one line changed.
    if (removed.length === added.length) {
      removed.forEach((was, i) => {
        // (A line's end is no part of what it says.)
        const [one, other] = [was.text, added[i].text].map((text) => text.replace(/\r$/, ""));
        const spans = spansOf(one, other, inside);
        if (spans) [was.spans, added[i].spans] = spans;
      });
    }
    // (One by one: a function takes only so many arguments, and a page may change in
    // hundreds of thousands of lines.)
    for (const line of removed) out.push(line);
    for (const line of added) out.push(line);
  };
  const [looksA, looksB] = [a.map(lookOf), b.map(lookOf)];
  for (const [toX, toY] of [...matched(looksA, looksB, effort()), [a.length, b.length] as Pair]) {
    changed(toX, toY);
    [x, y] = [toX + 1, toY + 1];
    if (toX === a.length) break;
    if (a[toX] === b[toY]) out.push(line("same", toX, toY));
    else out.push({ ...line("removed", toX, 0), alike: true }, { ...line("added", 0, toY), alike: true });
  }
  return out;
}

/** What changed inside a line, in each of its versions, by words and signs; null
 * when less than a third of it stays. */
export function spansOf(was: string, is: string, effort: Effort = { left: 1_000_000 }): [removed: [number, number][], added: [number, number][]] | null {
  const words = (text: string) => text.match(/[\p{L}\p{N}\p{M}]+|\s+|[^\p{L}\p{N}\p{M}\s]/gu) ?? [];
  const [a, b] = [words(was), words(is)];
  if (a.length + b.length > 4000) return null;
  const pairs = matched(a, b, effort);
  const kept = pairs.reduce((sum, [x]) => sum + (/\s/.test(a[x]) ? 0 : a[x].length), 0);
  const all = Math.max(...[a, b].map((list) => list.reduce((sum, word) => sum + (/\s/.test(word) ? 0 : word.length), 0)));
  if (kept * 3 < all || kept === 0) return null;
  const spans = (list: readonly string[], stays: ReadonlySet<number>) => {
    const out: [number, number][] = [];
    let at = 0;
    list.forEach((word, i) => {
      if (!stays.has(i)) {
        const last = out[out.length - 1];
        if (last && last[1] === at) last[1] += word.length;
        else out.push([at, at + word.length]);
      }
      at += word.length;
    });
    return out;
  };
  return [spans(a, new Set(pairs.map(([x]) => x))), spans(b, new Set(pairs.map(([, y]) => y)))];
}
