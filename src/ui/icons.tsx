/** The window's icons: thin lines in a 16 px square, in the colour of the text
 * around them. The button they are on has the name. */
const icon = (lines: string, thick = 1.5) =>
  function Icon({ className }: { className?: string }) {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className={className}>
        <path d={lines} fill="none" stroke="currentColor" strokeWidth={thick} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  };

/** What an agent would write into a page. */
export const Pencil = icon("M3 13l.7-3L10.6 3.1a1.35 1.35 0 0 1 1.9 0l.4.4a1.35 1.35 0 0 1 0 1.9L6 12.3 3 13zM9.4 4.3l2.3 2.3");
export const Plus = icon("M8 3v10M3 8h10");
export const Refresh = icon("M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3");
export const SidebarIcon = icon("M3.2 3h9.6c.8 0 1.4.6 1.4 1.4v7.2c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4V4.4C1.8 3.6 2.4 3 3.2 3zM6.2 3v10");
export const Smile = icon("M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0M5.4 9.6c1.3 1.9 3.9 1.9 5.2 0M6 6.2v.2M10 6.2v.2");
export const Folder = icon("M1.8 4.5c0-.8.6-1.4 1.4-1.4h3l1.4 1.6h5.2c.8 0 1.4.6 1.4 1.4v5.6c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z");
export const Trash = icon("M2.5 4.2h11M6.2 4.2V2.8h3.6v1.4M3.8 4.2l.6 9h7.2l.6-9");
export const Sliders = icon("M2.2 5h6.3M12.3 5h1.5M2.2 11h1.5M7.5 11h6.3M12.3 5a1.9 1.9 0 1 1-3.8 0 1.9 1.9 0 0 1 3.8 0M7.5 11a1.9 1.9 0 1 1-3.8 0 1.9 1.9 0 0 1 3.8 0");
export const Search = icon("M11.25 6.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0M10.2 10.2l3.6 3.6");
export const ChevronRight = icon("M6.25 4.25 10 8l-3.75 3.75");
export const ChevronUp = icon("M3.75 10 8 5.75 12.25 10");
/** One thing in the place of another. */
export const Swap = icon("M3 5.75h9.25M9.75 3.25l2.5 2.5-2.5 2.5M13 10.25H3.75M6.25 7.75l-2.5 2.5 2.5 2.5");
export const ChevronDown = icon("M3.75 6 8 10.25 12.25 6");
/** The sidebar's arrow: 12 px tall and as dark as the names (the owner, Phase 3), its line
 * as thick as theirs and its point round. */
export const RowArrow = icon("M5.5 2.5l4.7 4.9a.86.86 0 0 1 0 1.2l-4.7 4.9");
export const Close = icon("M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5");
export const Back = icon("M10 3.5 5.5 8l4.5 4.5");
export const Forward = icon("M6 3.5 10.5 8 6 12.5");
