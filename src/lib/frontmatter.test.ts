import { describe, expect, test } from "vitest";
import {
  APP_KEYS,
  quotedWikilinks,
  readFrontmatter,
  removeFrontmatterKey,
  setFrontmatterKey,
  setQuotedWikilink,
  type AppKey,
  type EditRefusal,
  type FrontmatterEdit,
  type YamlValue,
} from "./frontmatter";
import { splitMarkdownFile } from "./markdownFile";

/** The settings of `text`, as plain data for toEqual (Maps as entry lists). */
function settingsOf(text: string): unknown {
  const read = readFrontmatter(text);
  return read.kind === "settings" ? plain(read.settings) : read.kind;
}

function plain(value: YamlValue | ReadonlyMap<string, YamlValue>): unknown {
  if (value instanceof Map) return [...value].map(([k, v]) => [plain(k), plain(v)]);
  if (Array.isArray(value)) return value.map(plain);
  return value;
}

describe("readFrontmatter", () => {
  test("every value is text, a list or a mapping: numbers, dates and yes stay text", () => {
    const text = "---\na: 2024\nb: 1.0\nc: yes\nd: null\ne: ~\nf: true\ng:\nh: 2024-01-05\n---\nBody\n";
    expect(settingsOf(text)).toEqual([
      ["a", "2024"],
      ["b", "1.0"],
      ["c", "yes"],
      ["d", "null"],
      ["e", "~"],
      ["f", "true"],
      ["g", ""],
      ["h", "2024-01-05"],
    ]);
  });

  test("Obsidian's properties: lists in both styles, quoted text, nested mappings, file order", () => {
    const text = [
      "---",
      "title: \"Q1: Plan\"",
      "tags:",
      "  - work",
      "  - 2024",
      "aliases: [Brief, 'The brief']",
      "cssclasses:",
      "up: \"[[Projects]]\"",
      "meta:",
      "  author: Me",
      "---",
      "",
    ].join("\n");
    expect(settingsOf(text)).toEqual([
      ["title", "Q1: Plan"],
      ["tags", ["work", "2024"]],
      ["aliases", ["Brief", "The brief"]],
      ["cssclasses", ""],
      ["up", "[[Projects]]"],
      ["meta", [["author", "Me"]]],
    ]);
  });

  test("a BOM, CRLF line endings, an empty block, comments only", () => {
    expect(settingsOf("\uFEFF---\r\ntitle: Привіт\r\n---\r\nТекст\r\n")).toEqual([["title", "Привіт"]]);
    expect(settingsOf("---\n---\n")).toEqual([]);
    expect(settingsOf("---\n# just a note\n---\nBody\n")).toEqual([]);
    expect(settingsOf("---\ntitle: x\n---")).toEqual([["title", "x"]]);
  });

  test("the frontmatter block alone reads the same as the whole page", () => {
    expect(settingsOf("---\ntitle: x\n---\n")).toEqual(settingsOf("---\ntitle: x\n---\n\nBody\n"));
  });

  test("keys that are names of object properties are ordinary keys", () => {
    expect(settingsOf("---\n__proto__: x\nconstructor: y\n---\n")).toEqual([
      ["__proto__", "x"],
      ["constructor", "y"],
    ]);
  });

  test("no frontmatter: none, also for a divider further down or an unclosed fence", () => {
    expect(readFrontmatter("")).toEqual({ kind: "none" });
    expect(readFrontmatter("Text\n\n---\n\ntitle: x\n---\n")).toEqual({ kind: "none" });
    expect(readFrontmatter("---\ntitle: x\n\nBody\n")).toEqual({ kind: "none" });
    expect(readFrontmatter(" ---\ntitle: x\n---\n")).toEqual({ kind: "none" });
  });

  // Hugo reads these at the top of a page; the app holds no settings in them.
  test.each([
    ["TOML between +++ lines", '+++\ntitle = "Old post"\ndate = 2024-01-05\ndraft = true\n+++\nBody\n'],
    ["TOML after a BOM, in CRLF", '\uFEFF+++\r\ntitle = "Допис"\r\n+++\r\nТекст\r\n'],
    ["TOML with blanks after its fences, ending the file", "+++ \ndraft = true\n+++"],
    ["an empty TOML block", "+++\n+++\nBody\n"],
    ["a JSON object", '{\n  "title": "Old post",\n  "draft": true\n}\nBody\n'],
    ["a JSON object on one line", '{"draft": true}\nBody\n'],
    ["an empty JSON object", "{ }\nBody\n"],
  ])("front matter in another format: foreign: %s", (_label, text) => {
    expect(readFrontmatter(text)).toEqual({ kind: "foreign" });
  });

  test.each([
    ["an unclosed +++", "+++\ntitle = x\nBody\n"],
    ["+++ inside a line", "+++ draft +++\nBody\n"],
    ["+++ further down", "Body\n+++\na = 1\n+++\n"],
    ["a template that starts with {{", "{{date}}\n\n# {{title}}\n"],
    ["text in braces", "{draft} ideas\n"],
    ["a brace further down", "Body\n{\"a\": 1}\n"],
  ])("text, not front matter: none: %s", (_label, text) => {
    expect(readFrontmatter(text)).toEqual({ kind: "none" });
  });

  test.each([
    ["YAML that can't be read", "---\ntitle: [a\n---\n"],
    ["a duplicate key", "---\ntitle: a\ntitle: b\n---\n"],
    ["a duplicate key, quoted once", "---\ntitle: a\n'title': b\n---\n"],
    ["a duplicate key in a nested mapping", "---\nmeta:\n  a: 1\n  a: 2\n---\n"],
    ["a list at the top", "---\n- a\n- b\n---\n"],
    ["text at the top", "---\njust text\n---\n"],
    ["a tab as indentation", "---\n\ttitle: x\n---\n"],
    ["two documents", "---\ntitle: x\n...\nmore: y\n---\n"],
    ["a reserved character", "---\ntitle: @x\n---\n"],
    ["a key that is a list", "---\n? [a, b]\n: c\n---\n"],
    ["aliases that expand too far", `---\na: &a [x, x, x]\nb: &b [*a, *a, *a]\nc: &c [*b, *b, *b]\nd: &d [*c, *c, *c]\ne: &e [*d, *d, *d]\nf: [*e, *e, *e]\n---\n`],
  ])("unreadable: %s", (_label, text) => {
    expect(readFrontmatter(text)).toEqual({ kind: "unreadable" });
  });
});

