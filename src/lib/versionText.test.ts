import { describe, expect, test } from "vitest";
import { indexOfPaths } from "./linkResolver";
import { followMoves, pathThen, withTodaysName } from "./versionText";

const moved = (at: number, ...moves: [string, string][]) => ({ at, moves });

describe("links in an older version follow what moved since", () => {
  test("the page itself renamed: its pictures and subpages", () => {
    const index = indexOfPaths(["Letter.md", "Letter/_assets/x.png", "Letter/Sub.md", "Home.md"], ["Letter", "Letter/_assets"]);
    const moves = [moved(200, ["Brief.md", "Letter.md"], ["Brief", "Letter"])];
    const text = "![photo|300](./Brief/_assets/x.png)\n\n[Sub](./Brief/Sub.md) [Home](./Home.md)\n";
    expect(followMoves(text, "Letter.md", 100, moves, index)).toBe("![photo|300](./Letter/_assets/x.png)\n\n[Sub](./Letter/Sub.md) [Home](./Home.md)\n");
    // Kept after the rename: its links are right already.
    expect(followMoves(text, "Letter.md", 201, moves, index)).toBe(text);
    // In the same second: the page was left right before it moved.
    expect(followMoves(text, "Letter.md", 200, moves, index)).not.toBe(text);
    expect(pathThen("Letter.md", 100, moves)).toBe("Brief.md");
  });

  test("moved to another folder, then renamed, while a page it links to went elsewhere", () => {
    const index = indexOfPaths(["Archive/Letter.md", "Clients/Owen.md", "Home.md"], ["Archive", "Clients"]);
    const moves = [
      moved(200, ["Work/Brief.md", "Archive/Brief.md"]),
      moved(300, ["Work/Owen.md", "Clients/Owen.md"]),
      moved(400, ["Archive/Brief.md", "Archive/Letter.md"]),
    ];
    const text = "[Owen](./Owen.md) and [Home](../Home.md) and [[Owen]]\n";
    expect(followMoves(text, "Archive/Letter.md", 100, moves, index)).toBe("[Owen](../Clients/Owen.md) and [Home](../Home.md) and [[Owen]]\n");
    // From between the first two.
    expect(followMoves("[Owen](../Work/Owen.md)\n", "Archive/Letter.md", 250, moves, index)).toBe("[Owen](../Clients/Owen.md)\n");
  });

  test("a linked page renamed: the link and its text, as the rename changed them on the page", () => {
    const index = indexOfPaths(["Page.md", "Новий.md"]);
    const moves = [moved(200, ["Старий.md", "Новий.md"])];
    expect(followMoves("[Старий](./Старий.md) and [this one](./Старий.md) and [[Старий|x]]\n", "Page.md", 100, moves, index)).toBe(
      "[Новий](./Новий.md) and [this one](./Новий.md) and [[Новий|x]]\n",
    );
  });

  test("what doesn't name anything that moved stays to the byte, broken links too", () => {
    const index = indexOfPaths(["Page.md", "B.md"]);
    const text = "* [gone](Gone.md)\r\n\r\n[web](https://a.example/A.md)";
    expect(followMoves(text, "Page.md", 100, [moved(200, ["A.md", "B.md"])], index)).toBe(text);
    expect(followMoves("[a](./C.md)\n", "Page.md", 100, [moved(200, ["A.md", "B.md"]), moved(300, ["B.md", "C.md"], ["C.md", "D.md"])], index)).toBe("[a](./D.md)\n");
  });
});

describe("the page's name and the order of its subpages are today's", () => {
  const front = (yaml: string) => `---\n${yaml}\n---\nBody.\n`;

  test("a title that is the name goes with the name, both ways", () => {
    // Renamed since: the name of then doesn't come back.
    expect(withTodaysName(front('title: "Q1: Plan"\nicon: x'), front("icon: y"), "Q1 - Plan", "Plan")).toBe(front("icon: x"));
    expect(withTodaysName(front("icon: x"), front('title: "Q2: Plan"'), "Plan", "Q2 - Plan")).toBe(front('icon: x\ntitle: "Q2: Plan"'));
    expect(withTodaysName("Body.\n", front('title: "Q2: Plan"'), "Plan", "Q2 - Plan")).toBe('---\ntitle: "Q2: Plan"\n---\nBody.\n');
  });

  test("a title that is an ordinary property is part of the version", () => {
    expect(withTodaysName(front("title: Old post"), front("title: New post"), "2026-post", "2026-post")).toBe(front("title: Old post"));
  });

  test("the order is today's", () => {
    expect(withTodaysName(front("order:\n  - A\n  - B\nstatus: old"), front('order:\n  - "B"\n  - "A"\nstatus: new'), "P", "P")).toBe(front('order:\n  - "B"\n  - "A"\nstatus: old'));
    expect(withTodaysName(front("order:\n  - A"), "Body.\n", "P", "P")).toBe("Body.\n");
  });

  test("frontmatter that can't be read, or isn't YAML, stays as it was", () => {
    for (const text of [front("a: [1"), '+++\ntitle = "x"\n+++\nBody.\n']) expect(withTodaysName(text, front('title: "Q2: Plan"'), "Plan", "Q2 - Plan")).toBe(text);
  });
});
