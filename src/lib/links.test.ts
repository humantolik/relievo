import { describe, expect, test } from "vitest";
import { encodeHrefSegment, isExternalHref, pageFolder, pageLookup, pathEnd, relativeHref, resolveHref, resolvePath, typedHref } from "./links";

describe("relativeHref", () => {
  test("a file in the page's own folder", () => {
    expect(relativeHref("Projects/Client A.md", "Projects/Client A/my photo.png")).toBe("./Client%20A/my%20photo.png");
    expect(relativeHref("Projects.md", "Projects/Client A/Brief.md")).toBe("./Projects/Client%20A/Brief.md");
  });

  // FORMAT "Links": a link with no `..` says it is relative, at the top level too.
  test.each([
    ["Notes.md", "Brief.md", "./Brief.md"],
    ["Notes.md", "Notes/_assets/photo.png", "./Notes/_assets/photo.png"],
    ["A/Page.md", "A/Other.md", "./Other.md"],
    ["A/Page.md", "A/Page/Child.md", "./Page/Child.md"],
    // A name that only starts with dots goes down, not up.
    ["Notes.md", "..notes/x.png", "./..notes/x.png"],
    ["A/Page.md", "A/..b.png", "./..b.png"],
  ])("from %s to %s: %s", (page, target, href) => {
    expect(relativeHref(page, target)).toBe(href);
    expect(resolveHref(page, href)).toBe(target);
  });

  test("climbs up when needed", () => {
    expect(relativeHref("A/B/Page.md", "A/Other/x.png")).toBe("../Other/x.png");
    expect(relativeHref("A/Page.md", "Top.md")).toBe("../Top.md");
  });

  test("keeps Cyrillic, encodes what breaks links", () => {
    expect(relativeHref("Нотатки.md", "Нотатки/Фото пляжу (1).jpg")).toBe("./Нотатки/Фото%20пляжу%20%281%29.jpg");
    expect(encodeHrefSegment("a#b%d[e]")).toBe("a%23b%25d%5Be%5D");
    // Markdown would otherwise write "&" as "\&" (it could start an entity).
    // Obsidian doesn't decode %26: a link written so opens a new empty page there.
    expect(encodeHrefSegment("R&D.png")).toBe("R&D.png");
    expect(encodeHrefSegment("Q&A, part 2 + a=b @c $5;.md")).toBe("Q&A,%20part%202%20+%20a=b%20@c%20$5;.md");
    // Only where it would read as a character reference.
    expect(encodeHrefSegment("A&copy;B.md")).toBe("A%26copy;B.md");
    expect(encodeHrefSegment("A&#38;B.md")).toBe("A&%2338;B.md");
    expect(encodeHrefSegment("A&copy B.md")).toBe("A&copy%20B.md");
  });

  // Finder stores a "/" typed in a name as ":", so `Q1/Q2` is the folder
  // `Q1:Q2`; written bare at the start, it would read as a URL scheme.
  test.each([
    ["Q1:Q2.md", "Q1:Q2/_assets/photo.png", "./Q1:Q2/_assets/photo.png"],
    ["Notes.md", "Q1:Q2.md", "./Q1:Q2.md"],
    ["Projects/Plan.md", "Projects/Plan/a:b.png", "./Plan/a:b.png"],
    ["Projects/Plan.md", "Projects/a:b.png", "./a:b.png"],
    ["Projects/Plan.md", "Q1:Q2/x.png", "../Q1:Q2/x.png"],
    ["Notes.md", "Projects/Q1:Q2/x.png", "./Projects/Q1:Q2/x.png"],
    ["Notes.md", "C:/x.png", "./C:/x.png"],
    ["Notes.md", "1:2.png", "./1:2.png"],
    // Every other rule stays.
    ["Звіт Q1:Q2.md", "Звіт Q1:Q2/_assets/R&D (v2) 50%.png", "./Звіт%20Q1:Q2/_assets/R&D%20%28v2%29%2050%25.png"],
  ])("from %s to %s: %s (a ':' in a name never reads as a URL scheme)", (page, target, href) => {
    expect(relativeHref(page, target)).toBe(href);
    expect(resolveHref(page, href)).toBe(target);
  });
});

