// `![[picture.png]]` in the whole app in WebKit (editor/embeddedPictures.ts): the
// picture Obsidian would show, at its width, from wherever Obsidian would take it, and
// the file as it was.

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

const SVG = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="teal"/></svg>`;

async function start(files: Record<string, string>, open: string) {
  ws = await createTestWorkspace(files);
  // (The app's own protocol isn't there: a picture's address holds it, and says which it is.)
  (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }).__TAURI_INTERNALS__.convertFileSrc = (path) =>
    `data:image/svg+xml;path=${encodeURIComponent(path)},${encodeURIComponent(files[path] ?? SVG(100, 50))}`;
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => row(open)).toBeDefined();
  await userEvent.click(row(open));
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(open);
  await expect.poll(() => host.querySelector(".ProseMirror")?.childElementCount ?? 0).toBeGreaterThan(0);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
beforeEach(() => {
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const row = (name: string) => Array.from(host.querySelectorAll<HTMLElement>(".row-title")).find((r) => r.textContent === name)!;
const embeds = () => Array.from(host.querySelectorAll<HTMLElement>(".ProseMirror .wikilink-embed"));
/** Which file each embed shows (null: its name). */
const shows = () => embeds().map((el) => { const src = el.querySelector("img")?.getAttribute("src"); return src ? decodeURIComponent(/;path=([^,]*)/.exec(src)![1]) : null; });
const writes = () => ws.calls.filter((c) => c.cmd === "write_page");
const listAgain = () => window.dispatchEvent(new Event("focus"));

describe("![[picture]]", () => {
  test("is the picture, by the name alone, by a path, at its width, inside a line and in a cell", async () => {
    const page = "![[лого.svg]]\n\nA line ![[pics/logo.svg|60]] goes on ![[лого.svg|A sign|40x20]].\n\n| A | B |\n| - | - |\n| ![[лого.svg\\|30]] | x |\n\n- ![[лого.svg|50]]\n";
    await start({ "Notes/Day.md": page, "Attachments/лого.svg": SVG(120, 80), "pics/logo.svg": SVG(200, 100), "Notes.md": "n\n" }, "Notes");
    await userEvent.click(host.querySelector<HTMLElement>('[aria-label="Expand"]')!);
    await expect.poll(() => row("Day")).toBeDefined();
    await userEvent.click(row("Day"));
    await expect.poll(shows).toEqual(["Attachments/лого.svg", "pics/logo.svg", "Attachments/лого.svg", "Attachments/лого.svg", "Attachments/лого.svg"]);
    const images = () => embeds().map((el) => el.querySelector("img")!);
    await expect.poll(() => images().every((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    const size = (img: HTMLElement) => { const box = img.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)]; };
    expect(images().map(size)).toEqual([[120, 80], [60, 30], [40, 20], [30, 20], [50, 33]]);
    expect(images().map((img) => img.alt)).toEqual(["лого.svg", "pics/logo.svg", "A sign", "лого.svg", "лого.svg"]);
    expect(writes()).toEqual([]);
    // Typed beside, it stays as it is written.
    await userEvent.click(host.querySelectorAll<HTMLElement>(".ProseMirror p")[1], { position: { x: 5, y: 12 } });
    await expect.poll(() => document.getSelection()?.anchorNode?.textContent).toBe("A line ");
    await new Promise((r) => setTimeout(r, 50));
    await userEvent.keyboard("{Meta>}{ArrowRight}{/Meta}!");
    await expect.poll(() => ws.read("Notes/Day.md")).toBe(page.replace("40x20]].", "40x20]].!"));
  });

  test("of several files with the name, it is the one Obsidian takes", async () => {
    // (Under the page's own folder before a shorter path elsewhere.)
    await start({ "Trip.md": "![[map.svg]] ![[Trip/deep/map.svg]] ![[/map2.svg]]\n", "Trip/deep/map.svg": SVG(10, 10), "A/map.svg": SVG(20, 20), "A/map2.svg": SVG(20, 20) }, "Trip");
    await expect.poll(shows).toEqual(["A/map.svg", "Trip/deep/map.svg", null]);
  });

  test("a page, a file that isn't a picture and one that isn't there stay names", async () => {
    await start({ "Home.md": "![[Other]] ![[plan.pdf]] ![[gone.png|300]] ![[Other.md#Goals]]\n", "Other.md": "x\n", "plan.pdf": "pdf" }, "Home");
    await expect.poll(() => embeds().map((el) => el.textContent)).toEqual(["Other", "plan.pdf", "gone.png", "Other.md > Goals"]);
    await expect.poll(() => embeds().map((el) => el.classList.contains("missing-link"))).toEqual([false, false, true, false]);
    expect(shows()).toEqual([null, null, null, null]);
    expect(embeds()[2].dataset.imageWidth).toBeUndefined();
  });

  test("a file that comes, or goes, meanwhile shows with the next listing, and the page isn't written", async () => {
    await start({ "Home.md": "See ![[late.svg|80]] here.\n" }, "Home");
    expect(shows()).toEqual([null]);
    await ws.writeOutside("Files/late.svg", SVG(100, 50));
    listAgain();
    await expect.poll(shows).toEqual(["Files/late.svg"]);
    await expect.poll(() => embeds()[0].classList.contains("missing-link")).toBe(false);
    await commands.ipcMoveToTrash(ws.root, ws.root, ["Files/late.svg"]);
    listAgain();
    await expect.poll(shows).toEqual([null]);
    expect(embeds()[0].textContent).toBe("late.svg");
    expect(writes()).toEqual([]);
  });

  test("one in a folder the app stays out of says so", async () => {
    await start({ ".notebookignore": "Code/\n", "Home.md": "![[Code/pic.png]]\n", "Code/pic.png": "png" }, "Home");
    await expect.poll(() => embeds()[0]?.getAttribute("aria-label")).toBe("The app stays out of “pic.png” (.notebookignore)");
    expect(shows()).toEqual([null]);
    expect(embeds()[0].textContent).toBe("");
  });

  test("Backspace takes it whole, and one ⌘Z brings it back", async () => {
    await start({ "Home.md": "a ![[p.svg|30]]\n", "p.svg": SVG(60, 30) }, "Home");
    await expect.poll(shows).toEqual(["p.svg"]);
    await userEvent.click(host.querySelector<HTMLElement>(".ProseMirror p")!, { position: { x: 200, y: 8 } });
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => ws.read("Home.md")).toMatch(/^a ?\n$/);
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await expect.poll(() => ws.read("Home.md")).toBe("a ![[p.svg|30]]\n");
    await expect.poll(shows).toEqual(["p.svg"]);
  });

  test("in a photo grid it is a photo like the others: whole, at its proportions, moved by the keys (joined with the grid)", async () => {
    const page = "> [!gallery]\n> ![[wide.svg|60]]\n> ![A caption](tall.svg)\n> ![[square.svg]]\n\nText.\n";
    await start({ "Home.md": page, "wide.svg": SVG(300, 100), "tall.svg": SVG(100, 200), "square.svg": SVG(100, 100) }, "Home");
    const tiles = () => Array.from(host.querySelectorAll<HTMLElement>(".layout-photo"));
    const size = (el: Element) => el.getBoundingClientRect();
    await expect.poll(() => tiles().map((el) => { const { width, height } = size(el.querySelector("img.image-inline") ?? el); return Math.round((width / height) * 10) / 10; })).toEqual([3, 0.5, 1]);
    expect(new Set(tiles().map((el) => Math.round(size(el).height))).size).toBe(1);
    await userEvent.click(tiles()[0]);
    await userEvent.keyboard("{Control>}{Meta>}{ArrowRight}{/Meta}{/Control}");
    await expect.poll(() => ws.read("Home.md")).toBe(page.replace("> ![[wide.svg|60]]\n> ![A caption](tall.svg)", "> ![A caption](tall.svg)\n> ![[wide.svg|60]]"));
    // The other way of moving lines leaves the grid's photos to it.
    await userEvent.keyboard("{Alt>}{Meta>}{ArrowDown}{/Meta}{/Alt}");
    await expect.poll(() => host.querySelector(".ProseMirror")?.firstElementChild?.tagName).toBe("P");
    await expect.poll(() => ws.read("Home.md")).toMatch(/^Text\.\n\n> \[!gallery\]\n/);
  });
});
