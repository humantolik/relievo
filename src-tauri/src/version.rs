//! The workspace's format version (FORMAT "Version"): `.notebook-app/format.json`,
//! `{"format": "0.9"}`.
//!
//! - Opening a workspace only reads it (`read`). Without the file, or when it
//!   names no version, the workspace counts as the app's own version. When
//!   it is there but can't be read (no permission, a disk or network error, a
//!   file iCloud Drive can't download while offline), its version isn't
//!   known, and the workspace is read-only until it can be read.
//! - The app writes it only with the person's OK (`write`, after "Yes" to
//!   the question it asks once per workspace; a "No, don't ask again" is
//!   remembered in the app's settings, see settings.rs), and never over
//!   anything that is there.
//! - A workspace whose version is newer than the app's is read-only: every
//!   function that changes the workspace calls `ensure_writable` first and
//!   refuses with `FsError::ReadOnly` (or with an I/O error while the file
//!   can't be read).
//!
//! There is no migration runner: nothing needs migrating from v0.1–v0.8.
//! docs/format-gaps.md (Status, item 48) says how one would plug in.
//!
//! src/lib/formatVersion.ts holds the same version rules on the TypeScript
//! side; test/contract/format-versions.json is run against both.

use crate::fsops::{self, FsError};
use serde::Serialize;
use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::Path;

/// The format version this app reads and writes (FORMAT.md's title).
pub const FORMAT_VERSION: &str = "0.9";
/// The app's sidecar folder at the workspace root (FORMAT "Workspace").
pub const SIDECAR_DIR: &str = ".notebook-app";
/// The file in it that holds the workspace's format version.
pub const FORMAT_FILE: &str = "format.json";

/// What is at `.notebook-app/format.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Marker {
    /// Nothing: the app may ask to write it.
    Missing,
    /// Something that names no version the app can read: not JSON, no
    /// `format` string, not a version number, a folder, `.notebook-app` a file, a
    /// link that leads outside the workspace or to nothing. The workspace
    /// counts as the app's own version. It is never replaced.
    Unreadable,
    /// Something that can't be read: no permission, a disk or network
    /// error, a file iCloud Drive can't download while offline, a link in a
    /// loop. It may name a newer version, so the workspace is read-only
    /// until it can be read. It is never replaced.
    Inaccessible,
    /// A file that names a version.
    Found,
}

/// A workspace's format, as the app takes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFormat {
    pub marker: Marker,
    /// The version in the file, as written there; the app's own when the
    /// file is missing or names none; None when it can't be read.
    pub format: Option<String>,
    /// Nothing in the workspace may be changed: its version is newer than
    /// the app's, or its file can't be read.
    pub read_only: bool,
}

/// The parts of a format version: numbers separated by dots, ASCII digits
/// only ("0.3", "0.10", "1"). None for anything else.
fn parts(version: &str) -> Option<Vec<&str>> {
    let parts: Vec<&str> = version.split('.').collect();
    parts
        .iter()
        .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        .then_some(parts)
}

/// Compares two format versions as numbers, part by part: "0.10" is newer
/// than "0.9", "0.3" is "0.3.0", leading zeros don't count, and a number can
/// be any length. None when either isn't a version.
pub fn compare(a: &str, b: &str) -> Option<Ordering> {
    let (a, b) = (parts(a)?, parts(b)?);
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).map_or("", |p| p.trim_start_matches('0'));
        let y = b.get(i).map_or("", |p| p.trim_start_matches('0'));
        // Without leading zeros, the longer number is the bigger one.
        let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
        if order != Ordering::Equal {
            return Some(order);
        }
    }
    Some(Ordering::Equal)
}

/// Whether `version` is newer than the app's: the workspace is read-only.
fn is_newer(version: &str) -> bool {
    compare(version, FORMAT_VERSION) == Some(Ordering::Greater)
}

/// What `.notebook-app/format.json` holds (see `Marker`).
enum Read {
    Missing,
    Unreadable,
    /// Looking at it or reading it failed with this error.
    Inaccessible(io::Error),
    Found(String),
}

/// Reads `.notebook-app/format.json`, writing nothing. Links are followed only
/// as far as they stay inside the workspace, like the old recovery folder.
fn read_marker(root: &Path) -> Read {
    let dir = root.join(SIDECAR_DIR);
    let file = dir.join(FORMAT_FILE);
    for path in [&dir, &file] {
        // A link counts as there even when it leads nowhere.
        let link = match fs::symlink_metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Read::Missing,
            Err(e) => return unreadable_or_inaccessible(e),
            Ok(meta) => meta.file_type().is_symlink(),
        };
        match fsops::is_inside(root, path) {
            Ok(true) => {}
            Ok(false) => return Read::Unreadable,
            Err(e) => return unreadable_or_inaccessible(e),
        }
        // A link may also lead into a folder the app stays out of (ignored.rs):
        // not read either. A `.notebookignore` that can't be read stops
        // whatever asks next by itself.
        if link && fsops::ensure_inside(root, path).is_err() {
            return Read::Unreadable;
        }
    }
    match fs::read(&file) {
        Ok(bytes) => version_in(&bytes).map_or(Read::Unreadable, Read::Found),
        Err(e) => unreadable_or_inaccessible(e),
    }
}

