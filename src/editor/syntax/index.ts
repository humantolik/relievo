// Obsidian syntax in the editor: one module per syntax, one list.
//
// Goal (batch 2 of docs/format-gaps.md): after any edit, a page is saved
// with its Obsidian syntax exactly as written. Showing and clicking it
// (wikilinks as links, callout blocks) comes in Phases 3–4; a plain display
// is fine until then.
//
// ADDING A SYNTAX: write `src/editor/syntax/<name>.ts` exporting a `Syntax`
// (types.ts), then add ONE line to `syntaxes` below. createCrepe applies the
// list through useSyntaxes, so nothing else changes. A module can have:
// - `config`: editor configs, run before any plugin, to change a schema or
//   options another plugin defines (`ctx.update(linkSchema.key, …)`):
//   links.ts adds an attribute to links, marks.ts one to every mark it
//   nests, and tasks.ts two to list items; callouts.ts changes how a
//   heading is written; strikethrough.ts sets a stock remark plugin's
//   options;
// - `remark`: steps run on every parse (opening a file, pasting Markdown),
//   in list order, before Milkdown's own steps (so text nodes still have
//   their source positions). An attacher may also add parser extensions
//   through `this.data("micromarkExtensions" | "fromMarkdownExtensions")`
//   (`addExtension` in micromark.ts): syntax that changes how blocks or
//   emphasis are read must be parsed there, like `$$` blocks (math.ts) and
//   `==` (highlight.ts);
// - `milkdown`: node/mark schemas, input rules, ProseMirror plugins. Import
//   Milkdown only through entry points listed in vite.config.ts
//   `optimizeDeps.include` (add new ones there);
// - `handlers`: remark-stringify handlers for the module's own mdast nodes;
// - `prepare`: a step over the whole remark tree before it is written, in
//   list order, for what depends on more than one node: links.ts decides
//   which bare URLs stay bare, highlight.ts which `=` in text to escape;
// - `unsafe`: changes to how plain text is escaped (text.ts). Text is always
//   escaped (Milkdown's shortcut that skipped it is gone, gap 29), and a
//   line-start `#` only before a space, end of line or `#`;
// - `parsedFirst`: the module's node types the parser reads before any
//   Markdown syntax next to them, with a test of whether text right after a
//   node is escaped as if nothing came before: only where the node is read
//   that way again (wikilinks.ts: and where the file had it so,
//   `[[Note]](draft)`; a typed `(` there is escaped).
//
// THE TOOLS (inline.ts, verbatim.ts):
// - `verbatim(kind, raw)` is an mdast node for source the editor keeps byte
//   for byte: an inline atom shown as its source, with the CSS classes
//   `verbatim verbatim-<kind>`, copied and pasted with its source, written
//   back unchanged whatever is next to it. Use it for syntax that only has
//   to survive.
// - `remarkInlineSyntax({ find, replace })` is a remark step that finds
//   syntax in each paragraph, heading and table cell BY ITS SOURCE. `find`
//   gets an InlineRun: `units` (one per character: `bare`, `escaped` — a
//   backslash escape or character reference — or `opaque` — code, HTML,
//   images, link and emphasis markup, autolinks, earlier replacements) and
//   `text` (a bare unit's character, U+FFFC for any other unit), so a regex
//   over `text` never matches an escaped `\[[`, code, or a link's URL.
//   Where an escape belongs to the syntax (`\|` in a wikilink in a table),
//   look at `units[k].raw`. `find` returns unit ranges; `replace` gets each
//   match with `raw` (its source without the `> ` or list-indent prefixes
//   of later lines) and returns the node to put there: `verbatim("kind", raw)`,
//   a node of your own, or null to leave it. A match must start and end in
//   the same parent (not across the edge of emphasis or a link).
//   escapes.ts and footnotes.ts are short examples, wikilinks.ts one with
//   a node of its own; inline.test.ts runs steps in Node. `find` can also
//   check where the block is (`run.block`, `run.ancestors`): callouts.ts
//   only looks at a quote's first block (a paragraph or setext heading).
// - For other shapes (a task status at a list item's start) use
//   `forEachInlineBlock`, `inlineRun` and `replaceUnits` directly; tasks.ts
//   is an example, which also adds an attribute to another plugin's node
//   (`config`).
// - Typed syntax must be saved as typed too: an input rule that makes the
//   same node (`$inputRule`, `{ inCodeMark: false }`; see escapes.ts), or
//   an `unsafe` change so the text isn't escaped.
// - An inline atom of your own needs parseDOM/toDOM (copy and paste go
//   through the DOM) and `leafText`. Inline code is written from its text
//   only, so an atom that gets the code mark would be dropped: give an atom
//   with a `source` attribute a `sourceInCode(name, type)` plugin
//   (verbatim.ts), which turns it back into its source as code text.
//   Atoms with a string `source` attribute count as their source inside a
//   typed footnote.
//
// - A mark of your own: highlight.ts (parsing, input rule, keymap, toolbar
//   button, and the `prepare` step that keeps text from being read as its
//   markers). Add it to the list in marks.ts, which nests marks over the
//   same text as the file did; leave its schema `priority` at the default.
//
// ORDER: a step sees what earlier steps made as opaque units. URLs GFM
// doesn't link (an escape inside) become text first, then task boxes (they
// aren't inline syntax), then callout markers (a marker ends at
// its first bare `]`), math (what is inside `$…$` belongs to it, `[[` too),
// footnotes and wikilinks, and `keptEscapes` last, which keeps whatever
// escapes are left in plain text; the escapes inside a footnote or a
// wikilink belong to it. Parser extensions (highlight's `==`, math blocks,
// most wikilinks) come before every step. blocks/syntax-interactions.md
// checks them together, and every module must be needed there: a new module
// adds a case to it (roundTrip.browser.test.ts takes each one out in turn).
//
// TESTS: fixtures in fixtures/blocks (byte for byte) and fixtures/foreign
// (same content in Obsidian); fixtures/expected-failures.json lists what
// still fails. syntax.browser.test.ts types syntax in the real editor.

