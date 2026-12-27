// Table rows with more cells than the header (black-box BB-06).
//
// GFM and Obsidian show as many columns as the header has: a row's cells
// past those are hidden (and a row with fewer gets empty ones). The editor's
// table is rectangular, so the header gained a column and the hidden cells
// showed, on screen and in the file (`| abc | def |     |`), and after an
// edit cells even moved to other columns. Here a row's cells past the
// header's are taken out of it when the file is read, and kept on the row as
// written (`extraCells`, from the `|` that starts the first of them to the
// end of the row). A save writes them back right after the row, so they stay
// hidden; the editor doesn't show them either, and copy and paste take them
// along. A row with fewer cells gets empty ones, which reads the same. (A row
// moved with the table's handle leaves them where it was: prosemirror-tables
// rebuilds the rows with the attributes of the row at each place. Nothing is
// lost, and they stay hidden.)
//
// The empty cells of a short row are there from the start. prosemirror-tables puts
// them in with the first edit of the table, and again whenever ⌘Z took them out;
// what is put in right after an undo isn't in the undo history's books, and the next
// ⌘Z then brought things back to the wrong places, or threw and did nothing any
// more (the attack on saving). The file keeps its short row until it is edited.
//
// Rows cut or copied without the header are pasted as a table of their own with the
// first one as its header: a table has to have one, and the paste threw. And one cut
// off in its header (a selection from the text above into it) gets an empty row below:
// what came in was a table no page can hold, or the paste threw and nothing came.
//
// A table with only a header in the file gets an empty row in the editor
// (its table needs one), which Milkdown leaves out of the file while it has
// no cells, but an edit gives it cells. The table remembers it had none
// (`headerOnly`), and that row is left out while it is the only one and
// empty.

import type { Ctx } from "@milkdown/kit/ctx";
import { tableRowSchema, tableSchema } from "@milkdown/kit/preset/gfm";
import { Fragment, Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { cellDrag } from "../cellDrag";
import type { MdNode } from "./inline";
import { pastedCells } from "./pastedCells";
import type { Handle, StringifyState, Syntax } from "./types";

/** Takes the cells past the header's out of each row, keeping their source on the row. */
function remarkExtraCells() {
  return (tree: MdNode, file: { value?: unknown }) => {
    if (typeof file.value !== "string") return;
    const source = file.value;
    const visit = (node: MdNode) => {
      if (node.type === "table") {
        const [header, ...rows] = node.children ?? [];
        const width = header?.children?.length ?? 0;
        for (const row of rows) {
          const first = row.children?.[width];
          const from = first?.position?.start.offset;
          const to = row.position?.end.offset;
          if (width === 0 || from === undefined || to === undefined || source[from] !== "|") continue;
          row.extraCells = source.slice(from + 1, to);
          row.children = row.children!.slice(0, width);
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** The row keeps `extraCells`, and passes them to the saved row. */
const rowsWithExtraCells = (ctx: Ctx) => {
  ctx.update(tableRowSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, extraCells: { default: null, validate: "string|null" } },
      // Copy and paste inside the editor go through the DOM: the cells go along.
      toDOM: (node) => {
        const [tag, ...rest] = base.toDOM!(node) as unknown as [string, ...unknown[]];
        const attrs = rest[0] && typeof rest[0] === "object" && !Array.isArray(rest[0]) ? (rest.shift() as Record<string, unknown>) : {};
        return [tag, { ...attrs, "data-extra-cells": node.attrs.extraCells ?? undefined }, ...rest] as never;
      },
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const attrs = rule.getAttrs?.(dom) ?? {};
          return attrs && { ...attrs, extraCells: dom.dataset.extraCells ?? null };
        },
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          const content = state.top()?.content;
          const added = content?.at(-1);
          if (typeof node.extraCells === "string" && content && added?.type === type) {
            content[content.length - 1] = type.create({ ...added.attrs, extraCells: node.extraCells }, added.content, added.marks);
          }
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          base.toMarkdown.runner(state, node);
          // An empty row isn't written (Milkdown), so nothing was added for it.
          const row = node.content.size > 0 ? (state.top()?.children?.at(-1) as MdNode | undefined) : undefined;
          if (row?.type === "tableRow" && node.attrs.extraCells) row.extraCells = node.attrs.extraCells;
        },
      },
    };
  });
};

/** Whether a row holds nothing: empty cells only. */
function blankRow(row: ProseNode): boolean {
  let blank = true;
  row.descendants((node) => {
    if (node.isInline) blank = false;
    return blank;
  });
  return blank;
}