type Edit = ["set", AppKey, string | string[]] | ["remove", AppKey];

interface EditCase {
  before: string;
  edit: Edit;
  /** The exact text afterwards, or why nothing may be written. */
  after: string | { refused: EditRefusal };
}

const apply = (text: string, [op, key, value]: Edit) =>
  op === "set" ? setFrontmatterKey(text, key, value!) : removeFrontmatterKey(text, key);

const OBSIDIAN = [
  "---",
  "tags:",
  "  - work",
  "  - 'client'",
  "aliases: [Brief, \"The brief\"]",
  "created: 2024-01-05",
  "\"quoted key\": yes   # a comment",
  "cssclasses:",
  "",
  "# a comment line",
  "---",
  "",
  "Body",
  "",
].join("\n");

const cases: Record<string, EditCase> = {
  // A new frontmatter.
  "no frontmatter: an empty page gets one": {
    before: "",
    edit: ["set", "title", "Q1: Plan"],
    after: '---\ntitle: "Q1: Plan"\n---\n',
  },
  "no frontmatter: it goes right before the body": {
    before: "# Plan\n\nText\n",
    edit: ["set", "title", "Plan"],
    after: '---\ntitle: "Plan"\n---\n# Plan\n\nText\n',
  },
  "no frontmatter: after the BOM, in CRLF when the file uses CRLF": {
    before: "\uFEFFТекст\r\nДругий\r\n",
    edit: ["set", "title", "Нотатки"],
    after: '\uFEFF---\r\ntitle: "Нотатки"\r\n---\r\nТекст\r\nДругий\r\n',
  },
  "no frontmatter: a body without a final newline that starts with a divider": {
    before: "---\n\nText",
    edit: ["set", "title", "x"],
    after: '---\ntitle: "x"\n---\n---\n\nText',
  },
  "no frontmatter: a list": {
    before: "Body\n",
    edit: ["set", "order", ["Brief", "2024"]],
    after: '---\norder:\n  - "Brief"\n  - "2024"\n---\nBody\n',
  },

  // A new key.
  "an empty frontmatter gets the key between its fences": {
    before: "---\n---\n\nBody\n",
    edit: ["set", "title", "x"],
    after: '---\ntitle: "x"\n---\n\nBody\n',
  },
  "a frontmatter with only a comment gets the key after it": {
    before: "---\n# draft\n---\nBody\n",
    edit: ["set", "title", "x"],
    after: '---\n# draft\ntitle: "x"\n---\nBody\n',
  },
  "a new key goes last; every key Obsidian writes stays as written": {
    before: OBSIDIAN,
    edit: ["set", "title", "Q1: Plan"],
    after: OBSIDIAN.replace("# a comment line\n", '# a comment line\ntitle: "Q1: Plan"\n'),
  },
  "a new key in CRLF with a BOM": {
    before: "\uFEFF---\r\ntags: [a]\r\n---\r\nТекст\r\n",
    edit: ["set", "title", "New"],
    after: '\uFEFF---\r\ntags: [a]\r\ntitle: "New"\r\n---\r\nТекст\r\n',
  },
  "a new key in a frontmatter that ends the file": {
    before: "---\na: 1\n---",
    edit: ["set", "title", "x"],
    after: '---\na: 1\ntitle: "x"\n---',
  },
  "a new key in an indented mapping gets its indent": {
    before: "---\n  a: 1\n---\n",
    edit: ["set", "order", ["b"]],
    after: '---\n  a: 1\n  order:\n    - "b"\n---\n',
  },
  "an empty list": {
    before: "---\na: 1\n---\n",
    edit: ["set", "order", []],
    after: "---\na: 1\norder: []\n---\n",
  },

  // An existing key.
  "a key at the start is changed in place": {
    before: "---\ntitle: Old\ntags: [a]\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\ntags: [a]\n---\n',
  },
  "a key in the middle is changed in place": {
    before: "---\na: 1\ntitle: Old\nb: 2\n---\n",
    edit: ["set", "title", "New"],
    after: '---\na: 1\ntitle: "New"\nb: 2\n---\n',
  },
  "a key at the end is changed in place": {
    before: "---\na: 1\ntitle: Old\n---\n",
    edit: ["set", "title", "New"],
    after: '---\na: 1\ntitle: "New"\n---\n',
  },
  "the comment at the end of its line stays": {
    before: "---\ntitle: Old   # set by Hugo\nb: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"   # set by Hugo\nb: x\n---\n',
  },
  "a # inside the old value is no comment": {
    before: '---\ntitle: "a # b" # c\nx: \'d # e\'\n---\n',
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New" # c\nx: \'d # e\'\n---\n',
  },
  "a single-quoted value": {
    before: "---\ntitle: 'It''s old'\n---\n",
    edit: ["set", "title", "It's new"],
    after: '---\ntitle: "It\'s new"\n---\n',
  },
  "a literal block scalar is replaced whole": {
    before: "---\ntitle: |\n  Old\n  title\nnext: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nnext: x\n---\n',
  },
  "a folded block scalar that keeps its blank lines is replaced with them": {
    before: "---\ntitle: >+\n  Old\n\n\nnext: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nnext: x\n---\n',
  },
  "a block scalar's header comment stays": {
    before: "---\ntitle: |- # mine\n  Old\nnext: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New" # mine\nnext: x\n---\n',
  },
  "a plain value over two lines": {
    before: "---\ntitle: Old\n  continued\nnext: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nnext: x\n---\n',
  },
  "a double-quoted value over two lines": {
    before: '---\ntitle: "Old\n  continued"\nnext: x\n---\n',
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nnext: x\n---\n',
  },
  "an explicit key": {
    before: "---\n? title\n: Old\nb: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nb: x\n---\n',
  },
  "an empty value": {
    before: "---\ntitle:\nb: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New"\nb: x\n---\n',
  },
  "an empty value with a comment": {
    before: "---\ntitle: # empty\nb: x\n---\n",
    edit: ["set", "title", "New"],
    after: '---\ntitle: "New" # empty\nb: x\n---\n',
  },
  "CRLF with a BOM": {
    before: "\uFEFF---\r\ntitle: Old\r\ntags: [a]\r\n---\r\n\r\nТекст\r\n",
    edit: ["set", "title", "New"],
    after: '\uFEFF---\r\ntitle: "New"\r\ntags: [a]\r\n---\r\n\r\nТекст\r\n',
  },
  "an indented mapping keeps its indent": {
    before: "---\n  a: 1\n  title: Old\n---\n",
    edit: ["set", "title", "New"],
    after: '---\n  a: 1\n  title: "New"\n---\n',
  },
  "quotes and backslashes are escaped": {
    before: "---\ntitle: Old\n---\n",
    edit: ["set", "title", 'Say "hi" \\ now'],
    after: '---\ntitle: "Say \\"hi\\" \\\\ now"\n---\n',
  },
  "control characters, separators and a BOM in a name are escaped": {
    before: "",
    edit: ["set", "order", ["a\tb", "c\nd", "e\u0085f\u2028g\uFEFFh\u0007"]],
    after: '---\norder:\n  - "a\\tb"\n  - "c\\nd"\n  - "e\\u0085f\\u2028g\\ufeffh\\u0007"\n---\n',
  },

  // Lists.
  "a flow list becomes a block list; the comment on its line stays": {
    before: "---\norder: [a, b] # mine\nnext: x\n---\n",
    edit: ["set", "order", ["b", "a"]],
    after: '---\norder: # mine\n  - "b"\n  - "a"\nnext: x\n---\n',
  },
  "a block list without indent is replaced whole": {
    before: "---\norder:\n- a\n- b\ncover: x\n---\n",
    edit: ["set", "order", ["c"]],
    after: '---\norder:\n  - "c"\ncover: x\n---\n',
  },
  "a block list's own comments go with it; the comment after it stays": {
    before: "---\norder:\n  # first\n  - a\n  - b\n# about cover\ncover: x\n---\n",
    edit: ["set", "order", ["c"]],
    after: '---\norder:\n  - "c"\n# about cover\ncover: x\n---\n',
  },
  "a list in an indented mapping": {
    before: "---\n  order:\n    - a\n---\n",
    edit: ["set", "order", ["b"]],
    after: '---\n  order:\n    - "b"\n---\n',
  },
  "a list replaced by text": {
    before: "---\ncover:\n  - a\n---\n",
    edit: ["set", "cover", "Client A/_assets/cover.jpg"],
    after: '---\ncover: "Client A/_assets/cover.jpg"\n---\n',
  },

  // The value is there already.
  "the same text, written another way: nothing changes": {
    before: "---\ntitle: Plan # c\n---\n",
    edit: ["set", "title", "Plan"],
    after: "---\ntitle: Plan # c\n---\n",
  },
  "the same list, written another way: nothing changes": {
    before: "---\norder: [A, 2024]\n---\n",
    edit: ["set", "order", ["A", "2024"]],
    after: "---\norder: [A, 2024]\n---\n",
  },

  // Removing.
  "removing a key at the start": {
    before: "---\ntitle: x\ntags: [a]\n---\nBody\n",
    edit: ["remove", "title"],
    after: "---\ntags: [a]\n---\nBody\n",
  },
  "removing a key in the middle": {
    before: "---\na: 1\ntitle: x\nb: 2\n---\n",
    edit: ["remove", "title"],
    after: "---\na: 1\nb: 2\n---\n",
  },
  "removing a block scalar at the end": {
    before: "---\na: 1\ntitle: |\n  x\n  y\n---\n",
    edit: ["remove", "title"],
    after: "---\na: 1\n---\n",
  },
  "removing a block list": {
    before: "---\norder:\n  - a\n  - b\nnext: y\n---\n",
    edit: ["remove", "order"],
    after: "---\nnext: y\n---\n",
  },
  "the comment on the key's line goes with it, comment lines around it stay": {
    before: "---\n# The title:\ntitle: x # c\n# The rest:\nb: 2\n---\n",
    edit: ["remove", "title"],
    after: "---\n# The title:\n# The rest:\nb: 2\n---\n",
  },
  "removing a key from CRLF with a BOM": {
    before: "\uFEFF---\r\ntitle: x\r\nb: 2\r\n---\r\nТекст\r\n",
    edit: ["remove", "title"],
    after: "\uFEFF---\r\nb: 2\r\n---\r\nТекст\r\n",
  },
  "removing the last key removes the block": {
    before: '---\ntitle: "Q1: Plan"\n---\n# Q1\n',
    edit: ["remove", "title"],
    after: "# Q1\n",
  },
  "removing the last key removes the block with the blank lines in and after it": {
    before: "---\n\ntitle: x\n\n---\n\n\nBody\n",
    edit: ["remove", "title"],
    after: "Body\n",
  },
  "removing the last key keeps the BOM and CRLF": {
    before: "\uFEFF---\r\ntitle: x\r\n---\r\nТекст\r\n",
    edit: ["remove", "title"],
    after: "\uFEFFТекст\r\n",
  },
  "removing the last key of a frontmatter that ends the file": {
    before: "---\ntitle: x\n---",
    edit: ["remove", "title"],
    after: "",
  },
  "a comment left alone keeps the block": {
    before: "---\n# keep me\ntitle: x\n---\nBody\n",
    edit: ["remove", "title"],
    after: "---\n# keep me\n---\nBody\n",
  },
  "removing a key that isn't there changes nothing": {
    before: "---\na: 1\n---\n",
    edit: ["remove", "title"],
    after: "---\na: 1\n---\n",
  },
  "removing from an empty frontmatter changes nothing": {
    before: "---\n---\n",
    edit: ["remove", "title"],
    after: "---\n---\n",
  },
  "removing from a page without frontmatter changes nothing": {
    before: "Body\n",
    edit: ["remove", "title"],
    after: "Body\n",
  },

  // Nothing is written.
  "YAML that can't be read": {
    before: "---\ntitle: [a\n---\nBody\n",
    edit: ["set", "title", "x"],
    after: { refused: "unreadable" },
  },
  "YAML that can't be read, even when the key isn't there": {
    before: "---\ntags: [a\n---\nBody\n",
    edit: ["remove", "title"],
    after: { refused: "unreadable" },
  },
  "a duplicate key": {
    before: "---\ntitle: a\ntitle: b\n---\n",
    edit: ["set", "title", "x"],
    after: { refused: "unreadable" },
  },
  "a duplicate of another key": {
    before: "---\ntags: a\ntags: b\n---\n",
    edit: ["remove", "title"],
    after: { refused: "unreadable" },
  },
  "a list at the top": {
    before: "---\n- a\n---\n",
    edit: ["set", "title", "x"],
    after: { refused: "unreadable" },
  },
  "a mapping in flow style": {
    before: "---\n{title: x, b: y}\n---\n",
    edit: ["set", "title", "z"],
    after: { refused: "unsupported" },
  },
  "a mapping in flow style with that key alone keeps its style": {
    before: "---\n{title: x}\n---\n",
    edit: ["remove", "title"],
    after: { refused: "unsupported" },
  },
  "a mapping in flow style that holds the value already": {
    before: "---\n{title: x, b: y}\n---\n",
    edit: ["set", "title", "x"],
    after: "---\n{title: x, b: y}\n---\n",
  },
  "an anchor another key uses": {
    before: "---\ntitle: &t Old\nalias: *t\n---\n",
    edit: ["set", "title", "New"],
    after: { refused: "unsupported" },
  },
  "a document end marker the new key would come after": {
    before: "---\na: 1\n...\n---\n",
    edit: ["set", "title", "x"],
    after: { refused: "unsupported" },
  },

  // Front matter in another format: a YAML block in front of it would be
  // what Hugo reads, and Hugo's own would become text (a draft published).
  "Hugo's TOML front matter": {
    before: '+++\ntitle = "Old post"\ndate = 2024-01-05\ndraft = true\n+++\nBody\n',
    edit: ["set", "title", "Q1: Plan"],
    after: { refused: "unsupported" },
  },
  "Hugo's TOML front matter after a BOM, in CRLF": {
    before: '\uFEFF+++\r\ntitle = "Допис"\r\n+++\r\nТекст\r\n',
    edit: ["set", "order", ["A"]],
    after: { refused: "unsupported" },
  },
  "Hugo's JSON front matter": {
    before: '{\n  "title": "Old post",\n  "draft": true\n}\nBody\n',
    edit: ["set", "cover", "cover.jpg"],
    after: { refused: "unsupported" },
  },
  "Hugo's front matter, even when the key isn't there to remove": {
    before: '+++\ntitle = "Old post"\n+++\nBody\n',
    edit: ["remove", "title"],
    after: { refused: "unsupported" },
  },
  "a YAML block whose removal would leave Hugo's TOML at the top": {
    before: '---\ntitle: x\n---\n+++\ndraft = true\n+++\nBody\n',
    edit: ["remove", "title"],
    after: { refused: "unsupported" },
  },
  "an unclosed +++ is text: the page gets a YAML block": {
    before: "+++\nnot closed\n",
    edit: ["set", "title", "x"],
    after: '---\ntitle: "x"\n---\n+++\nnot closed\n',
  },
  "a template that starts with {{ is text: the page gets a YAML block": {
    before: "{{date}}\n",
    edit: ["set", "title", "x"],
    after: '---\ntitle: "x"\n---\n{{date}}\n',
  },
  "a YAML block above a TOML-looking body is the page's frontmatter": {
    before: "---\na: 1\n---\n+++\ndraft = true\n+++\n",
    edit: ["set", "title", "x"],
    after: '---\na: 1\ntitle: "x"\n---\n+++\ndraft = true\n+++\n',
  },
};

