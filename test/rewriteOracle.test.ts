// The link rewriter judged by the independent oracle (gap 20). A whole
// workspace goes through a rename or move in memory, every page rewritten by
// linkRewrite.ts and then the files moved, and the oracle (test/linkOracle.ts,
// which shares no code with the app's link code) must see every reference mean
// what it meant before: same verdict, same target once moved, still relative
// where it was. Page operations get the same check on real files.
//
// Where the two disagree, the fixture leaves the case out (each is an open
// question for real Obsidian, HANDOFF.md): `src`/`href` the oracle reads as a
// browser does, relative or `/` from the root, the app also from the root and
// by name; `%23` and the other characters decodeURI leaves encoded, which the
// app writes only for names made by other programs.
//
// A bare path that finds one file next to the page and another from the root was
// such a question until real Obsidian answered it (HANDOFF.md, "What real Obsidian
// does"): it opens the root's. So the oracle's `ambiguous` there is a link that
// opens another page, and a rename or move must not make one.

import { describe, expect, test } from "vitest";
import { indexOfPaths } from "../src/lib/linkResolver.ts";
import { mapPath, movesForPage, pasteRewriter, planMoves, rewritePage, type Move, type TitleChange } from "../src/lib/linkRewrite.ts";
import { brokenReferences, diffVerdicts, scanWorkspace, workspaceOf, type Moves } from "./linkOracle.ts";
import { LINK_WORKSPACE as WORKSPACE } from "./linkWorkspace.ts";

type Files = Record<string, string>;

/** The workspace after `moves`: every page rewritten, then every file moved. */
export function moveInMemory(files: Files, moves: readonly Move[], titles: ReadonlyMap<string, TitleChange> = new Map()): Files {
  const plan = planMoves(indexOfPaths(Object.keys(files)), moves, titles);
  const out: Files = {};
  for (const [path, text] of Object.entries(files)) {
    out[mapPath(path, moves)] = /\.md$/i.test(path) ? rewritePage(text, path, plan).text : text;
  }
  return out;
}

const asRecord = (moves: readonly Move[]): Moves => Object.fromEntries(moves.map((m) => [m.from, m.to]));


/** Markdown links, images, definitions, HTML and plain paths still spelling
 * `Client A` after a rename in letter case only: the oracle folds letter
 * case (as the Mac's disk does), so it can't see them, but a case-sensitive
 * disk, GitHub and VS Code can. Wikilinks match ignoring case anyway. */
const staleCase = (refs: readonly { kind: string; written: string }[]) =>
  refs.filter((r) => !["wikilink", "embed", "frontmatterLink"].includes(r.kind) && /Client( |%20)A/.test(r.written)).map((r) => r.written);

const index = indexOfPaths(Object.keys(WORKSPACE));
const page = (from: string, to: string) => movesForPage(index, from, to);

const OPERATIONS: { name: string; moves: Move[]; titles?: Map<string, TitleChange> }[] = [
  {
    name: "rename a page with a folder",
    moves: page("Projects/Client A.md", "Projects/Client B.md"),
    titles: new Map([["Projects/Client A.md", { from: "Client A", to: "Client B" }]]),
  },
  { name: "move it at the same depth", moves: page("Projects/Client A.md", "Archive/Client A.md") },
  { name: "move it deeper", moves: page("Projects/Client A.md", "Archive/2024/Client A.md") },
  { name: "move it to the root", moves: page("Projects/Client A.md", "Client A.md") },
  {
    name: "rename a subpage",
    moves: page("Projects/Client A/Brief.md", "Projects/Client A/Plan.md"),
    titles: new Map([["Projects/Client A/Brief.md", { from: "Brief", to: "Plan" }]]),
  },
  { name: "move a page without a folder into a folder that has pages", moves: page("Top.md", "Projects/Top.md") },
  { name: "move a page and its folder under another", moves: page("Archive.md", "Projects/Archive.md") },
  { name: "rename a page named in Cyrillic", moves: page("Нотатки.md", "Мої нотатки (нові).md") },
  { name: "rename in letter case only", moves: page("Projects/Client A.md", "Projects/client a.md") },
];

