// Content comparison for the round-trip tests, aware of how Obsidian reads a
// file.
//
// sameObsidianContent(original, written) is the entry point: null when the
// written file keeps the original's content, otherwise a readable list of
// what differs. Content is what CommonMark/GFM and Obsidian read. Notation
// the owner accepted (CLAUDE.md Decisions: `*`/`-` bullets, `***`, ATX
// headings, fenced code, aligned tables, emphasis markers, reference links
// made inline, `<br>` spellings outside table cells, visible references such
// as `&copy;` written as the character, escape noise) is not a difference.
// Where the notation itself is fixed (native style), compare bytes instead.
//
// A leading byte order mark isn't content (CommonMark and Obsidian skip it;
// markdownFile keeps it byte for byte): it is dropped before the checks.
//
// Three checks, all must pass:
// 1. Tree (contentTree). The remark syntax tree, parsed the way Obsidian
//    reads Markdown (GFM, but no single-tilde strikethrough; wikilinks read
//    before the links, emphasis and code around them, by the app's own
//    parser extension in src/editor/syntax/wikilinks.ts, as `wikilink`
//    nodes holding their source), with notation removed and source
//    positions dropped. Before the positions go, the Obsidian syntax remark
//    doesn't know is read from the source and added:
//    - blockquote.callout: the `[!type|meta]±` marker its first line starts with;
//    - blockquote.titleEnd: how a line break that ends a callout's title line
//      is written, `\` or spaces (Obsidian shows the backslash there);
//    - listItem.status: the character in a task's `[c]`, any character, as
//      written (`X` is not `x`);
//    - paragraph/heading/tableCell.obsidian: its Obsidian tokens in order
//      (see scanTokens): wikilinks and embeds, math, tags, `==` and `%%`
//      markers, `^[` inline footnotes and `^block-ids`.
//    Only unescaped characters start Obsidian syntax, and nothing in code does.
//    Whether lists and items are loose (`spread`) is read from the source
//    too: remark reads a tight list in a quote as loose when a blank `>`
//    line follows it (spreadFromSource, src/editor/syntax/lists.ts).
// 2. Tokens (obsidianTokens). A plain lexer reads the same tokens, plus
//    callout and task markers, straight from the source: it asks remark only
//    where code and frontmatter are and where quotes and list items start
//    (Obsidian reads those the CommonMark way). Both files must hold the
//    same multiset. This also catches what the tree can't place, such as a
//    `$$` block whose lines remark reads as a list.
// 3. Kept escapes. Backslash escapes of `# $ % = [ ^ |` and character
//    references of those characters or of invisible ones (`&#37;`, `&nbsp;`,
//    `&#8203;`) must be written exactly as in the original (CLAUDE.md
//    Decisions, 2026-10-25). The written file may add backslashes before
//    such characters (escape noise, accepted until Phase 10) as long as
//    checks 1 and 2 still pass, but it may not write one as a reference.
//    Only text is checked, not image alt text, link URLs or titles.

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import { forEachInlineBlock, placeUnpositioned, type MdNode } from "../editor/syntax/inline";
import { escapedUrlsAsText } from "../editor/syntax/links";
import { spreadFromSource } from "../editor/syntax/lists";
import { remarkWikilinkParser } from "../editor/syntax/wikilinks";

type Node = {
  type: string;
  children?: Node[];
  value?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  [key: string]: unknown;
};

// Obsidian has no single-tilde strikethrough: `~a~` is plain text there.
const processor = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkWikilinkParser as never);

/** The tree, with positions for the nodes GFM's autolink transform leaves without any (inline.ts). */
function parse(text: string): Node {
  const tree = processor.parse(text) as unknown as MdNode;
  // A URL with an escape inside is text in GFM, not a link (links.ts, BB-07).
  escapedUrlsAsText(tree, text, decodeReference);
  forEachInlineBlock(tree, (block) => placeUnpositioned(text, block, decodeReference));
  return tree as Node;
}

