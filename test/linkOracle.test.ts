// Self-tests for the link oracle, all hand-written from FORMAT.md and Obsidian's
// behavior (see the top of linkOracle.ts). Nothing here calls the app's code.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { brokenReferences, changesOutside, diffVerdicts, scanWorkspace, workspaceOf } from "./linkOracle.ts";
import type { Moves, Reference, ReferenceKind, Verdict, Workspace } from "./linkOracle.ts";
import { readTree, writeTree } from "./workspaceTree.ts";
import type { Node } from "./workspaceTree.ts";

type Files = Record<string, string | Buffer | null>;

/** The references in `text`, placed at `at`, next to `others`. */
function scan(text: string, others: Files = {}, at = "Page.md"): Reference[] {
  return scanWorkspace(workspaceOf({ [at]: text, ...others })).filter((r) => r.source === at);
}

function single(text: string, others: Files = {}, at = "Page.md"): Reference {
  const references = scan(text, others, at);
  expect(references.map((r) => r.written)).toHaveLength(1);
  return references[0];
}

const verdictOf = (text: string, others: Files = {}, at = "Page.md") => {
  const { verdict, target } = single(text, others, at);
  return [verdict, target];
};

const kinds = (references: Reference[]) => references.map((r) => [r.kind, r.written]);

describe("Markdown links, images and definitions", () => {
  test("a relative link names the file next to the page", () => {
    expect(single("[a](Brief.md)\n", { "Brief.md": "" })).toMatchObject({
      source: "Page.md",
      line: 1,
      kind: "markdownLink",
      written: "Brief.md",
      suffix: "",
      verdict: "ok",
      target: "Brief.md",
      candidates: [],
    });
  });

  test.each([
    ["%20", "[a](Client%20A/Brief.md)", "Client A/Brief.md"],
    ["encoded Cyrillic", "[a](%D0%9A%D0%BB%D1%96%D1%94%D0%BD%D1%82.md)", "Клієнт.md"],
    ["raw Cyrillic", "[a](Клієнт.md)", "Клієнт.md"],
    ["%28 %29 %25", "[a](R%28D%29%25.md)", "R(D)%.md"],
    ["angle brackets with spaces", "[a](<Client A/Brief.md>)", "Client A/Brief.md"],
    ["angle brackets with %20", "[a](<Client%20A/Brief.md>)", "Client A/Brief.md"],
    ["a double-quoted title", '[a](Brief.md "A title")', "Brief.md"],
    ["a single-quoted title", "[a](Brief.md 'A title')", "Brief.md"],
    ["a title in parentheses", "[a](Brief.md (A title))", "Brief.md"],
    ["a title after angle brackets", '[a](<Client A/Brief.md> "T")', "Client A/Brief.md"],
    ["a ./ prefix", "[a](./Brief.md)", "Brief.md"],
    ["balanced parentheses", "[a](x(1).md)", "x(1).md"],
    ["escaped parentheses", "[a](y\\(1\\).md)", "y(1).md"],
    ["a raw &", "[a](R&D.md)", "R&D.md"],
    ["a character reference", "[a](R&amp;D.md)", "R&D.md"],
    ["an image", "![alt](photo.png)", "photo.png"],
    ["an image with a width", "![photo|300](photo.png)", "photo.png"],
    ["no .md written", "[a](Brief)", "Brief.md"],
    ["another letter case", "[a](BRIEF.MD)", "Brief.md"],
  ])("%s", (_name, text, target) => {
    const others = {
      "Brief.md": "",
      "Client A/Brief.md": "",
      "Клієнт.md": "",
      "R(D)%.md": "",
      "x(1).md": "",
      "y(1).md": "",
      "R&D.md": "",
      "photo.png": "",
    };
    expect(verdictOf(`${text}\n`, others)).toEqual(["ok", target]);
  });

  test("../ climbs from the page's folder", () => {
    expect(verdictOf("[a](../Up.md)\n", { "Up.md": "" }, "Sub/Page.md")).toEqual(["ok", "Up.md"]);
  });

  test("an image is its own kind", () => {
    expect(single("![a](x.png)\n", { "x.png": "" }).kind).toBe("markdownImage");
  });

  test("the anchor stays out of the path and is kept as the suffix", () => {
    expect(single("[a](Brief.md#Goals)\n", { "Brief.md": "" })).toMatchObject({ verdict: "ok", target: "Brief.md", suffix: "#Goals" });
  });

  test("a link to an anchor alone names the page itself", () => {
    expect(single("[a](#Goals)\n")).toMatchObject({ verdict: "ok", target: "Page.md", suffix: "#Goals" });
  });

  test("Obsidian leaves %26 encoded, so it can't reach R&D.md: missing, with the reason", () => {
    const reference = single("[a](R%26D.md)\n", { "R&D.md": "" });
    expect(reference).toMatchObject({ verdict: "missing", target: null });
    expect(reference.hint).toContain("decodeURI");
    expect(reference.hint).toContain("R&D.md");
  });

  test("%23 stays part of the name and starts no anchor; only a file named so matches", () => {
    expect(single("[a](C%23.md)\n", { "C%23.md": "" })).toMatchObject({ verdict: "ok", target: "C%23.md", suffix: "" });
  });

  test("a ? is an ordinary character in a path", () => {
    expect(single("[a](x.png?v=2)\n", { "x.png": "" })).toMatchObject({ verdict: "missing" });
  });

  test("a bad percent sequence is read as written", () => {
    expect(verdictOf("[a](100%.md)\n", { "100%.md": "" })).toEqual(["ok", "100%.md"]);
  });

  test("a link inside a link's text counts too", () => {
    const references = scan("[![alt](a.png)](b.md)\n", { "a.png": "", "b.md": "" });
    expect(kinds(references)).toEqual([
      ["markdownLink", "b.md"],
      ["markdownImage", "a.png"],
    ]);
  });

  test("a title is no text: a wikilink in it doesn't count", () => {
    expect(kinds(scan('[a](b.md "[[c]]")\n'))).toEqual([["markdownLink", "b.md"]]);
  });

  test("brackets in the link text don't end it", () => {
    expect(single("[a [b] c](Brief.md)\n", { "Brief.md": "" }).written).toBe("Brief.md");
  });

  test("a code span in the link text can hold a bracket", () => {
    expect(single("[a `]` c](Brief.md)\n", { "Brief.md": "" }).written).toBe("Brief.md");
  });

  test("an escaped bracket in the link text doesn't end it", () => {
    expect(single("[a \\] c](Brief.md)\n", { "Brief.md": "" }).written).toBe("Brief.md");
  });

  test("a link split over two lines of a paragraph", () => {
    expect(single("[two\nlines](Brief.md)\n", { "Brief.md": "" }).line).toBe(1);
  });

  test("a space in a plain destination is no link, as in CommonMark", () => {
    expect(scan("[a](Client A/Brief.md)\n", { "Client A/Brief.md": "" })).toEqual([]);
  });

  test("an empty destination is no reference", () => {
    expect(scan("[a]() ![b]() [c](<>)\n")).toEqual([]);
  });

  test.each([
    ["[a](https://example.com/x.md)"],
    ["![a](https://example.com/x.png)"],
    ["[a](mailto:me@example.com)"],
    ["[a](obsidian://open?vault=x)"],
    ["![a](data:image/png;base64,AAAA)"],
  ])("%s is external", (text) => {
    expect(single(`${text}\n`)).toMatchObject({ verdict: "external", target: null });
  });

  test("a colon in the first segment reads as a URL to Obsidian, so a page named so is broken without ./", () => {
    const bare = single("[q](Q1:Q2.md)\n", { "Q1:Q2.md": "" });
    expect(bare).toMatchObject({ verdict: "missing", target: null });
    expect(bare.hint).toContain("./Q1:Q2.md");
    expect(verdictOf("[q](./Q1:Q2.md)\n", { "Q1:Q2.md": "" })).toEqual(["ok", "Q1:Q2.md"]);
  });

  test("%3A doesn't rescue such a page: decodeURI leaves it encoded", () => {
    expect(single("[q](Q1%3AQ2.md)\n", { "Q1:Q2.md": "" })).toMatchObject({ verdict: "missing" });
  });

  describe("reference definitions", () => {
    test("a definition is found, used or not, and its uses aren't counted again", () => {
      const text = "[one][a] and ![two][b]\n\n[a]: Brief.md\n[b]: <Client A/x.png> 'T'\n[unused]: Client%20A/Brief.md \"T\"\n";
      const references = scan(text, { "Brief.md": "", "Client A/x.png": "", "Client A/Brief.md": "" });
      expect(references.map((r) => [r.kind, r.written, r.verdict, r.target])).toEqual([
        ["definition", "Brief.md", "ok", "Brief.md"],
        ["definition", "Client A/x.png", "ok", "Client A/x.png"],
        ["definition", "Client%20A/Brief.md", "ok", "Client A/Brief.md"],
      ]);
    });

    test("a stale definition is missing", () => {
      expect(single("[a]: Gone.md\n").verdict).toBe("missing");
    });

    test("a destination on the next line, inside a quote", () => {
      expect(single("> [a]:\n> Brief.md\n", { "Brief.md": "" }).written).toBe("Brief.md");
    });

    test("a line after text in a paragraph is no definition", () => {
      expect(scan("Some text\n[a]: Gone.md\n")).toEqual([]);
    });

    test("a footnote is no definition; a wikilink in its text counts", () => {
      expect(scan("[^1]: Gone.md\n")).toEqual([]);
      expect(kinds(scan("[^1]: see [[Brief]] there\n", { "Brief.md": "" }))).toEqual([["wikilink", "Brief"]]);
    });
  });
});