describe("the rewriter, judged by the oracle", () => {
  const before = scanWorkspace(workspaceOf(WORKSPACE));

  // One link climbs out of the workspace on purpose.
  const broken = (refs: typeof before) => brokenReferences(refs).filter((r) => r.target !== "../Specs/spec.md");

  test("a rename to a name with & , + = @ $ ; leaves links Obsidian can follow", () => {
    const files = { "Old.md": "x\n", "Index.md": "[o](Old.md) ![p](Old/a.png)\n", "Old/a.png": "png" };
    const name = "Q&A, part 2 + a=b @c $5;";
    const moves = [
      { from: "Old.md", to: `${name}.md` },
      { from: "Old", to: name },
    ];
    const after = moveInMemory(files, moves);
    expect(after["Index.md"]).toBe("[o](./Q&A,%20part%202%20+%20a=b%20@c%20$5;.md) ![p](./Q&A,%20part%202%20+%20a=b%20@c%20$5;/a.png)\n");
    expect(brokenReferences(scanWorkspace(workspaceOf(after)))).toEqual([]);
  });

  test("the workspace starts with every reference working, in every form", () => {
    expect(broken(before)).toEqual([]);
    expect(new Set(before.map((r) => `${r.kind} ${r.reach}`))).toEqual(
      new Set([
        "markdownLink relative",
        "markdownLink root",
        "markdownLink shorter",
        "markdownImage relative",
        "markdownImage root",
        "definition relative",
        "wikilink relative",
        "wikilink root",
        "wikilink shorter",
        "embed shorter",
        "embed root",
        "htmlAttribute relative",
        "frontmatterPath relative",
        "frontmatterLink shorter",
        "markdownLink null",
      ]),
    );
  });

  for (const operation of OPERATIONS) {
    test(operation.name, () => {
      const moved = moveInMemory(WORKSPACE, operation.moves, operation.titles);
      const after = scanWorkspace(workspaceOf(moved));
      expect(broken(after)).toEqual([]);
      expect(diffVerdicts(before, after, asRecord(operation.moves))).toEqual([]);
      if (operation.name === "rename in letter case only") {
        expect(staleCase(before).length).toBeGreaterThan(5);
        expect(staleCase(after)).toEqual([]);
      }
    });
  }
});

describe("a rename or move that lands a name at the root, judged by the oracle", () => {
  const CASES: { name: string; files: Files; moves: Move[]; expected: Record<string, string> }[] = [
    {
      name: "renamed next to the page, to a name the root has",
      files: {
        "Brief.md": "root\n",
        "Projects.md": "",
        "Projects/Old.md": "near\n",
        "Projects/Index.md": '---\nup: "[[Old]]"\n---\n[[Old]] [[Old#h|al]] ![[Old.md]] [b](Old.md)\n',
      },
      moves: [{ from: "Projects/Old.md", to: "Projects/Brief.md" }],
      expected: { "Projects/Index.md": '---\nup: "[[./Brief]]"\n---\n[[./Brief]] [[./Brief#h|al]] ![[./Brief.md]] [b](./Brief.md)\n' },
    },
    {
      name: "a page renamed at the root, to the name of one next to the link",
      files: { "Old.md": "root\n", "Projects.md": "", "Projects/Brief.md": "near\n", "Projects/Index.md": "[b](Brief.md) [[Brief]]\n" },
      moves: [{ from: "Old.md", to: "Brief.md" }],
      expected: { "Projects/Index.md": "[b](./Brief.md) [[./Brief]]\n" },
    },
    {
      name: "a page moved to the top level",
      files: { "Archive/Brief.md": "moved\n", "Projects.md": "", "Projects/Brief.md": "near\n", "Projects/Index.md": "[b](Brief.md) [[Brief]]\n" },
      moves: [{ from: "Archive/Brief.md", to: "Brief.md" }],
      expected: { "Projects/Index.md": "[b](./Brief.md) [[./Brief]]\n" },
    },
  ];

  test.each(CASES)("$name", ({ files, moves, expected }) => {
    const before = scanWorkspace(workspaceOf(files));
    const moved = moveInMemory(files, moves);
    expect(moved).toMatchObject(expected);
    const after = scanWorkspace(workspaceOf(moved));
    expect(brokenReferences(after)).toEqual([]);
    expect(diffVerdicts(before, after, asRecord(moves))).toEqual([]);
  });
});