const start = (node: Node) => node.position!.start.offset!;
const end = (node: Node) => node.position!.end.offset!;

function walk(node: Node, visit: (node: Node, path: string) => void, path = "root<root>") {
  visit(node, path);
  node.children?.forEach((child, i) => walk(child, visit, `${path}.children[${i}]<${child.type}>`));
}

function stripPositions(node: Node): Node {
  delete node.position;
  node.children?.forEach(stripPositions);
  return node;
}

export function markdownTree(text: string): Node {
  return stripPositions(parse(text));
}

// --- Reading the source ------------------------------------------------------

/** One character of inline content as Obsidian sees it. */
interface Unit {
  /** What it stands for. */
  ch: string;
  /** How the source writes it. */
  raw: string;
  /**
   * `bare` can be Obsidian syntax. `escaped` (a backslash escape or a
   * character reference) and `opaque` (code, HTML, images, Markdown markup)
   * can't. A `mark` is a token already read: a zero-width callout or task
   * marker found by the lexer, or a wikilink the parser read (its source).
   */
  kind: "bare" | "escaped" | "opaque" | "mark";
  token?: string;
}

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const CHARACTER_REFERENCE = /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{0,31});/y;

const references = new Map<string, string | null>();

/** What `&…;` stands for, or null when it isn't a character reference (remark decides). */
function decodeReference(ref: string): string | null {
  let value = references.get(ref);
  if (value === undefined) {
    const text = parse(ref).children?.[0]?.children?.[0]?.value;
    value = text !== undefined && text !== ref ? text : null;
    references.set(ref, value);
  }
  return value;
}

/** The escape or character reference at `i` in the source, if any. */
function escapeAt(source: string, i: number): Unit | null {
  if (source[i] === "\\" && ASCII_PUNCTUATION.test(source[i + 1] ?? "")) {
    return { ch: source[i + 1], raw: source.slice(i, i + 2), kind: "escaped" };
  }
  if (source[i] === "&") {
    CHARACTER_REFERENCE.lastIndex = i;
    const ref = CHARACTER_REFERENCE.exec(source)?.[0];
    const ch = ref ? decodeReference(ref) : null;
    if (ref && ch) return { ch, raw: ref, kind: "escaped" };
  }
  return null;
}

/**
 * A text node's characters, matched against its source: escaped ones are
 * told apart from bare ones, and the container prefixes and indentation
 * remark dropped between lines are skipped.
 */
function textUnits(source: string, node: Node): Unit[] {
  const value = node.value!;
  const units: Unit[] = [];
  let i = start(node);
  for (let j = 0; j < value.length; ) {
    if (i >= end(node)) throw new Error(`mdast: can't match text ${JSON.stringify(value)} with its source`);
    const escape = escapeAt(source, i);
    if (escape && value.startsWith(escape.ch, j)) {
      units.push(escape);
      i += escape.raw.length;
      j += escape.ch.length;
    } else if (source[i] === value[j] || (source[i] === "\0" && value[j] === "\uFFFD")) {
      // (CommonMark reads U+0000 as U+FFFD.)
      units.push({ ch: value[j], raw: source[i], kind: "bare" });
      i++;
      j++;
    } else {
      i++;
    }
  }
  return units;
}

/** The inline content of a paragraph, heading or table cell. */
function inlineUnits(source: string, block: Node): Unit[] {
  const units: Unit[] = [];
  const opaque = (from: number, to: number) => {
    if (to > from) units.push({ ch: source.slice(from, to), raw: source.slice(from, to), kind: "opaque" });
  };
  const visit = (node: Node) => {
    if (node.type === "text") units.push(...textUnits(source, node));
    else if (node.type === "break") units.push({ ch: "\n", raw: source.slice(start(node), end(node)), kind: "bare" });
    else if (node.type === "wikilink") units.push({ ch: node.value!, raw: node.value!, kind: "mark", token: node.value });
    // An autolink (`<…>` or a bare URL) is one piece, as inlineRun reads it:
    // nothing inside it is syntax, and its text may hold references.
    else if (!node.children || (node.type === "link" && source[start(node)] !== "[")) opaque(start(node), end(node));
    else {
      // Emphasis, strong, delete, links: their markup is opaque, their text isn't.
      let at = start(node);
      for (const child of node.children) {
        opaque(at, start(child));
        visit(child);
        at = end(child);
      }
      opaque(at, end(node));
    }
  };
  block.children!.forEach(visit);
  return units;
}

