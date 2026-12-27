import { describe, expect, test } from "vitest";
import { composeMarkdownFile, editorMarkdown, splitMarkdownFile } from "./markdownFile";

const samples = [
  "",
  "plain text",
  "plain text\n",
  "# Heading\n\nBody\n",
  "---\ntitle: Brief\ntags: [a, b]\n---\n\n# Body\n",
  "---\ntitle: x\n---\nBody right after\n",
  "---\n---\n",
  "---\nonly: frontmatter\n---",
  "﻿---\r\ntitle: Привіт\r\n---\r\n\r\nТекст\r\n",
  "---\nnot closed\n\nBody\n",
  "--- \nspaced: fence\n---  \n\n\nBody\n",
  "Text\n\n---\n\nAfter a divider\n",
  "mixed\r\nline\nendings\r\n",
  '+++\ntitle = "x"\n+++\n\nBody\n',
  '\uFEFF+++\r\ntitle = "Допис"\r\n+++\r\nТекст\r\n',
  "+++ \ndraft = true\n+++",
  '{\n  "title": "x",\n  "tags": ["a}", "b"]\n}\n\nBody\n',
  '{"draft": true}\nBody\n',
  "{draft} ideas\n",
  '{\n  "unclosed": true\nBody\n',
];

describe("splitMarkdownFile", () => {
  test.each(samples)("parts join back to the exact text: %j", (text) => {
    const file = splitMarkdownFile(text);
    expect(file.bom + file.frontmatter + file.body).toBe(text);
  });

  test("separates frontmatter and the blank lines after it", () => {
    const file = splitMarkdownFile("---\ntitle: Brief\n---\n\n\nBody\n");
    expect(file.frontmatter).toBe("---\ntitle: Brief\n---\n\n\n");
    expect(file.body).toBe("Body\n");
  });

  test("a divider later in the file is not frontmatter", () => {
    expect(splitMarkdownFile("Text\n\n---\n\nMore\n").frontmatter).toBe("");
  });

  test("an unclosed fence is not frontmatter", () => {
    expect(splitMarkdownFile("---\ntitle: x\n\nBody\n").frontmatter).toBe("");
  });

  test("detects BOM, CRLF and a missing final newline", () => {
    const file = splitMarkdownFile("﻿a\r\nb");
    expect(file.bom).toBe("﻿");
    expect(file.eol).toBe("\r\n");
    expect(file.finalNewline).toBe(false);
    expect(editorMarkdown(file)).toBe("a\nb");
  });
});

describe("composeMarkdownFile", () => {
  test("keeps frontmatter bytes and puts the edited body after them", () => {
    const file = splitMarkdownFile("---\ntitle: Brief\n---\n\n* one\n");
    expect(composeMarkdownFile(file, "* one\n* two\n")).toBe("---\ntitle: Brief\n---\n\n* one\n* two\n");
  });

  test("writes CRLF files back with CRLF and keeps the BOM", () => {
    const file = splitMarkdownFile("﻿---\r\na: 1\r\n---\r\nТекст\r\n");
    expect(composeMarkdownFile(file, "Текст!\n\nНовий\n")).toBe("﻿---\r\na: 1\r\n---\r\nТекст!\r\n\r\nНовий\r\n");
  });

  test("keeps a missing final newline missing", () => {
    const file = splitMarkdownFile("abc");
    expect(composeMarkdownFile(file, "abcd\n")).toBe("abcd");
  });

  test("a file that ends at the closing fence gets a line break before new text", () => {
    expect(composeMarkdownFile(splitMarkdownFile("---\na: 1\n---"), "Hello\n")).toBe("---\na: 1\n---\nHello\n");
    expect(composeMarkdownFile(splitMarkdownFile("---\r\na: 1\r\n---"), "Hello\n")).toBe(
      "---\r\na: 1\r\n---\r\nHello\r\n",
    );
    expect(composeMarkdownFile(splitMarkdownFile("---\na: 1\n---"), "")).toBe("---\na: 1\n---");
  });

  test("an empty body gets the editor's newline", () => {
    const file = splitMarkdownFile("---\na: 1\n---\n");
    expect(composeMarkdownFile(file, "New text\n")).toBe("---\na: 1\n---\nNew text\n");
  });
});

