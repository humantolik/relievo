// Keys at every edge of every callout block in the real editor (WebKit, real key
// presses). Each row is a page with its caret (`█`), the keys, and the page
// with its caret after them, as the file would have it with a `█` typed there.
// After each key no callout marker may be anywhere but at the start of its
// callout (authoringPage.ts); each change is taken back by undo; and the file
// says what the page did (opened again, it would be written alike).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { AuthoringPage, CARET, settle } from "./authoringPage";
import { forEachCallout } from "./find";

let page: AuthoringPage;

beforeEach(async () => {
  page = new AuthoringPage();
  await page.setUp();
});

afterEach(() => page.tearDown());

/** name, page, keys, page after them. */
type Row = [name: string, before: string, keys: string[], after: string];

const without = (text: string) => text.replace(CARET, "");
const ENTER = "{Enter}";
const BACKSPACE = "{Backspace}";
const DELETE = "{Delete}";

const COLUMNS = "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n";

function rows(table: Row[]) {
  test.each(table)("%s", async (_name, before, keys, after) => {
    await page.open(before);
    const start = page.markdown;
    await page.press(...keys);
    const written = page.markdown;
    expect(page.withCaret()).toBe(after);
    if (written !== start && keys.length === 1 && keys[0].startsWith("{")) await page.expectOneUndo(start);
    await page.saved();
  });
}

describe("Enter in a title", () => {
  rows([
    ["starts the body right below it", "> [!card]+ Title█\n", [ENTER], "> [!card]+ Title\n> █\n"],
    ["with a body there already", "> [!card]+ Title█\n> Body\n", [ENTER], "> [!card]+ Title\n> █\n>\n> Body\n"],
    ["with a list right below it", "> [!toggle]- Details█\n> - Item 1\n> - Item 2\n", [ENTER], "> [!toggle]- Details\n> █\n> - Item 1\n> - Item 2\n"],
    ["with a list after a blank line", "> [!card]+ Title█\n>\n> - a\n", [ENTER], "> [!card]+ Title\n> █\n>\n> - a\n"],
    ["with a line and a list right below it", "> [!card]+ Title█\n> Body\n> - a\n", [ENTER], "> [!card]+ Title\n> █\n>\n> Body\n> - a\n"],
    ["in its middle", "> [!card]+ Ti█tle\n> Body\n", [ENTER], "> [!card]+ Ti\n> █tle\n>\n> Body\n"],
    ["in bold text", "> [!card]+ **Ti█tle**\n", [ENTER], "> [!card]+ **Ti**\n> **█tle**\n"],
    ["at its start: a line above the callout", "> [!card]+ █Title\n> Body\n", [ENTER], "<br />\n\n> [!card]+ █Title\n> Body\n"],
    ["when it is empty", "> [!card]+ █\n", [ENTER], "> [!card]+\n> █\n"],
    ["over a setext underline", "> [!note] Title█\n> ---\n> Body.\n", [ENTER], "> [!note] Title\n> ---\n> █\n>\n> Body.\n"],
    ["three callouts deep", "> > > [!toggle]- Title█\n", [ENTER], "> > > [!toggle]- Title\n> > > █\n"],
    ["in a list item", "- > [!tip]- Title█\n", [ENTER], "- > [!tip]- Title\n  > █\n"],
    ["with ⇧, the same", "> [!card]+ Title█\n> Body\n", ["{Shift>}{Enter}{/Shift}"], "> [!card]+ Title\n> █\n>\n> Body\n"],
  ]);

  test.each([
    ["> [!card]+ Title█\n"],
    ["> [!card]+ Title█\n> Body\n"],
    ["> [!toggle]- Details█\n> - Item 1\n"],
    ["> [!card]+ Title█\n>\n> - a\n"],
    ["> [!card]+ Title█\n> Body\n> - a\n"],
    ["> [!card]+ Title█\n>\n> > [!toggle]- Inner\n"],
  ])("and nothing typed there leaves every byte as it was: %j", async (before) => {
    await page.open(before);
    await page.press(ENTER);
    expect(await page.saved()).toBe(without(before));
  });

  // Right below the title these would be a part of its line, and mean something else.
  test.each([
    ["a lone link, which is a subpage card", "[Brief](./Brief.md)"],
    ["a lone wikilink", "[[Brief]]"],
    ["a lone picture", "![](a.png)"],
    ["an HTML block", "<div>x</div>"],
  ])("the body's first line stays a block of its own when it is %s", async (_what, line) => {
    await page.open("> [!card]+ Title█\n");
    await page.press(ENTER);
    await page.paste(line);
    expect(await page.saved()).toBe(`> [!card]+ Title\n>\n> ${line}\n`);
  });

  test("text that would mean something under a line is escaped there as in the file", async () => {
    for (const [typed, line] of [
      ["===", "\\==="],
      ["| - |", "\\| - |"],
      ["a =", "a ="],
    ]) {
      await page.open("> [!card]+ Title█\n");
      await page.press(ENTER, typed);
      expect(page.markdown).toBe(`> [!card]+ Title\n> ${line}\n`);
      await page.saved();
    }
  });

  test("with a part of it selected, that part goes", async () => {
    await page.open("> [!card]+ Title█\n> Body\n");
    const at = page.place("Title")!;
    page.view.dispatch(page.view.state.tr.setSelection(TextSelection.create(page.view.state.doc, at + 1, at + 4)));
    await page.press(ENTER);
    expect(page.withCaret()).toBe("> [!card]+ T\n> █e\n>\n> Body\n");
  });

  test("the new line takes a list, a heading, the / menu", async () => {
    await page.open("> [!card]+ Title█\n");
    await page.press(ENTER, "- ", "a");
    expect(page.markdown).toBe("> [!card]+ Title\n>\n> - a\n");
    await page.open("> [!card]+ Title█\n");
    await page.press(ENTER, "# Head");
    expect(page.markdown).toBe("> [!card]+ Title\n>\n> # Head\n");
    await page.open("> [!card]+ Title█\n");
    await page.press(ENTER, "/toggle", ENTER, "Inner");
    expect(await page.saved()).toBe("> [!card]+ Title\n>\n> > [!toggle]- Inner\n");
  });
});