describe("names that aren't portable (FORMAT)", () => {
  test.each([
    // `?` bare: Obsidian opens it, GitHub reads a query.
    ["Notes.md", "What?.md", "./What?.md"],
    ["Notes.md", "Plans/What?.md", "./Plans/What?.md"],
    ["Plans/Q.md", "What?.md", "../What?.md"],
    ["Notes.md", "?.md", "./?.md"],
    ["Notes.md", "Who?/Plan?.md", "./Who?/Plan?.md"],
    // `#` as %23, `^ [ ] |` %-encoded, which every program reads.
    ["Notes.md", "W#1.md", "./W%231.md"],
    ["Notes.md", "a^b.md", "./a%5Eb.md"],
    ["Notes.md", "A[1].md", "./A%5B1%5D.md"],
    ["Notes.md", "a|b.md", "./a%7Cb.md"],
  ])("from %s to %s: %s", (page, target, href) => {
    expect(relativeHref(page, target)).toBe(href);
    // A rewrite knows its path part, and takes it whole.
    expect(resolvePath(page, href)).toBe(target);
  });
});

describe("pathEnd", () => {
  const names = (...files: string[]) => (path: string) => files.includes(path);
  // [what it shows, the destination, its path part, the files there]
  test.each<[string, string, string, string[]]>([
    ["no ? or #", "a.md", "a.md", []],
    ["a #fragment ends it", "a.md#x", "a.md", []],
    ["a query, when nothing has the longer name", "photo.png?v=2", "photo.png", []],
    ["a name with ?", "What?.md", "What?.md", ["What?.md"]],
    ["a name with ?, and a heading", "What?.md#Goals", "What?.md", ["What?.md"]],
    ["a name with ?, and a query", "What?.md?v=2#y", "What?.md", ["What?.md"]],
    ["the longest name wins", "a?b?c", "a?b?c", ["a", "a?b", "a?b?c"]],
    ["a shorter one when the longest isn't there", "a?b?c", "a?b", ["a", "a?b"]],
    ["a folder with ?", "Who?/Brief.md", "Who?/Brief.md", ["Who?/Brief.md"]],
    ["only a name up to a ? or the end counts", "a?b?c", "a", ["a?", "a?b?c?d"]],
    // With nothing there that has the longer name, a `.md` says it is a page's name.
    ["a page's name, not there", "./What?.md", "./What?.md", []],
    ["not there, though the name up to the ? is", "./What?.md", "./What?.md", ["./What"]],
    ["not there, with a query of its own", "./What?.md?v=2", "./What?.md", []],
    ["a name that's there comes before that", "What?.md?x.md", "What?.md", ["What?.md"]],
    ["a query that ends in .md, on a file named as such", "Plan.md?x=a.md", "Plan.md", []],
    ["or on an image", "a.png?x=b.md", "a.png", []],
    // A `?` in a folder's name: the text up to the end of its segment names it.
    ["a folder with ?, and nothing there in it", "Who?/Gone.png", "Who?/Gone.png", ["Who?"]],
    ["with a query of its own", "Who?/Gone.png?v=2", "Who?/Gone.png", ["Who?"]],
    ["two such", "A?/B?/c.png", "A?/B?/c.png", ["A?", "A?/B?"]],
    ["only the first is one", "A?/B?/c.png", "A?/B", ["A?"]],
    ["two ? in its name", "a?b?/c.png", "a?b?/c.png", ["a?b?"]],
    ["a folder that isn't there", "Who?/Gone.png", "Who", []],
    ["a / in a query", "a.png?x=/y.png", "a.png", []],
  ])("%s", (_, href, path, files) => {
    expect(href.slice(0, pathEnd(href, names(...files)))).toBe(path);
  });

  test("a ? after the # is part of the fragment: nothing asks about it", () => {
    const asked: string[] = [];
    expect(pathEnd("a.md#b?c", (path) => (asked.push(path), true))).toBe(4);
    expect(asked).toEqual([]);
    expect(pathEnd("#?")).toBe(0);
  });

  test("without a listing, the first ? starts a query", () => {
    expect(pathEnd("What?.md")).toBe(4);
    expect(pathEnd("?x")).toBe(0);
  });

  test("a whole name that starts with ?", () => {
    expect(pathEnd("?x.md", names("?x.md"))).toBe(5);
    expect(pathEnd("?x.md", names())).toBe(0);
  });
});

