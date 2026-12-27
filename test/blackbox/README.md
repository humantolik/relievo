# Black-box tests

Tests written without reading the app's code. They drive the **release build**
the way a person can and judge only what the app does to the files. The
owner's words: "tests that only look at what the app really does to my files".

What the tests were allowed to read: `FORMAT.md`, `docs/PLAN.md` (phases 1–3)
and the user-facing parts of `HANDOFF.md`. Nothing in `src/`, `src-tauri/src/`,
`test/` (other than `test/e2e/hands-off.mjs`) or `fixtures/` was opened.

## How the app is driven

- `driver/ax.swift`: a small accessibility client (built once with `swiftc`
  into the system temp folder, keyed by its source hash). It reads the macOS
  accessibility tree (roles, titles, values, frames), performs `AXPress` and
  focus the way VoiceOver does, posts real keyboard events, and real mouse
  events where a list needs a click. It knows nothing about Relievo.
- `lib/app.mjs`: what a person does with that: launch the app with a
  throwaway `HOME` (`open -n --env HOME=…`) on the workspace its settings
  name (written under that HOME before launch: below), or pick one with
  "Choose folder…" / "Change folder…" and the folder panel (the folder
  story), open pages from the sidebar, use each row's "Actions for …" menu (New
  subpage, Rename…, Move to…, Move to Trash), "New page", "Trash…" → Restore, the
  "changed outside" bar, typing, pasting (`pbcopy` + ⌘V), undo, ⌘Q.
- Before every key, click or press the driver checks the app's own process is
  frontmost (and brings it forward with System Events, without the mouse);
  before every input it checks the mouse is where the driver left it, and
  stops the run if it isn't (`node test/e2e/hands-off.mjs interrupted`).
- The owner's mouse rule: `global-setup.mjs` (and `campaign.mjs`) run
  `hands-off.mjs warn` before anything and `done` at the end.
