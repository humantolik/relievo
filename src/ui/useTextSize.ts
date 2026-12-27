import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { describeError } from "../lib/api";
import { NORMAL_SIZE, readTextSize, writeTextSize, type TextSize } from "../lib/textSize";

/** The size of a page's text, on <html> for look.css. */
export function useTextSize() {
  const [size, setSize] = useState<TextSize>(NORMAL_SIZE);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = useRef<TextSize | null>(null);
  /** One at a time: two could be written in either order. */
  const writing = useRef(Promise.resolve());
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    if (size !== NORMAL_SIZE) style.setProperty("--size-text", `${size}px`);
    return () => void style.removeProperty("--size-text");
  }, [size]);
  const load = useCallback(async () => {
    const kept = await readTextSize();
    if (chosen.current === null) setSize(kept);
  }, []);
  /** Shown at once and kept; gives what went wrong when it can't be kept, or null. */
  const choose = useCallback(async (next: TextSize): Promise<string | null> => {
    chosen.current = next;
    setSize(next);
    setProblem(null);
    let why: string | null = null;
    writing.current = writing.current.then(async () => {
      if (chosen.current !== next) return;
      await writeTextSize(next).catch((e) => void (chosen.current === next && setProblem((why = describeError(e)))));
    });
    await writing.current;
    return why;
  }, []);
  return { size, choose, problem, load };
}