// --- Obsidian tokens -----------------------------------------------------------

const TAG_CHARACTER = /^[\p{L}\p{N}\p{M}_/-]$/u;
const BLOCK_ID_CHARACTER = /^[A-Za-z0-9-]$/;

/**
 * The Obsidian tokens in a run of inline content, in order:
 * - `[[target]]` and `![[target]]`, the target as written;
 * - `$math$` and `$$math$$`, the source as written, with Obsidian's rules: the
 *   opening `$` is followed by a non-space, the closing one follows a
 *   non-space and isn't followed by a digit, so `$5 and $10` isn't math.
 *   Math may span lines, but not a blank line;
 * - `#tag` after a space or at the start (not only digits);
 * - the markers `==` and `%%`, closed or not (a lone `%%` hides the rest of
 *   the page in Obsidian);
 * - `^[` when it closes: a matching bare `]`, not across a blank line, as
 *   the app reads inline footnotes (an unclosed one is text, and its `[`
 *   may still start a wikilink);
 * - `^block-id` at the end of a line, after a space or at the start;
 * - callout and task markers the lexer put in, and wikilinks the parser
 *   read, as `mark` units.
 * An unclosed `[[` or `^[` and a `$` that isn't math are plain text in
 * Obsidian, so they aren't tokens and escaping them is only notation.
 * Nothing inside a wikilink or math counts as anything else.
 */
function scanTokens(units: Unit[]): string[] {
  const tokens: string[] = [];
  const is = (k: number, ch: string) => units[k]?.kind === "bare" && units[k].ch === ch;
  const space = (k: number) => k < 0 || (units[k]?.kind === "bare" && /^\s+$/.test(units[k].ch));
  const newline = (k: number) => is(k, "\n");
  const raw = (from: number, to: number) => units.slice(from, to).map((u) => u.raw).join("");
  const run = (from: number, test: RegExp) => {
    let to = from;
    while (units[to]?.kind === "bare" && test.test(units[to].ch)) to++;
    return to;
  };
  /** The first k ≥ from where `closes` holds, before the next line break (`spanLines`: blank line). */
  const find = (from: number, closes: (k: number) => boolean, spanLines: boolean) => {
    for (let k = from; k < units.length; k++) {
      if (closes(k)) return k;
      if (newline(k) && (!spanLines || newline(k + 1) || (is(k + 1, "\r") && newline(k + 2)))) return -1;
    }
    return -1;
  };
  /** Whether the bare `[` at `open` has a matching bare `]`, not across a blank line. */
  const bracketCloses = (open: number) => {
    let depth = 0;
    const closes = (c: number) => (is(c, "[") ? (depth++, false) : is(c, "]") && --depth === 0);
    return find(open, closes, true) >= 0;
  };

  for (let k = 0; k < units.length; ) {
    const pair = units[k].kind === "bare" && units[k + 1]?.kind === "bare" ? units[k].ch + units[k + 1].ch : "";
    if (units[k].kind === "mark") {
      tokens.push(units[k].token!);
      k++;
    } else if (pair === "$$") {
      const close = find(k + 2, (c) => is(c, "$") && is(c + 1, "$"), true);
      if (close >= 0) tokens.push(`$$${raw(k + 2, close)}$$`);
      k = close >= 0 ? close + 2 : k + 2;
    } else if (is(k, "$")) {
      const closes = (c: number) => c > k + 1 && is(c, "$") && !space(c - 1) && !/^[0-9]$/.test(units[c + 1]?.ch ?? "");
      const close = k + 1 < units.length && !space(k + 1) ? find(k + 1, closes, true) : -1;
      if (close >= 0) tokens.push(`$${raw(k + 1, close)}$`);
      k = close >= 0 ? close + 1 : k + 1;
    } else if (pair === "[[") {
      const embed = is(k - 1, "!") ? "!" : "";
      const close = find(k + 2, (c) => is(c, "]") && is(c + 1, "]"), false);
      if (close > k + 2) tokens.push(`${embed}[[${raw(k + 2, close)}]]`);
      k = close > k + 2 ? close + 2 : k + 2;
    } else if (pair === "==" || pair === "%%" || (pair === "^[" && bracketCloses(k + 1))) {
      tokens.push(pair);
      k += 2;
    } else if (is(k, "#") && space(k - 1) && /\D/.test(raw(k + 1, run(k + 1, TAG_CHARACTER)))) {
      const to = run(k + 1, TAG_CHARACTER);
      tokens.push(`#${raw(k + 1, to)}`);
      k = to;
    } else if (is(k, "^") && space(k - 1) && run(k + 1, BLOCK_ID_CHARACTER) > k + 1) {
      const to = run(k + 1, BLOCK_ID_CHARACTER);
      if (to === units.length || newline(to) || is(to, "\r")) tokens.push(`^${raw(k + 1, to)}`);
      k = to;
    } else {
      k++;
    }
  }
  return tokens;
}