describe("wikilinks and embeds", () => {
  const brief = { "Brief.md": "" };

  test.each([
    ["[[Brief]]", "wikilink", "Brief", ""],
    ["![[Brief]]", "embed", "Brief", ""],
    ["[[Brief#Goals]]", "wikilink", "Brief#Goals", "#Goals"],
    ["[[Brief#^a1b2c3]]", "wikilink", "Brief#^a1b2c3", "#^a1b2c3"],
    ["[[Brief|the brief]]", "wikilink", "Brief|the brief", "|the brief"],
    ["[[Brief#Goals|the goals]]", "wikilink", "Brief#Goals|the goals", "#Goals|the goals"],
    ["![[Brief#Goals]]", "embed", "Brief#Goals", "#Goals"],
    ["[[Brief.md]]", "wikilink", "Brief.md", ""],
    ["[[ Brief ]]", "wikilink", " Brief ", ""],
    ["[[Brief | b]]", "wikilink", "Brief | b", "| b"],
    ["[[Brief\u00A0]]", "wikilink", "Brief\u00A0", ""],
    ["[[brief]]", "wikilink", "brief", ""],
  ])("%s", (text, kind, written, suffix) => {
    expect(single(`${text}\n`, brief)).toMatchObject({ kind, written, suffix, verdict: "ok", target: "Brief.md" });
  });

  test("\\| in a table cell separates the alias, and the suffix keeps the backslash", () => {
    const row = "| a | b |\n|---|---|\n| [[Brief\\|the brief]] | ![[photo.png\\|300]] |\n";
    expect(scan(row, { ...brief, "photo.png": "" }).map((r) => [r.kind, r.suffix, r.verdict, r.target])).toEqual([
      ["wikilink", "\\|the brief", "ok", "Brief.md"],
      ["embed", "\\|300", "ok", "photo.png"],
    ]);
  });

  test("a heading before \\|", () => {
    expect(single("[[Brief#Goals\\|g]]\n", brief)).toMatchObject({ target: "Brief.md", suffix: "#Goals\\|g" });
  });

  test("a same-page heading or block names the page itself", () => {
    expect(verdictOf("[[#Goals]]\n")).toEqual(["ok", "Page.md"]);
    expect(verdictOf("[[#^a1b2c3|that]]\n")).toEqual(["ok", "Page.md"]);
  });

  test("an embed of an image with a width", () => {
    expect(single("![[photo.png|300]]\n", { "photo.png": "" })).toMatchObject({ kind: "embed", suffix: "|300", target: "photo.png" });
  });

  test("^ means nothing without #", () => {
    expect(single("[[Brief^abc]]\n", brief).verdict).toBe("missing");
  });

  test("single brackets are allowed inside, as in Obsidian", () => {
    expect(single("[[a]b]]\n", { "a]b.md": "" }).target).toBe("a]b.md");
  });

  test("another [[ gives the first one up", () => {
    expect(single("[[a [[Brief]]\n", brief).written).toBe("Brief");
  });

  test("an empty one is no reference, and a wikilink can't span lines", () => {
    expect(scan("[[]] [[ ]]\n\n[[Brief\nx]]\n", brief)).toEqual([]);
  });

  test("it's read before a Markdown link", () => {
    expect(kinds(scan("[[Brief]](other.md)\n", brief))).toEqual([["wikilink", "Brief"]]);
  });

  test("a Markdown link around a wikilink is both", () => {
    expect(kinds(scan("[a [[Brief]] b](other.md)\n", brief))).toEqual([
      ["markdownLink", "other.md"],
      ["wikilink", "Brief"],
    ]);
  });

  test("an escaped ! leaves a wikilink", () => {
    expect(single("\\![[Brief]]\n", brief).kind).toBe("wikilink");
  });

  test("any file type can be named", () => {
    expect(verdictOf("[[report.pdf]]\n", { "report.pdf": "" })).toEqual(["ok", "report.pdf"]);
  });

  test("a name with a dot is tried as written, then with .md", () => {
    expect(verdictOf("[[notes.v2]]\n", { "notes.v2.md": "" })).toEqual(["ok", "notes.v2.md"]);
    expect(verdictOf("[[notes.v2]]\n", { "notes.v2": "", "notes.v2.md": "" })).toEqual(["ok", "notes.v2"]);
  });

  test("a name without a dot is tried only with .md", () => {
    expect(single("![[photo]]\n", { "photo.png": "" }).verdict).toBe("missing");
    expect(single("[[LICENSE]]\n", { LICENSE: "" }).verdict).toBe("missing");
  });

  test("a wikilink can't name a folder", () => {
    expect(single("[[Projects]]\n", { "Projects/Brief.md": "" }).verdict).toBe("missing");
  });
});

describe("Obsidian's resolution", () => {
  test.each<[string, string, string, Files, Verdict, string | null]>([
    ["next to the page", "[[Brief]]", "Projects/Page.md", { "Projects/Brief.md": "" }, "ok", "Projects/Brief.md"],
    ["below the page", "[[Client A/Brief]]", "Projects/Page.md", { "Projects/Client A/Brief.md": "" }, "ok", "Projects/Client A/Brief.md"],
    ["from the root", "[[Top/Brief]]", "Projects/Page.md", { "Top/Brief.md": "" }, "ok", "Top/Brief.md"],
    ["a root-level name", "[[Brief]]", "Projects/Page.md", { "Brief.md": "" }, "ok", "Brief.md"],
    ["a unique name", "[[Brief]]", "Other/Page.md", { "Projects/Client A/Brief.md": "" }, "ok", "Projects/Client A/Brief.md"],
    ["a unique shorter path", "[[Client A/Brief]]", "Other/Page.md", { "Projects/Client A/Brief.md": "" }, "ok", "Projects/Client A/Brief.md"],
    ["a unique image name", "![[photo.png]]", "Page.md", { "A/_assets/photo.png": "" }, "ok", "A/_assets/photo.png"],
    ["a next-to-page file over one elsewhere", "[[Brief]]", "A/Page.md", { "A/Brief.md": "", "B/Brief.md": "" }, "ok", "A/Brief.md"],
    ["no such file", "[[Brief]]", "Page.md", {}, "missing", null],
    ["./ only next to the page", "[[./Brief]]", "A/Page.md", { "B/Brief.md": "" }, "missing", null],
    ["./ with a file there", "[[./Brief]]", "A/Page.md", { "A/Brief.md": "" }, "ok", "A/Brief.md"],
    ["../ only from the parent", "[[../Brief]]", "A/B/Page.md", { "C/Brief.md": "" }, "missing", null],
    ["../ with a file there", "[[../Brief]]", "A/B/Page.md", { "A/Brief.md": "" }, "ok", "A/Brief.md"],
    ["/ only from the root", "[[/Brief]]", "A/Page.md", { "A/Brief.md": "" }, "missing", null],
    ["/ with a file there", "[[/A/Brief]]", "B/Page.md", { "A/Brief.md": "" }, "ok", "A/Brief.md"],
    ["a shorter path matches whole segments only", "[[ent A/Brief]]", "Page.md", { "Client A/Brief.md": "" }, "missing", null],
    ["a shorter name matches whole names only", "[[rief]]", "Page.md", { "Brief.md": "" }, "missing", null],
  ])("%s", (_name, text, at, others, verdict, target) => {
    expect(verdictOf(`${text}\n`, others, at)).toEqual([verdict, target]);
  });

  test("Markdown links go through the same resolver (a link Obsidian wrote with its shortest-path setting)", () => {
    expect(verdictOf("[a](Brief.md)\n", { "Projects/Brief.md": "" }, "Other/Page.md")).toEqual(["ok", "Projects/Brief.md"]);
    expect(verdictOf("![a](attachments/shot.png)\n", { "attachments/shot.png": "" }, "Projects/Page.md")).toEqual(["ok", "attachments/shot.png"]);
    expect(verdictOf("![a](Pasted%20image%201.png)\n", { "x/Pasted image 1.png": "" })).toEqual(["ok", "x/Pasted image 1.png"]);
  });

  test("letter case is ignored, and the target keeps the spelling on disk", () => {
    expect(verdictOf("[[CLIENT a/bRIEF]]\n", { "Client A/Brief.md": "" })).toEqual(["ok", "Client A/Brief.md"]);
    expect(verdictOf("[[client a/brief]]\n", { "Projects/Client A/Brief.md": "" })).toEqual(["ok", "Projects/Client A/Brief.md"]);
  });

  test("a no-break space in a link path is read as a space, as Obsidian cleans it", () => {
    expect(verdictOf("[[Client\u00a0A]]\n", { "Client A.md": "" })).toEqual(["ok", "Client A.md"]);
  });

  test("Unicode normalization is ignored both ways", () => {
    const nfc = "Кий\u0456в ї".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    expect(nfc).not.toBe(nfd);
    expect(verdictOf(`[[${nfc}]]\n`, { [`${nfd}.md`]: "" })).toEqual(["ok", `${nfd}.md`]);
    expect(verdictOf(`[[${nfd}]]\n`, { [`${nfc}.md`]: "" })).toEqual(["ok", `${nfc}.md`]);
    expect(verdictOf(`[[${nfd}]]\n`, { [`a/${nfc}.md`]: "" })).toEqual(["ok", `a/${nfc}.md`]);
  });

  test("a name matching files in two other places is ambiguous", () => {
    expect(single("[[Brief]]\n", { "A/Brief.md": "", "B/Brief.md": "" })).toMatchObject({
      verdict: "ambiguous",
      target: null,
      candidates: ["A/Brief.md", "B/Brief.md"],
    });
  });

  test("an image name matching two pages' _assets is ambiguous", () => {
    expect(single("![[photo.png]]\n", { "A/_assets/photo.png": "", "B/_assets/photo.png": "" }).verdict).toBe("ambiguous");
  });

  test("two matches for a shorter path are ambiguous", () => {
    expect(single("[[Client A/Brief]]\n", { "X/Client A/Brief.md": "", "Y/Client A/Brief.md": "" }, "Z/Page.md").verdict).toBe("ambiguous");
  });

  test("a file in the page's subtree doesn't settle it: FORMAT shows any two matches as ambiguous", () => {
    expect(single("[[Brief]]\n", { "A/sub/Brief.md": "", "B/Brief.md": "" }, "A/Page.md").verdict).toBe("ambiguous");
  });

  test("a bare path finding one file next to the page and another from the root is ambiguous", () => {
    const others = { "A/Brief.md": "", "Brief.md": "" };
    expect(single("[[Brief]]\n", others, "A/Page.md")).toMatchObject({ verdict: "ambiguous", candidates: ["A/Brief.md", "Brief.md"] });
    expect(single("[a](Brief.md)\n", others, "A/Page.md").verdict).toBe("ambiguous");
  });

  test("./ and / settle that case", () => {
    const others = { "A/Brief.md": "", "Brief.md": "" };
    expect(verdictOf("[a](./Brief.md)\n", others, "A/Page.md")).toEqual(["ok", "A/Brief.md"]);
    expect(verdictOf("[[/Brief]]\n", others, "A/Page.md")).toEqual(["ok", "Brief.md"]);
  });

  test("at the root, next to the page and from the root are the same file", () => {
    expect(verdictOf("[[Brief]]\n", { "Brief.md": "", "A/Brief.md": "" })).toEqual(["ok", "Brief.md"]);
  });

  test("two spellings of one path on a case-sensitive disk are ambiguous", () => {
    expect(single("[[brief]]\n", { "Brief.md": "", "BRIEF.md": "" }).verdict).toBe("ambiguous");
  });

  test.each([
    ["from the root", "[a](../x.md)", "Page.md", "../x.md"],
    ["two levels up from one folder", "[a](../../x.md)", "A/Page.md", "../x.md"],
    ["a wikilink", "[[../x]]", "Page.md", "../x"],
    ["a path that climbs midway", "[a](b/../../x.md)", "Page.md", "../x.md"],
  ])("climbing above the root is outside: %s", (_name, text, at, target) => {
    expect(single(`${text}\n`, {}, at)).toMatchObject({ verdict: "outside", target });
  });

  test("a Markdown link can name a folder that exists", () => {
    expect(verdictOf("[a](Projects/)\n", { "Projects/Brief.md": "" })).toEqual(["ok", "Projects"]);
    expect(verdictOf("[a](Projects)\n", { "Projects/Brief.md": "" })).toEqual(["ok", "Projects"]);
    expect(verdictOf("[a](../Empty)\n", { "Empty": null }, "A/Page.md")).toEqual(["ok", "Empty"]);
    expect(single("[a](Gone/)\n").verdict).toBe("missing");
  });

  test("a page next to its same-name folder wins over the folder", () => {
    expect(verdictOf("[a](Projects)\n", { "Projects.md": "", "Projects/Brief.md": "" })).toEqual(["ok", "Projects.md"]);
  });
});

