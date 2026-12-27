// What the app says about a rename or move a crash stopped
// (pageops::finish_journal): exactly what finishing did (the review of
// safe-renames, 2026-11-24, item b).
import { describe, expect, test } from "vitest";
import { describeError, journalKept, journalLeftText, journalNoteText, type JournalNote } from "./api";

const STOPPED: JournalNote = {
  moved: 0,
  written: 0,
  skipped: [],
  stoppedAt: "B.md → Two/B.md: Permission denied (os error 13)",
  unreadable: null,
  moves: 2,
  writes: 0,
  movedBefore: 0,
  writtenBefore: 0,
  putBack: [],
  notPutBack: [],
  backUnderOldName: [],
};

describe("journalNoteText", () => {
  test("a stop that changed nothing says how far the crash got", () => {
    const text = journalNoteText({ ...STOPPED, writes: 3, movedBefore: 1 });
    expect(text).toContain("couldn't be finished: B.md → Two/B.md: Permission denied (os error 13).");
    expect(text).toContain("Before this try, 1 of its 2 moves and none of its 3 page writes were done; finishing changed nothing, so some links may be broken.");
    expect(journalKept(STOPPED)).toBe(true);
  });

  test("no page writes: none are mentioned", () => {
    expect(journalNoteText({ ...STOPPED, movedBefore: 1 })).toContain("Before this try, 1 of its 2 moves were done; finishing changed nothing");
  });

  test("what it made and put back, couldn't put back, or brought back from a temp name, by name", () => {
    const text = journalNoteText({ ...STOPPED, putBack: ["A.md → One/A.md"], notPutBack: ["C.md → Three/C.md"], backUnderOldName: ["Notes.md"] });
    expect(text).toContain("finishing made “A.md → One/A.md” and put it back");
    expect(text).toContain("made “C.md → Three/C.md” and couldn't put it back");
    expect(text).toContain("put “Notes.md”, which the crash had left under a hidden temp name, back under its old name");
    expect(text).toContain("and changed nothing else");
    expect(text).not.toContain("finishing changed nothing");
  });

  test("a record that can't be read, and one finished", () => {
    expect(journalNoteText({ ...STOPPED, stoppedAt: null, unreadable: "EOF while parsing" })).toContain("its record can't be read (EOF while parsing). Nothing was changed");
    const done: JournalNote = { moved: 1, written: 2, skipped: ["Home.md"], stoppedAt: null, unreadable: null };
    expect(journalKept(done)).toBe(false);
    expect(journalNoteText(done)).toContain("was finished, so its links work. These pages changed since");
  });

  test("what stopped it half way doesn't also say that nothing was changed", () => {
    const cause = { kind: "io" as const, message: "“Brief.md” can't be moved (brief.md is already there). Nothing was changed. If it is locked, allow it, then try again." };
    const said = describeError({ kind: "halfDone", cause, moved: [["Brief.md", ".notebook-x.tmp"]], written: [], kept: true });
    expect(said).not.toContain("Nothing was changed");
    expect(said).toContain("“Brief.md” can't be moved (brief.md is already there). If it is locked, allow it, then try again. Moved already: “Brief.md” (now “.notebook-x.tmp”).");
  });

  test("left unfinished, and a page operation refused meanwhile", () => {
    const left = { keptAt: "/data/journal/k.left-1.json", backUnderOldName: [], backUnderNewName: [], stillHidden: [] };
    expect(journalLeftText(left)).toContain("Its record is kept in /data/journal/k.left-1.json.");
    expect(describeError({ kind: "unfinished" })).toContain("isn't finished, so nothing was changed");
    // Rust: undo_names_what_it_can_t_put_back_and_puts_back_the_rest.
    const pairs = Array.from({ length: 7 }, (_, i): [string, string] => [`P${i}.md`, `Q${i}.md`]);
    expect(describeError({ kind: "halfDone", cause: { kind: "io", message: "No space left on device (os error 28)" }, moved: pairs, written: ["Home.md"], kept: true })).toBe(
      "It stopped half way, and what was done couldn't be put back: No space left on device (os error 28). " +
        "Moved already: “P0.md” (now “Q0.md”), “P1.md” (now “Q1.md”), “P2.md” (now “Q2.md”), “P3.md” (now “Q3.md”), “P4.md” (now “Q4.md”), 2 more. " +
        "Changed already: “Home.md”. The rest is recorded: once the disk works, Try again in the note at the top finishes it.",
    );
  });
});

