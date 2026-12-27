// What differs between an older version of a page and the page now, as rows to
// look at (docs/history.md). Pure: two documents of the editor's in, rows out.
//
// Blocks are compared by what they show (blockDiff.ts), and lists, quotes,
// cards and tables are looked into, so that one item that went is one row. Each row that differs is a part, which can be taken back alone
// (`withPart`). Inside a block of text that was edited, words are compared
// (`wordsApart`).

import { Fragment, Slice, type Node } from "@milkdown/kit/prose/model";
import { ReplaceStep, Transform } from "@milkdown/kit/prose/transform";
import { isMarker } from "./callouts/find";
import { blocksOf, charOf, comparable, diff, head, keyOf, marksOf, pairs, placedIn, samePage, type Placed } from "./blockDiff";

/** A place that differs. */
export interface VersionPart {
  /** What the version has there ([]: nothing). */
  was: readonly Node[];
  /** What the page has there now, from `from` to `to` in it, and where each of
   * them starts (an empty line the app put there to type in may be between). */
  is: readonly Node[];
  starts: readonly number[];
  from: number;
  to: number;
}

/** A list, quote or table a row is in. `goes on`: a row before this one was
 * in it too, so its bullet or number has been shown. */
export interface Around {
  node: Node;
  goesOn: boolean;
}

export type VersionRow = { around: readonly Around[] } & ({ kind: "same"; blocks: readonly Node[] } | ({ kind: "part" } & VersionPart));

/** The whole page, block by block, with what the version `was` has instead.
 * `exactly`: also where only the way the file writes it differs. */
export function compareVersion(was: Node, is: Node, exactly = false): VersionRow[] {
  const rows: VersionRow[] = [];
  const shown = new Set<Node>();
  const add = (inside: readonly Node[], row: { kind: "same"; blocks: readonly Node[] } | ({ kind: "part" } & VersionPart)) => {
    rows.push({ ...row, around: inside.map((node) => ({ node, goesOn: shown.has(node) })) });
    for (const node of inside) shown.add(node);
  };
  const nodes = (blocks: readonly Placed[]) => blocks.map(({ node }) => node);
  const between = (inside: readonly Node[], then: readonly Node[], now: readonly Placed[], start: number) => {
    let at = 0;
    const same = (until: number) => {
      if (until > at) add(inside, { kind: "same", blocks: nodes(now.slice(at, until)) });
      at = until;
    };
    for (const { a0, a1, b0, b1 } of diff(nodes(now), then, exactly)) {
      same(a0);
      const [here, there] = [now.slice(a0, a1), then.slice(b0, b1)];
      const [one, other] = [here[0]?.node, there[0]];
      if (here.length === 1 && there.length === 1 && comparable(one, other) && head(one, exactly) === head(other, exactly)) {
        const inner = here[0].pos + 1;
        between([...inside, one], nodes(placedIn(other, 0)), placedIn(one, inner), inner);
      } else {
        const last = here.at(-1) ?? now[a0 - 1];
        const to = last ? last.pos + last.node.nodeSize : start;
        add(inside, { kind: "part", was: there, is: nodes(here), starts: here.map(({ pos }) => pos), from: here[0]?.pos ?? to, to });
      }
      at = a1;
    }
    same(now.length);
  };
  between([], nodes(blocksOf(was)), blocksOf(is), 0);
  return rows;
}

/** What changes the page `is` into the version `was`, as steps from the end of
 * the page to its start; one for all of it where that can't be done in parts.
 * `closely`: in a block of text only what differs, so a caret elsewhere in it stays
 * with its words. */
export function stepsBack(was: Node, is: Node, closely = false): ReplaceStep[] {
  const whole = [new ReplaceStep(0, is.content.size, new Slice(was.content, 0, 0))];
  try {
    const steps = compareVersion(was, is, true)
      .filter((row) => row.kind === "part")
      .flatMap((part) => (closely ? closeStepsOf(is, part) : [stepOf(is, part)]))
      .reverse();
    const page = steps.reduce((tr, step) => tr.step(step), new Transform(is)).doc;
    page.check();
    return samePage(page, was) ? steps : whole;
  } catch {
    return whole;
  }
}

/** `stepOf`, but where one block of text became another of its kind, only from the
 * first thing that differs to the last. */
function closeStepsOf(is: Node, part: VersionPart): ReplaceStep[] {
  const [then, now] = [part.was[0], part.is[0]];
  if (part.was.length !== 1 || part.is.length !== 1 || !now.isTextblock || !then.isTextblock || head(now, true) !== head(then, true)) return [stepOf(is, part)];
  const start = now.content.findDiffStart(then.content);
  const end = now.content.findDiffEnd(then.content);
  if (start === null || end === null) return [];
  // (`aa` to `aaa`: what is found from both sides may overlap.)
  const over = Math.max(0, start - Math.min(end.a, end.b));
  const at = part.starts[0] + 1;
  return [new ReplaceStep(at + start, at + end.a + over, new Slice(then.content.cut(start, end.b + over), 0, 0))];
}

/** The blocks of a part, each as a part of its own: one of the version's can be
 * brought back without the others, and next to what is there now. */
export function blocksOfPart({ was, is, starts, from }: VersionPart): VersionPart[] {
  return [
    ...was.map((block) => ({ was: [block], is: [], starts: [], from, to: from })),
    ...is.map((block, i) => ({ was: [], is: [block], starts: [starts[i]], from: starts[i], to: starts[i] + block.nodeSize })),
  ];
}

