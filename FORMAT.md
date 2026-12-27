# Relievo File Format — v0.9

This document is the contract for how notes live on disk.
The app, future versions, future developers and any Obsidian plugin must follow it.
Any change here = bump the version + write a migration (see "Version history" at the end).

## Principle: three layers
1. **Meaning → in the text**, using syntax Obsidian already understands (Markdown + Obsidian callouts).
2. **Page settings → in the YAML frontmatter** at the top of the file.
3. **Pure cosmetics / app state → in the hidden `.notebook-app/` folder.** Deleting it must lose nothing meaningful — only layout resets.

Rule of thumb: if it changes what the note *says* — text. If it describes the *page* — frontmatter. Everything else — `.notebook-app/`.
There is **no** hidden JSON zone inside `.md` files.

## Compatibility contract
Every file must:
- read sensibly in a plain text editor (no walls of code),
- render correctly in Obsidian (with the `relievo.css` snippet enabled),
- keep working links and images in VS Code / GitHub where Markdown allows.
When unsure between two behaviors — choose the one that keeps the file cleaner in Obsidian.

## Workspace
Any folder the user picks. Reserved entries at the root:
- `.notebook-app/` — app sidecar (cosmetics, caches, `history/`, `format.json`). Safe to delete: no note content is lost, only layout, caches, history and the version marker.
- `.notebook-root.md` — the manual order of top-level pages (see "Frontmatter keys"). Not safe to delete: without it, top-level pages go back to alphabetical.
- `.trash/` — deleted pages and the copies the app sets aside, restorable (see "Trash").
- `.obsidian/` — Obsidian's settings. The app only ever adds `snippets/relievo.css`; it touches nothing else without asking.

Also:
- Any file or folder whose name starts with `.` is not part of the notebook. The app doesn't show it, create pages or files in it, offer it as a link target, or display images from it. Existing links into it are kept, and rewritten like any other link when the linking page moves.
- While saving, the app may briefly leave a temp file named `.notebook-*.tmp` next to a page.
- Unsaved edits the app couldn't write are kept outside the workspace, in the app's own data folder on each device. They never sync to other devices.
- If the workspace is inside an Obsidian vault (an `.obsidian/` folder in a parent folder), the app warns once and recommends picking the vault root instead.

## Pages
- A page = `Name.md`. The page title = the file name (or `title:`, see "File names").
- A page's children live in a **same-name folder next to it** (the file never moves when it gets its first child):
  ```
  Projects.md
  Projects/
    _assets/
      cover.jpg
    Client A.md
    Client A/
      _assets/
        photo.png
      Brief.md
  ```
- Only this folder makes a page a subpage; a link or card never does.
- "Same name" means the same name after Unicode NFC normalization. If there's no exact match, a single folder whose name differs only in letter case counts too, unless that folder's exact name belongs to another page next to it (on a case-sensitive disk, `Notes.md` never takes the `notes/` of `notes.md`). The app uses the folder's name as it is on disk in every link it writes.
- A page's images and files go into `Name/_assets/` (created on first upload; an existing folder that differs only in letter case, like `_Assets/`, is used with its spelling on disk). Images and files in other places (older pages, Obsidian attachment folders) stay valid: the app links them where they are and never moves them on its own.
- `_assets` (in any letter case) is reserved for a page's files. The app hides it everywhere it lists pages or folders (sidebar, Move dialog, page pickers). A typed page name `_assets` is refused. An existing `_assets.md` stays a page, but an `_assets/` folder next to it is never its folder, so it takes no subpages.
- Moving or renaming a page moves its folder and `_assets` with it and rewrites every link to it in the workspace (a page that takes the name of a page in another folder asks first, see "File names"). A folder the move leaves completely empty (not even a hidden file) is removed, and then a folder above it that this empties. A folder holding anything stays.
- If another program renamed a page and left its folder behind, the app never joins them on its own. The person can join a folder without a page to a page next to it that has no folder: the folder is renamed to the page's name, every link follows, one `order:` entry is left (the page's, or the folder's under the page's name), and deleted pages that were under the folder follow it.
- Delete = move the page (and its folder) to `.trash/`, keeping its relative path (see "Trash").