// The night run's nits (2026-12-01): a note that says exactly what happened.
describe("journalNoteText, the review's nits", () => {
  test("no step done (Rust's noneDone), and finishing changed nothing: no link is broken", () => {
    const text = journalNoteText({ ...STOPPED, writes: 3, noneDone: true });
    expect(text).toContain("Before this try, none of its 2 moves and none of its 3 page writes were done; finishing changed nothing, so the notebook is as it was before the rename or move, and no link is broken.");
    expect(text).not.toContain("may be broken");
  });

  // The review of night2-nits: the looked-at note was fed `noneDone` with a
  // move that can't be made, which Rust never answers (a blocked move may be
  // the crash's: `none_done_only_when_every_move_is_still_to_do`), and the
  // looked-at note with nothing in its way, which Rust does answer, never said it.
  test("only looked at: no link is broken when nothing was done, and never with a move that can't be made", () => {
    const looked: JournalNote = { ...STOPPED, stoppedAt: null, writes: 3, noneDone: true, onlyLooked: true, kept: true };
    expect(journalNoteText(looked)).toContain("Done so far: none of its 2 moves and none of its 3 page writes, so the notebook is as it was before the rename or move, and no link is broken.");
    const blocked = journalNoteText({ ...STOPPED, writes: 3, onlyLooked: true, kept: true });
    expect(blocked).toContain("Done so far: none of its 2 moves and none of its 3 page writes, so some links may be broken.");
  });

  test("not as before: a move that can't be made may be the crash's, one it couldn't put back, a page still hidden", () => {
    // None counted as made, but the blocked move may be one the crash made.
    expect(journalNoteText({ ...STOPPED, writes: 3 })).toContain("so some links may be broken");
    expect(journalNoteText({ ...STOPPED, noneDone: true, notPutBack: ["A.md → One/A.md"] })).toContain("so some links may be broken");
    expect(journalNoteText({ ...STOPPED, noneDone: true, stillHidden: [["A.md", ".notebook-x.tmp"]] })).toContain("so some links may be broken");
    // A record that can't be read: the app can't know.
    expect(journalNoteText({ ...STOPPED, stoppedAt: null, unreadable: "EOF" })).toContain("some links may be broken");
  });

  test("moves an earlier try made aren't said to be the crash's", () => {
    // A first try made move 1, failed at move 2 and couldn't put move 1 back:
    // the next try finds it made.
    const text = journalNoteText({ ...STOPPED, movedBefore: 1 });
    expect(text).not.toContain("crash came after");
    expect(text).toContain("Before this try, 1 of its 2 moves were done");
  });

  test("the banner says reorders wait too", () => {
    for (const note of [STOPPED, { ...STOPPED, stoppedAt: null, onlyLooked: true, kept: true }, { ...STOPPED, stoppedAt: null, moved: 1, notRemoved: "EACCES", kept: true }]) {
      expect(journalNoteText(note)).toMatch(/[Rr]enames, moves, reorders and restores wait/);
    }
    expect(journalLeftText(null)).toContain("renames, moves, reorders and restores work again");
  });
});

// Review of 2026-12-22, finding 1. Every state is one Rust answers
// (`every_partly_undone_state_is_finished_and_none_done_tells_the_truth`).
describe("journalNoteText, a rename partly undone", () => {
  const looked: JournalNote = { ...STOPPED, stoppedAt: null, writes: 3, onlyLooked: true, kept: true };
  const AS_BEFORE = "the notebook is as it was before the rename or move, and no link is broken";

  test("the page went back with its new text (one page write, no move): links may be broken", () => {
    const text = journalNoteText({ ...looked, writtenBefore: 1, noneDone: false });
    expect(text).toContain("Done so far: none of its 2 moves and 1 of its 3 page writes, so some links may be broken.");
    expect(text).not.toContain("no link is broken");
  });

  test("and that page was edited since, so no step is seen: still not as it was", () => {
    const text = journalNoteText({ ...looked, noneDone: false });
    expect(text).toContain("Done so far: none of its 2 moves and none of its 3 page writes, so some links may be broken.");
    expect(text).not.toContain("no link is broken");
  });

  test("every other mix of steps says so too, and only nothing done is as it was", () => {
    for (let movedBefore = 0; movedBefore <= 2; movedBefore++) {
      for (let writtenBefore = 0; writtenBefore <= 3; writtenBefore++) {
        const none = movedBefore + writtenBefore === 0;
        const all = movedBefore === 2 && writtenBefore === 3;
        const text = journalNoteText({ ...looked, movedBefore, writtenBefore, noneDone: none });
        expect(text.includes(AS_BEFORE), `${movedBefore} ${writtenBefore}`).toBe(none);
        expect(text.includes("some links may be broken"), `${movedBefore} ${writtenBefore}`).toBe(!none && !all);
      }
    }
  });
});

