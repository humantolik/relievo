// Obsidian wikilinks and embeds: `[[target#heading^block|alias]]` and
// `![[photo.png|300]]` (gap 17).
//
// remark reads them as text, and a save wrote `\[\[Brief]]`, which Obsidian
// shows as text. Each one, from a bare `[[` (with a bare `!` before it for an
// embed) to the first bare `]]` on the same line, becomes a `wikilink` node
// that keeps its exact source, escapes and markup inside included, and is
// written back unchanged. Code, escaped brackets and link URLs never start
// one.
//
// Obsidian reads a wikilink before any Markdown syntax around it, so they are
// read in the parser (a micromark construct, as highlight.ts does), ahead of
// links and images: `[[Note]](draft)` is a wikilink and then `(draft)`, not
// a link with the text `[Note]`; `[[a]]` stays a wikilink when a `[a]: url`
// line defines `a`; and `*`, backticks and URLs inside belong to it. Two
// kinds are left to the remark step that finds them in text by their source
// (inline.ts), after math and inline footnotes, which Obsidian reads first
// there: a `[[` right after a bare `^` (an inline footnote's bracket), and
// one with a bare `$` inside that can close math when math that opened
// before it in the block is still open (not closed before the `[[`, as in
// `$x$ [[a$b]]`). That step also finds the rest the parser can't, such as
// `[[a `b` c]]` with the code over two lines.
//
// Other Markdown readers (GitHub, VS Code) read `[[Note]](draft)` as a link
// in brackets, so a `(` right after a wikilink is written as the file had
// it: escaped (`[[Note]]\(draft)`), or bare where the file had a bare one
// (`bareParen`; `parsedFirst` writes the text after it as if nothing came
// before) while the parser still reads the wikilink first (parsedFirstAgain).
// One typed there is escaped.
//
// In the editor it is an inline atom shown as its alias or target, with the
// classes `wikilink` (and `wikilink-embed`). Opening the target and showing
// embeds is Phase 3 (gap 18).
//
// In a table cell every `|` is written as `\|` (as Obsidian does), so a
// wikilink pasted into a cell doesn't split it; a cell's own source already
// has them.
//
// Typing the closing `]]` of plain text makes the same node.

import { Mark } from "@milkdown/kit/prose/model";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule, $nodeSchema } from "@milkdown/kit/utils";
import { remarkInlineSyntax, type InlineRun, type InlineUnit, type MdNode, type UnitRange } from "./inline";
import { closingDollar, findMath } from "./math";
import {
  addExtension,
  asciiPunctuation,
  classifyCharacter,
  codes,
  markdownLineEnding,
  type Code,
  type Construct,
  type Effects,
  type State,
  type Token,
  type TokenizeContext,
} from "./micromark";
import type { RemarkProcessor, StringifyState, Syntax } from "./types";
import { sourceInCode } from "./verbatim";

/**
 * Each wikilink in a run, read as Obsidian does: from a bare `[[` to the
 * first bare `]]` on the same line, with something between; a bare `!`
 * just before makes it an embed.
 */
export function findWikilinks({ text }: InlineRun): UnitRange[] {
  const found: UnitRange[] = [];
  for (let k = text.indexOf("[["); k >= 0; k = text.indexOf("[[", k)) {
    const close = text.indexOf("]]", k + 2);
    const lineEnd = text.indexOf("\n", k + 2);
    if (close <= k + 2 || (lineEnd >= 0 && lineEnd < close)) {
      k += 2;
      continue;
    }
    found.push({ start: text[k - 1] === "!" ? k - 1 : k, end: close + 2 });
    k = close + 2;
  }
  return found;
}

/** The wikilinks the parser left in text (see the top of the file). */
const remarkWikilinksInText = remarkInlineSyntax({
  find: findWikilinks,
  replace: ({ raw }) => ({ type: "wikilink", value: raw }),
});

// Math by its rules (math.ts): an opening `$` is followed by a non-space, a
// closing one follows a non-space and isn't followed by a digit.

// Spaces at the edges of lines, which remark leaves out of text (a hard
// break's line ending stays).
const LEFT_OUT = new Set(["linePrefix", "lineSuffix", "whitespace", "hardBreakEscape", "hardBreakTrailing"]);
const unit = (kind: InlineUnit["kind"], ch: string): InlineUnit => ({ kind, ch, raw: ch, offset: -1 });

/**
 * Whether math that opened earlier in this inline content is still open
 * where the wikilink being read starts: findMath over what the parser has
 * read so far, as the remark step will see it (the characters of text,
 * line endings, and any other token as an opaque unit, an image with its
 * alt text as one). A `$` that math before it closed (`$x$ [[a$b]]`)
 * doesn't count.
 */
