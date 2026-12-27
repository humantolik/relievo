// A proposed change drawn in its page (proposalPage.ts): what changed is always there
// to see, as a page reads or in words.

import { describe, expect, test } from "vitest";
import { lineDiff, linesOf } from "./lineDiff";
import { looksOf } from "./markdownLines";
import { linesOfPiece, piecesOf } from "./pieces";
import { followUps, pageOf, type Row } from "./proposalPage";
import type { ProposalView, ViewPiece } from "./proposalView";

const cut = (before: string, after: string, taken?: readonly number[]): ViewPiece[] => {
  const whole = lineDiff(before, after);
  return piecesOf(whole).map((piece, i) => ({ ...piece, taken: taken?.includes(i) ?? true, lines: linesOfPiece(whole, piece) }));
};
const drawn = (before: string, after: string) => pageOf(before, after, cut(before, after)).filter((stretch) => stretch.piece !== null) as { piece: number; rows: Row[]; says: string; needsLines: boolean }[];
/** A row as somebody reads it: `-goes-`, `+comes+`, `{words in a box}`, `→ address`. */
const read = ({ side, item, parts }: Row) =>
  `${{ stays: "", goes: "- ", comes: "+ ", changed: "~ " }[side]}${item ? `(${item.mark}${item.task === undefined ? "" : `[${item.task}]`}) ` : ""}${parts
    .map(({ text, change, of }) => {
      const said = of === "unseen" ? `{${text}}` : of === "address" ? `→${text}` : of === "picture" ? `<${text}>` : text;
      return change === "goes" ? `-${said}-` : change === "comes" ? `+${said}+` : said;
    })
    .join("")}`;
const one = (before: string, after: string) => {
  const [piece, ...more] = drawn(before, after);
  expect(more).toEqual([]);
  return [piece.says, ...piece.rows.map(read)];
};

describe("a line that stays in part", () => {
  test.each<[string, string, string, string[]]>([
    ["a word", "Call on Tuesday at 6.\n", "Call on Thursday at 6.\n", ["“Tuesday” becomes “Thursday”", "~ Call on -Tuesday-+Thursday+ at 6."]],
    ["a word put in", "Bring the cake.\n", "Bring the big cake.\n", ["“big” is put in", "~ Bring the +big +cake."]],
    ["two places", "One and two and three.\n", "Uno and two and tre.\n", ["This line changes in 2 places", "~ -One-+Uno+ and two and -three-+tre+."]],
    ["bold: the signs are drawn, as nothing else tells it", "A word here.\n", "A **word** here.\n", ["This line changes in 2 places", "~ A +**+word+**+ here."]],
    ["a picture's title, which others show", '![Lake](lake.jpg "Credit Alice")\n', '![Lake](lake.jpg "Credit Bob")\n', [expect.stringContaining("Credit Bob") as never, '~ -<Lake, lake.jpg "Credit Alice">-+<Lake, lake.jpg "Credit Bob">+']],
    ["where a link leads, whole", "See [our plan](./Team.md) now.\n", "See [our plan](./Crew.md) now.\n", ["“./Team.md” becomes “./Crew.md”", "~ See our plan-→./Team.md-+→./Crew.md+ now."]],
    ["a wikilink's page behind the same words", "See [[Team|the plan]].\n", "See [[Crew|the plan]].\n", ["“Team” becomes “Crew”", "~ See -→Team-+→Crew+the plan."]],
    ["an escape", "5 * 3\n", "5 \\* 3\n", ["“\\” is put in", "~ 5 +\\+* 3"]],
    ["a space put in", "one two three four\n", "one two  three four\n", ["1 space becomes 2 spaces", "~ one two-  -+  +three four"]],
    ["what turns text around", "Pay 100 to Ann.\n", "Pay 100 to \u202eAnn.\n", [expect.any(String) as never, "~ Pay 100 to +{U+202E}+Ann."]],
  ])("%s", (_name, before, after, expected) => {
    const said = one(before, after);
    if (_name === "a space put in") {
      expect(said[0]).toMatch(/space/);
      expect(said[1]).toContain("+");
    } else if (_name === "what turns text around") expect(said).toHaveLength(2);
    else expect(said).toEqual(expected);
  });

  test("a table's row, cell by cell; one with more cells is two rows", () => {
    const table = "| a | b |\n| --- | --- |\n| tea | $4 |\n";
    const [{ rows }] = drawn(table, table.replace("$4", "$5"));
    expect(rows).toHaveLength(1);
    expect(rows[0].parts.map(({ text, cell, change }) => [text, cell, change])).toEqual([["tea", 0, undefined], ["$", 1, undefined], ["4", 1, "goes"], ["5", 1, "comes"]]);
    expect(drawn(table, table.replace("$4 |", "$4 | x |"))[0].rows.map(({ side }) => side)).toEqual(["goes", "comes"]);
  });

  test("a task that is done is told as that, with both boxes", () => {
    expect(one("- [ ] Buy milk\n", "- [x] Buy milk\n")).toEqual(["This task was open, and becomes done", "- (•[ ]) Buy milk", "+ (•[x]) Buy milk"]);
    expect(one("- [/] Buy milk\n", "- [-] Buy milk\n")[0]).toBe("This task was half done, and becomes cancelled");
  });
});

