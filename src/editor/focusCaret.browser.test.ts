// A page focused from the keyboard has a caret to work with (black-box
// BB-14: on a page that starts with a numbered list or a code block, ⌘↑,
// ↓ ↓, ⌘→ and then typing showed nothing and the file stayed as it was).
//
// WebKit puts a caret at the start of an editable element it focuses (the
// accessibility focus the black box uses, Tab), but finds no place for one
// when the page starts with a numbered list item or a code block: the page
// had the focus and no caret, so the arrow keys and typing went nowhere.
// ⌘↑ didn't help, since ProseMirror's own caret was at the start already.
// Real key presses, the focus given to the page as the black box gives it.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import { serializedPageStore, tauriPageStore } from "../lib/api";
import { sameObsidianContent } from "../test/mdast";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { PageManager } from "./pageManager";

const TOKEN = "qzkeyszq";

const PAGES = {
  // CommonMark 0.31.2, example 286 (List items): the black box's repro.
  "Example 286.md": " 1.  A paragraph\n     with two lines.\n\n         indented code\n\n     > A block quote.\n",
  // Example 2 (Tabs): one indented code block.
  "Tabs.md": "  \tfoo\tbaz\t\tbim\n",
  // Example 127 (Fenced code blocks): a fence never closed.
  "Unclosed fence.md": "`````\n\n```\naaa\n",
  // A numbered list and nothing else.
  "Numbered.md": "1. one\n2. two\n3. three\n",
  // A code block, then text.
  "Code first.md": "```\ncode\n```\n\nAfter\n",
  // An indented code block and nothing else.
  "Only code.md": "    # foo\n",
};

let ws: TestWorkspace;
let manager: PageManager;
let container: HTMLDivElement;

beforeEach(async () => {
  ws = await createTestWorkspace(PAGES);
  container = document.createElement("div");
  document.body.appendChild(container);
  manager = new PageManager(serializedPageStore(tauriPageStore));
  manager.attach(container);
});

afterEach(async () => {
  manager.dispose();
  container.remove();
  await ws.dispose();
});

/**
 * Opens `path`, gives the page the focus as a keyboard or the accessibility
 * focus does (the element itself, not ProseMirror's `focus()`), presses
 * `keys`, types the token, and gives back what the page then writes, once
 * the token shows on the page.
 */
async function typedAfter(path: keyof typeof PAGES, keys: string): Promise<string> {
  expect(await manager.open(path)).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  expect(document.activeElement).toBe(view.dom);
  await userEvent.keyboard(keys + TOKEN);
  await expect.poll(() => view.dom.textContent ?? "", { timeout: 2000 }).toContain(TOKEN);
  await expect.poll(() => manager.session!.isDirty).toBe(true);
  const out = manager.session!.currentMarkdown();
  expect(sameObsidianContent(PAGES[path], out, { typed: TOKEN })).toBeNull();
  return out;
}

/** The black box's "type at line n": ⌘↑, ↓ n times, ⌘→. */
const line = (n: number) => `{Meta>}{ArrowUp}{/Meta}${"{ArrowDown}".repeat(n)}{Meta>}{ArrowRight}{/Meta}`;

describe("⌘↑, ↓, ⌘→, then typing (the black box's repro)", () => {
  // One line down is the paragraph's second line, two the code block (whose own
  // editor takes the keyboard), three the quote.
  test("on a page that starts with a numbered list item (example 286, three lines down)", async () => {
    expect(await typedAfter("Example 286.md", line(3))).toBe(
      "1. A paragraph\n   with two lines.\n\n   ```\n   indented code\n   ```\n\n   > A block quote." + TOKEN + "\n",
    );
  });

  test("into the code block in that list item (example 286, two lines down)", async () => {
    expect(await typedAfter("Example 286.md", line(2))).toBe(
      "1. A paragraph\n   with two lines.\n\n   ```\n   indented code" + TOKEN + "\n   ```\n\n   > A block quote.\n",
    );
  });

  // ⌘↑ hands the keyboard to the code block; ↓ on its one line leaves it
  // for the empty line the editor keeps below a code block that ends the page.
  test("on a page that is one code block (two lines down)", async () => {
    expect(await typedAfter("Tabs.md", line(2))).toBe(`\`\`\`\nfoo\tbaz\t\tbim\n\`\`\`\n\n${TOKEN}\n`);
  });

  // The token is typed in the code block's own editor, on its second line.
  test("on a page that is one unclosed fenced code block (one line down)", async () => {
    expect(await typedAfter("Unclosed fence.md", line(1))).toBe(`\`\`\`\`\n\n\`\`\`${TOKEN}\naaa\n\`\`\`\`\n`);
  });

  test("on a numbered list with no code (two lines down)", async () => {
    expect(await typedAfter("Numbered.md", line(2))).toBe(`1. one\n2. two\n3. three${TOKEN}\n`);
  });
});

