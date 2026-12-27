import { describe, expect, test } from "vitest";
import { imageSize, joinImageAlt, resizedTo, splitImageAlt } from "./imageAlt";

describe("splitImageAlt", () => {
  test.each([
    ["photo|300", "photo", "300"],
    ["photo|300x200", "photo", "300x200"],
    ["|300", "", "300"],
    ["a|b|300", "a|b", "300"],
    ["0300", "0300", null],
    ["photo", "photo", null],
    ["", "", null],
    // Only digits right after the last `|` at the very end are a size.
    ["photo |300 ", "photo |300 ", null],
    ["photo|300px", "photo|300px", null],
    ["photo|x200", "photo|x200", null],
    ["photo|300X200", "photo|300X200", null],
    ["photo|", "photo|", null],
  ])("%j is caption %j and size %j", (alt, caption, size) => {
    expect(splitImageAlt(alt)).toEqual({ caption, size });
    // Joined back, it is the same text.
    expect(joinImageAlt(caption, size)).toBe(alt);
  });
});

describe("imageSize", () => {
  test.each([
    ["300", { width: 300, height: null }],
    ["300x200", { width: 300, height: 200 }],
    ["0", null],
    ["0x5", null],
    [null, null],
  ])("%j", (size, dims) => {
    expect(imageSize(size)).toEqual(dims);
  });
});

describe("resizedTo", () => {
  test("a width alone becomes the new width", () => {
    expect(resizedTo("300", 240)).toBe("240");
    expect(resizedTo(null, 240)).toBe("240");
  });

  test("a width and height keep their proportion", () => {
    expect(resizedTo("300x200", 150)).toBe("150x100");
    expect(resizedTo("300x200", 100)).toBe("100x67");
  });

  test("never below one pixel", () => {
    expect(resizedTo("300x1", 10)).toBe("10x1");
    expect(resizedTo(null, 0.2)).toBe("1");
  });
});
