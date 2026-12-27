import { expect, test } from "vitest";
import { lineDiff, linesOf } from "./lineDiff";
import { chosenText, piecesOf } from "./pieces";

const pieces = (before: string, after: string) => piecesOf(lineDiff(before, after)).map(({ before, after, alike }) => [...before, ...after, ...(alike ? ["alike"] : [])]);

test("lines next to each other are pieces of their own as long as each stays recognizable", () => {
  expect(pieces("- one thing\n- two things\n", "- one thing more\n- two other things\n")).toEqual([[0, 1, 0, 1], [1, 2, 1, 2]]);
  expect(pieces("| Ann | 5 |\n| Bob | 6 |\n", "| Ann | 7 |\n| Bob | 8 |\n")).toEqual([[0, 1, 0, 1], [1, 2, 1, 2]]);
  // Written anew, or put in: one.
  expect(pieces("Alpha.\nBeta.\n", "Something else.\nAltogether new.\n")).toEqual([[0, 2, 0, 2]]);
  expect(pieces("a\nb\n", "a\nx\n\ny\nb\n")).toEqual([[1, 1, 1, 4]]);
});

test("what nobody sees is never in one piece with what shows", () => {
  expect(pieces("a\nb\nc\n", "a \nB2\nc\r\n")).toEqual([[0, 1, 0, 1, "alike"], [1, 2, 1, 2], [2, 3, 2, 3, "alike"]]);
});

test("a last line without its end takes what comes after it along", () => {
  expect(pieces("a\nx\nb", "a \nx\nb\nc\n")).toEqual([[0, 1, 0, 1, "alike"], [2, 3, 2, 4]]);
  expect(chosenText("a\nx\nb", "a \nx\nb\nc\n", piecesOf(lineDiff("a\nx\nb", "a \nx\nb\nc\n")), [1])).toBe("a\nx\nb\nc\n");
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

test("of any two texts: none taken is the one before, all taken the one after, and each piece is its own", () => {
  const next = random(20261222);
  const words = ["a", "b b b", "b b c", "", " ", "x\r", "x", "- item one", "- item two", "caf\u00e9", "cafe\u0301"];
  const text = () => Array.from({ length: Math.floor(next() * 14) }, () => words[Math.floor(next() * words.length)]).join("\n") + (next() < 0.5 ? "\n" : "");
  for (let i = 0; i < 4000; i++) {
    const [before, after] = [text(), text()];
    const cut = piecesOf(lineDiff(before, after));
    const all = cut.map((_, i) => i);
    const said = JSON.stringify([before, after]);
    expect(chosenText(before, after, cut, []), said).toBe(before);
    expect(chosenText(before, after, cut, all), said).toBe(after);
    // Any choice is made of whole lines of the two, in order; taking one more changes
    // that piece's lines alone.
    const taken = all.filter(() => next() < 0.5);
    const chosen = chosenText(before, after, cut, taken);
    expect(chosen, said).not.toBeNull();
    const expected = linesOf(before);
    for (const i of [...taken].reverse()) expected.splice(cut[i].before[0], cut[i].before[1] - cut[i].before[0], ...linesOf(after).slice(...cut[i].after));
    expect(chosen, said).toBe(expected.join(""));
  }
});

test("pieces that aren't the difference between the two make nothing", () => {
  const [before, after] = ["a\nb\nc\n", "a\nX\nc\nd\n"];
  const piece = (b0: number, b1: number, a0: number, a1: number) => ({ before: [b0, b1] as [number, number], after: [a0, a1] as [number, number] });
  const right = [piece(1, 2, 1, 2), piece(3, 3, 3, 4)];
  expect(chosenText(before, after, right, [0])).toBe("a\nX\nc\n");
  for (const [wrong, taken] of [[[right[0]], [0]], [[right[1], right[0]], [0]], [right, [2]], [right, [0, 0]], [[piece(0, 9, 0, 9)], [0]], [[piece(1, 2, 1, 2), piece(2, 2, 2, 2), piece(3, 3, 3, 4)], [0]]] as const) {
    expect(chosenText(before, after, wrong, taken)).toBeNull();
  }
});
