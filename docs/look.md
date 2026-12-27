# The look

The window is a desk, lit a little from its top; on it lies the page, a sheet. There is no line between the sidebar and the page. There are three looks, and each person chooses their own in Settings (⌘,): **Raised** (the default since 0.2.0), paper on a lit desk, where cards, photos and subpages stand up from the page ("Raised", below); **Plain**, where a section's colour is in the ink; and **Color**, where every page opens with a head in its section's colour. Light or dark is as macOS has it, until a person chooses one in Settings or ⌘K (`appearance`). The owner chose Plain and Color from pictures (2026-12-22), and Raised after the poster in the README (2026-12-26).

**The three have one set of names and one set of rules.** Plain is what the names are; Raised and Color give some of them other values. A new block, panel or window uses the names below, writes no colour of its own and never asks which look is on: then it is right in all three, light and dark, in any section's colour. `src/look.browser.test.tsx` refuses a stylesheet that does otherwise.

## What we don't do

No design that looks machine-made: cards, tags and little lines everywhere. What has a body stays (the sheet on its desk, depth, the section's colour, large pictures, a title with weight). What fills goes, and a new part doesn't bring it back:

1. **No label over a title or over a group of rows** (a path, "PAGES", "TEXT"): where a thing is and what it is, its place and its shape say. A name a group can't do without is plain small words in `--muted`, never capitals, never a colour.
2. **No line that only parts or decorates**: beside a quote, a callout or a section's pages, under a name, between rows or groups. Room parts things. The divider a person puts on a page is three small dots.
3. **No box in a box**, and no frame around what has a shape already (a picture with its name, a list inside a dialog).
4. **Not one box for everything.** A card is raised, a colour block is flat colour, code is set in, a subpage's card is its page in small. A new kind of thing gets a form that says what it is, or none.
5. **No sign that says nothing**: an icon for "a page" on every card, a chip under every choice, a mark that repeats the one beside it.
6. **No words about what is in sight** ("22 pages searched", a sentence under a picture of the same thing). Words are for what can cost work and for what can't be seen.
7. **The section's colour isn't spent further**: the window's light, the title or its band, links, tasks and bullets, the chosen row, the answer's button. A new part takes none for itself.
8. **Depth stays three**: the sheet on the desk, a card on the sheet, what is over the page. Nothing else is raised and nothing glows; no gradient but the desk's light and Color's band.
   (Raised gives way here, and in 7, on purpose: photos and the open page's row are raised too, code is pressed in, light lies on paper and cards, and a card with a colour is filled with it. It has these and no more.)
9. **Nothing is taken from someone who can't see it**: what still says where one is, is hidden from the eye (as `.page-path` is), not from a screen reader, and a control never goes.

| File | What is in it |
|---|---|
| `src/look.css` | Every colour, size, shadow and font, as variables; the three looks, dark, more contrast, paper; the rule that nothing moves |
| `src/styles.css` | The window: desk, sidebar, sheet, cover, head, notices, dialogs; what a chosen row is |
| `src/page-width.css` | A wide page: what of it is wider, and nothing else |
| `src/paper.css` | The page on paper: what of the app isn't there, and what may not be cut off |
| `src/page.css` | What is written on a page (Crepe's own selectors, so what loads later can override); Crepe's `--crepe-*` mapped onto the names below |
| `src/popups.css` | Menus, lists, small toolbars: one look |
| `src/ui/*.css`, `src/editor/**/*.css` | One part each, with the names below only |

## Adding a part

- **Something over the page** (a panel, a window that asks): `--popup`, no border, `--popup-shadow` (a small one) or `--dialog-shadow` with `--scrim` behind it. Corners 16 px for a dialog, `--radius` for a menu.
- **Something on the page** (a card): `--card-paint` behind it, `border: 1px solid; border-color: var(--card-line)` (apart: it may be one colour or three, for top, sides and bottom, and `border` takes only one), `--card-shadow`, `--radius-block`. Plain has the line in the light and none in the dark, Color a shadow and no line, Raised both; in the dark a card is told by its lighter tone ("In the dark").
- **A ground of its own that can stand in a card** (a small sheet, a plate, a list): add it to the list in `look.css`, "What has a ground of its own in it", or its words are white on it in a filled card; and let it say `color: var(--text)` and `caret-color: var(--text)` itself, which are inherited as colours, not as names. `look.browser.test.tsx`, `IN_CARDS`, has one of each. First ask whether it needs a box at all ("What we don't do", 3 and 4).
- **Something tinted with a colour** (a callout block, a line that came or went): `color-mix(in oklab, <the colour> var(--tint-block), var(--tint-under-block))`, with the `--tint-*` name that fits; never a share or a ground of its own, or it is grey in the dark.
- **Something that tells two alike apart** (`Day (2)`): `.twin-mark`, muted, of ordinary weight.
- **A list with a chosen row**: give that row the class `chosen` (or add its selector to the list in `styles.css`). It is filled as the look has it, and everything in it has the ordinary names with the right values: `--text`, `--muted`, `--danger`, `--hover`, `--focus`. Write nothing about it yourself.
- **Something in the page's head**: just the ordinary names; `.page-header` gives them the head's values.
- **Something that shows a section** (a result, a row): `data-hue` on it with the section's hue or `none`, and a chip with `background: var(--sign)`.
- **A button**: `--button` with a line of `--border`; the answer the app would give: class `primary`.
- **A group of rows** is parted from the next by room (8 px in a menu, 14 in the search). It has a name only where its rows don't say what they are ("To do" under a page's headings): `--muted`, `--size-small`, as written.

## The names

- **Surfaces:** `--desk`, `--lit` (its top), `--window` (both, as a background: the pane's); `--sidebar-bg` the same for the sidebar, which `--through` thins ("Glass"); `--bg` the sheet and `--card`, one plain colour each, for whatever is mixed into them; `--sheet` and `--card-paint`, how the two are painted (whole backgrounds, a gradient in Raised: never in a `color-mix`); `--code-bg`, `--popup`, `--button`. See-through, over any of them: `--panel` a quiet box, `--hover`, `--active`.
- **Ink:** `--text`; `--muted` second text, 4.5 : 1 on every surface; `--faint` icons, boxes and lines that mean something, 3 : 1, never for words; `--border` hairlines that only divide; `--title`.
- **The section's colour:** `--accent` words (links, the path, numbers of a list), `--accent-fill` behind `--on-accent` and for marks (bullets, boxes, the drop line), `--accent-hover`, `--done`, `--focus` the keyboard's ring, `--selection`, `--sign` a section's chip, `--link-line` the line under a link that no colour tells. **Red:** `--danger`, `--danger-fill` with `--on-danger`.
- **Where the looks differ:** `--chosen`, `--on-chosen`, `--chosen-focus`, `--chosen-sign`; `--row`, `--row-shadow` (the open page's row in the sidebar); `--button-fill`, `--on-button-fill` (the filled button); `--title-shadow`, `--photo-shadow`, `--photo-paper`; `--deep-*` (a card filled with its colour), `--on-deep`; `--selected` (the ring around what is selected as a whole: it stands on what the thing stands on), `--drop-edge` (beside the line where a dragged block lands, which goes over anything), `--divider`, `--card-head-mark` and `--card-head-on-mark` (what ⌘F found in a subpage's name); `--task-open`; `--head` and `--head-*` (what is behind the head, its ink, its room); `--card-head` and `--card-head-*` (the same for a subpage's card); `--card-line`, `--card-inset`, `--card-shadow`; `--task`, `--task-corner`, `--half-*` (a task's box); `--lit`, `--desk`, `--size-title`.
- **Notices:** `--warning-bg/-border` (it can cost work), `--error-bg/-border`; a hint is `--panel`. **Code:** `--code-comment/keyword/string/number/name/type`. **Callout blocks:** `--craft-color-blue/green/amber/red/purple/gray`, whole, the same in every look; its marks have some of the text's in it (`--callout-ink`, `--tint-ink`). The Obsidian snippet has the light ones (`palette.test.ts`). **A colour as a surface:** `--tint-block`, `--tint-card`, `--tint-edge` (a coloured card's line), `--tint-came`, `--tint-went` say how much of the colour, and `--tint-under-block`, `--tint-under-card`, `--tint-under-edge` what it is mixed into. **Found:** `--mark` what matches (and `==highlight==`), `--found` with `--on-found` the match ⌘F or the search is at.
- **Type:** `--font`, `--font-code`; `--size-text` (16 px, line `--line-text`) and what follows it: `--size-title` 38 (Color 40), `--size-heading-1/2/3` 28, 21, 17. The window: `--size-ui` 13, `--size-small` 12, `--size-dialog-title` 17, `--size-search` 17. A person enlarges a page with ⌘+ (`ui/useTextSize.ts` sets `--size-text` alone, 13 to 24 px; the window's sizes stay): on the page, size things in `em`.
- **Room:** `--column` 640, `--page-left`, `--page-right`, `--around` and `--above` (the desk around the sheet), `--sidebar`, `--radius` 12 (menus, notices), `--radius-small` 7, `--radius-block` 12 (what stands on the page: 16 in Raised; code and a subpage's card are 2 px rounder), `--radius-sheet` 22 (28 in Raised). Everything on the page starts at `--page-left`; a block's handle lives in it.

## A section's colour

A section is a row at the sidebar's top level. Its colour is the one its icon has most of, as one of nine hues (`src/lib/iconHue.ts`); without an icon, with a grey one or a picture: none. Nothing is stored: it stays when pages are reordered or renamed, and changes with the icon. `data-hue` on `<html>` is the open page's section's; every row of the sidebar's top level has its own.

- **How much of it Plain carries is one number:** `--carries` in `look.css`, first block. At 0 Plain is one tone everywhere, chips too; at 0.5 the colours are half as strong. The tests hold at 0 as well.
- **No colour** is graphite with a trace of blue, and has to look finished: most sections have no icon. A link then has a line under it.
- Colours are made with OKLCH from `--hue` and `--strength`, so the same steps of lightness hold in every hue. Where the look without a colour needs another lightness, `--shows` (1 or 0) says which it is.
- An element with a `data-look` of its own has all the names of that look: the pictures in Settings are drawn that way.

## Raised

Paper on a desk that light falls on through blinds: the idea of the app's name (relief) and of its poster. What it adds to the names, and why each is as it is:

- **The light** (`--beams`) is one still picture as wide as the window. The sidebar and the pane each paint their own part of it (macOS's glass needs them apart), so it runs on across the edge between them; the pane's is laid from the right and from the border's edge, or a scroll bar would move it. It comes in under a strip of `--lit` (`--beams-in`), which the title bar has too, so nothing is cut off at the window's top. Where the wallpaper or macOS's glass shows in the sidebar, there is none of it there. Nothing about it is `fixed`, blurred or redrawn while a page is scrolled.
- **The sheet** is lit at its top only (640 px, and the light is painted there alone), and `--bg` from there on, however long the page is: what is mixed into `--bg` is right wherever it stands.
- **Raised:** cards, subpages, link cards, photos, the open page's row; each with one soft shadow that falls from it. A card that is darker than white (filled, or in the dark) has its upper edge lit. The edges are the border's own colours (`--card-line`: top, sides, bottom), never lines in a shadow: each of those is painted as a shape of its own with every part of a page that comes into sight ("What it costs"). Code is deeper than the page by its tone. Nothing else.
- **A card with a colour is that colour** (`--deep-*`), lit from its upper left corner, the same in the dark, and read in white. Every point of each of the six holds white at 4.5 : 1, and that is what sets how light they can be: amber is burnt, and red begins at a deep orange. Red runs as the app's icon does: amber, red, violet. Colour blocks stay flat and pale: they are for reading, a card is for seeing.
- **On a filled card** every ink name is white or a veil of dark (the ring of what is selected in it, a divider, what ⌘F found: these too), set in `look.css` for the card alone. What has a ground of its own in it (a card without a colour, a colour block, a subpage, code, a link card, a plate with buttons) gets the page's inks back (`--ink-*`), and the highlighter is a whole yellow with dark words.
- **Colour is on what one touches**: a tick, a bullet, the keyboard's ring, one red in every section. A section's own colour is its chip and a trace in links, which have a line under them always. The filled button is ink, not red: red would say that the answer deletes something.
- **More contrast** (macOS) takes the light, the shadows and the filled cards away and draws edges, as in the other two. **On paper** it is Plain.

`look.browser.test.tsx` measures what WebKit painted on a card of each colour, low and tall (`painted`), and every word of what can stand in one.

## In the dark

The same names; what differs from the light, and why (coloured blocks with outlines looked muddy):

- **A colour is itself, deep.** Mixed thin into a dark page a colour goes grey, and the page's own tone made every block brown in a red section. In the dark a block takes a third of its colour (`--tint-block` 34 %, a card 26 %) into a deep tone that has no colour (`--tint-under-block`), so blue is the same blue in every section, and amber is gold, not mud. How much: as much as keeps `--muted` words 4.5 : 1 on the lightest of them (amber).
- **No edge around a box.** A card with a colour has no line (`--tint-edge` is the card's own tone there), and one without has none either (`--card-line`): it is lighter than the page, which tells it. Color raises a card by its shade alone, without the light line around it. More contrast (macOS) brings every edge back.
- **Color's chosen row is filled deep and read in white**, as the page's head is. (The pale tone that marks have in the dark was chalk as a fill.)
- What came and what went in a change (`--tint-came`, `--tint-went`) follow the first rule, in the window of proposals and in a page's earlier versions alike.
- Left as it was, on purpose: the sheet's thin light edge (the desk's top is as dark as the sheet in Plain, so the edge is what parts them), a table's frame and rules (they are the table), the filled answer's button, the highlighter's yellow.

`look.browser.test.tsx`, "Callout blocks in the dark", holds the first two. (Raised lights a card's upper edge in the dark too, and fills one that has a colour.)

## Glass

Behind the sidebar, and behind the part of the title bar over it, stands one of three (Settings, "Behind the sidebar"; `src-tauri/src/glass.rs`, `Kind`): **the window's colour** (the default), **the wallpaper, softened** (still glass, below) or **macOS's own glass**, which costs (the rest of this section).

**Still glass** (`src-tauri/src/wallpaper.rs`, 2026-12-24) is the other way round: the window and the web view stay opaque, so macOS has nothing to draw again. The picture on the desktop is read once (macOS tells every app its path, and no permission is asked), made an eighth of the display's size, blurred by 44 points, brought near to the window's lightness with its colours a little stronger, and laid as an ordinary background of the sidebar where the desktop has it (`data-still`, `--still-picture`, `--still-at`), half of the sidebar's paint over it, with a light edge. Made again only when the wallpaper, light or dark or the display is another one (looked at when the person comes back, and when macOS tells of another display or Space: it tells nobody of another wallpaper); moved once the window has stood still for 0.15 s. No `backdrop-filter`, no layer of its own in the page.

- It shows the wallpaper and never a window that is between: what real glass has over it.
- A wallpaper that moves, one of the system's that changes with the hours, a folder that can't be read: no picture, the window's colour.
- "Reduce transparency" turns it off; Low Power Mode and full screen don't (there is nothing to save).
- **What it costs** (2026-12-24, the release build in its real window, two rounds, in front with nothing done): nothing on the graphics chip (the app and WindowServer together 0.7 and 2.5 %, against 2.2 and 2.5 % with the window's colour and 33 % with macOS's glass), and 1.3 and 0.6 points of a core in the app. The limit is 1 point, so it isn't clearly met, and the window's colour stays the default. Typing costs the same. Other programs kept the chip about 30 % busy meanwhile, so its whole use says nothing here.
- The bright line down the sidebar's edge in those pictures is that build's: it was compiled at 23:57 on 23 December, before the dark look got an edge of its own (`--glass-edge`, `87f9491`). Now it is 48 on 25, as quiet as macOS's.
- What is read on it holds 4.5 : 1 at the lightest, the darkest and the strongest colours `softened` can give (`look.browser.test.tsx`, "see-through").

macOS's own glass (`NSGlassEffectView`, macOS 26 and later) behind the sidebar and behind the part of the title bar over it; never behind the sheet, the desk around it or the rest of the bar. **It is an option** (Settings, "Behind the sidebar"), **off unless a person turns it on**, because of what it costs: at idle it took about a quarter of the graphics chip more than the painted sidebar, against a limit of 2 points (the table below).

- **How** (`src-tauri/src/glass.rs`): one glass view under the web view, as wide as the sidebar, as tall as the window. Glass shows what is behind a window only in a window that isn't opaque, and under the title bar only when the content reaches up there; so while it shows, the window isn't opaque, its content has the whole window, the web view keeps its place under the bar, and a box in `--lit` fills the bar's part over the page. All of that is taken back when it goes off.
- **Off by itself, and back when that ends:** the sidebar hidden or over the page in a narrow window (nothing is glass then and the window is opaque again), full screen, Low Power Mode, "Reduce transparency". Rust hears of these from macOS and tells the page (`relievo://glass`).
- **The page's side** (`ui/useGlass.ts`): it tells Rust the person's choice and the sidebar's width, and while glass shows `<html>` has `data-glass`: `--through` is 0.2 and `<html>` paints nothing. `--through` thins `--sidebar-bg`, which `.sidebar` paints itself; the pane paints `--window`, always whole, and `.app` paints nothing.
- What is read on it is stronger by as much: `.sidebar` and `.page-nav` have `--muted-through` for `--muted`, the sidebar's chosen row `--on-chosen-through`, and a section's chip is darker by `--sign-through`. The test "see-through" holds 4.5 : 1 and 3 : 1 at 0.2 with white and with black behind, in every look, light and dark.
- The window's colour reaches Rust by its name (`--lit`, `ui/useWindowColour.ts`, `window_colour`), since `<html>` paints nothing under glass.

**What it costs** (the release build in its real window on a Mac with an Apple chip, macOS 27.3, 2026-12-23, glass off and on by turns, both looks, a still picture in a plain window behind the app's; `node test/perf/weight.mjs <app> --glass off,on --behind <picture> --parts front,typing,video,scroll`):

| | the graphics chip, all programs | WindowServer on the chip | WindowServer, of a core | the app and its web processes |
| --- | --- | --- | --- | --- |
| idle in front, glass off | 12 to 14 % | 5 to 6 % | 35 to 41 % | as without glass |
| idle in front, glass on | 39 % | 32 to 33 % | 41 to 42 % | the same, within a point |
| typing, scrolling, a video behind: glass on over off | 25 to 32 points more | 26 to 28 points more | 1 to 5 points more | the same |

- **The limit** is 2 points of graphics and 1 of processor at idle. Glass is over it more than ten times, so it isn't the default.
- **It isn't the glass that costs, but a window that lets the desktop through.** macOS draws such a window again with every picture the screen gets, whatever moves and wherever; on this Mac something always moves (WindowServer was at 35 to 50 % of a core before any window of ours opened). The same window made see-through with no effect in it cost four fifths of what glass does, and macOS's older sidebar material nearly as much (a prototype). In an opaque window glass shows the window's own colour and nothing of the desktop: there is no cheap arrangement with a public API.
- **The app itself does nothing for glass**: its own processes cost the same with it and without, idle, typing and scrolling. What it costs is macOS's drawing (WindowServer). Behind another window, and hidden, weren't measured with glass on.
- **Opened ten times, resized, the sidebar hidden and shown, full screen and back:** no crash.

## Rules

- What is read keeps 4.5 : 1 and what is recognised 3 : 1: in every look, light and dark, all nine hues and none, on the surface it stands on, the brightest spot of a gradient too.
- Nothing blurs, filters or moves while it is looked at (for the graphics chip's sake); macOS's glass is there only for who turns it on ("Glass"). Depth is three fixed shadows: the sheet's, a card's, a popup's.
- One filled button in a notice or a dialog, the answer the app would give. Of hints and questions, one at a time under the title; what is about edits never waits.
- A focused control has a ring (`--focus`; it goes while the mouse is used, `ui/useFocusRing.ts`). A menu's rows are 30 px.
- **900 px and less:** the sheet has 8 px of desk around it. **700 px and less** (`src/ui/useSidebar.ts`, the only place that knows the number): the page has the whole window, and the sidebar comes over it when asked for.
- Back, Forward and the sidebar's button stay where they are while the page scrolls: beside the sheet where the pane has room for them (1004 px; `--beside`), else on a strip of the desk above it (44 px), which the sheet goes under.
- **A page is normal or wide** (Settings, ⌘K; `src/page-width.css`). On a wide one the sheet takes the window, up to 1200 px of page. It has two right edges and no more: the text's, a line of 720 px, and the sheet's, where columns, cards of subpages, a table that asks for more than a line of text has, and a grid of four photos or more end. At 900 px and less, and on paper, there is no difference.
- **The cover** (`cover:`) is the top of the sheet, 5 : 2, its room there before the picture; one that can't be shown leaves nothing. Nothing stands over the title; the icon is before it, and the title's second line goes under the icon. Where the page is, the sidebar's chosen row and the section's colour say (a screen reader has `.page-path`).
- **A subpage's card is its page in small**: its name as the title is in that look (Color: on a band, `--card-head`), one line; under it the page's first lines, small, or the page's cover where it has one of the notebook's own (92 px, from edge to edge; one on the web isn't fetched for a card). The page's own icon is before the name, and a page without one has none. One with nothing on it is only its name, in a low card. The lines are whole words, as many rows as the card has (three beside another, two across), and its height is theirs; its own name isn't said again, a list stands in one line (`a · b`), a table is what its columns are called. Two in a row at the page's top level while the text's column has 600 px (whatever the window), the last of an odd number across it: small ones in rows, a wide one now and then. The handle of the second one is right of it.
- The sidebar shows names and each section's chip, no icons (`--icons-in-list` brings them back), and no line beside a section's pages: they stand further in. Its arrow is about 12 px tall in a 16 px icon, always there and as dark as the names, its line as thick as their letters (1.5) and its point round.
- The window's title bar has the colour of the desk's top (`ui/useWindowColour.ts`) and keeps its place and its buttons.
- "…" only on what asks something first.
- **Names**: the menu bar and ⌘K as macOS has them (`Clean Up Unused Images…`); in the window only the first word has a capital (`Photo grid`, `Earlier versions…`), also where a part of Crepe's brings its own.
- More contrast (macOS): words and lines darker, an edge around everything. Less transparency: no shade under a dialog (`data-solid`, asked of macOS in Rust: WebKit doesn't tell the page).
- **On paper** (`paper.css`) it is light, dark ink on white, and only the document: nothing that can be clicked, no hint, no handle; closed blocks are open; what would scroll sideways is broken into lines. Tints and bullets are printed (`print-color-adjust`). Color's head is its title over a line in the section's colour (`--head-rule`). A new button, hint or small window hides itself there. What is copied carries no colours (`ui/usePlainCopy.ts`).
- **What the app says to who is writing** ("Title", Properties) is not on the page while nobody is at it. `Saved` stands over the title's right end, and the title has its whole line, none of its words alone on the last one (`text-wrap: balance`).
- **Edges line up**: every table, grid, block and picture ends where the text does (on a wide page: there or at the sheet's edge), what stands in a grid too. A photo taller than wide is no taller than the window. A table's columns are by what is in them, dates, prices and names on one line (`editor/tableLook.ts`); one with nothing in it yet has a line at its sides. A photo grid's rows are all as wide as the text, by the photos' own proportions (`lib/photoRows.ts`), the same on paper.
- callout blocks are drawn by their own files (`src/editor/callouts/*.css`) with the names above, their menu by `popups.css`. Columns stand side by side while the editor has 560 px; under a heading they keep 18 px from it when they start with headings of their own.

`src/look.browser.test.tsx` checks all of this from what WebKit computed; `src/ui/looks.browser.test.tsx` how a look is chosen, where a hue comes from, and the cover.

## What it costs

A release build in its real window on a Mac with an Apple chip, macOS 27.3, 2026-12-23, in Plain and in Color (they cost the same), on 40 pages and on 5,000: `node test/perf/weight.mjs <Relievo.app>`. A new look, and macOS's glass, are compared with these, best by turns with the build before them: the same build gave a start of 0.8 s and of 1.1 s an hour apart.

| | processor, % of one core | graphics, % of its time | whose it is |
| --- | --- | --- | --- |
| in front, no caret | 0.2 | 0 | |
| in front, the caret in the page | 2.5 to 3.3 | 0.4 | WebKit's fading caret: a bare web view with one has 1.3 to 1.5 %, and more instructions (42 against 35 million a second) |
| behind another window | 0.1 | 0 | |
| hidden | 0.1 | 0 | |
| typing, 9 letters a second | 14 | 0.6 | the page's thread is at work 7 % of the time, a third of it in our code: the letter, and the recovery copy after each (8 KB flushed to disk) |
| scrolling a page of 24 pictures | 14 to 18 | 0.4 | WebKit's scrolling; ours is under 1 % |

**Raised against Plain** (0.2.0, 2026-12-26, by turns, the same build; `--looks raised,plain --scroll Raised,Pictures --appearance light`): in front, typing, and scrolling a page of 24 pictures: the same, within a point of a core. Scrolling a page made to be dense (24 parts, each a coloured card with four tasks, three photos, two subpages, a card and code): in the light 34.0 % of a core against 34.4, in the dark 35.7 against 35.1; 1.8 % of the graphics chip against 1.5; 4 % more instructions. (Means of two and four runs; one run of the same build differs from the next by up to 5 points of a core, its instructions by 1 %.) All of it is WebKit painting cards that come into sight. With one part switched off at a time: the light on the desk and the light on cards and sheet cost nothing; a soft shadow costs a little; **a sharp line drawn as a shadow (an inset edge, a ring) costs the most**, since each is a rounded shape of its own; the same line as the box's border is far cheaper, and one colour all round is the cheapest. A new raised thing: one soft shadow, edges by `border`.

- **Memory:** 0.22 GB after the start (0.27 with 5,000 pages), 0.19 (0.23) three minutes later behind other windows; about 0.25 GB more while a caret is in the page, which WebKit's graphics process takes for a bare web view too; 0.28 to 0.35 with 24 large pictures.
- **To the first page that can be used,** by turns, twelve starts each: 1.09 s before and 1.00 after the title bar's colour stopped being read from a canvas with 40 pages (the ranges overlap), 1.19 and 0.83 with 5,000. About 0.3 s of it is before the page is asked for, and 0.4 s WebKit's graphics process starting.
- **To disk** while nobody touches it: nothing. **The app:** 7.3 MB, of it 4.7 the page (it was 7.8).
