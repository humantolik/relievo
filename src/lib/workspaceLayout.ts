// Names of the folders FORMAT.md ("Workspace", "Pages") reserves in a
// workspace, in one place. The Rust side has its own constants
// (fsops::TRASH_DIR, fsops::ASSETS_DIR, recovery::RECOVERY_DIR,
// version::SIDECAR_DIR and FORMAT_FILE, ignored::IGNORE_FILE); the contract table in
// test/contract/fs-contract.json keeps the two in step.

/** Deleted pages and the copies the app sets aside. */
export const TRASH_DIR = ".trash";
/** Recovery copies of edits that couldn't be saved (pre-FORMAT v0.2 location). */
export const RECOVERY_DIR = ".notebook-recovery";
/** The app's sidecar: cosmetics, caches, history, the format version. */
export const SIDECAR_DIR = ".notebook-app";
/** The workspace's format version, in the sidecar (FORMAT "Version"). */
export const FORMAT_FILE = "format.json";
/** Names the folders the app stays out of (FORMAT "Workspace"), at the root. */
export const IGNORE_FILE = ".notebookignore";
/** A page's images and files, inside the page's same-name folder. */
export const ASSETS_DIR = "_assets";