/// What an error while looking at the marker says. One that says no file
/// is there to read (a link that leads to nothing, a folder in place of the
/// file, `.notebook-app` a file) means it names no version. Any other (no
/// permission, a disk or network error, a link in a loop) means something
/// may be there that the app can't read.
fn unreadable_or_inaccessible(e: io::Error) -> Read {
    match e.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::IsADirectory => {
            Read::Unreadable
        }
        _ => Read::Inaccessible(e),
    }
}

/// The version a format.json names: its `format`, a string that is a
/// version, in a JSON object. A byte-order mark before it is skipped, other
/// keys are ignored, and of a key given twice the last counts.
fn version_in(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let json: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let version = json.as_object()?.get("format")?.as_str()?;
    parts(version).map(|_| version.to_owned())
}

fn format_of(read: Read) -> WorkspaceFormat {
    let own = |marker| WorkspaceFormat {
        marker,
        format: Some(FORMAT_VERSION.to_owned()),
        read_only: false,
    };
    match read {
        Read::Found(format) => WorkspaceFormat {
            marker: Marker::Found,
            read_only: is_newer(&format),
            format: Some(format),
        },
        Read::Missing => own(Marker::Missing),
        Read::Unreadable => own(Marker::Unreadable),
        Read::Inaccessible(_) => WorkspaceFormat {
            marker: Marker::Inaccessible,
            format: None,
            read_only: true,
        },
    }
}

/// The workspace's format, from `.notebook-app/format.json`. Only reads: nothing
/// is written when a workspace is opened.
pub fn read(root: &Path) -> Result<WorkspaceFormat, FsError> {
    if !root.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    Ok(format_of(read_marker(root)))
}

/// Refuses with `FsError::ReadOnly` when the workspace's format is newer
/// than the app's, and with `FsError::Io` while its file is there but
/// can't be read (it may name a newer one). Every function that changes the
/// workspace calls this first; the file is read each time, so a workspace
/// another device upgraded meanwhile isn't written either, and one whose
/// file can be read again is written again.
pub fn ensure_writable(root: &Path) -> Result<(), FsError> {
    match read_marker(root) {
        Read::Found(format) if is_newer(&format) => Err(FsError::ReadOnly { format }),
        Read::Inaccessible(e) => Err(FsError::Io {
            message: format!(
                "The notebook's version file {SIDECAR_DIR}/{FORMAT_FILE} can't be read ({e}), so nothing in the notebook is changed for now."
            ),
        }),
        _ => Ok(()),
    }
}

/// Refuses (`FsError::WorkspaceChanged`) what was asked about `asked_for`,
/// another folder than the open workspace `root`: "Change folder…" opened
/// another one while the format question was on screen, or while a page
/// operation was being planned. Paths are compared as given, part by part.
pub fn ensure_asked_for(root: &Path, asked_for: &Path) -> Result<(), FsError> {
    if asked_for == root {
        Ok(())
    } else {
        Err(FsError::WorkspaceChanged)
    }
}

