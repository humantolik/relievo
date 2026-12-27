// The one place the Milkdown Crepe editor is configured. The app and the
// round-trip tests both build their editors here, so the tests check exactly
// what the app writes.

import { Crepe } from "@milkdown/crepe";
import { remarkImageBlockPlugin } from "@milkdown/kit/component/image-block";
import { editorViewCtx, InitReady, parserCtx, remarkPluginsCtx, remarkStringifyOptionsCtx, serializerCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { blockConfig } from "@milkdown/kit/plugin/block";
import { codeBlockSchema, imageSchema, linkSchema, sanitizeLinkHref } from "@milkdown/kit/preset/commonmark";
import type { Node as ProseNode, ResolvedPos } from "@milkdown/kit/prose/model";
import type { RemarkPlugin } from "@milkdown/kit/transformer";
import { addButton } from "./addButton";
import { callouts } from "./callouts";
import { besideFirstLine } from "./callouts/view";
import { codeColours } from "./codeColours";
import { copying, selectedMarkdown } from "./copying";
import { housekeeping } from "./housekeeping";
import { blockDrag } from "./blockDrag";
import { blockImageAlt, imageViews } from "./images";
import { BlockWriter } from "./blockWriter";
import { KeptSource, type Level, type Match } from "./keptSource";
import { linkClicks } from "./linkClicks";
import { listKeys } from "./listKeys";
import { listMenu } from "./listMenu";
import type { ClickedLink } from "./linkTarget";
import { revealing } from "./menuReveal";
import { pagePicker, type PagePicker } from "./pagePicker";
import { pastedLinks, type PasteContext } from "./pastedLinks";
import { pictures } from "./pictures";
import { droppedItems } from "./droppedItems";
import { embeddedPictures, type EmbeddedPicture } from "./embeddedPictures";
import { caretInTime } from "./caretInTime";
import { focusCaret } from "./focusCaret";
import { lineMoves } from "./moveLines";
import { outdentKey } from "./outdentKey";
import { pageEnds } from "./pageEnds";
import { ReadBack, type Piece } from "./readBack";
import { pastedTabs } from "./pastedTabs";
import { selectedBlocks } from "./selectedBlocks";
import type { MissingLinks } from "./missingLinks";
import { stockKeys } from "./stockKeys";
import { tellPressesAfterDrag } from "./pressAfterDrag";
import { tableKeys } from "./tableKeys";
import { taskStates } from "./taskStates";
import { tableLook } from "./tableLook";
import { turnIntoMenus, turnIntoToolbarItem } from "./turnIntoMenu";
import { typedAutolink, typedUrls } from "./typedUrls";
import { undoKeys, undoSteps } from "./undoSteps";
import { besideSecondCard, lineAfterLastCard, type SubpageCards } from "./subpageCards";
import { pageMenuItem, pendingCards, spareLine, type SubpageMaker } from "./subpageCommand";
import { useSyntaxes } from "./syntax";
import { isBlankLine } from "./syntax/emptyBlocks";
import { highlightToolbarItem } from "./syntax/highlight";

export interface EditorSetup {
  /** The element the editor is mounted in. */
  root: HTMLElement;
  /** Body markdown (no frontmatter), LF line endings. */
  markdown: string;
  images?: {
    /** Stores an added image; returns the link to write in the page. */
    upload: (file: File) => Promise<string>;
    /** The URL to show for a link written in the page. */
    displayUrl: (src: string) => string;
    /** Whether the app stays out of the picture a link leads to (`.notebookignore`), so that it is there but isn't shown. */
    keptOut?: (src: string) => boolean;
    /** What an embed of a picture leads to, by its source (`![[photo.png|300]]`). */
    embedded?: (source: string) => EmbeddedPicture;
    /** Tells the person something about a file they added. */
    notice?: (message: string) => void;
  };
  links?: {
    /** The link to store for one the person typed or pasted into the
     * link tooltip or an empty image's link field. */
    typed: (href: string) => string;
    /** A link in the page (or in the link tooltip) was clicked; without
     * it a click opens nothing, but the webview still never follows it. */
    open?: (link: ClickedLink) => void;
  };
  /** Draws subpage cards. */
  cards?: SubpageCards;
  /** Draws links that lead nowhere. */
  missing?: MissingLinks;
  /** Makes subpages for the slash menu's Page. */
  subpage?: SubpageMaker;
  /** Rebases links in text pasted from another page of the workspace. */
  paste?: PasteContext;
  /** Offers the workspace's pages when `[[` is typed (pagePicker.ts). */
  pages?: PagePicker;
}

export function createCrepe({ root, markdown, images, links, cards, missing, subpage, paste, pages }: EditorSetup): Crepe {
  tellPressesAfterDrag(root.ownerDocument.defaultView ?? window);
  // Callout blocks drawn over callouts (src/editor/callouts/).
  const blocks = callouts({ images });
  const crepe = new Crepe({
    root,
    defaultValue: markdown,
    features: {
      // Formulas aren't part of the format; with them on, "$5 … $10" would
      // be read as a formula.
      [Crepe.Feature.Latex]: false,
    },
    featureConfigs: {
      [Crepe.Feature.BlockEdit]: {
        // The format's headings are H1–H3 (deeper ones in a file still
        // open and save fine; they just aren't offered).
        textGroup: { h4: null, h5: null, h6: null },
        // Called what the block's own menu calls them (turnIntoMenu.ts).
        listGroup: { bulletList: { label: "Bulleted list" }, orderedList: { label: "Numbered list" }, taskList: { label: "Task list" } },
        buildMenu: revealing((builder) => {
          if (subpage) pageMenuItem(subpage)(builder);
          blocks.menu(builder);
        }),
        // The menu keeps its own distance from the line (popups.css): Crepe
        // looks where it fits before it moves it away, and it stuck out.
        slashMenu: { offset: 0 },
        blockHandle: { getPosition: ({ active }) => besideFirstLine(active.el), middleware: [besideSecondCard] },
      },
      [Crepe.Feature.Placeholder]: { text: "Write, or press / for blocks" },
      [Crepe.Feature.CodeMirror]: { theme: codeColours },
      [Crepe.Feature.Toolbar]: {
        buildToolbar: (builder) => {
          builder.getGroup("formatting").addItem("highlight", highlightToolbarItem);
          builder.addGroup("turn-into", "Turn into").addItem("turn-into", turnIntoToolbarItem);
        },
      },
      ...(images && {
        [Crepe.Feature.ImageBlock]: {
          onUpload: images.upload,
          proxyDomURL: images.displayUrl,
          // The picture is on the person's own disk: nothing is uploaded.
          blockUploadButton: "Choose a picture",
          inlineUploadButton: "Choose",
        },
      }),
    },
  });
  crepe.editor
    .config(nativeStyle)
    // The keys are the app's one table's.
    .config(stockKeys)
    // The block handle goes by blocks, never by a wikilink (after Crepe's own).
    .config(handleOnBlocks)
    // Image caption and width (`|300`) and embeds (images.ts).
    .config(blockImageAlt)
    .config(inlineImageTitle)
    .config(keepCodeMeta)
    // The line `/page` or a pasted picture leaves to go on in isn't saved while empty.
    .config(spareLine)
    .use(keepUnusedDefinitions)
    .use(imageBlocksOutsideListLeads)
    .use(imageViews(images?.keptOut))
    // What is copied, for this app and for others, and Obsidian's copies.
    .use(copying)
    // Selecting text into the margin doesn't press the block handle's `+`.
    .use(addButton)
    // A selected image or rule isn't replaced by what's typed (BB-01).
    .use(selectedBlocks)
    // A key acts where the caret is, also when its last move is news still.
    .use(caretInTime)
    // The page focused from the keyboard has a caret (BB-14).
    .use(focusCaret)
    // ⌘↓ and ⌘↑ reach a code block at the end or start of the page (BB-09).
    .use(pageEnds)
    // What Milkdown changes by itself: item labels, without harm to undo or to other blocks.
    .use(housekeeping)
    // Undo goes back a few words or a line at a time, and doesn't jump away from a box.
    .use(undoSteps)
    .use(undoKeys)
    // Backspace takes an empty list item away, and Delete what comes next.
    .use(listKeys)
    // ⌘↩ and clicks on a task's box; ⌥⌘↑ and ⌥⌘↓ move a line or block.
    .use(taskStates)
    .use(lineMoves)
    // An item let go between two lists goes into the one of its kind.
    .use(droppedItems)
    // Tab in a table's last cell adds a row.
    .use(tableKeys)
    // It fills the text's column, and a click in it is one in text.
    .use(tableLook)
    // ⇧⇥ never leaves the text.
    .use(outdentKey)
    // Typed web and mail addresses are links.
    .use([typedUrls, typedAutolink].flat())
    // A block turned into another kind: from its handle, ⌘/ and `/` on a line with text.
    .use(turnIntoMenus)
    // `/` in a list item: code blocks and quotes inside lists (gap 57).
    .use(listMenu);
  // Obsidian syntax kept as written, and how text is escaped (src/editor/syntax/).
  const kept = new KeptSource();
  writesFrom(crepe, kept);
  useSyntaxes(crepe.editor, undefined, kept);
  if (images) crepe.editor.use(pictures(images));
  if (images?.embedded) crepe.editor.use(embeddedPictures(images.embedded));
  crepe.editor.config(blocks.config).use(blocks.plugins);
  // Where a dragged block lands, and its handle meanwhile (after the grid's own).
  crepe.editor.use(blockDrag);
  if (links) storeTypedLinks(crepe, root, links.typed);
  // Clicks on links (linkClicks.ts); with no `open`, still never followed.
  crepe.editor.use(linkClicks(root, links?.open ?? (() => undefined)));
  if (cards) crepe.editor.config(lineAfterLastCard).use(cards.plugin);
  if (missing) crepe.editor.use(missing.plugin);
  if (subpage) crepe.editor.use(pendingCards);
  if (paste) crepe.editor.use(pastedLinks(paste));
  // Rows of plain text with tabs are a table, other tabs stay.
  crepe.editor.use(pastedTabs);
  if (pages) crepe.editor.use(pagePicker(pages));
  return crepe;
}

/**
 * Crepe stores a link typed or pasted into its link tooltip, or into the
 * link field of an empty image, exactly as typed (`Client A/Brief.md` is
 * saved `<Client A/Brief.md>`), and its tooltip drops one that starts like
 * a URL scheme it doesn't allow (`Q1:Q2.md` is saved `[text]()`). Right
 * before such a field is confirmed (Enter, or its confirm button), its text
 * becomes what `typed` makes of it. A link confirmed unchanged in the
 * tooltip is closed as with Escape instead, so it stays as the file has it
 * (Crepe would drop `Q1:Q2.md` or `message:abc` there too). Crepe keeps only
 * http, https, mailto, tel and ftp links, so a tooltip link `typed` gives
 * another scheme (`obsidian://…`, `file://…`, `data:…`, a Windows path) is
 * put on the text here, as Crepe's own confirm would, and the tooltip is
 * closed as with Escape. Crepe has no hook for this, so it works on the
 * fields' own DOM: the tooltip lives in `root` (next to the editor), an
 * image's field in its block.
 */
function storeTypedLinks(crepe: Crepe, root: HTMLElement, typed: (href: string) => string) {
  /** The link field of the tooltip or empty image that `target` is in. */
  const field = (target: EventTarget | null) =>
    target instanceof Element
      ? (target
          .closest(".milkdown-link-edit, .image-edit")
          ?.querySelector<HTMLInputElement>("input.input-area, input.link-input-area") ?? null)
      : null;
  /** The href of the link the tooltip edits (it selects the whole link), or
   * null for a new one. */
  const editedHref = (): string | null => {
    const { doc, selection } = crepe.editor.action((ctx) => ctx.get(editorViewCtx)).state;
    let href: string | null = null;
    doc.nodesBetween(selection.from, selection.to, (node) => {
      href ??= node.marks.find((mark) => mark.type.name === "link")?.attrs.href ?? null;
    });
    return href;
  };
  /** Puts a link to `href` on what the tooltip selected (the link it edits,
   * or the text it was opened for), or inserts `href` as the link's text
   * when nothing is selected: what Crepe's confirm does with links it keeps. */
  const linkSelection = (href: string) =>
    crepe.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const type = linkSchema.type(ctx);
      const { from, to } = view.state.selection;
      const tr = view.state.tr;
      if (from === to) tr.insertText(href, from).addMark(from, from + href.length, type.create({ href }));
      else tr.removeMark(from, to, type).addMark(from, to, type.create({ href }));
      view.dispatch(tr);
    });
  const confirm = (e: Event, input: HTMLInputElement | null) => {
    if (!input) return;
    const tooltip = input.matches(".milkdown-link-edit input");
    /** Closes the tooltip as Escape does; its own handlers don't get `e`. */
    const close = () => {
      e.preventDefault();
      e.stopPropagation();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    };
    if (tooltip && input.value === editedHref()) {
      close();
      return;
    }
    const href = typed(input.value);
    // Crepe would store the link empty, `[text]()`.
    if (tooltip && href.trim() !== "" && sanitizeLinkHref(href) === "") {
      linkSelection(href.trim());
      close();
      return;
    }
    if (href === input.value) return;
    input.value = href;
    // The tooltip confirms the copy of the text it keeps, updated on input.
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // Capture phase: before the fields' own handlers, which confirm them.
  root.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" && e.target === field(e.target)) confirm(e, field(e.target));
    },
    true,
  );
  // The tooltip's confirm button acts on pointerdown, an image's on click.
  for (const [type, button] of [
    ["pointerdown", ".milkdown-link-edit .confirm"],
    ["click", ".image-edit .confirm"],
  ] as const) {
    root.addEventListener(
      type,
      (e) => {
        if (e.target instanceof Element && e.target.closest(button)) confirm(e, field(e.target));
      },
      true,
    );
  }
}

