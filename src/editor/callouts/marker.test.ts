// Runs the marker table in test/contract/callout-markers.json against
// marker.ts. Phase 4 Part 5 reads the same markers in real Obsidian, so the
// app and Obsidian can't disagree about what a marker says. The table's
// "about" field describes its format.

import { describe, expect, test } from "vitest";
import tableText from "../../../test/contract/callout-markers.json?raw";
import { calloutAttributes, parseMarker, withFold, withMeta, withType, type Fold, type Marker } from "./marker";

type Set = { fold: Fold; result: string } | { meta: string | null; result: string } | { type: string; result: string };
type Refused = { source: string } & ({ fold: string } | { meta: string | null } | { type: string });

const table = JSON.parse(tableText) as {
  markers: { source: string; parsed: Marker; attributes: Record<string, string>; set: Set[] }[];
  notMarkers: string[];
  refused: Refused[];
};

/** Calls the one setter a row names. */
function apply(source: string, row: { fold: string } | { meta: string | null } | { type: string }): string {
  if ("fold" in row) return withFold(source, row.fold as Fold);
  if ("meta" in row) return withMeta(source, row.meta);
  return withType(source, row.type);
}

const label = (row: object) => JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "result")));

test("the table has the plan's markers", () => {
  const sources = table.markers.map((row) => row.source);
  for (const source of ["[!CARD|Blue]+", "[!card|wide]", "[!card|blue|x]", "[!card|]", "[!card\\|blue]", "[!note]", "[!tip]-", "[!xyz]", "[!toc]+"]) {
    expect(sources).toContain(source);
  }
  expect(table.notMarkers.length).toBeGreaterThan(10);
  expect(table.refused.length).toBeGreaterThan(10);
});

describe("parse", () => {
  test.each(table.markers.map((row) => [row.source, row] as const))("%s", (_source, row) => {
    expect(parseMarker(row.source)).toEqual(row.parsed);
  });
});

describe("the quote's attributes", () => {
  test.each(table.markers.map((row) => [row.source, row] as const))("%s", (_source, row) => {
    expect(calloutAttributes(parseMarker(row.source)!)).toEqual(row.attributes);
  });
});

describe("setters change only their own part", () => {
  const rows = table.markers.flatMap((marker) => marker.set.map((set) => [`${marker.source} ${label(set)}`, marker.source, set] as const));
  test.each(rows)("%s", (_name, source, set) => {
    const result = apply(source, set);
    expect(result).toBe(set.result);
    // The result is a marker again, with the new part and every other one as it was.
    const before = parseMarker(source)!;
    const after = parseMarker(result)!;
    expect(after).not.toBeNull();
    if ("fold" in set) expect(after).toEqual({ ...before, fold: set.fold });
    if ("meta" in set) expect(after).toEqual({ ...before, metaRaw: set.meta, meta: set.meta?.toLowerCase() ?? null });
    if ("type" in set) expect({ ...after, type: before.type, typeRaw: before.typeRaw }).toEqual(before);
  });

  test("setting a part to what it is gives the same bytes", () => {
    for (const { source, parsed } of table.markers) {
      expect(withFold(source, parsed.fold)).toBe(source);
      expect(withMeta(source, parsed.metaRaw)).toBe(source);
      expect(withType(source, parsed.typeRaw)).toBe(source);
    }
  });
});

describe("not markers", () => {
  test.each(table.notMarkers.map((text) => [JSON.stringify(text), text]))("%s", (_label, text) => {
    expect(parseMarker(text)).toBeNull();
  });
});

describe("refused", () => {
  test.each(table.refused.map((row) => [label(row), row] as const))("%s", (_name, row) => {
    expect(() => apply(row.source, row)).toThrow();
  });
});
