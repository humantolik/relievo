//! Emptying `.trash/` (PLAN "Empty trash and cleanup", 2026-12-01): the one
//! place the app deletes anything for good.
//!
//! - `contents` counts what is in the workspace's own `.trash/` folder, for
//!   the confirmation: every entry right in it by name (hidden ones too), and
//!   the pages and files in them at any depth. It reads names only, never a
//!   file.
//! - `empty` removes the entries that count named, and only those: an entry
//!   that came meanwhile stays. Then it reads `.trash/` again and says what
//!   is left, so a failure part way is never reported as done.
//!
//! What it never does:
//! - follow a link: a link anywhere in `.trash/` is removed itself, whatever
//!   it leads to (decided by the folder listing's own entry type, which
//!   doesn't follow links);
//! - empty a `.trash` that is a link, even one to a folder in the workspace,
//!   or that isn't a folder;
//! - remove `.trash/` itself, or anything outside it;
//! - unlock or change the permissions of anything to remove it (a locked
//!   file, a folder that can't be changed: they are left and named);
//! - run in a workspace with a newer format (read-only), while a rename or
//!   move a crash stopped is kept unfinished (finishing it may need what is
//!   in `.trash/`), or for another folder than the open one.
//!
//! One gap, as with `fsops::rename_new`: std has no way to remove a folder's
//! entries relative to the folder it opened, so a folder in `.trash/` that
//! another program replaces with a link in the moment between the check and
//! the removal could have entries removed through that link (docs/format-gaps.md).
//!
//! test/contract/fs-contract.json holds the cases, run against this module
//! and against its TypeScript copy in test/fs-commands.ts.

use crate::fsops::{self, FsError, TRASH_DIR};
use crate::history;
use crate::version;
use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// What `.trash/` holds, for the confirmation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrashContents {
    /// Every entry right in `.trash/`, hidden ones too, in byte order: what
    /// `empty` is then given.
    pub entries: Vec<String>,
    /// How many pages and files each of them holds, in the same order: more in
    /// one of them by the time of the answer is no part of the question.
    pub each: Vec<usize>,
    /// Pages (`.md` files) and other files at any depth (see `counted`).
    pub pages: usize,
    pub files: usize,
}

/// What `empty` did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Emptied {
    /// Pages and files removed for good, counted as `contents` counts them.
    pub pages: usize,
    pub files: usize,
    /// What is still there of the entries it was given, read from the disk
    /// afterwards, workspace-relative (`.trash/...`): each page and file
    /// left, and an entry left holding none of them by its own path. Empty
    /// only when every one of them is gone.
    pub left: Vec<String>,
}

/// How a file in `.trash/` is counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Counted {
    Page,
    File,
    /// macOS's own `.DS_Store` and `._` files, a delete's
    /// `.notebook-deleted.json`, the app's `.notebook-*.tmp` temp files.
    Not,
}

/// How a file (or link) named `name` counts, by its name alone.
fn counted(name: &str) -> Counted {
    let apps_own = name == fsops::DELETED_MARKER || (name.starts_with(".notebook-") && name.ends_with(".tmp"));
    if name == ".DS_Store" || name.starts_with("._") || apps_own {
        return Counted::Not;
    }
    // An iCloud Drive placeholder stands for the file it names.
    let shown = name
        .strip_prefix('.')
        .and_then(|rest| rest.strip_suffix(".icloud"))
        .unwrap_or(name);
    if fsops::is_markdown_name(shown) {
        Counted::Page
    } else {
        Counted::File
    }
}

#[derive(Default)]
struct Tally {
    pages: usize,
    files: usize,
}

impl Tally {
    fn add(&mut self, name: &str) {
        match counted(name) {
            Counted::Page => self.pages += 1,
            Counted::File => self.files += 1,
            Counted::Not => {}
        }
    }
}

fn trash_error(what: &str) -> FsError {
    FsError::Io {
        message: format!("{TRASH_DIR}/ {what}"),
    }
}

/// The workspace's own `.trash` folder, or None when there is none. A link
/// (wherever it leads) or anything else that isn't a folder is refused.
fn trash_folder(root: &Path) -> Result<Option<PathBuf>, FsError> {
    if !root.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    let trash = root.join(TRASH_DIR);
    match fs::symlink_metadata(&trash) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() => Err(trash_error(
            "is a link: only a .trash folder of the workspace's own is emptied",
        )),
        Ok(meta) if !meta.is_dir() => Err(trash_error("is not a folder")),
        Ok(_) => Ok(Some(trash)),
    }
}

