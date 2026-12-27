import { describe, expect, test } from "vitest";
import { workOf } from "../test/work";
import { indexOfPaths } from "./linkResolver";
import {
  pasteRewriter,
  applyMoves,
  findReferences,
  linksInto,
  mapPath,
  movesForPage,
  planMoves,
  replacePaths,
  rewritePage,
  type Move,
  type ReferenceKind,
} from "./linkRewrite";

const FILES = [
  "Projects.md",
  "Projects/Index.md",
  "Projects/Client A.md",
  "Projects/Client A/Brief.md",
  "Projects/Client A/_assets/photo.png",
  "Projects/Client A/_assets/cover.jpg",
  "attachments/shot.png",
  "Archive/Note.md",
  "Top.md",
];
const index = indexOfPaths(FILES);

const page = (from: string, to: string): Move[] => [
  { from: `${from}.md`, to: `${to}.md` },
  { from, to },
];
const RENAME = page("Projects/Client A", "Projects/Client B");
const SAME_DEPTH = page("Projects/Client A", "Archive/Client A");
const DEEPER = page("Projects/Client A", "Archive/2024/Client A");

const rewrite = (text: string, on: string, moves: readonly Move[], files = FILES) =>
  rewritePage(text, on, planMoves(indexOfPaths(files), moves)).text;

describe("mapPath", () => {
  test("the moved entry and everything inside a moved folder", () => {
    expect(mapPath("Projects/Client A.md", RENAME)).toBe("Projects/Client B.md");
    expect(mapPath("Projects/Client A/Brief.md", RENAME)).toBe("Projects/Client B/Brief.md");
    expect(mapPath("Projects/Client A/_assets/photo.png", RENAME)).toBe("Projects/Client B/_assets/photo.png");
  });

  test("everything else stays, look-alike prefixes included", () => {
    for (const path of ["Projects.md", "Projects/Client AB.md", "Projects/Client A.md.bak", "Other/Client A.md"]) {
      expect(mapPath(path, RENAME)).toBe(path);
    }
  });

  test("the most specific move wins", () => {
    const moves: Move[] = [
      { from: "A", to: "X" },
      { from: "A/B", to: "Y" },
    ];
    expect(mapPath("A/B/c.png", moves)).toBe("Y/c.png");
    expect(mapPath("A/c.png", moves)).toBe("X/c.png");
  });

  test("names match by Unicode form, letter case kept: a letter-case twin is another page", () => {
    // On a case-sensitive disk `projects/client a/` is another folder than `Projects/Client A/`.
    expect(mapPath("projects/client a/brief.md", RENAME)).toBe("projects/client a/brief.md");
    const nfd = "Мій.md".normalize("NFD");
    expect(mapPath(`Нотатки/${nfd}`.normalize("NFD"), [{ from: "Нотатки", to: "Записи" }])).toBe(`Записи/${nfd}`);
  });
});

describe("movesForPage and applyMoves", () => {
  test("a page with its folder as spelled on disk, a page alone without one", () => {
    expect(movesForPage(index, "Projects/Client A.md", "Projects/Client B.md")).toEqual(RENAME);
    expect(movesForPage(index, "Top.md", "Archive/Top.md")).toEqual([{ from: "Top.md", to: "Archive/Top.md" }]);
    const twin = indexOfPaths(["Notes.md", "notes/Sub.md"]);
    expect(movesForPage(twin, "Notes.md", "Journal.md")).toEqual([
      { from: "Notes.md", to: "Journal.md" },
      { from: "notes", to: "Journal" },
    ]);
  });

  test("a page named _assets moves alone", () => {
    const ws = indexOfPaths(["X.md", "X/_assets.md", "X/_assets/p.png"]);
    expect(movesForPage(ws, "X/_assets.md", "Y/_assets.md")).toEqual([{ from: "X/_assets.md", to: "Y/_assets.md" }]);
  });

  test("the index after the moves has the new places and their parent folders", () => {
    const after = applyMoves(index, DEEPER);
    expect(after.files.has("Archive/2024/Client A.md")).toBe(true);
    expect(after.files.has("Archive/2024/Client A/_assets/photo.png")).toBe(true);
    expect(after.files.has("Projects/Client A.md")).toBe(false);
    expect(after.folders.has("Archive/2024")).toBe(true);
    expect(after.folders.has("Projects/Client A")).toBe(false);
    expect(after.files.has("Top.md")).toBe(true);
  });
});

// Every form, on the three operations. The page holding the link stays where
// it is: Projects/Index.md.
const FORMS: { name: string; text: string; rename?: string; sameDepth?: string; deeper?: string }[] = [
  {
    name: "a Markdown link to the page",
    text: "[c](Client%20A.md)\n",
    rename: "[c](./Client%20B.md)\n",
    sameDepth: "[c](../Archive/Client%20A.md)\n",
    deeper: "[c](../Archive/2024/Client%20A.md)\n",
  },
  {
    name: "a Markdown link into its folder, with a title",
    text: '[b](Client%20A/Brief.md "The brief")\n',
    rename: '[b](./Client%20B/Brief.md "The brief")\n',
    sameDepth: '[b](../Archive/Client%20A/Brief.md "The brief")\n',
    deeper: '[b](../Archive/2024/Client%20A/Brief.md "The brief")\n',
  },
  {
    name: "an image in _assets",
    text: "![p](Client%20A/_assets/photo.png)\n",
    rename: "![p](./Client%20B/_assets/photo.png)\n",
    sameDepth: "![p](../Archive/Client%20A/_assets/photo.png)\n",
    deeper: "![p](../Archive/2024/Client%20A/_assets/photo.png)\n",
  },
  {
    name: "a definition",
    text: '[b][r]\n\n[r]: Client%20A/Brief.md "T"\n',
    rename: '[b][r]\n\n[r]: ./Client%20B/Brief.md "T"\n',
    sameDepth: '[b][r]\n\n[r]: ../Archive/Client%20A/Brief.md "T"\n',
    deeper: '[b][r]\n\n[r]: ../Archive/2024/Client%20A/Brief.md "T"\n',
  },
  {
    name: "the <…> form, a #fragment and a ?query",
    text: "[a](<Client A/Brief.md#Goals>) [b](Client%20A.md?x=1#y)\n",
    rename: "[a](<./Client%20B/Brief.md#Goals>) [b](./Client%20B.md?x=1#y)\n",
    sameDepth: "[a](<../Archive/Client%20A/Brief.md#Goals>) [b](../Archive/Client%20A.md?x=1#y)\n",
    deeper: "[a](<../Archive/2024/Client%20A/Brief.md#Goals>) [b](../Archive/2024/Client%20A.md?x=1#y)\n",
  },
  {
    name: "a bare wikilink to the page: changed only when the name changes",
    text: "[[Client A]]\n",
    rename: "[[Client B]]\n",
  },
  {
    name: "a bare wikilink into the folder still resolves",
    text: "[[Brief]] ![[photo.png|300]]\n",
  },
  {
    name: "a wikilink with a path: the end of it still resolves after a move",
    text: "[[Client A/Brief]] ![[Client A/_assets/photo.png|300]]\n",
    rename: "[[Client B/Brief]] ![[Client B/_assets/photo.png|300]]\n",
  },
  {
    name: "a wikilink's heading, block and alias stay",
    text: "[[Client A#Goals|the client]] [[Client A#^abc]] [[Client A^abc]] [[Client A#Goals#Sub]] [[Client A|Client A]]\n",
    rename: "[[Client B#Goals|the client]] [[Client B#^abc]] [[Client B^abc]] [[Client B#Goals#Sub]] [[Client B|Client A]]\n",
  },
  {
    name: "`\\|` in a table cell stays",
    text: "| a |\n| - |\n| [[Client A\\|c]] ![[Client A/_assets/photo.png\\|300]] |\n",
    rename: "| a |\n| - |\n| [[Client B\\|c]] ![[Client B/_assets/photo.png\\|300]] |\n",
  },
  {
    name: "a wikilink that says it is relative stays relative",
    text: "[[./Client A]] [[../Projects/Client A/Brief.md#x|y]]\n",
    rename: "[[./Client B]] [[../Projects/Client B/Brief.md#x|y]]\n",
    sameDepth: "[[../Archive/Client A]] [[../Archive/Client A/Brief.md#x|y]]\n",
    deeper: "[[../Archive/2024/Client A]] [[../Archive/2024/Client A/Brief.md#x|y]]\n",
  },
  {
    name: "a wikilink's leading / stays",
    text: "[[/Projects/Client A/Brief|b]]\n",
    rename: "[[/Projects/Client B/Brief|b]]\n",
    sameDepth: "[[/Archive/Client A/Brief|b]]\n",
    deeper: "[[/Archive/2024/Client A/Brief|b]]\n",
  },
  {
    name: "an Obsidian root-relative Markdown link keeps its form",
    text: "[c](Projects/Client%20A.md) ![s](Projects/Client%20A/_assets/photo.png)\n",
    rename: "[c](Projects/Client%20B.md) ![s](Projects/Client%20B/_assets/photo.png)\n",
    sameDepth: "[c](Archive/Client%20A.md) ![s](Archive/Client%20A/_assets/photo.png)\n",
    deeper: "[c](Archive/2024/Client%20A.md) ![s](Archive/2024/Client%20A/_assets/photo.png)\n",
  },
  {
    name: "an Obsidian shortest-path Markdown link stays while it resolves",
    text: "[b](Brief.md) ![p](photo.png) [no](Brief)\n",
  },
  {
    name: "a shortest-path link with folders in it keeps as many when it must change",
    text: "[b](Client%20A/Brief.md#x)\n",
    rename: "[b](./Client%20B/Brief.md#x)\n",
    sameDepth: "[b](../Archive/Client%20A/Brief.md#x)\n",
    deeper: "[b](../Archive/2024/Client%20A/Brief.md#x)\n",
  },
  {
    name: "src and href in HTML",
    text: 'x <img src="Client%20A/_assets/photo.png" width="300"> <a class=x href="Client%20A.md#y">c</a> z\n',
    rename: 'x <img src="./Client%20B/_assets/photo.png" width="300"> <a class=x href="./Client%20B.md#y">c</a> z\n',
    sameDepth: 'x <img src="../Archive/Client%20A/_assets/photo.png" width="300"> <a class=x href="../Archive/Client%20A.md#y">c</a> z\n',
    deeper:
      'x <img src="../Archive/2024/Client%20A/_assets/photo.png" width="300"> <a class=x href="../Archive/2024/Client%20A.md#y">c</a> z\n',
  },
  {
    name: "an <img> alone on its line, which CommonMark reads as an HTML block",
    text: "<img src='Client%20A/_assets/photo.png'>\n",
    rename: "<img src='./Client%20B/_assets/photo.png'>\n",
    sameDepth: "<img src='../Archive/Client%20A/_assets/photo.png'>\n",
    deeper: "<img src='../Archive/2024/Client%20A/_assets/photo.png'>\n",
  },
  {
    name: "cover: and icon: as plain paths",
    text: '---\ncover: "Client A/_assets/cover.jpg"\nicon: Client A/_assets/photo.png # note\n---\nBody\n',
    rename: '---\ncover: "Client B/_assets/cover.jpg"\nicon: "Client B/_assets/photo.png" # note\n---\nBody\n',
    sameDepth: '---\ncover: "../Archive/Client A/_assets/cover.jpg"\nicon: "../Archive/Client A/_assets/photo.png" # note\n---\nBody\n',
    deeper: '---\ncover: "../Archive/2024/Client A/_assets/cover.jpg"\nicon: "../Archive/2024/Client A/_assets/photo.png" # note\n---\nBody\n',
  },
  {
    name: "cover: and icon: in Obsidian's wikilink form",
    text: "---\ncover: \"[[Client A/_assets/cover.jpg]]\"\nicon: '![[photo.png]]'\n---\n",
    rename: "---\ncover: \"[[Client B/_assets/cover.jpg]]\"\nicon: '![[photo.png]]'\n---\n",
  },
  {
    name: "quoted wikilinks in properties, in a list and in a mapping",
    text: "---\nup: \"[[Client A]]\"\nother: '[[Client A/Brief|b]]'\nrelated:\n  - \"[[Client A#x]]\"\n  - \"[[Top]]\"\nmeta:\n  x: \"[[Client A]]\"\n---\n",
    rename: "---\nup: \"[[Client B]]\"\nother: '[[Client B/Brief|b]]'\nrelated:\n  - \"[[Client B#x]]\"\n  - \"[[Top]]\"\nmeta:\n  x: \"[[Client B]]\"\n---\n",
  },
];

