// Making callout blocks (Phase 4, Part 3, docs/phase4/plan.md): the `/` menu's
// Card, Toggle, Colored block, Columns and Photo grid, and how the lines a
// person starts in a callout are written. The callout menu is calloutMenu.ts,
// the keys are keys.ts, pasting is paste.ts.
//
// WHAT A NEW BLOCK IS IN THE FILE (FORMAT "Callouts"):
//   Card           > [!card]+ Title
//   Toggle         > [!toggle]- Title      (open on screen: it is being written)
//   Colored block  > [!block|amber]⏎> Text
//   Columns        > [!columns]⏎>⏎> > [!col]⏎> > Text⏎>⏎> > [!col]⏎> > Text
//   Photo grid     > [!gallery]⏎> ![](…)
// It takes the place of the line the `/` was typed on, so inside a callout it
// is nested there, and is an undo step of its own. The caret goes where the
// first text belongs: a card's or toggle's title, the body of the others,
// whose title Obsidian hides. A photo grid then asks for photos (Part 2's Add
// photos button, by the contract in index.ts).
//
// THE BODY IN THE FILE (`asWritten`). A line started under a title is a
// paragraph of its own in the editor (keys.ts says why); FORMAT writes it
// right below the title. There Markdown reads the two as one paragraph with a
// line break, so that is what is given to the serializer: escaping and
// everything else that looks at a paragraph's whole text then sees the text a
// reader of the file will. Not for a line that means something only on its
// own: a lone link, which is a subpage card, or HTML. A body line
// split off a title that way keeps the block right below it there (`tight`).

import type { BlockEditFeatureConfig } from "@milkdown/crepe/feature/block-edit";
import { editorViewCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { blockquoteSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { Fragment, type Node as ProseNode, type Schema } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { cardLinkOf } from "../subpageCards";
import { findable } from "../slashNames";
import { spareLine } from "../subpageCommand";
import { joinTightCallout } from "../syntax/callouts";
import { isHtmlLine } from "../syntax/emptyBlocks";
import type { MdNode } from "../syntax/inline";
import type { Join } from "../syntax/types";
import { verbatim } from "../syntax/verbatim";
import { calloutMenu, menuButton } from "./calloutMenu";
import { hasTitle, headerHasBody, nameOf, readCallout, type Callout } from "./find";
import { keys, writtenBody } from "./keys";
import { pasting } from "./paste";
import type { CalloutPart, PartSetup } from "./types";
import { dispatchAlone } from "./undo";
import "./authoring.css";

// ---------------------------------------------------------------------------
// The body in the file

/** Whether a paragraph is text that can go on the line right below a title without meaning something else there. */
function isRunningText(line: ProseNode): boolean {
  return line.type.name === "paragraph" && line.content.size > 0 && line.firstChild!.type.name !== "html" && !cardLinkOf(line);
}

/** A callout as the file gets it: without the lines that are only somewhere to type, and with a first body line that goes right below the title joined to it. */
export function asWritten(quote: ProseNode): ProseNode {
  const callout = readCallout(quote, 0);
  if (!callout) return quote;
  const { header, marker } = callout;
  const { hardbreak, paragraph } = quote.type.schema.nodes;
  const body = writtenBody(callout).map(({ node }) => node);
  let content = header.content;
  // An empty line at the header's end (Part 2's and other commands' form), and
  // the space a new title is typed after: a reader of the file drops both.
  if (callout.titleBreak !== null && !headerHasBody(callout)) content = content.cut(0, content.size - 1);
  if (!hasTitle(callout) && callout.titleTo > callout.titleFrom) content = content.cut(0, 1).append(content.cut(callout.titleTo - callout.markerPos));
  let written = content.size === header.content.size ? header : header.copy(content);
  const [first] = body;
  const below = first && header.type === paragraph && !headerHasBody(callout) && (first.attrs.below || marker.attrs.tight);
  if (below && isRunningText(first)) {
    // `tight` says the marker's block has the next one right below it: from here on that is this line.
    const joined = marker.type.create({ ...marker.attrs, tight: first.attrs.tight });
    const title = written.content.cut(marker.nodeSize);
    written = header.copy(Fragment.from([joined]).append(title).addToEnd(hardbreak.create({ isInline: true })).append(first.content));
    body.shift();
  }
  if (written === header && body.length === quote.childCount - 1) return quote;
  return quote.copy(Fragment.from([written, ...body]));
}

const calloutsAsWritten = (ctx: Ctx) => {
  ctx.update(blockquoteSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      toMarkdown: { match: base.toMarkdown.match, runner: (state, node) => base.toMarkdown.runner(state, asWritten(node)) },
    };
  });
};

/** No blank line between a `tight` paragraph and a block that can start right below one, by the rule for a callout's header (syntax/callouts.ts).
 * One that was emptied is a `<br />`, which would take the list below it in. */
