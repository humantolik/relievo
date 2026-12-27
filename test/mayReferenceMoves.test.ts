// The planner's pre-filter (night run 2026-11-24, gap check item 6): a rename
// or move parses only pages that can name what moves. A page it skips must be
// one rewritePage would have left alone, so here, for every page of the link
// fixtures and of pages written in every way a link can name a page, and for
// every rename and move of every page and folder: whenever rewritePage changes
// a page or reports a reference it can't update, mayReferenceMoves said true.
import { describe, expect, test } from "vitest";
import { indexOfPaths } from "../src/lib/linkResolver.ts";
import { mayReferenceMoves, movesForPage, planMoves, rewritePage, type Move } from "../src/lib/linkRewrite.ts";
import { LINK_WORKSPACE } from "./linkWorkspace.ts";

/** The same pages named every way a link can: encoded, escaped, by character
 * references, in other letter cases and Unicode forms, in HTML, in
 * frontmatter, by a page inside a folder alone. */
const WRITTEN_EVERY_WAY: Record<string, string> = {
  "Café notes.md": "café\n",
  "Café notes/Inner.md": "inner\n",
  "R&D.md": "rd\n",
  "Links/Encoded.md": "[x](../Caf%C3%A9%20notes.md) [y](../R%26D.md) [z](../R&amp;D.md)\n",
  "Links/References.md": "[x](../Caf&#233; notes.md) [y](<../R&#38;D.md>)\n",
  "Links/Case.md": "[[café NOTES]] and [[r&d]] and [[CAFÉ NOTES/inner]]\n",
  "Links/Nfd.md": "[[Café notes]] and [x](../Cafe%CC%81%20notes.md)\n",
  "Links/Html.md": '<a href="../Caf%C3%A9%20notes.md">x</a> <img src="../Caf&eacute; notes/Inner.md">\n',
  "Links/Front.md": '---\nup: "[[Café notes]]"\ncover: "../Café notes/pic.png"\n---\nbody\n',
  "Links/Inside.md": "[[Inner]] only\n",
  "Links/Escaped.md": "\\[not a link\\] but [x](../Caf\\u00e9.md) and [[Café notes#Goals|alias]]\n",
  "Links/Unrelated.md": "[x](../Other.md) [[Elsewhere]]\n",
  // From the review of 2026-11-24: YAML's own quoting, and names a decoding
  // would change.
  "Bob's notes.md": "bob\n",
  "Проект.md": "проект\n",
  "Discount %50 off.md": "sale\n",
  "R&amp;D.md": "a name with an entity in it\n",
  "a\\_b.md": "a backslash in the name\n",
  "Links/Single quoted.md": "---\nup: '[[Bob''s notes]]'\nlist:\n  - '[[Bob''s notes]]'\n---\nbody\n",
  "Links/Escaped yaml.md": '---\nup: "[[\\u041f\\u0440\\u043e\\u0435\\u043a\\u0442]]"\n---\nbody\n',
  "Links/Folded.md": "---\nup: \"[[Bob's\n  notes]]\"\nalso: '[[Bob''s\n  notes]]'\n---\nbody\n",
  "Links/Percent.md": "[d](../Discount%20%2550%20off.md) [r](../R%26amp;D.md) [a](../a%5C_b.md)\n",
  // From the review of combined (2026-12-01): every other YAML escape.
  "Tab\tname.md": "a tab in the name\n",
  "Links/Yaml escapes.md": '---\nup: "[[Bob\'s\\ notes]]"\ntab: "[[Tab\\tname]]"\nlong: "[[Bob\'s \\\n  notes]]"\n---\nbody\n',
  "Other.md": "other\n",
  "Elsewhere.md": "elsewhere\n",
};

function check(files: Record<string, string>) {
  const index = indexOfPaths(Object.keys(files));
  const pages = Object.keys(files).filter((p) => /\.md$/i.test(p));
  const plans: { name: string; moves: Move[] }[] = [];
  for (const page of pages) {
    const stem = page.slice(0, -3);
    plans.push({ name: `rename ${page}`, moves: movesForPage(index, page, `${stem} renamed.md`) });
    plans.push({ name: `move ${page} to the top`, moves: movesForPage(index, page, page.split("/").pop()!) });
    plans.push({ name: `move ${page} deeper`, moves: movesForPage(index, page, `Deep/Er/${page}`) });
  }
  for (const folder of new Set(pages.map((p) => p.split("/").slice(0, -1).join("/")).filter(Boolean))) {
    plans.push({ name: `move folder ${folder}`, moves: [{ from: folder, to: `Moved/${folder}` }] });
  }
  const misses: string[] = [];
  let skipped = 0;
  for (const { name, moves } of plans) {
    const plan = planMoves(index, moves);
    for (const page of pages) {
      const text = files[page];
      const rewritten = rewritePage(text, page, plan);
      const changes = rewritten.text !== text || rewritten.notUpdated.length > 0;
      const may = mayReferenceMoves(text, page, plan);
      if (!may) skipped++;
      if (changes && !may) misses.push(`${name}: ${page}`);
    }
  }
  return { misses, skipped, checked: plans.length * pages.length };
}

describe("a page the pre-filter skips is one a rename or move leaves alone", () => {
  test("the link fixtures", () => {
    const { misses, skipped, checked } = check(LINK_WORKSPACE);
    expect(misses).toEqual([]);
    // It does skip pages, or it would be no filter at all.
    expect(skipped).toBeGreaterThan(checked / 10);
  });

  test("pages that name the moved ones every way a link can", () => {
    const { misses, skipped } = check(WRITTEN_EVERY_WAY);
    expect(misses).toEqual([]);
    expect(skipped).toBeGreaterThan(0);
  });
});
