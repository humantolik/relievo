/** The keys of the sidebar's lists ("This page", "Tasks"): the arrows, Home and End
 * go from button to button (a box is its row's), Escape leaves. */
export function listKeys(e: React.KeyboardEvent, list: HTMLElement | null, onLeave: () => void) {
  const all = Array.from(list?.querySelectorAll<HTMLElement>('button:not([role="checkbox"])') ?? []);
  const now = all.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: all.length - 1 }[e.key];
  if (to !== undefined) all[Math.max(0, Math.min(to, all.length - 1))]?.focus();
  else if (e.key === "Escape") onLeave();
  else return;
  e.preventDefault();
  e.stopPropagation();
}
