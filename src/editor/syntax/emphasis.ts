// `*` and `_` that are signs, not markup (tester 1, finding 4).
//
// Stock Milkdown made `2 * 3 * 4` italic as it was typed (`2  *3*  4`), and
// `2 ** 3 ** 4` bold, though Markdown reads a marker with a space on its inner
// side as text. The typed rules here ask what CommonMark asks: text right inside
// both markers. One thing more for `*`: none opens right after a letter or a
// digit (`2*3*4`), as for `_`, since a person who types that means the sign; it
// is saved escaped, so it stays the sign in every program.
//
// A `*` or `_` with a space on both sides can't be markup anywhere in a line,
// so a save writes it as it is (remark escaped every one: `2 \* 3 \* 4`). At the
// start of a line, where `* ` is a bullet, remark's own rule still escapes it.
//
// Markers that touch a letter outside and punctuation inside don't work: in
// `Open**(bold)**`, as the space goes from `Open **(bold)**`, the asterisks are
// text to every reader. remark knows it, tries the other marker and writes the
// letter as a reference (`Ope&#x6E;**(bold)**`, which reads the same everywhere),
// but Milkdown put simpler writers of its own in the place of remark's, and the
// formatting was lost on the next save. Here remark's are back, each with the
// marker the file had. (highlight.ts does the same for `==`.) Spaces of any kind
// and line endings at the edges of formatted text go outside the markers, which
// don't work next to one either (Milkdown did so for the plain space only, and left
// `****` where nothing else was formatted).

import { inputRulesCtx, SchemaReady } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { emphasisSchema, emphasisStarInputRule, emphasisUnderscoreInputRule, strongInputRule, strongSchema } from "@milkdown/kit/preset/commonmark";
import { markRule } from "@milkdown/kit/prose";
import type { InputRule } from "@milkdown/kit/prose/inputrules";
import type { $InputRule } from "@milkdown/kit/utils";
import type { MdNode } from "./inline";
import type { Handle, Syntax, Unsafe } from "./types";

/** Puts `make`'s input rule in the place of a stock one. */
export const insteadOfRule =
  (stock: $InputRule, make: (ctx: Ctx) => InputRule): MilkdownPlugin =>
  (ctx) =>
  async () => {
    await ctx.wait(SchemaReady);
    // The stock rule was added when the schema was ready too (it was registered earlier).
    const rule = make(ctx);
    ctx.update(inputRulesCtx, (rules) => rules.map((r) => (r === stock.inputRule ? rule : r)));
    return () => ctx.update(inputRulesCtx, (rules) => rules.filter((r) => r !== rule));
  };

// `(?<!…\S*)`: in a web address the characters are the address's own
// (`https://x.y/_next_/`).
const typedItalic = [
  insteadOfRule(emphasisStarInputRule, (ctx) =>
    markRule(/(?<!(?:https?:\/\/|www\.)\S*)(?<![\p{L}\p{N}*])\*([^\s*](?:[^*]*[^\s*])?)\*$/u, emphasisSchema.type(ctx), {
      getAttr: () => ({ marker: "*" }),
    }),
  ),
  /** The stock rule, not in an address. */
  insteadOfRule(emphasisUnderscoreInputRule, (ctx) =>
    markRule(/(?<!(?:https?:\/\/|www\.)\S*)(?<![\p{L}\p{N}_])_(?![_\s])(.*?[^_\s])_$/u, emphasisSchema.type(ctx), {
      getAttr: () => ({ marker: "_" }),
    }),
  ),
];

/** The stock rule, with text right inside both markers. */
const typedBold = insteadOfRule(strongInputRule, (ctx) =>
  markRule(/(?<!(?:https?:\/\/|www\.)\S*)(?<![\p{L}\p{N}_:/])(?:\*\*|__)([^\s*_](?:[^*_]*[^\s*_])?)(?:\*\*|__)$/u, strongSchema.type(ctx), {
    getAttr: (match) => ({ marker: match[0].startsWith("*") ? "*" : "_" }),
  }),
);

const isMarkerRule = (p: Unsafe) =>
  (p.character === "*" || p.character === "_") && p.inConstruct === "phrasing" && !p.before && !p.after && !p.atBreak;

/**
 * Only a `*` or `_` with something other than a space next to it can be markup.
 * The rule's regex is given ready-made (remark keeps the one it builds there):
 * as `before` and `after`, remark takes a rule for one about the next
 * character's syntax, and leaves this one bare when that one is escaped
 * (`[*a[*` was written `\[*a\[*`, italic).
 */
export const loneMarkersBare = (patterns: Unsafe[]): Unsafe[] =>
  patterns.map((p) =>
    isMarkerRule(p)
      ? {
          character: p.character,
          inConstruct: p.inConstruct,
          notInConstruct: p.notInConstruct,
          _compiled: new RegExp(`(?<=[^ \\t\\r\\n])\\${p.character}|\\${p.character}(?=[^ \\t\\r\\n])`, "g"),
        }
      : p,
  );

/** What remark-stringify asks of a node written between markers (`containerPhrasing`). */
type Attention = (node: MdNode) => { construct: string; markers: string[]; sizes: number[] };

