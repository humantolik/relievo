// What the file couldn't say is put right on the page as it comes (attack on
// saving, finding 8), so that the page shows what the file says.
//
// Raw HTML, a link definition no link uses and a `$$` block are shown as the file
// has them. In the file, whatever is on the same line is part of them, or keeps
// them from being what they are: a word typed right after `</div>` was saved as
// `</div>word` and came back as HTML, `[1]: https://x.y` got another address, and
// what followed a closing `$$` was math up to the next empty line. So what is typed
// next to one of them, or joined to it, goes to a line of its own. (A tag or a
// comment after other text on its line is inline HTML, and stays there.)
//
// A heading and a table cell are one line each. In them, and right after a task's
// box, such a piece is the text it looks like, and a line break is a `<br>` in a
// cell, a space in a heading of level 3 to 6 (one of level 1 or 2 is written with a
// line under it, and can have two). Outside a cell a cell's `<br>` is a line break
// like any other. Lines of code pasted into text are lines there too. A wikilink
// typed at the start of a link is a link of its own.
//
// A `|` in a cell's code is written `\|`, and code with a backslash right before a
// `|` can't be in a cell at all (`c\\|d` ends the cell there). So `\|` typed or
// pasted there is that `|`, as in a table's own text.

import type { Mark, Node as ProseNode, Schema } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { changedTextblocks, eachChanged } from "../changedBlocks";
import { PART_OF_EDIT } from "../undoSteps";
import { isBlockSource, isUnclosed, startsHtmlBlock } from "./htmlBlocks";
import type { MdNode } from "./inline";
import { closedMathBlock, mathLines } from "./math";
import type { Syntax } from "./types";

const sourceOf = (html: ProseNode) => String(html.attrs.value).trim();
const isBreak = (node: ProseNode | undefined) => node?.type.name === "hardbreak";

/** Where a paragraph has to be split for its raw lines to stand alone, and the line breaks that go there. */
function splits(paragraph: ProseNode): { at: number; without: number }[] {
  const found: { at: number; without: number }[] = [];
  const { children } = paragraph;
  let offset = 0;
  children.forEach((child, i) => {
    const [from, to] = [offset, offset + child.nodeSize];
    offset = to;
    // A `$$` block at the start of a list item is kept as inline math (math.ts), and is a block in the file.
    if (i === 0 && children.length > 1 && child.type.name === "verbatim" && /^\$\$[ \t]*\n/.test(String(child.attrs.source))) {
      found.push({ at: to, without: isBreak(children[1]) ? -children[1].nodeSize : 0 });
    }
    if (child.type.name !== "html") return;
    // What stands before it on its line: spaces say nothing.
    let above = i - 1;
    let start = from;
    while (above >= 0 && children[above].isText && !children[above].text!.trim()) start -= children[above--].nodeSize;
    if (!isBlockSource(sourceOf(child))) {
      if (above >= 0 && !isBreak(children[above])) return;
      let line = sourceOf(child).split("\n");
      for (let k = i + 1; line.length === 1 && k < children.length && !isBreak(children[k]); k++) line = [line[0] + (children[k].isText ? children[k].text! : "x")];
      if (!startsHtmlBlock(line[0], i === 0)) return;
    }
    if (above >= 0) found.push({ at: from, without: from - start + (isBreak(children[above]) ? children[above].nodeSize : 0) });
    // (What is typed after HTML the file never closed is in it, as shown.)
    if (i + 1 < children.length && !isUnclosed(sourceOf(child))) found.push({ at: to, without: isBreak(children[i + 1]) ? -children[i + 1].nodeSize : 0 });
  });
  return found.filter(({ at }, k) => at !== found[k - 1]?.at);
}

/** Gives the raw lines of a paragraph (at `pos`) lines of their own. */
function split(tr: Transaction, paragraph: ProseNode, pos: number) {
  const caret = tr.selection instanceof TextSelection && tr.selection.empty ? tr.selection.from : -1;
  // A caret between the two stays at the end of the line above.
  let left = -1;
  for (const { at, without } of splits(paragraph).reverse()) {
    const place = pos + 1 + at;
    const [from, to] = [Math.min(place, place - without), Math.max(place, place - without)];
    if (from < to) tr.delete(from, to);
    tr.split(from);
    if (caret === place || caret === from) left = from;
  }
  if (left >= 0) tr.setSelection(TextSelection.create(tr.doc, left));
}

/** The `$$` block in a block's text, when there is more: text on its first line, or after the `$$` that ends it. */
function mathIn(text: string): { from: number; to: number } | null {
  if (closedMathBlock(mathLines(text))) return null;
  const lines = text.split("\n");
  const opening = /^(.*\S)??[ \t]*(\$\$[ \t]*)$/.exec(lines[0]);
  if (!opening) return null;
  const from = opening[1] ? lines[0].length - opening[2].length : 0;
  let at = lines[0].length + 1;
  for (const line of lines.slice(1)) {
    // Up to a line that ends in `$$`, or to a `$$` that starts one.
    const closing = /^[ \t]*\$\$/.exec(line);
    for (const to of [at + line.length, ...(closing ? [at + closing[0].length] : [])]) {
      if (closedMathBlock(mathLines(text.slice(from, to)))) return { from, to };
    }
    at += line.length + 1;
  }
  return null;
}

