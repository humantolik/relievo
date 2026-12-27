// docs/proposals.md tells whoever builds a window every refusal and its words. They
// are the code's: this fails when one is added or worded anew and not told there.

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { PROPOSAL_REFUSALS } from "../src/lib/api.ts";
import type { ChangeRefusal } from "../src/lib/proposalView.ts";
import { refusalText } from "../src/lib/proposalWords.ts";

const doc = readFileSync(new URL("../docs/proposals.md", import.meta.url), "utf8");

/** One of each kind there is: the type asks for a new one here. */
const REFUSALS: { [K in ChangeRefusal["kind"]]: Extract<ChangeRefusal, { kind: K }> } = {
  outdated: { kind: "outdated" },
  nothing: { kind: "nothing" },
  settings: { kind: "settings" },
  tooBig: { kind: "tooBig", lines: 6001 },
  longLine: { kind: "longLine", line: 3, characters: 20027 },
  tooOdd: { kind: "tooOdd", lines: 300 },
  tooManySites: { kind: "tooManySites", sites: 240 },
  tangled: { kind: "tangled" },
  tooSlow: { kind: "tooSlow" },
  failed: { kind: "failed" },
  notAsAsked: { kind: "notAsAsked" },
  keptOut: { kind: "keptOut", path: "Diary.md" },
  taken: { kind: "taken", name: "Brief" },
  reserved: { kind: "reserved" },
  reservedPlace: { kind: "reservedPlace" },
  filePlace: { kind: "filePlace", file: "Notes" },
  intoItself: { kind: "intoItself" },
  missing: { kind: "missing", path: "Clients.md" },
  sameName: { kind: "sameName", clash: { others: ["Old/Brief.md"], links: 1, pages: ["Home.md"] } } as never,
  unreadable: { kind: "unreadable", pages: ["Scan.md"] } as never,
  ask: { kind: "ask" } as never,
  title: { kind: "title", reason: "the frontmatter can't be read." } as never,
  notSplit: { kind: "notSplit" } as never,
  order: { kind: "order" } as never,
};

export const rows = () => Object.values(REFUSALS).map((refusal) => `| \`${refusal.kind}\` | ${refusalText(refusal, { page: "Clients/Brief.md" })} |`);

test("every reason a view can't be accepted is in the document, word for word", () => {
  expect(rows().filter((row) => !doc.includes(row))).toEqual([]);
});

test("so is every refusal of an accept or a rejection", () => {
  const decided = Object.entries(PROPOSAL_REFUSALS).filter(([, text]) => !text.startsWith("An agent's change couldn't"));
  expect(decided.map(([why, text]) => `| \`${why}\` | ${text} |`).filter((row) => !doc.includes(row))).toEqual([]);
});
