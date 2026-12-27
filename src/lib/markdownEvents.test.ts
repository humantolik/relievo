// A big page read in pieces (markdownEvents.ts) must read as stock micromark
// reads it whole: the same events, the same links. Judged on random pages full
// of syntax, cut every few characters, and on a page for each rule of where a
// cut may be. And the reading must not cost the square of the page
// (src/test/work.ts).
import { afterEach, describe, expect, test } from "vitest";
import type { Event } from "../editor/syntax/micromark";
import { workOf } from "../test/work";
import { findReferences, mapPath, planMoves, rewritePage } from "./linkRewrite";
import { indexOfPaths } from "./linkResolver";
import { eventPieces, PIECE_SIZES } from "./markdownEvents";

const SIZES = { ...PIECE_SIZES };
const WHOLE = { ...SIZES, whole: Infinity };
afterEach(() => void Object.assign(PIECE_SIZES, SIZES));

function withSizes<T>(sizes: typeof PIECE_SIZES, run: () => T): T {
  Object.assign(PIECE_SIZES, sizes);
  try {
    return run();
  } finally {
    Object.assign(PIECE_SIZES, SIZES);
  }
}

/** What two lists cut out of one, or a list ended by a cut, may differ in: the
 * containers themselves, spaces and line breaks, emphasis across parts, and
 * where an HTML or code block without its end ends. */
const MAY_DIFFER = /^(?:list|blockQuote|table(?:Head|Body)?$|gfmFootnoteDefinition$|lineEnding|line[PS]|hardBreakTrailing|whitespace|attention|emphasis|strong|strikethrough|data$)/;

function eventsOf(pieces: Iterable<{ at: number; events: Event[] }>): string[] {
  const out: string[] = [];
  for (const { at, events } of pieces) {
    for (const [kind, token] of events) {
      if (MAY_DIFFER.test(token.type)) continue;
      const end = token.type === "htmlFlow" || token.type === "codeFenced" ? "" : at + token.end.offset;
      out.push(`${kind} ${token.type} ${at + token.start.offset}-${end}`);
    }
  }
  return out;
}

/** mulberry32: an LCG's low bits repeat (.claude/rules/process.md). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// prettier-ignore
const INLINE = ["a b", " ", "  ", "*", "**", "_", "~~", "`", "``", "[", "]", "![", "[[Note]]", "![[a.png|2]]", "[[a$b]]", "[x](./a.md)", "[*e*](b.md)", "[t][ref]", "[ref]", "[t][Ref Two]", '![i](p.png "t")', "(", ")", "<", ">", '<a href="q.md">', "</a>", "<img src=a/b_c.png>", "<img src=a/b*c.png x=*>", "<script>", "</script>", "<!--", "-->", "$", "$x$", "$5", "\\", "\\`", "\\[", "&amp;", "&", "http://x.y/z_a", "www.a.b", "a@b.co", "[^1]", "![^1]", "[^no]", "^[", "|", "\\|", "!", "[ ]", "]]", "[[", "](", "](x.md)", "[a [b](c.md) d](e.md)", "\t", "é", "🙂", "\u00a0", "{", "-"];
// prettier-ignore
const STARTS = ["", "", "", "", "- ", "* ", "1. ", "2) ", "3. ", "> ", "> - ", "- > ", "  ", "    ", "\t", "# ", "- [ ] ", "- [x] ", "```", "```js", "~~~", "$$", "[ref]: ./r.md", "[Ref  two]: <r two.md> 'T'", "[^1]: ", "| a | b |", "| - | - |", "|", "| [x](t.md) | `c|` |", "<div>", "</div>", "<pre>", "</pre>", "<!--", "-->", "<script>", "</script>", "---", "===", "- - -", "   - ", "  - ", "-", "1.", ">", "<?php", "?>"];
const ENDS = ["\n", "\n", "\n", "\n", "\n\n", "\n\n", "\n\n\n", "\n \n", "  \n", "\\\n", "\r\n", "\r\n\r\n", "\n\t\n", "\r"];

/** A page full of syntax: mixed blocks, one long paragraph, a list, a table or one line. */
function randomPage(r: () => number): string {
  const pick = (list: readonly string[]) => list[Math.floor(r() * list.length)];
  const inline = () => Array.from({ length: Math.floor(r() * 8) }, () => (r() < 0.45 ? "word" + (r() < 0.6 ? " " : "") : pick(INLINE) + (r() < 0.4 ? " " : ""))).join("");
  const kind = Math.floor(r() * 5);
  let page = (r() < 0.03 ? "\uFEFF" : "") + (kind === 3 ? "| a | b |\n| - | :-: |\n" : "");
  for (let line = Math.floor(r() * 40); line >= 0; line--) {
    if (kind === 0) page += pick(STARTS) + inline() + pick(ENDS);
    else if (kind === 1) page += pick(["", "", "", "  ", "\t"]) + "w" + inline() + pick(["\n", "\n", "  \n", "\r\n"]);
    else if (kind === 2) page += pick(["- ", "- ", "- ", "* ", "2. ", "", "  ", "> "]) + inline() + pick(["\n", "\n", "\n", "\n\n"]);
    else if (kind === 3) page += "| " + inline() + pick([" |", " | c |", "", " | |"]) + (r() < 0.03 ? "\n\n" : "\n");
    else page += inline() + " ";
  }
  return page;
}

