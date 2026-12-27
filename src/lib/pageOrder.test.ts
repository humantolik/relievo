import { describe, expect, test } from "vitest";
import {
  compareTitles,
  readOrder,
  removeFromOrder,
  renameInOrder,
  sortByOrder,
  writeOrder,
  movedBefore,
  joinInOrder,
  type Order,
} from "./pageOrder";

const list = (...entries: string[]): Order => ({ kind: "list", entries });
const sorted = (names: string[], order: Order) =>
  sortByOrder(
    names,
    order,
    (name) => name,
    (name) => name,
  );

describe("compareTitles", () => {
  const sort = (names: string[]) => [...names].sort(compareTitles);

  test("Ukrainian letters in the Ukrainian order: Ґ after Г, Є after Е, Ї after І", () => {
    expect(sort(["Ґанок", "Гора", "Єнот", "Ель", "Їжак", "Іван", "Ирій", "Його"])).toEqual([
      "Гора",
      "Ґанок",
      "Ель",
      "Єнот",
      "Ирій",
      "Іван",
      "Їжак",
      "Його",
    ]);
  });

  test("as before otherwise: Latin before Cyrillic, numbers naturally, letter case ignored", () => {
    expect(sort(["Ясь", "Note 10", "Альбом", "Note 2", "beta", "Beta"])).toEqual(["beta", "Beta", "Note 2", "Note 10", "Альбом", "Ясь"]);
    expect(compareTitles("Мій 10", "Мій 2")).toBeGreaterThan(0);
    expect(compareTitles("a", "A")).toBe(0);
  });

  test("a name in NFD sorts as its NFC form", () => {
    expect(compareTitles("Йогурт".normalize("NFD"), "Йогурт")).toBe(0);
    expect(sort(["Його".normalize("NFD"), "Їжак"])).toEqual(["Їжак", "Його".normalize("NFD")]);
  });

  test("a combining mark that has no letter of its own stays with its letter", () => {
    // A stress mark (U+0301) on a Cyrillic vowel: no precomposed form.
    expect(compareTitles("ма\u0301ма", "мама")).toBe(0);
    expect(sort(["ма\u0301ма", "мазь"])).toEqual(["мазь", "ма\u0301ма"]);
  });
});

describe("readOrder", () => {
  test("a list, read as strings whatever the quoting", () => {
    expect(readOrder('---\norder:\n  - "Brief"\n  - 2024\n  - \'Q1: Plan\'\n  - yes\n---\nBody\n')).toEqual(list("Brief", "2024", "Q1: Plan", "yes"));
    expect(readOrder("---\norder: [b, a]\n---\n")).toEqual(list("b", "a"));
    expect(readOrder("---\norder: []\n---\n")).toEqual(list());
    // An empty item is the name "", which no child has.
    expect(readOrder("---\norder:\n  -\n  - a\n---\n")).toEqual(list("", "a"));
  });

  test("the frontmatter block alone (the sidebar's listing) reads the same", () => {
    expect(readOrder('---\ntitle: x\norder:\n  - "B"\n---\n')).toEqual(list("B"));
  });

  test("no order: key, no frontmatter, no file", () => {
    for (const text of ["---\ntitle: x\n---\n", "Just text\n", "", null, undefined]) expect(readOrder(text)).toEqual({ kind: "none" });
  });

  test("an order: that isn't a list of names can't be used, and reordering is unavailable", () => {
    for (const text of [
      "---\norder: 3\n---\n",
      "---\norder: first\n---\n",
      "---\norder:\n---\n",
      "---\norder:\n  a: 1\n---\n",
      "---\norder:\n  - a\n  - [b, c]\n---\n",
    ]) {
      expect(readOrder(text), text).toEqual({ kind: "unusable" });
    }
  });

  test("YAML that can't be read, and Hugo's front matter, can't be used either", () => {
    expect(readOrder('---\norder: [a\n---\n')).toEqual({ kind: "unusable" });
    expect(readOrder("---\norder: [a]\norder: [b]\n---\n")).toEqual({ kind: "unusable" });
    expect(readOrder('+++\norder = ["a"]\n+++\n')).toEqual({ kind: "unusable" });
  });
});