/** Has `tr`, which starts at the page `is`, put what the version has at `part`
 * there. */
export function takePart(tr: Transform, is: Node, part: VersionPart) {
  // (The last item of a list goes with its list.)
  if (tr.maybeStep(stepOf(is, part)).failed) tr.deleteRange(part.from, part.to);
}

/** Puts what the version has at `part` into the page `is`. */
export function stepOf(is: Node, { was, from, to }: VersionPart): ReplaceStep {
  // (A page always has a line.)
  const empty = was.length === 0 && from === 0 && to === is.content.size;
  const content = empty ? Fragment.from(is.type.contentMatch.defaultType!.create()) : Fragment.from([...was]);
  return new ReplaceStep(from, to, new Slice(content, 0, 0));
}

/** The words of a block, without the marker of a card or another callout. */
export const textOf = (block: Node): string =>
  block.textBetween(0, block.content.size, " ", (leaf) => (isMarker(leaf) ? "" : (leaf.type.spec.leafText?.(leaf) ?? "")));

// --- Words ------------------------------------------------------------------------

/** A run of a text block's content. */
export interface WordRun {
  kind: "same" | "gone" | "new";
  content: Fragment;
}

interface Word {
  key: string;
  node: Node;
  /** How much it says: its letters; something that isn't text counts as a word. */
  weight: number;
  blank: boolean;
}

/** (`1,200`, `14:05` and `wasn't` are one word each.) */
const WORDS = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[.,:'’](?=[\p{L}\p{N}])[\p{L}\p{M}\p{N}]+)*|\s+|[^\p{L}\p{N}\s]/gu;
/** Compared word by word up to this many pairs. */
const MOST_PAIRS = 1_000_000;
/** Less in common than this, and the two are easier to read one by one. */
const ALIKE = 0.4;

function wordsOf(block: Node): Word[] {
  const words: Word[] = [];
  block.forEach((node) => {
    const char = charOf(node);
    if (char !== null) return void words.push({ key: `${marksOf(node)}|${char}`, node, weight: 1, blank: char.trim() === "" });
    if (!node.isText) return void words.push({ key: keyOf(node), node, weight: 4, blank: false });
    const marks = marksOf(node);
    for (const { 0: word, index } of node.text!.matchAll(WORDS)) {
      const blank = word.trim() === "";
      words.push({ key: `${marks}|${word}`, node: node.cut(index, index + word.length), weight: blank ? 0.1 : word.length, blank });
    }
  });
  return words;
}

/** Two versions of one block of text as one, with the words that went and
 * those that came; null when they have too little in common, or aren't one
 * block of text. */
export function wordsApart(was: Node, is: Node): WordRun[] | null {
  if (!was.isTextblock || !is.isTextblock || head(was) !== head(is)) return null;
  const [old, now] = [wordsOf(was), wordsOf(is)];
  let start = 0;
  while (start < old.length && start < now.length && old[start].key === now[start].key) start++;
  let end = 0;
  while (end < old.length - start && end < now.length - start && old[old.length - 1 - end].key === now[now.length - 1 - end].key) end++;
  const [n, m] = [old.length - start - end, now.length - start - end];
  if (n * m > MOST_PAIRS) return null;
  const kept = pairs(n, m, (i, j) => (old[start + i].key === now[start + j].key ? old[start + i].weight : 0));

  /** Each word in reading order, those that went before those that came. */
  const all: { kind: WordRun["kind"]; word: Word }[] = [];
  const push = (kind: WordRun["kind"], words: readonly Word[]) => all.push(...words.map((word) => ({ kind, word })));
  push("same", now.slice(0, start));
  let [i, j] = [0, 0];
  for (const [x, y] of [...kept, [n, m] as const]) {
    push("gone", old.slice(start + i, start + x));
    push("new", now.slice(start + j, start + y));
    if (x < n) push("same", [now[start + y]]);
    [i, j] = [x + 1, y + 1];
  }
  push("same", now.slice(now.length - end));

  const weigh = (kind: WordRun["kind"]) => all.reduce((sum, { kind: k, word }) => (k === kind ? sum + word.weight : sum), 0);
  const [same, apart] = [weigh("same"), Math.max(weigh("gone"), weigh("new"))];
  if (same + apart > 0 && same / (same + apart) < ALIKE) return null;

  /** Changes, each with the words after it that stayed. */
  const runs: { gone: Word[]; new: Word[]; same: Word[] }[] = [{ gone: [], new: [], same: [] }];
  for (const { kind, word } of all) {
    if (kind !== "same" && runs[runs.length - 1].same.length > 0) runs.push({ gone: [], new: [], same: [] });
    runs[runs.length - 1][kind].push(word);
  }
  // A space alone between two changes is part of them: whole phrases read
  // better than every other word.
  for (let at = runs.length - 1; at > 0; at--) {
    const [before, after] = [runs[at - 1], runs[at]];
    if (before.gone.length + before.new.length === 0 || !before.same.every(({ blank }) => blank)) continue;
    const joined = { gone: [...before.gone, ...before.same, ...after.gone], new: [...before.new, ...before.same, ...after.new], same: after.same };
    runs.splice(at - 1, 2, joined);
  }
  const content = (words: readonly Word[]) => words.reduce((joined, { node }) => joined.append(Fragment.from(node)), Fragment.empty);
  return runs.flatMap((run) => (["gone", "new", "same"] as const).filter((kind) => run[kind].length > 0).map((kind) => ({ kind, content: content(run[kind]) })));
}
