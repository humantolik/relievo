// The pieces of a change: each can be taken or refused on its own, and the page is
// then made of the taken ones alone. Nothing here reads Markdown: a piece is lines
// of the file, so what isn't in one stays to the byte.
//
// A line changed next to another changed line is a piece of its own as long as each
// stays recognizable (a row of a table, an item of a list); lines that were put in,
// taken out or written anew together are one. Lines that only look the same are
// never in one piece with a change that shows.
//
// Rust doesn't cut a change up itself. It is told the pieces and which are taken,
// and holds them against both texts (`chosenText`, proposals.rs `chosen`): every line
// outside a piece has to be the same in both.

import { linesOf, type DiffLine } from "./lineDiff";

export interface Piece {
  /** Its lines in the version before and in the one after: from (counted from 0)
   * and to, which isn't in it any more. One of the two may be empty. */
  before: [from: number, to: number];
  after: [from: number, to: number];
  /** It changes only what nobody sees. */
  alike: boolean;
  /** Where it is in the difference it was cut from. */
  at: [from: number, to: number];
}

/** The pieces of a difference (lineDiff.ts), in order. */
export function piecesOf(difference: readonly DiffLine[]): Piece[] {
  const pieces: Piece[] = [];
  let [x, y] = [0, 0];
  /** `at`: the lines of the difference it is made of. (Where neighbouring lines are
   * pieces of their own, the removed ones come first there, then the added: each
   * piece then has the whole run, and `linesOfPiece` takes its own.) */
  const add = (removed: number, added: number, alike: boolean, at: [number, number]) => {
    const last = pieces[pieces.length - 1];
    if (alike && last?.alike && last.before[1] === x && last.after[1] === y) [last.before[1], last.after[1], last.at[1]] = [x + removed, y + added, at[1]];
    else pieces.push({ before: [x, x + removed], after: [y, y + added], alike, at });
    [x, y] = [x + removed, y + added];
  };
  for (let i = 0; i < difference.length; ) {
    if (difference[i].kind === "same") {
      [x, y, i] = [x + 1, y + 1, i + 1];
      continue;
    }
    if (difference[i].alike) {
      add(1, 1, true, [i, i + 2]);
      i += 2;
      continue;
    }
    const from = i;
    while (i < difference.length && difference[i].kind !== "same" && !difference[i].alike) i++;
    const removed = difference.slice(from, i).filter((line) => line.kind === "removed");
    const added = i - from - removed.length;
    if (removed.length === added && removed.every((line) => line.spans)) removed.forEach((_, n) => add(1, 1, false, [from + n, from + n + added + 1]));
    else add(removed.length, added, false, [from, i]);
  }
  // A last line without its end: what comes after it has to come along, or the two
  // would run into one line.
  const ends = difference.filter((line) => line.unended);
  const isUnended = (piece: Piece) => ends.some((line) => isIn(piece.before, line.before) || isIn(piece.after, line.after));
  const at = pieces.findIndex(isUnended);
  if (at >= 0 && at < pieces.length - 1) {
    const rest = pieces.splice(at);
    const last = rest[rest.length - 1];
    pieces.push({ before: [rest[0].before[0], last.before[1]], after: [rest[0].after[0], last.after[1]], alike: rest.every((piece) => piece.alike), at: [rest[0].at[0], last.at[1]] });
  }
  return pieces;
}

/** The lines of a piece, those that go and those that come, from the difference it was
 * cut from. */
export const linesOfPiece = (difference: readonly DiffLine[], { before, after, at }: Piece): DiffLine[] =>
  difference.slice(at[0], at[1]).filter((line) => line.kind !== "same" && (line.kind === "removed" ? isIn(before, line.before) : isIn(after, line.after)));

const isIn = ([from, to]: [number, number], line: number | undefined) => line !== undefined && line > from && line <= to;

/** `before` with the pieces numbered in `taken` as in `after`; null when `pieces`
 * aren't the difference between the two, or a line would run into the next. */
export function chosenText(before: string, after: string, pieces: readonly Pick<Piece, "before" | "after">[], taken: readonly number[]): string | null {
  const [a, b] = [linesOf(before), linesOf(after)];
  const chosen = new Set(taken);
  if (chosen.size !== taken.length || taken.some((i) => pieces[i] === undefined)) return null;
  const out: string[] = [];
  let [x, y] = [0, 0];
  /** The lines up to a piece, which have to be the same. */
  const same = (toX: number, toY: number): boolean => {
    if (toX < x || toX > a.length || toX - x !== toY - y) return false;
    for (; x < toX; x++, y++) {
      if (a[x] !== b[y]) return false;
      out.push(a[x]);
    }
    return true;
  };
  for (const [i, piece] of pieces.entries()) {
    const [[fromX, toX], [fromY, toY]] = [piece.before, piece.after];
    if (!same(fromX, fromY) || toX < fromX || toX > a.length || toY < fromY || toY > b.length || (toX === fromX && toY === fromY)) return null;
    for (const line of chosen.has(i) ? b.slice(fromY, toY) : a.slice(fromX, toX)) out.push(line);
    [x, y] = [toX, toY];
  }
  if (!same(a.length, b.length)) return null;
  return out.slice(0, -1).every((line) => line.endsWith("\n")) ? out.join("") : null;
}