/**
 * The app's own ("native") notation where remark offers a choice; files in
 * it come back byte for byte (fixtures/blocks). Tables, emphasis and the
 * rest stay as Milkdown writes them.
 * - `-` bullets, task lists too (`- [ ]`, as in FORMAT). Two lists right
 *   after each other (say a bullet list, then a task list) need different
 *   markers or they'd read back as one list, so remark gives the second one
 *   `*`; a third one gets `-` again. An empty item is written as a bare
 *   `-` (syntax/emptyBlocks.ts), except right below text with no blank line
 *   between, where it would turn that text into a heading: there it is
 *   `- <br />` (Milkdown's empty-line placeholder).
 * - `***` dividers (remark's default, pinned here). `---` reads back as
 *   something else: a page that starts with one and has another later opens
 *   with its top part as frontmatter, and one right after text in a tight
 *   list item turns that text into a heading.
 */
const nativeStyle = (ctx: Ctx) => {
  const style = { bullet: "-", bulletOther: "*", rule: "*" } as const;
  ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, ...style }));
};

/**
 * Crepe's block service looks for the hovered block at the editor's
 * horizontal centre, at the mouse's height, and took an inline node there (a
 * wikilink, an inline image) for the block: the handle then sat left of that
 * node, over the words before it, took their clicks, and dragged the node
 * alone. In an 880 px window a short line reaches the centre (`pnpm
 * e2e:pages`, "a page named What?"). Only a block node is one now: an inline
 * node gives the block plain text there gives. Crepe's own filter (no handle
 * inside a table or a quote) still applies.
 *
 * Milkdown climbs from plain text's textblock to its parent when it is the
 * parent's first child (a list item's first paragraph gives the item), but a
 * climb the filter forces stops at the first node that passes, which was the
 * paragraph: the handle then sat over the item's bullet, number or checkbox
 * and took the checkbox's click (the review of nits-what). Such a textblock
 * doesn't pass either, so both climbs end at the item; for plain text it
 * changes nothing, since Milkdown climbs from it the same way.
 */
