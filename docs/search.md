# Search: how it finds things, and why this way

Quick open and full-text search (PLAN, Phase 7). Written before building, 2026-12-22. The rules both sides follow (what counts as a word) are one table, `test/contract/search-text.json`.

**Measured first** (optimised Rust, 5,000 generated Ukrainian and English pages, 27 MB, load average 42, files already in the system's cache):

| Step | Time |
|---|---|
| Look at every file (list the folders, size and times of each) | 30–47 ms |
| Read and fold every page, 4 threads | 94–171 ms |
| Look for one word in all the folded text in memory, 1 thread | 2–12 ms |

**1. Read every page on every key.** Simplest, and never out of date, but 130–220 ms a key at best, and far more when the system hasn't the files at hand.

**2. An index in TypeScript.** 27 MB of text would cross the bridge as JSON, stay in the window's memory, and be searched on the thread that draws and types.

**3. The text in Rust's memory, checked against the disk on every search.** Chosen.
- Rust keeps each page's folded text (lower case, without accents) and the stamp the file had when it was read: size, both times, file number, as the sidebar's listing does. Each search looks at every file first and reads again only those whose stamp changed, so anyone's edit of a moment ago is found, and a deleted page isn't.
- The line shown is read from the disk for that answer, and dropped if it doesn't hold the words any more.
- No word index: going through all the text takes a few milliseconds.
- Kept in memory only. PLAN said a cache in `.notebook-app/`, but that is inside the notebook, and iCloud would sync it. Everything is read once per start, in the background after the sidebar is drawn.
- The cost: memory about the size of the notebook's text.

**Callout blocks.** A block's marker (`[!card|blue]+`) is no text of the page, so neither its kind nor its colour is found. ⌘F opens a closed block while the match it is at is in it and closes it again after; a search result opens the blocks it is in and leaves them open. Neither writes anything.

**Names stay in TypeScript**, over the sidebar's listing: the rules for a page's title (`title:`, FORMAT "File names") live there, and names show without waiting for the disk.

**Which pages.** The same walk that lists the sidebar, so the two can't differ: no hidden entries, no `.trash/`, nothing in `_assets/`, nothing `.notebookignore` keeps the app out of (a folder's inside, a file a line names), no link that leads out of the notebook. Pages only in iCloud aren't opened (that would download them); they and pages or folders that can't be read are counted, and the panel says how many.

**As built** (`search_speed` in `search.rs`, optimised, load average 23): a search in the text of 5,000 pages takes 25–36 ms whatever is typed (worst 63), of 10,000 about 60–90. In the window (WebKit, 5,000 pages): the panel 14 ms after ⌘K, names 18 ms after a key, the text about 60 (with the search itself played as 35 ms). Memory grows by 34 MB for 26 MB of text. The sidebar's listing takes as long as before, and the app shows it sooner. Typing in the page is as quick with ⌘F open as without it, up to 200 KB (24 ms a key either way).

## Saying what one means (branch `find`, 2026-12-22)

The aim: find anything on the first try, by saying what one means. The search box takes, mixed freely, in Ukrainian and in English:

| Typed | Finds |
|---|---|
| `змінене вчора`, `created last week`, `за останні 3 дні`, `змінені в листопаді` | pages by the date of their file |
| `з відкритими задачами`, `with photos`, `з таблицею` | pages that have it, each with the line that shows it |
| `у Клієнтах`, `in Projects`, `Клієнти/`, `клієнти/кульб/меню` | what is in a page or folder; alone, a list of it in the sidebar's order, and Tab or → goes deeper |
| `з посиланням на Бриф`, `links to Brief` | pages that link there, by the app's own link resolver |
| `"добрий ранок"` | the words next to each other, whole, over formatting |
| `нова сторінка Кошторис`, `темний вигляд`, `dark mode`, `кошик` | what the app can do |

**How it is read** (`src/lib/searchQuery.ts`; 270 phrases in `test/contract/search-queries.json`, a third of them things that must stay ordinary words). Only TypeScript reads a query; Rust is given what it means. Four rules:
1. Every word typed is in a condition the panel shows, or is looked for. None is dropped. 20,000 random mixes of the table's words are held to it.
2. An everyday word is a condition only where it can hardly be anything else. "Вчора" and "last week" always. A month, a day, a year or a weekday after "changed" or "created", or (but for a weekday) when no other words are asked for: `зустріч у листопаді` is about a meeting. "На сьогодні" and "for this week" never.
3. What can't be asked for stays words, whole: `without photos`, `не у Клієнтах`, `with photos or tables`. Read without its "not" it would find the opposite. (`Вчора або сьогодні`, `у Клієнтах або у Рецептах` and `не змінені цього тижня` can.)
4. A folder or page is a condition only if the notebook has it. Its name may stand in any case (`у книзі`, `у Києві`, `у списку`: `src/lib/nounForms.ts`, endings and the few letters that change before them, no dictionary), and has to be whole, unless "папка" or "folder" is said.

