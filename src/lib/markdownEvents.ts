// A page's Markdown as micromark's events (GFM, plus the editor's wikilink and
// math block constructs), for what reads pages without the editor: the link
// finder (linkRewrite.ts) and the card's first line (pagePreview.ts).
//
// micromark works on the whole text at once, and two of its steps cost the
// square of it (measured 2026-12-22; a 5 MB page took minutes):
// - at the end of every list and quote it copies the page's whole list of
//   events (initialize/document.js);
// - it joins the pieces of plain text of a paragraph with one `splice` for each
//   (initialize/text.js), and pairs emphasis the same way.
// It also keeps every event of the page: gigabytes for 20 MB of links. So a
// page over `whole` characters is read in pieces, cut only where nothing above
// can reach across, and each piece's events can go before the next is read:
// - between blocks (`blockPieces`): before a line that starts at the margin
//   after a blank line, or a list item there after a line of a list or quote,
//   unless a code fence or an HTML block is still open; and between the rows of
//   a table, whose head is read again with the rows after the cut;
// - inside a paragraph too long for one piece (`textInParts`): between words,
//   where no code span, bracket or tag above is still open.
// Link definitions and footnotes are collected from the whole page first, since
// a link may come before them.
//
// What differs from reading it whole: a list or table cut in two is two, and
// emphasis isn't paired across two parts of one long paragraph. Every other
// event is the same (markdownEvents.test.ts), and so is every link found.

import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { mathBlockConstruct } from "../editor/syntax/math";
import { codes, markdownLineEnding, type Code, type Event, type Point, type Token } from "../editor/syntax/micromark";
import { wikilinkConstruct } from "../editor/syntax/wikilinks";

const extensions = [
  gfm(),
  {
    text: { [codes.leftSquareBracket]: wikilinkConstruct, [codes.exclamationMark]: wikilinkConstruct },
    flow: { [codes.dollarSign]: mathBlockConstruct },
  },
];

/** What micromark's own tokenizers are made of, as far as this file goes. */
type Chunk = string | Code;
interface Tokenizer {
  events: Event[];
  write(slice: Chunk[]): Event[];
  defineSkip(point: Point): void;
  _contentTypeTextTrailing?: boolean;
  _gfmTasklistFirstContentOfListItem?: boolean;
}
interface Parser {
  document(): Tokenizer;
  text(from: Point): Tokenizer;
  /** Identifiers of the link definitions and the footnotes found so far. */
  defined: Pick<string[], "includes" | "push">;
  gfmFootnotes?: Pick<string[], "includes" | "push">;
  lazy: Record<number, boolean>;
}
type FlowToken = Token & { _tokenizer?: { events: Event[] } };
type TextToken = Token & { _balanced?: boolean };

const newParser = () => parse({ extensions } as never) as unknown as Parser;
const chunksOf = (text: string) => preprocess()(text, undefined, true) as Chunk[];

/** The events of `body`, read whole. */
function parseEvents(body: string): Event[] {
  return postprocess(newParser().document().write(chunksOf(body)) as never) as unknown as Event[];
}

/** In characters. (Tests make them small, to cut everywhere.) */
export const PIECE_SIZES = {
  /** A body up to this long is read whole. */
  whole: 64_000,
  /** A piece is cut at the first place after this many. */
  piece: 16_000,
  /** So is a part of a long paragraph; one of more than `piece` is long. */
  part: 8_000,
  /** Text that can't hold a link ends a piece from this many on. */
  plain: 200,
};

export interface EventPiece {
  /** Where the piece starts in the body: its tokens' offsets count from here. */
  at: number;
  events: Event[];
}

/** The identifiers defined on a page, in place of micromark's list: it asks for
 * each `[…]` whether it is defined, every bracket times every definition. */
