// Task statuses kept exactly as written (gap 24).
//
// GFM knows `- [ ]` and `- [x]`, and reads `[X]` as `[x]`. In Obsidian a
// task's box holds any character: FORMAT.md has `[/]` in progress and `[-]`
// cancelled, and plugins use `[>]`, `[!]`, `[?]` and others. remark read
// those as text, so a save wrote `\[/]`, and `[X]` came back as `[x]`.
//
// Here a list item is a task when its first paragraph starts with a bare
// `[`, one character and `]`, then a space, a tab or a line break and more
// text (GFM's rule, any character instead of ` ` and `x`), or nothing more
// (`- [ ]`, an empty task: Obsidian shows a box there, GFM doesn't). The
// character is the task's `status`: `listItem.status` in the remark tree,
// the list item's `status` attribute in the editor, next to Milkdown's
// `checked`. On save the box is written back as `[status] `, as raw text
// before the item's first paragraph, so nothing in it is escaped. Where the
// file had something else after the box, it is kept (`boxTail`):
// - an empty task is written `[status]` and what followed the box on its
//   line (a trailing space, ` <br />`), or nothing for a new one; not with
//   Milkdown's `<br />` for an empty paragraph;
// - a task whose text starts on the next line keeps that line break, and
//   the spaces or tab before it (`- [X] ⏎  text`); one with a tab after the
//   box keeps the tab. Both readers here count `- [/]⏎  text` as a task
//   (the comparator's too); Obsidian may not, and with the bytes kept it
//   reads the file as before.
// - `checked`, which Crepe's checkbox shows and toggles, is true for `x`,
//   `X` and `-` (they close a task) and false for the rest (they leave it
//   open). A click makes an open task done (`[x]`) and a closed one a todo
//   (`[ ]`); the status no longer matches then and is dropped
//   (taskStatusFollowsCheckbox).
// - a task of a numbered list (`4. [ ] `) shows its number before its words: the box
//   stands in the number's place, and the page didn't say what the file does (tester 4,
//   finding 8);
// - `[/]` and `[-]` are shown as in progress and cancelled, other
//   characters in a neutral box (taskStatusDisplay; styles.css). Choosing
//   a status from a menu is later work.
// - Typing `[c] ` at the start of a list item makes the same task, and so does
//   `[] `. On a line of text `[] `, `[ ] ` and `[x] ` start a list with one, or
//   go on with the list right above (typedBox).
// - Enter in a task starts a fresh todo, `[ ]`, as in Obsidian
//   (freshTaskOnEnter); Milkdown's split would copy the box.

import { commandsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { splitListItemCommand } from "@milkdown/kit/preset/commonmark";
import { extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { InputRule } from "@milkdown/kit/prose/inputrules";
import { Plugin, PluginKey, type Transaction } from "@milkdown/kit/prose/state";
import { canJoin } from "@milkdown/kit/prose/transform";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $inputRule, $prose, $useKeymap } from "@milkdown/kit/utils";
import { isBlankLine } from "./emptyBlocks";
import { inlineRun, referenceDecoder, replaceUnits, type MdNode } from "./inline";
import type { RemarkStep, Syntax } from "./types";
import { verbatim } from "./verbatim";

/** Whether a status closes a task (shown checked): done or cancelled. */
export const isClosed = (status: string) => status === "x" || status === "X" || status === "-";

// A bare `[`, one character, `]`, and whitespace with more after it or the
// end of the paragraph (the run's text never ends in whitespace). U+FFFC
// stands for anything that isn't a bare character.
const BOX = /^\[([^\n￼])\](?:[ \t\n]|$)/u;

// A list item's marker and the whitespace up to its first content, which
// may start on the next line (after that line's indent or quote prefix).
const ITEM_MARKER = /(?:[*+-]|[0-9]{1,9}[.)])[ \t]*(?:\n[ \t>]*)?/y;

/**
 * Where the box GFM already read (`[ ]`, `[x]`, `[X]`) starts in the
 * source: GFM's check is the item's first content, right after its marker.
 * (The first paragraph doesn't say: GFM moves its start past the space
 * after `]` when text follows, and past the line break when the text is on
 * the next line; and its first child may have no position, a URL GFM found
 * in the text.)
 */
