// A save writes again only what was changed (tester 1, finding 12).
//
// The editor's document has no notation: turned into Markdown, every block of a
// page comes out in the app's own (`-` bullets, aligned tables, `***`, ATX
// headings, links in place of `[text][1]`), so one word changed on a page from
// elsewhere rewrote other lines all over it. Here the page's source is
// remembered, block by block, with what the app itself wrote for each block when
// the page was opened. On a save, a block for which the app writes the same as
// then hasn't changed, and gets its source back, byte for byte, with the blank
// lines (and link definitions) between it and the next one. Undo everything, and
// the file is what it was.
//
// A list, a quote or a table something was changed in is put together the same
// way from its items, blocks or rows, so in a long list, too, only the changed
// item is written again. Its marker stays the file's: `*`, `+` or `)`, and its
// number: a list `1) 2) 10)` keeps them, one numbered `1. 1. 1.` goes on so. When
// items come or go, a list that counted up is numbered again, and one with gaps
// keeps its numbers as long as they still go up.
//
// Notation is context: a source can mean something else next to a new
// neighbour. So before such a text is used, it is read back the way the page is
// opened, and what the app then writes must be what it writes for the page
// (readBack.ts). Where it isn't, the changed blocks there are written whole the
// app's way, and if that doesn't do either, the blocks next to them are too.

import { align, alignKeys } from "../lib/align";
import type { MdNode } from "./syntax/inline";
import type { StringifyState } from "./syntax/types";

/** Blocks that hold blocks, and are put together from them. */
const CONTAINERS = new Set(["root", "list", "listItem", "blockquote"]);

/** A block as the app writes it. */
export interface Written {
  type: string;
  /** Its text, without the prefixes of what it is in. */
  text: string;
  /** Blank lines between it and the next block; -1: a comment keeps the two apart. */
  blanks: number;
  ordered: boolean;
  children?: Written[];
}

/** A block of the page's source: where it is, and the blocks in it. */
export interface SourceBlock {
  type: string;
  from: number;
  to: number;
  children?: SourceBlock[];
}

/** A link definition (`[1]: url`), and whether links are read through it. */
export interface Definition {
  id: string;
  from: number;
  to: number;
  url: string;
  title: string;
}

/** A link or image written with a label: `[text][1]`, `[text][]` or `[text]`. */
interface Reference {
  id: string;
  from: number;
  to: number;
}

/** The labels of a text: what stands in one place of a page and is read through another. */
export interface Labels {
  /** Every link definition, those no link uses too. */
  definitions: Definition[];
  references: Reference[];
  /** Footnotes (`[^1]: …`): a `[^1]` is one only where the page has it. */
  footnotes: { id: string; at: number }[];
}

/** A page as it was opened. */
export interface Source {
  text: string;
  root: SourceBlock;
  /** The definitions links are read through (in document order), which are no blocks of the page. */
  definitions: Definition[];
  labels: Labels;
}

/** A block of the page as opened: its source, and what the app writes for it. */
export interface Known {
  written: Written;
  source: SourceBlock;
  children?: Known[];
}

// --- Reading --------------------------------------------------------------------

/** A list item's marker, and what comes before its first block. */
const ITEM_HEAD = /(?:[*+-]|[0-9]{1,9}[.)])(?:[ \t]*(?:\n[ \t>]*)?)/y;
const MARKER = /^(?:[*+-]|([0-9]{1,9})([.)]))/;
/** The sign of a list's first marker: its bullet, or what follows its numbers. */
export const signOf = (list: string) => MARKER.exec(list)?.[2] ?? list[0];

/** A marker for a list that isn't one of `avoid`: of the list above it, and the one below if that can be. */
const otherSign = (avoid: string) => [...(/[.)]/.test(avoid) ? ".)" : "-*+")].find((sign) => !avoid.includes(sign)) ?? (avoid[0] === "." ? ")" : ".");
/** An item that holds a divider with its list's own sign in it (`* ***`) would be a divider. */
const holdsDivider = (item: string) => item.replace(/^([*-])([ \t]+)\1{3,}(?=[ \t]*(?:\n|$))/, (_, sign: string, spaces: string) => `${sign}${spaces}${sign === "*" ? "---" : "***"}`);

/** Where a block's last line ends, without the blank lines a list or quote took in. */
function lastOf(node: MdNode): number {
  const last = CONTAINERS.has(node.type) ? node.children?.at(-1) : undefined;
  return last ? lastOf(last) : (node.position?.end.offset ?? -1);
}

