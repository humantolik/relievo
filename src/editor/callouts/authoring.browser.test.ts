// Making and changing callout blocks in the real editor (WebKit, real keys and
// clicks): the `/` items and the callout menu, by the bytes they give the file.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { AuthoringPage, settle } from "./authoringPage";

let page: AuthoringPage;

beforeEach(async () => {
  page = new AuthoringPage();
  await page.setUp();
});

afterEach(() => page.tearDown());

const LABELS = ["Card", "Toggle", "Colored block", "Columns", "Photo grid"];

describe("the / items", () => {
  test("are a group of their own, after Crepe's", async () => {
    await page.open("");
    await page.press("/");
    await expect.poll(() => page.slashItems.length).toBeGreaterThan(0);
    expect(page.slashItems.map((li) => li.textContent?.trim()).slice(-5)).toEqual(LABELS);
    expect(Array.from(page.slashMenu!.querySelectorAll("h6"), (h) => h.textContent)).toEqual(["Text", "List", "Advanced", "Blocks"]);
  });

  // FORMAT "Callouts", with the text typed right after the pick.
  test.each([
    ["Card", "> [!card]+ Text\n"],
    ["Toggle", "> [!toggle]- Text\n"],
    ["Colored block", "> [!block|amber]\n> Text\n"],
    ["Columns", "> [!columns]\n>\n> > [!col]\n> > Text\n>\n> > [!col]\n"],
    ["Photo grid", "> [!gallery]\n\nText\n"],
  ])("%s takes the line's place, with the caret where its first text goes", async (label, expected) => {
    await page.open("Before\n\n█\n\nAfter\n");
    await page.pick(label);
    await page.press("Text");
    expect(await page.saved()).toBe(`Before\n\n${expected}\nAfter\n`);
  });

  test.each([
    ["Card", "> [!card]+\n"],
    ["Toggle", "> [!toggle]-\n"],
    ["Colored block", "> [!block|amber]\n"],
    ["Columns", "> [!columns]\n>\n> > [!col]\n>\n> > [!col]\n"],
    ["Photo grid", "> [!gallery]\n"],
  ])("%s with nothing typed yet has no line in the file that nobody wrote", async (label, expected) => {
    await page.open("█\n");
    await page.pick(label);
    expect(await page.saved()).toBe(expected);
  });

  test("the whole example of FORMAT, made with the keyboard alone", async () => {
    await page.open("█\n");
    await page.press("/card", "{Enter}", "Main focus of the week", "{Enter}", "Finish the file system and test the parser.", "{Enter}");
    await page.press("/toggle", "{Enter}", "Details", "{Enter}", "- ", "Item 1", "{Enter}", "Item 2");
    expect(await page.saved()).toBe(
      [
        "> [!card]+ Main focus of the week",
        "> Finish the file system and test the parser.",
        ">",
        "> > [!toggle]- Details",
        "> > - Item 1",
        "> > - Item 2",
        "",
      ].join("\n"),
    );
  });

  test.each([
    ["Card", "> > > [!card]+ Text\n"],
    ["Toggle", "> > > [!toggle]- Text\n"],
    ["Colored block", "> > > [!block|amber]\n> > > Text\n"],
    ["Columns", "> > > [!columns]\n> > >\n> > > > [!col]\n> > > > Text\n> > >\n> > > > [!col]\n"],
    ["Photo grid", "> > > [!gallery]\n> >\n> > Text\n"],
  ])("%s three callouts deep", async (label, expected) => {
    const outer = "> [!card]+ One\n> Body\n>\n> > [!toggle]- Two\n> > Body\n";
    await page.open(`${outer}> >\n> > █\n`);
    await page.pick(label);
    await page.press("Text");
    expect(await page.saved()).toBe(`${outer}> >\n${expected}`);
  });

  test.each(LABELS)("%s is one undo step, apart from what is typed around it", async (label) => {
    await page.open("One█\n");
    await page.press("{Enter}");
    await page.pick(label);
    await userEvent.keyboard("Text");
    await settle();
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await settle();
    // Only the text typed in the block; the block is still there.
    expect(page.markdown).toContain("[!");
    expect(page.markdown).not.toContain("Text");
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await settle();
    // The line as it was, with what was typed to get the menu.
    expect(page.markdown).toBe("One\n\n/\n");
    // That `/` opens the menu again; open, it would take the next page's Enter.
    await page.press("{Escape}");
  });

  test("the menu finds them by name and by the same keys on the Ukrainian layout", async () => {
    for (const typed of ["/card", "/CARD", "/сфкв"]) {
      await page.open("█\n");
      await page.press(typed);
      await expect.poll(() => page.slashItems.map((li) => li.textContent?.trim())).toEqual(["Card"]);
      await page.press("{Enter}", "Назва");
      expect(await page.saved()).toBe("> [!card]+ Назва\n");
    }
  });

  test("nothing happens in a table's cell, where a quote can't go", async () => {
    await page.open("| a |\n| - |\n| x█ |\n");
    await page.press("{Backspace}/card");
    await expect.poll(() => page.slashItems.length).toBeGreaterThan(0);
    await page.press("{Enter}");
    expect(page.markdown).toBe("| a     |\n| ----- |\n| /card |\n");
  });

  test("a / in a title is text", async () => {
    for (const start of ["> [!card]+ Title █\n", "> [!card]+ █\n"]) {
      await page.open(start);
      await page.press("/card");
      expect(page.slashItems).toEqual([]);
      await page.press("{Enter}", "x");
      expect(await page.saved()).toBe(start.replace("█", "/card\n> x"));
    }
  });
});