/** Lines of text as paragraphs: an empty one parts two of them. */
function paragraphs(schema: Schema, text: string): ProseNode[] {
  const { paragraph, hardbreak } = schema.nodes;
  return text.split(/\n(?:[ \t]*\n)+/).map((part) => {
    const lines = part.split("\n").map((line) => (line ? [schema.text(line)] : []));
    return paragraph.create(null, lines.flatMap((line, i) => (i > 0 ? [hardbreak.create(), ...line] : line)));
  });
}

/** Takes text that isn't part of a `$$` block out of it. */
function partMath(tr: Transaction, node: ProseNode, pos: number) {
  const { schema } = node.type;
  const text = node.textContent;
  const caret = tr.selection.empty && tr.selection.from > pos && tr.selection.from < pos + node.nodeSize ? tr.selection.from - pos - 1 : -1;
  const place = (at: number) => caret >= 0 && tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at, tr.doc.content.size))));
  if (!text.trim()) {
    tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.paragraph.create());
    place(pos + 1);
    return;
  }
  const math = mathIn(text);
  if (!math) return;
  const above = text.slice(0, math.from);
  const newLine = text[math.to] === "\n" ? 1 : 0;
  const below = text.slice(math.to + newLine);
  tr.replaceWith(pos, pos + node.nodeSize, [
    ...(above ? paragraphs(schema, above) : []),
    node.type.create(below ? null : node.attrs, schema.text(text.slice(math.from, math.to))),
    ...(math.to < text.length ? paragraphs(schema, below) : []),
  ]);
  // Every split line has an end and a start more. What was typed there keeps the caret.
  const [past, after] = [above && caret > math.from ? 2 : 0, caret > math.to ? 2 - newLine : 0];
  place(pos + 1 + caret + past + after);
}

/** What goes in the place of a piece of a block that can't hold it. */
function instead(child: ProseNode, line: "cell" | "heading" | "task" | null, lines: boolean, first: boolean): ProseNode[] | null {
  const { schema } = child.type;
  const code = child.marks.find((mark) => mark.type.spec.code);
  const { cell_break: cellBreak, hardbreak } = schema.nodes;
  const lineEnd = () => (line === "cell" ? cellBreak.create() : lines ? hardbreak.create() : schema.text(" "));
  if (child.type === hardbreak && (line === "cell" || !lines)) return [lineEnd()];
  if (child.type === cellBreak && line !== "cell") return [lineEnd()];
  // Code holds text only: HTML in it is its source, and anything else was dropped from the file.
  if (code && !child.isText && typeof child.attrs.source !== "string") {
    return [child.type.name === "html" ? schema.text(sourceOf(child), child.marks) : child.mark(code.removeFromSet(child.marks))];
  }
  if (code && child.type === cellBreak) return [cellBreak.create(child.attrs)];
  if (child.type.name === "html" && line === "cell" && /^<br\s*\/?\s*>$/i.test(sourceOf(child))) return [cellBreak.create({ source: sourceOf(child) })];
  if (child.type.name === "html" && line && isBlockSource(sourceOf(child))) return [schema.text(sourceOf(child).replace(/\s*\n\s*/g, " "), child.marks)];
  // The spaces before a block of HTML would be text in a line that holds more.
  if (child.type.name === "html" && (line || !first) && String(child.attrs.value) !== sourceOf(child)) return [child.type.create({ ...child.attrs, value: sourceOf(child) }, null, child.marks)];
  // A kept piece over several lines, where there is only one; and a `$$` block, which can't be in a heading.
  const kept = child.type.name === "html" ? "value" : "source";
  const source = child.attrs[kept] as unknown;
  if (typeof source === "string" && source.includes("\n") && (line === "cell" || !lines || (line === "heading" && /^\s*\$\$[ \t]*\n/.test(source)))) {
    return [child.type.create({ ...child.attrs, [kept]: source.replace(/\s*\n\s*/g, " ") }, null, child.marks)];
  }
  if (!child.isText || !child.text!.includes("\n")) return null;
  if (code) return [schema.text(child.text!.replace(/\n/g, " "), child.marks)];
  return child.text!.split("\n").flatMap((text, i) => [...(i > 0 ? [lineEnd()] : []), ...(text ? [schema.text(text, child.marks)] : [])]);
}

/** The last of an odd number of backslashes before a `|`: the one a cell's code needs there itself. */
const CELL_ESCAPE = /(?<!\\)(?:\\\\)*\\(?=\|)/g;

