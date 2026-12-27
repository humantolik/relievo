// Embeds (FORMAT "Other blocks": `![](https://...)`): the web pages Obsidian
// embeds from image syntax, a YouTube video or a post on X (Twitter). The app
// shows them as a link card, never as an image: an image would load the
// provider's page on every open, and show broken. Nothing is fetched for the
// card. A player would need frames, which the window's CSP turns off
// (test/csp.test.ts); that is for the owner to decide (gap 33).

export interface Embed {
  provider: "youtube" | "x";
  /** What the card says when the image has no caption. */
  label: string;
  /** The link as the page has it. */
  url: string;
}

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const X_HOSTS = new Set(["twitter.com", "www.twitter.com", "mobile.twitter.com", "x.com", "www.x.com"]);

/** The embed `src` is, or null when it is anything else (an image). */
export function embedOf(src: string): Embed | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (YOUTUBE_HOSTS.has(host)) {
    const video =
      (path === "/watch" && url.searchParams.get("v")) || /^\/(?:shorts|embed|live)\/[\w-]+\/?$/.test(path);
    return video ? { provider: "youtube", label: "YouTube video", url: src } : null;
  }
  if (host === "youtu.be") return /^\/[\w-]+\/?$/.test(path) ? { provider: "youtube", label: "YouTube video", url: src } : null;
  if (X_HOSTS.has(host)) return /^\/\w+\/status\/\d+\/?$/.test(path) ? { provider: "x", label: "Post on X", url: src } : null;
  return null;
}
