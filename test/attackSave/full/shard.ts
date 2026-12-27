// A quarter of a long attack: pages in a shuffled order, edits from the seed, until
// it has made the runs it was asked for (full.mjs reads what it writes).

import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { Attack, type Fault } from "../attack";
import { corpus, random, VARIANTS, type Page, type Variant } from "../corpus";
import type { Edit, Mode } from "../edits";
import { setting } from "../settings";

const SHARDS = Number(setting("SHARDS", "4"));
const RUNS = Number(setting("RUNS", "1000"));
const SEED = Number(setting("SEED", "1"));
const MODE = setting("MODE", "random") as Mode;
const ONLY = setting("ONLY");
/** Pages of a real folder, `[{ page, text }]`: one word is typed into each, three times. */
const FOLDER = setting("FOLDER");
/** Runs to play again: `[{ page | text | file, variant?, seed?, edits }]`. A fault has its `file`, as it was opened: the pages made up for another seed aren't here. */
const AGAIN = setting("AGAIN");

export function shard(index: number) {
  test(`attack ${index}`, async () => {
    const attack = await Attack.start();
    const faults: Fault[] = [];
    /** What came of runs played again. */
    const results: object[] = [];
    let done = 0;
    const started = performance.now();
    const write = () =>
      commands.writeText(`${setting("OUT")}/shard${index}.json`, JSON.stringify({ done, ms: Math.round(performance.now() - started), counts: attack.counts, faults, ...((AGAIN || FOLDER) && { results }) }, null, 1));
    try {
      if (FOLDER) {
        const pages = JSON.parse(await commands.readText(FOLDER)) as { page: string; text: string }[];
        for (let i = index; i < pages.length; i += SHARDS) {
          for (const where of [0, 1, 2] as const) {
            const changed = await attack.word(pages[i].text, where).catch((e: unknown) => ({ place: "elsewhere", detail: String(e) }));
            if (changed) results.push({ page: pages[i].page, where, ...changed });
          }
          done++;
        }
        return;
      }
      let pages = corpus(Number(setting("GENERATED", "400")), SEED);
      if (AGAIN) {
        const runs = JSON.parse(await commands.readText(AGAIN)) as { page?: string; text?: string; file?: string; variant?: Variant; seed?: number; edits: Edit[] }[];
        for (let i = index; i < runs.length; i += SHARDS) {
          const { page = "page", file, text = file, seed = 1, edits } = runs[i];
          const variant = file === undefined ? (runs[i].variant ?? "asis") : "asis";
          const known: Page | undefined = text !== undefined ? { id: page, text } : pages.find(({ id }) => id === page);
          if (!known) throw new Error(`${page} isn't in the corpus`);
          const result = await attack.run({ page: known, variant, seed, edits });
          faults.push(...result.faults);
          results.push({ file: known.text, edits, ...result });
          done++;
        }
        return;
      }
      if (ONLY) pages = pages.filter(({ id }) => new RegExp(ONLY).test(id));
      // Shuffled, so every stretch of runs has pages of every kind.
      const shuffle = random(SEED);
      for (let i = pages.length - 1; i > 0; i--) {
        const j = shuffle(i + 1);
        [pages[i], pages[j]] = [pages[j], pages[i]];
      }
      for (let run = index; run < RUNS; run += SHARDS) {
        const pass = Math.floor(run / pages.length);
        const seed = (Math.imul(run + 1, 2654435761) ^ Math.imul(SEED, 1597334677)) >>> 1;
        const variant = pass % 2 === 0 ? "asis" : VARIANTS[1 + (seed % (VARIANTS.length - 1))];
        faults.push(...(await attack.run({ page: pages[run % pages.length], variant, seed, mode: MODE })).faults);
        if (++done % 25 === 0) await write();
      }
      expect(done).toBeGreaterThan(0);
    } finally {
      await write();
      await attack.stop();
    }
  }, 6 * 60 * 60_000);
}
