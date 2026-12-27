import { invoke } from "@tauri-apps/api/core";

/** Puts text on the clipboard, alone: also when a menu's item asked for it, which
 * gives the page itself no leave to (src-tauri/src/clipboard.rs). */
export async function writeClipboard(text: string): Promise<void> {
  if (!(await invoke<boolean>("copy_text", { text }).catch(() => false))) await navigator.clipboard.writeText(text);
}