function gfmBox(source: string, item: MdNode): number | null {
  const start = item.position?.start.offset;
  if (start === undefined) return null;
  ITEM_MARKER.lastIndex = start;
  const marker = ITEM_MARKER.exec(source);
  const at = start + (marker?.[0].length ?? 0);
  return marker && source[at] === "[" && source[at + 2] === "]" ? at : null;
}

// Milkdown reads a paragraph that holds only a `<br>` as an empty one.
const isEmptyLine = (children: MdNode[]) =>
  children.length === 0 ||
  (children.length === 1 && children[0].type === "html" && /^<br\s*\/?\s*>$/i.test(children[0].value?.trim() ?? ""));

// What a task with text keeps after its box (written back as it is): a tab,
// or a line break with the spaces, tab or backslash before it. The next
// line's indent or quote prefix is the serializer's.
const SEPARATOR = /^(?:\t$|(?:[ \t]*|\\)\n)/;

/**
 * Keeps what follows a task's box in the file (from `boxEnd` on) where a
 * save wouldn't write it as it was (see the top of the file). An empty task
 * keeps the rest of its paragraph; a `<br>` on the next line (GFM's box
 * needs something after it) goes on the box's line. A task with text
 * (starting at `textStart`) keeps a SEPARATOR.
 */
function keepBoxTail(item: MdNode, head: MdNode, source: string, boxEnd: number, textStart: number | undefined) {
  const end = head.position?.end.offset;
  const children = head.children ?? [];
  if (end === undefined) return;
  if (isEmptyLine(children)) {
    const tail = source.slice(boxEnd, end);
    item.boxTail = tail.includes("\n") && children.length ? ` ${children[0].value!.trim()}` : tail;
  } else if (textStart !== undefined) {
    const separator = SEPARATOR.exec(source.slice(boxEnd, textStart))?.[0];
    if (separator) item.boxTail = separator;
  }
}

/** What is written after a task's box: its `boxTail` where it still fits, else a space (or nothing when it is empty). */
function afterBox(tail: string | null, empty: boolean): string {
  if (empty) return tail && !tail.includes("\n") ? tail : "";
  return tail && SEPARATOR.exec(tail)?.[0] === tail ? tail : " ";
}

/** Reads every task's status into `listItem.status` (and sets `checked` for the boxes GFM doesn't know). */
export const remarkTaskStatus: RemarkStep = function () {
  const decode = referenceDecoder(this);
  return (tree: MdNode, file: { value?: unknown }) => {
    if (typeof file.value !== "string") return;
    const source = file.value;
    const walk = (node: MdNode, ancestors: MdNode[]) => {
      const inner = [...ancestors, node];
      node.children?.forEach((child) => walk(child, inner));
      const head = node.children?.[0];
      if (node.type !== "listItem" || head?.type !== "paragraph") return;
      if (typeof node.checked === "boolean") {
        const at = gfmBox(source, node);
        if (at !== null) {
          node.status = source[at + 1];
          // GFM took the whitespace after the box out of the first text node
          // and moved the paragraph's start with it.
          const textStart = head.children?.[0]?.position?.start.offset ?? head.position?.start.offset;
          keepBoxTail(node, head, source, at + 3, textStart);
        }
        return;
      }
      const run = inlineRun(source, head, inner, decode);
      const box = run && BOX.exec(run.text);
      if (!run || !box) return;
      // The box and the one whitespace character after it (if any), as GFM takes it.
      const marker: MdNode = { type: "taskMarker" };
      if (!replaceUnits(run, 0, box[0].length, marker)) return;
      head.children = head.children!.filter((child) => child !== marker);
      const close = 1 + box[1].length;
      const status = run.units
        .slice(1, close)
        .map((u) => u.raw)
        .join("");
      Object.assign(node, { checked: isClosed(status), status });
      keepBoxTail(node, head, source, run.units[close].offset + 1, run.units[box[0].length]?.offset);
    };
    walk(tree, []);
  };
};