/** The labels in remark's tree of a text, before Milkdown's own steps take them out of it. */
export function labelsOf(tree: MdNode): Labels {
  const labels: Labels = { definitions: [], references: [], footnotes: [] };
  const collect = (node: MdNode) => {
    const id = node.identifier as string | undefined;
    if (id !== undefined) {
      const [from, to] = [node.position?.start.offset ?? -1, node.position?.end.offset ?? -1];
      if (node.type === "linkReference" || node.type === "imageReference") labels.references.push({ id, from, to });
      else if (node.type === "definition") labels.definitions.push({ id, from, to, url: String(node.url ?? ""), title: String(node.title ?? "") });
      else if (node.type === "footnoteDefinition") labels.footnotes.push({ id, at: from });
    }
    node.children?.forEach(collect);
  };
  collect(tree);
  return labels;
}

/** The page's blocks, from remark's tree of its source, before Milkdown's own
 * steps take the link definitions out of it. */
export function readSource(tree: MdNode, text: string): Source {
  const labels = labelsOf(tree);
  const used = new Set(labels.references.map(({ id }) => id));
  const definitions: Definition[] = [];
  const seen = new Set<string>();
  const read = (node: MdNode): SourceBlock => {
    const block: SourceBlock = { type: node.type, from: node.position?.start.offset ?? -1, to: node.position?.end.offset ?? -1 };
    if (!CONTAINERS.has(node.type)) return block;
    block.children = (node.children ?? []).flatMap((child) => {
      const inner = read(child);
      if (child.type !== "definition") return [inner];
      const id = child.identifier as string;
      const first = !seen.has(id);
      seen.add(id);
      // One that links use is no block of its own (editorSetup.ts keeps the others as one).
      if (!first || !used.has(id)) return [inner];
      definitions.push({ id, from: inner.from, to: inner.to, url: String(child.url ?? ""), title: String(child.title ?? "") });
      return [];
    });
    // Blank lines a list or quote took in at its end are between it and what follows.
    if (node.type !== "root") block.to = lastOf(node);
    const head = block.children[0];
    if (node.type === "listItem" && head) {
      // A task's text starts after its box: the block, here, with it.
      ITEM_HEAD.lastIndex = block.from;
      const start = block.from + (ITEM_HEAD.exec(text)?.[0].length ?? 0);
      if (start < head.from) head.from = start;
    }
    return block;
  };
  const root = read(tree);
  return { text, root, definitions: definitions.sort((a, b) => a.from - b.from), labels };
}

/** The block as opened, with the blocks in it where the two sides agree on them. */
function know(written: Written, source: SourceBlock): Known {
  const [inside, from] = [written.children, source.children];
  const known: Known = { written, source };
  if (inside && from && inside.length === from.length && from.every((block) => block.from >= 0)) {
    known.children = inside.map((child, i) => know(child, from[i]));
  }
  return known;
}

// --- What the app writes -----------------------------------------------------------

let recording: ((root: Written) => void) | null = null;

/** Runs `write`, which turns a document into Markdown, and gives the blocks it wrote too. */
export function recorded(write: () => string): { text: string; root: Written } {
  let root: Written | null = null;
  recording = (written) => (root = written);
  try {
    const text = write();
    if (!root) throw new Error("What was written wasn't noted.");
    return { text, root };
  } finally {
    recording = null;
  }
}

/** Writes the page with `write` (remark-stringify's `root`), noting what each block came out as. */
export function noting(tree: MdNode, state: StringifyState, write: () => string): string {
  const note = recording;
  if (!note) return write();
  const texts = new Map<MdNode, string>();
  const handle = state.handle;
  const noted = (node: MdNode, parent: MdNode | undefined, ...rest: never[]) => {
    const text = (handle as (...args: unknown[]) => string)(node, parent, ...rest);
    if (parent && CONTAINERS.has(parent.type)) texts.set(node, text);
    return text;
  };
  // remark looks the handlers up on it.
  state.handle = Object.assign(noted, handle) as unknown as typeof state.handle;
  let text: string;
  try {
    text = write();
  } finally {
    state.handle = handle;
  }
  const blanks = (left: MdNode, right: MdNode, parent: MdNode) => {
    for (let i = state.join.length - 1; i >= 0; i--) {
      const result = state.join[i](left as never, right as never, parent as never, state);
      if (result === true || result === 1) return 1;
      if (typeof result === "number") return result;
      if (result === false) return -1;
    }
    return 1;
  };
  const block = (node: MdNode, next: MdNode | undefined, parent: MdNode | undefined): Written => ({
    type: node.type,
    text: texts.get(node) ?? "",
    blanks: next && parent ? blanks(node, next, parent) : 1,
    ordered: node.ordered === true,
    ...(CONTAINERS.has(node.type) && { children: (node.children ?? []).map((child, i, all) => block(child, all[i + 1], node)) }),
  });
  note({ ...block(tree, undefined, undefined), text });
  return text;
}

