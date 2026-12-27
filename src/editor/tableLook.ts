// How a table stands on the page: it fills the text's column, with columns as wide as
// what is in them asks for, and a click in it is a click in text.
//
// WIDTHS. The browser shares a table's width by what the columns hold, but takes from
// all of them alike once it isn't enough: a date (`Mon 28`) went on two lines beside a
// column with room to spare. So a column of short things (a date, a price, a name) never
// breaks, as long as the others keep room for their words; it is marked here, by its
// text, and the browser does the rest (page.css). A column with nothing in it yet has
// some width and a line at each side: a new table looks like one. On a wide page
// (page-width.css) a table that has more to say than the text's column holds on one line
// goes to the sheet's edge (`takes-room`). Nothing of this is in the file.
//
// CLICKS. Crepe's view of a table selected the clicked cell's line as a whole, a frame
// after the press: what was typed went to the end of the cell, a double click selected
// nothing, and ⇧← went to the cell before (tester 5, finding 3). A press on a cell is
// left to ProseMirror here, as one in any text; on the table's own buttons nothing
// changes.

import { nodeViewCtx, SchemaReady } from "@milkdown/kit/core";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type EditorState } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type NodeViewConstructor } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/** No longer than this, a cell's text is one thing: a date, a price, two names. */
const SHORT = 18;
/** What a letter and a cell's sides take, about, in px, and the width short columns
 * may have together with what the others can't do without (of the text's 640). */
const LETTER = 8.6;
const SIDES = 32;
const ROOM = 580;
const TEXT = 640;
/** What a column of longer text keeps at least. */
const LEAST = 96;

/** The longest line and the longest word of a cell. */
function lengths(cell: ProseNode): { line: number; word: number } {
  // A line break in a cell (`<br>`) is an atom; a picture in one counts as a long word.
  const text = cell.textBetween(0, cell.content.size, "\n", (leaf) => (leaf.type.name === "image" ? "x".repeat(SHORT + 1) : (leaf.type.spec.leafText?.(leaf) ?? "\n")));
  const longest = (parts: string[]) => parts.reduce((most, part) => Math.max(most, part.trim().length), 0);
  return { line: longest(text.split("\n")), word: longest(text.split(/\s+/)) };
}

/** Longer than this, a cell's text is read in lines anyway. */
const READ_IN_LINES = 40;

/** Whether a table's rows would stand on fewer lines if it were wider than the text. */
export function asksForRoom(table: ProseNode): boolean {
  const columns: number[] = [];
  table.forEach((row) => row.forEach((cell, _offset, index) => void (columns[index] = Math.max(columns[index] ?? 0, Math.min(READ_IN_LINES, lengths(cell).line)))));
  return columns.reduce((all, line) => all + line * LETTER + SIDES, 0) > TEXT;
}

export type ColumnKind = "short" | "empty" | null;

/** Which columns of a table hold short things that stay on one line, and which nothing. */
export function columnKinds(table: ProseNode): ColumnKind[] {
  const columns: { line: number; word: number }[] = [];
  table.forEach((row) =>
    row.forEach((cell, _offset, index) => {
      const { line, word } = lengths(cell);
      const column = (columns[index] ??= { line: 0, word: 0 });
      columns[index] = { line: Math.max(column.line, line), word: Math.max(column.word, word) };
    }),
  );
  const kinds = columns.map(({ line }): ColumnKind => (line === 0 ? "empty" : null));
  const least = ({ word }: { word: number }) => Math.max(LEAST, word * LETTER + SIDES);
  let taken = columns.reduce((all, column) => all + least(column), 0);
  // The shortest first: a date before a name.
  const byLength = columns.map((column, index) => ({ ...column, index })).sort((a, b) => a.line - b.line);
  for (const { line, word, index } of byLength) {
    const wide = line * LETTER + SIDES;
    if (line === 0 || line > SHORT || taken - least({ word }) + wide > ROOM) continue;
    taken += wide - least({ word });
    kinds[index] = "short";
  }
  return kinds;
}

const kindsOf = new WeakMap<ProseNode, { kinds: ColumnKind[]; wide: boolean }>();

function decorations(doc: ProseNode): DecorationSet {
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.tableRole !== "table") return !node.isTextblock;
    let known = kindsOf.get(node);
    if (!known) kindsOf.set(node, (known = { kinds: columnKinds(node), wide: asksForRoom(node) }));
    const { kinds, wide } = known;
    if (wide) found.push(Decoration.node(pos, pos + node.nodeSize, { class: "takes-room" }));
    if (kinds.some((kind) => kind !== null)) {
      node.forEach((row, offset) =>
        row.forEach((cell, inside, index) => {
          const at = pos + 1 + offset + 1 + inside;
          if (kinds[index]) found.push(Decoration.node(at, at + cell.nodeSize, { class: `${kinds[index]}-column` }));
        }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, found);
}

const key = new PluginKey<DecorationSet>("relievo-table-look");

const widths = $prose(
  () =>
    new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => decorations(state.doc),
        apply: (tr, set) => (tr.docChanged ? decorations(tr.doc) : set),
      },
      props: { decorations: (state: EditorState) => key.getState(state) },
    }),
);

/** Leaves a press on a cell to ProseMirror (see the top). */
const clicksInText: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(SchemaReady);
  let wrapped = 0;
  const wrap =
    (stock: NodeViewConstructor): NodeViewConstructor =>
    (...args) => {
      const view = stock(...args);
      const stop = view.stopEvent?.bind(view);
      view.stopEvent = (event) => {
        const isPress = event.type === "mousedown" || event.type === "pointerdown";
        if (isPress && event.target instanceof Element && event.target.closest("th, td") && !event.target.closest("button")) return false;
        return stop?.(event) ?? false;
      };
      return view;
    };
  ctx.update(nodeViewCtx, (views) =>
    views.map(([id, view]) => {
      if (id !== "table") return [id, view];
      wrapped++;
      return [id, wrap(view)];
    }),
  );
  if (wrapped !== 1) console.error(`tableLook.ts: wrapped ${wrapped} of Crepe's 1 table view`);
};

export const tableLook = [widths, clicksInText].flat();