// Hugo's TOML or JSON front matter (gap 56): the editor never sees it, and
// a save writes it back byte for byte. It stays in `body`, as Obsidian reads
// it: text, whose links are rewritten like the rest.
describe("front matter in another format", () => {
  test.each([
    ["TOML", '+++\ntitle = "x"\ntags = ["a", "b"]\n+++\n\nBody\n', '+++\ntitle = "x"\ntags = ["a", "b"]\n+++\n\n', "Body\n"],
    ["TOML in CRLF after a BOM", '\uFEFF+++\r\ntitle = "Допис"\r\n+++\r\nТекст\r\n', '+++\r\ntitle = "Допис"\r\n+++\r\n', "Текст\n"],
    ["TOML that ends the file", "+++ \ndraft = true\n+++", "+++ \ndraft = true\n+++", ""],
    ["an empty TOML block", "+++\n+++\nBody\n", "+++\n+++\n", "Body\n"],
    ["JSON", '{\n  "title": "x",\n  "tags": ["a}", "b"]\n}\n\nBody\n', '{\n  "title": "x",\n  "tags": ["a}", "b"]\n}\n\n', "Body\n"],
    ["JSON on one line", '{"draft": true}\nBody\n', '{"draft": true}\n', "Body\n"],
  ])("%s: set aside from the editor", (_name, text, foreign, editor) => {
    const file = splitMarkdownFile(text);
    expect(file.frontmatter).toBe("");
    expect(file.foreign).toBe(foreign);
    expect(file.body.startsWith(foreign)).toBe(true);
    expect(editorMarkdown(file)).toBe(editor);
    expect(composeMarkdownFile(file, editorMarkdown(file))).toBe(text);
  });

  test.each([
    ["an unclosed +++", "+++\ntitle = x\nBody\n"],
    ["+++ further down", "Body\n+++\na = 1\n+++\n"],
    ["text in braces", "{draft} ideas\n"],
    ["a template", "{{date}}\n\n# {{title}}\n"],
    ["a JSON object never closed", '{\n  "unclosed": true\nBody\n'],
    ["a JSON array", '["a", "b"]\nBody\n'],
    ["text after the closing brace", '{"a": 1} and more\nBody\n'],
    ["after YAML front matter", '---\ntitle: x\n---\n+++\na = 1\n+++\nBody\n'],
  ])("%s: not set aside", (_name, text) => {
    const file = splitMarkdownFile(text);
    expect(file.foreign).toBe("");
    expect(composeMarkdownFile(file, editorMarkdown(file))).toBe(text);
  });

  test("an edited body goes after it, in the file's line endings", () => {
    const file = splitMarkdownFile('+++\r\ntitle = "x"\r\n+++\r\n\r\nBody\r\n');
    expect(composeMarkdownFile(file, "Body!\n\nMore\n")).toBe('+++\r\ntitle = "x"\r\n+++\r\n\r\nBody!\r\n\r\nMore\r\n');
  });

  test("new text after a block that ended the file starts on a line of its own", () => {
    const file = splitMarkdownFile("+++\ndraft = true\n+++");
    expect(composeMarkdownFile(file, "New\n")).toBe("+++\ndraft = true\n+++\nNew");
  });
});