describe("Enter in a body", () => {
  rows([
    ["starts a paragraph", "> [!card]+ Title\n> Body█\n", [ENTER], "> [!card]+ Title\n> Body\n>\n> █\n"],
    ["in a line's middle", "> [!card]+ Title\n> Bo█dy\n", [ENTER], "> [!card]+ Title\n> Bo\n>\n> █dy\n"],
    ["on an empty last line, out of the callout", "> [!card]+ Title\n> Body█\n", [ENTER, ENTER], "> [!card]+ Title\n> Body\n\n█\n"],
    ["and before what comes after it", "> [!card]+ Title\n> Body█\n\nAfter\n", [ENTER, ENTER], "> [!card]+ Title\n> Body\n\n█\n\nAfter\n"],
    ["out of a callout with only a title", "> [!card]+ Title█\n\nAfter\n", [ENTER, ENTER], "> [!card]+ Title\n\n█\n\nAfter\n"],
    ["out of a nested one, into the outer", "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body█\n", [ENTER, ENTER], "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body\n>\n> █\n"],
    ["and then out of that", "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body█\n", [ENTER, ENTER, ENTER], "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body\n\n█\n"],
    ["out of a column, below all of them", COLUMNS.replace("Left", "Left█") + "\nAfter\n", [ENTER, ENTER], `${COLUMNS}\n█\n\nAfter\n`],
    ["out of a colored block", "> [!block|amber]\n> Text█\n", [ENTER, ENTER], "> [!block|amber]\n> Text\n\n█\n"],
    ["after a list", "> [!card]+ Title\n> - a█\n", [ENTER, ENTER], "> [!card]+ Title\n> - a\n>\n> █\n"],
    ["after a list, out of the callout", "> [!card]+ Title\n> - a█\n", [ENTER, ENTER, ENTER], "> [!card]+ Title\n> - a\n\n█\n"],
    ["on an empty line in the middle, another one", "> [!card]+ Title\n>\n> One█\n>\n> Two\n", [ENTER, ENTER], "> [!card]+ Title\n>\n> One\n>\n> <br />\n>\n> █\n>\n> Two\n"],
    ["with ⇧, a line break", "> [!card]+ Title\n> Bo█dy\n", ["{Shift>}{Enter}{/Shift}"], "> [!card]+ Title\n> Bo\\\n> █dy\n"],
    ["out of an empty colored block, which stays", "> [!block|amber]\n> █\n\nAfter\n", [ENTER], "> [!block|amber]\n\n█\n\nAfter\n"],
    ["out of an empty column", COLUMNS.replace("Left", "█"), [ENTER], `${COLUMNS.replace("\n> > Left", "")}\n█\n`],
    ["on an emptied first line, out of a card", "> [!card]+ Title\n> B█\n", [BACKSPACE, ENTER], "> [!card]+ Title\n\n█\n"],
    ["on an emptied first line with a list below it", "> [!card]+ Title\n> B█\n> - a\n", [BACKSPACE, ENTER], "> [!card]+ Title\n> █\n>\n> - a\n"],
    ["a plain quote still ends as before", "> Text█\n", [ENTER, ENTER], "> Text\n\n█\n"],
  ]);

  test("an empty last line isn't written, one the file has is", async () => {
    await page.open("> [!card]+ Title\n> Body█\n\nAfter\n");
    await page.press(ENTER);
    expect(await page.saved()).toBe("> [!card]+ Title\n> Body\n\nAfter\n");
    const file = "> [!card]+ Title\n>\n> <br />\n\nAfter\n";
    await page.open(file.replace("After", "After█"));
    await page.press("!");
    expect(await page.saved()).toBe(file.replace("After", "After!"));
  });
});

describe("Backspace", () => {
  rows([
    ["at a title's start: plain blocks", "> [!card]+ █Title\n> Body\n", [BACKSPACE], "█Title\n\nBody\n"],
    ["with everything in it", "> [!toggle|blue]- █Details\n> - Item 1\n\nAfter\n", [BACKSPACE], "█Details\n\n- Item 1\n\nAfter\n"],
    ["in a nested one", "> [!card]+ One\n>\n> > [!toggle]- █Two\n> > Body\n", [BACKSPACE], "> [!card]+ One\n>\n> █Two\n>\n> Body\n"],
    ["with a callout in it, which stays", "> [!card]+ █One\n>\n> > [!toggle]- Two\n> > Body\n", [BACKSPACE], "█One\n\n> [!toggle]- Two\n> Body\n"],
    ["in a list item", "- a\n\n  > [!tip]- █Title\n  > Body\n", [BACKSPACE], "- a\n\n  █Title\n\n  Body\n"],
    ["over a setext underline", "> [!note] █Title\n> ---\n> Body.\n", [BACKSPACE], "█Title\n\nBody.\n"],
    ["with an empty title", "> [!card]+ █\n>\n> Body\n", [BACKSPACE], "█Body\n"],
    ["in a callout with nothing in it: an empty line", "One\n\n> [!card]+ █\n\nTwo\n", [BACKSPACE], "One\n\n█\n\nTwo\n"],
    ["with ⌥", "> [!card]+ █Title\n> Body\n", ["{Alt>}{Backspace}{/Alt}"], "█Title\n\nBody\n"],
    ["with ⌘", "> [!card]+ █Title\n> Body\n", ["{Meta>}{Backspace}{/Meta}"], "█Title\n\nBody\n"],
    ["as ⌃H", "> [!card]+ █Title\n> Body\n", ["{Control>}h{/Control}"], "█Title\n\nBody\n"],
    ["further on in a title, a letter", "> [!card]+ T█itle\n", [BACKSPACE], "> [!card]+ █itle\n"],
    ["a word, with ⌥", "> [!card]+ Main foc█us\n", ["{Alt>}{Backspace}{/Alt}"], "> [!card]+ Main █us\n"],
    ["a title's first word, with ⌥", "> [!card]+ Ma█in\n", ["{Alt>}{Backspace}{/Alt}"], "> [!card]+ █in\n"],
    ["back to a title's start, with ⌘", "> [!card|blue]+ Main foc█us\n> Body\n", ["{Meta>}{Backspace}{/Meta}"], "> [!card|blue]+ █us\n> Body\n"],
    ["where the body starts, the line joins the title", "> [!card]+ Title\n> █Body\n", [BACKSPACE], "> [!card]+ Title█Body\n"],
    ["after a blank line too", "> [!card]+ Title\n>\n> █Body\n", [BACKSPACE], "> [!card]+ Title█Body\n"],
    ["with a list right below that line", "> [!card]+ Title\n> █Body\n> - a\n", [BACKSPACE], "> [!card]+ Title█Body\n> - a\n"],
    ["and becomes an empty title", "> [!card]+\n> █Body\n", [BACKSPACE], "> [!card]+ █Body\n"],
    ["in bold, too", "> [!card]+\n>\n> **█Body**\n", [BACKSPACE], "> [!card]+ █**Body**\n"],
    ["in a colored block: a plain line", "> [!block|amber]\n> █Text\n", [BACKSPACE], "█Text\n"],
    ["after a blank line too, in a colored block", "> [!block|amber]\n>\n> █Text\n>\n> More\n", [BACKSPACE], "█Text\n\nMore\n"],
    ["in a photo grid: plain images", "> [!gallery]\n> █![](a.png)\n> ![](b.png)\n", [BACKSPACE], "█![](a.png)\n![](b.png)\n"],
  ]);

  rows([
    ["at a column's start, back to the column before", COLUMNS.replace("Right", "█Right"), [BACKSPACE], COLUMNS.replace("Left", "Left█")],
    ["at the first column's start, back out of them", `Before\n\n${COLUMNS.replace("Left", "█Left")}`, [BACKSPACE], `Before█\n\n${COLUMNS}`],
    ["at the start of the page, nothing", COLUMNS.replace("Left", "█Left"), [BACKSPACE], COLUMNS.replace("Left", "█Left")],
    ["in an empty column, that column goes", COLUMNS.replace("Right", "█"), [BACKSPACE], "> [!columns]\n>\n> > [!col]\n> > Left█\n"],
    ["in an empty first column", COLUMNS.replace("Left", "█"), [BACKSPACE], "> [!columns]\n>\n> > [!col]\n> > █Right\n"],
    ["in the only column, plain blocks", "> [!columns]\n>\n> > [!col]\n> > █Left\n", [BACKSPACE], "█Left\n"],
    ["in the only column, empty", "One\n\n> [!columns]\n>\n> > [!col]\n> > █\n\nTwo\n", [BACKSPACE], "One\n\n█\n\nTwo\n"],
  ]);

  rows([
    ["right below a callout, onto its last line", "> [!card]+ Title\n> Body\n\n█After\n", [BACKSPACE], "> [!card]+ Title\n> Body█After\n"],
    ["below its last paragraph", "> [!card]+ Title\n>\n> Body\n\n█After\n", [BACKSPACE], "> [!card]+ Title\n>\n> Body█After\n"],
    ["below one with only a title, into its body", "> [!card]+ Title\n\n█After\n\nMore\n", [BACKSPACE], "> [!card]+ Title\n> █After\n\nMore\n"],
    ["below an empty colored block, into its body", "> [!block|amber]\n\n█After\n", [BACKSPACE], "> [!block|amber]\n> █After\n"],
    ["below a colored block with an empty line", "> [!block|amber]\n\n█After\n\nMore\n", [BACKSPACE], "> [!block|amber]\n> █After\n\nMore\n"],
    ["below a nested one with only a title", "> [!card]+ One\n>\n> > [!toggle]- Two\n\n█After\n", [BACKSPACE], "> [!card]+ One\n>\n> > [!toggle]- Two\n> > █After\n"],
    ["below columns, only the caret", `${COLUMNS}\n█After\n`, [BACKSPACE], `${COLUMNS.replace("Right", "Right█")}\nAfter\n`],
    ["below a photo grid, only the caret", "> [!gallery]\n> ![](a.png)\n\n█After\n", [BACKSPACE], "> [!gallery]\n> ![](a.png)█\n\nAfter\n"],
    ["on an empty line below a callout, that line goes", "> [!card]+ Title\n> Body\n\n█\n\nAfter\n", [BACKSPACE], "> [!card]+ Title\n> Body█\n\nAfter\n"],
    ["in a list's first item below a callout, the item becomes a line", "> [!card]+ Title\n> Body\n\n- █a\n- b\n", [BACKSPACE], "> [!card]+ Title\n> Body\n\n█a\n\n- b\n"],
  ]);
});

