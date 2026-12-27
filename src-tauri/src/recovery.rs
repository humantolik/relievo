//! Recovery copies of edits that could not be saved.
//!
//! While a page has edits that can't be written (a conflict waiting for a
//! decision, or a failed write), the page keeps a copy of its full text in
//! `<id>.json`, updated on every change. If the app then dies (Dock Quit,
//! shutdown, crash), the copy is offered on the next launch: restore it into
//! the page, or move it to `.trash/`.
//!
//! The copies live outside the workspace, in the app's own data folder on
//! this device, one folder per workspace (see `copies_dir`), so they never
//! sync to other devices (FORMAT "Workspace"). Before FORMAT v0.2 they were
//! kept in the workspace's `.notebook-recovery/`: copies left there are still
//! listed, restored and moved to `.trash/`, but nothing new is written there.
//!
//! Each editing session uses its own id, so a new session never overwrites
//! a copy left by an earlier one.
//!
//! In a workspace with a newer format than the app's (read-only, FORMAT
//! "Version"), copies are still written and listed, since they live outside
//! it, but none is restored into it or moved to its `.trash/`.

use crate::fsops::{self, FsError, TrashKind, WriteResult};
use crate::{history, version};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// The workspace's own folder for recovery copies before FORMAT v0.2: still
/// read, never written.
pub const RECOVERY_DIR: &str = ".notebook-recovery";

/// The folder in the app's data folder that holds one folder of copies per
/// workspace.
const APP_RECOVERY_DIR: &str = "recovery";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    pub id: String,
    /// Workspace-relative page path.
    pub path: String,
    /// The full file text with the unsaved edits.
    pub text: String,
    /// Hash of the version on disk the edits were based on.
    pub base_hash: String,
    pub saved_at_ms: u64,
    /// The workspace's folder. None in copies older versions wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<Folder>,
}

/// Which folder a workspace is, wherever it is by now, and where it was.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    /// `folder_id`.
    id: String,
    path: String,
}

impl Folder {
    /// Whether it is at its path still, itself: not through a link left there, nor under
    /// a name with other capitals.
    fn is_there(&self) -> bool {
        let path = Path::new(&self.path);
        fs::canonicalize(path).is_ok_and(|now| now == path) && folder_id(path).as_ref() == Some(&self.id)
    }

    pub fn of(root: &Path) -> Option<Self> {
        Some(Self { id: folder_id(root)?, path: fs::canonicalize(root).ok()?.to_str()?.to_owned() })
    }
}

/// What the launch screen needs to offer a copy (without the text).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySummary {
    /// The id the copy's file is named by, which restore and trash take.
    pub id: String,
    pub path: String,
    pub saved_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub path: String,
    pub write: WriteResult,
}

fn invalid(message: impl Into<String>) -> FsError {
    FsError::InvalidPath {
        message: message.into(),
    }
}

/// Where a workspace keeps its recovery copies: `<app data>/recovery/<key>`,
/// in the app's own data folder on this device. The key is the first 32 hex
/// digits of the SHA-256 of the workspace's canonical path (of the path as
/// given, when it can't be resolved), so each workspace has its own folder,
/// whichever way its path is spelled. lib.rs works it out when a workspace
/// is opened, so the copies keep their place even if the folder is renamed
/// or deleted while the app runs.
pub fn copies_dir(app_data: &Path, root: &Path) -> PathBuf {
    app_data.join(APP_RECOVERY_DIR).join(workspace_key(root))
}

/// Where a workspace's page-operation journal lives (pageops::finish_journal):
/// `<app data>/journal/<key>.json`, keyed as its recovery copies are.
pub fn journal_file(app_data: &Path, root: &Path) -> PathBuf {
    app_data.join("journal").join(format!("{}.json", workspace_key(root)))
}

/// The first 32 hex digits of the SHA-256 of the workspace's canonical path
/// (of the path as given, when it can't be resolved).
pub(crate) fn workspace_key(root: &Path) -> String {
    let path = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    fsops::hash_bytes(path.as_os_str().as_encoded_bytes())[..32].to_owned()
}

/// What tells a workspace's folder from every other on this device, and stays with it
/// when it is renamed or moved: its number in the file system and when it was made. A
/// copy of the folder, or the folder on another disk, is another one. None where the
/// system can't say, and for a whole disk: the folder at its root has the same number on
/// every one, and no time on a USB stick.
fn folder_id(root: &Path) -> Option<String> {
    let meta = fs::metadata(root).ok()?;
    #[cfg(unix)]
    let number = {
        use std::os::unix::fs::MetadataExt;
        let is_disk = fs::metadata(fs::canonicalize(root).ok()?.parent()?).ok()?.dev() != meta.dev();
        (!is_disk).then(|| meta.ino())?
    };
    #[cfg(not(unix))]
    let number = None::<u64>?;
    let made = meta.created().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    (made > 0).then(|| format!("{number}-{made}"))
}

