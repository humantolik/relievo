// A proposed change drawn in its page, line by line: the lines that stay as they read,
// and each piece with what goes and what comes. Worked out from the pieces of the view
// (proposalView.ts), which are what is taken and accepted, never from a comparison of
// its own. Pure; ui/proposals/ChangedPage.tsx draws it.
//
// **What changed is always drawn.** In a line that stays in part, every changed
// character is, also a sign that a page doesn't show (`**`, a link's address). Of a
// line that is new as a whole, nothing with letters or digits in it stays unseen: a
// link's address stands after it, a marker nobody knows as it is written. What has no
// look at all (a space at a line's end, a line's end, a character that shows nothing)
// is a word in a box. Where even that isn't enough, `says` has it in words, and the
// piece comes with the file's own lines (`needsLines`).
//
// All of it is drawn from the version the agent read to its whole text, whatever is
// taken of it, so that nothing moves when a piece is refused. What Relievo itself
// changes on the page after that (its `title:`, links that follow a move) is told
// apart, by `followUps`.
//
// Learned from bb's Docs plugin (get-bb/bb, MIT, plugins/docs/proposal-diff.ts at
// 12ebafd4): what goes is drawn where it was, in the page's own look, right before what
// comes. No code was taken: there the two are compared as trees, here by the lines that
// are accepted.

import { oddIn, visibly } from "./characters";
import { lineDiff, linesOf, type DiffLine } from "./lineDiff";
import { looksOf, type LineKind, type LineLook, type Mark, type Run } from "./markdownLines";
import { chosenText } from "./pieces";
import type { ProposalView, ViewPiece } from "./proposalView";
import { isTangled } from "./showable";

/** A stretch of a line, drawn as one. */
export interface Part {
  text: string;
  marks: readonly Mark[];
  /** What becomes of it, in a line that changes in part. */
  change?: "goes" | "comes";
  /** An address after its link, a picture, a sign that changed, or something that
   * shows nothing, in words. */
  of?: "address" | "picture" | "sign" | "unseen";
  cell: number;
}

/** A line on the page. */
export interface Row extends Pick<LineLook, "starts" | "inside" | "level" | "head" | "item"> {
  kind: LineKind;
  /** `changed`: it stays in part. */
  side: "stays" | "goes" | "comes" | "changed";
  parts: Part[];
  /** Its line in the version the agent read, and in the agent's text, from 1. */
  was?: number;
  now?: number;
}

/** Lines that stay, or one piece. */
export type Stretch = { piece: null; rows: Row[] } | { piece: number; rows: Row[]; says: string; needsLines: boolean };

/** Longer pages are shown by their lines alone: the reader would hold the window up. */
export const LONGEST_DRAWN = 300_000;
export const canBeDrawn = (...texts: string[]) => texts.every((text) => text.length <= LONGEST_DRAWN && !isTangled(text));

const plain = (text: string, over: Partial<Part> = {}): Part => ({ text, marks: [], cell: 0, ...over });
const isCRLF = (text: string) => text.includes("\r\n");
const ends = (count: number) => (count === 1 ? "a space at the line's end" : `${count} spaces at the line's end`);

/** `text` as parts, what shows nothing in it as words. */
const shownAs = (text: string, over: Partial<Part>): Part[] => visibly(text).map(({ text, code }) => plain(text, code ? { ...over, of: "unseen" } : over));