describe("one-key edits", () => {
  test.each(Object.entries(cases))("%s", (_name, c) => {
    const result = apply(c.before, c.edit);
    if (typeof c.after !== "string") {
      expect(result).toEqual({ ok: false, reason: c.after.refused });
      return;
    }
    expect(result).toEqual({ ok: true, text: c.after });
    // What was written reads back as written, and doing it again changes nothing.
    const [op, key, value] = c.edit;
    const read = readFrontmatter(c.after);
    const settings = read.kind === "settings" ? read.settings : new Map<string, YamlValue>();
    if (op === "set") expect(plain(settings.get(key)!)).toEqual(value);
    else expect(settings.has(key)).toBe(false);
    expect(apply(c.after, c.edit)).toEqual({ ok: true, text: c.after });
  });

  test("only the keys the app owns", () => {
    expect(() => setFrontmatterKey("", "tags" as AppKey, "x")).toThrow(/doesn't write the key "tags"/);
    expect(() => removeFrontmatterKey("---\ntags: a\n---\n", "tags" as AppKey)).toThrow();
  });

  test.each([
    "2024",
    "1.0",
    "yes",
    "null",
    "~",
    "",
    "- a",
    "#tag",
    "a # b",
    ": x",
    "x:",
    "x: y",
    "[x]",
    "{x: y}",
    "*x",
    "&x",
    "!x",
    "%x",
    "@x",
    "`x`",
    "'x'",
    '"x"',
    "\\",
    "a\\nb",
    "---",
    "...",
    "  spaced  ",
    "Q1: Plan",
    "Зустріч з клієнтом",
    "😀 Ideas",
    "a\tb\nc\r\u0085\u2028\u2029\uFEFF\u0000",
  ])("%j is written so that it reads back the same", (value) => {
    for (const before of ["", "---\ntitle: Old\nb: x\n---\nBody\n", "---\nb: x\n---\n"]) {
      const result = setFrontmatterKey(before, "title", value);
      expect(result.ok).toBe(true);
      const read = result.ok ? readFrontmatter(result.text) : null;
      expect(read?.kind === "settings" && read.settings.get("title")).toBe(value);
    }
  });
});

describe("every edit over a range of layouts", () => {
  const layouts = [
    "",
    "# only a comment\n",
    "title: x\n",
    "title: x # c\ntags: [a, b]\n",
    "tags:\n  - a\n  - b\ntitle: |\n  x\n  y\n\ncover: 'a b'\n",
    "a: 1\n\n\ntitle: >-\n  folded\n  text\n# trailing\n",
    "order:\n- a\n- b\nicon: 😀\ncover: \"x.png\" # c\n",
    "  title: x\n  order:\n    - a\n",
    "? title\n: x\nb: y\n",
    "title:\norder:\ncover:\nicon:\n",
    "meta:\n  title: nested\n  order: [x]\n",
    "a: \"two\n  lines\" # c\ntitle: 'q''s'\n",
    "x: &a v\ny: *a\n",
    "z: |+\n  kept\n\n\n",
    "title: x\r\nb: y\r\n",
    "{title: x}\n",
    "title: a\ntitle: b\n",
  ];
  const texts = layouts.flatMap((yaml) => {
    const eol = yaml.includes("\r\n") ? "\r\n" : "\n";
    return ["", "\uFEFF"].flatMap((bom) =>
      ["", `Body${eol}`, `${eol}${eol}# H${eol}---${eol}x`].map((body) => `${bom}---${eol}${yaml}---${eol}${body}`),
    );
  });
  texts.push("", "Body\n", "\uFEFFText\r\nMore\r\n", "---\nunclosed\n", "---\nx\n---");
  const edits: [string, (text: string) => FrontmatterEdit][] = [];
  for (const key of APP_KEYS) {
    for (const v of ["Q1: Plan", "", 'a"b\\c', "2024", "- a"]) edits.push([`${key} = ${v}`, (t) => setFrontmatterKey(t, key, v)]);
    for (const v of [["A", "B"], [], ["x\ny"]]) edits.push([`${key} = [${v}]`, (t) => setFrontmatterKey(t, key, v)]);
    edits.push([`no ${key}`, (t) => removeFrontmatterKey(t, key)]);
  }
  const lines = (text: string) => text.replace(/^\uFEFF/, "").split("\n");

  /** Everything after the closing fence line (blank lines included). */
  const afterFences = (text: string) =>
    text.slice(/^\uFEFF?(---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$))?/.exec(text)![0].length);

  test.each(edits)("%s keeps the BOM and the body, and a removal only removes lines", (label, edit) => {
    for (const text of texts) {
      const result = edit(text);
      if (!result.ok) continue;
      const { bom, body } = splitMarkdownFile(text);
      const kept = readFrontmatter(result.text).kind === "none" ? body : afterFences(text);
      expect(result.text.startsWith(bom) && result.text.endsWith(kept), JSON.stringify(text)).toBe(true);
      expect(readFrontmatter(result.text).kind, JSON.stringify(result.text)).not.toBe("unreadable");
      if (label.startsWith("no ")) {
        // The new lines are the old ones with some left out.
        const before = lines(text);
        let at = 0;
        for (const line of lines(result.text)) {
          while (at < before.length && before[at] !== line) at++;
          expect(at < before.length, `${JSON.stringify(text)} -> ${JSON.stringify(result.text)}`).toBe(true);
          at++;
        }
      }
    }
  });
});