test("Backspace that joins a body line to its title keeps the blank line below it", async () => {
  await page.open("█\n");
  await page.press("/toggle", ENTER, "T", ENTER, "x", ENTER, "- ", "a");
  expect(page.markdown).toBe("> [!toggle]- T\n> x\n>\n> - a\n");
  page.caretAt(page.place("x")!);
  await page.press(BACKSPACE);
  expect(await page.saved()).toBe("> [!toggle]- Tx\n>\n> - a\n");
});

describe("Delete", () => {
  rows([
    ["at a title's end, the body's first line joins it", "> [!card]+ Title█\n> Body\n", [DELETE], "> [!card]+ Title█Body\n"],
    ["after a blank line too", "> [!card]+ Title█\n>\n> Body\n", [DELETE], "> [!card]+ Title█Body\n"],
    ["at an empty title's end", "> [!card]+ █\n> Body\n", [DELETE], "> [!card]+ █Body\n"],
    ["right before a callout: plain blocks", "Before█\n\n> [!card]+ Title\n> Body\n", [DELETE], "Before█\n\nTitle\n\nBody\n"],
    ["and then their text", "Before█\n\n> [!card]+ Title\n> Body\n", [DELETE, DELETE], "Before█Title\n\nBody\n"],
    ["as ⌃K", "Before█\n\n> [!card]+ Title\n> Body\n", ["{Control>}k{/Control}"], "Before█\n\nTitle\n\nBody\n"],
    ["with ⌥", "Before█\n\n> [!card]+ Title\n> Body\n", ["{Alt>}{Delete}{/Alt}"], "Before█\n\nTitle\n\nBody\n"],
    ["in a list right before one", "- a█\n\n> [!note] Title\n", [DELETE], "- a█\n\nTitle\n"],
    ["on an empty line before one, that line goes", "One\n\n█\n\n> [!card]+ Title\n", [DELETE], "One\n\n> [!card]+ █Title\n"],
    ["on an empty line before a colored block", "One\n\n█\n\n> [!block|amber]\n> Text\n", [DELETE], "One\n\n> [!block|amber]\n> █Text\n"],
    ["in a body before a nested one", "> [!card]+ One\n> Body█\n>\n> > [!toggle]- Two\n", [DELETE], "> [!card]+ One\n> Body█\n>\n> Two\n"],
    ["at a callout's end, the next line's text joins it", "> [!card]+ Title\n> Body█\n\nAfter\n", [DELETE], "> [!card]+ Title\n> Body█After\n"],
    ["at its last paragraph's end", "> [!card]+ Title\n>\n> Body█\n\nAfter\n\nMore\n", [DELETE], "> [!card]+ Title\n>\n> Body█After\n\nMore\n"],
    ["with only a title, the line becomes its body", "> [!card]+ Title█\n\nAfter\n", [DELETE], "> [!card]+ Title█\n> After\n"],
    ["with a list after it, the first item's text", "> [!card]+ Title\n>\n> Body█\n\n- a\n- b\n", [DELETE], "> [!card]+ Title\n>\n> Body█a\n\n- b\n"],
    ["with a callout after it, that one becomes plain", "> [!card]+ Title\n>\n> Body█\n\n> [!note] N\n> x\n", [DELETE], "> [!card]+ Title\n>\n> Body█\n\nN\n\nx\n"],
    ["with a divider after it, that is selected", "> [!card]+ Title\n>\n> Body█\n\n***\n", [DELETE], "> [!card]+ Title\n>\n> Body\n\n***\n(hr selected)"],
    ["with code after it, the caret goes into it", "> [!card]+ Title\n>\n> Body█\n\n```\nx\n```\n", [DELETE], "> [!card]+ Title\n>\n> Body\n\n```\n█x\n```\n"],
    ["on an empty colored block's line, the next line comes up to it", "> [!block|amber]\n> █\n\nAfter\n", [DELETE], "> [!block|amber]\n> █After\n"],
    ["at the start of a list below a callout, a letter", "> [!card]+ Title\n\n- █ab\n\n> [!tip] T\n", [DELETE], "> [!card]+ Title\n\n- █b\n\n> [!tip] T\n"],
    ["at a column's end, nothing", COLUMNS.replace("Left", "Left█"), [DELETE], COLUMNS.replace("Left", "Left█")],
    ["at the last column's end, nothing", `${COLUMNS.replace("Right", "Right█")}\nAfter\n`, [DELETE], `${COLUMNS.replace("Right", "Right█")}\nAfter\n`],
    ["in a table's last cell before a callout, nothing", "| a  |\n| -- |\n| x█ |\n\n> [!card]+ Title\n", [DELETE], "| a  |\n| -- |\n| x█ |\n\n> [!card]+ Title\n"],
    ["at the last column's end before a callout, nothing", `${COLUMNS.replace("Right", "Right█")}\n> [!card]+ Title\n`, [DELETE], `${COLUMNS.replace("Right", "Right█")}\n> [!card]+ Title\n`],
    ["on an empty line of a body before a nested callout, that line goes", "> [!card]+ One\n>\n> a\n>\n> █\n>\n> > [!note] Two\n", [DELETE], "> [!card]+ One\n>\n> a\n>\n> > [!note] █Two\n"],
    ["at the end of the page, nothing", "> [!card]+ Title\n> Body█\n", [DELETE], "> [!card]+ Title\n> Body█\n"],
  ]);
});

