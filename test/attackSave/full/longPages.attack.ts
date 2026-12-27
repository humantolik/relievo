// What typing costs on long pages, and whether they are saved right: a letter in
// the middle, one more save, and edits at both ends (node test/attackSave/full.mjs long).

import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { TextSelection } from "@milkdown/kit/prose/state";
import { PageManager } from "../../../src/editor/pageManager";
import { serializedPageStore, tauriPageStore } from "../../../src/lib/api";
import { createTestWorkspace } from "../../../src/test/workspace";
import { setting } from "../settings";

/** A page of `blocks` blocks, as another program wrote it (about 80 bytes a block). */
function longPage(blocks: number): string {
  const parts: string[] = [];
  for (let i = 0; i < blocks; i++) {
    const kind = i % 10;
    if (kind === 0) parts.push(`Section ${i}\n---`);
    else if (kind === 3) parts.push(`* item ${i} one\n* item ${i} two\n    * nested ${i}\n* item ${i} three`);
    else if (kind === 5) parts.push(`| a | b |\n|---|---|\n| ${i} | x |\n| y | z |`);
    else if (kind === 7) parts.push(`1) first ${i}\n2) second ${i}`);
    else if (kind === 8) parts.push(`> quote ${i} with [a link][r${i % 7}]\n> and more`);
    else parts.push(`Paragraph ${i} with some words in it, *emphasis* and a [link](https://x.example/${i}), long enough to look like a note.`);
  }
  for (let i = 0; i < 7; i++) parts.push(`[r${i}]: https://ref.example/${i}`);
  return `${parts.join("\n\n")}\n`;
}

test("long pages", async () => {
  const log: Record<string, unknown>[] = [];
  // The last one has a footnote given twice.
  for (const [blocks, more] of [[500, ""], [2000, ""], [5000, ""], [5000, "\n[^1]: one\n\nbetween\n\n[^1]: two\n"]] as const) {
    let text = longPage(blocks) + more;
    const ws = await createTestWorkspace({ "Page.md": text });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const manager = new PageManager(serializedPageStore(tauriPageStore), { autosaveMs: 600_000, maxWaitMs: 600_000 });
    manager.attach(container);
    const times: Record<string, number> = {};
    const timed = async (name: string, run: () => unknown) => {
      const started = performance.now();
      await run();
      times[name] = Math.round(performance.now() - started);
    };
    await timed("open", async () => expect(await manager.open("Page.md")).toBe(true));
    const session = manager.session!;
    const view = session.view!;
    /** Puts the caret at `Paragraph n `. */
    const caret = (n: number) => {
      const target = `Paragraph ${n} `;
      let pos = -1;
      view.state.doc.descendants((node, at) => {
        if (pos < 0 && node.isTextblock && node.textContent.startsWith(target)) pos = at + 1 + target.length;
        return pos < 0;
      });
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
      return target;
    };
    /** Types there, and in the text the file should be. */
    const type = async (n: number, keys: string) => {
      const target = caret(n);
      await userEvent.keyboard(keys);
      text = text.replace(target, `${target}${keys}`);
    };
    /** The longest the page stood still, from here on until `done`. */
    const stalls = () => {
      let [last, longest, on] = [performance.now(), 0, true];
      const tick = () => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
        if (on) setTimeout(tick, 0);
      };
      tick();
      return () => {
        on = false;
        return Math.round(longest);
      };
    };
    const middle = Math.floor(blocks / 20) * 10 + 1;
    await timed("caret", async () => {
      caret(middle);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    });
    const first = stalls();
    await type(middle, "x");
    // (The recovery copy is made meanwhile.)
    await new Promise((resolve) => setTimeout(resolve, 300));
    times["longest stall, first key"] = first();
    // The page as Markdown, as every save and recovery copy needs it.
    await timed("compose", () => session.pageMarkdown());
    await timed("save", () => session.flush());
    expect(await ws.read("Page.md")).toBe(text);
    const done = stalls();
    await timed("ten keys", () => type(middle, "abcdefghij"));
    times["longest stall while typing"] = done();
    await timed("compose again", () => session.pageMarkdown());
    await timed("save again", () => session.flush());
    expect(await ws.read("Page.md")).toBe(text);
    await type(1, "zz");
    await type(blocks - 9, "yy");
    await timed("compose, changed at both ends", () => session.pageMarkdown());
    await timed("save, changed at both ends", () => session.flush());
    expect(await ws.read("Page.md")).toBe(text);
    log.push({ blocks, bytes: text.length, ...(more && { "a footnote twice": "yes" }), ...times });
    await manager.closeCurrent();
    manager.dispose();
    container.remove();
    await ws.dispose();
  }
  await commands.writeText(`${setting("OUT")}/long.json`, JSON.stringify(log, null, 1));
}, 600_000);
