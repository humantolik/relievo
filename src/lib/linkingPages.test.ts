import { describe, expect, test } from "vitest";
import type { TextAsk, TextResults } from "./api";
import { linkingPages, LinksKept, searchWithLinks, type LinkSource } from "./linkingPages";
import { indexOfPaths } from "./linkResolver";

const PAGES: Record<string, string> = {
  "Home.md": "x\n",
  "Notes/Home.md": "x\n",
  "A.md": "first\n\n- see [home](./Home.md) and [home](./Home.md)\n",
  "Notes/B.md": "[home](./Home.md)\n",
  "Prop.md": "---\nup: \"[[/Home]]\"\n---\ntext\n",
  "None.md": "Home\n",
};
const source = (pages = PAGES, more: Partial<LinkSource> = {}): LinkSource => ({
  naming: () => Promise.resolve(Object.keys(pages)),
  read: (paths) => Promise.resolve(paths.map((path) => ({ text: pages[path], hash: path }))),
  index: indexOfPaths(Object.keys(pages)),
  open: null,
  ...more,
});

describe("the pages that link to one", () => {
  test("as the app resolves links, each with the line of its first", async () => {
    expect(await linkingPages(["Home.md"], source())).toEqual(new Map([["A.md", "- see [home](./Home.md) and [home](./Home.md)"], ["Prop.md", ""]]));
    expect([...(await linkingPages(["Home.md", "Notes/Home.md"], source())).keys()]).toEqual(["A.md", "Notes/B.md", "Prop.md"]);
  });

  test("the open page as it is now, and one that can't be read left out", async () => {
    const open = { path: "None.md", text: "[now](./Home.md)\n" };
    const read: LinkSource["read"] = (paths) => Promise.resolve(paths.map((path) => (path === "A.md" ? { error: { kind: "notUtf8" } } : { text: PAGES[path], hash: "" })));
    expect([...(await linkingPages(["Home.md"], source(PAGES, { open, read }))).keys()]).toEqual(["Prop.md", "None.md"]);
  });
});

describe("a page that everything links to", () => {
  const many = Object.fromEntries([["Home.md", "x\n"], ...Array.from({ length: 700 }, (_, i) => [`${i}.md`, `[home](./Home.md)\n\n${"слово [інше](./None.md) ".repeat(60)}\n`])]) as Record<string, string>;

  test("the window goes on meanwhile", async () => {
    let turns = 0;
    let going = true;
    const turn = () => {
      turns++;
      if (going) setTimeout(turn, 0);
    };
    setTimeout(turn, 0);
    // (Answers come at once here: only what it does itself lets others go on.)
    const found = await linkingPages(["Home.md"], source(many));
    going = false;
    expect(found.size).toBe(700);
    expect(turns).toBeGreaterThan(5);
  });

  test("it stops when nobody waits for the answer, and that isn't kept", async () => {
    let asked = 0;
    let read = 0;
    const { index } = source(many);
    const gone = source(many, {
      index,
      wanted: () => ++asked < 3,
      read: (paths) => {
        read += paths.length;
        return Promise.resolve(paths.map((path) => ({ text: many[path], hash: "" })));
      },
    });
    const kept = new LinksKept();
    expect((await kept.linking(["Home.md"], gone)).size).toBeLessThan(700);
    expect(read).toBeLessThan(400);
    expect((await kept.linking(["Home.md"], source(many, { index }))).size).toBe(700);
    // Nor is another page read once nobody does.
    read = 0;
    expect((await linkingPages(["Home.md"], { ...gone, wanted: () => false })).size).toBe(0);
    expect(read).toBe(0);
  });
});

describe("a search with links", () => {
  const NONE: TextResults = { used: 0, total: 0, hits: [], searched: 0, unread: 0, unreadFolders: 0, inCloud: 0 };

  test("asks for the pages that link to every page asked for, and shows the link's line where no words are", async () => {
    const asked: TextAsk[] = [];
    const search = (ask: TextAsk) => {
      asked.push(ask);
      return Promise.resolve({ ...NONE, total: 1, hits: [{ path: "A.md", line: "" }] });
    };
    const found = await searchWithLinks({ queries: [{ text: "", links: [["Home.md"]] }], limit: 5 }, source(), new LinksKept(), search);
    expect(asked).toEqual([{ queries: [{ text: "", among: ["A.md", "Prop.md"] }], limit: 5 }]);
    expect(found.hits).toEqual([{ path: "A.md", line: "- see [home](./Home.md) and [home](./Home.md)" }]);
    await searchWithLinks({ queries: [{ text: "", links: [["Home.md"], ["Notes/Home.md"]] }], limit: 5 }, source(), new LinksKept(), search);
    expect(asked[1].queries).toEqual([{ text: "", among: [] }]);
  });

  test("what is asked instead has the links it asks for itself, or none", async () => {
    let asked: TextAsk | null = null;
    const search = (ask: TextAsk) => {
      asked = ask;
      return Promise.resolve({ ...NONE, instead: { used: 1, total: 1, hits: [{ path: "A.md", line: "" }] } });
    };
    const home = { links: [["Home.md"]] };
    const found = await searchWithLinks({ queries: [{ text: "кава", ...home, has: ["table"] }], instead: [{ text: "кава" }, { text: "", ...home }], limit: 5 }, source(), new LinksKept(), search);
    expect(asked!.instead).toEqual([{ text: "кава" }, { text: "", among: ["A.md", "Prop.md"] }]);
    expect(found.instead!.hits).toEqual([{ path: "A.md", line: "- see [home](./Home.md) and [home](./Home.md)" }]);
  });

  test("one without them goes as it is", async () => {
    const ask = { queries: [{ text: "кава" }], limit: 5 };
    const naming = () => Promise.reject(new Error("not asked"));
    expect(await searchWithLinks(ask, source(PAGES, { naming }), new LinksKept(), (sent) => Promise.resolve({ ...NONE, total: sent === ask ? 7 : 0 }))).toMatchObject({ total: 7 });
  });
});