describe("a selection that only touches a callout", () => {
  const DOWN = "{Shift>}{ArrowDown}{/Shift}";
  const CARD = "> [!card]+ Title\n> Body\n";

  /** Selects from the caret to where the text of the callout of `type` starts, or before its marker. */
  async function selectTo(type: string, beforeMarker: boolean) {
    const { state } = page.view;
    let to = -1;
    forEachCallout(state.doc, (callout) => {
      if (callout.parsed.type === type && callout.pos > state.selection.from) to = beforeMarker ? callout.markerPos : (callout.bodyFrom !== null && type !== "card" ? callout.bodyFrom : callout.titleFrom + 1);
    });
    page.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, state.selection.from, to)));
  }

  test.each([
    ["typed over", "x", "Abx█\n\n"],
    ["deleted", BACKSPACE, "Ab█\n\n"],
    ["deleted forward", DELETE, "Ab█\n\n"],
    ["split", ENTER, "Ab\n\n█\n\n"],
  ])("%s, leaves the callout alone", async (_what, key, above) => {
    for (const beforeMarker of [true, false]) {
      for (const [type, block] of [["card", CARD], ["block", "> [!block|amber]\n> Text\n"], ["columns", COLUMNS]] as const) {
        await page.open(`Ab█cd\n\n${block}`);
        await selectTo(type, beforeMarker && type !== "columns" ? true : type === "columns");
        await page.press(key);
        expect(page.withCaret(), type).toBe(above + block);
      }
    }
  });

  test("from the end of a line, a delete takes nothing and typing goes on there", async () => {
    await page.open(`Above█\n\n${CARD}`);
    await selectTo("card", true);
    await page.press(BACKSPACE);
    expect(page.withCaret()).toBe(`Above█\n\n${CARD}`);
    await selectTo("card", true);
    await page.press("x");
    expect(page.withCaret()).toBe(`Abovex█\n\n${CARD}`);
  });

  test("from one column into the next", async () => {
    await page.open(COLUMNS.replace("Left", "Le█ft"));
    await selectTo("col", false);
    await page.press("x");
    expect(page.markdown).toBe(COLUMNS.replace("Left", "Lex"));
  });

  test("pasted over", async () => {
    await page.open(`Ab█cd\n\n${CARD}`);
    await selectTo("card", true);
    await page.paste("new");
    expect(page.markdown).toBe(`Abnew\n\n${CARD}`);
  });

  test("⇧↓ still goes on through the callout, and what is selected then goes", async () => {
    await page.open(`Above█\n\n${CARD}\nBelow\n`);
    for (let i = 0; i < 4; i++) await page.press(DOWN);
    expect(page.view.state.selection.$head.parent.textContent).toBe("Below");
    await page.press("x");
    expect(page.markdown).not.toContain("[!card]");
    expect(page.markdown).toContain("Abovex");
  });
});

describe("Tab", () => {
  rows([
    ["to the next column", COLUMNS.replace("Left", "Le█ft"), ["{Tab}"], COLUMNS.replace("Right", "█Right")],
    ["⇧Tab to the one before", COLUMNS.replace("Right", "Ri█ght"), ["{Shift>}{Tab}{/Shift}"], COLUMNS.replace("Left", "Left█")],
    ["from the last column, out of them", `${COLUMNS.replace("Right", "Right█")}\nAfter\n`, ["{Tab}"], `${COLUMNS}\n█After\n`],
    ["⇧Tab from the first column, out of them", `Before\n\n${COLUMNS.replace("Left", "█Left")}`, ["{Shift>}{Tab}{/Shift}"], `Before█\n\n${COLUMNS}`],
    ["to a column with nothing in it", "> [!columns]\n>\n> > [!col]\n> > Left█\n>\n> > [!col]\n", ["{Tab}"], "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > █\n"],
    ["in a list in a column, the item goes in as anywhere", "> [!columns]\n>\n> > [!col]\n> > - a\n> > - b█\n", ["{Tab}"], "> [!columns]\n>\n> > [!col]\n> > - a\n> >   - b█\n"],
  ]);
});

describe("arrows", () => {
  rows([
    ["↑ above a callout that starts the page: a line there", "> [!card]+ Ti█tle\n> Body\n", ["{ArrowUp}", "x"], "x█\n\n> [!card]+ Title\n> Body\n"],
    ["above a colored block", "> [!block|amber]\n> Te█xt\n", ["{ArrowUp}", "x"], "x█\n\n> [!block|amber]\n> Text\n"],
    ["above columns", COLUMNS.replace("Left", "Le█ft"), ["{ArrowUp}", "x"], `x█\n\n${COLUMNS}`],
    ["↓ below a callout that ends the page", "> [!card]+ Title\n> Body█\n", ["{ArrowDown}", "x"], "> [!card]+ Title\n> Body\n\nx█\n"],
    ["below a nested one", "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body█\n", ["{ArrowDown}", "x"], "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body\n\nx█\n"],
  ]);

  test("↑ above a callout writes nothing until something is typed there", async () => {
    await page.open("> [!card]+ Ti█tle\n");
    const writes = page.ws.writes().length;
    await page.press("{ArrowUp}");
    expect(await page.saved()).toBe("> [!card]+ Title\n");
    // Only the caret mark of this test is taken out of the file.
    expect(page.ws.writes().length - writes).toBeLessThanOrEqual(1);
  });

  test("no arrow is ever trapped: ↓ and ↑, → and ← go through every block of a page", async () => {
    const all = `Start\n\n> [!card]+ One\n> Body\n>\n> > [!toggle]+ Two\n> > - a\n>\n> > [!block|amber]\n> > Text\n\n${COLUMNS}\nEnd\n`;
    for (const [from, key, to] of [
      ["█Start", "{ArrowDown}", "End"],
      ["End█", "{ArrowUp}", "Start"],
      ["█Start", "{ArrowRight}", "End"],
      ["End█", "{ArrowLeft}", "Start"],
    ]) {
      await page.open(all.replace(without(from), from));
      const reached = () => page.view.state.selection.$head.parent.textContent === to;
      for (let i = 0; i < 90 && !reached(); i++) await userEvent.keyboard(key);
      expect(reached(), `${key} from ${from}`).toBe(true);
      expect(page.markdown).toBe(all);
    }
  });
});

