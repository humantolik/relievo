// Tab in a table, as in every table (tester 1, finding 5).
//
// Milkdown's Tab goes to the next cell, and in the last one it did nothing, so
// the key went on: Milkdown's indent put two spaces into the cell and the next
// words after them, or, right after a click (which selects the cell's line as
// a whole), the browser moved the focus out of the page and what was typed went
// to whatever had it. In the last cell Tab adds a row now, with the caret in
// its first cell. Shift+Tab in the first cell stays there. In a table neither
// key ever goes further than this.

import { commandsCtx } from "@milkdown/kit/core";
import { addRowAfterCommand } from "@milkdown/kit/preset/gfm";
import { Selection } from "@milkdown/kit/prose/state";
import { goToNextCell, isInTable, selectedRect } from "@milkdown/kit/prose/tables";
import { $useKeymap } from "@milkdown/kit/utils";

export const tableKeys = $useKeymap("relievoTableKeymap", {
  NextCellOrRow: {
    shortcuts: "Tab",
    // Ahead of Milkdown's own (50) and its indent.
    priority: 100,
    command: (ctx) => (state, dispatch, view) => {
      if (!isInTable(state)) return false;
      if (goToNextCell(1)(state, dispatch)) return true;
      const { table, tableStart } = selectedRect(state);
      const newRow = tableStart + table.content.size;
      const addRow = ctx.get(commandsCtx).get(addRowAfterCommand.key)();
      return addRow(
        state,
        dispatch && ((tr) => dispatch(tr.setSelection(Selection.near(tr.doc.resolve(newRow + 1))).scrollIntoView())),
        view,
      );
    },
  },
  PrevCell: {
    shortcuts: "Shift-Tab",
    priority: 100,
    command: () => (state, dispatch) => isInTable(state) && (goToNextCell(-1)(state, dispatch) || true),
  },
});
