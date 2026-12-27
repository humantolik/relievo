import { expect, test } from "vitest";
import { lineDiff } from "./lineDiff";

/** The difference as `diff` would print it, and both texts put together again. */
const shown = (before: string, after: string) => lineDiff(before, after).map((l) => `${{ same: " ", removed: "-", added: "+" }[l.kind]}${l.text}${l.unended ? "∅" : ""}`);
const put = (before: string, after: string, side: "before" | "after") =>
  lineDiff(before, after)
    .filter((l) => l[side] !== undefined)
    .map((l) => l.text + (l.unended ? "" : "\n"))
    .join("");

test("every line of both versions is there, with its numbers", () => {
  expect(shown("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual([" a", "-b", "+B", " c", "+d"]);
  expect(lineDiff("a\nb\n", "a\nx\nb\n")).toEqual([
    { kind: "same", text: "a", before: 1, after: 1 },
    { kind: "added", text: "x", after: 2 },
    { kind: "same", text: "b", before: 2, after: 3 },
  ]);
});

test("a change of line ends, of spaces at a line's end or of the last line's break shows", () => {
  expect(shown("a\r\nb\r\n", "a\nb\n")).toEqual(["-a\r", "+a", "-b\r", "+b"]);
  expect(shown("a \n", "a\n")).toEqual(["-a ", "+a"]);
  expect(shown("a\nb", "a\nb\n")).toEqual([" a", "-b∅", "+b"]);
  expect(shown("", "")).toEqual([]);
  expect(shown("", "\n")).toEqual(["+"]);
});

test("a page that changes in hundreds of thousands of lines is told, not failed on", () => {
  const [before, after] = ["x\n".repeat(400_000), "y\n".repeat(400_000)];
  expect(put(before, after, "after")).toBe(after);
});

test("texts made to need very many steps are told coarsely, in a moment", () => {
  const next = random(7);
  const noise = (n: number, sep: string) => Array.from({ length: n }, () => (next() < 0.5 ? "a" : "b")).join(sep);
  const page = () => Array.from({ length: 250 }, (_, i) => `once ${i}\n${noise(1500, "\n")}\n`).join("");
  const [before, after] = [page(), page()];
  const from = Date.now();
  expect(put(before, after, "after")).toBe(after);
  expect(Date.now() - from).toBeLessThan(2500);
});

/** mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("both versions can be put together again from it, whatever they are", () => {
  const next = random(20261222);
  const lines = ["a", "b", "c", "", "  ", "x\r", "котик"];
  const text = () => {
    const body = Array.from({ length: Math.floor(next() * 12) }, () => lines[Math.floor(next() * lines.length)]).join("\n");
    return next() < 0.5 ? body : `${body}\n`;
  };
  for (let i = 0; i < 2000; i++) {
    const [before, after] = [text(), text()];
    expect(put(before, after, "before"), JSON.stringify([before, after])).toBe(before);
    expect(put(before, after, "after"), JSON.stringify([before, after])).toBe(after);
  }
  // Past what is worth matching line by line.
  const [long, other] = [Array.from({ length: 3000 }, (_, i) => `a${i}\n`).join(""), Array.from({ length: 3000 }, (_, i) => `b${i}\n`).join("")];
  expect(put(long, other, "before")).toBe(long);
  expect(put(long, other, "after")).toBe(other);
});
