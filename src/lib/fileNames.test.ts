// The parts of fileNames.ts the shared table (test/contract/file-names.json,
// also run by cargo) can't hold: pasted-image names, which only the page
// side makes, and lone surrogates, which no Rust string can carry.

import { describe, expect, test } from "vitest";
import { assetFileName, pageFileName, pastedFileName, titleFor } from "./fileNames";

describe("pastedFileName", () => {
  const at = new Date(2026, 9, 25, 14, 30, 0);

  test("an image pasted without a name of its own gets a unique name in local time", () => {
    expect(pastedFileName("image.png", "image/png", at)).toBe("Pasted image 20261025143000.png");
    expect(pastedFileName("image.tiff", "image/tiff", at)).toBe("Pasted image 20261025143000.tiff");
    expect(pastedFileName("image.jpeg", "image/jpeg", at)).toBe("Pasted image 20261025143000.jpeg");
    expect(pastedFileName("IMAGE.PNG", "image/png", at)).toBe("Pasted image 20261025143000.png");
    expect(pastedFileName("image.png", "image/png", new Date(2026, 0, 5, 3, 4, 5))).toBe("Pasted image 20260105030405.png");
    // Every name docs/format-gaps.md lists (a Finder file named so is renamed too).
    for (const extension of ["png", "tif", "tiff", "jpg", "jpeg", "gif", "heic", "webp", "bmp"]) {
      expect(pastedFileName(`Image.${extension.toUpperCase()}`, "", at)).toBe(`Pasted image 20261025143000.${extension}`);
    }
  });

  test("with no name at all, the extension comes from the type", () => {
    expect(pastedFileName("", "image/png", at)).toBe("Pasted image 20261025143000.png");
    expect(pastedFileName("", "image/jpeg", at)).toBe("Pasted image 20261025143000.jpg");
    expect(pastedFileName("", "image/svg+xml", at)).toBe("Pasted image 20261025143000.svg");
    expect(pastedFileName("", "image/WebP", at)).toBe("Pasted image 20261025143000.webp");
    expect(pastedFileName("", "", at)).toBe("Pasted image 20261025143000.png");
    expect(pastedFileName("", "image/x-icon", at)).toBe("Pasted image 20261025143000.png");
  });

  test("a real file name (a file copied in Finder) is kept", () => {
    for (const name of ["photo.png", "image 2.png", "my image.png", "image.pdf", "image", "Pasted image 20250101000000.png"]) {
      expect(pastedFileName(name, "image/png", at)).toBe(name);
    }
  });
});

test("lone surrogates are dropped (no file system or Rust string can hold them)", () => {
  const high = String.fromCharCode(0xd800);
  const low = String.fromCharCode(0xdc00);
  expect(pageFileName(`a${high}b${low}`)).toBe("ab");
  expect(assetFileName(`${low}photo${high}.png`)).toBe("photo.png");
  // A title too: it gets the same control-character rules as a name.
  expect(titleFor(`a${high}/b${low}`, "a-b")).toBe("a/b");
  expect(titleFor(`a${high}b${low}`, "ab")).toBe(null);
  // A real pair (an emoji) is one character and stays.
  expect(pageFileName("a😀")).toBe("a😀");
});
