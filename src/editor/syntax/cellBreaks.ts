// Line breaks in table cells (gap 34). FORMAT: "Multi-line table cells:
// `<br>` inside the cell." A table row is one line in Markdown, so a `<br>` is
// the only way to break a line in a cell.
//
// Reading: a `<br>` in a cell, in any spelling (`<br>`, `<br/>`, `<br />`,
// `<BR>`), becomes a cell break: an inline atom shown as a line break, which
// keeps its spelling and is written back as it was. Milkdown would otherwise
// show it as raw HTML, and take a cell holding only `<br>` for its own
// empty-cell placeholder, saving the cell empty. Outside a table, `<br>` stays
// as Milkdown shows it.
//
// Making one in a cell: Shift+Enter, typing `<br>` (any spelling), or pasting
// several lines (each line break and each new paragraph becomes one). A new
// one is written `<br>`.
//
// A cell holds one line, so only paragraphs pasted into it can join it.
// Anything else pasted there (an image block, a list, a heading, a math or
// code block) goes right after the table, as it is, and the table stays
// whole. Nothing pasted is dropped and no markup is lost.

import { commandsCtx, editorViewOptionsCtx, parserCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { Fragment, Slice, type Node as ProseNode, type Schema } from "@milkdown/kit/prose/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $command, $inputRule, $nodeSchema, $prose, $useKeymap } from "@milkdown/kit/utils";
import { mend } from "../mend";
import type { MdNode } from "./inline";
import type { Syntax } from "./types";

/** Every spelling of `<br>` HTML reads as one line break. */
const BR = /^<br\s*\/?\s*>$/i;
const CELLS = new Set(["table_cell", "table_header"]);

/** mdast: every `<br>` inside a table cell becomes a `cellBreak`, before
 * Milkdown's own steps see it. */
function remarkCellBreaks() {
  return (tree: MdNode) => {
    const visit = (node: MdNode, inCell: boolean) => {
      const cell = inCell || node.type === "tableCell";
      node.children?.forEach((child, i) => {
        if (cell && child.type === "html" && typeof child.value === "string" && BR.test(child.value)) {
          node.children![i] = { type: "cellBreak", value: child.value, position: child.position };
        } else visit(child, cell);
      });
    };
    visit(tree, false);
  };
}

export const cellBreakSchema = $nodeSchema("cell_break", () => ({
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  attrs: { source: { default: "<br>", validate: "string" } },
  // Plain-text copies see a line break.
  leafText: () => "\n",
  // The <br> inside is drawn, never read: this rule takes the whole span.
  toDOM: (node) => [
    "span",
    { "data-type": "cell-break", "data-source": node.attrs.source, class: "cell-break" },
    ["br"],
  ],
  parseDOM: [
    {
      tag: 'span[data-type="cell-break"]',
      getAttrs: (dom: HTMLElement) => ({ source: dom.dataset.source && BR.test(dom.dataset.source) ? dom.dataset.source : "<br>" }),
    },
  ],
  parseMarkdown: {
    match: (node) => node.type === "cellBreak",
    runner: (state, node, type) => {
      state.addNode(type, { source: node.value as string });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "cell_break",
    runner: (state, node) => {
      state.addNode("html", undefined, node.attrs.source as string);
    },
  },
}));

/** Whether the caret (or the selection's start) is in a table cell. */
export function inCell(state: EditorState): boolean {
  const { $from, $to } = state.selection;
  if ($from.depth < 1 || !CELLS.has($from.node(-1).type.name)) return false;
  return $from.sameParent($to);
}

/** Where a cell's paragraph selected as a whole ends, or null. One click on a
 * cell that holds text selects its paragraph so (Crepe's table view). */
export function selectedCellLineEnd(state: EditorState): number | null {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== "paragraph") return null;
  return CELLS.has(sel.$from.parent.type.name) ? sel.to - 1 : null;
}

/** Shift+Enter in a cell: a line break, saved `<br>`; with the cell's line
 * selected as a whole, at the end of its text. */
export const insertCellBreak = $command("InsertCellBreak", (ctx) => () => (state, dispatch) => {
  const lineEnd = selectedCellLineEnd(state);
  if (lineEnd === null && !inCell(state)) return false;
  const tr = state.tr;
  if (lineEnd !== null) tr.setSelection(TextSelection.create(state.doc, lineEnd));
  dispatch?.(tr.replaceSelectionWith(cellBreakSchema.type(ctx).create(), true).scrollIntoView());
  return true;
});

export const cellBreakKeymap = $useKeymap("cellBreakKeymap", {
  InsertCellBreak: {
    shortcuts: "Shift-Enter",
    // Ahead of Milkdown's hard break (50), which does nothing in a cell.
    priority: 100,
    command: (ctx) => {
      const commands = ctx.get(commandsCtx);
      return () => commands.call(insertCellBreak.key);
    },
  },
});

/** `<br>` typed in a cell, in any spelling, becomes a line break. */
export const typedCellBreak = $inputRule(
  (ctx) =>
    new InputRule(
      /<br\s*\/?\s*>$/i,
      (state, match, start, end) => {
        if (!inCell(state)) return null;
        const marks = state.doc.resolve(start).marks();
        return state.tr.replaceWith(start, end, cellBreakSchema.type(ctx).create({ source: match[0] }, undefined, marks));
      },
      { inCodeMark: false },
    ),
);

/** The inline content of `blocks`, one line each, with a cell break where a
 * line or a block ends; null when there is nothing to join. */
function joinedLines(schema: Schema, ctx: Ctx, blocks: ProseNode[]): Fragment | null {
  const parts: ProseNode[] = [];
  const lineBreak = () => cellBreakSchema.type(ctx).create();
  blocks.forEach((block, i) => {
    if (i > 0) parts.push(lineBreak());
    block.forEach((child) => {
      if (child.type.name === "hardbreak") {
        parts.push(lineBreak());
      } else if (child.isText && child.text!.includes("\n")) {
        child.text!.split("\n").forEach((line, k) => {
          if (k > 0) parts.push(lineBreak());
          if (line) parts.push(schema.text(line, child.marks));
        });
      } else parts.push(child);
    });
  });
  return parts.length ? Fragment.fromArray(parts) : null;
}

const hasLineBreak = (block: ProseNode) => {
  let found = false;
  block.forEach((child) => (found ||= child.type.name === "hardbreak" || (child.isText && child.text!.includes("\n"))));
  return found;
};

/** Table markup in pasted HTML: a table copied from somewhere. */
const TABLE_HTML = /<(table|tr|td|th)\b/i;

/** The HTML ProseMirror is parsing for a paste, from its
 * `transformPastedHTML` step to its `transformPasted` step. */
const parsingHtml = new WeakMap<EditorView, string>();
/** Whether there is a table in the HTML a paste is being made of. */
export const isTableHtml = (view: EditorView) => TABLE_HTML.test(parsingHtml.get(view) ?? "");

/** The HTML of the paste being handled; none for a paste of text. */
const pastedHtml = new WeakMap<EditorView, string | undefined>();

/** The top-level nodes of `content`, with table parts taken apart into
 * what they hold, and inline nodes on a line of their own. */
function pastedBlocks(schema: Schema, content: Fragment): ProseNode[] {
  const blocks: ProseNode[] = [];
  let inline: ProseNode[] = [];
  const endLine = () => {
    if (inline.length) blocks.push(schema.nodes.paragraph.create(null, inline));
    inline = [];
  };
  const visit = (fragment: Fragment) =>
    fragment.forEach((node) => {
      if (node.isInline) return void inline.push(node);
      endLine();
      if (node.type.spec.tableRole) visit(node.content);
      else blocks.push(node);
    });
  visit(content);
  endLine();
  return blocks;
}

/** The textblock a slice open on both sides down to it holds, when that is
 * all the slice holds: a phrase copied from inside a heading, a list item,
 * a quote or code. Its text is a line, not the block. */
function onlyOpenLine(slice: Slice): ProseNode | null {
  let node = slice.content.childCount === 1 ? slice.content.firstChild : null;
  for (let depth = 1; node && depth <= Math.min(slice.openStart, slice.openEnd); depth++) {
    if (node.isTextblock) return node;
    node = node.childCount === 1 ? node.firstChild : null;
  }
  return null;
}

/** What was pasted, as blocks; null to leave the paste to the rest. */
function blocksOfPaste(ctx: Ctx, view: EditorView, event: ClipboardEvent, slice: Slice): ProseNode[] | null {
  const { schema } = view.state;
  const data = event.clipboardData;
  const text = data?.getData("text/plain") ?? "";
  // Text with no HTML is read as Markdown, as Milkdown's own paste does. Its
  // blocks are whole: a `- ` or `$$` in it is kept.
  if (data && text && !data.getData("text/html")) {
    const doc = ctx.get(parserCtx)(text.replace(/\r\n?/g, "\n"));
    return doc && typeof doc !== "string" ? pastedBlocks(schema, doc.content) : null;
  }
  // A table copied from somewhere goes through the table's own paste.
  const html = pastedHtml.get(view);
  if (html !== undefined && TABLE_HTML.test(html)) return null;
  const line = onlyOpenLine(slice);
  if (line) return [schema.nodes.paragraph.create(null, line.content)];
  // Any other table parts were made by ProseMirror's parse in the cell's
  // context: a cell holds one paragraph, so it put each further paragraph
  // into a cell of its own (new columns, the header over the wrong cells).
  return pastedBlocks(schema, slice.content);
}

/**
 * A paste into a cell: its leading paragraphs join the cell's line, with a
 * line break where each line ends; anything from the first other block on
 * goes right after the table. False (the paste left to the rest) for a single
 * line, or when the caret is not in a cell.
 */
function pasteIntoCell(ctx: Ctx, view: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  if (!view.editable || !inCell(view.state)) return false;
  const blocks = blocksOfPaste(ctx, view, event, slice);
  if (!blocks) return false;
  const firstOther = blocks.findIndex((block) => block.type.name !== "paragraph");
  const lines = firstOther < 0 ? blocks : blocks.slice(0, firstOther);
  const rest = firstOther < 0 ? [] : blocks.slice(firstOther);
  if (!rest.length && lines.length < 2 && !lines.some(hasLineBreak)) return false;

  const { $from } = view.state.selection;
  let table = $from.depth;
  while (table > 0 && $from.node(table).type.spec.tableRole !== "table") table--;
  if (table === 0) return false;
  const tableEnd = $from.after(table);

  const tr = view.state.tr;
  const inline = joinedLines(view.state.schema, ctx, lines);
  // Text selected in the cell is replaced only by what goes in its place.
  if (inline) tr.replaceSelection(new Slice(inline, 0, 0));
  if (rest.length) {
    const at = tr.mapping.map(tableEnd);
    const size = tr.doc.content.size;
    tr.replace(at, at, mend(Fragment.from(rest), 0, 0));
    tr.setSelection(Selection.near(tr.doc.resolve(at + tr.doc.content.size - size), -1));
  }
  view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
  return true;
}

/**
 * Pastes into a cell. The paste is handled as a direct prop of the editor
 * view: those come before every plugin's `handlePaste`, and Milkdown's
 * clipboard plugin pastes everything itself. HTML goes through
 * ProseMirror's parse first; its two steps below note the HTML, so that a
 * table copied from somewhere is told from table parts the parse made.
 */
export const cellPaste = $prose((ctx) => {
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    handlePaste: (view, event, slice) => prev.handlePaste?.(view, event, slice) === true || pasteIntoCell(ctx, view, event, slice),
  }));
  return new Plugin({
    key: new PluginKey("relievo-cell-paste"),
    props: {
      transformPastedHTML: (html, view) => {
        parsingHtml.set(view, html);
        return html;
      },
      // Runs for every paste (and drop) right after the parse, so a drop's
      // HTML never stays behind for a later paste.
      transformPasted: (slice, view) => {
        pastedHtml.set(view, parsingHtml.get(view));
        parsingHtml.delete(view);
        return slice;
      },
    },
  });
});

export const cellBreaks: Syntax = {
  name: "cell breaks",
  remark: [remarkCellBreaks],
  milkdown: [cellBreakSchema, insertCellBreak, cellBreakKeymap, typedCellBreak, cellPaste],
};