describe("HTML", () => {
  const photo = { "Client A/_assets/photo.png": "", "Brief.md": "" };

  test.each([
    ["a block of its own", '<img src="Client%20A/_assets/photo.png">'],
    ["in a paragraph", 'Text <img src="Client%20A/_assets/photo.png" width="300"> text'],
    ["self-closing", '<img src="Client%20A/_assets/photo.png"/>'],
    ["single quotes", "<img src='Client%20A/_assets/photo.png'>"],
    ["spaces in the path", '<img src="Client A/_assets/photo.png">'],
    ["upper case", '<IMG SRC="Client%20A/_assets/photo.png">'],
    ["inside a block tag", '<div>\n<img alt="x" src="Client%20A/_assets/photo.png">\n</div>'],
    ["a query", '<img src="Client%20A/_assets/photo.png?v=2">'],
    ["a ./ prefix", '<img src="./Client%20A/_assets/photo.png">'],
    ["a character reference", '<img src="Client&#32;A/_assets/photo.png">'],
    ["a tag on two lines", '<img\n  src="Client%20A/_assets/photo.png"\n  width="300">'],
  ])("src: %s", (_name, text) => {
    expect(single(`${text}\n`, photo)).toMatchObject({ kind: "htmlAttribute", verdict: "ok", target: "Client A/_assets/photo.png" });
  });

  test("an unquoted value", () => {
    expect(verdictOf("Text <img src=Brief.md> text\n", photo)).toEqual(["ok", "Brief.md"]);
  });

  test("href, with its anchor as the suffix", () => {
    expect(single('<a href="Brief.md#Goals">the brief</a>\n', photo)).toMatchObject({ kind: "htmlAttribute", target: "Brief.md", suffix: "#Goals" });
  });

  test("an anchor alone names the page", () => {
    expect(verdictOf('<a href="#top">up</a>\n')).toEqual(["ok", "Page.md"]);
  });

  test("a browser decodes %26", () => {
    expect(verdictOf('<a href="R%26D.md">x</a>\n', { "R&D.md": "" })).toEqual(["ok", "R&D.md"]);
  });

  test("a folder that exists", () => {
    expect(verdictOf('<a href="Client%20A/">x</a>\n', photo)).toEqual(["ok", "Client A"]);
  });

  test("exact path only: no shorter-path search and no .md added", () => {
    expect(single('<img src="photo.png">\n', photo).verdict).toBe("missing");
    expect(single('<a href="Brief">x</a>\n', photo).verdict).toBe("missing");
  });

  test("climbing above the root is outside", () => {
    expect(single('<img src="../x.png">\n').verdict).toBe("outside");
  });

  test.each([
    ['<img src="https://example.com/a.png">'],
    ['<a href="mailto:me@example.com">x</a>'],
    ['<img src="data:image/png;base64,AAAA">'],
    ['<img src="//cdn.example.com/a.png">'],
  ])("%s is external", (text) => {
    expect(single(`${text}\n`).verdict).toBe("external");
  });

  test.each([
    ['<img data-src="a.png">'],
    ['<img alt=\'src="a.png"\'>'],
    ["<!-- <img src=\"a.png\"> [[a]] [b](c.md) -->"],
    ["Text <!-- <img src=\"a.png\"> [[a]] --> text"],
    ["<https://example.com/[[a]]>"],
    ["<me@example.com>"],
    ['<img src="">'],
  ])("no reference in %s", (text) => {
    expect(scan(`${text}\n`)).toEqual([]);
  });

  test("text in an HTML block is not Markdown, but its tags are read", () => {
    expect(kinds(scan('<div>[[a]] [b](c.md) <img src="d.png"></div>\n'))).toEqual([["htmlAttribute", "d.png"]]);
  });

  test("text around inline tags is Markdown", () => {
    expect(kinds(scan("Text <span>[[a]]</span> text\n"))).toEqual([["wikilink", "a"]]);
  });

  test("an img in a code span is nothing", () => {
    expect(scan('`<img src="a.png">`\n')).toEqual([]);
  });
});

