import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { describeError } from "../lib/api";
import { DESK_EVENT, GLASS_EVENT, glassThere, readGlass, showGlass, stillPicture, writeGlass, type Behind } from "../lib/glass";

export interface GlassChoice {
  /** What there is to choose from; empty where there is only the window's colour. */
  there: readonly Behind[];
  kind: Behind;
  /** Shown at once and kept; gives what went wrong when it can't be kept, or null. */
  choose(kind: Behind): Promise<string | null>;
  problem: string | null;
  load(): Promise<void>;
}

/** How wide the sidebar stands at the window's left edge; 0 when it is hidden. */
const sidebarWidth = () => document.querySelector<HTMLElement>(".sidebar:not([hidden])")?.getBoundingClientRect().width ?? 0;
/** What the window is now. (`color-scheme` says which two it can be: always both.) */
const isDark = () => matchMedia("(prefers-color-scheme: dark)").matches;

/** What is behind the sidebar. `beside`: the sidebar stands beside the page (not hidden,
 * and not over it in a narrow window). Rust arranges the window; `data-glass` on <html>
 * is there exactly while macOS's glass shows, `data-still` while the still picture does,
 * and look.css thins the sidebar's paint by them. */
export function useGlass(beside: boolean): GlassChoice {
  const [there, setThere] = useState<readonly Behind[]>([]);
  const [kind, setKind] = useState<Behind>("painted");
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = useRef<Behind | null>(null);
  const writing = useRef(Promise.resolve());
  /** The still picture that came last: asked for again, only its place comes. */
  const picture = useRef<{ key: string; url: string } | null>(null);

  const load = useCallback(async () => {
    const [has, kept] = await Promise.all([glassThere(), readGlass()]);
    setThere(has.length > 1 ? has : []);
    if (chosen.current === null) setKind(has.includes(kept) ? kept : "painted");
  }, []);

  const choose = useCallback(async (next: Behind): Promise<string | null> => {
    chosen.current = next;
    setKind(next);
    setProblem(null);
    let why: string | null = null;
    writing.current = writing.current.then(async () => {
      if (chosen.current !== next) return;
      await writeGlass(next).catch((e) => void (chosen.current === next && setProblem((why = describeError(e)))));
    });
    await writing.current;
    return why;
  }, []);

  useEffect(() => {
    if (there.length === 0) return;
    const root = document.documentElement;
    let gone = false;
    /** The newest answer counts: an older one may come after it. */
    let asked = 0;
    /** Lays the still picture where the desktop has it; without one the sidebar is painted. */
    const lay = async () => {
      const mine = ++asked;
      const still = await stillPicture(isDark(), picture.current?.key ?? null);
      if (still?.url) picture.current = { key: still.key, url: still.url };
      if (gone || mine !== asked) return;
      if (still && picture.current) {
        root.style.setProperty("--still-picture", `url("${picture.current.url}")`);
        root.style.setProperty("--still-size", `${still.width}px ${still.height}px`);
        root.style.setProperty("--still-at", `${-still.x}px ${-still.y}px`);
      }
      root.toggleAttribute("data-still", still !== null);
    };
    const show = (shown: Behind) => {
      if (gone) return;
      root.toggleAttribute("data-glass", shown === "glass");
      if (shown === "still") void lay();
      else root.removeAttribute("data-still");
    };
    const ask = () => {
      const mine = ++asked;
      void showGlass(kind, beside ? sidebarWidth() : 0).then((shown) => mine === asked && show(shown));
    };
    ask();
    const stops: (() => void)[] = [];
    if (kind !== "painted") {
      // The sidebar is dragged wider or narrower, or the window made narrow.
      const sidebar = document.querySelector(".sidebar");
      let width = sidebarWidth();
      const watching = new ResizeObserver(() => {
        if (width === sidebarWidth()) return;
        width = sidebarWidth();
        ask();
      });
      if (sidebar) watching.observe(sidebar);
      stops.push(() => watching.disconnect());
      const told = listen<Behind>(GLASS_EVENT, ({ payload }) => void (asked++, show(payload)));
      stops.push(() => void told.then((off) => off()));
    }
    if (kind === "still") {
      const again = () => void (root.hasAttribute("data-still") && lay());
      const moved = listen(DESK_EVENT, again);
      stops.push(() => void moved.then((off) => off()));
      // (macOS doesn't tell of another wallpaper: it is looked at when the person is back.)
      window.addEventListener("focus", again);
      const scheme = matchMedia("(prefers-color-scheme: dark)");
      scheme.addEventListener("change", again);
      stops.push(() => window.removeEventListener("focus", again), () => scheme.removeEventListener("change", again));
    }
    return () => {
      gone = true;
      stops.forEach((stop) => stop());
      for (const name of ["data-glass", "data-still"]) root.removeAttribute(name);
      for (const name of ["--still-picture", "--still-size", "--still-at"]) root.style.removeProperty(name);
    };
  }, [there, kind, beside]);

  return { there, kind, choose, problem, load };
}
