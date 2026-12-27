import { describe, expect, test } from "vitest";
import { notebookPages } from "./pageSearch";
import { buildPageTree, type TreeEntry } from "./pageTree";
import { momentText, planSearch, type Plan } from "./searchPlan";
import { placesOf } from "./searchQuery";

const file = (path: string): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "file" });
const dir = (path: string, ...children: TreeEntry[]): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "dir", children });

const LISTING = [
  file("Клієнти.md"),
  dir("Клієнти", file("Клієнти/Бриф.md"), file("Клієнти/Кава.md"), dir("Клієнти/Архів", file("Клієнти/Архів/Бриф.md"))),
  file("Кава вчора.md"),
  file("Кава.md"),
  dir("Рецепти", file("Рецепти/Кава.md"), dir("Рецепти/Архів", file("Рецепти/Архів/Борщ.md"))),
];
const NOW = new Date(2026, 11, 22, 15);
const day = (d: number) => new Date(2026, 11, d).getTime();
const notebook = { pages: notebookPages(LISTING), places: placesOf(buildPageTree(LISTING)), uses: new Map<string, number>() };
const plan = (typed: string, uses = notebook.uses) => planSearch(typed, { ...notebook, uses }, NOW);
const paths = (pages: Plan["names"]["pages"]) => pages.map((page) => page.path);

describe("what is asked", () => {
  test("nothing typed: the pages changed last", () => {
    expect(plan(" ").ask).toEqual({ queries: [{ text: "" }] });
  });

  test("words alone, as typed, then as the other keyboard layout would have them, then their other forms", () => {
    expect(plan("rfdf nen").ask).toEqual({ queries: [{ text: "rfdf nen" }, { text: "кава тут" }], near: true });
    expect(plan("каша та сметана").ask).toEqual({ queries: [{ text: "каша та сметана" }, { text: "rfif nf cvtnfyf" }, { text: "каш сметан", forms: true }], near: true });
  });

  test("a name that has the words: nothing is guessed about them", () => {
    expect(plan("кава").ask).toEqual({ queries: [{ text: "кава" }], near: false });
  });

  test("conditions, with the words left, and all of it as words", () => {
    const { instead: _, ...ask } = plan("чай змінений вчора у Клієнтах").ask;
    expect(ask).toEqual({
      queries: [{ text: "чай", changed: [{ from: day(21), to: day(22) }], inside: [["Клієнти/", "Клієнти.md"]] }],
      also: { text: 'чай "змінений вчора" "у Клієнтах"' },
      near: true,
    });
    expect(plan("з фото і таблицею").ask.queries).toEqual([{ text: "", has: ["pictures", "table"] }]);
    expect(plan("посилання на Кава").ask.queries).toEqual([{ text: "", links: [["Кава.md", "Клієнти/Кава.md", "Рецепти/Кава.md"].sort()] }].map((query) => ({ ...query, links: query.links.map((l) => expect.arrayContaining(l) as string[]) })));
  });

  test("two dates are both, or when no moment is in both, either", () => {
    expect(plan("змінене після 5 грудня, до 10 грудня").ask.queries[0].changed).toEqual([{ from: day(6), to: day(10) }]);
    expect(plan("вчора і сьогодні").ask.queries[0].changed).toEqual([{ from: day(21), to: day(22) }, { from: day(22), to: day(23) }]);
    expect(plan("вчора або сьогодні, після 21 грудня").ask.queries[0].changed).toEqual([{ from: day(22), to: day(23) }]);
  });

  test("a condition whose words are typed with the other layout on is understood too", () => {
    const { readings, ask } = plan("pvsytyt dxjhf");
    expect(readings[1].typed).toBe("змінене вчора");
    expect(ask.queries[1]).toEqual({ text: "", changed: [{ from: day(21), to: day(22) }] });
  });
});