const handleOnBlocks = (ctx: Ctx) => {
  const { filterNodes } = ctx.get(blockConfig.key);
  ctx.set(blockConfig.key, {
    filterNodes: (pos, node) => (node == null || (node.isBlock && !leadsItsParent(pos, node))) && filterNodes(pos, node),
  });
};

/** A textblock that is the first child of a block (not the page itself), as
 * Milkdown's own climb from plain text tells it (`selectRootNodeByDom`). */
const leadsItsParent = (pos: ResolvedPos, node: ProseNode) => node.isTextblock && pos.depth >= 1 && pos.index(pos.depth) === 0;

// ---------------------------------------------------------------------------
// Fixes for places where stock Milkdown would lose information on save.
// Each is covered by the round-trip tests over fixtures/.

type MdNode = {
  type: string;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  [key: string]: unknown;
};

/** Stock Milkdown reads an inline image's title from the DOM as its title or
 * else its alt text, so any paste gave it a title equal to its alt (gap 23). */
const inlineImageTitle = (ctx: Ctx) => {
  ctx.update(imageSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => withAttr(rule.getAttrs?.(dom), "title", dom.getAttribute("title") ?? ""),
      })),
    };
  });
};

/** Code blocks keep the rest of the info string after the language
 * (```` ```python title="x.py" ````), which stock Milkdown drops. */