test("random pages cut every few characters read as when read whole", () => {
  let cuts = 0;
  for (let seed = 0; seed < 1500; seed++) {
    const r = random(seed);
    const page = randomPage(r);
    // (A table is cut only when its head is at most a quarter of a piece.)
    const size = 4 + Math.floor(r() * (r() < 0.5 ? 60 : 300));
    const small = { whole: 0, piece: size, part: 8 + Math.floor(r() * size), plain: Math.floor(r() * 20) };
    const whole = withSizes(WHOLE, () => ({ events: eventsOf(eventPieces(page)), references: findReferences(page) }));
    const cut = withSizes(small, () => {
      const pieces = [...eventPieces(page)];
      cuts += pieces.length - 1;
      return { events: eventsOf(pieces), references: findReferences(page) };
    });
    expect(cut, `seed ${seed}: ${JSON.stringify({ small, page })}`).toEqual(whole);
  }
  // It does cut, or the comparison says nothing.
  expect(cuts).toBeGreaterThan(1500);
}, 120_000);

describe("a cut is only where nothing above reaches past it", () => {
  const LINK = "[x](./A.md)";
  const text = "word ".repeat(12);
  const cases: Record<string, string> = {
    "a code fence with blank lines in it": `\`\`\`\n${text}\n\n${LINK}\n\n${text}\n\`\`\`\n\n${LINK}\n`,
    "a fence inside a list item ends with the item": `- \`\`\`\n  ${text}\n\n${LINK}\n`,
    "an HTML comment over blank lines": `<!-- ${text}\n\n${LINK}\n\n-->\n\n${LINK}\n`,
    "an HTML block that ends at a blank line": `<div>\n${text}\n\n${LINK}\n`,
    "indented code, after which 3. starts no list": `    ${text}\n\n3.     ${LINK}\n`,
    "a definition after the link that uses it": `[x][ref] ${text}\n\n${text}\n\n[ref]: ./A.md\n`,
    "a line that only looks like a definition when cut there": `${text}\n\n[ref]: ./A.md![[a|b]]\n| - | - |\n\n[ref] ${text}\n`,
    "a paragraph after a list, which 2. can't end": `- a\n# b\n${text}\n2. [ref]: ./A.md\n\n[ref] ${LINK}\n`,
    "a table's rows, and what follows the table": `| ${LINK} | b |\n| - | - |\n${`| ${text} | ${LINK} | c |\n`.repeat(4)}\n| ${LINK} |\n`,
    "what comes after a table is no row of it": `| a | b |\n| - | - |\n${`| ${LINK} | b |\n`.repeat(20)}| ${text} |\n\n\`a | ${LINK}\` b\n`,
    "a list with no blank lines, its numbers and marks changing": `- ${text}\n- ${LINK}\n7. ${LINK} ${text}\n* ${LINK}\n${LINK}\n`,
    "a code span over the lines of a long paragraph": `${text}\n${text} \`a\n${LINK} ${text}\n${LINK}\n${text} b\` ${LINK}\n${text}`,
    "a stray backtick, closed by nothing": `${text}\n${text} \` ${LINK}\n${text} \`\` ${LINK}\n${text}\n${LINK}`,
    "a link's text, address and title over the lines": `${text}\n[a ${text}\n${text} b](./A.md\n"t ${text}")\n${text} [a][ref\ntwo] ${text}\n\n[ref two]: ./B.md\n`,
    "a tag over the lines": `${text}\n${text} <a ${"x ".repeat(30)}\nhref="./A.md"> ${text}\n${LINK}`,
    "a tag micromark doesn't know, with emphasis marks in it": `${text} *a\n${text}\n<img src=a/b*c.png> ${text}\n${text}*`,
    "a wikilink with a $ after math that stays open": `${text} $a\n${text}\n${text} [[a$b]] ${LINK}\n${text}`,
    "a wikilink with an escaped ] and a $ after it": `${text} $a\n${text}\n${text} [[a\\]] b$c]] ${LINK}\n${text}`,
    "one line, with a wikilink that only closes far on": `${text}[[t](./A.md) ${text}${LINK} ${text}]] ${LINK}`,
    "a task's box, only at the start of its item": `- [x] ${"wordy end-of-the-line\n[x] ".repeat(6)}wordy\n\n[x]: ./A.md\n`,
    "a script left open in a paragraph hides the tags in a heading after it": `a <script> ${text}\n\n# ${text}\n\n# <img src="./A.md">\n\n${text} <img src="./B.md">\n`,
  };
  test.each(Object.entries(cases))("%s", (_, page) => {
    const read = () => ({ events: eventsOf(eventPieces(page)), references: findReferences(page) });
    const whole = withSizes(WHOLE, read);
    for (const piece of [8, 20, 40, 70, 100, 200, 400]) {
      expect(withSizes({ whole: 0, piece, part: 8, plain: 0 }, read), `cut from ${piece} characters on`).toEqual(whole);
    }
  });
});