/** A run that stands for more than itself: whole, or not at all. */
const isWhole = (run: Run) => run.of !== undefined || run.text.length !== run.to - run.from;
/** Whether what a link leads to is told by its words. */
const isTold = (address: string, words: string) => address.replace(/^\.\//, "").replace(/\.md$/i, "").replace(/%20/g, " ") === words.trim();

/** The letters of a line that no run and nothing of its look tells. */
function untold(look: LineLook, line: string): Run[] {
  if (look.kind === "blank" || look.kind === "settings") return [];
  const out: Run[] = [...(look.odd ?? [])];
  const runs = look.runs;
  // (Before the first one: the quotes, the item, the box. A callout's marker is `odd`.)
  let at = runs[0]?.from ?? line.length;
  for (const run of runs) {
    const between = line.slice(at, run.from);
    if (run.from > at && /[\p{L}\p{N}]/u.test(between)) out.push({ from: at, to: run.from, text: between, marks: [] });
    at = Math.max(at, run.to);
  }
  const after = line.slice(at);
  if (runs.length > 0 && /[\p{L}\p{N}]/u.test(after)) out.push({ from: at, to: line.length, text: after, marks: [] });
  return out;
}

/** What is at the end of a line that nobody sees. */
function endOf(line: DiffLine, usual: { crlf: boolean }, other?: DiffLine): Part[] {
  const text = line.text.replace(/\r$/, "");
  const spaces = text.length - text.trimEnd().length;
  const [cr, wasCr] = [line.text.endsWith("\r"), other ? other.text.endsWith("\r") : usual.crlf];
  return [
    ...(spaces > 0 && text.trim() !== "" && (!other || !other.text.replace(/\r$/, "").endsWith(text.slice(-spaces))) ? [plain(ends(spaces), { of: "unseen" })] : []),
    ...(!line.unended && cr !== wasCr ? [plain(cr ? "a Windows line end" : "a Mac line end", { of: "unseen" })] : []),
    ...(line.unended && !other?.unended ? [plain("no line end after this", { of: "unseen" })] : []),
  ];
}

/** A line whole, all of it going, coming or staying. */
function rowOf(line: DiffLine, look: LineLook, side: Row["side"], usual: { crlf: boolean }): Row {
  const text = line.text.replace(/\r$/, "");
  const parts: Part[] = [];
  const isNew = side === "comes" || side === "goes";
  const signs = isNew ? untold(look, text) : [];
  let words = "";
  const runs = [...look.runs, ...signs].sort((a, b) => a.from - b.from);
  // (`[[Plan|this]]` has its page before its words.)
  runs.forEach((run, i) => {
    const next = runs[i + 1];
    if (run.of === "address" && next?.from === run.to && next.marks.includes("link") && !runs[i - 1]?.marks.includes("link")) [runs[i], runs[i + 1]] = [next, run];
  });
  for (const run of runs) {
    const cell = run.cell ?? 0;
    if (signs.includes(run)) parts.push(...shownAs(run.text, { of: "sign", cell }));
    else if (run.of === "address") {
      if (isNew && !isTold(run.text, words)) parts.push(...shownAs(run.text, { of: "address", cell }));
    } else parts.push(...shownAs(run === look.runs.at(-1) && !run.of ? run.text.trimEnd() : run.text, { marks: run.marks, cell, ...(run.of ? { of: run.of } : {}) }));
    words = run.marks.includes("link") ? words + run.text : "";
  }
  if (isNew) parts.push(...endOf(line, usual));
  const { kind, starts, inside, level, head, item } = look;
  return { kind, starts, inside, level, head, item, side, parts, ...(line.before === undefined ? {} : { was: line.before }), ...(line.after === undefined ? {} : { now: line.after }) };
}

const standsIn = (look: LineLook) => look.inside.map(({ kind, type, colour }) => `${kind} ${type ?? ""} ${colour ?? ""}`).join("/");
const cellsOf = (look: LineLook) => (look.kind === "row" ? Math.max(0, ...look.runs.map((run) => (run.cell ?? 0) + 1)) : 0);

/** Whether two versions of a line are one line on the page. */
const sameLook = (a: LineLook, b: LineLook) =>
  a.kind === b.kind && a.level === b.level && a.head === b.head && a.item?.mark === b.item?.mark && a.item?.task === b.item?.task && standsIn(a) === standsIn(b) && cellsOf(a) === cellsOf(b) && !a.odd && !b.odd;

/** A line that stays in part: what stays once, what goes before what comes. */
function changedRow(was: DiffLine, is: DiffLine, before: LineLook, after: LineLook, usual: { crlf: boolean }): Row {
  type Piece = { at: number; order: number; parts: Part[] };
  const pieces: Piece[] = [];
  const side = (line: DiffLine, look: LineLook, change: "goes" | "comes") => {
    const text = line.text.replace(/\r$/, "");
    // (An address or a picture changes as a whole: a letter of one says nothing.)
    let spans = (line.spans ?? []).map(([from, to]): [number, number] => [from, Math.min(to, text.length)]).filter(([from, to]) => to > from);
    for (const run of look.runs.filter(isWhole)) spans = spans.map(([from, to]) => (from < run.to && to > run.from ? [Math.min(from, run.from), Math.max(to, run.to)] : [from, to]));
    const merged: [number, number][] = [];
    for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
      const last = merged.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else merged.push([from, to]);
    }
    return { text, look, change, spans: merged };
  };
  const [old, now] = [side(was, before, "goes"), side(is, after, "comes")];
  // Where a place in either line is, counted in what stays by the lines' own comparison.
  const own = (line: DiffLine) => line.spans ?? [];
  const kept = (line: DiffLine, at: number) => at - own(line).reduce((sum, [from, to]) => sum + Math.max(0, Math.min(at, to) - from), 0);
  const cutAt = (count: number) => {
    // The place in the new line where `count` characters stay before it.
    let [at, left] = [0, count];
    for (const [from, to] of own(is)) {
      if (left <= from - at) break;
      left -= Math.max(0, from - at);
      at = Math.max(at, to);
    }
    return at + left;
  };
  const draw = ({ look, text }: { look: LineLook; text: string }, from: number, to: number, change?: "goes" | "comes"): Part[] => {
    const parts: Part[] = [];
    let at = from;
    const sign = (a: number, b: number, cell: number) => {
      if (change && b > a) parts.push(...shownAs(text.slice(a, b), { of: "sign", change, cell }));
    };
    let cell = 0;
    for (const run of look.runs) {
      if (run.to <= from) cell = run.cell ?? 0;
      if (run.to <= from || run.from >= to) continue;
      cell = run.cell ?? 0;
      const [a, b] = [Math.max(from, run.from), Math.min(to, run.to)];
      sign(at, a, cell);
      at = b;
      if (isWhole(run)) {
        if (run.of === "address" && !change) continue;
        if (a === run.from) parts.push(...shownAs(run.text, { marks: run.marks, cell, ...(run.of ? { of: run.of } : {}), ...(change ? { change } : {}) }));
      } else parts.push(...shownAs(run.text.slice(a - run.from, b - run.from), { marks: run.marks, cell, ...(change ? { change } : {}) }));
    }
    sign(at, to, cell);
    return parts;
  };
  for (const [from, to] of old.spans) pieces.push({ at: cutAt(kept(was, from)), order: 0, parts: draw(old, from, to, "goes") });
  for (const [from, to] of now.spans) pieces.push({ at: from, order: 1, parts: draw(now, from, to, "comes") });
  const cuts = [...new Set([0, now.text.length, ...pieces.map(({ at }) => at), ...now.spans.flat()])].sort((a, b) => a - b);
  cuts.forEach((from, i) => {
    const to = cuts[i + 1];
    if (to === undefined || now.spans.some(([a, b]) => from >= a && from < b)) return;
    pieces.push({ at: from, order: 2, parts: draw(now, from, to) });
  });
  const parts = pieces.sort((a, b) => a.at - b.at || a.order - b.order).flatMap(({ parts }) => parts);
  const { kind, starts, inside, level, head, item } = after;
  const lineEnds = [...endOf(was, usual, is).map((part) => ({ ...part, change: "goes" as const })), ...endOf(is, usual, was).map((part) => ({ ...part, change: "comes" as const }))];
  return { kind, starts, inside, level, head, item, side: "changed", parts: [...parts, ...lineEnds], was: was.before, now: is.after };
}

