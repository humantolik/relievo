import { describe, expect, test } from "vitest";
import type { TrashEvent } from "../lib/api";
import { indexOfPaths } from "../lib/linkResolver";
import type { TreeEntry } from "../lib/pageTree";
import { cardTarget, linkNote, linkTarget, pageToMake, trashEventFor, webUrl, type ClickedLink, type LinkTarget } from "./linkTarget";

const index = indexOfPaths([
  "Projects.md",
  "Projects/Client A.md",
  "Projects/Client A/Brief.md",
  "Projects/Client A/_assets/photo.png",
  "Projects/Report.pdf",
  "Archive/Brief.md",
  "Q1:Q2.md",
  "javascript:void.md",
  "Notes/Brief.md",
  "Нотатки.md",
]);

const md = (href: string): ClickedLink => ({ kind: "markdown", href });
const wiki = (source: string): ClickedLink => ({ kind: "wikilink", source });
const from = (page: string, link: ClickedLink) => linkTarget(index, page, link);

describe("a Markdown link", () => {
  test.each<[string, string, LinkTarget]>([
    ["Projects.md", "Projects/Client%20A.md", { kind: "page", path: "Projects/Client A.md", fragment: "" }],
    ["Projects/Client A.md", "Client%20A/Brief.md#Next%20steps", { kind: "page", path: "Projects/Client A/Brief.md", fragment: "Next%20steps" }],
    // Relative first, then from the root, then a name only one page has.
    ["Projects/Client A.md", "Projects/Client%20A/Brief.md", { kind: "page", path: "Projects/Client A/Brief.md", fragment: "" }],
    ["Archive/Brief.md", "../Нотатки.md", { kind: "page", path: "Нотатки.md", fragment: "" }],
    ["Projects.md", "./Q1:Q2.md", { kind: "page", path: "Q1:Q2.md", fragment: "" }],
    // Not a URL scheme: a page named so on disk (Finder's ":").
    ["Projects.md", "Q1:Q2.md", { kind: "page", path: "Q1:Q2.md", fragment: "" }],
    // Even one that starts like a scheme: it only ever opens in the app.
    ["Projects.md", "javascript:void.md", { kind: "page", path: "javascript:void.md", fragment: "" }],
    ["Projects.md", "javascript:void", { kind: "page", path: "javascript:void.md", fragment: "" }],
    // Letter case and a left-out .md, as Obsidian reads them.
    ["Projects.md", "projects/client%20a", { kind: "page", path: "Projects/Client A.md", fragment: "" }],
  ])("on %s to %s opens the page", (page, href, target) => {
    expect(from(page, md(href))).toEqual(target);
  });

  test.each([
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["HTTP://Example.com", "http://example.com/"],
    ["https://example.com/a b", "https://example.com/a%20b"],
    ["mailto:me@example.com", "mailto:me@example.com"],
    ["MAILTO:me@example.com", "mailto:me@example.com"],
  ])("to %s opens the browser or mail app with %s", (href, url) => {
    expect(from("Projects.md", md(href))).toEqual({ kind: "web", url });
  });

  test.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "javascript://%0Aalert(1)",
    "file:///etc/passwd",
    "obsidian://open?vault=Notes&file=Brief",
    "data:text/html,<script>alert(1)</script>",
    "tel:+380441234567",
    "ftp://example.com/file",
    "vbscript:msgbox(1)",
    "//example.com/page",
    // Not a website: no "//" after the scheme (a browser would add them).
    "https:example.com",
  ])("to %s is never opened", (href) => {
    const target = from("Projects.md", md(href));
    expect(target.kind).toBe("refused");
    expect(linkNote(target)).toBe(`Links like this aren't opened: ${href}`);
  });

  test.each(["/Users/me/Notes/Brief.md", "../../Outside.md", "C:\\Users\\me\\Brief.md"])(
    "to %s points outside the workspace",
    (href) => {
      expect(from("Projects/Client A.md", md(href))).toEqual({ kind: "outside", href });
    },
  );

  test("to a page that isn't there is missing", () => {
    const target = from("Projects/Client A.md", md("Client%20A/Missing%20page.md"));
    expect(target).toEqual({ kind: "missing", name: "Projects/Client A/Missing page.md" });
    expect(linkNote(target)).toBe("There is no page “Projects/Client A/Missing page” in this notebook.");
  });

  test("to a name several pages have is ambiguous, naming them", () => {
    const target = from("Projects.md", md("Brief.md"));
    expect(target).toEqual({
      kind: "ambiguous",
      name: "Brief.md",
      candidates: ["Archive/Brief.md", "Notes/Brief.md", "Projects/Client A/Brief.md"],
    });
    expect(linkNote(target)).toBe(
      '"Brief.md" matches more than one page: Archive/Brief.md, Notes/Brief.md, Projects/Client A/Brief.md.',
    );
  });

  test("to a file that isn't a page, or a folder, opens nothing and says so", () => {
    const pdf = from("Projects.md", md("Projects/Report.pdf"));
    expect(pdf).toEqual({ kind: "file", path: "Projects/Report.pdf" });
    expect(linkNote(pdf)).toBe("Projects/Report.pdf isn't a page. Opening other files from a link isn't supported yet.");
    const image = from("Projects/Client A.md", md("Client%20A/_assets/photo.png"));
    expect(image).toEqual({ kind: "file", path: "Projects/Client A/_assets/photo.png" });
    const folder = from("Projects.md", md("Archive/"));
    expect(folder).toEqual({ kind: "folder", path: "Archive" });
    expect(linkNote(folder)).toBe("Archive is a folder, not a page.");
  });

  test.each(["#Goals", "", "?x", "Projects.md#Goals"])("to %s is a place on the same page", (href) => {
    const target = from("Projects.md", md(href));
    expect(target.kind).toBe("self");
    expect(linkNote(target)).toBeNull();
  });
});