// The review of journal-fixes (2026-12-01).
describe("journalNoteText, what the review of journal-fixes found", () => {
  test("a page still under its hidden temp name is named, with where it is", () => {
    const text = journalNoteText({ ...STOPPED, stoppedAt: "Notes.md → notes.md: its temp name and its name are both taken", stillHidden: [["Notes.md", ".notebook-ab12.tmp"]] });
    expect(text).toContain("“Notes.md” is still there, under the hidden name “.notebook-ab12.tmp”");
    expect(text).toContain("don't delete it");
    expect(text).toContain("Try again");
  });

  // The review of night2-nits: nothing pinned the read-only text's "no link
  // is broken". Both shapes are Rust's (`a_workspace_that_can_t_be_changed_now…`
  // in pageops.rs: a move made, none_done false; nothing done, none_done true).
  test("a notebook that opens read-only says no link is broken only when nothing was done", () => {
    const readOnly: JournalNote = { ...STOPPED, stoppedAt: null, notWritable: { kind: "readOnly", format: "0.10" }, kept: true };
    const none = journalNoteText({ ...readOnly, noneDone: true });
    expect(none).toContain("Nothing of it was done yet, so no link is broken.");
    expect(none).not.toContain("may be broken");
    const some = journalNoteText({ ...readOnly, movedBefore: 1 });
    expect(some).toContain("Some links may be broken.");
    expect(some).not.toContain("no link is broken");
  });

  // Rust: `finishing_does_nothing_while_the_ignore_file_can_t_be_read` (pageops.rs).
  test("a file that can't be read now is said, with what to do, not that another Relievo is needed", () => {
    const text = journalNoteText({ ...STOPPED, stoppedAt: null, notWritable: { kind: "io", message: ".notebookignore can't be read." }, kept: true, noneDone: false });
    expect(text).toContain(".notebookignore can't be read. Nothing in the notebook was changed.");
    expect(text).toContain("Try again once it can be read, or leave it unfinished (its record is kept).");
    expect(text).not.toContain("Relievo that can change it");
  });

  test("a notebook that opens read-only: nothing was changed, and no Try again", () => {
    const text = journalNoteText({ ...STOPPED, stoppedAt: null, notWritable: { kind: "readOnly", format: "0.10" }, kept: true });
    expect(text).toContain("newer format (0.10)");
    expect(text).toContain("nothing in it was changed");
    expect(text).not.toContain("Try again");
    expect(journalKept({ ...STOPPED, stoppedAt: null, notWritable: { kind: "readOnly", format: "0.10" }, kept: true })).toBe(true);
  });

  test("finished, but its record couldn't be removed: kept, and said", () => {
    const note: JournalNote = { ...STOPPED, stoppedAt: null, moved: 1, written: 2, notRemoved: "Permission denied (os error 13)", kept: true };
    expect(journalKept(note)).toBe(true);
    const text = journalNoteText(note);
    expect(text).toContain("was finished, so its links work");
    expect(text).toContain("its record couldn't be removed (Permission denied (os error 13))");
  });

  test("a page it couldn't write is named as such, not as changed since, and the record is kept", () => {
    const note: JournalNote = {
      ...STOPPED,
      stoppedAt: null,
      moved: 2,
      written: 1,
      skipped: ["Notes.md"],
      notWritten: [["Home.md", "Permission denied (os error 13)"]],
      kept: true,
    };
    expect(journalKept(note)).toBe(true);
    const text = journalNoteText(note);
    expect(text).toContain("couldn't be finished: its moves are made, but this page couldn't be written, so its links may be broken: “Home.md” (Permission denied (os error 13)).");
    expect(text).toContain("These pages changed since and were left as they are, so their links may need fixing: “Notes.md”.");
    expect(text).not.toContain("so its links work");
    expect(text).toContain("Try again");
  });

  test("only looked at: says what waits, not what finishing did", () => {
    const looked: JournalNote = { ...STOPPED, onlyLooked: true, kept: true };
    expect(journalNoteText(looked)).toContain("isn't finished: B.md → Two/B.md");
    expect(journalNoteText(looked)).not.toContain("finishing changed nothing");
    const free: JournalNote = { ...STOPPED, stoppedAt: null, onlyLooked: true, kept: true, movedBefore: 2 };
    expect(journalKept(free)).toBe(true);
    expect(journalNoteText(free)).toContain("isn't finished yet, and the app sees nothing in its way now");
  });

  test("left unfinished: where the pages a crash hid are now", () => {
    const text = journalLeftText({
      keptAt: "/data/k.left-1.json",
      backUnderOldName: ["A.md"],
      backUnderNewName: [["Notes.md", "Notes (2).md"]],
      stillHidden: [["Sub/B.md", "Sub/.notebook-x.tmp"]],
    });
    expect(text).toContain("“A.md”, which the crash had left under a hidden temp name, is back under its old name");
    expect(text).toContain("“Notes.md”, which the crash had left under a hidden temp name, is now “Notes (2).md”, since its name is taken");
    expect(text).toContain("“Sub/B.md” is still there, under the hidden name “Sub/.notebook-x.tmp”");
  });
});

