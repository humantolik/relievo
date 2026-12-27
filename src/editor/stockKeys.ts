// Milkdown's own shortcuts, with their keys from the app's table (lib/shortcuts.ts):
// a key changed there is changed here, and in the list a person opens with ⌘?.
//
// Its keys for headings 4 to 6 stay (the app offers three, and shows six), and so do
// ⌘[ and ⌘] in lists and tables, which the window takes first for Back and Forward.

import type { Ctx } from "@milkdown/kit/ctx";
import {
  blockquoteKeymap,
  bulletListKeymap,
  codeBlockKeymap,
  emphasisKeymap,
  headingKeymap,
  inlineCodeKeymap,
  orderedListKeymap,
  paragraphKeymap,
  strongKeymap,
} from "@milkdown/kit/preset/commonmark";
import { strikethroughKeymap } from "@milkdown/kit/preset/gfm";
import { keysOf } from "../lib/shortcuts";

export function stockKeys(ctx: Ctx) {
  ctx.update(strongKeymap.key, (keys) => ({ ...keys, ToggleBold: { ...keys.ToggleBold, shortcuts: keysOf("bold") } }));
  ctx.update(emphasisKeymap.key, (keys) => ({ ...keys, ToggleEmphasis: { ...keys.ToggleEmphasis, shortcuts: keysOf("italic") } }));
  ctx.update(inlineCodeKeymap.key, (keys) => ({ ...keys, ToggleInlineCode: { ...keys.ToggleInlineCode, shortcuts: keysOf("code") } }));
  ctx.update(strikethroughKeymap.key, (keys) => ({ ...keys, ToggleStrikethrough: { ...keys.ToggleStrikethrough, shortcuts: keysOf("strikethrough") } }));
  ctx.update(paragraphKeymap.key, (keys) => ({ ...keys, TurnIntoText: { ...keys.TurnIntoText, shortcuts: keysOf("text") } }));
  ctx.update(headingKeymap.key, (keys) => ({
    ...keys,
    TurnIntoH1: { ...keys.TurnIntoH1, shortcuts: keysOf("heading-1") },
    TurnIntoH2: { ...keys.TurnIntoH2, shortcuts: keysOf("heading-2") },
    TurnIntoH3: { ...keys.TurnIntoH3, shortcuts: keysOf("heading-3") },
  }));
  ctx.update(blockquoteKeymap.key, (keys) => ({ ...keys, WrapInBlockquote: { ...keys.WrapInBlockquote, shortcuts: keysOf("quote") } }));
  ctx.update(codeBlockKeymap.key, (keys) => ({ ...keys, CreateCodeBlock: { ...keys.CreateCodeBlock, shortcuts: keysOf("code-block") } }));
  ctx.update(bulletListKeymap.key, (keys) => ({ ...keys, WrapInBulletList: { ...keys.WrapInBulletList, shortcuts: keysOf("bullet-list") } }));
  ctx.update(orderedListKeymap.key, (keys) => ({ ...keys, WrapInOrderedList: { ...keys.WrapInOrderedList, shortcuts: keysOf("numbered-list") } }));
}
