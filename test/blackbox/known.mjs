// The app failures already found (RESULTS.md, docs/blackbox-report-2026-11-24.md),
// recognised from a finding's text, so a random run that runs into one of them
// says which entry it hit instead of failing as if it were new. Each entry's
// own expected-failure test is its repro (repros/BB-*.json).

// (The round-trip entries, BB-03 to 10, counted only for the page just typed
// or pasted into: see git history for the helpers, `meaningHere` and the rest.)

export const KNOWN = [
  // BB-01 and BB-02 are fixed (2026-11-24), BB-03 to BB-10 (2026-12-01, the
  // round trip's edit pass), BB-11 (2026-12-01: the app asks before a page
  // takes the name of a page in another folder) and BB-14 (2026-12-01: a
  // page focused without a caret, focusCaret.ts): their recognisers are
  // gone, so a seeded run that meets one again fails.
  {
    // A typed name with diacritics that came out without one (`Ünïcödé 13`
    // → `Ünïcodé 13.md`), and everything the same step reports about it.
    // Intermittent; whether the app or the typing loses the mark isn't
    // settled (report, BB-12).
    entry: "BB-12",
    test: (f, all) => {
      const typed = f.step?.name;
      if (!["rename", "newPage", "newSubpage"].includes(f.step?.op) || typeof typed !== "string") return false;
      const bare = (x) => x.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
      if (bare(typed) === typed) return false;
      const near = (text) =>
        [...String(text).matchAll(/"([^"]+?)(?:\.md)?"/g)].some(([, p]) => {
          const base = p.split("/").pop();
          return base !== typed && bare(base) === bare(typed) && base.startsWith(typed[0]);
        });
      return (all || [f]).some((x) => x.step?.n === f.step?.n && near(x.what));
    },
  },
];

// Not the app's doing: text the test typed at the very end of a page that
// ends with a block id (`^id`) becomes part of that id, as it would for a
// person, so links to the block stop finding it.
// Likewise text typed into a heading renames that heading for a person too.
export const TEST_ARTIFACTS = [
  (f) =>
    f.harm === "breaks links" &&
    /heading/.test(f.what) &&
    ["type", "paste"].includes(f.step?.op) &&
    f.detail?.dest === f.step?.page,
];

export function isTestArtifact(f) {
  return TEST_ARTIFACTS.some((t) => t(f));
}

// all: the run's findings, so an entry that needs a companion finding in the
// same step can check for it.
export function knownEntry(f, all = null) {
  const hit = (k, x, findings = null) => {
    try {
      return k.test(x, findings);
    } catch {
      return false;
    }
  };
  const k = KNOWN.find((k) => hit(k, f, all));
  if (!k) return null;
  if (k.needsSameStep) {
    const partner = KNOWN.filter((p) => p.entry === k.needsSameStep && !p.needsSameStep);
    const same = (all || []).filter((x) => x !== f && x.step?.n === f.step?.n);
    if (!same.some((x) => partner.some((p) => hit(p, x)))) return null;
  }
  return k.entry;
}

/** Whether `f` is `entry` by that entry's own recognisers (an entry the
 * first match in KNOWN would name differently still counts: a split code
 * span also adds a line break). */
export function isEntry(f, entry, all = null) {
  const hit = (k, x, findings = null) => {
    try {
      return k.test(x, findings);
    } catch {
      return false;
    }
  };
  return KNOWN.some((k) => {
    if (k.entry !== entry || !hit(k, f, all)) return false;
    if (!k.needsSameStep) return true;
    const partner = KNOWN.filter((p) => p.entry === k.needsSameStep && !p.needsSameStep);
    return (all || []).some((x) => x !== f && x.step?.n === f.step?.n && partner.some((p) => hit(p, x)));
  });
}

// Seeded runs listed here fail today in a way no entry above recognises.
export const SEEDED = {};
