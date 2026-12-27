import { Fragment, Schema, type Node } from "@milkdown/kit/prose/model";
import { Transform } from "@milkdown/kit/prose/transform";
import { describe, expect, test } from "vitest";
import { samePage } from "./blockDiff";
import { blocksOfPart, compareVersion, stepsBack, takePart, wordsApart, type VersionPart, type VersionRow } from "./versionParts";

// The editor's own schema needs a browser.
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    heading: { content: "inline*", group: "block", attrs: { id: { default: "" }, level: { default: 1 } } },
    bullet_list: { content: "list_item+", group: "block" },
    list_item: { content: "paragraph block*", attrs: { label: { default: "•" }, checked: { default: null } } },
    blockquote: { content: "block+", group: "block" },
    table: { content: "table_row+", group: "block" },
    table_row: { content: "table_cell*" },
    table_cell: { content: "paragraph" },
    wikilink: { group: "inline", inline: true, attrs: { source: {} } },
    text: { group: "inline" },
  },
  marks: { strong: {} },
});

const text = (s: string) => (s ? [schema.text(s)] : []);
const p = (s: string) => schema.node("paragraph", null, text(s));
const h = (s: string) => schema.node("heading", null, text(s));
const li = (s: string, checked: boolean | null = null, ...more: Node[]) => schema.node("list_item", { checked }, [p(s), ...more]);
const ul = (...items: Node[]) => schema.node("bullet_list", null, items);
const table = (...rows: string[][]) => schema.node("table", null, rows.map((cells) => schema.node("table_row", null, cells.map((c) => schema.node("table_cell", null, p(c))))));
const page = (...blocks: Node[]) => schema.node("doc", null, blocks.length ? blocks : [p("")]);

/** The page `is` with one part as the version has it. */
function withPart(is: Node, part: VersionPart): Node {
  const tr = new Transform(is);
  takePart(tr, is, part);
  tr.doc.check();
  return tr.doc;
}
const words = (blocks: readonly Node[]) => blocks.map((block) => block.textContent).join("|");
const told = (rows: readonly VersionRow[]) =>
  rows.map((row) => {
    const inside = row.around.map(({ node, goesOn }) => `${node.type.name}${goesOn ? "…" : ""}>`).join("");
    return inside + (row.kind === "same" ? `=${words(row.blocks)}` : `-${words(row.was)} +${words(row.is)}`);
  });
const parts = (was: Node, is: Node) => compareVersion(was, is).filter((row): row is VersionRow & VersionPart & { kind: "part" } => row.kind === "part");

describe("what differs, row by row", () => {
  test("a paragraph that went, one that came, and one that was edited", () => {
    const was = page(h("Brief"), p("Couples who plan a wedding"), p("The budget is small"), p("End"));
    const is = page(h("Brief"), p("The budget is big"), p("New here"), p("End"));
    expect(told(compareVersion(was, is))).toEqual(["=Brief", "-Couples who plan a wedding +", "-The budget is small +The budget is big", "- +New here", "=End"]);
  });

  test("an item in a list is a row of its own, in its list, and the bullet around it is shown once", () => {
    const was = page(ul(li("one"), li("two", null, ul(li("deep"), li("gone"))), li("three")));
    const is = page(ul(li("one"), li("two", null, ul(li("deep"))), li("three", true)));
    expect(told(compareVersion(was, is))).toEqual([
      "bullet_list>=one",
      "bullet_list…>list_item>=two",
      "bullet_list…>list_item…>bullet_list>=deep",
      "bullet_list…>list_item…>bullet_list…>-gone +",
      "bullet_list…>-three +three",
    ]);
  });

  test("a table by its rows, but not when its columns differ", () => {
    expect(told(compareVersion(page(table(["a", "b"], ["1", "2"])), page(table(["a", "b"], ["1", "3"]))))).toEqual(["table>=ab", "table…>-12 +13"]);
    expect(told(compareVersion(page(table(["a", "b"])), page(table(["a", "b", "c"]))))).toEqual(["-ab +abc"]);
  });

  test("two pages alike have no part; empty lines at the end don't count", () => {
    expect(told(compareVersion(page(p("a"), p("")), page(p("a"))))).toEqual(["=a"]);
    expect(told(compareVersion(page(), page(p("a"))))).toEqual(["- +a"]);
    expect(told(compareVersion(page(), page()))).toEqual([]);
  });
});

