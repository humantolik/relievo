// The lines of a paragraph, as the file has them (tester 4, finding 3).
//
// A single line ending in a paragraph is a space in CommonMark, and Milkdown shows
// it as one. Obsidian shows a line break ("Strict line breaks" is off by default),
// and so does whoever wrote the note in a text editor, so here it is a line break
// on the page too: a `br`, as the one Shift+Enter makes. The two are told apart by
// what they are written as: `isInline` is a bare line ending, the other one `\`.
// In what is copied, `data-is-inline` says so for the app itself.
//
// A line break written with two spaces or more keeps them (`spaces`): typed beside,
// it came back as `\`, which Obsidian shows in its editing view, and in a
// callout's title everywhere (black-box BB-10). One typed is written `\` (FORMAT).
// Where a line ending can't be, both are what remark writes there: a space in an
// ATX heading; in a table cell they are a cell break, `<br>` (cellBreaks.ts).
//
// An empty line inside a paragraph (the text of its middle line deleted) can't be a
// bare line ending: two of them are a new paragraph. It is `\` alone on its line, as
// Shift+Enter twice makes. One a paragraph begins with (Enter pressed at the end of a
// line that others follow) is only somewhere to type, and isn't written while empty.

import type { Ctx } from "@milkdown/kit/ctx";
import { hardbreakSchema } from "@milkdown/kit/preset/commonmark";
import type { MdNode } from "./inline";
import type { Handle, RemarkStep, StringifyState, Syntax } from "./types";

/** What a line break written with spaces has before its line ending (remark makes one only of two spaces or more). */
const SPACES = /^ {2,}$/;

/** Every line break of the file written with spaces keeps them. */
function keepSpaces(node: MdNode, source: string) {
  const [from, to] = [node.position?.start.offset, node.position?.end.offset];
  if (node.type === "break" && from !== undefined && to !== undefined) {
    const spaces = /^[^\r\n]*/.exec(source.slice(from, to))![0];
    if (SPACES.test(spaces)) node.spaces = spaces;
  }
  node.children?.forEach((child) => keepSpaces(child, source));
}

export const remarkLineEndings: RemarkStep = () => (tree, file) => {
  const source = (file as { value?: unknown }).value;
  if (typeof source === "string") keepSpaces(tree as MdNode, source);
};

const lineBreaks = (ctx: Ctx) => {
  ctx.update(hardbreakSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, spaces: { default: null, validate: "string|null" } },
      toDOM: (node) => [
        "br",
        { "data-type": "hardbreak", "data-is-inline": node.attrs.isInline ? "true" : undefined, "data-spaces": node.attrs.spaces ?? undefined },
      ],
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const attrs = rule.getAttrs?.(dom) ?? {};
          const spaces = dom.dataset.spaces ?? "";
          return attrs && { ...attrs, ...(dom.dataset.isInline === "true" && { isInline: true }), spaces: SPACES.test(spaces) ? spaces : null };
        },
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          const spaces = (node as MdNode).spaces;
          const added = state.top()?.content.at(-1);
          if (typeof spaces === "string" && added?.type === type) {
            const content = state.top()!.content;
            content[content.length - 1] = type.create({ ...added.attrs, spaces }, added.content, added.marks);
          }
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          if (node.attrs.spaces && !node.attrs.isInline) state.addNode("break", undefined, undefined, { spaces: node.attrs.spaces });
          else base.toMarkdown.runner(state, node);
        },
      },
    };
  });
};

const TEXTBLOCKS = new Set(["paragraph", "heading", "setextHeading"]);

/** Before a save: the line ending of an empty line below another one is written `\`. */
function sayEmptyLines(node: MdNode) {
  if (!TEXTBLOCKS.has(node.type)) return node.children?.forEach(sayEmptyLines);
  let [empty, first] = [true, true];
  const walk = (parent: MdNode) => {
    parent.children = parent.children?.flatMap((child): MdNode[] => {
      if (child.type === "text" && child.value !== undefined) {
        const pieces: MdNode[] = [];
        const add = (value: string) => {
          const last = pieces.at(-1);
          if (last?.type === "text") last.value += value;
          else if (value) pieces.push({ ...child, value });
        };
        child.value.split("\n").forEach((line, i) => {
          if (i > 0) {
            if (empty && !first) pieces.push({ type: "break" });
            else add("\n");
            empty = true;
          }
          add(line);
          if (/[^ \t]/.test(line)) empty = first = false;
        });
        return pieces;
      }
      if (child.type === "break") {
        // (With nothing but its spaces it would be an empty line of the file, and end the paragraph.)
        const written = empty ? { ...child, spaces: undefined } : child;
        [empty, first] = [true, false];
        return [written];
      }
      if (child.children?.length) walk(child);
      else empty = first = false;
      return [child];
    });
  };
  walk(node);
}

/**
 * Before a save, too: a line break with `spaces` is written with them where
 * remark writes a line ending for it; elsewhere (an ATX heading, a table
 * cell: one line each) as remark writes any line break there, a space (one
 * pasted into a cell is a `<br>` cell break by then: cellBreaks.ts). It
 * stays remark's `break`, so a level 1 or 2 heading that holds one is still
 * written setext, which can take it.
 */
const writeSpaces = (tree: MdNode, state: StringifyState) => {
  sayEmptyLines(tree);
  const stock = state.handlers.break as Handle | undefined;
  if (!stock) return;
  const lineBreak: Handle = (node, parent, state, info) => {
    const written = stock(node, parent, state, info);
    const spaces = (node as MdNode).spaces;
    return typeof spaces === "string" && SPACES.test(spaces) && /\n$/.test(written) ? `${spaces}\n` : written;
  };
  state.handlers.break = lineBreak as typeof state.handlers.break;
};

export const lineEndings: Syntax = {
  name: "line endings",
  config: [lineBreaks],
  remark: [remarkLineEndings],
  prepare: writeSpaces,
};
