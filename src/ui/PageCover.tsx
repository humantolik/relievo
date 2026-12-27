import { useState } from "react";
import { fileUrl } from "../lib/fileUrl";
import type { PageCover as Cover } from "../lib/pagePreview";

/** The covers that couldn't be shown, by address, with how often they were tried:
 * WebKit asks for such an address again only when it is another one. */
const failed = new Map<string, number>();

/** The page's cover (FORMAT `cover`), at the top of its sheet. The page never waits
 * for it: its room is there at once, and the picture is read and drawn beside the
 * page's own work. One that can't be shown leaves nothing behind, no room either,
 * and none is kept for it the next time. */
export function PageCover({ cover }: { cover: Cover }) {
  const url = cover.kind === "web" ? cover.url : fileUrl(cover.path);
  const [tried] = useState(() => (url === null ? 0 : (failed.get(url) ?? 0)));
  const [shown, setShown] = useState(tried === 0);
  if (url === null) return null;
  return (
    <img
      className="page-cover"
      src={tried === 0 || cover.kind === "web" ? url : `${url}?${tried}`}
      // (The page's title says what it is of.)
      alt=""
      hidden={!shown}
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      style={{ objectPosition: `50% ${cover.y}%` }}
      onLoad={() => {
        failed.delete(url);
        setShown(true);
      }}
      onError={() => {
        failed.set(url, tried + 1);
        setShown(false);
      }}
    />
  );
}