/** A list item's status, when it is a task and the status still matches its checkbox; else null. */
export function statusOf(node: ProseNode): string | null {
  if (node.type.name !== "list_item") return null;
  const { checked, status } = node.attrs as { checked: boolean | null; status: string | null };
  return checked != null && status != null && isClosed(status) === checked ? status : null;
}

/** The status a list item read from the DOM (copy and paste) keeps, if it is valid for its checkbox. */
function domStatus(checked: unknown, dom: HTMLElement): string | null {
  const status = dom.dataset.status;
  if (status === undefined || typeof checked !== "boolean" || !/^\S$/u.test(status)) return null;
  return isClosed(status) === checked ? status : null;
}

/**
 * A list item whose first block in the file isn't a paragraph (`- > a`,
 * `- - a`, `- ***`, a code block right after `- `; gap 54): the editor's
 * list item must start with a paragraph, so the parser puts an empty one in
 * front, and a save wrote it as Milkdown's `<br />` (`- <br />⏎  > a`), an
 * empty line in the item in Obsidian. The item remembers it (`leadingBlock`)
 * and that paragraph is left out on save while it is still empty; typed
 * into, it is written like any other.
 *
 * An item whose text was deleted looks the same, and is written the same: above
 * a nested list the `<br />` was worse than an empty line, as the HTML it starts
 * goes on to the next empty line and took the list in (the attack on saving,
 * finding 5).
 */
const startsWithBlock = (node: MdNode) => {
  const first = node.children?.[0];
  return first !== undefined && first.type !== "paragraph";
};

/** The list item the parser just made, given `leadingBlock`. */
function markLeadingBlock(state: { top(): { content: ProseNode[] } | undefined }) {
  const content = state.top()?.content;
  const item = content?.at(-1);
  if (!content || !item || item.type.name !== "list_item") return;
  content[content.length - 1] = item.type.create({ ...item.attrs, leadingBlock: true }, item.content, item.marks);
}

/** Blocks an item can start with in the file, with nothing on screen but the empty line the editor needs above them. */
const LEADING = new Set(["bullet_list", "ordered_list", "blockquote", "code_block", "hr", "heading", "table"]);

/** The list item as it is written: without an empty paragraph in front of a
 * block it can start with. */
const asWritten = (node: ProseNode) =>
  node.firstChild && node.childCount > 1 && isBlankLine(node.firstChild) && node.child(1).type.name !== "paragraph" && (node.attrs.leadingBlock || LEADING.has(node.child(1).type.name))
    ? node.type.create(node.attrs, node.content.cut(node.firstChild.nodeSize), node.marks)
    : node;

/** Adds `status` and `boxTail` to the list item schema (after GFM's `checked`), and `leadingBlock`. */
const listItemWithStatus = (ctx: Ctx) => {
  ctx.update(extendListItemSchemaForTask.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: {
        ...base.attrs,
        status: { default: null, validate: "string|null" },
        boxTail: { default: null, validate: "string|null" },
        leadingBlock: { default: false, validate: "boolean" },
      },
      // Copy and paste inside the editor goes through the DOM: keep the status there too.
      toDOM: (node) => {
        const spec = base.toDOM!(node) as unknown as [string, Record<string, unknown>, ...unknown[]];
        const status = statusOf(node);
        if (status === null) return spec as never;
        const [tag, attrs, ...rest] = spec;
        return [tag, { ...attrs, "data-status": status }, ...rest] as never;
      },
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const attrs = rule.getAttrs ? rule.getAttrs(dom) : {};
          if (attrs === false || attrs === null) return attrs;
          return { ...attrs, status: domStatus(attrs.checked, dom) };
        },
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          const status = node.status;
          if (typeof status !== "string" || typeof node.checked !== "boolean") {
            base.parseMarkdown.runner(state, node, type);
            if (startsWithBlock(node)) markLeadingBlock(state);
            return;
          }
          // As GFM's runner for a task, plus the status.
          const label = node.label != null ? `${node.label as string}.` : "•";
          const listType = node.label != null ? "ordered" : "bullet";
          const spread = node.spread ?? true;
          const boxTail = typeof node.boxTail === "string" ? node.boxTail : null;
          state.openNode(type, { label, listType, spread, checked: node.checked, status, boxTail });
          state.next(node.children);
          state.closeNode();
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          const checked = node.attrs.checked as boolean | null;
          if (checked == null) {
            base.toMarkdown.runner(state, asWritten(node));
            return;
          }
          // A plain list item with the box as raw text before its first
          // paragraph (GFM's writer only knows `[ ]` and `[x]`). Like
          // GFM, an item that doesn't start with a paragraph loses its box.
          state.openNode("listItem", undefined, { spread: node.attrs.spread });
          state.next(node.content);
          const head = state.top()?.children?.[0];
          if (head?.type === "paragraph") {
            const box = `[${statusOf(node) ?? (checked ? "x" : " ")}]`;
            const empty = node.firstChild?.content.size === 0;
            const marker = verbatim("task", box + afterBox(node.attrs.boxTail as string | null, empty));
            // An empty paragraph is written as Milkdown's `<br />`; an empty task needs none.
            head.children = empty ? [marker] : [marker, ...(head.children ?? [])];
          }
          state.closeNode();
        },
      },
    };
  });
};