// The attack on saving, findings 6 and 9.
describe("a body that would hide itself", () => {
  test.each([
    ["a JSON object typed on the first line", "text\n\nend\n", '{"a": 1}\n\nend\n'],
    ["a +++ line typed below one", "+++\n\ntext\n", "+++\n\ntext\n\n+++\n"],
    ["--- in code below a divider", "---\n\ntext\n", "---\n\ntext\n\n```\n---\n```\n"],
    ["a JSON object, after a byte order mark, in CRLF", "\uFEFFtext\r\n", '{"a": 1}\n'],
  ])("%s gets an empty line above it", (_, text, markdown) => {
    const file = splitMarkdownFile(text);
    const saved = composeMarkdownFile(file, markdown);
    expect(saved).toBe(`${file.bom}${file.eol}${markdown.replace(/\n/g, file.eol)}`);
    const again = splitMarkdownFile(saved);
    expect([again.frontmatter, again.foreign]).toEqual(["", ""]);
    expect(editorMarkdown(again)).toBe(`\n${markdown}`);
  });

  test("text in braces and a +++ alone stay as they are", () => {
    for (const text of ["{draft} ideas\n", "+++\n\ntext\n", "---\n\ntext\n"]) expect(composeMarkdownFile(splitMarkdownFile("x\n"), text)).toBe(text);
  });

  test("a page with front matter of its own keeps it, whatever comes below", () => {
    const file = splitMarkdownFile("---\na: 1\n---\ntext\n");
    expect(composeMarkdownFile(file, '{"a": 1}\n')).toBe('---\na: 1\n---\n{"a": 1}\n');
  });
});

describe("mixed line endings", () => {
  const compose = (text: string, edit: (body: string) => string) => {
    const file = splitMarkdownFile(text);
    return composeMarkdownFile(file, edit(editorMarkdown(file)));
  };
  const mixed = "Title\r\n===\n\n* a\r\n* b\n\r\nend\n";

  test("nothing changed: every line ends as it did", () => {
    for (const text of [mixed, "a\rb\r\nc\nd", "\r\n\n\r\nx", "a\r"]) expect(compose(text, (body) => body)).toBe(text);
  });
  test("a changed line keeps its ending, and so do all others", () => {
    expect(compose(mixed, (body) => body.replace("* a", "* a!"))).toBe(mixed.replace("* a", "* a!"));
    expect(compose(mixed, (body) => body.replace("* b", "* b!"))).toBe(mixed.replace("* b", "* b!"));
  });
  test("a new line ends as most lines do, and takes none away", () => {
    expect(compose(mixed, (body) => body.replace("* b", "* b\n* c"))).toBe(mixed.replace("* b\n", "* b\n* c\n"));
    expect(compose("a\r\nb\r\nc\n", (body) => body.replace("c", "c\nd"))).toBe("a\r\nb\r\nc\nd\r\n");
  });
  test("lines that went take their endings along", () => {
    expect(compose(mixed, (body) => body.replace("* a\n", ""))).toBe(mixed.replace("* a\r\n", ""));
  });

  test("lines that were moved keep theirs", () => {
    const page = "$$\na\r\n$$\r\n\nc\nd\ne\nf\ng\n";
    expect(compose(page, () => "c\nd\ne\nf\ng\n\n$$\na\n$$\n")).toBe("c\nd\ne\nf\ng\n\n$$\na\r\n$$\r\n");
  });
  test("a file of an old Mac's line endings stays one, its last line too", () => {
    const text = "Title\r===\r\r* a\r* b\r\rtext\r";
    expect(compose(text, (body) => body)).toBe(text);
    expect(compose(text, (body) => body.replace("text", "text\nmore"))).toBe(text.replace("text", "text\rmore"));
  });
  test("a page of thousands of lines, changed at both ends", () => {
    const text = Array.from({ length: 3000 }, (_, i) => `line ${i % 7 === 0 ? "" : i}${i % 3 === 0 ? "\r\n" : "\n"}`).join("");
    expect(compose(text, (body) => `new\n${body}`.replace("line 2999", "line 2999!"))).toBe(`new\n${text}`.replace("line 2999", "line 2999!"));
  });
});