/// Counts the files under folder `dir` (a real folder, not a link) into
/// `tally`, by name; folders are walked, links never.
fn count_in(dir: &Path, tally: &mut Tally) {
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            count_in(&entry.path(), tally);
        } else {
            tally.add(&entry.file_name().to_string_lossy());
        }
    }
}

/// What `.trash/` holds (see the top). Reads only, so a read-only workspace
/// is counted too.
pub fn contents(root: &Path) -> Result<TrashContents, FsError> {
    let mut held = Vec::new();
    let mut tally = Tally::default();
    if let Some(trash) = trash_folder(root)? {
        for entry in fs::read_dir(&trash)?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let before = tally.pages + tally.files;
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => count_in(&entry.path(), &mut tally),
                _ => tally.add(&name),
            }
            held.push((name, tally.pages + tally.files - before));
        }
    }
    // Byte order is code point order in UTF-8.
    held.sort();
    let (entries, each) = held.into_iter().unzip();
    Ok(TrashContents {
        entries,
        each,
        pages: tally.pages,
        files: tally.files,
    })
}

/// A name `empty` is given: one entry right in `.trash/`.
fn check_name(name: &str) -> Result<(), FsError> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(FsError::InvalidPath {
            message: format!("not an entry in {TRASH_DIR}/: {name:?}"),
        });
    }
    Ok(())
}

/// Removes the entry at `path`, of type `kind` as its folder listed it (a
/// link is never followed): a file or link is removed itself, a folder after
/// everything in it. Goes on past what can't be removed; what was removed is
/// counted into `removed`. `trash` is `.trash/` once links are resolved: a
/// folder is only walked while it is still a folder inside it.
fn remove_entry(path: &Path, kind: fs::FileType, trash: &Path, removed: &mut Tally) {
    if kind.is_dir() {
        let still_ours = fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
            && fs::canonicalize(path).is_ok_and(|real| real.starts_with(trash) && real != trash);
        if !still_ours {
            // Replaced by a link (or something else) since it was listed:
            // that is removed itself, never read through.
            if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_dir()) {
                remove_file(path, removed);
            }
            return;
        }
        if let Ok(read) = fs::read_dir(path) {
            for entry in read.flatten() {
                if let Ok(kind) = entry.file_type() {
                    remove_entry(&entry.path(), kind, trash, removed);
                }
            }
        }
        // Refused while anything is left in it.
        let _ = fs::remove_dir(path);
    } else {
        remove_file(path, removed);
    }
}

fn remove_file(path: &Path, removed: &mut Tally) {
    if fs::remove_file(path).is_ok() {
        removed.add(&path.file_name().unwrap_or_default().to_string_lossy());
    }
}

/// The pages and files left under the entry at `path` (workspace-relative
/// `rel`), read from the disk, links not followed.
fn left_in(path: &Path, rel: &str, out: &mut Vec<String>) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if !meta.is_dir() {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if counted(name) != Counted::Not {
            out.push(rel.to_owned());
        }
        return;
    }
    let Ok(read) = fs::read_dir(path) else {
        // What is in it can't be told: the folder itself is named.
        out.push(rel.to_owned());
        return;
    };
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        left_in(&entry.path(), &format!("{rel}/{name}"), out);
    }
}

