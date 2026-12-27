// Whether a page put together from its source (keptSource.ts) reads as the page
// on screen: the check no text gets past on its way to the disk.
//
// Reading back all of it takes a second on a page of 400 KB. But a block that is
// there as in the page's source, with the space around it as it was, reads as it
// did when the page was opened, as long as the text above it leaves nothing open.
// So the page is cut into pieces where that is certain, and only the pieces with
// something new in them are read, each once (`#verdicts`).
//
// A cut is certain at a blank line with, below it, a line that starts at the very
// left. A blank line ends a paragraph, a quote, a table, most HTML and `$$`; a
// line at the left ends a list, a footnote and indented code, unless a list is
// followed by a list (never cut). What a blank line doesn't end, a code fence or a
// `<!--` left open, would have taken in the text below it in the source too, so a
// block from the source that had something below it was closed. (And it had to have
// a blank line above it there as well, or it may have been read otherwise.) For a piece with
// something new in it, it is tried: it is read with a line of text below it, which
// must come out as a line of its own.
//
// Labels reach across all cuts: a link definition or a footnote anywhere on the
// page makes a `[label]` elsewhere mean something. A piece is read with the ones
// its labels name. And as long as the page has no label it didn't have (or none that
// is in brackets anywhere else), and every one its links need, the pieces that aren't
// read again read as before; where that isn't so, the whole page is read. (A footnote
// that is gone or given twice changes nothing: its mark is written `[^1]` either way.)

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { BlockWriter } from "./blockWriter";
import type { Composed, KeptSource, Source } from "./keptSource";
import { isBlankLine } from "./syntax/emptyBlocks";

/** Text above and below which no block goes on (see the top of the file). */
const isCut = (space: string) => /^[ \t]*\n[ \t]*\n/.test(space) && /\n[ \t]*\n$/.test(space) && !/\n[ \t]*\n[ \t]+\S/.test(space);
const CLOSED = /^[ \t]*\n[ \t]*\n\s*\S/;

/** The line read below a piece. */
const END = "zqxendofpiecexqz";

/** remark's own way with labels (micromark-util-normalize-identifier). */
const normal = (label: string) =>
  label
    .replace(/[\t\n\r ]+/g, " ")
    .replace(/^ | $/g, "")
    .toLowerCase()
    .toUpperCase()
    .toLowerCase();
/** What stands in brackets in a text: every label in it, and more. */
function inBrackets(text: string): Set<string> {
  const found = new Set<string>();
  for (const [, label] of text.matchAll(/\[((?:\\[^]|[^[\]\\])+)\]/g)) found.add(normal(label));
  return found;
}
/** Whether definitions given twice are all there as they stood: of two, the first one counts. */
function sameOrder(text: string, { text: was, labels: { definitions } }: Source): boolean {
  if (!repeats(definitions)) return true;
  const twice = definitions.filter(({ id }) => definitions.filter((other) => other.id === id).length > 1);
  let at = 0;
  return twice.every(({ from, to }) => {
    const place = text.indexOf(was.slice(from, to), at);
    at = place + to - from;
    return place >= 0;
  });
}
const repeats = (ids: readonly { id: string }[]) => new Set(ids.map(({ id }) => id)).size < ids.length;

/** Blocks that are read together (`end`: the one after them), and where their text is. */
export interface Piece {
  first: number;
  end: number;
  from: number;
  to: number;
}

/** What came out of reading a piece. */
interface Reading {
  /** The app writes the same for it as for the blocks on screen. */
  fine: boolean;
  /** Its links need only definitions the page has for them. */
  labels: boolean;
  /** The labels of definitions and footnotes (`^1`) in it that the page as opened didn't have. */
  added: string[];
}

export class ReadBack {
  readonly #writer: BlockWriter;
  readonly #parse: (markdown: string) => ProseNode | null;
  readonly #kept: KeptSource;
  /** What was read already, by its text, the labels read with it and the blocks it was compared with. */
  readonly #readings = new Map<string, Reading>();