/// Brings the copies of a workspace that was renamed or moved since to `copies`, where
/// they are looked for: those written for this very folder (`folder_id`) when it is no
/// longer where it was (a clone of a disk has folders of the same number and age), and no
/// others, since two notebooks may have a page of one name with one text. Run when a
/// workspace is opened. Returns how many came.
pub fn follow_folder(root: &Path, copies: &Path) -> usize {
    let (Some(id), Some(all)) = (folder_id(root), copies.parent()) else {
        return 0;
    };
    let elsewhere = fs::read_dir(all).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path());
    let here = fs::canonicalize(root).ok();
    let mut came = 0;
    for file in elsewhere.filter(|dir| dir != copies).flat_map(|dir| fs::read_dir(dir).into_iter().flatten().flatten()).map(|e| e.path()) {
        let Some(name) = file.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !name.strip_suffix(".json").is_some_and(|id| file_name(id).is_ok()) || fsops::is_link(&file) {
            continue;
        }
        let to = copies.join(name);
        // (Renamed, and back again: it is at the path the copy has.)
        let is_ours = |copy: Recovery| copy.folder.is_some_and(|was| was.id == id && (here.as_deref() == Some(Path::new(&was.path)) || !was.is_there()));
        if load(&file).is_ok_and(is_ours)
            && fs::symlink_metadata(&to).is_err()
            && fsops::create_dir_synced(copies).is_ok()
            && fs::rename(&file, &to).is_ok()
        {
            came += 1;
        }
    }
    came
}

/// The file name of copy `id`. Ids are what pageSession.ts makes: ASCII
/// letters, digits and '-', so a name can never leave its folder.
fn file_name(id: &str) -> Result<String, FsError> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !ok {
        return Err(invalid(format!("bad recovery id {id:?}")));
    }
    Ok(format!("{id}.json"))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The folders copies are read from, in the order they count: the
/// workspace's folder in the app's data folder, then its old one. Like
/// `.trash`, the old one is used only when it is a folder of the workspace's
/// own: a link isn't followed, nor is one in it.
fn folders(root: &Path, copies: &Path) -> Vec<PathBuf> {
    let old = root.join(RECOVERY_DIR);
    let mut folders = vec![copies.to_path_buf()];
    if !fsops::is_link(&old) && fsops::ensure_inside(root, &old).is_ok() {
        folders.push(old);
    }
    folders
}