function mathOpenBefore(context: TokenizeContext): boolean {
  const units: InlineUnit[] = [];
  let image: Token | undefined; // skipped up to its exit
  // (The last event enters the wikilink.)
  for (const [kind, token] of context.events.slice(0, -1)) {
    if (image) {
      if (kind === "exit" && token === image) image = undefined;
      continue;
    }
    if (kind !== "enter" || LEFT_OUT.has(token.type)) continue;
    if (token.type === "data") for (const ch of context.sliceSerialize(token)) units.push(unit("bare", ch));
    else units.push(token.type === "lineEnding" ? unit("bare", "\n") : unit("opaque", "￼"));
    if (token.type === "image") image = token;
  }
  // `x$$` closes any math still open: then the last math found ends in it.
  const end = units.push(unit("bare", "x"), unit("bare", "$"), unit("bare", "$"));
  return (findMath({ units }).at(-1)?.end ?? 0) > end - 3;
}

/** `[[…]]` and `![[…]]` as findWikilinks reads them, as one `wikilink` token. */
function tokenizeWikilink(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;
  let brackets = 0; // of the opening `[[`
  let size = 0; // characters between the brackets
  let previous: Code = codes.leftSquareBracket;
  let dollar = false; // a bare `$` among them that can close math
  let afterDollar = false; // the code before is such a `$`, unless a digit follows

  const opening = (code: Code): State | undefined => {
    if (code !== codes.leftSquareBracket) return nok(code);
    effects.consume(code);
    return ++brackets < 2 ? opening : inside;
  };
  const inside = (code: Code): State | undefined => {
    if (code === null || markdownLineEnding(code)) return nok(code);
    if (afterDollar && !(code >= 48 && code <= 57)) dollar = true;
    afterDollar = code === codes.dollarSign && classifyCharacter(previous) !== 1;
    previous = code;
    effects.consume(code);
    if (code === codes.rightSquareBracket) return closing;
    size++;
    return code === codes.backslash ? escaped : inside;
  };
  // An escaped `]` doesn't close, and an escaped `$` isn't math.
  const escaped = (code: Code): State | undefined => {
    if (!asciiPunctuation(code)) return inside(code);
    previous = code;
    effects.consume(code);
    size++;
    return inside;
  };
  // After a `]`: a second one closes, unless nothing came between the brackets.
  const closing = (code: Code): State | undefined => {
    if (code !== codes.rightSquareBracket) {
      size++;
      return inside(code);
    }
    if (!size || (dollar && mathOpenBefore(self))) return nok(code);
    effects.consume(code);
    effects.exit("wikilink");
    return ok;
  };
  return (code) => {
    const last = self.events[self.events.length - 1];
    const afterCaret = self.previous === codes.caret && last?.[1].type !== "characterEscape";
    if (code === codes.leftSquareBracket && afterCaret) return nok(code);
    effects.enter("wikilink");
    if (code === codes.leftSquareBracket) return opening(code);
    effects.consume(code); // the `!` of an embed
    return opening;
  };
}

/** Also read by lib/linkRewrite.ts, so the rewriter finds what the editor shows. */
export const wikilinkConstruct: Construct = { name: "wikilink", tokenize: tokenizeWikilink };

/**
 * The parser part: wikilinks read ahead of Markdown syntax, as
 * `{ type: "wikilink", value }` nodes holding their source. The comparator
 * (src/test/mdast.ts) reads files with it too.
 */
export function remarkWikilinkParser(this: RemarkProcessor) {
  addExtension(this, "micromarkExtensions", {
    text: { [codes.leftSquareBracket]: wikilinkConstruct, [codes.exclamationMark]: wikilinkConstruct },
  });
  addExtension(this, "fromMarkdownExtensions", {
    enter: {
      wikilink(token) {
        this.enter({ type: "wikilink", value: this.sliceSerialize(token) }, token);
      },
    },
    exit: {
      wikilink(token) {
        this.exit(token);
      },
    },
  });
}

/**
 * Whether a wikilink written after `previous` is read by the parser again,
 * so text right after it can't attach to it (keepsBareParen). Not when it may
 * be left to the remark step: after text that ends in a bare `^` (a kept
 * `\^` is fine: footnotes.ts writes one there), or with a `$` inside that
 * can close math (whatever came before it).
 */
export const parsedFirstAgain = (node: MdNode, previous: MdNode | undefined) =>
  !closingDollar(node.value ?? "") && !(previous?.type === "text" && previous.value?.endsWith("^"));

/** Whether the `(` right after a wikilink stays bare (`parsedFirst`; see the top of the file). */
export const keepsBareParen = (node: MdNode, previous: MdNode | undefined) =>
  node.bareParen === true && parsedFirstAgain(node, previous);

/** Marks the wikilinks that have a bare `(` right after them in the source (`bareParen`). */
function markBareParens(node: MdNode, source: string) {
  const end = node.position?.end.offset;
  if (node.type === "wikilink" && end !== undefined && source[end] === "(") node.bareParen = true;
  node.children?.forEach((child) => markBareParens(child, source));
}