describe("a page that stays where it is", () => {
  for (const form of FORMS) {
    test(form.name, () => {
      expect(rewrite(form.text, "Projects/Index.md", RENAME), "rename").toBe(form.rename ?? form.text);
      expect(rewrite(form.text, "Projects/Index.md", SAME_DEPTH), "same-depth move").toBe(form.sameDepth ?? form.text);
      expect(rewrite(form.text, "Projects/Index.md", DEEPER), "depth-changing move").toBe(form.deeper ?? form.text);
    });
  }

  test("every form is found: each one of the table's kinds shows up", () => {
    const kinds = new Set<ReferenceKind>();
    for (const form of FORMS) for (const ref of findReferences(form.text)) kinds.add(ref.kind);
    expect([...kinds].sort()).toEqual(["cover", "definition", "embed", "html", "icon", "image", "link", "property", "wikilink"]);
  });

  test("after a rewrite, a second pass with nothing moved changes nothing", () => {
    for (const form of FORMS) {
      for (const [moves, expected] of [
        [RENAME, form.rename],
        [SAME_DEPTH, form.sameDepth],
        [DEEPER, form.deeper],
      ] as const) {
        const after = indexOfPaths([...applyMoves(index, moves).files]);
        const text = expected ?? form.text;
        expect(rewritePage(text, "Projects/Index.md", planMoves(after, [])).text, form.name).toBe(text);
      }
    }
  });
});

describe("the moved page's own links", () => {
  const ON = "Projects/Client A.md";
  const OWN: { name: string; text: string; rename?: string; sameDepth?: string; deeper?: string }[] = [
    {
      name: "a relative link to a page that stays",
      text: "[top](../Top.md) [idx](Index.md) ![s](../attachments/shot.png)\n",
      sameDepth: "[top](../Top.md) [idx](../Projects/Index.md) ![s](../attachments/shot.png)\n",
      deeper: "[top](../../Top.md) [idx](../../Projects/Index.md) ![s](../../attachments/shot.png)\n",
    },
    {
      name: "into its own folder",
      text: "![p](Client%20A/_assets/photo.png) [b](Client%20A/Brief.md)\n",
      rename: "![p](./Client%20B/_assets/photo.png) [b](./Client%20B/Brief.md)\n",
    },
    {
      name: "to itself",
      text: "[me](Client%20A.md#x) [here](#x)\n",
      rename: "[me](./Client%20B.md#x) [here](#x)\n",
    },
    {
      name: "wikilinks: bare ones stay while they resolve, relative ones are worked out again",
      text: "[[Index]] [[Top]] [[../Top]] [[Client A/Brief]]\n",
      rename: "[[Index]] [[Top]] [[../Top]] [[Client B/Brief]]\n",
      deeper: "[[Index]] [[Top]] [[../../Top]] [[Client A/Brief]]\n",
    },
    {
      name: "HTML",
      text: '<img src="../attachments/shot.png"> <a href="Client%20A/Brief.md">b</a>\n',
      rename: '<img src="../attachments/shot.png"> <a href="./Client%20B/Brief.md">b</a>\n',
      deeper: '<img src="../../attachments/shot.png"> <a href="Client%20A/Brief.md">b</a>\n',
    },
    {
      name: "cover: follows the page",
      text: '---\ncover: "Client A/_assets/cover.jpg"\nicon: "../attachments/shot.png"\n---\n',
      rename: '---\ncover: "Client B/_assets/cover.jpg"\nicon: "../attachments/shot.png"\n---\n',
      deeper: '---\ncover: "Client A/_assets/cover.jpg"\nicon: "../../attachments/shot.png"\n---\n',
    },
    {
      name: "a link that climbs out of the workspace keeps pointing at the same place",
      text: "[spec](../../Specs/spec.md) [d](<../../My%20Specs/a b.md#x>)\n",
      deeper: "[spec](../../../Specs/spec.md) [d](<../../../My%20Specs/a%20b.md#x>)\n",
    },
    {
      name: "a link into a hidden entry is rewritten like any other",
      text: "[x](../.trash/Old.md) ![y](.hidden/a.png)\n",
      sameDepth: "[x](../.trash/Old.md) ![y](../Projects/.hidden/a.png)\n",
      deeper: "[x](../../.trash/Old.md) ![y](../../Projects/.hidden/a.png)\n",
    },
    {
      name: "a link to something missing keeps pointing at the same place, so a restore finds it",
      text: "[g](Gone.md) ![h](Client%20A/_assets/gone.png)\n",
      rename: "[g](Gone.md) ![h](./Client%20B/_assets/gone.png)\n",
      sameDepth: "[g](../Projects/Gone.md) ![h](Client%20A/_assets/gone.png)\n",
      deeper: "[g](../../Projects/Gone.md) ![h](Client%20A/_assets/gone.png)\n",
    },
    {
      name: "a missing bare wikilink stays",
      text: "[[Gone]] [[Client A/Gone]]\n",
      rename: "[[Gone]] [[Client A/Gone]]\n",
    },
  ];
  for (const form of OWN) {
    test(form.name, () => {
      expect(rewrite(form.text, ON, RENAME), "rename").toBe(form.rename ?? form.text);
      expect(rewrite(form.text, ON, SAME_DEPTH), "same-depth move").toBe(form.sameDepth ?? form.text);
      expect(rewrite(form.text, ON, DEEPER), "depth-changing move").toBe(form.deeper ?? form.text);
    });
  }

  test("a subpage moved along with its parent's folder", () => {
    const text = "[up](../Client%20A.md) [sib](Other.md) [top](../../Top.md) [[../../Top]] [[Top]] [o](../../../Out.md)\n";
    const files = [...FILES, "Projects/Client A/Other.md"];
    const on = "Projects/Client A/Brief.md";
    expect(rewrite(text, on, RENAME, files)).toBe("[up](../Client%20B.md) [sib](Other.md) [top](../../Top.md) [[../../Top]] [[Top]] [o](../../../Out.md)\n");
    expect(rewrite(text, on, SAME_DEPTH, files)).toBe(text);
    expect(rewrite(text, on, DEEPER, files)).toBe("[up](../Client%20A.md) [sib](Other.md) [top](../../../Top.md) [[../../../Top]] [[Top]] [o](../../../../Out.md)\n");
  });
});