describe("sortByOrder", () => {
  test("listed children first, in the list's order; the rest alphabetically after them", () => {
    expect(sorted(["Alpha", "Beta", "Gamma", "Delta"], list("Gamma", "Alpha"))).toEqual(["Gamma", "Alpha", "Beta", "Delta"]);
  });

  test("without a list, or with one that can't be used: alphabetically", () => {
    expect(sorted(["b", "a", "Ґ", "Г"], { kind: "none" })).toEqual(["a", "b", "Г", "Ґ"]);
    expect(sorted(["b", "a"], { kind: "unusable" })).toEqual(["a", "b"]);
  });

  test("names with no child are skipped, and kept for later", () => {
    expect(sorted(["b", "a"], list("Gone", "b", "Also gone"))).toEqual(["b", "a"]);
  });

  test("matched by NFC name, then ignoring letter case", () => {
    const nfd = "Мій".normalize("NFD");
    expect(sorted(["z", nfd, "a"], list("Мій", "z"))).toEqual([nfd, "z", "a"]);
    expect(sorted(["Notes", "b"], list("b", "NOTES"))).toEqual(["b", "Notes"]);
  });

  test("an exact entry wins over one that differs in letter case, wherever it is", () => {
    // Case twins (a case-sensitive disk): "NOTES" finds the twin "notes" left over.
    expect(sorted(["Notes", "notes", "x"], list("NOTES", "x", "Notes"))).toEqual(["notes", "x", "Notes"]);
    expect(sorted(["Notes", "notes"], list("notes", "Notes"))).toEqual(["notes", "Notes"]);
  });

  test("a name listed twice counts where it first stands", () => {
    expect(sorted(["a", "b", "c"], list("b", "a", "b"))).toEqual(["b", "a", "c"]);
  });

  test("unlisted children sort by the title they show, ties by name", () => {
    const children = [
      { name: "Q1 - Plan", title: "Q1: Plan" },
      { name: "Z", title: "Budget" },
      { name: "Budget", title: "Budget" },
      { name: "First", title: "First" },
    ];
    const out = sortByOrder(
      children,
      list("First"),
      (c) => c.name,
      (c) => c.title,
    );
    expect(out.map((c) => c.name)).toEqual(["First", "Budget", "Z", "Q1 - Plan"]);
  });
});

describe("joinInOrder", () => {
  test("the page's entry stays where it is, and the folder's goes", () => {
    expect(joinInOrder("---\norder:\n  - Work\n  - A\n  - Projects\n---\n", "Projects", "Work")).toEqual({ ok: true, text: "---\norder:\n  - Work\n  - A\n---\n" });
  });
  test("a page with no entry takes the folder's place", () => {
    expect(joinInOrder("---\norder:\n  - A\n  - Projects\n  - B\n---\nBody\n", "Projects", "Work")).toEqual({ ok: true, text: '---\norder:\n  - A\n  - "Work"\n  - B\n---\nBody\n' });
  });
  test("neither listed, or no list: nothing changes", () => {
    for (const text of ["---\norder:\n  - A\n---\n", "---\ntitle: x\n---\n", "", "---\norder: 3\n---\n"]) {
      expect(joinInOrder(text, "Projects", "Work")).toEqual({ ok: true, text });
    }
  });
});

test("movedBefore: right before the row named, last for null, itself in its place", () => {
  const names = ["A", "B", "C"];
  expect(movedBefore(names, "C", "A")).toEqual(["C", "A", "B"]);
  expect(movedBefore(names, "A", "C")).toEqual(["B", "A", "C"]);
  expect(movedBefore(names, "A", null)).toEqual(["B", "C", "A"]);
  expect(movedBefore(names, "A", "B")).toEqual(names);
  expect(movedBefore(names, "B", "B")).toEqual(names);
});

describe("writeOrder", () => {
  test("a page without frontmatter gets one, and .notebook-root.md is made from nothing", () => {
    expect(writeOrder("Body\n", ["B", "A"])).toEqual({ ok: true, text: '---\norder:\n  - "B"\n  - "A"\n---\nBody\n' });
    expect(writeOrder("", ["Projects", "Inbox"])).toEqual({ ok: true, text: '---\norder:\n  - "Projects"\n  - "Inbox"\n---\n' });
  });

  test("only the order: key's lines change", () => {
    const text = "\uFEFF---\r\ntitle: x # keep\r\norder: [a, b]\r\ncover: c.jpg\r\n---\r\nBody\r\n";
    expect(writeOrder(text, ["b", "a"])).toEqual({
      ok: true,
      text: "\uFEFF---\r\ntitle: x # keep\r\norder: [b, a]\r\ncover: c.jpg\r\n---\r\nBody\r\n",
    });
  });

  test("entries keep their spelling; names with no child stay after the child before them", () => {
    const text = "---\norder:\n  - Gone first\n  - alpha\n  - Old\n  - Beta\n---\n";
    expect(writeOrder(text, ["Beta", "Alpha", "New"])).toEqual({
      ok: true,
      text: '---\norder:\n  - Gone first\n  - Beta\n  - alpha\n  - Old\n  - "New"\n---\n',
    });
  });

  test("the same order already written is left as written", () => {
    const text = "---\norder: [a, b]\n---\n";
    expect(writeOrder(text, ["a", "b"])).toEqual({ ok: true, text });
  });

  test("refused where the order can't be used, or the YAML can't be written", () => {
    expect(writeOrder("---\norder: 3\n---\n", ["a"])).toEqual({ ok: false, reason: "unusable" });
    expect(writeOrder("---\norder: [a\n---\n", ["a"])).toEqual({ ok: false, reason: "unusable" });
    expect(writeOrder("---\n{order: [a, b]}\n---\n", ["b", "a"])).toEqual({ ok: false, reason: "unsupported" });
  });
});