describe("what is asked when the conditions leave nothing", () => {
  const instead = (typed: string) => {
    const { instead, ask } = plan(typed);
    expect(instead).toHaveLength(ask.instead?.length ?? 0);
    return instead.map(({ title }, i) => [title, ask.instead![i]] as const);
  };

  test("the words without the condition, as typed and in other forms; then the condition without the words", () => {
    expect(instead("сьогодні зателефонувати Марії")).toEqual([
      ["Without “Last changed today, Dec 22”", { text: "зателефонувати Марії" }],
      ["Without “Last changed today, Dec 22”, other forms of the words", { text: "зателефонуват мар", forms: true }],
      ["Without “зателефонувати Марії”", { text: "", changed: [{ from: day(22), to: day(23) }] }],
    ]);
    expect(instead("today call Maria").map(([title]) => title)).toEqual(["Without “Last changed today, Dec 22”", "Without “call Maria”"]);
  });

  test("of several conditions one goes at a time, the least sure first, then all", () => {
    expect(instead("чай у Клієнтах, змінений вчора").slice(0, 3)).toEqual([
      ["Without “Last changed yesterday, Dec 21”", { text: "чай", inside: [["Клієнти/", "Клієнти.md"]] }],
      ["Without “In Клієнти”", { text: "чай", changed: [{ from: day(21), to: day(22) }] }],
      ["Without “In Клієнти” and “Last changed yesterday, Dec 21”", { text: "чай" }],
    ]);
    const three = instead("чай у Клієнтах, змінений вчора, з фото").map(([, query]) => Object.keys(query).filter((key) => key !== "text").join());
    expect(three).toEqual(["has,inside", "changed,inside", "changed,has", "inside", "has", "changed", "", "changed,has,inside"]);
  });

  test("a date alone: the pages changed or made last", () => {
    expect(instead("змінене сьогодні")).toEqual([["Changed last", { text: "", changed: [{ from: null, to: null }] }]]);
    expect(instead("створене сьогодні")).toEqual([["Created last", { text: "", created: [{ from: null, to: null }] }]]);
    expect(instead("з фото, змінене сьогодні").map(([title]) => title)).toEqual(["Without “Last changed today, Dec 22”", "Without “With pictures”", "Changed last"]);
    expect(instead("з фото")).toEqual([]);
  });

  test("the pages with the words in their name, in any form", () => {
    expect(plan("кава, змінена сьогодні").instead.map(({ names }) => names.map(({ page }) => page.path))).toEqual([["Кава.md", "Клієнти/Кава.md", "Рецепти/Кава.md", "Кава вчора.md"], []]);
    expect(plan("брифом сьогодні").instead[1].names.map(({ page, found }) => [page.path, found])).toEqual([["Клієнти/Архів/Бриф.md", "бриф"], ["Клієнти/Бриф.md", "бриф"]]);
    // (Which of them have pictures only the answer would know.)
    expect(plan("кава з фото, змінена сьогодні").instead.map(({ names }) => names.length)).toEqual([0, 0, 4, 0]);
    // In the place that is left.
    expect(paths(plan("кава у Клієнтах, змінена сьогодні").instead[0].names.map(({ page }) => page))).toEqual(["Клієнти/Кава.md"]);
  });

  test("with the other keyboard layout on, too; and nothing without conditions", () => {
    const wrong = plan("cmjujlys pfntktajyedfnb Vfhs]");
    expect(wrong.readings[wrong.insteadOf].typed).toBe("сьогодні зателефонувати Марії");
    expect(wrong.instead[0].title).toBe("Without “Last changed today, Dec 22”");
    expect(instead("зателефонувати Марії")).toEqual([]);
    expect(instead("Клієнти/")).toEqual([]);
  });
});

