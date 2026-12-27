/** What is typed while the page it is meant for isn't there yet: a page being
 * made, or renamed from its title, is ready a moment after Enter, and people go
 * on typing. */
export interface TypeAhead {
  /** Stops catching; what was typed since, Enter as "\n". */
  end(): string;
  /** What was typed for a page that a question keeps from being made. */
  waiting?: string;
}

/** Whether the keyboard is still where the page is, not in the sidebar, the search
 * or a dialog. */
export const isAtPage = () => document.activeElement === null || document.activeElement === document.body || (document.activeElement.closest(".editor-pane") !== null && !document.activeElement.matches("input, textarea"));

/** Catches the letters, Enter and Backspace typed from now on, before anything
 * else sees them. Shortcuts, Escape and Tab go where they always go. It stops by
 * itself when the person goes elsewhere (a click, the search): what is typed there
 * is for there. */
export function catchTyping(): TypeAhead {
  let typed: string[] = [];
  const stop = () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("focusin", onFocus);
  };
  const onFocus = () => {
    if (!isAtPage()) stop();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.isComposing) return;
    if (e.key === "Enter") typed.push("\n");
    else if (e.key === "Backspace") typed.pop();
    else if ([...e.key].length === 1) typed.push(e.key);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("focusin", onFocus);
  return {
    end: () => {
      stop();
      const text = typed.join("");
      typed = [];
      return text;
    },
  };
}
