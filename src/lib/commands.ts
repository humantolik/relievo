// What the app can do, by name, for the search panel: which commands there are,
// and which ones what is typed names. App.tsx says what each does and whether it
// can be done now; a command it gives nothing for isn't offered.
//
// To add one: its id and words below, and what it does in App.tsx.
//
// "Appearance" is light or dark, as macOS says it. "Look" is which design (Plain
// or Colour, lib/looks.ts). "Dark look" finds the appearance.

import { findWord, fold, queryWords, wrongLayout } from "./searchText";

/** Each command's name as the app's menus have it, and what else it may be
 * called, the Ukrainian first. A name with `{page}` is about the open page. */
const COMMANDS = {
  "new-page": ["New Page…", ["нова сторінка", "створити сторінку", "нова нотатка", "create page", "new note", "add page"]],
  "new-subpage": ["New Subpage in “{page}”…", ["нова підсторінка", "нова вкладена сторінка", "створити підсторінку", "create subpage"]],
  rename: ["Rename “{page}”…", ["перейменувати сторінку", "змінити назву", "rename page"]],
  duplicate: ["Duplicate “{page}”", ["дублювати сторінку", "зробити копію сторінки", "копія сторінки", "duplicate page", "copy page"]],
  move: ["Move “{page}” to…", ["перемістити сторінку", "перенести сторінку", "move page"]],
  versions: ["Earlier Versions of “{page}”…", ["попередні версії", "старі версії", "історія сторінки", "історія змін", "версії сторінки", "повернути текст", "page history", "version history", "previous versions", "old versions", "restore text"]],
  "copy-markdown": ["Copy as Markdown", ["копіювати як markdown", "скопіювати як маркдаун", "скопіювати сторінку", "copy page as markdown", "copy markdown"]],
  print: ["Print “{page}”…", ["друк", "друкувати сторінку", "роздрукувати сторінку", "надрукувати", "на папір", "зберегти як pdf", "print page", "save as pdf", "export pdf", "paper"]],
  proposals: ["Proposed Changes", ["запропоновані зміни", "пропозиції", "що пропонує агент", "зміни від агента", "agent changes", "review proposals", "suggestions"]],
  find: ["Find on This Page…", ["знайти на сторінці", "пошук на сторінці", "search on page"]],
  replace: ["Find and Replace on This Page…", ["замінити на сторінці", "знайти і замінити", "знайти й замінити", "заміна тексту", "replace on page", "find and replace"]],
  "dark-appearance": ["Dark Appearance", ["темний вигляд", "темне оформлення", "темна тема", "темний режим", "нічний режим", "dark look", "dark mode", "dark theme"]],
  "light-appearance": ["Light Appearance", ["світлий вигляд", "світле оформлення", "світла тема", "світлий режим", "денний режим", "light look", "light mode", "light theme"]],
  "system-appearance": ["Appearance as macOS Has It", ["вигляд як у системі", "оформлення як у системі", "системна тема", "автоматична тема", "look as macOS has it", "system look", "system theme", "automatic appearance"]],
  "raised-look": ["Raised Look", ["об'ємний вигляд", "обʼємний вигляд", "рельєфний вигляд", "look raised"]],
  "plain-look": ["Plain Look", ["простий вигляд", "звичайний вигляд", "просте оформлення", "look plain"]],
  "colour-look": ["Color Look", ["кольоровий вигляд", "кольорове оформлення", "colour look", "look color"]],
  "text-larger": ["Larger Text", ["більший текст", "збільшити текст", "більший шрифт", "bigger text", "increase text size", "zoom in", "font size"]],
  "text-smaller": ["Smaller Text", ["менший текст", "зменшити текст", "менший шрифт", "decrease text size", "zoom out"]],
  "text-normal": ["Normal Text Size", ["звичайний розмір тексту", "розмір тексту", "actual size", "reset text size", "text size"]],
  "wide-page": ["Wide Page", ["широка сторінка", "на всю ширину", "ширина сторінки", "ширше", "full width", "page width", "wider"]],
  "normal-page": ["Normal Page Width", ["звичайна ширина", "ширина сторінки", "вужча сторінка", "page width", "narrow page"]],
  shortcuts: ["Keyboard Shortcuts", ["клавіші", "гарячі клавіші", "сполучення клавіш", "комбінації клавіш", "довідка", "shortcuts", "hotkeys", "help"]],
  settings: ["Settings…", ["налаштування", "параметри", "вигляд і налаштування", "preferences", "options"]],
  tasks: ["Open Tasks", ["усі задачі", "відкриті задачі", "список справ", "що зробити", "all tasks", "to do list"]],
  sidebar: ["Show or Hide Sidebar", ["показати бічну панель", "сховати бічну панель", "бічна панель", "show sidebar", "hide sidebar", "toggle sidebar"]],
  trash: ["Trash…", ["кошик", "видалені сторінки", "смітник", "deleted pages", "restore a page", "відновити сторінку"]],
  "empty-trash": ["Empty Trash…", ["очистити кошик", "спорожнити кошик"]],
  "unused-files": ["Clean Up Unused Images…", ["прибрати зайві фото", "прибрати невикористані зображення", "очистити картинки", "unused pictures"]],
  "change-folder": ["Change Folder…", ["змінити папку", "інша папка", "відкрити інший нотатник", "open another notebook", "open folder"]],
} as const satisfies Record<string, readonly [string, readonly string[]]>;

