import { describe, expect, test } from "vitest";
import { embedOf } from "./embeds";

describe("embedOf: what Obsidian embeds from ![](url)", () => {
  test.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?t=10",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ",
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ",
  ])("a YouTube video: %s", (url) => {
    expect(embedOf(url)).toEqual({ provider: "youtube", label: "YouTube video", url });
  });

  test.each([
    "https://twitter.com/obsdmd/status/1580548874246443010",
    "https://x.com/obsdmd/status/1580548874246443010",
    "https://mobile.twitter.com/obsdmd/status/1580548874246443010?s=20",
  ])("a post on X: %s", (url) => {
    expect(embedOf(url)).toEqual({ provider: "x", label: "Post on X", url });
  });

  test.each([
    "https://www.youtube.com/",
    "https://www.youtube.com/@channel",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/playlist?list=PL123",
    "https://youtu.be/",
    "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "https://x.com/obsdmd",
    "https://example.com/photo.png",
    "./Client%20A/_assets/photo.png",
    "youtube.com/watch?v=dQw4w9WgXcQ",
    "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
    "",
    "not a url",
  ])("not an embed: %j", (url) => {
    expect(embedOf(url)).toBeNull();
  });
});