  /** `parse` reads Markdown as a page is read when it is opened; `kept` hears the labels in it. */
  constructor(writer: BlockWriter, parse: (markdown: string) => ProseNode | null, kept: KeptSource) {
    this.#writer = writer;
    this.#parse = parse;
    this.#kept = kept;
  }

  /** The pieces of `page` that read as something else than `blocks`, the page on
   * screen; null when only the whole page can tell. */
  wrong(page: Composed, blocks: readonly ProseNode[]): Piece[] | null {
    const { source } = this.#kept;
    if (!source || page.places.length !== blocks.length || !sameOrder(page.text, source)) return null;
    const pieces = this.#pieces(page, source);
    const wrong: Piece[] = [];
    for (const piece of pieces) {
      const reading = this.#read(page.text.slice(piece.from, piece.to), blocks.slice(piece.first, piece.end), piece.end < blocks.length, page, source);
      if (!reading.labels) return null;
      // One more definition or footnote is the page's business where anything else has its label in brackets.
      const others = `${page.text.slice(0, piece.from)}\n\n${page.text.slice(piece.to)}`;
      if (reading.added.length && [...inBrackets(others)].some((label) => reading.added.includes(label))) return null;
      if (!reading.fine) wrong.push(piece);
    }
    return wrong;
  }

  /** Whether a whole page reads as the one the app writes as `own`. */
  whole(text: string, own: string): boolean {
    const key = [text, own].join("\u0000");
    if (this.#whole?.key !== key) {
      const reopened = (markdown: string) => {
        const blocks: ProseNode[] = [];
        this.#parse(markdown)?.forEach((node) => blocks.push(node));
        while (blocks.length > 0 && isBlankLine(blocks.at(-1)!)) blocks.pop();
        return this.#writer.write(blocks).text;
      };
      const read = reopened(text);
      this.#whole = { key, fine: read === own || read === reopened(own) };
    }
    return this.#whole.fine;
  }
  /** The whole page read last, with what came of it. */
  #whole: { key: string; fine: boolean } | null = null;

