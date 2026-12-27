// A picture embedded as Obsidian writes it, `![[лого.png|300]]`, shown as the
// picture (tester 4, finding 3): the file real Obsidian would take for that name
// (lib/linkResolver.ts, obsidianOpens), at the width written after the `|`. The page's
// text is never changed: it stays one piece of source (syntax/wikilinks.ts), so it
// has no handle to change its width with and no caption to type in.
//
// What isn't a picture, or isn't there, stays its name, as before (missingLinks.ts
// says which lead nowhere). A listing that brings the file, or takes it away,
// shows that at once (lookForPicturesAgain in images.ts).

import { $view } from "@milkdown/kit/utils";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { NodeView } from "@milkdown/kit/prose/view";
import { splitImageAlt } from "../lib/imageAlt";
import { lookAgainWith, missingText, saysMissing, sayMissing, showSize } from "./images";
import { wikilinkParts, wikilinkSchema, type WikilinkParts } from "./syntax/wikilinks";

/** The files `![[…]]` shows as a picture in Obsidian (and WebKit can show). */
export const PICTURE_FILE = /\.(apng|avif|bmp|gif|heic|heif|jfif|jpe?g|jxl|png|svg|tiff?|webp)$/i;

/** The parts of an embed of a picture; null for any other wikilink. */
export function pictureEmbed(source: string): WikilinkParts | null {
  const parts = wikilinkParts(source);
  return parts.embed && PICTURE_FILE.test(parts.target.trim()) ? parts : null;
}

/** What is at the end of an embed: where to load it from, or that the app stays out of it, or nothing. */
export type EmbeddedPicture = { url: string } | { keptOut: string } | null;

/** The caption and the width in what follows the `|`: `300`, `300x200`, `A caption|300`, `A caption`. */
export function embedSize(alias: string | null): { caption: string; size: string | null } {
  if (alias === null) return { caption: "", size: null };
  const { caption, size } = splitImageAlt(`|${alias}`);
  return { caption: caption.replace(/^\|/, ""), size };
}

/** Draws wikilinks: `find` says what an embedded picture leads to, by its source. */
export const embeddedPictures = (find: (source: string) => EmbeddedPicture) =>
  $view(wikilinkSchema.node, () => (node): NodeView => {
    let current = node;
    const dom = document.createElement("span");
    let stop: (() => void) | null = null;
    const image = document.createElement("img");
    image.className = "image-inline";
    image.draggable = false;

    const draw = () => {
      const source = current.attrs.source as string;
      const [, attrs, label] = drawn(current);
      const parts = pictureEmbed(source);
      const at = parts && find(source);
      for (const [name, value] of Object.entries(attrs)) if (name !== "class") dom.setAttribute(name, value);
      dom.classList.add(...attrs.class.split(" "));
      const url = at && "url" in at ? at.url : null;
      dom.classList.toggle("milkdown-image-inline", at !== null);
      sayMissing(dom, at && "keptOut" in at ? missingText(at.keptOut, true) : null);
      const { caption, size } = embedSize(url ? parts!.alias : null);
      showSize(dom, size);
      if (url !== null) {
        image.alt = caption || label;
        if (image.getAttribute("src") !== url) image.src = url;
      } else image.removeAttribute("src");
      dom.replaceChildren(...(url !== null ? [image] : at ? [] : [label]));
    };
    if (pictureEmbed(node.attrs.source as string)) {
      stop = saysMissing(dom, () => wikilinkParts(current.attrs.source as string).target.trim(), () => false);
      lookAgainWith(dom, draw);
    }
    draw();
    return {
      dom,
      update: (next) => {
        if (next.type !== current.type || next.attrs.source !== current.attrs.source) return false;
        current = next;
        return true;
      },
      ignoreMutation: () => true,
      destroy: () => stop?.(),
    };
  });

/** What the schema draws for a wikilink: its attributes and its label. */
function drawn(node: ProseNode): [string, Record<string, string>, string] {
  return node.type.spec.toDOM!(node) as unknown as [string, Record<string, string>, string];
}
