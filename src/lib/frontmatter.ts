// FORMAT.md "Frontmatter keys": the page settings in the YAML frontmatter at
// the top of a page, and the one-key editor the app changes them with ("How
// the app writes frontmatter"). Pure functions on a file's whole text, on
// top of markdownFile.ts's split: the frontmatter is the block the editor
// sets aside, fences included.
//
// Reading uses YAML's failsafe schema, so every value is text, a list or a
// mapping: `2024`, `1.0` and `yes` stay text, as names must. YAML that can't
// be read, a duplicate key, or anything but a mapping at the top means "no
// settings": nothing is read from it, and nothing is ever written to it.
// Neither is front matter in another format at the top of a page (Hugo's
// TOML or JSON): a YAML block in front of it would be what Hugo reads.
//
// Writing sets or removes one top-level key, and only a key the app owns.
// Only that key's own lines change; every other byte stays as it was: other
// keys, comments, quoting, key order, flow or block style, line endings, the
// BOM and the body. A comment at the end of the key's first line is kept. A
// value is written as a YAML double-quoted string, a list as a block list of
// them. Before an edit is handed back, its text is read again: it must hold
// the settings it held before with only that key changed, or the edit is
// refused. Nothing calls this on open; settings are written only after the
// person does something (create, rename, move, reorder: Phase 3).
//
// A list the file already has is changed entry by entry (setListEntries): each
// entry keeps its lines, comments and spelling wherever it goes, and one that
// leaves leaves its comments behind. A layout that can't be kept that way is
// refused, not rewritten. Nothing is written that lost a comment.
//
// FORMAT "Links in properties": a string in quotes that is one wikilink counts
// as a link, in any property (a list's items and nested mappings too).
// quotedWikilinks finds them, and setQuotedWikilink changes one in place when
// a rename or move would break it: only that string, in its own quoting, read
// back the same way.

import { isMap, isScalar, isSeq, Lexer, parseDocument, type YAMLMap, type YAMLSeq } from "yaml";
import { splitMarkdownFile } from "./markdownFile";

/** A value in frontmatter: text, a list or a mapping (the failsafe schema
 * has nothing else), or null for an explicit key without a value. */
export type YamlValue = string | null | readonly YamlValue[] | ReadonlyMap<YamlValue, YamlValue>;

/** What a page's frontmatter holds. */
export type Frontmatter =
  /** The file has no frontmatter. */
  | { kind: "none" }
  /** Its YAML can't be read, has a duplicate key or isn't a mapping: no
   * settings, and the app never writes it. */
  | { kind: "unreadable" }
  /** No YAML: the page starts with front matter in another format, as Hugo
   * writes it (TOML between `+++` lines, or a JSON object). No settings, and
   * the app never puts a YAML block in front of it: Hugo would read that
   * block and take its own front matter for text (a draft gets published). */
  | { kind: "foreign" }
  /** The top-level keys and their values, in file order. */
  | { kind: "settings"; settings: ReadonlyMap<string, YamlValue> };

/** The keys the app writes (FORMAT "How the app writes frontmatter"). */
export const APP_KEYS = ["title", "order", "cover", "icon"] as const;
export type AppKey = (typeof APP_KEYS)[number];

/** Why an edit writes nothing. "unreadable": the YAML can't be read (FORMAT:
 * the app doesn't write it). "unsupported": it can be read, but the key
 * can't be changed without changing something else: the top-level mapping
 * is written in flow style (`{title: x}`), the text would read back with
 * other settings changed too, or the page's front matter is in another
 * format (Frontmatter "foreign"). */
export type EditRefusal = "unreadable" | "unsupported";

/** The page's new text (the same text when nothing had to change), or why
 * nothing may be written. */
export type FrontmatterEdit = { ok: true; text: string } | { ok: false; reason: EditRefusal };

/** The settings in a page's frontmatter. `text` is the whole page, or just
 * its frontmatter block. */