/// The file of copy `id`: the one in the app's data folder, or else the one
/// left in the workspace's `.notebook-recovery/`. None when neither is there.
fn locate(root: &Path, copies: &Path, id: &str) -> Result<Option<PathBuf>, FsError> {
    let name = file_name(id)?;
    for folder in folders(root, copies) {
        let file = folder.join(&name);
        match fs::symlink_metadata(&file) {
            Ok(meta) if meta.file_type().is_symlink() => {}
            Ok(_) => return Ok(Some(file)),
            Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(None)
}

/// Reads a copy and checks that it can be used: every field there with its
/// type, and a `path` that is a page path in the workspace. A copy with any
/// other path can't be restored or moved to `.trash/`, so it is refused and
/// stays where it is. One of a page in a folder the app stays out of
/// (ignored.rs) is offered like any other: restoring it there is refused, and
/// `.trash/` takes it.
fn load(file: &Path) -> Result<Recovery, FsError> {
    let bytes = fs::read(file)?;
    let copy: Recovery = serde_json::from_slice(&bytes).map_err(|e| FsError::Io {
        message: format!("unreadable recovery copy: {e}"),
    })?;
    fsops::check_page_path(&copy.path)?;
    Ok(copy)
}

/// Writes copy `id` into the app's data folder (`copies`), never into the
/// workspace. Whatever refuses the page's own save (a `.notebookignore` that
/// can't be read, a line that names its folder by now) doesn't refuse this:
/// the copy is then all that keeps the edits. `folder`: the workspace's.
pub fn write(
    copies: &Path,
    id: &str,
    rel: &str,
    text: &str,
    base_hash: &str,
    folder: Option<&Folder>,
) -> Result<(), FsError> {
    fsops::check_page_path(rel)?;
    let file = copies.join(file_name(id)?);
    // Flushed with the folders made for it: the copy is written on every
    // unsaved edit so that a crash or a power loss keeps it.
    fsops::create_dir_synced(copies)?;
    let copy = Recovery {
        id: id.to_owned(),
        path: rel.to_owned(),
        text: text.to_owned(),
        base_hash: base_hash.to_owned(),
        saved_at_ms: now_ms(),
        folder: folder.cloned(),
    };
    let json = serde_json::to_vec_pretty(&copy).map_err(io::Error::other)?;
    fsops::atomic_write(&file, &json)?;
    Ok(())
}

/// Whether the page `copy` names holds its text already: the edits were
/// saved, and the app ended before the copy went (a crash, a quit at its
/// time limit). Such a copy has nothing to offer.
fn saved_in_page(root: &Path, copy: &Recovery) -> bool {
    fsops::read_page(root, &copy.path).is_ok_and(|page| page.text == copy.text)
}

/// Removes the copies in the app's data folder (`copies`) whose page holds
/// their text already; returns how many went. Run when a workspace is
/// opened, before any page of it is: a copy is written on every unsaved
/// edit, so leftovers of saved edits would pile up. Copies left in the
/// workspace's old `.notebook-recovery/` are never removed here.
pub fn sweep_saved(root: &Path, copies: &Path) -> usize {
    let Ok(entries) = fs::read_dir(copies) else {
        return 0;
    };
    let mut removed = 0;
    let here = folder_id(root);
    for name in entries.flatten().filter_map(|e| e.file_name().into_string().ok()) {
        let Some(id) = name.strip_suffix(".json") else {
            continue;
        };
        if file_name(id).is_err() {
            continue;
        }
        let file = copies.join(&name);
        // (Another folder is at this path now: what its pages hold says nothing of the one
        // the copy was written for.)
        let is_ours = |copy: &Recovery| copy.folder.as_ref().is_none_or(|was| Some(&was.id) == here.as_ref());
        if load(&file).is_ok_and(|copy| is_ours(&copy) && saved_in_page(root, &copy)) && remove_file(&file).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Removes the empty workspace folders under `<app data>/recovery/`; returns
/// how many went. Run once when the app starts, before any workspace is
/// open, so nothing writes there meanwhile. A copy is written on every
/// unsaved edit and `remove` leaves the folder, so without this every
/// workspace ever edited would keep an empty folder. Only a real folder that
/// holds nothing goes (`remove_dir` refuses one that holds anything); links,
/// files and folders with anything inside stay as they are.
pub fn sweep_empty_folders(app_data: &Path) -> usize {
    let Ok(entries) = fs::read_dir(app_data.join(APP_RECOVERY_DIR)) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter(|e| fs::remove_dir(e.path()).is_ok())
        .count()
}

/// All copies waiting for a decision, from both folders, oldest first. Each
/// id is listed once, with the copy that restore and trash would take.
/// Copies that can't be read or used are skipped (they stay on disk), and so
/// are copies whose page holds their text already (`saved_in_page`).
pub fn list(root: &Path, copies: &Path) -> Result<Vec<RecoverySummary>, FsError> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for folder in folders(root, copies) {
        let Ok(entries) = fs::read_dir(&folder) else {
            continue;
        };
        for name in entries.flatten().filter_map(|e| e.file_name().into_string().ok()) {
            let Some(id) = name.strip_suffix(".json") else {
                continue;
            };
            // The app makes no links: what one leads to may be in a folder it
            // stays out of (ignored.rs), or outside.
            if file_name(id).is_err() || fsops::is_link(&folder.join(&name)) || !seen.insert(id.to_owned()) {
                continue;
            }
            if let Ok(copy) = load(&folder.join(&name)) {
                if saved_in_page(root, &copy) {
                    continue;
                }
                out.push(RecoverySummary {
                    id: id.to_owned(),
                    path: copy.path,
                    saved_at_ms: copy.saved_at_ms,
                });
            }
        }
    }
    out.sort_by_key(|r| r.saved_at_ms);
    Ok(out)
}

fn remove_file(file: &Path) -> Result<(), FsError> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// The edits were saved into the page: the copy is no longer needed. Only
/// a copy in the app's data folder is removed here; one left in the
/// workspace goes only with `restore` or `trash`.
pub fn remove(copies: &Path, id: &str) -> Result<(), FsError> {
    remove_file(&copies.join(file_name(id)?))
}

/// The edits are not wanted in the page: keep them as a readable `.md` in
/// `.trash/<stamp> unsaved edits/<page path>`, then drop the copy. Returns
/// the trash path, or None when the copy is already gone. Once the edits
/// are in `.trash/`, a copy that can't be removed is no failure: it stays
/// and is offered again at the next launch.
pub fn trash(
    root: &Path,
    copies: &Path,
    id: &str,
    stamp: &str,
) -> Result<Option<String>, FsError> {
    version::ensure_writable(root)?;
    let Some(file) = locate(root, copies, id)? else {
        return Ok(None);
    };
    let copy = load(&file)?;
    let trashed = fsops::save_to_trash(
        root,
        &copy.path,
        TrashKind::UnsavedEdits,
        stamp,
        copy.text.as_bytes(),
    )?;
    let _ = remove_file(&file);
    Ok(Some(trashed))
}

/// Discarded edits that copy `id` doesn't hold (its latest write failed, or
/// it was never written): keep `text`, the page's text as the editor has
/// it, in `.trash/<stamp> unsaved edits/<rel>`, then drop the copy from the
/// app's data folder if it is there. As with `trash`, a copy that can't be
/// removed stays and is offered again at the next launch. Returns the trash
/// path.
pub fn trash_edits(
    root: &Path,
    copies: &Path,
    id: &str,
    rel: &str,
    text: &str,
    stamp: &str,
) -> Result<String, FsError> {
    version::ensure_writable(root)?;
    let file = copies.join(file_name(id)?);
    let trashed =
        fsops::save_to_trash(root, rel, TrashKind::UnsavedEdits, stamp, text.as_bytes())?;
    let _ = remove_file(&file);
    Ok(trashed)
}

/// Writes the copy into its page like "Keep mine": if the page changed
/// since the edits started, its current version goes to `.trash/` first.
/// A page that holds the copy's text already (an earlier restore wrote it)
/// is left as it is. As with `trash`, once the page holds the edits, a copy
/// that can't be removed is no failure: it stays and is offered again at
/// the next launch, where restoring it changes nothing.
/// (What the tests use: the app keeps the version it replaces too.)
#[cfg(test)]
pub fn restore(root: &Path, copies: &Path, id: &str, stamp: &str) -> Result<Restored, FsError> {
    restore_keeping(root, copies, id, stamp, None)
}

/// `restore`; the version it replaces is kept as before any save of the
/// person's (history::before_save).
pub fn restore_keeping(root: &Path, copies: &Path, id: &str, stamp: &str, sitting: Option<history::Sitting>) -> Result<Restored, FsError> {
    version::ensure_writable(root)?;
    let file = locate(root, copies, id)?.ok_or_else(|| FsError::Io {
        message: format!("recovery copy {id:?} is gone"),
    })?;
    let copy = load(&file)?;
    let write = match fsops::read_page(root, &copy.path) {
        // Keep mine would put the copy's own text in `.trash/` first.
        Ok(page) if page.text == copy.text => WriteResult {
            hash: page.hash,
            trashed: None,
            history_failed: None,
        },
        _ => fsops::write_page_keeping(root, &copy.path, &copy.text, &copy.base_hash, true, stamp, sitting)?,
    };
    let _ = remove_file(&file);
    Ok(Restored {
        path: copy.path,
        write,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsops::hash_bytes;

    fn put(root: &Path, rel: &str, content: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    /// A workspace and, next to it, the app's folder for its copies.
    fn workspace() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        fs::create_dir(&root).unwrap();
        let copies = copies_dir(&tmp.path().join("app-data"), &root);
        (tmp, root, copies)
    }

    #[test]
    fn copies_dir_is_one_folder_per_workspace_in_the_app_data() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("app-data");
        let (a, b) = (tmp.path().join("A"), tmp.path().join("B"));
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        std::os::unix::fs::symlink(&a, tmp.path().join("link to A")).unwrap();

        let dir = copies_dir(&app, &a);
        let canonical = fs::canonicalize(&a).unwrap();
        let key = &hash_bytes(canonical.as_os_str().as_encoded_bytes())[..32];
        assert_eq!(dir, app.join("recovery").join(key));
        assert_eq!(copies_dir(&app, &a), dir, "the same every time");
        assert_eq!(copies_dir(&app, &tmp.path().join("link to A")), dir);
        assert_ne!(copies_dir(&app, &b), dir);
        // Working it out makes nothing.
        assert!(!app.exists());
    }

    #[test]
    fn copies_dir_works_for_a_workspace_that_is_gone() {
        let tmp = tempfile::tempdir().unwrap();
        let gone = tmp.path().join("Gone");
        let dir = copies_dir(tmp.path(), &gone);
        let key = &hash_bytes(gone.as_os_str().as_encoded_bytes())[..32];
        assert_eq!(dir, tmp.path().join("recovery").join(key));
    }

    #[test]
    fn write_list_and_overwrite_by_id() {
        let (_tmp, root, copies) = workspace();
        write(&copies, "s1", "Projects/Brief.md", "first\n", "h", None).unwrap();
        write(&copies, "s1", "Projects/Brief.md", "latest\n", "h", None).unwrap();
        write(&copies, "s2", "Other.md", "other\n", "h2", None).unwrap();

        let ids: Vec<_> = list(&root, &copies)
            .unwrap()
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids.len(), 2);
        assert!(ids.contains(&"s1".to_owned()) && ids.contains(&"s2".to_owned()));
        assert_eq!(load(&copies.join("s1.json")).unwrap().text, "latest\n");
        // Nothing in the workspace.
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn copies_written_while_the_workspace_is_gone_are_kept() {
        let (_tmp, root, copies) = workspace();
        fs::remove_dir(&root).unwrap();
        write(&copies, "s1", "Page.md", "my edits\n", "h", None).unwrap();
        assert_eq!(load(&copies.join("s1.json")).unwrap().text, "my edits\n");
        assert!(!root.exists());
    }

    #[test]
    fn ids_and_paths_are_validated() {
        let (_tmp, _, copies) = workspace();
        for bad in ["", "../x", "a/b", "a.json", "a b"] {
            assert!(matches!(
                write(&copies, bad, "P.md", "x", "h", None),
                Err(FsError::InvalidPath { .. })
            ));
        }
        assert!(matches!(
            write(&copies, "ok", "../P.md", "x", "h", None),
            Err(FsError::InvalidPath { .. })
        ));
    }

    #[test]
    fn restore_trashes_the_changed_page_then_writes_the_copy() {
        let (_tmp, root, copies) = workspace();
        put(&root, "Page.md", b"loaded\n");
        let base = hash_bytes(b"loaded\n");
        put(&root, "Page.md", b"changed outside\n");
        write(&copies, "s1", "Page.md", "my edits\n", &base, None).unwrap();

        let restored = restore(&root, &copies, "s1", "2026-10-23 15.00.00").unwrap();
        assert_eq!(restored.path, "Page.md");
        assert_eq!(fs::read(root.join("Page.md")).unwrap(), b"my edits\n");
        assert_eq!(
            restored.write.trashed.as_deref(),
            Some(".trash/2026-10-23 15.00.00 outside version/Page.md")
        );
        assert_eq!(
            fs::read(root.join(".trash/2026-10-23 15.00.00 outside version/Page.md")).unwrap(),
            b"changed outside\n"
        );
        assert!(list(&root, &copies).unwrap().is_empty());
    }

    #[test]
    fn restore_over_an_unchanged_page_needs_no_trash() {
        let (_tmp, root, copies) = workspace();
        put(&root, "Page.md", b"loaded\n");
        let base = hash_bytes(b"loaded\n");
        write(&copies, "s1", "Page.md", "my edits\n", &base, None).unwrap();
        let restored = restore(&root, &copies, "s1", "s").unwrap();
        assert_eq!(restored.write.trashed, None);
        assert_eq!(fs::read(root.join("Page.md")).unwrap(), b"my edits\n");
    }

    #[test]
    fn trash_keeps_the_edits_as_markdown() {
        let (_tmp, root, copies) = workspace();
        put(&root, "Notes/Page.md", b"loaded\n");
        write(&copies, "s1", "Notes/Page.md", "my edits\n", "h", None).unwrap();
        let trashed = trash(&root, &copies, "s1", "2026-10-23 15.00.00").unwrap();
        assert_eq!(
            trashed.as_deref(),
            Some(".trash/2026-10-23 15.00.00 unsaved edits/Notes/Page.md")
        );
        assert_eq!(fs::read(root.join(trashed.unwrap())).unwrap(), b"my edits\n");
        assert_eq!(fs::read(root.join("Notes/Page.md")).unwrap(), b"loaded\n");
        assert!(list(&root, &copies).unwrap().is_empty());
        assert_eq!(trash(&root, &copies, "s1", "x").unwrap(), None);
    }

    /// Opens `root` as the app does: where its copies are, once those written before it
    /// was renamed or moved have come.
    fn opened(tmp: &Path, root: &Path) -> PathBuf {
        let copies = copies_dir(&tmp.join("app"), root);
        follow_folder(root, &copies);
        copies
    }

    #[test]
    fn copies_go_along_when_the_notebook_is_renamed_and_moved() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Page.md", b"loaded\n");
        let base = hash_bytes(b"loaded\n");
        let copies = opened(tmp.path(), &root);
        write(&copies, "s1", "Page.md", "my edits\n", &base, Folder::of(&root).as_ref()).unwrap();

        fs::create_dir(tmp.path().join("Elsewhere")).unwrap();
        let moved = tmp.path().join("Elsewhere/My notes");
        fs::rename(&root, &moved).unwrap();
        // (A page is written there meanwhile: the folder is the same one still.)
        put(&moved, "New.md", b"new\n");
        let now = opened(tmp.path(), &moved);
        assert_ne!(now, copies);
        assert_eq!(list(&moved, &now).unwrap().iter().map(|copy| copy.path.as_str()).collect::<Vec<_>>(), ["Page.md"]);
        restore(&moved, &now, "s1", "S").unwrap();
        assert_eq!(fs::read(moved.join("Page.md")).unwrap(), b"my edits\n");
        assert!(list(&moved, &now).unwrap().is_empty());
        assert_eq!(fs::read_dir(&copies).unwrap().count(), 0);
    }

    #[test]
    fn copies_go_along_past_a_link_left_behind_other_capitals_and_back_again() {
        let tmp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(tmp.path()).unwrap();
        let root = base.join("Notes");
        put(&root, "Page.md", b"loaded\n");
        let copies = opened(&base, &root);
        write(&copies, "s1", "Page.md", "my edits\n", "h", Folder::of(&root).as_ref()).unwrap();
        let has = |now: &Path| list(now, &opened(&base, now)).unwrap().len();
        // Moved, with a link left at the old place.
        fs::create_dir(base.join("Elsewhere")).unwrap();
        let moved = base.join("Elsewhere/Notes");
        fs::rename(&root, &moved).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&moved, &root).unwrap();
        assert_eq!(has(&moved), 1);
        // Other capitals.
        let small = base.join("Elsewhere/notes");
        fs::rename(&moved, &small).unwrap();
        assert_eq!(has(&small), 1);
        // And back where it was.
        #[cfg(unix)]
        fs::remove_file(&root).unwrap();
        fs::rename(&small, &root).unwrap();
        assert_eq!(has(&root), 1);
    }

    #[test]
    fn a_whole_disk_is_known_by_its_path_alone() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(folder_id(tmp.path()).is_some());
        assert_eq!(folder_id(Path::new("/")), None);
        #[cfg(target_os = "macos")]
        assert_eq!(folder_id(Path::new("/dev")), None);
        assert_eq!(folder_id(&tmp.path().join("gone")), None);
    }

    #[test]
    fn a_folder_is_at_its_place_or_not_and_nothing_of_another_is_swept() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Page.md", b"my edits\n");
        let copies = opened(tmp.path(), &root);
        // (What a clone of the disk is told by: the same number and age, and the first one
        // at its place.)
        let was = Folder::of(&root).unwrap();
        assert!(was.is_there());
        assert!(!Folder { path: tmp.path().join("Gone").to_str().unwrap().into(), ..was.clone() }.is_there());
        assert!(!Folder { id: "1-1".into(), ..was }.is_there());
        // The notebook went away, and a duplicate of it is at its path: that its page has
        // the words doesn't say that the first one's has.
        let first = Folder { id: "1-1".into(), path: root.to_str().unwrap().into() };
        write(&copies, "s2", "Page.md", "my edits\n", "h", Some(&first)).unwrap();
        write(&copies, "s3", "Page.md", "my edits\n", "h", Folder::of(&root).as_ref()).unwrap();
        assert_eq!(sweep_saved(&root, &copies), 1);
        assert!(copies.join("s2.json").exists());
    }

    #[test]
    fn no_other_notebook_gets_them() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Page.md", b"loaded\n");
        let base = hash_bytes(b"loaded\n");
        let copies = opened(tmp.path(), &root);
        write(&copies, "s1", "Page.md", "my edits\n", &base, Folder::of(&root).as_ref()).unwrap();
        // One an older version wrote: nothing tells whose it is by its path alone.
        write(&copies, "s0", "Page.md", "older edits\n", &base, None).unwrap();

        // A duplicate of the notebook has the same page with the same text.
        let twin = tmp.path().join("Notes copy");
        put(&twin, "Page.md", b"loaded\n");
        let its = opened(tmp.path(), &twin);
        assert!(list(&twin, &its).unwrap().is_empty());
        // Also once the first one is gone.
        fs::rename(&root, tmp.path().join("Away")).unwrap();
        assert_eq!(follow_folder(&twin, &its), 0);
        assert_eq!(list(&root, &copies).unwrap().len(), 2);

        // A copy of its own under the same id isn't replaced.
        let moved = tmp.path().join("Away");
        let now = copies_dir(&tmp.path().join("app"), &moved);
        write(&now, "s1", "Page.md", "newer edits\n", &base, Folder::of(&moved).as_ref()).unwrap();
        assert_eq!(follow_folder(&moved, &now), 0);
        assert_eq!(load(&now.join("s1.json")).unwrap().text, "newer edits\n");
        assert_eq!(load(&copies.join("s1.json")).unwrap().text, "my edits\n");
    }

    #[test]
    fn a_copy_left_in_the_workspace_is_listed_restored_and_trashed() {
        let (_tmp, root, copies) = workspace();
        let old = |id: &str, path: &str| {
            let copy = Recovery {
                id: id.into(),
                path: path.into(),
                text: format!("{id} edits\n"),
                base_hash: "h".into(),
                saved_at_ms: 1,
                folder: None,
            };
            put(
                &root,
                &format!("{RECOVERY_DIR}/{id}.json"),
                &serde_json::to_vec(&copy).unwrap(),
            );
        };
        old("a", "A.md");
        old("b", "B.md");
        let ids: Vec<_> = list(&root, &copies).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(ids.len(), 2);

        restore(&root, &copies, "a", "S").unwrap();
        assert_eq!(fs::read(root.join("A.md")).unwrap(), b"a edits\n");
        assert_eq!(
            trash(&root, &copies, "b", "S").unwrap().as_deref(),
            Some(".trash/S unsaved edits/B.md")
        );
        assert!(list(&root, &copies).unwrap().is_empty());
        // The old folder stays (empty), and the app's folder was never made.
        assert_eq!(fs::read_dir(root.join(RECOVERY_DIR)).unwrap().count(), 0);
        assert!(!copies.exists());
    }

    #[test]
    fn a_copy_with_an_unusable_path_is_refused_and_kept() {
        let (_tmp, root, copies) = workspace();
        for (id, path) in [("short", "x"), ("split", "Нотатки"), ("up", "../../Evil.md")] {
            let copy = Recovery {
                id: id.into(),
                path: path.into(),
                text: "x".into(),
                base_hash: "h".into(),
                saved_at_ms: 1,
                folder: None,
            };
            put(&copies, &format!("{id}.json"), &serde_json::to_vec(&copy).unwrap());
            assert!(matches!(
                trash(&root, &copies, id, "S"),
                Err(FsError::InvalidPath { .. })
            ));
            assert!(matches!(
                restore(&root, &copies, id, "S"),
                Err(FsError::InvalidPath { .. })
            ));
            assert!(copies.join(format!("{id}.json")).exists());
        }
        assert!(list(&root, &copies).unwrap().is_empty());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "no .trash left behind");
    }

    #[test]
    fn a_copy_reaches_the_disk_before_write_returns() {
        // The copy follows every edit so that a crash or a power loss keeps
        // it (BB-13): its bytes are flushed before they are renamed into
        // place, the rename is flushed after, and so is each folder made for
        // it, in the folder above.
        use crate::fsops::synced::{self, Step};
        let (tmp, _, copies) = workspace();
        let app_data = tmp.path().join("app-data");
        synced::take();
        write(&copies, "s1", "Page.md", "typed\n", "h", None).unwrap();
        let steps = synced::take();
        let file = copies.join("s1.json");
        let flushed = steps.iter().position(|s| matches!(s, Step::File(p) if p.parent() == Some(&copies)));
        let renamed = steps.iter().position(|s| *s == Step::Renamed(file.clone()));
        let dir = steps.iter().rposition(|s| *s == Step::Dir(copies.clone()));
        assert!(
            matches!((flushed, renamed, dir), (Some(f), Some(r), Some(d)) if f < r && r < d),
            "flushed, renamed, folder flushed: {steps:?}"
        );
        for made in [copies.parent().unwrap(), &app_data] {
            let above = made.parent().unwrap().to_path_buf();
            assert!(steps.contains(&Step::Dir(above.clone())), "{} not flushed: {steps:?}", above.display());
        }
        assert_eq!(load(&file).unwrap().text, "typed\n");

        // Written again, the folders are there: only the copy and its folder.
        write(&copies, "s1", "Page.md", "typed more\n", "h", None).unwrap();
        let again = synced::take();
        assert!(again.contains(&Step::Renamed(file.clone())) && again.last() == Some(&Step::Dir(copies.clone())), "{again:?}");
        assert!(!again.contains(&Step::Dir(app_data.clone())), "{again:?}");
    }

    #[test]
    fn a_copy_its_page_holds_already_is_not_listed_and_is_kept() {
        // The page was saved, and the app ended before the copy went.
        let (_tmp, root, copies) = workspace();
        put(&root, "Saved.md", b"typed\n");
        put(&root, "Unsaved.md", b"loaded\n");
        write(&copies, "saved", "Saved.md", "typed\n", "h", None).unwrap();
        write(&copies, "unsaved", "Unsaved.md", "typed\n", "h", None).unwrap();
        write(&copies, "gone", "Gone.md", "typed\n", "h", None).unwrap();
        let ids: Vec<_> = list(&root, &copies).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(ids.len(), 2);
        assert!(ids.contains(&"unsaved".to_owned()) && ids.contains(&"gone".to_owned()), "{ids:?}");
        assert!(copies.join("saved.json").exists(), "listing changes nothing");
    }

    #[test]
    fn sweeping_removes_only_the_copies_their_pages_hold_already() {
        let (_tmp, root, copies) = workspace();
        put(&root, "Saved.md", b"typed\n");
        put(&root, "Unsaved.md", b"loaded\n");
        write(&copies, "saved", "Saved.md", "typed\n", "h", None).unwrap();
        write(&copies, "unsaved", "Unsaved.md", "typed\n", "h", None).unwrap();
        write(&copies, "gone", "Gone.md", "typed\n", "h", None).unwrap();
        put(&copies, "unreadable.json", b"{ not a copy");
        // An old copy in the workspace is never removed here.
        let old = Recovery {
            id: "old".into(),
            path: "Saved.md".into(),
            text: "typed\n".into(),
            base_hash: "h".into(),
            saved_at_ms: 1,
            folder: None,
        };
        put(&root, &format!("{RECOVERY_DIR}/old.json"), &serde_json::to_vec(&old).unwrap());

        assert_eq!(sweep_saved(&root, &copies), 1);
        assert!(!copies.join("saved.json").exists());
        for kept in ["unsaved.json", "gone.json", "unreadable.json"] {
            assert!(copies.join(kept).exists(), "{kept} kept");
        }
        assert!(root.join(RECOVERY_DIR).join("old.json").exists());
        assert_eq!(fs::read(root.join("Saved.md")).unwrap(), b"typed\n");
        // Nothing to sweep, or no folder: nothing happens.
        assert_eq!(sweep_saved(&root, &copies), 0);
        assert_eq!(sweep_saved(&root, &root.join("no such folder")), 0);
    }

    #[test]
    fn remove_is_quiet_when_already_gone() {
        let (_tmp, _root, copies) = workspace();
        remove(&copies, "missing").unwrap();
    }

    // A copy is written on every unsaved edit, and `remove` leaves its
    // workspace's folder: every workspace ever edited kept an empty folder
    // in the app's data (e2e runs left dozens). At start, the empty ones go;
    // anything holding something stays as it is.
    #[test]
    fn empty_workspace_folders_go_at_start_and_nothing_else_does() {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("app-data");
        let recovery = app_data.join(APP_RECOVERY_DIR);
        for name in ["empty-1", "empty-2", "with-copy", "with-odd-file", "with-folder/inner"] {
            fs::create_dir_all(recovery.join(name)).unwrap();
        }
        fs::write(recovery.join("with-copy/s1.json"), b"{}").unwrap();
        fs::write(recovery.join("with-odd-file/.DS_Store"), b"").unwrap();
        fs::write(recovery.join("loose-file"), b"x").unwrap();
        let outside = tmp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, recovery.join("link-to-empty")).unwrap();

        assert_eq!(sweep_empty_folders(&app_data), 2);

        let mut left: Vec<String> = fs::read_dir(&recovery).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["link-to-empty", "loose-file", "with-copy", "with-folder", "with-odd-file"]);
        assert!(recovery.join("with-copy/s1.json").exists() && recovery.join("with-folder/inner").is_dir());
        assert!(outside.is_dir(), "a link's target is never touched");
        // No recovery folder at all, or app data that isn't there: nothing to do.
        assert_eq!(sweep_empty_folders(&tmp.path().join("nowhere")), 0);
    }
}