describe("keys that change a block's type", () => {
  const KEYS: Record<string, string> = {
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`⌘⌥${n}`, `{Meta>}{Alt>}${n}{/Alt}{/Meta}`])),
    "⌘⌥C": "{Meta>}{Alt>}c{/Alt}{/Meta}",
    "⇧⌘B": "{Meta>}{Shift>}b{/Shift}{/Meta}",
  };

  test.each(Object.entries(KEYS))("%s leaves a title as it is", async (_name, keys) => {
    for (const before of ["> [!card]+ Ti█tle\n> Body\n", "> [!card]+ █\n", "> [!note] Title█\n> ---\n"]) {
      await page.open(before);
      const start = page.markdown;
      await page.press(keys);
      expect(page.markdown).toBe(start);
    }
  });

  rows([
    ["a heading of a body line", "> [!card]+ Title\n> Bo█dy\n", [KEYS["⌘⌥2"]], "> [!card]+ Title\n>\n> ## Bo█dy\n"],
    ["a list", "> [!card]+ Title\n> Bo█dy\n", [KEYS["⌘⌥8"]], "> [!card]+ Title\n>\n> - Bo█dy\n"],
    ["a list of the middle one of three lines", "> [!card]+ Title\n> One\n> T█wo\n> Three\n", [KEYS["⌘⌥8"]], "> [!card]+ Title\n> One\n>\n> - T█wo\n>\n> Three\n"],
    ["a quote", "> [!card]+ Title\n> Bo█dy\n", [KEYS["⇧⌘B"]], "> [!card]+ Title\n>\n> > Bo█dy\n"],
    ["`- ` typed at a body line's start", "> [!card]+ Title\n> █Body\n", ["- "], "> [!card]+ Title\n>\n> - █Body\n"],
    ["`1. `", "> [!card]+ Title\n> One\n> █Two\n", ["1. "], "> [!card]+ Title\n> One\n>\n> 1. █Two\n"],
    ["`# `", "> [!card]+ Title\n> █Body\n", ["# "], "> [!card]+ Title\n>\n> # █Body\n"],
    ["`- ` in a title is text", "> [!card]+ █\n", ["- x"], "> [!card]+ - x█\n"],
  ]);

  test("with the whole page selected, titles stay titles", async () => {
    await page.open("Text\n\n> [!card]+ Title█\n> Body\n");
    const start = page.markdown;
    await page.press("{Meta>}a{/Meta}", KEYS["⌘⌥1"], KEYS["⌘⌥C"]);
    expect(page.markdown).toBe(start);
  });

  test("a quote around whole callouts is one", async () => {
    await page.open("> [!card]+ Title█\n> Body\n\nAfter\n");
    const { doc } = page.view.state;
    page.view.dispatch(page.view.state.tr.setSelection(TextSelection.create(doc, 4, doc.content.size - 1)));
    await page.press(KEYS["⇧⌘B"]);
    expect(page.markdown).toBe("> > [!card]+ Title\n> > Body\n>\n> After\n");
  });
});

describe("text for a block with no title of its own", () => {
  rows([
    ["typed in an empty colored block of a file, it is its body", "> [!block|amber]█\n", ["Text"], "> [!block|amber]\n> Text█\n"],
    ["in an empty column", "> [!columns]\n>\n> > [!col]█\n>\n> > [!col]\n", ["Text"], "> [!columns]\n>\n> > [!col]\n> > Text█\n>\n> > [!col]\n"],
    ["with a list in it", "> [!block|amber]█\n> - a\n", ["Text"], "> [!block|amber]\n> Text█\n> - a\n"],
    ["a card's title stays its title", "> [!card]+ █\n", ["Text"], "> [!card]+ Text█\n"],
    ["a title the file gives one can be edited", "> [!block|amber] Title█\n> Text\n", ["!"], "> [!block|amber] Title!█\n> Text\n"],
    ["a `/` on an empty body line of a header opens the menu", "> [!card]+ Title\n> B█\n", [BACKSPACE, "/toggle", ENTER, "Inner"], "> [!card]+ Title\n>\n> > [!toggle]- Inner█\n"],
  ]);
});

// The events and the text an input method makes, as ProseMirror's own tests do it.
test.each([
  ["an empty column", "> [!columns]\n>\n> > [!col]\n", "col", "> [!columns]\n>\n> > [!col]\n> > かな\n"],
  ["an empty colored block", "> [!block|amber]\n", "block", "> [!block|amber]\n> かな\n"],
])("text composed in %s is its body", async (_what, file, type, after) => {
  await page.open(file);
  forEachCallout(page.view.state.doc, (callout) => callout.parsed.type === type && page.caretAt(callout.titleFrom));
  await settle();
  const { dom } = page.view;
  const text = document.createTextNode("かな");
  dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  dom.dispatchEvent(new CompositionEvent("compositionupdate", { data: "かな", bubbles: true }));
  getSelection()!.getRangeAt(0).insertNode(text);
  getSelection()!.collapse(text, 2);
  await settle();
  expect(text.isConnected, "the text being composed stays where it is").toBe(true);
  dom.dispatchEvent(new CompositionEvent("compositionend", { data: "かな", bubbles: true }));
  await settle(150);
  expect(page.markdown).toBe(after);
  await page.press("{Meta>}z{/Meta}");
  expect(page.markdown, "after one undo").toBe(file);
});

// The app moves such text to a line of its own: that is a part of the edit, not a step of its own.
test.each<[string, string, string[], string, string, string]>([
  ["in an empty column", "> [!columns]\n>\n> > [!col]█\n>\n> > [!col]\n", [], " Text", "> [!columns]\n>\n> > [!col]\n>\n> > [!col]\n", "> [!columns]\n>\n> > [!col]\n> > Text\n>\n> > [!col]\n"],
  ["on a title's empty body line", "> [!card]+ Title\n> B█\n", [BACKSPACE], "Text", "> [!card]+ Title\n", "> [!card]+ Title\n> Text\n"],
])("one undo takes back text dictated %s", async (_what, file, first, text, before, after) => {
  await page.open(file);
  await page.press("{Shift}", ...first);
  await settle(600);
  page.view.dispatch(page.view.state.tr.insertText(text));
  expect(page.markdown).toBe(after);
  await page.press("{Meta>}z{/Meta}");
  expect(page.markdown).toBe(before);
  await page.press("{Meta>}{Shift>}z{/Shift}{/Meta}");
  expect(page.markdown).toBe(after);
});