describe("quotedWikilinks", () => {
  const values = (text: string) => quotedWikilinks(text).map((link) => [link.at, link.value, text.slice(link.start, link.end)]);

  test("a string in quotes that is one wikilink, in any property", () => {
    const text = [
      "---",
      'up: "[[Projects]]"',
      "down: '[[Client A/Brief|the brief]]'",
      "related:",
      '  - "[[One]]"',
      "  - plain",
      "  - '![[two.png|300]]'",
      'flow: ["[[Three#Goals]]", other]',
      "meta:",
      '  deep: "[[Four]]"',
      "  list:",
      '    - "[[Five]]"',
      "---",
      "Body [[Not this]]",
    ].join("\n");
    expect(values(text)).toEqual([
      [["up"], "[[Projects]]", '"[[Projects]]"'],
      [["down"], "[[Client A/Brief|the brief]]", "'[[Client A/Brief|the brief]]'"],
      [["related", 0], "[[One]]", '"[[One]]"'],
      [["related", 2], "![[two.png|300]]", "'![[two.png|300]]'"],
      [["flow", 0], "[[Three#Goals]]", '"[[Three#Goals]]"'],
      [["meta", "deep"], "[[Four]]", '"[[Four]]"'],
      [["meta", "list", 0], "[[Five]]", '"[[Five]]"'],
    ]);
  });

  test("offsets count the BOM and line endings", () => {
    const text = '\uFEFF---\r\na: 1\r\nup: "[[P]]"\r\n---\r\n';
    const [link] = quotedWikilinks(text);
    expect(text.slice(link.start, link.end)).toBe('"[[P]]"');
  });

  test("not a link: no quotes, other text around it, a Markdown link, a key", () => {
    for (const yaml of [
      "up: [[Projects]]",
      "up: see [[Projects]]",
      'up: "see [[Projects]]"',
      'up: "[[A]] and [[B]]"',
      'up: "[Projects](Projects.md)"',
      'up: "[[]]"',
      '"[[Key]]": value',
      "up: |\n  [[Projects]]",
      'up: "[[a\\nb]]"',
    ]) {
      expect(quotedWikilinks(`---\n${yaml}\n---\n`), yaml).toEqual([]);
    }
  });

  test("nothing without readable frontmatter", () => {
    expect(quotedWikilinks('Just text "[[A]]"\n')).toEqual([]);
    expect(quotedWikilinks('---\nup: "[[A]]\n---\n')).toEqual([]);
    expect(quotedWikilinks('---\nup: "[[A]]"\nup: "[[B]]"\n---\n')).toEqual([]);
    expect(quotedWikilinks('+++\nup = "[[A]]"\n+++\n')).toEqual([]);
    expect(quotedWikilinks("---\n---\nBody\n")).toEqual([]);
  });
});