/// Empties `.trash/` (see the top): removes the entries named `entries`
/// (each one right in `.trash/`, as `contents` lists them) for good, and
/// says what it removed and what is left. Refused when it was asked about
/// another folder than `root` (`planned_on`), in a workspace with a newer
/// format, and while `journal` (the workspace's journal of a rename or move
/// a crash stopped, `pageops::finish_journal`) is there. Every name is
/// checked before anything is removed.
pub fn empty(
    root: &Path,
    planned_on: &Path,
    entries: &[impl AsRef<str>],
    journal: Option<&Path>,
) -> Result<Emptied, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    let _turn = journal.map(crate::pageops::turn).transpose()?;
    if let Some(journal) = journal {
        match fs::symlink_metadata(journal) {
            Ok(_) => return Err(FsError::Unfinished),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    let mut names: Vec<&str> = entries.iter().map(AsRef::as_ref).collect();
    for name in &names {
        check_name(name)?;
    }
    names.sort_unstable();
    names.dedup();
    let mut removed = Tally::default();
    let mut left = Vec::new();
    let Some(trash) = trash_folder(root)? else {
        return Ok(Emptied {
            pages: 0,
            files: 0,
            left,
        });
    };
    let real_trash = fs::canonicalize(&trash)?;
    for name in &names {
        let path = trash.join(name);
        // A link counts as itself.
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        remove_entry(&path, meta.file_type(), &real_trash, &mut removed);
    }
    fsops::sync_dir(&trash);
    for name in &names {
        let path = trash.join(name);
        if fs::symlink_metadata(&path).is_err() {
            history::forget_trashed(root, name);
            continue;
        }
        let rel = format!("{TRASH_DIR}/{name}");
        let before = left.len();
        left_in(&path, &rel, &mut left);
        if left.len() == before {
            left.push(rel);
        }
    }
    left.sort();
    Ok(Emptied {
        pages: removed.pages,
        files: removed.files,
        left,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    fn workspace() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        fs::create_dir_all(root.join(TRASH_DIR)).unwrap();
        (tmp, root)
    }

    #[test]
    fn a_kept_journal_stops_it_before_anything_is_removed() {
        let (tmp, root) = workspace();
        fs::write(root.join(".trash/A.md"), "a\n").unwrap();
        let journal = tmp.path().join("journal.json");
        fs::write(&journal, "{}").unwrap();
        assert_eq!(empty(&root, &root, &["A.md"], Some(&journal)), Err(FsError::Unfinished));
        assert!(root.join(".trash/A.md").exists());
        // Once it is finished (gone), emptying works.
        fs::remove_file(&journal).unwrap();
        let done = empty(&root, &root, &["A.md"], Some(&journal)).unwrap();
        assert_eq!((done.pages, done.files, done.left.len()), (1, 0, 0));
        assert!(root.join(TRASH_DIR).is_dir());
    }

    #[test]
    fn a_folder_that_can_t_be_read_is_left_and_named() {
        let (_tmp, root) = workspace();
        let stuck = root.join(".trash/E/Stuck");
        fs::create_dir_all(&stuck).unwrap();
        fs::write(stuck.join("A.md"), "a\n").unwrap();
        fs::write(root.join(".trash/E/B.md"), "b\n").unwrap();
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o000)).unwrap();
        let done = empty(&root, &root, &["E"], None);
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o755)).unwrap();
        let done = done.unwrap();
        assert_eq!((done.pages, done.files), (1, 0));
        // Its contents can't be read, so the folder itself is named.
        assert_eq!(done.left, vec![".trash/E/Stuck".to_owned()]);
        assert!(stuck.join("A.md").exists());
    }

    #[test]
    fn a_folder_replaced_by_a_link_after_it_was_listed_is_never_read_through() {
        let (tmp, root) = workspace();
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("Keep.md"), "keep\n").unwrap();
        let entry = root.join(".trash/E");
        fs::create_dir_all(&entry).unwrap();
        let listed = fs::symlink_metadata(&entry).unwrap().file_type();
        // What a swap between the listing and the removal leaves.
        fs::remove_dir(&entry).unwrap();
        symlink(&outside, &entry).unwrap();
        let real_trash = fs::canonicalize(root.join(TRASH_DIR)).unwrap();
        let mut removed = Tally::default();
        remove_entry(&entry, listed, &real_trash, &mut removed);
        assert!(fs::symlink_metadata(&entry).is_err(), "the link itself goes");
        assert_eq!(fs::read_to_string(outside.join("Keep.md")).unwrap(), "keep\n");
        assert_eq!((removed.pages, removed.files), (0, 1));
    }

    #[test]
    fn counts_by_name() {
        assert_eq!(counted("A.md"), Counted::Page);
        assert_eq!(counted("A.MD"), Counted::Page);
        assert_eq!(counted(".A.md.icloud"), Counted::Page);
        assert_eq!(counted(".photo.png.icloud"), Counted::File);
        assert_eq!(counted(".notes"), Counted::File);
        assert_eq!(counted(".md"), Counted::File);
        for not in [".DS_Store", "._A.md", ".notebook-deleted.json", ".notebook-x1.tmp"] {
            assert_eq!(counted(not), Counted::Not, "{not}");
        }
    }
}
