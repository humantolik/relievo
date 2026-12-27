// "Turn into": the block with the caret, or every block that is selected, made another
// kind of block (the owner, 2026-12-23). One builder for the menu of a block's handle,
// ⌘/, the selection's toolbar and `/` on a line with text (turnIntoMenu.ts).
//
// WHAT IS KEPT. Never a word goes. The blocks are read as lines: a paragraph or heading
// is one, an item of a list one with what is under it, a title one with its block's body,
// a code block has its own lines. Then the lines are written as the new kind:
// - text and headings: one block for each line; what is under a line comes after it as
//   it is. (An empty line of code is an empty line of text, and no heading or item.)
// - lists: one item for each line, with what is under it; a list of the same kind right
//   above or below takes them in, as Markdown would;
// - code: the lines as they read, in one block;
// - quote, card, toggle, colored block: the blocks as they are, in one box. A card's and
//   a toggle's title is the first line.
// A kind that can't hold what is there isn't offered (`turned` gives null): a table or a
// picture is no line; code holds no formatting, links or things in the text.
//
// AND BACK. What a kind has no place for (a heading's level, the tick of a task, the
// language of code, what was under an item) is remembered by the new block's node, so
// turned back it is what it was. ProseMirror's nodes never change: a block typed in
// meanwhile is another node, and is turned by its text alone. Nothing of this is in the
// file.

import { Fragment, NodeRange, type Node as ProseNode, type ResolvedPos, type Schema } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection, type EditorState, type Selection, type Transaction } from "@milkdown/kit/prose/state";
import { hasTitle, headerHasBody, isMarker, isUntitled, readCallout, titleStart, type Callout } from "./callouts/find";
import { withType } from "./callouts/marker";
import { partTitle, writtenBody } from "./callouts/keys";
import { gridOf, wordsOf } from "./callouts/gridWords";

export const KINDS = ["text", "h1", "h2", "h3", "bullet", "ordered", "task", "quote", "card", "toggle", "block", "code"] as const;
export type Kind = (typeof KINDS)[number];

/** The new block's first line, or item, and what it was. */
const was = new WeakMap<ProseNode, ProseNode>();
/** Blocks that were under an item's line, and come after it now. */
const wasUnder = new WeakSet<ProseNode>();
/** Blocks made at one time, and the ones they were made of, of one kind: turned back all
 * together, those come back themselves. */
const cameFrom = new WeakMap<ProseNode, { made: readonly ProseNode[]; of: readonly ProseNode[]; kind: Kind }>();

/** What is to be remembered of blocks that are in the page: only once the change is made,
 * not while a menu asks what could be. */
let notes: (() => void)[] = [];
const later = (note: () => void) => void notes.push(note);

const level = (kind: Kind) => ({ h1: 1, h2: 2, h3: 3 })[kind as string];
const isList = (node: ProseNode) => node.type.name === "bullet_list" || node.type.name === "ordered_list";
/** A line the file has as HTML, or an unused link's definition, kept as it is written: no text to be anything else. */
const isSource = (node: ProseNode) => node.type.name === "paragraph" && node.childCount > 0 && node.children.every((child) => child.type.name === "html");
const isEmptyLine = (node: ProseNode) => node.type.name === "paragraph" && node.content.size === 0;

