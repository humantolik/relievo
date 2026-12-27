// The list of open tasks and the pages they are on (lib/pageFacts.ts, pageContents.ts):
// the list reads a page that isn't open line by line, the editor reads it as Markdown,
// and they needn't agree on what is a task. A tick must: it either changes the one box it
// is of, or nothing. (The table is the reviewer's of 2026-12-24.)

import { afterEach, beforeEach, expect, test } from "vitest";
import "@milkdown/crepe/theme/common/style.css";
import "../styles.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { openTasks } from "../lib/pageFacts";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { stillOpen, type TaskPart } from "./pageContents";
import { PageManager } from "./pageManager";

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;
beforeEach(async () => {
  ws = await createTestWorkspace({ "Page.md": "", "Other.md": "Hi\n" });
  container = document.createElement("div");
  container.className = "editor-host";
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});
afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/** The page's open tasks as the editor has them, with `text` in its file. */
async function onPage(text: string): Promise<readonly TaskPart[]> {
  await manager.closeCurrent();
  await ws.writeOutside("Page.md", text);
  await manager.open("Page.md");
  await expect.poll(() => manager.getContents().page).toBe("Page.md");
  return stillOpen(manager.getContents().tasks);
}

const names = (tasks: readonly { text: string }[]) => tasks.map(({ text }) => text);
/** `all` without the one at `nth`. */
const less = <T,>(all: readonly T[], nth: number) => all.filter((_, i) => i !== nth);

