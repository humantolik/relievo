//! File operations on a workspace folder. Everything here takes the
//! workspace root explicitly so it can be tested without Tauri.
//!
//! Rules this module enforces:
//! - Paths coming from the UI are relative, '/'-separated and may not
//!   escape the workspace root, through `..` or through symlinks. No segment
//!   may start with '.': hidden entries (`.trash/`, `.obsidian/`,
//!   `.notebook-app/`...) aren't part of the notebook (FORMAT "Workspace").
//! - A missing folder is only created once the deepest folder that exists
//!   is known to be inside the workspace.
//! - Writes go to a temp file in the same folder, are flushed to disk and
//!   then renamed over the target, so a page is never half-written.
//! - A write is refused when the file on disk is no longer the version the
//!   editor loaded (someone else changed it), unless the caller asks to keep
//!   its own version; then the outside version is first copied to `.trash/`.
//! - Everything that goes to `.trash/` gets its own event folder there,
//!   `<date time> <what>/`, holding it at its relative path (FORMAT "Trash").
//!   Nothing in `.trash/` is ever overwritten or reused.
//! - A workspace with a newer format than the app's is read-only (FORMAT
//!   "Version"): every function here that changes the workspace refuses
//!   first, through `version::ensure_writable`.

use crate::history;
use crate::ignored::{self, Ignored};
use crate::names;
use crate::version;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const TRASH_DIR: &str = ".trash";

/// In each `deleted` event's folder: what was deleted, by relative path
/// (FORMAT v0.5 "Trash"), `{"deleted":["Projects/Client A.md","Projects/Client A"]}`.
pub const DELETED_MARKER: &str = ".notebook-deleted.json";

/// The bytes of a `DELETED_MARKER` naming `paths`.
pub fn deleted_marker(paths: &[impl AsRef<str>]) -> Vec<u8> {
    let paths: Vec<&str> = paths.iter().map(AsRef::as_ref).collect();
    let mut bytes = serde_json::to_vec(&serde_json::json!({ "deleted": paths })).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}
/// A page's images and files, inside its same-name folder (FORMAT "Pages").
pub const ASSETS_DIR: &str = "_assets";

/// What a trash event was; it names the event's folder (FORMAT "Trash").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrashKind {
    /// The version on disk that "Keep mine" replaced.
    OutsideVersion,
    /// Edits the person chose to discard.
    UnsavedEdits,
    /// A page the person deleted, with its folder.
    Deleted,
}

impl TrashKind {
    /// What the event's folder name says it was (pageops.rs reads it back).
    pub(crate) fn label(self) -> &'static str {
        match self {
            TrashKind::OutsideVersion => "outside version",
            TrashKind::UnsavedEdits => "unsaved edits",
            TrashKind::Deleted => "deleted",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Dir,
}

/// One entry of the raw workspace listing. Pages and their same-name
/// folders are merged into one row on the TypeScript side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub name: String,
    /// Path relative to the workspace root, '/'-separated.
    pub path: String,
    pub kind: EntryKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<TreeEntry>>,
    /// A page's frontmatter, from its opening fence to the end of its
    /// closing fence line, when the page starts with one that ends within
    /// its first HEAD_BYTES (the sidebar reads `title:` from it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frontmatter: Option<String>,
    /// Only in a `.trash/` listing: a folder that holds a hidden file at any
    /// depth (macOS's `.DS_Store` and AppleDouble files don't count). Hidden
    /// entries are never listed, so this is what shows such a folder can be
    /// restored: it comes back whole, its hidden files with it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub holds_hidden: bool,
    /// Only on a file that is a link (a shortcut): where in the workspace it
    /// ends, relative and spelled as on disk, or `Some(None)` (null) when the
    /// app doesn't read through it: it leads outside or into a folder the app
    /// stays out of, or it is in `.trash/`. None, too, for a link where that
    /// couldn't be told: reading the page then says why.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut: Option<Option<String>>,
}

/// How much of a page a listing reads to find its frontmatter. A listing
/// reads no more of any page, so it stays quick in a big workspace.
pub const HEAD_BYTES: usize = 4096;

/// The frontmatter listings found, by the page's path, with the page's
/// `Stamp` then: a page that still has it isn't read again. Each listing
/// keeps only the pages it found, and only once they are `settled`.
#[derive(Default)]
pub struct HeadCache {
    heads: HashMap<PathBuf, Head>,
    /// Pages a listing found where the one before didn't have them, the same
    /// file as one that is gone since: from, to (`take_renamed`).
    renamed: Vec<(PathBuf, PathBuf)>,
}

impl HeadCache {
    /// The pages another program renamed or moved between listings since
    /// this was last asked, by their paths in the notebook.
    pub fn take_renamed(&mut self, root: &Path) -> Vec<(String, String)> {
        let rel = |path: &Path| Some(path.strip_prefix(root).ok()?.to_str()?.to_owned());
        std::mem::take(&mut self.renamed).iter().filter_map(|(from, to)| Some((rel(from)?, rel(to)?))).collect()
    }

    /// The app itself moved these: no other program did.
    pub fn moved(&mut self, root: &Path, moves: &[(String, String)]) {
        for (from, to) in moves {
            let (from, to) = (root.join(from), root.join(to));
            let along: Vec<PathBuf> = self.heads.keys().filter(|page| page.starts_with(&from)).cloned().collect();
            for page in along {
                if let (Some(head), Ok(rest)) = (self.heads.remove(&page), page.strip_prefix(&from)) {
                    let place = if rest.as_os_str().is_empty() { to.clone() } else { to.join(rest) };
                    self.heads.insert(place, head);
                }
            }
        }
    }

    /// Takes in what a listing found.
    fn listed(&mut self, found: HashMap<PathBuf, Head>) {
        let gone: Vec<(&PathBuf, &Head)> = self.heads.iter().filter(|(page, _)| !found.contains_key(*page)).collect();
        if !gone.is_empty() {
            let new = found.iter().filter(|(page, _)| !self.heads.contains_key(*page));
            let new: HashMap<u64, (&PathBuf, &Head)> = new.map(|(page, head)| (head.stamp.file, (page, head))).collect();
            for (from, was) in gone {
                // (Edited since, too: a disk may give a number out again, but not
                // with the moment the first file was made.)
                let Some((to, _)) = new.get(&was.stamp.file).filter(|(_, is)| is.born.is_some() && is.born == was.born) else {
                    continue;
                };
                // (On a disk that ignores letter case, `brief.md` still finds `Brief.md`.)
                let left = fs::symlink_metadata(from).ok().zip(fs::symlink_metadata(to).ok());
                if left.is_none_or(|(old, new)| same_file(&old, &new)) {
                    self.renamed.push((from.clone(), (*to).clone()));
                }
            }
        }
        self.heads = found;
    }
}

struct Head {
    stamp: Stamp,
    /// When the file was made.
    born: Option<SystemTime>,
    frontmatter: Option<String>,
}

/// What tells a listing that a page is unchanged: its size and modification
/// time, its change time and its file number. A program that rewrites a
/// page and sets its modification time back (`cp -p`, `rsync -t`, `touch
/// -r`, a backup restore) can't set the change time, and a temp file renamed
/// over the page has a file number of its own. On FAT and exFAT the change
/// time is the modification time; there the file number and `settled` are
/// all that help.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct Stamp {
    len: u64,
    modified: SystemTime,
    /// Seconds and nanoseconds.
    pub(crate) changed: (i64, i64),
    file: u64,
}

impl Stamp {
    /// The stamp of a file whose text is read right after this, once it says
    /// something: a file changed a moment ago can be changed again without it
    /// (`SETTLED`).
    pub(crate) fn settled(meta: &fs::Metadata) -> Option<Stamp> {
        Stamp::of(meta).filter(|stamp| settled(stamp.modified, SystemTime::now()))
    }

    /// None when the volume gives no modification time.
    pub(crate) fn of(meta: &fs::Metadata) -> Option<Stamp> {
        #[cfg(unix)]
        let (changed, file) = {
            use std::os::unix::fs::MetadataExt;
            ((meta.ctime(), meta.ctime_nsec()), meta.ino())
        };
        #[cfg(not(unix))]
        let (changed, file) = ((0, 0), 0);
        Some(Stamp {
            len: meta.len(),
            modified: meta.modified().ok()?,
            changed,
            file,
        })
    }
}

/// How long before a listing a page must have been modified for what the
/// listing read to be kept. FAT keeps times to 2 s (HFS+ to 1 s, exFAT to
/// 10 ms), so a second write within that time can leave the stamp as the
/// first one left it, change time and file number included on FAT. A page
/// modified more recently, or with a time ahead of the clock, is read again
/// by the next listing.
const SETTLED: Duration = Duration::from_secs(2);

/// Whether a page modified at `modified` is `SETTLED` at `now`.
fn settled(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified).is_ok_and(|age| age >= SETTLED)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageContent {
    pub text: String,
    /// SHA-256 of the exact bytes on disk.
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub hash: String,
    /// Workspace-relative path of the outside version moved to `.trash/`,
    /// when the write replaced a file someone else had changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trashed: Option<String>,
    /// Why the version it replaced couldn't be kept (history.rs), when one
    /// was due. The page is saved all the same.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_failed: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FsError {
    NoWorkspace,
    InvalidPath {
        message: String,
    },
    /// `path` (as the caller gave it, or where it leads) is in a folder
    /// `.notebookignore` names (ignored.rs): the app doesn't open or change it.
    /// `folder`: it is such a folder or holds one, which is never moved,
    /// renamed or deleted, and whose name nothing else takes.
    Ignored {
        path: String,
        folder: bool,
    },
    NotUtf8,
    /// A page longer than an agent is given (agent_view.rs): how long, in bytes.
    TooLarge {
        size: u64,
    },
    /// The page is only in iCloud Drive (macOS keeps its name and size here,
    /// not its text), and downloading it failed: the Mac is offline, say.
    NotDownloaded,
    /// The file on disk is not the version the editor loaded.
    Conflict {
        deleted: bool,
    },
    /// Another program has the page open for writing: a save would put a new
    /// file in its place, and what that program writes next would be lost.
    /// `path`: which page, when it isn't the one being saved (a page operation
    /// writes several).
    Busy {
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    /// Another program (a second copy of the app) is at a page operation in this
    /// workspace right now (pageops::turn).
    InUse,
    /// The workspace's format (as written in `.notebook-app/format.json`) is newer
    /// than the app's: nothing in it is changed (FORMAT "Version").
    ReadOnly {
        format: String,
    },
    /// An answer to a question asked about another folder than the open
    /// workspace: "Change folder…" opened another one meanwhile.
    WorkspaceChanged,
    /// A page operation found nothing at `path` (as the caller gave it).
    NotFound {
        path: String,
    },
    /// A page operation would put something at `path` (as the caller gave
    /// it), where an entry is, or where a name taken in that folder is
    /// (FORMAT "File names"). Nothing is ever replaced.
    AlreadyExists {
        path: String,
    },
    /// A rename or move a crash stopped couldn't be finished, and its
    /// journal is kept (pageops::finish_journal): no other page operation
    /// runs until it is finished or the person leaves it unfinished, so the
    /// journal is never replaced.
    Unfinished,
    /// A change an agent proposed isn't accepted, rejected or taken in
    /// (proposals.rs).
    Proposal {
        why: crate::proposals::Why,
    },
    /// An operation failed part way (`cause`), and not all it had done could be
    /// put back (a disk that went away or filled up). `moved`: the entries that
    /// aren't where they were, as (from, where each is now); `written`: the
    /// pages that hold their new text. `kept`: its journal is still there, so
    /// it can be finished (pageops::finish_journal) once the disk lets it.
    HalfDone {
        cause: Box<FsError>,
        moved: Vec<(String, String)>,
        written: Vec<String>,
        kept: bool,
    },
    Io {
        message: String,
    },
}

impl From<io::Error> for FsError {
    fn from(e: io::Error) -> Self {
        FsError::Io {
            message: e.to_string(),
        }
    }
}

impl FsError {
    /// What went wrong, for a sentence that ends in it.
    pub fn reason(&self) -> String {
        match self {
            FsError::Io { message } | FsError::InvalidPath { message } => message.clone(),
            other => format!("{other:?}"),
        }
    }
}

impl std::fmt::Display for FsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

pub fn hash_bytes(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(crate) fn is_markdown_name(name: &str) -> bool {
    name.len() > 3 && name.to_ascii_lowercase().ends_with(".md")
}

fn invalid(message: impl Into<String>) -> FsError {
    FsError::InvalidPath {
        message: message.into(),
    }
}

/// Turns a workspace-relative page path into an absolute path, refusing
/// anything that could point outside the workspace or into a hidden entry.
pub fn resolve_page_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    check_page_path(rel)?;
    resolve_entry_path(root, rel)
}

/// Whether `rel` is a page path at all, whatever is on disk: what a recovery
/// copy or a copy in `.trash/` keeps the text of. Those are written outside
/// the page's own place, so a page in a folder the app stays out of (its
/// line written while the page was open with unsaved edits) keeps its text.
pub(crate) fn check_page_path(rel: &str) -> Result<(), FsError> {
    checked_segments(rel)?;
    if !is_markdown_name(rel.rsplit('/').next().unwrap_or("")) {
        return Err(invalid(format!("not a .md file: {rel:?}")));
    }
    Ok(())
}

/// Turns a workspace-relative path of any entry (file or folder) into an
/// absolute path, refusing anything that could point outside the workspace,
/// into a hidden entry or into a folder the app stays out of (ignored.rs).
/// `.trash/` is a hidden entry: the trash helpers write there, but only at
/// paths they make themselves.
pub(crate) fn resolve_entry_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let below = checked_segments(rel)?;
    ignored::ensure_visible(root, rel)?;
    Ok(root.join(below))
}

