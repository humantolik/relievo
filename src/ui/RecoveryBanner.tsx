import type { RecoverySummary } from "../lib/api";

interface RecoveryBannerProps {
  items: RecoverySummary[];
  error: string | null;
  /** The workspace is read-only (a newer format): its copies are listed, but
   * neither restored nor moved to its .trash/, which would change it. */
  readOnly?: boolean;
  /** A copy is being restored or moved to .trash/. */
  busy: boolean;
  onRestore: (item: RecoverySummary) => void;
  onTrash: (item: RecoverySummary) => void;
}

const pageTitle = (path: string) => path.split("/").pop()!.replace(/\.md$/i, "");
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Offers edits that couldn't be saved: left when the app last closed, or
 * by a page closed with "Close and keep my edits as a recovery copy". */
export function RecoveryBanner({ items, error, readOnly = false, busy, onRestore, onTrash }: RecoveryBannerProps) {
  if (items.length === 0 && !error) return null;
  return (
    <div className="banner warning recovery" role="alert">
      {items.length > 0 && <p>These edits couldn't be saved and are kept as recovery copies:</p>}
      <ul className="recovery-list">
        {items.map((item) => (
          <li key={item.id}>
            <span className="recovery-page">
              <strong>{pageTitle(item.path)}</strong>
              {folderOf(item.path) && <span className="recovery-folder"> in {folderOf(item.path)}</span>}
              <span className="recovery-time"> · {timeFormat.format(item.savedAtMs)}</span>
            </span>
            {!readOnly && (
              <span className="banner-actions">
                <button type="button" disabled={busy} onClick={() => onRestore(item)}>
                  Restore
                </button>
                <button type="button" disabled={busy} onClick={() => onTrash(item)}>
                  Move to Trash
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {items.length > 0 && (
        <p className="banner-note">
          {readOnly
            ? "This notebook is open read-only, so they can't be restored or moved to the Trash now; they stay as they are."
            : "Restore puts them into the page. If the page changed since, its current version is moved to the Trash first."}
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
