import { useEffect, useState } from "react";

/** What takes less than this says nothing: words that come and go in a blink
 * only make the window flicker. */
export const SLOW_MS = 300;

/** Whether `working` has been true for SLOW_MS. */
export function useSlow(working: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [working]);
  return slow;
}