/** mulberry32 (rules, process.md). */
function randomFrom(seed: number) {
  return (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

describe("taking back", () => {
  test("one part leaves everything else; all of them, in any order, give the version", () => {
    const rnd = randomFrom(7);
    const line = () => ["alpha", "beta", "gamma", "alpha beta gamma", "alpha beta delta", ""][rnd(6)];
    const item = (deep: number): Node => li(line(), [null, true, false][rnd(3)], ...(deep > 0 && rnd(3) === 0 ? [ul(...Array.from({ length: 1 + rnd(3) }, () => item(deep - 1)))] : []));
    const block = () => [() => p(line()), () => h(line()), () => ul(...Array.from({ length: 1 + rnd(4) }, () => item(2))), () => table(["x", "y"], ...Array.from({ length: rnd(3) }, () => [line(), line()]))][rnd(4)]();
    const some = () => page(...Array.from({ length: rnd(6) }, block));
    /** The same page with a few things changed. */
    const edited = (doc: Node): Node => {
      const blocks: Node[] = [];
      doc.forEach((b) => {
        const what = rnd(6);
        if (what === 0) return;
        if (what === 1) blocks.push(block());
        blocks.push(what === 2 ? block() : b.type.name === "bullet_list" && what > 3 ? ul(...[...Array(b.childCount).keys()].filter(() => rnd(4) > 0).map((i) => b.child(i)), li("put in")) : b);
      });
      return page(...blocks);
    };
    let taken = 0;
    for (let round = 0; round < 3000; round++) {
      const was = some();
      let is = rnd(4) === 0 ? some() : edited(was);
      // (One taken back can show two that were hidden in it, but it ends.)
      let steps = 0;
      for (let left = parts(was, is); left.length > 0 && steps < 100; left = parts(was, is), steps++) is = withPart(is, left[rnd(left.length)]);
      taken += steps;
      expect(samePage(was, is), `${was} from ${is}`).toBe(true);
    }
    expect(taken).toBeGreaterThan(3000);
  });

  test("one block of several: brought back next to what is there, or taken out alone", () => {
    const is = page(h("A"), p("new one"), p("new two"), p("End"));
    const [part] = parts(page(h("A"), p("Couples who plan"), p("Prices for summer"), p("Owen takes pictures"), p("End")), is);
    expect([part.was.length, part.is.length]).toEqual([3, 2]);
    const after = blocksOfPart(part).map((block) => told(compareVersion(withPart(is, block), withPart(is, block))));
    expect(after).toEqual([
      ["=A|Couples who plan|new one|new two|End"],
      ["=A|Prices for summer|new one|new two|End"],
      ["=A|Owen takes pictures|new one|new two|End"],
      ["=A|new two|End"],
      ["=A|new one|End"],
    ]);
  });

  test("the last block of a page leaves an empty line", () => {
    const is = page(p("only"));
    expect(withPart(is, parts(page(), is)[0]).toString()).toBe(page().toString());
  });
});

describe("words", () => {
  const bold = (s: string) => schema.text(s, [schema.mark("strong")]);
  const para = (...inline: (string | Node)[]) => schema.node("paragraph", null, inline.map((i) => (typeof i === "string" ? schema.text(i) : i)));
  const runs = (was: Node, is: Node) => wordsApart(was, is)?.map(({ kind, content }) => `${{ same: "=", gone: "-", new: "+" }[kind]}${content.textBetween(0, content.size, "", "◆")}`) ?? null;

  test("words that went and came, whole phrases together", () => {
    expect(runs(p("Couples who plan a small wedding in Kyiv"), p("Couples who plan a big party in Kyiv"))).toEqual(["=Couples who plan a ", "-small wedding", "+big party", "= in Kyiv"]);
    expect(runs(p("The budget is 100."), p("The budget is 100, maybe 120."))).toEqual(["=The budget is 100", "+, maybe 120", "=."]);
    expect(runs(p("The budget is 1,200 for spring"), p("The budget is 1,250 for spring"))).toEqual(["=The budget is ", "-1,200", "+1,250", "= for spring"]);
    expect(runs(p("Вуличка їхня довга"), p("Вуличка їхня дуже довга"))).toEqual(["=Вуличка їхня ", "+дуже ", "=довга"]);
  });

  test("formatting and links count as words do", () => {
    expect(runs(para("call ", "Owen", " today please"), para("call ", bold("Owen"), " today please"))).toEqual(["=call ", "-Owen", "+Owen", "= today please"]);
    const link = (source: string) => schema.node("wikilink", { source });
    expect(runs(para("see the page ", link("A"), " first"), para("see the page ", link("B"), " first"))).toEqual(["=see the page ", "-◆", "+◆", "= first"]);
  });

  test("two texts with little in common are two texts", () => {
    expect(runs(p("Couples who plan a wedding"), p("Prices for the summer season and more"))).toBeNull();
    expect(runs(p("a"), h("a"))).toBeNull();
    expect(runs(p(""), p("something"))).toBeNull();
  });

  test("put together, they are the two versions", () => {
    const rnd = randomFrom(3);
    const some = () => Array.from({ length: rnd(12) }, () => ["one", "two", "three", ",", "  ", "é́", "👩‍👧"][rnd(7)]).join([" ", ""][rnd(2)]);
    let merged = 0;
    for (let round = 0; round < 10_000; round++) {
      const [was, is] = [p(some()), p(some())];
      const found = wordsApart(was, is);
      if (!found) continue;
      merged++;
      const side = (other: "gone" | "new") => found.filter(({ kind }) => kind !== other).reduce((all, { content }) => all.append(content), Fragment.empty);
      expect(side("new").eq(was.content), `${was} ${is}`).toBe(true);
      expect(side("gone").eq(is.content), `${was} ${is}`).toBe(true);
    }
    expect(merged).toBeGreaterThan(500);
  });
});

describe("the way back to a whole version", () => {
  const back = (was: Node, is: Node) => stepsBack(was, is).reduce((tr, step) => tr.step(step), new Transform(is));

  test("in parts, so what is between them stays the very same", () => {
    const [kept, item] = [p("Kept"), li("kept")];
    const was = page(p("One"), kept, ul(li("all of a"), item, li("the end of c")), p("End"));
    const is = page(p("Two"), kept, ul(li("all of a"), li("new"), item, li("the end of c, changed")), p("End"));
    const steps = stepsBack(was, is);
    expect(steps.length).toBeGreaterThan(2);
    const doc = back(was, is).doc;
    expect(samePage(doc, was)).toBe(true);
    expect(doc.child(1)).toBe(kept);
  });

  test("any page into any other", () => {
    const blocks = [p("a"), p("b"), p(""), h("H"), ul(li("x")), ul(li("x"), li("y", true)), schema.node("blockquote", null, [p("q"), ul(li("x"))]), table(["1", "2"]), table(["1", "2"], ["3", "4"]), table(["1"])];
    // (mulberry32)
    let seed = 7;
    const random = () => {
      let t = (seed += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const any = () => page(...Array.from({ length: Math.floor(random() * 6) }, () => blocks[Math.floor(random() * blocks.length)]));
    for (let i = 0; i < 3000; i++) {
      const [was, is] = [any(), any()];
      expect(samePage(back(was, is).doc, was), `${was} from ${is}`).toBe(true);
    }
  });

  test("the last item of a list, taken out alone, takes its list along", () => {
    const [was, is] = [page(p("a"), ul(li("x"), li("y"))), page(p("a"), ul(li("z")))];
    const [part] = parts(was, is);
    const out = blocksOfPart(part).find((one) => one.is.length > 0)!;
    expect(withPart(is, out).toString()).toBe(page(p("a")).toString());
  });
});
