// A page's properties (its frontmatter) as rows a person can read: what kind of
// value each one is, and the value. By how the file writes it: `2026-12-22` is a
// date and `true` a yes or no, while in quotes they are text (FORMAT writes text so,
// and Obsidian reads it so). A value that rows can't show whole (a mapping, a list
// of lists) comes as it is written, and only that row; YAML the app can't read
// gives no rows at all.
//
// Reading only. A row has what a field to change it will need: its key, its kind,
// and the value as the file spells it. What may be written is FORMAT's to say
// (today only `icon`, of the properties a person sets: docs/format-gaps.md,
// "Waiting for the owner").

import { isMap, isScalar, isSeq, parseDocument, type Pair } from "yaml";
import { readFrontmatter } from "./frontmatter";

export type PropertyRow = { key: string } & (
  | { kind: "text" | "date" | "number"; value: string }
  | { kind: "yesno"; value: boolean }
  | { kind: "list"; value: readonly string[] }
  /** A key without a value. */
  | { kind: "empty" }
  /** As the file writes it, without the key. */
  | { kind: "source"; value: string }
);

const DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/;
/** Whether the calendar has that day: `2026-02-30` is text, and a date that isn't
 * one can't be written out (it would take the whole window down). */
function isDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const day = new Date(`${text.slice(0, 10)}T00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text.slice(0, 10);
}
/** (Not `007` or `1_000`: those are names and codes, shown as they are.) */
const NUMBER = /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/** The YAML between the fences. */
export const yamlOf = (raw: string) =>
  raw
    .replace(/^\uFEFF?---[ \t]*\r?\n/, "")
    .replace(/(?:^|\r?\n)---[ \t]*(?:\r?\n[ \t]*)*$/, "")
    .trimEnd();

/** The properties in a page's frontmatter block, in file order; null when it has
 * front matter the app can't read, or in another format (Hugo's). */
export function propertyRows(raw: string): PropertyRow[] | null {
  const read = readFrontmatter(raw);
  if (read.kind !== "settings") return read.kind === "none" ? [] : null;
  const yaml = yamlOf(raw);
  const { contents } = parseDocument(yaml, { schema: "failsafe" });
  return isMap(contents) ? contents.items.map((pair) => rowOf(yaml, pair)) : [];
}

function rowOf(yaml: string, { key, value }: Pair): PropertyRow {
  const name = isScalar(key) ? String(key.value) : "";
  if (value === null || (isScalar(value) && (value.value === null || (value.type === "PLAIN" && value.source === "")))) return { key: name, kind: "empty" };
  if (isScalar(value)) {
    const text = String(value.value);
    if (value.type === "PLAIN") {
      if (text === "true" || text === "false") return { key: name, kind: "yesno", value: text === "true" };
      if (isDate(text)) return { key: name, kind: "date", value: text };
      if (NUMBER.test(text)) return { key: name, kind: "number", value: text };
    }
    return { key: name, kind: "text", value: text };
  }
  if (isSeq(value) && value.items.every((item) => isScalar(item))) {
    return { key: name, kind: "list", value: value.items.map((item) => (isScalar(item) && item.value !== null ? String(item.value) : "")) };
  }
  const range = (value as { range?: [number, number, number] | null }).range;
  return { key: name, kind: "source", value: range ? dedented(yaml, range[0], range[1]) : "" };
}

/** What stands from `start` to `end`, each line without the indentation of the
 * first. */
function dedented(yaml: string, start: number, end: number): string {
  const line = yaml.lastIndexOf("\n", start - 1) + 1;
  const indent = /^\s*$/.test(yaml.slice(line, start)) ? start - line : 0;
  return yaml
    .slice(start, end)
    .trimEnd()
    .split(/\r?\n/)
    .map((text, i) => (i === 0 ? text : text.replace(new RegExp(`^ {0,${indent}}`), "")))
    .join("\n");
}
