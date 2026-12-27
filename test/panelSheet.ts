// Whether an open panel the app showed is a sheet on the app's window: the
// judge of the real-window checks (`checkSheet` in test/blackbox/lib/app.mjs,
// `panelIsSheet` in test/e2e/pages.mjs), kept apart so it can be checked
// without a window (panelSheet.test.ts). Plain TypeScript that Node runs as
// is (the harnesses import it from .mjs).

/** A frame in global screen points, y down: x, y, width, height. */
export type Frame = readonly number[];

/** A sheet the accessibility tree lists under one of the app's windows. */
export interface Sheet {
  /** The sheet's own frame. */
  f: Frame;
  /** The frame of the window it hangs on. */
  window: Frame;
}

/** What a harness saw while the panel was up. */
export interface PanelSeen {
  /** The panel, as CoreGraphics lists it: the new window of the app's process. */
  panel: Frame;
  /** The app's window, as CoreGraphics lists it (`biggest`), or null when none was found. */
  window: Frame | null;
  /** Every sheet the accessibility tree lists on the app's windows. */
  sheets: readonly Sheet[];
  /** Every display, for the log. */
  displays: readonly Frame[];
}

/** The biggest of `frames` (the app's window among its normal-layer ones). */
export function biggest(frames: readonly Frame[]): Frame | null {
  let best: Frame | null = null;
  for (const f of frames) if (!best || f[2] * f[3] > best[2] * best[3]) best = f;
  return best;
}

/** Frames from the two sources (accessibility, CoreGraphics) may differ by rounding. */
const SLACK = 4;
const sameFrame = (a: Frame, b: Frame) => a.length === 4 && a.every((v, i) => Math.abs(v - b[i]) <= SLACK);
const holds = ([x, y, w, h]: Frame, px: number, py: number) => px >= x - SLACK && px <= x + w + SLACK && py >= y - SLACK && py <= y + h + SLACK;

/**
 * What is wrong with the panel, to follow "the folder panel" in a failure,
 * or null. It must be a sheet the accessibility tree lists on the app's own
 * window (not on whichever window lists one), and CoreGraphics must show
 * the panel on that window: its centre within the window's width, its top
 * within the window's height. Comparing displays isn't enough: with one
 * display online every frame is on it. Where macOS draws a sheet on this
 * system hasn't been seen (hung from the title bar, or a card inside the
 * window), so nothing tighter than "on the window" is asked. A window over
 * the display's centre would hold a centred panel too; then only a sheet
 * listed on that window, whose centre must fall inside the panel, tells
 * them apart.
 */
export function sheetProblem({ panel, window, sheets }: PanelSeen): string | null {
  if (!window) return "has no window of the app's to be a sheet on: none found";
  if (sheets.length === 0) return "isn't a sheet: the accessibility tree lists no sheet on the app's windows";
  const own = sheets.filter((s) => sameFrame(s.window, window));
  if (own.length === 0) return "isn't a sheet on the app's window: the sheets listed hang on other windows";
  const [x, y, w, h] = panel;
  const [wx, wy, ww, wh] = window;
  if (!(x + w / 2 >= wx && x + w / 2 <= wx + ww && y >= wy - SLACK && y <= wy + wh)) return "isn't on the app's window";
  // The panel CoreGraphics shows is the sheet listed: the sheet's centre is inside it.
  if (!own.some((s) => s.f.length === 4 && holds(panel, s.f[0] + s.f[2] / 2, s.f[1] + s.f[3] / 2)))
    return "isn't the sheet listed on the app's window: that one is elsewhere";
  return null;
}

/** Every frame seen, for the log and a failure's text. */
export function describeSeen({ panel, window, sheets, displays }: PanelSeen): string {
  return `the panel (CoreGraphics) at [${panel}], the app's window at [${window ?? "none found"}], sheets ${JSON.stringify(sheets)}, displays ${JSON.stringify(displays)}`;
}
