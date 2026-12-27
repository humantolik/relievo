// What the search panel understands beyond words, in the whole app: conditions
// said in Ukrainian and in English and how they are shown and taken away, what
// is in a page or folder, phrases and looser finds, the headings, the app's
// commands and the pages used most. Real keys in WebKit, real files with real
// times; only the Tauri bridge is replaced (src/test/workspace.ts). How phrases
// are read is a table of its own (test/contract/search-queries.json).

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import "../styles.css";
import App from "../App";
import { createTestWorkspace, type TestWorkspace } from "../test/workspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILES: Record<string, string> = {
  "Клієнти.md": "---\norder:\n  - Пекарня\n  - Архів\n---\nУсі клієнти.\n",
  "Клієнти/Архів.md": "Старі.\n",
  "Клієнти/Пекарня.md": "[Бриф](./Пекарня/Бриф.md)\n",
  "Клієнти/Пекарня/Бриф.md": "## Що треба\n\n- [x] логотип\n- [ ] вивіска\n\n> [!card|blue]+ Домовленості\n> Половину одразу, кава за нами.\n",
  "Клієнти/Пекарня/Меню.md": "| Кава | 60 |\n|---|---|\n| Чай | 40 |\n",
  "Київ/Адреси.md": "Хорива, 4. Див. [бриф](../Клієнти/Пекарня/Бриф.md).\n",
  "Щоденник.md": "Те, що вчора було, сьогодні минуло. Добрий, теплий ранок.\n",
  "Кава вчора.md": "![чашка](./x.png)\n",
  "Notes.md": "# Notes\n\nA good **morning** and coffee.\n\n## Work\n\nMake a sign, then a second signpost.\n",
};
/** Noon `n` days ago. */
const ago = (n: number) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, 12);
};

let ws: TestWorkspace;
let host: HTMLDivElement;
let root: Root;

async function start(files = FILES) {
  ws = await createTestWorkspace(files);
  // (The day a file was made can only be moved back: once for each.)
  const days: Record<string, [changed: number, made: number]> = { "Клієнти/Пекарня/Меню.md": [1, 30], "Клієнти/Пекарня/Бриф.md": [1, 1] };
  for (const path of Object.keys(files)) {
    const [changed, made] = days[path] ?? [40, 40];
    await ws.setTimes(path, ago(changed), ago(made));
  }
  host = document.createElement("div");
  host.style.height = "700px";
  document.body.appendChild(host);
  await render();
}
async function render() {
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><App /></StrictMode>));
  await expect.poll(() => host.querySelectorAll(".row-title").length).toBeGreaterThan(0);
}
beforeEach(() => start());
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await ws.dispose();
  await page.viewport(1280, 860);
  await commands.emulateMedia({ colorScheme: "light" });
});

const MOD = /Mac/.test(navigator.platform) ? "Meta" : "Control";
const panel = () => host.querySelector<HTMLElement>(".search-panel");
const field = () => host.querySelector<HTMLInputElement>(".search-panel input")!;
const said = () => host.querySelector('.search-status [role="status"]')?.textContent ?? "";
const title = () => host.querySelector(".page-title")?.textContent ?? null;
const conditions = () => Array.from(host.querySelectorAll(".search-condition"), (el) => el.textContent);
const chosen = () => host.querySelector('[role="option"][aria-selected="true"] .search-title')?.textContent ?? null;

async function openPanel() {
  await userEvent.keyboard(`{${MOD}>}k{/${MOD}}`);
  await expect.poll(panel).not.toBeNull();
}
async function answered() {
  await expect.poll(() => said() !== "" && said() !== "Searching…").toBe(true);
}
async function search(typed: string) {
  if (!panel()) await openPanel();
  await userEvent.fill(field(), typed);
  await answered();
}

/** Each section's title, then its rows: title, (heading), line, marks in [ ]. */
function shown(): string[] {
  const text = (el: Element | null) =>
    Array.from(el?.childNodes ?? [], (node) => (node instanceof Element && node.tagName === "MARK" ? `[${node.textContent}]` : node.textContent)).join("");
  return Array.from(host.querySelectorAll(".search-section-title, .search-row"), (el) => {
    if (el.matches(".search-section-title")) return `# ${el.textContent}`;
    if (el.matches(".search-more")) return el.textContent!;
    const [heading, line] = [el.querySelector(".search-heading"), el.querySelector(".search-line")];
    return `${text(el.querySelector(".search-title"))}${heading ? ` (${heading.textContent})` : ""}${line ? `: ${text(line)}` : ""}`;
  });
}

