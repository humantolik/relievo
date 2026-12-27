// A short round of the attack on saving (attack.ts) in every test run: the same
// pages and edits each time, picked by a seed. What it finds is a fault that came in
// since. The long one, with new seeds, is `node test/attackSave/full.mjs`.

import { afterAll, beforeAll, expect, test } from "vitest";
import { Attack } from "./attack";
import { corpus, random, VARIANTS } from "./corpus";
import type { Mode } from "./edits";

const SEED = 20261222;
/** Short pages: what makes a run slow is opening them. */
const pages = corpus(120, SEED).filter(({ text }) => text.length < 1200);
const blocks = pages.filter(({ id }) => id.startsWith("craft/") || id.startsWith("fixtures/blocks/callout-"));

let attack: Attack;
beforeAll(async () => {
  attack = await Attack.start();
});
afterAll(() => attack.stop());

test.each([
  ["any edits", "random", 34],
  ["one plain edit", "simple", 10],
  ["a sign at the edge of a line", "special", 14],
  ["cards, toggles, columns and photo grids", "random", 24],
] as [string, Mode, number][])("%s, saved and opened again", async (what, mode, runs) => {
  const from = what.startsWith("cards") ? blocks : pages;
  const rnd = random(SEED + runs);
  const faults: string[] = [];
  for (let run = 0; run < runs; run++) {
    const [page, variant, seed] = [from[rnd(from.length)], VARIANTS[run % 3 === 0 ? rnd(VARIANTS.length) : 0], rnd(2 ** 31)];
    const found = await attack.run({ page, variant, seed, mode });
    faults.push(...found.faults.map(({ check, detail, edits }) => `${check} in ${page.id} (${variant}) after ${JSON.stringify(edits)}: ${detail}`));
  }
  expect(faults).toEqual([]);
}, 60_000);

// (`full.mjs folder=<notes>` does this with any folder.)
test("one word typed into pages from elsewhere changes nothing outside the block it is in", async () => {
  const foreign = corpus(0, SEED).filter(({ id }) => id.startsWith("fixtures/foreign/"));
  const elsewhere: string[] = [];
  for (let i = 0; i < foreign.length; i += 3) {
    const changed = await attack.word(foreign[i].text, ((i / 3) % 3) as 0 | 1 | 2);
    if (changed?.place === "elsewhere") elsewhere.push(`${foreign[i].id}: ${changed.detail}`);
  }
  expect(foreign.length).toBeGreaterThan(40);
  expect(elsewhere).toEqual([]);
}, 60_000);

test("the round did what it says", () => {
  expect(attack.counts.runs).toBe(82);
  expect(attack.counts.edits).toBeGreaterThan(120);
  expect(attack.counts["read by markdown-it"]).toBeGreaterThan(30);
  expect(attack.counts["blocks untouched"]).toBeGreaterThan(45);
});
