// Whether two words are one Ukrainian noun or adjective in two forms: a page
// is named `Клієнти`, and a person types `у Клієнтах`. Not a dictionary: an
// ending is taken off, and the few consonants and vowels that change before one
// are put back (`книга` – `у книзі`, `Київ` – `у Києві`, `список` – `у списку`).
// Used only against names that are in the notebook, so a wrong pair needs a
// page whose name differs in its ending alone. Both words are folded
// (searchText.ts), so й is и here, ї is і, є is е and ґ is г.

const ENDINGS = [
  ...["ями", "ами", "ими", "іми", "ові", "еві", "ого", "ому", "іею"],
  ...["ам", "ям", "ах", "ях", "ою", "ею", "ом", "ем", "ів", "еи", "ии", "іи", "оі", "ім", "им", "их", "іх", "іі"],
  ...["а", "я", "у", "ю", "і", "и", "е", "о", "ь"],
];
/** What is left of a word without its ending is at least this long. */
const STEM = 3;
/** Before the ending -і: `книзі` is of `книга`, `поїздці` of `поїздка`. */
const SOFTENED: Record<string, string> = { ц: "к", з: "г", с: "х" };
const CYRILLIC = /^\p{Script=Cyrillic}/u;
const CONSONANT = "[бвгджзклмнпрстфхцчшщ]";
/** A last syllable that ends in a consonant: its і is о or е in other forms, … */
const CLOSED = new RegExp(`і(${CONSONANT}+)$`);
/** … and an о or е there may be in this form only. */
const FLEETING = new RegExp(`(${CONSONANT})[ое](${CONSONANT})$`);

const known = new Map<string, readonly string[]>();

/** What `word` may be without its ending. */
function stems(word: string): readonly string[] {
  let found = known.get(word);
  if (found) return found;
  const all = new Set([word, word.replace(CLOSED, "о$1"), word.replace(CLOSED, "е$1"), word.replace(FLEETING, "$1$2")]);
  for (const ending of ENDINGS) {
    if (!word.endsWith(ending)) continue;
    const stem = word.slice(0, -ending.length);
    all.add(stem);
    const before = SOFTENED[stem.at(-1) ?? ""];
    if (ending === "і" && before) all.add(stem.slice(0, -1) + before);
  }
  found = [...all].filter((stem) => stem.length >= STEM);
  if (known.size > 20_000) known.clear();
  known.set(word, found);
  return found;
}

/** The beginning all the forms of `word` have, for looking for any of them; the
 * word itself when it has no ending to take off. */
export function stemOf(word: string): string {
  if (!CYRILLIC.test(word)) return word.length > STEM + 1 ? singular(word) : word;
  const ending = ENDINGS.find((ending) => word.endsWith(ending) && word.length - ending.length >= STEM);
  if (!ending) return word;
  const stem = word.slice(0, -ending.length);
  // (Not з and с: `лісі` is of `ліс`.)
  return ending === "і" && stem.endsWith("ц") ? `${stem.slice(0, -1)}к` : stem;
}

const singular = (word: string) => word.replace(/'?s$/, "");

/** Whether `a` and `b`, both folded, are the same noun. */
export function sameNoun(a: string, b: string): boolean {
  if (a === b) return true;
  if (CYRILLIC.test(a) && CYRILLIC.test(b)) {
    const of = stems(b);
    return stems(a).some((stem) => of.includes(stem));
  }
  return /^[a-z][a-z']+$/.test(a) && /^[a-z][a-z']+$/.test(b) && singular(a) === singular(b);
}