const keepCodeMeta = (ctx: Ctx) => {
  ctx.update(codeBlockSchema.key, (prev) => (ctx) => {
    const base = prev(ctx);
    return {
      ...base,
      attrs: { ...base.attrs, meta: { default: null } },
      // Copy and paste inside the editor goes through the DOM: keep meta there too.
      toDOM: (node) => {
        const spec = base.toDOM!(node) as unknown as [string, Record<string, unknown>, ...unknown[]];
        if (!node.attrs.meta) return spec as never;
        const [tag, attrs, ...rest] = spec;
        return [tag, { ...attrs, "data-meta": node.attrs.meta }, ...rest] as never;
      },
      parseDOM: base.parseDOM?.map((rule) => ({
        ...rule,
        getAttrs: (dom: HTMLElement) => withAttr(rule.getAttrs?.(dom), "meta", dom.getAttribute("data-meta")),
      })),
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state, node, type) => {
          state.openNode(type, { language: (node.lang as string | null) ?? "", meta: node.meta ?? null });
          if (node.value) state.addText(node.value as string);
          state.closeNode();
        },
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state, node) => {
          state.addNode("code", undefined, node.content.firstChild?.text || "", {
            lang: node.attrs.language,
            meta: node.attrs.meta,
          });
        },
      },
    };
  });
};