describe("Markdown typed and pasted", () => {
  const NOTE = "> [!note]- Pasted\n> Body\n> > [!tip] Inner\n";
  const nested = (text: string) => text.replace(/^(?=.)/gm, "> ");

  test("`> [!card] ` typed on a line is a card, and Enter gives it a body", async () => {
    await page.open("█\n");
    await page.press("> ", "[[!card|blue]", " Title", ENTER, "Body");
    expect(await page.saved()).toBe("> [!card|blue] Title\n> Body\n");
  });

  // Where a callout is pasted it comes in whole, whatever is there.
  test.each([
    ["on an empty line", "One\n\n█\n\nTwo\n", `One\n\n${NOTE}\nTwo\n`],
    ["on an empty line of a card", "> [!card]+ Title\n> Body\n>\n> █\n", `> [!card]+ Title\n> Body\n>\n${nested(NOTE)}`],
    ["at the end of a title", "> [!card]+ Title█\n> Body\n", `> [!card]+ Title\n>\n${nested(NOTE)}>\n> Body\n`],
    ["in the middle of a line", "One█Two\n", `One\n\n${NOTE}\nTwo\n`],
    ["at the end of a body", "> [!card]+ Title\n> Body█\n", `> [!card]+ Title\n> Body\n>\n${nested(NOTE)}`],
    ["in a column", "> [!columns]\n>\n> > [!col]\n> > █\n", `> [!columns]\n>\n> > [!col]\n> >\n${nested(nested(NOTE))}`],
  ])("a callout from Obsidian %s", async (_where, before, after) => {
    await page.open(before);
    await page.paste(NOTE);
    expect(await page.saved()).toBe(after);
  });

  test("a callout copied from the page into another one stays whole", async () => {
    await page.open(`${NOTE}\n> [!card]+ Title\n> Body\n>\n> █\n`);
    // From in its marker's line to its end, as a selection over it copies it.
    await page.pasteCopyOf(2, page.view.state.doc.child(0).nodeSize - 2);
    expect(await page.saved()).toBe(`${NOTE}\n> [!card]+ Title\n> Body\n>\n${nested(NOTE)}`);
  });

  test("two paragraphs in a title: the first goes on in it, the second below", async () => {
    await page.open("> [!card]+ Ti█tle\n> Body\n");
    await page.paste("One\n\nTwo\n");
    expect(page.withCaret()).toBe("> [!card]+ TiOne\n>\n> Two█tle\n> Body\n");
    await page.saved();
  });

  test.each([
    ["colored block", "> [!block|amber]█\n", "> [!block|amber]\n> Pasted text\n"],
    ["column", "> [!columns]\n>\n> > [!col]█\n", "> [!columns]\n>\n> > [!col]\n> > Pasted text\n"],
    ["card with a title", "> [!card]+ Title█\n", "> [!card]+ TitlePasted text\n"],
  ])("text in a %s", async (_what, before, after) => {
    await page.open(before);
    await page.paste("Pasted text");
    expect(await page.saved()).toBe(after);
  });

  // A page from elsewhere: nothing in it loses what it is, or goes to a title Obsidian hides.
  const PAGE = "# Head\n\nText\n\n- [ ] Task\n\n| a  | b  |\n| :- | :- |\n| 1  | 2  |\n";
  const deeper = (text: string) => text.trimEnd().replace(/^/gm, "> ").replace(/ $/gm, "") + "\n";
  test.each<[string, string, string, (body: string) => string]>([
    ["a new colored block", "█\n", "Colored block", (body) => `> [!block|amber]\n${deeper(body)}`],
    ["a new column", "█\n", "Columns", (body) => `> [!columns]\n>\n> > [!col]\n${deeper(deeper(body))}>\n> > [!col]\n`],
    ["a new photo grid", "█\n", "Photo grid", (body) => `> [!gallery]\n\n${body}`],
    ["a column the file has empty", "> [!columns]\n>\n> > [!col]█\n", "", (body) => `> [!columns]\n>\n> > [!col]\n> >\n${deeper(deeper(body))}`],
    ["a colored block the file has empty", "> [!block|amber]█\n", "", (body) => `> [!block|amber]\n>\n${deeper(body)}`],
  ])("a page pasted into %s is all there, each thing as it was", async (_where, before, item, after) => {
    for (const pasted of [PAGE, "- a\n- b\n", "```js\nlet x;\n```\n", "> Quote\n\nText\n"]) {
      await page.open(before);
      if (item) await page.pick(item);
      await page.paste(pasted);
      expect(page.markdown).toBe(after(pasted));
      await page.saved();
    }
  });

  test.each<[string, string, string, string]>([
    ["its first line of text is the title", "> [!card]+█\n", PAGE, `> [!card]+ Head\n>\n${deeper(PAGE.slice(8))}`],
    ["a list is its body", "> [!card]+█\n", "- a\n- b\n", "> [!card]+\n>\n> - a\n> - b\n"],
    ["so is code", "> [!toggle]-█\n", "```js\nlet x;\n```\n", "> [!toggle]-\n>\n> ```js\n> let x;\n> ```\n"],
  ])("pasted into a card with nothing in it, %s", async (_what, before, pasted, after) => {
    await page.open(before);
    await page.paste(pasted);
    expect(await page.saved()).toBe(after);
  });

  test.each<[string, string, string]>([
    ["a page", PAGE, `> [!card]+ TitleHead\n>\n${deeper(PAGE.slice(8))}>\n> Body\n`],
    ["a table", "| a  | b  |\n| :- | :- |\n| 1  | 2  |\n", "> [!card]+ Title\n>\n> | a  | b  |\n> | :- | :- |\n> | 1  | 2  |\n>\n> Body\n"],
    ["a quote and text", "> Quote\n\nText\n", "> [!card]+ Title\n>\n> > Quote\n>\n> Text\n>\n> Body\n"],
    ["two paragraphs", "One\n\nTwo\n", "> [!card]+ TitleOne\n>\n> Two\n>\n> Body\n"],
  ])("pasted at the end of a title, %s goes between it and the body, which stays the card's", async (_what, pasted, after) => {
    const card = "> [!card]+ Title█\n> Body\n";
    await page.open(card);
    await page.paste(pasted);
    expect(page.markdown).toBe(after);
    await page.saved();
    await page.open(card);
    await page.press("!");
    await page.paste(pasted);
    await page.press("{Meta>}z{/Meta}");
    expect(page.markdown, "after one undo").toBe(card.replace("█", "!"));
  });

  // Right below a quote's or a nested list's text, a line goes on in it (a lazy line).
  test.each<[string, string, string, string]>([
    ["a card", "- a█\n- b\n", "> [!card]+ P\n> Body\n\nAfter\n", "- a\n  > [!card]+ P\n  > Body\n\n  After\n- b\n"],
    ["a list", "- a█\n- b\n", "One\n\n- n\n\nAfter\n", "- aOne\n  - n\n\n  After\n- b\n"],
    ["other text, with a list below it,", "- a█\n- b\n", "One\n\nTwo\n\n- n\n", "- aOne\n\n  Two\n  - n\n- b\n"],
    ["a quote, in a card", "> [!card]+ T\n> - a█\n> - b\n", "> q\n\nAfter\n", "> [!card]+ T\n> - a\n>   > q\n>\n>   After\n> - b\n"],
  ])("in a list item, text after %s has a blank line above it, or it would be read as part of that", async (_what, before, pasted, after) => {
    await page.open(before);
    await page.paste(pasted);
    expect(await page.saved()).toBe(after);
  });

  test("text right after code in a list item stays right after it", async () => {
    await page.open("- a\n  ```js\n  x\n  ```\n  After█\n- b\n");
    await page.press("!");
    expect(await page.saved()).toBe("- a\n  ```js\n  x\n  ```\n  After!\n- b\n");
  });

  test("words from a website go where the caret is: into an empty title, a title, a column's first line", async () => {
    const data = new DataTransfer();
    data.setData("text/html", "<b>Two</b> words");
    data.setData("text/plain", "Two words");
    for (const [before, after] of [
      ["> [!card]+█\n", "> [!card]+ **Two** words\n"],
      ["> [!card]+ T█\n> Body\n", "> [!card]+ T**Two** words\n> Body\n"],
      ["> [!columns]\n>\n> > [!col]█\n", "> [!columns]\n>\n> > [!col]\n> > **Two** words\n"],
    ]) {
      await page.open(before);
      await userEvent.keyboard("{Shift}");
      page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      await settle();
      expect(await page.saved()).toBe(after);
    }
  });

  test("two paragraphs pasted into a column just added start right below its marker", async () => {
    await page.open("> [!columns]\n>\n> > [!col]\n> > One█\n");
    await userEvent.click(page.callout("columns").querySelector(".callout-add-column")!);
    await page.paste("Two\n\nThree\n");
    expect(await page.saved()).toBe("> [!columns]\n>\n> > [!col]\n> > One\n>\n> > [!col]\n> > Two\n> >\n> > Three\n");
  });

  test.each<[string, string, string]>([
    ["in a card's title", "> [!card]+ Ti█tle\n> Body\n", "> [!card]+ Ti\n>\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n>\n> tle\n> Body\n"],
    ["between two lines of a card's body", "> [!card]+ T\n> One█\n> Two\n", "> [!card]+ T\n> One\n>\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n>\n> Two\n"],
    ["at the start of a line of its body", "> [!card]+ T\n> One\n> █Two\n", "> [!card]+ T\n> One\n>\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n>\n> Two\n"],
    ["at the start of a line on the page", "One\n█Two\n", "One\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nTwo\n"],
    ["between two lines on the page", "One█\nTwo\n", "One\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nTwo\n"],
  ])("a table pasted %s takes nothing into its last cell", async (_where, before, after) => {
    await page.open(before);
    await page.paste("| a | b |\n| --- | --- |\n| 1 | 2 |\n");
    // No line break is left at a line's end, which would show as an empty line.
    page.view.state.doc.descendants((node) => void (node.isTextblock && expect(node.lastChild?.type.name).not.toBe("hardbreak")));
    expect(await page.saved()).toBe(after);
  });

  // From the first of two marks to the second, to an empty line of the page and into the middle of another card's line.
  const CARD = "> [!card|blue]+ Title\n> One\n>\n> Two\n>\n> - a\n> - b\n";
  const COLS = "> [!columns]\n>\n> > [!col]\n> > One\n> >\n> > Two\n>\n> > [!col]\n> > Three\n";
  test.each<[string, string, string, string, string, string]>([
    ["a word of a card", CARD, "|Two|", "Two", "Two\n", "> XTwoY\n"],
    ["two paragraphs of a card", CARD, "|One|Two|", "One\n\nTwo", "One\n\nTwo\n", "> XOne\n>\n> TwoY\n"],
    ["a title and what is below it", CARD, "|Title|Two|", "Title\nOne\n\nTwo", "Title\nOne\n\nTwo\n", "> XTitle\n> One\n>\n> TwoY\n"],
    ["a list and the line above it", CARD, "|Two|b|", "Two\n\n- a\n- b", "Two\n\n- a\n- b\n", "> XTwo\n>\n> - a\n> - bY\n"],
    ["a toggle's text in a card", `> [!card]+ C\n>\n${deeper("> [!toggle]- T\n> One\n>\n> Two\n")}`, "|One|Two|", "One\n\nTwo", "One\n\nTwo\n", "> XOne\n>\n> TwoY\n"],
    ["a word of a plain quote", "> One Two\n", "|Two|", "Two", "> Two\n", "> XTwoY\n"],
    ["text over two columns", COLS, "|Two|Three|", "Two\n\nThree", "Two\n\nThree\n", "> XTwo\n>\n> ThreeY\n"],
  ])("%s is copied as its text, with nothing of the block around it", async (_what, source, marked, plain, onPage, inCard) => {
    await page.open(`${source}\n<br />\n\nEnd\n\n> [!card]+ Other\n> XY\n`);
    const marks = marked.split("|").filter(Boolean);
    const from = page.place(marks[0])!;
    const to = page.place(marks.at(-1)!)! + marks.at(-1)!.length;
    page.view.dispatch(page.view.state.tr.setSelection(TextSelection.create(page.view.state.doc, from, to)));
    const data = new DataTransfer();
    page.view.dom.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    expect(data.getData("text/plain").trimEnd()).toBe(plain);
    const pasteAt = async (pos: number) => {
      page.caretAt(pos);
      page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      await settle();
    };
    await pasteAt(page.place("XY")! + 1);
    expect(page.markdown).toBe(`${source}\n<br />\n\nEnd\n\n> [!card]+ Other\n${inCard}`);
    await page.press("{Meta>}z{/Meta}");
    await pasteAt(page.place("End")! - 2);
    expect(page.markdown).toBe(`${source}\n${onPage}\nEnd\n\n> [!card]+ Other\n> XY\n`);
  });

  test("a card with a body line made here is copied whole", async () => {
    await page.open("> [!card]+ Title█\n");
    await page.press(ENTER, "Body");
    page.view.dispatch(page.view.state.tr.setSelection(TextSelection.atEnd(page.view.state.doc)));
    await page.pasteCopyOf(0, page.view.state.doc.child(0).nodeSize);
    expect(page.markdown).toBe("> [!card]+ Title\n> Body\n\n> [!card]+ Title\n> Body\n");
  });
});