// ---------------------------------------------------------------------------
// The cost

const LINE = "the notes plan for a client, a brief idea and a draft of the meeting";
const SHAPES: Record<string, (i: number) => string> = {
  "notes with lists": (i) => `## Part ${i}\n\n${LINE}\n\n- [it](./N${i}.md)\n- [[N${i}]]\n\n`,
  "one list": (i) => `- ${LINE} [it](./N${i}.md)\n`,
  "one paragraph": (i) => `${LINE} [[N${i}]]\n`,
  "one paragraph with hard breaks and emphasis": (i) => `**Ann** _12:4${i % 10}_ [${i}] ${LINE} _id${i % 7 === 0 ? ` [[N${i}]]` : ""}  \n`,
  "one line": (i) => `${LINE} [it](./N${i}.md) `,
  "a table": (i) => `${i === 0 ? "| a | b |\n| - | - |\n" : ""}| ${LINE} | [it](./N${i}.md) |\n`,
  "one HTML block": (i) => `${i === 0 ? "<div>\n" : ""}<p><a href="./N${i}.md">${LINE}</a></p>\n`,
  "definitions": (i) => `[a${i}]: ./N${i}.md\n\n[t][a${i}] ${LINE}\n\n`,
};
const shaped = (shape: string, count: number) => Array.from({ length: count }, (_, i) => SHAPES[shape](i)).join("");

describe("reading a page costs as much as it is long", () => {
  test.each(Object.keys(SHAPES))("%s", (shape) => {
    // From 100 KB to 400 KB: four times the page, and four times the work.
    const count = Math.ceil(100_000 / (shaped(shape, 50).length / 50));
    const [once, four] = [count, 4 * count].map((n) => workOf(() => expect(findReferences(shaped(shape, n)).length).toBeGreaterThan(n / 8)).elements);
    expect(four / once).toBeLessThan(6);
  }, 120_000);

  test("a page read in pieces keeps only one at a time", () => {
    for (const shape of ["notes with lists", "one list", "a table", "definitions"]) {
      const page = shaped(shape, 4000);
      const pieces = [...eventPieces(page)].map(({ events }) => events.length);
      expect(Math.max(...pieces), shape).toBeLessThan((3 * pieces.reduce((a, b) => a + b)) / (page.length / PIECE_SIZES.piece));
    }
  }, 120_000);
});

test("a move rewrites a big page's links as it does when the page is read whole", () => {
  const index = indexOfPaths(["Big.md", "Home.md", "N7.md", "Deep/Other.md"]);
  const moves = [
    { from: "Big.md", to: "Deep/Big.md" },
    { from: "N7.md", to: "Deep/Er/N7 new.md" },
  ];
  for (const shape of Object.keys(SHAPES)) {
    const page = shaped(shape, 1200);
    const plan = planMoves(index, moves);
    const cut = rewritePage(page, "Big.md", plan);
    expect(cut, shape).toEqual(withSizes(WHOLE, () => rewritePage(page, "Big.md", plan)));
    expect(cut.text, shape).not.toBe(page);
    expect(mapPath("Big.md", moves)).toBe("Deep/Big.md");
  }
}, 120_000);