/** The page of a proposal, from `before`, which the agent read, to `proposed`. */
export function pageOf(before: string, proposed: string, pieces: readonly ViewPiece[]): Stretch[] {
  const [old, now] = [linesOf(before), linesOf(proposed)];
  const [was, is] = [looksOf(before), looksOf(proposed)];
  const usual = { crlf: isCRLF(before === "" ? proposed : before) };
  const out: Stretch[] = [];
  let [x, y] = [0, 0];
  const stays = (to: number) => {
    const rows: Row[] = [];
    for (; x < to; x++, y++) {
      const text = now[y].replace(/\n$/, "");
      rows.push(rowOf({ kind: "same", text, before: x + 1, after: y + 1 }, is[y], "stays", usual));
    }
    if (rows.length > 0) out.push({ piece: null, rows });
  };
  pieces.forEach((piece, i) => {
    stays(piece.before[0]);
    out.push({ piece: i, ...pieceOf(piece, was, is, usual) });
    [x, y] = [piece.before[1], piece.after[1]];
  });
  stays(old.length);
  return out;
}

function pieceOf(piece: ViewPiece, was: readonly LineLook[], is: readonly LineLook[], usual: { crlf: boolean }): { rows: Row[]; says: string; needsLines: boolean } {
  const removed = piece.lines.filter((line) => line.kind === "removed");
  const added = piece.lines.filter((line) => line.kind === "added");
  const rows: Row[] = [];
  const inPairs = removed.length === added.length && removed.every((line) => line.spans ?? line.alike);
  if (inPairs) {
    removed.forEach((line, i) => {
      const [before, after] = [was[line.before! - 1], is[added[i].after! - 1]];
      if (line.alike || sameLook(before, after)) rows.push(changedRow(line, added[i], before, after, usual));
      else rows.push(rowOf(line, before, "goes", usual), rowOf(added[i], after, "comes", usual));
    });
  } else {
    for (const line of removed) rows.push(rowOf(line, was[line.before! - 1], "goes", usual));
    for (const line of added) rows.push(rowOf(line, is[line.after! - 1], "comes", usual));
  }
  const drawn = rows.filter((row) => !isBare(row, rows));
  const seen = drawn.some((row) => row.side !== "changed" || row.parts.some((part) => part.change));
  return { rows: drawn.length > 0 ? drawn : rows.slice(0, 1), says: saysOf(removed, added, drawn), needsLines: piece.alike || !seen };
}

