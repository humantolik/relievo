interface JournalBannerProps {
  /** What finishing did and what waits (journalNoteText). */
  text: string;
  busy: boolean;
  error: string | null;
  /** The workspace is read-only (a newer format): nothing is offered, since
   * finishing would change it (the review of journal-fixes, 2026-12-01). */
  readOnly?: boolean;
  onRetry: () => void;
  /** Null when there is nothing of the person's to leave: another copy of the app
   * is at it. */
  onLeave: (() => void) | null;
}

/** A rename or move a crash stopped that finishing couldn't complete
 * (pageops::finish_journal kept its record): renames, moves, reorders and restores wait
 * until the person tries again or leaves it unfinished, so the record is
 * never replaced (the review of safe-renames, 2026-11-24). */
export function JournalBanner({ text, busy, error, readOnly = false, onRetry, onLeave }: JournalBannerProps) {
  return (
    <div className="banner warning journal-kept" role="group" aria-label={onLeave ? "Unfinished rename or move" : "Another copy of Relievo"}>
      <p>{text}</p>
      {readOnly ? (
        <p className="banner-note">This notebook is open read-only, so it can't be finished or left unfinished here now.</p>
      ) : (
        <div className="banner-actions">
          <button type="button" className="primary" disabled={busy} onClick={onRetry}>
            Try again
          </button>
          {onLeave && (
            <button type="button" disabled={busy} onClick={onLeave}>
              Leave it unfinished
            </button>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