describe("frontmatter", () => {
  const page = (yaml: string) => `---\n${yaml}\n---\nBody\n`;
  const at = "Projects/Page.md";
  const cover = { "Projects/Client A/_assets/cover.jpg": "" };

  test.each([
    ["double-quoted", 'cover: "Client A/_assets/cover.jpg"'],
    ["single-quoted", "cover: 'Client A/_assets/cover.jpg'"],
    ["plain", "cover: Client A/_assets/cover.jpg"],
    ["a comment after it", 'cover: "Client A/_assets/cover.jpg" # the banner'],
    ["a comment after a plain value", "cover: Client A/_assets/cover.jpg # the banner"],
    ["a quoted key", '"cover": "Client A/_assets/cover.jpg"'],
    ["CRLF", 'cover: "Client A/_assets/cover.jpg"\r'],
  ])("cover: a path relative to the page, real spaces: %s", (_name, yaml) => {
    expect(single(page(yaml), cover, at)).toMatchObject({
      kind: "frontmatterPath",
      key: "cover",
      written: "Client A/_assets/cover.jpg",
      verdict: "ok",
      target: "Projects/Client A/_assets/cover.jpg",
    });
  });

  test("icon holds a path too", () => {
    expect(single(page('icon: "Client A/_assets/cover.jpg"'), cover, at)).toMatchObject({ kind: "frontmatterPath", key: "icon", verdict: "ok" });
  });

  test("a path with no folder, by its extension", () => {
    expect(verdictOf(page("cover: cover.jpg"), { "cover.jpg": "" })).toEqual(["ok", "cover.jpg"]);
  });

  test("../ climbs from the page's folder, and above the root it's outside", () => {
    expect(verdictOf(page('cover: "../x.png"'), { "x.png": "" }, at)).toEqual(["ok", "x.png"]);
    expect(single(page('cover: "../../x.png"'), {}, at).verdict).toBe("outside");
  });

  test("a plain path is exact: not %-decoded, no shorter-path search, no root, no .md added", () => {
    expect(single(page('cover: "a%20b.jpg"'), { "a b.jpg": "" }).verdict).toBe("missing");
    expect(verdictOf(page('cover: "a%20b.jpg"'), { "a%20b.jpg": "" })).toEqual(["ok", "a%20b.jpg"]);
    expect(single(page("cover: cover.jpg"), { "A/cover.jpg": "" }).verdict).toBe("missing");
    expect(single(page("cover: attachments/x.png"), { "attachments/x.png": "" }, at).verdict).toBe("missing");
    expect(single(page("icon: a/b"), { "a/b.md": "" }).verdict).toBe("missing");
  });

  test("a plain path can't name a folder", () => {
    expect(single(page("cover: Client A/"), cover, at).verdict).toBe("missing");
  });

  test('the "[[cover.jpg]]" form resolves like a wikilink', () => {
    expect(single(page('cover: "[[cover.jpg]]"'), { "A/_assets/cover.jpg": "" })).toMatchObject({
      kind: "frontmatterLink",
      key: "cover",
      written: "cover.jpg",
      verdict: "ok",
      target: "A/_assets/cover.jpg",
    });
    expect(single(page('icon: "[[x.png|y]]"'), { "x.png": "" })).toMatchObject({ kind: "frontmatterLink", suffix: "|y" });
  });

  test.each([
    ["an emoji", "icon: 🚀"],
    ["a quoted emoji", 'icon: "🚀"'],
    ["a flag", "icon: 🇺🇦"],
    ["a joined emoji", "icon: 👩‍💻"],
    ["a keycap", "icon: 1️⃣"],
    ["a plain word", "cover: none"],
    ["a sentence", "cover: Some nice view"],
    ["a number", "cover-y: 50"],
    ["a number with a dot", "cover: 1.5"],
    ["true", "cover: true"],
    ["an empty value", "cover:"],
    ["an unquoted wikilink, which YAML reads as lists", "cover: [[a.jpg]]"],
    ["a list", 'cover: ["a/b.jpg"]'],
    ["a list under the key", 'cover:\n  - "a/b.jpg"'],
    ["a key of that name deeper down", 'other:\n  cover: "a/b.jpg"'],
    ["a key of that name in a list item", 'other:\n- cover: "a/b.jpg"'],
    ["a Markdown-link string", 'cover: "[a](b/c.jpg)"'],
    ["a Markdown image string", 'icon: "![a](b/c.jpg)"'],
  ])("not a path: %s", (_name, yaml) => {
    expect(scan(page(yaml))).toEqual([]);
  });

  test.each([["cover: https://example.com/a.jpg"], ['cover: "https://example.com/a.jpg"'], ['icon: "data:image/png;base64,AA/A"']])(
    "a URL is no path: %s",
    (yaml) => {
      expect(single(page(yaml))).toMatchObject({ kind: "frontmatterPath", verdict: "external", target: null });
    },
  );

  test("a colon in a plain value doesn't make it a URL", () => {
    expect(single(page('cover: "Q1: plan/a.jpg"')).verdict).toBe("missing");
  });

  describe("quoted wikilinks in user properties", () => {
    const brief = { "Client A/Brief.md": "" };
    test.each([
      ["double-quoted", 'up: "[[Client A/Brief]]"'],
      ["single-quoted", "up: '[[Client A/Brief]]'"],
      ["a comment after it", 'up: "[[Client A/Brief]]" # parent'],
      ["a list under the key", 'up:\n  - "[[Client A/Brief]]"'],
      ["a list at the key's indent", 'up:\n- "[[Client A/Brief]]"'],
      ["a flow list", 'up: ["[[Client A/Brief]]"]'],
      ["a map under the key", 'up:\n  parent: "[[Client A/Brief]]"'],
      ["a flow list on several lines", 'up: [\n  "[[Client A/Brief]]"\n]'],
      ["a map in a list at the key's indent", 'up:\n- parent: "[[Client A/Brief]]"'],
    ])("%s", (_name, yaml) => {
      expect(single(page(yaml), brief)).toMatchObject({ kind: "frontmatterLink", key: "up", written: "Client A/Brief", verdict: "ok", target: "Client A/Brief.md" });
    });

    test("each item of a list counts", () => {
      const references = scan(page('up: ["[[a]]", "[[b]]", "c"]\nrel:\n  - "[[d]]"\n  - \'[[e]]\'\n'));
      expect(references.map((r) => [r.key, r.written])).toEqual([
        ["up", "a"],
        ["up", "b"],
        ["rel", "d"],
        ["rel", "e"],
      ]);
    });

    test("alias and heading are kept as the suffix", () => {
      expect(single(page('up: "[[Client A/Brief#Goals|the goals]]"'), brief)).toMatchObject({ suffix: "#Goals|the goals", target: "Client A/Brief.md" });
    });

    test("a stale one is missing, on its line", () => {
      expect(single(page('a: 1\nup: "[[Gone]]"'))).toMatchObject({ line: 3, verdict: "missing" });
    });

    test.each([
      ["no quotes: YAML reads lists", "up: [[Brief]]"],
      ["a Markdown-link string", 'up: "[a](Brief.md)"'],
      ["text around it", 'up: "see [[Brief]] there"'],
      ["two of them in a string", 'up: "[[a]] [[b]]"'],
      ["a plain string", 'up: "Brief"'],
      ["a plain path", "up: Client A/Brief.md"],
      ["a comment", '# up: "[[Brief]]"'],
      ["a literal block", 'up: |\n  "[[Brief]]"\n  more'],
      ["a folded block", 'up: >-\n  "[[Brief]]"'],
    ])("not a link: %s", (_name, yaml) => {
      expect(scan(page(yaml), brief)).toEqual([]);
    });

    test("the key after a block scalar counts again", () => {
      expect(kinds(scan(page('note: |\n  "[[a]]"\nup: "[[b]]"\n')))).toEqual([["frontmatterLink", "b"]]);
    });

    test.each([["title"], ["order"], ["cover-y"], ["width"], ["view"], ["group-by"]])("%s is FORMAT's own key, no user property", (key) => {
      expect(scan(page(`${key}: "[[Brief]]"`), brief)).toEqual([]);
      expect(scan(page(`${key}:\n  - "[[Brief]]"`), brief)).toEqual([]);
    });
  });

  test("YAML escapes in a quoted value", () => {
    expect(verdictOf(page('cover: "a \\"b\\" \\\\c.png"'), { 'a "b" \\c.png': "" })).toEqual(["ok", 'a "b" \\c.png']);
    expect(verdictOf(page('cover: "\\u041A.png"'), { "К.png": "" })).toEqual(["ok", "К.png"]);
    expect(verdictOf(page("cover: 'it''s.png'"), { "it's.png": "" })).toEqual(["ok", "it's.png"]);
  });

  test("a colon in a list item's URL isn't a key", () => {
    expect(scan(page("up:\n  - https://example.com/x\n"))).toEqual([]);
  });

  test("frontmatter isn't read as Markdown, and Markdown after it is", () => {
    expect(kinds(scan('---\nnote: "[a](b.md)"\nother: <img src="c.png">\n---\n[[Brief]]\n', { "Brief.md": "" }))).toEqual([["wikilink", "Brief"]]);
  });

  test("frontmatter comes first and lines count from the top of the file", () => {
    const references = scan('---\nup: "[[a]]"\n---\n\n[[b]]\n');
    expect(references.map((r) => [r.written, r.line])).toEqual([
      ["a", 2],
      ["b", 5],
    ]);
  });

  test("a byte order mark before it is no obstacle", () => {
    expect(kinds(scan('\uFEFF---\nup: "[[a]]"\n---\n'))).toEqual([["frontmatterLink", "a"]]);
  });

  test("CRLF line endings", () => {
    expect(kinds(scan('---\r\nup: "[[a]]"\r\n---\r\n[[b]]\r\n'))).toEqual([
      ["frontmatterLink", "a"],
      ["wikilink", "b"],
    ]);
  });

  test("an empty block", () => {
    expect(kinds(scan("---\n---\n[[b]]\n"))).toEqual([["wikilink", "b"]]);
  });

  test("a closing line at the end of the file", () => {
    expect(kinds(scan('---\nup: "[[a]]"\n---'))).toEqual([["frontmatterLink", "a"]]);
  });

  test("without a closing line, or not at the very top, it's no frontmatter", () => {
    expect(kinds(scan('---\nup: "[[a]]"\n'))).toEqual([["wikilink", "a"]]);
    expect(kinds(scan('\n---\nup: "[[a]]"\n---\n'))).toEqual([["wikilink", "a"]]);
    expect(kinds(scan('--- \nup: "[[a]]"\n---\n'))).toEqual([["wikilink", "a"]]);
  });
});

