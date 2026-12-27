// How plain text is written: always escaped, by Obsidian's rules.
//
// Milkdown's own `text` handler returns a run unescaped when it ends in
// whitespace and has no `*`, `_` or `\` (to keep a trailing space out of a
// `&#x20;` reference). Before formatting that is often the case, so
// `\# Not heading **x**` was saved as a heading, `\- x *y*` as a list item
// and `&lt;div&gt; *x*` as HTML (gap 29). Here every run goes through
// remark's escaping; only the trailing whitespace of a run is written as is,
// unless a line break follows inside the paragraph (two spaces there would
// make a hard break).
//
// White space that Markdown drops is left out, not written as a character
// reference (tester 1, finding 16): remark wrote a space at the start of a line
// `&#x20;` (Enter pressed before a space, a paragraph typed with one) and a line
// ending next to another `&#xA;` (the middle line of a paragraph deleted). Neither
// shows on the page. Where a line ending can't be, in an ATX heading or a table
// cell, it is a space. A reference the file has stays (escapes.ts).
//
// On top of remark's rules (unsafe patterns, see mdast-util-to-markdown):
// - a `#` at the start of a line is escaped only where it could start a
//   heading (before a space, a tab, the end of the line or another `#`), so
//   `#tag` stays a tag in Obsidian instead of becoming `\#tag` (gap 27);
// - then each syntax module's `unsafe` changes, in list order;
// - right after a node the parser reads first again, where the module's
//   `parsedFirst` says so (a wikilink the file had a bare `(` after), text
//   is escaped as if nothing came before it.

import type { MdNode } from "./inline";
import type { Handle, StringifyState, Syntax, Unsafe } from "./types";

const isLineStartHash = (p: Unsafe) =>
  p.atBreak === true && p.character === "#" && !p.before && !p.after && !p.inConstruct && !p.notInConstruct;

/** Line-start `#` only where an ATX heading could start. */
export const headingHashOnly = (patterns: Unsafe[]): Unsafe[] =>
  patterns.map((p) => (isLineStartHash(p) ? { atBreak: true, character: "#", after: "(?:[ \t\r\n#]|$)" } : p));

type Parent = { children: MdNode[] };

const inScope = (stack: string[], names: Unsafe["inConstruct"], none: boolean) => {
  const list = typeof names === "string" ? [names] : (names ?? []);
  return list.length === 0 ? none : list.some((name) => stack.includes(name));
};

/**
 * Whether a line ending can't be written where the serializer is now: an
 * ATX heading and a table cell are one line each. remark's own test (its
 * `break` handler writes a space there).
 */
export const lineEndingUnsafe = (state: StringifyState): boolean =>
  state.unsafe.some(
    (p) =>
      p.character === "\n" &&
      !p.before &&
      !p.after &&
      inScope(state.stack, p.inConstruct, true) &&
      !inScope(state.stack, p.notInConstruct, false),
  );

/**
 * What a rule about the start of a line wants after its sign is looked at, not taken
 * in: remark goes on right after what a match took, and `-` alone on a line took the
 * line ending that the next line's rule needs (`-` and `- a` were written `\\-` and `- a`).
 */
const everyLineStart = (patterns: Unsafe[]): Unsafe[] =>
  patterns.map((p) => {
    if (!p.atBreak || !p.after) return p;
    // (Without the regex remark keeps on it.)
    const { _compiled, ...rule } = p as Unsafe & { _compiled?: RegExp };
    return { ...rule, after: `(?=${p.after})` };
  });

/** Blocks whose content starts a line: a space there says nothing. */
const LINES = new Set(["paragraph", "heading", "setextHeading", "tableCell"]);

/** `value` without the white space Markdown drops around line endings and at the start of a line. */
function withoutDropped(value: string, atStart: boolean, oneLine: boolean): string {
  const text = oneLine ? value.replace(/[ \t]*\n[ \t\n]*/g, " ") : value.replace(/[ \t]*\n[ \t\n]*/g, "\n");
  return atStart ? text.replace(/^[ \t\n]+/, "") : text;
}

/** The `text` handler, with the unsafe-pattern changes applied in order. */
export function obsidianText(
  changes: ((patterns: Unsafe[]) => Unsafe[])[],
  parsedFirst: NonNullable<Syntax["parsedFirst"]> = {},
): Handle {
  const rules = [headingHashOnly, ...changes, everyLineStart];
  // The state's list is new for every save; the changed copy is made once per save.
  const adjusted = new WeakMap<Unsafe[], Unsafe[]>();
  const escape = (state: StringifyState, value: string, info: Parameters<Handle>[3]) => {
    const stock = state.unsafe;
    let changed = adjusted.get(stock);
    if (!changed) adjusted.set(stock, (changed = rules.reduce((list, rule) => rule(list), stock)));
    state.unsafe = changed;
    try {
      // The empty `encode` list escapes punctuation with a backslash instead
      // of a character reference.
      // Of a marker before it (`~~`), only the last sign: remark looks for pairs from
      // the first one on, and took both of the marker's for one (`~~` and `~s` were
      // written `~~~s`, the start of a code block).
      return state.safe(value, { ...info, before: info.before.slice(-1), encode: [] });
    } finally {
      state.unsafe = stock;
    }
  };
  return (node, parent, state, info) => {
    const siblings = (parent as Parent | undefined)?.children ?? [];
    const index = siblings.indexOf(node as MdNode);
    const atStart = info.before.endsWith("\n") || (index === 0 && LINES.has((parent as MdNode | undefined)?.type ?? ""));
    const last = index === siblings.length - 1;
    const atLineEnd = /^(?:[\r\n]|$)/.test(info.after);
    let value = withoutDropped((node as { value: string }).value, atStart, lineEndingUnsafe(state));
    if (atLineEnd && !last) value = value.replace(/[ \t\n]+$/, "");
    else if (atLineEnd) value = value.replace(/\n$/, "");
    const previous = siblings[index - 1];
    if (previous && parsedFirst[previous.type]?.(previous, siblings[index - 2])) info = { ...info, before: "" };
    const [, body, trailing] = /^([^]*?)([ \t\n]*)$/.exec(value)!;
    if (!trailing) {
      const written = escape(state, value, info);
      // Next to a marker the last letter may be written as a reference: a backslash before it would take its `&`.
      return /[*_~=]/.test(info.after) ? written.replace(/(?<!\\)((?:\\\\)*)\\([\p{L}\p{N}])$/u, "$1\\\\$2") : written;
    }
    // Whitespace at the end of a block is dropped when the file is read, so
    // there the text before it is escaped as the end of the block (`# a #`
    // would lose its last `#` to the heading's closing sequence).
    return escape(state, body, { ...info, after: last && atLineEnd ? info.after : trailing[0] }) + trailing;
  };
}