/** What kind of block a node is; null for one that is none of them, or a list of both items and tasks. */
export function kindOf(node: ProseNode, parent?: ProseNode): Kind | null {
  switch (node.type.name) {
    case "paragraph":
      return isSource(node) ? null : "text";
    case "heading":
      return (["h1", "h2", "h3"] as const)[(node.attrs.level as number) - 1] ?? null;
    case "code_block":
      return "code";
    case "ordered_list":
      return "ordered";
    case "bullet_list": {
      const tasks = node.children.filter(({ attrs }) => attrs.checked != null).length;
      return tasks === 0 ? "bullet" : tasks === node.childCount ? "task" : null;
    }
    case "list_item":
      return node.attrs.checked != null ? "task" : parent?.type.name === "ordered_list" ? "ordered" : "bullet";
    case "blockquote": {
      const type = readCallout(node, 0)?.parsed.type;
      if (type === undefined) return "quote";
      return type === "card" || type === "toggle" || type === "block" ? type : null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Which blocks

/** Blocks next to each other in one parent. */
interface Blocks {
  parent: ProseNode;
  /** Right before the first, right after the last. */
  from: number;
  to: number;
  nodes: ProseNode[];
}

const blocksOf = (range: NodeRange): Blocks => ({
  parent: range.parent,
  from: range.start,
  to: range.end,
  nodes: range.parent.children.slice(range.startIndex, range.endIndex),
});

/** The table `$pos` is in, as a range of one block, or null: a cell holds one line, and stays one. */
function tableAround($pos: ResolvedPos): NodeRange | null {
  for (let depth = 1; depth <= $pos.depth; depth++) if ($pos.node(depth).type.spec.tableRole === "table") return new NodeRange($pos, $pos, depth - 1);
  return null;
}

/** Whether `$pos` is in the part of a callout's header that is its title (a block with none has its first line there). */
export function isTitle($pos: ResolvedPos): boolean {
  const callout = $pos.depth > 1 && $pos.index(-1) === 0 ? readCallout($pos.node(-1), $pos.before(-1)) : null;
  return callout !== null && (callout.header.type.name !== "paragraph" || !($pos.pos > callout.titleTo && callout.bodyFrom !== null));
}

/** Whether a block's children stand for the whole of it here: the title of a callout, the
 * columns of a columns block, what is in a photo grid (text there is among the photos). */
function standsForWhole(parent: ProseNode, startIndex: number): boolean {
  if (parent.type.name === "list_item") return startIndex === 0;
  const type = parent.type.name === "blockquote" ? readCallout(parent, 0)?.parsed.type : undefined;
  return type !== undefined && (startIndex === 0 || type === "columns" || type === "gallery");
}

/**
 * The blocks a selection is in: the innermost ones that hold both its ends. The first
 * line of a list item stands for the item, and a title for its block. One that only
 * reaches the start of the next block (⇧↓) is not in that one.
 */
function selectedRange(selection: Selection): NodeRange | null {
  if (selection instanceof NodeSelection && selection.node.isBlock) return new NodeRange(selection.$from, selection.$to, selection.$from.depth);
  const { $from } = selection;
  let { $to } = selection;
  if (!selection.empty && $to.parentOffset === 0 && $to.pos > $from.pos) {
    const before = TextSelection.findFrom($to.doc.resolve($to.before()), -1, true);
    if (before && before.to >= $from.pos) $to = before.$to;
  }
  const [first, last] = [tableAround($from), tableAround($to)];
  if (first && last && first.start === last.start) return first;
  let range = $from.blockRange($to);
  while (range && range.depth > 0 && standsForWhole(range.parent, range.startIndex)) range = new NodeRange($from, $to, range.depth - 1);
  return range;
}

/** Parts the body of a callout that is in one paragraph with its title from it, when all
 * that is selected is in the body: that paragraph is a block then, as it is on a page. */
function partBody(tr: Transaction) {
  const { $from, from, to, anchor, head } = tr.selection;
  const callout = $from.depth > 1 && $from.index(-1) === 0 ? readCallout($from.node(-1), $from.before(-1)) : null;
  if (!callout || callout.header.type.name !== "paragraph" || callout.parsed.type === "gallery" || !headerHasBody(callout)) return;
  if (from < callout.bodyFrom! || to >= callout.pos + callout.node.nodeSize || tr.selection instanceof NodeSelection) return;
  partTitle(tr, callout);
  // The break is gone, and the title's end and the paragraph's start came: one place on.
  tr.setSelection(TextSelection.create(tr.doc, anchor + 1, head + 1));
}

/** The blocks to turn, in `tr.doc`: a body line of a header, and the items of a list that
 * is only partly selected, have been parted from the rest by then. */
function chosen(tr: Transaction): Blocks | null {
  partBody(tr);
  const range = selectedRange(tr.selection);
  if (!range) return null;
  // A list at an end of the selection is in it only from, or to, the item that end is in.
  if (range.endIndex - range.startIndex > 1 && tr.selection instanceof TextSelection) {
    const { $from, $to } = tr.selection;
    const inList = ($pos: ResolvedPos) => ($pos.depth > range.depth + 1 && isList($pos.node(range.depth + 1)) ? $pos.index(range.depth + 1) : null);
    const [first, last] = [inList($from), inList($to)];
    /** Parts a list before its `index`th item, whose number stays. */
    const part = (list: ProseNode, at: number, index: number) => tr.split(at, 1, [{ type: list.type, attrs: "order" in list.attrs ? { ...list.attrs, order: (list.attrs.order as number) + index } : list.attrs }]);
    if (last !== null && last < $to.node(range.depth + 1).childCount - 1) part($to.node(range.depth + 1), $to.after(range.depth + 2), last + 1);
    if (first) part($from.node(range.depth + 1), $from.before(range.depth + 2), first);
    if (first !== null || last !== null) {
      const again = selectedRange(tr.selection);
      return again && blocksOf(again);
    }
  }
  return blocksOf(range);
}

// ---------------------------------------------------------------------------
// Lines

interface Line {
  /** What the line was in: a paragraph, a heading, a title, code. */
  node: ProseNode;
  content: Fragment;
  /** What stands under it, in its item or its block. */
  under: readonly ProseNode[];
  item?: ProseNode;
}

/** A block out of a box: without what it remembers of its title. */
function plain(node: ProseNode): ProseNode {
  if (node.type.name !== "paragraph" || !(node.attrs.below || node.attrs.tight || node.attrs.spare)) return node;
  const clean = node.type.create({ ...node.attrs, below: false, tight: false, spare: false }, node.content);
  const before = was.get(node);
  if (before) was.set(clean, before);
  return clean;
}

/** A callout's title as a block, and the blocks of its body, as they stand on a page of
 * their own. A body line in the header is a paragraph. */
export function unboxed(callout: Callout): { title: ProseNode | null; body: ProseNode[] } {
  const { header, markerPos } = callout;
  const { paragraph } = header.type.schema.nodes;
  const cut = (from: number, to: number) => header.content.cut(from - markerPos, to - markerPos);
  const body = writtenBody(callout).map(({ node }) => plain(node));
  if (headerHasBody(callout)) body.unshift(paragraph.create(null, cut(callout.bodyFrom!, callout.headerEnd)));
  if (!hasTitle(callout)) return { title: null, body };
  const content = cut(titleStart(callout), callout.titleTo);
  const before = was.get(header);
  return { title: before?.content.eq(content) ? before : paragraph.create(null, content), body };
}

/** The lines of a block, or null when it isn't made of any. */
function linesIn(node: ProseNode): Line[] | null {
  const { nodes, text } = node.type.schema as Schema & { text: (text: string) => ProseNode };
  switch (node.type.name) {
    case "paragraph":
      return isSource(node) ? null : [{ node, content: node.content, under: [] }];
    case "heading":
      return [{ node, content: node.content, under: [] }];
    case "bullet_list":
    case "ordered_list":
      return together(node.children);
    case "list_item": {
      const [first, ...under] = node.children;
      if (isSource(first)) return null;
      return [{ node: first, content: first.content, under, item: node }];
    }
    case "code_block": {
      // (One of spaces is an empty one: Markdown has no such line of text.)
      return node.textContent.split("\n").map((line) => {
        const made = nodes.paragraph.create(null, line.trim() === "" ? null : text.call(node.type.schema, line));
        return { node: made, content: made.content, under: [] };
      });
    }
    case "blockquote": {
      const callout = readCallout(node, 0);
      if (!callout) return together(node.children);
      if (callout.parsed.type === "columns" || callout.parsed.type === "col" || callout.parsed.type === "gallery") return null;
      const { title, body } = unboxed(callout);
      return title ? [{ node: title, content: title.content, under: body }] : together(body);
    }
    default:
      return null;
  }
}

/** The lines of blocks one after another; null when one of them isn't made of any.
 * `intoList`: what was under an item goes under one again. */
function together(nodes: readonly ProseNode[], intoList = false): Line[] | null {
  const lines: Line[] = [];
  for (const node of nodes) {
    const last = lines.at(-1);
    if (last && intoList && wasUnder.has(node)) lines[lines.length - 1] = { ...last, under: [...last.under, node] };
    else {
      const own = linesIn(node);
      if (!own) return null;
      lines.push(...own);
    }
  }
  return lines;
}

/** Without the empty ones, unless there is nothing else. In code those between two others
 * are lines of it. */
const written = (lines: Line[], kind: Kind) => {
  const isFull = ({ content, under }: Line) => content.size > 0 || under.length > 0;
  const full = kind === "code" ? lines.slice(Math.max(lines.findIndex(isFull), 0), lines.map(isFull).lastIndexOf(true) + 1) : lines.filter(isFull);
  return full.length > 0 ? full : lines.slice(0, 1);
};

// ---------------------------------------------------------------------------
// The new blocks

/** A line's text for a heading, which is one line in the file. */
function onOneLine(content: Fragment, schema: Schema): Fragment {
  const parts: ProseNode[] = [];
  content.forEach((child) => parts.push(child.type.name === "hardbreak" ? schema.text(" ", child.marks) : child));
  return Fragment.fromArray(parts);
}

/** The block a line was before, when it says what the line says now. */
function before(line: Line, name: string): ProseNode | null {
  const node = was.get(line.node);
  return node?.type.name === name && (name === "list_item" || onOneLine(node.content, node.type.schema).eq(onOneLine(line.content, node.type.schema))) ? node : null;
}

const under = (line: Line): readonly ProseNode[] => {
  if (line.item) later(() => line.under.forEach((node) => wasUnder.add(node)));
  return line.under;
};

function asText(line: Line): ProseNode[] {
  const { paragraph } = line.node.type.schema.nodes;
  let text = line.node;
  if (text.type !== paragraph) {
    text = before(line, "paragraph") ?? paragraph.create(null, line.content);
    const [made, from] = [text, line.node];
    later(() => was.set(made, from));
  }
  const { item } = line;
  if (item) later(() => was.set(text, item));
  return [text, ...under(line)];
}

function asHeading(line: Line, level: number): ProseNode[] {
  const { schema } = line.node.type;
  const { heading } = schema.nodes;
  if (line.node.type === heading && line.node.attrs.level === level) return [line.node, ...under(line)];
  const old = before(line, "heading");
  const made = old?.attrs.level === level ? old : heading.create({ level }, onOneLine(line.content, schema));
  if (made !== old) was.set(made, line.node);
  return [made, ...under(line)];
}

const NO_BOX = { checked: null, status: null, boxTail: null };

function asItem(line: Line, kind: "bullet" | "ordered" | "task", spread: boolean): ProseNode {
  const { list_item, paragraph } = line.node.type.schema.nodes;
  const old = line.item ?? before(line, "list_item");
  const first = line.node.type === paragraph ? line.node : (before(line, "paragraph") ?? paragraph.create(null, line.content));
  if (first !== line.node) was.set(first, line.node);
  const known = (attrs: Record<string, unknown>) => Object.fromEntries(Object.entries(attrs).filter(([name]) => name in list_item.spec.attrs!));
  // (The box a task had, also when it was an item without one meanwhile.)
  const box = old && (old.attrs.checked != null ? old : was.get(old));
  const task = box?.attrs.checked != null ? { checked: box.attrs.checked, status: box.attrs.status, boxTail: box.attrs.boxTail } : { checked: false };
  const item = list_item.create(
    { ...old?.attrs, spread: (old?.attrs.spread as boolean | undefined) ?? spread, ...known(kind === "task" ? task : NO_BOX), listType: "bullet", label: "•" },
    [first, ...line.under],
  );
  if (box) was.set(item, box);
  return item;
}

/** The text of lines for a code block; null when code can't hold it all. */
function asCode(lines: Line[], schema: Schema): ProseNode | null {
  const texts: string[] = [];
  for (const { content, under } of lines) {
    let text = "";
    let fits = under.length === 0;
    content.forEach((child) => {
      // A typed address is a link that says no more than its text.
      const says = child.marks.every((mark) => mark.type.name === "link" && String(mark.attrs.href).replace(/^mailto:/, "") === child.text);
      if (child.type.name === "hardbreak") text += "\n";
      else if (child.isText && says) text += child.text;
      else fits = false;
    });
    if (!fits) return null;
    texts.push(text);
  }
  const text = texts.join("\n");
  return schema.nodes.code_block.create(null, text ? schema.text(text) : null);
}

/** What a new box is written as (as `/` makes them, callouts/authoring.ts). */
const MARKERS = { card: "[!card]+", toggle: "[!toggle]-", block: "[!block|amber]" };

/** The blocks that go into a box (items of a list from number `order` on): those of one box for another, else the blocks themselves. */
function contents(nodes: readonly ProseNode[], parent: ProseNode, order: number): ProseNode[] {
  const [only] = nodes;
  if (nodes.length === 1 && only.type.name === "blockquote") {
    const callout = readCallout(only, 0);
    if (!callout) return [...only.children];
    if (callout.parsed.type !== "columns" && callout.parsed.type !== "gallery") {
      const { title, body } = unboxed(callout);
      return title ? [title, ...body] : body;
    }
  }
  // Items in a list of their own, with the numbers they had.
  return only.type.name === "list_item" ? [listOf(parent.type, "order" in parent.attrs ? { ...parent.attrs, order } : parent.attrs, nodes)] : [...nodes];
}

/** A block whose first line can be a title. */
const canBeTitle = (node: ProseNode | undefined): node is ProseNode => node !== undefined && ((node.type.name === "paragraph" && !isSource(node)) || node.type.name === "heading");

function asBox(kind: "quote" | "card" | "toggle" | "block", blocks: ProseNode[], schema: Schema): ProseNode {
  const { blockquote, paragraph, verbatim } = schema.nodes;
  if (kind === "quote") return blockquote.create(null, blocks.length > 0 ? blocks.map(plain) : paragraph.create());
  const marker = (tight: boolean) => verbatim.create({ kind: "callout", source: MARKERS[kind], tight });
  const body = blocks.map(plain);
  const below = (node: ProseNode | undefined) => {
    if (node?.type !== paragraph) return node ? [node] : [];
    const line = paragraph.create({ ...node.attrs, below: true }, node.content);
    was.set(line, was.get(node) ?? node);
    return [line];
  };
  if (kind === "block") {
    const [first, ...rest] = body;
    return blockquote.create(null, [paragraph.create(null, marker(true)), ...below(first), ...rest]);
  }
  const first = canBeTitle(body[0]) ? body.shift()! : null;
  // A title is one line: what follows a line break in the first block is the body's.
  let end = first?.content.size ?? 0;
  first?.forEach((child, offset) => void (child.type.name === "hardbreak" && offset < end && (end = offset)));
  const title = first?.content.cut(0, end) ?? Fragment.empty;
  if (first && end < first.content.size) body.unshift(paragraph.create(null, first.content.cut(end + 1)));
  const [next, ...rest] = body;
  const header = paragraph.create(null, Fragment.from([marker(true), schema.text(" ")]).append(title));
  if (first && end === first.content.size) was.set(header, first);
  return blockquote.create(null, [header, ...below(next), ...rest]);
}

// ---------------------------------------------------------------------------
// The change

/** A place in the text of `[from, to)`, counted in letters, with one between two blocks: it
 * is the same before and after, whatever the blocks are. Null when there is no text. */
function letters(doc: ProseNode, from: number, to: number): { at: (pos: number) => number; pos: (count: number) => number } | null {
  const lines: { start: number; from: number; size: number }[] = [];
  let count = 0;
  doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (!node.isTextblock) return true;
    const callout = index === 0 && isMarker(node.firstChild) && parent ? readCallout(parent, pos - 1) : null;
    // (An empty title made just now isn't one of the lines there were.)
    if (callout && !hasTitle(callout) && !headerHasBody(callout)) return false;
    const skip = callout ? (hasTitle(callout) ? titleStart(callout) : callout.bodyFrom!) - pos - 1 : 0;
    const size = node.content.size - skip;
    lines.push({ start: pos + 1 + skip, from: count, size });
    count += size + 1;
    return false;
  });
  if (lines.length === 0) return null;
  /** The last line that starts at or before a place. */
  const line = (starts: (line: (typeof lines)[number]) => number, place: number) => lines.reduce((last, each) => (starts(each) <= place ? each : last));
  return {
    at: (pos) => {
      const { start, from, size } = line((each) => each.start, pos);
      return from + Math.min(Math.max(pos - start, 0), size);
    },
    pos: (count) => {
      const { start, from, size } = line((each) => each.from, count);
      return start + Math.min(count - from, size);
    },
  };
}

/** Blocks that were turned, or were made by it. */
const known = new WeakSet<ProseNode>();

/** The blocks `nodes` were made of, when they were of this kind and nothing was typed in them since. */
function backTo(kind: Kind, nodes: readonly ProseNode[]): readonly ProseNode[] | null {
  for (let step = cameFrom.get(nodes[0]); step; step = cameFrom.get(nodes[0])) {
    if (step.made.length !== nodes.length || !step.made.every((node, i) => node === nodes[i])) return null;
    if (step.kind === kind) return step.of;
    nodes = step.of;
  }
  return null;
}

/** A list of `items`, with the bullets or numbers they have in it. */
function listOf(type: ProseNode["type"], attrs: Record<string, unknown>, items: readonly ProseNode[]): ProseNode {
  const ordered = type.name === "ordered_list";
  const first = (attrs.order as number | undefined) ?? 1;
  return type.create(
    attrs,
    items.map((item, i) => {
      const [listType, label] = [ordered ? "ordered" : "bullet", ordered ? `${first + i}.` : "•"];
      return item.attrs.listType === listType && item.attrs.label === label ? item : item.type.create({ ...item.attrs, listType, label }, item.content);
    }),
  );
}

/** The new blocks for `nodes` of `parent`, or null when the kind can't hold them. */
function made(kind: Kind, nodes: readonly ProseNode[], parent: ProseNode, order: number, schema: Schema): ProseNode[] | null {
  const old = backTo(kind, nodes);
  if (old) return old[0].type.name === "list_item" ? [listOf(schema.nodes[kind === "ordered" ? "ordered_list" : "bullet_list"], { spread: old[0].attrs.spread }, old)] : [...old];
  if (kind === "quote" || kind === "card" || kind === "toggle" || kind === "block") {
    return [asBox(kind, contents(nodes, parent, order), schema)];
  }
  if (kind === "text") {
    // Out of a box everything comes as it is; what stands on its own must be text.
    const result: ProseNode[] = [];
    for (const node of nodes) {
      const box = node.type.name === "blockquote" ? contents([node], parent, order) : null;
      if (box && box[0] !== node) result.push(...box);
      else {
        const lines = together([node]);
        if (!lines) return null;
        result.push(...lines.flatMap(asText));
      }
    }
    return result.length > 0 ? result : [schema.nodes.paragraph.create()];
  }
  const lines = together(nodes, kind === "bullet" || kind === "ordered" || kind === "task");
  if (!lines) return null;
  const all = written(lines.length > 0 ? lines : [{ node: schema.nodes.paragraph.create(), content: Fragment.empty, under: [] }], kind);
  if (kind === "code") {
    const code = asCode(all, schema);
    return code && [code];
  }
  if (kind === "bullet" || kind === "ordered" || kind === "task") {
    const spread = (nodes.find(isList)?.attrs.spread as boolean | undefined) ?? false;
    const list = schema.nodes[kind === "ordered" ? "ordered_list" : "bullet_list"];
    return [listOf(list, { spread }, all.map((line) => asItem(line, kind, spread)))];
  }
  return all.flatMap((line) => asHeading(line, level(kind)!));
}

/** Whether a list takes in items of a kind: the same marks, boxes or none. */
const takes = (list: ProseNode | null | undefined, kind: Kind): list is ProseNode => list != null && isList(list) && kindOf(list) === kind;

/**
 * The selected blocks turned into `kind`, as a part of `tr`, with the caret in the same
 * place of the text; null when they can't be, or are that already (`tr` is no good
 * then).
 */
export function turned(tr: Transaction, kind: Kind): Transaction | null {
  const { schema } = tr.doc.type;
  const blocks = chosen(tr);
  if (!blocks) return null;
  const { parent, nodes } = blocks;
  if (nodes.every((node) => kindOf(node, parent) === kind)) return null;
  const box = nodes.length === 1 && ["card", "toggle", "block"].includes(kind) ? readCallout(nodes[0], blocks.from) : null;
  if (box && !["columns", "col", "gallery"].includes(box.parsed.type)) {
    // One box for another: only its name changes. Its colour and sign stay, and whether it is closed.
    return tr.setNodeAttribute(box.markerPos, "source", withType(box.marker.attrs.source as string, kind)).scrollIntoView();
  }
  notes = [];
  const index = tr.doc.resolve(blocks.from).index();
  const order = ((parent.attrs.order as number | undefined) ?? 1) + index;
  const result = made(kind, nodes, parent, order, schema);
  if (!result) return null;
  const { selection } = tr;
  const whole = selection instanceof NodeSelection;
  const places = whole ? null : letters(tr.doc, blocks.from, blocks.to);
  const [anchor, head] = places ? [places.at(selection.anchor), places.at(selection.head)] : [0, 0];

  let { from, to } = blocks;
  let put = result;
  /** The new blocks, as they stand in the page. */
  let fresh: readonly ProseNode[] = result;
  if (isList(parent) && isList(result[0]) && (result[0].type === parent.type)) {
    // Items that stay in their list.
    put = [...listOf(parent.type, "order" in parent.attrs ? { order } : {}, result[0].children).children];
    fresh = put;
  } else {
    if (isList(parent)) {
      // Out of the list: what is before and after them are lists of their own.
      const $from = tr.doc.resolve(from);
      const list = (items: ProseNode[], order: number) => (items.length > 0 ? [listOf(parent.type, "order" in parent.attrs ? { ...parent.attrs, order } : parent.attrs, items)] : []);
      // In a box they are a list still, and are counted.
      const counted = result[0].type.name === "blockquote" ? nodes.length : 0;
      put = [...list(parent.children.slice(0, index), order - index), ...result, ...list(parent.children.slice(index + nodes.length), order + counted)];
      [from, to] = [$from.before(), $from.after()];
    }
    // A list of that kind right beside it takes the items in.
    const list = put.findIndex((node) => node === result[0] && isList(node));
    if (list >= 0) {
      const [above, below] = [list > 0 ? put[list - 1] : tr.doc.resolve(from).nodeBefore, list < put.length - 1 ? put[list + 1] : tr.doc.resolve(to).nodeAfter];
      const [joinsAbove, joinsBelow] = [takes(above, kind), takes(below, kind)];
      const first = joinsAbove ? above! : put[list];
      const items = [...(joinsAbove ? above!.children : []), ...put[list].children, ...(joinsBelow ? below!.children : [])];
      if (joinsAbove && list === 0) from -= above!.nodeSize;
      if (joinsBelow && list === put.length - 1) to += below!.nodeSize;
      if (joinsAbove || joinsBelow) put = [...put.slice(0, joinsAbove ? Math.max(list - 1, 0) : list), listOf(first.type, first.attrs, items), ...put.slice(joinsBelow ? list + 2 : list + 1)];
    }
  }
  const $from = tr.doc.resolve(from);
  if (!$from.parent.canReplace($from.index(), tr.doc.resolve(to).index(), Fragment.fromArray(put))) return null;
  // (Of one kind only: a mix has no kind to be turned back to. Nor has a list that others took in.)
  const kinds = new Set(nodes.map((node) => kindOf(node, parent)));
  const [once] = kinds;
  later(() => {
    // (What came back itself knows already, from when it was made: the ways back only go back.)
    if (kinds.size === 1 && once && fresh.every((node) => put.includes(node))) for (const node of fresh) if (!known.has(node)) cameFrom.set(node, { made: fresh, of: nodes, kind: once });
    for (const node of [...nodes, ...fresh]) known.add(node);
  });
  const before = places && letters(tr.doc, from, to);
  const moved = before && places ? before.at(selection.from) - places.at(selection.from) : 0;
  tr.replaceWith(from, to, put);
  const end = from + put.reduce((size, node) => size + node.nodeSize, 0);
  const after = letters(tr.doc, from, end);
  const emptyTitle = put.length === 1 ? readCallout(put[0], from) : null;
  if (emptyTitle && !hasTitle(emptyTitle) && !isUntitled(emptyTitle) && kindOf(put[0]) !== kindOf(nodes[0])) {
    // It waits for its title.
    tr.setSelection(TextSelection.create(tr.doc, emptyTitle.titleTo));
  } else if (whole) {
    const at = put.length === 1 ? from : null;
    if (at !== null && NodeSelection.isSelectable(put[0])) tr.setSelection(NodeSelection.create(tr.doc, at));
    else if (after) tr.setSelection(TextSelection.create(tr.doc, after.pos(0), after.pos(Infinity)));
  } else if (after) {
    tr.setSelection(TextSelection.between(tr.doc.resolve(after.pos(anchor + moved)), tr.doc.resolve(after.pos(head + moved))));
  }
  if (!asking) notes.forEach((note) => note());
  return tr.scrollIntoView();
}

/** While a menu asks what the blocks could be: nothing is remembered of it. */
let asking = false;

/** What the selected blocks are now, when they are all one kind; and the kinds they can be turned into. */
export function kindsFor(state: EditorState): { now: Kind | null; into: Kind[] } {
  const tr = state.tr;
  const blocks = chosen(tr);
  if (!blocks || blocks.nodes.length === 0) return { now: null, into: [] };
  const kinds = new Set(blocks.nodes.map((node) => kindOf(node, blocks.parent)));
  const now = kinds.size === 1 ? [...kinds][0] : null;
  asking = true;
  try {
    return { now, into: KINDS.filter((kind) => kind === now || turned(state.tr, kind) !== null) };
  } finally {
    asking = false;
  }
}

/** Takes the selected blocks away. */
export function withoutBlocks(state: EditorState): Transaction | null {
  const tr = state.tr;
  const blocks = chosen(tr);
  if (!blocks) return null;
  const { parent, from, to, nodes } = blocks;
  const $from = tr.doc.resolve(from);
  // The last item takes its list along.
  const all = nodes.length === parent.childCount && isList(parent);
  // (A photo grid goes with its photos; the words in it stay.)
  const words = nodes.flatMap((node) => {
    const grid = gridOf(node);
    return grid ? wordsOf(grid) : [];
  });
  if (words.length > 0) return tr.replaceWith(from, to, words).setSelection(TextSelection.near(tr.doc.resolve(from), 1)).scrollIntoView();
  tr.delete(all ? $from.before() : from, all ? $from.after() : to);
  const at = Math.min(all ? $from.before() : from, tr.doc.content.size);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(at), -1)).scrollIntoView();
}

/** Whether nothing but an empty line is where the caret is (Crepe's own `/` menu is for that). */
export const onEmptyLine = ({ selection }: EditorState): boolean => selection.empty && isEmptyLine(selection.$from.parent);
