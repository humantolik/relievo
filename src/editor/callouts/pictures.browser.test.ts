// Pictures pasted and let go in callout blocks, in WebKit with the real Crepe: the
// picture is in the block it was meant for, below its title, and the caret waits
// under it (pictures.ts). A photo grid takes them as tiles (layout.browser.test.ts).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import "@milkdown/crepe/theme/common/style.css";
import "../../styles.css";
import { AuthoringPage } from "./authoringPage";

const page = new AuthoringPage();
beforeEach(() => page.setUp());
afterEach(() => page.tearDown());

const PIC = "![](./Page/_assets/pic.png)";

function data() {
  const files = new DataTransfer();
  files.items.add(new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" }));
  return files;
}
const landed = () => expect.poll(() => page.markdown).toContain("/_assets/");

/** Types on the line the caret waits on, looks at the file, then takes everything back. */
async function typedUnder(file: string, after: string) {
  await userEvent.keyboard("mine");
  expect(page.markdown).toBe(after);
  for (let i = 0; i < 3 && page.markdown !== file; i++) await page.press("{Meta>}z{/Meta}");
  expect(page.markdown, "taken back").toBe(file);
  await page.press("{Meta>}{Shift>}zz{/Shift}{/Meta}");
  expect(await page.saved()).toContain(PIC);
}

describe("a picture pasted", () => {
  test.each<[string, string, string]>([
    ["in a card's title: below it", "> [!card]+ Ti█tle\n> Body\n", `> [!card]+ Title\n>\n> ${PIC}\n>\n> mine\n>\n> Body\n`],
    ["at the start of a card's body: above it", "> [!card]+ Title\n> █Body\n", `> [!card]+ Title\n>\n> ${PIC}\n>\n> mineBody\n`],
    ["at the start of a column's text: above it, in that column", "> [!columns]\n>\n> > [!col]\n> > █Left\n", `> [!columns]\n>\n> > [!col]\n> >\n> > ${PIC}\n> >\n> > mineLeft\n`],
    ["in a card's body: below that line", "> [!card]+ Title\n> Bo█dy\n>\n> More\n", `> [!card]+ Title\n> Body\n>\n> ${PIC}\n>\n> mine\n>\n> More\n`],
    ["on an empty line of a card: there", "> [!card]+ Title\n>\n> Body\n>\n> █\n>\n> More\n", `> [!card]+ Title\n>\n> Body\n>\n> ${PIC}\n>\n> mine\n>\n> More\n`],
    ["in an empty column: in that column", "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]█\n", `> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> >\n> > ${PIC}\n> >\n> > mine\n`],
    ["in a column's text: in that column", "> [!columns]\n>\n> > [!col]\n> > Le█ft\n>\n> > [!col]\n> > Right\n", `> [!columns]\n>\n> > [!col]\n> > Left\n> >\n> > ${PIC}\n> >\n> > mine\n>\n> > [!col]\n> > Right\n`],
    ["in a list in a toggle: in the item", "> [!toggle]+ T\n> - a█\n> - b\n", `> [!toggle]+ T\n> - a\n>\n>   ${PIC}\n>\n>   mine\n> - b\n`],
  ])("%s", async (_, before, after) => {
    await page.open(before);
    const file = page.markdown;
    await userEvent.keyboard("{Shift}");
    page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data(), bubbles: true, cancelable: true }));
    await landed();
    await typedUnder(file, after);
  });
});

test("one that can't be stored leaves the card as it was, title and body", async () => {
  const file = "> [!card]+ Title\n> Body\n> - a\n";
  await page.open(file.replace("Title", "Ti█tle"));
  page.ws.failUploads(1);
  page.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data(), bubbles: true, cancelable: true }));
  await expect.poll(() => page.manager.getSnapshot().note ?? "").toContain("Couldn't add the image");
  await userEvent.keyboard("!");
  expect(await page.saved()).toBe(file.replace("Title", "Title!"));
});

describe("a picture let go", () => {
  /** On the upper (0.2) or lower (0.8) part of the line of text `text`. */
  async function dropOn(text: string, height: number) {
    const at = page.place(text)!;
    const box = page.view.coordsAtPos(at + 1);
    const point = { clientX: box.left + 2, clientY: box.top + (box.bottom - box.top) * height };
    await userEvent.keyboard("{Shift}");
    document.elementFromPoint(point.clientX, point.clientY)!.dispatchEvent(new DragEvent("drop", { ...point, dataTransfer: data(), bubbles: true, cancelable: true }));
    await landed();
  }

  const CARD = "> [!card]+ Title\n> Body\n>\n> More\n";
  const COLUMNS = "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n> > Right\n";
  test("on an empty column: in that column", async () => {
    const file = "> [!columns]\n>\n> > [!col]\n> > Left\n>\n> > [!col]\n";
    await page.open(file);
    const box = page.container.querySelectorAll('blockquote.callout[data-callout="col"]')[1].getBoundingClientRect();
    const point = { clientX: box.left + box.width / 2, clientY: box.top + 6 };
    document.elementFromPoint(point.clientX, point.clientY)!.dispatchEvent(new DragEvent("drop", { ...point, dataTransfer: data(), bubbles: true, cancelable: true }));
    await landed();
    expect(await page.saved()).toBe(`${file}> >\n> > ${PIC}\n`);
  });

  test.each<[string, string, string, number, string]>([
    ["on the upper half of a card's title: above the card", CARD, "Title", 0.2, `${PIC}\n\nmine\n\n${CARD}`],
    ["on the lower half of a line of a card: below it, in the card", CARD, "More", 0.8, `${CARD}>\n> ${PIC}\n>\n> mine\n`],
    ["on the upper half of a line of a card: above it, in the card", CARD, "More", 0.2, `> [!card]+ Title\n> Body\n>\n> ${PIC}\n>\n> mine\n>\n> More\n`],
    ["on the lower half of a card's title: below the title", CARD, "Title", 0.8, CARD.replace("> Body", `>\n> ${PIC}\n>\n> mine\n>\n> Body`)],
    ["on the upper half of a card's first line: above it, below the title", CARD, "Body", 0.2, CARD.replace("> Body", `>\n> ${PIC}\n>\n> mine\n>\n> Body`)],
    ["on the lower half of that line: below it", CARD, "Body", 0.8, CARD.replace("> Body\n", `> Body\n>\n> ${PIC}\n>\n> mine\n`)],
    ["on the upper half of a column's first line: above it, in the column", COLUMNS, "Right", 0.2, COLUMNS.replace("> > Right", `> >\n> > ${PIC}\n> >\n> > mine\n> >\n> > Right`)],
    ["on the lower half of it: below it", COLUMNS, "Right", 0.8, `${COLUMNS}> >\n> > ${PIC}\n> >\n> > mine\n`],
  ])("%s", async (_, before, on, height, after) => {
    await page.open(before);
    const file = page.markdown;
    await dropOn(on, height);
    await typedUnder(file, after);
  });
});