// --- Comparing ----------------------------------------------------------------------

const keys = new WeakMap<Written, string>();

/** What a block says, whatever its marker: a list's bullets and an item's
 * number change with what is above them. */
function keyOf(block: Written): string {
  let key = keys.get(block);
  if (key === undefined) {
    if (block.type === "list") {
      const start = block.ordered ? (MARKER.exec(block.text)?.[1] ?? "") : "";
      key = `list ${block.ordered} ${start}\n${(block.children ?? []).map((item) => `${item.blanks} ${keyOf(item)}`).join("\n\u0001")}`;
    } else if (block.type === "listItem") {
      const marker = MARKER.exec(block.text)?.[0] ?? "";
      key = `item ${dedent(block.text.slice(marker.length), marker.length)}`;
    } else key = `${block.type} ${block.text}`;
    keys.set(block, key);
  }
  return key;
}

/** `block` with other space below it. (What it says stays the same: `keyOf`.) */
export function withBlanks(block: Written, blanks: number): Written {
  if (block.blanks === blanks) return block;
  const other = { ...block, blanks };
  keys.set(other, keyOf(block));
  return other;
}

/** Later lines without `size` of the spaces they start with. */
const dedent = (text: string, size: number) => (size > 0 ? text.replace(new RegExp(`\\n {${size}}`, "g"), "\n") : text);

/** What a block of the page is now, against the page as opened. */
export interface Match {
  /** Which of the blocks as opened it is, or was made from; -1: a new one. */
  of: number;
  /** It says what it said. */
  kept: boolean;
}

function matches(now: readonly Written[], was: readonly Known[]): Match[] {
  const said = was.map(({ written }) => keyOf(written));
  const same = alignKeys(now.map(keyOf), said);
  const stayed = new Set(same);
  const taken = new Set(same);
  const result = same.map((of): Match => ({ of, kept: of >= 0 }));
  // A block moved elsewhere on the page keeps its source too.
  const gone = new Map<string, number[]>();
  said.forEach((key, j) => {
    if (!taken.has(j)) gone.set(key, [...(gone.get(key) ?? []), j]);
  });
  now.forEach((block, i) => {
    const from = result[i].kept ? undefined : gone.get(keyOf(block))?.shift();
    if (from === undefined) return;
    taken.add(from);
    result[i] = { of: from, kept: true };
  });
  // Between two that stayed, a changed block is the one of its kind there was there.
  let j = 0;
  now.forEach((block, i) => {
    if (same[i] >= 0) {
      j = same[i] + 1;
      return;
    }
    if (result[i].kept) return;
    for (let k = j; k < was.length && !stayed.has(k); k++) {
      const { written } = was[k];
      if (taken.has(k) || written.type !== block.type || written.ordered !== block.ordered) continue;
      result[i] = { of: k, kept: false };
      taken.add(k);
      j = k + 1;
      break;
    }
  });
  return result;
}

// --- Writing --------------------------------------------------------------------------

const lines = (text: string, prefix: string) => text.replace(/\n(?!\n|$)/g, `\n${prefix}`).replace(/\n(?=\n)/g, `\n${prefix.trimEnd()}`);

/** Blocks that end with a line of their own: anything may start right below. */
const ENDS_ITSELF = new Set(["heading", "setextHeading", "thematicBreak"]);

