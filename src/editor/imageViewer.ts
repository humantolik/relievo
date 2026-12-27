// A picture from the web, shown whole over the page (the owner's "Pictures
// from the internet", PLAN 2026-11-17; decided 2026-12-01, docs/DECISIONS.md):
// in the page a web image is a preview at most 240 px tall with a small
// marker naming the site it comes from (images.ts, images.css); a click on the
// preview opens it here, at its own size, as far as the window allows.
//
// Nothing here changes the page: the viewer lives outside the editor (on
// document.body) and only shows an <img> of the same address, which the
// preview has fetched already (the CSP allows https images, src-tauri's
// tauri.conf.json). A picture that can't be loaded says so. Escape, the Close
// button or a click beside the picture closes it, and focus goes back to the
// page.
//
// While it is open no key reaches the page behind it (review of
// `trash-images`, 2026-12-01): a click inside it leaves the focus on the
// viewer (it has a tabindex: WebKit focuses the nearest focusable ancestor of
// what is clicked, and would drop it to <body>), and its keys are read on the
// document, so a key aimed anywhere else (focus lost, or put into the page by
// something else) only brings the focus back to Close. A dialog that takes
// the focus (one the menu opened) closes it: the viewer would cover it.

import "./imageViewer.css";

const VIEWER_CLASS = "relievo-image-viewer";

/** The site an address is on, for the marker and the viewer's caption. */
export function siteOf(src: string): string {
  try {
    return new URL(src).hostname.replace(/^www\./i, "");
  } catch {
    return src;
  }
}

let closeOpen: (() => void) | null = null;

/** Whether a viewer is open now. */
export const viewerOpen = () => closeOpen !== null;

/** Closes the viewer that is open, if any. */
export const closeImageViewer = () => closeOpen?.();

/**
 * Shows the picture at `src` over the page, with `caption` (its alt text) and
 * the site it is from. `opener`: the image clicked, whose page gets the focus
 * back. Returns what closes it (once; later calls do nothing).
 */
export function openImageViewer(src: string, caption: string, opener: HTMLElement | null): () => void {
  closeOpen?.();
  const overlay = document.createElement("div");
  overlay.className = VIEWER_CLASS;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", caption ? `Picture: ${caption}` : "Picture from the web");

  const figure = document.createElement("figure");
  figure.className = `${VIEWER_CLASS}-figure`;
  const picture = document.createElement("img");
  picture.className = `${VIEWER_CLASS}-picture`;
  picture.alt = caption;
  picture.src = src;
  const failed = document.createElement("p");
  failed.className = `${VIEWER_CLASS}-error`;
  failed.textContent = `This picture couldn't be loaded from ${siteOf(src)}.`;
  failed.hidden = true;
  const onError = () => {
    picture.hidden = true;
    failed.hidden = false;
  };
  picture.addEventListener("error", onError);

  const about = document.createElement("figcaption");
  about.className = `${VIEWER_CLASS}-caption`;
  if (caption) {
    const text = document.createElement("span");
    text.className = `${VIEWER_CLASS}-alt`;
    text.textContent = caption;
    about.append(text);
  }
  const site = document.createElement("span");
  site.className = `${VIEWER_CLASS}-site`;
  site.textContent = `From ${siteOf(src)}`;
  site.title = src;
  about.append(site);
  figure.append(picture, failed, about);

  const close = document.createElement("button");
  close.type = "button";
  close.className = `${VIEWER_CLASS}-close`;
  close.textContent = "Close";
  overlay.append(figure, close);
  // A click on the picture or its caption leaves the focus here.
  overlay.tabIndex = -1;

  let open = true;
  const shut = (backToPage = true) => {
    if (!open) return;
    open = false;
    if (closeOpen === shut) closeOpen = null;
    picture.removeEventListener("error", onError);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("focusin", onFocus, true);
    overlay.remove();
    if (!backToPage) return;
    // Back to the page, its selection as it was.
    // (The image's own view is contenteditable="false": the editor is above it.)
    const page = opener?.closest<HTMLElement>(".ProseMirror");
    if (page?.isConnected) page.focus({ preventScroll: true });
  };
  /** Whether `target` is in another modal dialog than this one. */
  const inOtherDialog = (target: EventTarget | null) =>
    target instanceof Element && !overlay.contains(target) && target.closest('[aria-modal="true"], dialog[open]') !== null;
  // On the document, so they work wherever the focus went.
  const onKey = (e: KeyboardEvent) => {
    // Taken out of the page without being closed: it listens no more.
    if (!overlay.isConnected) return shut(false);
    if (inOtherDialog(e.target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      shut();
    } else if (!(e.target instanceof Node && overlay.contains(e.target)) || e.key === "Tab") {
      // Close is all there is to reach; nothing behind the viewer gets a key.
      e.preventDefault();
      e.stopPropagation();
      close.focus({ preventScroll: true });
    } else if (e.key === "Backspace" || e.key === "Delete") {
      // With nothing editable focused, WebKit may take Backspace for "go back".
      e.preventDefault();
    }
  };
  const onFocus = (e: FocusEvent) => {
    if (!overlay.isConnected || inOtherDialog(e.target)) shut(false);
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocus, true);
  overlay.addEventListener("click", (e) => {
    // The second click of the double click that opened it stays.
    if (e.detail > 1) return;
    if (e.target === overlay || e.target === figure) shut();
  });
  close.addEventListener("click", () => shut());

  document.body.append(overlay);
  closeOpen = shut;
  close.focus({ preventScroll: true });
  return shut;
}