describe("resolveHref", () => {
  test("has no listing, so a ? starts a query; resolvePath takes a path whole", () => {
    expect(resolveHref("Notes.md", "./What?.md")).toBe("What");
    expect(resolveHref("Notes.md", "photo.png?v=2")).toBe("photo.png");
    expect(resolvePath("Notes.md", "./What?.md")).toBe("What?.md");
    expect(resolvePath("A/Notes.md", "../What%3F.md")).toBe("What?.md");
    expect(resolvePath("Notes.md", "https://x.y/a?b")).toBeNull();
  });

  test("goes back from a link to the workspace path", () => {
    expect(resolveHref("Projects/Client A.md", "Client%20A/my%20photo.png")).toBe("Projects/Client A/my photo.png");
    expect(resolveHref("A/B/Page.md", "../Other/x.png")).toBe("A/Other/x.png");
    expect(resolveHref("Нотатки.md", "Нотатки/Фото%20пляжу%20%281%29.jpg")).toBe("Нотатки/Фото пляжу (1).jpg");
  });

  test("round-trips with relativeHref", () => {
    for (const [page, target] of [
      ["Projects/Client A.md", "Projects/Client A/a b#c.png"],
      ["Deep/er/Page.md", "Other/x (1).png"],
      ["Page.md", "Page/%weird%.png"],
      ["Q1:Q2.md", "Q1:Q2/_assets/a:b c.png"],
    ]) {
      expect(resolveHref(page, relativeHref(page, target))).toBe(target);
    }
  });

  test("external links and links leaving the workspace resolve to null", () => {
    expect(resolveHref("Page.md", "https://example.com/x.png")).toBeNull();
    expect(resolveHref("Page.md", "data:image/png;base64,AAAA")).toBeNull();
    expect(resolveHref("Page.md", "/etc/passwd")).toBeNull();
    expect(resolveHref("Page.md", "../outside.png")).toBeNull();
    expect(isExternalHref("mailto:a@b.c")).toBe(true);
  });

  test.each([
    // Written by versions before the './' rule, or by hand.
    ["Q1:Q2.md", "Q1:Q2/_assets/photo.png", "Q1:Q2/_assets/photo.png"],
    ["Q1:Q2.md", "./Q1:Q2/_assets/photo.png", "Q1:Q2/_assets/photo.png"],
    ["Q1:Q2.md", "Q1%3AQ2/_assets/photo.png", "Q1:Q2/_assets/photo.png"],
    ["A/Page.md", "Q1:Q2.md#Goals", "A/Q1:Q2.md"],
    // A scheme the app doesn't know is a folder name too.
    ["Page.md", "javascript:x.png", "javascript:x.png"],
    ["Page.md", "message:abc", "message:abc"],
  ])("from %s, %s is the workspace path %s", (page, href, path) => {
    expect(isExternalHref(href)).toBe(false);
    expect(resolveHref(page, href)).toBe(path);
  });

  test.each(["C:\\Users\\me\\photo.png", "C:/Users/me/photo.png", "c:\\x.png", "D://x.png"])(
    "a Windows path (%s) is no URL and no path in the workspace",
    (href) => {
      expect(isExternalHref(href)).toBe(false);
      expect(resolveHref("Page.md", href)).toBeNull();
    },
  );
});

describe("isExternalHref", () => {
  test.each([
    "https://example.com/x.png",
    "HTTP://example.com",
    "ftp://example.com/x",
    "file:///Users/me/x.png",
    "obsidian://open?vault=Notes&file=Brief",
    "relievo://localhost/x.png",
    "a1+b.c-d://x",
    "mailto:a@b.c",
    "MAILTO:a@b.c",
    "tel:+380441234567",
    "obsidian:open",
    "data:image/png;base64,AAAA",
    "//example.com/x.png",
    "/etc/passwd",
  ])("%s leaves the workspace", (href) => {
    expect(isExternalHref(href)).toBe(true);
  });

  test.each([
    "photo.png",
    "Client%20A/Brief.md",
    "./Q1:Q2/photo.png",
    "Q1:Q2/photo.png",
    "Q1:Q2.md",
    "1:2.png",
    "sms:+380441234567",
    "#Heading",
    "?q=1",
    "",
  ])("%s is relative to the page", (href) => {
    expect(isExternalHref(href)).toBe(false);
  });
});