/**
 * A status that no longer matches its checkbox (Crepe's click toggles only
 * `checked`) or belongs to an item that is no longer a task is dropped:
 * the box is then written from `checked` (`[x]` or `[ ]`).
 */
export const taskStatusFollowsCheckbox = $prose(
  () =>
    new Plugin({
      key: new PluginKey("task-status-follows-checkbox"),
      appendTransaction: (transactions, _old, state) => {
        if (!transactions.some((tr) => tr.docChanged)) return null;
        const tr = state.tr;
        state.doc.descendants((node, pos) => {
          if (node.type.name === "list_item" && node.attrs.status != null && statusOf(node) === null) {
            tr.setNodeAttribute(pos, "status", null);
          }
          return !node.isTextblock;
        });
        return tr.docChanged ? tr : null;
      },
    }),
);

/** CSS string for one character, escaped so any character is safe. */
const cssString = (ch: string) => `"\\${ch.codePointAt(0)!.toString(16)} "`;

const SHOWN: Record<string, string> = { "/": "task-in-progress", "-": "task-cancelled" };

function statusDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos, parent, index) => {
    const status = statusOf(node);
    if (node.type.name === "list_item" && node.attrs.checked != null && parent?.type.name === "ordered_list") {
      const number = `${((parent.attrs.order as number | undefined) ?? 1) + index}.`;
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "task-numbered", style: `--task-number: "${number}\\a0"` }));
    }
    if (status !== null && !/^[ xX]$/.test(status)) {
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          "data-task": status,
          class: SHOWN[status] ?? "task-other",
          style: `--task-status: ${cssString(status)}`,
        }),
      );
    }
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, decorations);
}

/** Marks tasks with a status other than todo or done (`data-task`, a class) for styles.css. */
export const taskStatusDisplay = $prose(() => {
  const key = new PluginKey<DecorationSet>("task-status-display");
  return new Plugin({
    key,
    state: {
      init: (_, state) => statusDecorations(state.doc),
      apply: (tr, set) => (tr.docChanged ? statusDecorations(tr.doc) : set),
    },
    props: { decorations: (state) => key.getState(state) },
  });
});

/**
 * Typing `[c] ` at the start of a list item's first paragraph makes it a
 * task with status `c`. GFM's own rule, registered earlier, takes `[ ] `
 * and `[x] `.
 */
export const typedTaskStatus = $inputRule(
  () =>
    new InputRule(
      /^\[(\S)\]\s$/u,
      (state, match, start, end) => {
        const $start = state.doc.resolve(start);
        if ($start.depth < 2 || $start.index(-1) !== 0) return null;
        const item = $start.node(-1);
        if (item.type.name !== "list_item" || item.attrs.checked != null) return null;
        // (`[A] ` with a link, or words of any other kind, in the brackets is what it says.)
        let plain = true;
        state.doc.nodesBetween(start, end, (node) => void (node.isText && node.marks.length > 0 && (plain = false)));
        if (!plain) return null;
        const status = match[1];
        return state.tr
          .deleteRange(start, end)
          .setNodeMarkup($start.before(-1), undefined, { ...item.attrs, checked: isClosed(status), status });
      },
      { inCodeMark: false },
    ),
);