/** A block that can start right below a line of text: a list only with something in its first item, a numbered one only from 1. */
const interrupts = (block: Written) =>
  ["heading", "blockquote", "thematicBreak"].includes(block.type) || (block.type === "code" && /^[`~]/.test(block.text)) || (block.type === "list" && /^(?:[*+-]|1[.)]) +\S/.test(block.text));
/** Blocks whose last line is a line of text, or ends where one of those starts. */
const TEXT_BELOW = new Set(["paragraph", "list", "blockquote", "table"]);

/** `text` without the spaces Markdown drops around it (a no-break space stays). */
const stripped = (text: string) => text.replace(/^[ \t]+|[ \t]+$/g, "");

/** The cells of a table's line, or its columns' alignments, without the padding. */
const cells = (line: string) =>
  stripped(line)
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map(stripped);
/** A table's line with new cells in the place of the old ones, spaced as they
 * were. `aligned`: and as wide, where they fit. */
function withCells(line: string, now: readonly string[], aligned: boolean): string {
  const parts = line.split(/(?<!\\)\|/);
  const from = stripped(parts[0]) === "" ? 1 : 0;
  return parts
    .map((part, i) => {
      const cell = now[i - from];
      const had = stripped(part);
      if (cell === undefined || i < from || had === cell) return part;
      const before = had ? part.slice(0, part.indexOf(had)) : part && " ";
      // One that touched its `|` still may.
      const least = part === before + had ? 0 : 1;
      const after = aligned ? Math.max(least, part.length - before.length - cell.length) : cell ? least : 0;
      return before + cell + " ".repeat(after);
    })
    .join("|");
}
const sameCells = (a: string, b: string) => cells(a).join("|") === cells(b).join("|");
const sameColumns = (a: string, b: string) => sameCells(a.replace(/-+/g, "-"), b.replace(/-+/g, "-"));

/** How a block of the page is put together: from its source, down to what is
 * in it; from its source only when nothing in it was changed; or as the app
 * writes it, with the app's space around it. */
export type Level = 0 | 1 | 2;

/** A page put together from its source. */
export interface Composed {
  text: string;
  /** Where each of the page's blocks is in it. */
  places: { from: number; to: number }[];
  /** Which block of the page as opened each is. */
  found: Match[];
  /** What follows the last block is what followed it in the source. */
  sameEnd: boolean;
  /** The ids of the definitions it holds because links in its source need them. */
  needed: ReadonlySet<string>;
}

/** The first of `sorted` for which `after` holds, or its length. */
function firstOf<T>(sorted: readonly T[], after: (item: T) => boolean): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (after(sorted[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The fence that would close code, when nothing in its source does; "" for other code. */
function unclosed(code: string): string {
  const fence = /^(?:`{3,}|~{3,})/.exec(code)?.[0] ?? "";
  const last = code.slice(code.lastIndexOf("\n") + 1);
  return fence && !(code.includes("\n") && new RegExp(`^[ \\t>]*${fence}${fence[0]}*[ \\t]*$`).test(last)) ? fence : "";
}

/** Puts a page together from its source and what the app writes for its blocks now. */
class Composer {
  readonly #source: Source;
  /** By the page's blocks; the ones past its end are 0. */
  readonly #levels: readonly Level[];
  /** Whether changed lists, quotes and tables are put together from what is in them. */
  #inside = true;
  /** The ids of definitions still needed: of links in the source that is used. */
  readonly #needed: ReadonlySet<string>;
  readonly #used: { from: number; to: number }[] = [];
  /** The ids of links in changed blocks that are written with their label again. */
  readonly #referred = new Set<string>();
  readonly #written = new Set<Definition>();

  constructor(source: Source, levels: readonly Level[], needed: ReadonlySet<string>) {
    this.#source = source;
    this.#levels = levels;
    this.#needed = needed;
  }

