import { describe, expect, test } from "vitest";
import fileNameTable from "../../test/contract/file-names.json";
import { ancestorIds, buildPageTree, pageNode, pagePaths, type PageNode, type TreeEntry } from "./pageTree";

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

/** Compact view: "Title [page|folder|page+folder]" with children nested. */
function outline(nodes: PageNode[]): unknown[] {
  return nodes.map((n) => {
    const kind = n.pagePath && n.folderPath ? "page+folder" : n.pagePath ? "page" : "folder";
    const label = `${n.title} [${kind}]`;
    return n.children.length ? { [label]: outline(n.children) } : label;
  });
}

describe("buildPageTree", () => {
  test("a page and its same-name folder become one row", () => {
    const tree = buildPageTree([
      file("Projects.md"),
      dir("Projects", [file("Projects/Client A.md"), dir("Projects/Client A", [file("Projects/Client A/Brief.md")])]),
    ]);
    expect(outline(tree)).toEqual([
      { "Projects [page+folder]": [{ "Client A [page+folder]": ["Brief [page]"] }] },
    ]);
    expect(tree[0]).toMatchObject({ id: "Projects.md", pagePath: "Projects.md", folderPath: "Projects" });
  });

  test("folders without a page are shown, even empty ones", () => {
    const tree = buildPageTree([dir("Archive", [file("Archive/Old.md")]), dir("Empty")]);
    expect(outline(tree)).toEqual([{ "Archive [folder]": ["Old [page]"] }, "Empty [folder]"]);
  });

  test("hidden entries are skipped", () => {
    const tree = buildPageTree([dir(".trash", [file(".trash/x.md")]), file(".hidden.md"), file("Visible.md")]);
    expect(outline(tree)).toEqual(["Visible [page]"]);
  });

  test("sorts by title, numbers naturally, Cyrillic included", () => {
    const tree = buildPageTree([file("Ясь.md"), file("Note 10.md"), file("Note 2.md"), file("Альбом.md"), file("beta.md")]);
    expect(tree.map((n) => n.title)).toEqual(["beta", "Note 2", "Note 10", "Альбом", "Ясь"]);
  });

  test("Cyrillic in the Ukrainian order: Ґ after Г, Ї after І", () => {
    const tree = buildPageTree([file("Ґанок.md"), file("Гора.md"), file("Їжак.md"), file("Іван.md")]);
    expect(tree.map((n) => n.title)).toEqual(["Гора", "Ґанок", "Іван", "Їжак"]);
  });

  test("a page's order: puts its children in that order, the rest after them by title", () => {
    const tree = buildPageTree([
      file("Projects.md", '---\norder:\n  - "Zeta"\n  - Archive\n  - Gone\n  - alpha\n---\n'),
      dir("Projects", [
        file("Projects/Alpha.md"),
        file("Projects/Beta.md"),
        file("Projects/Zeta.md"),
        file("Projects/Delta.md"),
        dir("Projects/Archive", [file("Projects/Archive/Old.md")]),
      ]),
    ]);
    expect(outline(tree)).toEqual([
      { "Projects [page+folder]": ["Zeta [page]", { "Archive [folder]": ["Old [page]"] }, "Alpha [page]", "Beta [page]", "Delta [page]"] },
    ]);
  });

  test("the top level's order comes from the caller (.notebook-root.md)", () => {
    const tree = buildPageTree([file("A.md"), file("B.md"), dir("C")], { kind: "list", entries: ["C", "B"] });
    expect(tree.map((n) => n.title)).toEqual(["C", "B", "A"]);
  });

  test("an order: that isn't a list of names is ignored; a folder without a page sorts alphabetically", () => {
    const tree = buildPageTree([
      file("P.md", "---\norder: 3\n---\n"),
      dir("P", [file("P/b.md"), file("P/a.md")]),
      dir("Q", [file("Q/b.md"), file("Q/a.md")]),
    ]);
    expect(outline(tree)).toEqual([{ "P [page+folder]": ["a [page]", "b [page]"] }, { "Q [folder]": ["a [page]", "b [page]"] }]);
  });

  test("entries name file names, not titles", () => {
    const tree = (order: string) =>
      buildPageTree([file("P.md", `---\norder: [${order}]\n---\n`), dir("P", [file("P/A.md"), file("P/Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n')])]);
    expect(outline(tree('"Q1 - Plan"'))).toEqual([{ "P [page+folder]": ["Q1: Plan [page]", "A [page]"] }]);
    expect(outline(tree('"Q1: Plan"'))).toEqual([{ "P [page+folder]": ["A [page]", "Q1: Plan [page]"] }]);
  });

  test("a folder without a page inside an ordered page keeps its own rows alphabetical", () => {
    const tree = buildPageTree([file("P.md", "---\norder: [b, Q]\n---\n"), dir("P", [dir("P/Q", [file("P/Q/a.md"), file("P/Q/b.md")])])]);
    expect(outline(tree)).toEqual([{ "P [page+folder]": [{ "Q [folder]": ["a [page]", "b [page]"] }] }]);
  });

  test("pairs a page with its folder across Unicode normalization", () => {
    const nfc = "Мій";
    const nfd = nfc.normalize("NFD");
    const tree = buildPageTree([file(`${nfc}.md`), dir(nfd, [file(`${nfd}/Sub.md`)])]);
    expect(outline(tree)).toEqual([{ "Мій [page+folder]": ["Sub [page]"] }]);
  });
});

describe("buildPageTree and _assets folders", () => {
  test("get no row: FORMAT's example tree", () => {
    // FORMAT "Pages", as list_tree lists it: folders and pages, not images.
    const tree = buildPageTree([
      file("Projects.md"),
      dir("Projects", [
        dir("Projects/_assets"),
        file("Projects/Client A.md"),
        dir("Projects/Client A", [dir("Projects/Client A/_assets"), file("Projects/Client A/Brief.md")]),
      ]),
    ]);
    expect(outline(tree)).toEqual([
      { "Projects [page+folder]": [{ "Client A [page+folder]": ["Brief [page]"] }] },
    ]);
  });

  test("a page whose folder holds only _assets/ has no children, and keeps its folder", () => {
    const tree = buildPageTree([file("Notes.md"), dir("Notes", [dir("Notes/_assets", [file("Notes/_assets/Stray.md")])])]);
    expect(tree).toEqual([{ id: "Notes.md", title: "Notes", pagePath: "Notes.md", folderPath: "Notes", children: [] }]);
  });

  test("in any letter case and at every level, with the pages inside; only that name", () => {
    const tree = buildPageTree([
      dir("_assets", [file("_assets/Root stray.md")]),
      dir("Archive", [dir("Archive/_Assets", [file("Archive/_Assets/Scan.md")]), file("Archive/Old.md")]),
      file("Projects.md"),
      dir("Projects", [dir("Projects/_ASSETS", [dir("Projects/_ASSETS/Sub", [file("Projects/_ASSETS/Sub/Deep.md")])])]),
      dir("assets", [file("assets/Kept.md")]),
      dir("_assets old"),
    ]);
    expect(outline(tree)).toEqual([
      "_assets old [folder]",
      { "Archive [folder]": ["Old [page]"] },
      { "assets [folder]": ["Kept [page]"] },
      "Projects [page+folder]",
    ]);
  });

  test("a page named _assets stays a page; the _assets/ next to it is never its folder", () => {
    const tree = buildPageTree([
      file("_assets.md"),
      dir("_assets", [file("_assets/Inside.md")]),
      file("Projects.md"),
      dir("Projects", [file("Projects/_Assets.md"), dir("Projects/_assets", [file("Projects/_assets/Inside.md")])]),
    ]);
    expect(outline(tree)).toEqual(["_assets [page]", { "Projects [page+folder]": ["_Assets [page]"] }]);
    expect(tree[0]).toEqual({ id: "_assets.md", title: "_assets", pagePath: "_assets.md", folderPath: null, children: [] });
  });
});

describe("buildPageTree and titles", () => {
  test("a row shows the page's display title; ids, paths and pairing stay on the file name", () => {
    const tree = buildPageTree([
      file("Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n'),
      dir("Q1 - Plan", [file("Q1 - Plan/Child.md")]),
      file("Plan (2).md", "---\ntitle: Plan\n---\n"),
      file("Нотатки.md", "---\ntitle: Нотатки\ntags: [особисте]\n---\n"),
      // FORMAT "File names": a title that doesn't explain the file name is
      // an ordinary property.
      file("Style test (foreign).md", "---\ntitle: Зустріч з клієнтом\ntags: [робота, клієнт]\n---\n"),
      // Frontmatter that can't be read holds no title.
      file("Broken.md", "---\ntitle: Broken\ntitle: again\n---\n"),
    ]);
    expect(outline(tree)).toEqual([
      "Broken [page]",
      "Plan [page]",
      { "Q1: Plan [page+folder]": ["Child [page]"] },
      "Style test (foreign) [page]",
      "Нотатки [page]",
    ]);
    expect(tree[2]).toMatchObject({ id: "Q1 - Plan.md", pagePath: "Q1 - Plan.md", folderPath: "Q1 - Plan" });
    expect(tree[1]).toMatchObject({ id: "Plan (2).md", pagePath: "Plan (2).md", folderPath: null });
  });

  test("rows sort by the title they show, not by file name", () => {
    // By file name `Q1 - Plan` would come first: "-" sorts before a letter.
    const tree = buildPageTree([file("Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n'), file("Q1 Budget.md")]);
    expect(tree.map((n) => n.title)).toEqual(["Q1 Budget", "Q1: Plan"]);
  });

  test("a folder's name is never read as a title", () => {
    const tree = buildPageTree([dir("Q1 - Plan", [file("Q1 - Plan/Child.md", '---\ntitle: "Child: one"\n---\n')])]);
    expect(outline(tree)).toEqual([{ "Q1 - Plan [folder]": ["Child [page]"] }]);
  });
});

describe("buildPageTree pairs a page with its folder as FORMAT's same name does", () => {
  test("a folder that differs only in letter case is the page's", () => {
    const tree = buildPageTree([file("Projects.md"), dir("projects", [file("projects/Child.md")])]);
    expect(outline(tree)).toEqual([{ "Projects [page+folder]": ["Child [page]"] }]);
    // Paths keep the spelling on disk.
    expect(tree[0]).toMatchObject({ pagePath: "Projects.md", folderPath: "projects" });
    expect(tree[0].children[0].pagePath).toBe("projects/Child.md");
  });

  test("letter case and Unicode form together", () => {
    const nfd = "мій".normalize("NFD");
    const tree = buildPageTree([file("Мій.md"), dir(nfd, [file(`${nfd}/Sub.md`)])]);
    expect(outline(tree)).toEqual([{ "Мій [page+folder]": ["Sub [page]"] }]);
  });

  test("the exact name comes first; the other folder is a row of its own", () => {
    const tree = buildPageTree([
      file("Projects.md"),
      dir("Projects", [file("Projects/A.md")]),
      dir("projects", [file("projects/B.md")]),
    ]);
    expect(outline(tree)).toEqual([{ "Projects [page+folder]": ["A [page]"] }, { "projects [folder]": ["B [page]"] }]);
  });

  test("two folders that differ only in letter case, neither exact: the page has none", () => {
    const tree = buildPageTree([file("Projects.md"), dir("projects"), dir("PROJECTS")]);
    // The three titles sort as equal.
    expect(outline(tree).sort()).toEqual(["PROJECTS [folder]", "Projects [page]", "projects [folder]"]);
  });

  test("a folder named exactly like another page is that page's, never its letter-case twin's", () => {
    // Only a case-sensitive volume can hold Notes.md and notes.md.
    const tree = buildPageTree([file("Notes.md"), file("notes.md"), dir("notes", [file("notes/Child.md")])]);
    expect(outline(tree)).toEqual(["Notes [page]", { "notes [page+folder]": ["Child [page]"] }]);
  });

  test("never an _assets folder, in any letter case", () => {
    const tree = buildPageTree([file("_Assets.md"), dir("_assets", [file("_assets/Inside.md")])]);
    expect(outline(tree)).toEqual(["_Assets [page]"]);
  });

  test("every sameName case of the shared file-name table pairs the same way in the sidebar", () => {
    for (const c of fileNameTable.sameName as { name: string; folders: string[]; pages?: string[]; result: string | null }[]) {
      const pages = new Set([c.name, ...(c.pages ?? [])]);
      const tree = buildPageTree([...[...pages].map((p) => file(`${p}.md`)), ...c.folders.map((f) => dir(f))]);
      const node = tree.find((n) => n.pagePath === `${c.name}.md`);
      expect(node?.folderPath, `${c.name} among ${c.folders.join(", ")}`).toBe(c.result);
    }
  });
});

describe("ancestorIds", () => {
  test("lists the rows to expand to reveal a page", () => {
    const tree = buildPageTree([
      file("Projects.md"),
      dir("Projects", [dir("Projects/Client A", [file("Projects/Client A/Brief.md")])]),
    ]);
    expect(ancestorIds(tree, "Projects/Client A/Brief.md")).toEqual(["Projects.md", "Projects/Client A"]);
    expect(ancestorIds(tree, "Projects.md")).toEqual([]);
  });
});

test("pagePaths: every page in the listing, those in _assets folders too, hidden entries left out", () => {
  expect(
    pagePaths([
      file("Projects.md"),
      dir("Projects", [file("Projects/File #1.md"), dir("Projects/_assets", [file("Projects/_assets/Stray.md")])]),
      dir("Empty"),
      dir(".trash", [file(".trash/Old.md")]),
      file(".hidden.md"),
    ]),
  ).toEqual(["Projects.md", "Projects/File #1.md", "Projects/_assets/Stray.md"]);
});

test("pageNode finds a page's row at any depth", () => {
  const tree = buildPageTree([
    file("Projects.md"),
    dir("projects", [dir("projects/Client A", [file("projects/Client A/Q1 - Plan.md", '---\ntitle: "Q1: Plan"\n---\n')])]),
  ]);
  expect(pageNode(tree, "projects/Client A/Q1 - Plan.md")?.title).toBe("Q1: Plan");
  expect(pageNode(tree, "Projects.md")?.id).toBe("Projects.md");
  expect(pageNode(tree, "projects/Client A")).toBeNull();
  expect(pageNode(tree, "Gone.md")).toBeNull();
});