import type { Editor } from "@milkdown/kit/core";
import { InitReady, remarkPluginsCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import type { RemarkPlugin } from "@milkdown/kit/transformer";
import { noting, type KeptSource } from "../keptSource";
import { callouts } from "./callouts";
import { emptyBlocks } from "./emptyBlocks";
import { cellBreaks } from "./cellBreaks";
import { emphasis } from "./emphasis";
import { keptEscapes } from "./escapes";
import { inlineFootnotes } from "./footnotes";
import { highlight } from "./highlight";
import { inlineCode } from "./inlineCode";
import type { MdNode } from "./inline";
import { escapedUrls, links } from "./links";
import { lineEndings } from "./lineEndings";
import { listSpread } from "./lists";
import { marks } from "./marks";
import { math } from "./math";
import { strikethrough } from "./strikethrough";
import { tables } from "./tables";
import { taskStatuses } from "./tasks";
import { obsidianText } from "./text";
import type { Handle, Syntax } from "./types";
import { verbatimNode } from "./verbatim";
import { wikilinks } from "./wikilinks";
import { writable } from "./writable";

export type { Syntax } from "./types";

export const syntaxes: Syntax[] = [
  verbatimNode,
  escapedUrls, // first: a URL GFM doesn't link is text before any step places it
  tables, // then the cells GFM hides, before any step reads cells
  taskStatuses, // first of the inline steps: a task's box is not inline syntax
  links,
  marks, // after links: it wraps the way links.ts reads a link
  emphasis,
  strikethrough,
  inlineCode,
  listSpread,
  emptyBlocks, // after taskStatuses: it writes the plain list items that module leaves to Milkdown
  callouts,
  lineEndings,
  highlight,
  math, // before footnotes, wikilinks and escapes: what is inside math belongs to it
  inlineFootnotes,
  wikilinks,
  keptEscapes, // last: the escapes no syntax above took
  cellBreaks, // after the inline steps: they see a <br> as the HTML it is
  writable, // puts right what an edit leaves that the file couldn't say
];

/** Puts the syntax modules' remark steps ahead of Milkdown's own, in list order.
 * After them the page's source is remembered (keptSource.ts). */
const remarkSteps = (list: Syntax[], kept?: KeptSource): MilkdownPlugin => (ctx) => async () => {
  await ctx.wait(InitReady);
  const remember = () => (tree: MdNode, file: { value?: unknown }) => {
    if (typeof file.value === "string") kept?.read(tree, file.value);
  };
  const entries = [...list.flatMap((s) => s.remark ?? []), remember].map((plugin) => ({ plugin, options: {} }) as unknown as RemarkPlugin);
  ctx.update(remarkPluginsCtx, (plugins) => [...entries, ...plugins]);
  return () => ctx.update(remarkPluginsCtx, (plugins) => plugins.filter((p) => !entries.includes(p)));
};

const PHRASING = new Set(["break", "delete", "emphasis", "footnoteReference", "image", "inlineCode", "link", "strong", "text"]);

/** remark-stringify's `root` handler, after the modules' `prepare` steps over the whole tree. */
const preparedRoot =
  (steps: NonNullable<Syntax["prepare"]>[]): Handle =>
  (node, _parent, state, info) => {
    const tree = node as MdNode;
    for (const step of steps) step(tree, state);
    return noting(tree, state, () => {
      // remark-stringify's own `root`.
      if (!tree.children!.some((child) => PHRASING.has(child.type))) return state.containerFlow(node as never, info);
      const exit = state.enter("phrasing");
      const value = state.containerPhrasing(node as never, info);
      exit();
      return value;
    });
  };

/** Applies the syntax modules (default: `syntaxes`) to an editor. `kept` gets
 * the page's source as it is read. */
export function useSyntaxes(editor: Editor, list: Syntax[] = syntaxes, kept?: KeptSource): Editor {
  const handlers = Object.assign({}, ...list.map((s) => s.handlers ?? {}));
  const root = preparedRoot(list.flatMap((s) => (s.prepare ? [s.prepare] : [])));
  const text = obsidianText(
    list.flatMap((s) => (s.unsafe ? [s.unsafe] : [])),
    Object.assign({}, ...list.map((s) => s.parsedFirst ?? {})),
  );
  for (const configure of list.flatMap((s) => s.config ?? [])) editor.config(configure);
  return editor
    .config((ctx) =>
      ctx.update(remarkStringifyOptionsCtx, (options) => ({
        ...options,
        handlers: { ...options.handlers, ...handlers, root, text },
      })),
    )
    .use(list.flatMap((s) => s.milkdown ?? []).flat())
    .use(remarkSteps(list, kept));
}