### File names
- These rules apply to names the user types (new page, `/page`, rename). The app never renames existing files on its own.
- One trailing `.md` the user typed is removed: `Brief.md` → `Brief`.
- Characters that can't be in a file name are replaced: `/` `\` `|` → `-`, `:` → ` -`, `"` → `'`, and `*` `?` `<` `>` are dropped.
- Characters Obsidian can't link to are replaced too: `[` → `(`, `]` → `)`, and `#` `^` are dropped.
- Tabs and line breaks become spaces; other control characters are dropped.
- The name is NFC-normalized. Spaces at both ends are removed, and so are dots at the start (so a page never becomes hidden) and dots at the end. An empty result becomes `Untitled`.
- A name Windows reserves gets `_` right after the reserved part: `CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9` and `COM¹` `COM²` `COM³` `LPT¹` `LPT²` `LPT³`, in any letter case, alone or before a dot (spaces before that dot don't count). `Aux` → `Aux_`, `con.v2` → `con_.v2`.
- A name longer than 200 bytes (UTF-8, without `.md`, with any ` (n)` included) is cut at a character boundary, then cleaned again.
- When the file name differs from the typed title (after trimming and NFC), the typed title is stored in frontmatter `title:`. Tabs and line breaks in it become spaces and other control characters are dropped, as in file names.
- A name is taken when another page or folder in the same folder has it (compared after NFC, ignoring letter case). The page's own file and folder don't count, so a rename that only changes letter case works.
- New page with a taken name → `Name (2).md`, `Name (3).md`, … with `title: Name` in frontmatter. A rename or move onto a taken name is refused with a message.
- **A name a page in another folder has.** A wikilink or a link that finds a page by its name alone (`[[Child]]`, `[c](Child.md)`) opens, in Obsidian, the page of that name Obsidian picks: the one at that path from the root, else one under the linking page's folder, else the one with the shortest path. When a new page, a rename or a move would make such a link open the page it names or moves instead of the page it opens now, or, for a rename or move, a page under it or a file in its `_assets` that goes along, the app asks first. It names the page or file that would take the links and the pages they open now, lists those links, and offers:
  1. another name for the page, prefilled with a free one (`Child (2)`, a name no file in the workspace has) that can be edited; offered only when the page itself takes the links, since a page under it keeps its own name whatever the page is called;
  2. add the folder to those links, so they keep opening the page they open now: only their path part changes, as when a page moves (`[[Child]]` → `[[Target/Child]]`, `![[Child#Goals|x]]` → `![[Target/Child#Goals|x]]`, `[c](Child.md)` → `[c](./Target/Child.md)`), in the same operation;
  3. keep the name and leave the links (they open the new page in Obsidian);
  4. cancel.
  Only links whose page in Obsidian would really change are listed; when none would, it doesn't ask. Links are never changed for this without answer 2, the renamed or moved page's own links included. A link that opens nothing yet isn't listed (the page may be the one it was waiting for). Two paths of the same length tie in Obsidian, which then takes the one it listed first: a tie that may send a link to the page counts. A link that is a tie now opens one of several pages, and the app can't tell which: it is listed with all of them, and answer 2 leaves it as it is, since no folder would keep the page it opens.
- `title:` in frontmatter appears **only** when the display title differs from the file name.
- Reading: any `title:` is shown as the page title only when the file name is what these rules make of that title, with or without a ` (n)` suffix. Otherwise the file name is shown, and `title:` is an ordinary property.
- Writing: on create or rename, the app writes `title:` when its rules changed the typed name. On rename it changes or removes `title:` only while it is the display title. A `title:` that is an ordinary property is never changed; if the new name needs a `title:` anyway, the app asks before replacing it.
- Images and other files added to a page follow the same character and reserved-name rules (the extension is kept, `nul.png` → `nul_.png`). A taken name → `photo (2).png`. Pasted images get a unique name: `Pasted image 20261025143000.png`.

### Names that aren't portable
- A page name holding `?`, `#`, `^`, `[`, `]` or `|` isn't portable: no link to it reads alike in every program, and Windows can't hold `?`. The rules above never make one; another program can.
- The app never renames such a page on its own. The page shows a short note with a Rename button, which applies the rules above and rewrites every link to it: `What?.md` → `What.md` with `title: "What?"`. If that name is taken, the note says so and nothing changes.
- Until it's renamed, a link to it is written with `?` bare (`What?.md`: Obsidian opens it, GitHub reads a query), `#` as `%23` (Obsidian can't open it; nothing can there), and `^ [ ] |` %-encoded, which every program reads.