describe("names", () => {
  test("as typed first of all, whatever else it means; then those with the words left, for the answer to check", () => {
    const { names, within, ask } = plan("кава вчора");
    expect(paths(names.pages)).toEqual(["Кава вчора.md"]);
    expect(paths(within.pages)).toEqual(["Кава.md", "Клієнти/Кава.md", "Рецепти/Кава.md"]);
    expect(within.known).toBe(false);
    expect(ask.named).toEqual(paths(within.pages));
    expect(ask.near).toBe(false);
  });

  test("beside a place alone nothing is left to check", () => {
    const { within, ask } = plan("бри у Клієнтах");
    expect(paths(within.pages)).toEqual(["Клієнти/Бриф.md", "Клієнти/Архів/Бриф.md"]);
    expect(within.known).toBe(true);
    expect(ask.named).toBeUndefined();
  });

  test("typed as a path, by the path too, as far as it is typed", () => {
    expect(paths(plan("Клієнти/бри").names.pages)).toEqual(["Клієнти/Бриф.md", "Клієнти/Архів/Бриф.md"]);
    // (The archive is a folder without a page: what is in it is found.)
    expect(paths(plan("клієнти/арх").names.pages)).toEqual(["Клієнти/Архів/Бриф.md"]);
  });

  test("other forms of the words, checked too", () => {
    const { looser, ask } = plan("брифом вчора");
    expect(looser?.pages.map(({ page, found }) => [page.path, found])).toEqual([["Клієнти/Архів/Бриф.md", "бриф"], ["Клієнти/Бриф.md", "бриф"]]);
    expect(ask.named).toEqual(["Клієнти/Архів/Бриф.md", "Клієнти/Бриф.md"]);
    expect(ask.queries[looser!.query]).toMatchObject({ text: "бриф", forms: true, changed: [{ from: day(21) }] });
  });

  test("of equal ones the page used more comes first, and never before a better one", () => {
    expect(paths(plan("кава").names.pages)).toEqual(["Кава.md", "Клієнти/Кава.md", "Рецепти/Кава.md", "Кава вчора.md"]);
    const uses = new Map([["Рецепти/Кава.md", 9], ["Кава вчора.md", 20]]);
    expect(paths(plan("кава", uses).names.pages)[0]).toBe("Кава вчора.md");
    expect(paths(plan("бриф", new Map([["Клієнти/Кава.md", 99]])).names.pages)).not.toContain("Клієнти/Кава.md");
  });
});

describe("places", () => {
  test("nothing else asked for: what is in them is listed, and no text is searched", () => {
    for (const typed of ["Клієнти/", "у Клієнтах"]) {
      const { listing, ask, names } = plan(typed);
      expect(listing.map(({ folder }) => folder)).toEqual(["Клієнти"]);
      expect(ask.queries).toEqual([]);
      expect(names.pages).toEqual([]);
    }
    // Said in words, it may be words as well.
    expect(plan("Клієнти/").ask.also).toBeUndefined();
    expect(plan("у Клієнтах").ask.also).toEqual({ text: '"у Клієнтах"' });
    expect(plan("архів/").listing.map(({ folder }) => folder)).toEqual(["Клієнти/Архів", "Рецепти/Архів"]);
  });

  test("two places: what is in both", () => {
    expect(plan("у Клієнтах в архіві").listing.map(({ folder }) => folder)).toEqual(["Клієнти/Архів"]);
    expect(plan("у Клієнтах або у Рецептах").listing.map(({ folder }) => folder)).toEqual(["Клієнти", "Рецепти"]);
    const neither = plan("у Клієнтах у Рецептах");
    expect(neither.listing).toEqual([]);
    expect(neither.ask.queries[0].inside).toHaveLength(2);
  });

  test("a slash that may be no path is looked for as it is, anywhere", () => {
    expect(plan("Клієнти/або").ask).toMatchObject({ queries: [{ text: "або" }], also: { text: '"Клієнти/або' } });
    expect(plan("Клієнти/або").ask.also).not.toHaveProperty("inside");
  });

  test("a path narrows what is said after it, as words too", () => {
    const { ask } = plan("Клієнти/ змінене вчора");
    expect(ask.queries[0]).toMatchObject({ text: "", inside: [["Клієнти/", "Клієнти.md"]] });
    expect(ask.also).toEqual({ text: '"змінене вчора"', inside: [["Клієнти/", "Клієнти.md"]] });
  });
});

test("a moment as a row says it", () => {
  expect(momentText(new Date(2026, 11, 22, 9, 5).getTime(), NOW)).toBe("Today at 09:05");
  expect(momentText(new Date(2026, 11, 21, 23, 59).getTime(), NOW)).toBe("Yesterday at 23:59");
  expect(momentText(new Date(2026, 11, 20, 0, 0).getTime(), NOW)).toBe("Dec 20 at 00:00");
  expect(momentText(new Date(2025, 11, 22, 9, 5).getTime(), NOW)).toBe("Dec 22, 2025");
});