/** Adds one attribute to what a stock DOM rule read (false/null mean "no match"). */
function withAttr(attrs: unknown, name: string, value: string | null) {
  if (attrs === false || attrs === null) return attrs as false | null;
  return { ...(attrs as Record<string, unknown> | undefined), [name]: value };
}

type Visit = (node: MdNode, parent: MdNode | null, index: number) => void;

function walk(node: MdNode, visit: Visit, parent: MdNode | null = null, index = 0) {
  visit(node, parent, index);
  node.children?.forEach((child, i) => walk(child, visit, node, i));
}

/** A definition line written so it parses back to the same definition. */
function definitionLine(node: MdNode): string {
  const label = String(node.label ?? node.identifier).replace(/\s*\n\s*/g, " ");
  const url = String(node.url ?? "").replace(/[\\<>]/g, (c) => `\\${c}`);
  const title =
    node.title == null ? "" : ` "${String(node.title).replace(/[\\"]/g, (c) => `\\${c}`).replace(/\s*\n\s*/g, " ")}"`;
  return `[${label}]: <${url}>${title}`;
}

/**
 * Milkdown turns reference links into inline links (same text, URL and
 * title, from the first definition of a label) and drops every
 * `[label]: url` line. Lines that no link uses, and repeated labels, are
 * kept as raw lines, which Milkdown writes back unchanged.
 */
