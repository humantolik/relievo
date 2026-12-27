// What the sidebar says of lines in `.notebookignore` that keep the app out of
// nothing (src-tauri/src/ignored.rs `unused`): such a line looks like
// protection, so the person is told it does nothing, and what would work.

import type { UnusedIgnoreLine } from "./api";
import { IGNORE_FILE } from "./workspaceLayout";

function whyAndWhat({ text, why, to }: UnusedIgnoreLine): string {
  switch (why) {
    case "missing":
      return "does nothing: nothing in this notebook has that path. A path starts at the notebook's top folder and is taken exactly as written, quotes too.";
    case "pattern":
      return "does nothing: patterns (*, ?, !) aren't read. Write the path of each folder on a line of its own.";
    case "note":
      return "does nothing: nothing has that whole name. A note goes on a line of its own, or after a path that ends with a slash: “Folder/ # note”.";
    case "comment":
      return `does nothing: it starts with #, so it is read as a note. To name what is there, write “./${text}”.`;
    case "parent":
      return "does nothing: a path with .. isn't read. Write the path from the notebook's top folder.";
    case "own":
      return "does nothing: the app keeps its own files there.";
    case "whole":
      return "does nothing: it names the whole notebook, not a folder in it.";
    case "shortcut":
      return `only closes a shortcut: the app still opens “${to}”, where it leads. To keep the app out of that, add its own path.`;
  }
}

/** One note per line, the first few, then how many more. */
export function ignoreNotes(unused: readonly UnusedIgnoreLine[], most = 3): string[] {
  const notes = unused.slice(0, most).map((line) => `${IGNORE_FILE}, line ${line.line} (“${line.text}”) ${whyAndWhat(line)}`);
  const rest = unused.length - notes.length;
  return rest > 0 ? [...notes, `${rest} more ${rest === 1 ? "line" : "lines"} in ${IGNORE_FILE} ${rest === 1 ? "does" : "do"} nothing, or less than ${rest === 1 ? "it says" : "they say"}.`] : notes;
}