export function readFrontmatter(text: string): Frontmatter {
  const block = splitBlock(text);
  if (!block) return isForeign(text) ? { kind: "foreign" } : { kind: "none" };
  const parsed = parseYaml(block.yaml);
  return parsed ? { kind: "settings", settings: parsed.settings } : { kind: "unreadable" };
}

/** Sets `key` to `value`: a text as a double-quoted string, a list as a
 * block list of them. An existing key is changed where it is; a new one is
 * added after everything else in the frontmatter, and a page without
 * frontmatter gets `---` … `---` right after its BOM, in its line endings.
 * A key that holds that value already is left as it is written. */
export function setFrontmatterKey(text: string, key: AppKey, value: string | readonly string[]): FrontmatterEdit {
  return edit(text, key, value);
}

/** Removes `key` with its lines. When nothing is left between the fences
 * but blank lines, the frontmatter goes too, with the blank lines after it
 * (FORMAT: the empty `---` block is removed). */
export function removeFrontmatterKey(text: string, key: AppKey): FrontmatterEdit {
  return edit(text, key, undefined);
}

/** An entry of a list after an edit: the item at that index of the list as the
 * file writes it, with its comments and spelling; that item with a new value in
 * place of the old; or a new text. */
export type ListEntry = number | { item: number; value: string } | string;

/**
 * Sets the list at `key`, which the file has, to `entries`. Items not among them
 * go, and their comments stay in the list, with the item after them. Refused
 * ("unsupported") where that can't be done with every comment and entry kept: a
 * flow list over several lines, an item whose `-` is alone on its line.
 */
export function setListEntries(text: string, key: AppKey, entries: readonly ListEntry[]): FrontmatterEdit {
  const block = splitBlock(text);
  if (!block) return refused("unsupported");
  const parsed = parseYaml(block.yaml);
  if (!parsed) return refused("unreadable");
  const { map, settings } = parsed;
  const current = settings.get(key);
  const list = map?.items.find((item) => isScalar(item.key) && item.key.value === key)?.value;
  if (!map || map.flow || !isSeq(list) || !isList(current ?? null)) return refused("unsupported");
  const values = current as readonly string[];
  const next = entries.map((e) => (typeof e === "string" ? e : typeof e === "number" ? values[e] : e.value));
  const unchanged = entries.every((e, i) => e === i) && entries.length === values.length;
  if (unchanged) return { ok: true, text };
  // An empty list has no layout to keep.
  if (values.length === 0) return edit(text, key, next);

  const { yaml } = block;
  const span = entrySpan(yaml, map, key);
  if (!span) return refused("unsupported");
  const eol = block.open.endsWith("\r\n") ? "\r\n" : "\n";
  const lines = list.flow ? flowListLines(yaml, span, list, entries) : blockListLines(yaml, span, list, entries, key, eol);
  if (lines === null) return refused("unsupported");
  const changed = yaml.slice(0, span.start) + lines + yaml.slice(span.end);
  if (commentsIn(changed) !== commentsIn(yaml)) return refused("unsupported");
  return checked(block.bom + block.open + changed + block.close + block.after + block.body, settings, key, next);
}

/** The comments in `yaml`, however they are arranged. */
function commentsIn(yaml: string): string {
  const comments: string[] = [];
  for (const token of new Lexer().lex(yaml)) if (token.startsWith("#")) comments.push(token);
  return comments.sort().join("\n");
}

/** Where a list's items are written, each with its parsed node's offsets. */
const offsetsOf = (node: unknown) => (node as { range?: [number, number, number] | null }).range ?? null;

/** A list's lines (`span`), with `entries` in place of its items. Each item is
 * its lines, with the comment lines and blank lines above it. */
