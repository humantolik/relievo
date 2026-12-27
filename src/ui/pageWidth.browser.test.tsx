// A wide page (Settings, ⌘K; page-width.css): what has columns gets the sheet's width, a
// line of text stays one that can be read, everything ends at one of two edges, and the
// page is never wider than its window. The choice is kept for the next start.

import { afterEach, expect, test } from "vitest";
import { page as window_, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const photo = (hue: number) => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
  const ink = canvas.getContext("2d")!;
  ink.fillStyle = `hsl(${hue} 60% 50%)`;
  ink.fillRect(0, 0, 300, 200);
  return `![](${canvas.toDataURL("image/png")})`;
};
const PAGE = [
  "Довгий рядок тексту, який на широкій сторінці має лишатися рядком, що його можна прочитати, а не тягнутися через увесь екран від краю до краю.",
  "# Меню",
  "| Страва | З чого | Ціна | Сезон | Примітка | Хто готує |\n| - | - | - | - | - | - |\n| Круасан з мигдалем | борошно, масло, мигдаль, цукор | 120 | весь рік | тільки зранку | Марта |\n| Полуничний тарт | полуниця, крем, пісочне тісто | 180 | до липня | на замовлення за день | Остап |",
  "| A | B |\n| - | - |\n| 1 | 2 |",
  "> [!columns]\n>\n> > [!col]\n> > Ліворуч.\n>\n> > [!col]\n> > Праворуч.",
  `> [!gallery]\n${[10, 90, 170, 250].map((hue) => `> ${photo(hue)}`).join("\n")}`,
  `> [!gallery]\n> ${photo(30)}`,
  "> [!card]+ Картка\n> Її текст.",
  "```js\nlet x;\n```",
  "- пункт\n- [ ] задача",
].join("\n\n");

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function start(pictures = 5) {
  host = document.createElement("div");
  host.style.cssText = "position: fixed; inset: 0";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  const row = () => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((el) => el.textContent === "Меню");
  await expect.poll(row).toBeTruthy();
  await act(async () => row()!.click());
  await expect.poll(() => host.querySelectorAll(".ProseMirror td").length).toBe(14);
  await expect.poll(() => Array.from(host.querySelectorAll<HTMLImageElement>(".layout-photo img:not(.ProseMirror-separator)")).filter((img) => img.naturalWidth > 0).length).toBe(pictures);
}
async function stop() {
  await act(async () => root.unmount());
  host.remove();
}
afterEach(async () => {
  await stop();
  await ws.dispose();
  await window_.viewport(1280, 860);
});

const box = (el: Element) => el.getBoundingClientRect();
const at = (selector: string, index = 0) => box(host.querySelectorAll(selector)[index]);
const right = (selector: string, index = 0) => Math.round(at(selector, index).right);
/** The right edges of what is on the page, by what it is. */
function edges() {
  const [grid, alone] = Array.from(host.querySelectorAll('.ProseMirror > [data-callout="gallery"]')).map((el) => Math.round(Math.max(...Array.from(el.querySelectorAll(".layout-photo")).map((tile) => box(tile).right))));
  return {
    text: right(".ProseMirror > p"),
    title: right(".page-title"),
    wideTable: right(".ProseMirror table:has(td)", 0),
    smallTable: right(".ProseMirror table:has(td)", 1),
    columns: right('.ProseMirror > [data-callout="columns"]'),
    grid,
    onePhoto: alone,
    card: right('.ProseMirror > [data-callout="card"]'),
    code: right(".ProseMirror > .milkdown-code-block"),
    list: right(".ProseMirror > ul"),
  };
}
async function choose(command: string) {
  await userEvent.keyboard("{Meta>}k{/Meta}");
  await expect.poll(() => host.querySelector('[role="combobox"], .search-panel input')).toBeTruthy();
  await userEvent.keyboard(command);
  const option = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find((el) => el.textContent?.includes(command));
  await expect.poll(option).toBeTruthy();
  await act(async () => option()!.click());
}

test("in a wide window only what has columns is wider, all at one edge, and it is kept", async () => {
  await window_.viewport(1800, 900);
  ws = await createTestWorkspace({ "Меню.md": PAGE });
  await start();
  const normal = edges();
  expect(new Set(Object.values(normal)).size, JSON.stringify(normal)).toBe(1);
  expect(at(".page").width).toBe(784);

  await choose("Wide Page");
  const wide = edges();
  const { text, wideTable } = wide;
  expect(at(".ProseMirror > p").width).toBe(720);
  expect(at(".ProseMirror table:has(td)").width).toBeGreaterThan(1150);
  expect(wide).toEqual({ text, title: text, smallTable: text, onePhoto: text, card: text, code: text, list: text, wideTable, columns: wideTable, grid: wideTable });
  // Every row of the menu stands on one line now.
  for (const row of host.querySelectorAll(".ProseMirror table:has(td)")[0].querySelectorAll("tr")) expect(box(row).height).toBeLessThan(50);
  expect(box(host.querySelector(".page")!).right).toBeLessThanOrEqual(1800 - 22);
  expect(ws.pageWidthKept()).toBe("wide");
  // Looking at a page in another width changes nothing in it.
  expect(ws.writes()).toEqual([]);

  await stop();
  await start();
  expect(edges().wideTable).toBe(wideTable);
  await choose("Normal Page Width");
  expect(edges()).toEqual(normal);
  expect(ws.pageWidthKept()).toBeNull();
});

