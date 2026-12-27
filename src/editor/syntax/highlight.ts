// Obsidian's highlight, `==text==` (gap 25; FORMAT.md "Highlight").
//
// remark has no highlight: it read `==text==` as text, and a save escaped
// the `=` at the start of a line (`\==text==`, which Obsidian shows as text).
// Here it is a mark, like strikethrough in GFM:
// - parsing: a micromark extension with GFM strikethrough's rules for
//   exactly two `=`. A run of `==` opens when the next character isn't a
//   space (or is punctuation after a space or punctuation) and closes the
//   other way round, so `Intra==word==s`, `==**bold**==` and table cells
//   work, while `a == b` and `===` stay text. In an image's alt, which is
//   plain text, the `==` stay text too;
// - saving: the handler writes `==` itself, so nothing escapes it, and a
//   line-start `=` is escaped only where it could underline a heading
//   (`=` and spaces to the end of the line). Before a page is written, `=`
//   in text is escaped where the parser would read it as part of a `==`
//   (escapeEquals);
// - editing: typing `==text==`, Mod-Shift-H, or the toolbar button.

import { commandsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { isMarkSelectedCommand } from "@milkdown/kit/preset/commonmark";
import { markRule } from "@milkdown/kit/prose";
import { toggleMark } from "@milkdown/kit/prose/commands";
import { $command, $inputRule, $markSchema, $useKeymap } from "@milkdown/kit/utils";
import { keysOf, shortcutName } from "../../lib/shortcuts";
import type { MdNode, MdPoint } from "./inline";
import {
  addExtension,
  classifyCharacter,
  codes,
  resolveAll,
  type Code,
  type Construct,
  type Effects,
  type Event,
  type Point,
  type State,
  type Token,
  type TokenizeContext,
} from "./micromark";
import type { Handle, RemarkProcessor, Syntax, Unsafe } from "./types";
import { verbatim } from "./verbatim";

const TEMPORARY = "highlightSequenceTemporary";

/** Pairs each closing `==` with the nearest opening one before it (micromark-extension-gfm-strikethrough). */
function resolveAllHighlight(events: Event[], context: TokenizeContext): Event[] {
  for (let index = 0; index < events.length; index++) {
    const close = events[index][1];
    if (events[index][0] !== "enter" || close.type !== TEMPORARY || !close._close) continue;
    for (let open = index - 1; open >= 0; open--) {
      const opening = events[open][1];
      if (events[open][0] !== "exit" || opening.type !== TEMPORARY || !opening._open) continue;
      opening.type = close.type = "highlightSequence";
      const highlight: Token = { type: "highlight", start: { ...opening.start }, end: { ...close.end } };
      const text: Token = { type: "highlightText", start: { ...opening.end }, end: { ...close.start } };
      const inside = context.parser.constructs.insideSpan.null;
      const next: Event[] = [
        ["enter", highlight, context],
        ["enter", opening, context],
        ["exit", opening, context],
        ["enter", text, context],
        ...(inside ? resolveAll(inside, events.slice(open + 1, index), context) : events.slice(open + 1, index)),
        ["exit", text, context],
        ["enter", close, context],
        ["exit", close, context],
        ["exit", highlight, context],
      ];
      events.splice(open - 1, index - open + 3, ...next);
      index = open + next.length - 2;
      break;
    }
  }
  for (const [, token] of events) if (token.type === TEMPORARY) token.type = "data";
  return events;
}

function tokenizeHighlight(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const { previous, events } = this;
  let size = 0;
  const more = (code: Code): State | undefined => {
    if (code === codes.equalsTo) {
      if (size > 1) return nok(code); // a third `=`
      effects.consume(code);
      size++;
      return more;
    }
    if (size < 2) return nok(code);
    const token = effects.exit(TEMPORARY);
    const before = classifyCharacter(previous);
    const after = classifyCharacter(code);
    token._open = !after || (after === 2 && Boolean(before));
    token._close = !before || (before === 2 && Boolean(after));
    return ok(code);
  };
  return (code) => {
    // Not in the middle of a run of `=` (unless it follows an escaped one).
    if (previous === codes.equalsTo && events[events.length - 1][1].type !== "characterEscape") return nok(code);
    effects.enter(TEMPORARY);
    return more(code);
  };
}

const highlightConstruct: Construct = {
  name: "highlight",
  tokenize: tokenizeHighlight,
  resolveAll: resolveAllHighlight,
};

/** A `==` as text, `by` characters from `at`. With a position: text read next is added to it. */
function markerText(at: Point, by: number): MdNode {
  const point = (offset: number): MdPoint => ({ line: at.line, column: at.column + offset, offset: at.offset + offset });
  return { type: "text", value: "==", position: { start: point(by), end: point(by + 2) } };
}

/** The remark step: parses `==text==` into `{ type: "highlight", children }`. */
export function remarkHighlight(this: RemarkProcessor) {
  addExtension(this, "micromarkExtensions", {
    text: { [codes.equalsTo]: highlightConstruct },
    insideSpan: { null: [highlightConstruct] },
  });
  addExtension(this, "fromMarkdownExtensions", {
    canContainEols: ["highlight"],
    enter: {
      highlight(token) {
        this.enter({ type: "highlight", children: [] }, token);
      },
    },
    exit: {
      highlight(token) {
        this.exit(token);
        // An image's alt is plain text, made from its label's text: there a
        // highlight goes back to its `==`, which remark would have dropped
        // (`![a ==b==](x.png)` keeps the alt `a ==b==`).
        if (this.stack.some((node) => node.type === "image")) {
          const siblings = this.stack[this.stack.length - 1].children!;
          const { children } = siblings.pop() as MdNode;
          siblings.push(markerText(token.start, 0), ...children!, markerText(token.end, -2));
        }
      },
    },
  });
}

/** Writes a highlight node: `==`, its content, `==`. */
const writeHighlight: Handle = Object.assign(
  (node: unknown, _parent: unknown, state: Parameters<Handle>[2], info: Parameters<Handle>[3]) => {
    const tracker = state.createTracker(info);
    // The construct name only matters to unsafe patterns, none of which name it.
    const exit = state.enter("highlight" as never);
    let value = tracker.move("==");
    value += tracker.move(
      state.containerPhrasing(node as never, { ...tracker.current(), before: value, after: "=" }),
    );
    value += tracker.move("==");
    exit();
    return value;
  },
  { peek: () => "=" },
);

const isLineStartEquals = (p: Unsafe) =>
  p.atBreak === true && p.character === "=" && !p.before && !p.after && !p.inConstruct && !p.notInConstruct;

/** Line-start `=` only where it could underline a heading: `=`s and spaces to the end of the line. */
export const underlineEqualsOnly = (patterns: Unsafe[]): Unsafe[] =>
  patterns.map((p) =>
    isLineStartEquals(p) ? { atBreak: true, character: "=", after: "=*[ \\t]*(?:[\\r\\n]|$)" } : p,
  );

// --- `=` in text, before a page is written -------------------------------------
//
// Text can hold `==` too (typed and then the input rule undone, pasted as
// HTML), and text right next to a highlight changes how its `==` is read.
// So each block's inline content is read here the way the parser will read
// it (equalsUnits, sequences, pairs), and where it would read something
// other than the editor's highlights:
// - a text `=` right next to a highlight's `==` is escaped (`a\===b==`):
//   three `=` in a row are no marker. Inside a highlight every such `=` (and
//   any other this section escapes) is written as a character reference
//   instead (`==a&#61;==`, `==&#61;a==`): Obsidian keeps a backslash before
//   `=` inside a highlight as text and ends the highlight at the `==` after
//   it, so it read `==a\===` as `a\` highlighted, then `=` (gap 58,
//   `pnpm e2e:obsidian`);
// - a highlight's `==` that still can't open or close (it can't be between
//   a letter and punctuation: `x==\=a==`) gets the letter written as a
//   character reference (`&#x78;==\=a==`), as remark does for `*`;
// - a text `==` the parser would pair, with another one or with a
//   highlight's `==`, gets its first `=` escaped (`\==a==`), until none
//   does. `== spaced ==` and `a == b` pair with nothing and stay as they are.
// The added escapes are the verbatim nodes a file's own `\=` becomes. A
// link's text is read on its own, as the parser does. Bold, italic and
// strikethrough aren't (the parser may pair `==` inside them first), so a
// `==` in them can get an escape the parser wouldn't have needed.

/** One character of inline content as it will be written, as far as `==` goes. */
interface EqualsUnit {
  /** The characters the parser sees entering and leaving it: `\` and `=` for `\=`. */
  first: string;
  last: string;
  /** A `=` the highlight parser sees: unescaped in text, or one of a highlight's `==`. */
  equals: boolean;
  /** A backslash escape: a `==` may start right after it, though it ends in `=`. */
  escape?: boolean;
  /** A character of a text node, which can still be escaped or written as a reference. */
  text?: { node: MdNode; index: number; ch: string };
  /** Inside a highlight: escaped as `&#61;`, not `\=` (Obsidian). */
  inHighlight?: boolean;
  /** What the character is written as instead (`\=`, `&#x62;`). */
  written?: string;
  /** Part of a highlight's opening or closing `==`. */
  marker?: { node: MdNode; open: boolean };
}

const ATTENTION: Record<string, (node: MdNode) => string> = {
  emphasis: (node) => String(node.marker || "*"),
  strong: (node) => String(node.marker || "*"),
  delete: () => "~",
};
const BACKSLASH_ESCAPE = /^\\[!-/:-@[-`{-~]$/;

/** A node written as one piece, by its first and last character. */
function opaqueUnit(node: MdNode): EqualsUnit {
  const unit = (first: string, last: string, escape = false) => ({ first, last, equals: false, escape });
  if (node.type === "inlineCode") return unit("`", "`");
  if (node.type === "image") return unit("!", ")");
  if (node.type === "break") return unit("\\", "\n");
  if (node.type === "footnoteReference") return unit("[", "]");
  // Verbatim nodes, HTML, bare URLs, wikilinks: written as their value.
  const value = typeof node.value === "string" ? [...node.value] : [];
  return value.length ? unit(value[0], value.at(-1)!, BACKSLASH_ESCAPE.test(node.value!)) : unit("￼", "￼");
}

/** A link written `<url>`: nothing in it is read as Markdown. */
const autolink = (link: MdNode) => {
  const [only, ...rest] = link.children ?? [];
  return !rest.length && only?.type === "text" && (only.value === link.url || `mailto:${only.value}` === link.url);
};

/** A link's text, read on its own, and whether the link is inside a highlight. */
interface Label {
  nodes: MdNode[];
  inHighlight: boolean;
}

/** The units of inline content, in order; each link's text, read on its own, goes to `labels`. */
function equalsUnits(nodes: MdNode[], labels: Label[], units: EqualsUnit[] = [], inHighlight = false): EqualsUnit[] {
  for (const node of nodes) {
    if (node.type === "text") {
      let index = 0;
      for (const ch of node.value ?? "") {
        units.push({ first: ch, last: ch, equals: ch === "=", text: { node, index, ch }, inHighlight });
        index += ch.length;
      }
    } else if (node.type === "highlight") {
      const marker = (open: boolean): EqualsUnit => ({ first: "=", last: "=", equals: true, marker: { node, open } });
      units.push(marker(true), marker(true));
      equalsUnits(node.children ?? [], labels, units, true);
      units.push(marker(false), marker(false));
    } else if (Object.hasOwn(ATTENTION, node.type)) {
      const ch = ATTENTION[node.type](node);
      units.push({ first: ch, last: ch, equals: false });
      equalsUnits(node.children ?? [], labels, units, inHighlight);
      units.push({ first: ch, last: ch, equals: false });
    } else if (node.type === "link" && !autolink(node)) {
      labels.push({ nodes: node.children ?? [], inHighlight });
      units.push({ first: "[", last: ")", equals: false });
    } else {
      units.push(opaqueUnit(node));
    }
  }
  return units;
}

interface Sequence {
  /** Its first unit. */
  at: number;
  open: boolean;
  close: boolean;
}

const classOf = (ch: string) => classifyCharacter(ch ? ch.codePointAt(0)! : null);

/**
 * The `==` the parser reads in a run of units (tokenizeHighlight): exactly
 * two `=`, not right after another `=` (unless it is escaped). `before` and
 * `after` are the characters around the run ("" at the edge of a block).
 */
function sequences(units: EqualsUnit[], before: string, after: string): Sequence[] {
  const found: Sequence[] = [];
  units.forEach((unit, k) => {
    const previous = units[k - 1];
    if (!unit.equals || (previous?.last === "=" && !previous.escape)) return;
    let size = 1;
    while (units[k + size]?.first === "=") size++;
    if (size !== 2 || !units[k + 1].equals) return;
    const left = classOf(previous ? previous.last : before);
    const right = classOf(k + 2 < units.length ? units[k + 2].first : after);
    found.push({ at: k, open: !right || (right === 2 && Boolean(left)), close: !left || (left === 2 && Boolean(right)) });
  });
  return found;
}

/**
 * The sequences the parser pairs (resolveAllHighlight): each closing one
 * with the nearest opening one before it that is left; sequences between
 * them are text from then on.
 */
function pairs(found: Sequence[]): [Sequence, Sequence][] {
  const left = new Set(found);
  const paired: [Sequence, Sequence][] = [];
  found.forEach((close, c) => {
    if (!close.close || !left.has(close)) return;
    for (let o = c - 1; o >= 0; o--) {
      if (!left.has(found[o]) || !found[o].open) continue;
      paired.push([found[o], close]);
      for (const done of found.slice(o, c + 1)) left.delete(done);
      return;
    }
  });
  return paired;
}

const referenceUnit = (unit: EqualsUnit) => Object.assign(unit, { first: "&", last: ";", equals: false, written: "&#61;" });
const escapeUnit = (unit: EqualsUnit) =>
  unit.inHighlight
    ? referenceUnit(unit)
    : Object.assign(unit, { first: "\\", last: "=", equals: false, escape: true, written: "\\=" });
const encodeUnit = (unit: EqualsUnit) =>
  Object.assign(unit, { first: "&", last: ";", written: `&#x${unit.text!.ch.codePointAt(0)!.toString(16).toUpperCase()};` });

/** Decides which text units of one run of inline content are written differently (see the top of the section). */
function readBack(units: EqualsUnit[], before: string, after: string) {
  // Text `=` right next to a highlight's `==`.
  units.forEach((unit, k) => {
    if (!unit.marker) return;
    const [before, after] = [units[k - 1], units[k + 1]];
    if (before?.text && before.equals) (unit.marker.open ? escapeUnit : referenceUnit)(before);
    if (after?.text && after.equals) escapeUnit(after);
  });
  // A highlight's `==` that can't open or close: whitespace inside, or a letter outside with punctuation inside.
  for (const { at, open, close } of sequences(units, before, after)) {
    const marker = units[at].marker;
    if (!marker || !units[at + 1].marker || (marker.open ? open : close)) continue;
    const inside = marker.open ? units[at + 2] : units[at - 1];
    const outside = marker.open ? units[at - 1] : units[at + 2];
    if (inside?.text && classOf(inside.text.ch) === 1) encodeUnit(inside);
    else if (outside?.text && !classOf(outside.text.ch)) encodeUnit(outside);
  }
  // Text `==` the parser would pair.
  for (;;) {
    const wrong = pairs(sequences(units, before, after)).flatMap(([open, close]) => {
      const opening = units[open.at].marker;
      const closing = units[close.at].marker;
      if (opening?.open && closing && !closing.open && closing.node === opening.node) return [];
      return [open, close].filter((s) => units[s.at].text).slice(0, 1);
    });
    if (!wrong.length) return;
    for (const { at } of wrong) escapeUnit(units[at]);
  }
}

// (A setext callout header is a `setextHeading` when saved, callouts.ts.)
const INLINE_BLOCKS = new Set(["paragraph", "heading", "setextHeading", "tableCell"]);

/**
 * The `prepare` step: escapes `=` in text, and writes a letter next to a
 * highlight's `==` as a reference, where the parser would otherwise read
 * different highlights than the tree has.
 */
export function escapeEquals(tree: MdNode) {
  const changed = new Map<MdNode, EqualsUnit[]>();
  // A link's text inside a highlight is escaped as inside one (`&#61;`):
  // Obsidian ends the highlight at a `\==` there too.
  const read = (nodes: MdNode[], before: string, after: string, inHighlight = false) => {
    const labels: Label[] = [];
    const units = equalsUnits(nodes, labels, [], inHighlight);
    readBack(units, before, after);
    // In a link's text inside a highlight, any `==` would end the highlight in Obsidian.
    if (inHighlight) for (const { at } of sequences(units, before, after)) if (units[at].text) escapeUnit(units[at]);
    for (const unit of units) if (unit.written) changed.set(unit.text!.node, [...(changed.get(unit.text!.node) ?? []), unit]);
    for (const label of labels) read(label.nodes, "[", "]", label.inHighlight);
  };
  const hasEquals = (node: MdNode): boolean =>
    node.type === "highlight" || Boolean(node.value?.includes("=")) || Boolean(node.children?.some(hasEquals));
  const visit = (node: MdNode) => {
    if (!INLINE_BLOCKS.has(node.type)) node.children?.forEach(visit);
    else if (hasEquals(node)) read(node.children ?? [], "", "");
  };
  visit(tree);
  if (!changed.size) return;
  // Each changed text node becomes its text around the verbatim nodes.
  const split = (node: MdNode): MdNode[] => {
    const units = changed.get(node);
    if (!units) return [node];
    const value = node.value!;
    const pieces: MdNode[] = [];
    let from = 0;
    for (const { text, written, escape } of units) {
      if (text!.index > from) pieces.push({ type: "text", value: value.slice(from, text!.index) });
      pieces.push(verbatim(escape ? "escape" : "charRef", written!));
      from = text!.index + text!.ch.length;
    }
    if (from < value.length) pieces.push({ type: "text", value: value.slice(from) });
    return pieces;
  };
  const replace = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap(split);
    node.children.forEach(replace);
  };
  replace(tree);
}

export const highlightSchema = $markSchema("highlight", () => ({
  // How it nests with bold, italic and links: marks.ts.
  // Copy and paste inside the editor (and `<mark>` pasted from elsewhere).
  parseDOM: [{ tag: "mark" }],
  toDOM: () => ["mark", { class: "highlight" }, 0],
  parseMarkdown: {
    match: (node) => node.type === "highlight",
    runner: (state, node, markType) => {
      state.openMark(markType);
      state.next(node.children as MdNode[] as never);
      state.closeMark(markType);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "highlight",
    runner: (state, mark) => {
      state.withMark(mark, "highlight");
    },
  },
}));

export const toggleHighlightCommand = $command("ToggleHighlight", (ctx) => () => toggleMark(highlightSchema.type(ctx)));

/** Typing the closing `==` of `==text==` (text that doesn't start or end with a space). */
export const highlightInputRule = $inputRule((ctx) =>
  markRule(/(?:^|[^=])(==([^\s=](?:[^=]*[^\s=])?)==)$/, highlightSchema.type(ctx), {
    // The character before the `==` stays.
    updateCaptured: ({ fullMatch, start }) =>
      fullMatch.startsWith("==") ? {} : { fullMatch: fullMatch.slice(1), start: start + 1 },
  }),
);

/** ⇧⌘H toggles the highlight. */
export const highlightKeymap = $useKeymap("highlightKeymap", {
  ToggleHighlight: {
    shortcuts: keysOf("highlight"),
    command: (ctx) => {
      const commands = ctx.get(commandsCtx);
      return () => commands.call(toggleHighlightCommand.key);
    },
  },
});

/** The toolbar button (Crepe's formatting group, see editorSetup.ts). */
export const highlightToolbarItem = {
  icon: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
    <path fill-rule="evenodd" d="M15.5 3.5 20.5 8.5 11 18H6V13ZM15.5 6.3 8 13.8V16H10.2L17.7 8.5ZM3 20H21V22H3Z" />
  </svg>`,
  label: "Highlight",
  shortcut: shortcutName("highlight"),
  ariaKeyshortcuts: "Meta+Shift+H",
  active: (ctx: Ctx) => ctx.get(commandsCtx).call(isMarkSelectedCommand.key, highlightSchema.type(ctx)),
  onRun: (ctx: Ctx) => {
    ctx.get(commandsCtx).call(toggleHighlightCommand.key);
  },
};

export const highlight: Syntax = {
  name: "highlight",
  remark: [remarkHighlight],
  milkdown: [highlightSchema, toggleHighlightCommand, highlightInputRule, highlightKeymap],
  handlers: { highlight: writeHighlight },
  unsafe: underlineEqualsOnly,
  prepare: escapeEquals,
};
