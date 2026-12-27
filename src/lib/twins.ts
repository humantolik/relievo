// Pages that show the same name (tester 4, finding 6). FORMAT gives a new page with a
// taken name the file `Day (2).md` with `title: Day`, and a title is what the app shows,
// so two rows read alike. What their files' names add tells them apart: a quiet mark
// beside the title, only while another one shows the same. Nothing is stored.

import { nameKey } from "./fileNames";

const NUMBERED = / (\(\d+\))$/;

/** The marks of those of `rows`, all in one folder, that show a name another of them shows. */
export function twinMarks<Row extends { title: string }>(rows: readonly Row[], fileName: (row: Row) => string): Map<Row, string> {
  const marks = new Map<Row, string>();
  for (const twins of alike(rows)) {
    const marked = twins.map((row) => [row, nameKey(row.title) === nameKey(fileName(row)) ? "" : (NUMBERED.exec(fileName(row))?.[1] ?? fileName(row))] as const);
    for (const [row, mark] of marked) if (mark) marks.set(row, mark);
  }
  return marks;
}

/** Rows that show one name, in groups of two and more. */
function alike<Row extends { title: string }>(rows: readonly Row[]): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = nameKey(row.title);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

/** For a list that shows no folders: the pages whose name another page of the
 * notebook shows in another folder, with the folder each is in ("" at the top level). */
export function twinPlaces(pages: readonly { path: string; title: string; folder: string }[]): Map<string, string> {
  const places = new Map<string, string>();
  for (const twins of alike(pages)) {
    if (new Set(twins.map(({ folder }) => folder)).size < 2) continue;
    for (const { path, folder } of twins) places.set(path, folder);
  }
  return places;
}

/** A row's name in a sentence: `Day (2)`. */
export const toldApart = ({ title, mark }: { title: string; mark?: string }) => (mark ? `${title} ${mark}` : title);
