// Draws what an older version of a page has (versionParts.ts), as the page
// itself looks: the schema's own HTML inside the page's classes, so its styles
// apply (ui/versions.css). Nothing here can be edited, no link leads anywhere,
// and nothing is loaded but the pictures the page would show.
//
// Words that went are <del>, words that came <ins>: VoiceOver says so. A card, a
// toggle, columns or a photo grid is a box, its marker in words ("Card, blue"), so
// that another colour is a difference one sees; nothing in it is closed, and columns
// stand one under the other.

import { DOMSerializer, type Node, type Schema } from "@milkdown/kit/prose/model";
import { embedOf } from "../lib/embeds";
import { imageSize, splitImageAlt } from "../lib/imageAlt";
import { head, keyOf } from "./blockDiff";
import { isMarker, nameOf } from "./callouts/find";
import { CALLOUT_COLORS, parseMarker } from "./callouts/marker";
import { embedSize, pictureEmbed } from "./embeddedPictures";
import { STATES } from "./taskStates";
import { wordsApart, type Around, type VersionPart } from "./versionParts";

/** Where a picture is loaded from: by the link of `![](…)`, or by the source of an embed
 * (`![[photo.png|300]]`; null when there is no such picture). */
export type PictureUrl = (link: string, embed?: boolean) => string | null;

/** A part as it is drawn: one text with the words marked, or each side by itself. */
export type DrawnPart = { merged: HTMLElement } | { was: HTMLElement | null; is: HTMLElement | null };

// A document nobody sees: a picture isn't loaded before its address is set right.
let inert: Document | null = null;
const doc = () => (inert ??= document.implementation.createHTMLDocument(""));

const serializers = new WeakMap<Schema, DOMSerializer>();
function serializerFor(node: Node): DOMSerializer {
  const { schema } = node.type;
  let serializer = serializers.get(schema);
  if (!serializer) serializers.set(schema, (serializer = DOMSerializer.fromSchema(schema)));
  return serializer;
}

/** The node's own element, empty, and where its content goes. */
function shell(node: Node): { dom: HTMLElement; content: HTMLElement } {
  const { dom, contentDOM } = DOMSerializer.renderSpec(doc(), serializerFor(node).nodes[node.type.name](node));
  return { dom: dom as HTMLElement, content: contentDOM ?? (dom as HTMLElement) };
}

const drawn = (node: Node) => serializerFor(node).serializeNode(node, { document: doc() });

/** Blocks inside the lists, quotes or table they are in. */
export function drawBlocks(blocks: readonly Node[], around: readonly Around[], pictureUrl: PictureUrl): HTMLElement {
  return finish(within(blocks.map(drawn), around), pictureUrl);
}

/** A place that differs. */
export function drawPart(part: VersionPart, around: readonly Around[], pictureUrl: PictureUrl): DrawnPart {
  const [was, is] = [part.was, part.is];
  const merged = was.length === 1 && is.length === 1 ? asOne(was[0], is[0]) : null;
  if (merged) return { merged: finish(within([merged], around), pictureUrl) };
  const side = (blocks: readonly Node[]) => (blocks.length === 0 ? null : drawBlocks(blocks, around, pictureUrl));
  return { was: side(was), is: side(is) };
}

/** Two versions of one block drawn as one; null when they are better read one
 * by one. */
function asOne(was: Node, is: Node): HTMLElement | null {
  if (was.isTextblock) {
    const runs = wordsApart(was, is);
    if (!runs) return null;
    const { dom, content } = shell(is);
    for (const { kind, content: words } of runs) {
      const text = serializerFor(is).serializeFragment(words, { document: doc() });
      const into = kind === "same" ? content : content.appendChild(doc().createElement(kind === "gone" ? "del" : "ins"));
      into.append(text);
    }
    return dom;
  }
  // A table's row, cell by cell.
  if (is.type.name.startsWith("table_") && head(was) === head(is) && was.childCount === is.childCount) {
    const { dom, content } = shell(is);
    let changed = true;
    is.forEach((now, _pos, i) => {
      const then = was.child(i);
      const one = keyOf(then) === keyOf(now) ? drawn(now) : asOne(then, now);
      if (one) content.append(one);
      else if (now.type.name === "paragraph") {
        for (const [tag, node] of [["del", then], ["ins", now]] as const) {
          const { dom: line, content: inside } = shell(node);
          inside.appendChild(doc().createElement(tag)).append(serializerFor(node).serializeFragment(node.content, { document: doc() }));
          if (node.childCount > 0) content.append(line);
        }
      } else changed = false;
    });
    return changed ? dom : null;
  }
  return null;
}

