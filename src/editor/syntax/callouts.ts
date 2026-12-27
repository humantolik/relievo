// Obsidian callout headers, `> [!type|meta]± Title` (gap 26).
//
// remark reads a callout as a plain quote, and a save escapes its marker
// (`> \[!card|blue]+`), which turns it into a plain quote in Obsidian too.
// The marker that starts a quote's first paragraph, a bare `[!` up to the
// first bare `]` on that line plus a bare `+` or `-` right after it, is kept
// as a verbatim node of kind `callout`; the title and body after it stay
// text you can edit. This works at every nesting level, and in quotes inside
// list items. A deliberate `\[!note]` is not a callout and stays escaped
// (escapes.ts).
//
// Typing the `]` of `[!…]` at the start of a quote's first paragraph makes
// the same node. The callout block itself (folding, colors, columns, the
// gallery) is Phase 4.
//
// A header with the body's first block right below it (`> [!note]` over
// `> - a`, as FORMAT.md writes it) stays that way: the marker remembers it
// (`tight`), and a join rule writes no blank line there, while the block
// below can still start without one (a list, quote, fenced code, heading,
// table, divider, an HTML block that can).
//
// Obsidian reads the title line on its own, so a line break that ends it shows
// there when it is written `\`; one the file has keeps its spaces (lineEndings.ts).
//
// A header over a setext underline (`> [!note]` over `> ---` or `> -`) is
// a heading in CommonMark and still a callout in Obsidian. Its marker is
// kept too, and the header is saved as a setext heading again (Milkdown
// writes `## `, which no callout starts with): the marker remembers the
// underline as written (`setext`).

import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { headingSchema } from "@milkdown/kit/preset/commonmark";
import { Mark } from "@milkdown/kit/prose/model";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule } from "@milkdown/kit/utils";
import { startsPastOne } from "./emptyBlocks";
import { remarkInlineSyntax, type InlineRun, type MdNode, type UnitRange } from "./inline";
import type { Handle, Join, RemarkStep, Syntax } from "./types";
import { verbatim, verbatimSchema } from "./verbatim";

const MARKER = /^\[![^\]\n]*\][+-]?/;

/** Whether a quote's first block can hold its callout marker: a paragraph, or a setext heading (two lines or more). */
const isHeader = (block: MdNode) =>
  block.type === "paragraph" ||
  (block.type === "heading" && (block.position?.end.line ?? 0) > (block.position?.start.line ?? 0));

/** The callout marker a quote's first paragraph or setext heading starts with, if it has one. */
export function findCalloutMarker({ block, ancestors, text }: InlineRun): UnitRange[] {
  const quote = ancestors[ancestors.length - 1];
  if (!isHeader(block) || quote?.type !== "blockquote" || quote.children?.[0] !== block) return [];
  // `[`, `!`, `]` and the fold sign must be bare (`\[!x]` and `*[!x]*` aren't
  // callouts); what is between them, escapes included, is part of the marker.
  const marker = MARKER.exec(text);
  return marker ? [{ start: 0, end: marker[0].length }] : [];
}

const remarkCalloutMarkers = remarkInlineSyntax({
  find: findCalloutMarker,
  replace: ({ raw }) => verbatim("callout", raw),
});

// A setext header is a `heading` when read and a `setextHeading` when saved.
const HEADERS = new Set(["paragraph", "heading", "setextHeading"]);

/** The callout marker a quote starts with, if `quote` is one and has one. */
function markerOf(quote: MdNode): MdNode | undefined {
  const header = quote.type === "blockquote" ? quote.children?.[0] : undefined;
  const marker = header && HEADERS.has(header.type) ? header.children?.[0] : undefined;
  return marker?.type === "verbatim" && marker.kind === "callout" ? marker : undefined;
}

/** A setext heading's underline as written, without the `>` or indent before it. */
function underlineOf(heading: MdNode, source: string): string | null {
  const end = heading.position?.end.offset;
  if (end === undefined) return null;
  return source.slice(source.lastIndexOf("\n", end - 1) + 1, end).replace(/^[ \t>]*/, "");
}

/**
 * Marks the callout markers whose header has the next block on the line
 * right below it (`tight`), and keeps the underline of a setext header.
 */
export function markCalloutHeaders(node: MdNode, source: string): void {
  const marker = markerOf(node);
  const [header, next] = node.children ?? [];
  if (marker && header?.position && next?.position && next.position.start.line === header.position.end.line + 1) {
    marker.tight = true;
  }
  if (marker && header.type === "heading") {
    const underline = underlineOf(header, source);
    if (underline) marker.setext = underline;
  }
  node.children?.forEach((child) => markCalloutHeaders(child, source));
}