describe("conditions", () => {
  test("a date in words, how it was read, and what it can't know", async () => {
    await search("змінене вчора");
    expect(conditions()).toEqual([expect.stringMatching(/^Last changed yesterday, \w+ \d+$/)]);
    expect(host.querySelector(".search-dates")!.textContent).toMatch(/^By the files’ dates: the last change only/);
    expect(shown()).toEqual(["# Matching pages", "Бриф: Yesterday at 12:00", "Меню: Yesterday at 12:00"]);
    expect(said()).toMatch(/^Last changed yesterday, \w+ \d+: 2 pages$/);
    await search("created yesterday");
    expect(shown()).toEqual(["# Matching pages", "Бриф: Yesterday at 12:00"]);
    expect(host.querySelector(".search-dates")!.textContent).toMatch(/copied or synced/);
    await search("кава");
    expect(host.querySelector(".search-reading")).toBeNull();
  });

  test("words and conditions together, in both languages at once", async () => {
    await search("кава changed yesterday у Клієнтах");
    expect(conditions()).toEqual([expect.stringMatching(/^Last changed yesterday/), "In Клієнти"]);
    expect(host.querySelector(".search-words")!.textContent).toBe("with “кава”");
    expect(shown()).toEqual(["# In the text", "Бриф (Домовленості): Половину одразу, [кава] за нами.", "Меню: [Кава] · 60"]);
  });

  test("each shows the line that has what was asked for", async () => {
    await search("з відкритими задачами");
    expect(shown()).toEqual(["# Matching pages", "Бриф (Що треба): вивіска"]);
    await search("with a table");
    expect(shown()).toEqual(["# Matching pages", "Меню: Кава · 60"]);
    await search("з фото");
    expect(shown()).toEqual(["# Matching pages", "Кава вчора: чашка"]);
    await search("сторінки, що посилаються на Бриф");
    expect(conditions()).toEqual(["Links to Бриф"]);
    expect(shown().slice(1).sort()).toEqual(["Адреси: Хорива, 4. Див. бриф.", "Пекарня: Бриф"]);
    // What links there isn't worked out again for each letter typed after it.
    const naming = () => ws.calls.filter(({ cmd }) => cmd === "pages_linking").length;
    const before = naming();
    await userEvent.keyboard(" хорива");
    await answered();
    await expect.poll(shown).toEqual(["# In the text", "Адреси: [Хорива], 4. Див. бриф."]);
    expect(naming()).toBe(before);
    // Opened there.
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Адреси");
  });

  test("the words themselves are found too: first in a name, last in the text", async () => {
    await search("вчора");
    expect(shown()[0]).toBe("# Pages");
    expect(shown()[1]).toBe("Кава [вчора]");
    expect(shown().slice(-2)).toEqual(["# As words in the text", "Щоденник: Те, що [вчора] було, сьогодні минуло. Добрий, теплий ранок."]);
    expect(said()).toMatch(/1 page by name, 2 matching, 1 by the words$/);
    await search("“вчора”");
    expect(conditions()).toEqual([]);
    expect(shown().at(-1)).toMatch(/^Щоденник: /);
  });

  test("a page found by its name must be right for the conditions as well", async () => {
    await search("меню змінене вчора");
    expect(shown()).toEqual(["# Pages", "[Меню]"]);
    // In another form, too: it is there, but not as an answer.
    await search("щоденником, змінений вчора");
    expect(shown()).toEqual([expect.stringMatching(/^# Without “Last changed yesterday, \w+ \d+”, other forms of the words$/), "[Щоденник]"]);
    await search("щоденник змінений вчора");
    expect(shown()).toEqual([expect.stringMatching(/^# Without “Last changed yesterday, \w+ \d+”$/), "[Щоденник]"]);
  });

  test("a page that is right both ways is there once", async () => {
    await ws.writeOutside("Сьогодні.md", "x\n");
    await openPanel();
    await expect.poll(() => shown()).toContain("Сьогодні");
    await search("сьогодні");
    expect(shown().filter((row) => row.includes("Сьогодні"))).toEqual(["[Сьогодні]"]);
    expect(said()).toMatch(/1 page by name, 1 matching/);
  });

  test("a click takes a condition and its words away, the keyboard stays in the field", async () => {
    await search("кава, змінена вчора, у Клієнтах");
    await userEvent.click(host.querySelectorAll(".search-condition")[0]);
    expect(field().value).toBe("кава у Клієнтах");
    expect(document.activeElement).toBe(field());
    await answered();
    expect(conditions()).toEqual(["In Клієнти"]);
    await userEvent.keyboard(" і чай");
    expect(field().value).toContain(" і чай");
  });

  test("⌥⌫ after its words does as well; elsewhere it is the field's own", async () => {
    await search("чай минулого тижня");
    await userEvent.keyboard("{Alt>}{Backspace}{/Alt}");
    expect(field().value).toBe("чай");
    await search("минулого тижня чай");
    await userEvent.keyboard("{Alt>}{Backspace}{/Alt}");
    expect(field().value.trim()).toBe("минулого тижня");
    await search("Клієнти/Пекарня/");
    await userEvent.keyboard("{Alt>}{Backspace}{/Alt}");
    // (A part of the path, not all of it.)
    expect(field().value).toMatch(/^Клієнти\/?/);
  });

  test("said with the other keyboard layout on", async () => {
    await search("p djgyfvb");
    expect(conditions()).toEqual([]);
    await search("p ajnj");
    expect(conditions()).toEqual(["With pictures"]);
    expect(said()).toBe("With pictures: Shown for “з фото”: 1 page");
  });

  test("Enter waits for the answer, and the page being written in was changed now", async () => {
    await search("щоденник");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Щоденник");
    await expect.poll(() => host.querySelector<HTMLElement>(".page-editor")?.inert).toBe(false);
    ws.delayWrites(1500);
    await expect.poll(() => host.querySelector(".ProseMirror p")).not.toBeNull();
    await userEvent.click(host.querySelector(".ProseMirror p")!);
    await userEvent.keyboard("{End} І ще.");
    await openPanel();
    ws.delaySearches(250);
    await userEvent.fill(field(), "змінене сьогодні");
    await userEvent.keyboard("{Enter}");
    expect(panel()).not.toBeNull();
    await expect.poll(panel, { timeout: 3000 }).toBeNull();
    expect(title()).toBe("Щоденник");
    await expect.poll(() => ws.read("Щоденник.md"), { timeout: 5000 }).toContain("І ще.");
  });
});

describe("what is in a page or folder", () => {
  test("listed in the sidebar's order, nothing opened, and deeper as one goes", async () => {
    await search("Клієнти/");
    expect(shown()).toEqual(["# Inside", "Пекарня", "Архів"]);
    expect(said()).toBe("In Клієнти: 2 inside");
    // Tab goes into the chosen one, and so does → at the end.
    await userEvent.keyboard("{Tab}");
    expect(field().value).toBe("Клієнти/Пекарня/");
    expect(field().selectionStart).toBe(16);
    await answered();
    expect(shown()).toEqual(["# Inside", "Бриф", "Меню"]);
    await userEvent.keyboard("мен");
    await answered();
    expect(shown()).toEqual(["# Pages", "[Мен]ю"]);
    expect(title()).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Меню");
  });

  test("a path typed as far as a folder without a page: the folder, and what is in it", async () => {
    await ws.writeOutside("Клієнти/Склад/Полиця.md", "x\n");
    await ws.writeOutside("Складне/Ключ.md", "x\n");
    await openPanel();
    await search("клієнти/скл");
    await expect.poll(shown).toEqual(["# Pages", "Полиця", "# Folders", "[Скл]ад"]);
    // Nothing says when a folder was changed.
    await search("клієнти/скл вчора");
    expect(shown().filter((row) => row === "# Folders" || row.includes("ад"))).toEqual([]);
    await search("клієнти/скл");
    await userEvent.keyboard("{ArrowDown}{Tab}");
    expect(field().value).toBe("Клієнти/Склад/");
  });

  test("a page comes before a folder of its name, and folders are counted, shown or not", async () => {
    for (const n of [1, 2, 3, 4, 5]) await ws.writeOutside(`Проєкт ${n}/Лист.md`, "x\n");
    await ws.writeOutside("Архіви/Проєкт.md", "x\n");
    await ws.writeOutside("Проєкт/Лист.md", "x\n");
    await openPanel();
    await search("проєкт");
    await expect.poll(() => shown().slice(0, 3)).toEqual(["# Pages", "[Проєкт]", "# Folders"]);
    expect(shown().at(-1)).toBe("Show more (3 left)");
    expect(said()).toBe("1 page by name, 6 folders");
  });

  test("a slash that is no path: what the text has is found all the same", async () => {
    await ws.writeOutside("Work/Рахунки.md", "Рахунок від 20/12.\n");
    await ws.writeOutside("2025/Work.md", "yes and/or no\n");
    await ws.writeOutside("Android/Kotlin.md", "x\n");
    await openPanel();
    await search("20/12");
    expect(conditions()).toEqual([]);
    expect(shown()).toEqual(["# In the text", "Рахунки: Рахунок від [20]/[12]."]);
    await search("and/or");
    await expect.poll(conditions).toEqual(["In Android"]);
    expect(shown()).toEqual(["# As words in the text", "Work: yes [and/or] no"]);
    // As it is typed, too.
    await search("and/o");
    expect(shown().slice(-2)).toEqual(["# As words in the text", "Work: yes [and/o]r no"]);
  });

  test("a folder without a page is found by its name, and gone into", async () => {
    await search("Київ");
    expect(shown()).toEqual(["# Folders", "[Київ]"]);
    expect(said()).toBe("1 folder");
    await userEvent.keyboard("{Enter}");
    expect(field().value).toBe("Київ/");
    await answered();
    expect(shown()).toEqual(["# Inside", "Адреси"]);
    // → goes in as Tab does, but in the middle of what is typed is the caret's.
    await search("Клієнти/");
    await userEvent.keyboard("{ArrowLeft}{ArrowRight}");
    expect(field().value).toBe("Клієнти/");
    await userEvent.keyboard("{ArrowRight}");
    expect(field().value).toBe("Клієнти/Пекарня/");
  });
});

describe("words", () => {
  test("a phrase in quotes, whole, over formatting", async () => {
    await search('"good morning"');
    expect(shown()).toEqual(["# In the text", "Notes: A [good morning] and coffee."]);
    await search('"добрий ранок"');
    expect(shown()).toEqual([]);
    await search('"добрий, теплий');
    expect(shown()).toEqual(["# In the text", "Щоденник: Те, що вчора було, сьогодні минуло. [Добрий, теплий] ранок."]);
  });

  test("the middle of a word, other forms and a slip, each only when nothing has it as typed, and it says so", async () => {
    await search("post");
    expect(shown()).toEqual(["# Inside a word of the text", "Notes (Work): Make a sign, then a second [signpost]."]);
    await search("sign");
    expect(shown()).toEqual(["# In the text", "Notes (Work): Make a [sign], then a second [sign]post."]);
    await search("про вивіскою");
    expect(shown()).toEqual(["# In the text", "Бриф (Що треба): [вивіска]"]);
    expect(said()).toBe("Other forms of the words: 1 page by text");
    await search("логтип");
    expect(shown()).toEqual(["# Similar words in the text", "Бриф (Що треба): [логотип]"]);
    expect(said()).toBe("1 page by similar text");
    // Opened at the word that was found.
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Бриф");
    const marks = () => [...((CSS.highlights.get("relievo-find-current") ?? []) as Iterable<Range>)].map(String);
    await expect.poll(marks).toEqual(["логотип"]);
  });

  test("a page's own title isn't given as the heading", async () => {
    await search("coffee");
    expect(shown()).toEqual(["# In the text", "Notes: A good morning and [coffee]."]);
  });
});

describe("commands", () => {
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]:not(.search-panel)');

  test("found by their names in both languages, below pages; named whole, they come first", async () => {
    await search("нова сторінка Кошторис");
    expect(shown()).toEqual(["# Commands", "New Page “Кошторис”…"]);
    expect(said()).toBe("1 command");
    await userEvent.keyboard("{Enter}");
    expect(panel()).toBeNull();
    expect(dialog()!.textContent).toContain("New page");
    expect(dialog()!.querySelector("input")!.value).toBe("Кошторис");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Кошторис");
    expect(await ws.list(".")).toContain("Кошторис.md");
  });

  test("a word that begins a command's name is one of the text first, and Enter waits for it", async () => {
    await ws.writeOutside("План дня.md", "Прибрати кухню, купити кошик.\n");
    // Before anything was answered, too.
    await openPanel();
    ws.delaySearches(200);
    await userEvent.fill(field(), "прибрати");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title, { timeout: 3000 }).toBe("План дня");
    ws.delaySearches(0);
    await search("прибрати");
    expect(shown()).toEqual(["# In the text", "План дня: [Прибрати] кухню, купити кошик.", "# Commands", "Clean Up Unused Images…"]);
    // A name of one word may be any word.
    await search("кошик");
    expect(shown()).toEqual(["# In the text", "План дня: Прибрати кухню, купити [кошик].", "# Commands", "Trash…"]);
    expect(dialog()).toBeNull();
  });

  test("none that writes in a notebook that is open read-only", async () => {
    await act(async () => root.unmount());
    await ws.writeOutside(".notebook-app/format.json", '{"format": "99.0"}');
    await render();
    for (const [typed, rows] of [["нова сторінка", []], ["кошик", []], ["trash", []], ["темний", ["# Commands", "Dark Appearance"]], ["змінити папку", ["# Commands", "Change Folder…"]]] as const) {
      await search(typed);
      expect(shown(), typed).toEqual(rows);
    }
  });

  test("a page called like a command comes before it", async () => {
    await ws.writeOutside("Trash talk.md", "x\n");
    await openPanel();
    await search("trash");
    await expect.poll(() => shown().slice(0, 2)).toEqual(["# Pages", "[Trash] talk"]);
    expect(shown().slice(-2)).toEqual(["# Commands", "Trash…"]);
  });

  test("light or dark, which the app remembers", async () => {
    await search("темний");
    expect(chosen()).toBe("Dark Appearance");
    await userEvent.keyboard("{Enter}");
    expect(panel()).toBeNull();
    const chose = () => ws.calls.filter(({ cmd }) => cmd === "choose_appearance").map(({ args }) => args.appearance);
    await expect.poll(chose).toEqual(["dark"]);
    await search("appearance as");
    await userEvent.keyboard("{Enter}");
    await expect.poll(chose).toEqual(["dark", null]);
  });

  test("both are offered, whichever the Mac has now: it may have the other in the morning", async () => {
    for (const look of ["dark", "light"] as const) {
      await commands.emulateMedia({ colorScheme: look });
      await search("темний");
      expect(shown(), look).toEqual(["# Commands", "Dark Appearance"]);
      await search("світлий");
      expect(shown(), look).toEqual(["# Commands", "Light Appearance"]);
    }
  });

  test("those about the open page only with one open", async () => {
    await search("rename");
    expect(shown()).toEqual([]);
    await search("щоденник");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Щоденник");
    await search("перейменувати");
    expect(shown()).toEqual(["# Commands", "Rename “Щоденник”…"]);
    await userEvent.keyboard("{Enter}");
    expect(dialog()!.textContent).toContain("Rename “Щоденник”");
    await userEvent.keyboard("{Escape}");
    await search("знайти на сторінці");
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(host.querySelector(".find-bar input"));
  });
});

describe("conditions that leave nothing", () => {
  const TODAY = "“Last changed today, [A-Z][a-z]+ \\d+”";
  const closest = () => host.querySelector(".search-closest")?.textContent ?? null;
  const sidebar = () => Array.from(host.querySelectorAll(".row-title"), (el) => el.textContent);

  test.each([
    ["сьогодні зателефонувати Марії", "Дзвінки.md", "- [ ] зателефонувати Марії про вивіску\n", "[зателефонувати] [Марії] про вивіску"],
    ["today call Maria", "Calls.md", "- [ ] call Maria about the sign\n", "[call] [Maria] about the sign"],
  ])("%s: the words without the condition are found, and Enter goes there", async (typed, path, text, line) => {
    await ws.writeOutside(path, text);
    await ws.setTimes(path, ago(40), ago(40));
    const name = path.replace(".md", "");
    await search(typed);
    expect(conditions()).toEqual([expect.stringMatching(/^Last changed today/)]);
    expect(closest()).toBe("No page answers all of this. What comes closest:");
    expect(shown()).toEqual([expect.stringMatching(new RegExp(`^# Without ${TODAY}$`)), `${name}: ${line}`]);
    expect(host.querySelector(".search-nothing")).toBeNull();
    expect(said()).toMatch(new RegExp(`^Last changed today, \\w+ \\d+: No page answers all of this\\. 1 page without ${TODAY}$`));
    expect(chosen()).toBe(name);
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe(name);
  });

  test("first the pages that say the condition's words, then those without them, each once", async () => {
    for (const [path, text] of [["А.md", "зателефонувати Марії\n"], ["Б.md", "Сьогодні зателефонувати Марії\n"]]) {
      await ws.writeOutside(path, text);
      await ws.setTimes(path, ago(40), ago(40));
    }
    await search("сьогодні зателефонувати Марії");
    expect(closest()).not.toBeNull();
    expect(shown()).toEqual([
      "# As words in the text",
      "Б: [Сьогодні] [зателефонувати] [Марії]",
      expect.stringMatching(new RegExp(`^# Without ${TODAY}$`)),
      "А: [зателефонувати] [Марії]",
    ]);
  });

  test("a page by its name, and in its text", async () => {
    for (const [path, text] of [["План.md", "щоденник купити\n"], ["Щоденник старий.md", "щоденник\n"]]) {
      await ws.writeOutside(path, text);
      await ws.setTimes(path, ago(40), ago(40));
    }
    await openPanel();
    await expect.poll(sidebar).toContain("Щоденник старий");
    await search("щоденник, змінений вчора");
    expect(shown().slice(1)).toEqual(["[Щоденник]", "[Щоденник] старий", "План: [щоденник] купити"]);
    expect(said()).toContain("3 pages without");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Щоденник");
  });

  test("a page that says it all as words isn't there again by its name, and hides no other", async () => {
    for (const [path, text] of [["Клієнти/Кошторис.md", "кошторис у Клієнтах, змінений вчора\n"], ["Кошторис.md", "ціна\n"]]) {
      await ws.writeOutside(path, text);
      await ws.setTimes(path, ago(40), ago(40));
    }
    await openPanel();
    await expect.poll(sidebar).toContain("Кошторис");
    await search("кошторис у Клієнтах, змінений вчора");
    expect(shown()).toEqual([
      "# As words in the text",
      "Кошторис: [кошторис] [у Клієнтах], [змінений вчора]",
      expect.stringMatching(/^# Without “In Клієнти” and “Last changed yesterday/),
      "[Кошторис]",
    ]);
  });

  test("one condition goes at a time: the place stays", async () => {
    await ws.writeOutside("Кава.md", "кава\n");
    await search("кава у Клієнтах, змінена позавчора");
    expect(shown()).toEqual([
      expect.stringMatching(/^# Without “Last changed the day before yesterday, \w+ \d+”$/),
      "Бриф (Домовленості): Половину одразу, [кава] за нами.",
      "Меню: [Кава] · 60",
      // Called that, and elsewhere: under what it leaves out.
      expect.stringMatching(/^# Without “In Клієнти” and “Last changed /),
      "[Кава]",
      "[Кава] вчора",
    ]);
  });

  test("words that are nowhere: what the condition finds without them", async () => {
    await search("абракадабра, змінена вчора");
    expect(shown()).toEqual(["# Without “абракадабра”", "Бриф: Yesterday at 12:00", "Меню: Yesterday at 12:00"]);
  });

  test("a date alone: the pages changed last, with their dates", async () => {
    await search("змінене позавчора");
    expect(shown().slice(0, 3)).toEqual(["# Changed last", "Бриф: Yesterday at 12:00", "Меню: Yesterday at 12:00"]);
    expect(said()).toMatch(/9 pages changed last$/);
  });

  test("with the other keyboard layout on, and it says so", async () => {
    await ws.writeOutside("Дзвінки.md", "зателефонувати Марії\n");
    await ws.setTimes("Дзвінки.md", ago(40), ago(40));
    await search("cmjujlys pfntktajyedfnb Vfhs]");
    expect(conditions()).toEqual([expect.stringMatching(/^Last changed today/)]);
    expect(shown().at(-1)).toBe("Дзвінки: [зателефонувати] [Марії]");
    expect(said()).toContain("Shown for “сьогодні зателефонувати Марії”");
  });

  test("nothing at all is said as it is", async () => {
    await ws.writeOutside("Кава вчора.md", "без фото\n");
    await search("з фото");
    expect(shown()).toEqual([]);
    expect(host.querySelector(".search-nothing")!.textContent).toBe("No page answers this.");
    await search("абракадабра з фото");
    expect(host.querySelector(".search-nothing")!.textContent).toBe("Nothing found for “абракадабра”, with or without “With pictures”");
  });
});

describe("the pages used most", () => {
  async function open(name: string) {
    await search(name);
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe(name);
  }

  test("come first once they were opened a few times, after a restart too, and nothing is written in the notebook", async () => {
    const before = await ws.tree();
    for (const name of ["Меню", "Notes", "Меню", "Адреси", "Меню"]) await open(name);
    await open("Notes");
    await openPanel();
    expect(shown().slice(0, 3)).toEqual(["# Recent", "Меню", "Адреси"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Меню");
    await open("Адреси");
    await open("Notes");
    await openPanel();
    // The page before this one, then the one used most: Enter goes back and forth.
    expect(shown().slice(0, 4)).toEqual(["# Previous page", "Адреси", "# Used most", "Меню"]);
    expect(shown().filter((row) => row === "Адреси" || row === "Меню")).toHaveLength(2);
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Адреси");
    await openPanel();
    expect(chosen()).toBe("Notes");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Notes");
    await openPanel();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => ws.calls.filter(({ cmd }) => cmd === "keep_used_pages").length).toBe(11);
    await expect.poll(() => ws.placeLeft()?.page).toBe("Notes.md");
    await act(async () => root.unmount());
    await render();
    // After a restart too: the app is back at the page it was left at (lib/place.ts),
    // which nobody opened once more, and the one before it is a key away.
    await expect.poll(title).toBe("Notes");
    await openPanel();
    expect(shown().slice(0, 2)).toEqual(["# Previous page", "Адреси"]);
    expect(shown()).toContain("# Used most");
    expect(ws.calls.filter(({ cmd }) => cmd === "keep_used_pages").length).toBe(11);
    expect(await ws.tree()).toEqual(before);
  });

  test("a page keeps its count where a rename puts it", async () => {
    for (const name of ["Меню", "Notes", "Меню", "Notes", "Меню"]) await open(name);
    await search("перейменувати");
    await userEvent.keyboard("{Enter}");
    await userEvent.fill(host.querySelector('[role="dialog"] input')!, "Ціни");
    await userEvent.keyboard("{Enter}");
    await expect.poll(title).toBe("Ціни");
    await expect.poll(() => host.querySelector('[role="dialog"]')).toBeNull();
    // It was closed for the rename and opened again: that is no fourth time.
    const kept = () => JSON.parse((ws.calls.filter(({ cmd }) => cmd === "keep_used_pages").at(-1)!.args as { text: string }).text) as Record<string, number[]>;
    await expect.poll(() => kept()["Клієнти/Пекарня/Ціни.md"]?.[0]).toBe(3);
    expect(kept()["Клієнти/Пекарня/Меню.md"]).toBeUndefined();
    await open("Notes");
    await open("Адреси");
    await openPanel();
    expect(shown().slice(0, 4)).toEqual(["# Previous page", "Notes", "# Used most", "Ціни"]);
  });
});

test("a screen reader hears how it was read and what each row is; Tab without anything to go into stays", async () => {
  await search("з відкритими задачами у Клієнтах");
  const group = host.querySelector('.search-reading[role="group"]')!;
  expect(group.getAttribute("aria-label")).toBe("Read as");
  expect(Array.from(group.querySelectorAll("button"), (el) => el.getAttribute("aria-label"))).toEqual([
    "With open tasks. Take this condition away",
    "In Клієнти. Take this condition away",
  ]);
  expect(said()).toBe("With open tasks, In Клієнти: 1 page");
  const active = () => document.getElementById(field().getAttribute("aria-activedescendant")!)!.getAttribute("aria-label");
  expect(active()).toBe("Бриф, under Що треба, in Клієнти › Пекарня: вивіска");
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("з відкритими задачами у Клієнтах");
  await search("клієнти/");
  expect(active()).toBe("Пекарня, has pages inside");
  await search("темний");
  expect(active()).toBe("Dark Appearance, command");
});

test("everything fits a window 700 px wide", async () => {
  await page.viewport(700, 600);
  await search("логотип, змінений минулого місяця, з відкритими задачами і фото, у Пекарні");
  const box = panel()!.getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(700);
  expect(conditions()).toHaveLength(4);
  for (const el of host.querySelectorAll(".search-condition, .search-words, .search-dates")) {
    const { left, right, width } = el.getBoundingClientRect();
    expect(width).toBeGreaterThan(0);
    expect(left).toBeGreaterThanOrEqual(box.left);
    expect(right).toBeLessThanOrEqual(box.right);
  }
});