// FORMAT "Links": a link in pasted text that must change is written as the app
// writes links. The oracle says whether Obsidian opens what comes out.
describe("a pasted link that had to change, judged by the oracle", () => {
  // [a name, as a link's path spells it]
  const NAMES: [string, string][] = [
    ["R&D", "R&D"],
    ["Q1:Q2", "Q1:Q2"],
    ["What?", "What?"],
    ["50% off", "50%25%20off"],
    ["Київ", "Київ"],
    ["Мій план (2)", "Мій%20план%20%282%29"],
    ["My Page", "My%20Page"],
    ["a=b;c,d+e@f$g", "a=b;c,d+e@f$g"],
    ["Q&A: what? 100% (Київ)", "Q&A:%20what?%20100%25%20%28Київ%29"],
  ];

  /** From the page at `from` to the page at `to`, a link to `target` written
   * `href`: what it becomes, and what the oracle says of it there. */
  function paste(target: string, href: string, from: string, to: string) {
    const files = { [target]: "target\n", [from]: "from\n", [to]: "to\n" };
    const pasted = pasteRewriter(indexOfPaths(Object.keys(files)), from, to).href(href);
    const refs = scanWorkspace(workspaceOf({ ...files, [to]: `[x](${pasted})\n` }));
    return { pasted, verdict: refs.find((r) => r.source === to)! };
  }

  describe.each(NAMES)("%s", (name, spelled) => {
    test("out of a folder, to the top level: ./", () => {
      const { pasted, verdict } = paste(`${name}.md`, `../${spelled}.md`, "Source/From.md", "To.md");
      expect(pasted).toBe(`./${spelled}.md`);
      expect(verdict).toMatchObject({ verdict: "ok", target: `${name}.md`, reach: "relative" });
    });

    test("into a deeper folder: ../", () => {
      const { pasted, verdict } = paste(`${name}.md`, `./${spelled}.md`, "From.md", "Other/Deep/To.md");
      expect(pasted).toBe(`../../${spelled}.md`);
      expect(verdict).toMatchObject({ verdict: "ok", target: `${name}.md`, reach: "relative" });
    });

    test("to a page under a folder of that name", () => {
      const { pasted, verdict } = paste(`${name}/Sub.md`, `../${spelled}/Sub.md`, "Source/From.md", "To.md");
      expect(pasted).toBe(`./${spelled}/Sub.md`);
      expect(verdict).toMatchObject({ verdict: "ok", target: `${name}/Sub.md`, reach: "relative" });
    });

    test("with a heading", () => {
      const { pasted, verdict } = paste(`${name}.md`, `../${spelled}.md#Goals`, "Source/From.md", "To.md");
      expect(pasted).toBe(`./${spelled}.md#Goals`);
      expect(verdict).toMatchObject({ verdict: "ok", target: `${name}.md`, suffix: "#Goals" });
    });
  });

  test("a heading on the page it came from gets that page's path", () => {
    for (const [name, spelled] of NAMES) {
      const files = { [`Plans/${name}.md`]: "from\n", "Plans/To.md": "to\n" };
      const pasted = pasteRewriter(indexOfPaths(Object.keys(files)), `Plans/${name}.md`, "Plans/To.md").href("#Goals");
      expect(pasted).toBe(`./${spelled}.md#Goals`);
      const refs = scanWorkspace(workspaceOf({ ...files, "Plans/To.md": `[x](${pasted})\n` }));
      expect(refs.find((r) => r.source === "Plans/To.md")).toMatchObject({ verdict: "ok", target: `Plans/${name}.md` });
    }
  });

  // FORMAT "Names that aren't portable": `#` can't be written so that Obsidian
  // opens it, and nothing can there. The rest of the app reads it (a click, a
  // browser), so it is still the one way to write it.
  test("a # is %23, which Obsidian can't open: the oracle says so, and why", () => {
    const { pasted, verdict } = paste("W#1.md", "../W%231.md", "Source/From.md", "To.md");
    expect(pasted).toBe("./W%231.md");
    expect(verdict).toMatchObject({ verdict: "missing" });
    expect(verdict.hint).toContain("W#1.md");
  });
});

// Review of 2026-12-22: a page over 64 KB is read for its links in pieces
// (src/lib/markdownEvents.ts). Here four pages are that long, so that each kind
// of reference comes many times, in blocks and in one long paragraph, near a cut
// and far from one.
describe("pages of seventy thousand characters, judged by the oracle", () => {
  const LONG = 70_000;
  const PAGES = ["Index.md", "Projects/Client A.md", "Projects/Client A/Brief.md", "Projects/Other.md"];
  // (With a link over three lines, which a cut between them would lose.)
  const FILLER = "A line of ordinary text (`code`, *some* emphasis and $5 in it), and [a link\nover some\nlines](Projects/Client%20A.md).\n";
  /** `text` with its body over and over: right below itself, so that a page of
   * plain lines is one paragraph, or with a blank line between. */
  const long = (text: string, between: string) => {
    const body = /^---\n[\s\S]*?\n---\n/.exec(text)?.[0].length ?? 0;
    // (Right below a table, the text's lines would be rows of it.)
    const once = text.slice(body) + (text.endsWith("|\n") ? "\n" : between) + FILLER + between;
    return text.slice(0, body) + once.repeat(Math.ceil(LONG / once.length));
  };
  const longer = (between: string) => Object.fromEntries(Object.entries(WORKSPACE).map(([path, text]) => [path, PAGES.includes(path) ? long(text, between) : text]));

  describe.each([
    ["in blocks", "\n"],
    ["in long paragraphs", ""],
  ])("%s", (_, between) => {
    const files = longer(between);
    const before = scanWorkspace(workspaceOf(files));
    const wrong = (refs: typeof before) => brokenReferences(refs).filter((r) => r.target !== "../Specs/spec.md");

    test("the oracle sees the references, all working", () => {
      expect(before.length).toBeGreaterThan(1500);
      expect(wrong(before)).toEqual([]);
    });

    for (const operation of OPERATIONS.filter(({ name }) => ["rename a page with a folder", "move it deeper"].includes(name))) {
      test(operation.name, () => {
        const after = scanWorkspace(workspaceOf(moveInMemory(files, operation.moves, operation.titles)));
        expect(wrong(after)).toEqual([]);
        expect(diffVerdicts(before, after, asRecord(operation.moves))).toEqual([]);
      });
    }
  });
}, 300_000);
