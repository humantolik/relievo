# Earlier versions of a page

FORMAT.md "Sync & safety" promises them. The aim: a paragraph deleted yesterday, or a page an agent rewrote badly an hour ago, is found, compared and taken back in under a minute, and looking never costs anything.

**What is kept.** The page's exact text, as an ordinary `.md` file anyone can open. The folder is a mirror of the notebook: wherever a page is, its versions are at the same path under `.notebook-app/history/`, in `.trash/` too. A name says when, and what came then. There is no list of them anywhere else, and no file is ever written twice, so two devices never make a conflict copy.

```
.notebook-app/history/
  Projects/Brief.md/
    2026-12-21 18.04.31 +0200 after editing.md
    2026-12-22 14.05.12 +0200 before it was changed outside.md
  2026-12-22 15.10.00 +0200 moves.json          ← a rename, so that links in older versions can follow it
```

**When.** A version is the text that is about to be lost:
- before the first save after a page was opened, or after another program changed it; then at most every 15 minutes of writing;
- when the person leaves a page they changed, or quits. Its last text is nowhere else, and an agent may rewrite the page while it is closed;
- when another program's change, or its deleting the page, has taken the place of what the app showed or saved since it started, whether the page is open or not. Nothing tells the app of such a change yet (the branch `live` will): it looks whenever the window gets the focus (each listing of the notebook), when a page is opened, when a save is refused, before its own page operations, and as it ends. Of several texts written between two looks it knows only the last. Where a program replaces its own text, one that stood for less than a minute is a draft, and is kept only every 15 minutes, as are all once there are ten in an hour;
- before "Keep mine" puts the person's text over another program's (that one goes to `.trash/` as well);
- before an agent's proposal the person accepted is made, with the agent's name: "before claude-code changed it". When it can't be kept, the accept isn't made; when the accept isn't made, it isn't kept. "Take back" beside what an accept did brings this one back;
- before an older version is taken back.

Never on open, never without a change. The save goes through when a version can't be written, and the person is told once. A text that is there already isn't kept twice: its file takes the new moment. An empty page has nothing to keep.

**Following the page.** Whatever a rename, move, delete, restore or accepted proposal does to a page it does to its folder here, from the crash journal too, and when a half-done rename is left as it is. A copy of a page (Duplicate) starts with the original's versions, which take no more room on the Mac's own disk; that it is a copy is written down beside the moves, so links in them lead into the copy's own folder. A rename made outside is followed at the next look while the app runs, when the file's number shows it is the same file, also when it was edited since. Emptying `.trash/` takes the versions of what was in it.

**Cleaning.** All versions of the last 7 days stay; then the first and the last of each day, up to two weeks; then the last of each week, up to three months; older ones go, and so do the oldest once a page's versions pass 20 MB. Its last five always stay, however old or big. A page is cleaned when a version of it is written, all others once a day, after the day's first version, while no page operation runs, in this copy of the app or another. Files with names the app didn't give are never touched.

**Taking back** is an edit of the open page: one step to undo, properties included, saved like any other. All of a version comes back to the byte, and what is edited after it is all that is written again: the version is then what the page is written from (`keptSource.ts`), until it is undone. Links in it follow every rename and move since (`lib/versionText.ts`), and the page's name and the order of its subpages stay today's: those are changed in the sidebar, not in the text.

**What it costs a save** (2026-12-23, a page of 400 KB, `RELIEVO_PERF=1 cargo test --release what_a_version_adds -- --nocapture`): 18 ms without a version, 27 with one, which only the first save of a sitting and one every 15 minutes keep; 17 for all others. A key typed takes the same as before (8 to 9 ms in WebKit). Nothing runs while nothing happens.

**Measured** (2026-12-22, `RELIEVO_PERF=1 cargo test --release what_a_year -- --nocapture`; the Mac busy): 

| | |
|---|---|
| 1,000 pages of 2.7 KB, each edited every day, after 100 days | 25,000 files, 65 MB (102 MB as the disk counts); 25 a page |
| 20 pages, each in three sittings a day, after 365 days | 46 files a page |
| Keeping the two versions of a sitting, flushed to disk | 14 ms |
| Listing one page's versions | 0.3 ms |
| Cleaning all 25,000, once a day | 0.13 s |