const joinTightLine: Join = (left, right, parent) => {
  if ((left as MdNode).tightLine !== true || isHtmlLine(left as MdNode)) return undefined;
  const header: MdNode = { type: "paragraph", children: [{ ...verbatim("callout", ""), tight: true }] };
  return joinTightCallout(header as never, right, { ...parent, type: "blockquote", children: [header] } as never, undefined as never);
};

const tightLines = (ctx: Ctx) =>
  ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, join: [...(options.join ?? []), joinTightLine] }));

/** What a paragraph in a callout remembers, through copy and paste too: `below`,
 * a line made right below a title; `tight`, the next block is on the line right
 * below it; `lineBreak`, the file has this empty one as `<br />`. */
const LINE_ATTRS = ["below", "tight", "lineBreak"] as const;

const bodyLines = (ctx: Ctx) => {
  ctx.update(paragraphSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, ...Object.fromEntries(LINE_ATTRS.map((name) => [name, { default: false, validate: "boolean" }])) },
      toDOM: (node) => {
        const [tag, attrs, ...rest] = base.toDOM!(node) as unknown as [string, Record<string, unknown>, ...unknown[]];
        const line = LINE_ATTRS.filter((name) => node.attrs[name]).join(" ");
        return [tag, { ...attrs, "data-line": line || undefined }, ...rest] as never;
      },
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => {
          const attrs = rule.getAttrs?.(dom) ?? {};
          const line = dom.dataset.line?.split(" ") ?? [];
          return attrs && { ...attrs, ...Object.fromEntries(LINE_ATTRS.map((name) => [name, line.includes(name)])) };
        },
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          base.parseMarkdown.runner(state, node, type);
          const content = state.top()?.content;
          const added = content?.at(-1);
          // Only a `<br />` makes an empty paragraph from a file.
          if (content && added?.type === type && added.content.size === 0) {
            content[content.length - 1] = type.create({ ...added.attrs, lineBreak: true });
          }
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          base.toMarkdown.runner(state, node);
          const line = node.attrs.tight ? state.top()?.children?.at(-1) : undefined;
          if (line?.type === "paragraph") Object.assign(line, { tightLine: true });
        },
      },
    };
  });
};

// ---------------------------------------------------------------------------
// The `/` items

type BuildMenu = NonNullable<BlockEditFeatureConfig["buildMenu"]>;

interface NewBlock {
  key: string;
  label: string;
  icon: string;
  /** The block, and where the caret goes in it (from right before it). */
  make: (schema: Schema) => { node: ProseNode; caret: number };
}

/** A callout with only its marker's line: `after` it a title still to type (the space that must follow the marker), an empty body line (keys.ts), or nothing. A list or another block that comes to start its body goes right below that line, as FORMAT shows it. */
function callout(schema: Schema, source: string, after: "title" | "body"): ProseNode {
  const { blockquote, hardbreak, paragraph, verbatim } = schema.nodes;
  const marker = verbatim.create({ kind: "callout", source, tight: true });
  return blockquote.create(null, paragraph.create(null, [marker, after === "title" ? schema.text(" ") : hardbreak.create({ isInline: true })]));
}

/** Past a quote's and its header's opening, the marker, and the space or line break after it. */
const TO_TYPE = 4;

