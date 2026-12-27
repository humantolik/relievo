// Replacing what is found on the open page (⌥⌘F, src/ui/FindBar.tsx; found: pageFind.ts).
//
// What is replaced has the very letters that were typed: the search finds "ґрати" for
// "грати" too, and that is another word. The new text has the formatting of the first
// letter it takes the place of.
//
// LEFT AS IT IS, and told: a match that a link would be lost with (all of its words, and
// not only them, or with nothing put there), and one in what has no text of its own on the
// page: a wikilink, which says another page's name, HTML, a formula, a note's number.

import type { Mark, Node as ProseNode } from "@milkdown/kit/prose/model";
import type { Transaction } from "@milkdown/kit/prose/state";
import type { Found } from "./pageFind";

export interface Replaced {
  done: number;
  /** Those that stayed as they were. */
  left: number;
}

const linkOf = (node: ProseNode): Mark | undefined => node.marks.find((mark) => mark.type.name === "link");
const isCode = (node: ProseNode) => node.marks.some((mark) => mark.type.spec.code === true);
/** A line's end inside a paragraph or a cell: a space, for what is looked for. */
const isLineEnd = (node: ProseNode) => node.type.name === "hardbreak" || node.type.name === "cell_break";

/** A link in a line: neighbours of one link are one, two links alike apart are two. */
interface Run {
  from: number;
  to: number;
  link: Mark;
}
function linksIn(line: ProseNode, start: number): Run[] {
  const runs: Run[] = [];
  line.forEach((node, offset) => {
    const [link, from] = [linkOf(node), start + offset];
    const last = runs.at(-1);
    if (link && last?.to === from && last.link.eq(link)) last.to = from + node.nodeSize;
    else if (link) runs.push({ from, to: from + node.nodeSize, link });
  });
  return runs;
}

/** Whether `put` can stand in `[from, to)` with nothing lost but the words: no link left
 * without any, and nothing there that isn't text. */
function canChange(doc: ProseNode, from: number, to: number, put: string): boolean {
  const $from = doc.resolve(from);
  const [line, start] = [$from.parent, $from.start()];
  let isText = true;
  line.forEach((node, offset) => {
    if (start + offset < to && start + offset + node.nodeSize > from && !node.isText && !isLineEnd(node)) isText = false;
  });
  if (!isText) return false;
  return linksIn(line, start)
    .filter((run) => run.from < to && run.to > from)
    .every((run) => {
      const kept = doc.textBetween(run.from, Math.max(run.from, from)) + doc.textBetween(Math.min(run.to, to), run.to);
      // (The new text is in the link it begins in.)
      return (kept + (run.from <= from ? put : "")).trim() !== "";
    });
}

/** Where a link leads whose words are its address, once they say `now`; null for one
 * with words of its own. */
function addressOf(link: Mark, was: string, now: string): string | null {
  const before = ["", "http://", "mailto:"].find((start) => link.attrs.href === start + was);
  return before === undefined ? null : before + now;
}

/** `text` as the word it takes the place of is written: with its capital, or all of them,
 * when both were typed small. What was typed with a capital is meant as it is. */
function asWritten(was: string, typed: string, text: string): string {
  if (text !== text.toLowerCase() || typed !== typed.toLowerCase()) return text;
  const letters = was.replace(/\P{L}/gu, "");
  if (letters === letters.toLowerCase()) return text;
  if (letters.length > 1 && letters === letters.toUpperCase()) return text.toUpperCase();
  const [first] = letters;
  return first !== first.toLowerCase() ? text.replace(/\p{L}/u, (letter) => letter.toUpperCase()) : text;
}

/** Puts `text` in the place of each of `places` (in order, as the finder has them), as a
 * part of `tr`. `typed`: what was looked for. */
export function replaceFound(tr: Transaction, places: readonly Found[], typed: string, text: string): Replaced {
  const { schema } = tr.doc.type;
  let done = 0;
  // From the last one up, so that each is still where it was found, and the links are as
  // the ones after it left them.
  for (const { from, to, caption } of [...places].reverse()) {
    const { doc } = tr;
    if (caption) {
      const said = String(doc.nodeAt(from)!.attrs.caption);
      const [start, end] = caption;
      tr.setNodeAttribute(from, "caption", said.slice(0, start) + asWritten(said.slice(start, end), typed, text) + said.slice(end));
      done++;
      continue;
    }
    const $from = doc.resolve(from);
    const line = $from.parent;
    const first = doc.nodeAt(from)!;
    const run = linksIn(line, $from.start()).find((run) => run.from <= from && run.to > from);
    const isAddress = run !== undefined && addressOf(run.link, doc.textBetween(run.from, run.to), "") !== null;
    const put = line.type.spec.code === true || isCode(first) || isAddress ? text : asWritten(doc.textBetween(from, to, " ", " "), typed, text);
    if (!canChange(doc, from, to, put)) continue;
    if (put === "") tr.delete(from, to);
    else tr.replaceWith(from, to, schema.text(put, first.marks));
    done++;
    // (One typed bare follows its text by itself, typedUrls.ts.)
    if (!isAddress || run.link.attrs.literal || to > run.to) continue;
    const end = run.to + put.length - (to - from);
    const href = addressOf(run.link, doc.textBetween(run.from, run.to), tr.doc.textBetween(run.from, end));
    tr.removeMark(run.from, end, run.link).addMark(run.from, end, run.link.type.create({ ...run.link.attrs, href }));
  }
  return { done, left: places.length - done };
}