/// A workspace-relative path as the UI gives it, refused when it could point
/// outside the workspace or into a hidden entry.
pub(crate) fn checked_segments(rel: &str) -> Result<PathBuf, FsError> {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\0') {
        return Err(invalid(format!("not a relative path: {rel:?}")));
    }
    let mut path = PathBuf::new();
    for part in rel.split('/') {
        // A leading '.' also covers "." and "..".
        if part.is_empty() || part.starts_with('.') {
            return Err(invalid(format!("bad path segment in {rel:?}")));
        }
        path.push(part);
    }
    Ok(path)
}

/// `resolve_entry_path` for an entry that is moved, renamed or deleted, or
/// for the place it goes to: never a folder `.notebookignore` names, or one
/// that holds it.
pub(crate) fn resolve_movable_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let path = root.join(checked_segments(rel)?);
    // First, so that what a line names is refused as such, a file too.
    ignored::ensure_movable(root, rel, &path)?;
    ignored::ensure_visible(root, rel)?;
    Ok(path)
}

/// Whether an existing folder (or file) really sits inside the workspace
/// after symlinks are resolved. An error when either can't be resolved (a
/// link that leads nowhere, say).
pub(crate) fn is_inside(root: &Path, path: &Path) -> io::Result<bool> {
    let root = fs::canonicalize(root)?;
    Ok(fs::canonicalize(path)?.starts_with(&root))
}

/// Checks that an existing folder (or file) really sits inside the
/// workspace after symlinks are resolved, and not in a folder the app stays
/// out of (ignored.rs).
pub fn ensure_inside(root: &Path, dir: &Path) -> Result<(), FsError> {
    ensure_inside_with(root, dir, Path::new(""))
}

/// `ensure_inside` for folder `existing`, and for `missing`, the folders to be
/// made in it: neither may be, or lead into, a folder the app stays out of.
fn ensure_inside_with(root: &Path, existing: &Path, missing: &Path) -> Result<(), FsError> {
    let real_root = fs::canonicalize(root)?;
    let real = fs::canonicalize(existing)?;
    if !real.starts_with(&real_root) {
        return Err(invalid("path leaves the workspace"));
    }
    ignored::ensure_not_behind(root, existing, &real_root, &real)?;
    if missing.as_os_str().is_empty() {
        return Ok(());
    }
    ignored::ensure_not_behind(root, &existing.join(missing), &real_root, &real.join(missing))
}

/// Creates folder `dir` and any missing parents, but only after checking
/// that the deepest folder that already exists is inside the workspace, so
/// a folder link that leads outside never gets folders made through it.
pub(crate) fn create_dir_inside(root: &Path, dir: &Path) -> Result<(), FsError> {
    let mut existing = dir;
    // symlink_metadata: a link counts as existing even when it's broken.
    while fs::symlink_metadata(existing).is_err() {
        existing = existing
            .parent()
            .ok_or_else(|| invalid("no existing folder above"))?;
    }
    ensure_inside_with(root, existing, dir.strip_prefix(existing).unwrap_or(Path::new("")))?;
    fs::create_dir_all(dir)?;
    ensure_inside(root, dir)
}

/// The file that holds a page's bytes: the page itself, or the file a
/// symlinked page points to. Refuses a page whose folder or whose link leads
/// outside the workspace (owner, 2026-10-26: a symlinked page that points
/// outside is not read or written through). The page doesn't have to exist.
pub(crate) fn page_file(root: &Path, page: &Path) -> Result<PathBuf, FsError> {
    let parent = page
        .parent()
        .ok_or_else(|| invalid("page has no parent folder"))?;
    ensure_inside(root, parent)?;
    match fs::symlink_metadata(page) {
        Ok(meta) if meta.file_type().is_symlink() => {
            // The link, not where it ends: it may lead through an entry the
            // app stays out of.
            ensure_inside(root, page)?;
            Ok(fs::canonicalize(page)?)
        }
        _ => Ok(page.to_path_buf()),
    }
}

/// Lists the workspace: every folder and every file, skipping hidden
/// entries (names starting with '.', which includes `.trash` and the
/// `.Name.md.icloud` placeholders iCloud Drive leaves of pages it hasn't
/// downloaded). A folder `.notebookignore` names isn't walked: it is listed
/// with its own page only (ignored.rs), and a file it names isn't listed.
/// Symlinked folders are not followed, so a link loop can't hang the app. Each
/// page comes with its frontmatter, read from its first HEAD_BYTES unless
/// `cache` holds it.
pub fn list_tree(root: &Path, cache: &mut HeadCache) -> Result<Vec<TreeEntry>, FsError> {
    if !root.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    let ignored = Ignored::read(root)?;
    let mut heads = Heads {
        // Before any page is looked at (see `settled`).
        now: SystemTime::now(),
        cached: &cache.heads,
        found: HashMap::new(),
    };
    let tree = walk(root, root, "", &ignored, &mut Look::Listing(&mut heads));
    let found = heads.found;
    cache.listed(found);
    Ok(tree)
}

/// Every page the search looks in, as the listing walks the workspace, so the
/// two never differ: a page the sidebar has (none in an `_assets` folder), but
/// for links that lead out of the notebook. Reads no page.
pub fn pages_to_search(root: &Path) -> Result<SeenPages, FsError> {
    if !root.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    let ignored = Ignored::read(root)?;
    let mut seen = SeenPages::default();
    walk(root, root, "", &ignored, &mut Look::Search(&mut seen));
    Ok(seen)
}

/// What a walk of the workspace is for.
enum Look<'a, 'b> {
    /// The sidebar's listing: each page with its frontmatter.
    Listing(&'a mut Heads<'b>),
    /// The pages to search, and what of the notebook can't be.
    Search(&'a mut SeenPages),
}

/// What the search found of the notebook on the disk, before reading it.
#[derive(Default)]
pub struct SeenPages {
    pub pages: Vec<SeenPage>,
    /// Pages only in iCloud: reading them would download them.
    pub in_cloud: usize,
    /// Pages the disk says nothing about.
    pub unread: usize,
    /// Folders that can't be listed, or not to their end.
    pub unread_folders: usize,
}

pub struct SeenPage {
    /// Relative to the workspace root, '/'-separated.
    pub path: String,
    pub file: PathBuf,
    pub modified: Option<SystemTime>,
    pub born: Option<SystemTime>,
    pub stamp: Option<Stamp>,
}

impl SeenPage {
    /// Whether what is read of the page now can be kept for as long as it has
    /// this stamp (`SETTLED`); `now`: before the page was looked at.
    pub fn settled(&self, now: SystemTime) -> bool {
        self.stamp.is_some() && self.modified.is_some_and(|modified| settled(modified, now))
    }
}

/// What one listing knows about frontmatter: what earlier ones kept, and
/// what it keeps itself.
struct Heads<'a> {
    now: SystemTime,
    cached: &'a HashMap<PathBuf, Head>,
    found: HashMap<PathBuf, Head>,
}

/// Whether `name` is the placeholder iCloud Drive leaves of a page it hasn't
/// downloaded: `.Name.md.icloud` (macOS before 14).
fn is_page_placeholder(name: &str) -> bool {
    name.strip_prefix('.')
        .and_then(|name| name.strip_suffix(".icloud"))
        .is_some_and(is_markdown_name)
}

