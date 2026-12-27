import type { WorkspaceFormat } from "../lib/api";
import { inaccessibleMessage, readOnlyMessage } from "../lib/formatVersion";
import { SIDECAR_DIR } from "../lib/workspaceLayout";

interface FormatBannerProps {
  /** The open workspace's format (null while it isn't known). */
  format: WorkspaceFormat | null;
  /** Ask whether to write .notebook-app/format.json. */
  ask: boolean;
  /** An answer is being saved. */
  busy: boolean;
  error: string | null;
  onYes: () => void;
  /** "No, don't ask again": nothing of the app's goes into the folder, no earlier
   * versions either (history.rs, keep_none); their window lets one change one's mind. */
  onNo: () => void;
}

/** FORMAT "Version": says plainly that a workspace with a newer format, or
 * one whose .notebook-app/format.json can't be read, is open read-only, or asks
 * (once per workspace) whether to mark the folder with that file. */
export function FormatBanner({ format, ask, busy, error, onYes, onNo }: FormatBannerProps) {
  if (format?.marker === "inaccessible") {
    return (
      <div className="banner info read-only" role="status">
        <p>{inaccessibleMessage}</p>
      </div>
    );
  }
  if (format?.readOnly) {
    return (
      <div className="banner info read-only" role="status">
        <p>{readOnlyMessage(format.format)}</p>
      </div>
    );
  }
  if (!ask) return null;
  return (
    <div className="banner info format-prompt" role="group" aria-label="Notebook format">
      <p>
        Keep earlier versions of your pages in this folder?{" "}
        <span className="banner-detail">They go into a hidden folder, {SIDECAR_DIR}.</span>
      </p>
      <div className="banner-actions">
        <button type="button" className="primary" disabled={busy} onClick={onYes}>
          Yes
        </button>
        <button type="button" disabled={busy} onClick={onNo}>
          No, don't ask again
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
