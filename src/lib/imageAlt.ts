// An image's size in its alt text, as Obsidian writes it (FORMAT "Other
// blocks": `![photo|300](…)`): `|W` or `|WxH` at the very end of the alt text,
// in pixels. What comes before it is the caption. Only digits right after
// the last `|`, up to the end, are a size; anything else is caption text.
//
// The size is kept as the text it was (`|0300` stays `0300`), so joining the
// two gives the alt text back byte for byte.

const SIZE = /\|(\d+(?:x\d+)?)$/;

export interface SplitAlt {
  caption: string;
  /** The text after the `|` (`300`, `300x200`), or null without a size. */
  size: string | null;
}

export function splitImageAlt(alt: string): SplitAlt {
  const match = SIZE.exec(alt);
  return match ? { caption: alt.slice(0, match.index), size: match[1] } : { caption: alt, size: null };
}

export function joinImageAlt(caption: string, size: string | null): string {
  return size === null ? caption : `${caption}|${size}`;
}

/** The size in pixels, or null when there is none (or it is 0). */
export function imageSize(size: string | null): { width: number; height: number | null } | null {
  if (size === null) return null;
  const [w, h] = size.split("x").map(Number);
  if (!(w > 0)) return null;
  return { width: w, height: h > 0 ? h : null };
}

/** The size after resizing to `width` pixels: a height, if there was one,
 * keeps its proportion to the width. */
export function resizedTo(size: string | null, width: number): string {
  const w = Math.max(1, Math.round(width));
  const old = imageSize(size);
  if (!old?.height) return String(w);
  return `${w}x${Math.max(1, Math.round((old.height * w) / old.width))}`;
}