export const remarkCallouts: RemarkStep = function () {
  const markers = remarkCalloutMarkers.call(this);
  return (tree, file) => {
    markers?.(tree, file);
    const source = (file as { value?: unknown }).value;
    if (typeof source === "string") markCalloutHeaders(tree as MdNode, source);
  };
};

// CommonMark's HTML blocks that can start right below a paragraph (kinds
// 1–6); kind 7 (any other tag alone on its line) can't.
const HTML_BLOCK_NAMES =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|" +
  "fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|" +
  "menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
const HTML_INTERRUPTS = [
  /^<(?:pre|script|style|textarea)(?=[\t\n >]|$)/i,
  /^<(?:!--|\?|![A-Za-z]|!\[CDATA\[)/,
  new RegExp(`^</?(?:${HTML_BLOCK_NAMES})(?=[\\t\\n >]|/>|$)`, "i"),
];

/** A block that can start on the line right below a paragraph without joining it. */
function interruptsParagraph(node: MdNode): boolean {
  if (startsPastOne(node)) return false;
  if (node.type === "list") return (node.children?.[0]?.children?.length ?? 0) > 0;
  // Milkdown keeps an HTML block as the only content of a paragraph.
  const html = node.type === "paragraph" ? node.children?.[0] : undefined;
  if (html?.type === "html") return HTML_INTERRUPTS.some((start) => start.test(html.value ?? ""));
  // Milkdown writes headings as ATX, code as fenced, and dividers as `***`.
  return ["blockquote", "heading", "code", "table", "thematicBreak"].includes(node.type);
}

/** No blank line between a tight callout's header and the block below it. */
export const joinTightCallout: Join = (left, right, parent) => {
  const quote = parent as MdNode;
  if (quote.children?.[0] !== left || markerOf(quote)?.tight !== true) return undefined;
  // A heading's lines end with it; a paragraph goes on unless the next block interrupts it.
  return (left as MdNode).type !== "paragraph" || interruptsParagraph(right as MdNode) ? 0 : undefined;
};

const tightCalloutJoin = (ctx: Ctx) =>
  ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, join: [...(options.join ?? []), joinTightCallout] }));

/**
 * A heading that is a quote's first block and starts with a callout marker
 * that has an underline is saved as a `setextHeading` (written by
 * writeSetextHeading). At another level than written, the underline gets
 * that level's character; at level 3 and below it is an ATX heading.
 */
const setextCalloutHeaders = (ctx: Ctx) => {
  ctx.update(headingSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          base.toMarkdown.runner(state, node);
          const quote = state.top();
          const marker = node.firstChild;
          const setext = marker?.type === verbatimSchema.type(ctx) ? (marker.attrs.setext as string) : "";
          const level = node.attrs.level as number;
          if (!setext || level > 2 || quote?.type !== "blockquote" || quote.children?.length !== 1) return;
          const char = level === 1 ? "=" : "-";
          const underline = setext.startsWith(char) ? setext : setext.replace(/[=-]/g, char);
          Object.assign(quote.children[0], { type: "setextHeading", underline });
        },
      },
    };
  });
};

/** A setext callout header: its text, then its underline (as mdast-util-to-markdown writes setext headings). */
const writeSetextHeading: Handle = (node, _parent, state, info) => {
  const exit = state.enter("headingSetext");
  const phrasing = state.enter("phrasing");
  const value = state.containerPhrasing(node as never, { ...info, before: "\n", after: "\n" });
  phrasing();
  exit();
  return `${value}\n${(node as MdNode).underline as string}`;
};

/** Typing the `]` of a plain-text `[!…]` that starts a quote's first paragraph. */
export const typedCalloutMarker = $inputRule(
  (ctx) =>
    new InputRule(
      /^\[![^\]\n￼]*\]$/,
      (state, match, start, end) => {
        const $start = state.doc.resolve(start);
        const quote = $start.node(-1);
        const first = $start.parentOffset === 0 && quote?.type.name === "blockquote" && $start.index(-1) === 0;
        if (!first || $start.parent.type.name !== "paragraph") return null;
        let plain = true;
        state.doc.nodesBetween(start, end, (node) => {
          if (node.isInline && !Mark.sameSet(node.marks, Mark.none)) plain = false;
        });
        if (!plain) return null;
        const node = verbatimSchema.type(ctx).create({ kind: "callout", source: match[0] });
        return state.tr.replaceWith(start, end, node);
      },
      { inCodeMark: false },
    ),
);

export const callouts: Syntax = {
  name: "callouts",
  config: [tightCalloutJoin, setextCalloutHeaders],
  remark: [remarkCallouts],
  milkdown: [typedCalloutMarker],
  handlers: { setextHeading: writeSetextHeading },
};
