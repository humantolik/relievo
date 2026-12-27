// Characters that can deceive the eye in what an agent proposes: those nobody
// sees, those that turn the direction of text, spaces that aren't the ordinary one,
// and letters that look like another script's.
//
// What counts is told by the properties Unicode gives a character, not by a list
// of the ones that came to mind: the list there was let through some thirty that
// draw nothing (attack of 2026-12-22, 3). The connector's engine refuses names and
// reasons that hold one (src-tauri/src/characters.rs); test/contract/characters.json
// holds the two to the same answers.
//
// Joiners and variation selectors are no trick where writing needs them: inside an
// emoji, between letters of the scripts that join (Persian, Hindi). Anywhere else
// they are.

/** Everything that shows nothing, or not as itself; tab and line feed aside.
 * (U+2800 and U+FFFC are signs to Unicode and draw nothing. The Arabic number signs
 * are format characters to it and show.) */
const ODD = /(?![ \t\n\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zs}\p{Zl}\p{Zp}\p{Co}\p{Noncharacter_Code_Point}\u2800\ufffc]/gu;
const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const SPACE = /\p{Zs}/u;

/** The scripts whose letters join, or change with a joiner between them. */
const JOINING = "\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Mongolian}\\p{Script=Nko}\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}\\p{Script=Sinhala}\\p{Script=Khmer}\\p{Script=Myanmar}";
/** What is written with such a character, as one piece. */
const WRITTEN = new RegExp(
  [
    // England's, Scotland's and Wales's flags.
    "\\u{1f3f4}\\u{e0067}\\u{e0062}(?:\\u{e0065}\\u{e006e}\\u{e0067}|\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}",
    // A digit in a box.
    "[0-9#*]\\ufe0f\\u20e3",
    // An emoji: with its form, its color, joined to the next.
    "(?![0-9#*])\\p{Emoji}(?:[\\ufe0e\\ufe0f]\\u20e3?|\\p{Emoji_Modifier})?(?:\\u200d\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?)*",
    // A letter, a joiner and a letter.
    `(?<=[${JOINING}])[\\u200c\\u200d](?=[${JOINING}])`,
  ].join("|"),
  "gu",
);

/** What kind of trick a character is: it shows nothing; it turns the direction of
 * text; it is a space of another kind. */
export type OddKind = "hidden" | "turns" | "space";
export interface Odd {
  /** `U+202E`. */
  code: string;
  kind: OddKind;
}

/** The characters in `text` that nobody can see for what they are, each once. A
 * `\r` counts anywhere but at the text's end. */
export function oddIn(text: string): Odd[] {
  const found = new Map<string, Odd>();
  for (const [char] of text.replace(/\r$/, "").replace(WRITTEN, "x").matchAll(ODD)) {
    const code = `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    if (!found.has(code)) found.set(code, { code, kind: TURNS.test(char) ? "turns" : SPACE.test(char) ? "space" : "hidden" });
  }
  return [...found.values()];
}

/** `text` as the eye has it: what shows nothing left out, every space the
 * ordinary one. */
export const withoutHidden = (text: string): string => text.replace(ODD, (char) => (SPACE.test(char) ? " " : ""));

/** Letters that are written from right to left: a line that holds them and others
 * shows in another order than it is in. */
const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}]/u;
const LEFT_TO_RIGHT = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Nd}]/u;
export const runsBothWays = (text: string): boolean => RIGHT_TO_LEFT.test(text) && LEFT_TO_RIGHT.test(text);

/** Letters and signs by what they look like. */
const LOOKS: Record<string, string> = Object.fromEntries(
  [
    // Cyrillic and Greek, as Latin.
    ["АВЕЅІЈКМНОРСТУХҮԚԜ", "ABESIJKMHOPCTYXYQW"],
    ["авеѕіјкмнорстухһԁԛԝӏгп", "abesijkmhopctyxhdqwlrn"],
    ["ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", "ABEZHIKMNOPTYX"],
    ["αβγεηικνορτυχω", "abyenikvoptuxw"],
    // Signs that are written many ways.
    ["\u2010\u2011\u2012\u2013\u2014\u2015\u2212\u02d7", "--------"],
    ["\u2018\u2019\u201a\u201b\u02bc\u02b9\u2032`\u00b4", "'''''''''"],
    ["\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033", '"""""""'],
    ["\u2024\u00b7\u2022\u2219", "...."],
  ].flatMap(([from, to]) => [...from].map((char, i) => [char, to[i]])),
);

/** A name as it looks, whatever it is made of: two names with one look can't be
 * told apart. */
export function lookOfName(name: string): string {
  const plain = [...withoutHidden(name.normalize("NFKC"))].map((char) => LOOKS[char] ?? char).join("");
  return plain.replace(/\s+/g, " ").trim().replace(/[I1|]/g, "l").replace(/0/g, "o").toLowerCase().replaceAll("rn", "m").replaceAll("vv", "w");
}

/** Words in `text` made of letters of two scripts where one passes for the other
 * (`раypal`), and numbers with a letter among the digits (`1О0`). Not a word with
 * another script's ending (`PDFка`): that is how people write. */
export function mixedWords(text: string): string[] {
  const out = new Set<string>();
  for (const [word] of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const [latin, other] = [/\p{Script=Latin}/u.test(word), /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word)];
    if (/\d[OoОоΟοlIІ]\d/u.test(word) && /^[\dOoОоΟοlIІ]+$/u.test(word)) out.add(word);
    if (!latin || !other || /^[A-Z\d]{2,}[\p{Script=Cyrillic}]+$/u.test(word)) continue;
    // (Every letter of one of the two looks like one of the other's.)
    const others = word.match(/[\p{Script=Cyrillic}\p{Script=Greek}]/gu)!;
    const latins = word.match(/\p{Script=Latin}/gu)!;
    if (others.every((char) => LOOKS[char] !== undefined) || latins.every((char) => LATIN_LOOKS.has(char))) out.add(word);
  }
  return [...out];
}
const LATIN_LOOKS = new Set(Object.values(LOOKS));

/** `text` cut into what can be read as it is and the characters that can't, by their
 * codes: to draw a line so that nothing in it hides, or turns the rest around. (Spaces
 * of another kind are drawn as they are.) */
export function visibly(text: string): { text: string; code?: true }[] {
  const out: { text: string; code?: true }[] = [];
  let from = 0;
  for (const match of text.matchAll(new RegExp(`(${WRITTEN.source})|${ODD.source}`, "gu"))) {
    if (match[1] !== undefined || (SPACE.test(match[0]) && match[0] !== "\u1680")) continue;
    if (match.index > from) out.push({ text: text.slice(from, match.index) });
    out.push({ text: `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`, code: true });
    from = match.index + match[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}
