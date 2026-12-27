import { describe, expect, test } from "vitest";
import type { TreeEntry } from "./pageTree";
import {
  indexOfPaths,
  linkPathOf,
  obsidianOpens,
  pageFolderOf,
  pageSubtree,
  resolveHrefIn,
  resolveLinkPath,
  resolveMarkdownLink,
  resolvePlainPath,
  resolveWikilink,
  workspaceIndex,
  type Resolution,
  type WorkspaceIndex,
} from "./linkResolver";

const WORKSPACE = [
  "Projects.md",
  "Projects/Index.md",
  "Projects/Client A.md",
  "Projects/Client A/Brief.md",
  "Projects/Client A/_assets/photo.png",
  "Projects/Client A/_assets/Inside.md",
  "Projects/Plan.md",
  "attachments/shot.png",
  "Archive/Old notes.md",
  "Archive/Plan.md",
  "Top.md",
  "Notes.md",
  "v1.2 notes.md",
  "R&D (old) 100%.md",
  "Нотатки/Мій.md",
  "Ґанок.MD",
];
const index = indexOfPaths(WORKSPACE);

const found = (path: string, via: "self" | "relative" | "root" | "name", isFolder = false): Resolution => ({
  status: "found",
  path,
  isFolder,
  via,
});
const MISSING: Resolution = { status: "missing" };
const OUTSIDE: Resolution = { status: "outside" };

const PAGE = "Projects/Index.md";
const md = (href: string, from = PAGE, ws: WorkspaceIndex = index) => resolveMarkdownLink(ws, from, href);
const wiki = (target: string, from = PAGE, ws: WorkspaceIndex = index) => resolveWikilink(ws, from, target);

