// Escapes and character references that must stay as written (gaps 27, 35;
// CLAUDE.md Decisions, 2026-10-25).
//
// remark reads `\#notatag` and `&#37;&#37;` as plain `#notatag` and `%%`, and
// a save writes them bare, which Obsidian then reads as a tag or a hidden
// comment. These are kept as verbatim nodes, byte for byte:
// - a backslash escape of a character Obsidian gives a meaning to:
//   `\#` `\$` `\%` `\=` `\[` `\^` `\|`;
// - a character reference to one of those (`&#37;`, `&#36;`, `&num;`), or to
//   an invisible character (`&nbsp;`, `&#8203;`, `&shy;`), which would
//   otherwise become a character no one can see.
// Visible references (`&copy;`) still become the character, and other
// escapes are written however the serializer needs them.
//
// Typing a backslash and then one of those characters makes the same node,
// so it is saved as typed.

import { InputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule } from "@milkdown/kit/utils";
import { remarkInlineSyntax, type InlineUnit } from "./inline";
import type { Syntax } from "./types";
import { verbatim, verbatimSchema } from "./verbatim";

const OBSIDIAN_CHARACTER = /^[#$%=[^|]$/;
const INVISIBLE_CHARACTER = /[\p{Z}\p{C}]/u;

const isKept = (unit: InlineUnit) =>
  unit.kind === "escaped" &&
  (OBSIDIAN_CHARACTER.test(unit.ch) || (unit.raw.startsWith("&") && INVISIBLE_CHARACTER.test(unit.ch)));

export const remarkKeptEscapes = remarkInlineSyntax({
  find: (run) => run.units.flatMap((unit, k) => (isKept(unit) ? [{ start: k, end: k + 1 }] : [])),
  replace: ({ raw }) => verbatim(raw.startsWith("\\") ? "escape" : "charRef", raw),
});

/** `\` then `#`, `$`, `%`, `=`, `[`, `^` or `|` becomes a kept escape (not in code). */
export const typedEscape = $inputRule(
  (ctx) =>
    new InputRule(
      /\\([#$%=[^|])$/,
      (state, match, start, end) => {
        // The marks the backslash was typed with.
        const marks = state.doc.nodeAt(start)?.marks;
        const node = verbatimSchema.type(ctx).create({ kind: "escape", source: match[0] }, undefined, marks);
        return state.tr.replaceWith(start, end, node);
      },
      { inCodeMark: false },
    ),
);

export const keptEscapes: Syntax = {
  name: "escapes",
  remark: [remarkKeptEscapes],
  milkdown: [typedEscape],
};