describe("a wikilink", () => {
  test.each<[string, string, LinkTarget]>([
    ["Projects.md", "[[Client A]]", { kind: "page", path: "Projects/Client A.md", fragment: "" }],
    ["Projects.md", "[[Client A#Goals|the client]]", { kind: "page", path: "Projects/Client A.md", fragment: "Goals" }],
    ["Projects.md", "[[Client A#^block1]]", { kind: "page", path: "Projects/Client A.md", fragment: "^block1" }],
    ["Projects.md", "[[Projects/Client A/Brief]]", { kind: "page", path: "Projects/Client A/Brief.md", fragment: "" }],
    ["Archive/Brief.md", "[[/Нотатки]]", { kind: "page", path: "Нотатки.md", fragment: "" }],
    ["Projects.md", "[[Q1:Q2]]", { kind: "page", path: "Q1:Q2.md", fragment: "" }],
    // In a table cell the bar is escaped.
    ["Projects.md", "[[Client A\\|the client]]", { kind: "page", path: "Projects/Client A.md", fragment: "" }],
  ])("on %s, %s opens the page", (page, source, target) => {
    expect(from(page, wiki(source))).toEqual(target);
  });

  test("to a name several pages have is ambiguous", () => {
    expect(from("Projects.md", wiki("[[Brief]]"))).toEqual({
      kind: "ambiguous",
      name: "Brief",
      candidates: ["Archive/Brief.md", "Notes/Brief.md", "Projects/Client A/Brief.md"],
    });
  });

  test("to a page that isn't there is missing, named as written", () => {
    const target = from("Projects.md", wiki("[[New idea|an idea]]"));
    expect(target).toEqual({ kind: "missing", name: "New idea" });
    expect(linkNote(target)).toBe("There is no page “New idea” in this notebook.");
  });

  test("a URL in a wikilink is no website: it isn't opened", () => {
    expect(from("Projects.md", wiki("[[https://example.com]]")).kind).toBe("outside");
    expect(from("Projects.md", wiki("[[javascript:alert(1)]]")).kind).toBe("missing");
  });

  test("to a heading on the same page", () => {
    expect(from("Projects.md", wiki("[[#Goals]]"))).toEqual({ kind: "self", fragment: "Goals" });
  });

  test("to a file that isn't a page", () => {
    expect(from("Projects.md", wiki("[[Report.pdf]]"))).toEqual({ kind: "file", path: "Projects/Report.pdf" });
  });
});

