/** When a version was kept, as a person says it: "Today 14:05", "Yesterday
 * 18:04", "Monday 09:12", "3 December 09:12". */
export function versionTime(at: number, now = Date.now()): string {
  const [then, today] = [new Date(at), new Date(now)];
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // (Rounded: a day the clocks change on isn't 24 hours.)
  const days = Math.round((day(today) - day(then)) / 86_400_000);
  // (The hours as the Mac writes them, 24 or 12.)
  const time = then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const named = (options: Intl.DateTimeFormatOptions) => `${then.toLocaleDateString("en-GB", options)} ${time}`;
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  if (days > 1 && days < 7) return named({ weekday: "long" });
  return named({ day: "numeric", month: "long", ...(then.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}
