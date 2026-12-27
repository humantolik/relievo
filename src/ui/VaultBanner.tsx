interface VaultBannerProps {
  /** The Obsidian vault the workspace is inside. */
  vault: string;
  onDismiss: () => void;
}

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** FORMAT "Workspace": a workspace inside an Obsidian vault gets this once,
 * with the vault root recommended. It blocks nothing. */
export function VaultBanner({ vault, onDismiss }: VaultBannerProps) {
  return (
    <div className="banner info vault-warning" role="group" aria-label="Obsidian vault">
      <p>
        This folder is inside the Obsidian vault “{nameOf(vault)}” ({vault}). Links from the rest of the vault aren't updated
        when a page here is renamed or moved, so the vault's own folder is the better choice: Change folder… picks it.
      </p>
      <div className="banner-actions">
        <button type="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
