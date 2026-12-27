// The callout menu (Phase 4, Part 3, docs/phase4/plan.md): what a callout is,
// its colour and whether it folds; turning it into plain blocks; deleting it.
//
// It opens from the "⋯" button of the callout's chrome (index.ts: Part 1 draws
// the chrome) and from the keyboard: ⌘/ (Ctrl+/ elsewhere) in a callout, by the
// key's place, so it works on any layout. A column has no menu of its own:
// there ⌘/ opens the one of its columns.
//
// Type, colour and folding change only their own part of the marker, through
// marker.ts, so the file differs in those bytes and no others; choosing what
// is already so changes nothing. Each command is one undo step. Closing or
// opening by default also closes or opens it on screen (fold.ts).
//
// The menu itself is menu.ts.

import type { Ctx } from "@milkdown/kit/ctx";
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { shortcutName } from "../../lib/shortcuts";
import { calloutsAround, headerHasBody, hidesTitleRow, nameOf, readCallout, type Callout } from "./find";
import { isFolded, setFolded, toggleFold } from "./fold";
import { wordsBelow, wordsOf } from "./gridWords";
import { deleteCallout, intoPlainBlocks } from "./keys";
import { CALLOUT_COLORS, withFold, withMeta, withType, type Fold } from "./marker";
import { blockMenu, menuOf, opensMenu, type Group, type Item } from "./menu";
import type { ChromeButtons } from "./types";
import { dispatchAlone } from "./undo";

/** Opens "Turn into" for the block that is selected (turnIntoMenu.ts gives it: that module needs this one). */
let turnInto: ((view: EditorView) => void) | null = null;
export const givesTurnInto = (open: (view: EditorView) => void) => void (turnInto = open);

/** The types a callout can be turned into here. */
const TYPES = ["card", "toggle", "block"];

const FOLDS: [Fold, string][] = [
  ["", "Not foldable"],
  ["+", "Open by default"],
  ["-", "Closed by default"],
];

const hasMenu = (callout: Callout) => callout.parsed.type !== "col";

/** What the menu of `callout` offers. */
function groupsFor(view: EditorView, callout: Callout): Group[] {
  const { parsed, pos, markerPos, marker } = callout;
  const source = marker.attrs.source as string;
  const alone = (change: (tr: Transaction) => Transaction) => () => dispatchAlone(view, change(view.state.tr));
  const write = (next: string) => {
    if (next !== source) dispatchAlone(view, view.state.tr.setNodeAttribute(markerPos, "source", next));
  };
  const isLayout = parsed.type === "columns" || parsed.type === "gallery";
  const blocks: Group = {
    label: "Block",
    items: [
      ...(isLayout || !turnInto ? [] : [{ label: "Turn into…", run: () => (view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos))), turnInto!(view)) }]),
      { label: "Turn into plain blocks", run: alone((tr) => intoPlainBlocks(tr, pos)) },
      ...(parsed.type === "gallery" && wordsOf(callout).length > 0 ? [{ label: "Move text below", run: alone((tr) => wordsBelow(tr, pos)) }] : []),
      { label: "Delete", danger: true, run: alone((tr) => deleteCallout(tr, pos)) },
    ],
  };
  if (isLayout) return [blocks];
  const ours = TYPES.includes(parsed.type);
  const types: Item[] = TYPES.map((type) => ({
    label: nameOf(type),
    checked: parsed.type === type,
    run: () => parsed.type !== type && write(withType(source, type)),
  }));
  // One of Obsidian's own types stays what it is until another is chosen.
  if (!ours) types.unshift({ label: nameOf(parsed.type), checked: true, run: () => {} });
  const colors: Item[] = [null, ...CALLOUT_COLORS].map((color) => ({
    label: color ? nameOf(color) : "No color",
    color: color ?? "",
    checked: color === null ? !parsed.metaRaw : parsed.meta === color,
    run: () => (color === null ? parsed.metaRaw !== null : parsed.meta !== color) && write(withMeta(source, color)),
  }));
  const folds: Item[] = FOLDS.map(([fold, label]) => ({
    label,
    checked: parsed.fold === fold,
    run: () => {
      const closed = fold === "-";
      const next = withFold(source, fold);
      // Without a sign there is nothing to close: it opens by itself (fold.ts).
      if (next !== source) dispatchAlone(view, setFolded(view.state.tr.setNodeAttribute(markerPos, "source", next), pos, closed));
      // It is so already, but may be shown otherwise.
      else if (isFolded(view.state, pos) !== closed) toggleFold(view, pos);
    },
  }));
  return [{ label: "Type", items: types }, { label: "Color", items: colors }, { label: "Folding", items: folds }, blocks];
}