describe("what is not a reference", () => {
  test.each([
    ["a code span", "`[[Gone]]` `[a](gone.md)` `![b](gone.png)`"],
    ["a double-backtick span", "`` ` [[Gone]] ` ``"],
    ["a code span over two lines", "`[[Gone]]\n[a](gone.md)`"],
    ["a fence", "```\n[[Gone]]\n[a](gone.md)\n<img src=\"gone.png\">\n```"],
    ["a fence with an info string", '```md title="x"\n[[Gone]]\n```'],
    ["a tilde fence", "~~~\n[[Gone]]\n~~~"],
    ["a longer fence holding a shorter one", "````\n```\n[[Gone]]\n```\n````"],
    ["a fence never closed", "```\n[[Gone]]\n\n[a](gone.md)"],
    ["a fence in a list", "- item\n\n  ```\n  [[Gone]]\n  ```"],
    ["a fence in a quote", "> ```\n> [[Gone]]\n> ```"],
    ["a fence in a callout", "> [!note] Title\n> ```\n> [[Gone]]\n> ```"],
    ["indented code", "Text\n\n    [[Gone]]\n    [a](gone.md)"],
    ["indented with a tab", "Text\n\n\t[[Gone]]"],
    ["indented code at the top", "    [[Gone]]"],
    ["an indented definition", "    [a]: gone.md"],
    ["escaped wikilink", "\\[\\[Gone]]"],
    ["escaped first bracket", "\\[[Gone]]"],
    ["escaped second bracket", "[\\[Gone]]"],
    ["escaped embed", "!\\[\\[Gone]]"],
    ["escaped link", "\\[a](gone.md)"],
    ["escaped end of the link text", "[a\\](gone.md)"],
    ["escaped image", "!\\[a\\](gone.png)"],
    ["math", "$[[Gone]]$"],
    ["block math in one line", "$$[[Gone]]$$"],
    ["block math", "$$\n[[Gone]]\n[a](gone.md)\n$$"],
    ["math with a link", "$[a](gone.md)$"],
    ["a callout header", "> [!card|blue]+ Main focus"],
    ["a toggle header", "> [!toggle]- Details"],
    ["a checkbox", "- [ ] todo\n- [x] done\n- [/] doing\n- [-] dropped"],
    ["a reference use without a definition", "[a][b] and [c]"],
    ["a bare URL", "https://example.com/a.md"],
    ["a tag", "#tag/sub"],
    ["brackets that never close", "[a](gone.md"],
    ["a thematic break", "***"],
  ])("%s", (_name, text) => {
    expect(scan(`${text}\n`)).toEqual([]);
  });

  test("a backtick never closed is plain text, and what follows counts", () => {
    expect(kinds(scan("`[[a]]\n"))).toEqual([["wikilink", "a"]]);
  });

  test("a run of a different length doesn't close a code span", () => {
    expect(kinds(scan("``[[a]]` [[b]]\n"))).toEqual([
      ["wikilink", "a"],
      ["wikilink", "b"],
    ]);
  });

  test("an escaped backtick opens no code span", () => {
    expect(kinds(scan("\\`[[a]]`\n"))).toEqual([["wikilink", "a"]]);
  });

  test("a line of a paragraph isn't indented code", () => {
    expect(kinds(scan("Text\n    [[a]]\n"))).toEqual([["wikilink", "a"]]);
  });

  test("an indented paragraph in a list item isn't code", () => {
    expect(kinds(scan("- item\n\n    [[a]]\n"))).toEqual([["wikilink", "a"]]);
  });

  test.each([
    ["money", "It costs $5 and [[a]] costs $10"],
    ["a $ before a space", "$ [[a]]$"],
    ["a closing $ before a digit", "$x [[a]] y$5"],
    ["an escaped $", "\\$[[a]]$"],
    ["an unclosed $$", "$$ [[a]]"],
  ])("text, not math: %s", (_name, text) => {
    expect(kinds(scan(`${text}\n`))).toEqual([["wikilink", "a"]]);
  });

  test("text after math counts", () => {
    expect(kinds(scan("$x$ [[a]] $$y$$ [[b]]\n"))).toEqual([
      ["wikilink", "a"],
      ["wikilink", "b"],
    ]);
  });

  test("links in comments count, as Obsidian indexes them", () => {
    expect(kinds(scan("%%[[a]] and [b](c.md)%%\n\n%%\n[[d]]\n%%\n"))).toEqual([
      ["wikilink", "a"],
      ["markdownLink", "c.md"],
      ["wikilink", "d"],
    ]);
  });

  test("links are seen in every kind of block", () => {
    const text = [
      "# [[heading]]",
      "",
      "Setext [[setext]]",
      "===",
      "",
      "- [[bullet]]",
      "  - [[nested]]",
      "1. [[ordered]]",
      "- [ ] [[todo]]",
      "- [/] [[doing]]",
      "",
      "> [[quote]]",
      ">",
      "> > [[deep]]",
      "",
      "> [!card|blue]+ [[callout title]]",
      "> [[callout]]",
      ">",
      "> > [!toggle]- Details",
      "> > - [[nested callout]]",
      "",
      "| a | b |",
      "|---|---|",
      "| [[cell]] | `[[code]]` |",
      "",
      "Text ==[[highlight]]== **[[bold]]** ^[[[inline note]]]",
    ].join("\n");
    expect(scan(`${text}\n`).map((r) => r.written)).toEqual([
      "heading",
      "setext",
      "bullet",
      "nested",
      "ordered",
      "todo",
      "doing",
      "quote",
      "deep",
      "callout title",
      "callout",
      "nested callout",
      "cell",
      "highlight",
      "bold",
      "inline note",
    ]);
  });

  test("a task's brackets followed by a destination are a link", () => {
    expect(kinds(scan("- [x](a.md)\n"))).toEqual([["markdownLink", "a.md"]]);
  });
});

describe("dot entries, _assets and non-pages", () => {
  test("links into dot entries are real references, by exact path", () => {
    expect(verdictOf("![a](.obsidian/x.png)\n", { ".obsidian/x.png": "" })).toEqual(["ok", ".obsidian/x.png"]);
    expect(verdictOf("[[.trash/x/Old]]\n", { ".trash/x/Old.md": "" }, "A/Page.md")).toEqual(["ok", ".trash/x/Old.md"]);
    expect(verdictOf("[a](../.hidden/b.md)\n", { ".hidden/b.md": "" }, "A/Page.md")).toEqual(["ok", ".hidden/b.md"]);
    expect(verdictOf('---\ncover: ".hidden/x.png"\n---\n', { ".hidden/x.png": "" })).toEqual(["ok", ".hidden/x.png"]);
    expect(verdictOf('<img src=".hidden/x.png">\n', { ".hidden/x.png": "" })).toEqual(["ok", ".hidden/x.png"]);
    expect(single("[a](.obsidian/gone.png)\n").verdict).toBe("missing");
  });

  test("a dot entry is never found by a shorter path", () => {
    expect(single("[[Old]]\n", { ".trash/x/Old.md": "" }).verdict).toBe("missing");
    expect(single("![[x.png]]\n", { ".obsidian/x.png": "" }).verdict).toBe("missing");
    expect(single("[[.hidden]]\n", { "a/.hidden.md": "" }).verdict).toBe("missing");
    expect(single("[[x/Old]]\n", { "a/.trash/x/Old.md": "" }).verdict).toBe("missing");
  });

  test("a dot entry doesn't make a visible name ambiguous", () => {
    expect(verdictOf("[[Old]]\n", { ".trash/x/Old.md": "", "a/Old.md": "" })).toEqual(["ok", "a/Old.md"]);
  });

  test.each([[".notebook-root.md"], [".trash/d/Old.md"], [".obsidian/x.md"], [".hidden.md"], ["a/.hidden/b.md"], [".notebook-abc.tmp"]])(
    "%s holds no references",
    (at) => {
      const workspace = workspaceOf({ [at]: '---\norder:\n  - "[[Gone]]"\nup: "[[Gone]]"\n---\n[[Gone]] [a](gone.md)\n' });
      expect(scanWorkspace(workspace)).toEqual([]);
    },
  );

  test("_assets contents are valid targets, in any letter case", () => {
    expect(verdictOf("![[photo.png]]\n", { "A/_assets/photo.png": "" })).toEqual(["ok", "A/_assets/photo.png"]);
    expect(verdictOf("![[photo.png]]\n", { "A/_Assets/photo.png": "" })).toEqual(["ok", "A/_Assets/photo.png"]);
    expect(verdictOf("![a](A/_assets/photo.png)\n", { "A/_assets/photo.png": "" })).toEqual(["ok", "A/_assets/photo.png"]);
    expect(verdictOf("[[_assets/report.pdf]]\n", { "A/_assets/report.pdf": "" })).toEqual(["ok", "A/_assets/report.pdf"]);
  });

  test("a .md file in _assets and a page named _assets are scanned", () => {
    expect(scan("[[Gone]]\n", {}, "A/_assets/note.md")[0].verdict).toBe("missing");
    expect(scan("[[Gone]]\n", {}, "_assets.md")[0].verdict).toBe("missing");
  });

  test("only .md files are scanned", () => {
    expect(scanWorkspace(workspaceOf({ "a.txt": "[[Gone]]", "b.png": "[[Gone]]", "c.md.bak": "[[Gone]]" }))).toEqual([]);
  });

  test("a symlink is a target and is never scanned", () => {
    const workspace = new Map<string, Node>([
      ["Page.md", { kind: "file", bytes: Buffer.from("[[Link]] [a](Link.md)\n"), mode: 0o644 }],
      ["Link.md", { kind: "symlink", target: "[[Gone]]" }],
    ]);
    expect(scanWorkspace(workspace).map((r) => [r.source, r.verdict, r.target])).toEqual([
      ["Page.md", "ok", "Link.md"],
      ["Page.md", "ok", "Link.md"],
    ]);
  });

  test("pages come in path order, whatever order the tree has", () => {
    const references = scanWorkspace(workspaceOf({ "b.md": "[[x]]\n", "a.md": "[[y]]\n", "c/a.md": "[[z]]\n" }));
    expect(references.map((r) => r.source)).toEqual(["a.md", "b.md", "c/a.md"]);
  });
});

// ---------------------------------------------------------------------------
// The point of the oracle: it goes red when a rename leaves things stale.
// ---------------------------------------------------------------------------

/** The tree after moving `from` (and everything under it) to `to`, leaving every
 * file's text exactly as it was: what a rename that rewrites nothing would do. */
function movedWithoutRewriting(files: Files, moves: Moves): Files {
  const out: Files = {};
  for (const [file, content] of Object.entries(files)) {
    const from = Object.keys(moves).find((m) => file === m || file.startsWith(`${m}/`));
    out[from === undefined ? file : moves[from] + file.slice(from.length)] = content;
  }
  return out;
}

const scanFiles = (files: Files) => scanWorkspace(workspaceOf(files));

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const base: Files = {
  "Home.md": "Home\n",
  "Projects.md": "Projects\n",
  "Projects/Client A.md": "Client A\n",
  "Projects/Client A/Brief.md": "Brief\n",
  "Projects/Client A/_assets/photo.png": PNG,
  "Projects/Client A/_assets/cover.jpg": PNG,
};

const renameClient: Moves = { "Projects/Client A.md": "Projects/Client B.md", "Projects/Client A": "Projects/Client B" };
const renameBrief: Moves = { "Projects/Client A/Brief.md": "Projects/Client A/Summary.md" };
const renamePhoto: Moves = { "Projects/Client A/_assets/photo.png": "Projects/Client A/_assets/shot.png" };
const moveClient: Moves = { "Projects/Client A.md": "Archive/Old/Client A.md", "Projects/Client A": "Archive/Old/Client A" };

interface Stale {
  name: string;
  moves: Moves;
  /** The page holding the link, before the move. */
  page: string;
  kind: ReferenceKind;
  stale: string;
  fixed: string;
}

