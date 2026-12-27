// Formatting nested as written (gap 37; owner, 2026-10-26).
//
// In the editor a piece of text has a set of marks (bold, italic, a link,
// strikethrough, highlight) in no particular order; the file nests them.
// Milkdown opened the marks a piece of text starts with in schema order, so:
// - a link whose text is partly formatted was split in two:
//   `[**Bold** brief](x.md)` → `**[Bold](x.md)** [brief](x.md)`: the bold
//   went outside the link and had to close before " brief";
// - marks over exactly the same text were swapped: `[**a**](x)` →
//   `**[a](x)**`, `~~==a==~~` → `==~~a~~==`.
// Here the marks a piece of text starts with are opened longest-running
// first (marksBySpan), so a mark that runs further stays outside. Marks that
// run equally far are nested as in the file: each mark read from a file
// remembers how many marks were around it there (its `nesting` attribute,
// see nestingAttr). Marks made in the editor (typed, toolbar, pasted HTML)
// have none and go inside those, in Milkdown's order among themselves.

import { SerializerReady, serializerCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { emphasisSchema, linkSchema, strongSchema } from "@milkdown/kit/preset/commonmark";
import { strikethroughSchema } from "@milkdown/kit/preset/gfm";
import { Fragment, type Attrs, type Mark, type MarkType, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { highlightSchema } from "./highlight";
import type { Syntax } from "./types";

// --- Reading -------------------------------------------------------------------

const NESTED = [emphasisSchema, strongSchema, linkSchema, strikethroughSchema, highlightSchema];
const SELF_NESTED = new Set<unknown>([emphasisSchema, strongSchema]);

/**
 * Bold, italic, links, strikethrough and highlights get a `nesting`
 * attribute: how many of them are around the mark in the file (0 for the
 * outermost), null when it was made in the editor. Their parse runners
 * (stock, or links.ts's for links) are wrapped: while one reads its mark's
 * content the count is one higher, and the mark it opens gets the count
 * from before. It isn't shown: links put their attributes on the `<a>`.
 */
const nestingAttr = (ctx: Ctx) => {
  let depth = 0;
  // The attributes of the marks open now, by type, the outermost first: the
  // parser's closeMark ends every mark of a type, so the outer ones of the
  // same type (`*(*foo*)*`) are opened again right after (BB-04).
  const open = new Map<MarkType, Attrs[]>();
  for (const schema of NESTED) {
    ctx.update(schema.key, (prev) => (ctx) => {
      const base = prev(ctx);
      const runner = base.parseMarkdown.runner;
      return {
        ...base,
        // Italic in italic and bold in bold (`*(*foo*)*`, `****foo****`) are
        // two marks of one kind over the same text (BB-04).
        ...(SELF_NESTED.has(schema) && { excludes: "" }),
        attrs: { ...base.attrs, nesting: { default: null, validate: "number|null" } },
        toDOM: (mark, inline) => {
          const spec = base.toDOM!(mark, inline);
          if (!Array.isArray(spec) || typeof spec[1] !== "object" || !spec[1] || !("nesting" in spec[1])) return spec;
          const { nesting: _, ...attrs } = spec[1] as Record<string, unknown>;
          return [spec[0], attrs, ...spec.slice(2)] as never;
        },
        parseMarkdown: {
          match: base.parseMarkdown.match,
          runner: (state, node, markType) => {
            const nesting = depth++;
            // The runner opens its mark through this state, which adds the nesting.
            const counted = Object.assign(Object.create(state) as typeof state, {
              openMark: (type: MarkType, attrs?: Attrs) => {
                if (type !== markType) return state.openMark(type, attrs);
                const own = { ...attrs, nesting };
                open.set(type, [...(open.get(type) ?? []), own]);
                return state.openMark(type, own);
              },
              closeMark: (type: MarkType) => {
                state.closeMark(type);
                if (type !== markType) return state;
                const outer = (open.get(type) ?? []).slice(0, -1);
                open.set(type, outer);
                for (const attrs of outer) state.openMark(type, attrs);
                return state;
              },
            });
            try {
              runner(counted, node, markType);
            } finally {
              depth--;
            }
          },
        },
      };
    });
  }
};

// --- Saving --------------------------------------------------------------------

/** Where the file nested a mark among marks over the same text; marks made in the editor go inside. */
const nesting = (mark: Mark) => (typeof mark.attrs.nesting === "number" ? mark.attrs.nesting : Number.MAX_SAFE_INTEGER);

/**
 * The marks of one piece of inline content, longest-running first. Marks
 * that run equally far are nested as in the file, except that a bare URL's
 * link goes inside (`~~https://x.y~~`): a bare URL can't hold markup.
 */
function bySpan(parent: ProseNode, index: number): ProseNode {
  const child = parent.child(index);
  if (child.marks.length < 2) return child;
  const end = new Map<Mark, number>();
  for (const mark of child.marks) {
    let k = index + 1;
    while (k < parent.childCount && mark.isInSet(parent.child(k).marks)) k++;
    end.set(mark, k);
  }
  const bare = (mark: Mark) => (mark.attrs.literal === true ? 1 : 0);
  const ordered = [...child.marks].sort((a, b) => end.get(b)! - end.get(a)! || bare(a) - bare(b) || nesting(a) - nesting(b));
  return ordered.every((mark, i) => mark === child.marks[i]) ? child : child.mark(ordered);
}

/**
 * `node` with the marks of each piece of inline content in the order the
 * serializer opens them (see bySpan). The marks are the same; only their
 * order in each piece changes. The serializer sorts marks by their schema
 * `priority` first (a stable sort), so these marks all keep the default.
 */
export function marksBySpan(node: ProseNode): ProseNode {
  if (node.isLeaf) return node;
  const children: ProseNode[] = [];
  let changed = false;
  node.forEach((child, _offset, index) => {
    const next = node.inlineContent ? bySpan(node, index) : marksBySpan(child);
    changed ||= next !== child;
    children.push(next);
  });
  return changed ? node.copy(Fragment.fromArray(children)) : node;
}

/** Every serialization (saving, copying as Markdown) goes through marksBySpan. */
const marksBySpanOnSave: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(SerializerReady);
  const stock = ctx.get(serializerCtx);
  ctx.set(serializerCtx, (doc) => stock(marksBySpan(doc)));
  return () => ctx.set(serializerCtx, stock);
};

export const marks: Syntax = {
  name: "marks",
  config: [nestingAttr],
  milkdown: [marksBySpanOnSave],
};