describe("a link into a folder the app stays out of (.notebookignore)", () => {
  // Only the folder and its own page are listed; Layer/Keys is a shortcut, so it isn't.
  const ruled = indexOfPaths(["Home.md", "Code/Code.md", "Projects/Plan.md", "Marble/Code/app/README.md"], ["Code", "Layer"], ["Code", "Layer/Keys"]);
  const at = (page: string, link: ClickedLink) => linkTarget(ruled, page, link);

  test.each<[string, ClickedLink, string]>([
    ["Home.md", md("./Code/app/README.md"), "Code/app/README.md"],
    ["Home.md", md("Code/app/README.md#Goals"), "Code/app/README.md"],
    ["Projects/Plan.md", md("../Code/HANDOFF.md"), "Code/HANDOFF.md"],
    ["Projects/Plan.md", md("Code/HANDOFF.md"), "Code/HANDOFF.md"],
    ["Projects/Plan.md", md("../code/shot%201.png"), "code/shot 1.png"],
    ["Projects/Plan.md", wiki("[[Code/app/README|r]]"), "Code/app/README"],
    ["Projects/Plan.md", wiki("[[../Code/app/README#Goals]]"), "Code/app/README"],
    ["Projects/Plan.md", wiki("[[/Code/app/README]]"), "Code/app/README"],
    ["Projects/Plan.md", md("../Layer/Keys/"), "Layer/Keys"],
    ["Projects/Plan.md", md("../Layer/Keys/Keys.md"), "Layer/Keys/Keys.md"],
  ])("on %s, %o says where it leads and offers nothing", (page, link, path) => {
    expect(at(page, link)).toEqual({ kind: "ignored", path });
    expect(linkNote(at(page, link))).toBe(`The app stays out of ${path} (.notebookignore), so it isn't opened here.`);
    // Not a card that says "Page not found" with Restore or Remove card.
    expect(cardTarget(ruled, page, link)).toBeNull();
  });

  test("the folder and its own page are part of the notebook", () => {
    expect(at("Home.md", md("./Code/Code.md"))).toEqual({ kind: "page", path: "Code/Code.md", fragment: "" });
    expect(at("Home.md", md("./Code/"))).toEqual({ kind: "folder", path: "Code" });
  });

  test("anywhere else, what isn't there is missing", () => {
    expect(at("Projects/Plan.md", md("./Code/x.md"))).toEqual({ kind: "missing", name: "Projects/Code/x.md" });
    expect(at("Home.md", md("./Codex/x.md"))).toEqual({ kind: "missing", name: "Codex/x.md" });
    const without = indexOfPaths(["Home.md"], ["Code"]);
    expect(linkTarget(without, "Home.md", md("./Code/app/README.md"))).toEqual({ kind: "missing", name: "Code/app/README.md" });
  });
});

describe("webUrl", () => {
  test.each([" https://example.com", "\thttps://example.com", "java\nscript:alert(1)", "https:x", "mailto"])(
    "%j is no web link",
    (href) => {
      expect(webUrl(href)).toBeNull();
    },
  );
});

test("an ambiguous note names the first few candidates", () => {
  const candidates = ["a/X.md", "b/X.md", "c/X.md", "d/X.md", "e/X.md", "f/X.md"];
  expect(linkNote({ kind: "ambiguous", name: "X", candidates })).toBe(
    '"X" matches more than one page: a/X.md, b/X.md, c/X.md, d/X.md and 2 more.',
  );
});