(After a year it is the same as after 100 days: nothing older than 90 stays but a page's last five, and a page edited every day has five younger ones.)

## Decided against

| | Why |
|---|---|
| Only what changed (patches), or packed files | Can't be read without the app; one damaged file takes all after it |
| One list file per page or notebook | Two devices write it at once: iCloud makes conflict copies |
| Outside the notebook, as recovery copies are | FORMAT says `.notebook-app/history/`; and versions should reach the other Mac |
| A copy of every page, so nothing an agent does is missed | The whole notebook twice, made in the background |
| Versions of pages whose links a rename changes | 200 pages for one rename, which renaming back undoes |
| Counting pictures only an older version shows as used | Clean Up Unused Images would read every version; it says so, and what it moves is in `.trash/` |
| Guessing which program wrote a page | macOS doesn't say. A name is shown only when the app was told it: that of the agent whose proposal was accepted |

## What it can't do

- A page the app neither showed nor saved since it started has no version from before an agent's change, unless the person wrote it in the app before: then its last text is there. (The search keeps texts in memory, but folded, not as they are.)
- Until `live` joins: a text another program wrote and replaced again before the app looked isn't kept, nor is what stood on a page that was changed while the app was behind other windows and then killed. (The open page is looked at as soon as its file is touched, since 2026-12-24: `PageSession.takeOutside`. What it held goes here, "before it was changed outside".)
- What the person typed and took out again within one sitting is in no version, unless 15 minutes went by between: ⌘Z has it until the page is left.
- "Use the other version" puts the person's unsaved text into `.trash/`, not here: it never was the page.
- When the app crashes or is killed, what was written since the last version isn't one yet. The page itself has it.
- A page renamed by another program while the app is closed leaves its versions under the old name; they show again when it gets that name back.
- A page that can't be read as text doesn't open, so its versions can't be looked at in the window; the files are there.
- The text of a page another program deleted is kept, and reached in the window while that page is still open, or once a page has its name again. Otherwise the file is there to open.
- What was written down of moves goes once it is older than every version in the notebook. One page nobody touches keeps its last five for good, and with them a small file for each rename since.
- In git, `.notebook-app/history/` is as many files as it is here: a notebook that is a repository may want it in `.gitignore`.
- A page `.notebookignore` names by now has no versions for the app: those from before stay as files, are thinned by age, and are neither shown nor added to.

## Where `live` plugs in

Page history was brought here from the branch `history` commit by commit, without `live` it was built on: never merge that branch. What `live` has to call, each marked in the code:

| Where | What |
|---|---|
| `seen.rs`, `look_again`, `deleted_outside`; `lib.rs`, `follow_outside` in `look_around` | What the watcher tells of a page (`AppState::heard`), and what a look at the open page finds. `look_around` stays for what the watcher missed |
| `pageSession.ts`, `#first` | True again once another program's text was taken into the open page: the first save after it keeps that text |
| `blockDiff.ts` | What `outsideChanges.ts` has of its own (`keyOf`, `diff`, `pairs`, `refine`), with one more way to compare: `exactly` |
| `look.rs`, `watch.rs` | `live`'s files are the ones to keep, with `file_number` and `placeholder` seen by the crate: its watch covers the notebook, ours only the open page |
| `pageSession.ts`, `takeOutside`; `ui/useOutsideChanges.ts` | What a page with nothing unsaved does now. `live`'s `#takeIn`, which also merges, takes its place; `status.outside` and `stepsBack(…, closely)` can stay |
| `test/history.ts`, `Seen` | The same calls in the copy for the tests and the headless app |

## A no to the folder

The first time a folder is opened, the window asks whether earlier versions may be kept in it, in `.notebook-app/`. Until it is answered they are kept. After a no nothing of the app's goes there (`history::keep_none`): no version before a save, before another program's change or before an accepted proposal, and the window of earlier versions says so, with a button that keeps them from then on. What was there stays. Unsaved edits still have their recovery copy outside the notebook, and the version “Keep mine” replaces still goes to the Trash.