/**
 * Drops the page's first block on a half of the line that holds `text`, by the
 * event the browser sends at the end of a drag: ProseMirror's own drop handling
 * does the rest. One drag with the real mouse is the last test here.
 */
async function dropFirstBlock(text: string, half: "top" | "bottom") {
  await userEvent.keyboard("{Shift}");
  const { view } = page;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
  view.dragging = { slice: view.state.selection.content(), move: true };
  const line = Array.from(page.editor.querySelectorAll<HTMLElement>("p")).filter((p) => p.textContent!.includes(text)).at(-1)!;
  const { left, top, bottom } = line.getBoundingClientRect();
  const at = { clientX: left + 60, clientY: half === "top" ? top + 3 : bottom - 3 };
  view.dom.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), ...at }));
  view.dragging = null;
  await settle();
}

describe("dropped on the first line of a callout", () => {
  const CARD = "> [!card]+ Title\n> Body\n";
  const NOTE = "> [!tip] Drag me\n> x\n";
  const LINE = "Drag me\n";

  // The upper half shows the line above it, the lower half the one below the block.
  test.each([
    ["a line above a card's title: above the card", LINE, CARD, "Title", "top", `${LINE}\n${CARD}`],
    ["a callout there", NOTE, CARD, "Title", "top", `${NOTE}\n${CARD}`],
    ["a line above a column's text: the column's first", LINE, COLUMNS, "Left", "top", COLUMNS.replace("Left", "Drag me\n> >\n> > Left")],
    ["a callout there", NOTE, COLUMNS, "Left", "top", COLUMNS.replace("> > Left", "> >\n> > > [!tip] Drag me\n> > > x\n> >\n> > Left")],
    ["a line above a colored block's text: its first", LINE, "> [!block|amber]\n> Text\n", "Text", "top", "> [!block|amber]\n> Drag me\n>\n> Text\n"],
    ["a line below a card's title: in the card", LINE, CARD, "Title", "bottom", `${CARD}>\n> Drag me\n`],
  ])("%s", async (_what, dragged, target, text, half, after) => {
    await page.open(`${dragged}\n${target}\nEnd\n`);
    const start = page.markdown;
    await dropFirstBlock(text, half as "top" | "bottom");
    expect(page.markdown).toBe(`${after}\nEnd\n`);
    page.view.focus();
    await page.expectOneUndo(start);
    await page.saved();
  });

  test("above a closed callout it leaves it closed, and so does undo; into it, it opens it, to be seen", async () => {
    await page.open("Drag me\n\n> [!toggle]- Title\n> Text\n\nEnd\n");
    const closed = () => page.callout("toggle").classList.contains("is-collapsed");
    expect(closed()).toBe(true);
    await dropFirstBlock("Title", "top");
    expect(closed()).toBe(true);
    page.view.focus();
    await page.press("{Meta>}z{/Meta}");
    expect(closed()).toBe(true);
    await dropFirstBlock("Title", "bottom");
    expect(page.markdown).toBe("> [!toggle]- Title\n> Text\n>\n> Drag me\n\nEnd\n");
    expect(closed()).toBe(false);
  });

  test.each([
    ["a card's title", "> [!card]+ Title\n", "> [!card]+ textTitle\n"],
    ["an empty title", "> [!card]+\n", "> [!card]+ text\n"],
    ["a colored block", "> [!block|amber]\n> Text\n", "> [!block|amber]\n> textText\n"],
  ])("text put before the marker of %s goes to where its text starts", async (_what, before, after) => {
    await page.open(before);
    page.view.dispatch(page.view.state.tr.insert(2, page.view.state.schema.text("text")));
    expect(page.markdown).toBe(after);
  });
});

