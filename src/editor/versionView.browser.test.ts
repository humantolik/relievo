// How an older version is drawn: from the real editor's schema, in the page's
// own HTML, with nothing in it that leads or loads anywhere it shouldn't.

import { afterEach, beforeEach, expect, test } from "vitest";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import type { Crepe } from "@milkdown/crepe";
import { createCrepe, parseBody } from "./editorSetup";
import { compareVersion } from "./versionParts";
import { drawBlocks, drawPart } from "./versionView";

let crepe: Crepe;
let root: HTMLElement;
beforeEach(async () => {
  root = document.createElement("div");
  document.body.append(root);
  crepe = createCrepe({ root, markdown: "" });
  await crepe.create();
});
afterEach(async () => {
  root.remove();
  await crepe.destroy();
});

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const pictureUrl = (src: string, embed = false) => (embed && src.includes("gone") ? null : `${PIXEL}#${src}`);
/** What is drawn for each row, `was` and `is` each by itself. */
function draw(was: string, is: string): string[] {
  return compareVersion(parseBody(crepe, was), parseBody(crepe, is)).map((row) => {
    if (row.kind === "same") return `= ${drawBlocks(row.blocks, row.around, pictureUrl).innerHTML}`;
    const drawn = drawPart(row, row.around, pictureUrl);
    return "merged" in drawn ? `± ${drawn.merged.innerHTML}` : `- ${drawn.was?.innerHTML ?? ""} + ${drawn.is?.innerHTML ?? ""}`;
  });
}
const drawing = (markdown: string) => {
  const el = document.createElement("div");
  el.innerHTML = draw(markdown, markdown).join("").slice(2);
  return el;
};

test("no link leads anywhere, and no heading takes the id of the page's own", () => {
  const el = drawing("# Plan\n\n[site](https://a.example) and [page](./B.md) and [[Wiki|w]]\n");
  expect(Array.from(el.querySelectorAll("a")).map((a) => [a.textContent, a.hasAttribute("href")])).toEqual([["site", false], ["page", false]]);
  expect(el.querySelector(".wikilink")?.textContent).toBe("w");
  expect(el.querySelector("[id]")).toBeNull();
});

test("pictures come from where the app shows them, with their size and caption; an embed loads nothing", () => {
  const el = drawing("![photo|300](./Brief/_assets/x.png)\n\nSee ![small|40](./y.png) here\n\n![](https://www.youtube.com/watch?v=abc)\n");
  expect(Array.from(el.querySelectorAll("img")).map((img) => [img.getAttribute("src"), img.alt, img.style.width])).toEqual([
    [pictureUrl("./Brief/_assets/x.png"), "photo", "300px"],
    [pictureUrl("./y.png"), "small", "40px"],
  ]);
  expect(el.querySelector(".version-caption")?.textContent).toBe("photo");
  expect(el.querySelector(".version-embed")?.textContent).toBe("YouTube video");
  expect(el.innerHTML).not.toContain("youtube.com");
});

test("a picture embedded as Obsidian writes it is shown too, at its width; one that isn't there is its name", () => {
  const el = drawing("See ![[лого.png|A sign|60]] and ![[gone.png|40]] and ![[Other page]].\n");
  expect(Array.from(el.querySelectorAll("img")).map((img) => [img.getAttribute("src"), img.alt, img.style.width])).toEqual([[pictureUrl("![[лого.png|A sign|60]]"), "A sign", "60px"]]);
  expect(el.textContent).toBe("See  and gone.png and Other page.");
});

test("a picture is never asked for at the address written in the page", async () => {
  const asked: string[] = [];
  const seen = new PerformanceObserver((list) => asked.push(...list.getEntries().map((e) => e.name)));
  seen.observe({ type: "resource" });
  document.body.append(drawing("![](./never-asked-for.png)\n"));
  await new Promise((r) => setTimeout(r, 300));
  seen.disconnect();
  expect(asked.filter((name) => name.includes("never-asked-for"))).toEqual([]);
});

