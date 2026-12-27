import { expect, test } from "vitest";
import { findCommands, type CommandId } from "./commands";

const ALL: CommandId[] = ["new-page", "new-subpage", "rename", "duplicate", "move", "find", "dark-appearance", "light-appearance", "system-appearance", "raised-look", "plain-look", "colour-look", "settings", "sidebar", "trash", "empty-trash", "unused-files", "change-folder"];
const found = (typed: string, available = ALL, page: string | null = "План") => findCommands(available, typed, page).commands.map(({ title }) => title);

test.each([
  ["нова сторінка", "New Page…"],
  ["new page", "New Page…"],
  ["нова нот", "New Page…"],
  // As macOS names it, and as anyone may.
  ["темний", "Dark Appearance"],
  ["темний вигляд", "Dark Appearance"],
  ["вигляд темний", "Dark Appearance"],
  ["темна тема", "Dark Appearance"],
  ["темне оформлення", "Dark Appearance"],
  ["dark", "Dark Appearance"],
  ["dark look", "Dark Appearance"],
  ["dark appearance", "Dark Appearance"],
  ["appearance dark", "Dark Appearance"],
  ["dark mode", "Dark Appearance"],
  ["світлий вигляд", "Light Appearance"],
  ["світле оформлення", "Light Appearance"],
  ["light look", "Light Appearance"],
  ["light theme", "Light Appearance"],
  ["вигляд як у системі", "Appearance as macOS Has It"],
  // "Look" is which of the two designs, but for the words anyone says of the dark.
  ["кольоровий вигляд", "Color Look"],
  ["color look", "Color Look"],
  ["raised look", "Raised Look"],
  ["об'ємний", "Raised Look"],
  ["обʼємний", "Raised Look"],
  ["plain look", "Plain Look"],
  ["простий", "Plain Look"],
  ["налаштування", "Settings…"],
  ["settings", "Settings…"],
  ["кошик", "Trash…"],
  ["очистити кош", "Empty Trash…"],
  ["empty", "Empty Trash…"],
  ["перейменувати", "Rename “План”…"],
  ["rename", "Rename “План”…"],
  ["дублювати", "Duplicate “План”"],
  ["copy page", "Duplicate “План”"],
  ["сховати бічну", "Show or Hide Sidebar"],
  ["hide sidebar", "Show or Hide Sidebar"],
  ["змінити папку", "Change Folder…"],
  ["знайти на сторінці", "Find on This Page…"],
  // The other keyboard layout.
  ["yjdf cnjhsyrf", "New Page…"],
  ["вфкл", "Dark Appearance"],
])("%j is %j", (typed, title) => {
  expect(found(typed)[0]).toBe(title);
});

test.each(["", " ", "н", "кава", "сторінка", "note", "page", "сторінка борщу", "новий рік", "план", "\"нова сторінка\"", "🎉", "page 5"])("%j is no command", (typed) => {
  expect(found(typed)).toEqual([]);
});

test("words in another order, and only those that can be done now", () => {
  expect(found("сторінка нова")[0]).toBe("New Page…");
  expect(found("кошик", ["trash"])).toEqual(["Trash…"]);
  expect(found("dark", ["light-appearance"])).toEqual([]);
});

test("what follows the name of a new page is its title, as typed", () => {
  const [command] = findCommands(ALL, "Нова сторінка  Кошторис: Дім", "План").commands;
  expect(command).toEqual({ id: "new-page", title: "New Page “Кошторис: Дім”…", rest: "Кошторис: Дім" });
  expect(found("new subpage Brief")).toEqual(["New Subpage “Brief” in “План”…"]);
  expect(found("dark look Brief")).toEqual([]);
});

test("whether it was named whole, so it may come before other finds", () => {
  const named = (typed: string) => findCommands(ALL, typed, null).named;
  expect(named("нова сторінка")).toBe(true);
  expect(named("нова сторінка Кава")).toBe(true);
  expect(named("trash")).toBe(true);
  expect(["темний вигляд", "dark look", "dark mode", "світлий вигляд", "light look"].filter((typed) => !named(typed))).toEqual([]);
  expect(named("нова")).toBe(false);
  expect(named("dar")).toBe(false);
});
