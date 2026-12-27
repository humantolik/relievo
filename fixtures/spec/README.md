# Spec examples for the round-trip test

Markdown nobody here wrote, run through "open, save, compare" and "open,
type, save, compare" by
`src/editor/specRoundTrip.browser.test.ts` (gap check 2026-11-17, item 8;
night run 2026-11-24, step 4).

- `commonmark-0.31.2.json`: every example of the CommonMark Spec 0.31.2
  (https://spec.commonmark.org/0.31.2/spec.json), its `example`, `section` and
  `markdown` only.
- `gfm-extensions.json`: the examples of GitHub Flavored Markdown's
  extensions (tables, strikethrough, autolinks, task lists, tag filter) from
  `test/spec.txt` of https://github.com/github/cmark-gfm, numbered in file order.
- `known-failures.json`: the examples a save changes the meaning of today,
  each with what changes; the test expects them to fail, and says so when one
  starts passing (then take it off the list).
- `known-failures-typed.json`: the same for the second pass, where a token is
  typed at the end of the page (`end`) or of its first block (`first`) before
  the save (black-box BB-03 to BB-10: an edit writes the block again). What
  is listed includes the token.
- Each entry has the SHA-256 of what is written, so a listed file must be
  written exactly that way. `VITE_RECORD_KNOWN_FAILURES=1 vitest run
  src/editor/specRoundTrip.browser.test.ts` writes both lists again from what
  the app does now; read the diff before committing it.

Both specs are by John MacFarlane (and GitHub for the GFM extensions) and are
licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/);
these files are excerpts used as test data under that license.

The Obsidian Help vault has no license, so it isn't copied here:
`pnpm test:roundtrip-obsidian-help` downloads it into `.cache/` (ignored by
git) and runs the same check on it.