describe("cardTarget: what a lone link draws as (FORMAT \"Subpage cards\")", () => {
  const card = (link: ClickedLink, page = "Projects.md") => cardTarget(index, page, link);

  test.each<[string, ClickedLink, string]>([
    ["a Markdown link", md("Projects/Client%20A.md"), "Projects/Client A.md"],
    ["one without .md that finds a page", md("Projects/Client%20A"), "Projects/Client A.md"],
    ["one with a query", md("Projects/Client%20A.md?x=1"), "Projects/Client A.md"],
    ["one with an empty fragment", md("Projects/Client%20A.md#"), "Projects/Client A.md"],
    ["a wikilink", wiki("[[Client A]]"), "Projects/Client A.md"],
    ["a wikilink with an alias", wiki("[[Client A|the client]]"), "Projects/Client A.md"],
    ["a wikilink with .md", wiki("[[Client A.md]]"), "Projects/Client A.md"],
    ["a wikilink with an empty heading", wiki("[[Client A#]]"), "Projects/Client A.md"],
    ["a sibling", md("%D0%9D%D0%BE%D1%82%D0%B0%D1%82%D0%BA%D0%B8.md"), "Нотатки.md"],
    ["the page it is on", md("Projects.md"), "Projects.md"],
    ["a name with ':'", md("./Q1:Q2.md"), "Q1:Q2.md"],
  ])("%s", (_, link, path) => {
    expect(card(link)).toEqual({ kind: "page", path });
  });

  test.each<[string, ClickedLink]>([
    ["a #heading", md("Projects/Client%20A.md#Goals")],
    ["a ^block", md("Projects/Client%20A.md#^abc")],
    ["a heading on this page", md("#Goals")],
    ["a wikilink's #heading", wiki("[[Client A#Goals]]")],
    ["a wikilink's #^block", wiki("[[Client A#^abc]]")],
    ["a wikilink's ^block", wiki("[[Client A^abc]]")],
    ["a wikilink to a heading on this page", wiki("[[#Goals]]")],
    ["no destination", md("")],
    ["a query alone", md("?x=1")],
    ["a website", md("https://example.com/Page.md")],
    ["a mail address", md("mailto:me@example.com")],
    ["another scheme", md("obsidian://open?file=Page.md")],
    ["a file that isn't a page", md("Projects/Report.pdf")],
    ["a wikilink to one", wiki("[[Report.pdf]]")],
    ["a folder", md("Projects/")],
    ["a path out of the workspace", md("../Out.md")],
    ["an absolute path", md("/tmp/Out.md")],
    ["a missing file that isn't a page", md("Missing.pdf")],
    ["a Markdown link that doesn't say .md and finds nothing", md("Missing")],
    ["a wikilink to a missing file that isn't a page", wiki("[[Missing.pdf]]")],
  ])("%s stays a plain link", (_, link) => {
    expect(card(link)).toBeNull();
  });

  test.each<[string, ClickedLink, string]>([
    ["a Markdown link", md("Missing.md"), "Missing.md"],
    ["one in a folder", md("Gone/Missing%20Page.md"), "Gone/Missing Page.md"],
    ["a wikilink", wiki("[[Nowhere]]"), "Nowhere"],
    ["a wikilink with .md", wiki("[[Nowhere.md]]"), "Nowhere.md"],
    ["a wikilink with a dot in the name", wiki("[[v1.2 notes]]"), "v1.2 notes"],
  ])("%s to a page that isn't there is missing", (_, link, name) => {
    expect(card(link)).toEqual({ kind: "missing", name });
  });

  test("a wikilink that matches more than one page is ambiguous", () => {
    expect(card(wiki("[[Brief]]"), "Projects.md")).toEqual({
      kind: "ambiguous",
      name: "Brief",
      candidates: ["Archive/Brief.md", "Notes/Brief.md", "Projects/Client A/Brief.md"],
    });
  });
});

describe("trashEventFor: which event a missing card's Restore takes back", () => {
  const file = (path: string): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "file" });
  const folder = (path: string, children: TreeEntry[]): TreeEntry => ({ name: path.slice(path.lastIndexOf("/") + 1), path, kind: "dir", children });
  const event = (name: string, kind: TrashEvent["kind"], entries: TreeEntry[]): TrashEvent => ({ folder: `.trash/${name}`, kind, entries });

  const older = event("2026-01-01 10.00.00 deleted", "deleted", [file("Gone.md")]);
  const newer = event("2026-01-02 10.00.00 deleted", "deleted", [file("Gone.md"), folder("Gone", [file("Gone/Kid.md")]), file("Other.md")]);
  const outside = event("2026-01-03 10.00.00 outside version", "outsideVersion", [file("Gone.md"), file("Copy.md")]);
  const unknown = event(".trash", "unknown", [file("Old.md"), file("Older.md")]);
  const events = [older, newer, outside, unknown];

  test("the newest deleted event that holds the page, whole", () => {
    expect(trashEventFor([older, newer, outside], "Home.md", md("Gone.md"))).toBe(newer);
    expect(trashEventFor([older, newer, outside], "Home.md", wiki("[[Gone]]"))).toBe(newer);
  });

  test("a subpage that went with its parent brings the parent's event", () => {
    expect(trashEventFor(events, "Home.md", md("Gone/Kid.md"))).toBe(newer);
    expect(trashEventFor(events, "Home.md", wiki("[[Kid]]"))).toBe(newer);
  });

  test("the link is read from its page", () => {
    expect(trashEventFor(events, "Deep/Home.md", md("../Gone.md"))).toBe(newer);
  });

  test("of entries of unknown origin, the one that holds it", () => {
    expect(trashEventFor(events, "Home.md", md("Old.md"))).toEqual({ ...unknown, entries: [file("Old.md")] });
  });

  test("copies set aside aren't what was deleted", () => {
    expect(trashEventFor(events, "Home.md", md("Copy.md"))).toBeNull();
  });

  test("not in the trash, or more than one page by that name: nothing", () => {
    expect(trashEventFor(events, "Home.md", md("Never.md"))).toBeNull();
    const twins = [event("a deleted", "deleted", [file("A/Twin.md"), file("B/Twin.md")])];
    expect(trashEventFor(twins, "Home.md", wiki("[[Twin]]"))).toBeNull();
    expect(trashEventFor([], "Home.md", md("Gone.md"))).toBeNull();
  });
});

