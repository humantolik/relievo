import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { describeError } from "../lib/api";
import type { Hue } from "../lib/iconHue";
import { readLook, reducesTransparency, writeLook, type Look } from "../lib/looks";

export interface LookChoice {
  /** null until the settings have been read: nothing is shown before, or the
   * window would open in one look and turn into the other. */
  look: Look | null;
  /** Shown at once and kept; gives what went wrong when it can't be kept, or null. */
  choose(look: Look): Promise<string | null>;
  problem: string | null;
  load(): Promise<void>;
}

/** The look the person chose, on <html> for look.css. */
export function useLook(): LookChoice {
  const [look, setLook] = useState<Look | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = useRef<Look | null>(null);
  /** The last one couldn't be kept: chosen again, it is tried again. */
  const failed = useRef(false);
  /** One at a time: two could be written in either order. */
  const writing = useRef(Promise.resolve());
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (look) root.dataset.look = look;
    return () => {
      delete root.dataset.look;
    };
  }, [look]);
  const load = useCallback(async () => {
    const kept = await readLook();
    // (One chosen meanwhile stands.)
    if (chosen.current === null) setLook(kept);
  }, []);
  const choose = useCallback(async (next: Look) => {
    if (chosen.current === next && !failed.current) return null;
    chosen.current = next;
    failed.current = false;
    setLook(next);
    setProblem(null);
    let why: string | null = null;
    writing.current = writing.current.then(async () => {
      if (chosen.current !== next) return;
      await writeLook(next).catch((e) => {
        if (chosen.current !== next) return;
        failed.current = true;
        setProblem((why = describeError(e)));
      });
    });
    await writing.current;
    return why;
  }, []);
  return { look, choose, problem, load };
}

/** "Reduce transparency" in System Settings, on <html> for look.css; asked again when
 * the person comes back from there. */
export function useLessTransparency() {
  useEffect(() => {
    const root = document.documentElement;
    let gone = false;
    const ask = () => void reducesTransparency().then((less) => !gone && root.toggleAttribute("data-solid", less));
    ask();
    window.addEventListener("focus", ask);
    return () => {
      gone = true;
      window.removeEventListener("focus", ask);
      root.removeAttribute("data-solid");
    };
  }, []);
}

/** The open page's section's hue, on <html> for look.css. */
export function useSectionHue(hue: Hue | null) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (hue) root.dataset.hue = hue;
    else delete root.dataset.hue;
    return () => {
      delete root.dataset.hue;
    };
  }, [hue]);
}
