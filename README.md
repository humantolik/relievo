<p align="center"><img src="docs/pictures/hero.jpg" alt="Relievo. Plain text on your disk. Raised on your screen. A poster: on the left a page as a Markdown file, on the right the same page raised into a card and photos."></p>
<p align="center"><sub>A poster. The app itself is just below.</sub></p>

# Relievo

A calm notebook of blocks for the Mac, kept in plain Markdown files you own.

- **Your notes are files.** Every page is a `.md` file in a folder you choose. No database, no account, no server. It works offline. (A picture linked from the web is loaded from its site when you open the page.)
- **Its own things stay apart.** Earlier versions of your pages go into a hidden folder beside your notes, `.notebook-app`, unless you say no. Pages you delete wait in `.trash`.
- **It leaves your files alone.** Open a page and close it, and the file is the same to the byte. When you write, the parts you didn't touch stay as they were, except in a few odd cases [listed in the tests](fixtures/spec/README.md).
- **The same folder opens in Obsidian.** Links, callouts and tasks are written the way Obsidian reads them.

<p align="center"><img src="docs/pictures/shot-page.jpg" alt="The app: a page with a cover and a card of tasks; the pages of the notebook at its left"></p>

## What it does

- Cards, toggles, colored blocks, columns, photo grids, tables, tasks and code: type `/`.
- Pages inside pages, as folders on your disk. Rename or move one, and every link to it follows.
- Search with ⌘K, find and replace on a page, and one list of all open tasks.
- Earlier versions of each page, and a Trash you can restore from.
- It notices when another program changes a page, and never picks a winner for you.
- Three looks, each of them light or dark: raised paper, as in the pictures here, or one of two flatter ones.
- Claude and other AI agents can read a notebook and *propose* changes, which wait for your yes. This part isn't in the download yet: you [build it yourself](docs/connector.md).

<p align="center"><img src="docs/pictures/shot-blocks.jpg" alt="The app: a page in two columns with tasks, a table and a colored block"></p>

## Install

You need a Mac with an Apple chip and macOS 26 or newer. It is made and tested on macOS 27.

1. Download the `.zip` from [Releases](https://github.com/humantolik/relievo/releases/latest), open it, and drag the app to **Applications**.
2. Open the app. macOS says **Not Opened**, because Apple hasn't checked the app (that takes a paid account). Click **Done**.
3. Go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to the app's name. Click **Open Anyway** again and confirm with Touch ID or your password.
4. Choose a folder for your notes: one you have, or a new, empty one.

You do step 3 once for each version you download. The button is there for about an hour after step 2.

## This is 0.2.0

New in it: the raised look. It is still an early version, made by one person with Claude. Keep a copy of notes that matter, as you would with any new app.

Not there yet: automatic updates (check Releases now and then), sync, warnings about iCloud conflict copies, an Obsidian style for colored blocks, databases, Windows. [FORMAT.md](FORMAT.md) already describes some of these: it is the plan for the files, not only what is built.

## Build it yourself

You need [Node](https://nodejs.org) 24, [pnpm](https://pnpm.io) 10 or newer, [Rust](https://rustup.rs) and Xcode 26 or newer.

```sh
git clone https://github.com/humantolik/relievo && cd relievo
pnpm install
pnpm tauri dev                   # run it; try it on sample-workspace
pnpm tauri build --bundles app   # src-tauri/target/release/bundle/macos
```

```sh
pnpm exec playwright install webkit                     # once
cargo fetch --manifest-path src-tauri/Cargo.toml       # once
pnpm typecheck && pnpm test                            # about 20 minutes
```

A few tests are timed, so run them on a quiet computer. If the build stops at the icon with “Bad file descriptor”, run `pkill ibtoold` and build again. How it is made: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). What is on the disk, and why: [FORMAT.md](FORMAT.md).

## License

[MIT](LICENSE). Other people's work inside the app: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). The examples in `fixtures/spec` are from the CommonMark and GitHub specs, under CC BY-SA 4.0.
