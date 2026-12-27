# Relievo without a window

The real app on a **copy** of a folder of notes, in a browser nobody sees. You look, click, type and drag from the shell; the Mac's screen, mouse and clipboard are never touched. Run everything from the repository's root. Pick a name for your app (here `ann`) and say it first in every command: several can run at once.

```sh
node test/headless/app.mjs ann open test/headless/notebook   # or any folder; none: as on a first launch
node test/headless/app.mjs ann shot /tmp/ann.png             # a picture of the window: open the file and look
node test/headless/app.mjs ann text                          # what can be read in the window now
node test/headless/app.mjs ann click "Рецепти"
node test/headless/app.mjs ann files --changed               # what is different on disk since the start
node test/headless/app.mjs ann quit                          # always at the end: closes it, removes the copy
```

`test/headless/notebook` is a made-up person's notes. `open` prints where the copy is. An app nobody used for 30 minutes closes by itself (`open … --idle 90` for longer); `app.mjs list` shows the running ones.

## Look
- `shot a.png` with `--width 800 --height 600`, `--dark` or `--light` (what macOS has: the window stays so, unless the app's own Settings say light or dark), `--region x,y,w,h --zoom 4` (a part, bigger), `--paper` (what a printer gets, in one piece)
- `text` (`--places` adds x,y to each line; `--all` adds what is scrolled away), `tree` (roles and names, as for a screen reader; `--places` adds boxes)
- `console`: errors since you last asked (`--all`: everything). A line that starts with `!` in any answer is something the picture doesn't show: read it.

## Do
- **Where** is a text in quotes or `x,y` from the last full picture; `x,y@zoom` from the last zoomed one. A text that is there twice: add `--nth 2`. `--at start` or `--at end`: that end of the text, to put the caret there.
- `click`, `dblclick`, `triple`, `hover <where>`; `--with Cmd` holds a key, `--right` is the right button
- `drag <from> <to>`; with `--hold` the button stays down (take a picture), then `mouse move x,y`, `mouse up`
- `type "text"` goes where the caret is. Line breaks: `type $'one\ntwo'`; long texts: `type --stdin < file.txt`; a text that starts with `--`: `type -- "--…"`
- `key Enter`, `key Cmd+B`, `key Shift+Tab ArrowUp`, `key Backspace --times 5`
- `scroll down 5` (steps of 100 px, `--at <where>` for another part of the window), `scroll --to "text"`
- `wait 1000`, `wait "text"`, `wait "text" --gone`
- `clipboard --text "…"`, `--html "<b>…</b>"` or `--file photo.png` puts something on the app's own clipboard, `key Cmd+V` pastes it, `clipboard` shows it; `drop photo.png <where>` is a file dragged in from Finder
- `pick <path>`, `pick --cancel`, `pick --new "Name"` answer a macOS file or folder panel when `!` says one is open
- `menu quit`, `menu dock quit`, `menu close`, `menu back`, `menu forward`, `menu new page`, `menu search`, `menu show or hide sidebar`, `menu settings`, `menu find on page`, `menu print` (no panel opens here: `shot --paper` has what it would print), `menu copy as markdown`, `menu larger text`, `menu smaller text`, `menu normal text size`, `menu keyboard shortcuts`, `menu earlier versions`, `menu empty trash`, `menu clean up unused images`; `launch` starts the app again on the same folder

## The disk, and other programs
- `files` lists the folder (new, changed, gone), `cat "Рецепти/Сирники.md"` prints a file's exact bytes
- `outside-edit "Головна.md" --append "…"`, or `--write "…"`, `--replace "old" "new"`, `--from file`, `--rename "New.md"`, `--delete`: another program does it, in front of the app's window meanwhile; with `--front` the app stays in front. `leave` and `return` only switch programs.
- Only the folder itself is copied: what depends on the folders above it can't be seen. Picking the same folder again gives the same copy, with what was done in it.
- `crash` kills the app at once, `reload` loads its page again

## What it can't show
- The title bar (`text` gives the window's title), macOS menus, file panels, tooltips (`hover` tells them), right-click menus, scroll bars, trackpad gestures, full screen, more than one window.
- What macOS does to typing: spelling and autocorrection, smart quotes, dictation, the emoji panel, accents and input methods. Letters outside the English keyboard arrive without their key presses; shortcuts with Cmd, copy, cut, paste and `drop` are played by script.
- How fast the real app is, what it does while the Mac is busy, and how it starts. Typing goes at about 30 letters a second, with a short stop after a space, Enter and Tab.
- The Mac's own WebKit: this one is Playwright's build, so a detail may be drawn differently.
- Websites and mail: a link is written down (`!`), not opened. The exact words of disk errors. A crash in the middle of moving files. iCloud and other sync.

If something looks wrong, check it with a second way of looking (a picture, `text`, `cat`) before you report it, and say which commands lead there.
