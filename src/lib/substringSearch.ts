/**
 * Whether a text holds any of many strings, or which of them, in one pass over
 * the text (Aho–Corasick). It answers exactly what `needles.some((n) =>
 * text.includes(n))` (or `filter`) answers, matching UTF-16 code units as `includes` does,
 * but its time grows with the text, not with text × needles: the rename
 * pre-filter (`mayReferenceMoves` in linkRewrite.ts) looks for every name in a
 * moved folder, thousands of them, in every page.
 */
export interface SubstringSet {
  /** Whether `text` holds one of the strings. */
  foundIn(text: string): boolean;
  /** Which of the strings `text` holds, those inside another one too. */
  allIn(text: string): Set<string>;
}

export function substringSet(needles: Iterable<string>): SubstringSet {
  /** Each state's moves by code unit; state 0 is the start. */
  const next: Map<number, number>[] = [new Map()];
  /** Whether a string ends at the state, or at one its fail link leads to. */
  const ends: boolean[] = [false];
  /** The string that ends at the state itself. */
  const own = new Map<number, string>();
  let empty = false;
  for (const needle of needles) {
    if (needle.length === 0) empty = true;
    let state = 0;
    for (let i = 0; i < needle.length; i++) {
      const unit = needle.charCodeAt(i);
      let to = next[state].get(unit);
      if (to === undefined) {
        to = next.length;
        next.push(new Map());
        ends.push(false);
        next[state].set(unit, to);
      }
      state = to;
    }
    ends[state] = true;
    own.set(state, needle);
  }

  // Fail links, breadth first: the longest proper suffix of a state's string
  // that is also a state.
  const fail = new Array<number>(next.length).fill(0);
  const queue: number[] = [...next[0].values()];
  for (let head = 0; head < queue.length; head++) {
    const state = queue[head];
    for (const [unit, to] of next[state]) {
      let back = fail[state];
      while (back !== 0 && !next[back].has(unit)) back = fail[back];
      const found = next[back].get(unit);
      fail[to] = found !== undefined && found !== to ? found : 0;
      ends[to] ||= ends[fail[to]];
      queue.push(to);
    }
  }

  /** Calls `at` with each state where a string ends, until it answers true. */
  const scan = (text: string, at: (state: number) => boolean): boolean => {
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      const unit = text.charCodeAt(i);
      let to = next[state].get(unit);
      while (to === undefined && state !== 0) {
        state = fail[state];
        to = next[state].get(unit);
      }
      state = to ?? 0;
      if (ends[state] && at(state)) return true;
    }
    return false;
  };
  return {
    // "" is in every text, as `includes` says.
    foundIn: (text) => empty || scan(text, () => true),
    allIn(text) {
      const found = new Set<string>(empty ? [""] : []);
      scan(text, (state) => {
        // The strings that end here, the longest first, along the fail links.
        for (let s = state; s !== 0 && ends[s]; s = fail[s]) {
          const needle = own.get(s);
          if (needle !== undefined) found.add(needle);
        }
        return false;
      });
      return found;
    },
  };
}