describe("comments and spelling in an order: list", () => {
  const COMMENTED = "---\ntitle: x\norder: # mine\n  # keep me\n  - a\n  - 'b' # why\n\n  # about c\n  - \"c\"   # c too\n  # after\nnext: y\n---\nBody\n";

  test("a reorder moves each entry with its comments and spelling", () => {
    expect(writeOrder(COMMENTED, ["c", "a", "b"])).toEqual({
      ok: true,
      text: "---\ntitle: x\norder: # mine\n\n  # about c\n  - \"c\"   # c too\n  # keep me\n  - a\n  - 'b' # why\n  # after\nnext: y\n---\nBody\n",
    });
  });

  test("from the issue: both comments stay", () => {
    expect(writeOrder("---\norder:\n  # keep me\n  - a\n  - b # why\n---\n", ["b", "a"])).toEqual({
      ok: true,
      text: "---\norder:\n  - b # why\n  # keep me\n  - a\n---\n",
    });
  });

  test("a new child comes as the app writes values, at the list's indent; names with no child stay", () => {
    expect(writeOrder("---\norder:\n- Gone # x\n- A\n---\n", ["New", "A"])).toEqual({
      ok: true,
      text: '---\norder:\n- Gone # x\n- "New"\n- A\n---\n',
    });
    expect(writeOrder("---\norder:\n    # top\n    - A\n---\n", ["New", "A"])).toEqual({
      ok: true,
      text: '---\norder:\n    - "New"\n    # top\n    - A\n---\n',
    });
  });

  test("line endings stay, and an entry written over several lines moves whole", () => {
    expect(writeOrder('---\r\norder:\r\n  - a # x\r\n  - "b\r\n    c"\r\n---\r\n', ["b c", "a"])).toEqual({
      ok: true,
      text: '---\r\norder:\r\n  - "b\r\n    c"\r\n  - a # x\r\n---\r\n',
    });
    expect(writeOrder("---\norder:\n  - a\n  - |-\n    b\n---\n", ["b", "a"])).toEqual({ ok: true, text: "---\norder:\n  - |-\n    b\n  - a\n---\n" });
    expect(writeOrder("---\r\norder:\r\n  - a\r\n---\r\n", ["New", "a"])).toEqual({ ok: true, text: '---\r\norder:\r\n  - "New"\r\n  - a\r\n---\r\n' });
  });

  test("a list on one line stays one, with its spelling, and what follows it", () => {
    expect(writeOrder("---\norder: [a,  'b', \"c\"] # mine\n---\n", ["c", "a", "b"])).toEqual({
      ok: true,
      text: "---\norder: [\"c\",  a,  'b'] # mine\n---\n",
    });
    expect(writeOrder("---\norder: [ a, b ]\n---\n", ["b", "New", "a"])).toEqual({ ok: true, text: '---\norder: [ b, "New", a ]\n---\n' });
    expect(writeOrder("---\norder: [a]\n---\n", ["New", "a"])).toEqual({ ok: true, text: '---\norder: ["New", a]\n---\n' });
    expect(writeOrder("---\norder: [] # mine\n---\n", ["b", "a"])).toEqual({ ok: true, text: '---\norder: # mine\n  - "b"\n  - "a"\n---\n' });
  });

  test("a layout that can't be kept is refused: nothing is lost, and the text stays", () => {
    for (const text of [
      "---\norder: [a, # one\n  b]\n---\n",
      "---\norder: [\n  a,\n  b\n]\n---\n",
      "---\norder:\n  -\n    a # dash alone\n  - b\n---\n",
    ]) {
      expect(writeOrder(text, ["b", "a"]), text).toEqual({ ok: false, reason: "unsupported" });
    }
  });

  test("a reorder that would break the YAML is refused", () => {
    // An alias can't come before its anchor.
    expect(writeOrder("---\norder:\n  - &x a\n  - b\n  - *x\n---\n", ["b", "a"])).toEqual({ ok: false, reason: "unsupported" });
    expect(writeOrder("---\norder:\n  - &y a\n  - b\n---\n", ["b", "a"])).toEqual({ ok: true, text: "---\norder:\n  - b\n  - &y a\n---\n" });
    expect(writeOrder("---\nother: &x b\norder:\n  - a\n  - *x\n---\n", ["b", "a"])).toEqual({ ok: true, text: "---\nother: &x b\norder:\n  - *x\n  - a\n---\n" });
  });

  test("a rename changes only that entry's value: comments stay, and what is around it", () => {
    expect(renameInOrder(COMMENTED, "b", "Bee")).toEqual({ ok: true, text: COMMENTED.replace("'b'", '"Bee"') });
    expect(renameInOrder("---\norder: [a,  b] # mine\n---\n", "b", "Bee")).toEqual({ ok: true, text: '---\norder: [a,  "Bee"] # mine\n---\n' });
  });

  test("an entry that leaves takes no comment with it: they stay in the list", () => {
    expect(removeFromOrder(COMMENTED, "b")).toEqual({ ok: true, text: COMMENTED.replace("  - 'b' # why\n\n", "  # why\n\n") });
    expect(removeFromOrder(COMMENTED, "a")).toEqual({ ok: true, text: COMMENTED.replace("  # keep me\n  - a\n", "  # keep me\n") });
    expect(removeFromOrder(COMMENTED, "c")).toEqual({ ok: true, text: COMMENTED.replace('  - "c"   # c too\n', "  # c too\n") });
    expect(removeFromOrder("---\norder: [a,  b] # mine\n---\n", "a")).toEqual({ ok: true, text: "---\norder: [b] # mine\n---\n" });
    expect(removeFromOrder("---\norder: [a] # mine\n---\n", "a")).toEqual({ ok: true, text: "---\norder: [] # mine\n---\n" });
  });

  test("in CRLF too", () => {
    expect(removeFromOrder("---\r\norder:\r\n  - a # x\r\n  - b\r\n---\r\n", "a")).toEqual({ ok: true, text: "---\r\norder:\r\n  # x\r\n  - b\r\n---\r\n" });
    expect(removeFromOrder("---\r\norder: # k\r\n  - a # x\r\n---\r\n", "a")).toEqual({ ok: true, text: "---\r\norder: [] # k\r\n  # x\r\n---\r\n" });
  });

  test("the last entry leaving leaves an empty list, its comments after it", () => {
    expect(removeFromOrder("---\norder: # mine\n  # keep me\n  - a # why\nnext: y\n---\n", "a")).toEqual({
      ok: true,
      text: "---\norder: [] # mine\n  # keep me\n  # why\nnext: y\n---\n",
    });
    expect(readOrder("---\norder: [] # mine\n  # keep me\n  # why\nnext: y\n---\n")).toEqual(list());
    expect(removeFromOrder("---\norder:\n  - a\n---\n", "a")).toEqual({ ok: true, text: "---\norder: []\n---\n" });
  });

  test("a rename onto a name listed for nothing keeps that entry's comments too", () => {
    expect(renameInOrder("---\norder:\n  - B # gone\n  - A\n---\n", "A", "B")).toEqual({ ok: true, text: '---\norder:\n  # gone\n  - "B"\n---\n' });
  });

  test("a join keeps the comments of the entry that goes", () => {
    expect(joinInOrder("---\norder:\n  - Work # w\n  - Projects # p\n---\n", "Projects", "Work")).toEqual({ ok: true, text: "---\norder:\n  - Work # w\n  # p\n---\n" });
    expect(joinInOrder("---\norder:\n  - A # a\n  - Projects # p\n---\n", "Projects", "Work")).toEqual({ ok: true, text: '---\norder:\n  - A # a\n  - "Work" # p\n---\n' });
  });

  test("where the list can't be changed without losing something, a rename and a move away are refused too", () => {
    const text = "---\norder: [a, # one\n  b]\n---\n";
    expect(renameInOrder(text, "a", "z")).toEqual({ ok: false, reason: "unsupported" });
    expect(removeFromOrder(text, "a")).toEqual({ ok: false, reason: "unsupported" });
    // A comment on a block scalar's first line would go with its entry.
    expect(removeFromOrder("---\norder:\n  - a\n  - >- # about b\n    b\n---\n", "b")).toEqual({ ok: false, reason: "unsupported" });
  });
});

