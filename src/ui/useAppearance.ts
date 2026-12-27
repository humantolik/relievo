import { useCallback, useEffect, useRef, useState } from "react";
import { chooseAppearance, chosenAppearance, describeError, type Appearance } from "../lib/api";

/** What is said of a choice, the look or light and dark, that is shown and couldn't be written to the settings. */
export const notKept = (why: string) => `The choice couldn't be kept, so it lasts until the app is closed. ${why}`;

/** Light or dark over what macOS says (null: as macOS has it). Rust gives it to the
 * window first and then keeps it, so one that can't be kept is shown all the same. */
export function useAppearance() {
  const [appearance, setAppearance] = useState<Appearance>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** One at a time: two could be shown and written in either order. */
  const choosing = useRef(Promise.resolve());
  /** One chosen before the kept one was read stands. */
  const chose = useRef(false);
  useEffect(() => {
    void chosenAppearance().then((kept) => chose.current || setAppearance(kept), () => undefined);
  }, []);
  /** Gives what went wrong, or null. */
  const choose = useCallback((next: Appearance): Promise<string | null> => {
    chose.current = true;
    setAppearance(next);
    const done = choosing.current
      .then(() => chooseAppearance(next))
      .then(
        () => null,
        (e: unknown) => describeError(e),
      );
    choosing.current = done.then(setProblem);
    return done;
  }, []);
  return { appearance, choose, problem };
}
