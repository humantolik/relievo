//! FORMAT "Workspace": a workspace inside an Obsidian vault (an `.obsidian/`
//! folder in a parent folder) gets a warning, since links from the rest of the
//! vault aren't updated when a page here moves. This module only looks: nothing
//! is written in the workspace or the vault. That the person dismissed the
//! warning is remembered in the app's settings (settings.rs).

use std::fs;
use std::path::{Path, PathBuf};

/// Obsidian's settings folder, which makes a folder a vault.
const OBSIDIAN_DIR: &str = ".obsidian";

/// The nearest folder above workspace `root` that is an Obsidian vault, its
/// path canonical; None when there is none or `root` can't be resolved. The
/// workspace's own `.obsidian/` doesn't count: it is a vault's root itself.
/// Goes by where the workspace really is, so a link to a folder in a vault
/// counts and a folder a link in a vault leads to doesn't.
pub fn enclosing(root: &Path) -> Option<PathBuf> {
    let root = fs::canonicalize(root).ok()?;
    root.ancestors()
        .skip(1)
        .find(|dir| dir.join(OBSIDIAN_DIR).is_dir())
        .map(Path::to_path_buf)
}