describe("setQuotedWikilink", () => {
  const edit = (text: string, n: number, value: string): FrontmatterEdit => setQuotedWikilink(text, quotedWikilinks(text)[n], value);

  test("only that string changes, in its own quotes; every other byte stays", () => {
    const text =
      '\uFEFF---\r\n# a comment\r\ntags: [a,   b]\r\nup:   "[[Old]]"  # kept\r\nsecond: \'[[Old]]\'\r\nkeep: "x"\r\n---\r\n\r\nBody [[Old]]\r\n';
    expect(edit(text, 0, "[[New]]")).toEqual({ ok: true, text: text.replace('"[[Old]]"', '"[[New]]"') });
    expect(edit(text, 1, "[[New]]")).toEqual({ ok: true, text: text.replace("'[[Old]]'", "'[[New]]'") });
  });

  test("a list item, a flow list and a nested mapping", () => {
    const text = '---\nlist:\n  - "[[A]]"\n  - "[[A]]"\nflow: ["[[A]]", b]\nmeta: {up: "[[A]]"}\n---\n';
    expect(edit(text, 1, "[[B]]")).toEqual({ ok: true, text: '---\nlist:\n  - "[[A]]"\n  - "[[B]]"\nflow: ["[[A]]", b]\nmeta: {up: "[[A]]"}\n---\n' });
    expect(edit(text, 2, "[[B]]")).toEqual({ ok: true, text: '---\nlist:\n  - "[[A]]"\n  - "[[A]]"\nflow: ["[[B]]", b]\nmeta: {up: "[[A]]"}\n---\n' });
    expect(edit(text, 3, "[[B]]")).toEqual({ ok: true, text: '---\nlist:\n  - "[[A]]"\n  - "[[A]]"\nflow: ["[[A]]", b]\nmeta: {up: "[[B]]"}\n---\n' });
  });

  test("a top-level mapping in flow style holds the string in place too", () => {
    const text = '---\n{up: "[[A]]", x: 1}\n---\n';
    expect(edit(text, 0, "[[B]]")).toEqual({ ok: true, text: '---\n{up: "[[B]]", x: 1}\n---\n' });
  });

  test("characters the quotes can't hold are written as they must be", () => {
    expect(edit('---\nup: "[[A]]"\n---\n', 0, '[[a"b\\c]]')).toEqual({ ok: true, text: '---\nup: "[[a\\"b\\\\c]]"\n---\n' });
    expect(edit("---\nup: '[[A]]'\n---\n", 0, "[[it's]]")).toEqual({ ok: true, text: "---\nup: '[[it''s]]'\n---\n" });
    for (const value of ['[[a"b\\c]]', "[[it's]]"]) {
      for (const text of ['---\nup: "[[A]]"\n---\n', "---\nup: '[[A]]'\n---\n"]) {
        const result = edit(text, 0, value);
        expect(result.ok && readFrontmatter(result.text)).toEqual({ kind: "settings", settings: new Map([["up", value]]) });
      }
    }
  });

  test("a string with escapes of its own gets its new value in the same quotes", () => {
    const text = '---\nup: "[[\\u0041]]"\nb: x\n---\n';
    expect(quotedWikilinks(text)[0].value).toBe("[[A]]");
    expect(edit(text, 0, "[[B]]")).toEqual({ ok: true, text: '---\nup: "[[B]]"\nb: x\n---\n' });
  });

  test("the same value leaves the text as it is", () => {
    const text = "---\nup: '[[A]]'\n---\n";
    expect(edit(text, 0, "[[A]]")).toEqual({ ok: true, text });
  });

  test("refused: a string another key takes through an alias", () => {
    const text = '---\nup: &x "[[A]]"\nother: *x\n---\n';
    expect(edit(text, 0, "[[B]]")).toEqual({ ok: false, reason: "unsupported" });
  });

  test("refused: a value that isn't one wikilink, or a link from another text", () => {
    const text = '---\nup: "[[A]]"\n---\n';
    expect(edit(text, 0, "plain")).toEqual({ ok: false, reason: "unsupported" });
    const stale = { ...quotedWikilinks(text)[0], at: ["gone"] };
    expect(setQuotedWikilink(text, stale, "[[B]]")).toEqual({ ok: false, reason: "unsupported" });
    const moved = { ...quotedWikilinks(text)[0], start: 0 };
    expect(setQuotedWikilink(text, moved, "[[B]]")).toEqual({ ok: false, reason: "unsupported" });
  });

  test("refused: frontmatter the app can't read", () => {
    const link = { at: ["up"], value: "[[A]]", start: 8, end: 15 };
    expect(setQuotedWikilink('---\nup: "[[A]]"\nup: "[[B]]"\n---\n', link, "[[C]]")).toEqual({ ok: false, reason: "unreadable" });
    expect(setQuotedWikilink("Body\n", link, "[[C]]")).toEqual({ ok: false, reason: "unsupported" });
  });
});