/** A writer for text between markers: remark finds ones that work, from `markers` in their order. */
function between(construct: string, size: number, markers: (node: MdNode) => string[]): Handle {
  const write: Handle = (node, _parent, state, info) => {
    const exit = state.enter("phrasing");
    const value = state.containerPhrasing({ type: "root", children: [node] } as never, info);
    exit();
    return value;
  };
  const attention: Attention = (node) => ({ construct, markers: markers(node), sizes: [size] });
  return Object.assign(write, { attention, peek: (node: MdNode) => markers(node)[0] });
}
const starFirst = (node: MdNode) => (node.marker === "_" ? ["_", "*"] : ["*", "_"]);

const MARKED = new Set(["emphasis", "strong", "delete", "highlight"]);
/** Whether nothing is left between markers, or as a link's text. */
const isEmpty = (node: MdNode): boolean => (node.type === "text" ? !node.value : (MARKED.has(node.type) || node.type === "link") && (node.children ?? []).every(isEmpty));

/** `children` with the spaces and line breaks at the edges of marked text outside
 * its markers, which don't work next to one, and nothing where only those were left. */
function edgesOutside(children: MdNode[]): MdNode[] {
  return children.flatMap((child): MdNode[] => {
    if (!child.children) return [child];
    child.children = joined(edgesOutside(child.children));
    if (MARKED.has(child.type)) {
      const [before, after]: MdNode[][] = [[], []];
      const { children } = child;
      for (;;) {
        const first = children[0];
        const spaces = first?.type === "text" ? /^\s*/.exec(first.value ?? "")![0].length : 0;
        if (first?.type === "break") before.push(children.shift()!);
        else if (first && spaces > 0) {
          before.push({ type: "text", value: first.value!.slice(0, spaces) });
          first.value = first.value!.slice(spaces);
        } else if (first?.type === "text" && !first.value) children.shift();
        else break;
      }
      for (;;) {
        const last = children.at(-1);
        const text = last?.type === "text" ? (last.value ?? "") : "";
        const kept = text.trimEnd().length;
        if (last?.type === "break") after.unshift(children.pop()!);
        else if (last && kept < text.length) {
          after.unshift({ type: "text", value: text.slice(kept) });
          last.value = text.slice(0, kept);
        } else if (last?.type === "text" && !text) children.pop();
        else break;
      }
      return [...before, ...(isEmpty(child) ? [] : [child]), ...after];
    }
    return isEmpty(child) ? [] : [child];
  });
}

/** Neighbouring texts as one. */
const joined = (nodes: MdNode[]) =>
  nodes.reduce<MdNode[]>((all, node) => {
    const last = all.at(-1);
    if (last?.type === "text" && node.type === "text") all[all.length - 1] = { ...last, value: `${last.value ?? ""}${node.value ?? ""}` };
    else all.push(node);
    return all;
  }, []);

const INLINE = new Set(["paragraph", "heading", "setextHeading", "tableCell"]);
const LETTER = /[^\s\p{P}\p{S}]/u;
/** A `_` doesn't work next to a letter, a `*` does. */
const starsInWords = (node: MdNode) => {
  node.children?.forEach((child, i, all) => {
    if (child.marker === "_" && (child.type === "emphasis" || child.type === "strong")) {
      const [before, after] = [all[i - 1], all[i + 1]].map((next) => (next?.type === "text" ? (next.value ?? "") : ""));
      if (LETTER.test(before.slice(-1)) || LETTER.test(after.slice(0, 1))) child.marker = "*";
    }
    starsInWords(child);
  });
};
const textOf = (node: MdNode | undefined) => (node?.type === "text" ? (node.value ?? "") : "");
/**
 * In CommonMark two runs of `*` don't pair when one of them could both open and close
 * and their lengths, each counted whole, add up to a multiple of 3. So in a word,
 * italic that ends (or starts) with italic, `x*a *b**`, and bold with bold, are
 * stars there; remark counts what is left of a run, and reads them. The inner one
 * gets the other sign, `x*a _b_*`, where it isn't next to a letter itself.
 */
const signsApart = (node: MdNode) => {
  node.children?.forEach((child, i, all) => {
    const inside = child.children ?? [];
    if ((child.type === "emphasis" || child.type === "strong") && inside.length > 1) {
      const [first, last] = [inside[0], inside.at(-1)!];
      if (last.type === child.type && LETTER.test(textOf(all[i - 1]).slice(-1)) && !LETTER.test(textOf(inside.at(-2)).slice(-1))) last.marker = "_";
      if (first.type === child.type && LETTER.test(textOf(all[i + 1]).slice(0, 1)) && !LETTER.test(textOf(inside[1]).slice(0, 1))) first.marker = "_";
    }
    signsApart(child);
  });
};
/** Before a save. */
const prepare = (node: MdNode) => {
  if (!INLINE.has(node.type)) return node.children?.forEach(prepare);
  node.children = joined(edgesOutside(node.children ?? []));
  starsInWords(node);
  signsApart(node);
};

export const emphasis: Syntax = {
  name: "emphasis",
  handlers: {
    emphasis: between("emphasis", 1, starFirst),
    strong: between("strong", 2, starFirst),
    // Never one `~`, which is text (strikethrough.ts).
    delete: between("strikethrough", 2, () => ["~"]),
  },
  prepare,
  milkdown: [...typedItalic, typedBold],
  unsafe: loneMarkersBare,
};