## Links
- **Write** standard Markdown links with relative paths. A link into the page's own folder or below starts with `./`, and one going up with `../`: `[Brief](./Client%20A/Brief.md)`. Every program reads these alike, and a file added later can't change where they go (Obsidian reads a bare path from the workspace root first).
- **Encoding:** each character is written the way the URL standard allows, bare wherever it allows it, because every program reads that alike. So letters in any script, digits and `- . _ ~ ! $ & ' * + , ; = : @` stay as they are. A space and `% " < > [ ] \ ^ ` { | }` and control characters are %-encoded (`%20`). Two more are %-encoded for Markdown's sake, not the URL's: `(` `)` (`%28` `%29`), which end a link when unbalanced, and an `&` that would read as a character reference (`A&copy;B` is written `A%26copy;B`).
- `?` and `#` can't be written portably: in a URL they end the path. See "Names that aren't portable".
- **Read** both standard links and Obsidian wikilinks `[[Brief]]` (the user may write them in Obsidian). Never rewrite a user's wikilink unless a rename or move would break it, or the person chose to add the folder to it because another page would take its name (see "A name a page in another folder has" under "File names"); then only its path part changes (`!`, `#heading`, `^block` and `|alias` stay).
- Links in text pasted from another page of the workspace still point where they did: one that still resolves from its new page keeps its form, one that must change is written as above. A link to a heading on the page it came from gets that page's path (`#Goals` → `./Source.md#Goals`). Images stay where they are.
- Links are kept up to date only inside the workspace. If the workspace is a subfolder of an Obsidian vault, links from the rest of the vault aren't updated when a page is renamed or moved, so the vault root is the recommended workspace.
- Wikilinks resolve only within the workspace. A wikilink that matches more than one page is shown as ambiguous.

### Subpage cards
- **Subpage card** = a paragraph that contains only one link to a `.md` file (a standard link or a wikilink). Rendered as a card (icon, title, first line).
- A card is a link shown large. It may point anywhere; it doesn't make the target a subpage.
- Cards are drawn for top-level paragraphs and for paragraphs directly inside a callout or quote. Not in list items or table cells, and not for links to a `#heading` or `^block`.
- The card title is the link text. Renaming the page updates link text that equals the page's old title.
- Only `/page` and "Turn into page" insert a card. Editing, cutting or deleting a card never creates, moves or trashes files.

## Pages vs. cards
- **Page** = its own file, shows in the sidebar.
- **Card callout** (a card in the text) = lives *inside* the same file as a callout. Opens in place / in a side drawer. Never creates a file unless the user clicks "Turn into page".

## Trash
- Each delete (or each copy the app sets aside) gets its own folder in `.trash/`, named after when it happened (local time) and what it was, with the original relative path inside it:
  ```
  .trash/
    2026-10-25 14.30.00 deleted/
      .notebook-deleted.json
      Projects/
        Client A.md
        Client A/
    2026-10-25 14.31.10 outside version/
      Projects/Brief.md
    2026-10-25 14.32.45 unsaved edits/
      Projects/Brief.md
  ```
  - `deleted` = a page the user deleted, with its folder (or a folder without a page). Its `.notebook-deleted.json` names what was deleted, by relative path: `{"deleted":["Projects/Client A.md","Projects/Client A"]}`. The folders above those paths were not deleted; they only hold the place.
  - `outside version` = the version on disk that "Keep mine" replaced.
  - `unsaved edits` = edits the user chose to discard ("Use the other version", "Discard my edits").
