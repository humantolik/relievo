// The colour of a section, from the points of its icon. (What the system's own
// emoji give is in ui/looks.browser.test.tsx: only a browser can draw them.)

import { describe, expect, test } from "vitest";
import { HUES, hueOf, type Hue } from "./iconHue";

type Rgb = [number, number, number];

/** CSS Color 4's way from OKLCH to sRGB bytes. */
function rgb(l: number, c: number, h: number): Rgb {
  const [a, b] = [c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
  const [x, y, z] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3) as Rgb;
  return [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z].map((v) =>
    Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))),
  ) as Rgb;
}

/** A picture of so many points of each colour; `alpha` 255 unless given. */
const points = (...parts: [count: number, colour: Rgb, alpha?: number][]) =>
  new Uint8ClampedArray(parts.flatMap(([count, colour, alpha = 255]) => Array.from({ length: count }, () => [...colour, alpha]).flat()));

const at = (hue: number) => rgb(0.65, 0.1, hue);

describe("hueOf: the hue most of an icon's colour is in", () => {
  test.each(Object.entries(HUES) as [Hue, number][])("%s, at %i degrees, a little off it too", (name, degrees) => {
    for (const off of [-9, 0, 9]) expect(hueOf(points([100, at(degrees + off)])), `${off}`).toBe(name);
  });

  test("over the circle's end the nearest is the nearest: 2° is pink, though red is the smaller number away; 12° is red", () => {
    expect(hueOf(points([100, at(355)]))).toBe("pink");
    expect(hueOf(points([100, at(2)]))).toBe("pink");
    expect(hueOf(points([100, at(12)]))).toBe("red");
  });

  test("grey, black, white and nothing at all have none", () => {
    for (const grey of [[0, 0, 0], [255, 255, 255], [128, 128, 128], [120, 124, 130]] as Rgb[]) expect(hueOf(points([100, grey]))).toBeNull();
    expect(hueOf(points([100, at(27), 0]))).toBeNull();
    expect(hueOf(points())).toBeNull();
  });

  test("a spot of colour on a grey icon isn't its colour; an eighth of it is", () => {
    expect(hueOf(points([92, [60, 60, 60]], [8, at(27)]))).toBeNull();
    expect(hueOf(points([85, [60, 60, 60]], [15, at(27)]))).toBe("red");
  });

  test("of two colours the one there is more of, and of two shades of one, both", () => {
    expect(hueOf(points([40, at(248)], [60, at(152)]))).toBe("green");
    // Two greens side by side are more than the one blue.
    expect(hueOf(points([45, at(248)], [30, at(148)], [30, at(157)]))).toBe("green");
  });

  test("what is seen through at an edge counts for nothing", () => {
    expect(hueOf(points([30, at(248)], [100, at(27), 100]))).toBe("blue");
  });
});