const CASES: Record<string, string> = {
  "html comment": "- [ ] real\n\n<!--\n- [ ] commented out\n-->\n\n- [ ] after\n",
  "html comment one line": "- [ ] real\n<!-- - [ ] no -->\n- [ ] after\n",
  "indented code after a paragraph": "Example:\n\n    - [ ] sample\n\n- [ ] sample two\n",
  "autolink": "- [ ] read <https://example.com/a>\n- [ ] after\n",
  "bare url": "- [ ] read https://example.com/a_b_c?x=1&y=2 now\n- [ ] after\n",
  "entity": "- [ ] AT&amp;T bill\n- [ ] after\n",
  "tag": "- [ ] <u>under</u> line\n- [ ] after\n",
  "br": "- [ ] one<br>two\n- [ ] after\n",
  "math": "- [ ] solve $x^2$ now\n- [ ] after\n",
  "math only": "- [ ] $x^2$\n- [ ] after\n",
  "footnote": "- [ ] ask Sam[^1]\n- [ ] after\n\n[^1]: note\n",
  "inline footnote": "- [ ] ask Sam^[he knows] now\n- [ ] after\n",
  "picture with caption": "- [ ] ![Cup](./a.png)\n- [ ] after\n",
  "picture then words": "- [ ] ![Cup](./a.png) wash\n- [ ] after\n",
  "picture without caption": "- [ ] ![](./a.png)\n- [ ] after\n",
  "embed": "- [ ] ![[a.png]]\n- [ ] after\n",
  "item in item": "- - [ ] in\n- [ ] after\n",
  "quote in item": "- > - [ ] in\n- [ ] after\n",
  "card in item": "- [ ] outer\n  > [!note] Title\n  > - [ ] inner\n- [ ] after\n",
  "comment %%": "- [ ] a %%hidden%% b\n- [ ] after\n\n%%\n- [ ] hidden\n%%\n",
  "number in paragraph": "It has\n2. [ ] not a list\n\n- [ ] after\n",
  "math block": "$$\n- [ ] x\n$$\n\n- [ ] after\n",
  "div": "<div>\n- [ ] x\n</div>\n\n- [ ] after\n",
  "details": "<details><summary>More</summary>\n\n- [ ] x\n\n</details>\n\n- [ ] after\n",
  "heading in task": "- [ ] # Big\n- [ ] after\n",
  "block id": "- [ ] words ^abc123\n- [ ] after\n",
  "reference": "- [ ] see [the plan][p]\n- [ ] after\n\n[p]: ./Plan.md\n",
  "bold over lines": "- [ ] **bold\n  still** x\n- [ ] after\n",
  "hard break": "- [ ] one  \n  two\n- [ ] after\n",
  "backslash break": "- [ ] one\\\n  two\n- [ ] after\n",
  "soft": "- [ ] one\n  two\n- [ ] after\n",
  "next line": "- [ ]\n  words\n- [ ] after\n",
  "no-break space": "- [ ]\u00a0words\n- [ ] after\n",
  "emphasis inside word": "- [ ] a*b*c _\"d\"_ __init__ **\"q\"**x\n- [ ] after\n",
  "stars": "- [ ] *a **b* c** d\n- [ ] after\n",
  "long": `- [ ] ${"word ".repeat(120)}\n- [ ] after\n`,
  "setext": "- [ ] a\n  ---\n- [ ] after\n",
  "other states": "- [?] q\n- [!] w\n- [>] m\n- [/] p\n- [ ] after\n",
  "other state words": "- [ ] a\n- [?] b\n- [ ] c\n",
  "empty between": "- [ ] a\n- [ ]\n- [ ] c\n",
  "fence in item closed by dedent": "- item\n  ```\n  code\n\n- [ ] after\n",
  "tab after marker": "-\t[ ] a\n-\t[ ] b\n",
  "wide marker": "-      [ ] code\n- [ ] after\n",
  "4 spaces first": "    - [ ] code\n\n- [ ] after\n",
  "lazy": "text\n      - [ ] lazy\n\n- [ ] after\n",
  "link in brackets": "- [ ] [[a]] [b [c]](./d.md) [e](f g)\n- [ ] after\n",
  "highlight": "- [ ] ==a== b=c == d\n- [ ] after\n",
  "tilde": "- [ ] ~one~ ~~two~~\n- [ ] after\n",
  "escaped": "- [ ] 1\\. a \\_b\\_ \\# c\n- [ ] after\n",
  "empty label": "- [ ] [](./x.md)\n- [ ] after\n",
  "tag and field": "- [ ] pay #home [due:: 2026-01-01] 📅 2026-01-02\n- [ ] after\n",
  "same start": "Example:\n\n    - [ ] Buy\n\n- [ ] Buy milk\n- [ ] Buy bread\n",
  "email": "- [ ] write <sam@example.com>\n- [ ] after\n",
  "www": "- [ ] www.example.com\n- [ ] after\n",
  "code with spaces": "- [ ] run `` `a` `` and ` b `\n- [ ] after\n",
  "link title": "- [ ] [a](./b.md 'it''s')\n- [ ] after\n",
  "cr": "- [ ] a\r- [ ] b\r",
  "nbsp entity": "- [ ] a&nbsp;b\n- [ ] after\n",
  "table cell": "| a | b |\n|---|---|\n| - [ ] x | y |\n\n- [ ] after\n",
};

test.each(Object.entries(CASES))("%s: a tick is of that task, or nothing is changed", async (_, text) => {
  const page = await onPage(text);
  // On the open page.
  for (let nth = 0; nth < page.length; nth++) {
    await onPage(text);
    const { tasks } = manager.getContents();
    expect(manager.markHere(manager.contentsDoc!, stillOpen(tasks)[nth].pos, "x")).toEqual({ moved: false });
    expect(names(stillOpen(manager.getContents().tasks))).toEqual(names(less(page, nth)));
  }
  // In a file nobody has open: one character, and the page has the same tasks less one.
  for (const task of openTasks(text)) {
    await manager.closeCurrent();
    await ws.writeOutside("Page.md", text);
    await manager.open("Other.md");
    const { hash } = await tauriPageStore.readPage("Page.md");
    const done = await manager.markTask("Page.md", new Set([hash]), task, "x").catch(() => false);
    const now = await ws.read("Page.md");
    if (!done) expect(now).toBe(text);
    else {
      expect(Array.from(now).filter((c, i) => c !== Array.from(text)[i])).toEqual(["x"]);
      const left = names(await onPage(now));
      expect(page.map((_, nth) => names(less(page, nth)))).toContainEqual(left);
    }
  }
});