describe("typedHref", () => {
  // [page, what the person typed or pasted, what is stored]
  test.each([
    ["Projects.md", "Projects/Client A/Brief.md", "./Projects/Client%20A/Brief.md"],
    ["Projects/Client A.md", "Client A/Brief.md", "./Client%20A/Brief.md"],
    ["Projects/Client A.md", "../Top page.md", "../Top%20page.md"],
    ["Projects/Client A.md", "../Projects/Brief.md", "./Brief.md"],
    ["Notes.md", "./Brief.md", "./Brief.md"],
    ["Notes.md", "  Brief.md  ", "./Brief.md"],
    ["Notes.md", "Client%20A/Brief.md", "./Client%20A/Brief.md"],
    ["Notes.md", "Client A//Brief.md", "./Client%20A/Brief.md"],
    ["Notes.md", "R&D (v2) 50%.md", "./R&D%20%28v2%29%2050%25.md"],
    ["Notes.md", "R%26D.md", "./R&D.md"],
    ["Notes.md", "Нотатки/Фото пляжу.png", "./Нотатки/Фото%20пляжу.png"],
    ["Notes.md", "Q1:Q2.md", "./Q1:Q2.md"],
    ["Notes.md", "Q1:Q2/Plan v2.md", "./Q1:Q2/Plan%20v2.md"],
    ["Notes.md", "Q1%3AQ2/Plan.md", "./Q1:Q2/Plan.md"],
    ["A/Page.md", "../Q1:Q2.md", "../Q1:Q2.md"],
    // A heading or query is kept, spaces as %20.
    ["Notes.md", "Brief.md#My Goals", "./Brief.md#My%20Goals"],
    ["Notes.md", "Brief Q1.md#^block-1", "./Brief%20Q1.md#^block-1"],
    ["Notes.md", "photo one.png?v=2#x", "./photo%20one.png?v=2#x"],
    // A folder keeps its "/".
    ["Notes.md", "Client A/", "./Client%20A/"],
  ])("from %s, %j is stored as %j", (page, typed, stored) => {
    expect(typedHref(page, typed)).toBe(stored);
  });

  test.each([
    ["Notes.md", "https://example.com/a b?x=1&y=2"],
    ["Notes.md", "mailto:a@b.c"],
    ["Notes.md", "tel:+380 44 123 45 67"],
    ["Notes.md", "obsidian://open?vault=Notes&file=Client%20A"],
    ["Notes.md", "data:image/png;base64,AAAA"],
    ["Notes.md", "/Users/me/Notes/Brief.md"],
    ["Notes.md", "//example.com/x"],
    ["Notes.md", "#My Goals"],
    ["Notes.md", "?q=1"],
    ["Notes.md", "C:\\Users\\me\\Brief.md"],
    ["Notes.md", "C:/Users/me/Brief.md"],
    ["Notes.md", "../outside.md"],
    ["A/Page.md", ".."],
    ["Notes.md", "."],
    ["Notes.md", ""],
  ])("from %s, %j is kept as typed", (page, typed) => {
    expect(typedHref(page, typed)).toBe(typed);
  });

  describe("a page whose name holds # or ?", () => {
    const isPage = pageLookup(["File #1.md", "Plans/What?.md", "Plans/Q&A #2.md", "Notes.md", "Brief.md"]);
    // [page, typed, stored]
    test.each([
      ["Notes.md", "File #1.md", "./File%20%231.md"],
      ["Notes.md", "File #1.md#Intro", "./File%20%231.md#Intro"],
      ["Notes.md", " Plans/What?.md ", "./Plans/What?.md"],
      ["Plans.md", "Plans/What?.md?v=2", "./Plans/What?.md?v=2"],
      ["Plans/Q&A #2.md", "What?.md#My Goals", "./What?.md#My%20Goals"],
      ["Plans/Q&A #2.md", "../File #1.md", "../File%20%231.md"],
      ["Notes.md", "Plans/Q%26A%20%232.md", "./Plans/Q&A%20%232.md"],
      // Matched as the same name: NFC, letter case ignored.
      ["Notes.md", "file #1.md", "./file%20%231.md"],
      // No page by that name: the first # or ? starts the fragment or query.
      ["Notes.md", "Other #1.md", "./Other%20#1.md"],
      ["Notes.md", "Brief.md#Intro", "./Brief.md#Intro"],
      ["Notes.md", "Brief.md?x#y", "./Brief.md?x#y"],
    ])("from %s, %j is stored as %j", (page, typed, stored) => {
      expect(typedHref(page, typed, isPage)).toBe(stored);
    });

    test("without the workspace's pages, the first # or ? starts the fragment or query", () => {
      expect(typedHref("Notes.md", "File #1.md")).toBe("./File%20#1.md");
    });
  });
});

test("pageLookup: pages by their workspace-relative path, NFC, letter case ignored", () => {
  const isPage = pageLookup(["Нотатки/Фото.md", "Cafe\u0301.md"]);
  expect(isPage("нотатки/фото.md")).toBe(true);
  expect(isPage("Café.md")).toBe(true);
  expect(isPage("Нотатки")).toBe(false);
  expect(isPage("Other.md")).toBe(false);
});

test("pageFolder", () => {
  expect(pageFolder("Projects/Client A.md")).toBe("Projects/Client A");
});