describe("letter-case twins (a case-sensitive disk)", () => {
  const text = "---\norder: [Notes, b]\n---\n";
  const rows = ["Notes", "notes", "b"];

  test("a twin with no entry of its own leaves the other's alone", () => {
    expect(removeFromOrder(text, "notes", rows)).toEqual({ ok: true, text });
    expect(renameInOrder(text, "notes", "zz", rows)).toEqual({ ok: true, text });
  });

  test("the twin the entry names has it", () => {
    expect(removeFromOrder(text, "Notes", rows)).toEqual({ ok: true, text: "---\norder: [b]\n---\n" });
    expect(renameInOrder(text, "Notes", "zz", rows)).toEqual({ ok: true, text: '---\norder: ["zz", b]\n---\n' });
  });

  test("an exact entry comes first wherever it is; then one ignoring letter case, as the sidebar reads them", () => {
    const both = "---\norder: [NOTES, b, Notes]\n---\n";
    expect(removeFromOrder(both, "Notes", rows)).toEqual({ ok: true, text: "---\norder: [NOTES, b]\n---\n" });
    expect(removeFromOrder(both, "notes", rows)).toEqual({ ok: true, text: "---\norder: [b, Notes]\n---\n" });
    expect(sortByOrder(["Notes", "notes"], readOrder(both), (n) => n, (n) => n)).toEqual(["notes", "Notes"]);
  });

  test("with no twin, letter case is ignored as before", () => {
    expect(removeFromOrder(text, "notes", ["notes", "b"])).toEqual({ ok: true, text: "---\norder: [b]\n---\n" });
    expect(renameInOrder(text, "notes", "zz", ["notes", "b"])).toEqual({ ok: true, text: '---\norder: ["zz", b]\n---\n' });
  });

  test("a join: the page's own entry, not its twin's", () => {
    const listed = "---\norder: [Work, Folder]\n---\n";
    expect(joinInOrder(listed, "Folder", "work", ["Work", "work", "Folder"])).toEqual({ ok: true, text: '---\norder: [Work, "work"]\n---\n' });
  });
});

