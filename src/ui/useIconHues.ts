import { useEffect, useMemo, useState } from "react";
import { iconHue, knownHue, type Hue } from "../lib/iconHue";

/** How long working out colours may hold the window at a time. */
const SLICE_MS = 4;

/** The hues of `emoji`, those worked out so far: what is new is drawn a few at a
 * time, after the window is, so nothing waits for it. */
export function useIconHues(emoji: readonly string[]): ReadonlyMap<string, Hue | null> {
  const wanted = useMemo(() => [...new Set(emoji)].sort(), [emoji]);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const left = wanted.filter((one) => knownHue(one) === undefined);
    if (left.length === 0) return;
    const timer = setTimeout(() => {
      const until = performance.now() + SLICE_MS;
      do iconHue(left.shift()!);
      while (left.length > 0 && performance.now() < until);
      setRound((n) => n + 1);
    });
    return () => clearTimeout(timer);
  }, [wanted, round]);
  return useMemo(() => {
    const hues = new Map<string, Hue | null>();
    for (const one of wanted) {
      const hue = knownHue(one);
      if (hue !== undefined) hues.set(one, hue);
    }
    return hues;
  }, [wanted, round]);
}
