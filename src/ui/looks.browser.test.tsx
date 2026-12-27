// The looks in the whole app: how one is chosen and kept, where a section's
// colour comes from, and the cover. That everything is clear in both, whatever the
// hue, is look.browser.test.tsx's.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App, { MENU_EVENT } from "../App";
import { iconHue } from "../lib/iconHue";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";
import { asRgb } from "./useWindowColour";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILES: Record<string, string> = {
  "Avocado.md": '---\nicon: "🥑"\n---\nA section with a colour.\n',
  "Avocado/Inside.md": '---\nicon: "🐬"\n---\nIn it.\n',
  "Avocado/Inside/Deeper.md": "Deeper.\n",
  "Plain.md": "No icon.\n",
  "Folder/Page.md": "In a folder without a page.\n",
  "Picture.md": '---\nicon: "Picture/_assets/i.png"\n---\nA picture as its icon.\n',
  "Picture/_assets/i.png": "not really a png",
};

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;
const html = document.documentElement;

async function render() {
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
}
async function start(files: Record<string, string> = FILES, before: (ws: TestWorkspace) => void = () => {}) {
  ws = await createTestWorkspace(files);
  before(ws);
  await render();
}

beforeEach(async () => {
  await page.viewport(1280, 860);
  host = document.createElement("div");
  host.style.height = "860px";
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
});

