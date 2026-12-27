// Empty list items and quotes written as files have them (black-box BB-05).
//
// Milkdown writes an empty paragraph as `<br />` (its empty-line
// placeholder), and an empty list item or quote holds one in the editor, so
// `- foo⏎-⏎- bar` was saved `- foo⏎- <br />⏎- bar` and `>` as `> <br />`: an
// extra line break in Obsidian. An item or quote that holds nothing but an
// empty paragraph is written empty now, a bare marker (`-`, `2.`, `>`),
// whether it came from the file or the person made it.
//
// Except where a bare marker would be read with the paragraph right above
// it: the first item of a list right below a paragraph with no blank line
// between (the text of a tight list item, a tight callout header). There
// `- a⏎  -` is a heading, and `1.` or `*` would be text of that paragraph,
// so the item keeps the `<br />` (as before, see editorSetup.ts). A bare `>`
// is a quote wherever it is.
//
// An item or quote holding only a `<br>` in the file keeps it: Milkdown reads
// that as an empty paragraph too, so the item or quote remembers it
// (`lineBreak`).

import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { blockquoteSchema } from "@milkdown/kit/preset/commonmark";
import { extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";
import type { Node as ProseNode, NodeType } from "@milkdown/kit/prose/model";
import { isBlockSource, startsHtmlBlock } from "./htmlBlocks";
import type { MdNode } from "./inline";
import type { Join, StringifyState, Syntax } from "./types";

/** Nothing but what Markdown takes for space. (`trim` takes more: a line that
 * holds a no-break space is one that shows, in the file too.) */
const isSpace = (text: string) => /^[ \t\r\n]*$/.test(text);

/** Whether a block is an empty paragraph, or one with nothing but spaces and line breaks in it: Markdown has no such line. */
export function isBlankLine(node: ProseNode): boolean {
  let blank = node.type.name === "paragraph";
  node.forEach((child) => (blank &&= child.type.name === "hardbreak" || (child.isText && isSpace(child.text!))));
  return blank;
}

/** Whether a list item or quote holds nothing but an empty paragraph. */
const holdsNothing = (node: ProseNode) => node.childCount === 1 && isBlankLine(node.firstChild!);

const BR = /^<br\s*\/?\s*>$/i;

/** Marks the list items and quotes that hold only a `<br>` in the file (`lineBreak`). */
function remarkLineBreaks() {
  return (tree: MdNode) => {
    const visit = (node: MdNode) => {
      // `<br />` alone on its line is an HTML block, elsewhere inline HTML in a paragraph.
      const only = node.children?.length === 1 ? node.children[0] : undefined;
      const html = only?.type === "paragraph" && only.children?.length === 1 ? only.children[0] : only;
      if ((node.type === "listItem" || node.type === "blockquote") && html?.type === "html" && BR.test(String(html.value).trim())) {
        node.lineBreak = true;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** The node the parser just added, given `lineBreak` when its mdast node has it. */
function keepLineBreak(state: { top(): { content: ProseNode[] } | undefined }, node: MdNode, type: NodeType) {
  const content = state.top()?.content;
  const added = content?.at(-1);
  if (node.lineBreak !== true || !content || added?.type !== type) return;
  content[content.length - 1] = type.create({ ...added.attrs, lineBreak: true }, added.content, added.marks);
}

const lineBreakAttr = { lineBreak: { default: false, validate: "boolean" } };

/** `item` with its own first line as any empty one: a line that isn't written while it
 * is empty (`spare`, subpageCommand.ts) is the item's once `- ` or `[] ` was typed on it.
 * Left out, a to-do had nothing to put its box on, and the page couldn't be saved. */
function withOwnLine(item: ProseNode): ProseNode {
  const line = item.firstChild!;
  return line.attrs.spare && line.content.size === 0 ? item.copy(item.content.replaceChild(0, line.type.create({ ...line.attrs, spare: false }))) : item;
}

/** A plain list item (not a task) with nothing in it is written empty, marked `emptyItem`. */
const emptyListItems = (ctx: Ctx) => {
  ctx.update(extendListItemSchemaForTask.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, ...lineBreakAttr },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          keepLineBreak(state, node as MdNode, type);
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, item) => {
          const node = withOwnLine(item);
          if (node.attrs.checked != null || node.attrs.lineBreak || !holdsNothing(node)) {
            base.toMarkdown.runner(state, node);
            return;
          }
          state.addNode("listItem", [], undefined, { spread: node.attrs.spread, emptyItem: true });
        },
      },
    };
  });
};

/** A quote with nothing in it is written as a bare `>`. */
const emptyQuotes = (ctx: Ctx) => {
  ctx.update(blockquoteSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, ...lineBreakAttr },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          keepLineBreak(state, node as MdNode, type);
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          if (node.attrs.lineBreak || !holdsNothing(node)) {
            base.toMarkdown.runner(state, node);
            return;
          }
          state.addNode("blockquote", []);
        },
      },
    };
  });
};