// FORMAT "Names that aren't portable": a bare `?` opens the page named with it.
describe("a ? in a link", () => {
  const ws = indexOfPaths(["Notes.md", "What?.md", "photo.png", "Plan.md"]);
  const target = (href: string, page = "Notes.md") => linkTarget(ws, page, md(href));

  test.each<[string, LinkTarget]>([
    ["./What?.md", { kind: "page", path: "What?.md", fragment: "" }],
    ["What?.md", { kind: "page", path: "What?.md", fragment: "" }],
    ["./What?.md#Goals", { kind: "page", path: "What?.md", fragment: "Goals" }],
    ["What%3F.md", { kind: "page", path: "What?.md", fragment: "" }],
    ["Plan.md?x=1#y", { kind: "page", path: "Plan.md", fragment: "y" }],
    ["photo.png?v=2", { kind: "file", path: "photo.png" }],
  ])("%s", (href, expected) => {
    expect(target(href)).toEqual(expected);
  });

  test("a page named with it that isn't there is named whole; a query isn't", () => {
    expect(target("./Gone?.md")).toEqual({ kind: "missing", name: "Gone?.md" });
    expect(target("./Gone?.md#Goals")).toEqual({ kind: "missing", name: "Gone?.md" });
    expect(target("Gone.md?x=1")).toEqual({ kind: "missing", name: "Gone.md" });
    expect(target("Gone.png?v=2")).toEqual({ kind: "missing", name: "Gone.png" });
    const twins = indexOfPaths(["A/What?.md", "B/What?.md", "Notes.md"]);
    expect(linkTarget(twins, "Notes.md", md("What?.md"))).toEqual({ kind: "ambiguous", name: "What?.md", candidates: ["A/What?.md", "B/What?.md"] });
  });

  describe("to a page that isn't there, next to one named without the ?", () => {
    const live = indexOfPaths(["What.md", "Top.md"]);

    test.each<[string, string]>([
      ["./What?.md", "What?.md"],
      ["What?.md", "What?.md"],
      ["./What?.md#Goals", "What?.md"],
      ["./What?.md?v=2", "What?.md"],
    ])("%s neither opens What.md nor draws as its card", (href, name) => {
      expect(linkTarget(live, "Top.md", md(href))).toEqual({ kind: "missing", name });
    });

    test("it draws as missing, and Restore finds it", () => {
      expect(cardTarget(live, "Top.md", md("./What?.md"))).toEqual({ kind: "missing", name: "What?.md" });
      const event: TrashEvent = {
        folder: ".trash/2026-11-04 10.00.00 deleted",
        kind: "deleted",
        deleted: ["What?.md"],
        entries: [{ name: "What?.md", path: "What?.md", kind: "file" }],
      };
      expect(trashEventFor([event], "Top.md", md("./What?.md"))).toBe(event);
    });

    test("a query on the page without the ? is still one", () => {
      expect(linkTarget(live, "Top.md", md("What?v=2"))).toEqual({ kind: "page", path: "What.md", fragment: "" });
      expect(linkTarget(live, "Top.md", md("What.md?x=a.md"))).toEqual({ kind: "page", path: "What.md", fragment: "" });
    });
  });

  test("a lone one is a card", () => {
    expect(cardTarget(ws, "Notes.md", md("./What?.md"))).toEqual({ kind: "page", path: "What?.md" });
    expect(cardTarget(ws, "Notes.md", md("What%3F.md"))).toEqual({ kind: "page", path: "What?.md" });
    expect(cardTarget(ws, "Notes.md", md("./What?.md#Goals"))).toBeNull();
    expect(cardTarget(ws, "Notes.md", wiki("[[What?]]"))).toEqual({ kind: "page", path: "What?.md" });
    // Deleted, it shows as missing, whole.
    expect(cardTarget(ws, "Notes.md", md("./Gone?.md"))).toEqual({ kind: "missing", name: "Gone?.md" });
    expect(cardTarget(ws, "Notes.md", md("Gone.md?x=1"))).toEqual({ kind: "missing", name: "Gone.md" });
    expect(cardTarget(ws, "Notes.md", md("Gone.png?x=.pdf"))).toBeNull();
    // One whose whole text is a query stays a plain link, unless a file has that name.
    expect(cardTarget(ws, "Notes.md", md("?x.md"))).toBeNull();
    expect(cardTarget(indexOfPaths(["Notes.md", "?x.md"]), "Notes.md", md("?x.md"))).toEqual({ kind: "page", path: "?x.md" });
  });

  test("Restore finds it in the trash", () => {
    const event: TrashEvent = {
      folder: ".trash/2026-11-04 10.00.00 deleted",
      kind: "deleted",
      deleted: ["What?.md"],
      entries: [{ name: "What?.md", path: "What?.md", kind: "file" }],
    };
    expect(trashEventFor([event], "Notes.md", md("./What?.md"))).toBe(event);
    expect(trashEventFor([event], "Notes.md", md("./Other?.md"))).toBeNull();
  });
});

