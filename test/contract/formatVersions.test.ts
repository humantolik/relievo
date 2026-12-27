// Runs the version table in format-versions.json against
// src/lib/formatVersion.ts. src-tauri/src/version.rs runs the same table
// against the Rust copy, so the two can't disagree about which workspace is
// read-only. The table's "about" field describes its format.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { compareFormatVersions, FORMAT_VERSION, isFormatVersion } from "../../src/lib/formatVersion.ts";

const table = JSON.parse(readFileSync(new URL("./format-versions.json", import.meta.url), "utf8")) as {
  order: [string, "<" | "=" | ">", string][];
  notVersions: string[];
};

const RELATION = { "<": -1, "=": 0, ">": 1 } as const;

test("the table has its cases", () => {
  expect(table.order.length).toBeGreaterThan(15);
  expect(table.notVersions.length).toBeGreaterThan(15);
});

describe("order", () => {
  test.each(table.order)("%s %s %s", (a, relation, b) => {
    expect(compareFormatVersions(a, b)).toBe(RELATION[relation]);
    expect(compareFormatVersions(b, a)).toBe(-RELATION[relation] || 0);
  });
});

describe("not versions", () => {
  test.each(table.notVersions.map((text) => [JSON.stringify(text), text]))("%s", (_label, text) => {
    expect(isFormatVersion(text)).toBe(false);
    expect(compareFormatVersions(text, FORMAT_VERSION)).toBeNull();
    expect(compareFormatVersions(FORMAT_VERSION, text)).toBeNull();
  });
});

test("the app's own version is one", () => {
  expect(compareFormatVersions(FORMAT_VERSION, FORMAT_VERSION)).toBe(0);
});