/** An empty line, or one of signs alone, among others that tell more. */
const isBare = (row: Row, rows: readonly Row[]) => (row.kind === "blank" || row.kind === "signs") && row.parts.length === 0 && rows.some((other) => other.kind !== "blank" && other.kind !== "signs" && (row.kind === "blank" || other.side === row.side));

// --- In words --------------------------------------------------------------------

const count = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text);
const TASKS: Record<string, string> = { " ": "open", x: "done", X: "done", "/": "half done", "-": "cancelled" };

/** What a piece does, in a few words. */
function saysOf(removed: readonly DiffLine[], added: readonly DiffLine[], rows: readonly Row[]): string {
  if (removed.length > 0 && removed.every((line) => line.alike)) return `Changes only what nobody sees: ${unseenChanges(removed, added)}`;
  if (rows.length === 1 && rows[0].side === "changed") {
    const joined = (change: "goes" | "comes") => {
      const stretches: string[] = [];
      let last: Part | null = null;
      for (const part of rows[0].parts) {
        if (part.change === change) {
          const text = part.of === "unseen" ? `[${part.text}]` : part.text;
          if (last?.change === change) stretches[stretches.length - 1] += text;
          else stretches.push(text);
        }
        if (part.change === undefined || part.change === change) last = part;
      }
      return stretches;
    };
    const [goes, comes] = [joined("goes"), joined("comes")];
    const quoted = (text: string) => (text.trim() === "" ? count(text.length, "space") : `“${short(text.trim())}”`);
    if (goes.length === 1 && comes.length === 1) return `${quoted(goes[0])} becomes ${quoted(comes[0])}`;
    if (goes.length === 0 && comes.length === 1) return `${quoted(comes[0])} is put in`;
    if (goes.length === 1 && comes.length === 0) return `${quoted(goes[0])} goes`;
    return `This line changes in ${count(Math.max(goes.length, comes.length), "place")}`;
  }
  if (removed.length === 1 && added.length === 1 && rows.length === 2) {
    const [was, is] = [rows[0].item?.task, rows[1].item?.task];
    const words = (row: Row) => row.parts.map((part) => part.text).join("");
    if (was !== undefined && is !== undefined && was !== is && words(rows[0]) === words(rows[1])) return `This task was ${TASKS[was] ?? `“${was}”`}, and becomes ${TASKS[is] ?? `“${is}”`}`;
  }
  const lines = (n: number, all: readonly DiffLine[]) => {
    const empty = all.filter((line) => line.text.trim() === "").length;
    return empty === n ? count(n, "empty line") : `${count(n, "line")}${empty > 0 ? ` (${empty} empty)` : ""}`;
  };
  if (removed.length === 0) return `${lines(added.length, added)} ${added.length === 1 ? "is" : "are"} put in`;
  if (added.length === 0) return `${lines(removed.length, removed)} ${removed.length === 1 ? "goes" : "go"}`;
  return `${lines(removed.length, removed)} ${removed.length === 1 ? "goes" : "go"}, and ${lines(added.length, added)} ${added.length === 1 ? "comes" : "come"} instead`;
}