export type CommandId = keyof typeof COMMANDS;

export interface Command {
  id: CommandId;
  /** As the panel shows it. */
  title: string;
  /** What was typed after the command's name (`нова сторінка Кошторис`). */
  rest: string;
}

/** Commands that take what is typed after their name. */
const TAKES: ReadonlySet<CommandId> = new Set<CommandId>(["new-page", "new-subpage"]);

const nameOf = (id: CommandId, page: string | null) => COMMANDS[id][0].replace("{page}", page ?? "");

/** What follows `name` in `typed`, as it was typed, when it begins with all of
 * `name`; null when it doesn't. */
function after(typed: string, name: string): string | null {
  const words = name.split(" ");
  const said = Array.from(typed.matchAll(/\S+/g));
  if (said.length < words.length || !words.every((word, i) => fold(said[i][0]) === word)) return null;
  const last = said[words.length - 1];
  return typed.slice(last.index + last[0].length).trim();
}

/** The commands among `available` that `typed` names: by the beginnings of
 * their words, in any order, the first one among them ("note" isn't "new note"),
 * or with the other keyboard layout on. Those whose
 * name begins as it was typed come first, and `named` says that the first is
 * named whole. `page`: the open page's title. */
export function findCommands(available: readonly CommandId[], typed: string, page: string | null): { commands: Command[]; named: boolean } {
  for (const said of [typed, ...wrongLayout(typed)]) {
    const words = queryWords(said);
    if (words.length === 0 || words.some((word) => word.sign || word.phrase) || fold(said.trim()).length < 2) continue;
    const found = available.flatMap((id, order) => {
      const names = [COMMANDS[id][0].replace(/ (?:in )?“\{page\}”(?: to)?/, ""), ...COMMANDS[id][1]].map((name) => fold(name.replace("…", "")));
      const rests = TAKES.has(id) ? names.flatMap((name) => after(said, name) ?? []) : [];
      const fits = names.filter((name) => words.some((word) => findWord(name, word) === 0) && words.every((word) => findWord(name, word) >= 0));
      if (fits.length === 0 && rests.length === 0) return [];
      const rest = rests.sort((a, b) => a.length - b.length)[0] ?? "";
      const begins = rest !== "" || fits.some((name) => name.startsWith(fold(said.trim())));
      const whole = rest !== "" || fits.some((name) => name === fold(said.trim()));
      return [{ command: { id, title: withRest(id, page, rest), rest }, begins, whole, order }];
    });
    if (found.length === 0) continue;
    found.sort((a, b) => Number(b.whole) - Number(a.whole) || Number(b.begins) - Number(a.begins) || a.order - b.order);
    return { commands: found.map(({ command }) => command), named: found[0].whole };
  }
  return { commands: [], named: false };
}

/** "New Page “Кошторис”…" */
function withRest(id: CommandId, page: string | null, rest: string): string {
  const name = nameOf(id, page);
  if (rest === "") return name;
  return id === "new-page" ? `New Page “${rest}”…` : name.replace("New Subpage", `New Subpage “${rest}”`);
}