fn walk(root: &Path, dir: &Path, rel: &str, ignored: &Ignored, look: &mut Look) -> Vec<TreeEntry> {
    let read = match fs::read_dir(dir) {
        Ok(read) => read,
        Err(e) => {
            if let Look::Search(seen) = look
                && e.kind() != io::ErrorKind::NotFound
            {
                seen.unread_folders += 1;
            }
            return Vec::new();
        }
    };
    let mut out = Vec::new();
    for entry in read.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            if let Look::Search(seen) = look
                && is_page_placeholder(&name)
            {
                seen.in_cloud += 1;
            }
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if file_type.is_dir() {
            if matches!(look, Look::Search(_)) && names::is_reserved_page_name(&name) {
                continue;
            }
            let children = if ignored.names(&path) {
                own_page(root, &entry.path(), &name, &path, ignored, look)
            } else {
                walk(root, &entry.path(), &path, ignored, look)
            };
            out.push(TreeEntry {
                name,
                path,
                kind: EntryKind::Dir,
                children: Some(children),
                frontmatter: None,
                holds_hidden: false,
                shortcut: None,
            });
        } else if (file_type.is_file() || file_type.is_symlink()) && !ignored.names(&path) {
            out.extend(file_entry(root, entry.path(), name, path, file_type, look));
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// A file as the listing shows it. Files of every kind: links point at
/// images and PDFs too, and the link resolver must see them. A link counts
/// as the file it leads to; a broken one isn't listed.
fn file_entry(
    root: &Path,
    file: PathBuf,
    name: String,
    path: String,
    file_type: fs::FileType,
    look: &mut Look,
) -> Option<TreeEntry> {
    let found = fs::metadata(&file);
    if let (Look::Search(seen), Err(e)) = (&mut *look, &found)
        && !file_type.is_symlink()
        && e.kind() != io::ErrorKind::NotFound
        && is_markdown_name(&name)
    {
        seen.unread += 1;
    }
    let meta = found.ok().filter(fs::Metadata::is_file)?;
    // A link that leads outside the workspace, or into a folder the app
    // stays out of, is listed, but never read through (owner, 2026-10-26;
    // read_page refuses it too).
    let end = file_type.is_symlink().then(|| shortcut_end(root, &file));
    let unread = matches!(end, Some(Ok(None) | Err(_)));
    let frontmatter = match look {
        _ if !is_markdown_name(&name) || unread => None,
        Look::Listing(heads) => page_frontmatter(file, &meta, heads),
        // (A page in `.trash/`, say, isn't found by a link to it.)
        Look::Search(_) if matches!(&end, Some(Ok(Some(end))) if is_hidden(end)) => None,
        Look::Search(seen) => {
            // Reading a page iCloud Drive hasn't downloaded would download it.
            if is_dataless(&meta) {
                seen.in_cloud += 1;
            } else {
                seen.pages.push(SeenPage {
                    path: path.clone(),
                    file,
                    modified: meta.modified().ok(),
                    born: meta.created().ok(),
                    stamp: Stamp::of(&meta),
                });
            }
            None
        }
    };
    Some(TreeEntry {
        name,
        path,
        kind: EntryKind::File,
        children: None,
        frontmatter,
        holds_hidden: false,
        shortcut: end.and_then(Result::ok),
    })
}

/// Where in the workspace link `file` ends, relative to it, or None when the
/// app doesn't read through the link. An error when that can't be told.
fn shortcut_end(root: &Path, file: &Path) -> Result<Option<String>, FsError> {
    match ensure_inside(root, file) {
        Ok(()) => {}
        Err(FsError::Ignored { .. } | FsError::InvalidPath { .. }) => return Ok(None),
        Err(e) => return Err(e),
    }
    let (real, real_root) = (fs::canonicalize(file)?, fs::canonicalize(root)?);
    let end = real.strip_prefix(&real_root).ok().and_then(Path::to_str);
    end.map(|end| Some(end.to_owned())).ok_or_else(|| invalid("its end can't be named"))
}

/// Whether `rel` is a hidden entry, or in one: not part of the notebook.
fn is_hidden(rel: &str) -> bool {
    rel.split('/').any(|part| part.starts_with('.'))
}

/// All that is listed of a folder `.notebookignore` names: its own page,
/// `Name/Name.md`. The folder itself is never read, however much it holds.
/// (A line may name that page too: then nothing is.)
fn own_page(root: &Path, dir: &Path, name: &str, rel: &str, ignored: &Ignored, look: &mut Look) -> Vec<TreeEntry> {
    let mut page = format!("{name}.md");
    let mut file = dir.join(&page);
    let Ok(meta) = fs::symlink_metadata(&file) else {
        return Vec::new();
    };
    // Spelled as on disk, as every other entry, when the disk took this
    // spelling for another one.
    let spelled = if meta.is_file() { fs::canonicalize(&file).ok() } else { None };
    if let Some(on_disk) = spelled.as_deref().and_then(Path::file_name).and_then(|n| n.to_str())
        && on_disk != page
    {
        page = on_disk.to_owned();
        file = dir.join(&page);
    }
    let path = format!("{rel}/{page}");
    // Before the page is looked at: a search would have it by then.
    if ignored.names(&path) {
        return Vec::new();
    }
    file_entry(root, file, page, path, meta.file_type(), look)
        .into_iter()
        .collect()
}

/// A page's frontmatter: from what an earlier listing kept while the page
/// has the same `Stamp`, else read from its first HEAD_BYTES. What is read
/// is kept for the next listing once the page is `settled`; a page that
/// couldn't be read isn't kept either (both are read again next time).
fn page_frontmatter(page: PathBuf, meta: &fs::Metadata, heads: &mut Heads) -> Option<String> {
    // Reading a page iCloud Drive hasn't downloaded would download it.
    if is_dataless(meta) {
        return None;
    }
    let stamp = Stamp::of(meta);
    if let Some(head) = heads.cached.get(&page)
        && Some(head.stamp) == stamp
    {
        let frontmatter = head.frontmatter.clone();
        let kept = Head {
            stamp: head.stamp,
            born: head.born,
            frontmatter: frontmatter.clone(),
        };
        heads.found.insert(page, kept);
        return frontmatter;
    }
    let (head, whole) = read_head(&page)?;
    let frontmatter = frontmatter_block(&head, whole).map(str::to_owned);
    if let Some(stamp) = stamp.filter(|stamp| settled(stamp.modified, heads.now)) {
        let kept = Head {
            stamp,
            born: meta.created().ok(),
            frontmatter: frontmatter.clone(),
        };
        heads.found.insert(page, kept);
    }
    frontmatter
}

/// The first HEAD_BYTES of a file, and whether that is all of it; None when
/// it can't be read.
fn read_head(path: &Path) -> Option<(Vec<u8>, bool)> {
    let mut head = Vec::with_capacity(HEAD_BYTES + 1);
    fs::File::open(path)
        .ok()?
        .take(HEAD_BYTES as u64 + 1)
        .read_to_end(&mut head)
        .ok()?;
    let whole = head.len() <= HEAD_BYTES;
    head.truncate(HEAD_BYTES);
    Some((head, whole))
}

/// The frontmatter at the start of `bytes` (after a BOM), as markdownFile.ts
/// splits it: an opening `---` line, then lines up to the first `---` line,
/// each fence allowing spaces and tabs after it. From the opening fence to
/// the end of the closing fence line; None when there is none, when it
/// isn't UTF-8, or when it doesn't end within `bytes`. A closing fence
/// without a line break counts only where the file ends (`whole`).
fn frontmatter_block(bytes: &[u8], whole: bool) -> Option<&str> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let is_fence = |line: &[u8]| {
        line.strip_prefix(b"---")
            .is_some_and(|rest| rest.iter().all(|&b| b == b' ' || b == b'\t'))
    };
    let mut start = 0;
    while let Some(lf) = bytes[start..].iter().position(|&b| b == b'\n') {
        let line = &bytes[start..start + lf];
        let fence = is_fence(line.strip_suffix(b"\r").unwrap_or(line));
        let end = start + lf + 1;
        if start == 0 && !fence {
            return None;
        }
        if start > 0 && fence {
            return std::str::from_utf8(&bytes[..end]).ok();
        }
        start = end;
    }
    // The last line has no line break.
    if start > 0 && whole && is_fence(&bytes[start..]) {
        std::str::from_utf8(bytes).ok()
    } else {
        None
    }
}

/// Whether a file is an iCloud Drive placeholder macOS hasn't downloaded
/// yet (SF_DATALESS in <sys/stat.h>).
#[cfg(target_os = "macos")]
pub(crate) fn is_dataless(meta: &fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    const SF_DATALESS: u32 = 0x4000_0000;
    meta.st_flags() & SF_DATALESS != 0
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_dataless(_meta: &fs::Metadata) -> bool {
    false
}

/// What a page's failed read `e` is told as; `dataless`: the file is still an
/// iCloud Drive placeholder after it.
fn why_unread(e: io::Error, dataless: bool) -> FsError {
    if dataless { FsError::NotDownloaded } else { e.into() }
}

pub fn read_page(root: &Path, rel: &str) -> Result<PageContent, FsError> {
    let path = resolve_page_path(root, rel)?;
    page_content(&page_file(root, &path)?)
}

/// What the page in `file` holds. The caller has checked where that is.
pub(crate) fn page_content(file: &Path) -> Result<PageContent, FsError> {
    // (Reading a page iCloud Drive hasn't downloaded downloads it.)
    let bytes = fs::read(file).map_err(|e| why_unread(e, fs::metadata(file).is_ok_and(|meta| is_dataless(&meta))))?;
    let hash = hash_bytes(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| FsError::NotUtf8)?;
    Ok(PageContent { text, hash })
}

/// Saves a page.
///
/// `expected_hash` is the hash of the version the editor loaded (or last
/// saved). If the file on disk no longer matches it, the write is refused
/// with `Conflict`, unless `keep_mine` is set: then the outside version is
/// first copied to `.trash/<stamp> outside version/<rel>`, and the page is
/// left alone if that fails. A try that fails leaves nothing in `.trash/`,
/// so trying again doesn't pile up copies: the new text is in a temp file
/// next to the page before the copy is made, and if the page still can't
/// be replaced, the copy is taken back (while the page still holds what it
/// keeps).
/// (What the tests use: the app keeps the version it replaces too.)
#[cfg(test)]
pub fn write_page(
    root: &Path,
    rel: &str,
    text: &str,
    expected_hash: &str,
    keep_mine: bool,
    stamp: &str,
) -> Result<WriteResult, FsError> {
    write_page_keeping(root, rel, text, expected_hash, keep_mine, stamp, None)
}

/// `write_page` for what the person writes: the version it replaces is kept
/// first when it is time (history::before_save), and the outside version "Keep
/// mine" replaces each time (it is in `.trash/` too).
pub fn write_page_keeping(
    root: &Path,
    rel: &str,
    text: &str,
    expected_hash: &str,
    keep_mine: bool,
    stamp: &str,
    sitting: Option<history::Sitting>,
) -> Result<WriteResult, FsError> {
    version::ensure_writable(root)?;
    let path = resolve_page_path(root, rel)?;
    let parent = path
        .parent()
        .ok_or_else(|| invalid("page has no parent folder"))?;
    if !parent.exists() {
        // The page's folder was deleted or renamed outside the app.
        if !keep_mine {
            return Err(FsError::Conflict { deleted: true });
        }
        create_dir_inside(root, parent)?;
    }
    // Write through a symlinked page instead of replacing the link.
    let target = page_file(root, &path)?;

    let current = match fs::read(&target) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let matches = current
        .as_deref()
        .is_some_and(|bytes| hash_bytes(bytes) == expected_hash);
    if !matches && !keep_mine {
        return Err(FsError::Conflict {
            deleted: current.is_none(),
        });
    }

    // A folder or volume that can't take the new text (no permission, full,
    // read-only) fails here, before anything is copied to `.trash/`.
    let new_text = PendingWrite::new(&target, text.as_bytes())?;
    let outside = current.as_deref().filter(|_| !matches);
    let copy = outside
        .map(|outside| copy_to_trash(root, rel, TrashKind::OutsideVersion, stamp, outside))
        .transpose()?;
    let mut over_theirs = None;
    let history_failed = sitting
        .zip(current.as_deref())
        .and_then(|(sitting, was)| {
            if matches {
                return history::before_save(root, rel, was, sitting).err();
            }
            history::keep_for_now(root, rel, was, history::Why::Mine, sitting.now).map(|kept| over_theirs = Some(kept)).err()
        })
        .map(|e| e.reason());
    // Only over the version just checked (or copied): what another program
    // wrote since then is a conflict, never replaced.
    #[cfg(test)]
    between::steps("checked");
    let put = match &current {
        Some(checked) => new_text.put_over(checked).map_err(|(e, left)| set_aside(root, &target, left, stamp, e)),
        None => new_text.put_where_nothing_is(),
    };
    if let Err(e) = put {
        // The page is as it was (a locked file, say): while it still holds
        // its outside version, that needs no copy.
        if let (Some(copy), Some(outside)) = (copy, outside) {
            copy.take_back(&target, outside);
        }
        if let Some(kept) = over_theirs {
            kept.take_back();
        }
        return Err(e);
    }
    Ok(WriteResult {
        hash: hash_bytes(text.as_bytes()),
        trashed: copy.map(|copy| copy.rel),
        history_failed,
    })
}

/// The bytes of a file added to a page, sent by the UI as base64 (that keeps
/// the command plain JSON). Only canonical, padded base64 is accepted.
pub fn decode_attachment(data_base64: &str) -> Result<Vec<u8>, FsError> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| FsError::Io {
            message: format!("bad attachment data: {e}"),
        })
}

/// The names of the folders in `dir` and of the pages in it (without
/// `.md`), as spelled on disk (none when it can't be read). Links count as
/// what they lead to.
pub(crate) fn folders_and_pages(dir: &Path) -> (Vec<String>, Vec<String>) {
    let (mut folders, mut pages) = (Vec::new(), Vec::new());
    let Ok(entries) = fs::read_dir(dir) else {
        return (folders, pages);
    };
    for entry in entries.flatten() {
        let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() || (kind.is_symlink() && path.is_dir()) {
            folders.push(name);
        } else if is_markdown_name(&name)
            && (kind.is_file() || (kind.is_symlink() && path.is_file()))
        {
            pages.push(name[..name.len() - 3].to_owned());
        }
    }
    (folders, pages)
}

/// The name page `page` has in its folder's listing. Its path can spell it
/// in another letter case or Unicode form than the disk (a link typed by
/// hand), on a disk that ignores both, like the Mac's own. None when the
/// page isn't there, or when hard links make it more than one entry.
fn listed_name(page: &Path) -> Option<String> {
    let name = page.file_name()?.to_str()?;
    let me = fs::symlink_metadata(page).ok()?;
    let mut same = Vec::new();
    for entry in fs::read_dir(page.parent()?).ok()?.flatten() {
        let Ok(listed) = entry.file_name().into_string() else {
            continue;
        };
        if listed == name {
            return Some(listed);
        }
        if is_markdown_name(&listed) && entry.metadata().is_ok_and(|it| same_file(&it, &me)) {
            same.push(listed);
        }
    }
    let only = same.pop()?;
    same.is_empty().then_some(only)
}

/// The folders page `stem` (its name as spelled on disk) in folder `dir`
/// keeps its files in: its same-name folder and the `_assets` folder in
/// that, as spelled on disk where they exist (FORMAT "Pages"). `list` lists
/// a folder, as `folders_and_pages` does; the tests pass in what a
/// case-sensitive volume would list.
fn files_folders(
    dir: &Path,
    stem: &str,
    list: impl Fn(&Path) -> (Vec<String>, Vec<String>),
) -> (String, String) {
    let (folders, pages) = list(dir);
    let folder =
        names::same_name(&folders, &pages, stem).map_or_else(|| stem.to_owned(), str::to_owned);
    let assets = names::assets_folder(&list(&dir.join(&folder)).0)
        .map_or_else(|| ASSETS_DIR.to_owned(), str::to_owned);
    (folder, assets)
}

