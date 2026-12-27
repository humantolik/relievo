import { describe, expect, test } from "vitest";
import { FoldKeeper, readFolds, withPage, type KeptFold } from "./keptFolds";

const fold = (title: string, closed = false): KeptFold => ({ type: "toggle", title, nth: 0, closed });

/** A keeper, and what it wrote; `hold`: a write waits until it is let go. */
function keeping(text: string | null = null) {
  const writes: string[] = [];
  let fails = false;
  let held: Promise<void> = Promise.resolve();
  const keeper = new FoldKeeper(async (workspace, written) => {
    await held;
    if (fails) throw new Error("the disk is full");
    writes.push(`${workspace} ${written}`);
  });
  keeper.start("/Notes", text);
  return { keeper, writes, fail: (now: boolean) => void (fails = now), hold: () => { let go = () => {}; held = new Promise((r) => (go = r)); return () => go(); } };
}

describe("what is kept of toggles and cards", () => {
  test("comes back for its page, and only where it differs from the marks", async () => {
    const { keeper, writes } = keeping();
    keeper.keep("A.md", [fold("One")]);
    keeper.keep("B.md", [fold("Two", true)]);
    await keeper.settled();
    const again = keeping(writes.at(-1)!.slice("/Notes ".length)).keeper;
    expect(again.of("A.md")).toEqual([fold("One")]);
    expect(again.of("B.md")).toEqual([fold("Two", true)]);
    keeper.keep("A.md", []);
    await keeper.settled();
    expect(writes.at(-1)).not.toContain("A.md");
  });

  test("follows a page that is renamed", async () => {
    const { keeper } = keeping(JSON.stringify({ "Old.md": [fold("One")] }));
    keeper.moved((page) => (page === "Old.md" ? "New/Name.md" : page));
    expect([keeper.of("Old.md"), keeper.of("New/Name.md")]).toEqual([[], [fold("One")]]);
    // Its own, not those of a page that had that name before.
    const { keeper: again } = keeping(JSON.stringify({ "A.md": [fold("Mine")], "B.md": [fold("Gone")] }));
    again.moved((page) => (page === "A.md" ? "B.md" : page));
    expect(again.of("B.md")).toEqual([fold("Mine")]);
  });

  test("the same again writes nothing; of several at once only the newest is written", async () => {
    const { keeper, writes, hold } = keeping();
    keeper.keep("A.md", [fold("One")]);
    await keeper.settled();
    keeper.keep("A.md", [fold("One")]);
    await keeper.settled();
    expect(writes).toHaveLength(1);
    const go = hold();
    for (const title of ["a", "b", "c", "d"]) keeper.keep("A.md", [fold(title)]);
    go();
    await keeper.settled();
    expect(writes.length).toBeLessThanOrEqual(3);
    expect(writes.at(-1)).toContain('"d"');
  });

  test("one that couldn't be written goes with the next", async () => {
    const { keeper, writes, fail } = keeping();
    fail(true);
    keeper.keep("A.md", [fold("One")]);
    await keeper.settled();
    fail(false);
    keeper.keep("B.md", [fold("Two")]);
    await keeper.settled();
    expect(writes.at(-1)).toContain("A.md");
  });

  test("nothing is kept for no notebook, nor for the last one", async () => {
    const { keeper, writes } = keeping(JSON.stringify({ "A.md": [fold("One")] }));
    keeper.stop();
    expect(keeper.of("A.md")).toEqual([]);
    keeper.keep("A.md", [fold("Two")]);
    await keeper.settled();
    expect(writes).toEqual([]);
  });

  test("what isn't that is nothing", () => {
    for (const text of [null, "", "{", "[]", "3", '{"A.md":3}', '{"A.md":[{"type":"toggle"}]}', '{"A.md":[{"type":"toggle","title":"x","nth":0.5,"closed":true}]}']) expect(readFolds(text), String(text)).toEqual({});
    expect(readFolds(JSON.stringify({ "A.md": [fold("One")], "B.md": 1 }))).toEqual({ "A.md": [fold("One")] });
  });

  test("the pages left longest ago go first", () => {
    let folds = {};
    for (let i = 0; i < 510; i++) folds = withPage(folds, `${i}.md`, [fold("x")]);
    folds = withPage(folds, "20.md", [fold("y")]);
    folds = withPage(folds, "new.md", [fold("z")]);
    const pages = Object.keys(folds);
    expect(pages).toHaveLength(500);
    expect([pages.includes("5.md"), pages.includes("20.md"), pages.at(-1)]).toEqual([false, true, "new.md"]);
  });
});