/** What differs between lines that look the same: each kind once, with how many. */
export function unseenChanges(removed: readonly DiffLine[], added: readonly DiffLine[]): string {
  const said = new Map<string, number>();
  const say = (what: string) => said.set(what, (said.get(what) ?? 0) + 1);
  removed.forEach((was, i) => {
    const is = added[i];
    const before = said.size;
    let known = false;
    const add = (what: string) => ((known = true), say(what));
    const [a, b] = [was, is].map(({ text }) => text.replace(/\r$/, ""));
    if (!was.unended && !is.unended && was.text.endsWith("\r") !== is.text.endsWith("\r")) add(is.text.endsWith("\r") ? "the line's end becomes the one of Windows" : "the line's end becomes the one of a Mac");
    if (Boolean(was.unended) !== Boolean(is.unended)) add(is.unended ? "the last line loses its end" : "the last line gets an end");
    const [spaces, now] = [a, b].map((text) => text.length - text.trimEnd().length);
    if (spaces !== now) add(now > spaces ? "spaces come at the line's end" : "spaces at the line's end go");
    const codes = (text: string) => oddIn(text).map(({ code }) => code);
    const [had, has] = [codes(a), codes(b)];
    for (const code of has.filter((code) => !had.includes(code))) add(`the character ${code} comes`);
    for (const code of had.filter((code) => !has.includes(code))) add(`the character ${code} goes`);
    if (a !== b && a.normalize("NFC") === b.normalize("NFC")) add("its letters are written in another form");
    if (!known && said.size === before) add("characters that don't show");
  });
  return [...said].map(([what, n]) => (n === 1 ? what : `${what} (${n.toLocaleString("en-US")} lines)`)).join("; ");
}

// --- What Relievo changes on the page itself ---------------------------------------

export interface FollowUps {
  /** Lines of the page that change because it is renamed or moved, those that go and
   * those that come, as the page would be. */
  lines: DiffLine[];
  /** Where a line of the page as it would be is drawn: its number in the agent's text
   * or, when it is of a piece that is refused or stays, in the version it read; `follow`:
   * among `lines`. */
  placeOf(line: number): { now?: number; was?: number } | "follow" | null;
}

/** What `view` changes on the page besides the pieces that are taken, and where its
 * lines are in what is drawn. */
export function followUps(view: ProposalView, before: string, proposed: string): FollowUps {
  const { pieces, choice } = view;
  const chosen = pieces.length === 0 ? proposed : (chosenText(before, proposed, pieces, choice.taken) ?? proposed);
  const final = view.text ?? chosen;
  const difference = final === chosen ? [] : lineDiff(chosen, final);
  const lines = difference.filter((line) => line.kind !== "same");
  /** Lines of the page as it would be, by their place among the chosen ones. */
  const from = new Map<number, number>();
  for (const line of difference) if (line.kind === "same") from.set(line.after!, line.before!);
  const follow = new Set(lines.filter((line) => line.kind === "added").map((line) => line.after!));
  const taken = new Set(choice.taken);
  return {
    lines,
    placeOf(line) {
      if (follow.has(line)) return "follow";
      const at = final === chosen ? line : from.get(line);
      if (at === undefined || at < 1) return null;
      // Along the pieces: what of each is on the chosen page.
      let [x, y, c] = [0, 0, 0];
      for (const [i, piece] of pieces.entries()) {
        const same = piece.before[0] - x;
        if (at <= c + same) return { was: x + at - c, now: y + at - c };
        c += same;
        [x, y] = [piece.before[0], piece.after[0]];
        const size = taken.has(i) ? piece.after[1] - y : piece.before[1] - x;
        if (at <= c + size) return taken.has(i) ? { now: y + at - c } : { was: x + at - c };
        c += size;
        [x, y] = [piece.before[1], piece.after[1]];
      }
      return { was: x + at - c, now: y + at - c };
    },
  };
}