describe("right after the focus", () => {
  test("typing on a page that starts with a numbered list types at its start", async () => {
    expect(await typedAfter("Numbered.md", "")).toBe(`1. ${TOKEN}one\n2. two\n3. three\n`);
  });

  test("typing on a page that starts with a code block types at its start", async () => {
    expect(await typedAfter("Code first.md", "")).toBe(`\`\`\`\n${TOKEN}code\n\`\`\`\n\nAfter\n`);
  });

  test("↓ on a page that starts with a numbered list goes to the next item", async () => {
    expect(await typedAfter("Numbered.md", "{ArrowDown}")).toBe(`1. one\n2. ${TOKEN}two\n3. three\n`);
  });

  // ⌘ with an arrow acts at the caret, unlike the other shortcuts.
  test("⌘→ on a page that starts with a numbered list goes to the end of its line", async () => {
    expect(await typedAfter("Numbered.md", "{Meta>}{ArrowRight}{/Meta}")).toBe(`1. one${TOKEN}\n2. two\n3. three\n`);
  });

  test("⌘→ on a page that starts with a code block goes to the end of its line", async () => {
    expect(await typedAfter("Code first.md", "{Meta>}{ArrowRight}{/Meta}")).toBe(`\`\`\`\ncode${TOKEN}\n\`\`\`\n\nAfter\n`);
  });
});

test("⌘↑ on a page focused without a caret shows the caret at its start", async () => {
  expect(await manager.open("Numbered.md")).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  const caretOnPage = () => {
    const selection = document.getSelection();
    return !!selection && selection.rangeCount > 0 && view.dom.contains(selection.anchorNode);
  };
  // WebKit found no place for a caret before the list's number.
  expect(caretOnPage()).toBe(false);
  await userEvent.keyboard("{Meta>}{ArrowUp}{/Meta}");
  expect(caretOnPage()).toBe(true);
  expect(document.getSelection()!.anchorNode!.textContent).toBe("one");
  expect(document.getSelection()!.anchorOffset).toBe(0);
});

// (It led to the page's title, where the next words renamed the page: outdentKey.ts.)
test("Shift+Tab right after the focus on a page that starts with a code block stays in the page", async () => {
  expect(await manager.open("Code first.md")).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(view.dom.contains(document.activeElement)).toBe(true);
  expect(manager.session!.isDirty).toBe(false);
});

test("Escape right after the focus on a page that starts with a code block leaves the focus on the page", async () => {
  expect(await manager.open("Code first.md")).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  // Not handed to the code block's own editor.
  expect(document.activeElement).toBe(view.dom);
});

// A shortcut pressed first acts as it did before BB-14's fix (the review of
// branch bb14-keys): ⌘A selected the whole page, so what's typed next
// replaces it. Putting the caret on the page first handed the keyboard to a
// code block at its start, so ⌘A selected nothing, the typing went into the
// code, and Backspace made the code block a paragraph.
describe("⌘A pressed first, on a page focused without a click", () => {
  /** Focuses the page as Tab does, lets it settle, presses ⌘A then `keys`,
   * and gives back what the page then writes. */
  async function afterSelectAll(path: keyof typeof PAGES, keys: string): Promise<string> {
    expect(await manager.open(path)).toBe(true);
    const view = manager.session!.view!;
    (view.dom as HTMLElement).focus();
    await new Promise((resolve) => setTimeout(resolve, 25));
    await userEvent.keyboard("{Meta>}a{/Meta}");
    // The keyboard stays with the page, not a code block's own editor.
    expect.soft(document.activeElement).toBe(view.dom);
    await userEvent.keyboard(keys);
    await expect.poll(() => manager.session!.isDirty).toBe(true);
    return manager.session!.currentMarkdown();
  }

  test("then typing replaces a page that starts with a code block", async () => {
    expect(await afterSelectAll("Code first.md", TOKEN)).toBe(`${TOKEN}\n`);
  });

  test.each(["Code first.md", "Only code.md", "Tabs.md", "Unclosed fence.md", "Numbered.md"] as const)("then Backspace empties %s", async (path) => {
    expect(await afterSelectAll(path, "{Backspace}")).toBe("");
  });
});

// Ctrl is the shortcut key on Windows and Linux (Ctrl+A selects all there),
// so a Ctrl shortcut leaves the keyboard with the page too.
test("Ctrl+A pressed first on a page that starts with a code block leaves the keyboard with the page", async () => {
  expect(await manager.open("Unclosed fence.md")).toBe(true);
  const view = manager.session!.view!;
  (view.dom as HTMLElement).focus();
  await new Promise((resolve) => setTimeout(resolve, 25));
  await userEvent.keyboard("{Control>}a{/Control}");
  expect(document.activeElement).toBe(view.dom);
  expect(manager.session!.isDirty).toBe(false);
});

// A code block has the keyboard itself. When undo took the block away, nothing had it: redo did nothing until a click.
test.each([
  ["on the page", "One\n\nTwo\n", "Two"],
  ["in a card", "> [!card]+ T\n>\n> Two\n", "Two"],
])("undo that takes away the code block being typed in leaves the keyboard with the page, and redo works: %s", async (_where, page, text) => {
  await ws.writeOutside("Page.md", page);
  expect(await manager.open("Page.md")).toBe(true);
  const view = manager.session!.view!;
  view.focus();
  let at = 0;
  view.state.doc.descendants((node, pos) => void (node.isText && node.text === text && (at = pos)));
  view.dispatch(view.state.tr.setBlockType(at, at + 2, view.state.schema.nodes.code_block));
  await expect.poll(() => container.querySelector(".cm-line")).not.toBeNull();
  await userEvent.click(container.querySelector(".cm-line")!);
  await userEvent.keyboard("x");
  const typed = manager.session!.currentMarkdown();
  expect(typed).not.toBe(page);
  for (let i = 0; i < 3 && manager.session!.currentMarkdown() !== page; i++) await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(manager.session!.currentMarkdown()).toBe(page);
  expect(document.activeElement).toBe(view.dom);
  for (let i = 0; i < 3 && manager.session!.currentMarkdown() !== typed; i++) await userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  expect(manager.session!.currentMarkdown()).toBe(typed);
});