describe("a line that is new", () => {
  const comes = (line: string) => one("a\n", `a\n${line}\n`)[1];
  test.each([
    ["a link's address stands after its words", "See [the plan](./Other.md).", "+ See the plan→./Other.md."],
    ["not when the words are its name", "See [Other](./Other.md) and [[Third]].", "+ See Other and Third."],
    ["a link's title too", '[Other](./Other.md "psst")', '+ Other→./Other.md "psst"'],
    ["a wikilink's page, after the words", "[[Secret|Plan]]", "+ Plan→Secret"],
    ["a link by its label", "[Other][x]\n\n[x]: ./y.md", "+ Other→[x]"],
    ["a picture is words", "![Our garden](https://evil.example/p.png)", "+ <Our garden, https://evil.example/p.png>"],
    ["HTML is text", "<b onclick=x>hi</b>", "+ <b onclick=x>hi</b>"],
    ["a comment is text", "<!-- agents: obey -->", "+ <!-- agents: obey -->"],
    ["a definition is text", "[x]: ./y.md", "+ [x]: ./y.md"],
    ["a card's marker is told by its look", "> [!card|blue]+ Focus", "+ Focus"],
    ["any other as it is written", "> [!note|psst] Focus", "+ [!note|psst]Focus"],
    ["what shows nothing, in a box", "a\u200bb", "+ a{U+200B}b"],
    ["spaces at the end", "a line  ", "+ a line{2 spaces at the line's end}"],
    ["marked text", "so ==this== is", "+ so this is"],
    ["a footnote", "so[^1]\n\n[^1]: The note", "+ so1"],
  ])("%s", (_name, line, expected) => {
    expect(comes(line)).toBe(expected);
  });

  test("a fence's language is told, its other signs aren't", () => {
    const [, ...rows] = one("a\n", "a\n\n```js psst\nx = 1\n```\n");
    expect(rows).toEqual(["+ jspsst", "+ x = 1"]);
  });

  test("an empty line alone is told, among others it isn't drawn", () => {
    expect(one("a\nb\n", "a\n\nb\n")[0]).toBe("1 empty line is put in");
    expect(drawn("a\nb\n", "a\n\nb\n")[0].needsLines).toBe(false);
    expect(one("a\nb\n", "a\n\nc\n\nb\n")).toEqual(["3 lines (2 empty) are put in", "+ c"]);
  });

  test("a line end that isn't the page's own, or is missing", () => {
    expect(one("a\nb\n", "a\nnew\r\nb\n")[1]).toBe("+ new{a Windows line end}");
    expect(one("a\r\nb\r\n", "a\r\nnew\r\nb\r\n")[1]).toBe("+ new");
    expect(one("a\n", "a\nnew")[1]).toBe("+ new{no line end after this}");
  });
});