const TASK = /^(?:[*+-]|[0-9]{1,9}[.)])[ \t]+\[([^\n])\](?=[ \t\r]|$)/;
const CALLOUT = /^\[![^\]\n]*\][+-]?/;
const PREFIX = /^[ \t>]*/;

/**
 * The Obsidian tokens of a whole file (see scanTokens), straight from the
 * source. Code and frontmatter (from `tree`, which has positions) are
 * skipped, and so are setext underlines. A callout marker counts on the line
 * where a quote starts (`> [!note]+`), a task marker after the list marker
 * on the line where a list item starts (`- [/]`, whatever the list marker):
 * remark says where those start, the marker itself is read from the source.
 */
function lexTokens(source: string, tree: Node): string[] {
  const code = new Uint8Array(source.length + 1);
  // Line start → where the innermost quote or list item starting on it starts.
  const quoteOn = new Map<number, number>();
  const itemOn = new Map<number, number>();
  walk(tree, (node) => {
    if (node.type === "code" || node.type === "inlineCode" || node.type === "yaml") code.fill(1, start(node), end(node));
    const on = node.type === "blockquote" ? quoteOn : node.type === "listItem" ? itemOn : null;
    on?.set(source.lastIndexOf("\n", start(node) - 1) + 1, start(node));
  });
  const units: Unit[] = [];
  for (let lineStart = 0; lineStart < source.length; ) {
    const newline = source.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? source.length : newline;
    const prefix = PREFIX.exec(source.slice(lineStart, lineEnd))![0];
    const content = source.slice(lineStart + prefix.length, lineEnd);
    if (!/^=+[ \t\r]*$/.test(content)) {
      const quote = quoteOn.get(lineStart);
      const callout = quote === undefined ? null : CALLOUT.exec(source.slice(quote, lineEnd).replace(PREFIX, ""));
      if (callout) units.push({ ch: "", raw: "", kind: "mark", token: `> ${callout[0]}` });
      const item = itemOn.get(lineStart);
      const task = item === undefined ? null : TASK.exec(source.slice(item, lineEnd));
      if (task) units.push({ ch: "", raw: "", kind: "mark", token: `- [${task[1]}]` });
      for (let i = lineStart + prefix.length; i < lineEnd; ) {
        if (code[i]) {
          const from = i;
          while (code[i] && i < lineEnd) i++;
          units.push({ ch: source.slice(from, i), raw: source.slice(from, i), kind: "opaque" });
        } else if (source[i] === "\r") {
          i++;
        } else {
          const unit = escapeAt(source, i) ?? { ch: source[i], raw: source[i], kind: "bare" };
          units.push(unit);
          i += unit.raw.length;
        }
      }
    }
    if (newline >= 0) units.push({ ch: "\n", raw: "\n", kind: "bare" });
    lineStart = lineEnd + 1;
  }
  return scanTokens(units);
}