function blockListLines(yaml: string, span: { start: number; keyLineEnd: number; end: number }, list: YAMLSeq, entries: readonly ListEntry[], key: AppKey, eol: string): string | null {
  const items: { above: string; lines: string; value: readonly [number, number] }[] = [];
  let from = span.keyLineEnd;
  for (const node of list.items) {
    const range = offsetsOf(node);
    if (!range) return null;
    const start = lineStart(yaml, range[0]);
    const end = lineEnd(yaml, Math.max(range[0], range[1] - 1));
    const lines = yaml.slice(start, end);
    if (start < from || !/^[ \t]*-(?:[ \t]|\r?\n)/.test(lines)) return null;
    items.push({ above: yaml.slice(from, start), lines, value: [range[0] - start, range[1] - start] });
    from = end;
  }
  const indent = /^[ \t]*/.exec(items[0].lines)![0];
  const index = (e: Exclude<ListEntry, string>) => (typeof e === "number" ? e : e.item);
  const kept = new Set(entries.flatMap((e) => (typeof e === "string" ? [] : [index(e)])));
  /** By the item after them, what the items that went left. */
  const left = new Map<number, string>();
  let leaving = "";
  items.forEach((item, i) => {
    if (kept.has(i)) {
      left.set(i, leaving);
      leaving = "";
      return;
    }
    const lastLine = item.lines.slice(lineStart(item.lines, item.lines.trimEnd().length));
    const comment = lineComment(lastLine).trimStart();
    leaving += (item.above.includes("#") ? item.above : "") + (comment ? `${indent}${comment}${eol}` : "");
  });
  const body = entries
    .map((e) => {
      if (typeof e === "string") return `${indent}- ${quoted(e)}${eol}`;
      const item = items[index(e)];
      const lines = typeof e === "number" ? item.lines : item.lines.slice(0, item.value[0]) + quoted(e.value) + item.lines.slice(item.value[1]);
      return left.get(index(e)) + item.above + lines;
    })
    .join("");
  const keyLine = yaml.slice(span.start, span.keyLineEnd);
  const head = entries.length > 0 ? keyLine : entry(key, [], indentOf(keyLine), lineComment(keyLine), eol);
  return head + body + leaving;
}

/** The entry's lines, with `entries` in place of the items of a flow list on one
 * line, each spelled as it was. */
function flowListLines(yaml: string, span: { start: number; end: number }, list: YAMLSeq, entries: readonly ListEntry[]): string | null {
  const range = offsetsOf(list);
  const ranges = list.items.map(offsetsOf);
  if (!range || ranges.includes(null) || yaml.slice(range[0], range[1]).includes("\n")) return null;
  const items = ranges as [number, number, number][];
  const spelled = (e: ListEntry) => (typeof e === "string" ? quoted(e) : typeof e === "number" ? yaml.slice(items[e][0], items[e][1]) : quoted(e.value));
  const between = items.length > 1 ? yaml.slice(items[0][1], items[1][0]) : ", ";
  const inner = yaml.slice(range[0], items[0][0]) + entries.map(spelled).join(between) + yaml.slice(items.at(-1)![1], range[1]);
  return yaml.slice(span.start, range[0]) + inner + yaml.slice(range[1], span.end);
}

/** A string in quotes in the frontmatter whose whole value is one wikilink. */
export interface QuotedWikilink {
  /** Where it is: the top-level key, then the keys and list positions under it. */
  at: readonly (string | number)[];
  /** The wikilink, as the YAML reads it: `[[Projects|up]]`. */
  value: string;
  /** The string in the page's text, its quotes included. */
  start: number;
  end: number;
}

/** A whole value that is one wikilink or embed: FORMAT counts no other. */
export const ONE_WIKILINK = /^!?\[\[(?:(?!\]\])[^\r\n])+\]\]$/;

/** The strings in quotes that are one wikilink, in file order. Nothing for
 * frontmatter the app can't read. `text` is the whole page. */
