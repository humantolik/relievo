// Code spans over several lines (black-box BB-03).
//
// remark keeps a code span's line endings in its text (`` `a⏎b` ``), and the
// editor kept them too. The page shows them as spaces, and when something
// next to the span was typed, ProseMirror read the span back from the page
// with spaces and split it: `` `foo⏎bar` `` became `` `foo` bar ``, only its
// first line still code. In CommonMark a code span's line endings are
// spaces, so the editor holds them as spaces, and the span remembers its
// text as written (`source`): while its text is still that, a save writes it
// over the same lines again; once it is typed into, it is written on one
// line, which reads the same.
//
// A line ending can't go everywhere: an ATX heading and a table cell are
// one line each, so ``### `a⏎b` c`` is a heading `` `a `` and a paragraph.
// A span that comes there with its lines (a paragraph made a heading,
// joined to one by Backspace, or dragged into a cell) is written on one
// line there. A level 1 or 2 heading is written setext, which can take it.

import type { Ctx } from "@milkdown/kit/ctx";
import { inlineCodeSchema } from "@milkdown/kit/preset/commonmark";
import type { MdNode } from "./inline";
import { lineEndingUnsafe } from "./text";
import type { Handle, StringifyState, Syntax } from "./types";

const LINE_ENDING = /\r\n?|\n/g;

const codeSpansOverLines = (ctx: Ctx) => {
  ctx.update(inlineCodeSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, source: { default: null, validate: "string|null" } },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, markType) => {
          const value = String((node as MdNode).value ?? "");
          if (!/[\r\n]/.test(value)) {
            base.parseMarkdown.runner(state, node, markType);
            return;
          }
          state.openMark(markType, { source: value });
          state.addText(value.replace(LINE_ENDING, " "));
          state.closeMark(markType);
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, mark, node) => {
          const source = mark.attrs.source as string | null;
          const text = node.text ?? "";
          state.withMark(mark, "inlineCode", source !== null && source.replace(LINE_ENDING, " ") === text ? source : text);
          return true;
        },
      },
    };
  });
};

/** Code right next to code is one span: between two, the backticks would be read as one run of them. */
const joinSpans = (node: MdNode) => {
  if (!node.children) return;
  node.children = node.children.reduce<MdNode[]>((all, child) => {
    const last = all.at(-1);
    if (child.type === "inlineCode" && last?.type === "inlineCode") all[all.length - 1] = { ...last, value: `${last.value ?? ""}${child.value ?? ""}` };
    else all.push(child);
    return all;
  }, []);
  node.children.forEach(joinSpans);
};

/**
 * Before a save: where a line ending can't be written, a code span's line
 * endings are written as spaces. remark's own handler (GFM's, which escapes
 * `|` in a table cell) writes the rest.
 */
const prepare = (tree: MdNode, state: StringifyState) => {
  joinSpans(tree);
  const stock = state.handlers.inlineCode as Handle | undefined;
  if (!stock) return;
  const inlineCode: Handle = (node, parent, state, info) => {
    const value = (node as MdNode).value ?? "";
    const oneLine = /[\r\n]/.test(value) && lineEndingUnsafe(state);
    return stock(oneLine ? ({ ...(node as object), value: value.replace(LINE_ENDING, " ") } as never) : node, parent, state, info);
  };
  Object.assign(inlineCode, { peek: (stock as { peek?: unknown }).peek });
  state.handlers.inlineCode = inlineCode as typeof state.handlers.inlineCode;
};

export const inlineCode: Syntax = {
  name: "code spans",
  config: [codeSpansOverLines],
  prepare,
};
