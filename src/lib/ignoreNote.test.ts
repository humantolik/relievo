import { expect, test } from "vitest";
import type { UnusedIgnoreLine } from "./api";
import { ignoreNotes } from "./ignoreNote";

// Rust answers these for real lines: "unused_ignore_lines: each line that keeps
// the app out of nothing…" in test/contract/fs-contract.json.
const note = (line: Omit<UnusedIgnoreLine, "line">) => ignoreNotes([{ line: 3, ...line }]);

test("each names its line, says that it does nothing and why, and what would work", () => {
  expect(note({ text: "Gone/", why: "missing" })).toEqual([
    ".notebookignore, line 3 (“Gone/”) does nothing: nothing in this notebook has that path. A path starts at the notebook's top folder and is taken exactly as written, quotes too.",
  ]);
  expect(note({ text: "Code*", why: "pattern" })[0]).toContain("(“Code*”) does nothing: patterns (*, ?, !) aren't read. Write the path of each folder");
  expect(note({ text: "Code # mine", why: "note" })[0]).toContain("does nothing: nothing has that whole name. A note goes on a line of its own, or after a path that ends with a slash: “Folder/ # note”.");
  expect(note({ text: "#Archive/", why: "comment" })[0]).toContain("it starts with #, so it is read as a note. To name what is there, write “./#Archive/”.");
  expect(note({ text: "../Code", why: "parent" })[0]).toContain("a path with .. isn't read");
  expect(note({ text: ".trash/", why: "own" })[0]).toContain("does nothing: the app keeps its own files there.");
  expect(note({ text: "/", why: "whole" })[0]).toContain("does nothing: it names the whole notebook");
});

test("a line that names a shortcut does something, and what it leaves open is named", () => {
  const [said] = note({ text: "Keys/", why: "shortcut", to: "Work/Keys" });
  expect(said).toBe(".notebookignore, line 3 (“Keys/”) only closes a shortcut: the app still opens “Work/Keys”, where it leads. To keep the app out of that, add its own path.");
});

test("the first three, then how many more; none for a list without such lines", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i): UnusedIgnoreLine => ({ line: i + 1, text: `Gone ${i + 1}`, why: "missing" }));
  expect(ignoreNotes([])).toEqual([]);
  expect(ignoreNotes(lines(3))).toHaveLength(3);
  expect(ignoreNotes(lines(4))[3]).toBe("1 more line in .notebookignore does nothing, or less than it says.");
  expect(ignoreNotes(lines(6))).toHaveLength(4);
  expect(ignoreNotes(lines(6))[3]).toBe("3 more lines in .notebookignore do nothing, or less than they say.");
});