const staleForms: Stale[] = [
  { name: "[[Brief]]", moves: renameBrief, page: "Home.md", kind: "wikilink", stale: "[[Brief]]\n", fixed: "[[Summary]]\n" },
  { name: "[[Brief#Goals|the goals]]", moves: renameBrief, page: "Home.md", kind: "wikilink", stale: "[[Brief#Goals|the goals]]\n", fixed: "[[Summary#Goals|the goals]]\n" },
  { name: "![[Brief]]", moves: renameBrief, page: "Home.md", kind: "embed", stale: "![[Brief]]\n", fixed: "![[Summary]]\n" },
  { name: "![[photo.png|300]]", moves: renamePhoto, page: "Home.md", kind: "embed", stale: "![[photo.png|300]]\n", fixed: "![[shot.png|300]]\n" },
  { name: "[[Client A/Brief|b]]", moves: renameClient, page: "Projects/Overview.md", kind: "wikilink", stale: "[[Client A/Brief|b]]\n", fixed: "[[Client B/Brief|b]]\n" },
  { name: "![[Client A/_assets/photo.png|300]]", moves: renameClient, page: "Projects/Overview.md", kind: "embed", stale: "![[Client A/_assets/photo.png|300]]\n", fixed: "![[Client B/_assets/photo.png|300]]\n" },
  { name: "| [[Client A/Brief\\|b]] |", moves: renameClient, page: "Projects/Overview.md", kind: "wikilink", stale: "| a |\n|---|\n| [[Client A/Brief\\|b]] |\n", fixed: "| a |\n|---|\n| [[Client B/Brief\\|b]] |\n" },
  { name: "[[Projects/Client A/Brief]]", moves: renameClient, page: "Home.md", kind: "wikilink", stale: "[[Projects/Client A/Brief]]\n", fixed: "[[Projects/Client B/Brief]]\n" },
  { name: "[[Client A]]", moves: renameClient, page: "Home.md", kind: "wikilink", stale: "[[Client A]]\n", fixed: "[[Client B]]\n" },
  { name: "cover:", moves: renameClient, page: "Projects/Overview.md", kind: "frontmatterPath", stale: '---\ncover: "Client A/_assets/cover.jpg"\n---\n', fixed: '---\ncover: "Client B/_assets/cover.jpg"\n---\n' },
  { name: "icon:", moves: renameClient, page: "Projects/Overview.md", kind: "frontmatterPath", stale: '---\nicon: "Client A/_assets/photo.png"\n---\n', fixed: '---\nicon: "Client B/_assets/photo.png"\n---\n' },
  { name: 'cover: "[[…]]"', moves: renameClient, page: "Projects/Overview.md", kind: "frontmatterLink", stale: '---\ncover: "[[Client A/_assets/cover.jpg]]"\n---\n', fixed: '---\ncover: "[[Client B/_assets/cover.jpg]]"\n---\n' },
  { name: 'up: "[[Client A]]"', moves: renameClient, page: "Home.md", kind: "frontmatterLink", stale: '---\nup: "[[Client A]]"\n---\n', fixed: '---\nup: "[[Client B]]"\n---\n' },
  { name: "a property list", moves: renameClient, page: "Home.md", kind: "frontmatterLink", stale: '---\nrel:\n  - "[[Client A/Brief]]"\n---\n', fixed: '---\nrel:\n  - "[[Client B/Brief]]"\n---\n' },
  { name: "<img src>", moves: renameClient, page: "Projects/Overview.md", kind: "htmlAttribute", stale: '<img src="Client%20A/_assets/photo.png">\n', fixed: '<img src="Client%20B/_assets/photo.png">\n' },
  { name: "<a href>", moves: renameClient, page: "Projects/Overview.md", kind: "htmlAttribute", stale: '<a href="Client%20A/Brief.md">b</a>\n', fixed: '<a href="Client%20B/Brief.md">b</a>\n' },
  { name: "[a](b.md)", moves: renameClient, page: "Home.md", kind: "markdownLink", stale: "[a](Projects/Client%20A/Brief.md)\n", fixed: "[a](Projects/Client%20B/Brief.md)\n" },
  { name: "![a](b.png)", moves: renameClient, page: "Projects/Overview.md", kind: "markdownImage", stale: "![a](Client%20A/_assets/photo.png)\n", fixed: "![a](Client%20B/_assets/photo.png)\n" },
  { name: "[a](<b c.md>)", moves: renameClient, page: "Projects/Overview.md", kind: "markdownLink", stale: "[a](<Client A/Brief.md>)\n", fixed: "[a](<Client B/Brief.md>)\n" },
  { name: "[a]: definition", moves: renameClient, page: "Projects/Overview.md", kind: "definition", stale: "[a]: Client%20A/Brief.md\n", fixed: "[a]: Client%20B/Brief.md\n" },
  { name: "a move keeps the folder but changes the path", moves: moveClient, page: "Home.md", kind: "markdownLink", stale: "[a](Projects/Client%20A.md)\n", fixed: "[a](Archive/Old/Client%20A.md)\n" },
];

describe("a rename or move that leaves a reference stale", () => {
  describe.each(staleForms)("$name", ({ moves, page, kind, stale, fixed }) => {
    const before = { ...base, [page]: stale };
    const beforeScan = scanFiles(before);
    const newPage = (Object.entries(moves).find(([from]) => page === from)?.[1] ?? page) as string;

    test("resolves before the operation", () => {
      expect(brokenReferences(beforeScan)).toEqual([]);
      expect(beforeScan.map((r) => r.kind)).toEqual([kind]);
    });

    test("is reported when left as it was", () => {
      const after = scanFiles(movedWithoutRewriting(before, moves));
      expect(brokenReferences(after).map((r) => [r.source, r.kind, r.verdict])).toEqual([[newPage, kind, "missing"]]);
      expect(diffVerdicts(beforeScan, after, moves).map((c) => c.what)).toEqual(["verdict"]);
    });

    test("comes back clean when rewritten by hand", () => {
      const after = scanFiles({ ...movedWithoutRewriting(before, moves), [newPage]: fixed });
      expect(brokenReferences(after)).toEqual([]);
      expect(diffVerdicts(beforeScan, after, moves)).toEqual([]);
    });
  });

  test("a bare name that survives the rename isn't reported: it still finds the file", () => {
    const before = { ...base, "Home.md": "![[photo.png|300]] [[Brief]]\n" };
    const after = movedWithoutRewriting(before, renameClient);
    expect(brokenReferences(scanFiles(after))).toEqual([]);
    expect(diffVerdicts(scanFiles(before), scanFiles(after), renameClient)).toEqual([]);
  });

  describe("a relative Markdown link only Obsidian can still read", () => {
    const overview = "Projects/Overview.md";

    test("left as it was after a move, a shorter path still finds the file: only the diff can tell", () => {
      const before = { ...base, [overview]: "![a](Client%20A/_assets/photo.png)\n" };
      const after = scanFiles(movedWithoutRewriting(before, moveClient));
      expect(after.map((r) => [r.verdict, r.reach])).toEqual([["ok", "shorter"]]);
      expect(brokenReferences(after)).toEqual([]);
      expect(diffVerdicts(scanFiles(before), after, moveClient).map((c) => c.what)).toEqual(["reach"]);
    });

    test("rewritten by hand to the right depth, it's clean", () => {
      const before = { ...base, [overview]: "![a](Client%20A/_assets/photo.png)\n" };
      const fixed = { ...movedWithoutRewriting(before, moveClient), [overview]: "![a](../Archive/Old/Client%20A/_assets/photo.png)\n" };
      expect(diffVerdicts(scanFiles(before), scanFiles(fixed), moveClient)).toEqual([]);
    });

    test("rewritten to the wrong depth, it may still work from the root", () => {
      const before = { ...base, "Archive/Page.md": "[a](../Projects/Client%20A/Brief.md)\n" };
      const after = scanFiles({ ...before, "Archive/Page.md": "[a](Projects/Client%20A/Brief.md)\n" });
      expect(after.filter((r) => r.source === "Archive/Page.md").map((r) => [r.verdict, r.reach])).toEqual([["ok", "root"]]);
      expect(brokenReferences(after)).toEqual([]);
      expect(diffVerdicts(scanFiles(before), after).map((c) => c.what)).toEqual(["reach"]);
    });

    test("a definition and an image are held to the same rule", () => {
      const moves: Moves = { "Page.md": "Sub/Page.md" };
      const files: Files = { "Page.md": "![a](x.png)\n\n[d]: y.md\n", "x.png": "", "y.md": "" };
      expect(diffVerdicts(scanFiles(files), scanFiles(movedWithoutRewriting(files, moves)), moves).map((c) => c.what)).toEqual(["reach", "reach"]);
    });

    test("a link Obsidian wrote by a shorter path may stay that way", () => {
      const moves: Moves = { "A/Brief.md": "B/Brief.md" };
      const files: Files = { "A/Brief.md": "", "Page.md": "[a](Brief.md)\n" };
      expect(scanFiles(files).find((r) => r.source === "Page.md")?.reach).toBe("shorter");
      expect(diffVerdicts(scanFiles(files), scanFiles(movedWithoutRewriting(files, moves)), moves)).toEqual([]);
    });

    test("a link from the root may turn relative", () => {
      const before = scanFiles({ "A/Page.md": "[a](B/x.md)\n", "B/x.md": "" });
      const after = scanFiles({ "A/Page.md": "[a](../B/x.md)\n", "B/x.md": "" });
      expect(before[0].reach).toBe("root");
      expect(after[0].reach).toBe("relative");
      expect(diffVerdicts(before, after)).toEqual([]);
    });

    test("a wikilink has no such duty", () => {
      const moves: Moves = { "A/Brief.md": "B/Brief.md" };
      const files: Files = { "A/Brief.md": "", "A/Page.md": "[[Brief]]\n" };
      const after = scanFiles(movedWithoutRewriting(files, moves));
      expect(after[0].reach).toBe("shorter");
      expect(diffVerdicts(scanFiles(files), after, moves)).toEqual([]);
    });
  });

  describe("how a reference reached its target", () => {
    test.each<[string, string, string, Files, string | null]>([
      ["next to the page", "[[Brief]]", "A/Page.md", { "A/Brief.md": "" }, "relative"],
      ["./", "[a](./Brief.md)", "A/Page.md", { "A/Brief.md": "" }, "relative"],
      ["../", "[a](../Brief.md)", "A/Page.md", { "Brief.md": "" }, "relative"],
      ["the page itself", "[[#Goals]]", "A/Page.md", {}, "relative"],
      ["at the root, relative wins", "[[Brief]]", "Page.md", { "Brief.md": "" }, "relative"],
      ["from the root", "[[Brief]]", "A/Page.md", { "Brief.md": "" }, "root"],
      ["/", "[[/Brief]]", "A/Page.md", { "Brief.md": "" }, "root"],
      ["a shorter path", "[[Brief]]", "A/Page.md", { "B/Brief.md": "" }, "shorter"],
      ["a folder next to the page", "[a](B/)", "A/Page.md", { "A/B/x.md": "" }, "relative"],
      ["a folder from the root", "[a](B/)", "A/Page.md", { "B/x.md": "" }, "root"],
      ["an exact HTML path", '<img src="x.png">', "Page.md", { "x.png": "" }, "relative"],
      ["an exact HTML path from the root", '<img src="/x.png">', "A/Page.md", { "x.png": "" }, "root"],
      ["a plain cover", "---\ncover: x.png\n---", "Page.md", { "x.png": "" }, "relative"],
      ["nothing there", "[[Gone]]", "Page.md", {}, null],
      ["a URL", "[a](https://e.com)", "Page.md", {}, null],
      ["outside", "[a](../x.md)", "Page.md", {}, null],
      ["two matches", "[[Brief]]", "Page.md", { "A/Brief.md": "", "B/Brief.md": "" }, null],
    ])("%s", (_name, text, at, others, reach) => {
      expect(single(`${text.replaceAll("\\n", "\n")}\n`, others, at).reach).toBe(reach);
    });
  });

  describe("a link in a page that moved to another depth", () => {
    const moves: Moves = { "Projects/Client A/Brief.md": "Projects/Client A/Deep/Brief.md" };
    const withLink = (text: string): Files => ({ ...base, "Projects/Client A/Brief.md": text });
    const moved = (text: string): Files => {
      const files = movedWithoutRewriting(withLink("x"), moves);
      files["Projects/Client A/Deep/Brief.md"] = text;
      return files;
    };
    const beforeScan = scanFiles(withLink("[home](../../Home.md)\n"));

    test("the right depth is clean", () => {
      const after = scanFiles(moved("[home](../../../Home.md)\n"));
      expect(brokenReferences(after)).toEqual([]);
      expect(diffVerdicts(beforeScan, after, moves)).toEqual([]);
    });

    test("left as it was, it's missing", () => {
      const after = scanFiles(moved("[home](../../Home.md)\n"));
      expect(brokenReferences(after).map((r) => r.verdict)).toEqual(["missing"]);
    });

    test("too few levels: missing", () => {
      const after = scanFiles(moved("[home](../Home.md)\n"));
      expect(brokenReferences(after).map((r) => r.verdict)).toEqual(["missing"]);
      expect(diffVerdicts(beforeScan, after, moves).map((c) => c.what)).toEqual(["verdict"]);
    });

    test("too many levels: outside", () => {
      const after = scanFiles(moved("[home](../../../../Home.md)\n"));
      expect(brokenReferences(after).map((r) => r.verdict)).toEqual(["outside"]);
      expect(diffVerdicts(beforeScan, after, moves).map((c) => c.what)).toEqual(["verdict"]);
    });

    test("landing on another page with the same name: only the diff can tell", () => {
      const files = { ...moved("[home](../../Home.md)\n"), "Projects/Home.md": "Another\n" };
      const after = scanFiles(files);
      expect(brokenReferences(after)).toEqual([]);
      const before = scanFiles({ ...withLink("[home](../../Home.md)\n"), "Projects/Home.md": "Another\n" });
      expect(diffVerdicts(before, after, moves).map((c) => c.what)).toEqual(["target"]);
    });

    test("a moved page's cover at the wrong depth", () => {
      const beforeCover = scanFiles(withLink('---\ncover: "_assets/cover.jpg"\n---\n'));
      const stale = scanFiles(moved('---\ncover: "_assets/cover.jpg"\n---\n'));
      expect(brokenReferences(stale).map((r) => r.verdict)).toEqual(["missing"]);
      expect(diffVerdicts(beforeCover, stale, moves).map((c) => c.what)).toEqual(["verdict"]);
      const fixed = scanFiles(moved('---\ncover: "../_assets/cover.jpg"\n---\n'));
      expect(brokenReferences(fixed)).toEqual([]);
      expect(diffVerdicts(beforeCover, fixed, moves)).toEqual([]);
    });
  });

  test.each([
    ["a fence", "```\n[[Client A/Brief]]\n[a](Client%20A/Brief.md)\n```\n"],
    ["a code span", "`[[Client A/Brief]]` and `[a](Client%20A/Brief.md)`\n"],
    ["indented code", "Text\n\n    [[Client A/Brief]]\n"],
    ["escaped syntax", "\\[\\[Client A/Brief]]\n"],
  ])("a stale link in %s is not reported", (_name, text) => {
    const before = { ...base, "Projects.md": text };
    const after = movedWithoutRewriting(before, renameClient);
    expect(brokenReferences(scanFiles(after))).toEqual([]);
    expect(diffVerdicts(scanFiles(before), scanFiles(after), renameClient)).toEqual([]);
  });
});

