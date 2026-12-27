import { describe, expect, test } from "vitest";
import { findPages, markedTitle, pickablePages, searchPages, similarPages, type PickablePage } from "./pageSearch";
import type { TreeEntry } from "./pageTree";

const file = (path: string, frontmatter?: string): TreeEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "file",
  ...(frontmatter === undefined ? {} : { frontmatter }),
});
const dir = (path: string, children: TreeEntry[] = []): TreeEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "dir",
  children,
});

const pages = (...paths: (string | [string, string])[]): PickablePage[] =>
  pickablePages(paths.map((p) => (typeof p === "string" ? file(p) : file(...p))));

/** The titles `query` finds, best first. */
const found = (list: PickablePage[], query: string) => searchPages(list, query).map((p) => p.title);

describe("pickablePages", () => {
  test("every page at every level, with its display title and the folder it is in", () => {
    const list = pickablePages([
      file("Projects.md"),
      dir("Projects", [
        file("Projects/Client A.md"),
        dir("Projects/Client A", [file("Projects/Client A/Brief.md")]),
      ]),
      file("Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n'),
      dir("Archive", [file("Archive/Old.md")]),
    ]);
    expect(list.map(({ path, title, folder }) => ({ path, title, folder }))).toEqual([
      { path: "Projects/Client A/Brief.md", title: "Brief", folder: "Projects/Client A" },
      { path: "Projects/Client A.md", title: "Client A", folder: "Projects" },
      { path: "Archive/Old.md", title: "Old", folder: "Archive" },
      { path: "Projects.md", title: "Projects", folder: "" },
      { path: "Q1 - Plan.md", title: "Q1: Plan", folder: "" },
    ]);
  });

  test("hidden pages, .trash/ and pages inside _assets (any letter case) are never offered", () => {
    const list = pickablePages([
      file("Visible.md"),
      file(".hidden.md"),
      dir(".trash", [dir(".trash/2026-10-25 14.30.00 deleted", [file(".trash/2026-10-25 14.30.00 deleted/Gone.md")])]),
      dir(".obsidian", [file(".obsidian/notes.md")]),
      dir("Projects", [dir("Projects/_assets", [file("Projects/_assets/Inside.md")]), dir("Projects/_Assets", [file("Projects/_Assets/Also.md")])]),
      file("Projects.md"),
      dir("Deep", [dir("Deep/.drafts", [file("Deep/.drafts/Draft.md")])]),
    ]);
    expect(list.map((p) => p.path)).toEqual(["Projects.md", "Visible.md"]);
  });

  test("a page named _assets is still a page; files that aren't pages aren't offered", () => {
    const list = pickablePages([file("_assets.md"), file("photo.png"), file("Notes.MD"), dir("_assets", [file("_assets/x.md")])]);
    expect(list.map((p) => p.path)).toEqual(["_assets.md", "Notes.MD"]);
  });

  test("a page whose name isn't portable is offered as it is named", () => {
    expect(pages("What?.md", "File #1.md").map((p) => p.title)).toEqual(["File #1", "What?"]);
  });
});

describe("searchPages", () => {
  const list = pages(
    "Projects.md",
    "Projects/Client A.md",
    "Projects/Client A/Brief.md",
    "Briefing notes.md",
    "Old brief.md",
    "Café.md",
    "Resume.md",
    "Звіт.md",
    "Мій день.md",
    "Йога.md",
    "Иога.md",
    ["Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n'],
  );

  test("an empty query offers every page, by title", () => {
    expect(found(list, "")).toEqual([
      "Brief",
      "Briefing notes",
      "Café",
      "Client A",
      "Old brief",
      "Projects",
      "Q1: Plan",
      "Resume",
      "Звіт",
      "Иога",
      "Йога",
      "Мій день",
    ]);
  });

  test("the start of a title comes first, then the start of a word, then anywhere", () => {
    expect(found(list, "brief")).toEqual(["Brief", "Briefing notes", "Old brief"]);
    expect(found(list, "rief")).toEqual(["Brief", "Briefing notes", "Old brief"]);
  });

  test("letter case doesn't matter, Cyrillic too", () => {
    expect(found(list, "BRIEF")).toEqual(found(list, "brief"));
    expect(found(list, "ЗВІТ")).toEqual(["Звіт"]);
    expect(found(list, "звіт")).toEqual(["Звіт"]);
  });

  test("accents don't matter either way", () => {
    expect(found(list, "cafe")).toEqual(["Café"]);
    expect(found(list, "CAFÉ")).toEqual(["Café"]);
    // The decomposed form a keyboard may send matches the composed name.
    expect(found(list, "cafe\u0301")).toEqual(["Café"]);
    // An accent typed that the name doesn't have.
    expect(found(list, "résumé")).toEqual(["Resume"]);
  });

  test("Cyrillic letters with a mark match their base letter, and the exact spelling comes first", () => {
    expect(found(list, "йога")).toEqual(["Йога", "Иога"]);
    expect(found(list, "иога")).toEqual(["Иога", "Йога"]);
    expect(found(list, "мій")).toEqual(["Мій день"]);
  });

  test("letters in order, with gaps, still find a title", () => {
    expect(found(list, "brf")).toEqual(["Brief", "Briefing notes", "Old brief"]);
    expect(found(list, "q1pl")).toEqual(["Q1: Plan"]);
  });

  test("the display title is searched, and the file name through the path", () => {
    expect(found(list, "q1: plan")).toEqual(["Q1: Plan"]);
    expect(found(list, "q1 - plan")).toEqual(["Q1: Plan"]);
  });

  test("words can name the folders a page is in", () => {
    expect(found(list, "client brief")).toEqual(["Brief"]);
    expect(found(list, "projects/client")).toEqual(["Client A", "Brief"]);
    // A title match comes before a match only in the path.
    expect(found(list, "client")).toEqual(["Client A", "Brief"]);
  });

  test("words in any order, each by its beginning", () => {
    expect(found(list, "notes brief")).toEqual(["Briefing notes"]);
    expect(found(list, "день мій")).toEqual(["Мій день"]);
    expect(found(list, "brief client")).toEqual(["Brief"]);
    // In the order typed they come first.
    expect(found(pages("Plan notes.md", "Notes on a plan.md"), "notes plan")).toEqual(["Notes on a plan", "Plan notes"]);
  });

  test("є and е, ґ and г are typed for each other, the exact spelling first", () => {
    const names = pages("Єднання.md", "Еднання.md", "Ґанок.md", "П’ять.md");
    expect(found(names, "еднання")).toEqual(["Еднання", "Єднання"]);
    expect(found(names, "єднання")).toEqual(["Єднання", "Еднання"]);
    expect(found(names, "ганок")).toEqual(["Ґанок"]);
    expect(found(names, "п'ять")).toEqual(["П’ять"]);
    expect(found(names, "пʼять")).toEqual(["П’ять"]);
  });

  test("nothing matches: an empty list", () => {
    expect(found(list, "zzz")).toEqual([]);
    expect(found(list, "brief#goals")).toEqual([]);
  });

  test("spaces around the query don't count", () => {
    expect(found(list, "  brief ")).toEqual(found(list, "brief"));
  });

  test("at most `limit` pages", () => {
    const many = pages(...Array.from({ length: 80 }, (_, i) => `Note ${i + 1}.md`));
    expect(searchPages(many, "note")).toHaveLength(50);
    expect(searchPages(many, "note", 5).map((p) => p.title)).toEqual(["Note 1", "Note 2", "Note 3", "Note 4", "Note 5"]);
  });
});

/** What the search panel finds by name. */
describe("findPages", () => {
  const list = pages(
    "Projects.md",
    "Projects/Client A.md",
    "Projects/Client A/Brief.md",
    "Projects/Client B.md",
    "Briefing notes.md",
    "Привіт.md",
    "Hello.md",
    "Маркетинг.md",
    "Звіт за 2025.md",
    "Q1 - Plan.md",
  );
  const names = (typed: string) => findPages(list, typed).pages.map((p) => p.title);

  test("letters with gaps between them find nothing: in a big notebook they find everything", () => {
    expect(found(list, "brf")).not.toEqual([]);
    expect(names("brf")).toEqual([]);
  });

  test("a folder's name finds its pages only along with a word of their own, or typed as a path", () => {
    expect(names("projects")).toEqual(["Projects"]);
    expect(names("projects client")).toEqual(["Client A", "Client B"]);
    expect(names("brief client")).toEqual(["Brief"]);
    expect(names("client a/")).toEqual(["Client A", "Brief"]);
    expect(names("projects/")).toEqual(["Client A", "Client B", "Brief"]);
    expect(names("q1 - plan")).toEqual(["Q1 - Plan"]);
  });

  test("the other keyboard layout is tried when what is typed finds nothing", () => {
    expect(findPages(list, "ghbdsn")).toMatchObject({ used: "привіт", pages: [{ title: "Привіт" }] });
    // The Mac's older Ukrainian layout has и and і on each other's keys.
    expect(findPages(list, "ghsdbn")).toMatchObject({ used: "привіт", pages: [{ title: "Привіт" }] });
    expect(findPages(list, "руддщ")).toMatchObject({ used: "hello", pages: [{ title: "Hello" }] });
    expect(findPages(list, "hello")).toMatchObject({ used: "hello", pages: [{ title: "Hello" }] });
    expect(findPages(list, "nothing")).toEqual({ used: "nothing", pages: [] });
  });

  test("a link that leads out of the notebook is never found", () => {
    // Outside or into a folder the app stays out of (null), or to a page in .trash/.
    for (const shortcut of [null, ".trash/2026-12-22 14.30.00 deleted/Secret.md"]) {
      const linked = pickablePages([{ ...file("Secret.md"), shortcut }, file("Secrets.md")]);
      expect(findPages(linked, "secret").pages.map((p) => p.path)).toEqual(["Secrets.md"]);
      expect(similarPages(linked, "secert").map((p) => p.path)).toEqual(["Secrets.md"]);
      // The [[ picker offers what the sidebar shows, as before.
      expect(searchPages(linked, "secret")).toHaveLength(2);
    }
    // One to a page of the notebook is that page under a second name.
    const twice = pickablePages([{ ...file("Secret.md"), shortcut: "Secrets.md" }, file("Secrets.md")]);
    expect(findPages(twice, "secret").pages).toHaveLength(2);
  });

  test("every page that matches is given, not the first fifty", () => {
    const many = pages(...Array.from({ length: 80 }, (_, i) => `Note ${i + 1}.md`));
    expect(findPages(many, "note").pages).toHaveLength(80);
  });
});

describe("similarPages", () => {
  const list = pages("Рецепти.md", "Маркетинг.md", "Звіт за 2025.md", "Brief.md", "Кава.md", "Meeting notes.md");
  const similar = (typed: string) => similarPages(list, typed).map((p) => p.title);

  test.each([
    ["another letter", "Рецепди", "Рецепти"],
    ["the first letter", "Вецепти", "Рецепти"],
    ["a letter left out", "Рцепти", "Рецепти"],
    ["a letter too many", "Рецеппти", "Рецепти"],
    ["one too many at the end", "Рецептии", "Рецепти"],
    ["two letters swapped", "Рецетпи", "Рецепти"],
    ["the name's beginning only", "маркит", "Маркетинг"],
    ["one word of two", "notes meetnig", "Meeting notes"],
    ["Latin", "Breif", "Brief"],
    ["a short name", "ква", "Кава"],
  ])("a slip of one letter: %s", (_what, typed, title) => {
    expect(similar(typed)).toEqual([title]);
  });

  test("not two slips, two letters, a few letters of a long word, or another number", () => {
    expect(similar("Рицепди")).toEqual([]);
    expect(similar("meetnig nots")).toEqual([]);
    expect(similar("кв")).toEqual([]);
    expect(similar("рцп")).toEqual([]);
    expect(similar("мрк")).toEqual([]);
    expect(similar("звіт 2026")).toEqual([]);
    expect(similar("")).toEqual([]);
  });
});

test("what of a title is marked", () => {
  const marked = (title: string, query: string) => markedTitle(title, query).map((p) => (p.marked ? `[${p.text}]` : p.text)).join("");
  expect(marked("Briefing notes", "brief")).toBe("[Brief]ing notes");
  expect(marked("Old brief", "rief")).toBe("Old b[rief]");
  expect(marked("Q1: Plan", "q1: pl")).toBe("[Q1: Pl]an");
  expect(marked("Мій Ґанок", "ганок мій")).toBe("[Мій] [Ґанок]");
  expect(marked("Brief", "client")).toBe("Brief");
  expect(marked("Brief", "")).toBe("Brief");
});