class Identifiers {
  readonly #known = new Set<string>();
  #added: string[] = [];
  includes = (id: string) => this.#known.has(id);
  push = (id: string) => {
    this.#added.push(id);
    return this.#known.add(id).size;
  };
  /** A piece is about to be read; `forget` takes back what it defined. */
  start() {
    this.#added = [];
  }
  forget() {
    for (const id of this.#added) this.#known.delete(id);
  }
}

/**
 * The events of `body`, piece by piece, in order. `linksOnly`: asked before
 * text that holds no link, definition or start of a code fence or HTML block;
 * true passes over it. A piece has to be used before the next one is asked for.
 */
export function* eventPieces(body: string, linksOnly: () => boolean = () => false): Generator<EventPiece> {
  if (body.length <= PIECE_SIZES.whole) {
    yield { at: textStart(body), events: parseEvents(body) };
    return;
  }
  const parser = Object.assign(newParser(), { defined: new Identifiers(), gfmFootnotes: new Identifiers() });
  // A first reading, only as far as micromark reads definitions.
  if (body.includes("]:")) {
    const pieces = blockPieces(body, parser, () => true);
    while (!pieces.next().done);
  }
  textInParts(parser);
  for (const { at, events, head } of blockPieces(body, parser, linksOnly)) {
    const read = postprocess(events as never) as unknown as Event[];
    yield { at, events: head === 0 ? read : read.filter(([, token]) => token.start.offset >= head) };
  }
}

/** Where a body's text starts: micromark skips a byte order mark at the start,
 * and doesn't count it. */
const textStart = (body: string) => (body.startsWith("\uFEFF") ? 1 : 0);

// --- Between blocks -----------------------------------------------------------

/** Where a piece can end, a line at the margin: after a blank line, or before a
 * list item or a table's row. */
const CUTS = /\n(?:[ \t]*\r?\n(?=\S)|(?=(?:[-*+]|\d{1,9}[.)]) \S)|(?=\|))/g;
type Cut = "blank" | "item" | "row";
/** What a text without any link in it, or anything that reaches past it, never
 * holds: brackets and tags, the marks of a code fence, and an indented line that
 * can be code (`headAfter`). */