const icon = (path: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill-rule="evenodd" d="${path}" /></svg>`;

const NEW_BLOCKS: NewBlock[] = [
  {
    key: "card",
    label: nameOf("card"),
    icon: icon("M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v12h14V6H5Zm2 2.5h7v2H7v-2Zm0 4.5h10v1.5H7V13Z"),
    make: (schema) => ({ node: callout(schema, "[!card]+", "title"), caret: TO_TYPE }),
  },
  {
    key: "toggle",
    label: nameOf("toggle"),
    icon: icon("M4 5l6 4-6 4V5Zm8 3h9v2h-9V8ZM4 16h17v2H4v-2Z"),
    make: (schema) => ({ node: callout(schema, "[!toggle]-", "title"), caret: TO_TYPE }),
  },
  {
    key: "block",
    label: nameOf("block"),
    icon: icon("M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"),
    make: (schema) => ({ node: callout(schema, "[!block|amber]", "body"), caret: TO_TYPE }),
  },
  {
    key: "columns",
    label: nameOf("columns"),
    icon: icon("M4 4h6a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v12h4V6H5Zm9-2h6a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm1 2v12h4V6h-4Z"),
    make: (schema) => {
      const { blockquote, paragraph, verbatim } = schema.nodes;
      const header = paragraph.create(null, verbatim.create({ kind: "callout", source: "[!columns]" }));
      const node = blockquote.create(null, [header, callout(schema, "[!col]", "body"), callout(schema, "[!col]", "body")]);
      return { node, caret: 1 + header.nodeSize + TO_TYPE };
    },
  },
  {
    key: "photo-grid",
    label: nameOf("gallery"),
    icon: icon("M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z"),
    make: (schema) => ({ node: callout(schema, "[!gallery]", "body"), caret: TO_TYPE }),
  },
];

/** A callout's quote on the page. */
const quoteOnPage = (view: EditorView, { pos }: Callout) => view.nodeDOM(pos) as HTMLElement | null;

/** Puts a new block where the `/` was typed; where a quote can't go (a table's cell), nothing happens. */
function insertBlock(ctx: Ctx, { key, make }: NewBlock) {
  const view = ctx.get(editorViewCtx);
  const { state } = view;
  const { $from } = state.selection;
  const { node, caret } = make(state.schema);
  const pos = $from.before();
  if (!$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), node.type)) return;
  const tr = state.tr.replaceWith(pos, $from.after(), node);
  dispatchAlone(view, tr.setSelection(TextSelection.create(tr.doc, pos + caret)).scrollIntoView());
  view.focus();
  if (key !== "photo-grid") return;
  const grid = view.state.doc.nodeAt(pos);
  const made = grid && readCallout(grid, pos);
  if (made) quoteOnPage(view, made)?.querySelector<HTMLElement>(":scope > .callout-chrome button.callout-add-photo")?.click();
}

const newBlocks: BuildMenu = (builder) => {
  const group = builder.addGroup("blocks", "Blocks");
  for (const block of NEW_BLOCKS) {
    group.addItem(block.key, { label: block.label, icon: block.icon, onRun: (ctx) => insertBlock(ctx, block) });
  }
  // (All there are by now, Crepe's own and Page too.)
  for (const { items } of builder.build()) for (const item of items) item.label = findable(item.label);
};

// ---------------------------------------------------------------------------
// The `/` menu for a screen reader

let slashMenus = 0;

/**
 * Says what Crepe's `/` menu is, which draws plain lists and marks the active
 * item only with a class: a `listbox` of `option`s in named groups, that the
 * editor, which keeps the focus, points at (as pagePicker.ts's list is). The
 * row of tabs above it repeats the groups' names for the mouse.
 */
class SlashMenuRoles implements PluginView {
  readonly #id = `slash-menu-${++slashMenus}`;
  readonly #editor: HTMLElement;
  readonly #observer = new MutationObserver(() => this.#mark());
  #menu: HTMLElement | null = null;
  #pointed = false;

  constructor(view: EditorView) {
    this.#editor = view.dom;
  }

  /** Crepe puts its menu next to the editor with the first change it sees. */
  update() {
    if (this.#menu) return;
    this.#menu = this.#editor.parentElement?.querySelector<HTMLElement>(":scope > .milkdown-slash-menu") ?? null;
    if (!this.#menu) return;
    this.#observer.observe(this.#menu, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-show"] });
    this.#mark();
  }

  destroy() {
    this.#observer.disconnect();
  }

  #mark() {
    const menu = this.#menu!;
    const set = (el: Element | null | undefined, attrs: Record<string, string>) => {
      for (const [name, value] of Object.entries(attrs)) if (el && el.getAttribute(name) !== value) el.setAttribute(name, value);
    };
    set(menu.querySelector(".tab-group"), { "aria-hidden": "true" });
    set(menu.querySelector(".menu-groups"), { id: this.#id, role: "listbox", "aria-label": "Blocks to add" });
    let active: string | null = null;
    for (const group of menu.querySelectorAll(".menu-group")) {
      const title = group.querySelector("h6");
      set(group, { role: "group", "aria-label": title?.textContent ?? "" });
      set(title, { "aria-hidden": "true" });
      set(group.querySelector("ul"), { role: "presentation" });
      for (const item of group.querySelectorAll("li")) {
        const id = `${this.#id}-${item.dataset.index}`;
        const selected = item.classList.contains("hover");
        set(item, { id, role: "option", "aria-selected": String(selected) });
        if (selected) active = id;
      }
    }
    if (menu.dataset.show === "true") {
      set(this.#editor, { "aria-controls": this.#id, "aria-autocomplete": "list" });
      if (active) set(this.#editor, { "aria-activedescendant": active });
      this.#pointed = true;
    } else if (this.#pointed) {
      for (const name of ["aria-controls", "aria-autocomplete", "aria-activedescendant"]) this.#editor.removeAttribute(name);
      this.#pointed = false;
    }
  }
}

const slashMenuRoles = $prose(() => new Plugin({ key: new PluginKey("relievo-slash-menu-roles"), view: (view) => new SlashMenuRoles(view) }));

// ---------------------------------------------------------------------------

export function authoring(_setup: PartSetup): CalloutPart {
  return {
    config: (ctx) => {
      // A line above a callout that starts the page (keys.ts) is a spare one.
      spareLine(ctx);
      bodyLines(ctx);
      calloutsAsWritten(ctx);
      tightLines(ctx);
    },
    menu: newBlocks,
    plugins: [keys, pasting, calloutMenu, slashMenuRoles],
    chrome: menuButton,
  };
}