// --- The comparison --------------------------------------------------------------

/** A kept escape (check 3) in a text node: where in its value, and as written. */
interface Escape {
  index: number;
  raw: string;
}

const OBSIDIAN_CHARACTER = /[#$%=[^|]/;
const INVISIBLE_CHARACTER = /[\p{Z}\p{C}]/u;

function keptEscapes(units: Unit[]): Escape[] {
  const escapes: Escape[] = [];
  let index = 0;
  for (const unit of units) {
    const keep =
      unit.kind === "escaped" &&
      (OBSIDIAN_CHARACTER.test(unit.ch) || (unit.raw.startsWith("&") && INVISIBLE_CHARACTER.test(unit.ch)));
    if (keep) escapes.push({ index, raw: unit.raw });
    index += unit.ch.length;
  }
  return escapes;
}

interface Analysis {
  tree: Node;
  tokens: string[];
  escapes: WeakMap<Node, Escape[]>;
}

function analyse(file: string, typed?: string): Analysis {
  // remark skips a leading BOM, and its offsets are counted without it.
  const text = file.replace(/^\uFEFF/, "");
  const tree = parse(text);
  spreadFromSource(tree, text);
  let tokens = lexTokens(text, tree);
  const escapes = new WeakMap<Node, Escape[]>();
  // An autolink's text is literal (`<a&amp;b>` shows `&amp;`): it has no
  // escapes to keep, and its source can't be matched as text.
  const literal = new WeakSet<Node>();
  walk(tree, (node) => {
    if (node.type === "link" && text[start(node)] !== "[") node.children?.forEach((child) => literal.add(child));
    if (node.type === "text") {
      escapes.set(node, literal.has(node) ? [] : keptEscapes(textUnits(text, node)));
    } else if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") {
      const found = scanTokens(inlineUnits(text, node));
      if (found.length) node.obsidian = found;
    } else if (node.type === "blockquote" && /^(?:paragraph|heading)$/.test(node.children?.[0]?.type ?? "")) {
      // A paragraph, or a setext heading (`> [!note]` over `> ---`); an ATX
      // heading starts with `#`, so it can't be a callout.
      const first = node.children![0];
      const units = inlineUnits(text, first);
      const close = units.findIndex((u) => u.kind === "bare" && /^[\]\n]$/.test(u.ch));
      const opens =
        text[start(first)] === "[" && units[0]?.kind === "bare" && units[0].ch === "[" && units[1]?.kind === "bare" && units[1].ch === "!";
      if (opens && units[close]?.ch === "]") {
        const fold = units[close + 1]?.kind === "bare" && /^[+-]$/.test(units[close + 1].ch) ? units[close + 1].ch : "";
        node.callout = units.slice(0, close + 1).map((u) => u.raw).join("") + fold;
        // Obsidian reads the title line on its own, so a `\` line break that
        // ends it shows there as a backslash; spaces don't (BB-10).
        const lineEnd = text.indexOf("\n", start(first));
        const titleBreak = first.children?.find((c) => c.type === "break" && (lineEnd < 0 || start(c) < lineEnd));
        if (titleBreak) node.titleEnd = text[start(titleBreak)] === "\\" ? "\\" : "spaces";
      }
    } else if (node.type === "listItem") {
      const lineEnd = text.indexOf("\n", start(node));
      const status = TASK.exec(text.slice(start(node), lineEnd < 0 ? text.length : lineEnd))?.[1];
      if (status !== undefined) node.status = status;
    }
  });
  if (typed) tokens = takeOutTyped(tree, tokens, escapes, typed);
  normalizeNotation(tree);
  return { tree: stripPositions(tree), tokens, escapes };
}

