// The colour of a section: the one its icon has most of, as one of nine named
// hues, or null for an icon that is grey, black or white. A section is a top-level
// page, and its `icon:` is in the file already (FORMAT "Frontmatter keys"), so
// nothing more is kept anywhere: what is worked out here is remembered by icon, in
// memory, and can always be worked out again. It stays when pages are reordered or
// renamed, and changes only with the icon.
//
// The icon is drawn once, small, off screen. A picture as an icon gives no colour.

/** The nine, and where each is on the colour circle (OKLCH, as look.css has them). */
export const HUES = { red: 27, orange: 52, amber: 82, olive: 118, green: 152, teal: 195, blue: 248, violet: 292, pink: 345 } as const;

export type Hue = keyof typeof HUES;

/** What a person reads for one. */
export const hueName = (hue: Hue) => hue[0]!.toUpperCase() + hue.slice(1);

/** Paler than this a point counts as grey. */
const LEAST_CHROMA = 0.05;
/** So much of an icon has to be coloured at all. */
const LEAST_COLOURED = 0.12;
const BIN = 10;
const BINS = 360 / BIN;

const linear = (byte: number) => {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

const away = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** The hue most of the colour in a picture is in (`data`: its points, four bytes
 * each), as the nearest of the nine; null when hardly any of it has a colour. */
export function hueOf(data: Uint8ClampedArray): Hue | null {
  const bins = new Array<number>(BINS).fill(0);
  let solid = 0;
  let coloured = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    solid++;
    const [r, g, b] = [linear(data[i]!), linear(data[i + 1]!), linear(data[i + 2]!)];
    // CSS Color 4's way from sRGB to Oklab.
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const chroma = Math.hypot(x, y);
    if (chroma < LEAST_CHROMA) continue;
    coloured++;
    const at = Math.floor(((Math.atan2(y, x) * 180) / Math.PI + 360) / BIN) % BINS;
    bins[at] = bins[at]! + chroma;
  }
  if (solid === 0 || coloured / solid <= LEAST_COLOURED) return null;
  // The three bins side by side that hold the most, and where in them it lies.
  const beside = (i: number, step: number) => bins[(i + step + BINS) % BINS]!;
  let most = 0;
  let at = 0;
  for (let i = 0; i < BINS; i++) {
    const sum = beside(i, -1) + bins[i]! + beside(i, 1);
    if (sum > most) [most, at] = [sum, i];
  }
  const hue = (at * BIN + BIN / 2 + (BIN * (beside(at, 1) - beside(at, -1))) / most + 360) % 360;
  return (Object.keys(HUES) as Hue[]).reduce((a, b) => (away(HUES[a], hue) <= away(HUES[b], hue) ? a : b));
}

/** How tall it is drawn, and the room around it. */
const DRAWN = 38;
const ROOM = 5;

const known = new Map<string, Hue | null>();
let canvas: HTMLCanvasElement | null = null;

/** The points of an emoji (up to three of them) as the system draws it. */
function points(emoji: string): Uint8ClampedArray | null {
  canvas ??= document.createElement("canvas");
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return null;
  const font = `${DRAWN}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  pen.font = font;
  // (Setting its size clears it, and forgets how it draws.)
  canvas.width = Math.ceil(pen.measureText(emoji).width) + 2 * ROOM;
  canvas.height = DRAWN + 2 * ROOM;
  pen.font = font;
  pen.textBaseline = "middle";
  pen.fillText(emoji, ROOM, canvas.height / 2 + 2);
  return pen.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** The hue of an emoji; drawn the first time it is asked for. */
export function iconHue(emoji: string): Hue | null {
  let hue = known.get(emoji);
  if (hue === undefined) {
    try {
      const drawn = points(emoji);
      hue = drawn && hueOf(drawn);
    } catch {
      hue = null;
    }
    known.set(emoji, hue);
  }
  return hue;
}

/** The hue of an emoji if it has been worked out; undefined if not. */
export const knownHue = (emoji: string): Hue | null | undefined => known.get(emoji);