/// Stores a file (an image added to a page) in the page's `_assets` folder,
/// `Name/_assets/` next to `Name.md` (FORMAT "Pages"), making the folders
/// when needed. The page counts by its name as spelled on disk. Folders
/// that exist are used as spelled on disk: the page's folder may differ
/// from the page's name in letter case or Unicode form (unless it is named
/// exactly like another page next to it, which makes it that page's
/// folder), `_assets` in letter case. The name follows FORMAT's file-name
/// rules (names.rs), and a taken one gets " (2)", " (3)"...: an existing
/// file is never replaced. Returns the workspace-relative path of the new
/// file.
pub fn save_attachment(
    root: &Path,
    page_rel: &str,
    file_name: &str,
    bytes: &[u8],
) -> Result<String, FsError> {
    version::ensure_writable(root)?;
    let page = resolve_page_path(root, page_rel)?;
    let (dir_rel, page_name) = page_rel.rsplit_once('/').unwrap_or(("", page_rel));
    if names::is_reserved_page_name(&page_name[..page_name.len() - 3]) {
        // The `_assets/` next to it holds its parent page's files.
        return Err(invalid("a page named _assets has no folder for files"));
    }
    let dir = page
        .parent()
        .ok_or_else(|| invalid("page has no parent folder"))?;
    // An ignored folder's own page is part of the notebook, its files aren't:
    // refused before anything in the folder is looked at. Where the files go
    // is checked by create_dir_inside.
    let in_dir = |rest: &str| if dir_rel.is_empty() { rest.to_owned() } else { format!("{dir_rel}/{rest}") };
    ignored::ensure_visible(root, &in_dir(&format!("{}/{ASSETS_DIR}", &page_name[..page_name.len() - 3])))?;
    if fs::symlink_metadata(dir).is_ok() {
        ensure_inside(root, dir)?;
    }
    let listed = listed_name(&page).unwrap_or_else(|| page_name.to_owned());
    let (folder_name, assets_name) =
        files_folders(dir, &listed[..listed.len() - 3], folders_and_pages);
    let assets = dir.join(&folder_name).join(&assets_name);
    let assets_rel = in_dir(&format!("{folder_name}/{assets_name}"));
    create_dir_inside(root, &assets)?;
    for n in 1.. {
        let candidate = names::asset_file_name(file_name, n);
        // A name a line has is taken: the new file would be out of sight.
        match ignored::ensure_visible(root, &format!("{assets_rel}/{candidate}")) {
            Err(FsError::Ignored { .. }) => continue,
            other => other?,
        }
        let dest = assets.join(&candidate);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
        {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
                    let _ = fs::remove_file(&dest);
                    return Err(e.into());
                }
                return Ok(format!("{assets_rel}/{candidate}"));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

/// Puts `bytes` (a page's text) into `.trash/` as a new event of `kind`, at
/// the page's relative path: `.trash/<stamp> <what>/<rel>`. Nothing is made
/// for a path that isn't a page path. The copy is written crash-safely and
/// never over anything; if that fails, the folders made for it are removed
/// again. Returns the copy's workspace-relative path.
pub fn save_to_trash(
    root: &Path,
    rel: &str,
    kind: TrashKind,
    stamp: &str,
    bytes: &[u8],
) -> Result<String, FsError> {
    version::ensure_writable(root)?;
    copy_to_trash(root, rel, kind, stamp, bytes).map(|copy| copy.rel)
}

/// A copy `copy_to_trash` put in `.trash/`, with what was made for it.
struct TrashCopy {
    /// The copy's workspace-relative path.
    rel: String,
    path: PathBuf,
    /// The copy as it was put there, when that could be seen.
    placed: Option<fs::Metadata>,
    /// The folders made for it, outermost first.
    made: Vec<PathBuf>,
}

impl TrashCopy {
    /// Takes the copy of `page`'s `bytes` back out of `.trash/` when the
    /// step it was made for failed, so nothing of the event is left: the
    /// copy and the folders made for it go. The copy stays when `page` no
    /// longer holds those bytes (it may be their only copy now), or when it
    /// is no longer the file put there.
    fn take_back(self, page: &Path, bytes: &[u8]) {
        let page_holds_them = fs::read(page).is_ok_and(|now| now == bytes);
        let still_ours = match (&self.placed, fs::symlink_metadata(&self.path)) {
            (Some(placed), Ok(there)) => same_file(placed, &there),
            _ => false,
        };
        if page_holds_them && still_ours {
            let _ = fs::remove_file(&self.path);
        }
        finish_trash_event(&self.made, false);
    }
}

/// `save_to_trash`, keeping what `TrashCopy::take_back` needs.
fn copy_to_trash(
    root: &Path,
    rel: &str,
    kind: TrashKind,
    stamp: &str,
    bytes: &[u8],
) -> Result<TrashCopy, FsError> {
    check_page_path(rel)?;
    let mut made = Vec::new();
    let result = new_trash_event(root, kind, stamp, &mut made).and_then(|(event, event_rel)| {
        let dest = trash_destination(root, &event, rel, &mut made)?;
        write_new_file(&dest, bytes)?;
        Ok((format!("{event_rel}/{rel}"), dest))
    });
    finish_trash_event(&made, result.is_ok());
    let (rel, path) = result?;
    // Seen through its path: where a volume numbers an empty file by its
    // place in the folder (exFAT), the number changes with a rename.
    let placed = fs::symlink_metadata(&path).ok();
    Ok(TrashCopy {
        rel,
        path,
        placed,
        made,
    })
}

/// Moves workspace entries (a page and its folder, each kept whole) into one
/// new `deleted` event in `.trash/`, each at its relative path, and names
/// them in the event's `DELETED_MARKER`. Every entry is checked before
/// anything moves, nothing is ever replaced, and if a step fails the entries
/// already moved are put back; those that can't be stay in the event, which
/// says it holds them, and the error names them (`HalfDone`): Restore puts them
/// back. Returns the event folder's workspace-relative path. Refused when the delete was planned on another folder than `root`
/// (`planned_on`; "Change folder…" opened `root` meanwhile).
pub fn move_to_trash(
    root: &Path,
    planned_on: &Path,
    rels: &[&str],
    stamp: &str,
) -> Result<String, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    if rels.is_empty() {
        return Err(invalid("nothing to move to the trash"));
    }
    let mut entries = Vec::new();
    for &rel in rels {
        let path = resolve_movable_path(root, rel)?;
        ensure_inside(root, path.parent().unwrap_or(root))?;
        // It must be there; a link counts as itself.
        let meta = fs::symlink_metadata(&path)?;
        ignored::ensure_own_page_is_a_file(root, rel, meta.is_dir())?;
        entries.push((rel, path));
    }
    let mut made = Vec::new();
    let mut moved: Vec<(&str, &Path, PathBuf)> = Vec::new();
    let mut event_made = None;
    let result = new_trash_event(root, TrashKind::Deleted, stamp, &mut made).and_then(
        |(event, event_rel)| {
            event_made = Some((event.join(DELETED_MARKER), event_rel.clone()));
            // First, so whatever a stop half way leaves in the event is named.
            write_new_file(&event.join(DELETED_MARKER), &deleted_marker(rels))?;
            for (rel, path) in &entries {
                let dest = trash_destination(root, &event, rel, &mut made)?;
                rename_new(path, &dest)?;
                moved.push((rel, path.as_path(), dest));
            }
            Ok(event_rel)
        },
    );
    let mut left: Vec<&str> = Vec::new();
    if let Ok(event_rel) = &result {
        follow_into(root, event_rel, rels);
    } else {
        for (rel, original, dest) in moved.iter().rev() {
            // Never over something that took the old place meanwhile: the
            // entry then stays in the trash.
            if rename_new(dest, original).is_err() {
                left.insert(0, rel);
            }
        }
        if let Some((marker, _)) = &event_made {
            let _ = if left.is_empty() {
                fs::remove_file(marker)
            } else {
                atomic_write(marker, &deleted_marker(&left))
            };
        }
    }
    finish_trash_event(&made, result.is_ok());
    match (result, event_made) {
        (Err(cause), Some((_, event_rel))) if !left.is_empty() => {
            follow_into(root, &event_rel, &left);
            Err(FsError::HalfDone {
                cause: Box::new(cause),
                moved: left.iter().map(|rel| ((*rel).to_owned(), format!("{event_rel}/{rel}"))).collect(),
                written: Vec::new(),
                kept: false,
            })
        }
        (result, _) => result,
    }
}

/// Entries went into a trash event: their earlier versions go along.
fn follow_into(root: &Path, event_rel: &str, rels: &[&str]) {
    let moves: Vec<(&str, String)> = rels.iter().map(|rel| (*rel, format!("{event_rel}/{rel}"))).collect();
    history::follow(root, moves.iter().map(|(from, to)| (*from, to.as_str())), history::now());
}

/// Makes a new, empty folder for one trash event, `.trash/<stamp> <what>`,
/// or `<stamp> <what> (2)`, `(3)`... when that name is taken (several events
/// in one second). An existing folder is never reused. `.trash/` itself is
/// made when missing and must be a folder of the workspace's own, no link.
/// Returns the folder's path and its workspace-relative path; folders made go
/// into `made`.
fn new_trash_event(
    root: &Path,
    kind: TrashKind,
    stamp: &str,
    made: &mut Vec<PathBuf>,
) -> Result<(PathBuf, String), FsError> {
    let trash = root.join(TRASH_DIR);
    match fs::create_dir(&trash) {
        Ok(()) => made.push(trash.clone()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    // Through a link: one that leads nowhere isn't a folder either, and one
    // that leads outside gets nothing.
    if !trash.is_dir() {
        return Err(trash_error("is not a folder"));
    }
    ensure_trash_inside(root, &trash)?;
    ensure_trash_is_no_link(root)?;
    // '/' would make more folders; ':' shows as '/' in Finder.
    let stamp: String = stamp
        .chars()
        .map(|c| if matches!(c, '/' | ':' | '\0') { '-' } else { c })
        .collect();
    let base = format!("{stamp} {}", kind.label());
    for n in 1.. {
        let name = if n == 1 {
            base.clone()
        } else {
            format!("{base} ({n})")
        };
        let dir = trash.join(&name);
        match fs::create_dir(&dir) {
            Ok(()) => {
                made.push(dir.clone());
                return Ok((dir, format!("{TRASH_DIR}/{name}")));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

/// Makes the folders of `rel` inside the event folder `event`, each one
/// after checking that the folder it goes into is inside the workspace, and
/// returns where `rel` itself goes. Folders made go into `made`.
fn trash_destination(
    root: &Path,
    event: &Path,
    rel: &str,
    made: &mut Vec<PathBuf>,
) -> Result<PathBuf, FsError> {
    let (folders, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let mut dir = event.to_path_buf();
    for part in folders.split('/').filter(|part| !part.is_empty()) {
        ensure_trash_inside(root, &dir)?;
        dir.push(part);
        match fs::create_dir(&dir) {
            Ok(()) => made.push(dir.clone()),
            // Made for an earlier entry of the same event.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    ensure_trash_inside(root, &dir)?;
    Ok(dir.join(name))
}

/// `ensure_inside` for `.trash/` and the folders made in it: one that leads
/// outside the workspace, or into a folder the app stays out of, is a problem
/// of `.trash/`, not of the page path.
fn ensure_trash_inside(root: &Path, dir: &Path) -> Result<(), FsError> {
    match ensure_inside(root, dir) {
        Err(FsError::Ignored { .. }) => Err(trash_error("leads into a folder the app stays out of (.notebookignore)")),
        Err(FsError::InvalidPath { .. }) => Err(trash_error("leads outside the workspace")),
        other => other,
    }
}

/// Refuses a `.trash` that is a link, wherever it leads: what is there isn't
/// deleted, but the notebook's own, or in a folder the app stays out of.
pub(crate) fn ensure_trash_is_no_link(root: &Path) -> Result<(), FsError> {
    if is_link(&root.join(TRASH_DIR)) {
        return Err(trash_error("is a shortcut to another folder, so nothing is put there or taken from it"));
    }
    Ok(())
}

/// Whether the entry at `path` is a link itself.
pub(crate) fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
}

/// What is wrong with `.trash/` itself, as the person reads it in a note:
/// the page path is fine.
fn trash_error(what: &str) -> FsError {
    FsError::Io {
        message: format!("{TRASH_DIR}/ {what}"),
    }
}

/// After a trash event: flushes the folders that got new entries, or, when
/// the event failed, removes the folders it made, deepest first (only
/// empty ones: `remove_dir` refuses any other).
fn finish_trash_event(made: &[PathBuf], succeeded: bool) {
    for dir in made.iter().rev() {
        if succeeded {
            sync_dir(dir);
            if let Some(parent) = dir.parent() {
                sync_dir(parent);
            }
        } else {
            let _ = fs::remove_dir(dir);
        }
    }
}

/// Writes `bytes` to `dest`, which must not exist yet: a temp file next to
/// it, flushed to disk, then put in place without replacing anything that
/// is there, by a rename that refuses to replace or, where the volume has
/// none, over an empty file that claims the name first
/// (`rename_over_claim`). If any step fails, the temp file is removed and
/// nothing of the copy is left at `dest`, so a partial copy can't pass for a
/// whole one. The file keeps the temp file's owner-only permissions.
pub(crate) fn write_new_file(dest: &Path, bytes: &[u8]) -> Result<(), FsError> {
    write_new(dest, bytes, false)
}

/// `write_new_file` for a file other programs and devices read too (the
/// format marker): it gets the permissions an ordinary new file gets (0666
/// less the umask), not owner-only ones.
pub(crate) fn write_new_shared_file(dest: &Path, bytes: &[u8]) -> Result<(), FsError> {
    write_new(dest, bytes, true)
}

fn write_new(dest: &Path, bytes: &[u8], shared: bool) -> Result<(), FsError> {
    let dir = dest.parent().ok_or_else(|| invalid("no parent folder"))?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".notebook-").suffix(".tmp");
    #[cfg(unix)]
    if shared {
        use std::os::unix::fs::PermissionsExt;
        // Less the umask, as for any file a program makes.
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    #[cfg(not(unix))]
    let _ = shared;
    let mut tmp = builder.tempfile_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    // A failed rename hands the temp file back; dropping it removes it.
    match tmp.persist_noclobber(dest) {
        Ok(_) => {}
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => return Err(e.error.into()),
        Err(e) => {
            // The volume has no rename that refuses to replace: exFAT
            // answers ENOTSUP (and has no hard links either).
            let tmp = e.file.into_temp_path();
            rename_over_claim(&tmp, dest)?;
            // Moved: nothing left to remove.
            let _ = tmp.keep();
        }
    }
    sync_dir(dir);
    Ok(())
}

/// Renames `from` to `to` on a volume without a rename that refuses to
/// replace: an exclusive create claims the name first, which fails when it
/// is taken, then `from` is renamed over that empty file. Another program
/// that makes a file of that name at the same moment, creating it
/// exclusively as this app does, either gets the name first (then this
/// fails) or is refused. One that writes the name without that check (a
/// plain create, or a temp file of its own renamed over it) can still lose
/// its file to `from`; in a trash event folder made a moment before,
/// nothing does. If the rename fails, the claim is removed, but only while
/// it is still the empty file made here.
fn rename_over_claim(from: &Path, to: &Path) -> Result<(), FsError> {
    let claim = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    if let Err(e) = fs::rename(from, to) {
        remove_claim(&claim, to);
        return Err(e.into());
    }
    Ok(())
}

/// Removes `path` while it is still the empty file `claim` is open on: a
/// file another program put in its place, or wrote into it, stays.
fn remove_claim(claim: &fs::File, path: &Path) {
    let (Ok(made), Ok(there)) = (claim.metadata(), fs::symlink_metadata(path)) else {
        return;
    };
    if same_file(&made, &there) && there.is_file() && there.len() == 0 {
        let _ = fs::remove_file(path);
    }
}

/// Whether two entries are the same file: the same volume and file number
/// (where those can't be compared, they count as the same).
pub(crate) fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (a.dev(), a.ino()) == (b.dev(), b.ino())
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        true
    }
}

/// Renames `from` to `to` unless something is there already.
pub(crate) fn rename_new(from: &Path, to: &Path) -> Result<(), FsError> {
    rename_where_nothing_is(from, to).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => FsError::Io {
            message: format!("{} is already there", to.display()),
        },
        _ => e.into(),
    })
}

/// `fs::rename` that refuses (`AlreadyExists`) when something is at `to`, in one
/// step: a file another program makes there a moment before isn't replaced
/// either. Where the volume has no such step (exFAT, FAT, network shares) and on
/// other systems, it is looked at right before, which leaves a gap of a few
/// microseconds.
pub(crate) fn rename_where_nothing_is(from: &Path, to: &Path) -> io::Result<()> {
    let look = || match fs::symlink_metadata(to) {
        Ok(_) => Err(io::Error::from(io::ErrorKind::AlreadyExists)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    };
    look()?;
    #[cfg(test)]
    between::steps("free");
    match rename_exclusive(from, to) {
        Err(e) if e.kind() == io::ErrorKind::Unsupported => {
            look()?;
            fs::rename(from, to)
        }
        done => done,
    }
}

/// Flushes a folder's entries to disk (best effort).
pub(crate) fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(d) = fs::File::open(dir) {
        if d.sync_all().is_ok() {
            #[cfg(test)]
            synced::note(synced::Step::Dir(dir.to_path_buf()));
        }
    }
}

/// Makes `dir` and the folders above it that are missing, and flushes each
/// new folder's entry in the folder above, so a file written into it and
/// flushed survives a power loss right after.
pub(crate) fn create_dir_synced(dir: &Path) -> io::Result<()> {
    let mut missing = Vec::new();
    let mut at = dir;
    while fs::symlink_metadata(at).is_err() {
        missing.push(at.to_path_buf());
        match at.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => at = parent,
            _ => break,
        }
    }
    fs::create_dir_all(dir)?;
    for made in missing.iter().rev() {
        if let Some(parent) = made.parent() {
            sync_dir(parent);
        }
    }
    Ok(())
}

/// What `atomic_write` and `sync_dir` flushed to disk, in order, on this
/// thread (tests only): what a power loss can't take back.
#[cfg(test)]
pub(crate) mod synced {
    use std::cell::RefCell;
    use std::path::PathBuf;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum Step {
        /// A temp file's bytes.
        File(PathBuf),
        /// A temp file renamed over this path.
        Renamed(PathBuf),
        /// A folder's entries.
        Dir(PathBuf),
    }

    thread_local! {
        static STEPS: RefCell<Vec<Step>> = const { RefCell::new(Vec::new()) };
    }

    pub fn note(step: Step) {
        STEPS.with(|s| s.borrow_mut().push(step));
    }

    /// The steps so far, which are then forgotten.
    pub fn take() -> Vec<Step> {
        STEPS.with(|s| std::mem::take(&mut *s.borrow_mut()))
    }
}

/// Writes `bytes` to a temp file next to `target`, flushes it to disk, then
/// renames it over `target`. The original file's permissions, extended
/// attributes (Finder tags and similar) and creation date are carried over.
pub fn atomic_write(target: &Path, bytes: &[u8]) -> io::Result<()> {
    PendingWrite::new(target, bytes)?.put_in_place()
}

/// `atomic_write` over a file that must still hold `old`, the bytes it was
/// checked by: a version another program wrote since stays where it is
/// (`Conflict`).
///
/// For the page operations (pageops.rs): forward, when one is taken back, and
/// when one a crash stopped is finished. A version that came out and couldn't go
/// back is kept in `.trash/`, as at a save.
pub(crate) fn replace_unchanged(root: &Path, target: &Path, old: &[u8], new: &[u8]) -> Result<(), FsError> {
    let stamp = || chrono::Local::now().format("%Y-%m-%d %H.%M.%S").to_string();
    PendingWrite::new(target, new)?.put_over(old).map_err(|(e, left)| set_aside(root, target, left, &stamp(), e))
}

/// A version of the page at `target` that another program wrote, and that a
/// save took out and couldn't put back (`left`, a hidden file next to it), is
/// moved whole into `.trash/` as an outside version, where it is listed and
/// can be cleared. If that can't be done it stays where it is, hidden,
/// rather than be lost. Gives back the save's own error.
fn set_aside(root: &Path, target: &Path, left: Option<PathBuf>, stamp: &str, e: FsError) -> FsError {
    let Some(left) = left else { return e };
    let rel = fs::canonicalize(root).ok().and_then(|real| {
        let target = fs::canonicalize(target).ok()?;
        Some(target.strip_prefix(&real).ok()?.to_str()?.to_owned())
    });
    let mut made = Vec::new();
    let moved = rel.ok_or_else(|| invalid("not in the workspace")).and_then(|rel| {
        let (event, _) = new_trash_event(root, TrashKind::OutsideVersion, stamp, &mut made)?;
        rename_new(&left, &trash_destination(root, &event, &rel, &mut made)?)
    });
    finish_trash_event(&made, moved.is_ok());
    e
}

/// What another program does between two steps of `put_over` (tests only).
#[cfg(test)]
pub(crate) mod between {
    use std::cell::RefCell;

    type Does = Box<dyn FnMut()>;
    thread_local! {
        static NEXT: RefCell<Vec<(&'static str, Does)>> = const { RefCell::new(Vec::new()) };
    }

    /// Does `what` once, the next time that step is reached.
    pub fn at(step: &'static str, what: impl FnMut() + 'static) {
        NEXT.with(|n| n.borrow_mut().push((step, Box::new(what))));
    }

    pub fn steps(step: &'static str) {
        let due = NEXT.with(|n| {
            let mut next = n.borrow_mut();
            next.iter().position(|(at, _)| *at == step).map(|i| next.remove(i).1)
        });
        if let Some(mut what) = due {
            what();
        }
    }
}

/// Exchanges two files in one step, so that nothing written to either is
/// ever replaced unseen. `Unsupported` where the volume can't (exFAT, FAT,
/// network shares) and on other systems.
fn swap_files(a: &Path, b: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    return rename_as(a, b, libc::RENAME_SWAP);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (a, b);
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// Renames in one step that refuses to replace; `Unsupported` as `swap_files`.
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    return rename_as(from, to, libc::RENAME_EXCL);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (from, to);
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// macOS's rename with `how`.
#[cfg(target_os = "macos")]
fn rename_as(a: &Path, b: &Path, how: libc::c_uint) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let path = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(io::Error::other);
    let (a, b) = (path(a)?, path(b)?);
    // SAFETY: two NUL-terminated paths, only read.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), how) } == 0 {
        return Ok(());
    }
    let e = io::Error::last_os_error();
    Err(match e.raw_os_error() {
        Some(libc::ENOTSUP | libc::EINVAL | libc::ENOSYS) => io::ErrorKind::Unsupported.into(),
        _ => e,
    })
}

/// New bytes for a file in a temp file next to it, flushed to disk and
/// given the file's permissions, extended attributes and creation date, until
/// `put_in_place` renames them over it. Dropped first, the temp file goes.
struct PendingWrite {
    tmp: tempfile::NamedTempFile,
    target: PathBuf,
}

impl PendingWrite {
    fn new(target: &Path, bytes: &[u8]) -> io::Result<PendingWrite> {
        let dir = target
            .parent()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent folder"))?;
        let mut tmp = tempfile::Builder::new()
            .prefix(".notebook-")
            .suffix(".tmp")
            .tempfile_in(dir)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        #[cfg(test)]
        synced::note(synced::Step::File(tmp.path().to_path_buf()));
        if let Ok(meta) = fs::metadata(target) {
            fs::set_permissions(tmp.path(), meta.permissions())?;
            #[cfg(unix)]
            copy_xattrs(target, tmp.path());
            keep_creation_date(&meta, tmp.as_file());
        }
        Ok(PendingWrite {
            tmp,
            target: target.to_path_buf(),
        })
    }

    fn put_in_place(self) -> io::Result<()> {
        // If the rename fails, dropping the temp file deletes it.
        self.tmp.persist(&self.target).map_err(|e| e.error)?;
        #[cfg(test)]
        synced::note(synced::Step::Renamed(self.target.clone()));
        if let Some(dir) = self.target.parent() {
            sync_dir(dir);
        }
        Ok(())
    }

    /// Puts the new bytes in the file's place while it still holds `old`. A
    /// program may write it between any look at it and the rename, so the
    /// two files change places and what came out is looked at: when it isn't
    /// `old`, it goes back (`Conflict`). Where files can't change places, it
    /// is looked at once more right before the rename, which leaves a gap of
    /// a few microseconds (docs/format-gaps.md).
    ///
    /// Not while another program has the file open for writing (`Busy`): what
    /// it writes next would go into the file that came out. And the file is
    /// read once more right before the exchange, so the new bytes are at the
    /// page's path for a moment only when they are very likely to stay: a
    /// program that read them there and wrote on would lose its own last
    /// version (the attack of 2026-12-22, finding 9).
    ///
    /// `Err(.., Some(left))`: a version another program wrote came out and
    /// couldn't go back, since a newer one of theirs is there now; it is in
    /// the hidden file `left`, the caller's to keep where it is found.
    fn put_over(self, old: &[u8]) -> Result<(), (FsError, Option<PathBuf>)> {
        let fail = |e: FsError| (e, None);
        let out = self.tmp.path().to_path_buf();
        let mine = fs::read(&out).map_err(|e| fail(e.into()))?;
        let unchanged = |target: &Path| match fs::read(target) {
            Ok(now) if now == old => Ok(()),
            Ok(_) => Err(FsError::Conflict { deleted: false }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Err(FsError::Conflict { deleted: true }),
            Err(e) => Err(e.into()),
        };
        if fs::metadata(&self.target).is_ok_and(|meta| crate::look::open_for_writing(&meta)) {
            return Err(fail(FsError::Busy { path: None }));
        }
        #[cfg(test)]
        between::steps("asked");
        unchanged(&self.target).map_err(fail)?;
        #[cfg(test)]
        between::steps("checked again");
        match swap_files(&out, &self.target) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::Unsupported => {
                unchanged(&self.target).map_err(fail)?;
                return self.put_in_place().map_err(|e| fail(e.into()));
            }
            // Gone since it was checked.
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(fail(FsError::Conflict { deleted: true })),
            Err(e) => return Err(fail(e.into())),
        }
        if fs::read(&out).is_ok_and(|was| was == old) {
            // The temp file is the version it replaced now, and is deleted: here, and
            // once more as it is dropped, when the disk said no.
            #[cfg(test)]
            synced::note(synced::Step::Renamed(self.target.clone()));
            if let Some(dir) = self.target.parent() {
                sync_dir(dir);
            }
            #[cfg(test)]
            between::steps("replaced");
            let _ = fs::remove_file(&out);
            #[cfg(test)]
            between::steps("once more");
            return Ok(());
        }
        // Another program's version came out: back it goes, while the page
        // holds this write's text. When it doesn't, a newer version of
        // theirs is there, and stays.
        #[cfg(test)]
        between::steps("swapped");
        for _ in 0..5 {
            if !fs::read(&self.target).is_ok_and(|now| now == mine) {
                break;
            }
            #[cfg(test)]
            between::steps("going back");
            if swap_files(&out, &self.target).is_err() {
                break;
            }
            if fs::read(&out).is_ok_and(|now| now == mine) {
                return Err(fail(FsError::Conflict { deleted: false }));
            }
            // Written once more in that moment: the newest goes back in.
            let _ = swap_files(&out, &self.target);
        }
        // The temp file holds what isn't this write's to delete.
        let left = self.tmp.keep().ok().map(|(_, path)| path);
        Err((FsError::Conflict { deleted: false }, left))
    }

    /// Puts the new bytes where no file was when it was checked: one made
    /// since stays (`Conflict`).
    fn put_where_nothing_is(self) -> Result<(), FsError> {
        let dir = self.target.parent().map(Path::to_path_buf);
        match self.tmp.persist_noclobber(&self.target) {
            Ok(_) => {}
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(FsError::Conflict { deleted: false });
            }
            // A volume with no rename that refuses to replace (write_new).
            Err(e) => {
                let tmp = e.file.into_temp_path();
                rename_over_claim(&tmp, &self.target)?;
                let _ = tmp.keep();
            }
        }
        if let Some(dir) = dir {
            sync_dir(&dir);
        }
        Ok(())
    }
}

/// Gives `file`, about to take a file's place, the creation date in that
/// file's `meta`: it was made just now, and Finder and Obsidian sort by the
/// date a page was created. Best effort: a disk that keeps no such date (or
/// can't change it) doesn't stop the save.
fn keep_creation_date(meta: &fs::Metadata, file: &fs::File) {
    #[cfg(target_vendor = "apple")]
    {
        use std::os::darwin::fs::FileTimesExt;
        if let Ok(created) = meta.created() {
            let _ = file.set_times(fs::FileTimes::new().set_created(created));
        }
    }
    #[cfg(not(target_vendor = "apple"))]
    let _ = (meta, file);
}

#[cfg(unix)]
fn copy_xattrs(from: &Path, to: &Path) {
    let Ok(names) = xattr::list(from) else {
        return;
    };
    for name in names {
        if let Ok(Some(value)) = xattr::get(from, &name) {
            // Best effort: some system attributes can't be set by apps.
            let _ = xattr::set(to, &name, &value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_version_written_between_the_check_and_the_rename_is_never_replaced() {
        // What write_page and move_pages checked was "loaded"; another
        // program wrote the page before the new text got there.
        let ws = workspace();
        let page = ws.path().join("Page.md");
        fs::write(&page, "outside\n").unwrap();
        let checked = b"loaded\n";
        assert_eq!(replace_unchanged(ws.path(), &page, checked, b"mine\n"), Err(FsError::Conflict { deleted: false }));
        assert_eq!(fs::read(&page).unwrap(), b"outside\n");
        assert_eq!(names_in(ws.path()), ["Page.md"], "no temp file left");

        fs::remove_file(&page).unwrap();
        assert_eq!(replace_unchanged(ws.path(), &page, checked, b"mine\n"), Err(FsError::Conflict { deleted: true }));
        assert!(names_in(ws.path()).is_empty());

        fs::write(&page, "loaded\n").unwrap();
        assert_eq!(replace_unchanged(ws.path(), &page, checked, b"mine\n"), Ok(()));
        assert_eq!(fs::read(&page).unwrap(), b"mine\n");
        assert_eq!(names_in(ws.path()), ["Page.md"]);
    }

    #[test]
    fn a_file_made_at_the_new_name_right_before_a_rename_is_never_replaced() {
        let ws = workspace();
        let (from, to) = (ws.path().join("Call.md"), ws.path().join("Ring.md"));
        for folder in [false, true] {
            let from = if folder { ws.path().join("Call") } else { from.clone() };
            if folder { fs::create_dir(&from).unwrap() } else { fs::write(&from, "mine\n").unwrap() }
            between::at("free", {
                let to = to.clone();
                move || fs::write(&to, "theirs\n").unwrap()
            });
            assert!(matches!(rename_new(&from, &to), Err(FsError::Io { message }) if message.ends_with("is already there")));
            assert_eq!(fs::read(&to).unwrap(), b"theirs\n");
            assert!(from.exists());
            fs::remove_file(&to).unwrap();
            assert_eq!(rename_new(&from, &to), Ok(()));
            assert!(to.exists() && !from.exists());
            if folder { fs::remove_dir(&to).unwrap() } else { fs::remove_file(&to).unwrap() }
        }
    }

    #[test]
    fn a_file_made_where_none_was_is_never_replaced() {
        let ws = workspace();
        let page = ws.path().join("Page.md");
        let pending = PendingWrite::new(&page, b"mine\n").unwrap();
        fs::write(&page, "outside\n").unwrap();
        assert_eq!(pending.put_where_nothing_is(), Err(FsError::Conflict { deleted: false }));
        assert_eq!(fs::read(&page).unwrap(), b"outside\n");
        assert_eq!(names_in(ws.path()), ["Page.md"]);
    }

    #[test]
    fn a_save_refuses_what_another_program_does_after_its_check() {
        let ws = workspace();
        let page = ws.path().join("Page.md");
        let theirs = || {
            let page = page.clone();
            move || fs::write(&page, "theirs\n").unwrap()
        };
        let save = |keep_mine| write_page(ws.path(), "Page.md", "mine\n", &hash_bytes(b"loaded\n"), keep_mine, "S");
        let refused = Err(FsError::Conflict { deleted: false });

        fs::write(&page, "loaded\n").unwrap();
        between::at("checked", theirs());
        assert_eq!(save(false), refused);
        assert_eq!(fs::read(&page).unwrap(), b"theirs\n");
        // Keep mine: the version it set aside isn't the one that is there now.
        fs::write(&page, "outside\n").unwrap();
        between::at("checked", theirs());
        assert_eq!(save(true), refused);
        assert_eq!(fs::read(&page).unwrap(), b"theirs\n");
        // Keep mine on a deleted page that comes back at that moment.
        fs::remove_file(&page).unwrap();
        between::at("checked", theirs());
        assert_eq!(save(true), refused);
        assert_eq!(fs::read(&page).unwrap(), b"theirs\n");
        assert_eq!(names_in(ws.path()), [".trash", "Page.md"]);
        assert_eq!(fs::read(ws.path().join(".trash/S outside version/Page.md")).unwrap(), b"outside\n");
    }

    // (Only where two files can be exchanged.)
    #[cfg(target_os = "macos")]
    #[test]
    fn the_version_a_save_replaced_goes_even_when_the_disk_says_no_once() {
        use std::os::unix::fs::PermissionsExt;
        let ws = tempfile::tempdir().unwrap();
        let page = ws.path().join("Page.md");
        fs::write(&page, "loaded\n").unwrap();
        let folder = |mode: u32| {
            let dir = ws.path().to_path_buf();
            move || fs::set_permissions(&dir, fs::Permissions::from_mode(mode)).unwrap()
        };
        let said_no = std::rc::Rc::new(std::cell::Cell::new(false));
        between::at("replaced", {
            let (lock, said_no) = (folder(0o555), said_no.clone());
            move || {
                lock();
                said_no.set(true);
            }
        });
        between::at("once more", folder(0o755));
        assert_eq!(replace_unchanged(ws.path(), &page, b"loaded\n", b"mine\n"), Ok(()));
        assert_eq!(fs::read(&page).unwrap(), b"mine\n");
        let left: Vec<_> = fs::read_dir(ws.path()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, ["Page.md"]);
        assert!(said_no.get(), "the version that came out is removed by put_over itself, and once more as it is dropped");
    }

    #[test]
    fn versions_written_while_a_save_takes_itself_back_all_stay() {
        let ws = workspace();
        let page = ws.path().join("Page.md");
        let theirs = |text: &'static str| {
            let page = page.clone();
            // As agents save: a temp file renamed over the page.
            move || {
                let next = page.with_file_name("next");
                fs::write(&next, text).unwrap();
                fs::rename(&next, &page).unwrap();
            }
        };
        let hidden = || names_in(ws.path()).into_iter().filter(|n| n.starts_with(".notebook-")).collect::<Vec<_>>();
        let save = || write_page(ws.path(), "Page.md", "mine\n", &hash_bytes(b"loaded\n"), false, "S").map(|_| ());
        let refused = Err(FsError::Conflict { deleted: false });

        // A version written in the last moment before the exchange comes out,
        // and a second one lands while it is out: the newest is the page, and
        // the first is kept where it is found and can be cleared.
        fs::write(&page, "loaded\n").unwrap();
        between::at("checked again", theirs("first\n"));
        between::at("swapped", theirs("second\n"));
        assert_eq!(save(), refused);
        assert_eq!(fs::read(&page).unwrap(), b"second\n");
        assert_eq!(hidden(), Vec::<String>::new());
        assert_eq!(fs::read(ws.path().join(".trash/S outside version/Page.md")).unwrap(), b"first\n");

        // The same right before the first goes back.
        fs::write(&page, "loaded\n").unwrap();
        between::at("checked again", theirs("first\n"));
        between::at("going back", theirs("second\n"));
        assert_eq!(save(), refused);
        assert_eq!(fs::read(&page).unwrap(), b"second\n");
        assert_eq!(hidden(), Vec::<String>::new());
        assert_eq!(fs::read(ws.path().join(".trash/S outside version (2)/Page.md")).unwrap(), b"first\n");

        // A page operation's write keeps it the same way.
        fs::write(&page, "loaded\n").unwrap();
        between::at("checked again", theirs("third\n"));
        between::at("swapped", theirs("fourth\n"));
        assert_eq!(replace_unchanged(ws.path(), &page, b"loaded\n", b"mine\n"), refused);
        assert_eq!(fs::read(&page).unwrap(), b"fourth\n");
        assert_eq!(hidden(), Vec::<String>::new());
        let events: Vec<_> = names_in(&ws.path().join(".trash")).into_iter().filter(|name| !name.starts_with("S ")).collect();
        assert_eq!(events.len(), 1);
        assert_eq!(fs::read(ws.path().join(".trash").join(&events[0]).join("Page.md")).unwrap(), b"third\n");
    }

    #[test]
    fn a_version_written_while_the_new_text_was_made_ready_never_sees_it_at_the_pages_path() {
        // The check at the start of a save is some milliseconds before the
        // exchange (the new text is flushed to disk in between). What another
        // program writes then is found before the exchange, so the save's text
        // is never where that program would read it and write on from it.
        let ws = workspace();
        let page = ws.path().join("Page.md");
        fs::write(&page, "loaded\n").unwrap();
        let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        between::at("asked", {
            let page = page.clone();
            move || fs::write(&page, "theirs\n").unwrap()
        });
        for step in ["swapped", "going back"] {
            let (page, seen) = (page.clone(), seen.clone());
            between::at(step, move || seen.borrow_mut().push(fs::read_to_string(&page).unwrap()));
        }
        assert_eq!(write_page(ws.path(), "Page.md", "mine\n", &hash_bytes(b"loaded\n"), false, "S").map(|_| ()), Err(FsError::Conflict { deleted: false }));
        assert_eq!(fs::read(&page).unwrap(), b"theirs\n");
        assert_eq!(*seen.borrow(), Vec::<String>::new(), "no exchange was made");
        assert_eq!(names_in(ws.path()), ["Page.md"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_page_another_program_has_open_for_writing_is_never_saved_over() {
        // The attack's A1 and A2: `exec 3>> Page.md`, a save, and then the
        // program writes. Its line went into the file the save had put aside.
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        let ws = workspace();
        let page = ws.path().join("Page.md");
        fs::write(&page, "one\n").unwrap();
        let script = "exec 3>> Page.md; echo open; read line; echo theirs >&3; exec 3>&-; echo closed; read line";
        let mut program = Command::new("/bin/sh").args(["-c", script]).current_dir(ws.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut says = BufReader::new(program.stdout.take().unwrap()).lines();
        assert_eq!(says.next().unwrap().unwrap(), "open");
        let save = |known: &[u8], keep_mine| write_page(ws.path(), "Page.md", "one\nmine\n", &hash_bytes(known), keep_mine, "S").map(|_| ());
        assert_eq!(save(b"one\n", false), Err(FsError::Busy { path: None }));
        assert_eq!(save(b"other\n", true), Err(FsError::Busy { path: None }), "Keep mine neither");
        assert_eq!(names_in(ws.path()), ["Page.md"], "nothing left in .trash/, no temp file");
        let mut tell = program.stdin.take().unwrap();
        tell.write_all(b"\n").unwrap();
        assert_eq!(says.next().unwrap().unwrap(), "closed");
        assert_eq!(fs::read(&page).unwrap(), b"one\ntheirs\n");
        // Closed, and merged by the page: now it is saved.
        assert_eq!(save(b"one\ntheirs\n", false), Ok(()));
        tell.write_all(b"\n").unwrap();
        program.wait().unwrap();
    }

    fn workspace() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    fn put(root: &Path, rel: &str, content: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn read_returns_exact_text_and_hash() {
        let ws = workspace();
        let bytes = "\u{FEFF}---\r\ntitle: x\r\n---\r\nПривіт, світе\r\n".as_bytes();
        put(ws.path(), "Page.md", bytes);
        let page = read_page(ws.path(), "Page.md").unwrap();
        assert_eq!(page.text.as_bytes(), bytes);
        assert_eq!(page.hash, hash_bytes(bytes));
    }

    #[test]
    fn read_refuses_non_utf8() {
        let ws = workspace();
        put(ws.path(), "Bad.md", &[0x66, 0xff, 0xfe, 0x00]);
        assert_eq!(read_page(ws.path(), "Bad.md"), Err(FsError::NotUtf8));
    }

    /// (No test can make a placeholder: only the system sets that flag.)
    #[test]
    fn a_page_only_in_icloud_that_can_t_be_downloaded_is_told_apart_from_other_failures() {
        let offline = || io::Error::from_raw_os_error(60);
        assert_eq!(why_unread(offline(), true), FsError::NotDownloaded);
        assert!(matches!(why_unread(offline(), false), FsError::Io { .. }));
        assert_eq!(serde_json::to_value(FsError::NotDownloaded).unwrap(), serde_json::json!({ "kind": "notDownloaded" }));
    }

    #[test]
    fn paths_cannot_escape_the_workspace() {
        let ws = workspace();
        for bad in [
            "",
            "/etc/passwd.md",
            "../x.md",
            "a/../../x.md",
            "a//b.md",
            "./a.md",
            "notes.txt",
        ] {
            assert!(
                matches!(
                    resolve_page_path(ws.path(), bad),
                    Err(FsError::InvalidPath { .. })
                ),
                "{bad:?} should be refused"
            );
        }
        assert_eq!(
            resolve_page_path(ws.path(), "Projects/Client A/Brief.md").unwrap(),
            ws.path().join("Projects").join("Client A").join("Brief.md")
        );
    }

    #[test]
    fn symlinked_folder_pointing_outside_is_refused() {
        let ws = workspace();
        let outside = workspace();
        put(outside.path(), "secret.md", b"secret");
        std::os::unix::fs::symlink(outside.path(), ws.path().join("link")).unwrap();
        assert!(matches!(
            read_page(ws.path(), "link/secret.md"),
            Err(FsError::InvalidPath { .. })
        ));
    }

    #[test]
    fn write_replaces_content_and_leaves_no_temp_files() {
        let ws = workspace();
        put(ws.path(), "Page.md", b"old\n");
        let old_hash = hash_bytes(b"old\n");
        let result = write_page(ws.path(), "Page.md", "new ✓\n", &old_hash, false, "x").unwrap();
        assert_eq!(
            fs::read(ws.path().join("Page.md")).unwrap(),
            "new ✓\n".as_bytes()
        );
        assert_eq!(result.hash, hash_bytes("new ✓\n".as_bytes()));
        assert_eq!(result.trashed, None);
        assert_eq!(names_in(ws.path()), vec!["Page.md"]);
    }

    #[test]
    fn write_keeps_permissions_and_extended_attributes() {
        let ws = workspace();
        put(ws.path(), "Page.md", b"old\n");
        let path = ws.path().join("Page.md");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        // Linux takes only names in a namespace such as `user.`; macOS any name.
        let name = if cfg!(target_os = "macos") {
            "io.github.humantolik.relievo.test"
        } else {
            "user.relievo.test"
        };
        xattr::set(&path, name, b"tag-value").unwrap();

        write_page(
            ws.path(),
            "Page.md",
            "new\n",
            &hash_bytes(b"old\n"),
            false,
            "x",
        )
        .unwrap();

        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_eq!(
            xattr::get(&path, name).unwrap().as_deref(),
            Some(&b"tag-value"[..])
        );
    }

    // Gate review, 2026-12-22 (gate1-data-safety.md, finding 4): Finder's
    // "Date Created", and Obsidian's sorting by it, showed the last save.
    #[test]
    #[cfg(target_os = "macos")]
    fn write_keeps_the_creation_date() {
        use std::os::darwin::fs::FileTimesExt;
        use std::time::{Duration, SystemTime};
        let ws = workspace();
        put(ws.path(), "Page.md", b"old\n");
        let path = ws.path().join("Page.md");
        let in_2020 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_577_880_000);
        let page = fs::File::options().write(true).open(&path).unwrap();
        page.set_times(fs::FileTimes::new().set_created(in_2020)).unwrap();
        drop(page);
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), in_2020);
        write_page(ws.path(), "Page.md", "new\n", &hash_bytes(b"old\n"), false, "x").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().created().unwrap(), in_2020);
    }

    #[test]
    fn write_refuses_when_file_changed_outside() {
        let ws = workspace();
        put(ws.path(), "Page.md", b"loaded\n");
        let loaded_hash = hash_bytes(b"loaded\n");
        put(ws.path(), "Page.md", b"changed in another app\n");

        let err = write_page(ws.path(), "Page.md", "mine\n", &loaded_hash, false, "x").unwrap_err();
        assert_eq!(err, FsError::Conflict { deleted: false });
        assert_eq!(
            fs::read(ws.path().join("Page.md")).unwrap(),
            b"changed in another app\n"
        );
    }

    #[test]
    fn write_refuses_when_file_was_deleted_outside() {
        let ws = workspace();
        let err = write_page(
            ws.path(),
            "Gone.md",
            "mine\n",
            &hash_bytes(b"x"),
            false,
            "x",
        )
        .unwrap_err();
        assert_eq!(err, FsError::Conflict { deleted: true });
        assert!(!ws.path().join("Gone.md").exists());
    }

    #[test]
    fn keep_mine_moves_outside_version_to_trash_first() {
        let ws = workspace();
        put(ws.path(), "Projects/Brief.md", b"loaded\n");
        let loaded_hash = hash_bytes(b"loaded\n");
        put(ws.path(), "Projects/Brief.md", b"outside edit\n");

        let stamp = "2026-10-23 14.05.12";
        let first = write_page(
            ws.path(),
            "Projects/Brief.md",
            "mine\n",
            &loaded_hash,
            true,
            stamp,
        )
        .unwrap();
        assert_eq!(
            first.trashed.as_deref(),
            Some(".trash/2026-10-23 14.05.12 outside version/Projects/Brief.md")
        );
        assert_eq!(
            fs::read(ws.path().join("Projects/Brief.md")).unwrap(),
            b"mine\n"
        );
        assert_eq!(
            fs::read(ws.path().join(first.trashed.unwrap())).unwrap(),
            b"outside edit\n"
        );

        // Same second again: a folder of its own, the earlier copy stays.
        put(ws.path(), "Projects/Brief.md", b"second outside edit\n");
        let second = write_page(
            ws.path(),
            "Projects/Brief.md",
            "mine 2\n",
            &first.hash,
            true,
            stamp,
        )
        .unwrap();
        assert_eq!(
            second.trashed.as_deref(),
            Some(".trash/2026-10-23 14.05.12 outside version (2)/Projects/Brief.md")
        );
        assert_eq!(
            fs::read(ws.path().join(second.trashed.unwrap())).unwrap(),
            b"second outside edit\n"
        );
    }

    #[test]
    fn write_reports_a_deleted_page_folder_as_deleted() {
        let ws = workspace();
        put(ws.path(), "Projects/Client A/Brief.md", b"loaded\n");
        let loaded_hash = hash_bytes(b"loaded\n");
        fs::remove_dir_all(ws.path().join("Projects/Client A")).unwrap();

        let err = write_page(
            ws.path(),
            "Projects/Client A/Brief.md",
            "mine\n",
            &loaded_hash,
            false,
            "s",
        )
        .unwrap_err();
        assert_eq!(err, FsError::Conflict { deleted: true });
        assert!(!ws.path().join("Projects/Client A").exists());

        write_page(
            ws.path(),
            "Projects/Client A/Brief.md",
            "mine\n",
            &loaded_hash,
            true,
            "s",
        )
        .unwrap();
        assert_eq!(
            fs::read(ws.path().join("Projects/Client A/Brief.md")).unwrap(),
            b"mine\n"
        );
    }

    #[test]
    fn attachments_go_into_the_page_assets_folder_without_overwriting() {
        let ws = workspace();
        put(ws.path(), "Projects/Client A.md", b"page\n");

        let first =
            save_attachment(ws.path(), "Projects/Client A.md", "my photo.png", b"one").unwrap();
        assert_eq!(first, "Projects/Client A/_assets/my photo.png");
        let second =
            save_attachment(ws.path(), "Projects/Client A.md", "my photo.png", b"two").unwrap();
        assert_eq!(second, "Projects/Client A/_assets/my photo (2).png");
        assert_eq!(fs::read(ws.path().join(&first)).unwrap(), b"one");
        assert_eq!(fs::read(ws.path().join(&second)).unwrap(), b"two");
        assert_eq!(
            fs::read(ws.path().join("Projects/Client A.md")).unwrap(),
            b"page\n"
        );
    }

    #[test]
    fn attachment_names_never_leave_the_folder_or_become_hidden() {
        let ws = workspace();
        put(ws.path(), "P.md", b"");
        for (name, stored) in [
            ("../../evil.png", "-..-evil.png"),
            ("..\\..\\evil.png", "-..-evil.png"),
            (".hidden.png", "hidden.png"),
            (". .x.png", "x.png"),
            ("..", "Untitled"),
            ("/", "-"),
            ("\0.png", "Untitled.png"),
        ] {
            let saved = save_attachment(ws.path(), "P.md", name, b"x").unwrap();
            assert_eq!(saved, format!("P/_assets/{stored}"), "{name:?}");
            assert_eq!(names_in(&ws.path().join("P/_assets")).len(), 1);
            fs::remove_file(ws.path().join(&saved)).unwrap();
        }
        assert_eq!(names_in(ws.path()), vec!["P", "P.md"]);
    }

    // Only a case-sensitive volume holds pages whose names differ only in
    // letter case (volume_tests.rs uploads there, opt-in), so the listing is
    // made up: `Notes.md` and `notes.md` side by side, with `notes/`.
    #[test]
    fn a_folder_named_exactly_like_another_page_is_never_a_letter_case_twins() {
        let owned = |names: &[&str]| names.iter().map(|&n| n.to_owned()).collect::<Vec<_>>();
        let dir = Path::new("/Notebook");
        let list = |folder: &Path| {
            if folder == dir {
                (owned(&["notes", "Other"]), owned(&["Notes", "notes", "Other"]))
            } else if folder == dir.join("notes") {
                (owned(&["_Assets"]), owned(&["Child"]))
            } else {
                (Vec::new(), Vec::new())
            }
        };
        let folders = |stem| files_folders(dir, stem, list);
        assert_eq!(folders("Notes"), ("Notes".to_owned(), "_assets".to_owned()));
        assert_eq!(folders("notes"), ("notes".to_owned(), "_Assets".to_owned()));
        // With no page named exactly like it, a folder that differs only in
        // letter case is the page's.
        assert_eq!(
            files_folders(dir, "NOTES", |_: &Path| (owned(&["notes"]), owned(&["NOTES"]))),
            ("notes".to_owned(), "_assets".to_owned())
        );
    }

    #[test]
    fn a_trash_copy_is_taken_back_only_while_the_page_holds_it_and_it_is_the_file_put_there() {
        let ws = workspace();
        let page = ws.path().join("Page.md");
        put(ws.path(), "Page.md", b"outside\n");
        let copy = || {
            copy_to_trash(ws.path(), "Page.md", TrashKind::OutsideVersion, "S", b"outside\n").unwrap()
        };

        // Nothing of the event is left, `.trash` included.
        copy().take_back(&page, b"outside\n");
        assert_eq!(names_in(ws.path()), vec!["Page.md"]);

        // A file another program put in the copy's place stays.
        let taken = copy();
        put(ws.path(), "theirs.tmp", b"theirs\n");
        fs::rename(ws.path().join("theirs.tmp"), &taken.path).unwrap();
        let path = taken.path.clone();
        taken.take_back(&page, b"outside\n");
        assert_eq!(fs::read(&path).unwrap(), b"theirs\n");

        // Another program changed the page meanwhile: the copy keeps the
        // only copy of what the page held.
        fs::remove_dir_all(ws.path().join(".trash")).unwrap();
        let kept = copy();
        put(ws.path(), "Page.md", b"changed again\n");
        let path = kept.path.clone();
        kept.take_back(&page, b"outside\n");
        assert_eq!(fs::read(&path).unwrap(), b"outside\n");
    }

    #[test]
    fn keep_mine_recreates_a_deleted_page() {
        let ws = workspace();
        let result = write_page(
            ws.path(),
            "Gone/Page.md",
            "mine\n",
            &hash_bytes(b"x"),
            true,
            "s",
        )
        .unwrap();
        assert_eq!(result.trashed, None);
        assert_eq!(fs::read(ws.path().join("Gone/Page.md")).unwrap(), b"mine\n");
    }

    #[test]
    fn write_through_symlinked_page_keeps_the_link() {
        let ws = workspace();
        put(ws.path(), "real/Page.md", b"old\n");
        std::os::unix::fs::symlink(ws.path().join("real/Page.md"), ws.path().join("Link.md"))
            .unwrap();
        write_page(
            ws.path(),
            "Link.md",
            "new\n",
            &hash_bytes(b"old\n"),
            false,
            "x",
        )
        .unwrap();
        assert!(
            fs::symlink_metadata(ws.path().join("Link.md"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read(ws.path().join("real/Page.md")).unwrap(), b"new\n");
    }

    #[test]
    fn tree_lists_files_and_folders_and_hides_dot_entries() {
        let ws = workspace();
        put(ws.path(), "Projects.md", b"");
        put(ws.path(), "Projects/Client A.md", b"");
        put(ws.path(), "Projects/Client A/Brief.md", b"");
        put(ws.path(), "Projects/Client A/photo.png", b"");
        put(ws.path(), "Archive/Old.md", b"");
        put(ws.path(), "Empty Folder/notes.txt", b"");
        put(ws.path(), ".trash/Deleted.md", b"");
        put(ws.path(), ".obsidian/app.json", b"");
        put(ws.path(), ".hidden.md", b"");
        put(ws.path(), "Нотатки.md", b"");

        let tree = list_tree(ws.path(), &mut HeadCache::default()).unwrap();
        let top: Vec<(&str, EntryKind)> = tree.iter().map(|e| (e.name.as_str(), e.kind)).collect();
        assert_eq!(
            top,
            vec![
                ("Archive", EntryKind::Dir),
                ("Empty Folder", EntryKind::Dir),
                ("Projects", EntryKind::Dir),
                ("Projects.md", EntryKind::File),
                ("Нотатки.md", EntryKind::File),
            ]
        );
        let projects = tree.iter().find(|e| e.name == "Projects").unwrap();
        let client_dir = projects
            .children
            .as_ref()
            .unwrap()
            .iter()
            .find(|e| e.name == "Client A")
            .unwrap();
        // Files of every kind, not only pages: links point at images too.
        assert_eq!(
            client_dir.children.as_ref().unwrap(),
            &vec![
                TreeEntry {
                    name: "Brief.md".into(),
                    path: "Projects/Client A/Brief.md".into(),
                    kind: EntryKind::File,
                    children: None,
                    frontmatter: None,
                    holds_hidden: false,
                    shortcut: None,
                },
                TreeEntry {
                    name: "photo.png".into(),
                    path: "Projects/Client A/photo.png".into(),
                    kind: EntryKind::File,
                    children: None,
                    frontmatter: None,
                    holds_hidden: false,
                    shortcut: None,
                },
            ]
        );
        let folder = tree.iter().find(|e| e.name == "Empty Folder").unwrap();
        let names: Vec<&str> = folder.children.as_ref().unwrap().iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["notes.txt"]);
    }

    #[test]
    fn tree_does_not_follow_symlinked_folders() {
        let ws = workspace();
        put(ws.path(), "A/Page.md", b"");
        std::os::unix::fs::symlink(ws.path(), ws.path().join("A/loop")).unwrap();
        let tree = list_tree(ws.path(), &mut HeadCache::default()).unwrap();
        let a = &tree[0];
        assert_eq!(a.children.as_ref().unwrap().len(), 1);
    }

    /// The frontmatter a listing with `cache` gives the page `name`.
    fn listed_frontmatter(root: &Path, cache: &mut HeadCache, name: &str) -> Option<String> {
        let tree = list_tree(root, cache).unwrap();
        let page = tree.into_iter().find(|e| e.name == name).unwrap();
        page.frontmatter
    }

    fn set_modified(path: &Path, time: SystemTime) {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    /// An hour ago: long enough for a listing to keep what it read.
    fn an_hour_ago() -> SystemTime {
        SystemTime::now() - Duration::from_secs(3600)
    }

    /// What `cache` keeps for `page`.
    fn kept<'a>(cache: &'a mut HeadCache, page: &Path) -> &'a mut Head {
        cache.heads.get_mut(page).unwrap()
    }

    #[test]
    fn a_refresh_reads_again_only_pages_that_changed() {
        let ws = workspace();
        let page = ws.path().join("Plan.md");
        let block = |title: &str| Some(format!("---\ntitle: {title}\n---\n"));
        put(ws.path(), "Plan.md", b"---\ntitle: One\n---\n");
        put(ws.path(), "Other.md", b"");
        let old = an_hour_ago();
        set_modified(&page, old);
        set_modified(&ws.path().join("Other.md"), old);
        let mut cache = HeadCache::default();
        let listed = |cache: &mut HeadCache| listed_frontmatter(ws.path(), cache, "Plan.md");
        assert_eq!(listed(&mut cache), block("One"));

        // Nothing changed: the page isn't read again, the cache answers.
        kept(&mut cache, &page).frontmatter = block("cached");
        assert_eq!(listed(&mut cache), block("cached"));

        // Any part of the stamp that differs: it is. (On the Mac's own disk
        // every write changes the change time, so each part is changed here
        // in what the cache keeps.)
        let parts: [fn(&mut Stamp); 4] = [
            |stamp| stamp.len += 1,
            |stamp| stamp.modified += Duration::from_nanos(1),
            |stamp| stamp.changed.1 += 1,
            |stamp| stamp.file += 1,
        ];
        for change in parts {
            let head = kept(&mut cache, &page);
            head.frontmatter = block("cached");
            change(&mut head.stamp);
            assert_eq!(listed(&mut cache), block("One"));
        }

        // Another program writes the same size and sets the time back, as
        // `cp -p`, `rsync -t`, `touch -r` or a backup restore do: the change
        // time tells.
        fs::write(&page, b"---\ntitle: Two\n---\n").unwrap();
        set_modified(&page, old);
        assert_eq!(listed(&mut cache), block("Two"));

        // The same through a temp file renamed over it.
        let temp = ws.path().join("Plan.tmp");
        fs::write(&temp, b"---\ntitle: Six\n---\n").unwrap();
        set_modified(&temp, old);
        fs::rename(&temp, &page).unwrap();
        assert_eq!(listed(&mut cache), block("Six"));

        // A page that is gone leaves the cache.
        assert_eq!(cache.heads.len(), 2);
        fs::remove_file(ws.path().join("Other.md")).unwrap();
        list_tree(ws.path(), &mut cache).unwrap();
        assert_eq!(cache.heads.keys().collect::<Vec<_>>(), vec![&page]);
    }

    // On FAT and exFAT a second write within the same 2 s can leave every
    // part of the stamp as the first one did (see SETTLED); on the Mac's own
    // disk the change time always tells, so the rule is checked on what the
    // cache keeps.
    #[test]
    fn a_page_modified_just_before_a_listing_is_read_again_by_the_next() {
        let ws = workspace();
        let page = ws.path().join("Plan.md");
        put(ws.path(), "Plan.md", b"---\ntitle: x\n---\n");
        let mut cache = HeadCache::default();
        let x = Some("---\ntitle: x\n---\n".to_owned());
        for modified in [
            SystemTime::now(),
            SystemTime::now() - Duration::from_millis(1500),
            // A time ahead of the clock (another device's, a camera's).
            SystemTime::now() + Duration::from_secs(3600),
        ] {
            set_modified(&page, modified);
            assert_eq!(listed_frontmatter(ws.path(), &mut cache, "Plan.md"), x);
            assert!(!cache.heads.contains_key(&page), "{modified:?}");
        }
        set_modified(&page, SystemTime::now() - Duration::from_secs(3));
        assert_eq!(listed_frontmatter(ws.path(), &mut cache, "Plan.md"), x);
        assert!(cache.heads.contains_key(&page));
    }

    #[test]
    fn settled_means_modified_two_seconds_or_more_before_the_listing() {
        let now = SystemTime::now();
        assert!(settled(now - Duration::from_secs(2), now));
        assert!(settled(now - Duration::from_secs(3600), now));
        assert!(!settled(now - Duration::from_millis(1999), now));
        assert!(!settled(now, now));
        assert!(!settled(now + Duration::from_secs(3600), now));
    }

    #[test]
    fn a_page_that_could_not_be_read_is_tried_again() {
        let ws = workspace();
        let page = ws.path().join("Plan.md");
        put(ws.path(), "Plan.md", b"---\ntitle: x\n---\n");
        set_modified(&page, an_hour_ago());
        fs::set_permissions(&page, fs::Permissions::from_mode(0o000)).unwrap();
        let mut cache = HeadCache::default();
        assert_eq!(listed_frontmatter(ws.path(), &mut cache, "Plan.md"), None);
        // Not kept, so it doesn't depend on the stamp telling: a new mode
        // changes the change time here, but neither size nor modification
        // time, and on FAT or exFAT nothing at all.
        assert!(cache.heads.is_empty());
        fs::set_permissions(&page, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            listed_frontmatter(ws.path(), &mut cache, "Plan.md").as_deref(),
            Some("---\ntitle: x\n---\n")
        );
    }

    // The way write_new_file puts a copy in place where the volume has no
    // rename that refuses to replace (exFAT, see volume_tests.rs). The Mac's
    // own disk has one, so the helper is called here directly.
    #[test]
    fn rename_over_claim_never_replaces_and_takes_its_claim_back() {
        let ws = workspace();
        let (from, to) = (ws.path().join("copy.tmp"), ws.path().join("Brief.md"));
        put(ws.path(), "copy.tmp", b"mine");

        // A taken name is refused, and both files stay as they are.
        put(ws.path(), "Brief.md", b"theirs");
        assert!(matches!(
            rename_over_claim(&from, &to),
            Err(FsError::Io { .. })
        ));
        assert_eq!(fs::read(&to).unwrap(), b"theirs");
        assert_eq!(fs::read(&from).unwrap(), b"mine");

        // A free name gets the file.
        fs::remove_file(&to).unwrap();
        rename_over_claim(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"mine");
        assert_eq!(names_in(ws.path()), vec!["Brief.md"]);

        // When the rename fails, the empty file that claimed the name goes.
        let missing = ws.path().join("gone.tmp");
        assert!(rename_over_claim(&missing, &ws.path().join("New.md")).is_err());
        assert_eq!(names_in(ws.path()), vec!["Brief.md"]);
    }

    #[test]
    fn only_the_empty_file_made_as_a_claim_is_removed() {
        let ws = workspace();
        let path = ws.path().join("Brief.md");
        let claim = || {
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .unwrap()
        };

        let untouched = claim();
        remove_claim(&untouched, &path);
        assert_eq!(names_in(ws.path()), Vec::<String>::new());

        // Another program wrote into it.
        let written = claim();
        fs::write(&path, b"theirs").unwrap();
        remove_claim(&written, &path);
        assert_eq!(fs::read(&path).unwrap(), b"theirs");

        // Another program put an empty file of its own in its place.
        fs::remove_file(&path).unwrap();
        let replaced = claim();
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"").unwrap();
        remove_claim(&replaced, &path);
        assert_eq!(names_in(ws.path()), vec!["Brief.md"]);

        // It is gone already.
        fs::remove_file(&path).unwrap();
        remove_claim(&replaced, &path);
        assert_eq!(names_in(ws.path()), Vec::<String>::new());
    }
}
