// What is copied from a page, and for whom (tester 4, finding 7).
//
// Three things go on the clipboard's way:
// - plain text, for a messenger or a terminal: as a person would write it (plainText.ts);
// - HTML, for whoever knows formatting. This app reads its own whole out of it, every
//   block, link and width (pastedLinks.ts). Obsidian takes HTML too: "Convert pasted
//   HTML to Markdown" is on by default, and turned off, or with ⇧⌘V, it takes the plain
//   text (its settings' own words). So that a task and a wikilink are ones there, they
//   are written here as every web page has them (`forOthers`);
// - Copy as Markdown (⇧⌘C): the text of the file, alone, so everyone gets just that. It
//   is the way to take a card or a photo grid to Obsidian whole.
//
// The other way, Obsidian copies its Markdown with an HTML drawn from it (since 1.12.2,
// its changelog of 2026-02-18), and the HTML knows no wikilink, callout or `[/]`. Where
// the plain text says something of that kind and the HTML has no such signs, the plain
// text is what the other one was made from, and is what is pasted (`markdownBehind`).
// Other Markdown editors copy so too.

import { editorViewOptionsCtx, serializerCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { plainText } from "./plainText";
import { wikilinkParts } from "./syntax/wikilinks";

/** Writes tasks and wikilinks in what is copied as every web page has them; `data-` attributes keep the rest for this app. */
export function forOthers(dom: DocumentFragment | HTMLElement) {
  for (const item of dom.querySelectorAll<HTMLElement>('li[data-item-type="task"]')) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.disabled = true;
    box.toggleAttribute("checked", item.dataset.checked === "true");
    // (Beside its words: a paragraph would start a line of its own below the box.)
    const line = item.firstElementChild;
    if (line?.nodeName === "P") line.replaceWith(...line.childNodes);
    item.prepend(box);
  }
  for (const link of dom.querySelectorAll<HTMLElement>('span[data-type="wikilink"]:not(.wikilink-embed)')) {
    // (A link in a link is parted by whoever reads it, this app too.)
    if (link.closest("a")) continue;
    const { target, subpath } = wikilinkParts(link.dataset.source ?? "");
    const to = target.trim() + (subpath ? `#${subpath}` : "");
    const anchor = document.createElement("a");
    anchor.className = "internal-link";
    anchor.setAttribute("href", encodeURI(to));
    for (const [name, value] of Object.entries(link.dataset)) anchor.dataset[name] = value;
    anchor.append(...link.childNodes);
    link.replaceWith(anchor);
  }
}

/** What only Markdown says: HTML drawn from it shows a link, a box, a drawer, but none of these signs. */
const ONLY_MARKDOWN = [/\[\[[^[\]\n]+\]\]/, /^[ \t]*(?:>[ \t]*)+\[![^\]\n]+\]/m, /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[[^\]\n]\][ \t]/m, /==[^=\s][^=\n]*==/, /%%[^%\n]+%%/];

/** Whether `text` is the Markdown that `html`, copied with it, was drawn from. */
export function markdownBehind(html: string, text: string): boolean {
  // (This app's own copy says it all in its HTML.)
  if (html === "" || html.includes("data-pm-slice")) return false;
  const signs = ONLY_MARKDOWN.filter((sign) => sign.test(text));
  if (signs.length === 0) return false;
  const drawn = document.createElement("template");
  // (Its blocks are lines of their own: `^- [ ]` in a `<pre>` is a sign that is seen.)
  drawn.innerHTML = html.replace(/<(?:\/?(?:address|article|blockquote|dd|div|dl|dt|figure|h[1-6]|li|ol|p|pre|section|table|td|th|tr|ul)\b[^>]*|br\s*\/?)>/gi, "\n$&\n");
  const seen = drawn.content.textContent ?? "";
  return signs.some((sign) => !sign.test(seen));
}

/** What is selected as Markdown, as the file has it (null: nothing is). Words out of one line are only those. */
export function selectedMarkdown(ctx: Ctx, view: EditorView): string | null {
  const { selection, schema } = view.state;
  if (selection.empty) return null;
  let slice = selection.content();
  view.someProp("transformCopied", (transform) => {
    slice = transform(slice, view);
  });
  const { $from, $to } = selection;
  const write = ctx.get(serializerCtx);
  if (selection instanceof TextSelection && $from.sameParent($to)) {
    if ($from.parent.type.spec.code) return $from.parent.textBetween($from.parentOffset, $to.parentOffset);
    return write(schema.topNodeType.create(null, schema.nodes.paragraph.create(null, $from.parent.content.cut($from.parentOffset, $to.parentOffset)))).replace(/\n+$/, "");
  }
  const doc = schema.topNodeType.createAndFill(undefined, slice.content);
  return doc ? write(doc) : slice.content.textBetween(0, slice.content.size, "\n\n");
}

export const copying = $prose((ctx) => {
  // As the view's own prop it comes before Milkdown's clipboard plugin.
  ctx.update(editorViewOptionsCtx, (prev) => ({
    ...prev,
    clipboardTextSerializer: (slice, view) => plainText(slice, view.state.selection instanceof TextSelection && view.state.selection.$from.parentOffset > 0),
  }));
  return new Plugin({
    key: new PluginKey("relievo-copying"),
    view: (view) => {
      const onPaste = (event: ClipboardEvent) => {
        const { clipboardData } = event;
        // A field in the page (a picture's caption) and a code block take their own pastes.
        if ((event.target as Element).closest("input, textarea, .cm-editor") || view.state.selection.$from.parent.type.spec.code) return;
        const text = clipboardData?.getData("text/plain") ?? "";
        if (!view.editable || clipboardData!.files.length > 0 || !markdownBehind(clipboardData!.getData("text/html"), text)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const data = new DataTransfer();
        data.setData("text/plain", text);
        view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      };
      view.dom.addEventListener("paste", onPaste, true);
      return { destroy: () => view.dom.removeEventListener("paste", onPaste, true) };
    },
  });
});