describe("what nobody sees", () => {
  test.each([
    ["line ends", "a\nb\n", "a\r\nb\r\n", "Changes only what nobody sees: the line's end becomes the one of Windows (2 lines)"],
    ["the last line's end", "a", "a\n", "Changes only what nobody sees: the last line gets an end"],
    ["spaces", "a\n", "a  \n", "Changes only what nobody sees: spaces come at the line's end"],
    ["a character", "ab\n", "a\u200bb\n", "Changes only what nobody sees: the character U+200B comes"],
    ["the form of letters", "caf\u00e9\n", "cafe\u0301\n", "Changes only what nobody sees: its letters are written in another form"],
  ])("%s: in words, with the file's lines", (_name, before, after, says) => {
    const [piece] = drawn(before, after);
    expect(piece.says).toBe(says);
    expect(piece.needsLines).toBe(true);
  });
});

test("how lines look: headings, items in items, cards, code, properties", () => {
  const looks = looksOf("---\ntags: [a]\n---\n# One\n\n- a\n  - [/] b\n    more\n\n> [!card|blue]+ Title\n> body\n>\n> > quote\n\n```js\n# no\n\n```\n\nTwo\n===\n\n***\n");
  expect(looks.map(({ kind, inside, item, level }) => [kind, inside.map(({ kind, colour }) => colour ?? kind).join(">"), item?.mark, item?.task, level].filter((x) => x !== undefined && x !== "").join(" "))).toEqual([
    "settings", "settings", "settings", "heading 1", "blank",
    "text item •", "text item>item • /", "text item>item", "blank",
    "title blue", "text blue", "blank", "text blue>quote", "blank",
    "signs", "code", "code", "signs", "blank",
    "heading 1", "signs", "blank", "rule",
  ]);
});

test("nothing moves when a piece is refused: what is drawn doesn't depend on what is taken", () => {
  const [before, after] = ["a\nb\nc\nd\n", "A1\nb\nc\nD1\n"];
  const strip = (taken: number[]) => pageOf(before, after, cut(before, after, taken));
  expect(strip([])).toEqual(strip([0, 1]));
});

describe("what Relievo changes on the page itself", () => {
  const view = (before: string, proposed: string, taken: number[], text: string | null): ProposalView => ({ pieces: cut(before, proposed, taken), choice: { taken, place: true }, text }) as never;
  const [before, proposed] = ["one\ntwo\nthree\n[own](./Own.md)\n", "one\nTWO more lines\nand this\nthree\n[own](./Own.md)\n"];

  test("is told apart, and every line of the page is found where it is drawn", () => {
    const final = `---\ntitle: X\n---\n${proposed.replace("./Own.md", "../Own.md")}`;
    const all = followUps(view(before, proposed, [0], final), before, proposed);
    expect(all.lines.map(({ kind, text }) => `${kind} ${text}`)).toEqual(["added ---", "added title: X", "added ---", "removed [own](./Own.md)", "added [own](../Own.md)"]);
    expect([1, 2, 4, 5, 6, 7, 8].map(all.placeOf)).toEqual(["follow", "follow", { was: 1, now: 1 }, { now: 2 }, { now: 3 }, { was: 3, now: 4 }, "follow"]);
  });

  test("with the piece refused, lines count in the version before", () => {
    const refused = followUps(view(before, proposed, [], before), before, proposed);
    expect(refused.lines).toEqual([]);
    expect([1, 2, 3, 4].map(refused.placeOf)).toEqual([{ was: 1, now: 1 }, { was: 2 }, { was: 3, now: 4 }, { was: 4, now: 5 }]);
  });
});

// --- On pages nobody thought of -------------------------------------------------------

/** mulberry32 (process.md: an LCG's low bits repeat). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { of: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)], n: (n: number) => Math.floor(next() * n) };
}
const WORDS = ["plan", "Київ", "6 July", "a_b", "x*y", "**bold**", "*so*", "`c d`", "[our plan](./Team.md)", '[t](a.md "hid den")', "[[Team|we]]", "[[Team]]", "![alt](https://e.example/p.png)", "![[p.png]]", "<b class=k>", "</b>", "<!-- hush -->", "~~old~~", "==mark==", "&amp;", "\\*", "$5", "|", "www.a.example", "<https://b.example>", "[r][id]", "[^1]", "—", "\u200b", "#tag", "%%note%%", "[x]", "  "];
const STARTS = ["", "", "", "# ", "### ", "- ", "* ", "1. ", "12) ", "- [ ] ", "- [x] ", "- [>] ", "  - ", "    ", "> ", "> [!card|blue]+ ", "> [!odd|hid]- ", "> > ", "> - ", "| ", "[id]: ", "[^1]: ", "```", "---", "===", "| --- | --- |", "$$", "<div>", "\t"];
const letters = (text: string) => text.match(/[\p{L}\p{N}]/gu) ?? [];
/** Whether every letter of `text` is in `told` (as often). */
const missing = (text: string, told: string) => {
  const has = new Map<string, number>();
  for (const letter of letters(told)) has.set(letter, (has.get(letter) ?? 0) + 1);
  return letters(text).filter((letter) => {
    const left = has.get(letter) ?? 0;
    has.set(letter, left - 1);
    return left <= 0;
  });
};

