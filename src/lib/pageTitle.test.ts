import { describe, expect, test } from "vitest";
import { displayTitle, fileNameOf, shownTitleOf, titleOnCreate, titleOnRename } from "./pageTitle";

describe("displayTitle", () => {
  test("a title: the file name was made of is shown", () => {
    expect(displayTitle("Q1 - Plan", '---\ntitle: "Q1: Plan"\n---\nBody\n')).toBe("Q1: Plan");
    expect(displayTitle("Plan (2)", "---\ntitle: Plan\n---\n")).toBe("Plan");
    expect(displayTitle("Нотатки", "---\ntitle: Нотатки\ntags: [особисте]\n---\n")).toBe("Нотатки");
  });

  test("a title: that doesn't explain the file name is an ordinary property: the file name is shown", () => {
    expect(displayTitle("Style test (foreign)", "---\ntitle: Зустріч з клієнтом\n---\n")).toBe("Style test (foreign)");
    expect(shownTitleOf("Style test (foreign)", "---\ntitle: Зустріч з клієнтом\n---\n")).toBeNull();
  });

  test("the file name when there is no title: to show", () => {
    for (const text of [
      "",
      "Body\n",
      "---\ntags: [a]\n---\n",
      // Frontmatter that can't be read holds no settings.
      "---\ntitle: Q1: Plan\ntitle: again\n---\n",
      "---\ntitle: [Q1: Plan\n---\n",
      // Only text can be a title.
      "---\ntitle: [Q1 - Plan]\n---\n",
      "---\ntitle:\n  a: b\n---\n",
      "---\ntitle:\n---\n",
    ]) {
      expect(displayTitle("Q1 - Plan", text), text).toBe("Q1 - Plan");
    }
  });

  test("the frontmatter block alone, as the sidebar listing gives it", () => {
    expect(displayTitle("Q1 - Plan", '---\r\ntitle: "Q1: Plan"\r\n---\r\n')).toBe("Q1: Plan");
  });

  test("a title in Hugo's TOML or JSON front matter isn't read: the file name is shown", () => {
    expect(displayTitle("Old post", '+++\ntitle = "Old post (draft)"\n+++\nBody\n')).toBe("Old post");
    expect(displayTitle("Q1 - Plan", '+++\ntitle = "Q1: Plan"\n+++\nBody\n')).toBe("Q1 - Plan");
    expect(displayTitle("Q1 - Plan", '{\n  "title": "Q1: Plan"\n}\nBody\n')).toBe("Q1 - Plan");
  });
});

test("fileNameOf: the page's file name without .md", () => {
  expect(fileNameOf("Projects/Client A/Brief.md")).toBe("Brief");
  expect(fileNameOf("Notes.MD")).toBe("Notes");
  expect(fileNameOf("v1.md.md")).toBe("v1.md");
});

describe("titleOnCreate", () => {
  test("a name the rules changed: title: holds what was typed", () => {
    expect(titleOnCreate("", "Q1: Plan", "Q1 - Plan")).toEqual({ kind: "text", text: '---\ntitle: "Q1: Plan"\n---\n' });
  });

  test("a taken name: the page is numbered and title: holds the name", () => {
    expect(titleOnCreate("", "Plan", "Plan (2)")).toEqual({ kind: "text", text: '---\ntitle: "Plan"\n---\n' });
  });

  test("a name the rules kept: no title:", () => {
    expect(titleOnCreate("", "Plan", "Plan")).toEqual({ kind: "text", text: "" });
    expect(titleOnCreate("Body\n", "  Plan.md ", "Plan")).toEqual({ kind: "text", text: "Body\n" });
  });

  test("what it writes is shown as the title", () => {
    const created = titleOnCreate("", "Q1: Plan", "Q1 - Plan");
    expect(created.kind === "text" && displayTitle("Q1 - Plan", created.text)).toBe("Q1: Plan");
  });
});

