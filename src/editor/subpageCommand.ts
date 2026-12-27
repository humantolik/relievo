// `/page` (FORMAT: "Only `/page` and 'Turn into page' insert a card"): the slash
// menu's Page item asks the app for a new subpage of the open page (a name
// dialog, then the page operations, usePageOps.ts) and puts its card where the
// `/` was. The person stays on the page. Cancelling leaves the page as it was
// before the `/`.

import type { BlockEditFeatureConfig } from "@milkdown/crepe/feature/block-edit";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { clearTextInCurrentBlockCommand, linkSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

/** A subpage just made: the link to it from the open page, and its title. */
export interface NewSubpage {
  href: string;
  title: string;
}

export interface SubpageMaker {
  /** Whether the menu offers Page: the app has page operations to run it. */
  offered(): boolean;
  /** Asks for a name and makes the subpage; null when it wasn't made. */
  create(): Promise<NewSubpage | null>;
}

type Pending = ReadonlyMap<object, number>;
const pendingKey = new PluginKey<Pending>("relievo-pending-cards");

/** Where a card goes while its name is asked for; the place follows any change
 * made to the page meanwhile (an image link landing, say). */
export const pendingCards = $prose(
  () =>
    new Plugin<Pending>({
      key: pendingKey,
      state: {
        init: () => new Map(),
        apply: (tr, pending) => {
          const change = tr.getMeta(pendingKey) as { add?: [object, number]; remove?: object } | undefined;
          if (!tr.docChanged && !change) return pending;
          const next = new Map<object, number>();
          // Something inserted right before the block pushes the place along.
          for (const [id, pos] of pending) if (id !== change?.remove) next.set(id, tr.mapping.map(pos, 1));
          if (change?.add) next.set(...change.add);
          return next;
        },
      },
    }),
);

/** The line `/page` leaves after a card, and a pasted picture under it
 * (pictures.ts), to go on typing in: a paragraph that
 * isn't written to the file while it is empty, wherever the caret goes meanwhile
 * (Milkdown would write it `<br />`). It stays one through undo and redo, and is
 * gone when the page is next opened. */
export const spareLine = (ctx: Ctx) => {
  ctx.update(paragraphSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, spare: { default: false, validate: "boolean" } },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          if (!node.attrs.spare || node.content.size > 0) base.toMarkdown.runner(state, node);
        },
      },
    };
  });
};

/** Where a lone link is a card (subpageCards.ts); a table cell's other
 * paragraphs aren't saved, so there is no line to leave there. */
const CARD_PARENTS = new Set(["doc", "blockquote"]);

/** Replaces the empty block at `pos` with the card, or, if something is in it
 * by now, puts the card after it. The caret goes on a line of its own after the
 * card: at the card's end, typing would extend its link, and in the next block
 * it would join that block's text. A table cell has no other line to go to: there
 * it stays at the card's end, and what is typed next leaves the link. */
function placeCard(ctx: Ctx, tr: Transaction, pos: number, page: NewSubpage) {
  const paragraph = paragraphSchema.type(ctx);
  const link = linkSchema.type(ctx).create({ href: page.href, title: null });
  const card = paragraph.create(null, tr.doc.type.schema.text(page.title, [link]));
  const block = tr.doc.nodeAt(pos);
  const ownLine = CARD_PARENTS.has(tr.doc.resolve(pos).parent.type.name);
  const nodes = ownLine ? [card, paragraph.create({ spare: true })] : [card];
  let start = pos;
  const empty = block?.isTextblock && block.content.size === 0;
  if (empty) {
    tr.replaceWith(pos, pos + block.nodeSize, nodes);
  } else {
    start = block ? pos + block.nodeSize : pos;
    tr.insert(start, nodes);
  }
  if (ownLine) tr.setSelection(TextSelection.create(tr.doc, start + card.nodeSize + 1));
  else if (empty) tr.setSelection(TextSelection.create(tr.doc, start + card.nodeSize - 1)).setStoredMarks([]);
}

/** Like the other items, clears the `/…` text first; once the subpage is there,
 * its card takes the empty block's place. */
async function insertSubpage(ctx: Ctx, maker: SubpageMaker) {
  const view = ctx.get(editorViewCtx);
  ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
  const id = {};
  view.dispatch(view.state.tr.setMeta(pendingKey, { add: [id, view.state.selection.$from.before()] }));

  const page = await maker.create().catch(() => null);
  // The page was closed meanwhile; the subpage stays, and needs no card.
  if (view.isDestroyed) return;
  const pos = pendingKey.getState(view.state)?.get(id);
  const tr = view.state.tr.setMeta(pendingKey, { remove: id });
  if (page && pos !== undefined) placeCard(ctx, tr, pos, page);
  view.dispatch(page ? tr.scrollIntoView() : tr);
  view.focus();
}

/** Material Symbols "description" (Apache 2.0), like Crepe's own icons. */
const pageIcon = `
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
    <path d="M8 16h8v2H8zm0-4h8v2H8zm6-10H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm4 18H6V4h7v5h5v11z" />
  </svg>
`;

type BuildMenu = NonNullable<BlockEditFeatureConfig["buildMenu"]>;

/** Adds Page to the slash menu. */
export const pageMenuItem =
  (maker: SubpageMaker): BuildMenu =>
  (builder) => {
    if (!maker.offered()) return;
    builder.getGroup("advanced").addItem("page", {
      label: "Page",
      icon: pageIcon,
      onRun: (ctx) => void insertSubpage(ctx, maker),
    });
  };