describe("what a rename or move breaks elsewhere", () => {
  test("renaming the file a shortest-path link names: the new name, as short as it was", () => {
    const moves = [{ from: "Projects/Client A/Brief.md", to: "Projects/Client A/Plan.md" }];
    expect(rewrite("[b](Brief.md) [c](Brief) [[Brief]] [[Brief.md]]\n", "Projects/Index.md", moves)).toBe("[b](Plan.md) [c](Plan) [[Plan]] [[Plan.md]]\n");
  });

  test("a bare wikilink that becomes ambiguous gets the shortest path that settles it", () => {
    // Before: only one Brief. After: a second one, so the bare name no longer tells.
    const moves = [{ from: "Top.md", to: "Archive/Brief.md" }];
    expect(rewrite("[[Brief]]\n", "Projects/Index.md", moves)).toBe("[[Client A/Brief]]\n");
    expect(rewrite("[b](Brief.md)\n", "Projects/Index.md", moves)).toBe("[b](Client%20A/Brief.md)\n");
  });

  test("the moved page itself can be the one that gets ambiguous", () => {
    const files = ["A/Index.md", "A/Note.md", "B/Note.md"];
    // [[Note]] on A/Index.md is the note next to it; once it moves, two notes elsewhere.
    expect(rewrite("[[Note]]\n", "A/Index.md", [{ from: "A/Note.md", to: "C/Note.md" }], files)).toBe("[[C/Note]]\n");
  });

  test("a bare wikilink that something else would now capture gets qualified", () => {
    const files = ["A/Index.md", "A/Other.md", "B/Brief.md"];
    // [[Brief]] on A/Index.md finds B/Brief.md by name; a page renamed to A/Brief.md would take it.
    expect(rewrite("[[Brief]] [b](Brief.md)\n", "A/Index.md", [{ from: "A/Other.md", to: "A/Brief.md" }], files)).toBe("[[B/Brief]] [b](B/Brief.md)\n");
  });

  test("a qualified name that relative reading would take goes relative", () => {
    const files = ["A/Index.md", "A/B/Brief.md", "B/Brief.md", "C/Other.md"];
    // From A/Index.md, `B/Brief` is A/B/Brief.md, so B/Brief.md can only be `../B/Brief`.
    expect(rewrite("[[../B/Brief]]\n", "A/Index.md", [], files)).toBe("[[../B/Brief]]\n");
    const moves = [{ from: "C/Other.md", to: "B/Brief.md" }];
    expect(rewrite("[[Other]]\n", "A/Index.md", moves, ["A/Index.md", "A/B/Brief.md", "C/Other.md"])).toBe("[[../B/Brief]]\n");
  });

  test("a link that was ambiguous before isn't touched", () => {
    const files = ["A/Note.md", "B/Note.md", "Index.md", "C/Other.md"];
    expect(rewrite("[[Note]] [n](Note.md)\n", "Index.md", [{ from: "A/Note.md", to: "D/Note.md" }], files)).toBe("[[Note]] [n](Note.md)\n");
  });

  test("a link that was missing and now finds something stays", () => {
    expect(rewrite("[[Plan]] [p](Plan.md)\n", "Top.md", [{ from: "Archive/Note.md", to: "Archive/Plan.md" }])).toBe("[[Plan]] [p](Plan.md)\n");
  });

  test("a wikilink that can't hold the new path is left and reported", () => {
    const files = ["A/Index.md", "A/Note.md", "B/Note.md", "R#D/Other.md"];
    const plan = planMoves(indexOfPaths(files), [{ from: "A/Note.md", to: "R#D/Note.md" }]);
    const out = rewritePage("[[Note]] ok\n", "A/Index.md", plan);
    expect(out.text).toBe("[[Note]] ok\n");
    expect(out.notUpdated).toEqual([{ kind: "wikilink", path: "Note", reason: "wikilink-cant-hold-path" }]);
    // The same target by a Markdown link is no problem.
    expect(rewritePage("[n](Note.md)\n", "A/Index.md", plan).text).toBe("[n](../R%23D/Note.md)\n");
  });

  test("a rename that only changes letter case", () => {
    const moves = page("Projects/Client A", "Projects/client a");
    // The exact spelling a case-sensitive disk needs follows; wikilinks don't break.
    expect(rewrite("[a](Client%20A.md) ![b](Client%20A/_assets/photo.png)\n", "Projects/Index.md", moves)).toBe("[a](./client%20a.md) ![b](./client%20a/_assets/photo.png)\n");
    expect(rewrite("[[Client A]] [[Client A/Brief]]\n", "Projects/Index.md", moves)).toBe("[[Client A]] [[Client A/Brief]]\n");
    // A link that never had the exact spelling stays as loose as it was.
    expect(rewrite("[a](CLIENT%20A.md)\n", "Projects/Index.md", moves)).toBe("[a](CLIENT%20A.md)\n");
  });

  test("links spelled in another letter case or Unicode form still count as links to the page", () => {
    expect(rewrite("[a](client%20a.md) [b](CLIENT%20A/brief.md) [[client a]]\n", "Projects/Index.md", RENAME)).toBe("[a](./Client%20B.md) [b](./Client%20B/Brief.md) [[Client B]]\n");
    const nfd = "Мій.md".normalize("NFD");
    expect(rewrite(`[x](${nfd})\n`, "Index.md", [{ from: "Мій.md", to: "Твій.md" }], ["Index.md", "Мій.md"])).toBe("[x](./Твій.md)\n");
  });

  test("names that need encoding: spaces, parentheses, &, # and %, Cyrillic as it is", () => {
    const moves = page("Нотатки", "Мої нотатки (стара) & R#D 100%");
    const files = ["Index.md", "Нотатки.md", "Нотатки/Фото (1).jpg"];
    expect(rewrite("[n](Нотатки.md) ![ф](Нотатки/Фото%20%281%29.jpg)\n", "Index.md", moves, files)).toBe(
      "[n](./Мої%20нотатки%20%28стара%29%20&%20R%23D%20100%25.md) ![ф](./Мої%20нотатки%20%28стара%29%20&%20R%23D%20100%25/Фото%20%281%29.jpg)\n",
    );
    // A plain path and an HTML attribute write them as they must.
    expect(rewrite("---\ncover: Нотатки/Фото (1).jpg\n---\n", "Index.md", moves, files)).toBe('---\ncover: "Мої нотатки (стара) & R#D 100%/Фото (1).jpg"\n---\n');
    expect(rewrite("<img src='Нотатки/Фото%20(1).jpg'>\n", "Index.md", page("Нотатки", "It's"), files)).toBe("<img src='./It%27s/Фото%20%281%29.jpg'>\n");
    expect(rewrite("<img src=Нотатки/x.jpg>\n", "Index.md", page("Нотатки", "a=b"), ["Index.md", "Нотатки.md", "Нотатки/x.jpg"])).toBe("<img src=./a%3Db/x.jpg>\n");
  });

  test("the spellings of a destination Markdown allows all read the same", () => {
    const text = [
      "[1](Client%20A/Brief.md)",
      "[2](<Client A/Brief.md>)",
      "[3](Client%20A/Brief%2Emd)",
      "[4](Client%20A/Brief\\.md)",
      "[5](./Client%20A/../Client%20A/Brief.md)",
      "[6](Client&#32;A/Brief.md)",
      "",
    ].join("\n");
    const out = rewrite(text, "Projects/Index.md", RENAME);
    // Each had to change, so each is written as the app writes links.
    for (const line of out.trimEnd().split("\n")) expect(line).toMatch(/^\[\d\]\(<?\.\/Client%20B\/Brief\.md>?\)$/);
  });

  test("a folder link keeps its slash", () => {
    expect(rewrite("[f](Client%20A/) [p](Client%20A)\n", "Projects/Index.md", RENAME)).toBe("[f](./Client%20B/) [p](./Client%20B)\n");
  });

  test("an image inside a link", () => {
    expect(rewrite("[![p](Client%20A/_assets/photo.png)](Client%20A.md)\n", "Projects/Index.md", RENAME)).toBe("[![p](./Client%20B/_assets/photo.png)](./Client%20B.md)\n");
  });

  test("a link inside a link is not a link: only the real one changes", () => {
    expect(rewrite("[outer [inner](Client%20A.md)](Client%20A/x.md)\n", "Projects/Index.md", RENAME)).toBe("[outer [inner](./Client%20B.md)](Client%20A/x.md)\n");
  });

  test("a root-relative link that only a name match still finds keeps its form", () => {
    // `Projects/Client A/Brief.md` would still end the new path, but it no longer reads from the root.
    const moves = page("Projects/Client A", "Archive/Projects/Client A");
    expect(rewrite("[b](Projects/Client%20A/Brief.md)\n", "Projects/Index.md", moves)).toBe("[b](Archive/Projects/Client%20A/Brief.md)\n");
  });

  test("after a tab in a quote", () => {
    const text = '>\t<img src="Client%20A/_assets/photo.png">\n\n>\t[a](Client%20A.md)\n';
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text.replaceAll("Client%20A", "./Client%20B"));
  });

  test("letter-case twins on a case-sensitive disk are two pages: only the moved one's links change", () => {
    const files = ["Index.md", "Notes.md", "notes.md"];
    const moves = [{ from: "Notes.md", to: "Archive/Notes.md" }];
    expect(rewrite("[a](Notes.md) [b](notes.md)\n", "Index.md", moves, files)).toBe("[a](./Archive/Notes.md) [b](notes.md)\n");
    expect(rewrite("[i](Index.md)\n", "notes.md", moves, files)).toBe("[i](Index.md)\n");
  });

  test("a link to a page in the trash keeps pointing where a restore brings it back", () => {
    const files = ["Projects/Index.md", "Projects.md", "Projects/Other.md", "Archive.md"];
    const trashed = ["Projects/Client A.md", "Projects/Client A/Brief.md"];
    const text = "[b](Brief.md) [c](Projects/Client%20A.md) [d](Client%20A.md) [[Brief]]\n";
    // The linking page moves: the shortest path and the root-relative link
    // still find the trashed pages; the relative one is worked out again.
    const moveIndex = planMoves(indexOfPaths(files), [{ from: "Projects/Index.md", to: "Archive/Index.md" }], new Map(), trashed);
    expect(rewritePage(text, "Projects/Index.md", moveIndex).text).toBe("[b](Brief.md) [c](Projects/Client%20A.md) [d](../Projects/Client%20A.md) [[Brief]]\n");
    // Its parent's folder moves: the restore still brings it back to Projects/.
    const rename = planMoves(indexOfPaths(files), page("Projects", "Work"), new Map(), trashed);
    expect(rewritePage("[c](Projects/Client%20A.md)\n", "Archive.md", rename).text).toBe("[c](Projects/Client%20A.md)\n");
  });

  test("a missing root-relative link isn't read as relative when only the root has its folder", () => {
    const files = ["Projects/Index.md", "Projects/Other.md", "Archive/x.md"];
    const moves = [{ from: "Projects/Index.md", to: "Archive/Index.md" }];
    expect(rewrite("[c](Projects/Gone.md) [g](Gone.md)\n", "Projects/Index.md", moves, files)).toBe("[c](Projects/Gone.md) [g](../Projects/Gone.md)\n");
  });

  test("a link that said ./ keeps it", () => {
    expect(rewrite("[a](./Client%20A.md) [b](./Client%20A/Brief.md#x)\n", "Projects/Index.md", RENAME)).toBe("[a](./Client%20B.md) [b](./Client%20B/Brief.md#x)\n");
  });

  test("a root-relative or shortest-path link never gets a first segment that reads as a URL scheme", () => {
    const files = ["Archive/Index.md", "Top.md", "Q1:Q2/Other.md"];
    // Before: root-relative. `Q1:Q2/Top.md` would be the URL scheme `q1:`.
    expect(rewrite("[a](Top.md)\n", "Archive/Index.md", [{ from: "Top.md", to: "Q1:Q2/Top.md" }], files)).toBe("[a](../Q1:Q2/Top.md)\n");
  });

  test("srcset and poster are references too", () => {
    const text = '<picture><source srcset="Client%20A/_assets/photo.png 1x, Client%20A/_assets/cover.jpg 2x"><img src="Client%20A/_assets/photo.png"></picture> <video poster=Client%20A/_assets/cover.jpg></video>\n';
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text.replaceAll("Client%20A", "./Client%20B"));
    expect(findReferences(text).map((r) => r.raw)).toEqual(["Client%20A/_assets/photo.png", "Client%20A/_assets/cover.jpg", "Client%20A/_assets/photo.png", "Client%20A/_assets/cover.jpg"]);
  });

  test("a colon in the first segment gets ./", () => {
    expect(rewrite("[a](Old.md)\n", "Index.md", [{ from: "Old.md", to: "Q1:Q2/Old.md" }], ["Index.md", "Old.md"])).toBe("[a](./Q1:Q2/Old.md)\n");
  });
});

