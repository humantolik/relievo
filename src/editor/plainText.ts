// What another app gets as plain text when something is copied (tester 4, finding 7):
// as a person would type it. A messenger got the page's Markdown: `- [ ] [Планерка](../…)`,
// `## Понеділок`, `<https://…>`, and, from half of a bullet, a dash nobody had selected.
//
// - No signs of formatting: a heading, a quote, a card are their words, code its lines.
// - A link is its words. A web or mail address stays: alone when it is all the link says,
//   else after the words, in brackets. (One to a page of the notebook says nothing there.)
// - A list is lines with a dash or their number, two spaces deeper each level; a task has
//   a box, ☐ open, ☑ done, ☒ cancelled. Blocks are an empty line apart.
// - A table is its cells with tabs between them, as a spreadsheet gives it.
// - A picture is its caption.
//
// Nothing is lost by it: this app, and any other that knows formatting (Mail, Obsidian by
// default), reads the HTML that is copied with it (pastedLinks.ts); and Copy as
// Markdown gives the file's own text (copying.ts).

import type { Mark, Node as ProseNode, Slice } from "@milkdown/kit/prose/model";
import { wikilinkParts } from "./syntax/wikilinks";
import { embedSize, pictureEmbed } from "./embeddedPictures";

const WEB = /^(?:https?:\/\/|mailto:)/i;

/** What an address says when it is all there is: `x.y/z` for `https://x.y/z/`. */
const bare = (address: string) => address.replace(/^(?:https?:\/\/|mailto:)/i, "").replace(/\/$/, "").toLowerCase();

/** A character reference as the character it is. */
function decoded(reference: string): string {
  const field = document.createElement("textarea");
  field.innerHTML = reference;
  return field.value;
}

/** Tags are nothing to read; what they hold is. */
const untagged = (html: string) => html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/?[a-z][^>]*>/gi, "");

function leaf(node: ProseNode): string {
  const { attrs } = node;
  switch (node.type.name) {
    case "hardbreak":
    case "cell_break":
      return "\n";
    case "image":
    case "image-block":
      return String(attrs.caption ?? attrs.alt ?? "").replace(/\|\d+(?:x\d+)?$/, "");
    case "wikilink": {
      const source = String(attrs.source);
      const picture = pictureEmbed(source);
      return picture ? embedSize(picture.alias).caption : wikilinkParts(source).label;
    }
    case "html":
      return untagged(String(attrs.value));
    case "footnote_reference":
      return `[${attrs.label}]`;
    case "verbatim": {
      const source = String(attrs.source);
      if (attrs.kind === "callout") return "";
      if (attrs.kind === "escape") return source.slice(1);
      if (attrs.kind === "charRef") return decoded(source);
      if (attrs.kind === "footnote") return ` (${source.replace(/^\^\[|\]$/g, "")})`;
      return source;
    }
    default:
      return "";
  }
}

/** The words of a line, and the addresses its links lead to. */
function words(block: ProseNode): string {
  let text = "";
  /** The link the words since `from` are in. */
  let open: { mark: Mark; from: number } | null = null;
  const close = () => {
    if (!open) return;
    const [said, address] = [text.slice(open.from), String(open.mark.attrs.href)];
    if (WEB.test(address) && said.trim() !== "") {
      const shown = address.replace(/^mailto:/i, "");
      if (bare(said.trim()) !== bare(address)) text += ` (${shown})`;
    }
    open = null;
  };
  block.forEach((child, _offset, i) => {
    const mark = child.marks.find(({ type }) => type.name === "link") ?? null;
    if (open && !(mark && mark.eq(open.mark))) close();
    if (mark && !open) open = { mark, from: text.length };
    // (`[!note]x` begins no block: it is text of the page.)
    const next = child.attrs.kind === "callout" ? block.maybeChild(i + 1) : null;
    text += child.isText ? child.text : next?.isText && !/^\s/.test(next.text!) ? String(child.attrs.source) : leaf(child);
  });
  close();
  return text;
}

const boxOf = ({ checked, status }: Record<string, unknown>) => (checked == null ? "" : status === "-" ? "☒ " : checked ? "☑ " : "☐ ");

const indented = (lines: string[], by: string) => lines.map((line) => (line === "" ? line : by + line));

/** The lines of a list. `partOf`: the first item's words begin in the middle, so nothing stands before them. */
function listLines(list: ProseNode, partOf: boolean): string[] {
  const ordered = list.type.name === "ordered_list";
  const first = Number(list.attrs.order ?? 1);
  return list.children.flatMap((item, i) => {
    const box = boxOf(item.attrs);
    const sign = partOf && i === 0 ? "" : ordered ? `${first + i}. ${box}` : box || "- ";
    const lines = item.children.flatMap((child, k) => {
      const inner = blockLines(child, partOf && i === 0 && k === 0);
      return k > 0 && isList(child) ? indented(inner, "  ") : k > 0 ? indented(inner, " ".repeat(sign.length)) : inner;
    });
    const [line = "", ...rest] = lines;
    // The lines of its own paragraph stand under its first word.
    const own = item.firstChild?.isTextblock ? words(item.firstChild).split("\n").length - 1 : 0;
    return [sign + line, ...indented(rest.slice(0, own), " ".repeat(sign.length)), ...rest.slice(own)];
  });
}

const isList = (node: ProseNode) => /_list$/.test(node.type.name);

function blockLines(node: ProseNode, partOf = false): string[] {
  if (isList(node)) return listLines(node, partOf);
  if (node.type.name === "table") return node.children.map((row) => row.children.map((cell) => cell.children.map(words).join(" ").replace(/\s*\n\s*/g, " ").trim()).join("\t"));
  if (node.type.spec.code) return node.textContent.split("\n");
  if (node.type.name === "footnote_definition") {
    const [line = "", ...rest] = blocksLines(node.children, false);
    return [`[${node.attrs.label}] ${line}`, ...rest];
  }
  if (node.isTextblock) {
    const text = words(node);
    // (A block's title stands a space after its marker.)
    return (node.firstChild?.attrs.kind === "callout" ? text.replace(/^[ \t]+/, "") : text).split("\n").map((line) => line.trimEnd());
  }
  if (node.isLeaf) return leaf(node).split("\n");
  return blocksLines(node.children, partOf);
}

/** Blocks, an empty line between them; those that say nothing (a divider, a picture without words) aren't there. */
function blocksLines(nodes: readonly ProseNode[], partOf: boolean): string[] {
  const lines: string[] = [];
  nodes.forEach((node, i) => {
    const own = blockLines(node, partOf && i === 0);
    while (own.length > 0 && own[0].trim() === "") own.shift();
    while (own.length > 0 && own.at(-1)!.trim() === "") own.pop();
    if (own.length === 0) return;
    if (lines.length > 0) lines.push("");
    lines.push(...own);
  });
  return lines;
}

/** `slice` as plain text. `inside`: it begins in the middle of a line, not at its start. */
export function plainText(slice: Slice, inside: boolean): string {
  let { content } = slice;
  // Words out of one line, a cell or a bullet are those words.
  for (let depth = Math.min(slice.openStart, slice.openEnd); depth > 0 && content.childCount === 1; depth--) {
    const only = content.firstChild!;
    if (only.isTextblock) return only.type.spec.code ? only.textContent : words(only);
    ({ content } = only);
  }
  if (content.firstChild?.isInline) return words(slice.content.firstChild!.type.schema.nodes.paragraph.create(null, content));
  return blocksLines(slice.content.content, inside).join("\n");
}