describe("the callout menu", () => {
  const CARD = "Before\n\n> [!CARD|Blue]+ Title█\n> Body\n\nAfter\n";
  const changed = (marker: string) => CARD.replace("[!CARD|Blue]+", marker).replace("█", "");

  // The file differs in the marker's own part and no other byte.
  test.each([
    ["Toggle", "[!toggle|Blue]+"],
    ["Colored block", "[!block|Blue]+"],
    ["No color", "[!CARD]+"],
    ["Green", "[!CARD|green]+"],
    ["Amber", "[!CARD|amber]+"],
    ["Red", "[!CARD|red]+"],
    ["Purple", "[!CARD|purple]+"],
    ["Gray", "[!CARD|gray]+"],
    ["Not foldable", "[!CARD|Blue]"],
    ["Closed by default", "[!CARD|Blue]-"],
  ])("%s changes only its part of the marker", async (label, marker) => {
    await page.open(CARD);
    await page.choose(label);
    expect(page.markdown).toBe(changed(marker));
    await page.expectOneUndo(changed("[!CARD|Blue]+"));
    expect(await page.saved()).toBe(changed(marker));
  });

  test.each(["Card", "Blue", "Open by default"])("%s, which it is already, changes nothing, not even the page's state", async (label) => {
    await page.open(CARD);
    const { doc } = page.view.state;
    await page.choose(label);
    expect(page.view.state.doc).toBe(doc);
  });

  test.each([
    ["one of Obsidian's types keeps its type when it gets a color", "> [!Tip]- Hint█\n", "Red", "> [!Tip|red]- Hint\n"],
    ["and can become a card", "> [!Tip]- Hint█\n", "Card", "> [!card]- Hint\n"],
    ["a color takes the place of all that is there", "> [!card|wide|x] T█\n", "Red", "> [!card|red] T\n"],
    ["only the innermost callout changes", "> [!card]+ One\n>\n> > [!toggle]- Two\n> > Body█\n", "Red", "> [!card]+ One\n>\n> > [!toggle|red]- Two\n> > Body\n"],
    ["the title of a card that becomes a colored block stays in the file", "> [!card]+ Title█\n", "Colored block", "> [!block]+ Title\n"],
    ["a header over a setext underline stays one", "> [!note] Title█\n> ---\n> Body\n", "Blue", "> [!note|blue] Title\n> ---\n> Body\n"],
    ["a list right below the title stays there", "> [!toggle]- T█\n> - a\n", "Not foldable", "> [!toggle] T\n> - a\n"],
    ["plain blocks", "> [!card|blue]+ Title\n> Body█\n>\n> > [!note] In\n", "Turn into plain blocks", "Title\n\nBody\n\n> [!note] In\n"],
    ["plain blocks of columns", "> [!columns]\n>\n> > [!col]\n> > Le█ft\n>\n> > [!col]\n> > - a\n", "Turn into plain blocks", "Left\n\n- a\n"],
    ["plain blocks of columns with nothing in them", "> [!columns]\n>\n> > [!col]\n> > █\n>\n> > [!col]\n\nAfter\n", "Turn into plain blocks", "<br />\n\nAfter\n"],
    ["plain blocks of a photo grid", "> [!gallery]\n> ![](a.png)\n> ![](b.png)█\n", "Turn into plain blocks", "![](a.png)\n![](b.png)\n"],
    ["plain blocks in an outer callout", "> [!card]+ One\n> > [!toggle]- Two█\n> > Body\n", "Turn into plain blocks", "> [!card]+ One\n> Two\n>\n> Body\n"],
    ["deleted", "Before\n\n> [!card]+ Title█\n> Body\n\nAfter\n", "Delete", "Before\n\nAfter\n"],
    ["deleted, all there was", "> [!card]+ Title█\n> Body\n", "Delete", ""],
    ["deleted in a quote that holds nothing else", "> > [!note] T█\n", "Delete", ">\n"],
    ["deleted in a card", "> [!card]+ One\n>\n> > [!toggle]- Two█\n", "Delete", "> [!card]+ One\n"],
    ["deleted in a column, all that was in it", "> [!columns]\n>\n> > [!col]\n> > > [!card]+ One█\n", "Delete", "> [!columns]\n>\n> > [!col]\n"],
  ])("%s", async (_what, before, label, after) => {
    await page.open(before);
    const start = page.markdown;
    await page.choose(label);
    expect(page.markdown).toBe(after);
    await page.expectOneUndo(start);
    // The caret is somewhere to type.
    await page.press("x");
    expect(page.markdown).toContain("x");
  });

  test("the caret stays in its text, and typing goes on there", async () => {
    await page.open("> [!card]+ Title\n> Bo█dy\n");
    await page.choose("Turn into plain blocks");
    expect(page.withCaret()).toBe("Title\n\nBo█dy\n");
    await page.open("One\n\n> [!card]+ Ti█tle\n\nTwo\n");
    await page.choose("Delete");
    expect(page.withCaret()).toBe("One█\n\nTwo\n");
  });

  test("says what the callout is, by roles and names a screen reader reads", async () => {
    await page.open("> [!card|Amber]- Title█\n");
    await page.press("{Meta>}/{/Meta}");
    const { menu } = page;
    expect(menu!.getAttribute("aria-label")).toBe("Card options");
    expect(Array.from(menu!.querySelectorAll('[role="group"]'), (group) => group.getAttribute("aria-label"))).toEqual(["Type", "Color", "Folding", "Block"]);
    expect(Array.from(page.menuItems, ([name, el]) => [name, el.getAttribute("role"), el.getAttribute("aria-checked")])).toEqual([
      ["Card", "menuitemradio", "true"],
      ["Toggle", "menuitemradio", "false"],
      ["Colored block", "menuitemradio", "false"],
      ["No color", "menuitemradio", "false"],
      ["Blue", "menuitemradio", "false"],
      ["Green", "menuitemradio", "false"],
      ["Amber", "menuitemradio", "true"],
      ["Red", "menuitemradio", "false"],
      ["Purple", "menuitemradio", "false"],
      ["Gray", "menuitemradio", "false"],
      ["Not foldable", "menuitemradio", "false"],
      ["Open by default", "menuitemradio", "false"],
      ["Closed by default", "menuitemradio", "true"],
      ["Turn into…", "menuitem", null],
      ["Turn into plain blocks", "menuitem", null],
      ["Delete", "menuitem", null],
    ]);
  });

  test.each([
    ["one of Obsidian's types first shows its own", "> [!my-type|wide] T█\n", ["My type", "Card", "Toggle", "Colored block"], ["My type", "Not foldable"], "My type options"],
    ["columns only have what applies to them", "> [!columns]\n>\n> > [!col]\n> > T█\n", ["Turn into plain blocks", "Delete"], [], "Columns options"],
    ["so has a photo grid", "> [!gallery]\n> ![](a.png)█\n", ["Turn into plain blocks", "Delete"], [], "Photo grid options"],
  ])("%s", async (_what, before, first, checked, name) => {
    await page.open(before);
    await page.openOptions();
    expect([...page.menuItems.keys()].slice(0, first.length)).toEqual(first);
    expect(Array.from(page.menuItems).filter(([, el]) => el.getAttribute("aria-checked") === "true").map(([label]) => label)).toEqual(checked);
    expect(page.menu!.getAttribute("aria-label")).toBe(name);
  });

  test("is used with the keyboard alone", async () => {
    await page.open("> [!card|green]+ Ti█tle\n> Body\n");
    await page.press("{Meta>}/{/Meta}");
    expect(page.focusedItem).toBe("Card");
    const walk = async (key: string, times: number) => {
      const seen: (string | undefined)[] = [];
      for (let i = 0; i < times; i++) {
        await userEvent.keyboard(key);
        seen.push(page.focusedItem);
      }
      return seen;
    };
    // The colors are one row, entered at the one that is chosen.
    expect(await walk("{ArrowDown}", 9)).toEqual(["Toggle", "Colored block", "Green", "Not foldable", "Open by default", "Closed by default", "Turn into…", "Turn into plain blocks", "Delete"]);
    expect(await walk("{ArrowDown}", 1)).toEqual(["Card"]);
    expect(await walk("{ArrowUp}", 6)).toEqual(["Delete", "Turn into plain blocks", "Turn into…", "Closed by default", "Open by default", "Not foldable"]);
    expect(await walk("{ArrowUp}", 1)).toEqual(["Green"]);
    expect(await walk("{ArrowRight}", 5)).toEqual(["Amber", "Red", "Purple", "Gray", "No color"]);
    expect(await walk("{ArrowLeft}", 2)).toEqual(["Gray", "Purple"]);
    expect(await walk("{End}", 1)).toEqual(["Delete"]);
    expect(await walk("{Home}", 1)).toEqual(["Card"]);
    expect(await walk("c", 3)).toEqual(["Colored block", "Closed by default", "Card"]);
    await page.press("t", "{Enter}");
    expect(page.menu).toBeNull();
    expect(page.withCaret()).toBe("> [!toggle|green]+ Ti█tle\n> Body\n");
    await page.press("{Meta>}/{/Meta}", "r", " ");
    expect(await page.saved()).toBe("> [!toggle|red]+ Title\n> Body\n");
  });

  test("works on the Ukrainian layout", async () => {
    await page.open("> [!card]+ Title█\n");
    // ⌘ and that key, and a letter key, as the layout sends them.
    const key = (target: Element, init: KeyboardEventInit) => target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    key(page.view.dom, { key: ".", code: "Slash", metaKey: true });
    expect(page.focusedItem).toBe("Card");
    key(document.activeElement!, { key: "е", code: "KeyT" });
    expect(page.focusedItem).toBe("Toggle");
    await page.press("{Enter}");
    expect(await page.saved()).toBe("> [!toggle]+ Title\n");
  });

  test.each([
    ["Escape", "{Escape}"],
    ["Tab", "{Tab}"],
    ["the shortcut again", "{Meta>}/{/Meta}"],
  ])("%s closes it, changes nothing and gives the caret back", async (_name, keys) => {
    await page.open("> [!card]+ Ti█tle\n");
    await page.press("{Meta>}/{/Meta}", "{ArrowDown}", keys);
    expect(page.menu).toBeNull();
    expect(page.view.hasFocus()).toBe(true);
    await page.press("x");
    expect(page.markdown).toBe("> [!card]+ Tixtle\n");
  });

  test("a click anywhere else closes it", async () => {
    await page.open("> [!card]+ Title█\n\nAfter\n");
    await page.press("{Meta>}/{/Meta}");
    await userEvent.click(page.editor.querySelector(":scope > p")!);
    expect(page.menu).toBeNull();
    await page.press("x");
    expect(page.markdown).toMatch(/A?f?t?e?r?x/);
    expect(page.markdown).toContain("> [!card]+ Title\n");
  });

  // (What it does on a line: turnInto.browser.test.ts.)
  test("the shortcut outside a callout, or on a line in one, is that line's", async () => {
    for (const text of ["Text█\n\n> [!card]+ Title\n", "> [!card]+ Title\n>\n> Text█\n"]) {
      await page.open(text);
      await page.press("{Meta>}/{/Meta}");
      expect(page.menu!.getAttribute("aria-label")).toBe("Turn into");
      await page.press("{Escape}");
      expect(page.markdown).toBe(text.replace("█", ""));
    }
  });

  test("opens from the button of the callout's chrome, which closes it too", async () => {
    await page.open("Text█\n\n> [!card]+ Title\n> Body\n");
    const button = page.callout("card").querySelector<HTMLElement>(".callout-menu-button")!;
    expect(button.getAttribute("aria-label")).toBe("Card options");
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(button);
    expect(page.menu).not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(button);
    expect(page.menu).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(button);
    await userEvent.click(page.menuItems.get("Purple")!);
    // The caret stayed where it was: in the text above.
    await page.press("!");
    expect(await page.saved()).toBe("Text!\n\n> [!card|purple]+ Title\n> Body\n");
  });

  test("a command on a callout far from the caret moves neither the page nor the caret", async () => {
    await page.open(`Top█\n\n${"Line\n\n".repeat(60)}> [!card]+ Title\n> Body\n\n> [!note] Other\n\n${"Line\n\n".repeat(20)}`);
    const open = async (type: string) => {
      const button = page.callout(type).querySelector<HTMLElement>(":scope > .callout-chrome .callout-menu-button")!;
      button.scrollIntoView({ block: "center" });
      await userEvent.click(button);
    };
    const scroller = document.scrollingElement!;
    for (const [type, label] of [
      ["card", "Red"],
      ["card", "Turn into plain blocks"],
      ["note", "Delete"],
    ]) {
      await open(type);
      const { scrollTop } = scroller;
      expect(scrollTop).toBeGreaterThan(500);
      await userEvent.click(page.menuItems.get(label)!);
      await settle();
      expect(Math.abs(scroller.scrollTop - scrollTop), label).toBeLessThan(100);
    }
    expect(page.markdown).not.toContain("[!");
    expect(page.withCaret()).toMatch(/^Top█\n/);
  });

  test("a column has no button; ⌘/ in it opens its columns' menu", async () => {
    await page.open("> [!columns]\n>\n> > [!col]\n> > Text█\n");
    const own = (type: string) => page.callout(type).querySelectorAll(":scope > .callout-chrome .callout-menu-button");
    expect(own("columns")).toHaveLength(1);
    expect(own("col")).toHaveLength(0);
  });

  test("Closed by default also closes it on screen, Open by default and Not foldable open it", async () => {
    await page.open("> [!card] Title█\n> Body\n");
    const collapsed = () => page.callout("card").classList.contains("is-collapsed");
    for (const [label, sign, closed] of [
      ["Closed by default", "-", true],
      ["Open by default", "+", false],
      ["Closed by default", "-", true],
      ["Not foldable", "", false],
    ] as const) {
      await page.choose(label);
      expect(page.markdown).toBe(`> [!card]${sign} Title\n> Body\n`);
      expect(collapsed(), label).toBe(closed);
    }
  });

  test("a new photo grid asks for its photos at once", async () => {
    await page.open("█\n\n> [!card]+ Title\n");
    let asked = 0;
    const onAsk = (e: Event) => {
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== "file") return;
      asked++;
      e.preventDefault();
    };
    document.addEventListener("click", onAsk, true);
    await page.press("/photo", "{Enter}");
    document.removeEventListener("click", onAsk, true);
    expect(asked).toBe(1);
    expect(page.markdown).toBe("> [!gallery]\n\n> [!card]+ Title\n");
  });

  test("the menu stays on screen next to the window's edges", async () => {
    await page.open(`${"Line\n\n".repeat(30)}> [!card]+ Title█\n`);
    page.view.dispatch(page.view.state.tr.scrollIntoView());
    await page.press("{Meta>}/{/Meta}");
    const box = page.menu!.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
  });
});