// The review of night2-nits (2026-12-01).
describe("journalNoteText, what the review of night2-nits found", () => {
  // Rust: `a_page_write_that_fails_while_finishing_is_named_as_such…` and
  // `a_new_file_the_disk_refuses_or_a_page_that_can_t_be_read…` (pageops.rs).
  test("after a reload, a record kept for pages it couldn't write names them", () => {
    const looked: JournalNote = { ...STOPPED, stoppedAt: null, writes: 3, movedBefore: 2, writtenBefore: 1, onlyLooked: true, kept: true, toWrite: ["Projects.md", "Home.md"] };
    const text = journalNoteText(looked);
    expect(text).toContain("isn't finished: its moves are made, but these pages aren't written yet, so their links may be broken: “Projects.md”, “Home.md”.");
    expect(text).not.toContain("nothing in its way");
    expect(text).toContain("Try again");
    const unreadable = journalNoteText({ ...looked, toWrite: [], notWritten: [["Home.md", "Permission denied (os error 13)"]] });
    expect(unreadable).toContain("but this page isn't written yet, so its links may be broken: “Home.md” (it can't be read: Permission denied (os error 13)).");
  });

  // Rust: the reorder in `a_new_file_the_disk_refuses_or_a_page_that_can_t_be_read…`.
  test("a reorder's record (no moves) says no page was moved, not that its moves are made", () => {
    const reorder: JournalNote = { moved: 0, written: 0, skipped: [], stoppedAt: null, unreadable: null, moves: 0, writes: 1, movedBefore: 0, writtenBefore: 0, noneDone: true, kept: true };
    const kept = journalNoteText({ ...reorder, notWritten: [[".notebook-root.md", "Permission denied (os error 13)"]] });
    expect(kept).toContain("A reorder or rename that stopped half way (the app quit or crashed, or the disk failed) couldn't be finished: this page couldn't be written, so it doesn't hold the change yet (no page was moved, so no link is broken): “.notebook-root.md” (Permission denied (os error 13)).");
    const looked = journalNoteText({ ...reorder, onlyLooked: true, toWrite: [".notebook-root.md"] });
    expect(looked).toContain("isn't finished: this page isn't written yet, so it doesn't hold the change yet (no page was moved, so no link is broken): “.notebook-root.md”.");
    for (const text of [kept, looked, journalNoteText({ ...reorder, onlyLooked: true })]) {
      expect(text).not.toMatch(/moves are made|links may be broken|of its 0 moves/);
    }
    const done = journalNoteText({ ...reorder, kept: false, written: 1, skipped: ["Projects.md"] });
    expect(done).toContain("A reorder or rename that stopped half way (the app quit or crashed, or the disk failed) was finished.");
    expect(done).toContain("These pages changed since and were left as they are, so they don't hold the change: “Projects.md”.");
    expect(done).not.toContain("links");
    const readOnly = journalNoteText({ ...reorder, noneDone: false, writtenBefore: 1, notWritable: { kind: "readOnly", format: "0.10" } });
    expect(readOnly).toContain("No page was moved, so no link is broken.");
    // A record that can't be read says nothing of its moves (Rust answers 0).
    expect(journalNoteText({ ...reorder, noneDone: false, unreadable: "EOF" })).toContain("A rename or move that stopped half way");
    expect(journalLeftText({ keptAt: "/data/k.left-1.json", backUnderOldName: [], backUnderNewName: [], stillHidden: [] }, reorder)).toContain(
      "The reorder or rename that stopped half way was left unfinished: nothing more is done for it (no page was moved, so no link is broken, but a page may not hold the change yet)",
    );
  });
});