const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
const one = (selector: string) => {
  const el = host.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`nothing is ${selector}`);
  return el;
};
const button = (label: string) => {
  const found = all("button").find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const radio = (name: string) => all('input[type="radio"]').find((el) => el.closest("label")!.querySelector(".look-name")!.textContent === name) as HTMLInputElement;
/** One of the row under the looks. */
const light = (name: string) => all('.appearance-choice input[type="radio"]').find((el) => el.closest("label")!.textContent === name) as HTMLInputElement;
const row = (title: string) => all(".tree-row").find((r) => r.getAttribute("aria-label") === title)!;
const hueOf = (title: string) => row(title).closest<HTMLElement>(".section")!.dataset.hue;

async function open(title: string) {
  await expect.poll(() => row(title)).toBeTruthy();
  await userEvent.click(row(title).querySelector(".row-title")!);
  await expect.poll(() => host.querySelector(".page-title")?.textContent).toBe(title);
  await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
}
const expand = (title: string) => userEvent.click(row(title).querySelector(".disclosure")!);

/** Every value an attribute of <html> takes from now on. */
function watch(attribute: string) {
  const seen = [html.getAttribute(attribute)];
  const observer = new MutationObserver(() => seen.push(html.getAttribute(attribute)));
  observer.observe(html, { attributes: true, attributeFilter: [attribute] });
  return { seen, stop: () => observer.disconnect() };
}

/** The commands that could have changed the notebook. */
const changes = () => ws.calls.filter((c) => /write_page|write_format|create_|duplicate_|move_|restore|trash|save_attachment|recovery/.test(c.cmd) && c.cmd !== "list_recoveries");

describe("the look is chosen in Settings", () => {
  test("⌘, opens them; a click shows the other look at once and keeps it for the next start, and nothing of it is in the notebook", async () => {
    await start();
    await open("Avocado");
    expect(html.dataset.look).toBe("raised");
    const names = await ws.list("");
    await userEvent.keyboard("{Meta>},{/Meta}");
    await expect.poll(() => dialog()?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(all(".look-name").map((el) => el.textContent)).toEqual(["Raised", "Plain", "Color"]);
    expect([radio("Raised").checked, document.activeElement === radio("Raised")]).toEqual([true, true]);
    // (Side by side, each button on its picture's name's line.)
    const [pictures, buttons] = [all(".look-picture"), all('.look-option input')].map((els) => els.map((el) => el.getBoundingClientRect()));
    expect([new Set(pictures!.map(({ top }) => top)).size, buttons!.every((b, i) => b.top >= pictures![i]!.bottom && b.right <= pictures![i]!.right)]).toEqual([1, true]);
    await userEvent.click(all(".look-picture")[2]!);
    expect([html.dataset.look, radio("Color").checked]).toEqual(["colour", true]);
    await expect.poll(() => ws.lookKept()).toBe("colour");
    await userEvent.click(button("Done"));
    expect(dialog()).toBeNull();
    // The next start, in the same look from the first moment.
    await act(async () => root.unmount());
    const looks = watch("data-look");
    await render();
    await open("Plain");
    looks.stop();
    expect(looks.seen.filter((look) => look !== null)).toEqual(expect.arrayContaining(["colour"]));
    expect(looks.seen).not.toContain("raised");
    expect([changes(), await ws.list("")]).toEqual([[], names]);
  });

  test("by keyboard alone, from the app's menu: the arrows choose, Tab goes on to light or dark and to Done, Enter leaves, and the keyboard is where it was", async () => {
    await start();
    await open("Plain");
    await expect.poll(() => host.querySelector(".ProseMirror p")).toBeTruthy();
    await userEvent.click(one(".ProseMirror p"));
    await act(async () => emit(MENU_EVENT, "settings"));
    await expect.poll(() => document.activeElement).toBe(radio("Raised"));
    await userEvent.keyboard("{ArrowRight}");
    expect([html.dataset.look, document.activeElement === radio("Plain")]).toEqual(["plain", true]);
    await userEvent.keyboard("{ArrowRight}");
    expect([html.dataset.look, document.activeElement === radio("Color")]).toEqual(["colour", true]);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(html.dataset.look).toBe("raised");
    // Tab stops at each group once, as in any.
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(light("As macOS has it"));
    // (The text's size, where Normal can't be chosen while it is that, and the page's width.)
    await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}");
    expect(document.activeElement?.textContent).toBe("Done");
    await userEvent.keyboard("{Shift>}{Tab}{Tab}{Tab}{Tab}{Tab}{/Shift}");
    expect(document.activeElement).toBe(radio("Raised"));
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{Tab}{Tab}{Tab}{Tab}{Tab}");
    expect(document.activeElement?.textContent).toBe("Done");
    await userEvent.keyboard("{Enter}");
    expect(dialog()).toBeNull();
    await expect.poll(() => document.activeElement?.closest(".ProseMirror")).toBeTruthy();
    await expect.poll(() => ws.lookKept()).toBe("colour");
  });

  test("from the sidebar's button, and with the key of ⌘, on the Ukrainian layout", async () => {
    await start();
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.click(button("Settings"));
    expect(dialog()?.textContent).toContain("Look");
    await userEvent.keyboard("{Escape}");
    expect(dialog()).toBeNull();
    const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key, code: "Comma", metaKey: true, bubbles: true, cancelable: true }));
    // On Dvorak that key is W: it closes the window.
    press("w");
    await new Promise((r) => setTimeout(r, 50));
    expect(dialog()).toBeNull();
    press("б");
    await expect.poll(dialog).toBeTruthy();
  });

  test("each picture is drawn in its own look, whichever is on", async () => {
    await start();
    await open("Avocado");
    await userEvent.click(button("Settings"));
    const heads = () => all(".look-head").map((el) => getComputedStyle(el).backgroundImage !== "none");
    const chosen = () => all(".look-row.chosen").map((el) => getComputedStyle(el).backgroundColor);
    /** A card with a colour: filled with it, or tinted; and the words' lines on it. */
    const cards = () => all(".look-card").map((el) => [getComputedStyle(el).backgroundImage !== "none", getComputedStyle(el.querySelector(".look-line")!).backgroundColor]);
    const [rows, filled] = [chosen(), cards()];
    expect(heads()).toEqual([false, false, true]);
    expect(new Set(rows).size).toBe(3);
    expect(filled.map(([fill]) => fill)).toEqual([true, false, false]);
    expect(filled[0]![1]).not.toBe(filled[1]![1]);
    for (const look of ["Color", "Plain", "Raised"]) {
      await userEvent.click(radio(look));
      expect([heads(), chosen(), cards()], look).toEqual([[false, false, true], rows, filled]);
    }
  });

  // (The last line was cut and Done out of sight in the window the app opens with.)
  test.each([[1200, 768], [1440, 700], [900, 600], [760, 400]])("all of them, Done too, are in a window of %i by %i, or can be scrolled to; the keyboard has one ring", async (width, height) => {
    await page.viewport(width, height);
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "painted" }));
    await open("Plain");
    await userEvent.keyboard("{Meta>},{/Meta}");
    await expect.poll(dialog).toBeTruthy();
    const [box, done] = [dialog()!.getBoundingClientRect(), button("Done").getBoundingClientRect()];
    expect([box.top >= 0, box.bottom <= height]).toEqual([true, true]);
    if (height >= 700) expect([dialog()!.scrollHeight <= dialog()!.clientHeight, done.bottom < box.bottom]).toEqual([true, true]);
    else {
      button("Done").scrollIntoView();
      expect(button("Done").getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
    }
    await userEvent.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
    const rings = all(".look-option, .look-option *").filter((el) => getComputedStyle(el).outlineStyle !== "none");
    expect(rings).toEqual([radio("Raised")]);
  });

  test("before a folder is chosen too, where the other shortcuts do nothing", async () => {
    await start(FILES, (ws) => ws.startWithoutFolder());
    await expect.poll(() => host.querySelector(".welcome")).toBeTruthy();
    await userEvent.keyboard("{Meta>}n{/Meta}");
    expect(dialog()).toBeNull();
    await userEvent.keyboard("{Meta>},{/Meta}");
    await expect.poll(dialog).toBeTruthy();
    await userEvent.click(radio("Color"));
    await expect.poll(() => ws.lookKept()).toBe("colour");
  });

  test("one that can't be kept is shown all the same, and it is said", async () => {
    await start(FILES, (ws) => ws.failLooks(1));
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.click(button("Settings"));
    await userEvent.click(radio("Color"));
    await expect.poll(() => host.querySelector('.settings-dialog [role="alert"]')?.textContent).toContain("couldn't be kept");
    expect([html.dataset.look, ws.lookKept()]).toEqual(["colour", null]);
    // Chosen again it is kept, and nothing is said any more.
    await userEvent.click(radio("Color"));
    await expect.poll(() => ws.lookKept()).toBe("colour");
    expect(host.querySelector('.settings-dialog [role="alert"]')).toBeNull();
    // The same for light and dark.
    ws.failAppearances(1);
    await userEvent.click(light("Dark"));
    await expect.poll(() => host.querySelector('.settings-dialog [role="alert"]')?.textContent).toContain("couldn't be kept");
    expect(ws.appearanceKept()).toBeNull();
    await userEvent.click(light("Dark"));
    await expect.poll(() => ws.appearanceKept()).toBe("dark");
    expect(host.querySelector('.settings-dialog [role="alert"]')).toBeNull();
  });

  test("light or dark chosen before the kept one was read stands", async () => {
    await start(FILES, (ws) => ws.delayAppearanceRead(1500));
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.click(button("Settings"));
    await userEvent.click(light("Dark"));
    await new Promise((r) => setTimeout(r, 1600));
    expect([light("Dark").checked, ws.appearanceKept()]).toEqual([true, "dark"]);
  });

  test("settings that couldn't be read are told of once: under Choose folder…, or beside the pages", async () => {
    await start(FILES, (ws) => {
      ws.startWithoutFolder();
      ws.setAsideSettings("settings.unreadable.json");
    });
    await expect.poll(() => host.querySelector(".welcome .error")?.textContent ?? "").toContain("kept as “settings.unreadable.json”");
    expect(ws.calls.filter(({ cmd }) => cmd === "take_settings_note").length).toBeGreaterThan(0);
  });

  test("settings that couldn't be read, with a folder open", async () => {
    await start(FILES, (ws) => ws.setAsideSettings("settings.unreadable-2.json"));
    await expect.poll(() => host.querySelector(".ops-note")?.textContent ?? "").toContain("kept as “settings.unreadable-2.json”");
  });

  test("light or dark, over what macOS says: from the row under the looks and from ⌘K, one choice", async () => {
    await start();
    await expect.poll(() => row("Plain")).toBeTruthy();
    const chose = () => ws.calls.filter(({ cmd }) => cmd === "choose_appearance").map(({ args }) => args.appearance);
    const command = async (typed: string, title: string) => {
      await userEvent.keyboard("{Meta>}k{/Meta}");
      await expect.poll(() => host.querySelector(".search-panel input")).toBeTruthy();
      await userEvent.fill(one(".search-panel input"), typed);
      await expect.poll(() => host.querySelector('[role="option"][aria-selected="true"] .search-title')?.textContent).toBe(title);
      await userEvent.keyboard("{Enter}");
    };
    await command("settings", "Settings…");
    // (⌘K's own panel is a dialog too, and goes first.)
    await expect.poll(() => light("As macOS has it")?.checked).toBe(true);
    await userEvent.click(light("Dark"));
    await expect.poll(() => light("Dark").checked).toBe(true);
    expect([chose(), html.dataset.look, ws.lookKept()]).toEqual([["dark"], "raised", null]);
    await userEvent.click(button("Done"));
    await command("light appearance", "Light Appearance");
    await expect.poll(chose).toEqual(["dark", "light"]);
    await userEvent.click(button("Settings"));
    await expect.poll(() => light("Light")?.checked).toBe(true);
    await userEvent.click(light("As macOS has it"));
    await expect.poll(chose).toEqual(["dark", "light", null]);
    await userEvent.click(button("Done"));
    // The designs are commands as well, those that aren't on.
    await command("look", "Plain Look");
    await expect.poll(() => ws.lookKept()).toBe("plain");
    await command("look", "Raised Look");
    await expect.poll(() => ws.lookKept()).toBe("raised");
    await command("color look", "Color Look");
    await expect.poll(() => ws.lookKept()).toBe("colour");
    expect(chose()).toHaveLength(3);
  });

  test("two choices of light or dark in a row are kept in their order", async () => {
    await start(FILES, (ws) => ws.delayAppearance(200));
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.click(button("Settings"));
    light("As macOS has it").focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(light("Dark").checked).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect([light("Dark").checked, ws.appearanceKept()]).toEqual([true, "dark"]);
  });

  test.each(["Color Look", "Dark Appearance"])("%s chosen in ⌘K that can't be kept is shown, and it is said beside the pages", async (command) => {
    await start(FILES, (ws) => {
      ws.failLooks(1);
      ws.failAppearances(1);
    });
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await expect.poll(() => host.querySelector(".search-panel input")).toBeTruthy();
    await userEvent.fill(one(".search-panel input"), command);
    await expect.poll(() => host.querySelector('[role="option"][aria-selected="true"] .search-title')?.textContent).toBe(command);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => host.textContent).toContain("The choice couldn't be kept, so it lasts until the app is closed.");
    if (command === "Color Look") expect(html.dataset.look).toBe("colour");
    // Settings show the one that is on, and say it too.
    await userEvent.click(button("Settings"));
    expect((command === "Color Look" ? radio("Color") : light("Dark")).checked).toBe(true);
    expect(one('.settings-dialog [role="alert"]').textContent).toContain("couldn't be kept");
  });

  test("light or dark that can't be kept is shown all the same, and it is said", async () => {
    await start(FILES, (ws) => ws.failAppearances(1));
    await expect.poll(() => row("Plain")).toBeTruthy();
    await userEvent.click(button("Settings"));
    await userEvent.click(light("Dark"));
    await expect.poll(() => host.querySelector('.settings-dialog [role="alert"]')?.textContent).toContain("couldn't be kept");
    expect([light("Dark").checked, ws.appearanceKept()]).toEqual([true, null]);
    // The next one is kept, and nothing is said any more.
    await userEvent.click(light("Light"));
    await expect.poll(() => ws.appearanceKept()).toBe("light");
    await expect.poll(() => host.querySelector('.settings-dialog [role="alert"]')).toBeNull();
  });

  test.each([["a look of a newer app", "aurora"], ["not even a name", 7]])("%s is taken for Raised, and stays in the settings", async (_, kept) => {
    await start(FILES, (ws) => ws.keepLook(kept));
    await open("Plain");
    expect([html.dataset.look, ws.lookKept()]).toEqual(["raised", kept]);
  });

  test("nothing is shown until it is known", async () => {
    await start(FILES, (ws) => {
      ws.keepLook("colour");
      ws.delayLookReads(300);
    });
    await new Promise((r) => setTimeout(r, 150));
    expect([host.querySelector(".sidebar"), host.querySelector(".app")!.className]).toEqual([null, "app loading"]);
    await expect.poll(() => host.querySelector(".sidebar")).toBeTruthy();
    expect(html.dataset.look).toBe("colour");
  });
});

