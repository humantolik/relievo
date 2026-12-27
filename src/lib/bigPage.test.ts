// What a page of megabytes costs a page operation, counted and not timed
// (review of 2026-12-22): how often it is read for links, and that the rest
// costs as much as it is long.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { eventPieces } from "./markdownEvents";
import { planCreate, planDelete, planMove, planRename, snapshotOf } from "./pageOps";
import type { TreeEntry } from "./pageTree";
import { unusedFiles } from "./unusedFiles";

vi.mock("./markdownEvents", async (original) => {
  const real = await original<typeof import("./markdownEvents")>();
  return { ...real, eventPieces: vi.fn(real.eventPieces) };
});

/** How often a page that holds `mark` was read. */
const timesRead = (mark: string) => vi.mocked(eventPieces).mock.calls.filter(([body]) => body.includes(mark)).length;
beforeEach(() => vi.mocked(eventPieces).mockClear());

function snapshot(pages: Record<string, string>, files: readonly string[] = [], trashed: Record<string, string> = {}) {
  const entries: TreeEntry[] = [];
  const into = (list: TreeEntry[], path: string, at = ""): void => {
    const [name, ...rest] = path.split("/");
    const here = at ? `${at}/${name}` : name;
    if (rest.length === 0) return void list.push({ name, path: here, kind: "file" });
    let dir = list.find((e) => e.kind === "dir" && e.name === name);
    if (!dir) list.push((dir = { name, path: here, kind: "dir", children: [] }));
    into(dir.children!, rest.join("/"), here);
  };
  for (const path of [...Object.keys(pages), ...files]) into(entries, path);
  const event: TreeEntry[] = [];
  for (const path of Object.keys(trashed)) into(event, path);
  const file = (text: string) => ({ text, hash: `hash of ${text.length}` });
  const trash = {
    events: event.length > 0 ? [{ folder: ".trash/E deleted", kind: "deleted" as const, entries: event }] : [],
    pages: new Map(Object.entries(trashed).map(([path, text]) => [`.trash/E deleted/${path}`, { folder: ".trash/E deleted", kind: "deleted" as const, path, file: file(text) }])),
  };
  return snapshotOf(entries, new Map(Object.entries(pages).map(([path, text]) => [path, file(text)])), null, new Map(), trash);
}

const BIG = "BIG PAGE\n\nSee [[Hub]], [it](./Area/Hub.md) and ![x](./_assets/used.png).\n";

describe("a page is read for its links once in an operation, once more when it changes", () => {
  const pages = { "Big.md": BIG, "Area/Hub.md": "hub\n", "Other.md": "o\n" };

  test("a new page whose name takes links: the question, and the folder added", () => {
    expect(planCreate(snapshot(pages), "top", "Hub").kind).toBe("sameName");
    expect(timesRead("BIG PAGE")).toBe(1);
    vi.mocked(eventPieces).mockClear();
    const plan = planCreate(snapshot(pages), "top", "Hub", { sameName: "qualify" });
    expect(plan.kind === "create" && plan.writes?.[0].text).toContain("[[Area/Hub]]");
    expect(timesRead("BIG PAGE")).toBe(1);
  });

  test("a rename and a move", () => {
    expect(planRename(snapshot(pages), "Area/Hub.md", "New hub")).toMatchObject({ kind: "move", writes: [{ path: "Big.md" }] });
    expect(timesRead("BIG PAGE")).toBe(2);
    vi.mocked(eventPieces).mockClear();
    expect(planMove(snapshot(pages), "Area/Hub.md", { page: "Other.md" }).kind).toBe("move");
    expect(timesRead("BIG PAGE")).toBe(2);
  });

  test("a delete, and the cleanup, of a deleted page too", () => {
    expect(planDelete(snapshot(pages), { page: "Area/Hub.md" })).toMatchObject({ incoming: [{ page: "Big.md" }] });
    expect(timesRead("BIG PAGE")).toBe(1);
    vi.mocked(eventPieces).mockClear();
    const files = ["_assets/used.png", "_assets/gone.png"];
    expect(unusedFiles(snapshot({ "Other.md": "o\n" }, files, { "Big.md": BIG }))).toEqual(["_assets/gone.png"]);
    expect(timesRead("BIG PAGE")).toBe(1);
  });
});

// ---------------------------------------------------------------------------

/** How many names `run` compares: each goes through String.normalize. */
function namesCompared(run: () => void): number {
  const normalize = vi.spyOn(String.prototype, "normalize");
  try {
    run();
    return normalize.mock.calls.length;
  } finally {
    normalize.mockRestore();
  }
}

test("the cleanup looks through a page's text once in each form it can take, and once more only where a % is left", () => {
  const decoded = vi.spyOn(String.prototype, "replace");
  const files = ["_assets/gone.png", "_assets/a b.png", "_assets/c d.png"];
  const pages = { "Big.md": `${"A plain word of text. ".repeat(500)}\n`, "Other.md": "A file://x/a%2520b.png link, and c%20d.png\n" };
  const unused = unusedFiles(snapshot(pages, files));
  const looks = decoded.mock.calls.filter(([what], i) => String(what).includes("%[0-9a-f]{2}") && String(decoded.mock.contexts[i]).length > 5000).length;
  decoded.mockRestore();
  expect(unused).toEqual(["_assets/gone.png"]);
  expect(looks).toBe(0);
});

describe("a page's links cost as much as there are, not as much as the notebook holds for each", () => {
  // 400 folders of 5 pages, and a page with 3,000 links to a few places.
  const pages: Record<string, string> = { "Hub.md": "hub\n", "Area 7/Page 1.md": "p\n" };
  for (let i = 0; i < 2000; i++) pages[`Area ${i % 400}/Page ${i % 5}.md`] = "p\n";
  const LINKS: Record<string, (i: number) => string> = {
    "missing pages, each another": (i) => `[gone](Nowhere/Gone%20${i}.md)`,
    "folders": () => "[area](./Area%207)",
    "a name many pages have": () => "[[Page 1]]",
    "a page by its path": () => "[[Area 7/Page 1]]",
  };

  test.each(Object.entries(LINKS))("%s", (_, link) => {
    const big = (links: number) => snapshot({ ...pages, "Big.md": `See [[Hub]].\n\n${Array.from({ length: links }, (_, i) => link(i)).join("\n")}\n` }, ["_assets/a.png"]);
    const operations = {
      "moving the page": (links: number) => planMove(big(links), "Big.md", { folder: "Area 9" }),
      "a rename": (links: number) => planRename(big(links), "Hub.md", "Page 1 hub"),
      "a new page": (links: number) => planCreate(big(links), "top", "Page 1"),
      "a delete": (links: number) => planDelete(big(links), { folder: "Area 7" }),
      "the cleanup": (links: number) => unusedFiles(big(links)),
    };
    for (const [name, operation] of Object.entries(operations)) {
      const [few, many] = [10, 3010].map((links) => namesCompared(() => operation(links)));
      // 40 at most for a link. Comparing 400 folders for each is a million.
      expect(many - few, name).toBeLessThan(120_000);
    }
  }, 120_000);
});
