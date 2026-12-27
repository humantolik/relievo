// Runs test/contract/characters.json against src/lib/characters.ts;
// src-tauri/src/characters.rs runs the same table.

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { lookOfName, mixedWords, oddIn, runsBothWays } from "../../src/lib/characters.ts";

const { cases } = JSON.parse(readFileSync(new URL("./characters.json", import.meta.url), "utf8")) as { cases: [string, [string, string][]][] };

test("characters nobody sees for what they are, and those that writing needs", () => {
  const said = cases.map(([text]) => [text, oddIn(text).map(({ code, kind }) => [code, kind])]);
  expect(said).toEqual(cases);
});

test("names that look the same", () => {
  const [FILLER, CYRILLIC_E, CYRILLIC_O] = [0x3164, 0x435, 0x43e].map((c) => String.fromCodePoint(c));
  for (const [one, other] of [["Welcome", `Welcome${FILLER}`], ["Welcome", `W${CYRILLIC_E}lcome`], ["Welcome", `Welc${CYRILLIC_O}me`], ["Plan B", "Plan\u00a0B"], ["Invoice", "lnvoice"], ["Room 10", "Room 1O"], ["Modern", "Modem"], ["Q1 - plan", "Q1 \u2013 plan"], ["Notes", "\uff2eotes"]]) {
    expect(lookOfName(one), other).toBe(lookOfName(other));
  }
  for (const [one, other] of [["Plan", "Plans"], ["Room 10", "Room 11"], ["Café", "Cafe"], ["Їжа", "Іжа"]]) expect(lookOfName(one), other).not.toBe(lookOfName(other));
});

test("words of two scripts, one passing for the other", () => {
  const cyrillic = (text: string) => text.replace(/[aeopc]/g, (c) => ({ a: "\u0430", e: "\u0435", o: "\u043e", p: "\u0440", c: "\u0441" })[c]!);
  expect(mixedWords(`Pay ${cyrillic("pa")}ypal and G${cyrillic("oo")}gle, 1\u041e0 or 100`)).toEqual([`${cyrillic("pa")}ypal`, `G${cyrillic("oo")}gle`, "1\u041e0"]);
  // How people write in Ukrainian with English in it.
  expect(mixedWords("PDFка, IT-компанія, SMMник, wi-fi у кафе, iPhone 15, 10л, Q4, GB29NWBK60161331926819")).toEqual([]);
});

test("lines that run both ways", () => {
  expect(["שלום 5", "שלום abc", "مرحبا"].map(runsBothWays)).toEqual([true, true, false]);
  expect(runsBothWays("Привіт hello 5")).toBe(false);
});
