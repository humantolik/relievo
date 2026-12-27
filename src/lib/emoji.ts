// Whether a page's `icon:` is an emoji (FORMAT "Frontmatter keys").

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** A pictograph, a flag's letters or a keycap (digits alone count as `\p{Emoji}`, so that isn't used). */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** FORMAT: 1–3 emoji, counted as they're displayed (a flag is one). */
export function isEmoji(value: string): boolean {
  const shown = Array.from(graphemes.segment(value), (s) => s.segment);
  return shown.length >= 1 && shown.length <= 3 && shown.every((s) => EMOJI.test(s));
}
