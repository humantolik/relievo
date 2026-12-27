import { expect, test } from "vitest";
import { versionTime } from "./versionTime";

test("a moment in plain words, by the calendar's days", () => {
  const at = (...date: [number, number, number, number, number]) => new Date(...date).getTime();
  const now = at(2026, 11, 22, 0, 30);
  const time = (h: number, m: number) => new Date(2026, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  expect(versionTime(at(2026, 11, 22, 0, 5), now)).toBe(`Today ${time(0, 5)}`);
  expect(versionTime(at(2026, 11, 21, 23, 50), now)).toBe(`Yesterday ${time(23, 50)}`);
  expect(versionTime(at(2026, 11, 20, 9, 12), now)).toBe(`Sunday ${time(9, 12)}`);
  expect(versionTime(at(2026, 11, 16, 9, 12), now)).toBe(`Wednesday ${time(9, 12)}`);
  expect(versionTime(at(2026, 11, 15, 9, 12), now)).toBe(`15 December ${time(9, 12)}`);
  expect(versionTime(at(2025, 11, 22, 9, 12), now)).toBe(`22 December 2025 ${time(9, 12)}`);
});
