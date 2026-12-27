// Callout blocks (Phase 4, docs/phase4/plan.md): cards, toggles, colored
// blocks, columns and photo grids, drawn over the document the editor already
// has. A callout stays a `blockquote` whose first block starts with the
// verbatim atom of kind `callout` (syntax/callouts.ts); decorations, widgets
// that aren't part of the document, and CSS do the drawing, so how files are
// read and written doesn't change.
//
// THE DOM AND CSS CONTRACT. Obsidian's names, so the app's CSS and the
// snippet (src/obsidian/relievo.css) read alike:
// - `blockquote.callout` for every callout (find.ts says which quotes are),
//   with `data-callout` (the type as Obsidian names it: lowercased, trimmed,
//   whitespace runs as `-`), `data-callout-metadata` (the metadata as
//   written, `Blue` stays `Blue`; absent when there is none or it is empty),
//   `data-callout-fold` (`+` or `-`; absent without a sign), and the class
//   `is-collapsible` when there is a sign (attrs.ts, from marker.ts). The
//   class `is-collapsed` while a callout is folded is view state (Part 1's).
// - Its header, the quote's first block (a paragraph, or a setext header's
//   heading), has the class `callout-header`. The title, from right after the
//   marker to the header's first line break or its end, is `.callout-title`
//   (one element per text piece: text in a mark gets its own span inside the
//   mark's element, an inline atom gets the class itself), and that line
//   break `.callout-title-end` (a soft break's `span[data-type=hardbreak]`,
//   or the `br` of one written `\` or with spaces). A link's text is no
//   piece: a link in the title is its own `a`, with nothing put inside it
//   (a span there changes what typing at the link's end saves, attrs.ts), so
//   CSS finds it as an `a` in `.callout-header` before `.callout-title-end`.
// - Chrome, never in the document: `.callout-chrome` (`contenteditable=false`,
//   `mousedown` prevented) holding `button.callout-fold` (Part 1),
//   `button.callout-menu-button` (Part 3), `button.callout-add-column` and
//   `button.callout-add-photo` (Part 2); the callout menu is
//   `[role=menu].callout-menu` (Part 3). The part that draws the chrome (Part
//   1) puts the other parts' buttons in it through `PartSetup.chrome`.
// - Colours: one source, palette.css (`--craft-color-{blue,green,amber,red,
//   purple,gray}`); `.callout` gets `--callout-color` from
//   `data-callout-metadata` there.
//
// PARTS. Each part fills its own stub and CSS and edits nothing here:
// view.ts (Part 1), layout.ts (Part 2), authoring.ts (Part 3). A part gets
// a PartSetup and gives back a CalloutPart (types.ts); callouts() combines
// them after the contract's own plugin, in that order.
//
// TOOLS: marker.ts (parse a marker; change its sign, colour or type byte for
// byte), find.ts (forEachCallout, readCallout, calloutsAround), attrs.ts
// (calloutAttrsKey: the contract's decorations, built again only when the
// document changes).

import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { calloutAttrs } from "./attrs";
import { authoring } from "./authoring";
import { layout } from "./layout";
import type { BuildMenu, CalloutPart, CalloutSetup, ChromeButtons } from "./types";
import { view } from "./view";
import "./palette.css";

export interface CalloutBlocks {
  /** Every Milkdown plugin: the contract's attributes, then each part's. */
  plugins: MilkdownPlugin[];
  /** Adds the parts' items to Crepe's slash menu. */
  menu: BuildMenu;
  /** The parts' configs, run before any plugin. */
  config: (ctx: Ctx) => void;
}

/** The callouts of one editor (createCrepe). */
export function callouts(setup: CalloutSetup): CalloutBlocks {
  const chrome: ChromeButtons = (callout, editorView, current) =>
    parts.flatMap((part) => part.chrome?.(callout, editorView, current) ?? []);
  const parts: CalloutPart[] = [view, layout, authoring].map((part) => part({ ...setup, chrome }));
  return {
    plugins: [calloutAttrs, ...parts.flatMap((part) => part.plugins ?? [])].flat(),
    menu: (builder) => {
      for (const part of parts) part.menu?.(builder);
    },
    config: (ctx) => {
      for (const part of parts) part.config?.(ctx);
    },
  };
}

export type { CalloutSetup, CalloutPart, PartSetup, ChromeButtons, BuildMenu } from "./types";