function within(inside: globalThis.Node[], around: readonly Around[]): HTMLElement {
  let nodes = inside;
  for (const { node, goesOn } of [...around].reverse()) {
    const { dom, content } = shell(node);
    if (goesOn) dom.classList.add("goes-on");
    if (node.type.name === "blockquote" && isMarker(node.firstChild?.firstChild)) dom.classList.add("version-block");
    content.append(...nodes);
    nodes = [dom];
  }
  const text = doc().createElement("div");
  text.append(...nodes);
  return text;
}

const STATUS: Record<string, string> = { ...Object.fromEntries(STATES.map(({ status, name }) => [status, name])), X: "Done" };

/** What the page's own views would add or keep from happening. */
function finish(text: HTMLElement, pictureUrl: PictureUrl): HTMLElement {
  const make = (tag: string, className: string, content = "") => {
    const el = doc().createElement(tag);
    el.className = className;
    el.textContent = content;
    return el;
  };
  // (A heading's id is the page's own.)
  for (const el of text.querySelectorAll("[id]")) el.removeAttribute("id");
  for (const link of text.querySelectorAll("a[href]")) link.removeAttribute("href");
  for (const marker of text.querySelectorAll<HTMLElement>(".verbatim-callout")) {
    const said = parseMarker(marker.dataset.source ?? "");
    if (!said) continue;
    marker.closest("blockquote")?.classList.add("version-block");
    const { type, meta, metaRaw, fold } = said;
    const kind = make("span", "version-kind", [nameOf(type), ...(metaRaw ? [metaRaw] : []), ...(fold === "" ? [] : [fold === "-" ? "closed" : "open"])].join(", "));
    const color = CALLOUT_COLORS.find((name) => name === meta);
    if (color) kind.dataset.color = color;
    // (The title ends where its line does.)
    marker.closest("p")?.querySelector('[data-type="hardbreak"]')?.replaceWith(doc().createElement("br"));
    marker.replaceWith(kind);
  }
  for (const item of text.querySelectorAll<HTMLElement>("li")) {
    const { itemType, status = " ", listType, label = "•" } = item.dataset;
    const mark = make("span", itemType === "task" ? "version-box" : "version-bullet", itemType === "task" ? "" : listType === "ordered" ? label : "•");
    if (itemType === "task") {
      mark.dataset.status = status;
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", STATUS[status] ?? `Marked “${status}”`);
    }
    item.prepend(mark);
  }
  for (const image of text.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    const block = image.dataset.type === "image-block";
    const { caption, size: width } = block ? { caption: image.getAttribute("caption") ?? "", size: image.getAttribute("size") } : splitImageAlt(image.alt);
    const embed = embedOf(src);
    if (embed) {
      image.replaceWith(make("span", "version-embed", caption || embed.label));
      continue;
    }
    image.alt = caption;
    const size = imageSize(width);
    if (size) image.style.width = `${size.width}px`;
    image.src = pictureUrl(src) ?? src;
    if (block && caption) image.after(make("span", "version-caption", caption));
  }
  for (const embed of text.querySelectorAll<HTMLElement>(".wikilink-embed")) {
    const parts = pictureEmbed(embed.dataset.source ?? "");
    const url = parts && pictureUrl(embed.dataset.source!, true);
    if (!url) continue;
    const { caption, size } = embedSize(parts.alias);
    const image = doc().createElement("img");
    image.alt = caption || (embed.textContent ?? "");
    const width = imageSize(size)?.width;
    if (width) image.style.width = `${width}px`;
    image.src = url;
    embed.replaceChildren(image);
  }
  return text;
}