/**
 * `[] `, `[ ] ` or `[x] ` typed at the start of a line of text makes it a task
 * (tester 1, finding 16: it stayed text, saved `\[ ]`): in the bullet list right
 * above it when there is one, as a typed `- ` does. In a list item, where GFM's
 * and typedTaskStatus's rules take the others, `[] ` makes the item one.
 */
export const typedBox = $inputRule(
  () =>
    new InputRule(
      /^\[([ xX]?)\]\s$/,
      (state, match, start, end) => {
        const $start = state.doc.resolve(start);
        if ($start.parent.type.name !== "paragraph") return null;
        const [checked, status] = [/x/i.test(match[1]), match[1] === "X" ? "X" : null];
        const item = $start.depth > 1 ? $start.node(-1) : null;
        if (item?.type.name === "list_item") {
          if (match[1] || $start.index(-1) !== 0 || item.attrs.checked != null) return null;
          return state.tr.delete(start, end).setNodeMarkup($start.before(-1), undefined, { ...item.attrs, checked: false, status: " " });
        }
        const { bullet_list: list, list_item: listItem } = state.schema.nodes;
        const tr = state.tr.delete(start, end);
        const line = tr.doc.resolve(start);
        const range = line.blockRange();
        if (!range || !line.node(-1).canReplaceWith(line.index(-1), line.indexAfter(-1), list)) return null;
        tr.wrap(range, [{ type: list }, { type: listItem, attrs: { label: "•", listType: "bullet", checked, status } }]);
        const at = range.start;
        if (tr.doc.resolve(at).nodeBefore?.type === list && canJoin(tr.doc, at)) tr.join(at);
        return tr;
      },
      { inCodeMark: false },
    ),
);

/**
 * After a list item was split, the item with the new line becomes a todo:
 * the lower one, or the upper one when only that is empty (Enter at the
 * start of a task's text moves the task down as it is).
 */
function freshNewLine(tr: Transaction): Transaction {
  // The split leaves the caret in the lower item.
  const $at = tr.selection.$from;
  if ($at.depth < 3 || $at.node(-1).type.name !== "list_item" || $at.index(-2) === 0) return tr;
  const lower = $at.node(-1);
  const upper = $at.node(-2).child($at.index(-2) - 1);
  const lowerAt = $at.before(-1);
  const upperOnly = upper.firstChild?.content.size === 0 && lower.firstChild?.content.size !== 0;
  const [item, at] = upperOnly ? [upper, lowerAt - upper.nodeSize] : [lower, lowerAt];
  if (item.attrs.checked == null) return tr;
  return tr.setNodeMarkup(at, undefined, { ...item.attrs, checked: false, status: null, boxTail: null });
}

/** Enter in a task: Milkdown's list item split, with a fresh todo on the new line. */
export const freshTaskOnEnter = $useKeymap("freshTaskKeymap", {
  FreshTask: {
    shortcuts: "Enter",
    // Ahead of the list item keymap (50), which would split with a copy of the box.
    priority: 60,
    command: (ctx) => (state, dispatch, view) => {
      const { $from } = state.selection;
      if ($from.depth < 2 || $from.node(-1).type.name !== "list_item" || $from.node(-1).attrs.checked == null) return false;
      const split = ctx.get(commandsCtx).get(splitListItemCommand.key)();
      return split(state, dispatch && ((tr) => dispatch(freshNewLine(tr))), view);
    },
  },
});

export const taskStatuses: Syntax = {
  name: "task statuses",
  remark: [remarkTaskStatus],
  config: [listItemWithStatus],
  milkdown: [taskStatusFollowsCheckbox, taskStatusDisplay, typedTaskStatus, typedBox, freshTaskOnEnter],
};
