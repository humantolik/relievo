// What Milkdown changes in the page by itself, in ways that don't harm it (the
// attack on saving: exceptions while editing).
//
// Some of Milkdown's plugins go over the page after every change, behind the undo
// history's back. They put whole nodes in the place of the old ones
// (`setNodeMarkup`), and the history then loses the steps that touched their ends:
// some of what ⌘Z should have brought back didn't come, and once a place it
// remembered was past the end of the page, ⌘Z threw and did nothing any more.
//
// - The one for numbered lists did worse. When an item of a numbered list came to
//   the top of one with bullets, it made that list a numbered one, and wrote the
//   items' new numbers to wherever their places in the *list* were in the *page*:
//   to a heading there, which became one of level 1, or to text, which threw. An
//   item from a numbered list anywhere else among bullets kept showing its number,
//   and the file said a bullet. Here an item takes on the list it is in: its
//   attributes are set (an `AttrStep` moves nothing), and nothing else is touched.
// - The one that gives a table's cells the alignment of their column looked for what
//   changed at places that can be past the end of the page, and threw: ⌘Z, or the
//   key just pressed, did nothing. Here it sets the attributes of the cells of the
//   tables that changed.
// - The one that takes the formatting off line breaks looked them up by places from
//   before the change, with the same end. lineBreaks.ts does it here, for the lines
//   of a callout's title and body: bold over both isn't read by Obsidian.
// - The one that gives headings an `id` by their text changed every heading on
//   every letter typed in it. Nothing uses those (a link to a heading is found by
//   its text, headings.ts), so it is gone.
//
// prosemirror-tables gives a row that lost cells new ones, but an empty header row
// got the cells of a body row, which can't be in it, so they made a row of their own,
// and the header was empty still: every change from then on added another row. An
// empty header gets its own cells here, before that. (Deleting from a line above a
// table into it leaves one.)
//
// And a line of dashes is a divider, except in a table's cell, which holds one line
// of text: typed there, `---` split the table in two.

import { SchemaReady, prosePluginsCtx } from "@milkdown/kit/core";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import { hardbreakClearMarkPlugin, hrSchema, insertHrInputRule, syncHeadingIdPlugin, syncListOrderPlugin } from "@milkdown/kit/preset/commonmark";
import { keepTableAlignPlugin } from "@milkdown/kit/preset/gfm";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose, type $Prose } from "@milkdown/kit/utils";
import { eachChanged } from "./changedBlocks";
import { unmarkedBreaks } from "./lineBreaks";
import { insteadOfRule } from "./syntax/emphasis";

/** Takes a stock plugin out. */
const without =
  (stock: $Prose): MilkdownPlugin =>
  (ctx) =>
  async () => {
    await ctx.wait(SchemaReady);
    // It was added when the schema was ready too (it was registered earlier).
    ctx.update(prosePluginsCtx, (plugins) => plugins.filter((plugin) => plugin !== stock.plugin()));
  };

const headersHaveCells = new Plugin({
  key: new PluginKey("relievo-headers-have-cells"),
  appendTransaction: (transactions, old, state) => {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const tr = state.tr;
    eachChanged(old.doc, state.doc, (node, pos) => {
      const header = node.type.name === "table" ? node.firstChild! : null;
      if (header?.childCount === 0) {
        const widest = node.children.reduce((a, b) => (b.childCount > a.childCount ? b : a));
        const cells = widest.children.map(({ attrs }) => state.schema.nodes.table_header.createAndFill({ alignment: attrs.alignment })!);
        tr.insert(tr.mapping.map(pos + 2), cells);
      }
      return !header && !node.isTextblock;
    });
    return tr.docChanged ? tr : null;
  },
});
/** Puts it ahead of prosemirror-tables' own. */
const headersFirst: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(SchemaReady);
  ctx.update(prosePluginsCtx, (plugins) => [headersHaveCells, ...plugins]);
};

/** An item's bullet or number, by the list it is in. */
const itemsFollowTheirList = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-items-follow-their-list"),
      appendTransaction: (transactions, old, state) => {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        const tr = state.tr;
        const visit = (node: ProseNode, pos: number) => {
          if (node.isTextblock) return false;
          const ordered = node.type.name === "ordered_list";
          if (!ordered && node.type.name !== "bullet_list") return true;
          node.forEach((item, offset, index) => {
            const listType = ordered ? "ordered" : "bullet";
            const label = ordered ? `${((node.attrs.order as number | undefined) ?? 1) + index}.` : "•";
            if (item.attrs.listType !== listType) tr.setNodeAttribute(pos + 1 + offset, "listType", listType);
            if (item.attrs.label !== label) tr.setNodeAttribute(pos + 1 + offset, "label", label);
          });
          return true;
        };
        eachChanged(old.doc, state.doc, visit);
        return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
      },
    }),
);

/** Cells aligned as the header of their column is. */
const cellsFollowTheirColumn = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-cells-follow-their-column"),
      appendTransaction: (transactions, old, state) => {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        const tr = state.tr;
        eachChanged(old.doc, state.doc, (node, pos) => {
          if (node.type.name !== "table") return !node.isTextblock;
          const columns = node.firstChild!.children.map(({ attrs }) => attrs.alignment as unknown);
          node.forEach((row, offset, index) => {
            if (index === 0) return;
            row.forEach((cell, inside, column) => {
              if (column < columns.length && cell.attrs.alignment !== columns[column]) tr.setNodeAttribute(pos + 1 + offset + 1 + inside, "alignment", columns[column]);
            });
          });
          return false;
        });
        return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
      },
    }),
);

/** The stock rule for `---`, not in a table's cell. */
const typedDivider = insteadOfRule(
  insertHrInputRule,
  (ctx) =>
    new InputRule(/^(?:---|___\s|\*\*\*\s)$/, (state, _match, start, end) => {
      const $start = state.doc.resolve(start);
      if (/cell|header/.test(String($start.node(-1).type.spec.tableRole ?? ""))) return null;
      return state.tr.replaceWith(start - 1, end, hrSchema.type(ctx).create());
    }),
);

export const housekeeping: MilkdownPlugin[] = [without(syncListOrderPlugin), itemsFollowTheirList, without(keepTableAlignPlugin), cellsFollowTheirColumn, without(hardbreakClearMarkPlugin), unmarkedBreaks, without(syncHeadingIdPlugin), headersFirst, typedDivider];
