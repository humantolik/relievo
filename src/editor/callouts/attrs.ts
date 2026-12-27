// The DOM contract's attributes and classes (index.ts), as decorations: the
// document stays a plain `blockquote` with its marker atom, and nothing here
// changes it. They are built again only when the document changes, never for
// a change of selection or a transaction with meta only (a fold click).
//
// The title's pieces leave a link's text alone. An inline decoration wraps
// text in a span inside its marks' elements, and with a span inside a link's
// `a`, WebKit rebuilds the `a` when text is typed at the link's end:
// ProseMirror then reads the link back from the page without its attributes
// (marks.ts's `nesting`, links.ts's `source`) and puts the typed text after
// the link, where without the span it goes into it (the Milkdown link mark is
// inclusive), so the saved bytes changed. A link in a title is its own `a`,
// with nothing inside it (edits.browser.test.ts, callout-title-markdown.md).

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { forEachCallout } from "./find";
import { calloutAttributes } from "./marker";

export const calloutAttrsKey = new PluginKey<DecorationSet>("relievo-callout-attrs");

/** Every callout's decorations in `doc`. */
export function calloutDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  forEachCallout(doc, (callout) => {
    const { node, pos, header, headerPos, parsed, titleFrom, titleTo, titleBreak } = callout;
    const quote = { ...calloutAttributes(parsed), class: parsed.fold ? "callout is-collapsible" : "callout" };
    decorations.push(Decoration.node(pos, pos + node.nodeSize, quote));
    decorations.push(Decoration.node(headerPos, headerPos + header.nodeSize, { class: "callout-header" }));
    header.forEach((child, offset) => {
      const from = headerPos + 1 + offset;
      if (from < titleFrom || from >= titleTo || child.marks.some((mark) => mark.type.name === "link")) return;
      decorations.push(Decoration.inline(from, from + child.nodeSize, { class: "callout-title" }));
    });
    if (titleBreak !== null) decorations.push(Decoration.inline(titleBreak, titleBreak + 1, { class: "callout-title-end" }));
  });
  return DecorationSet.create(doc, decorations);
}

export const calloutAttrs = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: calloutAttrsKey,
      state: {
        init: (_, state) => calloutDecorations(state.doc),
        apply: (tr, set) => (tr.docChanged ? calloutDecorations(tr.doc) : set),
      },
      props: {
        decorations: (state) => calloutAttrsKey.getState(state),
      },
    }),
);
