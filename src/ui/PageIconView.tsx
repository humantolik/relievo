import { fileUrl } from "../lib/fileUrl";
import type { PageIcon } from "../lib/pagePreview";

/** A page's icon (FORMAT `icon`): an emoji, or a picture of the notebook. The
 * page's name stands next to it, so it has none of its own. */
export function PageIconView({ icon }: { icon: PageIcon }) {
  if (icon.kind === "emoji") return <>{icon.text}</>;
  const url = fileUrl(icon.path);
  return url === null ? null : <img src={url} alt="" draggable={false} />;
}