test("in a narrow window text, tables, a grid and what is in it end on one line", async () => {
  const inGrid = `> [!gallery]\n> ${photo(30)}\n> ${photo(90)}\n>\n> | A | B |\n> | - | - |\n> | 1 | 2 |\n>\n> \`\`\`js\n> let x;\n> \`\`\`\n>\n> - пункт`;
  ws = await createTestWorkspace({ "Меню.md": PAGE.replace("```js\nlet x;\n```", `${inGrid}\n\n\`\`\`js\nlet x;\n\`\`\``).replace("| A | B |\n| - | - |\n| 1 | 2 |\n\n> [!columns]", "> [!columns]") });
  await start(7);
  for (const width of [1280, 900, 640]) {
    await window_.viewport(width, 860);
    const { wideTable: _wide, smallTable: _small, grid: _grid, onePhoto: _one, ...rest } = edges();
    const text = rest.text;
    const tiles = Array.from(host.querySelectorAll('.ProseMirror > [data-callout="gallery"]')).map((el) => Math.round(Math.max(...Array.from(el.querySelectorAll(".layout-photo")).map((tile) => box(tile).right))));
    const inside = Array.from(host.querySelectorAll('[data-callout="gallery"] :is(table:has(td), .milkdown-code-block, ul)')).map((el) => Math.round(box(el).right));
    expect({ ...rest, tiles, inside }, `${width}`).toEqual({ ...Object.fromEntries(Object.keys(rest).map((key) => [key, text])), tiles: [text, text, text], inside: [text, text, text] });
  }
});

test("Back, Forward and the sidebar's button stay where they are while the page scrolls, and cover none of it", async () => {
  ws = await createTestWorkspace({ "Меню.md": `${PAGE}\n\n## Останнє\n\n${"Ще рядок.\n\n".repeat(60)}` });
  await start();
  for (const [width, wide] of [[1800, true], [1800, false], [1280, false], [1100, true], [800, false], [600, false]] as const) {
    await window_.viewport(width, 860);
    document.documentElement.toggleAttribute("data-wide", wide);
    const pane = host.querySelector(".editor-pane")!;
    const back = () => at('.page-nav [aria-label="Back"]');
    pane.scrollTop = 0;
    const before = back();
    const sheet = at(".page").top;
    pane.scrollTop = 1500;
    await expect.poll(() => at(".page").top).toBe(sheet - 1500);
    expect(back(), `${width}`).toEqual(before);
    // What is in the middle of the button is the button, and no text is behind it.
    const under = document.elementsFromPoint(before.x + 14, before.y + 14);
    expect(under[0].closest(".page-nav"), `${width}`).toBeTruthy();
    const text = at(".ProseMirror > p");
    const strip = at(".page-nav");
    expect(before.right < text.left || strip.height >= before.bottom - strip.top, `${width}`).toBe(true);
    // A heading gone to stands below the strip.
    const heading = Array.from(host.querySelectorAll<HTMLElement>("h2")).find((el) => el.textContent === "Останнє")!;
    await expect.poll(() => (pane as HTMLElement).style.scrollPaddingTop).toBe(`${strip.height + at(".page-messages").height}px`);
    heading.scrollIntoView({ block: "start" });
    expect(box(heading).top, `${width}`).toBeGreaterThan(strip.top + strip.height - 1);
  }
});

test("in smaller windows a wide page ends with the window, and at 900 px it is a page like any other", async () => {
  await window_.viewport(1280, 860);
  ws = await createTestWorkspace({ "Меню.md": PAGE });
  ws.keepPageWidth("wide");
  await start();
  const pane = () => host.querySelector(".editor-pane")!;
  expect(at(".page").left - at(".editor-pane").left).toBe(22);
  expect(at(".editor-pane").right - at(".page").right).toBe(22);
  for (const width of [1280, 1000, 900, 700]) {
    await window_.viewport(width, 860);
    expect(pane().scrollWidth, `${width}`).toBe(pane().clientWidth);
    expect(document.documentElement.scrollWidth, `${width}`).toBe(width);
  }
  const wide = at(".page");
  document.documentElement.removeAttribute("data-wide");
  expect(at(".page")).toEqual(wide);
  document.documentElement.setAttribute("data-wide", "");
});