  /** The labels links in the source used so far are read through. */
  get needs(): Set<string> {
    const used = [...this.#used].sort((a, b) => a.from - b.from || a.to - b.to);
    // Up to where the source is used, by the ranges that start before a place.
    let end = -1;
    const ends = used.map(({ to }) => (end = Math.max(end, to)));
    const isUsed = (at: number) => {
      const next = firstOf(used, ({ from }) => from > at);
      return next > 0 && ends[next - 1] > at;
    };
    return new Set([...this.#source.labels.references.filter(({ from }) => isUsed(from)).map(({ id }) => id), ...this.#referred]);
  }

  page(now: Written, was: Known): Composed | null {
    const known = was.children;
    if (!known?.length || !now.children?.length) return null;
    const found = matches(now.children, known);
    // `---` that comes to the page's first line would start frontmatter there.
    if (now.children[0].type === "thematicBreak" && found[0].of > 0) found[0] = { of: -1, kept: false };
    const { text } = this.#source;
    const head = found[0].of === 0 && this.#levels[0] !== 2 ? this.#between(0, known[0].source.from) : "";
    const sameEnd = found.at(-1)!.of === known.length - 1;
    const places: Composed["places"] = [];
    const body = this.#blocks(now.children, known, found, "", "root", places);
    // What followed the last block: the page's end, and often its definitions, which
    // stay there when there is something new above them.
    const end = this.#between(known.at(-1)!.source.to, text.length, sameEnd);
    const below = this.#source.definitions.filter((d) => d.from >= known.at(-1)!.source.to);
    const definitions = !sameEnd && below.length > 0 && !below.some((d) => this.#written.has(d)) ? this.#between(below[0].from, text.length).trimStart() : "";
    const last = found.at(-1)!;
    const over = !sameEnd && last.kept && this.#levels[found.length - 1] !== 2 ? this.#emptyEnd(known[last.of]) : "";
    let tail = sameEnd ? end : over + (definitions ? `\n\n${definitions}` : "\n");
    // Definitions whose place is gone.
    const left = this.#source.definitions.filter((d) => this.#needed.has(d.id) && !this.#written.has(d));
    if (left.length) tail = `${tail.trim() ? tail.trimEnd() : ""}\n\n${left.map((d) => text.slice(d.from, d.to)).join("\n")}\n`;
    return {
      text: `${head}${body}${tail}`.replace(/(?<!\n)$/, "\n"),
      places: places.map(({ from, to }) => ({ from: from + head.length, to: to + head.length })),
      found: found.map((match, i) => (this.#levels[i] === 2 ? { ...match, kept: false } : match)),
      sameEnd: sameEnd && !left.length,
      needed: this.#needed,
    };
  }

  /** The source between two blocks, without the definitions no link needs any
   * more. `used`: it goes into the text. */
  #between(from: number, to: number, used = true): string {
    const { text, definitions } = this.#source;
    let result = "";
    let at = from;
    let left = false;
    for (let i = firstOf(definitions, (d) => d.from >= from); i < definitions.length && definitions[i].to <= to; i++) {
      const definition = definitions[i];
      if (this.#needed.has(definition.id)) {
        if (used) this.#written.add(definition);
        continue;
      }
      result += text.slice(at, definition.from);
      at = definition.to;
      if (text[at] === "\n") at++;
      left = true;
    }
    result += text.slice(at, to);
    if (!left || result.trim()) return result;
    return from === 0 ? "" : to === text.length ? "\n" : "\n\n";
  }

  #verbatim({ from, to }: { from: number; to: number }): string {
    const { text, definitions } = this.#source;
    this.#used.push({ from, to });
    for (let i = firstOf(definitions, (d) => d.from >= from); i < definitions.length && definitions[i].to <= to; i++) this.#written.add(definitions[i]);
    return text.slice(from, to);
  }

  /** What stands before `at` on its line, when that is only what lines there start with. */
  #prefixAt(at: number, otherwise: string): string {
    const { text } = this.#source;
    const start = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
    return /^[ \t>]*$/.test(start) ? start : otherwise;
  }

  /** Blocks one after another; later lines start with `prefix`. `places` gets where each is. */
  #blocks(now: readonly Written[], was: readonly Known[], found: readonly Match[], prefix: string, parent: string, places?: Composed["places"]): string {
    let result = "";
    /** The block above, as it was put in. */
    let last = "";
    now.forEach((block, i) => {
      const plain = places !== undefined && this.#levels[i] === 2;
      if (places) this.#inside = !this.#levels[i];
      const { of, kept } = plain ? { of: found[i].of, kept: false } : found[i];
      const write = (whole: boolean, avoid?: string) => (plain ? this.#own(block, prefix, avoid) : this.#block(block, was[of], whole, prefix, avoid));
      const above = i > 0 ? { block: now[i - 1], ...found[i - 1] } : null;
      const neighbours = above !== null && above.of >= 0 && of === above.of + 1;
      let text = write(kept);
      // Code that was never closed ends with its page, list item or quote: with something below it, it has to be.
      if (kept && block.type === "code" && i + 1 < now.length) text += unclosed(text) && `${text.endsWith("\n") ? "" : "\n"}${this.#prefixAt(was[of].source.from, prefix)}${unclosed(text)}`;
      // Two lists right after each other need different markers, or they read as one.
      if (above?.block.type === "list" && block.type === "list" && above.block.ordered === block.ordered) {
        const used = signOf(last);
        const [below, then] = [now[i + 1], found[i + 1]];
        const next = below?.type === "list" && below.ordered === block.ordered && then.kept ? signOf(this.#source.text.slice(was[then.of].source.from)) : "";
        if (signOf(text) === used) text = write(false, `${used}${next}`);
      }
      const between = (used: boolean) => this.#between(was[above!.of].source.to, was[of].source.from, used);
      const own = plain || (places !== undefined && this.#levels[i - 1] === 2);
      if (above && neighbours && !own && this.#fits(between(false), above, { block, kept }, last, parent)) result += between(true);
      else if (above || (of > 0 && !own)) {
        if (above) result += (places && above.kept && this.#levels[i - 1] !== 2 ? this.#emptyEnd(was[above.of]) : "") + this.#gap(above.block.blanks, prefix);
        // Its later lines count on the spaces its first one had before it.
        const before = of < 0 || plain ? "" : this.#prefixAt(was[of].source.from, prefix);
        if (before.startsWith(prefix) && /^ *$/.test(before.slice(prefix.length))) result += before.slice(prefix.length);
      }
      places?.push({ from: result.length, to: result.length + text.length });
      result += last = text;
    });
    return result;
  }

  /** The empty `>` lines a quote ends with: its own, as long as it is what it was. */
  #emptyEnd({ written, source }: Known): string {
    return written.type === "blockquote" ? /^(?:\n[ \t]*>[ \t>]*(?=\n|$))*/.exec(this.#source.text.slice(source.to))![0] : "";
  }

  /** The app's own space between two blocks. */
  #gap(blanks: number, prefix: string): string {
    const blank = `\n${prefix.trimEnd()}\n${prefix}`;
    return blanks < 0 ? `${blank}<!---->${blank}` : blanks === 0 ? `\n${prefix}` : blank;
  }

  /** Whether the source's space between two blocks still fits them. */
  #fits(gap: string, above: { block: Written; kept: boolean }, below: { block: Written; kept: boolean }, text: string, parent: string): boolean {
    const blank = /\n[ \t>]*\n/.test(gap);
    if (parent === "list") return (above.kept && below.kept) || blank === above.block.blanks > 0;
    if (blank || (above.kept && below.kept) || above.block.blanks === 0) return true;
    return ENDS_ITSELF.has(above.block.type) || (TEXT_BELOW.has(above.block.type) && !/^<br/.test(text) && interrupts(below.block) && above.block.type !== below.block.type);
  }

  /**
   * What the app writes for a changed piece of the source, with its links written
   * with their labels as they were (the app itself writes `[text](address)`): where
   * one leads where it did, whether its text is the same or not.
   */
  #labelled(own: string, { from, to }: { from: number; to: number }): string {
    const { text, labels, definitions } = this.#source;
    const { references } = labels;
    const inside: Reference[] = [];
    for (let i = firstOf(references, (r) => r.from >= from); i < references.length && references[i].from < to; i++) inside.push(references[i]);
    let result = "";
    let at = 0;
    // As their addresses come: a picture's before that of the link around it.
    for (const reference of inside.sort((a, b) => a.to - b.to)) {
      const { id } = reference;
      const definition = definitions.find((d) => d.id === id);
      const source = text.slice(reference.from, reference.to);
      if (!definition || source.includes("\n")) continue;
      const address = /[\0- \x7f]/.test(definition.url) || !definition.url ? `<${definition.url}>` : definition.url.replace(/[()]/g, "\\$&");
      const written = `](${address}${definition.title && ` "${definition.title.replace(/"/g, '\\"')}"`})`;
      const place = own.indexOf(written, at);
      if (place < 0) continue;
      const open = source.indexOf("[") + 1;
      const middle = source.lastIndexOf("][");
      const inner = source.slice(open, middle < open ? -1 : middle);
      const label = middle < open || source.endsWith("[]") ? inner : source.slice(middle + 2, -1);
      result += own.slice(at, place);
      result += result.endsWith(`[${inner}`) ? source.slice(open + inner.length) : `][${label}]`;
      at = place + written.length;
      this.#referred.add(id);
    }
    return result + own.slice(at);
  }

  /** One block. `avoid`: the markers a list can't have, first that of the list above, which it would join. */
  #block(now: Written, was: Known | undefined, kept: boolean, prefix: string, avoid?: string): string {
    if (kept) return this.#verbatim(was!.source);
    if (this.#inside && was) {
      const text = this.#changed(now, was, prefix, avoid);
      if (text !== null) return text;
    }
    if (was && !now.children) return lines(this.#labelled(now.text, was.source), prefix);
    return this.#own(now, prefix, avoid);
  }

  /** One block as the app writes it. */
  #own(now: Written, prefix: string, avoid?: string): string {
    if (avoid === undefined || !now.children) return lines(now.text, prefix);
    const other = otherSign(avoid);
    const items = now.children.map((item) => item.text.replace(MARKER, (marker, number?: string) => (number === undefined ? other : `${number}${other}`) || marker)).map(holdsDivider);
    return lines(items.map((item, i) => item + (i < items.length - 1 ? this.#gap(now.children![i].blanks, "") : "")).join(""), prefix);
  }

  /** A changed block put together from its source, or null when it can't be. */
  #changed(now: Written, was: Known, prefix: string, avoid?: string): string | null {
    switch (now.type) {
      case "list":
        return this.#list(now, was, prefix, avoid);
      case "blockquote":
        return this.#quote(now, was, prefix);
      case "table":
        return this.#table(now, was, prefix);
      case "heading": {
        // One written with a line under it keeps that line. But a title with a `|`
        // over `---` is a table to some readers (markdown-it).
        const [, level, title] = /^(#{1,2}) (.+)$/.exec(now.text) ?? [];
        const [, under] = /\n([ \t>]*(?:=+|-+))[ \t]*$/.exec(this.#source.text.slice(was.source.from, was.source.to)) ?? [];
        return title && under && under.endsWith("=") === (level === "#") && (level === "#" || !title.includes("|")) ? `${this.#labelled(title, was.source)}\n${under}` : null;
      }
      default:
        return null;
    }
  }

  #quote(now: Written, was: Known, prefix: string): string | null {
    if (!was.children?.length || !now.children?.length) return null;
    const head = this.#source.text.slice(was.source.from, was.children[0].source.from);
    if (!/^>[ \t]?$/.test(head)) return null;
    const inner = prefix + head;
    return head + this.#nested(now.children, was.children, inner, "blockquote");
  }

  /** Blocks inside another one. */
  #nested(now: readonly Written[], was: readonly Known[], prefix: string, parent: string): string {
    return this.#blocks(now, was, matches(now, was), prefix, parent);
  }

  #list(now: Written, was: Known, prefix: string, avoid?: string): string | null {
    const [items, old] = [now.children, was.children];
    if (!items?.length || !old?.length) return null;
    const { text } = this.#source;
    const line = this.#prefixAt(was.source.from, prefix);
    const found = matches(items, old);
    const markers = old.map(({ source }) => MARKER.exec(text.slice(source.from, source.from + 11)));
    if (markers.some((marker) => !marker)) return null;
    let sign = now.ordered ? markers[0]![2] : markers[0]![0];
    if (avoid?.startsWith(sign)) sign = otherSign(avoid);
    const numbers = now.ordered ? this.#numbers(now, was, found, markers.map((marker) => Number(marker![1]))) : null;

    // With no blank line left between any two of its items, a list wouldn't be a loose one any more.
    const loose = items.some((item, i) => i < items.length - 1 && item.blanks > 0);
    let parted = false;
    let result = "";
    items.forEach((item, i) => {
      const { of, kept } = found[i];
      const marker = numbers ? `${numbers[i]}${sign}` : sign;
      const neighbours = i > 0 && found[i - 1].of >= 0 && of === found[i - 1].of + 1;
      if (i > 0) {
        const between = (used: boolean) => this.#between(old[of - 1].source.to, old[of].source.from, used);
        const above = { block: items[i - 1], kept: found[i - 1].kept };
        const fits = neighbours && this.#fits(between(false), above, { block: item, kept }, "", "list");
        const space = fits && !(loose && !parted && i === items.length - 1) ? between(true) : this.#gap(items[i - 1].blanks, line);
        parted ||= /\n[ \t>]*\n/.test(space);
        result += space;
      }
      result += holdsDivider(this.#item(item, old[of], kept, marker, line));
    });
    return result;
  }

  /** The numbers a changed list's items get. */
  #numbers(now: Written, was: Known, found: readonly Match[], had: readonly number[]): number[] {
    if (found.length === had.length && found.every(({ of }, i) => of === i)) return [...had];
    if (had.length > 1 && had.every((number) => number === had[0])) return found.map(() => had[0]);
    const startOf = (list: Written) => Number(MARKER.exec(list.text)?.[1] ?? 1);
    const start = had[0] + startOf(now) - startOf(was.written);
    if (had.every((number, i) => number === had[0] + i)) return found.map((_, i) => start + i);
    let last = start - 1;
    return found.map(({ of }) => (last = of >= 0 && had[of] > last ? had[of] : last + 1));
  }

  #item(now: Written, was: Known | undefined, kept: boolean, marker: string, line: string): string {
    const { text } = this.#source;
    if (was) {
      const [had] = MARKER.exec(text.slice(was.source.from, was.source.from + 11)) ?? [""];
      const whole = text.slice(was.source.from, was.source.to);
      // Lines below keep their indentation only under a marker as wide as before.
      if (kept && (marker.length === had.length || !whole.includes("\n"))) return marker + this.#verbatim(was.source).slice(had.length);
      if (this.#inside && marker.length === had.length && was.children?.length && now.children?.length) {
        const head = text.slice(was.source.from + had.length, was.children[0].source.from);
        if (/^[ \t]{1,4}$/.test(head)) {
          return marker + head + this.#nested(now.children, was.children, line + " ".repeat(marker.length) + head, "listItem");
        }
      }
    }
    const own = MARKER.exec(now.text)?.[0] ?? "";
    const widened = marker.length - own.length;
    const body = now.text.slice(own.length);
    const inner = widened > 0 ? body.replace(/\n(?=[^\n])/g, `\n${" ".repeat(widened)}`) : dedent(body, -widened);
    return lines(marker + inner, line);
  }

  /** A table row by row. One the app wrote is written so again: its columns stay aligned. */
  #table(now: Written, was: Known, prefix: string): string | null {
    const source = this.#source.text.slice(was.source.from, was.source.to);
    if (source === lines(was.written.text, prefix)) return null;
    const line = this.#prefixAt(was.source.from, prefix);
    const rows = source.split("\n");
    if (rows.slice(1).some((row) => !row.startsWith(line))) return null;
    const [old, own] = [was.written.text.split("\n"), now.text.split("\n")];
    if (rows.length !== old.length || !sameColumns(own[1] ?? "", old[1] ?? "")) return null;
    const found = align(own, old, sameCells);
    // The line under the header is the same line, however wide its columns are now.
    found[1] = 1;
    const at = (n: number) => was.source.from + rows.slice(0, n).join("\n").length + (n > 0 ? 1 : 0);
    // Its columns are lined up in the file: every row is as long as the others.
    const aligned = rows.every((row) => row.trimEnd().length === rows[0].trimEnd().length + (row === rows[0] ? 0 : line.length));
    let above = 1;
    return own
      .map((written, i) => {
        const of = found[i];
        const start = i > 0 ? line : "";
        if (of >= 0) {
          above = Math.max(of, 1);
          return start + this.#verbatim({ from: at(of), to: at(of) + rows[of].length }).slice(of > 0 ? line.length : 0);
        }
        // A changed row keeps its other cells; a new one is spaced as the row above it.
        const same = i === 0 ? 0 : above + 1;
        const model = same < rows.length && !found.includes(same) ? same : above > 1 ? above : 0;
        if (model === same) above = same;
        const row = rows[model].slice(model > 0 ? line.length : 0);
        const now = cells(model === same ? this.#labelled(written, { from: at(model), to: at(model) + rows[model].length }) : written);
        return start + (cells(row).length === now.length ? withCells(row, now, aligned) : `| ${now.join(" | ")} |`);
      })
      .join("\n");
  }
}

/** The source of an open page, and what the app wrote for it as it was opened. */
export class KeptSource {
  source: Source | null = null;
  /** The labels of the text remark read last. */
  labels: Labels | null = null;
  #known: Known | null = null;