test("with less transparency asked of macOS nothing is seen through anything, from the moment the person is back", async () => {
  await start();
  await open("Plain");
  await userEvent.click(button("Settings"));
  const shade = () => getComputedStyle(one(".dialog-backdrop")).backgroundColor;
  expect(shade()).not.toBe("rgba(0, 0, 0, 0)");
  ws.reduceTransparency(true);
  window.dispatchEvent(new Event("focus"));
  await expect.poll(shade).toBe("rgba(0, 0, 0, 0)");
  ws.reduceTransparency(false);
  window.dispatchEvent(new Event("focus"));
  await expect.poll(shade).not.toBe("rgba(0, 0, 0, 0)");
});

// macOS's own glass behind the sidebar (src-tauri/src/glass.rs): an option, off until
// a person turns it on. What it does to the window only a real window shows; here is
// what the page asks of it and what it paints itself.
describe("glass behind the sidebar", () => {
  const glassChoice = (name: string) => all('.glass-choice input[type="radio"]').find((el) => el.closest("label")!.textContent === name) as HTMLInputElement;
  const asked = () => ws.glass.asked.at(-1);
  /** What the sidebar and the window paint: how much of each lets what is behind through. */
  const alphaOf = (el: Element, what: "backgroundImage" | "backgroundColor") => {
    const said = getComputedStyle(el)[what];
    return said === "none" || said === "rgba(0, 0, 0, 0)" ? 0 : /\/ 0\.8\)/.test(said) ? 0.8 : 1;
  };

  test("is offered only on a Mac that has it, and is off until a person turns it on", async () => {
    await start();
    await open("Plain");
    await userEvent.click(button("Settings"));
    expect(all(".glass-choice")).toEqual([]);
    expect(html.hasAttribute("data-glass")).toBe(false);
    // (Never asked for by itself.)
    expect(ws.calls.filter((c) => c.cmd === "show_glass")).toEqual([]);
  });

  test("chosen in Settings it is there at once, kept for the next start, and its cost is said beside it", async () => {
    await start(FILES, (ws) => void (ws.glass.there = true));
    await open("Plain");
    expect(html.hasAttribute("data-glass")).toBe(false);
    await userEvent.click(button("Settings"));
    expect(glassChoice("The window's color").checked).toBe(true);
    expect(one(".glass-costs").textContent).toMatch(/It costs: .*whenever anything on the screen moves/);
    // (In sight, not only for a screen reader: what the looks' own sentences are since 2026-12-23.)
    expect(one(".glass-costs").getBoundingClientRect().height).toBeGreaterThan(12);
    expect(glassChoice("macOS's glass").getAttribute("aria-describedby")).toBe(one(".glass-costs").id);
    await userEvent.click(glassChoice("macOS's glass"));
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(true);
    expect(ws.glass.kept).toBe("glass");
    // The window was asked for it as wide as the sidebar stands.
    expect(asked()).toEqual({ kind: "glass", sidebar: one(".sidebar").getBoundingClientRect().width });
    // The sidebar's own paint is thinned, the window paints nothing, the pane stays whole.
    expect([alphaOf(one(".sidebar"), "backgroundImage"), alphaOf(html, "backgroundColor"), alphaOf(one(".editor-pane"), "backgroundImage")]).toEqual([0.8, 0, 1]);
    await userEvent.click(glassChoice("The window's color"));
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(false);
    expect(ws.glass.kept).toBe("painted");
    expect([alphaOf(one(".sidebar"), "backgroundImage"), alphaOf(html, "backgroundColor")]).toEqual([1, 1]);
  });

  test("with the sidebar hidden, or over the page in a narrow window, nothing is glass; dragged wider, the glass is as wide", async () => {
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "glass" }));
    await open("Plain");
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(true);
    one(".app").style.setProperty("--sidebar", "333px");
    await expect.poll(() => asked()).toEqual({ kind: "glass", sidebar: 333 });
    await userEvent.click(button("Hide sidebar"));
    await expect.poll(() => asked()).toEqual({ kind: "glass", sidebar: 0 });
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(false);
    await userEvent.click(button("Show sidebar"));
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(true);
    await page.viewport(640, 860);
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(false);
    await userEvent.click(button("Show sidebar"));
    await expect.poll(() => one(".sidebar").classList.contains("over")).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    // (Over the page it is whole: the page is behind it, not the desktop.)
    expect([asked()!.sidebar, html.hasAttribute("data-glass")]).toEqual([0, false]);
  });

  test("when the Mac turns it off by itself (Low Power Mode, less transparency, full screen) the page follows, and has it back after", async () => {
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "glass" }));
    await open("Plain");
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(true);
    await act(async () => void (await emit("relievo://glass", "painted")));
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(false);
    // (The person's choice stands.)
    expect(ws.glass.kept).toBe("glass");
    await act(async () => void (await emit("relievo://glass", "glass")));
    await expect.poll(() => html.hasAttribute("data-glass")).toBe(true);
  });
});

