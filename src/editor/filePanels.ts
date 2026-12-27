// The open panel of a file input on the page (the image block's "Upload
// file", an inline image's "Upload") is the app's own, meant to be a sheet
// on the app's window, macOS's usual way, so it opens on that window (not
// yet seen in a real window; panels.rs). The webview's own panel can't be
// one: wry shows it app-modal (`runModal`), centred on the main display, and
// ignores the input's `accept`.
//
// A click on a file input (a label's click reaches its input as one) is
// taken in the capture phase and only its default is prevented, so the
// webview never opens its panel. The app's panel (`pick`, the pick_files
// command) answers with the files' bytes; they are handed to the input as
// the webview would (its `files`, then `input` and `change`), so whatever
// listens to the input (Milkdown's image components, then
// PageSession.#uploadImage) works as before. Picking writes nothing.

import type { PanelFilter, PickedFile, PickFiles } from "../lib/api";

/** Image file extensions WebKit on macOS shows, for `accept="image/*"`. */
const IMAGE_EXTENSIONS = [
  "apng",
  "avif",
  "bmp",
  "gif",
  "heic",
  "heif",
  "ico",
  "jfif",
  "jpeg",
  "jpg",
  "jxl",
  "png",
  "svg",
  "tif",
  "tiff",
  "webp",
];

/** The types a picked file gets by its extension, as the webview gives them. */
const TYPES: Record<string, string> = {
  apng: "image/apng",
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  ico: "image/x-icon",
  jfif: "image/jpeg",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  jxl: "image/jxl",
  png: "image/png",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
};

/** The extensions an image MIME type names (`image/jpeg` → jpg, jpeg, jfif). */
const imageType = (type: string): string[] =>
  Object.entries(TYPES)
    .filter(([ext, t]) => t === type && IMAGE_EXTENSIONS.includes(ext))
    .map(([ext]) => ext);

/**
 * What an input's `accept` lets the person pick, as the panel's filter:
 * `image/*`, image types (`image/png`) and extensions (`.png`). Anything
 * else in it (`application/pdf`, `audio/*`) makes no filter at all, so every
 * file can be picked, as the webview's panel allowed.
 */
export function acceptFilter(accept: string): PanelFilter | null {
  const tokens = accept
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const extensions: string[] = [];
  let images = true;
  for (const token of tokens) {
    let found: string[];
    if (token === "image/*") found = IMAGE_EXTENSIONS;
    else if (token.startsWith("image/")) found = imageType(token);
    else if (/^\.[^./\\]+$/.test(token)) {
      found = [token.slice(1)];
      images &&= IMAGE_EXTENSIONS.includes(found[0]);
    } else found = [];
    if (found.length === 0) return null;
    for (const ext of found) if (!extensions.includes(ext)) extensions.push(ext);
  }
  return { name: images ? "Images" : "Files", extensions };
}

function toFile(picked: PickedFile): File {
  const binary = atob(picked.dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const dot = picked.name.lastIndexOf(".");
  const type = dot > 0 ? (TYPES[picked.name.slice(dot + 1).toLowerCase()] ?? "") : "";
  return new File([bytes], picked.name, { type, ...(picked.lastModified !== null && { lastModified: picked.lastModified }) });
}

export interface FilePanelOptions {
  /** Shows the app's open panel; null when it is cancelled. */
  pick: PickFiles;
  /** The panel couldn't be shown, or a picked file couldn't be read. */
  onError: (error: unknown) => void;
}

/**
 * Routes every file input inside `root` to the app's own open panel.
 * Returns a function that stops it.
 */
export function routeFilePanels(root: HTMLElement, { pick, onError }: FilePanelOptions): () => void {
  /** A panel is up: a second click opens no other. */
  let busy = false;

  const choose = async (input: HTMLInputElement) => {
    busy = true;
    let picked: PickedFile[] | null;
    try {
      picked = await pick({ multiple: input.multiple, filter: acceptFilter(input.accept) });
    } catch (e) {
      // Its page may be gone by now: the error is said only where it stands.
      if (input.isConnected) onError(e);
      return;
    } finally {
      busy = false;
    }
    // Closed meanwhile (the page was left, the block removed): nothing to give it.
    if (!input.isConnected) return;
    if (!picked || picked.length === 0) {
      input.dispatchEvent(new Event("cancel", { bubbles: true }));
      return;
    }
    try {
      const files = new DataTransfer();
      for (const p of input.multiple ? picked : picked.slice(0, 1)) files.items.add(toFile(p));
      input.files = files.files;
    } catch (e) {
      // An answer that can't be made into files (not the shape pick_files
      // gives, test/contract/pick-files.json) is said like any failure,
      // never dropped unseen.
      onError(e);
      return;
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const onClick = (e: MouseEvent) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    e.preventDefault();
    if (input.disabled || busy) return;
    void choose(input);
  };

  root.addEventListener("click", onClick, true);
  return () => root.removeEventListener("click", onClick, true);
}
