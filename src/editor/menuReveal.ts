// What the `/` menu adds is seen: Milkdown's commands don't scroll, so a table
// made on the window's last line was left below its edge (tester 1, finding 8).

import type { BlockEditFeatureConfig } from "@milkdown/crepe/feature/block-edit";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";

type BuildMenu = NonNullable<BlockEditFeatureConfig["buildMenu"]>;

/** Runs `run`, then scrolls to the block it left where the caret's was, and to
 * the caret. */
function revealAfter(ctx: Ctx, run: (ctx: Ctx) => void) {
  const view = ctx.get(editorViewCtx);
  const at = view.state.selection.$from.before(1);
  run(ctx);
  // The block's own view draws it by the next frame.
  requestAnimationFrame(() => {
    if (view.isDestroyed) return;
    view.dispatch(view.state.tr.scrollIntoView());
    const block = at < view.state.doc.content.size ? view.nodeDOM(at) : null;
    if (block instanceof Element) block.scrollIntoView({ block: "nearest" });
  });
}

/** Every item of the menu `build` makes shows what it added. */
export const revealing =
  (build?: BuildMenu): BuildMenu =>
  (builder) => {
    build?.(builder);
    for (const group of builder.build()) {
      for (const item of group.items) {
        const run = item.onRun;
        if (run) item.onRun = (ctx) => revealAfter(ctx, run);
      }
    }
  };