/** `table` with an empty cell for every one a row has less than the header. */
function withoutShortRows(table: ProseNode): ProseNode {
  const header = table.firstChild!;
  if (table.children.every((row) => row.childCount >= header.childCount)) return table;
  const { table_cell: cell } = table.type.schema.nodes;
  const missing = (row: ProseNode) => header.children.slice(row.childCount).map(({ attrs }) => cell.createAndFill({ alignment: attrs.alignment })!);
  return table.copy(Fragment.fromArray(table.children.map((row) => (row === header ? row : row.copy(row.content.append(Fragment.fromArray(missing(row))))))));
}

/** The tables in `content`, each whole: with a header, its first row where it has none, and with a row below it. */
function wholeTables(content: Fragment): Fragment {
  const nodes: ProseNode[] = [];
  content.forEach((node) => {
    if (node.type.name !== "table") {
      nodes.push(node.isTextblock || node.isLeaf ? node : node.copy(wholeTables(node.content)));
      return;
    }
    const { table_header_row: header, table_header: head, table_row: row, table_cell: cell } = node.type.schema.nodes;
    let rows = node.content;
    const first = rows.firstChild;
    if (first?.type === row) rows = rows.replaceChild(0, header.create(null, first.children.map(({ attrs, content }) => head.create({ alignment: attrs.alignment }, content))));
    if (rows.childCount === 1) rows = rows.addToEnd(row.create(null, rows.firstChild!.children.map(({ attrs }) => cell.createAndFill({ alignment: attrs.alignment })!)));
    nodes.push(node.copy(rows));
  });
  return Fragment.fromArray(nodes);
}

/**
 * The part of a table that `slice` is, without what the table was in (a list item, a
 * quote): that is only where it was copied. Null when it is something else, or more.
 */
function partOfTable(slice: Slice): Slice | null {
  for (let { content, openStart, openEnd } = slice; content.childCount === 1; openStart--, openEnd--) {
    const node = content.firstChild!;
    if (node.type.spec.tableRole) return new Slice(content, openStart, openEnd);
    if (openStart === 0 || openEnd === 0) return null;
    content = node.content;
  }
  return null;
}

/** Whether `slice` is text of one cell: its table is only where it was copied. */
export function isTextOfCell(slice: Slice): boolean {
  let { content, openStart, openEnd } = partOfTable(slice) ?? Slice.empty;
  for (; content.childCount === 1 && openStart > 0 && openEnd > 0; openStart--, openEnd--) {
    if (/cell/.test(String(content.firstChild!.type.spec.tableRole))) return true;
    content = content.firstChild!.content;
  }
  return false;
}

/** What is copied out of a table, or with a part of one, comes in with its tables whole. */
const pastedRows = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-pasted-rows"),
      props: {
        transformPasted: (slice, { state, dragging }) => {
          if (isTextOfCell(slice)) return slice;
          const part = partOfTable(slice);
          const { $from } = state.selection;
          // Cells pasted into a table join its own. Dragged ones never land in one:
          // Crepe's table keeps a drop to itself.
          for (let depth = $from.depth; depth > 0 && part && !dragging; depth--) if ($from.node(depth).type.spec.tableRole) return slice;
          const { content, openStart, openEnd } = part ?? slice;
          return new Slice(wholeTables(content), openStart, openEnd);
        },
      },
    }),
);

/** A table remembers it had only a header (`headerOnly`), and is saved so while its one row is empty. */
const headerOnlyTables = (ctx: Ctx) => {
  ctx.update(tableSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, headerOnly: { default: false, validate: "boolean" } },
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          const content = state.top()?.content;
          const added = content?.at(-1);
          if (!content || added?.type !== type) return;
          if ((node.children?.length ?? 0) === 1) content[content.length - 1] = type.create({ ...added.attrs, headerOnly: true }, added.content, added.marks);
          else content[content.length - 1] = withoutShortRows(added);
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          const filler = node.attrs.headerOnly && node.childCount === 2 && blankRow(node.child(1));
          base.toMarkdown.runner(state, filler ? node.copy(Fragment.from(node.firstChild!)) : node);
        },
      },
    };
  });
};

/** Before a save: the table handler writes each row's `extraCells` after it. */
const prepare = (_tree: MdNode, state: StringifyState) => {
  const stock = state.handlers.table as Handle | undefined;
  if (!stock) return;
  const table: Handle = (node, parent, state, info) => {
    const written = stock(node, parent, state, info);
    const rows = (node as MdNode).children ?? [];
    if (!rows.some((row) => row.extraCells)) return written;
    // The header's line, the delimiter row's, then one line per row.
    return written
      .split("\n")
      .map((line, i) => (i >= 2 ? line + ((rows[i - 1]?.extraCells as string | undefined) ?? "") : line))
      .join("\n");
  };
  state.handlers.table = table as typeof state.handlers.table;
};

export const tables: Syntax = {
  name: "tables",
  config: [rowsWithExtraCells, headerOnlyTables],
  remark: [remarkExtraCells],
  milkdown: [pastedRows, ...pastedCells, cellDrag],
  prepare,
};