describe("renameInOrder and removeFromOrder", () => {
  test("a rename changes the entry where it is", () => {
    const text = "---\norder:\n  - a\n  - Client A\n  - b\n---\nBody\n";
    expect(renameInOrder(text, "Client A", "Client B")).toEqual({ ok: true, text: '---\norder:\n  - a\n  - "Client B"\n  - b\n---\nBody\n' });
  });

  test("matched as children are: NFC, then letter case", () => {
    const text = "---\norder:\n  - client a\n  - x\n---\n";
    expect(renameInOrder(text, "Client A", "Client B")).toEqual({ ok: true, text: '---\norder:\n  - "Client B"\n  - x\n---\n' });
    const nfd = `---\norder:\n  - ${"Йогурт".normalize("NFD")}\n---\n`;
    expect(renameInOrder(nfd, "Йогурт", "Кефір")).toEqual({ ok: true, text: '---\norder:\n  - "Кефір"\n---\n' });
  });

  test("a name the list already holds for nothing goes, so it isn't listed twice", () => {
    const text = "---\norder:\n  - B\n  - A\n---\n";
    expect(renameInOrder(text, "A", "B")).toEqual({ ok: true, text: '---\norder:\n  - "B"\n---\n' });
  });

  test("nothing to change: no list, no entry, an order that can't be used", () => {
    for (const text of ["Body\n", "---\ntitle: x\n---\n", "---\norder: [a]\n---\n", "---\norder: 3\n---\n", "---\norder: [a\n---\n"]) {
      expect(renameInOrder(text, "Client A", "Client B"), text).toEqual({ ok: true, text });
      expect(removeFromOrder(text, "Client A"), text).toEqual({ ok: true, text });
    }
  });

  test("a page that moves away leaves its parent's list", () => {
    const text = "---\norder:\n  - a\n  - Client A\n  - b\n---\n";
    expect(removeFromOrder(text, "client a")).toEqual({ ok: true, text: "---\norder:\n  - a\n  - b\n---\n" });
  });

  test("a frontmatter edit that is refused says why", () => {
    expect(renameInOrder("---\n{order: [a]}\n---\n", "a", "b")).toEqual({ ok: false, reason: "unsupported" });
  });
});