describe("what is left alone", () => {
  test("code spans, fences, indented code, escapes and autolinks", () => {
    const text = [
      "`[A](Client%20A.md)` and ``[[Client A]]`` and `<img src=\"Client%20A.md\">`",
      "",
      "```md",
      "[A](Client%20A.md) [[Client A]]",
      "```",
      "",
      "~~~",
      "![[Client A]]",
      "~~~",
      "",
      "    [A](Client%20A.md) [[Client A]]",
      "",
      "- item",
      "",
      "  ```",
      "  [[Client A]]",
      "  ```",
      "",
      "> ```",
      "> [[Client A]]",
      "> ```",
      "",
      "<https://example.com/Client%20A.md>",
      "",
      "\\[A](Client%20A.md) [A]\\(Client%20A.md) \\[\\[Client A]] \\[[Client A]]",
      "",
    ].join("\n");
    expect(findReferences(text)).toEqual([]);
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("HTML: comments, raw-text elements and Markdown-looking text in a block", () => {
    const text = [
      "<!-- <img src=\"Client%20A/_assets/photo.png\"> -->",
      "",
      "<div>",
      "[A](Client%20A.md) [[Client A]]",
      "</div>",
      "",
      "<script>",
      "var a = '<img src=\"Client%20A.md\">';",
      "</script>",
      "",
      "<style>a { background: url(Client%20A.md) }</style>",
      "",
      "x <!-- <a href=\"Client%20A.md\">a</a> --> y",
      "",
      '<a name="Client%20A.md" data-src="Client%20A.md" xhref="Client%20A.md">a</a>',
      "",
    ].join("\n");
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("HTML: a comment holding a >, and Markdown-looking text in a link title", () => {
    const text = [
      '<!-- a > b <img src="Client%20A/_assets/photo.png"> -->',
      "",
      'x <!-- > <img src="Client%20A.md"> --> y',
      "",
      '[a](Top.md "<img src=Client%20A/x.png>")',
      "",
    ].join("\n");
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("a math block", () => {
    const text = "$$\n[A](Client%20A.md) [[Client A]] <img src=\"Client%20A.md\">\n$$\n";
    expect(findReferences(text)).toEqual([]);
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("HTML: a tag over several lines, in a quote, and in a block with other tags", () => {
    const text = '> <div><img\n> class="x"\n>   SRC="Client%20A/_assets/photo.png"></div>\n';
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text.replace("Client%20A", "./Client%20B"));
    const inline = 'a <img\n  src="Client%20A/_assets/photo.png"> b\n';
    expect(rewrite(inline, "Projects/Index.md", RENAME)).toBe(inline.replace("Client%20A", "./Client%20B"));
  });

  test("external, absolute and same-page links", () => {
    const text =
      "[a](https://example.com/Client%20A.md) [b](/Client%20A.md) [c](//host/Client%20A.md) [d](mailto:a@b.c) [g](#Client%20A) [h](?Client) " +
      "<img src=\"https://x.y/Client%20A.png\"> [[https://x.y/Client A]] [[#Goals]] [[#^abc]]\n";
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
    expect(rewrite(text, "Projects/Index.md", DEEPER)).toBe(text);
  });

  test("a Markdown link string in a property and a wikilink without quotes", () => {
    const text = '---\nup: "[Client A](Client%20A.md)"\ndown: [[Client A]]\nmixed: "see [[Client A]]"\n---\n';
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("title: and order: aren't links, whatever they say", () => {
    const text = '---\ntitle: "[[Client A]]"\norder:\n  - "[[Client A]]"\n---\n';
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("cover: and icon: values that aren't paths", () => {
    for (const value of ["🚀", "star", "LiStar", "v1.2", "https://x.y/Client A/cover.jpg", "/Users/me/cover.jpg", "c:/x/cover.jpg", '"1️⃣"', "a/b"]) {
      const text = `---\nicon: ${value}\ncover: ${value}\n---\n`;
      expect(rewrite(text, "Projects/Client A.md", DEEPER), value).toBe(text);
    }
    // Lists, mappings and values over several lines are no paths either.
    const text = "---\ncover:\n  - Client A/_assets/cover.jpg\nicon:\n  path: Client A/_assets/cover.jpg\n---\n";
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
    const lines = "---\ncover: |-\n  Client A/_assets/x\n  y.jpg\n---\n";
    expect(rewrite(lines, "Projects/Index.md", RENAME)).toBe(lines);
  });

  test("a cover: that reads from the root (Obsidian Publish) isn't FORMAT's and stays", () => {
    const text = "---\ncover: attachments/shot.png\n---\n";
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
    expect(rewrite(text, "Projects/Client A.md", DEEPER)).toBe(text);
  });

  test("a missing cover: with an image extension is a path and follows the page", () => {
    expect(rewrite('---\ncover: "gone.jpg"\n---\n', "Top.md", [{ from: "Top.md", to: "Archive/Top.md" }])).toBe('---\ncover: "../gone.jpg"\n---\n');
    expect(rewrite("---\ncover: ../../gone.png\n---\n", "A/Top.md", [{ from: "A/Top.md", to: "Top.md" }], ["A/Top.md"])).toBe('---\ncover: "../gone.png"\n---\n');
  });

  test("frontmatter the app can't read is never written, and is reported only if it matters", () => {
    const bad = '---\nup: "[[Client A]]\ncover: x\n---\n[c](Client%20A.md)\n';
    expect(rewrite(bad, "Projects/Index.md", RENAME)).toBe(bad.replace("Client%20A", "./Client%20B"));
    const hugo = '+++\ntitle = "x"\n+++\n[c](Client%20A.md)\n';
    expect(rewrite(hugo, "Projects/Index.md", RENAME)).toBe(hugo.replace("Client%20A", "./Client%20B"));
  });

  test("a frontmatter edit that is refused leaves that key and says so", () => {
    const text = '---\nup: &x "[[Client A]]"\nother: *x\n---\n[c](Client%20A.md)\n';
    const out = rewritePage(text, "Projects/Index.md", planMoves(index, RENAME));
    expect(out.text).toBe(text.replace("Client%20A", "./Client%20B"));
    expect(out.notUpdated).toEqual([{ kind: "property", path: "Client A", reason: "unsupported" }]);
    const flow = '---\n{cover: "Client A/_assets/cover.jpg"}\n---\n';
    const refused = rewritePage(flow, "Projects/Index.md", planMoves(index, RENAME));
    expect(refused.text).toBe(flow);
    expect(refused.notUpdated).toEqual([{ kind: "cover", path: "Client A/_assets/cover.jpg", reason: "unsupported" }]);
  });
});

describe("every other byte stays", () => {
  test("BOM, frontmatter, CRLF, tabs and odd spacing", () => {
    const text =
      "\uFEFF---\r\ntitle: x\r\ncover: 'Client A/_assets/cover.jpg' # c\r\nup: \"[[Client A]]\"\r\n---\r\n\r\n#  Head  [A](Client%20A.md)   ##\r\n\r\n" +
      "-\t[A](  Client%20A.md  \t'single'  )\r\n>\t[A](\r\nClient%20A.md\r\n\"multi\r\nline\")\r\n\r\n" +
      "Text with *emphasis*, [[Client A]] and trailing spaces   \r\n[A](Client%20A.md)";
    const expected = text
      .replaceAll("Client%20A", "./Client%20B")
      .replace("'Client A/_assets/cover.jpg'", '"Client B/_assets/cover.jpg"')
      .replaceAll("[[Client A]]", "[[Client B]]");
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(expected);
  });

  test("the same string when nothing changes", () => {
    const text = "---\na: b\n---\n* x [t](../Top.md) [[Top]]\n";
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text);
  });

  test("only the destination changes inside containers indented with tabs and spaces", () => {
    const moves: Move[] = [{ from: "y.md", to: "z.md" }];
    const files = ["Index.md", "y.md"];
    const starts = ["", "> ", ">\t", "- ", "-\t", " -\t", "1.\t", "> -\t", ">\t-\t", "\t", " \t"];
    const continuations = ["", ">", "> ", ">\t", "  ", "\t", " \t", ">\t\t", "  \t", "> >\t"];
    let rewritten = 0;
    for (const start of starts) {
      for (const cont of continuations) {
        for (const src of [`${start}[x](\n${cont}y.md)\n`, `${start}x\n${cont}[x](y.md)\n`, `${start}[x]:\n${cont}y.md\n`]) {
          const out = rewrite(src, "Index.md", moves, files);
          // Rewritten in place, or (inside code) not at all.
          expect([src, src.replace("y.md", "./z.md")], JSON.stringify(src)).toContain(out);
          if (out !== src) rewritten++;
        }
      }
    }
    expect(rewritten).toBeGreaterThan(200);
  });

  test("wikilinks in every container keep what surrounds them", () => {
    const text = [
      "# Head [[Client A]]",
      "",
      "- item [[Client A]]",
      "  1. nested ![[Client A/_assets/photo.png]]",
      "- [ ] task [[Client A]]",
      "",
      "> quote [[Client A]]",
      "> > deeper [[Client A|x]]",
      "",
      "> [!card|blue]+ Card [[Client A]]",
      "> Body [[Client A]]",
      "",
      "| [[Client A\\|x]] | b |",
      "| --- | --- |",
      "| c | [[Client A]] |",
      "",
      "Note[^1], *em [[Client A]]*, ==mark [[Client A]]==, %%comment [[Client A]]%%.",
      "",
      "[^1]: In a footnote [[Client A]].",
      "",
    ].join("\n");
    expect(rewrite(text, "Projects/Index.md", RENAME)).toBe(text.replaceAll("[[Client A", "[[Client B").replace("![[Client A/", "![[Client B/"));
  });

  test("a wikilink is read before the Markdown around it, as the editor reads it", () => {
    expect(rewrite("[[Client A]](draft) ^[[Client A]]\n", "Projects/Index.md", RENAME)).toBe("[[Client B]](draft) ^[[Client A]]\n");
    // `[x]: y` defining the same label doesn't make it a Markdown link.
    expect(rewrite("[[Client A]]\n\n[Client A]: https://x.y\n", "Projects/Index.md", RENAME)).toBe("[[Client B]]\n\n[Client A]: https://x.y\n");
  });
});

describe("link text that equals the old title", () => {
  const TITLES = new Map([["Projects/Client A.md", { from: "Client A", to: "Client B" }]]);
  const plan = planMoves(index, RENAME, TITLES);
  const renamed = (text: string, on = "Projects/Index.md") => rewritePage(text, on, plan).text;

  test("a card, a link in a sentence, and a link to a heading", () => {
    expect(renamed("[Client A](Client%20A.md)\n")).toBe("[Client B](./Client%20B.md)\n");
    expect(renamed("See [Client A](Client%20A.md) now.\n")).toBe("See [Client B](./Client%20B.md) now.\n");
    expect(renamed("[Client A](Client%20A.md#Goals)\n")).toBe("[Client B](./Client%20B.md#Goals)\n");
  });

  test("other text stays", () => {
    expect(renamed("[The client](Client%20A.md)\n")).toBe("[The client](./Client%20B.md)\n");
    expect(renamed("[client a](Client%20A.md)\n")).toBe("[client a](./Client%20B.md)\n");
    expect(renamed("[**Client A**](Client%20A.md)\n")).toBe("[**Client A**](./Client%20B.md)\n");
    expect(renamed("[Client A](Top.md)\n")).toBe("[Client A](Top.md)\n");
    expect(renamed("[Client A](Client%20A/Brief.md)\n")).toBe("[Client A](./Client%20B/Brief.md)\n");
  });

  test("alt text and a wikilink's alias stay", () => {
    expect(renamed("![Client A](Client%20A/_assets/photo.png)\n")).toBe("![Client A](./Client%20B/_assets/photo.png)\n");
    expect(renamed("![Client A](Client%20A.md)\n")).toBe("![Client A](./Client%20B.md)\n");
    expect(renamed("[[Client A|Client A]]\n")).toBe("[[Client B|Client A]]\n");
  });

  test("a full reference: its text and its definition", () => {
    expect(renamed("[Client A][c]\n\n[c]: Client%20A.md\n")).toBe("[Client B][c]\n\n[c]: ./Client%20B.md\n");
    expect(renamed("[Client A][C]\n\n[ c ]: Client%20A.md\n[c]: Top.md\n")).toBe("[Client B][C]\n\n[ c ]: ./Client%20B.md\n[c]: Top.md\n");
    expect(renamed("[Client A][c]\n\n[c]: Top.md\n")).toBe("[Client A][c]\n\n[c]: Top.md\n");
  });

  test("a label that is its own reference keeps its text: changing it would break the link", () => {
    expect(renamed("[Client A][] [Client A]\n\n[Client A]: Client%20A.md\n")).toBe("[Client A][] [Client A]\n\n[Client A]: ./Client%20B.md\n");
  });

  test("the text is matched as Markdown reads it and written so that it reads back", () => {
    const titles = new Map([["Projects/Client A.md", { from: "R&D [old]", to: "Q1: *Plan* | [v2] $5 ==x== 100%% `a`" }]]);
    const out = rewritePage("[R&amp;D \\[old\\]](Client%20A.md)\n", "Projects/Index.md", planMoves(index, RENAME, titles)).text;
    expect(out).toBe("[Q1: \\*Plan\\* \\| \\[v2\\] \\$5 \\==x\\== 100\\%% \\`a\\`](./Client%20B.md)\n");
  });

  test("text with formatting is no plain text, even where its characters spell the title", () => {
    const titles = new Map([["Projects/Client A.md", { from: "R *x*", to: "New" }]]);
    const plan = planMoves(index, RENAME, titles);
    expect(rewritePage("[R *x*](Client%20A.md)\n", "Projects/Index.md", plan).text).toBe("[R *x*](./Client%20B.md)\n");
    expect(rewritePage("[R \\*x\\*](Client%20A.md)\n", "Projects/Index.md", plan).text).toBe("[New](./Client%20B.md)\n");
  });

  test("a title that starts with ^ isn't read as a footnote call", () => {
    const titles = new Map([["Projects/Client A.md", { from: "Client A", to: "^1" }]]);
    expect(rewritePage("[Client A](Client%20A.md)\n\n[^1]: A note.\n", "Projects/Index.md", planMoves(index, RENAME, titles)).text).toBe(
      "[\\^1](./Client%20B.md)\n\n[^1]: A note.\n",
    );
  });

  test("NFC-equal titles match", () => {
    const titles = new Map([["Projects/Client A.md", { from: "Йогурт", to: "Кефір" }]]);
    expect(rewritePage(`[${"Йогурт".normalize("NFD")}](Client%20A.md)\n`, "Projects/Index.md", planMoves(index, RENAME, titles)).text).toBe("[Кефір](./Client%20B.md)\n");
  });

  test("the text changes even when the link itself still works", () => {
    const titles = new Map([["Projects/Client A/Brief.md", { from: "Brief", to: "The Brief" }]]);
    expect(rewritePage("[Brief](Brief.md)\n", "Projects/Index.md", planMoves(index, [], titles)).text).toBe("[The Brief](Brief.md)\n");
  });
});

describe("findReferences", () => {
  test("each reference with its kind, what it reads as and where it is", () => {
    const text = [
      "---",
      'cover: "a b/c.jpg"',
      "icon: 🚀",
      'up: "[[Top|t]]"',
      "---",
      '[l](x%20y.md#f "t") ![i](<p q.png>) [[Wiki#h|a]] ![[e.png|9]] <img src="h.png"> [[#Here]]',
      "",
      "[d]: def.md",
      "",
    ].join("\n");
    const refs = findReferences(text);
    expect(refs.map(({ kind, syntax, path }) => [kind, syntax, path])).toEqual([
      ["link", "href", "x%20y.md"],
      ["image", "href", "p q.png"],
      ["wikilink", "wikilink", "Wiki"],
      ["embed", "wikilink", "e.png"],
      ["html", "href", "h.png"],
      ["wikilink", "wikilink", ""],
      ["definition", "href", "def.md"],
      ["property", "wikilink", "Top"],
      ["cover", "plain", "a b/c.jpg"],
      ["icon", "plain", "🚀"],
    ]);
    for (const ref of refs) {
      if (ref.range) expect(text.slice(ref.range.start, ref.range.end)).toBe(ref.raw);
    }
    expect(refs.map((ref) => ref.raw).slice(0, 7)).toEqual(["x%20y.md", "p q.png", "Wiki", "e.png", "h.png", "", "def.md"]);
    expect(refs.find((ref) => ref.kind === "property")?.key).toBe("up");
  });

  test("cover: and icon: in the wikilink form are wikilinks", () => {
    expect(findReferences('---\ncover: "[[c.jpg]]"\nicon: \'![[i.png|9]]\'\n---\n').map(({ kind, syntax, path }) => [kind, syntax, path])).toEqual([
      ["cover", "wikilink", "c.jpg"],
      ["icon", "wikilink", "i.png"],
    ]);
  });

  test("a page without any is quick and empty", () => {
    expect(findReferences("Just some text.\n\n- and a list\n")).toEqual([]);
    expect(findReferences("")).toEqual([]);
  });
});

describe("linksInto: what the delete warning asks", () => {
  const roots = ["Projects/Client A.md", "Projects/Client A"];
  const kinds = (text: string, on = "Top.md") => linksInto(text, on, index, roots).map((ref) => ref.kind);

  test("every form that resolves into the page or its folder", () => {
    expect(kinds("[c](Projects/Client%20A.md)\n")).toEqual(["link"]);
    expect(kinds("![p](Projects/Client%20A/_assets/photo.png)\n")).toEqual(["image"]);
    expect(kinds("[c][r]\n\n[r]: Projects/Client%20A/Brief.md\n")).toEqual(["definition"]);
    expect(kinds("[[Client A]] [[Brief#x|y]]\n")).toEqual(["wikilink", "wikilink"]);
    expect(kinds("![[photo.png|300]]\n")).toEqual(["embed"]);
    expect(kinds('<img src="Projects/Client%20A/_assets/photo.png">\n')).toEqual(["html"]);
    expect(kinds('---\nup: "[[Client A]]"\n---\n')).toEqual(["property"]);
    expect(kinds('---\ncover: "Projects/Client A/_assets/cover.jpg"\nicon: "[[photo.png]]"\n---\n')).toEqual(["icon", "cover"]);
    expect(kinds("[c](Client%20A.md) [b](Brief.md)\n", "Projects/Index.md")).toEqual(["link", "link"]);
  });

  test("anything else doesn't count", () => {
    expect(kinds("[t](Archive/Note.md) [[Top]] [g](Gone.md) [x](https://x.y/Projects/Client%20A.md)\n`[[Client A]]`\n")).toEqual([]);
    expect(kinds('---\ncover: "Client A/_assets/cover.jpg"\n---\n')).toEqual([]);
  });

  test("links from inside what goes along don't count", () => {
    expect(linksInto("[[Brief]] [b](Client%20A/Brief.md)\n", "Projects/Client A.md", index, roots)).toEqual([]);
    expect(linksInto("[[Client A]]\n", "Projects/Client A/Brief.md", index, roots)).toEqual([]);
  });

  test("a name both the page and another file have is ambiguous, so it doesn't count", () => {
    const ws = indexOfPaths(["A/Note.md", "B/Note.md", "Top.md"]);
    expect(linksInto("[[Note]]\n", "Top.md", ws, ["A/Note.md"])).toEqual([]);
    expect(linksInto("[[A/Note]]\n", "Top.md", ws, ["A/Note.md"]).map((ref) => ref.path)).toEqual(["A/Note"]);
  });

  test("a letter-case twin of what goes is another page (a case-sensitive disk)", () => {
    const ws = indexOfPaths(["Index.md", "Notes.md", "notes.md"]);
    expect(linksInto("[a](Notes.md) [b](notes.md)\n", "Index.md", ws, ["Notes.md"]).map((ref) => ref.path)).toEqual(["Notes.md"]);
  });

  test("subtree roots match as on disk", () => {
    expect(linksInto("[[client a]]\n", "Top.md", index, ["projects/client a.md"]).map((ref) => ref.kind)).toEqual(["wikilink"]);
  });
});

describe("pasteRewriter: references in source text to a heading on the page it came from", () => {
  const pasted = pasteRewriter(indexOfPaths(["My Page.md", "Target.md", "Sub/New.md"]), "My Page.md", "Sub/New.md");

  test.each<[string, string, string]>([
    ["an HTML link", '<a href="#Goals">x</a>', '<a href="../My%20Page.md#Goals">x</a>'],
    ["in single quotes", "<a href='#Goals'>x</a>", "<a href='../My%20Page.md#Goals'>x</a>"],
    ["written as a character reference", '<a href="&#35;Goals">x</a>', '<a href="../My%20Page.md&#35;Goals">x</a>'],
    ["a definition", "[a]: #Goals", "[a]: ../My%20Page.md#Goals"],
    ["a definition in angle brackets", "[a]: <#Goals>", "[a]: <../My%20Page.md#Goals>"],
    ["an inline footnote's link", "^[see [g](#Goals)]", "^[see [g](../My%20Page.md#Goals)]"],
    ["an inline footnote's wikilink", "^[see [[#Goals]]]", "^[see [[My Page#Goals]]]"],
    ["a wikilink alone", "[[#Goals|g]]", "[[My Page#Goals|g]]"],
    ["an embed", "![[#Goals]]", "![[My Page#Goals]]"],
    ["a block", "[[#^a1]]", "[[My Page#^a1]]"],
  ])("%s", (_, text, expected) => {
    expect(pasted.source(text)).toBe(expected);
  });

  test.each<[string, string]>([
    ["no heading", '<a href="">x</a>'],
    ["a query", '<a href="?a=1">x</a>'],
    ["a website", '<a href="https://example.com/#Goals">x</a>'],
    ["a link that isn't one", "see \\[g\\](#Goals)"],
    ["code", "`[g](#Goals)`"],
  ])("%s stays", (_, text) => {
    expect(pasted.source(text)).toBe(text);
  });

  test("other references go on being rewritten around them", () => {
    expect(pasted.source('<a href="Target.md">t</a> <a href="#G">g</a> <a href="Target.md#H">h</a>')).toBe('<a href="../Target.md">t</a> <a href="../My%20Page.md#G">g</a> <a href="../Target.md#H">h</a>');
  });

  test("a wikilink says the page's path when no other name finds it", () => {
    const twins = pasteRewriter(indexOfPaths(["A/P.md", "B/P.md", "C/New.md"]), "A/P.md", "C/New.md");
    expect(twins.source("^[see [[#Goals]]]")).toBe("^[see [[A/P#Goals]]]");
    // `Notes` from Archive/ is Archive/Notes.md, and from the root too reads that first.
    const beside = pasteRewriter(indexOfPaths(["Notes.md", "Archive/Notes.md", "Archive/Index.md"]), "Notes.md", "Archive/Index.md");
    expect(beside.source("[[#Goals]]")).toBe("[[../Notes#Goals]]");
    expect(beside.source("![[#Goals]]")).toBe("![[../Notes#Goals]]");
    expect(beside.source("[[#^a1|b]]")).toBe("[[../Notes#^a1|b]]");
    expect(beside.href("#Goals")).toBe("../Notes.md#Goals");
    // Each of `Notes` and `P/Notes` finds another page from Q/.
    const shadowed = pasteRewriter(indexOfPaths(["P/Notes.md", "Q/Notes.md", "Q/P/Notes.md", "Q/Index.md"]), "P/Notes.md", "Q/Index.md");
    expect(shadowed.source("[[#Goals]]")).toBe("[[../P/Notes#Goals]]");
  });

  test("a wikilink that would match at the root too says ./ (real Obsidian opens the root's)", () => {
    const pasted = pasteRewriter(indexOfPaths(["Notes.md", "Archive/Notes.md", "Archive/Index.md"]), "Archive/Notes.md", "Archive/Index.md");
    expect(pasted.source("[[#Goals]]")).toBe("[[./Notes#Goals]]");
  });

  test("a wikilink can't hold a name with #: it stays, and that is reported", () => {
    let told = 0;
    const pasted = pasteRewriter(indexOfPaths(["R#D.md", "C/New.md"]), "R#D.md", "C/New.md", () => told++);
    expect(pasted.source("^[see [[#Goals]]]")).toBe("^[see [[#Goals]]]");
    expect(pasted.source("![[#Goals]]")).toBe("![[#Goals]]");
    expect(told).toBe(2);
    // A Markdown link and HTML can hold it.
    expect(pasted.source('<a href="#Goals">x</a>')).toBe('<a href="../R%23D.md#Goals">x</a>');
    expect(pasted.href("#Goals")).toBe("../R%23D.md#Goals");
    expect(told).toBe(2);
  });

  test("so is a wikilink to another page, when it can't hold the path it needs from there", () => {
    let told = 0;
    const pasted = pasteRewriter(indexOfPaths(["R#D/Index.md", "R#D/Note.md", "A/Note.md", "C/New.md"]), "R#D/Index.md", "C/New.md", () => told++);
    expect(pasted.source("[[Note]]")).toBe("[[Note]]");
    expect(told).toBe(1);
    // One that needs no change is no problem.
    expect(pasted.source("[[A/Note]]")).toBe("[[A/Note]]");
    expect(told).toBe(1);
  });
});

// Gate review, 2026-12-22 (gate1-data-safety.md, finding 1); the operations on
// real files are in test/pageOps.test.ts.
describe("a path that reads as a URL the app doesn't know", () => {
  const files = ["Index.md", "Archive/x.md", "Q1:Q2/Other.md", "Q1:Q2/photo.png"];
  const deeper = [{ from: "Index.md", to: "Archive/Index.md" }];

  test.each([
    "[x](someapp:../../track)\n", // climbs out of the workspace, read as a path
    "---\ncover: someapp:pictures/1.png\nicon: 'x-app:../i.png'\n---\n",
  ])("stays as it was when nothing here has that name: %j", (text) => {
    expect(rewrite(text, "Index.md", deeper, files)).toBe(text);
  });

  test("is a path when a file here has that name", () => {
    expect(rewrite("[a](Q1:Q2/Other.md)\n", "Index.md", deeper, files)).toBe("[a](../Q1:Q2/Other.md)\n");
    expect(rewrite("---\ncover: Q1:Q2/photo.png\n---\n", "Index.md", deeper, files)).toBe('---\ncover: "../Q1:Q2/photo.png"\n---\n');
  });
});

// Gate review, 2026-12-22 (gate1-data-safety.md, finding 1): `href` kept such a
// link as it is, `source` took it for a relative path.
describe("pasteRewriter: another app's link in source text", () => {
  const pasted = pasteRewriter(indexOfPaths(["Deep/Index.md", "New.md"]), "Deep/Index.md", "New.md");

  test.each(['<a href="sms:+15551234567">text me</a>', "^[see [the song](spotify:track:6rq)]"])("%s stays as it was", (source) => {
    expect(pasted.source(source)).toBe(source);
  });
});

// FORMAT "Names that aren't portable": `?` is written bare, as Obsidian reads it,
// and read with the listing at hand.
describe("a ? in a destination", () => {
  const FILES_Q = ["Index.md", "What?.md", "What?/Sub.md", "photo.png", "Plan.md", "Deep/Index.md", "Deep/Other.md", "Archive/x.md"];
  const RENAMED = [
    { from: "What?.md", to: "What.md" },
    { from: "What?", to: "What" },
  ];
  const on = (text: string, moves: readonly Move[], page = "Index.md", files = FILES_Q) => rewrite(text, page, moves, files);

  test.each<[string, string, string]>([
    ["bare", "[a](What?.md)\n", "[a](./What.md)\n"],
    ["as the app writes it", "[a](./What?.md)\n", "[a](./What.md)\n"],
    ["with a heading", "[a](What?.md#Goals)\n", "[a](./What.md#Goals)\n"],
    ["with a query of its own", "[a](What?.md?v=2#x)\n", "[a](./What.md?v=2#x)\n"],
    ["`.md` left out", "[a](What?)\n", "[a](./What)\n"],
    ["%3F, as older versions wrote it", "[a](What%3F.md)\n", "[a](./What.md)\n"],
    ["escaped", "[a](What\\?.md)\n", "[a](./What.md)\n"],
    ["as a reference", "[a](What&#63;.md)\n", "[a](./What.md)\n"],
    ["in angle brackets", "[a](<What?.md>)\n", "[a](<./What.md>)\n"],
    ["an image in its folder", "![i](What?/Sub.md)\n", "![i](./What/Sub.md)\n"],
    ["a definition", "[a][r]\n\n[r]: What?.md\n", "[a][r]\n\n[r]: ./What.md\n"],
    ["HTML", '<a href="What?.md">x</a>\n', '<a href="./What.md">x</a>\n'],
    ["a wikilink", "[[What?]] [[What?/Sub|s]]\n", "[[What]] [[What/Sub|s]]\n"],
    ["a property", '---\nup: "[[What?]]"\n---\n', '---\nup: "[[What]]"\n---\n'],
    ["a plain path", '---\ncover: "What?/Sub.md"\n---\n', '---\ncover: "What/Sub.md"\n---\n'],
  ])("a rename of What?.md follows it: %s", (_, text, expected) => {
    expect(on(text, RENAMED)).toBe(expected);
  });

  test("onto a name with a ?: written bare, a wikilink and a plain path too", () => {
    const moves = [{ from: "Plan.md", to: "Why?.md" }];
    expect(on("[p](Plan.md) [q](Plan.md?x=1#y) [[Plan]]\n", moves)).toBe("[p](./Why?.md) [q](./Why?.md?x=1#y) [[Why?]]\n");
    const image = [{ from: "photo.png", to: "Who?/photo?.png" }];
    expect(on("![i](photo.png)\n", image)).toBe("![i](./Who?/photo?.png)\n");
    expect(on('---\ncover: "photo.png"\n---\n', image)).toBe('---\ncover: "Who?/photo?.png"\n---\n');
  });

  test("an escaped ? that names nothing starts a query too, written as it was", () => {
    const moves = [{ from: "Plan.md", to: "Archive/Plan.md" }];
    expect(on("[p](Plan.md\\?x=1) [q](Plan.md&#63;x=1)\n", moves)).toBe("[p](./Archive/Plan.md\\?x=1) [q](./Archive/Plan.md&#63;x=1)\n");
  });

  test("a rename in letter case only: its exact spelling follows", () => {
    const moves = [{ from: "What?.md", to: "what?.md" }];
    expect(on("[a](What?.md) [b](WHAT?.md)\n", moves)).toBe("[a](./what?.md) [b](WHAT?.md)\n");
  });

  test("a query stays where it is, on the new path", () => {
    expect(on("![i](photo.png?v=2#x) [p](Plan.md?a?b)\n", [{ from: "photo.png", to: "Archive/photo.png" }, { from: "Plan.md", to: "Archive/Plan.md" }])).toBe(
      "![i](./Archive/photo.png?v=2#x) [p](./Archive/Plan.md?a?b)\n",
    );
  });

  test("a link that still resolves keeps its form, spelling included", () => {
    const text = "[a](What?.md) [b](./What?.md) [c](What%3F.md) [d](What\\?.md) ![i](photo.png?v=2)\n";
    expect(on(text, [{ from: "Archive/x.md", to: "Archive/y.md" }])).toBe(text);
  });

  test("the page holding it moves: a name is worked out again, with its ? bare", () => {
    const moves = [{ from: "Index.md", to: "Archive/Index.md" }];
    expect(on("[a](What?.md) [b](What%3F.md#x) [c](What?.md?v=2) ![i](photo.png?v=2)\n", moves)).toBe(
      "[a](../What?.md) [b](../What?.md#x) [c](../What?.md?v=2) ![i](../photo.png?v=2)\n",
    );
    const down = [{ from: "Deep/Index.md", to: "Index2.md" }];
    expect(on("[a](../What?.md)\n", down, "Deep/Index.md")).toBe("[a](./What?.md)\n");
  });

  test("a query on a page without the ? isn't taken for a name after the rename", () => {
    // `What?.md` names the page before the rename; after it, a loose spelling
    // would read as a query on `What.md`, which no other program reads so.
    expect(on("[a](what?.md)\n", RENAMED)).toBe("[a](./What.md)\n");
  });

  test("next to a page without the ?: each link keeps its own target", () => {
    const files = ["Index.md", "What.md", "What?.md"];
    const moves = [{ from: "What?.md", to: "Archive/What?.md" }];
    expect(on("[a](What?.md) [b](What.md) [[What]]\n", moves, "Index.md", files)).toBe("[a](./Archive/What?.md) [b](What.md) [[What]]\n");
  });

  test("in HTML a ? stays bare too: real Obsidian shows that, and not %3F", () => {
    const moves = [{ from: "Index.md", to: "Archive/Index.md" }];
    expect(on('<img src="What%3F/Sub.md"> <a href=\'What?.md#x\'>w</a> <a href=What?.md>u</a>\n', moves)).toBe(
      '<img src="../What?/Sub.md"> <a href=\'../What?.md#x\'>w</a> <a href=../What?.md>u</a>\n',
    );
    // A query there is a query.
    expect(on('<img src="photo.png?v=2">\n', moves)).toBe('<img src="../photo.png?v=2">\n');
    const named = [{ from: "Plan.md", to: "Why?.md" }];
    expect(on('<a href="Plan.md?x=1">p</a>\n', named)).toBe('<a href="./Why?.md?x=1">p</a>\n');
  });

  test("a deleted page's name keeps its ?: the link follows a move of the page it's on", () => {
    const trashed = planMoves(indexOfPaths(["Index.md", "Archive/x.md"]), [{ from: "Index.md", to: "Archive/Index.md" }], new Map(), ["What?.md"]);
    expect(rewritePage("[a](What?.md#x)\n", "Index.md", trashed).text).toBe("[a](../What?.md#x)\n");
  });

  test("a link to a deleted page with a ? doesn't follow a live page without it", () => {
    const plan = planMoves(indexOfPaths(["Index.md", "What.md", "Archive/x.md"]), [{ from: "What.md", to: "Archive/What.md" }], new Map(), ["What?.md"]);
    expect(rewritePage("[a](What?.md) [b](What.md)\n", "Index.md", plan).text).toBe("[a](What?.md) [b](./Archive/What.md)\n");
  });

  test("a link to a page with a ? that the trash doesn't have either doesn't follow one without it", () => {
    const plan = planMoves(indexOfPaths(["Index.md", "What.md", "Archive/x.md"]), [{ from: "What.md", to: "Archive/What.md" }]);
    expect(rewritePage("[a](What?.md) [b](What.md) [c](What?v=2)\n", "Index.md", plan).text).toBe("[a](What?.md) [b](./Archive/What.md) [c](./Archive/What?v=2)\n");
  });

  test("deleting What.md doesn't count a link to What?.md, here or gone", () => {
    const paths = (text: string) => linksInto(text, "Index.md", indexOfPaths(["Index.md", "What.md"]), ["What.md"]).map((ref) => ref.path);
    expect(paths("[a](./What?.md) [b](What.md) [c](What?v=2)\n")).toEqual(["What.md", "What"]);
  });

  test("something missing moves with its ? where it stands, whichever way it is read", () => {
    const moves = [{ from: "Index.md", to: "Archive/Index.md" }];
    expect(on("[a](Gone?.md)\n", moves)).toBe("[a](../Gone?.md)\n");
  });

  test("findReferences has no listing: the first ? starts a query", () => {
    expect(findReferences("[a](What?.md#x)\n").map(({ path, raw }) => [path, raw])).toEqual([["What", "What"]]);
  });

  test("linksInto counts a link to a name with a ?, and what follows it stays off", () => {
    const ws = indexOfPaths(FILES_Q);
    const paths = (text: string) => linksInto(text, "Index.md", ws, ["What?.md", "What?"]).map((ref) => ref.path);
    expect(paths("[a](What?.md) [b](./What?.md#x) [c](What%3F.md) [d](What?.md?v=2) ![e](What?/Sub.md) [f](Plan.md?What?.md)\n")).toEqual([
      "What?.md",
      "./What?.md",
      "What%3F.md",
      "What?.md",
      "What?/Sub.md",
    ]);
  });

  describe("pasted into another page", () => {
    const ws = indexOfPaths(FILES_Q);
    const pasted = pasteRewriter(ws, "Deep/Index.md", "Index.md");

    test.each<[string, string, string]>([
      ["a name with a ?", "../What?.md", "./What?.md"],
      ["with a heading", "../What?.md#Goals", "./What?.md#Goals"],
      ["with a query of its own", "../What?.md?v=2", "./What?.md?v=2"],
      ["%3F", "../What%3F.md", "./What?.md"],
      ["a query on an image", "../photo.png?v=2", "./photo.png?v=2"],
    ])("%s", (_, href, expected) => {
      expect(pasted.href(href)).toBe(expected);
    });

    test("a link that still resolves keeps its form", () => {
      const beside = pasteRewriter(ws, "Index.md", "Plan.md");
      expect(beside.href("What?.md")).toBe("What?.md");
      expect(beside.href("What%3F.md")).toBe("What%3F.md");
      expect(beside.href("photo.png?v=2")).toBe("photo.png?v=2");
    });

    test("a shortest path keeps finding it by name, from anywhere", () => {
      const far = indexOfPaths([...FILES_Q, "Plans/Why?.md"]);
      expect(pasteRewriter(far, "Deep/Index.md", "Archive/New.md").href("Why?.md#x")).toBe("Why?.md#x");
    });

    test("in source text too", () => {
      expect(pasted.source("^[see [w](../What?.md#x)]")).toBe("^[see [w](./What?.md#x)]");
      expect(pasted.source('<a href="../What?.md">w</a>')).toBe('<a href="./What?.md">w</a>');
    });
  });
});

describe("beside a folder the app stays out of (.notebookignore)", () => {
  test("a longer path that settles a name never leads into it", () => {
    // `Code/` at the root is ignored: `Code/app/README.md` would open what is
    // in there, though it ends the wanted page's path too.
    const index = indexOfPaths(["Plan.md", "Work/Code/app/README.md", "Old/app/Guide.md"], ["Code"], ["Code"]);
    const plan = planMoves(index, [{ from: "Old/app/Guide.md", to: "Old/app/README.md" }]);
    expect(rewritePage("[r](app/README.md) [[app/README]]\n", "Plan.md", plan).text).toBe("[r](Work/Code/app/README.md) [[Work/Code/app/README]]\n");
  });

  test("links pasted from another page still lead into it", () => {
    const index = indexOfPaths(["Projects/Plan.md", "Archive/Old/Note.md"], ["Code"], ["Code"]);
    const pasted = pasteRewriter(index, "Projects/Plan.md", "Archive/Old/Note.md");
    expect(pasted.href("../Code/a.md#x")).toBe("../../Code/a.md#x");
    expect(pasted.href("Code/a.md")).toBe("Code/a.md");
    expect(pasted.source("[[../Code/a|b]]")).toBe("[[../../Code/a|b]]");
  });
});

// Review of 2026-12-22: a page of several megabytes. Work is counted, not timed.
describe("a big page", () => {
  const links = (n: number) => `<div>\n${'<a href="./Top.md">x</a>\n'.repeat(n)}</div>\n`;

  test("one HTML block with more links than a call takes arguments", () => {
    expect(findReferences(links(130_000))).toHaveLength(130_000);
  }, 120_000);

  test("one HTML block costs as much as it is long", () => {
    const [once, four] = [1000, 4000].map((n) => workOf(() => findReferences(links(n))).elements);
    expect(four / once).toBeLessThan(6);
  });

  test("changing all its links costs as much as it is long, on a move, a paste and with the folder added", () => {
    const page = (n: number) => "[t](./Top.md) [[#Goals]] <a href=\"#Goals\">g</a>\n\n".repeat(n);
    const changes: Record<string, (n: number) => string> = {
      move: (n) => rewritePage(page(n), "Projects.md", planMoves(index, [{ from: "Top.md", to: "Archive/Top.md" }])).text,
      paste: (n) => pasteRewriter(index, "Projects.md", "Archive/Note.md").source(page(n)),
      folder: (n) => replacePaths(page(n), new Map(Array.from({ length: n }, (_, i) => [3 * i, "./Archive/Top.md"]))).text,
    };
    for (const [name, change] of Object.entries(changes)) {
      const [once, four] = [200, 800].map((n) => workOf(() => expect(change(n)).not.toBe(page(n))).characters);
      expect(four / once, name).toBeLessThan(6);
    }
  });

  test("edits side by side, and one that only adds, land where they belong", () => {
    const text = "[[Top]][[Top]] [t](Top.md)[t](Top.md)\n";
    expect(rewrite(text, "Projects.md", [{ from: "Top.md", to: "Archive/New.md" }])).toBe("[[New]][[New]] [t](./Archive/New.md)[t](./Archive/New.md)\n");
    expect(pasteRewriter(index, "Projects.md", "Top.md").source("[[#a]][[#b]]")).toBe("[[Projects#a]][[Projects#b]]");
  });
});
