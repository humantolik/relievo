/** What an agent proposes, as its connector gives it. */
export interface Proposing {
  /** Where the page is, or, when none is there, where a new one goes. */
  page: string;
  why: string;
  /** Its whole new text. */
  text?: string;
  /** Where it moves to, and the name as a person would type it. */
  to?: string;
  name?: string;
  /** What the agent's app calls itself, and the connection it came through (the same,
   * when left out). */
  by?: string;
  client?: string;
  /** The ids of those it takes the place of. */
  replaces?: string[];
  /** UTC; now, when left out. */
  made?: string;
}