/**
 * Takes text a test typed (`typed`, plain letters) out of what was read:
 * out of every text, code and HTML value (moving the kept escapes after it
 * back), out of the Obsidian tokens (a tag it extended), and the text nodes
 * and paragraphs it leaves empty. Gives back the file's tokens without it.
 */
function takeOutTyped(tree: Node, tokens: string[], escapes: WeakMap<Node, Escape[]>, typed: string): string[] {
  const out = (s: string) => s.split(typed).join("");
  walk(tree, (node) => {
    if (typeof node.value === "string" && node.value.includes(typed)) {
      const at: number[] = [];
      for (let i = node.value.indexOf(typed); i >= 0; i = node.value.indexOf(typed, i + typed.length)) at.push(i);
      const kept = escapes.get(node);
      if (kept) {
        escapes.set(
          node,
          kept.map((e) => ({ ...e, index: e.index - typed.length * at.filter((i) => i + typed.length <= e.index).length })),
        );
      }
      node.value = out(node.value);
    }
    if (Array.isArray(node.obsidian)) node.obsidian = (node.obsidian as string[]).map(out);
  });
  const prune = (node: Node) => {
    if (!node.children) return;
    node.children.forEach(prune);
    node.children = node.children.filter(
      (c) => !(c.type === "text" && c.value === "") && !(c.type === "paragraph" && c.children?.length === 0),
    );
  };
  prune(tree);
  return tokens.map(out);
}

/**
 * Removes differences that are only notation:
 * - reference links/images become the inline links they stand for (same
 *   text, URL and title); the definition they used goes away, every other
 *   definition line (unused, or a repeated label) stays;
 * - `<br>`, `<br/>` and `<br />` are the same tag, except in a table cell,
 *   where it keeps its spelling (CLAUDE.md Decisions, 2026-10-25);
 * - a code span's line endings are spaces, as CommonMark reads them;
 * - a table row with fewer cells than the header gets empty ones, as GFM
 *   reads it. Cells past the header's stay: GFM hides them, but they are
 *   text of the file (BB-06).
 */
function normalizeNotation(tree: Node) {
  const definitions = new Map<string, Node>();
  walk(tree, (n) => {
    // CommonMark uses the first definition of a label.
    if (n.type === "definition" && !definitions.has(n.identifier as string)) definitions.set(n.identifier as string, n);
  });
  const used = new Set<string>();
  walk(tree, (n) => {
    if (n.type !== "linkReference" && n.type !== "imageReference") return;
    const def = definitions.get(n.identifier as string);
    if (!def) return;
    used.add(n.identifier as string);
    const { identifier: _i, label: _l, referenceType: _r, ...rest } = n;
    Object.keys(n).forEach((k) => delete n[k]);
    Object.assign(n, rest, {
      type: rest.type === "linkReference" ? "link" : "image",
      url: def.url,
      title: def.title ?? null,
    });
  });
  const usedDefinitions = new Set([...used].map((id) => definitions.get(id)));
  walk(tree, (n, path) => {
    if (n.children) n.children = n.children.filter((c) => !usedDefinitions.has(c));
    const br = n.type === "html" && /^<br\s*\/?>$/i.test(String(n.value).trim());
    if (br && !path.includes("<tableCell>")) n.value = "<br />";
    if (n.type === "inlineCode") n.value = String(n.value).replace(/\r\n?|\n/g, " ");
    if (n.type === "table") {
      const width = n.children?.[0]?.children?.length ?? 0;
      for (const row of n.children ?? []) {
        while ((row.children?.length ?? width) < width) row.children!.push({ type: "tableCell", children: [] });
      }
    }
  });
}