describe("titleOnRename", () => {
  test("a title: that is an ordinary property and already says what the new name needs is kept, not asked about", () => {
    const text = '---\ntitle: "What?"\ntags: [a]\n---\nBody\n';
    expect(titleOnRename(text, "What?", "What?", "What")).toEqual({ kind: "text", text });
  });

  const page = (frontmatter: string) => `---\n${frontmatter}---\n\nBody\n`;

  test("no title: yet: one is added when the new name needs it, else nothing changes", () => {
    expect(titleOnRename("Body\n", "Plan", "Q1: Plan", "Q1 - Plan")).toEqual({
      kind: "text",
      text: '---\ntitle: "Q1: Plan"\n---\nBody\n',
    });
    expect(titleOnRename(page("tags: [a]\n"), "Plan", "Budget", "Budget")).toEqual({
      kind: "text",
      text: page("tags: [a]\n"),
    });
  });

  test("the display title is changed, or removed when the new name needs none", () => {
    expect(titleOnRename(page('title: "Q1: Plan"\ntags: [a]\n'), "Q1 - Plan", "Q2: Plan", "Q2 - Plan")).toEqual({
      kind: "text",
      text: page('title: "Q2: Plan"\ntags: [a]\n'),
    });
    expect(titleOnRename(page('title: "Q1: Plan"\ntags: [a]\n'), "Q1 - Plan", "Budget", "Budget")).toEqual({
      kind: "text",
      text: page("tags: [a]\n"),
    });
    // A redundant one, and the last key: the block goes.
    expect(titleOnRename("---\ntitle: Plan\n---\nBody\n", "Plan", "Budget", "Budget")).toEqual({ kind: "text", text: "Body\n" });
    // A numbered page's title.
    expect(titleOnRename(page("title: Plan\n"), "Plan (2)", "Plan: v2", "Plan - v2")).toEqual({
      kind: "text",
      text: page('title: "Plan: v2"\n'),
    });
  });

  test("an ordinary property stays when the new name needs no title:", () => {
    const text = page("title: Зустріч з клієнтом\n");
    expect(titleOnRename(text, "Style test (foreign)", "Meeting", "Meeting")).toEqual({ kind: "text", text });
  });

  test("an ordinary property the new name would replace: ask first, replace once agreed", () => {
    const text = page("title: Зустріч з клієнтом\n");
    expect(titleOnRename(text, "Style test (foreign)", "Q1: Plan", "Q1 - Plan")).toEqual({
      kind: "ask",
      property: "Зустріч з клієнтом",
    });
    expect(titleOnRename(text, "Style test (foreign)", "Q1: Plan", "Q1 - Plan", true)).toEqual({
      kind: "text",
      text: page('title: "Q1: Plan"\n'),
    });
    // One that isn't text at all is a property too.
    expect(titleOnRename(page("title: [a, b]\n"), "Plan", "Q1: Plan", "Q1 - Plan")).toEqual({
      kind: "ask",
      property: ["a", "b"],
    });
  });

  test("frontmatter that can't be read is never written", () => {
    const text = page("title: a\ntitle: b\n");
    expect(titleOnRename(text, "a", "Q1: Plan", "Q1 - Plan")).toEqual({ kind: "refused", reason: "unreadable" });
    expect(titleOnRename(text, "a", "Budget", "Budget")).toEqual({ kind: "text", text });
  });

  // Hugo would read a YAML block put in front of its own front matter, and
  // publish the page without its settings (a draft too).
  test.each([
    ["TOML", '+++\ntitle = "Old post"\ndate = 2024-01-05\ndraft = true\n+++\nBody\n'],
    ["JSON", '{\n  "title": "Old post",\n  "draft": true\n}\nBody\n'],
  ])("a page with Hugo's %s front matter gets no title:", (_label, text) => {
    expect(titleOnRename(text, "old-post", "Q1: Plan", "Q1 - Plan")).toEqual({ kind: "refused", reason: "unsupported" });
    expect(titleOnRename(text, "old-post", "Q1: Plan", "Q1 - Plan", true)).toEqual({
      kind: "refused",
      reason: "unsupported",
    });
    expect(titleOnRename(text, "old-post", "Budget", "Budget")).toEqual({ kind: "text", text });
    expect(titleOnCreate(text, "Q1: Plan", "Q1 - Plan")).toEqual({ kind: "refused", reason: "unsupported" });
    expect(titleOnCreate(text, "Plan", "Plan")).toEqual({ kind: "text", text });
  });
});
