// The verbatim node: a piece of inline source the editor keeps exactly as
// written. In the remark tree it is `{ type: "verbatim", kind, value }`; in
// the editor an atom (one unit for the caret, deleted as a whole) shown as
// its source with the classes `verbatim verbatim-<kind>`; on save `value`
// is written back byte for byte, whatever is around it. `tight` is only for
// callout markers (callouts.ts) and math blocks kept as inline math at a
// list item's start (math.ts): the next block is right below, with no blank
// line. `setext` is only for callout markers: the header is a setext
// heading, and `setext` is its underline as written.
//
// An escape (`\[`) or a reference (`&#37;`) that is kept so the character stays text
// is shown as that character, which is what every program makes of it: a typed
// `[x]` is saved `\[x]`, and came back with its backslash showing (the attack on
// saving, finding 7). A character nobody can see (`&nbsp;`) is shown as its source.
//
// Inside inline code everything is literal, and Milkdown writes a code span
// from its text only: a verbatim node that gets the code mark (typing the
// closing backtick, Mod-e on a selection) becomes its source as code text.
//
// In a table cell GFM ends the cell at every `|` without a backslash before
// it, inside code and math too, so a source typed or pasted there is written
// with its `|` escaped (cellSource). A cell's own source already has them.

import type { Ctx } from "@milkdown/kit/ctx";
import type { NodeType } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $nodeSchema, $prose } from "@milkdown/kit/utils";
import { decodeString } from "micromark-util-decode-string";
import type { MdNode } from "./inline";
import type { StringifyState, Syntax } from "./types";

/** A verbatim node for the remark tree. `kind` names the syntax, as a CSS-class-safe word. */
export const verbatim = (kind: string, value: string): MdNode => ({ type: "verbatim", kind, value });

/** The one character an escape or reference stands for, where that can be seen. */
function character(kind: string, source: string): string | null {
  if (kind !== "escape" && kind !== "charRef") return null;
  const text = decodeString(source);
  return text === source || /[\p{Z}\p{C}]/u.test(text) ? null : text;
}

export const verbatimSchema = $nodeSchema("verbatim", () => ({
  group: "inline",
  inline: true,
  atom: true,
  attrs: {
    kind: { default: "text", validate: "string" },
    source: { default: "", validate: "string" },
    tight: { default: false, validate: "boolean" },
    setext: { default: "", validate: "string" },
  },
  // Plain-text copies and textBetween see the source too.
  leafText: (node) => node.attrs.source as string,
  toDOM: (node) => {
    const shown = character(node.attrs.kind as string, node.attrs.source as string);
    return [
      "span",
      {
        "data-type": "verbatim",
        "data-kind": node.attrs.kind,
        "data-source": node.attrs.source,
        "data-tight": node.attrs.tight ? "true" : undefined,
        "data-setext": node.attrs.setext || undefined,
        class: `verbatim ${shown === null ? `verbatim-${node.attrs.kind}` : "verbatim-character"}`,
      },
      shown ?? node.attrs.source,
    ];
  },
  // Copy and paste inside the editor goes through the DOM.
  parseDOM: [
    {
      tag: 'span[data-type="verbatim"]',
      getAttrs: (dom: HTMLElement) => ({
        kind: dom.dataset.kind ?? "text",
        source: dom.dataset.source ?? dom.textContent ?? "",
        tight: dom.dataset.tight === "true",
        setext: dom.dataset.setext ?? "",
      }),
    },
  ],
  parseMarkdown: {
    match: (node) => node.type === "verbatim",
    runner: (state, node, type) => {
      const setext = typeof node.setext === "string" ? node.setext : "";
      state.addNode(type, { kind: node.kind as string, source: node.value as string, tight: node.tight === true, setext });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "verbatim",
    runner: (state, node) => {
      const props: Record<string, string | boolean> = { kind: node.attrs.kind as string };
      if (node.attrs.tight) props.tight = true;
      if (node.attrs.setext) props.setext = node.attrs.setext as string;
      state.addNode("verbatim", undefined, node.attrs.source as string, props);
    },
  },
}));

/**
 * A plugin that turns atoms of one type with a code mark into their `source`
 * attribute as text, keeping the marks. Any atom that keeps its source needs
 * one (index.ts).
 */
export const sourceInCode = (name: string, type: (ctx: Ctx) => NodeType) =>
  $prose(
    (ctx) =>
      new Plugin({
        key: new PluginKey(`${name}-in-code`),
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const atom = type(ctx);
          const tr = state.tr;
          state.doc.descendants((node, pos) => {
            if (node.type !== atom || !node.marks.some((mark) => mark.type.spec.code)) return;
            const at = tr.mapping.map(pos);
            tr.replaceWith(at, at + node.nodeSize, state.schema.text(node.attrs.source as string, node.marks));
          });
          return tr.docChanged ? tr : null;
        },
      }),
  );

/** Turns verbatim nodes with a code mark into their source text, keeping the marks. */
export const verbatimInCode = sourceInCode("verbatim", (ctx) => verbatimSchema.type(ctx));

/**
 * A verbatim node's source as written in a table cell: every `|` that would
 * end the cell (no backslash before it, or an escaped one) gets a backslash,
 * as Obsidian writes wikilinks there. In math it becomes `\vert`, the same
 * symbol: Obsidian passes `\|` to math as it is, where it is the norm `‖`.
 */
export function cellSource(kind: string, source: string): string {
  return source.replace(/(\\*)\|/g, (match: string, backslashes: string, at: number) => {
    if (backslashes.length % 2) return match;
    if (kind !== "math") return `${backslashes}\\|`;
    // A letter right after would make a longer command name.
    return `${backslashes}\\vert${/[A-Za-z]/.test(source[at + match.length] ?? "") ? " " : ""}`;
  });
}

export const verbatimNode: Syntax = {
  name: "verbatim",
  milkdown: [verbatimSchema, verbatimInCode],
  handlers: {
    verbatim: (node: MdNode, _parent: unknown, state: StringifyState) =>
      state.stack.includes("tableCell") ? cellSource(node.kind as string, node.value ?? "") : (node.value ?? ""),
  },
};
