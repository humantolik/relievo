// Links in pasted text (gap 23). Copied from one page and pasted into another of
// the same workspace, a relative link would point somewhere else: every link,
// image, card and wikilink is read from the page it came from and written for
// the page it lands on (lib/linkRewrite.ts). The `#fragment` stays, and images
// stay where they are (FORMAT: the app never moves them on its own).
//
// The page a copy came from is recorded in the clipboard's HTML, through
// clipboardSerializer (transformCopied would also feed text/plain, which other
// apps read), on the top-level elements. Its workspace is recorded as a hash, so
// the clipboard doesn't hold where the person's folders are. What has no such
// mark (text from other apps, plain text, another workspace) stays as it is, and
// `data-href` on a link counts only under that mark.

import { schemaCtx } from "@milkdown/kit/core";
import { DOMSerializer, Fragment, Slice, type DOMOutputSpec, type Mark, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import type { WorkspaceIndex } from "../lib/linkResolver";
import { pasteRewriter, type PasteRewriter } from "../lib/linkRewrite";
import { forOthers } from "./copying";

const WORKSPACE_ATTR = "data-relievo-workspace";
const PAGE_ATTR = "data-relievo-page";

/** A short name for a workspace folder (FNV-1a, with its length). */
export function workspaceKey(path: string): string {
  const text = path.normalize("NFC");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${(hash >>> 0).toString(36)}-${text.length}`;
}

export interface PasteContext {
  /** The page open in this editor. */
  page: string;
  /** Its workspace's `workspaceKey`. */
  workspace: () => string;
  /** The workspace as the last listing found it. */
  index: () => WorkspaceIndex;
  /** One-off messages for the person: what couldn't be written for where it landed. */
  notice?: (message: string) => void;
}

/** Takes the visible text of the blocks' markers out of what is copied
 * (`[!card|blue]+`): the page doesn't show it, and in a letter it would read as
 * code. Pasted back, a marker is made from its `data-source`. One that begins no
 * block (`[!note]x`) is text of the page, and stays. */
function withoutMarkerText(dom: ParentNode) {
  for (const marker of dom.querySelectorAll('blockquote > p:first-child > span[data-kind="callout"]:first-child')) {
    const next = marker.nextSibling;
    if (!marker.previousSibling && (!next || next instanceof Element || /^\s/.test(next.textContent!))) marker.textContent = "";
  }
}

/** A serializer that marks the top-level elements of what it serializes. */
class MarkedSerializer extends DOMSerializer {
  #context: PasteContext;

  constructor(base: DOMSerializer, context: PasteContext) {
    super(base.nodes as { [node: string]: (node: ProseNode) => DOMOutputSpec }, base.marks as { [mark: string]: (mark: Mark, inline: boolean) => DOMOutputSpec });
    this.#context = context;
  }

  override serializeFragment(...args: Parameters<DOMSerializer["serializeFragment"]>) {
    const dom = super.serializeFragment(...args);
    // With a target, it is the inside of a node.
    if (!args[2]) {
      for (const element of Array.from((dom as DocumentFragment).children)) {
        element.setAttribute(WORKSPACE_ATTR, this.#context.workspace());
        element.setAttribute(PAGE_ATTR, this.#context.page);
      }
      withoutMarkerText(dom as DocumentFragment);
      forOthers(dom as DocumentFragment);
    }
    return dom;
  }
}

interface Source {
  workspace: string;
  page: string;
}

/** Where the clipboard's HTML says it came from, if it says. */
function sourceIn(html: string): Source | null {
  if (!html.includes(PAGE_ATTR)) return null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const marked = template.content.querySelector(`[${PAGE_ATTR}]`);
  const page = marked?.getAttribute(PAGE_ATTR);
  return page ? { page, workspace: marked?.getAttribute(WORKSPACE_ATTR) ?? "" } : null;
}

/** `html` from elsewhere with `data-href` taken off its links: the link mark's
 * rule reads that attribute for the app's own DOM and clipboard (syntax/links.ts),
 * and on a website it can name anything (a tracker, say); `href` is the link. */
function withoutDataHref(html: string): string {
  if (!html.includes("data-href")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const link of template.content.querySelectorAll("a[data-href]")) link.removeAttribute("data-href");
  return template.innerHTML;
}

/** The slice with its links written for where it lands. */
export function rebaseSlice(slice: Slice, links: PasteRewriter): Slice {
  const rebaseMark = (mark: Mark) => {
    if (mark.type.name !== "link") return mark;
    const href = links.href(mark.attrs.href as string);
    return href === mark.attrs.href ? mark : mark.type.create({ ...mark.attrs, href });
  };
  const rebaseAttrs = (node: ProseNode) => {
    const { attrs } = node;
    switch (node.type.name) {
      case "image":
      case "image-block":
        return { ...attrs, src: links.href(attrs.src as string) };
      case "wikilink":
        return { ...attrs, source: links.source(attrs.source as string) };
      case "html":
        return { ...attrs, value: links.source(attrs.value as string) };
      case "verbatim":
        // Footnotes and links with empty text (`[](x.md)`) hold links.
        return attrs.kind === "footnote" || attrs.kind === "emptyLink" ? { ...attrs, source: links.source(attrs.source as string) } : attrs;
      default:
        return attrs;
    }
  };
  const rebaseNode = (node: ProseNode): ProseNode => {
    const marks = node.marks.map(rebaseMark);
    return node.isText ? node.mark(marks) : node.type.create(rebaseAttrs(node), rebaseFragment(node.content), marks);
  };
  const rebaseFragment = (fragment: Fragment) => {
    const nodes: ProseNode[] = [];
    fragment.forEach((node) => nodes.push(rebaseNode(node)));
    return Fragment.fromArray(nodes);
  };
  return new Slice(rebaseFragment(slice.content), slice.openStart, slice.openEnd);
}

/** The ProseMirror plugin: marks what is copied, and rebases what is pasted. */
export const pastedLinks = (context: PasteContext) =>
  $prose((ctx) => {
    /** Read from the HTML just before its slice is made, and used up by that
     * slice: ProseMirror also hands `transformPasted` a block dragged on the page,
     * with no HTML read, and that keeps its links. Plain text has no HTML to read,
     * and Milkdown's paste (plugin-clipboard) makes its own slice of it. */
    let source: Source | null = null;
    return new Plugin({
      key: new PluginKey("relievo-pasted-links"),
      props: {
        clipboardSerializer: new MarkedSerializer(DOMSerializer.fromSchema(ctx.get(schemaCtx)), context),
        transformPastedHTML: (html) => {
          source = sourceIn(html);
          return source ? html : withoutDataHref(html);
        },
        transformPasted: (slice) => {
          const from = source;
          source = null;
          if (!from || from.page === context.page || from.workspace !== context.workspace()) return slice;
          let notHeld = 0;
          const rebased = rebaseSlice(slice, pasteRewriter(context.index(), from.page, context.page, () => notHeld++));
          if (notHeld > 0) {
            const links = notHeld === 1 ? "1 link" : `${notHeld} links`;
            context.notice?.(`${links} in what you pasted couldn't be updated and may not work here: a wikilink can't hold that page's path.`);
          }
          return rebased;
        },
      },
    });
  });