type Transformer = (tree: MdNode, file: { value?: unknown }) => void;

/** The remark step: wikilinks read by the parser, then the rest found in text; then their bare `(`. */
export function remarkWikilinks(this: RemarkProcessor): Transformer {
  remarkWikilinkParser.call(this);
  const inText = (remarkWikilinksInText as unknown as (this: RemarkProcessor) => Transformer).call(this);
  return (tree, file) => {
    inText(tree, file);
    if (typeof file.value === "string") markBareParens(tree, file.value);
  };
}

export interface WikilinkParts {
  embed: boolean;
  /** The page or file, as written (may be empty: `[[#Goals]]`). */
  target: string;
  /** After the first `#`: a heading, or `^id` for a block. */
  subpath: string;
  /** After the first `|` (`\|` in a table). For an image embed it is the width. */
  alias: string | null;
  /** What the editor shows. */
  label: string;
}

/** The parts of a wikilink's source. */
export function wikilinkParts(source: string): WikilinkParts {
  const embed = source.startsWith("!");
  const inner = source.slice(embed ? 3 : 2, -2);
  const bar = /\\?\|/.exec(inner);
  const link = bar ? inner.slice(0, bar.index) : inner;
  const alias = bar ? inner.slice(bar.index + bar[0].length) : null;
  const hash = link.indexOf("#");
  const target = hash < 0 ? link : link.slice(0, hash);
  const subpath = hash < 0 ? "" : link.slice(hash + 1);
  const path = [target, ...subpath.split("#")].filter(Boolean).join(" > ");
  const label = !embed && alias ? alias : path || inner;
  return { embed, target, subpath, alias, label };
}

/** The source as it is written: in a table cell with every `|` as `\|`. */
export const wikilinkSource = (source: string, inTableCell: boolean) =>
  inTableCell ? source.replace(/\\?\|/g, "\\|") : source;

export const wikilinkSchema = $nodeSchema("wikilink", () => ({
  group: "inline",
  inline: true,
  atom: true,
  attrs: {
    source: { default: "[[]]", validate: "string" },
    // The file has a bare `(` right after it (not kept through copy and paste).
    bareParen: { default: false, validate: "boolean" },
  },
  // Plain-text copies and textBetween see the source.
  leafText: (node) => node.attrs.source as string,
  toDOM: (node) => {
    const source = node.attrs.source as string;
    const { embed, label } = wikilinkParts(source);
    return [
      "span",
      {
        "data-type": "wikilink",
        "data-source": source,
        class: embed ? "wikilink wikilink-embed" : "wikilink",
        title: source,
      },
      label,
    ];
  },
  // Copy and paste inside the editor goes through the DOM: what is copied has an `a`,
  // for other apps (copying.ts), which must not be taken for a Markdown link.
  parseDOM: ["span", "a"].map((tag) => ({
    tag: `${tag}[data-type="wikilink"]`,
    priority: 70,
    getAttrs: (dom: HTMLElement) => (dom.dataset.source ? { source: dom.dataset.source } : false),
  })),
  parseMarkdown: {
    match: (node) => node.type === "wikilink",
    runner: (state, node, type) => {
      state.addNode(type, { source: node.value as string, bareParen: node.bareParen === true });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "wikilink",
    runner: (state, node) => {
      state.addNode("wikilink", undefined, node.attrs.source as string, node.attrs.bareParen ? { bareParen: true } : undefined);
    },
  },
}));

/**
 * Typing the last `]` of `[[…]]` or `![[…]]`: from the nearest `[[` that
 * has no `]]` after it, as findWikilinks reads it. Only plain text inside,
 * all with the same marks, becomes a wikilink; anything else stays as typed.
 */
export const typedWikilink = $inputRule(
  (ctx) =>
    new InputRule(
      // Other inline nodes are U+FFFC here.
      /!?\[\[(?:(?!\]\])[^\n\uFFFC])+\]\]$/,
      (state, _match, start, end) => {
        const marks = state.doc.nodeAt(start)?.marks ?? Mark.none;
        let plain = true;
        state.doc.nodesBetween(start, end, (node) => {
          if (node.isInline && !Mark.sameSet(node.marks, marks)) plain = false;
        });
        if (!plain) return null;
        const source = `${state.doc.textBetween(start, end)}]`;
        return state.tr.replaceWith(start, end, wikilinkSchema.type(ctx).create({ source }, undefined, marks));
      },
      { inCodeMark: false },
    ),
);

export const wikilinks: Syntax = {
  name: "wikilinks",
  remark: [remarkWikilinks],
  milkdown: [wikilinkSchema, typedWikilink, sourceInCode("wikilink", (ctx) => wikilinkSchema.type(ctx))],
  parsedFirst: { wikilink: keepsBareParen },
  handlers: {
    wikilink: (node: MdNode, _parent: unknown, state: StringifyState) =>
      wikilinkSource(node.value ?? "", state.stack.includes("tableCell")),
  },
};