- Screenshots (on an action that can't finish) capture the app's own window
  (`screencapture -l <window id>`).
- The build: `RELIEVO_BLACKBOX_APP` (an absolute path) or the default copy
  in the session's scratchpad. Anything that resolves into `/Applications`
  is refused. Each test process launches its own copy of it in
  `$TMPDIR/relievo-blackbox-apps/`, with its own bundle id
  (`io.github.humantolik.relievo.blackbox`) and an ad-hoc signature: macOS keeps an app's
  preferences (the folder panel's last folder) under its bundle id in the
  person's real Library whatever HOME says, so a copy with the installed
  app's id wrote into the owner's `io.github.humantolik.relievo` preferences (review of
  2026-11-24). Only processes of such copies are ever stopped.
- What macOS keeps in the person's real Library whatever HOME says is taken
  out at the start and the end of every run (`lib/cleanup.mjs`): the
  copy's own defaults domain and preferences file, and its `WebKit`,
  `Caches`, `HTTPStorages` and `Saved Application State` folders, each by
  its exact path built from the bundle id `io.github.humantolik.relievo.blackbox` (no
  patterns; never anything of `io.github.humantolik.relievo`). Nothing else in the
  person's Library is touched.
- The open panels' Go-to sheet (⌘⇧G, or a `/` or `~` typed into a panel)
  is never used: macOS keeps what is typed there in the person's own
  `com.apple.finder` (`GoToField`, `GoToFieldHistory`), and the suite
  never writes that domain (gate1, 2026-12-01; an earlier version typed
  paths there and then rewrote the history to take them out again).
  `helpers.bb.mjs` scans `test/blackbox` and `test/e2e` for ⌘⇧G and that
  domain.
- A session starts without a panel: before launch it writes
  `{"workspace": "<the session's workspace>"}` to
  `<throwaway HOME>/Library/Application Support/io.github.humantolik.relievo/settings.json`
  (Tauri names that folder after the id built into the binary, not the
  copy's), refused unless the HOME and the workspace are inside the
  session's own folder (`presetWorkspace`). After launch the app must show
  that folder: a "Choose folder…" or a top-level row the folder doesn't
  hold stops the app before anything is done (`checkOpened`; opening
  writes nothing).
- The panels themselves (the folder story's "Choose folder…" and "Change
  folder…", the Image block's "Choose a picture") are driven by
  `lib/panel.mjs`: before the click, where the test copy's next panel
  starts is set in its own domain (`seedPanelFolder`:
  `NSOSPLastRootDirectory` as bookmark data from the driver's `bookmark`
  op, and `NSNavLastRootDirectory`); then the panel must be a sheet on the
  app's window (`checkSheet`, below), its "Where:" must name that folder
  (else Escape, and it fails before any key), the start of the wanted
  name (letters and digits only, a prefix no other entry of the folder
  has) is typed through the app's frontmost check, the list with the
  keyboard focus must then be the folder's (every name it shows one of its
  entries) with exactly that entry selected, and Open is pressed through
  accessibility. After a folder is picked, the app's settings under the
  throwaway HOME must name it, or the app is stopped before it does
  anything. Seen in two probes (2026-12-01): the panel opens in column
  view, whose entries are reachable only through the focused list (the
  driver's `focused` op with a depth), and a folder seeded while the app
  runs is where the next panel starts.
- Pasting puts the test's text on the clipboard for a moment; the owner's
  clipboard text comes back afterwards (an image or file on it doesn't).
  The image stories keep the whole clipboard instead (every item and type,
  in the driver's memory: `clipsave`, `clipimage`, `cliprestore`) and put
  it back after the paste.
- Drags are real mouse drags (`dragpath`: press, move through points,
  pause, release): a block by its handle (the element that shows up left of
  a block's text when the pointer is over it), a sidebar row onto another,
  and a file from a Finder window the test opens on the second display
  (`lib/media.mjs`, through Finder's AppleScript, closed afterwards).
- Only a new window of the app's own process is taken for a panel, each
  key goes through the frontmost check and only while the panel is up, and
  a panel that doesn't close gets Escape (`lib/panel.mjs`; review of
  2026-12-01: it once took any process's window and typed into whatever
  was in front).
- Both panels must be sheets on the app's window (since `panel-sheets`,
  2026-12-01): a panel is found as a new panel-sized window of the app's
  process (its title and layer aren't looked at), then `checkSheet` asks
  `sheetProblem` (`test/panelSheet.ts`, unit-tested without a window): a
  sheet the accessibility tree lists on the app's own window (`sheets`,
  matched to the window's frame), the panel's centre within that window's
  width and its top within its height, and the listed sheet's centre
  inside the panel. It asks again for up to 3 s, logs every frame
  (displays too), and fails, after cancelling the panel with Escape
  (through the same frontmost check as every other key), when any of that
  isn't so. Comparing displays alone couldn't fail with one
  display online. The harness no longer moves panels or seeds their saved
  frame. Seen in the real window (gate1's probes, 2026-12-01, release
  build, the window at 2096,120 on the virtual display): the folder panel
  and the Image block's file panel both a sheet listed on the app's window,
  at [2256,326,880,448] inside the window [2096,120,1200,860].
- Quitting the way the system does: the driver sends the quit Apple event
  to the test copy's process only (`quitevent`, by pid; never by name),
  with the logout reason (`why?` = `rlgo`) for logout. It first asks macOS
  whether it may send it without a consent prompt
  (`AEDeterminePermissionToAutomateTarget`, never asking), and sends
  nothing otherwise. For the Dock path it then falls back to
  `NSRunningApplication.terminate`, the standard quit request; that this is
  what the Dock's Quit sends is an assumption (no run clicked the Dock), so
  the stories are titled "the standard quit request (the Dock's Quit)".
  Nobody is ever logged out.

## The oracles (none of them is the app's code)

1. **Bytes on disk** (`lib/snapshot.mjs`, `lib/check.mjs`). Before and after
   every action the whole workspace is listed with a sha-256 per file
   (dot entries included). A file the action doesn't touch must stay byte for
   byte; a file that disappears must reappear at the place FORMAT.md sends it
   (the rename/move map, or `.trash/<event>/<relative path>`); a folder next to
   the workspace must not change; leftover `.notebook-*.tmp` files are flagged.
   Every piece of text the test typed, pasted or wrote from outside is a
   unique token, and every token must still be somewhere on disk afterwards
   (the workspace, `.trash/`, or the app's own data folder in the throwaway
   HOME, where FORMAT says unsaved edits go).
2. **Meaning** (`lib/meaning.mjs`): `markdown-it` 14 (CommonMark) with GFM
   tables, strikethrough, linkify autolinks and `markdown-it-task-lists`.
   Before and after versions of every changed page are rendered to HTML,
   whitespace-normalized, the test's own tokens removed; front matter is
   compared as YAML parsed by the `yaml` package. When a page operation may
   rewrite links, link destinations are masked here (oracle 3 judges them) and
   link text equal to the old title may follow the rename (FORMAT "Subpage
   cards"). Foreign notation (`*` → `-`) doesn't count; a change in what the
   page says does. Raw HTML links (`<a href>`, `<img src>`), which Obsidian
   is taken not to index (not checked), are judged by the checker itself: FORMAT doesn't say the
   app rewrites them, so one left as it was passes, and one it rewrites must
   still point where it pointed (resolved from the page's old and new
   folder, the old target mapped through the move).
3. **Real Obsidian** (`lib/obsidian.mjs`): `/Applications/Obsidian.app`
   started with a throwaway `--user-data-dir`, an `obsidian.json` naming a
   throwaway vault, and `--remote-debugging-port`. Before each check the
   workspace is mirrored into that vault (`rsync --delete`), and once
   Obsidian's metadata cache has caught up with every file, it is asked, for
   every link, embed and property link of every note, which file
   `getFirstLinkpathDest` opens and whether a `#heading` still exists. After a
   rename or move every link must open the same file at its new path; after
   a delete only links into the deleted pages may break; a restore must bring
   them back. Obsidian is killed with SIGKILL at the end of each session.

## Two kinds of tests

- `stories.bb.mjs`: user stories from FORMAT.md (open/close leaves bytes,
  typed text survives a page switch and ⌘Q, file-name rules, rename and move
  with every kind of link, nesting, delete/restore, restore onto a taken name,
  trash following a renamed parent, outside changes with both bar choices,
  pasting links across folders, undo, the format question, and the folder
  panel: "Choose folder…" from a fresh HOME, then "Change folder…", each a
  sheet, each folder the one that opens). Fixtures are in `fixtures/`
  (written for these tests).
- `seeded.bb.mjs`: short seeded random runs on the mixed vault (the repo's
  `sample-workspace/`, the Obsidian Help vault's `en` folder pinned to commit
  `ced3205`, and every CommonMark 0.31.2 example plus the GFM extension
  examples, one page each under section pages that link to them;
  `lib/corpus.mjs`, cached in the system temp folder). Actions: open, type,
  paste, undo, rename, move, new page/subpage, delete, restore, change a file
  outside, answer the "changed outside" bar.
- `repros.bb.mjs`: every failure the random runs found, shrunk to its
  shortest action list (`repros/*.json`) and replayed.
- `campaign.mjs` (`pnpm test:blackbox:long`): the long campaign, 200 actions
  per seed (profiles `mixed` and `pageops`), with `--shrink` to cut each new
  kind of failure down (the shortest failing suffix first, then delta
  debugging; a fresh session per try). Findings that are known entries
  (`known.mjs`) are counted, not shrunk again.
- `sweep.mjs` (`pnpm test:blackbox:sweep`): open every page of a corpus
  once, type at its end, check everything; each finding is a one-action
  repro.
- `oracles.bb.mjs`: each oracle checked on planted faults, without the app.
- `drag.bb.mjs` (2026-12-01): blocks dragged by their handle (a paragraph,
  a list item, an image: the page's lines must all come back byte for
  byte, and the page must mean what the page with that block moved means,
  so no blocks joined, split or made loose; `lib/blocks.mjs`), and sidebar
  rows (the top level's order into `.notebook-root.md` with no page
  changed, a parent's `order:` keeping its comments and other keys with no
  other page changed (`reorderExpect` in `lib/model.mjs`), a page dropped
  onto the middle of another page's row changing nothing, a page whose
  `order:` isn't a list left alone; those two also pass if the drag never
  landed); the sidebar must show the order FORMAT computes from the files
  (`formatOrder`), also after the app starts again.
- `images.bb.mjs` (2026-12-01): pictures added by the Image block's Upload
  (open panel), by a drop from Finder and by a paste. Each must arrive in
  the page's `_assets` byte for byte (a paste may be encoded anew if it's
  the same picture), named by FORMAT (`name (2).png`, `nul_.png`,
  `Pasted image <time>.png`, an existing `_Assets` used as it is), linked
  `./Page/_assets/…` %-encoded, the page otherwise unchanged in meaning,
  no other new file anywhere, and opened by real Obsidian's embed.
- `outside.bb.mjs` (2026-12-01): a file changed outside between two bursts
  of typing, twice in a row (each answer of the bar), deleted or renamed
  while open and then typed in, and a page linking to the open page
  changed outside before a rename (closed, and open in the editor). The
  test is the other program: its change becomes the baseline, and nothing
  typed or written outside may be lost afterwards.
- `quit.bb.mjs` (2026-12-01): the standard quit request (the Dock's Quit)
  and logout right after the typed text shows and a second later (half a
  second kept the text once; not kept as a test, it sits on HANDOFF's
  ~0.5 s edge), and the quit request while the "changed outside" bar holds
  edits. What was typed must be in the page, `.trash/` or the app's data
  folder (FORMAT's recovery copies), and after starting again the page or
  a recovery offer must show it (the bar story checks only the first: it
  doesn't start the app again). Since BB-13's fix (branch `bb13-quit-save`)
  the quit stories without the bar demand the save itself, within 5 s (a
  recovery copy alone means the app didn't wait), and the app killed
  (SIGKILL) as soon as the typed text shows must offer the text when
  started again, and Restore must put it into the page (a run where the
  autosave beat the kill is skipped and says so: the copy wasn't
  exercised).
- `helpers.bb.mjs`: the judges on their own, no window (21 tests): FORMAT
  order, the drag oracle, link encoding, the test pictures, the meaning
  oracle on highlights and callout titles, the open panel (with a
  stand-in app shaped as the real panel was seen: only the app's window;
  only letters and digits typed; another folder shown, a list that isn't
  the folder's, or another entry selected never opened; every key
  through the app's frontmost check; Escape), the picture judge, HTML
  links through a move, the reorder scope, the session's settings only
  under its own HOME, the opened-folder check (`openedProblem`: another
  workspace's rows, or none, stop the app), the panel's start folder only
  in the test copy's domain, no ⌘⇧G and no `com.apple.finder` anywhere in
  `test/blackbox` and `test/e2e`, and the Library cleanup (on a fake
  home, never the real one). BB-14's recogniser went with its fix
  (`bb14-keys`).

A test that fails because the app is wrong stays in the suite as an
expected failure, titled `[expected failure: BB-nn]` after its entry in
`docs/blackbox-report-2026-11-24.md` (working notes, not here). It still
runs, and it passes only while the app fails in that known way and no
other (`lib/story.mjs`, `bbTest`): every finding must be that entry (a
finding made after an action by the entry's recogniser in `known.mjs`, a
story's own assertion by the entry's pattern). If the app stops failing,
the test fails with "BB-nn passes now"; if anything else shows up (data
lost, an action that couldn't finish), or the harness itself breaks (the
window not in front), it fails too, so neither a new problem nor a broken
driver can pass as the known one. The recognisers count an editor entry
(BB-01, 03 to 08, 10) only for the page that was just typed or pasted
into. A run stopped because the mouse moved by hand is said out loud, and
every test after it is skipped (`$TMPDIR/relievo-blackbox-interrupted`):
run the suite again after a new warning. The seeded runs report known
entries they run into and fail only on new kinds. A run folder with
nothing found is deleted.

### What the oracles don't see yet (review of 2026-11-24)

- `title:` and `order:` are the keys the app may write, and after a
  rename, move or new page they are left out of the meaning check in every
  file, not only in the files that operation may write: a rename that
  dropped another page's `title:` or `order:` entries would go unreported.
  (The drag stories name the one page whose `order:` may change.)
  `.notebook-root.md`'s content isn't compared either (only that it was
  written).
- During page operations every Markdown link and image destination is
  masked in the meaning check and left to Obsidian, which doesn't index
  web links: a rename that changed one would go unreported. (Raw HTML
  links are judged, above.)
- A pasted picture the app stored in other bytes is judged by its pixel
  width and height only (every test picture is 96 × 64).

## How to run

```sh
pnpm install
pnpm test:blackbox                 # stories, repros, three short seeded runs
pnpm test:blackbox -t "rename"     # one story
pnpm test:blackbox:long -- --seeds 1,2,3 --count 200 --shrink [--profile pageops] [--vault help]
pnpm test:blackbox:sweep -- cm     # edit every CommonMark/GFM example once (676 pages)
pnpm test:blackbox:sweep -- help   # edit every Obsidian Help page once (181 pages, Obsidian after each)
```

Needs: macOS with Accessibility permission for the terminal, the Xcode
command line tools (`swiftc`), `/Applications/Obsidian.app`, an unlocked
screen, and nobody using the mouse or keyboard. The first run downloads the
corpus (about 30 MB; a sparse git fetch of the Obsidian Help vault's `en`
folder and the two spec files, 5 s here) into
`$TMPDIR/relievo-blackbox-cache` (or `$RELIEVO_BLACKBOX_CACHE`). The app
under test is `$RELIEVO_BLACKBOX_APP` (a release `.app` copy, never
`/Applications`). Run folders
(throwaway HOME, workspace, Obsidian profile, `log.txt`, `findings.json`,
screenshots) go to `$RELIEVO_BLACKBOX_WORK` (default
`$TMPDIR/relievo-blackbox`). `BLACKBOX_VERBOSE=1` prints every action.

## How long it takes (measured on this Mac, 2026-11-24)

- `pnpm test:blackbox` (52 tests): **about 24 minutes** (last run 1453 s,
  exit 0): 29 stories 14 min (each starts its own app, workspace and
  Obsidian: ~20–60 s), 11 repros 4 min, 3 seeded runs of 20 actions 6 min,
  oracle self-tests 12 s, plus the 10-second mouse warning.
- One random action on the 900-page mixed vault: about 4.5 s (open the
  page from the sidebar, act, wait 1.3 s for writes to settle, hash the
  workspace, ask Obsidian after page operations). A 200-action run: about
  15 minutes.
- The sweeps: 676 spec pages in 44 minutes; 181 Obsidian Help pages in
  about 13 minutes.
- The night-2 files (2026-12-01): `outside.bb.mjs` 6 stories in 204 s,
  `drag.bb.mjs` 7 in 171 s, `images.bb.mjs` 6 in about 4 minutes,
  `quit.bb.mjs` 6 in 108 s (no Obsidian; it has 5 stories now, the
  half-second one taken out), `helpers.bb.mjs` under a second.
  `BLACKBOX_INCLUDE=test/blackbox/drag.bb.mjs pnpm test:blackbox` runs one
  file; `BLACKBOX_KEEP=1` keeps every run folder (its `log.txt` says what
  the app showed: bars, refusals, which way the upload panel opened).
- On a Mac with a second display, the window must sit where the pointer
  can reach and the cursor image doesn't pull it back (here x 2056..2944):
  `RELIEVO_BLACKBOX_WINDOW_AT`, and `RELIEVO_BLACKBOX_FINDER_AT=x1,y1,x2,y2`
  for the Finder window the drop story opens (default: below the app's
  window).

Driving the real window is the slow part, so the default suite runs three
20-action seeds; 200-action runs are the long campaign.