function remarkKeepUnusedDefinitions() {
  return (tree: MdNode, file: { value?: unknown }) => {
    const used = new Set<string>();
    walk(tree, (node) => {
      if (node.type === "linkReference" || node.type === "imageReference") used.add(node.identifier as string);
    });
    const source = typeof file.value === "string" ? file.value : "";
    const seen = new Set<string>();
    walk(tree, (node, parent, index) => {
      if (node.type !== "definition" || !parent?.children) return;
      const id = node.identifier as string;
      const first = !seen.has(id);
      seen.add(id);
      if (first && used.has(id)) return; // Milkdown puts this one into the links
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const raw = start !== undefined && end !== undefined ? source.slice(start, end) : "";
      // Raw text is exact at the top level; inside a quote or list a second
      // line would carry the container's prefix, so it is rebuilt instead.
      const value = raw && (parent.type === "root" || !raw.includes("\n")) ? raw : definitionLine(node);
      parent.children[index] = { type: "html", value };
    });
  };
}

/** Registers the remark step ahead of Milkdown's own, which would already
 * have removed the definitions. */
const keepUnusedDefinitions: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(InitReady);
  const entry = { plugin: remarkKeepUnusedDefinitions, options: {} } as unknown as RemarkPlugin;
  ctx.update(remarkPluginsCtx, (plugins) => [entry, ...plugins]);
  return () => ctx.update(remarkPluginsCtx, (plugins) => plugins.filter((p) => p !== entry));
};

/**
 * Stock Crepe turns every paragraph that holds only an image into an image
 * block. As the first paragraph of a list item that breaks the item (Milkdown
 * adds an empty paragraph before it, saved as `<br />`), so there the image
 * stays inline. Replaces the stock rule in place.
 */
function remarkImageBlocks() {
  return (tree: MdNode) => {
    walk(tree, (node, parent, index) => {
      const image = node.children?.[0];
      if (node.type !== "paragraph" || node.children?.length !== 1 || image?.type !== "image") return;
      if (!parent?.children || (parent.type === "listItem" && index === 0)) return;
      parent.children[index] = { type: "image-block", url: image.url, alt: image.alt, title: image.title };
    });
  };
}

const imageBlocksOutsideListLeads: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(InitReady);
  // The stock rule registered before this one (Crepe adds it in its
  // constructor); it's found by its options object.
  const stock = ctx.get(remarkImageBlockPlugin.options.key);
  ctx.update(remarkPluginsCtx, (plugins) =>
    plugins.map((p) => (p.options === stock ? ({ ...p, plugin: remarkImageBlocks } as unknown as RemarkPlugin) : p)),
  );
};

/** The page's blocks that are written. Empty paragraphs at the end are an editing
 * aid (Milkdown adds one after a list or table, subpageCards.ts one after a card),
 * not content, and so is a spare line while it is empty (subpageCommand.ts). */
function writtenBlocks(doc: ProseNode): ProseNode[] {
  const blocks: ProseNode[] = [];
  doc.forEach((node) => {
    if (!node.attrs.spare || node.content.size > 0) blocks.push(node);
  });
  while (blocks.length > 0 && isBlankLine(blocks.at(-1)!)) blocks.pop();
  return blocks;
}