/** How many blank lines the serializer puts between two blocks (mdast-util-to-markdown's own rule). */
function blankLinesBetween(left: MdNode, right: MdNode, parent: MdNode, state: StringifyState): number {
  for (let index = state.join.length - 1; index >= 0; index--) {
    const result = state.join[index](left as never, right as never, parent as never, state);
    if (result === true || result === 1) break;
    if (typeof result === "number") return result;
    if (result === false) return 1;
  }
  return 1;
}

/** The empty item a block starts with: a list's first one, also in a quote or an item (`> -`). */
const emptyItemFirst = (node: MdNode | undefined): MdNode | undefined =>
  node?.emptyItem ? node : ["list", "listItem", "blockquote"].includes(node?.type ?? "") ? emptyItemFirst(node!.children?.[0]) : undefined;

/** Before a save: the first item of a list right below a paragraph keeps its
 * `<br />` when it's empty (in a quote there too: remark reads the `-` as text),
 * and a paragraph of spaces is written as an empty one. */
const prepare = (tree: MdNode, state: StringifyState) => {
  const visit = (node: MdNode) => {
    if (node.type === "paragraph" && (node.children ?? []).every((child) => child.type === "break" || (child.type === "text" && isSpace(child.value ?? "")))) {
      node.children = [{ type: "html", value: "<br />" }];
    }
    node.children?.forEach((child, index) => {
      const item = emptyItemFirst(child);
      const above = node.children![index - 1];
      if (item && above?.type === "paragraph" && blankLinesBetween(above, child, node, state) === 0) {
        item.children = [{ type: "paragraph", children: [{ type: "html", value: "<br />" }] }];
      }
      visit(child);
    });
  };
  visit(tree);
};

/** A list numbered from anything but 1, or a list or a quote that starts with such a list. */
export const startsPastOne = (node: MdNode | undefined): boolean =>
  node?.type === "blockquote"
    ? startsPastOne(node.children?.[0])
    : node?.type === "list" && ((node.ordered === true && (node.start ?? 1) !== 1) || startsPastOne(node.children?.[0]?.children?.[0]));

/** Whether a heading holds a line break: it is written with a line under it, and starts as text. */
const isTwoLines = (node: MdNode): boolean => node.type === "break" || (node.children ?? []).some(isTwoLines);
/** What can't start right below the last line of a list or a quote, and would go on with it. */
const goesOnAbove = (node: MdNode) =>
  ["paragraph", "setextHeading", "table", "mathBlock"].includes(node.type) || (node.type === "heading" && isTwoLines(node)) || startsPastOne(node);

/** A paragraph that is a line of HTML in the file, as an empty one is (`<br />`): it
 * takes in whatever is right below it. */
export function isHtmlLine(node: MdNode): boolean {
  const html = node.type === "paragraph" && node.children?.length === 1 && node.children[0].type === "html" ? (node.children[0].value ?? "").trim() : null;
  return html !== null && (isBlockSource(html) || startsHtmlBlock(html, true));
}

/**
 * In a tight list item blocks stand right below each other, and there some of them
 * would be read with the one above: an empty line goes between.
 * - Text, a table and other blocks that start as text go on with the last line of a
 *   list or a quote right above them, text right below a table is one more row; a
 *   quote below a quote is one with it, a table below a table too.
 * - Whatever is right below a line of HTML (the `<br />` of an empty line too), a
 *   definition or a footnote is part of it.
 * - A `$$` block, and a list numbered from anything but 1 (in a quote there too, for
 *   remark), can't start right below text.
 * (Only an edit makes such an item: in a file the empty line is there.)
 */
const joinInTightItems: Join = (left, right) => {
  const [above, below] = [left as MdNode, right as MdNode];
  if (above.type === "footnoteDefinition" || isHtmlLine(above)) return 1;
  if (["list", "blockquote", "table"].includes(above.type)) return goesOnAbove(below) || (below.type === above.type && below.type !== "list") ? 1 : undefined;
  return above.type === "paragraph" && (below.type === "mathBlock" || startsPastOne(below)) ? 1 : undefined;
};

const lineBreakJoin = (ctx: Ctx) =>
  ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, join: [...(options.join ?? []), joinInTightItems] }));

export const emptyBlocks: Syntax = {
  name: "empty items and quotes",
  config: [emptyListItems, emptyQuotes, lineBreakJoin],
  remark: [remarkLineBreaks],
  // `***`, but in an item with that sign (the second of two lists has `*`) `* ***` is a divider itself.
  handlers: { thematicBreak: (node: MdNode, parent, state) => ((parent as MdNode | undefined)?.type === "listItem" && (parent as MdNode).children?.[0] === node && state.bulletCurrent === "*" ? "---" : "***") },
  prepare,
};
