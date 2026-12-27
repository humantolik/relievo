// Bold, italic or highlight over several lines goes on each line's text and
// never on the line breaks between them. Milkdown's own plugin for that made
// each break anew, without what it knew: a line ending of the file came back as
// `\`, which Obsidian shows in a callout's title. And it looked at the first
// block only, so in the others the markers went around the line ending
// (`**Title⏎Body**`), which Obsidian doesn't read over a callout's title and
// body. This one takes the marks off every break and leaves the breaks as they
// are. (housekeeping.ts puts it in the place of Milkdown's.)

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

export const unmarkedBreaks = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-unmarked-breaks"),
      appendTransaction: (transactions, _before, state) => {
        if (transactions.some((tr) => tr.getMeta("history$"))) return null;
        const tr = state.tr;
        transactions.forEach((each, i) => {
          each.steps.forEach((step, j) => {
            const now = (pos: number, assoc: number) =>
              transactions.slice(i + 1).reduce((at, later) => later.mapping.map(at, assoc), each.mapping.slice(j + 1).map(pos, assoc));
            // Only a step that marks (or unmarks) text has a mark; a break typed in marked text takes the text's.
            const { mark, from, to } = step as unknown as { mark?: unknown; from: number; to: number };
            if (!mark && !each.getMeta("hardbreak")) return;
            state.doc.nodesBetween(now(from, -1), Math.min(now(to, 1) + 1, state.doc.content.size), (node, pos) => {
              if (node.type.name === "hardbreak" && node.marks.length > 0) tr.removeMark(pos, pos + 1);
            });
          });
        });
        return tr.docChanged ? tr : null;
      },
    }),
);