/** A heading's text as the file writes it, without its `#`s. */
export function headingSource(crepe: Crepe, heading: ProseNode): string {
  return crepe.editor.action((ctx) => {
    const doc = ctx.get(editorViewCtx).state.schema.topNodeType.create(null, heading);
    return ctx.get(serializerCtx)(doc).trim().replace(/^#{1,6}[ \t]+/, "");
  });
}

/** How an open page is written. */
interface Writing {
  /** Its source (keptSource.ts). */
  kept: KeptSource;
  writer: BlockWriter;
  readBack: ReadBack;
  /** The page as it was written last. */
  last?: { doc: ProseNode; body: PageBody };
}
const writings = new WeakMap<Crepe, Writing>();

/** `kept` hears what `crepe` reads. */
function writesFrom(crepe: Crepe, kept: KeptSource) {
  const { editor } = crepe;
  const writer = new BlockWriter((doc) => editor.action((ctx) => ctx.get(serializerCtx)(doc)));
  const parse = (markdown: string) => {
    const doc = editor.action((ctx) => ctx.get(parserCtx)(markdown));
    return doc && typeof doc !== "string" ? doc : null;
  };
  writings.set(crepe, { kept, writer, readBack: new ReadBack(writer, parse, kept) });
}

/** What is selected as Markdown; null when nothing is. */
export const markdownOfSelection = (crepe: Crepe): string | null => crepe.editor.action((ctx) => selectedMarkdown(ctx, ctx.get(editorViewCtx)));

const docOf = (crepe: Crepe) => crepe.editor.action((ctx) => ctx.get(editorViewCtx)).state.doc;

/** The editor's document as Markdown, all of it in the app's own notation. */
export function serializeBody(crepe: Crepe): string {
  return writings.get(crepe)!.writer.write(writtenBlocks(docOf(crepe))).text;
}

/** Once a page is open and settled: what the app writes for it, to tell later
 * what was changed. Returns that text. */
export function rememberOpened(crepe: Crepe): string {
  const { kept, writer } = writings.get(crepe)!;
  const { text, root } = writer.write(writtenBlocks(docOf(crepe)));
  if (root) kept.opened(root);
  return text;
}

/** `markdown` as the editor reads it: what a page with that body would hold. */
export function parseBody(crepe: Crepe, markdown: string): ProseNode {
  const doc = crepe.editor.action((ctx) => ctx.get(parserCtx)(markdown));
  if (!doc || typeof doc === "string") throw new Error("The text couldn't be read as a page.");
  return doc;
}

/** From now on what isn't changed on the page is what stands in `markdown`: the
 * page holds that text, whatever it was opened with (an older version taken back,
 * or that undone). */
export function writeFrom(crepe: Crepe, markdown: string) {
  const writing = writings.get(crepe)!;
  const { kept, writer } = writing;
  const { root } = writer.write(writtenBlocks(kept.reading(() => parseBody(crepe, markdown))));
  if (root) kept.opened(root);
  delete writing.last;
}

/** A page's body as Markdown: all in the app's own notation, and as it is saved. */
export interface PageBody {
  own: string;
  text: string;
}

/**
 * The markdown body to save, or to keep in a recovery copy: the source of what
 * wasn't changed, and the app's own notation (`own`) for what was. A text put
 * together so is read back before it is used (readBack.ts), a copy too: after a
 * crash it is all there is.
 */
export function composeBody(crepe: Crepe): PageBody {
  const writing = writings.get(crepe)!;
  const doc = docOf(crepe);
  if (writing.last?.doc !== doc) writing.last = { doc, body: compose(writing, writtenBlocks(doc)) };
  return writing.last.body;
}

/** Takes blocks that read wrong one step down: the changed ones whole, then those that
 * have something new right above them in the app's own notation (indented code below a
 * list is part of it), then all but the first (what it takes in may be all that is
 * wrong with it), then that one too. False when there is no step left. */
function lessSource(levels: Level[], { first, end }: Piece, found: readonly Match[]): boolean {
  const all = levels.slice(first, end);
  if (all.every((level) => level === 2)) return false;
  const below = all.slice(1);
  const moved = all.map((_, i) => first + i).filter((i) => i > first && !(found[i].kept && found[i - 1].kept && found[i].of === found[i - 1].of + 1));
  if (all.includes(0)) levels.fill(1, first, end);
  else if (moved.length > 0 && moved.length < below.length && !all.includes(2)) for (const i of moved) levels[i] = 2;
  else if (below.some((level) => level < 2)) levels.fill(2, first + 1, end);
  else levels[first] = 2;
  return true;
}

function compose({ kept, writer, readBack }: Writing, blocks: ProseNode[]): PageBody {
  const { text: own, root } = writer.write(blocks);
  if (!root) return { own, text: own };
  try {
    const levels = blocks.map((): Level => 0);
    for (;;) {
      const page = kept.compose(root, levels);
      if (!page) break;
      if (page.text === own) return { own, text: own };
      const wrong = readBack.wrong(page, blocks);
      if (wrong?.length === 0) return { own, text: page.text };
      // Those blocks once more, with less of their source.
      if (!wrong?.every((piece) => lessSource(levels, piece, page.found))) {
        // What can't be said or helped piece by piece is asked of the whole page.
        if (readBack.whole(page.text, own)) return { own, text: page.text };
        break;
      }
    }
  } catch (e) {
    // The page is saved whatever happens here.
    console.error("The page's own notation couldn't be kept:", e);
  }
  return { own, text: own };
}
