// Which pages the person opens, how often and when last, so the search panel
// has the ones used most first. Pure functions over a small record, which is
// kept on this device outside the notebook (src-tauri/src/used.rs).
//
// The score is Strata Files' (Frecency.swift, github.com/cristipufu/strata-files,
// MIT, © 2026 Cristian Pufu; docs/licenses/strata-files.txt), which has it from
// zoxide: how many times, weighed by how long ago the last one was.

/** By page path: how many times it was opened, and when last (ms). */
export type UsedPages = Readonly<Record<string, readonly [times: number, last: number]>>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** No more pages are kept than this; past it, the ones used least go. */
const MOST = 600;
const KEPT = 500;
/** A page opened fewer times than this isn't one that is used often. */
const OFTEN = 3;

function score([times, last]: UsedPages[string], now: number): number {
  const age = now - last;
  return times * (age < HOUR ? 4 : age < DAY ? 2 : age < 7 * DAY ? 0.5 : 0.25);
}

/** The pages, the ones used most first. */
const ranked = (used: UsedPages, now: number): string[] =>
  Object.keys(used).sort((a, b) => score(used[b], now) - score(used[a], now) || used[b][1] - used[a][1]);

/** `used` once the page at `path` was opened. */
export function opened(used: UsedPages, path: string, now: number): UsedPages {
  const next: Record<string, UsedPages[string]> = { ...used, [path]: [(used[path]?.[0] ?? 0) + 1, now] };
  if (Object.keys(next).length <= MOST) return next;
  const kept = [path, ...ranked(next, now).filter((page) => page !== path)].slice(0, KEPT);
  return Object.fromEntries(kept.map((page) => [page, next[page]]));
}

/** `used` after pages were renamed or moved: `path` says where one is now. What
 * was counted for a page that was there before and is gone goes. */
export function moved(used: UsedPages, path: (page: string) => string): UsedPages {
  const entries = Object.entries(used).map(([page, uses]) => ({ page, now: path(page), uses }));
  const stayed = entries.filter(({ page, now }) => page === now);
  const went = entries.filter(({ page, now }) => page !== now);
  return Object.fromEntries([...stayed, ...went].map(({ now, uses }) => [now, uses]));
}

/** `used` once a new page was made at `path`: one that was there before it may
 * have been counted. */
export const made = (used: UsedPages, path: string, now: number): UsedPages => ({ ...used, [path]: [1, now] });

/** The pages opened often, the ones used most first. */
export const usedOften = (used: UsedPages, now: number): string[] => ranked(used, now).filter((path) => used[path][0] >= OFTEN);

/** The pages, the one opened last first. */
export const usedLast = (used: UsedPages): string[] => Object.keys(used).sort((a, b) => used[b][1] - used[a][1]);

/** How much each page is used, for putting one of two equal names first. */
export const usedScores = (used: UsedPages, now: number): ReadonlyMap<string, number> =>
  new Map(Object.entries(used).map(([path, uses]) => [path, score(uses, now)]));

/** The name in the record that no page's path can be: what pages were moved into. */
const INTO = "/into";

/** The record as it is kept: the pages opened, and the rows pages were moved into (by their id). */
export const keptUsed = (used: UsedPages, into: UsedPages): string => JSON.stringify(Object.keys(into).length > 0 ? { ...used, [INTO]: into } : used);

/** The rows of a record that pages were moved into. */
export const readInto = (text: string | null): UsedPages => {
  try {
    return readUsed(JSON.stringify((JSON.parse(text ?? "{}") as Record<string, unknown> | null)?.[INTO] ?? {}));
  } catch {
    return {};
  }
};

/** What was kept (`keptUsed`), or none when it isn't that. */
export function readUsed(text: string | null): UsedPages {
  try {
    const kept: unknown = JSON.parse(text ?? "{}");
    if (typeof kept !== "object" || kept === null) return {};
    return Object.fromEntries(
      Object.entries(kept).filter((entry): entry is [string, [number, number]] => {
        const uses: unknown = entry[1];
        return Array.isArray(uses) && uses.length === 2 && uses.every((n) => typeof n === "number" && Number.isFinite(n));
      }),
    );
  } catch {
    return {};
  }
}
