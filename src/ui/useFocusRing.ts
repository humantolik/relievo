import { useEffect } from "react";

/** The ring around what has the keyboard is for the keyboard: it goes while the
 * mouse is used, and any key brings it back. WebKit keeps it on the button a
 * menu was opened from, or puts it on a menu's first line, when nobody has
 * touched a key. look.css reads `data-pointer`; the focus itself never moves. */
export function useFocusRing() {
  useEffect(() => {
    const root = document.documentElement;
    const onPointer = () => root.toggleAttribute("data-pointer", true);
    const onKey = () => root.removeAttribute("data-pointer");
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
      onKey();
    };
  }, []);
}