describe("diffVerdicts", () => {
  const twoPages: Files = { "X.md": "", "Y.md": "" };

  test("nothing changed", () => {
    const files = { ...twoPages, "Page.md": '---\nup: "[[X]]"\n---\n[a](X.md) ![[Y]] [[Gone]] [b](https://e.com) [c](../out.md)\n' };
    expect(diffVerdicts(scanFiles(files), scanFiles(files))).toEqual([]);
  });

  test("a changed verdict carries both references", () => {
    const [change] = diffVerdicts(scanFiles({ ...twoPages, "Page.md": "[[X]]\n" }), scanFiles({ ...twoPages, "Page.md": "[[Gone]]\n" }));
    expect(change.what).toBe("verdict");
    expect(change.before).toMatchObject({ verdict: "ok", written: "X" });
    expect(change.after).toMatchObject({ verdict: "missing", written: "Gone" });
  });

  test("two targets swapped both show up", () => {
    const before = scanFiles({ ...twoPages, "Page.md": "[a](X.md) [b](Y.md)\n" });
    const after = scanFiles({ ...twoPages, "Page.md": "[a](Y.md) [b](X.md)\n" });
    expect(diffVerdicts(before, after).map((c) => c.what)).toEqual(["target", "target"]);
  });

  test("a rewrite pointing at the wrong existing page shows up, though nothing is broken", () => {
    const after = scanFiles({ ...twoPages, "Page.md": "[[Y]]\n" });
    expect(brokenReferences(after)).toEqual([]);
    expect(diffVerdicts(scanFiles({ ...twoPages, "Page.md": "[[X]]\n" }), after).map((c) => c.what)).toEqual(["target"]);
  });

  test.each([
    ["an alias lost", "[[X|x]]", "[[X]]"],
    ["a heading lost", "[[X#Goals]]", "[[X]]"],
    ["a block lost", "[[X#^abc]]", "[[X]]"],
    ["a width lost", "![[X|300]]", "![[X]]"],
    ["a \\| turned into |", "| [[X\\|x]] |", "| [[X|x]] |"],
    ["a Markdown anchor lost", "[a](X.md#Goals)", "[a](X.md)"],
  ])("%s", (_name, was, now) => {
    const before = scanFiles({ ...twoPages, "Page.md": `${was}\n` });
    const after = scanFiles({ ...twoPages, "Page.md": `${now}\n` });
    expect(diffVerdicts(before, after).map((c) => c.what)).toEqual(["suffix"]);
  });

  test("an ambiguous reference whose candidates change shows up", () => {
    // Still ambiguous, but between other files: a rewrite that settled nothing and moved the question.
    const before = scanFiles({ "A/Note.md": "", "B/Note.md": "", "Page.md": "[[Note]]\n" });
    const after = scanFiles({ "A/Note.md": "", "C/Note.md": "", "Page.md": "[[Note]]\n" });
    expect(diffVerdicts(before, after).map((c) => c.what)).toEqual(["target"]);
    // The same candidates once moved are no change.
    expect(diffVerdicts(before, after, { "B/Note.md": "C/Note.md" })).toEqual([]);
  });

  test("a wikilink turned into a Markdown link", () => {
    const before = scanFiles({ ...twoPages, "Page.md": "[[X]]\n" });
    const after = scanFiles({ ...twoPages, "Page.md": "[a](X.md)\n" });
    expect(diffVerdicts(before, after).map((c) => c.what)).toEqual(["kind"]);
  });

  test("a rewritten URL", () => {
    const before = scanFiles({ "Page.md": "[a](https://e.com/x)\n" });
    const after = scanFiles({ "Page.md": "[a](https://e.com/y)\n" });
    expect(diffVerdicts(before, after).map((c) => c.what)).toEqual(["target"]);
  });

  test("a rewrite of a link out of the workspace: the target is compared from the root", () => {
    const moves: Moves = { "Page.md": "Deep/Page.md" };
    const before = scanFiles({ "Page.md": "[a](../out.md)\n" });
    expect(diffVerdicts(before, scanFiles({ "Deep/Page.md": "[a](../../out.md)\n" }), moves)).toEqual([]);
    expect(diffVerdicts(before, scanFiles({ "Deep/Page.md": "[a](../../other.md)\n" }), moves).map((c) => c.what)).toEqual(["target"]);
  });

  test("a reference added or removed", () => {
    const one = scanFiles({ ...twoPages, "Page.md": "[[X]]\n" });
    const two = scanFiles({ ...twoPages, "Page.md": "[[X]] [[Y]]\n" });
    expect(diffVerdicts(one, two).map((c) => c.what)).toEqual(["added"]);
    expect(diffVerdicts(two, one).map((c) => c.what)).toEqual(["removed"]);
  });

  test("a page moved without saying so reads as removed and added", () => {
    const changes = diffVerdicts(scanFiles({ ...twoPages, "Page.md": "[[X]]\n" }), scanFiles({ ...twoPages, "New.md": "[[X]]\n" }));
    expect(changes.map((c) => c.what).sort()).toEqual(["added", "removed"]);
  });

  test("a page whose name changed its normalization or case in the move is still the same page", () => {
    const moves: Moves = { "Page.md": "page.md" };
    expect(diffVerdicts(scanFiles({ ...twoPages, "Page.md": "[[X]]\n" }), scanFiles({ ...twoPages, "page.md": "[[X]]\n" }), moves)).toEqual([]);
  });

  test("moves apply to folders on segment boundaries only", () => {
    const moves: Moves = { Client: "Other" };
    const before = scanFiles({ "Client A.md": "", "Page.md": "[[Client A]]\n" });
    expect(diffVerdicts(before, scanFiles({ "Client A.md": "", "Page.md": "[[Client A]]\n" }), moves)).toEqual([]);
  });

  test("the longest move wins", () => {
    const moves: Moves = { A: "B", "A/x.md": "C/y.md" };
    const before = scanFiles({ "A/x.md": "", "Page.md": "[a](A/x.md)\n" });
    expect(diffVerdicts(before, scanFiles({ "C/y.md": "", "Page.md": "[a](C/y.md)\n" }), moves)).toEqual([]);
  });

  test("a rename that makes a bare name ambiguous", () => {
    const moves: Moves = { "B/Other.md": "B/Brief.md" };
    const files = { "A/Brief.md": "", "B/Other.md": "", "Page.md": "[[Brief]]\n" };
    const changes = diffVerdicts(scanFiles(files), scanFiles(movedWithoutRewriting(files, moves)), moves);
    expect(changes.map((c) => c.what)).toEqual(["verdict"]);
    expect(changes[0].after).toMatchObject({ verdict: "ambiguous", candidates: ["A/Brief.md", "B/Brief.md"] });
  });

  test("a rename that leaves a bare name finding another file with that name", () => {
    const moves: Moves = { "A/Brief.md": "A/Summary.md" };
    const files = { "A/Brief.md": "", "B/Brief.md": "", "A/Page.md": "[[Brief]]\n" };
    const after = scanFiles(movedWithoutRewriting(files, moves));
    expect(brokenReferences(after)).toEqual([]);
    expect(diffVerdicts(scanFiles(files), after, moves).map((c) => c.what)).toEqual(["target"]);
  });
});