/// Writes `.notebook-app/format.json` with the app's version, after the person's
/// OK to the question asked about `asked_for`, which must be the open
/// workspace `root` (`ensure_asked_for`). Anything at its place is never
/// replaced: the workspace's format is returned as it is (another device
/// may have written the file since the workspace was opened). `.notebook-app/`
/// is made when missing, only inside the workspace; the file is a temp
/// file, flushed, then put in place without replacing anything, with the
/// permissions an ordinary new file gets. If that fails, a `.notebook-app/` made
/// for it is removed again. Returns the workspace's format afterwards.
pub fn write(root: &Path, asked_for: &Path) -> Result<WorkspaceFormat, FsError> {
    ensure_asked_for(root, asked_for)?;
    if !root.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    match read_marker(root) {
        Read::Missing => {}
        there => return Ok(format_of(there)),
    }
    let dir = root.join(SIDECAR_DIR);
    let made = fs::symlink_metadata(&dir).is_err();
    let marker = format!("{{\"format\": \"{FORMAT_VERSION}\"}}\n");
    let written = fsops::create_dir_inside(root, &dir)
        .and_then(|()| fsops::write_new_shared_file(&dir.join(FORMAT_FILE), marker.as_bytes()));
    if let Err(e) = written {
        if made {
            // Only while it is empty: `remove_dir` refuses any other.
            let _ = fs::remove_dir(&dir);
        }
        return Err(e);
    }
    Ok(format_of(Read::Found(FORMAT_VERSION.to_owned())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    const TABLE: &str = include_str!("../../test/contract/format-versions.json");

    #[test]
    fn versions_compare_as_the_shared_table_says() {
        let table: Value = serde_json::from_str(TABLE).expect("the table is valid JSON");
        let mut failures = Vec::new();
        let order = table["order"].as_array().expect("order");
        for case in order {
            let (a, relation, b) = (
                case[0].as_str().unwrap(),
                case[1].as_str().unwrap(),
                case[2].as_str().unwrap(),
            );
            let expected = match relation {
                "<" => Ordering::Less,
                "=" => Ordering::Equal,
                ">" => Ordering::Greater,
                other => panic!("unknown relation {other:?}"),
            };
            if compare(a, b) != Some(expected) {
                failures.push(format!("{a:?} {relation} {b:?}: got {:?}", compare(a, b)));
            }
            if compare(b, a) != Some(expected.reverse()) {
                failures.push(format!("{b:?} vs {a:?}: got {:?}", compare(b, a)));
            }
        }
        let not_versions = table["notVersions"].as_array().expect("notVersions");
        for text in not_versions {
            let text = text.as_str().unwrap();
            if compare(text, FORMAT_VERSION).is_some() || compare(FORMAT_VERSION, text).is_some() {
                failures.push(format!("{text:?} counts as a version"));
            }
        }
        assert!(
            order.len() > 15 && not_versions.len() > 15,
            "the table has its cases"
        );
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn the_app_writes_its_own_version_and_reads_it_back() {
        // The marker always names a version, and the app's own is never
        // newer than itself.
        assert_eq!(
            compare(FORMAT_VERSION, FORMAT_VERSION),
            Some(Ordering::Equal)
        );
        let ws = tempfile::tempdir().unwrap();
        assert_eq!(read(ws.path()).unwrap().marker, Marker::Missing);
        let written = write(ws.path(), ws.path()).unwrap();
        assert_eq!(read(ws.path()).unwrap(), written);
        assert_eq!(
            written,
            WorkspaceFormat {
                marker: Marker::Found,
                format: Some(FORMAT_VERSION.to_owned()),
                read_only: false,
            }
        );
        ensure_writable(ws.path()).unwrap();
    }

    #[test]
    fn a_newer_marker_that_cant_be_read_for_a_while_still_stops_every_change() {
        // As an iCloud Drive file that isn't downloaded while offline, or a
        // disk or network error, would; no permission stands in for them.
        let ws = tempfile::tempdir().unwrap();
        fs::create_dir(ws.path().join(SIDECAR_DIR)).unwrap();
        let marker = ws.path().join(SIDECAR_DIR).join(FORMAT_FILE);
        fs::write(&marker, b"{\"format\": \"9.0\"}\n").unwrap();
        let set_mode =
            |mode| fs::set_permissions(&marker, fs::Permissions::from_mode(mode)).unwrap();
        let newer = Err(FsError::ReadOnly {
            format: "9.0".to_owned(),
        });
        assert_eq!(ensure_writable(ws.path()), newer);

        set_mode(0o000);
        let format = read(ws.path());
        let refused = ensure_writable(ws.path());
        set_mode(0o644);
        assert_eq!(
            format,
            Ok(WorkspaceFormat {
                marker: Marker::Inaccessible,
                format: None,
                read_only: true,
            })
        );
        let Err(FsError::Io { message }) = refused else {
            panic!("{refused:?}");
        };
        assert!(
            message.starts_with("The notebook's version file .notebook-app/format.json can't be read ("),
            "{message}"
        );
        // Read again by every change: once it can be read, it counts again.
        assert_eq!(ensure_writable(ws.path()), newer);
    }

    #[test]
    fn the_marker_gets_the_permissions_of_an_ordinary_new_file() {
        // Other programs and devices read it too: not the owner-only mode of
        // a temp file. An ordinary file made here shows what the umask
        // leaves, whatever it is.
        let ws = tempfile::tempdir().unwrap();
        let ordinary = ws.path().join("ordinary.txt");
        fs::write(&ordinary, b"x").unwrap();
        write(ws.path(), ws.path()).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            mode(&ws.path().join(".notebook-app/format.json")),
            mode(&ordinary)
        );
    }

    #[test]
    // `chmod +a` (macOS ACLs) only exists on the Mac.
    #[cfg_attr(not(target_os = "macos"), ignore = "needs macOS ACLs (chmod +a)")]
    fn a_relievo_folder_made_for_a_marker_that_fails_is_removed_again() {
        // An inherited ACL lets the folder be made but not a file in it, so
        // the marker fails after `.notebook-app/` was made for it.
        let ws = tempfile::tempdir().unwrap();
        let root = ws.path().join("Notes");
        fs::create_dir(&root).unwrap();
        let acl = |arg: &str, rule: Option<&str>| {
            let status = Command::new("chmod")
                .arg(arg)
                .args(rule)
                .arg(&root)
                .status()
                .unwrap();
            assert!(status.success(), "chmod {arg} {rule:?}");
        };
        acl("+a", Some("everyone deny add_file,directory_inherit"));
        let result = write(&root, &root);
        acl("-N", None);
        assert!(matches!(result, Err(FsError::Io { .. })), "{result:?}");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }
}