test("lists: bullets, numbers and boxes, each item's shown once however its rows are split", () => {
  const marks = (rows: string[]) =>
    rows.map((html) => {
      const el = document.createElement("div");
      el.innerHTML = html;
      return Array.from(el.querySelectorAll("li")).map((li) => `${li.classList.contains("goes-on") ? "…" : ""}${li.querySelector(":scope > span")!.textContent || li.querySelector(":scope > span")!.getAttribute("aria-label")}`);
    });
  expect(marks(draw("- a\n  - one\n  - two\n", "- a\n  - one\n"))).toEqual([["•"], ["…•", "•"], ["…•", "•"]]);
  expect(marks(draw("3. a\n4. b\n", "3. a\n4. b\n"))).toEqual([["3.", "4."]]);
  expect(marks(draw("- [ ] a\n- [x] b\n- [/] c\n- [-] d\n- [?] e\n", "- [ ] a\n- [x] b\n- [/] c\n- [-] d\n- [?] e\n"))).toEqual([["Not done", "Done", "In progress", "Canceled", "Marked “?”"]]);
});

test("words in a paragraph, a code block and a table's cell; a row whose cell is another text", () => {
  expect(draw("The budget is **100** now.\n", "The budget is **120** now.\n")).toEqual(["± <p>The budget is <del><strong>100</strong></del><ins><strong>120</strong></ins> now.</p>"]);
  expect(draw("```js\nlet x = 1;\nlet y = 2;\n```\n", "```js\nlet x = 1;\nlet y = 3;\n```\n")).toEqual(['± <pre data-language="js"><code>let x = 1;\nlet y = <del>2</del><ins>3</ins>;</code></pre>']);
  const table = (cell: string, other: string) => `| a | b |\n|---|---|\n| ${cell} | ${other} |\n`;
  const cells = (html: string) => html.replace(/ style="[^"]*"/g, "").replace(/^. <table[^>]*><tbody>|<\/tbody><\/table>$/g, "");
  expect(cells(draw(table("Texts 20 January", "Owen"), table("Texts 27 January", "Solomiia"))[1])).toBe(
    "<tr><td><p>Texts <del>20</del><ins>27</ins> January</p></td><td><p><del>Owen</del></p><p><ins>Solomiia</ins></p></td></tr>",
  );
});

test("what a heading or a task became is shown side by side", () => {
  expect(draw("## Plan\n", "Plan\n")).toEqual(["- <h2>Plan</h2> + <p>Plan</p>"]);
  const [row] = draw("- [ ] call\n", "- [x] call\n");
  expect(row).toMatch(/^- .*aria-label="Not done".* \+ .*aria-label="Done"/);
});

test("a card says in words what it is, its title on a line of its own, and another colour is a difference", () => {
  const el = drawing("> [!card|blue]- Plan\n> Text\n");
  expect(el.querySelector("blockquote")?.className).toContain("version-block");
  expect(el.querySelector(".version-kind")?.textContent).toBe("Card, blue, closed");
  expect(el.innerHTML).not.toContain("[!card");
  expect(el.querySelector("p br")).not.toBeNull();
  const [changed] = draw("> [!card|red]- Plan\n> Text\n", "> [!card|blue]- Plan\n> Text\n");
  expect(changed).toMatch(/<del><span class="version-kind" data-color="red">.*<ins><span class="version-kind" data-color="blue">/);
});

test("how the file writes something is no difference", () => {
  const was = "Title\n=====\n\nA line\nand another\n\n* one\n\n* *two* and __three__\n\n&#x41;ll \\* of [it](<./B.md>)\n";
  const is = "# Title\n\nA line\\\nand another\n\n- one\n- _two_ and **three**\n\nAll \\* of [it](./B.md)\n";
  expect(draw(was, is).map((row) => row[0])).toEqual(["="]);
});