const MAY_MATTER = /[\]<]|```|~~~|(?:^|\n[ \t\r]*\n)[ \t]/;
const ONE_ITEM = /^(?:[-*+]|\d{1,9}[.)]) .*\r?\n$/;
const ONE_ROW = /^\|.*\r?\n$/;

/** The pieces, before `postprocess`. */
function* blockPieces(body: string, parser: Parser & { defined: Identifiers }, passOver: () => boolean): Generator<EventPiece & { head: number }> {
  const cuts = new RegExp(CUTS);
  let start = textStart(body);
  let from = start;
  /** What the last cut was, and how long the piece has to get before it is tried
   * again, once something in it was found to reach past the cut. */
  let above: Cut = "blank";
  let need = 0;
  /** Inside a table: its first two lines, read again before its rows. */
  let head = "";

  /** The piece up to `end`, or null when something in it reaches past that. */
  const read = (end: number): (EventPiece & { head: number }) | null => {
    const text = head + body.slice(start, end);
    parser.lazy = {};
    parser.defined.start();
    const events = parser.document().write(chunksOf(text));
    const next = end === body.length ? "" : headAfter(events, text, above);
    if (next === null) {
      // (Cut short, it may have read a definition that isn't one. A footnote is
      // one by its first line alone.)
      parser.defined.forget();
      need = 2 * (end - start);
      return null;
    }
    const piece = { at: start - head.length, events, head: head.length };
    head = next;
    start = end;
    need = 0;
    return piece;
  };
  /** Whether [from, to), up to a `below` cut, is known to hold no link and to
   * reach past nothing, when a piece can start at `from`. */
  const isPlain = (to: number, below: Cut) => {
    const block = body.slice(from, to);
    if (MAY_MATTER.test(block)) return false;
    return below === "blank" || (below === "item" ? ONE_ITEM.test(block) : head !== "" && start === from && ONE_ROW.test(block));
  };

  while (from < body.length) {
    const cut = cuts.exec(body);
    const to = cut ? cuts.lastIndex : body.length;
    const below: Cut = !cut || cut[0].length > 1 ? "blank" : body[to] === "|" ? "row" : "item";
    if (start < from && to - from >= PIECE_SIZES.plain && from - start >= need && isPlain(to, below)) {
      const piece = read(from);
      if (piece) yield piece;
    }
    above = below;
    if (start === from && isPlain(to, below) && passOver()) {
      start = to;
      if (below !== "row") head = "";
    } else if (to === body.length || to - start >= Math.max(PIECE_SIZES.piece, need)) {
      const piece = read(to);
      if (piece) yield piece;
    }
    from = to;
  }
}

/**
 * What the next piece needs before it (a table's first two lines, else ""), or
 * null when it can't be read apart: something at the end of this one (its
 * `events` before `postprocess`, and its `text`) goes on past the `cut`. A list,
 * quote or footnote ends there, as a line at the margin that isn't its text
 * ends it; after a blank line everything does but a code fence or an HTML block
 * without its end, and an indented code block, which micromark lets go on (so no
 * `3.` starts a list there); before a row only a table can be cut.
 */
function headAfter(events: readonly Event[], text: string, cut: Cut): string | null {
  const last = events[events.length - 1][1] as FlowToken;
  if (last.type !== "chunkFlow") return cut === "row" ? null : "";
  const flow = last._tokenizer!.events;
  let i = flow.length - 1;
  while (i > 0 && /^(?:lineEnding|linePrefix)/.test(flow[i][1].type)) i--;
  const block = flow[i]?.[1];
  /** The end of the last `type` in the block, and how many there are. */
  const inBlock = (type: string) => {
    let found = 0;
    let end = 0;
    for (let k = i; k >= 0 && !(flow[k][1] === block && flow[k][0] === "enter"); k--) {
      if (flow[k][0] !== "exit" || flow[k][1].type !== type) continue;
      if (found++ === 0) end = flow[k][1].end.offset;
    }
    return { found, end };
  };
  if (cut === "blank") {
    if (block?.type === "codeIndented") return null;
    if (block?.type === "htmlFlow") return block.end.offset < text.length ? "" : null;
    return block?.type === "codeFenced" && inBlock("codeFencedFence").found < 2 ? null : "";
  }
  if (cut === "item" || block?.type !== "table") return null;
  const head = text.slice(block.start.offset, inBlock("tableDelimiterRow").end) + "\n";
  return head.length <= PIECE_SIZES.piece / 4 ? head : null;
}

// --- Inside a long paragraph ----------------------------------------------------

/** Some of a paragraph's text, as micromark hands it over: a line, or a piece of one. */
interface Unit {
  start: Point;
  stream: Chunk[];
  length: number;
  /** The start of a line: its place is told to the tokenizer (`defineSkip`). */
  newLine: boolean;
}

/** Makes `parser` read a long paragraph in parts. */
function textInParts(parser: Parser) {
  const whole = parser.text;
  parser.text = (from) => {
    const units: Unit[] = [];
    let length = 0;
    let start = from;
    let newLine = false;
    // (A task's `[ ]` counts at the start of the item's text only.)
    let firstOfItem: boolean | undefined;
    const text: Tokenizer = {
      // (The same list all along: micromark takes it before it writes.)
      events: [],
      defineSkip(point) {
        start = point;
        newLine = true;
      },
      write(stream) {
        if (units.length === 0) firstOfItem = text._gfmTasklistFirstContentOfListItem;
        for (const unit of unitsOf(stream, start, newLine)) {
          units.push(unit);
          length += unit.length;
        }
        if (stream[stream.length - 1] !== null) return [];
        const read = (some: readonly Unit[], last: boolean) => {
          const tokenizer = whole(some[0].start);
          if (last) tokenizer._contentTypeTextTrailing = text._contentTypeTextTrailing;
          if (some[0] === units[0]) tokenizer._gfmTasklistFirstContentOfListItem = firstOfItem;
          for (const { start, stream } of linesOf(some)) {
            if (start !== some[0].start) tokenizer.defineSkip(start);
            tokenizer.write(stream);
          }
          if (!last) tokenizer.write([null]);
          return tokenizer.events;
        };
        if (length <= PIECE_SIZES.piece) for (const event of read(units, true)) text.events.push(event);
        else for (const events of parts(units, read)) for (const event of events) text.events.push(event);
        return text.events;
      },
    };
    return text;
  };
}

/** A line, or, of a long one, its pieces, cut before spaces. */
function* unitsOf(stream: readonly Chunk[], from: Point, newLine: boolean): Generator<Unit> {
  let unit: Unit = { start: from, stream: [], length: 0, newLine };
  for (const chunk of stream) {
    let rest = chunk;
    while (typeof rest === "string" && rest.length > PIECE_SIZES.part) {
      const space = rest.indexOf(" ", PIECE_SIZES.part);
      if (space < 0) break;
      add(unit, rest.slice(0, space));
      yield unit;
      // (As the tokenizer counts: every character of a line is a column.)
      const { column, offset } = unit.start;
      unit = { start: { ...unit.start, column: column + unit.length, offset: offset + unit.length }, stream: [], length: 0, newLine: false };
      rest = rest.slice(space);
    }
    add(unit, rest);
  }
  yield unit;
}

/** Adds to a unit's stream; its length is that in the file. */
function add(unit: Unit, chunk: Chunk) {
  unit.stream.push(chunk);
  unit.length += textOf([chunk]).length;
}

/** The units' lines, each as one new stream: micromark adds to the first it is
 * given, and can't have two strings next to each other in one. */
function linesOf(units: readonly Unit[]): Pick<Unit, "start" | "stream">[] {
  const lines: Pick<Unit, "start" | "stream">[] = [];
  for (const unit of units) {
    if (lines.length === 0 || unit.newLine) lines.push({ ...unit, stream: [] });
    const { stream } = lines[lines.length - 1];
    for (const chunk of unit.stream) {
      const before = stream[stream.length - 1];
      if (typeof chunk === "string" && typeof before === "string") stream[stream.length - 1] = before + chunk;
      else stream.push(chunk);
    }
  }
  return lines;
}

/** The events of a long paragraph, read in parts: each ends where nothing in it
 * is open, before what is (a stray backtick, say), or goes on until it closes. */
function* parts(units: readonly Unit[], read: (units: readonly Unit[], last: boolean) => Event[]): Generator<Event[]> {
  const openIn = whatStaysOpen(units);
  let from = 0;
  let want = PIECE_SIZES.part;
  while (from < units.length) {
    let to = from;
    for (let length = 0; to < units.length && length < want; to++) length += units[to].length;
    for (;;) {
      const last = to === units.length;
      const events = read(units.slice(from, to), last);
      const open = last ? null : openIn(events, from, to);
      if (open === null) {
        yield events;
        from = to;
        want = PIECE_SIZES.part;
        break;
      }
      // Up to the unit that holds it, unless the part starts there.
      do to--;
      while (to > from && units[to].start.offset > open);
      if (to > from) continue;
      want *= 2;
      break;
    }
  }
}

const TAG_START = /<(?:[A-Za-z/!?]|$)/;

/**
 * Where the first thing in a part (`events`) is that the text from unit `to` on
 * could still close, so that reading the two apart would read it otherwise;
 * null when there is none. What micromark couldn't close in the part it leaves
 * as plain text:
 * - a run of backticks, with a run as long after it;
 * - a `[` without its `]`, and a `](` without its `)`;
 * - a `<` that could start a tag;
 * - a `[[` without its `]]` on the line (as plain text or as a link's `[`);
 * - a `$`, when a wikilink in the paragraph holds one (wikilinks.ts,
 *   `mathOpenBefore`);
 * - `*`, `_` or `~` that could open emphasis, only when a tag in the paragraph
 *   holds one: they matter to no link, but split the text a tag that micromark
 *   doesn't know is looked for in (`<img src=a/b_c.png>`, linkRewrite.ts).
 */
function whatStaysOpen(units: readonly Unit[]): (events: readonly Event[], from: number, to: number) => number | null {
  const text = units.map((unit) => textOf(unit.stream)).join("");
  /** Where each unit starts in it, and the last run of backticks of each length. */
  const starts: number[] = [];
  units.reduce((at, unit) => (starts.push(at), at + unit.length), 0);
  const ticks = new Map<number, number>();
  for (const run of text.matchAll(/`+/g)) ticks.set(run[0].length, run.index);
  const lastClose = text.lastIndexOf("]]");
  const dollars = wikilinkHoldsDollar(text);
  const emphasis = /<[A-Za-z][^>\n]*[*_~]/.test(text);
  return (events, from, to) => {
    // A `[[` whose line goes on past the part, where its `]]` may be.
    if (!units[to].newLine && lastClose >= starts[to]) {
      const part = text.slice(starts[from], starts[to]);
      const line = part.slice(part.lastIndexOf("\n") + 1);
      const open = line.indexOf("[[", line.lastIndexOf("]]") + 1);
      if (open >= 0) return units[to].start.offset - line.length + open;
    }
    for (const [kind, token, context] of events) {
      if (kind !== "enter" || token.type !== "data") continue;
      const text = context.sliceSerialize(token);
      const places = [
        emphasis && token._open ? 0 : -1,
        (token as TextToken)._balanced ? -1 : text.indexOf("["),
        text.indexOf("]("),
        dollars ? text.indexOf("$") : -1,
        text.search(TAG_START),
      ];
      if (text.includes("`")) for (const run of text.matchAll(/`+/g)) if (ticks.get(run[0].length)! >= starts[to]) places.push(run.index);
      const first = places.filter((place) => place >= 0);
      if (first.length > 0) return token.start.offset + Math.min(...first);
    }
    return null;
  };
}

/** Whether a `$` comes in `[[…]]` somewhere. An escaped `]` doesn't close one. */
function wikilinkHoldsDollar(text: string): boolean {
  if (!text.includes("$")) return false;
  let close = -1;
  for (let open = text.indexOf("[["); open >= 0; open = text.indexOf("[[", open + 2)) {
    while (close < open + 2 || text[close - 1] === "\\") {
      close = text.indexOf("]]", Math.max(close + 1, open + 2));
      if (close < 0) return false;
    }
    if (/^[^\n]*\$/.test(text.slice(open, close))) return true;
  }
  return false;
}

/** A stream's text, as long as its places in the file say. */
function textOf(stream: readonly Chunk[]): string {
  return stream
    .map((chunk) => (typeof chunk === "string" ? chunk : chunk === null || chunk === codes.virtualSpace ? "" : chunk === codes.carriageReturnLineFeed ? "\r\n" : markdownLineEnding(chunk) ? "\n" : " "))
    .join("");
}
