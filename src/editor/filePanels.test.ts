import { describe, expect, test } from "vitest";
import { acceptFilter } from "./filePanels";

describe("acceptFilter: what a file input's `accept` lets the open panel offer", () => {
  test("image/* offers the images WebKit shows", () => {
    const filter = acceptFilter("image/*");
    expect(filter?.name).toBe("Images");
    expect(filter?.extensions).toEqual(expect.arrayContaining(["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "avif", "tiff"]));
    expect(filter?.extensions).not.toContain("pdf");
  });

  test("image types and extensions, in any letter case, offer just those", () => {
    expect(acceptFilter("image/PNG, .JPG")).toEqual({ name: "Images", extensions: ["png", "jpg"] });
    expect(acceptFilter("image/jpeg")).toEqual({ name: "Images", extensions: ["jfif", "jpeg", "jpg"] });
    expect(acceptFilter(".pdf,.png,.pdf")).toEqual({ name: "Files", extensions: ["pdf", "png"] });
  });

  test("nothing, or anything it can't name, offers every file", () => {
    expect(acceptFilter("")).toBeNull();
    expect(acceptFilter(" , ")).toBeNull();
    expect(acceptFilter("application/pdf")).toBeNull();
    expect(acceptFilter("audio/*")).toBeNull();
    expect(acceptFilter("image/*,video/*")).toBeNull();
    expect(acceptFilter("image/x-unknown")).toBeNull();
    expect(acceptFilter("./x")).toBeNull();
  });
});