// The events the browser sends; ProseMirror and Crepe do the rest: what is dropped goes between two blocks, where Crepe's line shows, text too.
test.each<[string, string, string, string, string]>([
  ["two paragraphs out of a card", "> [!card]+ T\n> One\n>\n> Two\n>\n> Three\n\nEnd\n", "Two", "Three", "> [!card]+ T\n> One\n\nEnd\n\nTwo\n\nThree\n"],
  ["a word", "> [!card]+ T\n> One Two\n\nEnd\n", "Two", "Two", "> [!card]+ T\n> One\n\nEnd\n\nTwo\n"],
  ["a toggle, with the line above it", "> [!card]+ T\n>\n> One\n>\n> > [!toggle]- In\n> > Text\n>\n> Two\n\nEnd\n", "One", "Text", "> [!card]+ T\n>\n> <br />\n>\n> Two\n\nEnd\n\nOne\n\n> [!toggle]- In\n> Text\n"],
])("a selection dragged: %s", async (_what, before, from, to, after) => {
  await page.open(before);
  await userEvent.keyboard("{Shift}");
  const { view } = page;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, page.place(from)!, page.place(to)! + to.length)));
  const dataTransfer = new DataTransfer();
  const at = (pos: number, dy: number) => {
    const { left, top, bottom } = view.coordsAtPos(pos);
    return { clientX: left, clientY: (top + bottom) / 2 + dy };
  };
  const send = (type: string, where: { clientX: number; clientY: number }) => view.dom.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, ...where }));
  send("dragstart", at(page.place(from)! + 1, 0));
  // On the lower half of the line: below it.
  send("drop", at(page.place("End")! + 3, 6));
  await settle();
  expect(page.markdown.replace(/ $/gm, "")).toBe(after);
  await page.press("{Meta>}z{/Meta}");
  expect(page.markdown).toBe(before);
});

describe("a whole callout dragged", () => {
  // Every byte of it arrives: one made here (a body line of its own in the
  // editor), one from a file with a list right below its title, and columns.
  test.each([
    ["one from a file", "> [!toggle|Blue]- Details\n> - Item 1\n>\n> > [!block|amber]\n> > Text\n"],
    ["columns", COLUMNS],
  ])("%s", async (_what, block) => {
    await page.open(`${block}\nSecond\n\nThird\n`);
    await dropFirstBlock("Third", "bottom");
    expect(await page.saved()).toBe(`Second\n\nThird\n\n${block}`);
  });

  test("a closed one stays closed where it lands, with the closed ones in it", async () => {
    await page.open("> [!card]- Outer\n>\n> > [!toggle]- Inner\n> > Text\n\n> [!toggle]- Other\n> Text\n\nThird\n");
    const closed = () => Array.from(page.editor.querySelectorAll("blockquote.callout"), (quote) => [quote.querySelector(".callout-title")!.textContent!.trim(), quote.classList.contains("is-collapsed")]);
    await dropFirstBlock("Third", "bottom");
    expect(page.markdown).toBe("> [!toggle]- Other\n> Text\n\nThird\n\n> [!card]- Outer\n>\n> > [!toggle]- Inner\n> > Text\n");
    expect(closed()).toEqual([
      ["Other", true],
      ["Outer", true],
      ["Inner", true],
    ]);
  });

  test("one just like it, which is open, stays open", async () => {
    const same = "> [!toggle]- Same\n> Text\n";
    await page.open(`${same}\n${same}\nThird\n`);
    const closed = () => Array.from(page.editor.querySelectorAll("blockquote.callout"), (quote) => quote.classList.contains("is-collapsed"));
    await userEvent.click(page.editor.querySelectorAll(".callout-fold")[1]);
    expect(closed()).toEqual([true, false]);
    await dropFirstBlock("Third", "bottom");
    expect(page.markdown).toBe(`${same}\nThird\n\n${same}`);
    expect(closed()).toEqual([false, true]);
  });

  test("one made here, by its handle with the mouse", async () => {
    await page.open("First\n\n█\n\nSecond\n\nThird\n");
    await page.press("/card", ENTER, "Title", ENTER, "Body");
    const third = Array.from(page.editor.querySelectorAll<HTMLElement>(":scope > p")).find((p) => p.textContent === "Third")!;
    await userEvent.hover(page.editor.querySelector<HTMLElement>(":scope > blockquote")!, { position: { x: 60, y: 12 } });
    const grip = () => page.container.querySelector<HTMLElement>(".milkdown-block-handle .operation-item:last-child")!;
    await expect.poll(() => grip().closest<HTMLElement>(".milkdown-block-handle")!.dataset.show).toBe("true");
    await settle(100);
    await userEvent.dragAndDrop(grip(), third, { targetPosition: { x: 40, y: third.getBoundingClientRect().height - 2 } });
    await settle(100);
    expect(await page.saved()).toBe("First\n\nSecond\n\nThird\n\n> [!card]+ Title\n> Body\n");
  });
});