describe("the order: relative to the page, then from the root, then a unique name", () => {
  test("relative to the page wins over the root and over another page of that name", () => {
    expect(md("Plan.md")).toEqual(found("Projects/Plan.md", "relative"));
    expect(wiki("Plan")).toEqual(found("Projects/Plan.md", "relative"));
    expect(md("Plan.md", "Archive/Other.md")).toEqual(found("Archive/Plan.md", "relative"));
  });

  test("from the workspace root when nothing is next to the page", () => {
    expect(md("attachments/shot.png")).toEqual(found("attachments/shot.png", "root"));
    expect(wiki("attachments/shot.png")).toEqual(found("attachments/shot.png", "root"));
    expect(wiki("Archive/Plan")).toEqual(found("Archive/Plan.md", "root"));
    expect(md("Top.md")).toEqual(found("Top.md", "root"));
  });

  test("the root beats a name match elsewhere", () => {
    const ws = indexOfPaths(["a/Index.md", "Same.md", "b/Same.md"]);
    expect(md("Same.md", "a/Index.md", ws)).toEqual(found("Same.md", "root"));
    expect(wiki("Same", "a/Index.md", ws)).toEqual(found("Same.md", "root"));
  });

  test("a name that only one file has, anywhere", () => {
    expect(md("Brief.md")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("Brief")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("Old notes")).toEqual(found("Archive/Old notes.md", "name"));
    expect(md("shot.png")).toEqual(found("attachments/shot.png", "name"));
    expect(wiki("photo.png")).toEqual(found("Projects/Client A/_assets/photo.png", "name"));
  });

  test("a path's end matches whole segments, from any page", () => {
    expect(wiki("Client A/Brief", "Archive/Old notes.md")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(md("Client%20A/Brief.md", "Archive/Old notes.md")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("lient A/Brief", "Archive/Old notes.md")).toEqual(MISSING);
    expect(wiki("rief")).toEqual(MISSING);
  });

  test("the same name twice is ambiguous, with both candidates", () => {
    expect(wiki("Plan", "Top.md")).toEqual({ status: "ambiguous", candidates: ["Archive/Plan.md", "Projects/Plan.md"] });
    expect(md("Plan.md", "Top.md")).toEqual({ status: "ambiguous", candidates: ["Archive/Plan.md", "Projects/Plan.md"] });
    // A folder in the path settles it.
    expect(wiki("Projects/Plan", "Archive/Old notes.md")).toEqual(found("Projects/Plan.md", "root"));
  });

  test("nothing anywhere is missing", () => {
    expect(wiki("Nothing")).toEqual(MISSING);
    expect(md("Nothing.md")).toEqual(MISSING);
    expect(md("no/such/shot.png")).toEqual(MISSING);
  });
});

describe("matching a name", () => {
  test("`.md` is optional at every step", () => {
    expect(wiki("Plan.md")).toEqual(found("Projects/Plan.md", "relative"));
    expect(md("Plan")).toEqual(found("Projects/Plan.md", "relative"));
    expect(wiki("Top.md")).toEqual(found("Top.md", "root"));
    expect(md("Top")).toEqual(found("Top.md", "root"));
    expect(wiki("Brief.md")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(md("Brief")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("v1.2 notes")).toEqual(found("v1.2 notes.md", "root"));
  });

  test("`.md` is the only extension left out", () => {
    expect(wiki("photo")).toEqual(MISSING);
    expect(wiki("shot")).toEqual(MISSING);
  });

  test("an upper-case extension counts", () => {
    expect(wiki("Ґанок", "Top.md")).toEqual(found("Ґанок.MD", "relative"));
    expect(wiki("Ґанок")).toEqual(found("Ґанок.MD", "root"));
    expect(md("Ґанок.md")).toEqual(found("Ґанок.MD", "root"));
  });

  test("letter case is ignored at every step, and the result is spelled as on disk", () => {
    expect(wiki("plan")).toEqual(found("Projects/Plan.md", "relative"));
    expect(md("CLIENT%20A.MD")).toEqual(found("Projects/Client A.md", "relative"));
    expect(wiki("archive/PLAN")).toEqual(found("Archive/Plan.md", "root"));
    expect(wiki("BRIEF")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("client a/brief", "Archive/Old notes.md")).toEqual(found("Projects/Client A/Brief.md", "name"));
    expect(wiki("нотатки/мій")).toEqual(found("Нотатки/Мій.md", "root"));
  });

  test("names match after NFC, whichever form the file or the link has", () => {
    const nfc = "Йогурт";
    const nfd = nfc.normalize("NFD");
    expect(nfc).not.toBe(nfd);
    const onDiskNfd = indexOfPaths([`${nfd}.md`, `Папка/${nfd}/Ще.md`]);
    expect(wiki(nfc, "Top.md", onDiskNfd)).toEqual(found(`${nfd}.md`, "relative"));
    expect(wiki(`${nfc}/Ще`, "Top.md", onDiskNfd)).toEqual(found(`Папка/${nfd}/Ще.md`, "name"));
    const onDiskNfc = indexOfPaths([`${nfc}.md`]);
    expect(wiki(nfd, "Top.md", onDiskNfc)).toEqual(found(`${nfc}.md`, "relative"));
    expect(md(encodeURIComponent(nfd) + ".md", "Top.md", onDiskNfc)).toEqual(found(`${nfc}.md`, "relative"));
  });

  test("letter-case twins: the exact spelling wins, any other spelling is ambiguous", () => {
    const ws = indexOfPaths(["Notes.md", "notes.md", "x/Page.md"]);
    expect(wiki("Notes", "x/Page.md", ws)).toEqual(found("Notes.md", "root"));
    expect(wiki("notes", "x/Page.md", ws)).toEqual(found("notes.md", "root"));
    expect(wiki("NOTES", "x/Page.md", ws)).toEqual({ status: "ambiguous", candidates: ["Notes.md", "notes.md"] });
    expect(md("Notes.md", "Top.md", ws)).toEqual(found("Notes.md", "relative"));
    expect(md("NOTES.md", "Top.md", ws)).toEqual({ status: "ambiguous", candidates: ["Notes.md", "notes.md"] });
  });

  test("the exact spelling wins over its other Unicode form, and a file named just so over a page", () => {
    const nfc = "Йогурт";
    const nfd = nfc.normalize("NFD");
    const both = indexOfPaths([`${nfd}.md`, `${nfc}.md`]);
    expect(wiki(nfc, "Top.md", both)).toEqual(found(`${nfc}.md`, "relative"));
    expect(wiki(nfd, "Top.md", both)).toEqual(found(`${nfd}.md`, "relative"));
    const named = indexOfPaths(["Report", "Report.md"]);
    expect(wiki("Report", "Top.md", named)).toEqual(found("Report", "relative"));
    expect(wiki("Report.md", "Top.md", named)).toEqual(found("Report.md", "relative"));
  });

  test("NFC twins: the NFC-equal spelling wins over a letter-case one", () => {
    const nfc = "Йогурт";
    const ws = indexOfPaths([`${nfc.normalize("NFD")}.md`, "йогурт.md"]);
    expect(wiki(nfc, "Top.md", ws)).toEqual(found(`${nfc.normalize("NFD")}.md`, "relative"));
  });
});

describe("what a link can reach", () => {
  test("files of any kind are linkable, those in _assets too", () => {
    expect(md("Client%20A/_assets/photo.png")).toEqual(found("Projects/Client A/_assets/photo.png", "relative"));
    expect(wiki("Inside")).toEqual(found("Projects/Client A/_assets/Inside.md", "name"));
    expect(wiki("_assets/photo.png")).toEqual(found("Projects/Client A/_assets/photo.png", "name"));
  });

  test("dot entries are not linkable, wherever they are in the path", () => {
    const entries: TreeEntry[] = [
      { name: ".trash", path: ".trash", kind: "dir", children: [{ name: "Gone.md", path: ".trash/Gone.md", kind: "file" }] },
      { name: ".hidden.md", path: ".hidden.md", kind: "file" },
      { name: "A", path: "A", kind: "dir", children: [{ name: ".obsidian", path: "A/.obsidian", kind: "dir", children: [{ name: "x.md", path: "A/.obsidian/x.md", kind: "file" }] }] },
      { name: "Page.md", path: "Page.md", kind: "file" },
    ];
    const ws = workspaceIndex(entries);
    expect(wiki("Gone", "Page.md", ws)).toEqual(MISSING);
    expect(wiki(".trash/Gone", "Page.md", ws)).toEqual(MISSING);
    expect(md(".trash/Gone.md", "Page.md", ws)).toEqual(MISSING);
    expect(wiki(".hidden", "Page.md", ws)).toEqual(MISSING);
    expect(wiki("x", "Page.md", ws)).toEqual(MISSING);
    expect(wiki("Page", "Page.md", ws)).toEqual(found("Page.md", "relative"));
    // indexOfPaths leaves them out too.
    expect(wiki("Gone", "Page.md", indexOfPaths([".trash/Gone.md", "Page.md"]))).toEqual(MISSING);
  });

  test("a listing from list_tree: folders and every kind of file, at any depth", () => {
    const entries: TreeEntry[] = [
      { name: "Projects.md", path: "Projects.md", kind: "file", frontmatter: "---\ntitle: x\n---\n" },
      {
        name: "Projects",
        path: "Projects",
        kind: "dir",
        children: [
          { name: "_assets", path: "Projects/_assets", kind: "dir", children: [{ name: "a b.pdf", path: "Projects/_assets/a b.pdf", kind: "file" }] },
          { name: "Sub", path: "Projects/Sub", kind: "dir", children: [] },
        ],
      },
    ];
    const ws = workspaceIndex(entries);
    expect(wiki("a b.pdf", "Projects.md", ws)).toEqual(found("Projects/_assets/a b.pdf", "name"));
    expect(md("Projects/Sub/", "Projects.md", ws)).toEqual(found("Projects/Sub", "relative", true));
  });

  test("a folder only through a Markdown link; the page of that name comes first", () => {
    expect(md("Client%20A/")).toEqual(found("Projects/Client A", "relative", true));
    expect(md("Client%20A")).toEqual(found("Projects/Client A.md", "relative"));
    expect(md("Нотатки/", "Top.md")).toEqual(found("Нотатки", "relative", true));
    expect(md("Нотатки", "Top.md")).toEqual(found("Нотатки", "relative", true));
    expect(md("attachments/")).toEqual(found("attachments", "root", true));
    expect(wiki("Нотатки", "Top.md")).toEqual(MISSING);
    expect(wiki("attachments/")).toEqual(MISSING);
    // A trailing "/" never means the page.
    expect(md("Top/", "Archive/Plan.md")).toEqual(MISSING);
  });

  test("the workspace folder itself is nothing to link to", () => {
    expect(md("./", "Top.md")).toEqual(MISSING);
    expect(md("../", PAGE)).toEqual(MISSING);
  });

  test("links that leave the workspace", () => {
    for (const href of ["https://x.y/Top.md", "HTTP://x.y", "mailto:a@b.c", "tel:123", "obsidian://open?file=Top", "data:image/png;base64,AA", "//host/Top.md", "/Top.md", "C:\\Top.md", "c:/Top.md"]) {
      expect(md(href), href).toEqual(OUTSIDE);
    }
    expect(md("../../Out.md")).toEqual(OUTSIDE);
    expect(md("../Out.md", "Top.md")).toEqual(OUTSIDE);
    expect(wiki("../../Out")).toEqual(OUTSIDE);
    expect(wiki("https://x.y/Top")).toEqual(OUTSIDE);
    expect(wiki("mailto:a@b.c")).toEqual(OUTSIDE);
  });

  test("the page itself: an empty path", () => {
    expect(md("#part")).toEqual(found(PAGE, "self"));
    expect(md("?x=1")).toEqual(found(PAGE, "self"));
    expect(wiki("")).toEqual(found(PAGE, "self"));
    expect(wiki("^block")).toEqual(found(PAGE, "self"));
  });
});

describe("how each kind of link is read", () => {
  test("a path that says it is relative has only the first step", () => {
    expect(md("./Top.md")).toEqual(MISSING);
    expect(md("../Top.md")).toEqual(found("Top.md", "relative"));
    expect(md("./Plan.md")).toEqual(found("Projects/Plan.md", "relative"));
    expect(wiki("./Brief")).toEqual(MISSING);
    expect(wiki("../Top")).toEqual(found("Top.md", "relative"));
    expect(wiki("Client A/../Plan")).toEqual(found("Projects/Plan.md", "relative"));
    expect(md("Client%20A/../Top.md")).toEqual(MISSING);
    expect(md("%2E%2E/Top.md")).toEqual(found("Top.md", "relative"));
  });

  test("Markdown: %-decoded, `?query` and `#fragment` cut off", () => {
    expect(md("Client%20A/Brief.md#Goals")).toEqual(found("Projects/Client A/Brief.md", "relative"));
    expect(md("Plan.md?x=1#y")).toEqual(found("Projects/Plan.md", "relative"));
    expect(md("R%26D%20%28old%29%20100%25.md", "Top.md")).toEqual(found("R&D (old) 100%.md", "relative"));
    expect(md("Plan%2Emd")).toEqual(found("Projects/Plan.md", "relative"));
  });

  test("a wikilink is taken as written: nothing is %-decoded, `^block` is cut off", () => {
    expect(wiki("R&D (old) 100%", "Top.md")).toEqual(found("R&D (old) 100%.md", "relative"));
    expect(wiki("Client%20A", PAGE)).toEqual(MISSING);
    expect(wiki("Plan^abc")).toEqual(found("Projects/Plan.md", "relative"));
    expect(wiki(" Plan ")).toEqual(found("Projects/Plan.md", "relative"));
  });

  test("a wikilink's leading `/` means the root", () => {
    expect(wiki("/Plan", "Archive/Other.md", indexOfPaths(["Plan.md", "Archive/Plan.md", "Archive/Other.md"]))).toEqual(found("Plan.md", "root"));
    expect(wiki("/Nothing")).toEqual(MISSING);
    expect(wiki("/Brief")).toEqual(MISSING);
  });

  test("plain paths (cover:, icon:): relative to the page and taken whole", () => {
    const plain = (value: string, from = PAGE) => resolvePlainPath(index, from, value);
    expect(plain("Client A/_assets/photo.png")).toEqual(found("Projects/Client A/_assets/photo.png", "relative"));
    expect(plain("../attachments/shot.png")).toEqual(found("attachments/shot.png", "relative"));
    expect(plain("R&D (old) 100%.md", "Top.md")).toEqual(found("R&D (old) 100%.md", "relative"));
    // Not from the root, not by name, and no %-decoding.
    expect(plain("attachments/shot.png")).toEqual(MISSING);
    expect(plain("photo.png")).toEqual(MISSING);
    expect(plain("Client%20A/_assets/photo.png")).toEqual(MISSING);
    expect(plain("https://x.y/a.png")).toEqual(OUTSIDE);
    expect(plain("../../a.png")).toEqual(OUTSIDE);
    // `.md` isn't optional here: it is a path, not a page's name.
    expect(plain("../Top")).toEqual(MISSING);
    expect(plain("../Top.md")).toEqual(found("Top.md", "relative"));
    expect(plain("🚀")).toEqual(MISSING);
    expect(plain("")).toEqual(MISSING);
  });
});

describe("a page's folder and subtree", () => {
  test("found by sameName: the folder's spelling on disk, _assets never a page's folder", () => {
    const ws = indexOfPaths(["Projects.md", "projects/Child.md", "X.md", "X/_assets/p.png", "X/_assets.md", "Solo.md"]);
    expect(pageFolderOf(ws, "Projects.md")).toBe("projects");
    expect(pageFolderOf(ws, "X.md")).toBe("X");
    expect(pageFolderOf(ws, "X/_assets.md")).toBe(null);
    expect(pageFolderOf(ws, "Solo.md")).toBe(null);
    expect(pageSubtree(ws, "Projects.md")).toEqual(["Projects.md", "projects"]);
    expect(pageSubtree(ws, "Solo.md")).toEqual(["Solo.md"]);
    expect(pageSubtree(ws, "X/_assets.md")).toEqual(["X/_assets.md"]);
  });

  test("a letter-case twin never takes another page's exact folder", () => {
    const ws = indexOfPaths(["Notes.md", "notes.md", "notes/Sub.md"]);
    expect(pageFolderOf(ws, "notes.md")).toBe("notes");
    expect(pageFolderOf(ws, "Notes.md")).toBe(null);
  });

  test("an empty folder counts when the listing has it", () => {
    const ws = indexOfPaths(["Page.md"], ["Page"]);
    expect(pageFolderOf(ws, "Page.md")).toBe("Page");
  });
});

// FORMAT "Names that aren't portable": `?` is written bare, as Obsidian reads it.
describe("a ? in a Markdown link", () => {
  const ws = indexOfPaths([
    "Notes.md",
    "What?.md",
    "Plan.md",
    "Plans/Why?.md",
    "Who?/Brief.md",
    "photo.png",
    "a?b.md",
    "a?b?c.md",
    "Both.md",
    "Both?.md",
  ]);
  const link = (href: string, on = "Notes.md") => resolveMarkdownLink(ws, on, href);

  test.each<[string, string, string]>([
    ["What?.md", "What?.md", "a bare name"],
    ["./What?.md", "What?.md", "as the app writes it"],
    ["What?.md#Goals", "What?.md", "with a heading"],
    ["What?.md?v=2", "What?.md", "with a query of its own"],
    ["What?.md?v=2#Goals", "What?.md", "with both"],
    ["What?", "What?.md", "`.md` left out"],
    ["what?.MD", "What?.md", "in another letter case"],
    ["What%3F.md", "What?.md", "written %3F, as older versions did"],
    ["Who?/Brief.md", "Who?/Brief.md", "in a folder's name"],
    ["./Who?/Brief.md#x", "Who?/Brief.md", "in a folder's name, with a heading"],
    ["a?b?c.md", "a?b?c.md", "twice"],
    ["a?b.md", "a?b.md", "the shorter name of two"],
    ["a?b.md?c.md", "a?b.md", "the longest text that names a file"],
    ["Both?.md", "Both?.md", "next to a page without it"],
    ["Both.md", "Both.md", "that page itself"],
    ["Both", "Both.md", "that page, `.md` left out"],
  ])("%s finds %s: %s", (href, path) => {
    expect(link(href)).toMatchObject({ status: "found", path });
  });

  test.each<[string, string, string]>([
    ["photo.png?v=2", "photo.png", "an image with a query"],
    ["./photo.png?v=2#x", "photo.png", "the same, written ./"],
    ["Plan.md?x=1", "Plan.md", "a page with a query"],
    ["Plan?x=1", "Plan.md", "`.md` left out"],
  ])("%s finds %s: %s", (href, path) => {
    expect(link(href)).toMatchObject({ status: "found", path });
  });

  test("as any path is: relative, from the root, by a name only one file has", () => {
    expect(link("../What?.md", "Plans/Why?.md")).toEqual(found("What?.md", "relative"));
    expect(link("Why?.md", "Plans/Why?.md")).toEqual(found("Plans/Why?.md", "relative"));
    expect(link("What?.md", "Plans/Why?.md")).toEqual(found("What?.md", "root"));
    expect(link("Why?.md")).toEqual(found("Plans/Why?.md", "name"));
    expect(link("./Why?.md")).toEqual(MISSING);
  });

  test("a query that names nothing either way", () => {
    expect(link("Nothing?.md")).toEqual(MISSING);
    expect(link("?x")).toEqual(found("Notes.md", "self"));
    expect(link("https://x.y/What?.md")).toEqual({ status: "outside" });
    expect(link("../../What?.md", "Plans/Why?.md")).toEqual({ status: "outside" });
  });

  test("a folder's name counts too", () => {
    const folders = indexOfPaths(["Notes.md"], ["Who?"]);
    expect(resolveMarkdownLink(folders, "Notes.md", "Who?/")).toMatchObject({ status: "found", path: "Who?", isFolder: true });
    expect(linkPathOf(folders, "Notes.md", "Who?/#x")).toBe("Who?/");
  });

  test("two files by that name are ambiguous, never a query", () => {
    const twins = indexOfPaths(["A/What?.md", "B/What?.md", "What.md", "Notes.md"]);
    expect(resolveMarkdownLink(twins, "Notes.md", "What?.md")).toEqual({ status: "ambiguous", candidates: ["A/What?.md", "B/What?.md"] });
  });

  test("linkPathOf and resolveHrefIn say where the path ends", () => {
    expect(linkPathOf(ws, "Notes.md", "./What?.md#x")).toBe("./What?.md");
    // Something missing in the folder of a page named so reads with its `?`.
    expect(resolveHrefIn(ws, "Notes.md", "./What?/_assets/gone.png")).toBe("What?/_assets/gone.png");
    expect(linkPathOf(ws, "Notes.md", "photo.png?v=2")).toBe("photo.png");
    expect(linkPathOf(ws, "Notes.md", "?x")).toBe("");
    expect(resolveHrefIn(ws, "Notes.md", "./What?.md#x")).toBe("What?.md");
    expect(resolveHrefIn(ws, "Notes.md", "photo.png?v=2")).toBe("photo.png");
    // With nothing there, the first ? starts a query.
    expect(resolveHrefIn(ws, "Notes.md", "Gone?.png")).toBe("Gone");
    expect(resolveHrefIn(ws, "Notes.md", "https://x.y/a?b")).toBeNull();
  });

  test("resolveLinkPath takes a path part whole", () => {
    expect(resolveLinkPath(ws, "Notes.md", "What?.md")).toEqual(found("What?.md", "relative"));
    expect(resolveLinkPath(ws, "Notes.md", "Plan?x=1")).toEqual(MISSING);
    expect(resolveLinkPath(ws, "Notes.md", "")).toEqual(found("Notes.md", "self"));
  });

  test("wikilinks and plain paths never had a query: a ? is part of the name", () => {
    expect(resolveWikilink(ws, "Notes.md", "What?")).toEqual(found("What?.md", "relative"));
    expect(resolveWikilink(ws, "Notes.md", "Why?")).toEqual(found("Plans/Why?.md", "name"));
    expect(resolveWikilink(ws, "Notes.md", "/Who?/Brief")).toEqual(found("Who?/Brief.md", "root"));
    expect(resolveWikilink(ws, "Notes.md", "Plan?x=1")).toEqual(MISSING);
    expect(resolvePlainPath(ws, "Notes.md", "What?.md")).toEqual(found("What?.md", "relative"));
    expect(resolvePlainPath(ws, "Notes.md", "photo.png?v=2")).toEqual(MISSING);
  });
});

// What real Obsidian opens (BB-11): its own getLinkpathDest, read from the
// installed app's code on 2026-12-01; `pnpm e2e:obsidian` checks the parts the
// app relies on in a real run.
describe("which file real Obsidian opens", () => {
  const opens = (files: string[], from: string, link: string) => obsidianOpens(indexOfPaths(files), from, link);

  test("a name only one file has opens it, from anywhere", () => {
    expect(opens(["Hub.md", "Target/Child.md"], "Hub.md", "Child")).toEqual({ path: "Target/Child.md", tied: ["Target/Child.md"] });
    expect(opens(["Deep/Er/Page.md", "Target/Child.md"], "Deep/Er/Page.md", "child")).toMatchObject({ path: "Target/Child.md" });
    expect(opens(["Hub.md", "pic.png"], "Hub.md", "pic.png")).toMatchObject({ path: "pic.png" });
    expect(opens(["Hub.md", "Notes.md"], "Hub.md", "Notes.md")).toMatchObject({ path: "Notes.md" });
    expect(opens(["Hub.md"], "Hub.md", "Child")).toEqual({ path: null, tied: [] });
  });

  test("the root's comes first, even next to a page that has one of its own (as `pnpm e2e:obsidian` pins)", () => {
    const files = ["Brief.md", "Sub/Brief.md", "Sub/Page.md"];
    expect(opens(files, "Sub/Page.md", "Brief")).toMatchObject({ path: "Brief.md" });
    expect(opens(["Child.md", "Target/Child.md", "Hub.md"], "Hub.md", "Child")).toMatchObject({ path: "Child.md" });
  });

  test("./ and ../ open what they say", () => {
    const files = ["Brief.md", "Sub/Brief.md", "Sub/Page.md", "Long.md"];
    expect(opens(files, "Sub/Page.md", "./Brief")).toMatchObject({ path: "Sub/Brief.md" });
    expect(opens(files, "Sub/Page.md", "../Brief")).toMatchObject({ path: "Brief.md" });
    expect(opens(files, "Sub/Page.md", "../Long")).toMatchObject({ path: "Long.md" });
  });

  test("a path from the root opens that file; with a leading / nothing else", () => {
    const files = ["Target/Child.md", "Child.md", "Other/Target/Child.md", "Hub.md"];
    expect(opens(files, "Hub.md", "Target/Child")).toMatchObject({ path: "Target/Child.md" });
    expect(opens(files, "Hub.md", "/Target/Child")).toMatchObject({ path: "Target/Child.md" });
    expect(opens(["Other/Target/Child.md", "Hub.md", "A/Child.md"], "Hub.md", "/Target/Child")).toEqual({ path: null, tied: [] });
  });

  test("of several by name: those under the linking page's folder first, then the shortest path", () => {
    const files = ["Target/Child.md", "Sub/Deep/Er/Child.md", "Sub/Page.md", "A/Child.md", "Hub.md"];
    expect(opens(files, "Sub/Page.md", "Child")).toMatchObject({ path: "Sub/Deep/Er/Child.md" });
    expect(opens(files, "Hub.md", "Child")).toMatchObject({ path: "A/Child.md" });
    // The end of the path matches as text, not by whole segments.
    expect(opens(["XTarget/Child.md", "Deep/Target/Child.md", "Hub.md"], "Hub.md", "Target/Child")).toMatchObject({ path: "XTarget/Child.md" });
  });

  test("the folder is matched as text too: Sub matches Subway", () => {
    expect(opens(["Subway/Child.md", "A/Child.md", "Sub/Page.md"], "Sub/Page.md", "Child")).toMatchObject({ path: "Subway/Child.md" });
  });

  test("paths of the same length tie: Obsidian takes the one it listed first, which can't be known here", () => {
    expect(opens(["Alpha/Child.md", "Gamma/Child.md", "Hub.md"], "Hub.md", "Child")).toEqual({ path: "Alpha/Child.md", tied: ["Alpha/Child.md", "Gamma/Child.md"] });
  });

  test("letter case doesn't count; an empty path is the page itself", () => {
    expect(opens(["Brief.md", "Sub/brief.md", "Sub/Page.md"], "Sub/Page.md", "BRIEF")).toMatchObject({ path: "Brief.md" });
    expect(opens(["Hub.md"], "Hub.md", "")).toMatchObject({ path: "Hub.md" });
  });
});