export function quotedWikilinks(text: string): QuotedWikilink[] {
  const block = splitBlock(text);
  if (!block) return [];
  const parsed = parseYaml(block.yaml);
  if (!parsed?.map) return [];
  const base = block.bom.length + block.open.length;
  const found: QuotedWikilink[] = [];
  const walk = (node: unknown, at: (string | number)[]) => {
    if (isMap(node)) {
      for (const pair of node.items) {
        if (isScalar(pair.key) && typeof pair.key.value === "string") walk(pair.value, [...at, pair.key.value]);
      }
    } else if (isSeq(node)) {
      node.items.forEach((item, i) => walk(item, [...at, i]));
    } else if (isScalar(node) && (node.type === "QUOTE_DOUBLE" || node.type === "QUOTE_SINGLE") && node.range) {
      if (typeof node.value === "string" && ONE_WIKILINK.test(node.value)) {
        found.push({ at, value: node.value, start: base + node.range[0], end: base + node.range[1] });
      }
    }
  };
  walk(parsed.map, []);
  return found.sort((a, b) => a.start - b.start);
}

/** The settings with the value at `at` replaced, or null if nothing is there. */
function withValueAt(value: YamlValue, at: readonly (string | number)[], replacement: string): YamlValue | null {
  if (at.length === 0) return replacement;
  const [step, ...rest] = at;
  if (value instanceof Map) {
    if (!value.has(step as string)) return null;
    const inner = withValueAt(value.get(step as string)!, rest, replacement);
    return inner === null ? null : new Map(value).set(step as string, inner);
  }
  if (isList(value) && typeof step === "number" && step < value.length) {
    const inner = withValueAt(value[step], rest, replacement);
    if (inner === null) return null;
    const copy = [...value];
    copy[step] = inner;
    return copy;
  }
  return null;
}

/** `link` (from quotedWikilinks on this same text) with the new value `value`,
 * in the quotes it had. Every other byte stays. The text is read back: it must
 * hold the settings it held before with only that string changed, so a string
 * another key takes through an alias is refused. */
export function setQuotedWikilink(text: string, link: QuotedWikilink, value: string): FrontmatterEdit {
  const before = readFrontmatter(text);
  if (before.kind === "unreadable") return refused("unreadable");
  if (before.kind !== "settings") return refused("unsupported");
  if (link.value === value) return { ok: true, text };
  const expected = withValueAt(before.settings as ReadonlyMap<YamlValue, YamlValue>, link.at, value);
  const quote = text[link.start];
  if (expected === null || (quote !== '"' && quote !== "'") || !ONE_WIKILINK.test(value)) return refused("unsupported");
  const written = quote === '"' ? quoted(value) : `'${value.replaceAll("'", "''")}'`;
  const next = text.slice(0, link.start) + written + text.slice(link.end);
  const after = readFrontmatter(next);
  return after.kind === "settings" && sameYaml(after.settings as YamlValue, expected) ? { ok: true, text: next } : refused("unsupported");
}

/** A page's frontmatter in its parts. */
interface Block {
  bom: string;
  /** The opening fence line, with its line break. */
  open: string;
  /** The YAML between the fences: empty, or whole lines. */
  yaml: string;
  /** The closing fence line, with its line break unless the file ends there. */
  close: string;
  /** Blank lines after the closing fence (markdownFile.ts counts them in). */
  after: string;
  body: string;
}

// The parts of the frontmatter splitMarkdownFile found. The middle is lazy,
// as there, so it ends at the same closing fence.
const PARTS = /^(---[ \t]*\r?\n)((?:[\s\S]*?\r?\n)?)(---[ \t]*(?:\r?\n|$))([\s\S]*)$/;

function splitBlock(text: string): Block | null {
  const file = splitMarkdownFile(text);
  const parts = PARTS.exec(file.frontmatter);
  if (!parts) return null;
  const [, open, yaml, close, after] = parts;
  return { bom: file.bom, open, yaml, close, after, body: file.body };
}

/** Front matter in another format at the very start of a page, as Hugo
 * reads it: TOML from a `+++` line to the next line that starts with `+++`
 * (an unclosed one is text, as Hugo can't read it either), or a JSON object
 * (`{`, then `"` or `}`: every JSON object starts so, a `{{date}}` template
 * doesn't). */