/**
 * The callout block whose own menu ⌘/ opens: the one selected as a whole, or the one the caret
 * is in, a column's columns for it. `itself`: only while the caret is in its title, or on
 * its first line when that is all it shows; on its other lines ⌘/ is the line's
 * (turnIntoMenu.ts).
 */
export function ownMenuAt({ selection }: EditorState, itself = false): Callout | null {
  const { node, from } = selection as { node?: Parameters<typeof readCallout>[0]; from: number };
  const selected = node ? readCallout(node, from) : null;
  if (selected && hasMenu(selected)) return selected;
  const { $from } = selection;
  const around = calloutsAround($from);
  const meant = around.filter(hasMenu).at(-1) ?? null;
  if (!itself || !meant) return meant;
  const inner = around.at(-1)!;
  // (Text in a grid is among its photos: there is no line of its own to turn.)
  if (inner.parsed.type === "gallery") return meant;
  if ($from.depth < 2 || $from.before(-1) !== inner.pos) return null;
  // Its one line of text, in the marker's paragraph or (made here) in one of its own.
  const only = inner === meant && hidesTitleRow(inner) && inner.node.childCount === (headerHasBody(inner) ? 1 : 2);
  if (only) return meant;
  return $from.index(-1) === 0 && ($from.pos <= inner.titleTo || inner.header.type.name !== "paragraph") ? meant : null;
}

/** Opens the menu of `callout`: under `button` when that was clicked, else under its first line. */
export function openCalloutMenu(view: EditorView, callout: Callout, button: HTMLElement | null) {
  const quote = view.nodeDOM(callout.pos);
  const own = quote instanceof HTMLElement ? quote.querySelector<HTMLElement>(":scope > .callout-chrome button.callout-menu-button") : null;
  menuOf(view)?.open({
    label: `${nameOf(callout.parsed.type)} options`,
    groups: groupsFor(view, callout),
    pos: callout.pos,
    button,
    // (The block's handle, left of it.)
    fromLeft: button !== null && button !== own,
    under: [view.nodeDOM(callout.headerPos), quote],
    says: button ?? own,
  });
}

export const calloutMenu = $prose(
  (_ctx: Ctx) =>
    new Plugin({
      key: new PluginKey("relievo-callout-menu"),
      view: blockMenu,
      props: {
        handleKeyDown: (view, event) => {
          if (!opensMenu(event)) return false;
          const meant = ownMenuAt(view.state, true);
          if (!meant) return false;
          event.preventDefault();
          openCalloutMenu(view, meant, null);
          return true;
        },
      },
    }),
);

const DOTS = [3.5, 8, 12.5].map((x) => `<circle cx="${x}" cy="8" r="1.3" />`).join("");

/** The "⋯" button for a callout's chrome; none in a page that can't be edited, and none for a column. */
export const menuButton: ChromeButtons = (callout, view, current) => {
  if (!view.editable || !hasMenu(callout)) return [];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "callout-menu-button";
  button.title = `Options (${shortcutName("block-menu")})`;
  button.setAttribute("aria-label", `${nameOf(callout.parsed.type)} options`);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" style="fill: currentColor; stroke: none">${DOTS}</svg>`;
  button.addEventListener("click", () => {
    const menu = menuOf(view);
    const now = current();
    if (!menu || !now || !view.editable) return;
    if (menu.openFor === now.pos) menu.close();
    else openCalloutMenu(view, now, button);
  });
  return [button];
};