- If several events happen in the same second, the later folders get ` (2)`, ` (3)`, ….
- Restore takes back what went in that one delete: a subpage deleted together with its parent brings the parent back, and one deleted on its own comes back alone. It moves the page (and its folder) back to its relative path, recreating missing parent folders. Entries in `.trash/` the app didn't make (older flat copies, Obsidian's own trash) are listed with an unknown origin.
- A deleted page follows the page it was under: while it is in `.trash/`, renaming or moving that page (its parent, or a page further up) also moves the entry inside its `deleted` folder, and the paths in its `.notebook-deleted.json` with it, so a restore puts it into that page's new place. If that page is gone, the entry keeps its old path. Only the folders above what was deleted follow; what was deleted (a page's own folder included) never follows a live page. A rename or move also updates links inside deleted pages, as in any page, so they work after a restore.
- A `deleted` folder without `.notebook-deleted.json` (made before v0.5, or a file that can't be read) is read by its layout: the folders above what was deleted are those that are the only entry at their level and hold a single name (a page and its folder are one name). A deleted folder without a page that held a single name can't be told from them there.
- If the name is taken where an entry goes back (by a page, a folder or a file, compared as in "File names"), the app offers to restore it under the first free name next to it, `Name (2)`, `Name (3)`, …, or cancel. A page restored that way gets `title: Name` as a new page would, its folder gets the same new name, and links inside the restored pages that pointed to it are updated. It never overwrites, and never merges a deleted folder into one that is there now; only the folders above what was deleted (which were not deleted) are shared. A page that comes back without a folder of its own, next to a folder of its name that has no page (its subpages came back first), takes that folder as its own; so does a folder that comes back without its page, next to a page of its name that has no folder. Folders in `.trash/` that hold nothing but hidden files are left there. Once everything in a `deleted` folder is restored, its `.notebook-deleted.json` goes with the emptied folder. An `outside version` or `unsaved edits` copy goes back the same way: where its page is now, it comes back next to it as `Name (2)`, never over it.
- Deleting a page never rewrites other pages. Links and cards that point into it show as missing; a missing card offers Restore or Remove card. They work again after a restore. Before deleting, the app asks for confirmation if other pages link into the page or if subpages or files go with it. Empty folders left behind stay.

## Callouts (cards, toggles, colours, columns, photos)
Obsidian callout syntax: `> [!type|meta]± Title`
- `+` = foldable, open by default. `-` = foldable, closed. No sign = not foldable.
- `|meta` = color: `blue`, `green`, `amber`, `red`, `purple`, `gray`.
- Callouts nest.

| Block | Syntax |
|---|---|
| Card | `> [!card|blue]+ Title` |
| Toggle | `> [!toggle]- Title` |
| Colored block | `> [!block|amber]` (title hidden by CSS) |
| Columns | `> [!columns]` containing nested `> > [!col]` blocks |
| Photo grid | `> [!gallery]` containing images |

Example:
```markdown
> [!card|blue]+ Main focus of the week
> Finish the file system and test the parser.
>
> > [!toggle]- Details
> > - Item 1
> > - Item 2
```

## Other blocks
- Checkboxes: `- [ ]` todo, `- [x]` done, `- [/]` in progress, `- [-]` cancelled.
- Image width: `![photo|300](./Client%20A/_assets/photo.png)` (Obsidian-compatible).
- Embeds (YouTube etc.): `![](https://...)`.
- Highlight: `==text==`. Colored text (later): `<mark class="blue">text</mark>`.
- Margin comments (later): `%%comment%%` — hidden by Obsidian, shown as a side bubble by the app.
- Dates (later): `@2026-10-24` in the file; the app *displays* "Tomorrow"/"Today" but never rewrites the date.
- Line break inside a paragraph (Shift+Enter): `\` at the end of the line. Obsidian shows the `\` in its editing view and hides it in Reading view.
- Multi-line table cells: `<br>` inside the cell.
- Math (Obsidian): `$…$` and `$$…$$` are kept exactly as written, with Obsidian's rules for what counts as math (`$5 and $10` is text).

## Frontmatter keys
| Key | Meaning |
|---|---|
| `title` | display title, only if it differs from the file name (see "File names") |
| `icon` | emoji (1–3, counted as they're displayed: a flag is one) or path to an image |
| `cover`, `cover-y` | cover image path, vertical position in % |
| `width` | `normal` / `wide` |
| `order` | list of child page names in the user's manual order |
| `view`, `group-by` | for a page whose children act as a database: `table` / `board` / `gallery` |
| anything else | user properties (Notion-style columns) |

A page whose children have properties = a database. Each child file = a row; its frontmatter = the columns.

- **Paths** in `cover:` and `icon:` are relative to the page that holds the key, written as a plain path with real spaces (no `%20`): `cover: "Client A/_assets/cover.jpg"`. Obsidian's `"[[cover.jpg]]"` form is read too; the app writes plain paths. A URL (`https://…`) is kept as it is. A value that is neither an emoji nor a path is kept and never rewritten. (Obsidian doesn't update plain paths in properties when it renames files itself.)
- **Links in properties:** a quoted wikilink in a user property (`up: "[[Projects]]"`) counts as a link, with the same rule as wikilinks in the text. Markdown-link strings in properties don't count.
- **`order`:** a list of child names without `.md`. Entries are read as strings whatever their quoting (`- 2024` is the name "2024"), and match by NFC name, then ignoring letter case. A folder without a page can be listed by its name. Children not in the list follow alphabetically; names with no page are kept. Rename and move update the entry in an existing list; delete keeps it. Entries in an existing list keep their comments and spelling when they're moved around, and new ones are written as below; a list in a layout that can't be kept (a flow list over several lines, a lone `-`) can't be reordered. A non-list `order:` (written by another tool) is ignored and never rewritten, and manual reordering isn't available on that page. The order of top-level pages lives in `.notebook-root.md` at the workspace root: a file that holds only frontmatter with this `order:` key, with the same rules and written the same way. The app makes it the first time the user reorders top-level pages; if its YAML can't be read, manual reordering isn't available at the top level. Children of a folder without a page are sorted alphabetically.
- **How the app writes frontmatter:** it edits only the keys it owns (`title`, `order`, `cover`, `icon`), plus quoted wikilinks in other properties when a rename or move would otherwise break them. It does so only after a user action, by changing that text and nothing else: other keys, comments, quoting and key order stay byte for byte. Values it writes are YAML double-quoted strings with `"` and `\` escaped: `title: "Q1: Plan"`. If removing a key leaves the frontmatter empty, the empty `---` block is removed too. If the YAML can't be read, the app doesn't write it.

## Computed blocks
Two kinds:
1. **Display-only** (relative dates, live table sums on screen): the app shows them, never writes them.
2. **Written snapshots** (table of contents `> [!toc]+`, table totals row): updated **only when the user edits that same page**. Never on open, never in the background.

## Sync & safety
- External edits (Obsidian, iCloud, another device) are detected by a file watcher and reloaded without losing unsaved work.
- iCloud conflict copies (e.g. `Name 2.md`) are detected and shown as "Changes from another device — merge?". Never auto-delete either version.
- History: snapshots in `.notebook-app/history/` while the user is editing (at most every 15 min per page), restorable from the app.

## Version
- The workspace's format version is stored in `.notebook-app/format.json`: `{"format": "0.9"}`.
- The app writes it only with the user's OK. It asks once per workspace, the first time it opens it; a "no" is remembered in the app's own settings, outside the workspace.
- A workspace with a newer version than the app knows opens read-only.
- Without the file (never written, or `.notebook-app/` was deleted), the app assumes the current version. It recognizes older workspaces only by its own traces (e.g. a `.notebook-recovery/` folder) and never treats an Obsidian vault's own layout as something to migrate. A migration always runs only after the user approves it.

## Version history
- **v0.1** (2026-10-23): first version.
- **v0.2** (2026-10-25): clarifications and display rules; no file changes. Added: dot entries and temp files; unsaved edits kept outside the workspace; the vault-subfolder warning; "same name" (NFC, letter case); images outside `_assets` stay valid; `_assets` reserved; the full file-name rules, including asset names and reading `title:`; wikilink rewriting and scope; links kept up to date only inside the workspace; subpage-card rules; the trash layout, restore and delete policy; math kept as written; frontmatter paths, property links, `order` details and how the app writes frontmatter; the version file. "Card" callouts are now called card callouts where they could be mixed up with subpage cards.
  Display changes, no file changes: a `title:` that doesn't match the file name is no longer shown as the title. Lone links in list items or table cells, and links to a `#heading` or `^block`, are no longer cards; a lone wikilink to a page now is.
  Migration: none. Every v0.1 file is a valid v0.2 file. The app keeps reading what older versions left behind (flat copies in `.trash/`, `.notebook-recovery/`) and moves or rewrites nothing on its own.
- **v0.3** (2026-10-26): clarifications only, no file changes. A typed `.md` is removed from page names; `title:` is cleaned of tabs, line breaks and control characters; a letter-case twin never takes another page's exact same-name folder; hard breaks are written `\`.
  Migration: none. Every v0.2 file is a valid v0.3 file.
- **v0.4** (2026-11-03): the order of top-level pages moves from `.notebook-app/` to `.notebook-root.md`, so losing `.notebook-app/` never loses anything the user arranged. Names Windows reserves get `_` when typed or added to a page. Temp files are named `.notebook-*.tmp`.
  Migration: none. No version of the app ever wrote a top-level order, and existing files are never renamed, so every v0.3 file is a valid v0.4 file and a workspace marked `0.3` keeps working as it is.
- **v0.5** (2026-11-03): restore rules. A deleted page follows the page it was under through renames and moves (its entry moves inside its `deleted` folder, and links inside deleted pages are updated); if that page is gone, the old path is used. A taken name is offered as `Name (2)`, and a deleted folder is never merged into one that is there now; a page without a folder and a folder of its name without a page come back as a pair. Each `deleted` folder gets `.notebook-deleted.json`, naming what was deleted.
  Migration: none. `deleted` folders made before have no `.notebook-deleted.json` and are read by their layout; entries deleted before keep their paths until the page they were under is renamed or moved; every v0.4 workspace is a valid v0.5 workspace.
- **v0.6** (2026-11-03): a folder a move or rename leaves completely empty is removed. Deletes keep leaving empty folders.
  Migration: none. No file changes; every v0.5 file is a valid v0.6 file, and a workspace marked `0.5` keeps working as it is.
- **v0.7** (2026-11-04): links into a page's own folder or below start with `./`. The link encoding is pinned. Names that aren't portable (`? # ^ [ ] |`) get a note with a Rename button, and `?` is written bare in a link. What restore takes back, joining a split page, links in pasted text, how `order:` entries are kept, and that `_assets.md` takes no subpages are written down.
  Migration: none. Links already in files keep working and aren't rewritten; every v0.6 file is a valid v0.7 file, and a workspace marked `0.6` keeps working as it is.
- **v0.8** (2026-12-01): a page that would take the name of a page in another folder asks first (black-box BB-11): links that open that page in Obsidian by its name alone would open the new one. The four answers: another name, add the folder to those links, keep the name and leave them, cancel. A rename or move no longer adds the folder to such links without that answer, the moved page's own links included.
  Migration: none. No file changes on its own; every v0.7 file is a valid v0.8 file, and a workspace marked `0.7` keeps working as it is.
- **v0.9** (2026-12-26): the app's own hidden files have names that name no app: `.notebook-app/`, `.notebook-root.md`, `.notebook-deleted.json`, `.notebookignore` and temp files `.notebook-*.tmp`. So the app can be called something else without anyone's folder changing. Nothing in a page's text changes.
  Migration: the few notebooks made before the first public version are renamed once, by hand; no public version ever wrote the old names. Every page of v0.8 is a valid page of v0.9.