// The wallpaper's own picture, softened by Rust (src-tauri/src/wallpaper.rs): laid where the
// desktop has it, an ordinary background, with nothing that is drawn again.
describe("the wallpaper behind the sidebar", () => {
  const background = () => getComputedStyle(one(".sidebar"));
  const laid = () => [background().backgroundPosition.split(", ").at(-1), background().backgroundSize.split(", ").at(-1)];
  const still = () => html.hasAttribute("data-still");
  const pictures = () => ws.calls.filter(({ cmd }) => cmd === "still_picture").map(({ args }) => args.known);

  test("is laid where the desktop has it, moves when the window has, and is read again only when it is another one", async () => {
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "still" }));
    await open("Plain");
    await expect.poll(still).toBe(true);
    expect(html.hasAttribute("data-glass")).toBe(false);
    expect(background().backgroundImage).toContain("data:image/gif");
    expect(laid()).toEqual(["-100px -60px", "2000px 1300px"]);
    // (Nothing that has to be drawn with what is behind it.)
    for (const el of [html, ...all("*")]) expect(getComputedStyle(el).getPropertyValue("backdrop-filter") || getComputedStyle(el).getPropertyValue("-webkit-backdrop-filter") || "none").toBe("none");
    const first = pictures().length;
    Object.assign(ws.glass.still!, { x: -40, y: 300 });
    await act(async () => void (await emit("relievo://desk")));
    await expect.poll(laid).toEqual(["40px -300px", "2000px 1300px"]);
    // The picture has come; after that only its place is asked for.
    expect(pictures().slice(first)).toEqual(["a"]);
    ws.glass.still!.key = "b";
    await act(async () => void window.dispatchEvent(new FocusEvent("focus")));
    await expect.poll(() => pictures().slice(first)).toEqual(["a", "a"]);
  });

  test("a wallpaper that has no picture, or the wish for less transparency, leaves the window's colour", async () => {
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "still", still: null }));
    await open("Plain");
    await expect.poll(() => pictures().length).toBeGreaterThan(0);
    expect([still(), background().backgroundImage.includes("url(")]).toEqual([false, false]);
    ws.glass.still = { key: "a", width: 2000, height: 1300, x: 0, y: 0 };
    await act(async () => void (await emit("relievo://glass", "still")));
    await expect.poll(still).toBe(true);
    await act(async () => void (await emit("relievo://glass", "painted")));
    await expect.poll(still).toBe(false);
  });

  // (It was asked for as dark always: in the light the names stood on a dark grey.)
  test("is as light or as dark as the window is, and made again when that changes", async () => {
    await commands.emulateMedia({ colorScheme: "light" });
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "still" }));
    await open("Plain");
    await expect.poll(still).toBe(true);
    const asked = () => [...new Set(ws.calls.filter(({ cmd }) => cmd === "still_picture").map(({ args }) => args.dark))];
    expect(asked()).toEqual([false]);
    await commands.emulateMedia({ colorScheme: "dark" });
    await expect.poll(asked).toEqual([false, true]);
  });

  test("is one of three choices in Settings, by its name", async () => {
    await start(FILES, (ws) => void Object.assign(ws.glass, { there: true, kept: "still" }));
    await open("Plain");
    await userEvent.click(button("Settings"));
    const names = () => all('.glass-choice input').map((el) => `${el.closest("label")!.textContent}${(el as HTMLInputElement).checked ? " *" : ""}`);
    expect(names()).toEqual(["The wallpaper, softened *", "The window's color", "macOS's glass"]);
    await userEvent.click(all(".glass-choice label")[1]!);
    await expect.poll(still).toBe(false);
    expect(ws.glass.kept).toBe("painted");
  });
});