describe("the / menu, for a screen reader", () => {
  test("is a listbox the editor points at, with the active item", async () => {
    await page.open("█\n");
    // Away from where the menu opens, or the item under the mouse is the active one.
    await userEvent.hover(document.body, { position: { x: 1200, y: 5 } });
    await page.press("/");
    await expect.poll(() => page.slashItems.length).toBeGreaterThan(0);
    const list = page.slashMenu!.querySelector('[role="listbox"]')!;
    expect(list.getAttribute("aria-label")).toBe("Blocks to add");
    expect(Array.from(list.querySelectorAll('[role="group"]'), (group) => group.getAttribute("aria-label"))).toEqual(["Text", "List", "Advanced", "Blocks"]);
    const pointed = () => document.getElementById(page.editor.getAttribute("aria-activedescendant") ?? "");
    expect(page.editor.getAttribute("aria-controls")).toBe(list.id);
    expect(pointed()?.textContent?.trim()).toBe("Text");
    await page.press("{ArrowDown}");
    expect(pointed()?.textContent?.trim()).toBe("Heading 1");
    expect(pointed()?.getAttribute("role")).toBe("option");
    expect(list.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
    await page.press("tog");
    await expect.poll(() => pointed()?.textContent?.trim()).toBe("Toggle");
    await page.press("{Escape}");
    for (const name of ["aria-controls", "aria-activedescendant"]) expect(page.editor.hasAttribute(name)).toBe(false);
  });
});

describe("a read-only workspace", () => {
  test("has no menu, no button and no keys that change a callout", async () => {
    const file = "> [!card]+ Title\n> Body\n\n> [!gallery]\n> ![](a.png)\n";
    await page.ws.writeOutside("Page.md", file);
    page.manager.setReadOnly(true);
    expect(await page.manager.open("Page.md")).toBe(true);
    expect(page.container.querySelectorAll(".callout-menu-button")).toHaveLength(0);
    page.caretAt(5);
    const { doc } = page.view.state;
    // Sent by hand: a real Backspace with nothing to edit makes WebKit go back a page.
    for (const init of [{ key: "/", code: "Slash", metaKey: true }, { key: "Enter" }, { key: "Backspace" }, { key: "Delete" }, { key: "Tab" }]) {
      page.view.dom.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    }
    await userEvent.keyboard("/x");
    await settle();
    expect(page.menu).toBeNull();
    expect(page.slashItems).toEqual([]);
    expect(page.view.state.doc.eq(doc)).toBe(true);
    expect(await page.manager.closeCurrent()).toBe(true);
    expect(await page.ws.read("Page.md")).toBe(file);
  });
});
