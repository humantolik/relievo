// A footnote's mark whose footnote isn't on the page (it was deleted, or the mark was
// pasted without it) is text to every program that reads the file, `[^1]`, and to this
// app when it opens the page again. So it is drawn as that text (styles.css), and as a
// mark again when the footnote comes back. The page itself isn't changed for it.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { eachChanged } from "../changedBlocks";

const key = new PluginKey<DecorationSet>("relievo-footnote-marks");
/** Labels are the same whatever their letter case and spaces, as remark compares them. */
const labelOf = (node: ProseNode) => String(node.attrs.label).trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();
const isFootnote = (node: ProseNode) => node.type.name === "footnote_reference" || node.type.name === "footnote_definition";

function withoutFootnote(doc: ProseNode): DecorationSet {
  const labels = new Set<string>();
  const marks: { label: string; from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "footnote_definition") labels.add(labelOf(node));
    if (node.type.name === "footnote_reference") marks.push({ label: labelOf(node), from: pos, to: pos + node.nodeSize });
  });
  const lone = marks.filter(({ label }) => !labels.has(label));
  return DecorationSet.create(doc, lone.map(({ from, to }) => Decoration.node(from, to, { class: "without-footnote" })));
}

/** Whether a footnote or a mark is in what is in `now` and wasn't in `before`. */
function hasFootnotes(before: ProseNode, now: ProseNode): boolean {
  let has = false;
  eachChanged(before, now, (node) => !(has ||= isFootnote(node)));
  return has;
}

export const footnoteMarks = $prose(
  () =>
    new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, { doc }) => withoutFootnote(doc),
        apply: (tr, shown, { doc }) => {
          if (!tr.docChanged) return shown;
          return hasFootnotes(doc, tr.doc) || hasFootnotes(tr.doc, doc) ? withoutFootnote(tr.doc) : shown.map(tr.mapping, tr.doc);
        },
      },
      props: { decorations: (state) => key.getState(state) },
    }),
);