  /** The pieces of a page that have to be read. */
  #pieces({ text, places, found, sameEnd, needed }: Composed, source: Source): Piece[] {
    const were = this.#kept.blocks;
    const n = places.length;
    // A definition in a block (a quote, a list) that no link needs any more shows as text there.
    const useless = source.definitions.filter(({ id }) => !needed.has(id));
    /** In the page as in its source. */
    const same = places.map(({ from, to }, i) => {
      if (!found[i].kept) return false;
      const was = were[found[i].of];
      if (useless.some((d) => d.from >= was.from && d.to <= was.to)) return false;
      return to - from === was.to - was.from && text.slice(from, to) === source.text.slice(was.from, was.to);
    });
    /** Whether a block had something below it in the source, after a blank line. */
    const closed = (of: number) => {
      const next = of + 1 < were.length ? were[of + 1] : null;
      return CLOSED.test(next ? `${source.text.slice(were[of].to, next.from)}x` : source.text.slice(were[of].to));
    };
    /** Indented code: remark takes what comes below it, after a blank line too, as if it were right below text. */
    const wasIndented = (of: number) => were[of].type === "code" && !/^[ \t]*[`~]/.test(source.text.slice(were[of].from, were[of].from + 20));
    /** Whether a block had nothing right above it in the source, a blank line at least:
     * right below a paragraph less can start (a list numbered from 2 can't). */
    const opened = (i: number) => {
      const { of, kept } = found[i];
      return kept && (of === 0 || (!wasIndented(of - 1) && /\n[ \t]*\n[ \t]*$/.test(source.text.slice(were[of - 1].to, were[of].from))));
    };
    const spaceBelow = (i: number) => text.slice(places[i].to, i + 1 < n ? places[i + 1].from : text.length);
    const isListAt = (i: number) => {
      const [line] = text.slice(places[i].from, places[i].to).split("\n", 1);
      // (`- - -` is a divider.)
      return /^(?:[*+-]|[0-9]{1,9}[.)])(?:[ \t]|$)/.test(line) && !/^([*-])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
    };
    const cutBelow = (i: number) => {
      const last = i + 1 === n;
      if (last && same[i] && sameEnd) return true;
      if (!last && found[i].kept && wasIndented(found[i].of)) return false;
      if (same[i] && !closed(found[i].of)) return false;
      if (last) return isCut(`${spaceBelow(i)}\n\n`);
      return isCut(spaceBelow(i)) && /[^ \t\n]/.test(text[places[i + 1].from] ?? "") && !(isListAt(i) && isListAt(i + 1));
    };
    /** With the same block below it as in the source, and the same space between them. */
    const sameBelow = (i: number) =>
      found[i + 1].of === found[i].of + 1 && spaceBelow(i) === source.text.slice(were[found[i].of].to, were[found[i + 1].of].from);
    const pieces: Piece[] = [];
    for (let first = 0, end = 0; first < n; first = end) {
      for (end = first + 1; end < n && !cutBelow(end - 1); ) end++;
      const above = first === 0 ? text.slice(0, places[0].from) : "";
      const top = above === "" || isCut(`\n\n${above}`);
      const bottom = cutBelow(end - 1);
      let asBefore = bottom && opened(first) && (top || found[0].of === 0);
      for (let i = first; i < end && asBefore; i++) asBefore = same[i] && (i + 1 === end || sameBelow(i));
      if (!asBefore) pieces.push({ first, end, from: top ? places[first].from : 0, to: bottom ? places[end - 1].to : text.length });
    }
    return pieces;
  }

  /** Reads one piece, against the blocks on screen. `goesOn`: more blocks follow them. */
  #read(text: string, blocks: readonly ProseNode[], goesOn: boolean, page: Composed, source: Source): Reading {
    const { definitions, footnotes } = source.labels;
    const named = inBrackets(text);
    const defined = definitions.filter(({ id }) => named.has(id));
    // A definition in here can be there for a link elsewhere: it isn't one without a use.
    const uses = defined.filter(({ id }) => page.needed.has(id)).map(({ id }) => ` [x][${id}]`);
    const below = [
      `${END}${uses.join("")}`,
      ...defined.map(({ from, to }) => source.text.slice(from, to)),
      ...footnotes.filter(({ id }) => named.has(`^${id}`)).map(({ id }) => `[^${id}]: x`),
    ].join("\n\n");
    const own = this.#writer.write(blocks, goesOn).text;
    const key = [text, below, own, String(goesOn)].join("\u0000");
    const known = this.#readings.get(key);
    if (known) return known;
    if (this.#readings.size > 500) this.#readings.clear();

    /** What the app writes for a text read there, with the labels in it. */
    const reopened = (piece: string) => {
      // (The line break above it: a byte order mark counts only where a file starts.)
      const doc = this.#parse(`\n${piece}\n\n${below}\n`);
      const { labels } = this.#kept;
      const inside: ProseNode[] = [];
      let ends = false;
      doc?.forEach((node) => {
        ends ||= node.type.name === "paragraph" && node.textContent.startsWith(END);
        if (!ends) inside.push(node);
      });
      const isIn = ({ from }: { from: number }) => from <= piece.length;
      return {
        own: ends ? this.#writer.write(inside, goesOn).text : null,
        definitions: labels?.definitions.filter(isIn) ?? [],
        references: labels?.references.filter(isIn) ?? [],
        footnotes: labels?.footnotes.filter(({ at }) => at <= piece.length).map(({ id }) => id) ?? [],
      };
    };
    const read = reopened(text);
    const reading: Reading = {
      // Where the app's own text reads back as something else than the page, that is what counts.
      fine: read.own !== null && (read.own === own || read.own === reopened(own).own),
      labels: read.references.every(({ id }) => page.needed.has(id)),
      added: [
        ...read.definitions.filter(({ id }) => !definitions.some((d) => d.id === id)).map(({ id }) => id),
        ...read.footnotes.filter((id) => !footnotes.some((f) => f.id === id)).map((id) => `^${id}`),
      ],
    };
    this.#readings.set(key, reading);
    return reading;
  }
}
