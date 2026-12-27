// Drag and drop with the real mouse: blocks in the editor by their handle,
// and sidebar rows. A block drag may only change the order of the page's
// blocks: every line comes back byte for byte, and the page means what the
// page with that block moved means (lib/blocks.mjs: no paragraphs joined,
// no list made loose, the block where it was dropped). A sidebar drag reorders pages
// through FORMAT's `order:` (the parent's front matter, or
// `.notebook-root.md` for the top level) and moves nothing; the order shown
// must be the one the files give, also after the app starts again.

import { test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { story, assert, bbTest, FIXTURES } from "./lib/story.mjs";
import { settle } from "./lib/check.mjs";
import { CraftApp } from "./lib/app.mjs";
import { judgeBlockDrag, DRAG_PAGE, DRAGGED } from "./lib/blocks.mjs";
import { splitFrontmatter } from "./lib/meaning.mjs";
import { formatOrder, reorderExpect } from "./lib/model.mjs";

const read = (s, rel) => readFileSync(join(s.ws, rel), "utf8");

// The text node of a block (a line the page shows), found fresh.
async function lineNode(app, text) {
  const e = await app.editor();
  const n = CraftApp.find(e, (x) => x.r === "AXStaticText" && x.f && x.f[3] > 0 && (x.v || "").includes(text))[0];
  if (!n) throw new Error(`the page doesn't show "${text}"`);
  return n;
}

// The block handle of the block holding `node`: hover the block; two
// 32-point squares show up left of it, level with its top ("+" and the
// grip ⋮⋮); the grip is the one nearer the text. (Found by looking:
// 2026-12-01 probe, paragraph, list item and image alike.)
export async function blockHandle(app, node) {
  const [x, y, , h] = node.f;
  await app.hover(x + Math.min(30, node.f[2] / 2), y + Math.min(h / 2, 9));
  await sleep(500);
  const main = CraftApp.find(await app.webArea(), (n) => n.sr === "AXLandmarkMain")[0];
  const cands = CraftApp.find(main, (n) => n.r === "AXGroup" && n.f && n.f[2] >= 16 && n.f[2] <= 40 && n.f[3] >= 16 && n.f[3] <= 40 && n.f[0] + n.f[2] <= x + 2 && n.f[0] > x - 320 && Math.abs(n.f[1] - y) <= 14 && !(n.c || []).length);
  cands.sort((a, b) => b.f[0] - a.f[0]);
  if (!cands.length) throw new Error(`no block handle shows next to "${(node.v || node.t || node.d || "").slice(0, 30)}"`);
  const [hx, hy, hw, hh] = cands[0].f;
  return { x: hx + hw / 2, y: hy + hh / 2, node: cands[0] };
}

// Drags the block holding `fromText` to just above (or below) the block
// holding `toText`.
async function dragBlock(s, fromText, toText, where = "above") {
  const app = s.app;
  const from = await lineNode(app, fromText);
  const handle = await blockHandle(app, from);
  const to = await lineNode(app, toText);
  const [tx, ty, , th] = to.f;
  const y = where === "above" ? ty + Math.min(4, th / 4) : ty + th - Math.min(4, th / 4);
  await app.dragAlong([handle, { x: handle.x + 4, y: handle.y + 6 }, { x: tx + 40, y }], { holdMs: 250, steps: 20, stepMs: 14, pauseMs: 500 });
  await sleep(800);
}

// After a block drag: the same lines, byte for byte, and the page the drop
// asked for (`want`: the page with that block moved), by meaning.
async function judgeDrag(s, page, before, want, what) {
  await settle(s.ws);
  const now = read(s, page);
  for (const f of judgeBlockDrag(before, now, want)) assert(false, `${what}: ${f.what}`, f.harm);
  // The page itself is judged above (a reorder changes what markdown-it
  // renders); every other file by the oracles as usual.
  await s.checker.check({ op: what, n: ++s.step }, { mayChange: new Set([page]), replaced: new Set([page]) });
}

const BLOCK_FILES = { "Blocks.md": DRAG_PAGE, "Other.md": "Another page.\n", "pic.png": readFileSync(join(FIXTURES, "images", "pic.png")) };

bbTest(test, "drag a paragraph above the one before it by its handle: only the order changes", async () => {
  await story("drag-paragraph", { files: BLOCK_FILES }, async (s) => {
    await s.act({ op: "open", page: "Blocks.md" });
    const before = read(s, "Blocks.md");
    await dragBlock(s, "Second paragraph beta.", "First paragraph alpha.", "above");
    await judgeDrag(s, "Blocks.md", before, DRAGGED.paragraph, "drag a paragraph up");
  });
});

bbTest(test, "drag the last list item to the top of its list: only the order changes", async () => {
  await story("drag-list-item", { files: BLOCK_FILES }, async (s) => {
    await s.act({ op: "open", page: "Blocks.md" });
    const before = read(s, "Blocks.md");
    await dragBlock(s, "item three", "item one", "above");
    await judgeDrag(s, "Blocks.md", before, DRAGGED.listItem, "drag a list item up");
  });
});

bbTest(test, "drag an image block above the first paragraph: only the order changes, the image stays linked", async () => {
  await story("drag-image", { files: BLOCK_FILES }, async (s) => {
    await s.act({ op: "open", page: "Blocks.md" });
    const before = read(s, "Blocks.md");
    const e = await s.app.editor();
    const img = CraftApp.find(e, (n) => n.r === "AXImage" && n.f)[0];
    assert(img, "the page doesn't show the picture", "hides data");
    const handle = await blockHandle(s.app, img);
    const to = await lineNode(s.app, "First paragraph alpha.");
    await s.app.dragAlong([handle, { x: handle.x + 4, y: handle.y - 6 }, { x: to.f[0] + 40, y: to.f[1] + 3 }], { holdMs: 250, steps: 24, stepMs: 14, pauseMs: 500 });
    await sleep(800);
    await judgeDrag(s, "Blocks.md", before, DRAGGED.image, "drag the image up");
  });
});

// ---- sidebar rows ----

// The titles the sidebar shows under a row (or at the top level).
async function shownOrder(app, parentTitles = []) {
  await app.waitFor(async () => (await app.sidebarRows()).length > 0, 15000, "the sidebar's rows");
  if (parentTitles.length) {
    const row = await app.findRow(parentTitles);
    if (row?.expandBtn && row.expanded === false) {
      await app.press(row.expandBtn);
      await sleep(400);
    }
  }
  const rows = await app.sidebarRows();
  let start = 0;
  let end = rows.length;
  for (let d = 0; d < parentTitles.length; d++) {
    const i = rows.findIndex((r, k) => k >= start && k < end && r.depth === d && r.title === parentTitles[d]);
    if (i < 0) return null;
    start = i + 1;
    end = i + 1;
    while (end < rows.length && rows[end].depth > d) end++;
  }
  return rows.slice(start, end).filter((r) => r.depth === parentTitles.length).map((r) => r.title);
}

// Drags the row `from` onto `to`: its top edge ("above"), its middle
// ("into") or its bottom edge ("below").
async function dragRow(s, parentTitles, from, to, where = "above") {
  const app = s.app;
  await shownOrder(app, parentTitles);
  const rows = await app.sidebarRows();
  const depth = parentTitles.length;
  const a = rows.find((r) => r.depth === depth && r.title === from)?.titleBtn?.f;
  const b = rows.find((r) => r.depth === depth && r.title === to)?.titleBtn?.f;
  if (!a || !b) throw new Error(`no sidebar rows ${from} and ${to}`);
  const y = where === "above" ? b[1] + 2 : where === "below" ? b[1] + b[3] - 2 : b[1] + b[3] / 2;
  await app.dragAlong([{ x: a[0] + 20, y: a[1] + a[3] / 2 }, { x: a[0] + 24, y: a[1] + a[3] / 2 + (b[1] > a[1] ? 6 : -6) }, { x: b[0] + 24, y }], { holdMs: 250, steps: 20, stepMs: 14, pauseMs: 700 });
  await sleep(1000);
}

const PAGES = {
  "Apple.md": "Apple page, linking [Cherry](./Cherry.md).\n",
  "Banana.md": "Banana page.\n",
  "Cherry.md": "Cherry page.\n",
  "Parent.md": "---\nstatus: keep me\norder:\n  - Gamma   # first, by hand\n  - Alpha\n---\nParent page.\n",
  "Parent/Alpha.md": "Alpha.\n",
  "Parent/Beta.md": "Beta.\n",
  "Parent/Gamma.md": "Gamma.\n",
  "Loose.md": "---\norder: Two, One\n---\nA page whose order: isn't a list.\n",
  "Loose/One.md": "One.\n",
  "Loose/Two.md": "Two.\n",
};

bbTest(test, "drag a top-level page above another: the order goes into .notebook-root.md, the sidebar shows it, also after starting again; no page changes", async () => {
  await story("drag-row-top", { files: PAGES }, async (s) => {
    const before = await shownOrder(s.app);
    assert(JSON.stringify(before) === JSON.stringify(formatOrder(s.ws, "")), `before the drag the sidebar shows ${JSON.stringify(before)}, FORMAT says ${JSON.stringify(formatOrder(s.ws, ""))}`, "cosmetic");
    await dragRow(s, [], "Cherry", "Apple", "above");
    await settle(s.ws);
    await s.checker.check({ op: "drag Cherry above Apple", n: ++s.step }, reorderExpect(null));
    assert(existsSync(join(s.ws, ".notebook-root.md")), "no .notebook-root.md after reordering the top level", "hides data");
    const files = formatOrder(s.ws, "");
    const shown = await shownOrder(s.app);
    assert(files.indexOf("Cherry") < files.indexOf("Apple"), `.notebook-root.md doesn't put Cherry before Apple:\n${read(s, ".notebook-root.md")}`, "hides data");
    assert(JSON.stringify(shown) === JSON.stringify(files), `the sidebar shows ${JSON.stringify(shown)}, the files say ${JSON.stringify(files)}`, "cosmetic");
    await s.act({ op: "relaunch" });
    const again = await shownOrder(s.app);
    assert(JSON.stringify(again) === JSON.stringify(files), `after starting again the sidebar shows ${JSON.stringify(again)}, the files say ${JSON.stringify(files)}`, "hides data");
  });
});

bbTest(test, "drag a subpage above its sibling: the parent's order: changes only in its entries, the comment and other keys stay byte for byte", async () => {
  await story("drag-row-children", { files: PAGES }, async (s) => {
    const fmBefore = splitFrontmatter(read(s, "Parent.md"));
    const before = await shownOrder(s.app, ["Parent"]);
    assert(JSON.stringify(before) === JSON.stringify(["Gamma", "Alpha", "Beta"]), `Parent's children show as ${JSON.stringify(before)}, FORMAT says Gamma, Alpha, Beta`, "cosmetic");
    await dragRow(s, ["Parent"], "Beta", "Gamma", "above");
    await settle(s.ws);
    await s.checker.check({ op: "drag Beta above Gamma", n: ++s.step }, reorderExpect("Parent.md"));
    const text = read(s, "Parent.md");
    const fm = splitFrontmatter(text);
    assert(fm.body === fmBefore.body, `Parent's text changed:\n${text}`, "changes meaning");
    const lines = fm.fm.split("\n");
    assert(lines.includes("  - Gamma   # first, by hand"), `the commented entry changed:\n${fm.fm}`, "changes meaning");
    assert(lines.includes("status: keep me"), `another key changed:\n${fm.fm}`, "changes meaning");
    const files = formatOrder(s.ws, "Parent");
    assert(JSON.stringify(files) === JSON.stringify(["Beta", "Gamma", "Alpha"]), `order: now gives ${JSON.stringify(files)}, the drag asked for Beta, Gamma, Alpha:\n${fm.fm}`, "hides data");
    const shown = await shownOrder(s.app, ["Parent"]);
    assert(JSON.stringify(shown) === JSON.stringify(files), `the sidebar shows ${JSON.stringify(shown)}, the files say ${JSON.stringify(files)}`, "cosmetic");
  });
});

// Dropping onto the middle of a row doesn't nest pages (2026-12-01 probe:
// nothing happens; HANDOFF lists "drag to reorder" only, "Move to…" nests).
// What must hold: nothing moves or changes but the order, and the sidebar
// shows what the files say. This also passes if the drag never reached the
// app (nothing would change either): it can't tell "ignored" from "missed".
bbTest(test, "drop a page onto the middle of another page's row: no page moves or changes, the sidebar shows what the files say", async () => {
  await story("drag-row-onto", { files: PAGES }, async (s) => {
    await dragRow(s, [], "Cherry", "Banana", "into");
    const d = await s.app.dialog();
    if (d) {
      s.log("a dialog after dropping onto a row:", (await import("./lib/driver.mjs")).textOf(d));
      await s.app.cancelDialog();
    }
    await settle(s.ws);
    await s.checker.check({ op: "drop Cherry onto Banana", n: ++s.step }, reorderExpect(null));
    const files = formatOrder(s.ws, "");
    const shown = await shownOrder(s.app);
    assert(JSON.stringify(shown) === JSON.stringify(files), `the sidebar shows ${JSON.stringify(shown)}, the files say ${JSON.stringify(files)}`, "cosmetic");
  });
});

// FORMAT: manual reordering isn't available on such a page, so nothing may
// change; like the story above, this also passes if the drag never landed.
bbTest(test, "a page whose order: isn't a list: dragging its subpages changes no file", async () => {
  await story("drag-row-loose", { files: PAGES }, async (s) => {
    const before = read(s, "Loose.md");
    await dragRow(s, ["Loose"], "Two", "One", "above");
    await settle(s.ws);
    await s.checker.check({ op: "drag in a page whose order: isn't a list", n: ++s.step }, {});
    assert(read(s, "Loose.md") === before, `Loose.md was rewritten:\n${read(s, "Loose.md")}`, "changes meaning");
  });
});