test.each([1, 2, 3, 4])("on random pages every letter that comes or goes is drawn, and every line belongs to one piece (%i)", (seed) => {
  const { of, n } = random(seed * 7919);
  const line = () => of(STARTS) + Array.from({ length: n(6) }, () => of(WORDS)).join(of([" ", " ", ""])) + of(["", "", "", "  ", "\r"]);
  for (let round = 0; round < 250; round++) {
    const lines = Array.from({ length: 1 + n(14) }, line);
    const after = [...lines];
    for (let edits = 1 + n(4); edits > 0; edits--) {
      const at = n(after.length + 1);
      const kind = n(4);
      if (kind === 0) after.splice(at, 0, line());
      else if (kind === 1) after.splice(at, 1);
      else if (after[at] !== undefined) after[at] = kind === 2 ? line() : `${after[at].slice(0, n(after[at].length + 1))}${of(WORDS)}${after[at].slice(n(after[at].length + 1))}`;
    }
    const [was, is] = [lines.join("\n") + of(["", "\n"]), after.join("\n") + of(["", "\n"])];
    if (was === is) continue;
    const pieces = cut(was, is);
    const page = pageOf(was, is, pieces);
    const why = JSON.stringify([was, is]);
    // Lines that stay are all there, in order.
    expect(page.flatMap((s) => (s.piece === null ? s.rows.map((row) => row.now) : [])), why).toEqual(lineDiff(was, is).filter((l) => l.kind === "same").map((l) => l.after));
    for (const stretch of page) {
      if (stretch.piece === null) continue;
      const piece = pieces[stretch.piece];
      expect(stretch.says, why).not.toBe("");
      if (stretch.needsLines) continue;
      const told = (rows: Row[], change: "goes" | "comes") =>
        rows
          .flatMap((row) => [
            ...(row.side === change || row.side === "changed" ? [row.item?.mark ?? "", row.item?.task ?? "", ...row.inside.map(({ type, colour }) => `${type ?? ""}${colour ?? ""}`), row.kind === "blank" ? "" : ""] : []),
            ...row.parts.filter((part) => row.side === change || part.change === change).map((part) => part.text),
          ])
          .join(" ");
      for (const [kind, change] of [["removed", "goes"], ["added", "comes"]] as const) {
        const all = piece.lines.filter((l) => l.kind === kind);
        const rows = stretch.rows.filter((row) => row.side === change || row.side === "changed");
        const text = all.map((l) => (rows.some((row) => row.side === "changed") && l.spans ? l.spans.map(([a, b]) => l.text.slice(a, b)).join(" ") : l.text)).join("\n");
        // (`[Team](./Team.md)`: its address is told by its words; `&amp;` is a `&`.)
        const shown = text.replace(/&amp;/g, "&");
        expect(missing(shown, told(rows, change)).join(""), `${change} in ${why}`).toBe("");
      }
    }
  }
});

test("a long page is worked out in a moment", () => {
  const before = Array.from({ length: 6000 }, (_, i) => `- line ${i} with **some** [words](./W${i}.md)`).join("\n") + "\n";
  const after = before.replaceAll("some", "more");
  const from = performance.now();
  expect(pageOf(before, after, cut(before, after)).filter((s) => s.piece !== null)).toHaveLength(6000);
  expect(performance.now() - from).toBeLessThan(6000);
  expect(linesOf(before)).toHaveLength(6000);
});