  /** A text remark read, before Milkdown's own steps. The first one is the page as it is opened. */
  read(tree: MdNode, text: string) {
    this.source ??= readSource(tree, text);
    this.labels = labelsOf(tree);
  }

  /** Runs `read`, which has remark read another text for the page: that is its
   * source then. (The old one stays when it can't be read.) */
  reading<T>(read: () => T): T {
    const { source } = this;
    this.source = null;
    try {
      const result = read();
      this.#known = null;
      return result;
    } finally {
      this.source ??= source;
    }
  }

  /** What the app writes for the page as opened. */
  opened(root: Written) {
    if (this.source) this.#known = know(root, this.source.root);
  }

  /** The page the app would write as `now`, put together from its source; null
   * when none of it can be. `levels`: how each block is, 0 by default. */
  compose(now: Written, levels: readonly Level[] = []): Composed | null {
    if (!this.source || !this.#known) return null;
    // The first pass finds which definitions are still needed.
    const first = new Composer(this.source, levels, new Set());
    if (first.page(now, this.#known) === null) return null;
    return new Composer(this.source, levels, first.needs).page(now, this.#known);
  }

  /** Where the blocks of the page as opened are in its source. */
  get blocks(): readonly SourceBlock[] {
    return this.#known?.children?.map(({ source }) => source) ?? [];
  }
}
