// What index.ts hands each part of Phase 4 and takes back from it
// (docs/phase4/plan.md). Types only.

import type { BlockEditFeatureConfig } from "@milkdown/crepe/feature/block-edit";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { EditorSetup } from "../editorSetup";
import type { Callout } from "./find";

/** Adds items to Crepe's slash menu (its BlockEdit `buildMenu`). */
export type BuildMenu = NonNullable<BlockEditFeatureConfig["buildMenu"]>;

/** What createCrepe gives the callouts (editorSetup.ts). */
export interface CalloutSetup {
  /** Stores an added image and gives the link to write (Part 2's "Add photos"); absent in tests that don't upload. */
  images?: EditorSetup["images"];
}

/**
 * The buttons of one callout's chrome, `.callout-chrome` (index.ts): `callout`
 * as it was when the chrome was drawn, `current()` the same callout read again
 * from the document as it is now (null once it is gone), for a click.
 */
export type ChromeButtons = (callout: Callout, view: EditorView, current: () => Callout | null) => HTMLElement[];

/** What a part is given. */
export interface PartSetup extends CalloutSetup {
  /** Every part's chrome buttons for a callout, in the parts' order (index.ts). The part that draws the chrome asks for them. */
  chrome: ChromeButtons;
}

/** What a part gives back; index.ts combines them. */
export interface CalloutPart {
  /** Milkdown plugins (`$prose`, `$inputRule`, `$view`, …), used after the contract's own. */
  plugins?: (MilkdownPlugin | MilkdownPlugin[])[];
  /** Runs before any plugin, to change another plugin's schema or options (`ctx.update(…)`). */
  config?: (ctx: Ctx) => void;
  /** Slash-menu items. */
  menu?: BuildMenu;
  /** Buttons for a callout's chrome; none for a callout they don't apply to. */
  chrome?: ChromeButtons;
}
