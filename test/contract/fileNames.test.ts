// Runs the file-name table in file-names.json against src/lib/fileNames.ts.
// src-tauri/src/names.rs runs the table's `assets`, `sameName` and
// `assetsFolder` against the Rust copy that save_attachment uses, so the two
// must agree on every case there; each rule they share has cases, so a rule
// changed in one copy only fails a test. The table's "about" field
// describes its format.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  assetFileName,
  assetsFolder,
  firstFreeName,
  isNameTaken,
  isReservedPageName,
  MAX_NAME_BYTES,
  numberedName,
  notPortableIn,
  pageFileName,
  portableName,
  sameName,
  shownTitle,
  titleFor,
  type FolderEntry,
} from "../../src/lib/fileNames.ts";

interface Table {
  pages: { typed: string; name: string; title: string | null; reserved?: boolean }[];
  numbered: { name: string; n: number; result: string }[];
  folders: { typed: string; entries: string[]; ignore?: string[]; taken: boolean; free: string; title: string | null }[];
  assets: { name: string; n?: number; result: string }[];
  sameName: { name: string; folders: string[]; pages?: string[]; result: string | null }[];
  assetsFolder: { folders: string[]; result: string | null }[];
  shownTitle: { file: string; title: string; shown: string | null }[];
  notPortable: { file: string; rename: string | null; holds: string[] }[];
}

const table = JSON.parse(readFileSync(new URL("./file-names.json", import.meta.url), "utf8")) as Table;

const label = (text: string) => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);

/** "Notes/" is a folder, anything else a file. */
const entries = (names: string[]): FolderEntry[] =>
  names.map((name) => (name.endsWith("/") ? { name: name.slice(0, -1), kind: "dir" } : { name, kind: "file" }));

/** What every stored name must be: something that stays in its folder,
 * isn't hidden, and fits the length rule (the extension aside). */
function expectSafe(name: string, extension = "") {
  expect(name).not.toBe("");
  expect(name).not.toMatch(/[/\\\0]|^\./);
  expect(Buffer.byteLength(name.slice(0, name.length - extension.length))).toBeLessThanOrEqual(MAX_NAME_BYTES);
}

/** What every `title:` must be (owner, 2026-10-26): one line, no control
 * characters, no spaces at the ends. */
function expectCleanTitle(title: string | null) {
  if (title === null) return;
  expect(title).not.toMatch(/[\p{Cc}\p{Cs}\u2028\u2029]/u);
  expect(title).not.toMatch(/^\p{White_Space}|\p{White_Space}$/u);
}

describe("pages", () => {
  test.each(table.pages.map((c) => [label(c.typed), c] as const))("%s", (_label, c) => {
    const name = pageFileName(c.typed);
    expect(name).toBe(c.name);
    expect(titleFor(c.typed, name)).toBe(c.title);
    expectCleanTitle(c.title);
    expect(isReservedPageName(name)).toBe(c.reserved ?? false);
    expectSafe(name);
    // The rules settle: a file name typed back comes out the same, unless it
    // still ends in `.md` (only one typed `.md` goes: "Brief.md.md").
    if (!/\.md$/i.test(name)) expect(pageFileName(name)).toBe(name);
  });
});

describe("numbered", () => {
  test.each(table.numbered.map((c) => [`${label(c.name)} ${c.n}`, c] as const))("%s", (_label, c) => {
    expect(numberedName(c.name, c.n)).toBe(c.result);
    expectSafe(c.result);
  });
});

describe("folders", () => {
  test.each(table.folders.map((c) => [`${label(c.typed)} in ${c.entries.join(", ")}`, c] as const))("%s", (_label, c) => {
    const name = pageFileName(c.typed);
    expect(isNameTaken(name, entries(c.entries), c.ignore)).toBe(c.taken);
    const free = firstFreeName(name, entries(c.entries), c.ignore);
    expect(free).toBe(c.free);
    expect(titleFor(c.typed, free)).toBe(c.title);
    expectCleanTitle(c.title);
  });
});

describe("assets", () => {
  test.each(table.assets.map((c) => [`${label(c.name)} ${c.n ?? 1}`, c] as const))("%s", (_label, c) => {
    const name = assetFileName(c.name, c.n);
    expect(name).toBe(c.result);
    // The rules settle for the table's names: a stored name is kept as it
    // is (not for every name: see the 200-byte cut in docs/format-gaps.md).
    expect(assetFileName(name)).toBe(name);
    expectSafe(name, /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0]);
  });
});

describe("sameName", () => {
  const where = (c: Table["sameName"][number]) => `among ${c.folders.join(", ")}${c.pages ? ` next to ${c.pages.join(", ")}` : ""}`;
  test.each(table.sameName.map((c) => [`${label(c.name)} ${where(c)}`, c] as const))("%s", (_label, c) => {
    expect(sameName(c.folders, c.pages ?? [], c.name)).toBe(c.result);
  });
});

describe("assetsFolder", () => {
  test.each(table.assetsFolder.map((c) => [`among ${c.folders.join(", ") || "nothing"}`, c] as const))("%s", (_label, c) => {
    expect(assetsFolder(c.folders)).toBe(c.result);
  });
});

describe("shownTitle", () => {
  test.each(table.shownTitle.map((c) => [`${label(c.title)} in ${label(c.file)}`, c] as const))("%s", (_label, c) => {
    expect(shownTitle(c.file, c.title)).toBe(c.shown);
    expectCleanTitle(c.shown);
  });

  test("every title a new page gets is shown: the name the rules made, numbered or not", () => {
    for (const c of [...table.pages, ...table.folders]) {
      const name = "free" in c ? c.free : c.name;
      if (c.title !== null) expect(shownTitle(name, c.title), `${label(c.title)} in ${label(name)}`).toBe(c.title);
    }
  });
});

describe("notPortable", () => {
  test.each(table.notPortable.map((c) => [label(c.file), c] as const))("%s", (_label, c) => {
    expect(portableName(c.file)).toBe(c.rename);
    expect(notPortableIn(c.file)).toEqual(c.holds);
    if (c.rename === null) return;
    // What Rename gives is portable, and the old name is the title it shows.
    expect(portableName(c.rename)).toBeNull();
    expect(shownTitle(c.rename, titleFor(c.file, c.rename)!)).toBe(titleFor(c.file, c.rename));
  });
});

test("the table has cases in every section", () => {
  for (const section of [
    table.pages,
    table.numbered,
    table.folders,
    table.assets,
    table.sameName,
    table.assetsFolder,
    table.shownTitle,
    table.notPortable,
  ]) {
    expect(section.length).toBeGreaterThan(5);
  }
});
