import { convertFileSrc } from "@tauri-apps/api/core";

/** A workspace file's URL through the app's own protocol (media.rs), which
 * serves only the open workspace; null without one. */
export function fileUrl(path: string): string | null {
  try {
    return convertFileSrc(path, "relievo");
  } catch {
    return null;
  }
}