Then the same words are looked for as words, in the same call: a page called "Вчорашні справи" comes first, and one that says "вчора" last. So a wrong reading costs a glance, not the page. A command comes after what the text has, unless its name is typed whole and in more words than one: `прибрати` may be about a kitchen.

**The panel shows the reading** under the field. The field is all there is: × (or ⌥⌫ after its words) takes a condition's words out of it; quotes make words of them.

**When nothing has the words as typed,** in this order, and it says so: what the other keyboard layout would have typed; other forms of the words, without the small ones (`де я писав про вивіску` finds `вивіска`); the middle of a word (`балка` in `порибалка`), then a slip of a letter, each only for a word that no page begins with. A slip is in one half of a word, so the pages are looked through for the other half: no word index, and no time to speak of.

**When no page answers all of it,** that is said, and under it is what comes closest (`Instead` in `src/lib/searchPlan.ts`): first the pages that have all of it as words, then what is found without a part of it, under a heading that says what was left out. `Сьогодні зателефонувати Марії` is about a call more often than about a file changed today: with nothing changed today that says it, the page that says "зателефонувати Марії" is the first row. Of several conditions one goes at a time, a date before a place; then the words as they are, in other forms, with a slip; then the conditions without the words. For a date alone it is the pages changed last. Only what is nowhere, with or without the conditions, finds nothing. All of it is asked in the same call, and looked for only when it is needed: 22–26 ms with 5,000 pages, as any search.

**What a date means.** "Changed yesterday" is: the file's last change was yesterday. A page changed yesterday and again today isn't found, and copying, unpacking, syncing, an agent or a rename (it rewrites the pages that link there) all count, so the panel says "last changed", with the days, and why below it. "Created" is when the file was made, or was written if that is earlier. Edits that aren't saved are a change of now. Weeks begin on Monday. **For `history`:** `Kept::changed_at` in `search.rs` is the one place that says when a page changed; the page's versions know every time the person wrote, and could answer first.

**With nothing typed** the page before this one comes first, so ⌘K and Enter go back and forth between two pages, also after a restart; then the pages used most, then the recent ones. Use also decides between equal names: how often, weighed by how long ago (`src/lib/usedPages.ts`). Counted on this Mac, in the app's own data folder.

### From whom

Read: Strata Files at `dac4b32` (MIT, github.com/cristipufu/strata-files; its notice: `docs/licenses/strata-files.txt`). It is written in Swift: the ideas are its, the code is ours but for the weights of its frecency.

| Question | Its answer | What we do differently |
|---|---|---|
| How is a sentence split into conditions and words? | Passes, the surest first, each blanking what it understood; the rest are words (`QueryInterpreter.swift:251`) | Matched word by word, so that Ukrainian forms and the notebook's own names fit in; "files", "show me" and "than" (`:598`) aren't dropped, but belong to the condition beside them or are looked for |
| When is a word no condition? | "May" and "march" need a preposition, a day or a year (`:431`); and what is typed is always looked for as a name too, first (`NaturalQuery.swift:137`) | "In November" beside other words is words: a note is about November more often than a file is; the words are looked for in the text as well |
| How does it rank? | Where in the name it is, with a push for what is used often (`Fuzzy.swift`, `Frecency.swift`) | Our order of names stays; use only decides between equal ones |

Its tests' phrases are in our table, with what differs on purpose. `acme-web/` that lists a folder, the reading shown as a line, commands in the same box: also from it.

Also: Bear's `@today`, `@todo`, `@images` and Obsidian's `task-todo:`, `path:` gave the list of what is worth asking; both take operators to be learned, which is what plain words avoid. Obsidian's "Explain search term" and the tokens in Apple's search fields: showing the reading, and a piece that goes in one go. Raycast: use as the last thing that decides an order. Things: one box that finds and goes places.

### Later, and how it would fit

- **A saved search in the sidebar that stays live:** what is typed is all there is to keep (`planSearch` of it, on each listing); "yesterday" is worked out anew each time. Where it is kept is FORMAT's to say.
- **Searching from other programs:** `Ask` in `search.rs` is all a caller sends, and the cache is Rust's. Reading a phrase is in TypeScript: the connector (branch `connector`, TypeScript too) could run it as it is, a menu-bar search would ask the window.

### As built

`search_speed`, 5,000 pages and 26 MB as above, the search before (`631a945`) and this one run in turn on a busy Mac (load 15; when it was quiet, 21–26 ms before):

| | Before | Now |
|---|---|---|
| Words, as before | 26–34 ms | 26–34 ms |
| Conditions, with the words themselves looked for too | | 26–32 ms |
| Nothing as typed: the middle of a word, a slip, or nothing after all | 26–28 ms | 29–38 ms |
| Reading every page, once after the start | 112 ms | 123 ms |
| Memory after it | 45 MB | 48 MB |

In the window (WebKit, 5,000 pages): 21 ms from a key to what it draws, before and now; the panel opens in 16. "Links to" a page that everything links to is the slow one: with 2,000 pages that all link there the answer takes about 4 s on a busy Mac, but the window is never kept longer than 28 ms at a time, so typing goes on (it was one block of 2 s before the review); what is typed after it, within five seconds, uses what was found.


