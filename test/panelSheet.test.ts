// The judge of the real-window sheet checks (panelSheet.ts), without a
// window. The numbers are from the black-box runs of 2026-12-01: one display
// online (the virtual one, 2944 x 1656 at 0,0), the app's window at
// 2060,120, 880 x 860, and its file panel seen centred on the display at
// 1062,325 before `panel-sheets`.

import { describe, expect, test } from "vitest";
import { biggest, describeSeen, sheetProblem, type PanelSeen } from "./panelSheet";

const DISPLAY = [0, 0, 2944, 1656];
const WINDOW = [2060, 120, 880, 860];
/** Where a sheet hangs: under the title bar, across the window. */
const HUNG = [2060, 148, 880, 448];

const seen = (over: Partial<PanelSeen>): PanelSeen => ({
  panel: HUNG,
  window: WINDOW,
  sheets: [{ f: HUNG, window: WINDOW }],
  displays: [DISPLAY],
  ...over,
});

describe("sheetProblem", () => {
  test("a sheet on the app's window passes", () => {
    expect(sheetProblem(seen({}))).toBeNull();
  });

  test("so does one drawn inside the window rather than from its top, and frames a point apart", () => {
    const card = [2100, 260, 800, 450];
    expect(sheetProblem(seen({ panel: card, sheets: [{ f: card, window: [2061, 120, 879, 861] }] }))).toBeNull();
  });

  test("a panel centred on the display fails even with one display and a sheet listed on the window (the review's case)", () => {
    const centred = [1062, 325, 820, 500];
    expect(sheetProblem(seen({ panel: centred }))).toMatch(/isn't on the app's window/);
  });

  test("a panel and a window on no display at all fail too", () => {
    const window = [4000, 120, 880, 860];
    expect(sheetProblem(seen({ panel: [3000, 300, 800, 400], window, sheets: [{ f: [4000, 148, 880, 448], window }] }))).toMatch(
      /isn't on the app's window/,
    );
  });

  test("a sheet listed on another of the app's windows (a stray or offscreen one) doesn't count", () => {
    const stray = [100, 72, 900, 700];
    expect(sheetProblem(seen({ sheets: [{ f: [110, 100, 880, 448], window: stray }] }))).toMatch(/hang on other windows/);
  });

  test("no sheet listed fails", () => {
    expect(sheetProblem(seen({ sheets: [] }))).toMatch(/lists no sheet/);
  });

  test("no window of the app's found fails", () => {
    expect(sheetProblem(seen({ window: null }))).toMatch(/no window of the app's/);
  });

  test("a panel over the window's middle but below it fails (a window placed over the display's centre)", () => {
    const window = [1032, 100, 880, 400];
    expect(sheetProblem(seen({ window, panel: [1062, 600, 820, 448], sheets: [{ f: [1032, 128, 880, 300], window }] }))).toMatch(
      /isn't on the app's window/,
    );
  });

  test("the panel must be the sheet listed, not another window that sits on the app's", () => {
    expect(sheetProblem(seen({ sheets: [{ f: [2060, 700, 880, 200], window: WINDOW }] }))).toMatch(/isn't the sheet/);
  });

  test("the failure text names every frame", () => {
    const text = describeSeen(seen({}));
    for (const part of ["2060,148,880,448", "2060,120,880,860", "[[0,0,2944,1656]]"]) expect(text).toContain(part);
    expect(describeSeen(seen({ window: null }))).toContain("none found");
  });
});

test("biggest: the app's window is its biggest normal-layer one", () => {
  expect(biggest([[0, 0, 10, 10], WINDOW, [5, 5, 300, 20]])).toEqual(WINDOW);
  expect(biggest([])).toBeNull();
});
