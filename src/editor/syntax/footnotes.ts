// Obsidian's inline footnotes, `^[The note text.]` (gap 27).
//
// remark has no inline footnotes: it reads `^[note]` as text, and a save
// writes `^\[note]`, which Obsidian shows as text. Each one, from a bare
// `^[` to its matching bare `]`, is kept as a verbatim node of kind
// `footnote`, shown as its source (rendering it is later work). Brackets in
// code, escapes and links inside don't count.
//
// Typing `]` to close a `^[…]` of plain text makes the same node.
//
// A `^` typed right before a wikilink would turn it into a footnote on
// reopen (`^[[a]]` is `^[` … `]`), so there it is written `\^`. Before a
// link (`x^[[a]](y)` is text and a link with the text `[a]`) or an embed it
// stays as written.

import { Mark, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule } from "@milkdown/kit/utils";
import { footnoteMarks } from "./footnoteMarks";
import { remarkInlineSyntax, type InlineRun, type MdNode, type UnitRange } from "./inline";
import type { Syntax } from "./types";
import { verbatim, verbatimSchema } from "./verbatim";

/** Each bare `^[` with its matching bare `]`. */
export function findInlineFootnotes({ text }: InlineRun): UnitRange[] {
  const found: UnitRange[] = [];
  for (let k = text.indexOf("^["); k >= 0; k = text.indexOf("^[", k)) {
    let depth = 0;
    let close = -1;
    for (let c = k + 1; c < text.length && close < 0; c++) {
      if (text[c] === "[") depth++;
      else if (text[c] === "]" && --depth === 0) close = c;
    }
    if (close < 0) {
      k += 2; // unclosed: a later `^[` inside it may still close
      continue;
    }
    found.push({ start: k, end: close + 1 });
    k = close + 1;
  }
  return found;
}

export const remarkInlineFootnotes = remarkInlineSyntax({
  find: findInlineFootnotes,
  replace: ({ raw }) => verbatim("footnote", raw),
});

/**
 * Typing the `]` of `^[…]`. Only plain text and kept pieces (escapes,
 * wikilinks: atoms with a `source`) inside, all with the same marks, becomes
 * a footnote; anything else stays as typed.
 */
export const typedInlineFootnote = $inputRule(
  (ctx) =>
    new InputRule(
      /\^\[(?:[^[\]\n]|\[[^[\]\n]*\])+\]$/,
      (state, _match, start, end) => {
        const type = verbatimSchema.type(ctx);
        const leaf = (node: ProseNode) => (typeof node.attrs.source === "string" ? node.attrs.source : "\uFFFC");
        const inside = state.doc.textBetween(start, end, undefined, leaf);
        const marks = state.doc.nodeAt(start)?.marks ?? Mark.none;
        let plain = !inside.includes("\uFFFC");
        state.doc.nodesBetween(start, end, (node) => {
          if (node.isInline && !Mark.sameSet(node.marks, marks)) plain = false;
        });
        if (!plain) return null;
        const node = type.create({ kind: "footnote", source: `${inside}]` }, undefined, marks);
        return state.tr.replaceWith(start, end, node);
      },
      { inCodeMark: false },
    ),
);

/** Writes the `^` that text ends in right before a wikilink (not an embed) as a kept escape, `\^`. */
export function escapeCaretsBeforeWikilinks(node: MdNode): void {
  const children = node.children ?? [];
  for (let i = children.length - 2; i >= 0; i--) {
    const [text, next] = [children[i], children[i + 1]];
    if (text.type !== "text" || !text.value?.endsWith("^")) continue;
    if (next.type !== "wikilink" || !next.value?.startsWith("[[")) continue;
    const rest = text.value.slice(0, -1);
    children.splice(i, 1, ...(rest ? [{ ...text, value: rest }] : []), verbatim("escape", "\\^"));
  }
  children.forEach(escapeCaretsBeforeWikilinks);
}

export const inlineFootnotes: Syntax = {
  name: "inline footnotes",
  remark: [remarkInlineFootnotes],
  milkdown: [typedInlineFootnote, footnoteMarks],
  prepare: escapeCaretsBeforeWikilinks,
};