/** Puts one changed block (at `pos`) right. The document above it isn't changed yet. */
function putRight(tr: Transaction, node: ProseNode, pos: number) {
  if (node.type.name === "math_block") return partMath(tr, node, pos);
  if (node.type.spec.code) return;
  const $pos = tr.doc.resolve(pos);
  const isTask = $pos.parent.attrs.checked != null && $pos.index() === 0;
  const line = /cell|header/.test(String($pos.parent.type.spec.tableRole ?? "")) ? "cell" : node.type.name === "heading" ? "heading" : isTask ? "task" : null;
  const lines = line !== "heading" || (node.attrs.level as number) < 3;
  const start = tr.steps.length;
  let linked: Mark | undefined;
  node.forEach((child, offset) => {
    const link = child.marks.find((mark) => mark.type.name === "link");
    // A wikilink a link starts with isn't in it: `[[[Page]]a](b)` is read from its first two brackets.
    const starts = child.type.name === "wikilink" && link !== undefined && !(linked && link.eq(linked));
    if (!starts) linked = link;
    const pieces = starts ? [child.mark(link.removeFromSet(child.marks))] : instead(child, line, lines, offset === 0);
    const from = tr.mapping.slice(start).map(pos + 1 + offset);
    if (!pieces && line === "cell" && child.isText && child.marks.some((mark) => mark.type.spec.code)) {
      // (One by one from the last: the caret stays where it is.)
      for (const { index, 0: found } of [...child.text!.matchAll(CELL_ESCAPE)].reverse()) tr.delete(from + index + found.length - 1, from + index + found.length);
    }
    if (!pieces) return;
    tr.replaceWith(from, from + child.nodeSize, pieces);
  });
  if (line === null) split(tr, tr.doc.nodeAt(pos)!, pos);
}

export const onlyWritable = $prose(
  () =>
    new Plugin({
      key: new PluginKey("relievo-only-writable"),
      appendTransaction: (transactions, old, state) => {
        // Only after an edit: not what undo brings back, nor the app's own changes, nor letters still being composed.
        const edits = transactions.filter((tr) => tr.docChanged && tr.getMeta("addToHistory") !== false && !tr.getMeta("history$"));
        if (!edits.length || edits.some((tr) => tr.getMeta("composition") !== undefined)) return null;
        const tr = state.tr;
        // From the last one up, so each is still where it was.
        const changed = changedTextblocks(old.doc, state.doc);
        // A line that became a task's is one it has to hold, though its text is what it was.
        eachChanged(old.doc, state.doc, (node, pos) => {
          const { firstChild } = node;
          if (node.attrs.checked != null && firstChild?.isTextblock && !changed.some((other) => other.node === firstChild)) changed.push({ node: firstChild, pos: pos + 1 });
          return !node.isTextblock;
        });
        for (const { node, pos } of changed.sort((a, b) => b.pos - a.pos)) putRight(tr, node, pos);
        return tr.docChanged ? tr.setMeta(PART_OF_EDIT, true) : null;
      },
    }),
);

/** The text of a piece of a line, without its formatting. Where a link leads and which
 * picture it is are no formatting: they are written as Markdown has them. */
function raw(node: MdNode): string {
  if (node.type === "break") return "\n";
  const says = node.type === "image" ? String(node.alt ?? "") : node.children ? node.children.map(raw).join("") : (node.value ?? "");
  const url = String(node.url ?? "");
  // (An address that is its own text says it already.)
  if (node.type !== "image" && (node.type !== "link" || [says, `http://${says}`, `mailto:${says}`].includes(url))) return says;
  const title = node.title ? ` "${String(node.title).replace(/"/g, "&quot;")}"` : "";
  return `${node.type === "image" ? "!" : ""}[${says}](${/[\s()]/.test(url) ? `<${url}>` : url}${title})`;
}

/** Before a save: HTML the file never closed (`<!-- note`) takes in everything below
 * it. What was typed after it is raw as well, and has no escapes; with something new
 * below, all of it is written as the text it shows. */
const prepare = (node: MdNode) => {
  node.children?.forEach((child, i, all) => {
    // (Spaces before it say nothing.)
    if (child.type === "paragraph") while (child.children?.[0]?.type === "text" && !child.children[0].value?.trim() && child.children[1]?.type === "html") child.children.shift();
    const [first, ...typed] = child.type === "paragraph" ? (child.children ?? []) : [];
    if (first?.type === "html" && typed.length && isUnclosed(first.value ?? "")) child.children = [{ ...first, value: `${first.value ?? ""}${typed.map(raw).join("")}` }];
    const [html, ...more] = child.type === "paragraph" ? (child.children ?? []) : [];
    if (html?.type === "html" && !more.length && i + 1 < all.length && isUnclosed(html.value ?? "")) {
      child.children = html.value!.trimEnd().split("\n").flatMap((line, k) => [...(k > 0 ? [{ type: "break" }] : []), ...(line.trim() ? [{ type: "text", value: line }] : [])]);
    }
    prepare(child);
  });
};

export const writable: Syntax = {
  name: "only what the file can say",
  milkdown: [onlyWritable],
  prepare,
};