const FOREIGN = /^(?:\+\+\+[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\+\+\+|\{[ \t\r\n]*["}])/;

/** Whether `text` (a whole page) starts with front matter in another
 * format, after its BOM. */
const isForeign = (text: string) => FOREIGN.test(text.startsWith("\uFEFF") ? text.slice(1) : text);

interface Parsed {
  /** The top-level mapping; null when there is no content (or only comments). */
  map: YAMLMap | null;
  settings: ReadonlyMap<string, YamlValue>;
}

function parseYaml(yaml: string): Parsed | null {
  const doc = parseDocument(yaml, { schema: "failsafe" });
  // Duplicate keys are errors too (uniqueKeys), and so is a second document.
  if (doc.errors.length > 0) return null;
  if (doc.contents === null) return { map: null, settings: new Map() };
  if (!isMap(doc.contents)) return null;
  let settings: unknown;
  try {
    // Aliases are expanded; YAML that would expand too far throws.
    settings = doc.toJS({ mapAsMap: true });
  } catch {
    return null;
  }
  if (!(settings instanceof Map) || ![...settings.keys()].every((key) => typeof key === "string")) return null;
  return { map: doc.contents, settings: settings as Map<string, YamlValue> };
}

const refused = (reason: EditRefusal): FrontmatterEdit => ({ ok: false, reason });

/** Sets `key` to `value`, or removes it when `value` is undefined. */
function edit(text: string, key: AppKey, value: string | readonly string[] | undefined): FrontmatterEdit {
  if (!(APP_KEYS as readonly string[]).includes(key)) throw new Error(`the app doesn't write the key ${JSON.stringify(key)}`);
  const block = splitBlock(text);
  if (!block) {
    // Not even a removal: the app doesn't edit such a page's settings.
    if (isForeign(text)) return refused("unsupported");
    if (value === undefined) return { ok: true, text };
    const { bom, body, eol: most } = splitMarkdownFile(text);
    // (Nobody reads a `---` line that ends in `\r` alone.)
    const eol = most === "\r" ? "\n" : most;
    return checked(`${bom}---${eol}${entry(key, value, "", "", eol)}---${eol}${body}`, new Map(), key, value);
  }

  const parsed = parseYaml(block.yaml);
  if (!parsed) return refused("unreadable");
  const { map, settings } = parsed;
  if (value === undefined ? !settings.has(key) : settings.has(key) && sameYaml(settings.get(key)!, value)) {
    return { ok: true, text };
  }
  if (map?.flow) return refused("unsupported");

  const { yaml } = block;
  const eol = block.open.endsWith("\r\n") ? "\r\n" : "\n";
  let next: string;
  if (settings.has(key)) {
    const span = map && entrySpan(yaml, map, key);
    if (!span) return refused("unsupported");
    const line = yaml.slice(span.start, span.keyLineEnd);
    const written = value === undefined ? "" : entry(key, value, indentOf(line), lineComment(line), eol);
    next = yaml.slice(0, span.start) + written + yaml.slice(span.end);
  } else {
    const first = map?.items[0]?.key;
    const indent = isScalar(first) && first.range ? indentOf(yaml.slice(lineStart(yaml, first.range[0]))) : "";
    next = yaml + entry(key, value!, indent, "", eol);
  }

  const empty = value === undefined && /^[ \t\r\n]*$/.test(next);
  const result = empty
    ? block.bom + block.body
    : block.bom + block.open + next + block.close + block.after + block.body;
  return checked(result, settings, key, value);
}

/** `text`, once it reads back as `before` with only `key` changed. */
function checked(
  text: string,
  before: ReadonlyMap<string, YamlValue>,
  key: AppKey,
  value: string | readonly string[] | undefined,
): FrontmatterEdit {
  const expected = new Map(before);
  if (value === undefined) expected.delete(key);
  else expected.set(key, value);
  const after = readFrontmatter(text);
  // "foreign": the removed block left another format's front matter at the
  // top, which Hugo would then read.
  const settings = after.kind === "settings" ? after.settings : after.kind === "none" ? new Map() : null;
  return settings !== null && sameYaml(settings, expected) ? { ok: true, text } : refused("unsupported");
}

/** Equal values; mapping keys in the same order. */
function sameYaml(a: YamlValue, b: YamlValue): boolean {
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    const other = [...b];
    return [...a].every(([k, v], i) => sameYaml(k, other[i][0]) && sameYaml(v, other[i][1]));
  }
  if (isList(a)) return isList(b) && a.length === b.length && a.every((item, i) => sameYaml(item, b[i]));
  return a === b;
}

const isList = (value: YamlValue): value is readonly YamlValue[] => Array.isArray(value);

const lineStart = (text: string, offset: number) => text.lastIndexOf("\n", offset - 1) + 1;

/** The end of the line `offset` is on, after its line break. */
function lineEnd(text: string, offset: number): number {
  const lf = text.indexOf("\n", offset);
  return lf === -1 ? text.length : lf + 1;
}

const indentOf = (line: string) => /^ */.exec(line)![0];

/** The lines of the top-level entry for `key`: from the start of the line
 * its key is on to the line break after the end of its value. */
function entrySpan(yaml: string, map: YAMLMap, key: string): { start: number; keyLineEnd: number; end: number } | null {
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === key);
  const keyNode = pair?.key;
  if (!isScalar(keyNode) || !keyNode.range) return null;
  const value = pair!.value as { range?: [number, number, number] } | null;
  // The value's last character: a block scalar's is its line break (and
  // blank lines it keeps), any other value's the end of its text.
  const last = Math.max(keyNode.range[1], value?.range?.[1] ?? 0) - 1;
  return { start: lineStart(yaml, keyNode.range[0]), keyLineEnd: lineEnd(yaml, keyNode.range[0]), end: lineEnd(yaml, last) };
}

/** Markers the lexer puts between tokens; they aren't in the source. */
const MARKERS = new Set(["\x02", "\x18", "\x1f"]);

/** The comment at the end of an entry's first line, with the blanks before
 * it (` # note`), or "". The line starts a top-level entry, so it reads the
 * same on its own. */
function lineComment(line: string): string {
  let offset = 0;
  for (const token of new Lexer().lex(line)) {
    if (MARKERS.has(token)) continue;
    if (token.startsWith("#")) {
      const blanks = /[ \t]*$/.exec(line.slice(0, offset))![0].length;
      return line.slice(offset - blanks, offset + token.length);
    }
    offset += token.length;
  }
  return "";
}

/** One entry as the app writes it. */
function entry(key: AppKey, value: string | readonly string[], indent: string, comment: string, eol: string): string {
  if (typeof value === "string") return `${indent}${key}: ${quoted(value)}${comment}${eol}`;
  if (value.length === 0) return `${indent}${key}: []${comment}${eol}`;
  return `${indent}${key}:${comment}${eol}${value.map((item) => `${indent}  - ${quoted(item)}${eol}`).join("")}`;
}

/** Characters a double-quoted string holds as escapes: control characters,
 * line and paragraph separators, the byte order mark and lone surrogates.
 * Titles have none (fileNames.ts cleans them); other names might. */
const ESCAPED = /^[\p{Cc}\p{Cs}\u2028\u2029\uFEFF]$/u;
const SHORT_ESCAPES: Record<string, string> = { "\t": "\\t", "\n": "\\n", "\r": "\\r" };

/** `value` as a YAML double-quoted string, `"` and `\` escaped. */
function quoted(value: string): string {
  let out = "";
  for (const c of value) {
    if (c === '"' || c === "\\") out += `\\${c}`;
    else if (ESCAPED.test(c)) out += SHORT_ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
    else out += c;
  }
  return `"${out}"`;
}
