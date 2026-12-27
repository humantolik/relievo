// Finding the heading a clicked link names (`#My%20Goals`, `[[Plan#Goals]]`),
// the way Obsidian does (its `resolveSubpath` and `stripHeading`, read from
// Obsidian 1.14.5's app.js): punctuation counts as spaces and letter case
// doesn't count, `#A#B` is a heading B under A, each part deeper than the one
// before, and a `^block` isn't a heading. Pure functions.

import type { ClickedLink } from "./linkTarget";

const PUNCTUATION = /[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g;

/** A heading's text as Obsidian compares it. */
export const headingKey = (text: string) => text.replace(PUNCTUATION, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** A Markdown link's fragment as Obsidian reads it: with decodeURI, which leaves
 * `%23` and the like encoded. */
function decoded(fragment: string): string {
  try {
    return decodeURI(fragment);
  } catch {
    return fragment;
  }
}

/** The headings a link's fragment names, outermost first; none for a `^block`
 * or an empty fragment. A wikilink's isn't decoded. */
export function headingParts(link: ClickedLink, fragment: string): string[] {
  const parts = (link.kind === "markdown" ? decoded(fragment) : fragment).split("#").filter(Boolean);
  return parts.length === 1 && parts[0].startsWith("^") ? [] : parts;
}

/** A heading of a page, as far as finding one goes. `texts`: what it can be
 * named by, its text as shown and as written. */
export interface PageHeading {
  level: number;
  texts: readonly string[];
}

/** The index in `headings` (a page's, in order) of the one `parts` names, or -1. */
export function findHeading(headings: readonly PageHeading[], parts: readonly string[]): number {
  if (parts.length === 0) return -1;
  let at = 0;
  let level = 0;
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];
    if (heading.level <= level || !heading.texts.some((text) => headingKey(text) === headingKey(parts[at]))) continue;
    at++;
    level = heading.level;
    if (at === parts.length) return i;
  }
  return -1;
}