describe("delete and restore", () => {
  const trash = ".trash/2026-11-03 10.00.00 deleted";
  const deleted = ["Projects/Client A.md", "Projects/Client A"];

  const workspace: Files = {
    "Home.md": [
      "---",
      'up: "[[Client A]]"',
      'cover: "Projects/Client A/_assets/cover.jpg"',
      "---",
      "[[Client A/Brief]] ![[photo.png|300]] [x](Projects/Client%20A.md) [[Projects]] [y](Projects.md)",
      '<img src="Projects/Client%20A/_assets/photo.png">',
      "",
    ].join("\n"),
    "Projects.md": "[Client A](Client%20A.md)\n",
    "Projects/Client A.md": "[[Projects]] [[Client A/Brief]]\n",
    "Projects/Client A/Brief.md": "[up](../Client%20A.md)\n",
    "Projects/Client A/_assets/photo.png": PNG,
    "Projects/Client A/_assets/cover.jpg": PNG,
  };

  /** The delete FORMAT describes: moved under `.trash/`, nothing rewritten. */
  function trashed(files: Files): Files {
    const out: Files = {};
    for (const [file, content] of Object.entries(files)) {
      out[deleted.some((d) => file === d || file.startsWith(`${d}/`)) ? `${trash}/${file}` : file] = content;
    }
    return out;
  }

  const before = scanFiles(workspace);
  const after = scanFiles(trashed(workspace));

  test("starts clean", () => {
    expect(brokenReferences(before)).toEqual([]);
  });

  test("breaks exactly the links into the deleted pages", () => {
    expect(brokenReferences(after).map((r) => [r.source, r.kind, r.written])).toEqual([
      ["Home.md", "frontmatterLink", "Client A"],
      ["Home.md", "frontmatterPath", "Projects/Client A/_assets/cover.jpg"],
      ["Home.md", "wikilink", "Client A/Brief"],
      ["Home.md", "embed", "photo.png|300"],
      ["Home.md", "markdownLink", "Projects/Client%20A.md"],
      ["Home.md", "htmlAttribute", "Projects/Client%20A/_assets/photo.png"],
      ["Projects.md", "markdownLink", "Client%20A.md"],
    ]);
    expect(brokenReferences(after).every((r) => r.verdict === "missing")).toBe(true);
  });

  test("the pages in .trash aren't scanned, and their links are gone with them", () => {
    expect(after.some((r) => r.source.startsWith(".trash"))).toBe(false);
    const gone = diffVerdicts(before, after).filter((c) => c.what === "removed").map((c) => c.before?.source);
    expect(gone).toEqual(["Projects/Client A.md", "Projects/Client A.md", "Projects/Client A/Brief.md"]);
  });

  test("every change is explained by the delete", () => {
    expect(changesOutside(diffVerdicts(before, after), deleted)).toEqual([]);
  });

  test("a link into a page that wasn't deleted is not explained", () => {
    const alsoGone = { ...trashed(workspace) };
    delete alsoGone["Projects.md"];
    const changes = diffVerdicts(before, scanFiles(alsoGone));
    expect(changesOutside(changes, deleted).map((c) => [c.what, c.before?.written])).toEqual([
      ["verdict", "Projects"],
      ["verdict", "Projects.md"],
      ["removed", "Client%20A.md"],
    ]);
  });

  test("a surviving page losing its card is not explained: a delete never rewrites other pages", () => {
    const rewritten = { ...trashed(workspace), "Projects.md": "\n" };
    const changes = changesOutside(diffVerdicts(before, scanFiles(rewritten)), deleted);
    expect(changes.map((c) => [c.what, c.before?.source])).toEqual([["removed", "Projects.md"]]);
  });

  test("a surviving page's link rewritten, keeping the target, is not explained", () => {
    const rewritten = { ...trashed(workspace), "Projects.md": "[[Client A]]\n" };
    const changes = changesOutside(diffVerdicts(before, scanFiles(rewritten)), deleted);
    expect(changes.map((c) => c.what)).toEqual(["kind"]);
  });

  test("a link that was ambiguous between a deleted page and another is explained", () => {
    const files: Files = { "Page.md": "[[Brief]]\n", "A/Brief.md": "", "B/Brief.md": "" };
    const gone: Files = { "Page.md": "[[Brief]]\n", ".trash/d/A/Brief.md": "", "B/Brief.md": "" };
    const changes = diffVerdicts(scanFiles(files), scanFiles(gone));
    expect(changes.map((c) => c.what)).toEqual(["verdict"]);
    expect(changesOutside(changes, ["A/Brief.md"])).toEqual([]);
  });

  test("a path that only starts like a deleted one is not inside it", () => {
    const files: Files = { "Page.md": "[[Client AB]]\n", "Client AB.md": "" };
    const gone: Files = { "Page.md": "[[Client AB]]\n" };
    expect(changesOutside(diffVerdicts(scanFiles(files), scanFiles(gone)), ["Client A"])).toHaveLength(1);
  });

  test("a restore brings back the original verdicts", () => {
    expect(diffVerdicts(before, scanFiles(workspace))).toEqual([]);
  });

  test("restoring only part of it isn't the same", () => {
    const partly = { ...trashed(workspace) };
    partly["Projects/Client A.md"] = partly[`${trash}/Projects/Client A.md`];
    delete partly[`${trash}/Projects/Client A.md`];
    expect(diffVerdicts(before, scanFiles(partly)).length).toBeGreaterThan(0);
  });

  test("a restore as Name (2) is a move, which the links don't follow", () => {
    const moves: Moves = { "Projects/Client A.md": "Projects/Client A (2).md", "Projects/Client A": "Projects/Client A (2)" };
    const changes = diffVerdicts(before, scanFiles(movedWithoutRewriting(workspace, moves)), moves);
    expect(changes.length).toBeGreaterThan(0);
  });
});

describe("on real files", () => {
  test("reads what readTree returns: bytes, hidden entries, empty folders and symlinks", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "link-oracle-"));
    try {
      await writeTree(dir, {
        "Home.md": '---\ncover: "Client A/_assets/cover.jpg"\n---\n[[Brief]] [a](Client%20A/Brief.md) [[Gone]] ![a](.obsidian/x.png) [b](Empty/) [c](Linked.md)\n',
        "Client A.md": "",
        "Client A/Brief.md": "[up](../Home.md)\n",
        "Client A/_assets/cover.jpg": { base64: "iVBORw0KGgo=" },
        ".obsidian/x.png": { base64: "iVBORw0KGgo=" },
        ".trash/d/Old.md": "[[Gone]]\n",
        ".notebook-root.md": '---\norder:\n  - "[[Gone]]"\n---\n',
        Empty: { dir: true },
        "Linked.md": { symlink: "Home.md" },
      });
      const workspace: Workspace = await readTree(dir);
      const references = scanWorkspace(workspace);
      expect(references.map((r) => [r.source, r.kind, r.verdict, r.target])).toEqual([
        ["Client A/Brief.md", "markdownLink", "ok", "Home.md"],
        ["Home.md", "frontmatterPath", "ok", "Client A/_assets/cover.jpg"],
        ["Home.md", "wikilink", "ok", "Client A/Brief.md"],
        ["Home.md", "markdownLink", "ok", "Client A/Brief.md"],
        ["Home.md", "wikilink", "missing", null],
        ["Home.md", "markdownImage", "ok", ".obsidian/x.png"],
        ["Home.md", "markdownLink", "ok", "Empty"],
        ["Home.md", "markdownLink", "ok", "Linked.md"],
      ]);
      expect(brokenReferences(references).map((r) => r.written)).toEqual(["Gone"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("independence", () => {
  test("the oracle imports nothing from the app", async () => {
    const source = await fs.readFile(path.join(import.meta.dirname, "linkOracle.ts"), "utf8");
    // Every module the file names: imports over several lines, re-exports,
    // side-effect and dynamic imports too.
    const specifiers = [...source.matchAll(/(?:^|[^\w.])(?:from|import)\s*\(?\s*["']([^"'\n]+)["']/gm)].map((m) => m[1]);
    expect([...new Set(specifiers)].sort()).toEqual(["./workspaceTree.ts", "remark-parse", "unified"]);
  });
});