/** Check 1: the tree with notation removed and Obsidian syntax added (see the top of the file). */
export function contentTree(text: string): Node {
  return analyse(text).tree;
}

/** Check 2: the file's Obsidian tokens in order (see lexTokens and scanTokens). */
export function obsidianTokens(text: string): string[] {
  return analyse(text).tokens;
}

/** A value for a message, with invisible characters spelled out. */
function show(value: unknown): string {
  return (JSON.stringify(value) ?? "undefined").replace(
    /[^\P{Z} ]|\p{Cf}/gu,
    (c) => `\\u${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
  );
}

function tokenDifference(original: string[], written: string[]): string | null {
  const count = (tokens: string[]) => tokens.reduce((m, t) => m.set(t, (m.get(t) ?? 0) + 1), new Map<string, number>());
  const before = count(original);
  const after = count(written);
  const changed = [...new Set([...original, ...written])]
    .filter((t) => before.get(t) !== after.get(t))
    .map((t) => `${show(t)} ${before.get(t) ?? 0} → ${after.get(t) ?? 0}`);
  return changed.length ? changed.join(", ") : null;
}

/** Check 3, for two trees that are equal (so their text nodes pair up). */
function escapeDifference(original: Analysis, written: Analysis): string | null {
  const texts = (a: Analysis) => {
    const found: { path: string; node: Node }[] = [];
    walk(a.tree, (node, path) => node.type === "text" && found.push({ path, node }));
    return found;
  };
  const after = texts(written);
  for (const [i, { path, node }] of texts(original).entries()) {
    const now = new Map(written.escapes.get(after[i].node)!.map((e) => [e.index, e.raw]));
    const where = (index: number) => `${path} at ${index} in ${show(node.value)}`;
    for (const { index, raw } of original.escapes.get(node)!) {
      const as = now.get(index) ?? node.value!.slice(index, index + 1);
      if (as !== raw) return `${show(raw)} is written as ${show(as)}: ${where(index)}`;
      now.delete(index);
    }
    for (const [index, raw] of now) {
      if (!raw.startsWith("\\")) return `${show(node.value!.slice(index, index + 1))} is written as ${show(raw)}: ${where(index)}`;
    }
  }
  return null;
}

/**
 * Whether `written` keeps the content of `original`, as CommonMark/GFM and
 * Obsidian read it (see the top of the file). Null when it does, otherwise
 * one line per failing check with the first difference it found.
 *
 * `typed`: plain letters a test typed into `written` (none of them in
 * `original`). They are taken out of what `written` reads as (its text,
 * code and Obsidian tokens), not out of its source, where taking them out
 * could change how the rest reads (`[a\typed](u)` without them ends in `\]`).
 */
export function sameObsidianContent(original: string, written: string, options: { typed?: string } = {}): string | null {
  const before = analyse(original);
  const after = analyse(written, options.typed);
  const problems: string[] = [];
  const tree = firstDifference(before.tree, after.tree);
  if (tree) problems.push(`Content tree (original ≠ written) at ${tree}`);
  const tokens = tokenDifference(before.tokens, after.tokens);
  if (tokens) problems.push(`Obsidian tokens (original → written): ${tokens}`);
  const escapes = tree ? null : escapeDifference(before, after);
  if (escapes) problems.push(`Escape not kept: ${escapes}`);
  return problems.length ? problems.join("\n") : null;
}

/** First place two trees differ, as a readable path, or null if equal. */
export function firstDifference(a: unknown, b: unknown, path = "root"): string | null {
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b)) {
    return `${path}: ${show(a)} ≠ ${show(b)}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b as object)]);
    for (const k of keys) {
      const label = (a as Node).type ? `${path}<${(a as Node).type}>.${k}` : `${path}.${k}`;
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], label);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${path}: ${show(a)} ≠ ${show(b)}`;
}
