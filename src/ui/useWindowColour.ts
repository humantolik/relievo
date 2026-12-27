import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Hue } from "../lib/iconHue";
import type { Look } from "../lib/looks";
import { inTauri } from "./useAppLifecycle";

/** The page is set for paper, white whatever the window is: while macOS's print panel is open. */
const ON_PAPER = "print";
/** What macOS changes that look.css follows. */
const FOLLOWED = ["(prefers-color-scheme: dark)", "(prefers-contrast: more)", ON_PAPER];

/** The colour a stylesheet gave, as the three numbers a native window takes. The style
 * engine works them out: a pixel drawn and read back makes the page wait for WebKit's
 * graphics process, which is only starting then: a third of the start of a notebook of
 * 5,000 pages, a tenth of a small one's (by turns, 2026-12-23). */
export function asRgb(colour: string): [number, number, number] | null {
  const probe = document.createElement("i");
  probe.style.color = `color-mix(in srgb, ${colour}, ${colour})`;
  if (!probe.style.color) return null;
  document.body.append(probe);
  const said = /^color\(srgb (\S+) (\S+) (\S+?)[ )]/.exec(getComputedStyle(probe).color);
  probe.remove();
  const parts = said?.slice(1).map((part) => Math.round(Math.min(1, Math.max(0, Number(part))) * 255));
  return parts?.every(Number.isFinite) ? (parts as [number, number, number]) : null;
}

/** The window's own colour is the top of the desk (`--lit`, which <html> paints:
 * styles.css), so the title bar, which lets it through (tauri.conf.json,
 * `titleBarStyle`), is one with it. The bar keeps its place and the window's
 * buttons theirs. Rust is told, and paints the window or, under glass, the part of
 * the bar that stays opaque (glass.rs). */
export function useWindowColour(look: Look | null, hue: Hue | null) {
  useEffect(() => {
    if (look === null || !inTauri()) return;
    const paint = () => {
      if (matchMedia(ON_PAPER).matches) return;
      // (The name, not what <html> paints: under glass it paints nothing.)
      const rgb = asRgb(getComputedStyle(document.documentElement).getPropertyValue("--lit"));
      // (A window that can't be coloured has the system's bar.)
      if (rgb) void invoke("window_colour", { red: rgb[0], green: rgb[1], blue: rgb[2] }).catch(() => undefined);
    };
    paint();
    const queries = FOLLOWED.map((query) => matchMedia(query));
    for (const query of queries) query.addEventListener("change", paint);
    return () => {
      for (const query of queries) query.removeEventListener("change", paint);
    };
  }, [look, hue]);
}
