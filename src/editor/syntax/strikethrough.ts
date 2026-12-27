// Strikethrough is `~~text~~` only, as in Obsidian (gap 37).
//
// GFM also reads `~text~` as strikethrough, so a save wrote `~single~` as
// `~~single~~`, which Obsidian shows struck through where it showed the
// tildes before. Here one tilde is plain text when a file is read, and only
// a typed `~~text~~` makes strikethrough (stock Milkdown took `~text~` too).
// A lone `~` in text then starts nothing, so it is written as is (`~5 min`,
// `~single~`); only one next to another `~` is escaped, and at the start of
// a line one before two more (a code fence).

import type { Ctx } from "@milkdown/kit/ctx";
import { remarkGFMPlugin, strikethroughInputRule, strikethroughSchema } from "@milkdown/kit/preset/gfm";
import { markRule } from "@milkdown/kit/prose";
import { insteadOfRule } from "./emphasis";
import type { Syntax, Unsafe } from "./types";

const noSingleTilde = (ctx: Ctx) => {
  ctx.update(remarkGFMPlugin.options.key, (options) => ({ ...options, singleTilde: false }));
};

// remark-stringify escapes every `~` in text (its GFM rule) and every `~`
// at the start of a line (its code fence rule).
const isTildeRule = (p: Unsafe) =>
  p.character === "~" && p.inConstruct === "phrasing" && !p.before && !p.after && !p.atBreak;
const isLineStartTilde = (p: Unsafe) =>
  p.character === "~" && p.atBreak === true && !p.before && !p.after && !p.inConstruct && !p.notInConstruct;

/**
 * A `~` in text is escaped only next to another `~`, and at the start of a
 * line before two more. New objects: remark caches a rule's regex on it.
 */
export const tildePairsOnly = (patterns: Unsafe[]): Unsafe[] =>
  patterns.flatMap((p) => {
    if (isLineStartTilde(p)) return [{ atBreak: true, character: "~", after: "~~" }];
    if (!isTildeRule(p)) return [p];
    const { inConstruct, notInConstruct } = p;
    return [
      { character: "~", before: "~", inConstruct, notInConstruct },
      { character: "~", after: "~", inConstruct, notInConstruct },
    ];
  });

/** Stock Milkdown's rule with `~~` in place of `~{1,2}`, and text right inside both markers. */
const typedStrikethrough = insteadOfRule(strikethroughInputRule, (ctx) =>
  markRule(/(?<![\w:/])(~~)(\S(?:.*?\S)?)\1(?!\w|\/)$/, strikethroughSchema.type(ctx)),
);

export const strikethrough: Syntax = {
  name: "strikethrough",
  config: [noSingleTilde],
  milkdown: [typedStrikethrough],
  unsafe: tildePairsOnly,
};
