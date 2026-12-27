// What Empty Trash… says afterwards (src/ui/usePageOps.ts): `.trash/` is said
// to be empty only when it was read again and found empty. The cases the
// whole app reaches are in src/ui/cleanup.browser.test.tsx; here, the one it
// can't: .trash/ that can't be read again after emptying.

import { describe, expect, test } from "vitest";
import { emptiedOutcome } from "../src/ui/usePageOps.ts";

describe("Empty Trash's note", () => {
  test("when .trash/ can't be read again, it says what was removed and nothing about what is left", () => {
    expect(emptiedOutcome({ pages: 2, files: 1, left: [] }, null)).toEqual({ kind: "done", note: "2 pages and 1 file were removed for good." });
    expect(emptiedOutcome({ pages: 0, files: 0, left: [] }, null)).toEqual({ kind: "done", note: "What the Trash held was removed." });
  });

  test("found empty, it says so; with things that came meanwhile, it names them", () => {
    expect(emptiedOutcome({ pages: 1, files: 0, left: [] }, [])).toEqual({ kind: "done", note: "1 page was removed for good. The Trash is empty now." });
    expect(emptiedOutcome({ pages: 0, files: 0, left: [] }, ["A.md", "B"])).toEqual({
      kind: "done",
      note: "2 items came into the Trash after the question and were kept: “A.md” and “B”.",
    });
  });
});
