import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { describeError } from "../lib/api";
import { readPageWidth, writePageWidth, type PageWidth } from "../lib/pageWidth";

/** How wide a page is, on <html> for page-width.css. */
export function usePageWidth() {
  const [width, setWidth] = useState<PageWidth>("normal");
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = useRef<PageWidth | null>(null);
  /** One at a time: two could be written in either order. */
  const writing = useRef(Promise.resolve());
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-wide", width === "wide");
    return () => document.documentElement.removeAttribute("data-wide");
  }, [width]);
  const load = useCallback(async () => {
    const kept = await readPageWidth();
    if (chosen.current === null) setWidth(kept);
  }, []);
  /** Shown at once and kept; gives what went wrong when it can't be kept, or null. */
  const choose = useCallback(async (next: PageWidth): Promise<string | null> => {
    chosen.current = next;
    setWidth(next);
    setProblem(null);
    let why: string | null = null;
    writing.current = writing.current.then(async () => {
      if (chosen.current !== next) return;
      await writePageWidth(next).catch((e) => void (chosen.current === next && setProblem((why = describeError(e)))));
    });
    await writing.current;
    return why;
  }, []);
  return { width, choose, problem, load };
}