describe("a section has the colour of its icon", () => {
  // What the approved pictures show, and greys.
  test.each([
    ["🏠", "red"], ["📥", "blue"], ["🤝", "amber"], ["💼", "orange"], ["🔮", "pink"], ["🐬", "teal"], ["📚", "green"], ["🥑", "olive"], ["🧱", "red"],
    ["🖤", null], ["⚪", null],
    ["🥑🥑🥑", "olive"], ["🇺🇦", "olive"],
    // (The last of three counts as the first does.)
    ["⬛⬛🥑", "olive"],
  ] as const)("%s is %s", (emoji, hue) => {
    expect(iconHue(emoji)).toBe(hue);
  });

  test("the sidebar's sections have theirs; the window has that of the section the page is in, however deep", async () => {
    await start();
    await expect.poll(() => row("Avocado")).toBeTruthy();
    await expect.poll(() => hueOf("Avocado")).toBe("olive");
    // No icon, no page, or a picture: none.
    expect([hueOf("Plain"), hueOf("Folder"), hueOf("Picture")]).toEqual(["none", "none", "none"]);
    expect(html.dataset.hue).toBeUndefined();
    await expand("Avocado");
    await expand("Inside");
    await open("Deeper");
    expect(html.dataset.hue).toBe("olive");
    expect(one(".page-path").textContent).toMatch(/Avocado\s+›\s+Inside$/);
    // A page's own icon colours nothing.
    await open("Inside");
    expect(html.dataset.hue).toBe("olive");
    await open("Plain");
    expect(html.dataset.hue).toBeUndefined();
    expect(host.querySelector(".page-path")).toBeNull();
    expect(changes()).toEqual([]);
  });

  test("it stays while a page is renamed, and with the new name", async () => {
    await start();
    await expect.poll(() => row("Avocado")).toBeTruthy();
    await expand("Avocado");
    await open("Inside");
    ws.delayMoves(120);
    const hues = watch("data-hue");
    const sheets = new Set<string>();
    const looking = setInterval(() => sheets.add(one(".page").className), 5);
    await userEvent.click(one(".page-title > span"));
    await userEvent.keyboard("{Meta>}a{/Meta}Zebra{Enter}");
    await expect.poll(() => row("Zebra"), { timeout: 4000 }).toBeTruthy();
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
    clearInterval(looking);
    hues.stop();
    expect(new Set(hues.seen)).toEqual(new Set(["olive"]));
    expect([...sheets]).toEqual(["page"]);
    // The section itself, renamed.
    await open("Avocado");
    await userEvent.click(one(".page-title > span"));
    await userEvent.keyboard("{Meta>}a{/Meta}Yard{Enter}");
    await expect.poll(() => row("Yard"), { timeout: 4000 }).toBeTruthy();
    await expect.poll(() => hueOf("Yard")).toBe("olive");
    expect(html.dataset.hue).toBe("olive");
  });

  test("picking a section's icon says each one's colour first, and then the window has it", async () => {
    await start();
    await open("Plain");
    await userEvent.click(button("Add an icon"));
    await expect.poll(() => all(".icon-grid button").find((b) => b.textContent === "🌊")?.dataset.hue).toBe("blue");
    const wave = all(".icon-grid button").find((b) => b.textContent === "🌊")!;
    expect(wave.getAttribute("aria-label")).toBe("🌊, Blue");
    await userEvent.hover(wave);
    await expect.poll(() => one(".icon-colour").textContent).toBe("Blue");
    // A typed one's as well.
    await userEvent.hover(one(".dialog-title"));
    await userEvent.fill(one("input.dialog-input"), "🦄");
    await expect.poll(() => one(".icon-colour").textContent).toMatch(/^(Pink|Violet)$/);
    await userEvent.click(wave);
    await expect.poll(() => html.dataset.hue).toBe("blue");
    await expect.poll(() => hueOf("Plain")).toBe("blue");
    expect(await ws.read("Plain.md")).toBe('---\nicon: "🌊"\n---\nNo icon.\n');
  });

  test("a page inside one is promised no colour: it has its section's", async () => {
    await start();
    await expect.poll(() => row("Avocado")).toBeTruthy();
    await expand("Avocado");
    await open("Inside");
    await userEvent.click(button("Change the icon"));
    await expect.poll(dialog).toBeTruthy();
    expect([host.querySelector(".icon-colour"), all(".icon-grid button[data-hue]").length]).toEqual([null, 0]);
  });

  test("the title bar has the colour of the window's top", async () => {
    await start(FILES, (ws) => ws.keepLook("colour"));
    const bar = () => ws.calls.filter((c) => c.cmd === "window_colour").at(-1)?.args;
    await open("Plain");
    await expect.poll(bar).toBeTruthy();
    // (Three whole numbers, as a window takes them.)
    expect(Object.keys(bar()!).sort()).toEqual(["blue", "green", "red"]);
    for (const part of Object.values(bar()!)) expect(Number.isInteger(part) && (part as number) >= 0 && (part as number) <= 255).toBe(true);
    const grey = JSON.stringify(bar());
    await open("Avocado");
    await expect.poll(() => JSON.stringify(bar())).not.toBe(grey);
  });

  test("a colour is read as the screen has it, without drawing it", () => {
    const colours = ["rgb(10, 20, 30)", "#ececec", "oklch(0.21 0.006 262)", "oklch(0.93 0.02 262)", "color(display-p3 1 0.2 0)", "hsl(200 50% 40%)"];
    const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")!;
    const drawn = colours.map((colour) => {
      pen.fillStyle = colour;
      pen.fillRect(0, 0, 1, 1);
      return [...pen.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    try {
      colours.forEach((colour, i) => asRgb(colour)!.forEach((part, j) => expect(Math.abs(part - drawn[i][j]), `${colour}: ${asRgb(colour)}, drawn ${drawn[i]}`).toBeLessThanOrEqual(1)));
      // (Reading a pixel back waits for WebKit's graphics process, which is only starting then.)
      expect(getContext).not.toHaveBeenCalled();
    } finally {
      getContext.mockRestore();
    }
    expect(asRgb("no colour")).toBeNull();
  });

  // Seen in the real window: with the print panel open, the bar of a dark window was white.
  test("and keeps it while the page is set for paper", async () => {
    await commands.emulateMedia({ colorScheme: "dark" });
    try {
      await start();
      await open("Plain");
      const bars = () => ws.calls.filter((c) => c.cmd === "window_colour");
      await expect.poll(() => bars().length).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 100));
      const dark = JSON.stringify(bars().at(-1)!.args);
      await commands.emulateMedia({ colorScheme: "light", media: "print" });
      await new Promise((r) => setTimeout(r, 200));
      expect(JSON.stringify(bars().at(-1)!.args)).toBe(dark);
      // Changed in macOS meanwhile, it is followed once the paper is gone.
      await commands.emulateMedia({ colorScheme: "light", media: null });
      await expect.poll(() => JSON.stringify(bars().at(-1)!.args)).not.toBe(dark);
    } finally {
      await commands.emulateMedia({ colorScheme: null, media: null });
    }
  });
});

// The page is closed for a moment when it moves, or a page it links to does; in a
// big notebook that is seconds. (Reviewed 2026-12-23: a name half typed was given to
// the page by the head going away under the keyboard.)
describe("while the page is closed for an operation", () => {
  const HELD: Record<string, string> = {
    "Alpha.md": '---\nicon: "🥑"\n---\nSee [b](./Beta.md).\n',
    "Beta.md": "Beta.\n",
    "Box.md": "Box.\n",
    "Linker.md": "Look at [[Alpha]].\n",
  };
  const letter = () => {
    const text = document.createTreeWalker(one(".page-title"), NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    return Math.round(range.getBoundingClientRect().left);
  };
  async function dropInto(from: string, to: string) {
    const [a, b] = [from, to].map((title) => row(title).querySelector(".row-title")!.getBoundingClientRect()).map((box) => [box.left + box.width / 2, box.top + box.height / 2] as const);
    await commands.mouse("move", ...a!);
    await commands.mouse("down");
    await commands.mouse("move", a![0], a![1] + 6);
    await commands.mouse("move", ...b!);
    await commands.mouse("up");
  }
  const closed = () => expect.poll(() => host.querySelector(".page-editor")).toBeNull();
  const back = () => expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert, { timeout: 5000 }).toBe(false);

  test("its title, icon and colour stay where they are, and a name half typed is given to nothing", async () => {
    await start(HELD);
    await open("Alpha");
    const at = letter();
    // (The pages are read first, with this one still open; then it is closed.)
    ws.delayReads(200);
    ws.delayMoves(600);
    await dropInto("Beta", "Box");
    await userEvent.tripleClick(one(".page-title > span"));
    await userEvent.keyboard("Kit");
    expect(one(".page-title").textContent).toBe("Kit");
    await expect.poll(() => host.querySelector(".page-editor"), { timeout: 4000 }).toBeNull();
    ws.delayReads(0);
    expect([one(".page-title").textContent, one(".page-icon").textContent, letter(), html.dataset.hue]).toEqual(["Alpha", "🥑", at, "olive"]);
    await userEvent.keyboard("ZZ");
    expect(one(".page-title").textContent).toBe("Alpha");
    await back();
    await new Promise((r) => setTimeout(r, 400));
    // Another page, and back: nothing waits to be renamed.
    await open("Linker");
    await open("Alpha");
    expect(await ws.read("Linker.md")).toBe("Look at [[Alpha]].\n");
    expect((await ws.tree()).filter((path) => /Kit|ZZ/.test(path))).toEqual([]);
    expect(await ws.read("Alpha.md")).toBe('---\nicon: "🥑"\n---\nSee [b](./Box/Beta.md).\n');
  });

  test("another folder chosen meanwhile shows nothing of it", async () => {
    await start(HELD);
    await open("Alpha");
    await ws.pickOther({ "Elsewhere.md": "Elsewhere.\n" });
    ws.delayMoves(1500);
    await dropInto("Beta", "Box");
    await closed();
    await userEvent.click(button("Change folder…"));
    await expect.poll(() => row("Elsewhere"), { timeout: 4000 }).toBeTruthy();
    expect([host.querySelector(".page-title"), html.dataset.hue, one(".empty-state").textContent]).toEqual([null, undefined, "Choose a page on the left."]);
  });

  test("a page that goes to the Trash goes from the window at once, though the list of pages takes its time", async () => {
    await start(HELD);
    await open("Box");
    ws.delayListings(1500);
    await userEvent.click(row("Box").querySelector<HTMLElement>(".row-menu")!);
    await userEvent.click(button("Move to Trash"));
    await expect.poll(async () => (await ws.tree()).includes("Box.md"), { timeout: 5000 }).toBe(false);
    await expect.poll(() => host.querySelector(".page-title"), { timeout: 500 }).toBeNull();
    expect(row("Box")).toBeTruthy();
    ws.delayListings(0);
  });
});

describe("two cards in a row, with the keyboard and the mouse", () => {
  const link = (kind: string, i: number) => (kind === "wikilinks" || (kind === "both" && i % 2 === 0) ? `[[N${i}]]` : `[N${i}](./N${i}.md)`);
  const blockAt = () => {
    const at = document.getSelection()?.anchorNode;
    return Array.from(one(".ProseMirror").children).find((el) => at && el.contains(at))?.textContent ?? null;
  };
  async function openCards(count: number, kind: string) {
    const numbers = Array.from({ length: count }, (_, i) => i);
    await start({
      ...Object.fromEntries(numbers.map((i) => [`N${i}.md`, "x\n"])),
      "A.md": `Above them all.\n\n${numbers.map((i) => link(kind, i)).join("\n\n")}\n\nBelow them all.\n`,
    });
    await open("A");
    await expect.poll(() => all(".subpage-card[data-card-line]").length).toBe(count);
    return ["Above them all.", ...numbers.map((i) => `N${i}`), "Below them all."];
  }

  test.each([1, 2, 3, 4, 5].flatMap((count) => ["links", "wikilinks", "both"].map((kind) => [count, kind] as const)))("↓ and ↑ go through %i of them (%s), one after another", async (count, kind) => {
    const blocks = await openCards(count, kind);
    for (const [key, way] of [["{ArrowDown}", blocks], ["{ArrowUp}", [...blocks].reverse()]] as const) {
      const from = Array.from(one(".ProseMirror").children).find((el) => el.textContent === way[0])!;
      await userEvent.click(from, { position: { x: 40, y: 14 } });
      await expect.poll(blockAt).toBe(way[0]);
      const met = [blockAt()];
      for (let i = 1; i < way.length; i++) {
        await userEvent.keyboard(key);
        await new Promise((r) => setTimeout(r, 40));
        met.push(blockAt());
      }
      expect(met).toEqual(way);
    }
  });

  test("a click between two of them leaves the caret where it was, and nothing is written into a link", async () => {
    await openCards(2, "links");
    await userEvent.click(Array.from(one(".ProseMirror").children).at(-1)!, { position: { x: 400, y: 14 } });
    const [a, b] = all(".subpage-card").map((el) => el.getBoundingClientRect());
    for (const type of ["move", "down", "up"] as const) await commands.mouse(type, (a!.right + b!.left) / 2, a!.top + 60);
    await userEvent.keyboard("!");
    await expect.poll(() => ws.read("A.md")).toBe("Above them all.\n\n[N0](./N0.md)\n\n[N1](./N1.md)\n\nBelow them all.!\n");
  });
});

describe("a page's cover", () => {
  const picture = (() => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [50, 40];
    canvas.getContext("2d")!.fillRect(0, 0, 50, 40);
    return canvas.toDataURL("image/png");
  })();
  const COVERS: Record<string, string> = {
    "Cover.md": '---\ncover: "Cover/_assets/a b.png"\ncover-y: "30"\n---\nText.\n',
    "Cover/_assets/a b.png": "a",
    "Broken.md": '---\ncover: "[[broken.png]]"\n---\nText.\n',
    "broken.png": "b",
    "Gone.md": '---\ncover: "nowhere.png"\n---\nText.\n',
    "Plain.md": "Text.\n",
  };
  /** Files as the app's protocol would serve them: the broken one is no picture. */
  const serve = () => {
    (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }).__TAURI_INTERNALS__.convertFileSrc = (path) =>
      path.endsWith("a b.png") ? picture : `data:image/png;base64,${btoa(path)}`;
  };
  const cover = () => host.querySelector<HTMLImageElement>(".page-cover");
  const text = () => Math.round(one(".ProseMirror > p").getBoundingClientRect().top);
  const openWithText = async (title: string) => {
    await open(title);
    await expect.poll(() => host.querySelector(".ProseMirror > p")?.textContent).toBe("Text.");
  };

  test.each(["raised", "plain", "colour"] as const)("is the top of the sheet, from edge to edge, where `cover-y` says, and nothing moves for it (%s)", async (look) => {
    await start(COVERS, (ws) => ws.keepLook(look));
    serve();
    await expect.poll(() => row("Cover")).toBeTruthy();
    const tops = new Set<number>();
    let watching = true;
    const note = () => {
      if (!watching) return;
      if (host.querySelector(".page-title")?.textContent === "Cover") tops.add(Math.round(one(".page-title").getBoundingClientRect().top));
      requestAnimationFrame(note);
    };
    note();
    await open("Cover");
    await expect.poll(() => cover()?.complete && cover()!.naturalWidth).toBe(50);
    await new Promise((r) => setTimeout(r, 100));
    watching = false;
    expect(tops.size).toBe(1);
    const [sheet, box] = [one(".page"), cover()!].map((el) => el.getBoundingClientRect());
    expect([box!.left, box!.top, box!.width, Math.round(box!.height)]).toEqual([sheet!.left, sheet!.top, 784, 314]);
    expect([getComputedStyle(cover()!).objectPosition, cover()!.decoding, cover()!.alt]).toEqual(["50% 30%", "async", ""]);
    expect(changes()).toEqual([]);
  });

  test("one that isn't there, or is no picture, leaves nothing: no sign, no room, and the page is there at once", async () => {
    await start(COVERS);
    serve();
    await openWithText("Plain");
    const without = text();
    await openWithText("Gone");
    // (Nor Properties: they would say only what the page shows, or can't.)
    expect([cover(), text()]).toEqual([null, without]);
    await openWithText("Broken");
    await expect.poll(() => cover()?.hidden).toBe(true);
    await expect.poll(text).toBe(without);
    // The next time no room is kept for it, not for a moment.
    await open("Plain");
    let shown = false;
    const observer = new MutationObserver(() => (shown ||= cover() !== null && !cover()!.hidden));
    observer.observe(host, { subtree: true, childList: true, attributes: true });
    await open("Broken");
    await new Promise((r) => setTimeout(r, 100));
    observer.disconnect();
    expect(shown).toBe(false);
  });
});
