// A link that leads nowhere looks different from one that works, before it is
// clicked (missingLinks.css): a Markdown link, a wikilink or an embed whose page or
// file isn't in the notebook, by the last listing. A look only, drawn as
// decorations: the document and the file never know. What a click on one offers
// is PageManager's.

import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { ClickedLink } from "./linkTarget";
import "./missingLinks.css";

const CLASS = "missing-link";
const key = new PluginKey<DecorationSet>("relievo-missing-links");

/** One open page's links that lead nowhere. */
export class MissingLinks {
  #isMissing: (link: ClickedLink) => boolean;
  #view: EditorView | null = null;
  /** What the last listing said of a link: a page is looked through again at
   * every edit. */
  #known = new Map<string, boolean>();
  /** The links drawn as missing, to tell whether a listing changed anything. */
  #drawn = "";

  readonly plugin = $prose(
    () =>
      new Plugin({
        key,
        state: {
          init: (_, state) => this.#decorate(state.doc),
          apply: (tr, set) => (tr.docChanged || tr.getMeta(key) ? this.#decorate(tr.doc) : set),
        },
        props: { decorations: (state) => key.getState(state) },
        view: (view) => {
          this.#view = view;
          return {
            destroy: () => {
              this.#view = null;
            },
          };
        },
      }),
  );

  constructor(isMissing: (link: ClickedLink) => boolean) {
    this.#isMissing = isMissing;
  }

  /** A listing came: drawn again only if it shows, since a listing comes on every
   * window focus, and an update would disturb a selection being made. */
  refresh() {
    this.#known.clear();
    const view = this.#view;
    if (!view || view.isDestroyed || this.#places(view.state.doc).join() === this.#drawn) return;
    view.dispatch(view.state.tr.setMeta(key, true));
  }

  #missing(link: ClickedLink): boolean {
    const id = link.kind === "markdown" ? `m:${link.href}` : `w:${link.source}`;
    let missing = this.#known.get(id);
    if (missing === undefined) this.#known.set(id, (missing = this.#isMissing(link)));
    return missing;
  }

  /** From where to where each of them is, one after another. */
  #places(doc: ProseNode): number[] {
    const places: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === "wikilink") {
        if (this.#missing({ kind: "wikilink", source: node.attrs.source as string })) places.push(pos, pos + node.nodeSize);
        return;
      }
      const link = node.isInline ? node.marks.find((mark) => mark.type.name === "link") : undefined;
      if (link && this.#missing({ kind: "markdown", href: link.attrs.href as string })) places.push(pos, pos + node.nodeSize);
    });
    return places;
  }

  #decorate(doc: ProseNode): DecorationSet {
    const places = this.#places(doc);
    this.#drawn = places.join();
    const decorations: Decoration[] = [];
    for (let i = 0; i < places.length; i += 2) {
      const [from, to] = [places[i], places[i + 1]];
      const atom = doc.nodeAt(from)?.type.name === "wikilink";
      decorations.push(atom ? Decoration.node(from, to, { class: CLASS }) : Decoration.inline(from, to, { class: CLASS }));
    }
    return DecorationSet.create(doc, decorations);
  }
}