describe("the page a link that leads nowhere would open, once made", () => {
  test.each<[string, string, ClickedLink, string]>([
    ["right where a Markdown link points", "Projects/Client A.md", md("./Client%20A/New%20idea.md"), "Projects/Client A/New idea.md"],
    ["up, and in a folder that isn't there yet", "Projects/Client A.md", md("../Plans/Week%201.md#Monday"), "Plans/Week 1.md"],
    ["a wikilink with a name alone goes next to the page it is on", "Projects/Client A/Brief.md", wiki("[[New idea|that]]"), "Projects/Client A/New idea.md"],
    ["a wikilink with folders is from the root", "Archive/Brief.md", wiki("[[Projects/New]]"), "Projects/New.md"],
    ["a wikilink from the page itself", "Projects/Client A/Brief.md", wiki("[[../New]]"), "Projects/New.md"],
    ["a wikilink from the root", "Projects/Client A/Brief.md", wiki("[[/New#Part]]"), "New.md"],
    ["a folder is spelled as on disk", "Projects.md", wiki("[[projects/client a/New]]"), "Projects/Client A/New.md"],
    ["Ukrainian names, however they are composed", "Projects.md", wiki("[[\u0419ого план]]"), "\u0419ого план.md"],
  ])("%s", (_, page, link, made) => {
    expect(pageToMake(index, page, link)).toBe(made);
    // It is what the link opens then.
    expect(linkTarget(indexOfPaths([...index.files, made]), page, link)).toMatchObject({ kind: "page", path: made });
  });

  test.each<[string, string, ClickedLink]>([
    ["a link that works", "Projects.md", md("./Projects/Client%20A.md")],
    ["one several pages answer to", "Projects.md", wiki("[[Brief]]")],
    ["a file that is no page", "Projects.md", md("./photo.png")],
    ["an embed of a file", "Projects.md", wiki("![[photo2.png]]")],
    ["a place outside the notebook", "Projects.md", md("../Elsewhere.md")],
    ["a hidden place", "Projects.md", md("./.trash/Old.md")],
    ["a page's files", "Projects.md", md("./Projects/_assets/Note.md")],
    ["the reserved name", "Projects.md", wiki("[[_assets]]")],
    ["a name the rules would change, so the link would still lead nowhere", "Projects.md", wiki("[[Why?]]")],
    ["a name Windows can't hold", "Projects.md", wiki("[[Aux]]")],
  ])("nothing for %s", (_, page, link) => {
    expect(pageToMake(index, page, link)).toBeNull();
  });
});
