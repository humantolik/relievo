//! Page operations (Phase 3): making a page, moving and renaming pages with
//! their folders, restoring them from `.trash/`, listing `.trash/`, and
//! reading the order of the top-level pages. Deleting is
//! `fsops::move_to_trash`. Like fsops, everything takes the workspace root
//! explicitly so it can be tested without Tauri.
//!
//! The app plans each operation (src/lib/pageOps.ts: which entries move, a
//! page and its same-name folder being two moves, and the new text of every
//! page whose links the moves would break); this module checks the plan
//! against the disk and carries it out as one operation:
//! - Every check happens before anything changes. If a step fails after
//!   that, everything done so far is put back, so nothing is left
//!   half-moved and no link is left pointing at a place the page never
//!   reached. What can't be put back (a disk that went away or filled up) is
//!   named in the error (`FsError::HalfDone`), and the operation's journal
//!   stays, so it can be finished later (`finish_journal`).
//! - Nothing is ever replaced: a move never goes onto an entry that is
//!   there, or onto a name another entry in that folder has (FORMAT "File
//!   names": after NFC, ignoring letter case, `.md` left out); a new page
//!   is never made over a page, and a missing folder never next to a
//!   folder of its name.
//! - No link breaks: a link with a relative target never goes to another
//!   folder, nor does a folder holding one that leads out of it.
//! - A page's new text is written only while the page still holds the
//!   version the app read (its hash), as write_page does.
//! - An operation planned on another folder than the open workspace
//!   ("Change folder…" opened it meanwhile) is refused before anything else:
//!   `create_page`, `move_pages` and `restore_pages` take the folder they
//!   were planned on, as `fsops::move_to_trash` does.
//! - A workspace with a newer format than the app's is read-only (FORMAT
//!   "Version"): every operation that changes it refuses first.
//! - Nothing in a folder the app stays out of (ignored.rs) is moved, written
//!   or made, and none of its entries looked at, also when a crash's journal
//!   names it (`journal_place`).
//! - Deleted pages follow the page they were under (FORMAT v0.5 "Trash"): a
//!   move may also move an entry inside its own `deleted` folder in
//!   `.trash/`, and rewrite the links of a page in one, with the same checks.
//!
//! test/contract/fs-contract.json holds the cases, run against this module
//! and against its TypeScript copy in test/fs-commands.ts.

use crate::fsops::{self, EntryKind, FsError, PageContent, TRASH_DIR, TrashKind, TreeEntry};
use crate::ignored::{self, Ignored};
use crate::look;
use crate::{history, names, version};
use icu_normalizer::ComposingNormalizerBorrowed;
use serde::{Deserialize, Serialize};
use std::fs::{self, TryLockError};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

mod duplicate;
pub use duplicate::duplicate_page;

/// The order of the top-level pages (FORMAT v0.4, "Frontmatter keys"): a
/// file of frontmatter only, at the workspace root. Its name starts with a
/// dot, so no page path can name it: a write names it exactly.
pub const ROOT_ORDER_FILE: &str = ".notebook-root.md";

/// A file or folder that moves, both paths workspace-relative. `join`: a
/// folder becomes the folder of the page next to it whose name it takes, which
/// has none (the person picked the page: a page split from its folder by
/// another tool, gap 45). Otherwise that name counts as taken.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PageMove {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub join: bool,
}

/// A page's new text in an operation. `path` names the page where it is
/// before the operation's moves; it is written where they put it.
/// `expected_hash` is the hash of the version the app read, or "" for a
/// file that must not be there yet.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageWrite {
    pub path: String,
    pub text: String,
    pub expected_hash: String,
}

/// A page an operation wrote: its path after the moves, and the hash of
/// its new bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WrittenPage {
    pub path: String,
    pub hash: String,
}

/// What a trash event was (FORMAT "Trash"), or `Unknown` for the entries
/// in `.trash/` the app didn't make.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TrashEventKind {
    Deleted,
    OutsideVersion,
    UnsavedEdits,
    Unknown,
}

/// One event in `.trash/`: the folder the app made for it, or `.trash`
/// itself for the entries of unknown origin. `entries` are relative to
/// `folder`: each goes back to that relative path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrashEvent {
    pub folder: String,
    pub kind: TrashEventKind,
    pub entries: Vec<TreeEntry>,
    /// A `deleted` event's own account of what was deleted, by relative
    /// path (`fsops::DELETED_MARKER`); none when it has no such file or it
    /// can't be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted: Option<Vec<String>>,
}

fn invalid(message: impl Into<String>) -> FsError {
    FsError::InvalidPath {
        message: message.into(),
    }
}

fn not_found(rel: &str) -> FsError {
    FsError::NotFound {
        path: rel.to_owned(),
    }
}

fn already_exists(rel: &str) -> FsError {
    FsError::AlreadyExists {
        path: rel.to_owned(),
    }
}

/// A page or folder that can't be put at `rel`: a file stands where a folder
/// above it would go.
fn file_in_the_way(rel: &str) -> FsError {
    FsError::Io {
        message: format!("{rel:?} can't be made: a file is in the way"),
    }
}

/// Whether an error says nothing is at a path (or a file stands where a
/// folder on the way should be).
fn is_missing(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

/// A path segment in NFC, its letter case kept.
pub(crate) fn nfc(segment: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(segment)
        .into_owned()
}

/// A path segment as names are compared: NFC, then lowercase.
fn key(segment: &str) -> String {
    nfc(segment).to_lowercase()
}

/// A name as FORMAT "File names" compares it: one trailing `.md` (any
/// letter case) left out, then NFC and lowercase, as fileNames.ts does.
/// `Notes.md`, `notes` and `NOTES.MD` are one name. The `.md` goes first:
/// lowercasing `ΟΔΟΣ.md` whole would give a medial σ, `ΟΔΟΣ` a final ς.
fn name_key(name: &str) -> String {
    let cut = name.len().saturating_sub(3);
    let stem = if name.len() > 3 && name.is_char_boundary(cut) && name[cut..].eq_ignore_ascii_case(".md") {
        &name[..cut]
    } else {
        name
    };
    key(stem)
}

/// The name an entry takes in its folder: a page's without `.md`, a
/// folder's whole (a folder `Projects.md/` is no `Projects`), as
/// fileNames.ts compares them.
fn entry_name_key(name: &str, is_dir: bool) -> String {
    if is_dir { key(name) } else { name_key(name) }
}

/// A workspace-relative path as paths are compared: each segment `key`ed.
/// `.md` stays, so a page and its same-name folder are two paths.
pub(crate) fn path_key(rel: &str) -> Vec<String> {
    rel.split('/').map(key).collect()
}

/// A workspace-relative path as it is spelled: each segment in NFC, letter
/// case kept. A write's path is matched to the moves this way: both come
/// from one listing, spelled as on disk, and on a case-sensitive disk
/// `notes.md` is another page than `Notes.md`.
fn spelled_key(rel: &str) -> Vec<String> {
    rel.split('/').map(nfc).collect()
}

/// Whether path `inner` is path `outer` or inside it, by whole segments.
fn is_within(inner: &[String], outer: &[String]) -> bool {
    inner.len() >= outer.len() && inner[..outer.len()] == *outer
}

/// The last segment of a workspace-relative path.
fn last_segment(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}

/// Whether two entries are the same one: the same volume and file number.
/// Unlike fsops's `same_file`, an entry that can't be compared counts as
/// another one, so a name is never taken to be free on a guess.
#[cfg(unix)]
pub(crate) fn same_entry(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

#[cfg(not(unix))]
pub(crate) fn same_entry(_a: &fs::Metadata, _b: &fs::Metadata) -> bool {
    false
}

/// The deepest of `path` and the folders above it that exists (a link
/// counts as existing even when it leads nowhere).
fn deepest_existing(path: &Path) -> &Path {
    let mut existing = path;
    while fs::symlink_metadata(existing).is_err() {
        match existing.parent() {
            Some(parent) => existing = parent,
            None => break,
        }
    }
    existing
}

/// Refuses to make the folders missing on the way to `dir` when the first
/// of them would be a twin (FORMAT "File names"): the folder above it holds
/// another folder whose whole name is the same after NFC, ignoring letter
/// case, as a case-sensitive disk lets `projects/` sit next to
/// `Projects/`. A page of that name doesn't count: the new folder becomes
/// its folder. The error names the folder that would have been made.
fn check_new_folder(root: &Path, dir: &Path) -> Result<(), FsError> {
    let existing = deepest_existing(dir);
    let Some(first) = dir
        .strip_prefix(existing)
        .ok()
        .and_then(|below| below.components().next())
        .and_then(|first| first.as_os_str().to_str())
    else {
        return Ok(());
    };
    // A file in the way fails when the folders are made.
    if !existing.is_dir() {
        return Ok(());
    }
    fsops::ensure_inside(root, existing)?;
    let wanted = key(first);
    let taken = listing(root, existing)?
        .iter()
        .any(|entry| entry.is_dir && key(&entry.name) == wanted);
    if !taken {
        return Ok(());
    }
    let folder = existing.join(first);
    let rel = folder.strip_prefix(root).unwrap_or(Path::new(first));
    let rel: Vec<&str> = rel.iter().filter_map(|part| part.to_str()).collect();
    Err(already_exists(&rel.join("/")))
}

/// Makes folder `dir` and the missing folders above it, inside the
/// workspace only (`create_dir_inside`), never next to a folder of the
/// first one's name (`check_new_folder`: checked again here, since an
/// earlier move of the operation may have made or renamed one). Returns the
/// folders made, outermost first; if making them fails, the ones made are
/// removed again.
fn make_dirs(root: &Path, dir: &Path) -> Result<Vec<PathBuf>, FsError> {
    check_new_folder(root, dir)?;
    let mut missing = Vec::new();
    let mut next = Some(dir);
    while let Some(folder) = next.filter(|folder| fs::symlink_metadata(folder).is_err()) {
        missing.push(folder.to_path_buf());
        next = folder.parent();
    }
    missing.reverse();
    if let Err(e) = fsops::create_dir_inside(root, dir) {
        remove_made(&missing);
        return Err(e);
    }
    Ok(missing)
}

/// Removes folders an operation made, deepest first, while they are empty
/// (`remove_dir` refuses any other).
fn remove_made(made: &[PathBuf]) {
    for dir in made.iter().rev() {
        let _ = fs::remove_dir(dir);
    }
}

/// An entry in a folder's listing, as the name rules see it.
struct Listed {
    name: String,
    /// A folder, or a link that leads to one.
    is_dir: bool,
    /// The entry itself (a link not followed), when it could be seen.
    meta: Option<fs::Metadata>,
}

/// The entries of `dir` that can take a name: dot entries aren't part of
/// the notebook (FORMAT "Workspace"), and a name that isn't UTF-8 can't
/// equal one that is. An ignored folder (ignored.rs) isn't read: all that is
/// ever made or put there is its own page, so only that name counts.
fn listing(root: &Path, dir: &Path) -> Result<Vec<Listed>, FsError> {
    if is_ignored(root, dir)? {
        let name = format!("{}.md", dir.file_name().unwrap_or_default().to_string_lossy());
        let meta = fs::symlink_metadata(dir.join(&name)).ok();
        return Ok(meta.map(|meta| Listed { name, is_dir: meta.is_dir(), meta: Some(meta) }).into_iter().collect());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        out.push(Listed {
            name,
            is_dir: entry.path().is_dir(),
            meta: entry.metadata().ok(),
        });
    }
    Ok(out)
}

/// Whether folder `dir`, a path below `root`, is one the app stays out of.
fn is_ignored(root: &Path, dir: &Path) -> Result<bool, FsError> {
    let ignored = Ignored::read(root)?;
    Ok(dir.strip_prefix(root).is_ok_and(|rel| ignored.names(&rel.to_string_lossy())))
}

/// Makes a new page `rel` with `text`. Refused when the page's folder holds
/// a page with that name (FORMAT "File names": after NFC, ignoring
/// letter case, `.md` left out), so a new page is never made over one, nor
/// next to a twin only a case-sensitive disk can hold. A file that isn't a
/// page (`LICENSE`) doesn't take a page's name, as the planner has it, and
/// neither does a folder: that becomes the page's folder (the app asks
/// first). Missing folders on the way are made, only inside the workspace,
/// and never next to a folder that has the first one's name.
/// The page is written like a copy in `.trash/`: a temp file, flushed, put
/// in place without replacing anything, with the permissions an ordinary
/// new file gets. Returns the hash of its bytes.
///
/// `writes`: pages whose links get their folder with it (BB-11, FORMAT "File
/// names": the person chose to add the folder to links that would open the new
/// page in Obsidian), checked as `move_pages` checks its writes. Only pages
/// that are there, in the workspace. They are written first: they still open
/// the page they opened whether or not the new page is made, so a stop half
/// way leaves no link opening another page. If the page can't be made, they
/// are put back.
pub fn create_page(
    root: &Path,
    planned_on: &Path,
    rel: &str,
    text: &str,
    writes: &[PageWrite],
) -> Result<String, FsError> {
    create(root, planned_on, rel, text, writes, None, None)
}

/// `create_page`, with its steps in `journal` when there is one: then a stop
/// half way is finished as a rename is (`finish_journal`).
fn create(
    root: &Path,
    planned_on: &Path,
    rel: &str,
    text: &str,
    writes: &[PageWrite],
    journal: Option<&Path>,
    accept: Option<Accept>,
) -> Result<String, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    let page = fsops::resolve_page_path(root, rel)?;
    let dir = page
        .parent()
        .ok_or_else(|| invalid("page has no parent folder"))?;
    // Before anything in it is read: a folder link that leads outside is
    // never listed, and nothing is made through it.
    let existing = deepest_existing(dir);
    fsops::ensure_inside(root, existing)?;
    // A page of that name next to a file (`License.md`, `LICENSE`) can't have
    // a folder on a disk that ignores letter case.
    if !existing.is_dir() {
        return Err(file_in_the_way(rel));
    }
    if existing == dir {
        let wanted = name_key(last_segment(rel));
        let taken = listing(root, dir)?
            .iter()
            .any(|entry| fsops::is_markdown_name(&entry.name) && !entry.is_dir && name_key(&entry.name) == wanted);
        if taken {
            return Err(already_exists(rel));
        }
    }
    for w in writes {
        if w.expected_hash.is_empty() || w.path == ROOT_ORDER_FILE || w.path.starts_with(TRASH_PREFIX) {
            return Err(invalid(format!(
                "{:?} isn't a page in the workspace that a new page's links can change",
                w.path
            )));
        }
    }
    let (_, mut checked) = plan(root, &[], writes, Sources::Workspace)?;
    if let Some(journal) = journal {
        // The page last, as it is made.
        checked.push(Write { after_rel: rel.to_owned(), after: page.clone(), text, expected_hash: "" });
        write_journal(journal, root, &[], &checked, accept.as_ref().map(|a| a.id))?;
        checked.pop();
    }
    let mut done = Done::default();
    let made = apply(root, &[], &checked, &mut done).and_then(|_| {
        let made = make_dirs(root, dir)?;
        fsops::write_new_shared_file(&page, text.as_bytes()).map_err(|e| {
            remove_made(&made);
            // The step that never replaces found the name taken: another
            // program made the page meanwhile.
            if fs::symlink_metadata(&page).is_ok() { already_exists(rel) } else { e }
        })
    });
    #[cfg(test)]
    if crash::happened() || (journal.is_some() && crash::step()) {
        return Err(invalid("crash (test)"));
    }
    let result = match made {
        Ok(()) => Ok(fsops::hash_bytes(text.as_bytes())),
        Err(e) => Err(done.undo(root).error(e, journal, root)),
    };
    settle_journal(journal, &result, accept);
    result
}

/// An accept of a proposal, as the operation it makes (proposals.rs): the
/// journal carries its id, and `made` is called once everything is made and
/// before the journal goes, so what was decided is never without a record of
/// how far it got.
pub struct Accept<'a> {
    pub id: &'a str,
    pub made: &'a mut dyn FnMut(),
}

/// After an operation's last step: the journal goes, unless some of a failed one
/// stands: then it is the only record of the rest.
fn settle_journal<T>(journal: Option<&Path>, result: &Result<T, FsError>, accept: Option<Accept>) {
    if result.is_ok()
        && let Some(accept) = accept
    {
        (accept.made)();
    }
    let half_done = matches!(result, Err(FsError::HalfDone { .. }));
    if let (Some(journal), false) = (journal, half_done) {
        let _ = fs::remove_file(journal);
    }
}

/// Makes what an accepted proposal says (proposals.rs): `moves` and `writes`, or,
/// for a new page (`new`: its path and text), the page and `writes`, always with a
/// journal. `_turn`: whoever calls has it, since it looked at the journal first.
#[allow(clippy::too_many_arguments)]
pub fn accept(
    root: &Path,
    planned_on: &Path,
    new: Option<(&str, &str)>,
    moves: &[PageMove],
    writes: &[PageWrite],
    journal: &Path,
    _turn: &Turn,
    accept: Accept,
) -> Result<Vec<WrittenPage>, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    let Some((page, text)) = new else {
        return run(root, moves, writes, Sources::Workspace, Some(journal), Some(accept));
    };
    if fs::symlink_metadata(journal).is_ok() {
        return Err(FsError::Unfinished);
    }
    let hash = create(root, planned_on, page, text, writes, Some(journal), Some(accept))?;
    let others = writes.iter().map(|w| WrittenPage {
        path: w.path.clone(),
        hash: fsops::hash_bytes(w.text.as_bytes()),
    });
    Ok(std::iter::once(WrittenPage { path: page.to_owned(), hash }).chain(others).collect())
}

/// Moves pages and their folders and writes the pages whose links the
/// moves change, as one checked operation (see the module comment). Each
/// move's paths are ordinary workspace paths, or both inside one `deleted`
/// folder of `.trash/` (an entry following the page it was under); a
/// write's path is a page, `.notebook-root.md`, or a page in a `deleted`
/// folder of `.trash/`. Folders in `.trash/` such a move leaves empty are
/// removed, up to the event's folder. Returns each write's path after the
/// moves and its new hash, in the order given.
/// Without a journal: what the tests use.
#[cfg(test)]
pub fn move_pages(
    root: &Path,
    planned_on: &Path,
    moves: &[PageMove],
    writes: &[PageWrite],
) -> Result<Vec<WrittenPage>, FsError> {
    move_pages_journaled(root, planned_on, moves, writes, None)
}

/// `move_pages`, recording what it is about to do in `journal` first
/// (`finish_journal`), when there is one.
pub fn move_pages_journaled(
    root: &Path,
    planned_on: &Path,
    moves: &[PageMove],
    writes: &[PageWrite],
    journal: Option<&Path>,
) -> Result<Vec<WrittenPage>, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    let _turn = turn_for(journal)?;
    run(root, moves, writes, Sources::Workspace, journal, None)
}

/// `create_page` while a journal may be kept: one that rewrites other pages
/// (`writes`, BB-11's "add the folder") waits like any rename until the kept
/// journal is finished or left unfinished, since finishing skips a page whose
/// text changed meanwhile (the night2 review). A plain new page doesn't wait:
/// it writes nothing a journal names. The create itself isn't journaled: a
/// stop half way leaves links that have their folder and still open the page
/// they opened.
pub fn create_page_journaled(
    root: &Path,
    planned_on: &Path,
    rel: &str,
    text: &str,
    writes: &[PageWrite],
    journal: Option<&Path>,
) -> Result<String, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    // As `run`: a workspace open read-only is refused for that first.
    version::ensure_writable(root)?;
    let journal = journal.filter(|_| !writes.is_empty());
    let _turn = turn_for(journal)?;
    if let Some(journal) = journal {
        match fs::symlink_metadata(journal) {
            Ok(_) => return Err(FsError::Unfinished),
            Err(e) if is_missing(&e) => {}
            Err(e) => return Err(e.into()),
        }
    }
    create_page(root, planned_on, rel, text, writes)
}

/// `fsops::move_to_trash` while a journal may be kept: after the checks every
/// operation makes first (another folder, a workspace open read-only), a
/// delete that would take an entry the kept journal still needs where it is
/// (`journal_needs`) is refused (`Unfinished`), since every Try again would
/// then stop at that move (the review of night2-nits). Any other delete
/// goes: deleting what is in a move's way is how the person clears it.
pub fn move_to_trash_journaled(
    root: &Path,
    planned_on: &Path,
    rels: &[&str],
    stamp: &str,
    journal: Option<&Path>,
) -> Result<String, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    let _turn = turn_for(journal)?;
    if journal.is_some_and(|journal| journal_needs(root, journal, rels)) {
        return Err(FsError::Unfinished);
    }
    fsops::move_to_trash(root, planned_on, rels, stamp)
}

/// Whether moving `rels` to `.trash/` would take an entry the journal `file`
/// (kept) still needs where it is: the entry of a move still to do (under its
/// old name), of a move made (under its new name), one under the temp name a
/// crash left it at, whether its move can be made now or not (nothing else
/// names it: the review of nits-what), or a folder above one. Compared
/// ignoring letter case and Unicode form, so on a case-sensitive disk a twin
/// is refused too: the safe side. Otherwise a move that can't be made needs
/// nothing: what is in its way may be the very entry deleted to clear it. Nor
/// does a journal that can't be read: Try again can't finish it anyway, and
/// Leave it unfinished is the way out.
fn journal_needs(root: &Path, file: &Path, rels: &[&str]) -> bool {
    let Ok(Some(journal)) = read_journal(file) else {
        return false;
    };
    let moves = journal_moves(root, &journal);
    let mut needed: Vec<Vec<String>> = moves
        .iter()
        .filter_map(|mv| match move_state(root, mv) {
            MoveState::ToDo => Some(mv.from_key.clone()),
            MoveState::Made => Some(mv.to_key.clone()),
            // Under its temp name: below, as the note names it.
            MoveState::Parked(_) | MoveState::Blocked(_) => None,
        })
        .collect();
    let temps: Vec<Option<PathBuf>> = moves.iter().map(|mv| mv.temp.clone()).collect();
    needed.extend(hidden(&moves, &temps).iter().map(|(_, temp)| path_key(temp)));
    rels.iter()
        .map(|rel| path_key(rel.trim_end_matches('/')))
        .any(|gone| needed.iter().any(|entry| entry.starts_with(&gone)))
}

/// `move_pages` for entries in `.trash/` going back into the workspace
/// (FORMAT "Trash"): every move's `from` is in `.trash/`, and a write may
/// rewrite a page that comes back. Afterwards, the folders in `.trash/`
/// the restore left empty are removed, up to the event's folder, never
/// `.trash/` itself.
/// Without a journal: what the tests use.
#[cfg(test)]
pub fn restore_pages(
    root: &Path,
    planned_on: &Path,
    moves: &[PageMove],
    writes: &[PageWrite],
) -> Result<Vec<WrittenPage>, FsError> {
    restore_pages_journaled(root, planned_on, moves, writes, None)
}

/// `restore_pages` with a journal (`move_pages_journaled`).
pub fn restore_pages_journaled(
    root: &Path,
    planned_on: &Path,
    moves: &[PageMove],
    writes: &[PageWrite],
    journal: Option<&Path>,
) -> Result<Vec<WrittenPage>, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    let _turn = turn_for(journal)?;
    run(root, moves, writes, Sources::Trash, journal, None)
}

/// Where an operation's moves come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sources {
    /// The workspace, outside every hidden entry.
    Workspace,
    /// `.trash/`, below its top level.
    Trash,
}

/// A move, checked.
struct Move<'a> {
    from_rel: &'a str,
    to_rel: &'a str,
    from: PathBuf,
    to: PathBuf,
    from_key: Vec<String>,
    to_key: Vec<String>,
    /// `from` as spelled (`spelled_key`), for the writes.
    from_spelled: Vec<String>,
    /// `to` is the `from` entry itself: a rename in letter case or Unicode
    /// form only, on a disk that ignores those (the Mac's own).
    same_entry: bool,
    /// For a `same_entry` move: the temp name next to `from` it goes through
    /// (`rename_through_temp`), picked before the journal is written, so a
    /// crash between its two renames is finished from there.
    temp: Option<PathBuf>,
    /// `PageMove::join`.
    join: bool,
}

/// A write, checked.
struct Write<'a> {
    /// The page's path after the moves.
    after_rel: String,
    after: PathBuf,
    text: &'a str,
    /// "" for a file that must not be there yet.
    expected_hash: &'a str,
}

fn run(
    root: &Path,
    moves: &[PageMove],
    writes: &[PageWrite],
    sources: Sources,
    journal: Option<&Path>,
    accept: Option<Accept>,
) -> Result<Vec<WrittenPage>, FsError> {
    version::ensure_writable(root)?;
    // A journal kept because finishing it stopped (or it can't be read) is
    // never replaced: nothing else runs until it is finished or the person
    // leaves it unfinished (`set_aside_journal`).
    if let Some(journal) = journal {
        match fs::symlink_metadata(journal) {
            Ok(_) => return Err(FsError::Unfinished),
            Err(e) if is_missing(&e) => {}
            Err(e) => return Err(e.into()),
        }
    }
    let (moves, writes) = plan(root, moves, writes, sources)?;
    // What it is about to do, before its first step: a crash half way is
    // finished at the next open (finish_journal). Nothing is done when the
    // journal can't be written.
    if let Some(journal) = journal {
        write_journal(journal, root, &moves, &writes, accept.as_ref().map(|a| a.id))?;
    }
    let mut done = Done::default();
    let result = match apply(root, &moves, &writes, &mut done) {
        Ok(written) => {
            for dir in &done.made {
                if let Some(parent) = dir.parent() {
                    fsops::sync_dir(parent);
                }
            }
            // After a restore, or after entries followed their page.
            tidy_trash(root, &moves);
            remove_emptied_folders(root, &moves);
            follow_with_history(root, &moves);
            Ok(written)
        }
        Err(e) => {
            #[cfg(test)]
            if crash::happened() {
                // As a crash would: nothing more is done, the journal stays.
                return Err(e);
            }
            Err(done.undo(root).error(as_named_now(e, &moves), journal, root))
        }
    };
    settle_journal(journal, &result, accept);
    result
}

/// The page another program has open is told by the name it has now: the moves
/// are taken back.
fn as_named_now(e: FsError, moves: &[Move]) -> FsError {
    let FsError::Busy { path: Some(path) } = e else { return e };
    let was = moves.iter().find_map(|mv| {
        let rest = path.strip_prefix(mv.to_rel)?;
        (rest.is_empty() || rest.starts_with('/')).then(|| format!("{}{rest}", mv.from_rel))
    });
    FsError::Busy { path: Some(was.unwrap_or(path)) }
}

// --- One program at a time (the attack on the accept, 2026-12-23) --------------

/// How long an operation waits for another program's to end, before it says so.
const WAIT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 10 });
/// How long opening a workspace waits: reading it doesn't.
const WAIT_TO_OPEN: Duration = Duration::from_millis(if cfg!(test) { 200 } else { 2000 });

/// This program's turn to change pages in a workspace, until it is dropped: while an
/// operation runs, its journal is there, and to another copy of the app it would look
/// like one a crash left, to be finished under the first one's feet. It is a lock on
/// a file beside the journal, in the app's data folder; the system lets it go when
/// the program ends, however it ends. Reading a workspace never asks for it, nor
/// does saving a page, which looks at the page itself (fsops::put_over).
///
/// Taken once for an operation, by the functions the window calls (`*_journaled`,
/// `finish_journal_telling`, `set_aside_journal`, `trash::empty`,
/// `proposals::accept`), never inside another.
pub struct Turn {
    _held: Option<fs::File>,
}

fn turn_file(journal: &Path) -> PathBuf {
    journal.with_extension("lock")
}

/// Waits for this program's turn, `WAIT` at most (`InUse`).
pub fn turn(journal: &Path) -> Result<Turn, FsError> {
    turn_within(journal, WAIT)
}

fn turn_within(journal: &Path, wait: Duration) -> Result<Turn, FsError> {
    let file = turn_file(journal);
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let held = fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&file)?;
    let until = Instant::now() + wait;
    loop {
        match held.try_lock() {
            Ok(()) => return Ok(Turn { _held: Some(held) }),
            // A disk that knows no locks: as it was before there were any.
            Err(TryLockError::Error(_)) => return Ok(Turn { _held: None }),
            Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            Err(TryLockError::WouldBlock) => return Err(FsError::InUse),
        }
    }
}

/// How long a lock may be there though nobody has it: a program that is just being started
/// (by any part of this one) still holds the files that were open when it began, for up to
/// 50 ms on a busy Mac.
const PASSING: Duration = Duration::from_millis(250);

/// Whether another program has its turn now. Only looks, and holds nothing up.
fn is_in_use(journal: &Path) -> bool {
    let Ok(file) = fs::File::open(turn_file(journal)) else { return false };
    let until = Instant::now() + PASSING;
    while matches!(file.try_lock_shared(), Err(TryLockError::WouldBlock)) {
        if Instant::now() >= until {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    false
}

/// `turn` when there is a journal to keep.
fn turn_for(journal: Option<&Path>) -> Result<Option<Turn>, FsError> {
    journal.map(turn).transpose()
}

/// The moves are made: the pages' earlier versions follow (history.rs). Before
/// the journal goes, so after a crash in between finishing does it.
fn follow_with_history(root: &Path, moves: &[Move]) {
    history::follow(root, moves.iter().map(|mv| (mv.from_rel, mv.to_rel)), history::now());
}

// --- The journal (night run 2026-11-24; gap check 2026-11-17, item 2) ---------

/// What a page operation is about to do, written to the app's own data
/// folder (per workspace, as the recovery copies) before its first step and
/// removed after its last. A crash half way leaves it there, and so does a
/// failure half way that couldn't be put back (`FsError::HalfDone`); the next
/// time the workspace is opened, or on Try again, `finish_journal` finishes the
/// operation, so links are never left broken.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    version: u32,
    /// The workspace it was written for. Those written before 2026-12-22 don't say.
    #[serde(default)]
    root: Option<String>,
    /// The proposal it carries out, when the person accepted one (proposals.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proposal: Option<String>,
    moves: Vec<JournalMove>,
    writes: Vec<JournalWrite>,
}

/// Where the entry at `rel` is after `moves`.
pub fn place_after(rel: &str, moves: &[PageMove]) -> String {
    let path = spelled_key(rel);
    let moved = moves.iter().filter(|m| is_within(&path, &spelled_key(&m.from))).max_by_key(|m| m.from.split('/').count());
    match moved {
        Some(m) => std::iter::once(m.to.as_str()).chain(rel.split('/').skip(m.from.split('/').count())).collect::<Vec<_>>().join("/"),
        None => rel.to_owned(),
    }
}

/// Which accept a kept journal belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JournalOf {
    /// There is no journal.
    None,
    /// Another program is at an operation right now: what is there says nothing yet
    /// (`journal_left`).
    InUse,
    /// The accept of this proposal.
    Proposal(String),
    /// Another operation.
    Another,
    /// It is there and can't be read.
    Unknown,
}

/// `journal_of`, for a program that only looks: another one may be at an operation.
pub fn journal_left(file: &Path) -> JournalOf {
    if is_in_use(file) { JournalOf::InUse } else { journal_of(file) }
}

/// Whose the journal is. For whoever has the turn, or nothing to ask it for.
pub fn journal_of(file: &Path) -> JournalOf {
    #[derive(Deserialize)]
    struct Of {
        proposal: Option<String>,
    }
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if is_missing(&e) => return JournalOf::None,
        Err(_) => return JournalOf::Unknown,
    };
    match serde_json::from_slice::<Of>(&bytes) {
        Ok(Of { proposal: Some(id) }) => JournalOf::Proposal(id),
        Ok(Of { proposal: None }) => JournalOf::Another,
        Err(_) => JournalOf::Unknown,
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalMove {
    from: String,
    to: String,
    same_entry: bool,
    join: bool,
    /// A `same_entry` move's temp name, next to `from` (`Move::temp`).
    /// Journals written before 2026-12-01 have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    temp: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JournalWrite {
    /// The page's path after the moves.
    path: String,
    /// The version it replaces ("" for a file the operation makes).
    expected_hash: String,
    new_hash: String,
    text: String,
}

fn write_journal(file: &Path, root: &Path, moves: &[Move], writes: &[Write], proposal: Option<&str>) -> Result<(), FsError> {
    let journal = Journal {
        version: 1,
        root: Some(root.to_string_lossy().into_owned()),
        proposal: proposal.map(str::to_owned),
        moves: moves
            .iter()
            .map(|m| JournalMove {
                from: m.from_rel.to_owned(),
                to: m.to_rel.to_owned(),
                same_entry: m.same_entry,
                join: m.join,
                temp: m
                    .temp
                    .as_ref()
                    .and_then(|t| t.file_name())
                    .map(|name| name.to_string_lossy().into_owned()),
            })
            .collect(),
        writes: writes
            .iter()
            .map(|w| JournalWrite {
                path: w.after_rel.clone(),
                expected_hash: w.expected_hash.to_owned(),
                new_hash: fsops::hash_bytes(w.text.as_bytes()),
                text: w.text.to_owned(),
            })
            .collect(),
    };
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_vec(&journal).map_err(io::Error::other)?;
    // Never over a journal that is there (`run` refuses first).
    fsops::write_new_file(file, &json)
}

/// What `finish_journal` did, for a note to the person.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finished {
    /// Moves it made (those the crash left undone) and kept.
    pub moved: usize,
    /// Pages it wrote.
    pub written: usize,
    /// Pages it left as they are: changed since (by another program, gone,
    /// or now a link that leaves the workspace or leads nowhere), so its new
    /// text would replace something newer.
    pub skipped: Vec<String>,
    /// Pages it couldn't read or write (the disk refused), as (path, why):
    /// they haven't changed since, so the journal, which holds their new
    /// text, is kept, to try again.
    pub not_written: Vec<(String, String)>,
    /// A move it couldn't make (its place taken, its entry gone, or the
    /// disk refused): it changed nothing (but what `put_back` and
    /// `not_put_back` say), wrote nothing and kept the journal, to try again.
    pub stopped_at: Option<String>,
    /// Only looked at (`journal_status`), every move made: pages that don't
    /// hold their new text yet and that finishing would write (they still
    /// hold the version the operation was planned on, or, a new file, aren't
    /// there yet). Why an earlier try couldn't write them isn't on disk; a
    /// page it can't read is in `not_written`, with why.
    pub to_write: Vec<String>,
    /// The journal couldn't be read: nothing was done and it was kept.
    pub unreadable: Option<String>,
    /// The operation's moves and page writes, in all.
    pub moves: usize,
    pub writes: usize,
    /// Of those, the ones the crash had made: moves found made, pages found
    /// holding their new text.
    pub moved_before: usize,
    pub written_before: usize,
    /// No step was done when it looked, and the notebook is known to be as it
    /// was: every move still to do (or under its temp name, half made), and every
    /// page it would write read and holding the version it was planned on. A
    /// page changed since may have been edited over its new text, and one that
    /// can't be read may hold it, so then this is false. A move that can't be
    /// made isn't counted as made, but it may be one the crash made (its old
    /// name taken again since): false too.
    pub none_done: bool,
    /// When it stopped: moves it had made before one failed, put back
    /// (`from → to`).
    pub put_back: Vec<String>,
    /// When it stopped: moves it made and couldn't put back (`from → to`).
    pub not_put_back: Vec<String>,
    /// When it stopped: entries the crash had left under a temp name, put
    /// back under their old name (`from`), so they aren't hidden.
    pub back_under_old_name: Vec<String>,
    /// Entries still under the temp name a crash (or a step that failed)
    /// left them at, as (their old name, the temp name), both relative to
    /// the workspace: their old name is taken meanwhile, or the disk refused.
    /// They stay there, so finishing later puts them where the journal says.
    pub still_hidden: Vec<(String, String)>,
    /// The workspace can't be changed now (its format is newer than the
    /// app's, or its version file can't be read): nothing was done.
    pub not_writable: Option<FsError>,
    /// It was finished, but the journal couldn't be removed (why).
    pub not_removed: Option<String>,
    /// Only looked at (`journal_status`): nothing was changed.
    pub only_looked: bool,
    /// Another program is at a page operation right now (`turn`): this one looked
    /// at nothing and did nothing, and the journal, if it is still there, is that
    /// program's.
    pub in_use: bool,
    /// The journal is still there: page operations wait until it is finished
    /// or left unfinished (`set_aside_journal`).
    pub kept: bool,
}

/// What `set_aside_journal` did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftAside {
    /// Where the journal is kept now.
    pub kept_at: PathBuf,
    /// Entries a crash had left under a temp name, back under their old name.
    pub back_under_old_name: Vec<String>,
    /// Those whose old name is taken: (old name, the free `Name (2)` they
    /// are under now), relative to the workspace.
    pub back_under_new_name: Vec<(String, String)>,
    /// Those that couldn't be moved (the workspace can't be changed now, or
    /// the disk refused): (old name, temp name), relative to the workspace.
    pub still_hidden: Vec<(String, String)>,
}

/// Where the moves of the operation whose journal is `file` take `path` (a page or
/// a folder), for what is kept about the workspace outside it (place.rs). To be
/// asked before the journal is finished, which removes it.
pub fn journal_takes(file: &Path) -> impl Fn(&str) -> String {
    let mut moves = read_journal(file).ok().flatten().map(|journal| journal.moves).unwrap_or_default();
    moves.sort_by_key(|mv| std::cmp::Reverse(mv.from.len()));
    move |path: &str| {
        moves
            .iter()
            .find_map(|mv| {
                let rest = path.strip_prefix(mv.from.as_str())?;
                (rest.is_empty() || rest.starts_with('/')).then(|| format!("{}{rest}", mv.to))
            })
            .unwrap_or_else(|| path.to_owned())
    }
}

/// The moves of the operation whose journal is `file`, each from and to.
pub fn journal_pairs(file: &Path) -> Vec<(String, String)> {
    let journal = read_journal(file).ok().flatten();
    journal.map(|journal| journal.moves.into_iter().map(|mv| (mv.from, mv.to)).collect()).unwrap_or_default()
}

/// Finishes the operation `file` (a journal) records, if there is one: each
/// move the crash left undone is made (one already made is left; an entry a
/// crash left under its temp name goes on to its new name), each page still
/// holding the version it was planned on gets its new text (one that
/// already has it is left, one changed since is skipped and named, one the
/// disk refuses is named and keeps the journal), the
/// deleted pages' markers follow the moves, and the folders the moves left
/// empty go, as after any operation; then the journal goes. None when there
/// is no journal.
///
/// Nothing is done in a workspace that can't be changed now
/// (`version::ensure_writable`: it opens read-only). Every move is looked
/// at before any is made: when one can't be made, nothing is, nothing is
/// written and the journal is kept. A move that fails while being made puts
/// back the ones made before it. Either way, an entry still under its temp
/// name goes back under its old name, so it isn't hidden, or, when that is
/// taken, stays where it is and is named (`still_hidden`). `Finished` says
/// exactly what happened, and whether the journal is still there (`kept`).
#[cfg(test)]
pub fn finish_journal(root: &Path, file: &Path) -> Option<Finished> {
    finish_journal_telling(root, file, &mut |_, _| ())
}

/// `finish_journal`; `accepted` is told, before the journal goes, of a proposal
/// whose accept this finished, and of the pages it left as they are
/// (`Finished::skipped`).
///
/// Only a journal nobody is at: while another program's operation runs (`turn`), it is
/// waited for a little, and then left alone (`Finished::in_use`).
pub fn finish_journal_telling(root: &Path, file: &Path, accepted: &mut dyn FnMut(&str, &[String])) -> Option<Finished> {
    // (No journal, nothing to wait for.)
    if fs::symlink_metadata(file).is_err_and(|e| is_missing(&e)) {
        return None;
    }
    let Ok(_turn) = turn_within(file, WAIT_TO_OPEN) else {
        return Some(in_use());
    };
    let journal = match read_journal(file) {
        Ok(None) => return None,
        Ok(Some(journal)) => journal,
        Err(why) => return Some(unreadable_journal(why)),
    };
    if let Err(e) = Ignored::read(root) {
        return Some(rules_unknown(&journal, e));
    }
    let moves = journal_moves(root, &journal);
    let (states, mut finished) = look(root, &journal, &moves);
    // Each move's temp name, once it has one (one a journal written before
    // they were kept didn't name is picked when the move is made).
    let mut temps: Vec<Option<PathBuf>> = moves.iter().map(|mv| mv.temp.clone()).collect();
    if let Err(e) = version::ensure_writable(root) {
        finished.not_writable = Some(e);
        finished.still_hidden = hidden(&moves, &temps);
        finished.kept = true;
        return Some(finished);
    }

    // One that can't be made: nothing is made.
    if let Some(stopped_at) = first_blocked(&moves, &states) {
        finished.stopped_at = Some(stopped_at);
        unhide(root, &moves, &temps, &mut finished);
        finished.kept = true;
        return Some(finished);
    }

    // Each in turn; one that fails puts back those made before it.
    let mut made_dirs: Vec<PathBuf> = Vec::new();
    let mut made: Vec<(&Move, Option<PathBuf>)> = Vec::new();
    for (i, (mv, state)) in moves.iter().zip(&states).enumerate() {
        let step = match state {
            MoveState::Made | MoveState::Blocked(_) => continue,
            MoveState::Parked(temp) => fsops::rename_new(temp, &mv.to).map(|()| Some(temp.clone())),
            MoveState::ToDo => {
                if mv.same_entry && temps[i].is_none() {
                    temps[i] = free_temp_name(&mv.from, &[]).ok();
                }
                make_move(root, mv, temps[i].as_deref(), &mut made_dirs)
            }
        };
        match step {
            Ok(temp) => made.push((mv, temp)),
            Err(e) => {
                finished.stopped_at = Some(format!("{} → {}: {}", mv.from_rel, mv.to_rel, describe(&e)));
                for (mv, temp) in made.iter().rev() {
                    let what = format!("{} → {}", mv.from_rel, mv.to_rel);
                    match put_back(&mv.from, &mv.to, temp.as_deref()) {
                        Ok(()) => finished.put_back.push(what),
                        Err(_) => finished.not_put_back.push(what),
                    }
                }
                remove_made(&made_dirs);
                unhide(root, &moves, &temps, &mut finished);
                finished.kept = true;
                return Some(finished);
            }
        }
    }
    finished.moved = made.len();

    let mut done = Done::default();
    let _ = follow_markers(root, &moves, &mut done);
    look::asking_for_many(|| finish_writes(root, &journal, &mut finished));
    tidy_trash(root, &moves);
    remove_emptied_folders(root, &moves);
    follow_with_history(root, &moves);
    remove_stale_temp_files(root, &journal);
    // A page it couldn't write keeps the journal, which holds its new text.
    if finished.not_written.is_empty() {
        if let Some(id) = &journal.proposal {
            accepted(id, &finished.skipped);
        }
        match fs::remove_file(file) {
            Ok(()) => {}
            Err(e) if is_missing(&e) => {}
            Err(e) => finished.not_removed = Some(e.to_string()),
        }
    }
    finished.kept = fs::symlink_metadata(file).is_ok();
    Some(finished)
}

/// Writes the pages of a journal whose moves are made.
fn finish_writes(root: &Path, journal: &Journal, finished: &mut Finished) {
    for w in &journal.writes {
        match write_state(root, &root.join(&w.path), w) {
            WriteState::Done => {}
            WriteState::Planned(file, old) => match fsops::replace_unchanged(root, &file, &old, w.text.as_bytes()) {
                Ok(()) => finished.written += 1,
                // Changed in that moment, as one changed before.
                Err(FsError::Conflict { .. }) => finished.skipped.push(w.path.clone()),
                Err(e) => finished.not_written.push((w.path.clone(), describe(&e))),
            },
            WriteState::New => {
                let page = root.join(&w.path);
                // (A new page's folder may be new too.)
                let made = page.parent().map_or(Ok(Vec::new()), |dir| make_dirs(root, dir));
                match made.and_then(|_| fsops::write_new_shared_file(&page, w.text.as_bytes())) {
                    Ok(()) => finished.written += 1,
                    Err(e) => finished.not_written.push((w.path.clone(), describe(&e))),
                }
            }
            WriteState::Unreadable(why) => finished.not_written.push((w.path.clone(), why)),
            WriteState::Changed => finished.skipped.push(w.path.clone()),
        }
    }
}

/// Where one of a journal's page writes stands.
enum WriteState {
    /// The page holds its new text.
    Done,
    /// The page (this file) still holds the version the operation was
    /// planned on (these bytes): finishing writes it.
    Planned(PathBuf, Vec<u8>),
    /// A new file that isn't there yet: finishing makes it.
    New,
    /// The disk refused to read a page that is still a page in the
    /// workspace, or it is in a folder the app stays out of by now
    /// (ignored.rs), and isn't looked at: finishing tries again later.
    Unreadable(String),
    /// Changed since (by another program, gone, or now a link that leaves the
    /// workspace or leads nowhere; the review of night2-nits: such a link kept
    /// the journal for good): finishing leaves it as it is.
    Changed,
}

/// `path`: where `w`'s page is, `w.path` once the moves are made (`page_now`
/// before). Nothing is looked at there in a folder the app stays out of, or
/// behind a link in `.trash/`.
fn write_state(root: &Path, path: &Path, w: &JournalWrite) -> WriteState {
    let rel = rel_to(root, path);
    if let Some(rest) = rel.strip_prefix(TRASH_PREFIX) {
        if fs::symlink_metadata(path).is_ok() {
            match behind_no_link(root, &rel, Path::new(rest)) {
                Ok(_) if !fsops::is_link(path) => {}
                // A link by now, or behind one.
                Ok(_) | Err(FsError::InvalidPath { .. }) => return WriteState::Changed,
                Err(e) => return WriteState::Unreadable(describe(&e)),
            }
        }
    } else if rel != ROOT_ORDER_FILE
        && let Err(e @ FsError::Ignored { .. }) = ignored::ensure_visible(root, &rel)
    {
        return WriteState::Unreadable(describe(&e));
    }
    match page_bytes(root, path) {
        Ok(Some((_, now))) if fsops::hash_bytes(&now) == w.new_hash => WriteState::Done,
        Ok(Some((file, now))) if !w.expected_hash.is_empty() && fsops::hash_bytes(&now) == w.expected_hash => WriteState::Planned(file, now),
        Ok(None) if w.expected_hash.is_empty() => WriteState::New,
        Err(e @ FsError::Ignored { .. }) => WriteState::Unreadable(describe(&e)),
        Err(e) if fsops::page_file(root, path).is_ok() => WriteState::Unreadable(describe(&e)),
        _ => WriteState::Changed,
    }
}

/// What finishing the journal `file` would meet, changing nothing: whether
/// it can be read, whether the workspace can be changed now, the first move
/// that can't be made, how far the crash got, the entries waiting under
/// a temp name, and, its moves made, the pages still to write. None when there is no journal. For a page operation refused
/// because a journal is kept (`FsError::Unfinished`) when no note about it is
/// on screen, so the person sees what waits and can finish it or leave it.
pub fn journal_status(root: &Path, file: &Path) -> Option<Finished> {
    if is_in_use(file) {
        return Some(in_use());
    }
    let mut status = match read_journal(file) {
        Ok(None) => return None,
        Err(why) => unreadable_journal(why),
        Ok(Some(journal)) if let Err(e) = Ignored::read(root) => rules_unknown(&journal, e),
        Ok(Some(journal)) => {
            let moves = journal_moves(root, &journal);
            let (states, mut status) = look(root, &journal, &moves);
            let temps: Vec<Option<PathBuf>> = moves.iter().map(|mv| mv.temp.clone()).collect();
            status.not_writable = version::ensure_writable(root).err();
            status.stopped_at = first_blocked(&moves, &states);
            status.still_hidden = hidden(&moves, &temps);
            // The pages still to write, once the moves are made (before,
            // they aren't at the paths the journal names): a journal kept
            // because a page couldn't be written names it after a reload too.
            if states.iter().all(|s| matches!(s, MoveState::Made)) {
                for w in &journal.writes {
                    match write_state(root, &root.join(&w.path), w) {
                        WriteState::Planned(..) | WriteState::New => status.to_write.push(w.path.clone()),
                        WriteState::Unreadable(why) => status.not_written.push((w.path.clone(), why)),
                        WriteState::Done | WriteState::Changed => {}
                    }
                }
            }
            status
        }
    };
    status.only_looked = true;
    status.kept = true;
    Some(status)
}

/// A journal: None when there is none, Err(why) when it can't be read.
fn read_journal(file: &Path) -> Result<Option<Journal>, String> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|e| e.to_string())
}

/// What finishing says while `.notebookignore` can't be read (`e`): which
/// folders the app stays out of isn't known, so nothing the journal names is
/// looked at or changed, and it is kept.
fn rules_unknown(journal: &Journal, e: FsError) -> Finished {
    Finished {
        moves: journal.moves.len(),
        writes: journal.writes.len(),
        not_writable: Some(e),
        kept: true,
        ..Finished::default()
    }
}

/// Why the entry at `path`, which a journal's move names `rel`, isn't looked at
/// or changed: it is in a folder the app stays out of (its line may have been
/// written after the crash), or a link by now leads there or outside. None
/// when it can be.
fn journal_place(root: &Path, rel: &str, path: &Path) -> Option<String> {
    let check = || -> Result<(), FsError> {
        if rel.starts_with(TRASH_PREFIX) {
            trash_entry_path(root, rel)?;
        } else if rel != ROOT_ORDER_FILE {
            ignored::ensure_visible(root, rel)?;
            ignored::ensure_movable(root, rel, path)?;
        }
        // (A folder that isn't there says so by itself.)
        match entry_inside(root, path)? {
            Some(there) => ignored::ensure_own_page_is_a_file(root, rel, there.is_dir()),
            None => Ok(()),
        }
    };
    check().err().map(|e| describe(&e))
}

/// What finishing says of a journal it can't read: nothing was done, and
/// the journal is kept.
fn in_use() -> Finished {
    Finished { in_use: true, only_looked: true, kept: true, ..Finished::default() }
}

fn unreadable_journal(why: String) -> Finished {
    Finished {
        unreadable: Some(why),
        kept: true,
        ..Finished::default()
    }
}

/// A journal's moves, as `apply` takes them. A temp name is only ever one the
/// app gives, next to the move's entry.
fn journal_moves<'j>(root: &Path, journal: &'j Journal) -> Vec<Move<'j>> {
    journal
        .moves
        .iter()
        .map(|m| {
            let from = root.join(&m.from);
            let temp = m
                .temp
                .as_deref()
                .filter(|name| is_temp_name(name))
                .and_then(|name| from.parent().map(|dir| dir.join(name)));
            Move {
                from_rel: &m.from,
                to_rel: &m.to,
                from,
                to: root.join(&m.to),
                from_key: path_key(&m.from),
                to_key: path_key(&m.to),
                from_spelled: spelled_key(&m.from),
                same_entry: m.same_entry,
                temp,
                join: m.join,
            }
        })
        .collect()
}

/// Where each of a journal's moves stands, and how far the crash got
/// (`Finished`'s counts), changing nothing. Each write's page is looked at where
/// it is now: an undo can put a page back with its new text, when its old one
/// couldn't be written (review of 2026-12-22).
fn look(root: &Path, journal: &Journal, moves: &[Move]) -> (Vec<MoveState>, Finished) {
    let states: Vec<MoveState> = moves.iter().map(|mv| move_state(root, mv)).collect();
    let writes: Vec<WriteState> = journal
        .writes
        .iter()
        .map(|w| write_state(root, &page_now(root, &w.path, moves, &states), w))
        .collect();
    let finished = Finished {
        moves: moves.len(),
        writes: writes.len(),
        moved_before: states.iter().filter(|s| matches!(s, MoveState::Made)).count(),
        written_before: writes.iter().filter(|w| matches!(w, WriteState::Done)).count(),
        none_done: states.iter().all(|s| matches!(s, MoveState::ToDo | MoveState::Parked(_)))
            && writes.iter().all(|w| matches!(w, WriteState::Planned(..) | WriteState::New)),
        ..Finished::default()
    };
    (states, finished)
}

/// Gives the workspace at `root` its own copy, at `file`, of a record kept for
/// it under another path (a drive that came back under another name, a renamed
/// folder, a copy of the notebook), when it has none (review of 2026-12-22,
/// finding 2). Records are named by the folder's path, so what tells is the
/// content: the folder holds that very operation half done (`half_done_here`).
/// The folder it was made for keeps its own while it is there. Once it is gone,
/// the record goes on under a name that is no folder's (`….elsewhere.json`): when
/// a folder comes back at that path, only its content can say that it is half
/// done, for the operation may be finished, undone or followed by others by then.
/// One left unfinished here isn't taken again.
pub fn find_moved_journal(root: &Path, file: &Path) {
    let (Some(dir), Some(key)) = (file.parent(), file.file_stem()) else {
        return;
    };
    let left_here = format!("{}.left-", key.to_string_lossy());
    let kept: Vec<(String, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flat_map(|read| read.flatten())
        .map(|entry| (entry.file_name().to_string_lossy().into_owned(), entry.path()))
        .filter(|(name, _)| name.ends_with(".json"))
        .collect();
    if kept.iter().any(|(_, path)| path == file) {
        return;
    }
    let bytes_of = |path: &Path| fs::read(path).ok();
    let left: Vec<Vec<u8>> = kept.iter().filter(|(name, _)| name.starts_with(&left_here)).filter_map(|(_, path)| bytes_of(path)).collect();
    // (Nor one another program is at.)
    for (_, path) in kept.iter().filter(|(name, path)| !name.contains(".left-") && !is_in_use(path)) {
        let Some(bytes) = bytes_of(path).filter(|bytes| !left.contains(bytes)) else {
            continue;
        };
        let Ok(journal) = serde_json::from_slice::<Journal>(&bytes) else {
            continue;
        };
        if half_done_here(root, &journal) {
            let taken = fsops::write_new_file(file, &bytes).is_ok();
            if taken && !journal.root.is_some_and(|made_for| Path::new(&made_for).is_dir()) {
                let _ = fs::rename(path, dir.join(format!("{}.elsewhere.json", &fsops::hash_bytes(&bytes)[..32])));
            }
            return;
        }
    }
}

/// Whether the workspace holds the operation `journal` records half done, by
/// its content: every move made or to do, every page it writes read and holding
/// its old or its new text (one that isn't is no proof), some step done and
/// some not.
fn half_done_here(root: &Path, journal: &Journal) -> bool {
    let moves = journal_moves(root, journal);
    let states: Vec<MoveState> = moves.iter().map(|mv| move_state(root, mv)).collect();
    let writes: Vec<WriteState> = journal
        .writes
        .iter()
        .map(|w| write_state(root, &page_now(root, &w.path, &moves, &states), w))
        .collect();
    let known = states.iter().all(|s| !matches!(s, MoveState::Blocked(_)))
        && writes.iter().all(|w| matches!(w, WriteState::Done | WriteState::Planned(..) | WriteState::New))
        && writes.iter().any(|w| matches!(w, WriteState::Done | WriteState::Planned(..)));
    let made = states.iter().filter(|s| matches!(s, MoveState::Made)).count() + writes.iter().filter(|w| matches!(w, WriteState::Done)).count();
    let half_made = states.iter().any(|s| matches!(s, MoveState::Parked(_)));
    known && (half_made || made > 0 && made < states.len() + writes.len())
}

/// Where the page the moves put (or would put) at `rel` is now: there, or, its
/// move not made, where that takes it from.
fn page_now(root: &Path, rel: &str, moves: &[Move], states: &[MoveState]) -> PathBuf {
    let key = path_key(rel);
    let moved = moves
        .iter()
        .zip(states)
        .filter(|(mv, _)| is_within(&key, &mv.to_key))
        .max_by_key(|(mv, _)| mv.to_key.len());
    let (entry, above) = match moved {
        Some((mv, MoveState::ToDo)) => (&mv.from, mv.to_key.len()),
        Some((mv, MoveState::Parked(temp))) => (temp, mv.to_key.len()),
        _ => return root.join(rel),
    };
    rel.split('/').skip(above).fold(entry.clone(), |path, segment| path.join(segment))
}

/// The first move that can't be made, as the note says it.
fn first_blocked(moves: &[Move], states: &[MoveState]) -> Option<String> {
    moves.iter().zip(states).find_map(|(mv, state)| match state {
        MoveState::Blocked(why) => Some(format!("{} → {}: {why}", mv.from_rel, mv.to_rel)),
        _ => None,
    })
}

/// The entries under their temp name now, as (old name, temp name),
/// relative to the workspace.
fn hidden(moves: &[Move], temps: &[Option<PathBuf>]) -> Vec<(String, String)> {
    moves
        .iter()
        .zip(temps)
        .filter_map(|(mv, temp)| {
            let temp = temp.as_ref().filter(|temp| fs::symlink_metadata(temp).is_ok())?;
            Some((mv.from_rel.to_owned(), next_to(mv.from_rel, temp)))
        })
        .collect()
}

/// Path `entry` (next to `rel`'s entry) relative to the workspace.
fn next_to(rel: &str, entry: &Path) -> String {
    let name = entry.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match rel.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/{name}"),
        None => name,
    }
}

/// When finishing stops: each entry under its temp name goes back under its
/// old name, so it isn't hidden (`back_under_old_name`). One whose old name
/// is taken meanwhile (or that the disk won't move) stays where it is and is
/// named (`still_hidden`): finishing later puts it where the journal says
/// once its name is free, which it couldn't if it were under another name.
fn unhide(root: &Path, moves: &[Move], temps: &[Option<PathBuf>], finished: &mut Finished) {
    for (mv, temp) in moves.iter().zip(temps) {
        let Some(temp) = temp.as_ref().filter(|temp| fs::symlink_metadata(temp).is_ok()) else {
            continue;
        };
        // In a folder the app stays out of by now: named, not touched.
        let ours = journal_place(root, mv.from_rel, &mv.from).is_none();
        if ours && fsops::rename_new(temp, &mv.from).is_ok() {
            finished.back_under_old_name.push(mv.from_rel.to_owned());
        } else {
            finished.still_hidden.push((mv.from_rel.to_owned(), next_to(mv.from_rel, temp)));
        }
    }
}

/// Where a journal's move stands when it is finished.
enum MoveState {
    /// The crash came after it.
    Made,
    /// The crash came before it.
    ToDo,
    /// The crash came between the two renames of a rename through a temp
    /// name: the entry is at this temp name.
    Parked(PathBuf),
    /// It can't be made, and why.
    Blocked(String),
}

fn move_state(root: &Path, mv: &Move) -> MoveState {
    // Before anything at either place is looked at.
    if let Some(why) = journal_place(root, mv.from_rel, &mv.from).or_else(|| journal_place(root, mv.to_rel, &mv.to)) {
        return MoveState::Blocked(why);
    }
    let there = |path: &Path| fs::symlink_metadata(path).is_ok();
    if mv.same_entry {
        if let Some(temp) = mv.temp.as_ref().filter(|temp| there(temp)) {
            // Its own place is free (on the Mac's disk, `from` is `to`).
            return if there(&mv.to) || there(&mv.from) {
                MoveState::Blocked("its temp name and its name are both taken".into())
            } else {
                MoveState::Parked(temp.clone())
            };
        }
        // A rename in letter case or Unicode form only: made once the
        // folder's listing spells it the new way.
        let spelled_new = mv.to.parent().and_then(|dir| fs::read_dir(dir).ok()).is_some_and(|read| {
            read.flatten().any(|entry| Some(entry.file_name().as_os_str()) == mv.to.file_name())
        });
        return if spelled_new {
            MoveState::Made
        } else if there(&mv.from) {
            MoveState::ToDo
        } else {
            MoveState::Blocked("neither is there".into())
        };
    }
    match (there(&mv.from), there(&mv.to)) {
        (false, true) => MoveState::Made,
        (true, false) => MoveState::ToDo,
        (true, true) => MoveState::Blocked("both are there".into()),
        (false, false) => MoveState::Blocked("neither is there".into()),
    }
}

/// Makes move `mv`, as `apply` does; the temp name it went through, if any.
/// A `same_entry` move goes through `temp`.
fn make_move(root: &Path, mv: &Move, temp: Option<&Path>, made_dirs: &mut Vec<PathBuf>) -> Result<Option<PathBuf>, FsError> {
    let dir = mv.to.parent().ok_or_else(|| invalid("no parent folder"))?;
    made_dirs.extend(make_dirs(root, dir)?);
    if mv.same_entry {
        let temp = temp.ok_or_else(|| invalid("no free temp name"))?;
        rename_through_temp(&mv.from, &mv.to, temp)?;
        Ok(Some(temp.to_path_buf()))
    } else {
        fsops::rename_new(&mv.from, &mv.to)?;
        Ok(None)
    }
}

/// An error as the note says it.
fn describe(e: &FsError) -> String {
    match e {
        FsError::Io { message } | FsError::InvalidPath { message } => message.clone(),
        FsError::Ignored { path, folder: false } => format!("the app stays out of “{path}” (.notebookignore)"),
        FsError::Ignored { path, folder: true } => format!("the app stays out of “{path}”, or of something in it (.notebookignore)"),
        FsError::Busy { .. } => "another program is writing it".into(),
        other => format!("{other:?}"),
    }
}

/// A temp name the app gives (`.notebook-*.tmp`), and nothing else: a
/// journal's temp name is only ever looked for next to its entry.
fn is_temp_name(name: &str) -> bool {
    name.starts_with(".notebook-") && name.ends_with(".tmp") && !name.contains(['/', '\\']) && name != ".notebook-.tmp"
}

/// Leaves the operation journal `file` records unfinished, at the person's
/// word: it is renamed to `<name>.left-<seconds since 1970>.json` next to
/// it, never over a file that is there, so it is never lost and page
/// operations run again. Its pages stay as they are, but for an entry still
/// under the temp name a crash left it at: nothing will finish it now, so it
/// comes out under its old name, or under the first free `Name (2)`,
/// `Name (3)`, … next to it when that is taken (FORMAT "File names"), where
/// the person sees it and nothing takes it for a temp file. In a workspace
/// that can't be changed now it stays there and is named. What it did; None
/// when there is no journal.
pub fn set_aside_journal(root: &Path, file: &Path) -> Result<Option<LeftAside>, FsError> {
    let _turn = turn_within(file, WAIT_TO_OPEN)?;
    // Its moves, when it can be read: only for the entries under a temp name.
    let journal = read_journal(file).ok().flatten();
    let Some(kept_at) = set_journal_aside(file)? else {
        return Ok(None);
    };
    let mut left = LeftAside {
        kept_at,
        back_under_old_name: Vec::new(),
        back_under_new_name: Vec::new(),
        still_hidden: Vec::new(),
    };
    let Some(journal) = journal else {
        return Ok(Some(left));
    };
    let moves = journal_moves(root, &journal);
    let can_change = version::ensure_writable(root).is_ok();
    for mv in &moves {
        let Some(temp) = mv.temp.as_ref().filter(|temp| fs::symlink_metadata(temp).is_ok()) else {
            continue;
        };
        // Not in a folder the app stays out of either (ignored.rs).
        let writable = can_change && journal_place(root, mv.from_rel, &mv.from).is_none();
        if writable && fsops::rename_new(temp, &mv.from).is_ok() {
            left.back_under_old_name.push(mv.from_rel.to_owned());
            continue;
        }
        let free = if writable { free_numbered_name(root, &mv.from, temp.is_dir()) } else { None };
        match free {
            Some(free) if fsops::rename_new(temp, &free).is_ok() => {
                left.back_under_new_name.push((mv.from_rel.to_owned(), next_to(mv.from_rel, &free)));
            }
            _ => left.still_hidden.push((mv.from_rel.to_owned(), next_to(mv.from_rel, temp))),
        }
    }
    // What had moved stays where it is, and what couldn't have its old name has
    // another: their earlier versions go along (history.rs).
    let made = moves.iter().filter(|mv| matches!(move_state(root, mv), MoveState::Made)).map(|mv| (mv.from_rel, mv.to_rel));
    let renamed = left.back_under_new_name.iter().map(|(from, to)| (from.as_str(), to.as_str()));
    history::follow(root, made.chain(renamed), history::now());
    Ok(Some(left))
}

/// The first free `Name (2)`, `Name (3)`, … next to `entry` (a page keeps
/// its extension: `Notes (2).md`), as FORMAT "File names" says a name is
/// taken: by any page or folder there, after NFC, ignoring letter case,
/// `.md` left out.
fn free_numbered_name(root: &Path, entry: &Path, is_dir: bool) -> Option<PathBuf> {
    let dir = entry.parent()?;
    let name = entry.file_name()?.to_str()?;
    let taken: std::collections::HashSet<String> = listing(root, dir)
        .ok()?
        .iter()
        .map(|e| entry_name_key(&e.name, e.is_dir))
        .collect();
    let (stem, extension) = if is_dir { (name, "") } else { names::split_extension(name) };
    (2..=1000)
        .map(|n| format!("{stem} ({n}){extension}"))
        .find(|candidate| !taken.contains(&entry_name_key(candidate, is_dir)))
        .map(|candidate| dir.join(candidate))
}

fn set_journal_aside(file: &Path) -> Result<Option<PathBuf>, FsError> {
    match fs::symlink_metadata(file) {
        Ok(_) => {}
        Err(e) if is_missing(&e) => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let dir = file.parent().ok_or_else(|| invalid("no parent folder"))?;
    let stem = file
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    for n in 1..=1000 {
        let name = if n == 1 {
            format!("{stem}.left-{secs}.json")
        } else {
            format!("{stem}.left-{secs}-{n}.json")
        };
        let to = dir.join(name);
        if fs::symlink_metadata(&to).is_ok() {
            continue;
        }
        fsops::rename_new(file, &to)?;
        fsops::sync_dir(dir);
        return Ok(Some(to));
    }
    Err(invalid("no free name to set the journal aside"))
}

/// Removes the temp files a crash in the middle of the journal's own writes
/// left next to a page (`.notebook-*.tmp`, FORMAT "Workspace"), in the
/// folders it wrote into: only a file that holds a text of the journal's, as much
/// of it as was written (nothing, when it stopped right after making the file), or
/// the version a page of it held before, which came out when the two changed
/// places, while that page holds its new text. Anything else with such a name stays:
/// a rename through a temp name (a letter-case rename) parks the page itself
/// under one, and a crash right then leaves the person's page there.
fn remove_stale_temp_files(root: &Path, journal: &Journal) {
    let mut dirs: Vec<PathBuf> = journal
        .writes
        .iter()
        // (Behind a link in `.trash/`: nothing of the app's is there.)
        .filter(|w| !w.path.starts_with(TRASH_PREFIX) || trash_entry_path(root, &w.path).is_ok())
        .filter_map(|w| root.join(&w.path).parent().map(Path::to_path_buf))
        .collect();
    dirs.sort();
    dirs.dedup();
    // None in a folder the app stays out of, or behind a link to one.
    dirs.retain(|dir| fsops::ensure_inside(root, dir).is_ok() && !is_ignored(root, dir).unwrap_or(true));
    for dir in dirs {
        let Ok(read) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = name.starts_with(".notebook-") && name.ends_with(".tmp");
            if !ours || !entry.file_type().is_ok_and(|k| k.is_file()) {
                continue;
            }
            let Ok(bytes) = fs::read(entry.path()) else {
                continue;
            };
            let came_out = |w: &JournalWrite| {
                fsops::hash_bytes(&bytes) == w.expected_hash && matches!(write_state(root, &root.join(&w.path), w), WriteState::Done)
            };
            if journal.writes.iter().any(|w| w.text.as_bytes().starts_with(&bytes) || came_out(w)) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

/// Writes the journal of an operation and does nothing of it, as a crash
/// right after the journal was written would leave it (tests).
#[cfg(test)]
pub(crate) fn journal_only(root: &Path, journal: &Path, moves: &[PageMove], writes: &[PageWrite]) {
    let (planned, planned_writes) = plan(root, moves, writes, Sources::Workspace).unwrap();
    write_journal(journal, root, &planned, &planned_writes, None).unwrap();
}

/// Test-only fail points: `after` makes `apply` stop after its `n`th step as
/// a crash would (no undo, the journal stays); `inside_rename` makes the
/// `n`th rename through a temp name stop between its two renames. `after(None)`
/// clears both.
#[cfg(test)]
pub(crate) mod crash {
    use std::cell::Cell;
    thread_local! {
        static AFTER: Cell<Option<usize>> = const { Cell::new(None) };
        static STEPS: Cell<usize> = const { Cell::new(0) };
        static HAPPENED: Cell<bool> = const { Cell::new(false) };
        static INSIDE_RENAME: Cell<Option<usize>> = const { Cell::new(None) };
        static RENAMES: Cell<usize> = const { Cell::new(0) };
    }
    pub fn after(n: Option<usize>) {
        AFTER.with(|a| a.set(n));
        STEPS.with(|s| s.set(0));
        HAPPENED.with(|h| h.set(false));
        INSIDE_RENAME.with(|a| a.set(None));
        RENAMES.with(|s| s.set(0));
    }
    pub fn inside_rename(n: usize) {
        after(None);
        INSIDE_RENAME.with(|a| a.set(Some(n)));
    }
    /// Counts a rename through a temp name, half made; true when the crash
    /// comes now.
    pub fn half_renamed() -> bool {
        let n = RENAMES.with(|s| {
            s.set(s.get() + 1);
            s.get()
        });
        let now = INSIDE_RENAME.with(Cell::get) == Some(n);
        if now {
            HAPPENED.with(|h| h.set(true));
        }
        now
    }
    pub fn happened() -> bool {
        HAPPENED.with(Cell::get)
    }
    /// Counts a step; true when the crash comes now.
    pub fn step() -> bool {
        let n = STEPS.with(|s| {
            s.set(s.get() + 1);
            s.get()
        });
        let now = AFTER.with(Cell::get) == Some(n);
        if now {
            HAPPENED.with(|h| h.set(true));
        }
        now
    }
}

/// Every check of an operation, before anything changes: the paths, how
/// the moves relate, the sources, the targets, and the version of every
/// page that is written.
fn plan<'a>(
    root: &Path,
    moves: &'a [PageMove],
    writes: &'a [PageWrite],
    sources: Sources,
) -> Result<(Vec<Move<'a>>, Vec<Write<'a>>), FsError> {
    let mut planned = Vec::with_capacity(moves.len());
    for m in moves {
        let in_one_folder = || {
            let (mut from, mut to) = (spelled_key(&m.from), spelled_key(&m.to));
            from.pop();
            to.pop();
            from == to
        };
        if m.join && (m.from.starts_with(TRASH_PREFIX) || !in_one_folder()) {
            return Err(invalid(format!(
                "{:?} can only join a page next to it in the workspace",
                m.from
            )));
        }
        let (from, to) = match sources {
            Sources::Workspace if m.from.starts_with(TRASH_PREFIX) => {
                // An entry following the page it was under: inside its own
                // deleted folder, never anywhere else.
                let event = deleted_event(&m.from);
                if event.is_none() || event != deleted_event(&m.to) {
                    return Err(invalid(format!(
                        "{:?} can only move inside its own deleted folder in {TRASH_DIR}/",
                        m.from
                    )));
                }
                (trash_entry_path(root, &m.from)?, trash_entry_path(root, &m.to)?)
            }
            Sources::Workspace => (
                fsops::resolve_movable_path(root, &m.from)?,
                fsops::resolve_movable_path(root, &m.to)?,
            ),
            Sources::Trash => (
                trash_entry_path(root, &m.from)?,
                fsops::resolve_movable_path(root, &m.to)?,
            ),
        };
        planned.push(Move {
            from_rel: &m.from,
            to_rel: &m.to,
            from,
            to,
            from_key: path_key(&m.from),
            to_key: path_key(&m.to),
            from_spelled: spelled_key(&m.from),
            same_entry: false,
            temp: None,
            join: m.join,
        });
    }
    check_relations(&planned)?;

    let mut checked = Vec::with_capacity(writes.len());
    for w in writes {
        let before = write_path(root, &w.path, sources, &planned)?;
        let after_rel = map_path(&w.path, &planned);
        let after = write_path(root, &after_rel, Sources::Workspace, &[])?;
        checked.push((before, w, after_rel, after));
    }

    let mut found = Vec::with_capacity(planned.len());
    for mv in &planned {
        let meta = entry_inside(root, &mv.from)?.ok_or_else(|| not_found(mv.from_rel))?;
        for rel in [mv.from_rel, mv.to_rel].into_iter().filter(|rel| !rel.starts_with(TRASH_PREFIX)) {
            ignored::ensure_own_page_is_a_file(root, rel, meta.is_dir())?;
        }
        found.push(meta);
    }
    let mut temps: Vec<PathBuf> = Vec::new();
    for (mv, own) in planned.iter_mut().zip(&found) {
        check_target(root, mv, own, &found, sources == Sources::Trash)?;
        check_links(mv, own)?;
        if mv.same_entry {
            let temp = free_temp_name(&mv.from, &temps)?;
            temps.push(temp.clone());
            mv.temp = Some(temp);
        }
    }

    let mut planned_writes = Vec::with_capacity(checked.len());
    for (before, w, after_rel, after) in checked {
        check_version(root, &before, &w.expected_hash)?;
        planned_writes.push(Write {
            after_rel,
            after,
            text: &w.text,
            expected_hash: &w.expected_hash,
        });
    }
    Ok((planned, planned_writes))
}

/// `.trash/`, as paths into it start.
pub(crate) const TRASH_PREFIX: &str = ".trash/";

/// The folder of the `deleted` event `rel` is inside (not the folder
/// itself), as spelled: `.trash/<event>/<rest>`, `<event>` named as the app
/// names a delete's folder. None for anything else.
fn deleted_event(rel: &str) -> Option<&str> {
    let (event, inside) = rel.strip_prefix(TRASH_PREFIX)?.split_once('/')?;
    (!inside.is_empty() && event_kind(event) == Some(TrashEventKind::Deleted)).then_some(event)
}

/// A page `read_pages` read, or why it couldn't.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum PageRead {
    Page(PageContent),
    Failed { error: FsError },
}

/// How many pages `read_pages` reads at a time: a page iCloud Drive hasn't
/// downloaded takes a second or more each.
const READERS: usize = 8;

/// Reads `rels`, pages in the workspace (as `fsops::read_page` reads one) and in
/// `.trash/` (`read_trash_page`): what a page operation plans on, in one call
/// whatever the number of pages. Always from the disk, never from anything kept
/// of an earlier read: a page another program changed a moment ago is read as it
/// is now. One that can't be read says why and stops none of the others.
pub fn read_pages(root: &Path, rels: &[String]) -> Vec<PageRead> {
    let read = |rel: &String| {
        let read = if rel.starts_with(TRASH_PREFIX) { read_trash_page(root, rel) } else { fsops::read_page(root, rel) };
        read.map_or_else(|error| PageRead::Failed { error }, PageRead::Page)
    };
    let each = rels.len().div_ceil(READERS).max(1);
    std::thread::scope(|scope| {
        let parts: Vec<_> = rels.chunks(each).map(|part| scope.spawn(move || part.iter().map(read).collect::<Vec<_>>())).collect();
        parts.into_iter().flat_map(|part| part.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))).collect()
    })
}

/// Reads a page in `.trash/` (any event, or of unknown origin), as
/// `fsops::read_page` reads one in the workspace: `rel` is `.trash/<rest>`,
/// `<rest>` a page path with nothing hidden in it. For a restore under a
/// free name (FORMAT v0.5 "Trash"), whose page gets `title:` and updated
/// links. A read-only workspace is read too.
pub fn read_trash_page(root: &Path, rel: &str) -> Result<PageContent, FsError> {
    fsops::page_content(&trash_page_path(root, rel)?)
}

/// An entry in `.trash/` as a restore names it: `.trash/<rest>`, `<rest>`
/// a path with no empty or hidden segment (so not `.trash` itself, nothing
/// hidden inside it, no `..`). Refused when `.trash` or a folder on the way is
/// a link: a deleted folder can hold a link to a folder of the notebook, or to
/// one the app stays out of, and what is there was never deleted. The entry
/// itself may be a link: it moves as itself.
fn trash_entry_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let rest = rel
        .strip_prefix(TRASH_PREFIX)
        .ok_or_else(|| invalid(format!("not in {TRASH_DIR}/: {rel:?}")))?;
    behind_no_link(root, rel, &fsops::checked_segments(rest)?)
}

/// `.trash/<below>` (`rel`, for the message), refused when `.trash` or a folder
/// on the way is a link.
fn behind_no_link(root: &Path, rel: &str, below: &Path) -> Result<PathBuf, FsError> {
    check_trash_folder(root)?;
    let mut path = root.join(TRASH_DIR);
    for part in below {
        if fsops::is_link(&path) {
            return Err(through_link(rel));
        }
        path.push(part);
    }
    Ok(path)
}

/// `trash_entry_path` for a page that is read or written there: never one that
/// is a link itself.
fn trash_page_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let path = trash_entry_path(root, rel)?;
    fsops::check_page_path(rel.strip_prefix(TRASH_PREFIX).unwrap_or(rel))?;
    if fsops::is_link(&path) {
        return Err(through_link(rel));
    }
    Ok(path)
}

fn through_link(rel: &str) -> FsError {
    invalid(format!("{rel:?} is, or is behind, a shortcut: nothing in {TRASH_DIR}/ is read or taken through one"))
}

/// Refuses moves that can't be carried out one after another as planned:
/// an entry moved twice (or with a folder it is in), two entries moved to
/// one place, a folder moved into itself, an entry moved into a folder that
/// moves too (it would end up somewhere else than planned).
fn check_relations(moves: &[Move]) -> Result<(), FsError> {
    for (i, a) in moves.iter().enumerate() {
        if a.to_key.len() > a.from_key.len() && is_within(&a.to_key, &a.from_key) {
            return Err(invalid(format!(
                "{:?} can't move into itself ({:?})",
                a.from_rel, a.to_rel
            )));
        }
        for b in &moves[i + 1..] {
            if is_within(&a.from_key, &b.from_key) || is_within(&b.from_key, &a.from_key) {
                return Err(invalid(format!(
                    "{:?} and {:?} can't both move",
                    a.from_rel, b.from_rel
                )));
            }
            if is_within(&a.to_key, &b.from_key) || is_within(&b.to_key, &a.from_key) {
                return Err(invalid(format!(
                    "{:?} and {:?} can't move into what moves",
                    a.from_rel, b.from_rel
                )));
            }
            if a.to_key == b.to_key {
                return Err(invalid(format!(
                    "{:?} and {:?} can't both move to {:?}",
                    a.from_rel, b.from_rel, b.to_rel
                )));
            }
        }
    }
    Ok(())
}

/// A write's path: a page in the workspace, or `.notebook-root.md` at its
/// root; in a restore (`sources` is the trash), also a page inside one of
/// the entries that come back from `.trash/` (`moves`); in a move, also a
/// page in a `deleted` folder of `.trash/`.
fn write_path(root: &Path, rel: &str, sources: Sources, moves: &[Move]) -> Result<PathBuf, FsError> {
    if rel == ROOT_ORDER_FILE {
        return Ok(root.join(ROOT_ORDER_FILE));
    }
    if rel.starts_with(TRASH_PREFIX) {
        let allowed = match sources {
            // As map_path matches it: one that doesn't come back stays refused.
            Sources::Trash => {
                let spelled = spelled_key(rel);
                moves.iter().any(|mv| is_within(&spelled, &mv.from_spelled))
            }
            Sources::Workspace => deleted_event(rel).is_some(),
        };
        if allowed {
            return trash_page_path(root, rel);
        }
    }
    fsops::resolve_page_path(root, rel)
}

/// Where the moves put workspace-relative path `rel`: the move whose `from`
/// is `rel` or a folder above it (the most specific one) has that part
/// replaced by its `to`; the rest keeps its own spelling. Paths are matched
/// as spelled (`spelled_key`): letter case counts.
fn map_path(rel: &str, moves: &[Move]) -> String {
    let spelled = spelled_key(rel);
    let Some(mv) = moves
        .iter()
        .filter(|mv| is_within(&spelled, &mv.from_spelled))
        .max_by_key(|mv| mv.from_spelled.len())
    else {
        return rel.to_owned();
    };
    let mut after = mv.to_rel.to_owned();
    for segment in rel.split('/').skip(mv.from_spelled.len()) {
        after.push('/');
        after.push_str(segment);
    }
    after
}

/// `.trash/` must be a folder of the workspace's own, no link to one, for
/// anything to come back from it. A missing one has nothing in it.
fn check_trash_folder(root: &Path) -> Result<(), FsError> {
    let trash = root.join(TRASH_DIR);
    match fs::symlink_metadata(&trash) {
        Err(e) if is_missing(&e) => return Ok(()),
        Err(e) => return Err(e.into()),
        Ok(_) => {}
    }
    if !trash.is_dir() || !fsops::is_inside(root, &trash).unwrap_or(false) {
        return Err(invalid(format!(
            "{TRASH_DIR}/ is not a folder in the workspace"
        )));
    }
    fsops::ensure_inside(root, &trash)?;
    fsops::ensure_trash_is_no_link(root)
}

/// The entry at `path` itself (a link counts as itself), after checking
/// that the folder it is in is inside the workspace once links are
/// resolved. None when it isn't there.
fn entry_inside(root: &Path, path: &Path) -> Result<Option<fs::Metadata>, FsError> {
    let parent = path.parent().unwrap_or(root);
    match fs::canonicalize(parent) {
        Ok(_) => fsops::ensure_inside(root, parent)?,
        Err(e) if is_missing(&e) => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if is_missing(&e) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Checks where a move goes: inside the workspace, never onto an entry
/// that is there (other than `from` itself, for a rename in letter case or
/// Unicode form on a disk that ignores those), never onto a name another
/// entry in that folder has, never into a missing folder whose name another
/// folder has (`check_new_folder`). `own` is the entry that moves, `sources`
/// every entry the operation moves: their names don't count as taken, so a
/// page and its folder can be renamed in letter case together. Nor does the
/// name of a file that isn't a page (FORMAT "File names": "another page or
/// folder"), unless something comes back from `.trash/` (FORMAT "Trash": "a
/// page, a folder or a file"). In a restore
/// (`pairs`), a page and a folder of one name are a pair, not a clash: a
/// page comes back next to a folder of its name that has no page (its
/// subpages came back first), a folder next to a page that has none
/// (FORMAT v0.5 "Trash"); nothing is merged. A folder that joins a page
/// (`PageMove::join`) is the same pair, and that page must be there.
fn check_target(
    root: &Path,
    mv: &mut Move,
    own: &fs::Metadata,
    sources: &[fs::Metadata],
    pairs: bool,
) -> Result<(), FsError> {
    if mv.join && !own.is_dir() {
        return Err(invalid(format!("{:?} is no folder to join a page", mv.from_rel)));
    }
    let dir = mv
        .to
        .parent()
        .ok_or_else(|| invalid("no parent folder"))?;
    let existing = deepest_existing(dir);
    fsops::ensure_inside(root, existing)?;
    if !existing.is_dir() {
        return Err(file_in_the_way(mv.to_rel));
    }
    if existing != dir {
        // The folder is made by the move, so nothing in it is taken; its
        // own name may be.
        return check_new_folder(root, dir);
    }
    match fs::symlink_metadata(&mv.to) {
        // On the Mac's disk, a rename in letter case only finds the entry
        // itself there. A hard link under another name is another entry.
        Ok(there) if same_entry(&there, own) && mv.to_key == mv.from_key => mv.same_entry = true,
        Ok(_) => return Err(already_exists(mv.to_rel)),
        Err(e) if is_missing(&e) => {}
        Err(e) => return Err(e.into()),
    }
    let name = last_segment(mv.to_rel);
    let wanted = entry_name_key(name, own.is_dir());
    let mut joined_page = false;
    for entry in listing(root, dir)? {
        let moves_too = entry
            .meta
            .as_ref()
            .is_some_and(|meta| sources.iter().any(|source| same_entry(meta, source)));
        let pair = (pairs || mv.join)
            && own.is_dir() != entry.is_dir
            && fsops::is_markdown_name(if own.is_dir() { &entry.name } else { name });
        let takes_names = pairs || entry.is_dir || fsops::is_markdown_name(&entry.name);
        if takes_names && entry_name_key(&entry.name, entry.is_dir) == wanted {
            if !moves_too && !pair {
                return Err(already_exists(mv.to_rel));
            }
            joined_page |= pair;
        }
    }
    if mv.join && !joined_page {
        return Err(not_found(&format!("{}.md", mv.to_rel)));
    }
    Ok(())
}

/// Refuses a move that would break a link (FORMAT: moves never break links
/// in the workspace). A move keeps a link's target as written, so in another
/// folder a link with a relative target leads somewhere else, and so does
/// one inside a moved folder whose target leads out of that folder. A move
/// within one folder (a rename) keeps them working, as does a restore into
/// the folder the entry has in its event (`origin`).
fn check_links(mv: &Move, own: &fs::Metadata) -> Result<(), FsError> {
    let folder = |rel: &str| {
        let mut segments = spelled_key(rel);
        segments.pop();
        segments
    };
    if folder(origin(mv.from_rel)) == folder(origin(mv.to_rel)) {
        return Ok(());
    }
    if own.file_type().is_symlink() {
        if fs::read_link(&mv.from)?.is_relative() {
            return Err(invalid(format!(
                "{:?} can't move to another folder: it is a link with a relative target, which would break",
                mv.from_rel
            )));
        }
    } else if own.is_dir() {
        if let Some(link) = link_leading_out(&mv.from, mv.from_rel, 0)? {
            return Err(invalid(format!(
                "{:?} can't move to another folder: the link {link:?} in it has a relative target that leads out of it, which would break",
                mv.from_rel
            )));
        }
    }
    Ok(())
}

/// Where path `rel` is, relative to the folder whose layout it keeps: the
/// workspace, or in `.trash/` its event's folder (`.trash/` itself for an
/// entry of unknown origin), whose entries keep the paths they had.
pub(crate) fn origin(rel: &str) -> &str {
    let Some(rest) = rel.strip_prefix(TRASH_PREFIX) else {
        return rel;
    };
    match rest.split_once('/') {
        Some((event, inside)) if event_kind(event).is_some() => inside,
        _ => rest,
    }
}

/// The first link at any depth inside folder `dir` (`rel` is its path, for
/// the message) whose relative target leads out of `dir`. `depth` counts the
/// folders between `dir` and the one looked into. Links are never followed.
fn link_leading_out(dir: &Path, rel: &str, depth: usize) -> Result<Option<String>, FsError> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = format!("{rel}/{}", entry.file_name().to_string_lossy());
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            if leads_out(&fs::read_link(entry.path())?, depth) {
                return Ok(Some(path));
            }
        } else if kind.is_dir() {
            if let Some(link) = link_leading_out(&entry.path(), &path, depth + 1)? {
                return Ok(Some(link));
            }
        }
    }
    Ok(None)
}

/// Whether a link's `target`, followed from a folder `depth` folders inside
/// the moved one, climbs out of it on the way. An absolute target leads to
/// the same place wherever the link is.
fn leads_out(target: &Path, depth: usize) -> bool {
    if !target.is_relative() {
        return false;
    }
    let mut level = depth;
    for part in target.components() {
        match part {
            Component::ParentDir => match level.checked_sub(1) {
                Some(up) => level = up,
                None => return true,
            },
            Component::Normal(_) => level += 1,
            _ => {}
        }
    }
    false
}

/// What the page at `path` holds now, and the file that holds it (through a
/// symlinked page). None when it, or its folder, is gone.
fn page_bytes(root: &Path, path: &Path) -> Result<Option<(PathBuf, Vec<u8>)>, FsError> {
    let parent = path
        .parent()
        .ok_or_else(|| invalid("page has no parent folder"))?;
    // The page's folder was deleted or renamed outside the app, as
    // write_page takes it.
    if !parent.exists() {
        return Ok(None);
    }
    let file = fsops::page_file(root, path)?;
    match fs::read(&file) {
        Ok(bytes) => Ok(Some((file, bytes))),
        Err(e) if is_missing(&e) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Refuses a write unless the file at `path` is the version the app read:
/// its bytes hash to `expected_hash`, or, for "", nothing is there yet.
fn check_version(root: &Path, path: &Path, expected_hash: &str) -> Result<(), FsError> {
    if expected_hash.is_empty() {
        if let Some(parent) = path.parent().filter(|parent| parent.exists()) {
            fsops::ensure_inside(root, parent)?;
        }
        return match fs::symlink_metadata(path) {
            Ok(_) => Err(FsError::Conflict { deleted: false }),
            Err(e) if is_missing(&e) => Ok(()),
            Err(e) => Err(e.into()),
        };
    }
    match page_bytes(root, path)? {
        None => Err(FsError::Conflict { deleted: true }),
        Some((_, bytes)) if fsops::hash_bytes(&bytes) != expected_hash => {
            Err(FsError::Conflict { deleted: false })
        }
        Some(_) => Ok(()),
    }
}

/// What an operation has done so far, to put back when a step fails.
#[derive(Default)]
struct Done<'a> {
    /// Folders made for the moves, in the order they were made.
    made: Vec<PathBuf>,
    /// Moves carried out: from, to, and the temp name they went through.
    moved: Vec<(PathBuf, PathBuf, Option<PathBuf>)>,
    /// An entry a rename through a temp name left there, since neither its
    /// second step nor going back worked: its old name, the temp name.
    parked: Option<(PathBuf, PathBuf)>,
    written: Vec<Written<'a>>,
}

/// `path`, in the workspace at `root`, as the window names it.
fn rel_to(root: &Path, path: &Path) -> String {
    let inside = path.strip_prefix(root).unwrap_or(path);
    let parts: Vec<_> = inside.iter().map(|part| part.to_string_lossy()).collect();
    parts.join("/")
}

/// What an operation that failed did and couldn't put back.
#[derive(Default)]
struct Stands {
    /// Entries that aren't where they were: from, where each is now.
    moved: Vec<(PathBuf, PathBuf)>,
    /// Pages that hold their new text, where they are now.
    written: Vec<PathBuf>,
}

impl Stands {
    /// The error the operation ends with: `cause`, when nothing stands.
    fn error(self, cause: FsError, journal: Option<&Path>, root: &Path) -> FsError {
        if self.moved.is_empty() && self.written.is_empty() {
            return cause;
        }
        let rel = |path: &Path| rel_to(root, path);
        // (Not what `named` says of an operation that was put back.)
        let cause = match cause {
            FsError::Io { message } => FsError::Io { message: message.replace(NOTHING_CHANGED, "") },
            other => other,
        };
        FsError::HalfDone {
            cause: Box::new(cause),
            moved: self.moved.iter().map(|(from, now)| (rel(from), rel(now))).collect(),
            written: self.written.iter().map(|page| rel(page)).collect(),
            kept: journal.is_some_and(|journal| fs::symlink_metadata(journal).is_ok()),
        }
    }
}

/// Puts `old` back into `file` while it still holds `new`: one changed since is
/// newer, and stays. False when it couldn't be, or couldn't be read to tell (a
/// disk that went away).
fn put_text_back(root: &Path, file: &Path, old: &[u8], new: &[u8]) -> bool {
    match fs::read(file) {
        Ok(now) if now == new => match fsops::replace_unchanged(root, file, new, old) {
            // Changed in that moment: newer too.
            Ok(()) | Err(FsError::Conflict { deleted: false }) => true,
            Err(_) => false,
        },
        Ok(_) => true,
        Err(_) => false,
    }
}

enum Written<'a> {
    /// A file that was there: what it held, and what it holds now.
    Replaced {
        file: PathBuf,
        old: Vec<u8>,
        new: &'a [u8],
    },
    /// A file the operation made, as it was made.
    Made {
        file: PathBuf,
        made: Option<fs::Metadata>,
    },
    /// A `DELETED_MARKER` whose paths followed the moves.
    Marker {
        file: PathBuf,
        old: Vec<u8>,
        new: Vec<u8>,
    },
}

impl Written<'_> {
    fn file(&self) -> &Path {
        match self {
            Written::Replaced { file, .. } | Written::Made { file, .. } | Written::Marker { file, .. } => file,
        }
    }

    /// Puts it back, the file being at `file` now. False when it couldn't be.
    fn put_back(&self, file: &Path, root: &Path) -> bool {
        match self {
            Written::Replaced { old, new, .. } => put_text_back(root, file, old, new),
            Written::Marker { old, new, .. } => put_text_back(root, file, old, new),
            Written::Made { made, .. } => match (made, fs::symlink_metadata(file)) {
                (Some(made), Ok(there)) if same_entry(made, &there) => fs::remove_file(file).is_ok(),
                (_, Ok(_)) => true,
                // Gone, unless the whole workspace is.
                (_, Err(e)) => is_missing(&e) && root.exists(),
            },
        }
    }
}

impl Done<'_> {
    /// Puts back what was done, the last step first. Only what is still as
    /// this operation left it: anything changed since is newer, and stays.
    /// What couldn't be put back is what it returns.
    fn undo(self, root: &Path) -> Stands {
        let mut stands = Stands::default();
        // What isn't back, and where it is, the last step first.
        let mut left: Vec<(PathBuf, Written)> = Vec::new();
        for written in self.written.into_iter().rev() {
            if !written.put_back(written.file(), root) {
                left.push((written.file().to_path_buf(), written));
            }
        }
        if let Some((from, temp)) = self.parked
            && fsops::rename_new(&temp, &from).is_err()
        {
            stands.moved.push((from, temp));
        }
        for (from, to, temp) in self.moved.iter().rev() {
            // Never over something that took the old place meanwhile: the
            // entry then stays where it went.
            if put_back(from, to, temp.as_deref()).is_ok() {
                // A page in it that kept its new text went back with it.
                for (page, _) in &mut left {
                    if let Ok(inside) = page.strip_prefix(to) {
                        *page = if inside.as_os_str().is_empty() { from.clone() } else { from.join(inside) };
                    }
                }
                continue;
            }
            let temp = temp.as_ref().filter(|temp| fs::symlink_metadata(temp).is_ok());
            stands.moved.insert(0, (from.clone(), temp.unwrap_or(to).clone()));
        }
        // Once more: a page is in its own folder again, and what was put back
        // may have left room. Else it stands at its old place with links
        // written for the new one.
        left.retain(|(file, written)| !written.put_back(file, root));
        stands.written = left.into_iter().rev().map(|(file, _)| file).collect();
        remove_made(&self.made);
        stands
    }
}

/// Carries out a checked operation: the moves in order, then the writes.
/// Each step goes into `done` as soon as it is made.
fn apply<'a>(
    root: &Path,
    moves: &[Move],
    writes: &[Write<'a>],
    done: &mut Done<'a>,
) -> Result<Vec<WrittenPage>, FsError> {
    for mv in moves {
        let dir = mv
            .to
            .parent()
            .ok_or_else(|| invalid("no parent folder"))?;
        done.made.extend(make_dirs(root, dir)?);
        let temp = if mv.same_entry { Some(temp_of(mv)?) } else { None };
        match &temp {
            Some(temp) => rename_through_temp(&mv.from, &mv.to, temp).inspect_err(|_| {
                if fs::symlink_metadata(temp).is_ok() {
                    done.parked = Some((mv.from.clone(), temp.clone()));
                }
            }),
            None => fsops::rename_new(&mv.from, &mv.to),
        }
        .map_err(|e| named(mv.from_rel, "moved", e))?;
        done.moved.push((mv.from.clone(), mv.to.clone(), temp));
        fsops::sync_dir(dir);
        if let Some(parent) = mv.from.parent() {
            fsops::sync_dir(parent);
        }
        #[cfg(test)]
        if crash::step() {
            return Err(invalid("crash (test)"));
        }
    }
    follow_markers(root, moves, done)?;
    look::asking_for_many(|| write_pages(root, writes, done))
}

/// The writes of `apply`, in order.
fn write_pages<'a>(root: &Path, writes: &[Write<'a>], done: &mut Done<'a>) -> Result<Vec<WrittenPage>, FsError> {
    let mut written = Vec::with_capacity(writes.len());
    for w in writes {
        let new = w.text.as_bytes();
        if w.expected_hash.is_empty() {
            // Only into a folder inside the workspace; the step that never
            // replaces refuses a file that got there meanwhile.
            fsops::page_file(root, &w.after)?;
            fsops::write_new_shared_file(&w.after, new).map_err(|e| named(&w.after_rel, "made", e))?;
            done.written.push(Written::Made {
                made: fs::symlink_metadata(&w.after).ok(),
                file: w.after.clone(),
            });
        } else {
            // Checked again where the moves put it: its bytes moved with it.
            let (file, old) = match page_bytes(root, &w.after)? {
                None => return Err(FsError::Conflict { deleted: true }),
                Some((_, bytes)) if fsops::hash_bytes(&bytes) != w.expected_hash => {
                    return Err(FsError::Conflict { deleted: false });
                }
                Some(current) => current,
            };
            #[cfg(test)]
            fsops::between::steps("read");
            // (Never over what another program writes from here on.)
            fsops::replace_unchanged(root, &file, &old, new).map_err(|e| named(&w.after_rel, "changed", e))?;
            done.written.push(Written::Replaced { file, old, new });
        }
        written.push(WrittenPage {
            path: w.after_rel.clone(),
            hash: fsops::hash_bytes(new),
        });
        #[cfg(test)]
        if crash::step() {
            return Err(invalid("crash (test)"));
        }
    }
    Ok(written)
}

/// Said by `named` of an operation that is put back.
const NOTHING_CHANGED: &str = " Nothing was changed.";

/// What a step of an operation is told as when the disk refuses it: which
/// entry, since one locked page many others link to stops every rename that
/// would change its links, and the disk's own words name none. What was done
/// is put back (`Done::undo`); when it can't be, `Stands::error` takes back that
/// nothing was changed.
fn named(rel: &str, step: &str, e: FsError) -> FsError {
    match e {
        FsError::Io { message } => FsError::Io {
            message: format!(
                "“{rel}” can't be {step} ({message}).{NOTHING_CHANGED} If it is locked, or the folder it is in can't be changed (Get Info in Finder), allow it, then try again."
            ),
        },
        FsError::Busy { path: None } => FsError::Busy { path: Some(rel.to_owned()) },
        other => other,
    }
}

/// After entries moved inside `deleted` events (they followed their page):
/// the paths in each such event's `DELETED_MARKER` follow them. A marker
/// that can't be read stays as it is.
fn follow_markers(root: &Path, moves: &[Move], done: &mut Done) -> Result<(), FsError> {
    let mut events: Vec<&str> = moves.iter().filter_map(|mv| deleted_event(mv.from_rel)).collect();
    events.sort_unstable();
    events.dedup();
    for event in events {
        let folder = root.join(TRASH_DIR).join(event);
        let Some(paths) = read_deleted_marker(&folder) else {
            continue;
        };
        let prefix = format!("{TRASH_PREFIX}{event}/");
        let followed: Vec<String> = paths
            .iter()
            .map(|path| {
                let mapped = map_path(&format!("{prefix}{path}"), moves);
                mapped.strip_prefix(&prefix).map(str::to_owned).unwrap_or(mapped)
            })
            .collect();
        if followed == paths {
            continue;
        }
        let file = folder.join(fsops::DELETED_MARKER);
        let old = fs::read(&file)?;
        let new = fsops::deleted_marker(&followed);
        fsops::atomic_write(&file, &new)?;
        done.written.push(Written::Marker { file, old, new });
    }
    Ok(())
}

/// Renames `from` to `to` where `to` is the same entry (a rename in letter
/// case or Unicode form only, on a disk that ignores those): through `temp`,
/// a free name in the same folder (`free_temp_name`), since a volume may take
/// a rename onto the entry itself as nothing to do. If the second step fails,
/// the entry goes back to `from`. A crash between the two leaves the entry
/// at `temp`, which the journal names (`finish_journal`).
fn rename_through_temp(from: &Path, to: &Path, temp: &Path) -> Result<(), FsError> {
    // Refused when something took the name since it was picked.
    fsops::rename_where_nothing_is(from, temp)?;
    #[cfg(test)]
    if crash::half_renamed() {
        return Err(invalid("crash (test)"));
    }
    if let Err(e) = fsops::rename_new(temp, to) {
        let _ = fsops::rename_new(temp, from);
        return Err(e);
    }
    Ok(())
}

/// A free temp name (`.notebook-*.tmp`, FORMAT "Workspace") next to `entry`,
/// other than those in `taken`. Nothing is made there.
fn free_temp_name(entry: &Path, taken: &[PathBuf]) -> Result<PathBuf, FsError> {
    let dir = entry.parent().ok_or_else(|| invalid("no parent folder"))?;
    Ok(tempfile::Builder::new()
        .prefix(".notebook-")
        .suffix(".tmp")
        // Only the name is wanted: nothing is made there, so nothing is
        // removed when it is dropped (not even what got there since).
        .disable_cleanup(true)
        .make_in(dir, |temp| {
            if taken.iter().any(|t| t == temp) {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            match fs::symlink_metadata(temp) {
                Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            }
        })?
        .path()
        .to_path_buf())
}

/// A move's temp name, or a new one when it has none (a journal written
/// before temp names were kept in it).
fn temp_of(mv: &Move) -> Result<PathBuf, FsError> {
    match &mv.temp {
        Some(temp) => Ok(temp.clone()),
        None => free_temp_name(&mv.from, &[]),
    }
}

/// Puts an entry a move took from `from` to `to` back, through `temp` when
/// it went through one; never over something that took `from` meanwhile.
fn put_back(from: &Path, to: &Path, temp: Option<&Path>) -> Result<(), FsError> {
    match temp {
        Some(temp) => rename_through_temp(to, from, temp),
        None => fsops::rename_new(to, from),
    }
}

/// After a move (FORMAT "Pages"): the folder each moved entry left is removed
/// when it is completely empty, then the one above it if that empties it, up
/// to the workspace, which stays. `remove_dir` refuses a folder that holds
/// anything, a hidden file or an empty folder too, so that's the whole check,
/// and it can't take what another program just put there. What it can't remove
/// stays, and is no failure: the move is done by now. Inside `.trash/`,
/// tidy_trash decides. A folder the app stays out of stays too, when its own
/// page moved out and left it empty (ignored.rs).
fn remove_emptied_folders(root: &Path, moves: &[Move]) {
    for mv in moves {
        if mv.from_rel.starts_with(TRASH_PREFIX) {
            continue;
        }
        let mut dir = mv.from.parent();
        while let Some(folder) = dir.filter(|folder| folder.starts_with(root) && *folder != root) {
            // (Not known, since the file can't be read: it stays.)
            if is_ignored(root, folder).unwrap_or(true) || fs::remove_dir(folder).is_err() {
                break;
            }
            dir = folder.parent();
            if let Some(parent) = dir {
                fsops::sync_dir(parent);
            }
        }
    }
}

/// After a restore, or after entries in `.trash/` followed their page: the
/// folders above each entry that left its place inside `.trash/` are
/// removed while they are empty, up to and including the event's folder,
/// never `.trash/` itself. An event's folder that holds nothing but its
/// `DELETED_MARKER` is empty: the marker goes with it. Then each event the
/// app made that a restore took from goes whole once it holds no file
/// (`remove_restored_event`).
fn tidy_trash(root: &Path, moves: &[Move]) {
    if !moves.iter().any(|mv| mv.from_rel.starts_with(TRASH_PREFIX)) {
        return;
    }
    let trash = root.join(TRASH_DIR);
    for mv in moves {
        let mut dir = mv.from.parent();
        while let Some(folder) = dir.filter(|folder| folder.starts_with(&trash) && *folder != trash) {
            if folder.parent() == Some(trash.as_path()) && holds_only_marker(folder) {
                let _ = fs::remove_file(folder.join(fsops::DELETED_MARKER));
                let _ = fs::remove_file(folder.join(marker_sidecar()));
            }
            if fs::remove_dir(folder).is_err() {
                break;
            }
            if let (Some(parent), Some(name)) = (folder.parent(), folder.file_name()) {
                remove_apple_double_of(parent, name);
            }
            dir = folder.parent();
        }
    }
    let mut restored: Vec<&str> = moves
        .iter()
        .filter(|mv| !mv.to_rel.starts_with(TRASH_PREFIX))
        .filter_map(|mv| mv.from_rel.strip_prefix(TRASH_PREFIX)?.split_once('/'))
        .map(|(event, _)| event)
        .filter(|event| event_kind(event).is_some())
        .collect();
    restored.sort_unstable();
    restored.dedup();
    for event in restored {
        remove_restored_event(&trash.join(event));
    }
    fsops::sync_dir(&trash);
}

/// After a restore (FORMAT "Trash"): an event the app made that holds no
/// file at any depth, besides its `DELETED_MARKER`, has had everything in it
/// restored. The folders left in it that only held the place of what was
/// deleted go, and then, once nothing else is left, the marker and the
/// event. What the delete took along (the marker names it: a deleted
/// folder, empty folders inside it) is the person's and stays, so does an
/// event without a marker, where nothing tells the two apart (core rule 3;
/// gap check 2026-11-17, item 1a). A hidden file or a link anywhere in it
/// keeps the event as it is (an AppleDouble file next to a folder is part
/// of it, `is_apple_double`), and `remove_dir` takes only what is empty, so
/// nothing another program just put there can go.
fn remove_restored_event(event: &Path) {
    if !fs::symlink_metadata(event).is_ok_and(|meta| meta.is_dir()) || !holds_no_file(event, true) {
        return;
    }
    // What the delete took along (the marker names it) is the person's and
    // stays, empty folders too (core rule 3); without a marker nothing
    // tells it from the folders that only held its place, so nothing goes.
    let Some(deleted) = read_deleted_marker(event) else {
        return;
    };
    remove_folders_in(event, "", &deleted);
    if holds_only_marker(event) {
        let _ = fs::remove_file(event.join(fsops::DELETED_MARKER));
        let _ = fs::remove_file(event.join(marker_sidecar()));
    }
    let _ = fs::remove_dir(event);
}

/// Whether folder `dir` holds only folders, at any depth (a link is never
/// one); at an event's top (`top`), its `DELETED_MARKER` file and the file
/// macOS may keep next to it don't count. Nor does the `._<name>` file macOS
/// keeps next to an entry `<name>` on a volume without extended attributes
/// (exFAT): it is part of that entry. False when a folder can't be read.
fn holds_no_file(dir: &Path, top: bool) -> bool {
    let Ok(Ok(entries)) = fs::read_dir(dir).map(Iterator::collect::<io::Result<Vec<_>>>) else {
        return false;
    };
    let names: Vec<_> = entries.iter().map(fs::DirEntry::file_name).collect();
    let sidecar = marker_sidecar();
    entries.iter().all(|entry| {
        let Ok(kind) = entry.file_type() else {
            return false;
        };
        let name = entry.file_name();
        if kind.is_file() {
            let of_entry = name
                .to_str()
                .and_then(|name| name.strip_prefix("._"))
                .is_some_and(|of| names.iter().any(|other| other == of))
                && is_apple_double(&entry.path());
            return of_entry || (top && (name == fsops::DELETED_MARKER || name == sidecar.as_str()));
        }
        kind.is_dir() && holds_no_file(&entry.path(), false)
    })
}

/// Removes the folders in folder `dir` that are empty or hold only empty
/// folders, deepest first, each with the `._<name>` file macOS may keep
/// next to it; never follows a link.
fn remove_folders_in(dir: &Path, rel: &str, deleted: &[String]) {
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let path = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if taken_along(&path, deleted) {
            continue;
        }
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            remove_folders_in(&entry.path(), &path, deleted);
            if fs::remove_dir(entry.path()).is_ok() {
                remove_apple_double_of(dir, &entry.file_name());
            }
        }
    }
}

/// Whether event-relative `path` is something a delete named in its marker
/// (`deleted`), or inside one: it stays in the event, whatever it holds.
fn taken_along(path: &str, deleted: &[String]) -> bool {
    deleted
        .iter()
        .any(|d| path == d || path.strip_prefix(d.as_str()).is_some_and(|rest| rest.starts_with('/')))
}

/// Removes the AppleDouble file macOS keeps in `dir` next to the entry
/// `name` that was just removed (exFAT), and only one: any other `._` file
/// is the person's.
fn remove_apple_double_of(dir: &Path, name: &std::ffi::OsStr) {
    let mut sidecar = std::ffi::OsString::from("._");
    sidecar.push(name);
    let sidecar = dir.join(sidecar);
    if is_apple_double(&sidecar) {
        let _ = fs::remove_file(sidecar);
    }
}

/// The file macOS keeps next to a `DELETED_MARKER` on a volume without
/// extended attributes, such as exFAT: part of the marker, not something the
/// event holds.
fn marker_sidecar() -> String {
    format!("._{}", fsops::DELETED_MARKER)
}

/// Whether folder `dir` holds just a `DELETED_MARKER` that is a file (and the
/// file macOS may keep next to it).
fn holds_only_marker(dir: &Path) -> bool {
    let Ok(read) = fs::read_dir(dir) else {
        return false;
    };
    let sidecar = marker_sidecar();
    let entries: Vec<_> = read.flatten().filter(|entry| entry.file_name() != sidecar.as_str()).collect();
    matches!(entries.as_slice(), [only] if only.file_name() == fsops::DELETED_MARKER && only.file_type().is_ok_and(|kind| kind.is_file()))
}

/// What a `deleted` event's `DELETED_MARKER` names, when it is a file (not
/// a link) holding a JSON object whose `"deleted"` is a list of strings.
fn read_deleted_marker(event: &Path) -> Option<Vec<String>> {
    let path = event.join(fsops::DELETED_MARKER);
    if !fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
    value
        .get("deleted")?
        .as_array()?
        .iter()
        .map(|path| path.as_str().map(str::to_owned))
        .collect()
}

/// The kind of a top-level folder of `.trash/` named as the app names its
/// events (FORMAT "Trash"): `YYYY-MM-DD HH.MM.SS <what>`, optionally with
/// ` (n)`. None for any other name.
fn event_kind(name: &str) -> Option<TrashEventKind> {
    let bytes = name.as_bytes();
    let stamp = bytes.get(..20)?;
    let stamp_ok = stamp.iter().enumerate().all(|(i, &b)| match i {
        4 | 7 => b == b'-',
        10 | 19 => b == b' ',
        13 | 16 => b == b'.',
        _ => b.is_ascii_digit(),
    });
    if !stamp_ok {
        return None;
    }
    // The first 20 bytes are ASCII: a character boundary follows them.
    let what = &name[20..];
    [
        (TrashKind::Deleted, TrashEventKind::Deleted),
        (TrashKind::OutsideVersion, TrashEventKind::OutsideVersion),
        (TrashKind::UnsavedEdits, TrashEventKind::UnsavedEdits),
    ]
    .into_iter()
    .find_map(|(kind, event)| {
        let after = what.strip_prefix(kind.label())?;
        let numbered = || {
            let n = after.strip_prefix(" (")?.strip_suffix(')')?;
            (!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).then_some(())
        };
        (after.is_empty() || numbered().is_some()).then_some(event)
    })
}

/// Lists `.trash/` (FORMAT "Trash"): each event folder the app made, with
/// what it holds, sorted by folder; every other top-level entry goes into
/// one event of unknown origin, `.trash` itself, when there is any. An
/// event that lists no file at any depth is left out: nothing in it can be
/// restored, so its row could never be cleared. Reads only, so a read-only
/// workspace is listed too. A `.trash` that isn't a folder of the workspace's
/// own (a file, or a link, wherever it leads) lists nothing: nothing there is
/// ever read.
pub fn list_trash(root: &Path) -> Result<Vec<TrashEvent>, FsError> {
    let trash = root.join(TRASH_DIR);
    if !trash.is_dir() || fsops::is_link(&trash) {
        return Ok(Vec::new());
    }
    fsops::ensure_inside(root, &trash)?;
    let Ok(read) = fs::read_dir(&trash) else {
        return Ok(Vec::new());
    };
    let mut events = Vec::new();
    let mut unknown = Vec::new();
    for entry in read.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        // A link is never an event's folder.
        let is_dir = entry.file_type().is_ok_and(|kind| kind.is_dir());
        match event_kind(&name).filter(|_| is_dir) {
            Some(kind) => events.push(TrashEvent {
                folder: format!("{TRASH_DIR}/{name}"),
                kind,
                entries: trash_entries(&entry.path(), ""),
                deleted: (kind == TrashEventKind::Deleted)
                    .then(|| read_deleted_marker(&entry.path()))
                    .flatten(),
            }),
            None => unknown.push(trash_entry(&entry, name, "")),
        }
    }
    if !unknown.is_empty() {
        unknown.sort_by(|a, b| a.name.cmp(&b.name));
        events.push(TrashEvent {
            folder: TRASH_DIR.to_owned(),
            kind: TrashEventKind::Unknown,
            entries: unknown,
            deleted: None,
        });
    }
    events.retain(|event| lists_a_file(&event.entries) || lists_hidden(&event.entries));
    // Byte order is code point order in UTF-8.
    events.sort_by(|a, b| a.folder.cmp(&b.folder));
    Ok(events)
}

/// Whether `entries`, as `trash_entries` lists them, hold a folder that
/// holds a hidden file: Restore brings such a folder back whole.
fn lists_hidden(entries: &[TreeEntry]) -> bool {
    entries.iter().any(|entry| entry.holds_hidden || entry.children.as_deref().is_some_and(lists_hidden))
}

/// Whether hidden entry `entry` (named `name`) counts as a hidden file the
/// person has: a file or link, or a folder holding one at any depth.
/// macOS's `.DS_Store` and AppleDouble files don't count. Only a file named
/// `._…` is ever opened (`is_apple_double`), so listing `.trash/` reads no
/// other file (on iCloud Drive, reading one that isn't downloaded would
/// download it).
fn counts_as_hidden_file(entry: &fs::DirEntry, name: &str) -> bool {
    if not_the_persons(entry, name) {
        return false;
    }
    match entry.file_type() {
        Ok(kind) if kind.is_dir() => holds_any_file(&entry.path()),
        Ok(_) => true,
        Err(_) => false,
    }
}

/// macOS's own files: `.DS_Store`, and a `._…` file that is AppleDouble.
fn not_the_persons(entry: &fs::DirEntry, name: &str) -> bool {
    name == ".DS_Store" || (name.starts_with("._") && is_apple_double(&entry.path()))
}

/// Whether folder `dir` holds a file (or link) at any depth, not counting
/// macOS's own (`not_the_persons`). False when it can't be read.
fn holds_any_file(dir: &Path) -> bool {
    let Ok(read) = fs::read_dir(dir) else {
        return false;
    };
    read.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        if not_the_persons(&entry, &name) {
            return false;
        }
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => holds_any_file(&entry.path()),
            Ok(_) => true,
            Err(_) => false,
        }
    })
}

/// Whether a file is an AppleDouble file, the companion macOS keeps of an
/// entry's attributes on a volume that has none (exFAT): it starts with the
/// magic bytes 00 05 16 07. Any other file whose name starts with `._` is
/// an ordinary hidden file, the person's (gap check 2026-11-17, item 1a).
fn is_apple_double(path: &Path) -> bool {
    use std::io::Read;
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        return false;
    }
    let mut magic = [0u8; 4];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_ok_and(|()| magic == [0x00, 0x05, 0x16, 0x07])
}

/// Whether `entries`, as `trash_entries` lists them, hold a file (a link
/// counts) at any depth.
fn lists_a_file(entries: &[TreeEntry]) -> bool {
    entries.iter().any(|entry| match entry.kind {
        EntryKind::File => true,
        EntryKind::Dir => entry.children.as_deref().is_some_and(lists_a_file),
    })
}

/// The entries of folder `dir` in `.trash/`, recursively, sorted by name,
/// their paths relative to the event's folder (`rel` is `dir`'s). Hidden
/// entries are left out; a folder that can't be read lists nothing.
fn trash_entries(dir: &Path, rel: &str) -> Vec<TreeEntry> {
    trash_level(dir, rel).0
}

/// `trash_entries`, and whether folder `dir` holds a hidden file right in it
/// (or in a hidden folder in it): one walk works out `holds_hidden` for
/// every folder, bottom up.
fn trash_level(dir: &Path, rel: &str) -> (Vec<TreeEntry>, bool) {
    let Ok(read) = fs::read_dir(dir) else {
        return (Vec::new(), false);
    };
    let mut hidden = false;
    let mut out: Vec<TreeEntry> = Vec::new();
    for entry in read.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            hidden = hidden || counts_as_hidden_file(&entry, &name);
        } else {
            out.push(trash_entry(&entry, name, rel));
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    (out, hidden)
}

/// One entry in `.trash/`, in the folder whose relative path is `rel`. A
/// link is listed as a file and never followed.
fn trash_entry(entry: &fs::DirEntry, name: String, rel: &str) -> TreeEntry {
    let path = if rel.is_empty() {
        name.clone()
    } else {
        format!("{rel}/{name}")
    };
    if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
        let (children, hidden_here) = trash_level(&entry.path(), &path);
        let holds_hidden = hidden_here || children.iter().any(|child| child.holds_hidden);
        TreeEntry {
            name,
            path,
            kind: EntryKind::Dir,
            children: Some(children),
            frontmatter: None,
            holds_hidden,
            shortcut: None,
        }
    } else {
        TreeEntry {
            name,
            path,
            kind: EntryKind::File,
            children: None,
            frontmatter: None,
            holds_hidden: false,
            shortcut: entry.file_type().is_ok_and(|kind| kind.is_symlink()).then_some(None),
        }
    }
}

/// `.notebook-root.md`, the order of the top-level pages: its text and the
/// hash of its bytes, or None when there is none. A link is read through
/// only while it leads inside the workspace. Reads only.
pub fn read_root_order(root: &Path) -> Result<Option<PageContent>, FsError> {
    let path = root.join(ROOT_ORDER_FILE);
    match fs::symlink_metadata(&path) {
        Err(e) if is_missing(&e) => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(_) => {}
    }
    let bytes = match fs::read(fsops::page_file(root, &path)?) {
        Ok(bytes) => bytes,
        Err(e) if is_missing(&e) => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let hash = fsops::hash_bytes(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| FsError::NotUtf8)?;
    Ok(Some(PageContent { text, hash }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    // --- The journal: a crash after any step is finished at the next open.

    fn files_of(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
        fn walk(root: &Path, dir: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let rel = path.strip_prefix(root).unwrap().to_string_lossy().into_owned();
                if entry.file_type().unwrap().is_dir() {
                    out.insert(format!("{rel}/"), Vec::new());
                    walk(root, &path, out);
                } else {
                    out.insert(rel, fs::read(&path).unwrap());
                }
            }
        }
        let mut out = std::collections::BTreeMap::new();
        walk(root, root, &mut out);
        out
    }

    const RENAME_FILES: &[(&str, &str)] = &[
        ("Projects.md", "[A](./Projects/Client%20A.md)\n"),
        ("Projects/Client A.md", "[Brief](./Client%20A/Brief.md)\n"),
        ("Projects/Client A/Brief.md", "b\n"),
        ("Home.md", "[A](./Projects/Client%20A.md) [[Client A]]\n"),
    ];

    /// Renaming Client A to Client X: two moves, three pages rewritten.
    fn rename_plan() -> (Vec<PageMove>, Vec<PageWrite>) {
        let hash = |rel: &str| fsops::hash_bytes(RENAME_FILES.iter().find(|(p, _)| *p == rel).unwrap().1.as_bytes());
        let moves = vec![
            PageMove { from: "Projects/Client A.md".into(), to: "Projects/Client X.md".into(), join: false },
            PageMove { from: "Projects/Client A".into(), to: "Projects/Client X".into(), join: false },
        ];
        let writes = vec![
            PageWrite { path: "Projects/Client A.md".into(), text: "[Brief](./Client%20X/Brief.md)\n".into(), expected_hash: hash("Projects/Client A.md") },
            PageWrite { path: "Projects.md".into(), text: "[A](./Projects/Client%20X.md)\n".into(), expected_hash: hash("Projects.md") },
            PageWrite { path: "Home.md".into(), text: "[A](./Projects/Client%20X.md) [[Client X]]\n".into(), expected_hash: hash("Home.md") },
        ];
        (moves, writes)
    }

    fn rename_workspace() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        for (rel, text) in RENAME_FILES {
            put(&root, rel, text.as_bytes());
        }
        let journal = tmp.path().join("app-data/journal/ws.json");
        (tmp, root, journal)
    }

    #[test]
    fn an_operation_a_crash_stops_after_any_step_is_finished_from_its_journal() {
        let (moves, writes) = rename_plan();
        let expected = {
            let (_tmp, root, journal) = rename_workspace();
            move_pages_journaled(&root, &root, &moves, &writes, Some(&journal)).unwrap();
            assert!(!journal.exists(), "the journal goes after the last step");
            files_of(&root)
        };
        // 2 moves + 3 writes: a crash after each of the first 4 steps.
        for k in 1..=4 {
            let (_tmp, root, journal) = rename_workspace();
            crash::after(Some(k));
            let crashed = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
            crash::after(None);
            assert!(crashed.is_err(), "crash after step {k}");
            assert!(journal.exists(), "the journal stays after a crash (step {k})");
            assert_ne!(files_of(&root), expected, "the crash left it half done (step {k})");
            let finished = finish_journal(&root, &journal).expect("a journal");
            assert_eq!(finished.stopped_at, None, "step {k}");
            assert_eq!(finished.skipped, Vec::<String>::new(), "step {k}");
            assert_eq!(files_of(&root), expected, "finished after a crash at step {k}");
            assert!(!journal.exists(), "the journal goes once finished (step {k})");
        }
    }

    #[test]
    fn a_copy_of_the_app_that_opens_during_an_operation_leaves_its_journal_alone() {
        // The attack's: the second copy finished the first one's rename under its
        // feet, and links were left that opened nothing.
        let (_ws, root, journal) = rename_workspace();
        let (reached, wait_for_it) = std::sync::mpsc::channel();
        let (go_on, held) = std::sync::mpsc::channel::<()>();
        let first = std::thread::spawn({
            let (root, journal) = (root.clone(), journal.clone());
            move || {
                let (moves, writes) = rename_plan();
                // Held after its moves, before its first page is written.
                fsops::between::at("read", move || {
                    reached.send(()).unwrap();
                    held.recv().unwrap();
                });
                move_pages_journaled(&root, &root, &moves, &writes, Some(&journal))
            }
        });
        wait_for_it.recv().unwrap();
        let half = files_of(&root);
        assert!(journal.exists());
        // The second copy opens the notebook, looks, and tries to change it.
        let opened = finish_journal(&root, &journal).unwrap();
        assert!(opened.in_use && opened.kept && opened.moved == 0 && opened.written == 0, "{opened:?}");
        assert!(journal_status(&root, &journal).unwrap().in_use);
        assert_eq!(set_aside_journal(&root, &journal), Err(FsError::InUse));
        assert_eq!(move_pages_journaled(&root, &root, &[], &[], Some(&journal)), Err(FsError::InUse));
        assert_eq!(move_to_trash_journaled(&root, &root, &["Home.md"], "S", Some(&journal)), Err(FsError::InUse));
        assert_eq!(files_of(&root), half);
        // Reading, saving a page and making one don't wait.
        let home = fsops::read_page(&root, "Projects.md").unwrap();
        assert!(create_page_journaled(&root, &root, "New.md", "n\n", &[], Some(&journal)).is_ok());
        assert!(fsops::write_page(&root, "New.md", "more\n", &fsops::hash_bytes(b"n\n"), false, "S").is_ok());
        assert_eq!(home.text, fs::read_to_string(root.join("Projects.md")).unwrap());

        go_on.send(()).unwrap();
        assert!(first.join().unwrap().is_ok());
        assert_eq!(fs::read_to_string(root.join("Home.md")).unwrap(), rename_plan().1[2].text);
        assert!(!journal.exists());
        // It is done: nothing is left to say or to wait for.
        assert_eq!(finish_journal(&root, &journal), None);
        assert_eq!(journal_status(&root, &journal), None);
    }

    /// Another program that has its turn until it is ended: this test's own binary.
    #[test]
    #[ignore = "started by the next test"]
    fn has_its_turn_until_it_is_ended() {
        let Ok(journal) = std::env::var("RELIEVO_TEST_TURN") else { return };
        let _turn = turn(Path::new(&journal)).unwrap();
        println!("has it");
        std::thread::sleep(Duration::from_secs(60));
    }

    #[test]
    fn a_program_that_died_in_the_middle_holds_nothing_up() {
        use std::io::{BufRead, BufReader};
        let (_ws, root, journal) = rename_workspace();
        let (moves, writes) = rename_plan();
        let mut other = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "--nocapture", "pageops::tests::has_its_turn_until_it_is_ended"])
            .env("RELIEVO_TEST_TURN", &journal)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut says = BufReader::new(other.stdout.take().unwrap()).lines();
        assert!(says.any(|line| line.unwrap().contains("has it")));
        journal_only(&root, &journal, &moves, &writes);
        assert!(finish_journal(&root, &journal).unwrap().in_use);
        // Killed, as a crash would: its journal is finished now.
        other.kill().unwrap();
        other.wait().unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(!finished.in_use && !finished.kept && finished.written == 3, "{finished:?}");
    }

    /// What another program appends to `page`, as a sync or an editor would.
    fn appends(page: PathBuf, line: &'static str) -> impl FnMut() {
        move || {
            let now = fs::read_to_string(&page).unwrap();
            fs::write(&page, format!("{now}{line}")).unwrap();
        }
    }

    #[test]
    fn a_line_another_program_writes_while_an_operation_writes_that_page_stays() {
        let (ws, root, journal) = rename_workspace();
        let (moves, mut writes) = rename_plan();
        // (A page that stays where it is, first.)
        writes.rotate_left(1);
        let page = root.join(&writes[0].path);
        // After the operation has read the page, and right before the two change places.
        for step in ["read", "checked again"] {
            let before = files_of(&root);
            fsops::between::at(step, appends(page.clone(), "theirs\n"));
            let done = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
            assert!(matches!(done, Err(FsError::Conflict { deleted: false })), "{step}: {done:?}");
            // Everything is as it was, with their line.
            let mut with_theirs = before.clone();
            with_theirs.get_mut(&writes[0].path).unwrap().extend_from_slice(b"theirs\n");
            assert_eq!(files_of(&root), with_theirs, "{step}");
            assert!(!journal.exists());
            fs::write(&page, &before[&writes[0].path]).unwrap();
        }
        drop(ws);
    }

    #[test]
    fn a_line_written_while_a_stopped_operation_is_finished_or_taken_back_stays_too() {
        let (_ws, root, journal) = rename_workspace();
        let (moves, mut writes) = rename_plan();
        // (A page that stays where it is, first.)
        writes.rotate_left(1);
        journal_only(&root, &journal, &moves, &writes);
        let page = root.join(&writes[0].path);
        fsops::between::at("checked again", appends(page.clone(), "theirs\n"));
        let finished = finish_journal(&root, &journal).unwrap();
        assert_eq!(finished.skipped, [writes[0].path.clone()]);
        assert!(fs::read_to_string(&page).unwrap().ends_with("theirs\n"));

        // Taking a page back: it holds the new text when it is looked at, and theirs
        // a moment later.
        let file = root.join("Back.md");
        fs::write(&file, "new\n").unwrap();
        fsops::between::at("checked again", appends(file.clone(), "theirs\n"));
        assert!(put_text_back(&root, &file, b"old\n", b"new\n"));
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\ntheirs\n");
    }

    #[test]
    fn finishing_skips_a_page_changed_since_the_crash_and_names_it() {
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(2));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        // Another program edits Home.md before the next launch.
        fs::write(root.join("Home.md"), b"edited elsewhere\n").unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        assert_eq!(finished.skipped, vec!["Home.md".to_owned()]);
        assert_eq!(finished.written, 2);
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), b"edited elsewhere\n");
        assert_eq!(fs::read(root.join("Projects.md")).unwrap(), b"[A](./Projects/Client%20X.md)\n");
        assert!(!journal.exists());
    }

    // --- A crash's journal and the folders the app stays out of (ignored.rs):
    // the line may have been written after the crash, by hand.

    /// The workspace a crash after step `k` of `rename_plan` left, with
    /// `lines` as its `.notebookignore`, written after the crash.
    fn crashed_then_ignored(k: usize, lines: &str) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let (moves, writes) = rename_plan();
        let (tmp, root, journal) = rename_workspace();
        crash::after(Some(k));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        assert!(journal.exists());
        put(&root, ignored::IGNORE_FILE, lines.as_bytes());
        (tmp, root, journal)
    }

    #[test]
    fn finishing_moves_nothing_in_a_folder_the_app_stays_out_of_and_says_why() {
        // The move still to do is Projects/Client A → Projects/Client X.
        for lines in ["Projects/Client A/\n", "Projects/Client X/\n", "Projects/\n", "projects/client a\n"] {
            let (_tmp, root, journal) = crashed_then_ignored(1, lines);
            let before = files_of(&root);
            let status = journal_status(&root, &journal).unwrap();
            assert!(status.stopped_at.as_ref().is_some_and(|why| why.contains(".notebookignore")), "{lines:?}: {status:?}");
            let finished = finish_journal(&root, &journal).unwrap();
            assert!(finished.stopped_at.as_ref().is_some_and(|why| why.contains(".notebookignore")), "{lines:?}: {finished:?}");
            assert!(finished.kept && journal.exists(), "{lines:?}");
            assert_eq!((finished.moved, finished.written), (0, 0), "{lines:?}");
            assert_eq!(files_of(&root), before, "{lines:?}: nothing changed");
            // Without the line, Try again finishes it.
            fs::remove_file(root.join(ignored::IGNORE_FILE)).unwrap();
            let again = finish_journal(&root, &journal).unwrap();
            assert!(!again.kept && root.join("Projects/Client X/Brief.md").exists(), "{lines:?}: {again:?}");
        }
    }

    #[test]
    fn finishing_neither_reads_nor_writes_a_page_in_a_folder_the_app_stays_out_of() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, "Note.md", b"n\n");
        put(&root, "Code/a.md", b"[n](../Note.md)\n");
        put(&root, "Code/app/b.md", b"[n](../../Note.md)\n");
        put(&root, "Home.md", b"[n](./Note.md)\n");
        let journal = tmp.path().join("journal.json");
        let write = |path: &str, old: &str, new: &str| PageWrite { path: path.into(), text: new.into(), expected_hash: fsops::hash_bytes(old.as_bytes()) };
        let moves = [PageMove { from: "Note.md".into(), to: "New.md".into(), join: false }];
        let writes = [
            write("Code/a.md", "[n](../Note.md)\n", "[n](../New.md)\n"),
            write("Code/app/b.md", "[n](../../Note.md)\n", "[n](../../New.md)\n"),
            write("Home.md", "[n](./Note.md)\n", "[n](./New.md)\n"),
        ];
        journal_only(&root, &journal, &moves, &writes);
        put(&root, ignored::IGNORE_FILE, b"Code/\n");
        // What a crash in the middle of a write left there is left too.
        put(&root, "Code/.notebook-left.tmp", b"[n](../New.md)\n");
        // A read of either would say "Permission denied" instead of the reason.
        for page in ["Code/a.md", "Code/app/b.md"] {
            fs::set_permissions(root.join(page), fs::Permissions::from_mode(0o000)).unwrap();
        }
        let finished = finish_journal(&root, &journal).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        for page in ["Code/a.md", "Code/app/b.md"] {
            fs::set_permissions(root.join(page), fs::Permissions::from_mode(0o644)).unwrap();
        }
        assert_eq!((finished.moved, finished.written), (1, 1), "{finished:?}");
        for named in [&finished.not_written, &status.not_written] {
            assert_eq!(named.iter().map(|(p, _)| p.as_str()).collect::<Vec<_>>(), ["Code/a.md", "Code/app/b.md"]);
            assert!(named.iter().all(|(_, why)| why.contains(".notebookignore")), "{named:?}");
        }
        assert!(finished.kept && journal.exists(), "it holds their new text");
        assert_eq!(fs::read(root.join("Code/a.md")).unwrap(), b"[n](../Note.md)\n");
        assert_eq!(fs::read(root.join("Code/app/b.md")).unwrap(), b"[n](../../Note.md)\n");
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), b"[n](./New.md)\n");
        assert!(root.join("Code/.notebook-left.tmp").exists());
    }

    #[test]
    fn finishing_makes_no_page_in_a_folder_the_app_stays_out_of() {
        let (_tmp, root, journal) = rename_workspace();
        put(&root, "Code/app/x.md", b"code\n");
        fs::create_dir_all(journal.parent().unwrap()).unwrap();
        fs::write(
            &journal,
            serde_json::json!({"version": 1, "moves": [], "writes": [
                {"path": "Code/new.md", "expectedHash": "", "newHash": fsops::hash_bytes(b"new\n"), "text": "new\n"},
            ]})
            .to_string()
            .as_bytes(),
        )
        .unwrap();
        put(&root, ignored::IGNORE_FILE, b"Code/\n");
        let finished = finish_journal(&root, &journal).unwrap();
        assert_eq!(finished.not_written.len(), 1, "{finished:?}");
        assert!(!root.join("Code/new.md").exists());
    }

    /// A crash's journal names a deleted page and one to rewrite, both in a
    /// folder in `.trash/` that is a link to the notebook's `Work/` by now, with
    /// pages of the same names and bytes there.
    #[test]
    fn finishing_follows_no_link_in_the_trash() {
        let event = ".trash/2026-10-25 14.30.00 deleted";
        let old = format!("{event}/Old");
        let moves = [mv(&format!("{old}/A.md"), &format!("{old}/B.md"))];
        let writes = [write(&format!("{old}/C.md"), "new\n", Some(b"c\n"))];
        for (moves, whole_trash) in [(&moves[..], false), (&[][..], false), (&moves[..], true), (&[][..], true)] {
            let ws = tempfile::tempdir().unwrap();
            let root = ws.path().join("ws");
            let journal = ws.path().join("journal.json");
            for dir in [old.as_str(), "Work", "Bin/2026-10-25 14.30.00 deleted/Old"] {
                put(&root, &format!("{dir}/A.md"), b"a\n");
                put(&root, &format!("{dir}/C.md"), b"c\n");
            }
            // What a crash in the middle of a write leaves there.
            put(&root, "Work/.notebook-x.tmp", b"new\n");
            put(&root, "Bin/2026-10-25 14.30.00 deleted/Old/.notebook-x.tmp", b"new\n");
            journal_only(&root, &journal, moves, &writes);
            if whole_trash {
                fs::remove_dir_all(root.join(".trash")).unwrap();
                symlink("Bin", root.join(".trash")).unwrap();
            } else {
                fs::remove_dir_all(root.join(&old)).unwrap();
                symlink("../../Work", root.join(&old)).unwrap();
            }
            let there = || (files_of(&root.join("Work")), files_of(&root.join("Bin")));
            let before = there();
            let status = journal_status(&root, &journal).unwrap();
            assert!(status.to_write.is_empty(), "{status:?}");
            let finished = finish_journal(&root, &journal).unwrap();
            assert_eq!((finished.moved, finished.written), (0, 0), "{finished:?}");
            assert_eq!(there(), before);
            // Moves wait; a page that is behind a link by now changed since; a
            // `.trash` that is one is said, and the text kept.
            if moves.is_empty() && !whole_trash {
                assert_eq!((finished.skipped.len(), finished.kept), (1, false), "{finished:?}");
            } else {
                assert!(finished.kept, "{finished:?}");
                let said = finished.stopped_at.unwrap_or_default() + &format!("{:?}", finished.not_written);
                assert!(said.contains("shortcut"), "{said}");
            }
        }
    }

    /// Its folder in `.trash/` is at its temp name, which is hidden: that is no
    /// link, so the page in it is looked at there, and is as it was.
    #[test]
    #[cfg(target_os = "macos")]
    fn a_deleted_page_whose_folder_a_crash_left_under_a_temp_name_is_looked_at_there() {
        let folder = ".trash/2026-10-25 14.30.00 deleted/Work";
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, &format!("{folder}/Old.md"), b"[w](../Work.md)\n");
        let journal = tmp.path().join("journal.json");
        crash::inside_rename(1);
        let moves = [mv(folder, &folder.replace("Work", "work"))];
        let writes = [write(&format!("{folder}/Old.md"), "[w](../work.md)\n", Some(b"[w](../Work.md)\n"))];
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        let status = journal_status(&root, &journal).unwrap();
        assert_eq!(status.still_hidden.len(), 1, "{status:?}");
        assert!(status.none_done, "{status:?}");
        let finished = finish_journal(&root, &journal).unwrap();
        assert_eq!((finished.moved, finished.written, finished.kept), (1, 1, false), "{finished:?}");
    }

    #[test]
    fn a_page_a_crash_left_under_a_temp_name_in_a_folder_the_app_stays_out_of_is_named_and_left() {
        for set_aside in [false, true] {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("ws");
            put(&root, "Code/note.md", b"n\n");
            let journal = tmp.path().join("journal.json");
            crash::inside_rename(1);
            let moves = [PageMove { from: "Code/note.md".into(), to: "Code/Note.md".into(), join: false }];
            let _ = move_pages_journaled(&root, &root, &moves, &[], Some(&journal));
            crash::after(None);
            put(&root, ignored::IGNORE_FILE, b"Code/\n");
            let before = files_of(&root);
            let hidden = if set_aside {
                let left = set_aside_journal(&root, &journal).unwrap().unwrap();
                assert!(left.back_under_old_name.is_empty() && left.back_under_new_name.is_empty(), "{left:?}");
                left.still_hidden
            } else {
                let finished = finish_journal(&root, &journal).unwrap();
                assert!(finished.stopped_at.is_some() && finished.back_under_old_name.is_empty(), "{finished:?}");
                finished.still_hidden
            };
            assert_eq!(hidden.len(), 1);
            assert_eq!(hidden[0].0, "Code/note.md");
            assert_eq!(files_of(&root), before, "set aside: {set_aside}");
        }
    }

    #[test]
    fn a_lock_that_goes_by_itself_isnt_somebodys_turn() {
        let tmp = tempfile::tempdir().unwrap();
        let journal = tmp.path().join("journal.json");
        let held = turn(&journal).unwrap();
        let goes = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            drop(held);
        });
        assert!(!is_in_use(&journal), "it was gone in a moment");
        goes.join().unwrap();
        let _held = turn(&journal).unwrap();
        assert!(is_in_use(&journal), "and one that stays is");
    }

    #[test]
    fn finishing_does_nothing_while_the_ignore_file_can_t_be_read() {
        let (_tmp, root, journal) = crashed_then_ignored(1, "x");
        fs::write(root.join(ignored::IGNORE_FILE), b"\xff\xfe").unwrap();
        let before = files_of(&root);
        for finished in [finish_journal(&root, &journal).unwrap(), journal_status(&root, &journal).unwrap()] {
            let why = format!("{:?}", finished.not_writable);
            assert!(why.contains(".notebookignore"), "{finished:?}");
            assert!(finished.kept && journal.exists());
            assert_eq!((finished.moves, finished.writes), (2, 3));
        }
        assert_eq!(files_of(&root), before);
    }

    // The review of journal-fixes (2026-12-01): a page whose write fails
    // hasn't changed since; it was said to have, and the journal holding its
    // new text was removed.
    #[test]
    fn a_page_write_that_fails_while_finishing_is_named_as_such_and_the_journal_is_kept() {
        use std::os::unix::fs::PermissionsExt;
        let (moves, writes) = rename_plan();
        let expected = {
            let (_tmp, root, journal) = rename_workspace();
            move_pages_journaled(&root, &root, &moves, &writes, Some(&journal)).unwrap();
            files_of(&root)
        };
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(2));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        // The disk refuses writes at the top level (Home.md, Projects.md).
        fs::set_permissions(&root, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(finished.skipped, Vec::<String>::new(), "they didn't change since: {finished:?}");
        let names: Vec<&str> = finished.not_written.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(names, vec!["Projects.md", "Home.md"], "{finished:?}");
        assert!(finished.not_written.iter().all(|(_, why)| !why.is_empty()));
        assert!(finished.kept && journal.exists(), "the journal holds their new text, so it is kept");
        // After a reload the banner comes from a look, which names them too
        // (the review of night2-nits: it said nothing was in its way).
        let before = files_of(&root);
        let status = journal_status(&root, &journal).unwrap();
        assert_eq!(status.to_write, vec!["Projects.md".to_owned(), "Home.md".to_owned()], "{status:?}");
        assert!(status.not_written.is_empty() && status.stopped_at.is_none() && status.only_looked, "{status:?}");
        assert_eq!((status.moves, status.moved_before), (2, 2), "{status:?}");
        assert_eq!(files_of(&root), before, "a look changes nothing");
        // Try again once the disk takes them.
        let again = finish_journal(&root, &journal).unwrap();
        assert_eq!(again.not_written, Vec::<(String, String)>::new());
        assert!(!again.kept && !journal.exists());
        assert_eq!(files_of(&root), expected);
    }

    // The review of night2-nits: a page another program replaced with a
    // link that leaves the workspace (or leads nowhere) changed since; it was
    // counted as one the disk refused, so the journal was kept for good.
    #[test]
    fn a_page_now_a_link_out_of_the_workspace_is_skipped_and_the_journal_goes() {
        let (moves, writes) = rename_plan();
        for dangling in [false, true] {
            let (tmp, root, journal) = rename_workspace();
            crash::after(Some(2));
            let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
            crash::after(None);
            let outside = tmp.path().join("outside.md");
            fs::write(&outside, b"elsewhere\n").unwrap();
            fs::remove_file(root.join("Home.md")).unwrap();
            std::os::unix::fs::symlink(&outside, root.join("Home.md")).unwrap();
            if dangling {
                fs::remove_file(&outside).unwrap();
            }
            let finished = finish_journal(&root, &journal).unwrap();
            assert_eq!(finished.skipped, vec!["Home.md".to_string()], "dangling {dangling}: {finished:?}");
            assert_eq!(finished.not_written, Vec::<(String, String)>::new(), "dangling {dangling}");
            assert!(!finished.kept && !journal.exists(), "dangling {dangling}: {finished:?}");
            if !dangling {
                assert_eq!(fs::read(&outside).unwrap(), b"elsewhere\n", "nothing outside is written");
            }
        }
    }

    // The night run's nits (2026-12-01): the note may say "no link is
    // broken" only when no step is done, and a move that can't be made may
    // be one the crash made (its old name taken again since).
    #[test]
    fn none_done_only_when_every_move_is_still_to_do() {
        let (moves, writes) = rename_plan();
        // The crash made the page's move; Obsidian made a page under its old
        // name since (a link to it was clicked).
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        put(&root, "Projects/Client A.md", b"");
        let status = journal_status(&root, &journal).unwrap();
        assert!(status.stopped_at.is_some() && !status.none_done, "a look says the same: {status:?}");
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.is_some(), "{finished:?}");
        assert_eq!(finished.moved_before, 0, "a blocked move isn't counted as made");
        assert!(!finished.none_done, "but it may be the crash's: {finished:?}");
        // Nothing made: as a crash right after the journal was written.
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        fs::rename(root.join("Projects/Client X.md"), root.join("Projects/Client A.md")).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        assert!(status.none_done && status.stopped_at.is_none(), "{status:?}");
        // Some made: not none.
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        assert!(!journal_status(&root, &journal).unwrap().none_done);
        // Pages holding their new text, though every move is still to do: the
        // crash wrote them, and its moves were undone outside the app since
        // (the review of night2-nits: nothing checked `written_before`).
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(4));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        fs::rename(root.join("Projects/Client X.md"), root.join("Projects/Client A.md")).unwrap();
        fs::rename(root.join("Projects/Client X"), root.join("Projects/Client A")).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        // Projects.md, and the page itself, which went back with its new text.
        assert_eq!((status.moved_before, status.written_before), (0, 2), "{status:?}");
        assert!(!status.none_done && status.stopped_at.is_none(), "Projects.md links to the new place: {status:?}");
    }

    // Review of 2026-12-22, finding 1: `none_done` lets the note say that the
    // notebook is as it was and that no link is broken. Every state a partly
    // failed undo can leave (bit i set: step i couldn't be put back; the moves,
    // then the writes), and the same with each page that kept its new text
    // edited since, as the app lets the person do: then it holds neither text.
    #[test]
    fn every_partly_undone_state_is_finished_and_none_done_tells_the_truth() {
        let (moves, writes) = rename_plan();
        let original = files_of(&rename_workspace().1);
        let run_it = || {
            let (tmp, root, journal) = rename_workspace();
            crash::after(Some(5));
            let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
            crash::after(None);
            (tmp, root, journal)
        };
        let expected = {
            let (_tmp, root, _journal) = run_it();
            files_of(&root)
        };
        let after = ["Projects/Client X.md", "Projects.md", "Home.md"];
        let old = ["Projects/Client A.md", "Projects.md", "Home.md"].map(|rel| RENAME_FILES.iter().find(|(p, _)| *p == rel).unwrap().1);
        let mut wrong = Vec::new();
        for stands in 0u32..32 {
            for edited in [false, true] {
                let (_tmp, root, journal) = run_it();
                for w in (0..3).rev() {
                    if stands & (1 << (2 + w)) == 0 {
                        fs::write(root.join(after[w]), old[w]).unwrap();
                    } else if edited {
                        fs::write(root.join(after[w]), format!("{}typed since\n", writes[w].text)).unwrap();
                    }
                }
                for m in (0..2).rev() {
                    if stands & (1 << m) == 0 {
                        fs::rename(root.join(&moves[m].to), root.join(&moves[m].from)).unwrap();
                    }
                }
                let as_before = files_of(&root) == original;
                let status = journal_status(&root, &journal).unwrap();
                if status.none_done != as_before {
                    wrong.push(format!("stands={stands:05b} edited={edited}: none_done={}, as before={as_before}", status.none_done));
                }
                if !edited {
                    let steps = (status.moved_before + status.written_before) as u32;
                    assert_eq!(steps, stands.count_ones(), "stands={stands:05b}: the steps it says are done: {status:?}");
                }
                let finished = finish_journal(&root, &journal).unwrap();
                assert!(!finished.kept && !journal.exists(), "stands={stands:05b} edited={edited}: {finished:?}");
                if edited {
                    let named: Vec<&str> = (0..3).filter(|w| stands & (1 << (2 + w)) != 0).map(|w| after[w as usize]).collect();
                    assert_eq!(finished.skipped, named, "stands={stands:05b}: the pages edited since are named");
                } else {
                    assert_eq!(files_of(&root), expected, "stands={stands:05b}: {finished:?}");
                }
            }
        }
        assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    }

    // A page that can't be read may hold anything, its new links too.
    #[test]
    fn none_done_is_never_said_of_a_page_that_can_t_be_read() {
        use std::os::unix::fs::PermissionsExt;
        let (moves, writes) = rename_plan();
        for page in ["Projects/Client A.md", "Home.md"] {
            let (_tmp, root, journal) = rename_workspace();
            journal_only(&root, &journal, &moves, &writes);
            assert!(journal_status(&root, &journal).unwrap().none_done);
            fs::set_permissions(root.join(page), fs::Permissions::from_mode(0o000)).unwrap();
            let status = journal_status(&root, &journal).unwrap();
            fs::set_permissions(root.join(page), fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!status.none_done, "{page}: {status:?}");
        }
    }

    // The other two ways a page can't be written while finishing: a new file
    // (no expected version, the top level's order) the disk refuses, and a
    // page that can't be read. Neither changed since.
    #[test]
    fn a_new_file_the_disk_refuses_or_a_page_that_can_t_be_read_keeps_the_journal_too() {
        use std::os::unix::fs::PermissionsExt;
        let (_tmp, root, journal) = rename_workspace();
        let moves = [mv("Home.md", "Start.md")];
        let writes = [write(ROOT_ORDER_FILE, "---\norder: [Start]\n---\n", None)];
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        assert!(!root.join(ROOT_ORDER_FILE).exists());
        fs::set_permissions(&root, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        let names: Vec<&str> = finished.not_written.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(names, vec![ROOT_ORDER_FILE], "{finished:?}");
        assert!(finished.skipped.is_empty() && finished.kept && journal.exists(), "{finished:?}");
        assert_eq!(journal_status(&root, &journal).unwrap().to_write, vec![ROOT_ORDER_FILE.to_owned()]);
        assert!(finish_journal(&root, &journal).unwrap().not_written.is_empty());
        assert!(root.join(ROOT_ORDER_FILE).exists() && !journal.exists());

        // A reorder: no moves, one page write (the review of night2-nits: the
        // note said its moves were made and its links may be broken).
        let (_tmp, root, journal) = rename_workspace();
        journal_only(&root, &journal, &[], &[write(ROOT_ORDER_FILE, "---\norder: [Projects, Home]\n---\n", None)]);
        fs::set_permissions(&root, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!((finished.moves, finished.writes, finished.kept), (0, 1, true), "{finished:?}");
        assert_eq!(finished.not_written.len(), 1, "{finished:?}");
        assert_eq!((status.moves, status.to_write.clone()), (0, vec![ROOT_ORDER_FILE.to_owned()]), "{status:?}");

        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(2));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        let home = root.join("Home.md");
        fs::set_permissions(&home, fs::Permissions::from_mode(0o000)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        fs::set_permissions(&home, fs::Permissions::from_mode(0o644)).unwrap();
        // A look names it with why, as finishing does.
        let names: Vec<&str> = status.not_written.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(names, vec!["Home.md"], "{status:?}");
        assert!(status.to_write.is_empty() && status.not_written.iter().all(|(_, why)| !why.is_empty()), "{status:?}");
        let names: Vec<&str> = finished.not_written.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(names, vec!["Home.md"], "{finished:?}");
        assert!(finished.skipped.is_empty() && finished.kept && journal.exists(), "{finished:?}");
    }

    #[test]
    fn finishing_stops_before_any_write_when_a_move_can_t_be_made_and_keeps_the_journal() {
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        // Something takes the folder's new name before the next launch.
        put(&root, "Projects/Client X/Other.md", b"other\n");
        let before = files_of(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.starts_with("Projects/Client A → Projects/Client X")), "{finished:?}");
        assert_eq!(finished.written, 0);
        // What the note says: the crash had made the page's move, nothing else.
        assert_eq!((finished.moves, finished.moved_before, finished.writes, finished.written_before), (2, 1, 3, 0), "{finished:?}");
        assert_eq!(files_of(&root), before, "nothing changed");
        assert!(journal.exists(), "kept, to try again");
    }

    #[test]
    fn finishing_removes_only_temp_files_that_hold_a_text_of_the_journal() {
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(3));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        // A write's temp file the crash left, and a page a rename through a
        // temp name had parked (other bytes), both in a folder the journal writes.
        put(&root, ".notebook-write.tmp", b"[A](./Projects/Client%20X.md)\n");
        put(&root, ".notebook-parked.tmp", b"the person's page\n");
        // Stopped right after the file was made, in the middle of its text, and right
        // after the two changed places (what the page held came out).
        let old = RENAME_FILES.iter().find(|(page, _)| *page == "Home.md").unwrap().1;
        put(&root, ".notebook-empty.tmp", b"");
        put(&root, ".notebook-part.tmp", b"[A](./Proj");
        put(&root, ".notebook-old.tmp", old.as_bytes());
        // Another program's version that came out of a page, and isn't in it.
        put(&root, ".notebook-theirs.tmp", format!("{old}theirs\n").as_bytes());
        finish_journal(&root, &journal).unwrap();
        for name in ["write", "empty", "part", "old"] {
            assert!(!root.join(format!(".notebook-{name}.tmp")).exists(), "the {name} leftover goes");
        }
        assert_eq!(fs::read(root.join(".notebook-theirs.tmp")).unwrap(), format!("{old}theirs\n").as_bytes());
        assert_eq!(fs::read(root.join(".notebook-parked.tmp")).unwrap(), b"the person's page\n", "the parked page stays");
    }

    /// A page locked in Finder, or in a folder that can't be changed: the
    /// error says which, and what was done is put back.
    #[test]
    #[cfg(target_os = "macos")]
    fn an_entry_the_disk_refuses_to_change_or_move_is_named_and_nothing_is_changed() {
        let (_ws, root, _) = rename_workspace();
        let (moves, writes) = rename_plan();
        let lock = |flag: &str, rel: &str| assert!(std::process::Command::new("chflags").arg(flag).arg(root.join(rel)).status().unwrap().success());
        let before = files_of(&root);
        let run = |rel: &str, step: &str| {
            lock("uchg", rel);
            let result = move_pages(&root, &root, &moves, &writes);
            lock("nouchg", rel);
            let Err(FsError::Io { message }) = result else { panic!("{rel}: {result:?}") };
            assert!(message.starts_with(&format!("“{rel}” can't be {step} (")) && message.contains("Nothing was changed."), "{message}");
            assert_eq!(files_of(&root), before);
        };
        run(&moves[0].from, "moved");
        let unmoved = writes.iter().find(|w| !moves.iter().any(|m| w.path.starts_with(&m.from))).unwrap();
        run(&unmoved.path, "changed");
    }

    #[test]
    fn no_journal_nothing_to_finish() {
        let (_tmp, root, journal) = rename_workspace();
        assert_eq!(finish_journal(&root, &journal), None);
    }

    #[test]
    fn a_failed_step_is_undone_and_leaves_no_journal() {
        let (moves, mut writes) = rename_plan();
        writes[2].expected_hash = "not the page".into();
        let (_tmp, root, journal) = rename_workspace();
        let before = files_of(&root);
        assert!(move_pages_journaled(&root, &root, &moves, &writes, Some(&journal)).is_err());
        assert_eq!(files_of(&root), before);
        assert!(!journal.exists());
    }

    // Gate review, 2026-12-22 (gate1-data-safety.md, finding 2): a step fails
    // and so does putting back the ones before it, as when the disk goes away
    // or fills half way. The journal is the only record of the rest.
    #[test]
    #[cfg(target_os = "macos")]
    fn an_operation_that_can_t_be_put_back_keeps_its_journal() {
        let chmod = |args: &[&str], dir: &Path| {
            let done = std::process::Command::new("/bin/chmod").args(args).arg(dir).status().unwrap();
            assert!(done.success(), "chmod {args:?}");
        };
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, "Locked/A.md", b"a\n");
        put(&root, "Home.md", b"[A](./Locked/A.md)\n");
        put(&root, "Zed/Other.md", b"[A](../Locked/A.md)\n");
        let journal = tmp.path().join("app-data/journal/ws.json");
        let before = files_of(&root);
        // Zed takes no new file (the write's temp file); Locked lets an entry
        // out and not back in.
        for dir in ["Zed", "Locked"] {
            chmod(&["+a", "everyone deny add_file"], &root.join(dir));
        }
        let moves = [mv("Locked/A.md", "A.md")];
        let writes = [
            write("Home.md", "[A](./A.md)\n", Some(b"[A](./Locked/A.md)\n")),
            write("Zed/Other.md", "[A](../A.md)\n", Some(b"[A](../Locked/A.md)\n")),
        ];
        let failed = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        for dir in ["Zed", "Locked"] {
            chmod(&["-N"], &root.join(dir));
        }
        let after = files_of(&root);
        assert_ne!(after, before, "the test's folders let everything be put back");
        assert!(
            journal.exists(),
            "left half done with no journal to finish it: {:?}",
            after.keys().collect::<Vec<_>>()
        );
        // The error says what stands: the page moved, Home.md is as it was.
        let Err(FsError::HalfDone { cause, moved, written, kept }) = failed else {
            panic!("{failed:?}");
        };
        // What failed is named, without the word that nothing was changed.
        let said = describe(&cause);
        assert!(said.starts_with("“Zed/Other.md” can't be changed (") && !said.contains("Nothing"), "{said}");
        assert_eq!(moved, [("Locked/A.md".to_owned(), "A.md".to_owned())]);
        assert!(written.is_empty() && kept, "{written:?} {kept}");
        // Nothing replaces the journal meanwhile, and it says how far it got.
        let other = [mv("Home.md", "Start.md")];
        assert_eq!(move_pages_journaled(&root, &root, &other, &[], Some(&journal)), Err(FsError::Unfinished));
        let status = journal_status(&root, &journal).unwrap();
        assert_eq!((status.moved_before, status.written_before), (1, 0), "{status:?}");
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(!finished.kept && !journal.exists(), "{finished:?}");
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), b"[A](./A.md)\n");
        assert_eq!(fs::read(root.join("Zed/Other.md")).unwrap(), b"[A](../A.md)\n");
    }

    /// A step's record, as `apply` keeps it: `page` was written `new` over `old`.
    #[cfg(target_os = "macos")]
    fn replaced<'a>(file: PathBuf, old: &[u8], new: &'a [u8]) -> Written<'a> {
        Written::Replaced { file, old: old.to_vec(), new }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn undo_names_what_it_can_t_put_back_and_puts_back_the_rest() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        put(&root, "New/A.md", b"new\n");
        put(&root, "New/A/Sub.md", b"new\n");
        put(&root, "New/Shut.md", b"new\n");
        fs::set_permissions(root.join("New/Shut.md"), fs::Permissions::from_mode(0o000)).unwrap();
        put(&root, "Open.md", b"new\n");
        put(&root, "Later.md", b"changed since\n");
        put(&root, "Names/.notebook-x.tmp", b"notes\n");
        fs::create_dir(root.join("Old")).unwrap();
        // Nothing can be put into these two any more; entries still leave them.
        for dir in ["New", "New/A", "Names"] {
            let deny = std::process::Command::new("/bin/chmod").args(["+a", "everyone deny add_file"]).arg(root.join(dir)).status();
            assert!(deny.unwrap().success());
        }
        let done = Done {
            made: Vec::new(),
            moved: vec![
                (root.join("Old/A.md"), root.join("New/A.md"), None),
                (root.join("Gone/A"), root.join("New/A"), None),
                (root.join("Old/Shut.md"), root.join("New/Shut.md"), None),
            ],
            parked: Some((root.join("Names/Notes.md"), root.join("Names/.notebook-x.tmp"))),
            written: vec![
                replaced(root.join("New/A.md"), b"old\n", b"new\n"),
                replaced(root.join("New/A/Sub.md"), b"old\n", b"new\n"),
                replaced(root.join("New/Shut.md"), b"old\n", b"new\n"),
                replaced(root.join("Open.md"), b"old\n", b"new\n"),
                replaced(root.join("Later.md"), b"old\n", b"new\n"),
            ],
        };
        let error = done.undo(&root).error(FsError::Unfinished, None, &root);
        let pair = |from: &str, now: &str| (from.to_owned(), now.to_owned());
        assert_eq!(
            error,
            FsError::HalfDone {
                cause: Box::new(FsError::Unfinished),
                // The folder it came from is gone; a page is under its temp name.
                moved: vec![pair("Gone/A", "New/A"), pair("Names/Notes.md", "Names/.notebook-x.tmp")],
                // Where each is now: Shut.md can't be read, and went back so.
                written: vec!["New/A/Sub.md".to_owned(), "Old/Shut.md".to_owned()],
                kept: false,
            }
        );
        // Its old text couldn't be written where it was, and could once it was back.
        assert_eq!(fs::read(root.join("Old/A.md")).unwrap(), b"old\n");
        assert_eq!(fs::read(root.join("Open.md")).unwrap(), b"old\n");
        assert_eq!(fs::read(root.join("Later.md")).unwrap(), b"changed since\n");
    }

    #[test]
    fn undo_says_everything_stands_when_the_disk_is_gone() {
        // An unplugged drive: nothing can be read, so nothing is known to be back.
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Volume");
        let done = Done {
            moved: vec![(root.join("A.md"), root.join("B.md"), None)],
            written: vec![
                Written::Replaced { file: root.join("Home.md"), old: b"old\n".to_vec(), new: b"new\n" },
                Written::Made { file: root.join(ROOT_ORDER_FILE), made: None },
            ],
            ..Done::default()
        };
        let stands = done.undo(&root);
        assert_eq!(stands.moved, [(root.join("A.md"), root.join("B.md"))]);
        assert_eq!(stands.written, [root.join("Home.md"), root.join(ROOT_ORDER_FILE)]);
    }

    // Gate review, 2026-12-22 (gate1-data-safety.md, finding 4): one rename
    // writes every page that links to it.
    #[test]
    #[cfg(target_os = "macos")]
    fn a_rename_keeps_the_creation_date_of_the_pages_whose_links_it_changes() {
        use std::os::darwin::fs::FileTimesExt;
        use std::time::{Duration, SystemTime};
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        let in_2020 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_577_880_000);
        let home = fs::File::options().write(true).open(root.join("Home.md")).unwrap();
        home.set_times(fs::FileTimes::new().set_created(in_2020)).unwrap();
        drop(home);
        assert_eq!(fs::metadata(root.join("Home.md")).unwrap().created().unwrap(), in_2020);
        move_pages_journaled(&root, &root, &moves, &writes, Some(&journal)).unwrap();
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), b"[A](./Projects/Client%20X.md) [[Client X]]\n");
        assert_eq!(fs::metadata(root.join("Home.md")).unwrap().created().unwrap(), in_2020);
    }

    /// The journal of an operation a crash stopped right after writing it,
    /// before its first step: nothing in the workspace was changed.
    #[test]
    fn finishing_changes_nothing_when_a_move_can_t_be_made_even_one_the_crash_never_reached() {
        // The review of 2026-11-24: finishing made the first move, then
        // stopped at the second, turning a crash that had changed nothing
        // into a half-done rename.
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        journal_only(&root, &journal, &moves, &writes);
        // Something takes the folder's new name before the next launch.
        put(&root, "Projects/Client X/Other.md", b"other\n");
        let before = files_of(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.starts_with("Projects/Client A → Projects/Client X")), "{finished:?}");
        assert_eq!((finished.moved, finished.written), (0, 0));
        assert_eq!((finished.moves, finished.moved_before, finished.writes, finished.written_before), (2, 0, 3, 0), "{finished:?}");
        assert_eq!((finished.put_back.len(), finished.not_put_back.len(), finished.back_under_old_name.len()), (0, 0, 0), "{finished:?}");
        assert_eq!(files_of(&root), before, "nothing changed, the page's own move included");
        assert!(journal.exists(), "kept, to try again");
    }

    #[test]
    fn a_move_finishing_can_t_make_puts_back_the_ones_it_made() {
        // Both moves can be made by what is there, but the second one's
        // folder takes nothing new (its permissions): the first is put back.
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, "A.md", b"a\n");
        put(&root, "B.md", b"b\n");
        put(&root, "One/Keep.md", b"k\n");
        put(&root, "Two/Keep.md", b"k\n");
        let journal = tmp.path().join("app-data/journal/ws.json");
        journal_only(&root, &journal, &[mv("A.md", "One/A.md"), mv("B.md", "Two/B.md")], &[]);
        let before = files_of(&root);
        let two = root.join("Two");
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&two, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        fs::set_permissions(&two, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.starts_with("B.md → Two/B.md")), "{finished:?}");
        assert_eq!(finished.moved, 0, "{finished:?}");
        assert_eq!(finished.put_back, ["A.md → One/A.md"], "{finished:?}");
        assert_eq!(finished.not_put_back, Vec::<String>::new());
        assert_eq!(files_of(&root), before, "A.md is back");
        assert!(journal.exists(), "kept, to try again");
    }

    #[test]
    fn a_journal_kept_after_a_stopped_finish_is_never_replaced_the_next_operation_is_refused() {
        // The review of 2026-11-24: the next rename, move, restore or
        // reorder wrote its own journal over the kept one, then removed it.
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        put(&root, "Projects/Client X/Other.md", b"other\n");
        put(&root, ".trash/2026-10-25 14.30.00 deleted/Old.md", b"old\n");
        assert!(finish_journal(&root, &journal).unwrap().stopped_at.is_some());
        let kept = fs::read(&journal).unwrap();
        let before = files_of(&root);

        let rename = move_pages_journaled(&root, &root, &[mv("Home.md", "Start.md")], &[], Some(&journal));
        let reorder = [write(ROOT_ORDER_FILE, "---\norder: [Home]\n---\n", None)];
        let reordered = move_pages_journaled(&root, &root, &[], &reorder, Some(&journal));
        let restore = [mv(".trash/2026-10-25 14.30.00 deleted/Old.md", "Old.md")];
        let restored = restore_pages_journaled(&root, &root, &restore, &[], Some(&journal));
        for (what, result) in [("rename", rename), ("reorder", reordered), ("restore", restored)] {
            assert_eq!(result, Err(FsError::Unfinished), "{what}");
        }
        assert_eq!(fs::read(&journal).unwrap(), kept, "the kept journal is as it was");
        assert_eq!(files_of(&root), before, "nothing changed");
        // One planned on another folder (opened meanwhile) is refused for
        // that first, as without a journal: the app drops it silently, and
        // the test bridge must answer the same (night run nits, 2026-12-01).
        let other = root.with_file_name("other");
        let elsewhere = [
            move_pages_journaled(&root, &other, &[mv("Home.md", "Start.md")], &[], Some(&journal)).err(),
            restore_pages_journaled(&root, &other, &restore, &[], Some(&journal)).err(),
            create_page_journaled(&root, &other, "New.md", "", &reorder, Some(&journal)).err(),
        ];
        assert_eq!(elsewhere, [Some(FsError::WorkspaceChanged), Some(FsError::WorkspaceChanged), Some(FsError::WorkspaceChanged)]);
        // In a workspace open read-only, each is refused for that before the
        // journal, a new page that rewrites links too (the review of
        // night2-nits: it looked for the journal first, and the test bridge
        // did so for all three).
        put(&root, ".notebook-app/format.json", b"{\"format\": \"99.0\"}\n");
        let read_only = [
            move_pages_journaled(&root, &root, &[mv("Home.md", "Start.md")], &[], Some(&journal)).err(),
            restore_pages_journaled(&root, &root, &restore, &[], Some(&journal)).err(),
            create_page_journaled(&root, &root, "New.md", "", &reorder, Some(&journal)).err(),
        ];
        let newer = Some(FsError::ReadOnly { format: "99.0".into() });
        assert_eq!(read_only, [newer.clone(), newer.clone(), newer]);
        fs::remove_dir_all(root.join(".notebook-app")).unwrap();

        // Once what was in the way is gone, it is finished, and the next
        // operation goes on.
        fs::remove_file(root.join("Projects/Client X/Other.md")).unwrap();
        fs::remove_dir(root.join("Projects/Client X")).unwrap();
        assert_eq!(finish_journal(&root, &journal).unwrap().stopped_at, None);
        move_pages_journaled(&root, &root, &[mv("Home.md", "Start.md")], &[], Some(&journal)).unwrap();
        assert!(root.join("Start.md").exists());
        assert!(!journal.exists());
    }

    // The review of night2-nits: Move to trash still runs while a journal is
    // kept, and a page a move still needs, sent to .trash/, stopped every Try
    // again at that move ("neither is there"); only Leave it unfinished got
    // out. Such a delete is refused now; any other still goes, what is in a
    // move's way included (deleting it is how the person clears it).
    #[test]
    fn a_delete_that_takes_what_a_kept_journal_still_needs_is_refused() {
        let (moves, writes) = rename_plan();
        let kept = |done: Option<usize>| {
            let (tmp, root, journal) = rename_workspace();
            match done {
                Some(k) => {
                    crash::after(Some(k));
                    let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
                    crash::after(None);
                }
                None => journal_only(&root, &journal, &moves, &writes),
            }
            (tmp, root, journal)
        };
        let trash = |root: &Path, journal: &Path, rels: &[&str]| move_to_trash_journaled(root, root, rels, "2026-12-01 10.00.00", Some(journal));

        // The crash made the page's move: the page at its new name, the
        // folder still at its old one, and anything above them, are needed.
        let (_tmp, root, journal) = kept(Some(1));
        let before = files_of(&root);
        for rels in [&["Projects/Client X.md"][..], &["Projects/Client A"], &["Projects.md", "Projects"], &["projects/client x.md"]] {
            assert_eq!(trash(&root, &journal, rels), Err(FsError::Unfinished), "{rels:?}");
        }
        assert_eq!(files_of(&root), before, "nothing went");
        // A page it only writes, or one it doesn't touch, still goes.
        trash(&root, &journal, &["Home.md"]).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.is_none() && !finished.kept, "{finished:?}");
        assert_eq!(finished.skipped, ["Home.md"], "gone since, so left: {finished:?}");

        // Nothing done yet: the entries at their old names are needed.
        let (_tmp, root, journal) = kept(None);
        assert_eq!(trash(&root, &journal, &["Projects/Client A.md", "Projects/Client A"]), Err(FsError::Unfinished));

        // What is in a move's way can be deleted, and Try again then finishes.
        let (_tmp, root, journal) = kept(Some(1));
        put(&root, "Projects/Client X/Other.md", b"other\n");
        assert!(finish_journal(&root, &journal).unwrap().stopped_at.is_some());
        trash(&root, &journal, &["Projects/Client X"]).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.is_none() && !finished.kept, "{finished:?}");

        // A page a crash left under its temp name: the folder holding it.
        let (_tmp, root, journal, _, _, temp) = parked_rename("Sub");
        assert_eq!(trash(&root, &journal, &["Sub"]), Err(FsError::Unfinished));
        assert!(root.join(&temp).exists());

        // A journal that can't be read needs nothing that way: Try again can't
        // finish it anyway, and Leave it unfinished is the way out.
        let (_tmp, root, journal) = kept(Some(1));
        fs::write(&journal, b"{ not a journal").unwrap();
        trash(&root, &journal, &["Projects/Client X.md"]).unwrap();

        // Refused for another folder and in a workspace open read-only first,
        // as every operation is.
        let (_tmp, root, journal) = kept(Some(1));
        let other = root.with_file_name("other");
        assert_eq!(move_to_trash_journaled(&root, &other, &["Projects/Client X.md"], "2026-12-01 10.00.00", Some(&journal)), Err(FsError::WorkspaceChanged));
        put(&root, ".notebook-app/format.json", b"{\"format\": \"99.0\"}\n");
        assert_eq!(trash(&root, &journal, &["Projects/Client X.md"]), Err(FsError::ReadOnly { format: "99.0".into() }));
    }

    // The review of nits-what: a page a crash left under its temp name whose
    // move can't be made now (a new, empty `Notes.md` took its name since:
    // Obsidian makes one when a link to it is clicked) was needed by nothing,
    // so deleting its folder sent it to .trash/; every Try again then stopped
    // at "neither is there", and after Leave it unfinished and a restore it
    // was back under the temp name, hidden, with nothing naming it.
    #[test]
    fn a_delete_that_takes_a_page_hidden_under_its_temp_name_is_refused_while_its_move_is_blocked() {
        let (_tmp, root, journal, to, new_home, temp) = parked_rename("Sub");
        put(&root, "Sub/Notes.md", b"");
        let status = journal_status(&root, &journal).unwrap();
        assert!(status.stopped_at.as_deref().is_some_and(|s| s.contains("both taken")), "{status:?}");
        assert_eq!(status.still_hidden, [("Sub/Notes.md".to_owned(), temp.clone())], "{status:?}");
        let trash = |rels: &[&str]| move_to_trash_journaled(&root, &root, rels, "2026-12-01 10.00.00", Some(&journal));

        let before = files_of(&root);
        for rels in [&["Sub"][..], &["sub"], &[temp.as_str()], &["Home.md", "Sub/"]] {
            assert_eq!(trash(rels), Err(FsError::Unfinished), "{rels:?}");
        }
        assert_eq!(files_of(&root), before, "nothing went");
        assert_eq!(fs::read(root.join(&temp)).unwrap(), b"n\n");

        // What is in its way still goes, and Try again then finishes.
        trash(&["Sub/Notes.md"]).unwrap();
        let done = finish_journal(&root, &journal).unwrap();
        assert_eq!((done.stopped_at.as_deref(), done.kept), (None, false), "{done:?}");
        assert!(all_in(&root).contains(&to), "spelled as planned: {:?}", all_in(&root));
        assert_eq!(fs::read(root.join(&to)).unwrap(), b"n\n");
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), new_home.as_bytes());
        assert!(!all_in(&root).iter().any(|p| p.ends_with(".tmp")), "{:?}", all_in(&root));
        assert!(!journal.exists());
    }

    /// Whether the disk `dir` is on ignores letter case (the Mac's own does).
    fn ignores_case(dir: &Path) -> bool {
        put(dir, "Case probe", b"");
        let ignores = dir.join("CASE PROBE").exists();
        fs::remove_file(dir.join("Case probe")).unwrap();
        ignores
    }

    #[test]
    fn a_crash_between_the_two_renames_through_a_temp_name_is_finished_from_where_the_entry_waits() {
        // The review of 2026-11-24: a rename in letter case goes through a
        // temp name; a crash between its two renames left the page, or its
        // whole folder, under `.notebook-*.tmp`, and finishing never brought
        // it back. On a disk that tells letter cases apart the same rename
        // goes onto the page's own name, which goes through a temp name too.
        let files: &[(&str, &[u8])] = &[("Notes.md", b"n\n"), ("Notes/Sub.md", b"s\n"), ("Home.md", b"[N](./Notes.md)\n")];
        let probe = tempfile::tempdir().unwrap();
        let (page, folder) = if ignores_case(probe.path()) { ("notes.md", "notes") } else { ("Notes.md", "Notes") };
        let moves = [mv("Notes.md", page), mv("Notes", folder)];
        let new_home = format!("[N](./{page})\n");
        let writes = [write("Home.md", &new_home, Some(b"[N](./Notes.md)\n"))];
        let workspace = || {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("ws");
            for (rel, bytes) in files {
                put(&root, rel, bytes);
            }
            let journal = tmp.path().join("app-data/journal/ws.json");
            (tmp, root, journal)
        };
        let expected = {
            let (_tmp, root, journal) = workspace();
            move_pages_journaled(&root, &root, &moves, &writes, Some(&journal)).unwrap();
            all_in(&root).into_iter().map(|p| (p.clone(), fs::read(root.join(&p)).ok())).collect::<Vec<_>>()
        };
        // The page's rename, then its folder's.
        for n in 1..=2 {
            let (_tmp, root, journal) = workspace();
            crash::inside_rename(n);
            let crashed = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
            crash::after(None);
            assert!(crashed.is_err(), "crash inside rename {n}");
            assert!(
                all_in(&root).iter().any(|p| p.starts_with(".notebook-") && p.ends_with(".tmp")),
                "the entry waits under a temp name (rename {n}): {:?}",
                all_in(&root)
            );
            let finished = finish_journal(&root, &journal).expect("a journal");
            assert_eq!(finished.stopped_at, None, "rename {n}: {finished:?}");
            let now = all_in(&root).into_iter().map(|p| (p.clone(), fs::read(root.join(&p)).ok())).collect::<Vec<_>>();
            assert_eq!(now, expected, "finished, spelled as planned, no temp name left (rename {n})");
            assert!(!journal.exists());
        }
    }

    #[test]
    fn a_page_a_crash_left_under_a_temp_name_comes_back_under_its_old_name_when_finishing_stops() {
        // The page's rename stopped half way; then its folder went (another
        // program), so the folder's move can't be made: nothing is made, but
        // the page doesn't stay hidden under a temp name.
        let probe = tempfile::tempdir().unwrap();
        let (page, folder) = if ignores_case(probe.path()) { ("notes.md", "notes") } else { ("Notes.md", "Notes") };
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, "Notes.md", b"n\n");
        put(&root, "Notes/Sub.md", b"s\n");
        let journal = tmp.path().join("app-data/journal/ws.json");
        crash::inside_rename(1);
        let _ = move_pages_journaled(&root, &root, &[mv("Notes.md", page), mv("Notes", folder)], &[], Some(&journal));
        crash::after(None);
        fs::rename(root.join("Notes"), tmp.path().join("Elsewhere")).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.contains("neither is there")), "{finished:?}");
        assert_eq!(finished.back_under_old_name, ["Notes.md"], "{finished:?}");
        assert_eq!(finished.put_back, Vec::<String>::new());
        assert_eq!(all_in(&root), ["Notes.md"]);
        assert_eq!(fs::read(root.join("Notes.md")).unwrap(), b"n\n");
        assert!(journal.exists(), "kept, to try again");
    }

    #[test]
    fn a_kept_journal_left_unfinished_is_kept_under_another_name_and_operations_go_on() {
        let (_tmp, root, journal) = rename_workspace();
        fs::create_dir_all(journal.parent().unwrap()).unwrap();
        fs::write(&journal, b"{ not a journal").unwrap();
        let aside = set_aside_journal(&root, &journal).unwrap().expect("set aside").kept_at;
        assert_eq!(aside.parent(), journal.parent());
        assert!(aside.file_name().unwrap().to_string_lossy().starts_with("ws.left-"), "{aside:?}");
        assert_eq!(fs::read(&aside).unwrap(), b"{ not a journal");
        assert!(!journal.exists());
        assert_eq!(set_aside_journal(&root, &journal), Ok(None), "nothing more to set aside");
        // A second one in the same second gets another name.
        fs::write(&journal, b"second").unwrap();
        let second = set_aside_journal(&root, &journal).unwrap().unwrap().kept_at;
        assert_ne!(second, aside);
        assert_eq!(fs::read(&aside).unwrap(), b"{ not a journal");
        assert_eq!(fs::read(&second).unwrap(), b"second");
        move_pages_journaled(&root, &root, &[mv("Home.md", "Start.md")], &[], Some(&journal)).unwrap();
        assert!(root.join("Start.md").exists());
    }

    #[test]
    fn a_new_page_that_rewrites_links_waits_for_a_kept_journal_and_a_plain_one_doesn_t() {
        let (_tmp, root, journal) = rename_workspace();
        fs::create_dir_all(journal.parent().unwrap()).unwrap();
        fs::write(&journal, b"{ not a journal").unwrap();
        let before = files_of(&root);
        let home = fs::read_to_string(root.join("Home.md")).unwrap();
        let writes = [PageWrite { path: "Home.md".into(), text: format!("{home}x\n"), expected_hash: fsops::hash_bytes(home.as_bytes()) }];
        let result = create_page_journaled(&root, &root, "New.md", "", &writes, Some(&journal));
        assert_eq!(result, Err(FsError::Unfinished));
        assert_eq!(files_of(&root), before);
        create_page_journaled(&root, &root, "Plain.md", "", &[], Some(&journal)).unwrap();
        assert!(root.join("Plain.md").exists());
        assert_eq!(fs::read(&journal).unwrap(), b"{ not a journal");
    }

    #[test]
    fn a_journal_that_can_t_be_read_is_kept_and_the_next_operation_is_refused() {
        let (_tmp, root, journal) = rename_workspace();
        fs::create_dir_all(journal.parent().unwrap()).unwrap();
        fs::write(&journal, b"{ not a journal").unwrap();
        assert!(finish_journal(&root, &journal).unwrap().unreadable.is_some());
        let before = files_of(&root);
        let result = move_pages_journaled(&root, &root, &[mv("Home.md", "Start.md")], &[], Some(&journal));
        assert_eq!(result, Err(FsError::Unfinished));
        assert_eq!(fs::read(&journal).unwrap(), b"{ not a journal");
        assert_eq!(files_of(&root), before);
    }

    // --- The review of journal-fixes (2026-12-01).

    /// A letter-case rename of `Notes.md` (onto its own name on a disk that
    /// tells letter cases apart) that a crash stopped between its two
    /// renames, with Home.md's link rewritten by it. The workspace, the
    /// journal, the new name, Home.md's new text, and the temp name the page
    /// waits under.
    fn parked_rename(dir: &str) -> (tempfile::TempDir, PathBuf, PathBuf, String, String, String) {
        let probe = tempfile::tempdir().unwrap();
        let name = if ignores_case(probe.path()) { "notes.md" } else { "Notes.md" };
        let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
        let (from, to) = (format!("{prefix}Notes.md"), format!("{prefix}{name}"));
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        put(&root, &from, b"n\n");
        let home = format!("[N](./{from})\n");
        let new_home = format!("[N](./{to})\n");
        put(&root, "Home.md", home.as_bytes());
        let journal = tmp.path().join("app-data/journal/ws.json");
        crash::inside_rename(1);
        let crashed = move_pages_journaled(&root, &root, &[mv(&from, &to)], &[write("Home.md", &new_home, Some(home.as_bytes()))], Some(&journal));
        crash::after(None);
        assert!(crashed.is_err());
        let temp = all_in(&root)
            .into_iter()
            .find(|p| last_segment(p).starts_with(".notebook-") && p.ends_with(".tmp"))
            .expect("the page waits under a temp name");
        (tmp, root, journal, to, new_home, temp)
    }

    #[test]
    fn a_page_left_under_its_temp_name_whose_name_was_taken_since_stays_there_and_is_named() {
        // The crash left the page at `.notebook-*.tmp`; then a click on a link
        // to it in Obsidian made a new, empty `Notes.md`. Finishing can't put
        // the page anywhere: it stays where it is (once that name is free,
        // finishing puts it where the journal says) and the note names it.
        let (_tmp, root, journal, to, new_home, temp) = parked_rename("");
        put(&root, "Notes.md", b"");
        let before = files_of(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.contains("both taken")), "{finished:?}");
        assert_eq!(finished.still_hidden, [("Notes.md".to_owned(), temp.clone())], "{finished:?}");
        assert_eq!(finished.back_under_old_name, Vec::<String>::new());
        assert!(finished.kept, "{finished:?}");
        assert_eq!(files_of(&root), before, "nothing moved");
        assert_eq!(fs::read(root.join(&temp)).unwrap(), b"n\n", "the page is where the note says");
        // Tried again while the new page is there: the same.
        let again = finish_journal(&root, &journal).unwrap();
        assert_eq!(again.still_hidden, [("Notes.md".to_owned(), temp.clone())], "{again:?}");
        assert_eq!(files_of(&root), before);
        // Once it's gone, finishing puts the page where the journal says.
        fs::remove_file(root.join("Notes.md")).unwrap();
        let done = finish_journal(&root, &journal).unwrap();
        assert_eq!((done.stopped_at.as_deref(), done.kept), (None, false), "{done:?}");
        assert!(all_in(&root).contains(&to), "spelled as planned: {:?}", all_in(&root));
        assert_eq!(fs::read(root.join(&to)).unwrap(), b"n\n");
        assert_eq!(fs::read(root.join("Home.md")).unwrap(), new_home.as_bytes());
        assert!(!all_in(&root).iter().any(|p| p.ends_with(".tmp")), "{:?}", all_in(&root));
        assert!(!journal.exists());
    }

    #[test]
    fn a_page_still_under_its_temp_name_after_a_step_of_finishing_failed_is_named() {
        // Finishing moves the page on from its temp name, but its folder
        // takes no change (its permissions): the page stays there, and the
        // note says where.
        let (_tmp, root, journal, to, _, temp) = parked_rename("Sub");
        let sub = root.join("Sub");
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&sub, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        fs::set_permissions(&sub, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(finished.stopped_at.as_deref().is_some_and(|s| s.starts_with(&format!("Sub/Notes.md → {to}"))), "{finished:?}");
        assert_eq!(finished.still_hidden, [("Sub/Notes.md".to_owned(), temp.clone())], "{finished:?}");
        assert!(finished.kept && journal.exists());
        assert_eq!(fs::read(root.join(&temp)).unwrap(), b"n\n");
    }

    #[test]
    fn a_workspace_that_can_t_be_changed_now_is_left_as_it_is_and_the_journal_kept() {
        // Its format is newer than the app's (another device upgraded it):
        // it opens read-only, and finishing changes nothing in it, not even
        // a page waiting under a temp name.
        let newer = |root: &Path| put(root, ".notebook-app/format.json", b"{\"format\": \"99.0\"}\n");
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        newer(&root);
        let (before, kept) = (files_of(&root), fs::read(&journal).unwrap());
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(matches!(finished.not_writable, Some(FsError::ReadOnly { .. })), "{finished:?}");
        assert!(finished.kept && finished.stopped_at.is_none(), "{finished:?}");
        assert!(!finished.none_done, "the crash made a move: {finished:?}");
        assert_eq!(files_of(&root), before);
        assert_eq!(fs::read(&journal).unwrap(), kept);
        // Nothing done yet (a crash right after the journal was written): the
        // note may say no link is broken (`journalNoteText`'s read-only text).
        let (_tmp, root, journal) = rename_workspace();
        journal_only(&root, &journal, &moves, &writes);
        newer(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(matches!(finished.not_writable, Some(FsError::ReadOnly { .. })) && finished.none_done, "{finished:?}");

        let (_tmp, root, journal, _, _, temp) = parked_rename("");
        newer(&root);
        let before = files_of(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert!(matches!(finished.not_writable, Some(FsError::ReadOnly { .. })), "{finished:?}");
        assert_eq!(finished.still_hidden, [("Notes.md".to_owned(), temp)], "{finished:?}");
        assert_eq!(files_of(&root), before, "the page stays under its temp name");
    }

    #[test]
    fn a_journal_finishing_couldn_t_remove_is_said_and_kept() {
        // Its folder takes no change: the operation is finished, but the
        // journal stays, so the note says so (page operations wait for it).
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        let dir = journal.parent().unwrap().to_path_buf();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let finished = finish_journal(&root, &journal).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(finished.stopped_at, None, "{finished:?}");
        assert_eq!((finished.moved, finished.written), (1, 3), "{finished:?}");
        assert!(finished.not_removed.is_some() && finished.kept, "{finished:?}");
        assert!(journal.exists());
    }

    #[test]
    fn the_status_of_a_kept_journal_says_what_finishing_would_meet_and_changes_nothing() {
        let (moves, writes) = rename_plan();
        let (_tmp, root, journal) = rename_workspace();
        assert_eq!(journal_status(&root, &journal), None, "none kept");
        crash::after(Some(1));
        let _ = move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
        crash::after(None);
        let unchanged = |root: &Path, before: &std::collections::BTreeMap<String, Vec<u8>>, kept: &[u8]| {
            assert_eq!(&files_of(root), before);
            assert_eq!(fs::read(&journal).unwrap(), kept);
        };
        let (before, kept) = (files_of(&root), fs::read(&journal).unwrap());
        let status = journal_status(&root, &journal).expect("kept");
        assert!(status.kept && status.only_looked, "{status:?}");
        assert_eq!(status.stopped_at, None, "nothing in its way: {status:?}");
        assert_eq!((status.moves, status.moved_before, status.writes, status.written_before), (2, 1, 3, 0), "{status:?}");
        unchanged(&root, &before, &kept);
        // Something in its way: said as finishing would.
        put(&root, "Projects/Client X/Other.md", b"other\n");
        let before = files_of(&root);
        let status = journal_status(&root, &journal).unwrap();
        assert!(status.stopped_at.as_deref().is_some_and(|s| s.starts_with("Projects/Client A → Projects/Client X: both are there")), "{status:?}");
        unchanged(&root, &before, &kept);
        // One that can't be read.
        fs::write(&journal, b"{ not a journal").unwrap();
        let status = journal_status(&root, &journal).unwrap();
        assert!(status.unreadable.is_some() && status.kept, "{status:?}");

        // A page waiting under a temp name is named, and stays there.
        let (_tmp, root, journal, _, _, temp) = parked_rename("");
        let (before, kept) = (files_of(&root), fs::read(&journal).unwrap());
        let status = journal_status(&root, &journal).unwrap();
        assert_eq!(status.still_hidden, [("Notes.md".to_owned(), temp)], "{status:?}");
        assert_eq!(files_of(&root), before);
        assert_eq!(fs::read(&journal).unwrap(), kept);

        // A journal an operation that went through couldn't remove: nothing
        // in its way, and finishing it removes it, changing nothing else.
        let (_tmp, root, journal) = rename_workspace();
        journal_only(&root, &journal, &moves, &writes);
        move_pages(&root, &root, &moves, &writes).unwrap();
        let status = journal_status(&root, &journal).unwrap();
        assert_eq!((status.stopped_at.as_deref(), status.moved_before, status.written_before), (None, 2, 3), "{status:?}");
        let before = files_of(&root);
        let finished = finish_journal(&root, &journal).unwrap();
        assert_eq!((finished.moved, finished.written, finished.kept), (0, 0, false), "{finished:?}");
        assert_eq!(files_of(&root), before);
        assert!(!journal.exists());
    }

    #[test]
    fn leaving_it_unfinished_brings_a_page_out_from_under_its_temp_name() {
        // Left unfinished, nothing will finish it: a page still under a temp
        // name comes out under its old name, or the first free `Name (2)`
        // when that is taken (FORMAT "File names"), so it isn't lost as junk.
        let (_tmp, root, journal, _, _, temp) = parked_rename("");
        let left = set_aside_journal(&root, &journal).unwrap().expect("set aside");
        assert_eq!(left.back_under_old_name, ["Notes.md"], "{left:?}");
        assert_eq!((left.back_under_new_name.len(), left.still_hidden.len()), (0, 0), "{left:?}");
        assert_eq!(fs::read(root.join("Notes.md")).unwrap(), b"n\n");
        assert!(!root.join(&temp).exists() && !journal.exists() && left.kept_at.exists());

        let (_tmp, root, journal, _, _, temp) = parked_rename("");
        put(&root, "Notes.md", b"");
        put(&root, "Notes (2)/Sub.md", b"s\n");
        let left = set_aside_journal(&root, &journal).unwrap().expect("set aside");
        assert_eq!(left.back_under_new_name, [("Notes.md".to_owned(), "Notes (3).md".to_owned())], "{left:?}");
        assert_eq!(fs::read(root.join("Notes (3).md")).unwrap(), b"n\n");
        assert_eq!(fs::read(root.join("Notes.md")).unwrap(), b"", "the new page stays as it is");
        assert!(!root.join(&temp).exists() && !journal.exists());

        // Read-only: nothing moves; it is named.
        let (_tmp, root, journal, _, _, temp) = parked_rename("");
        put(&root, ".notebook-app/format.json", b"{\"format\": \"99.0\"}\n");
        let before = files_of(&root);
        let left = set_aside_journal(&root, &journal).unwrap().expect("set aside");
        assert_eq!(left.still_hidden, [("Notes.md".to_owned(), temp)], "{left:?}");
        assert_eq!(files_of(&root), before);
    }

    fn put(root: &Path, rel: &str, content: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    /// Every file and folder under `dir`, '/'-separated, sorted.
    fn all_in(dir: &Path) -> Vec<String> {
        fn walk(dir: &Path, rel: &str, out: &mut Vec<String>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let name = entry.file_name().into_string().unwrap();
                let path = if rel.is_empty() {
                    name
                } else {
                    format!("{rel}/{name}")
                };
                let is_dir = entry.file_type().unwrap().is_dir();
                out.push(path.clone());
                if is_dir {
                    walk(&entry.path(), &path, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, "", &mut out);
        out.sort();
        out
    }

    /// "Мій" in NFD: its й as и and a combining breve.
    const MIJ_NFD: &str = "\u{41c}\u{456}\u{438}\u{306}";

    #[test]
    fn a_name_in_another_unicode_form_is_taken() {
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), &format!("{MIJ_NFD}.md"), b"nfd\n");
        put(ws.path(), "A.md", b"a\n");
        assert_eq!(create_page(ws.path(), ws.path(), "Мій.md", "new\n", &[]), Err(already_exists("Мій.md")));
        assert_eq!(
            move_pages(ws.path(), ws.path(), &[mv("A.md", "мій.md")], &[]),
            Err(already_exists("мій.md"))
        );
        assert_eq!(all_in(ws.path()), ["A.md", &format!("{MIJ_NFD}.md")]);
        // A name that only looks alike is free.
        create_page(ws.path(), ws.path(), "Мйй.md", "", &[]).unwrap();
    }

    fn mv(from: &str, to: &str) -> PageMove {
        PageMove {
            from: from.into(),
            to: to.into(),
            join: false,
        }
    }

    fn write(path: &str, text: &str, old: Option<&[u8]>) -> PageWrite {
        PageWrite {
            path: path.into(),
            text: text.into(),
            expected_hash: old.map_or_else(String::new, fsops::hash_bytes),
        }
    }

    #[test]
    fn names_compare_after_nfc_ignoring_letter_case_without_one_md() {
        for name in ["Notes.md", "notes", "NOTES.MD", "Notes.Md"] {
            assert_eq!(name_key(name), "notes", "{name:?}");
        }
        // "Мій" with its й decomposed (и and a combining breve).
        assert_eq!(name_key(MIJ_NFD), name_key("Мій"));
        assert_ne!(name_key("Мйй"), name_key("Мій"));
        assert_eq!(name_key("a.md.md"), "a.md");
        assert_eq!(name_key("Readme.txt"), "readme.txt");
        // Paths keep `.md`: a page and its folder are two paths.
        assert_ne!(path_key("A.md"), path_key("A"));
        assert_eq!(path_key(&format!("{MIJ_NFD}/X.md")), path_key("мій/x.MD"));
    }

    #[test]
    fn trash_event_folders_are_told_by_their_names() {
        let kinds = [
            ("2026-10-25 14.30.00 deleted", Some(TrashEventKind::Deleted)),
            ("2026-10-25 14.30.00 deleted (2)", Some(TrashEventKind::Deleted)),
            ("2026-10-25 14.30.00 deleted (12)", Some(TrashEventKind::Deleted)),
            ("2026-10-25 14.31.10 outside version", Some(TrashEventKind::OutsideVersion)),
            ("2026-10-25 14.31.10 outside version (3)", Some(TrashEventKind::OutsideVersion)),
            ("2026-10-25 14.32.45 unsaved edits", Some(TrashEventKind::UnsavedEdits)),
            ("2026-10-25 deleted", None),
            ("2026-10-25 14:30:00 deleted", None),
            ("2026-1o-25 14.30.00 deleted", None),
            ("2026-10-25 14.3 .00 deleted", None),
            ("2026-10-25 14.30.00 deleted ", None),
            ("2026-10-25 14.30.00 deleted (2", None),
            ("2026-10-25 14.30.00 deleted ()", None),
            ("2026-10-25 14.30.00 deleted (x)", None),
            ("2026-10-25 14.30.00 deleted(2)", None),
            ("2026-10-25 14.30.00 Deleted", None),
            ("2026-10-25 14.30.00 removed", None),
            ("2026-10-25 14.30.00", None),
            ("٢٠٢٦-10-25 14.30.00 deleted", None),
            ("Obsidian folder", None),
        ];
        for (name, kind) in kinds {
            assert_eq!(event_kind(name), kind, "{name:?}");
        }
    }

    #[test]
    fn writes_land_where_the_moves_put_them_keeping_their_own_spelling() {
        let ws = tempfile::tempdir().unwrap();
        let moves = [
            mv("Projects/Client A.md", "Archive/Client B.md"),
            mv("Projects/Client A", "Archive/Client B"),
            mv(&format!("{MIJ_NFD}.md"), "Archive/Мій.md"),
        ];
        let planned: Vec<Move> = moves
            .iter()
            .map(|m| Move {
                from_rel: &m.from,
                to_rel: &m.to,
                from: ws.path().join(&m.from),
                to: ws.path().join(&m.to),
                from_key: path_key(&m.from),
                to_key: path_key(&m.to),
                from_spelled: spelled_key(&m.from),
                same_entry: false,
                temp: None,
                join: false,
            })
            .collect();
        let after = |rel| map_path(rel, &planned);
        assert_eq!(after("Projects/Client A.md"), "Archive/Client B.md");
        assert_eq!(after("Projects/Client A/sub/brief.md"), "Archive/Client B/sub/brief.md");
        assert_eq!(after("Projects/Client A2.md"), "Projects/Client A2.md");
        assert_eq!(after("Projects/Client.md"), "Projects/Client.md");
        assert_eq!(after(ROOT_ORDER_FILE), ROOT_ORDER_FILE);
        // Paths are matched as spelled on disk: on a case-sensitive disk
        // these are other pages, which stay where they are.
        assert_eq!(after("projects/client a/Sub/Brief.md"), "projects/client a/Sub/Brief.md");
        assert_eq!(after("Projects/client A.md"), "Projects/client A.md");
        assert_eq!(after("мій.md"), "мій.md");
        // Only NFC is evened out.
        assert_eq!(after("Мій.md"), "Archive/Мій.md");
    }

    /// Whether this disk keeps `a` and `b` apart: on the Mac's it doesn't
    /// when they differ only in letter case or Unicode form.
    fn tells_apart(a: &str, b: &str) -> bool {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(a), "").unwrap();
        fs::symlink_metadata(dir.path().join(b)).is_err()
    }

    #[test]
    fn a_write_to_a_letter_case_twin_of_a_moved_page_stays_where_it_is() {
        // Only a case-sensitive disk holds both (the contract table has what
        // the Mac's disk does with such a write).
        if !tells_apart("Notes.md", "notes.md") {
            eprintln!("skipped: this disk ignores letter case");
            return;
        }
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "Notes.md", b"N\n");
        put(ws.path(), "notes.md", b"n\n");
        let written = move_pages(
            ws.path(),
            ws.path(),
            &[mv("Notes.md", "Archive/Notes.md")],
            &[write("notes.md", "n2\n", Some(b"n\n"))],
        )
        .unwrap();
        assert_eq!(
            written,
            [WrittenPage {
                path: "notes.md".into(),
                hash: fsops::hash_bytes(b"n2\n"),
            }]
        );
        assert_eq!(all_in(ws.path()), ["Archive", "Archive/Notes.md", "notes.md"]);
        assert_eq!(fs::read(ws.path().join("Archive/Notes.md")).unwrap(), b"N\n");
        assert_eq!(fs::read(ws.path().join("notes.md")).unwrap(), b"n2\n");
    }

    #[test]
    fn a_missing_folder_is_never_made_next_to_its_letter_case_or_unicode_twin() {
        // Only a disk that tells the names apart can hold such twins (the
        // contract table has a folder that differs by `.md`).
        let mij_nfc = "Мій";
        let skip_case = !tells_apart("projects", "Projects");
        let skip_form = !tells_apart(MIJ_NFD, mij_nfc);
        if skip_case && skip_form {
            eprintln!("skipped: this disk ignores letter case and Unicode form");
            return;
        }
        let ws = tempfile::tempdir().unwrap();
        let event = ".trash/2026-10-25 14.30.00 deleted";
        put(ws.path(), "projects/Old.md", b"o\n");
        put(ws.path(), &format!("{MIJ_NFD}/Old.md"), b"o\n");
        put(ws.path(), "A.md", b"a\n");
        put(ws.path(), &format!("{event}/Projects/B.md"), b"b\n");
        let before = all_in(ws.path());
        let mut twins = Vec::new();
        if !skip_case {
            twins.push("Projects");
        }
        if !skip_form {
            twins.push(mij_nfc);
        }
        for twin in twins {
            let refused = already_exists(twin);
            assert_eq!(create_page(ws.path(), ws.path(), &format!("{twin}/New.md"), "", &[]).unwrap_err(), refused);
            assert_eq!(create_page(ws.path(), ws.path(), &format!("{twin}/Deep/New.md"), "", &[]).unwrap_err(), refused);
            let moved = move_pages(ws.path(), ws.path(), &[mv("A.md", &format!("{twin}/A.md"))], &[]);
            assert_eq!(moved.unwrap_err(), refused);
            let back = mv(&format!("{event}/Projects/B.md"), &format!("{twin}/B.md"));
            assert_eq!(restore_pages(ws.path(), ws.path(), &[back], &[]).unwrap_err(), refused);
            assert_eq!(all_in(ws.path()), before);
        }
        if skip_case {
            return;
        }
        // A folder an earlier move of the same operation makes counts too.
        put(ws.path(), "X/x.md", b"x\n");
        let moves = [mv("X", "Work"), mv("A.md", "work/A.md")];
        assert_eq!(move_pages(ws.path(), ws.path(), &moves, &[]), Err(already_exists("work")));
        assert_eq!(fs::read(ws.path().join("X/x.md")).unwrap(), b"x\n");
        assert!(fs::symlink_metadata(ws.path().join("Work")).is_err());
        // A page of the name doesn't stop it: the folder becomes its folder.
        put(ws.path(), "Plans.md", b"p\n");
        create_page(ws.path(), ws.path(), "plans/New.md", "", &[]).unwrap();
    }

    #[test]
    fn a_link_leads_out_of_a_moved_folder_when_its_target_climbs_above_it() {
        let out = |target: &str, depth| leads_out(Path::new(target), depth);
        assert!(!out("Brief.md", 0));
        assert!(!out("./Sub/x.md", 0));
        assert!(out("../Top.md", 0));
        assert!(!out("../Page.md", 1));
        assert!(out("../../Top.md", 1));
        // Out and back in by the folder's name is out: a move renames it.
        assert!(out("../A/x.md", 0));
        assert!(out("Sub/../../x.md", 0));
        assert!(!out("Sub/../x.md", 0));
        assert!(!out("/elsewhere/x.md", 0));
        assert_eq!(origin(".trash/2026-10-25 14.30.00 deleted/Notes/Link.md"), "Notes/Link.md");
        assert_eq!(origin(".trash/Obsidian folder/Link.md"), "Obsidian folder/Link.md");
        assert_eq!(origin(".trash/2026-10-25 14.30.00 deleted"), "2026-10-25 14.30.00 deleted");
        assert_eq!(origin("Notes/Link.md"), "Notes/Link.md");
    }

    #[test]
    fn a_hard_link_under_another_name_is_not_the_moved_entry_itself() {
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "A.md", b"a\n");
        fs::hard_link(ws.path().join("A.md"), ws.path().join("B.md")).unwrap();
        let err = move_pages(ws.path(), ws.path(), &[mv("A.md", "B.md")], &[]).unwrap_err();
        assert_eq!(err, already_exists("B.md"));
        assert_eq!(all_in(ws.path()), ["A.md", "B.md"]);
    }

    #[test]
    fn moves_that_cant_be_carried_out_one_after_another_are_refused() {
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "A.md", b"a\n");
        put(ws.path(), "A/x.md", b"x\n");
        put(ws.path(), "B.md", b"b\n");
        for moves in [
            // A folder and an entry in it.
            vec![mv("A", "C"), mv("A/x.md", "x.md")],
            vec![mv("A/x.md", "x.md"), mv("a", "C")],
            // The same entry, spelled another way.
            vec![mv("A.md", "C.md"), mv("a.MD", "D.md")],
            // Two entries to one place, spelled two ways.
            vec![mv("A.md", "C.md"), mv("B.md", "c.md")],
            // Into a folder in itself, spelled another way.
            vec![mv("A", "a/Sub/A")],
        ] {
            let err = move_pages(ws.path(), ws.path(), &moves, &[]).unwrap_err();
            assert!(matches!(err, FsError::InvalidPath { .. }), "{moves:?}: {err:?}");
        }
        assert_eq!(all_in(ws.path()), ["A", "A.md", "A/x.md", "B.md"]);
    }

    #[test]
    fn nothing_is_moved_or_written_behind_a_folder_link_that_leads_outside() {
        let ws = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        put(outside.path(), "x.md", b"secret\n");
        put(ws.path(), "A.md", b"a\n");
        symlink(outside.path(), ws.path().join("link")).unwrap();
        let x = Some(&b"secret\n"[..]);
        for (moves, writes) in [
            (vec![mv("link/x.md", "x.md")], vec![]),
            (vec![mv("A.md", "link/A.md")], vec![]),
            // Not even "taken": what is outside is never looked at.
            (vec![mv("A.md", "link/x.md")], vec![]),
            (vec![mv("A.md", "link/New/A.md")], vec![]),
            (vec![], vec![write("link/x.md", "mine\n", x)]),
            (vec![], vec![write("link/new.md", "mine\n", None)]),
        ] {
            let err = move_pages(ws.path(), ws.path(), &moves, &writes).unwrap_err();
            assert!(matches!(err, FsError::InvalidPath { .. }), "{moves:?} {writes:?}: {err:?}");
        }
        assert_eq!(all_in(ws.path()), ["A.md", "link"]);
        assert_eq!(all_in(outside.path()), ["x.md"]);
        assert_eq!(fs::read(outside.path().join("x.md")).unwrap(), b"secret\n");
    }

    #[test]
    fn a_failed_step_takes_back_a_file_the_operation_made() {
        // The second new file's folder isn't there, so writing it fails
        // after the move and the first new file.
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "A.md", b"a\n");
        let writes = [
            write(ROOT_ORDER_FILE, "---\norder: [Z]\n---\n", None),
            write("Gone/New.md", "new\n", None),
        ];
        let err = move_pages(ws.path(), ws.path(), &[mv("A.md", "Z.md")], &writes).unwrap_err();
        assert!(matches!(err, FsError::Io { .. }), "{err:?}");
        assert_eq!(all_in(ws.path()), ["A.md"]);
        assert_eq!(fs::read(ws.path().join("A.md")).unwrap(), b"a\n");
    }

    #[test]
    fn a_failed_step_puts_back_a_move_made_through_a_temp_name() {
        // On this disk only a move onto its own exact name finds the entry
        // itself there, which is how a rename in letter case goes on the Mac.
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "Notes.md", b"n\n");
        let writes = [write("Gone/New.md", "new\n", None)];
        let err = move_pages(ws.path(), ws.path(), &[mv("Notes.md", "Notes.md")], &writes).unwrap_err();
        assert!(matches!(err, FsError::Io { .. }), "{err:?}");
        assert_eq!(all_in(ws.path()), ["Notes.md"]);

        move_pages(ws.path(), ws.path(), &[mv("Notes.md", "Notes.md")], &[]).unwrap();
        assert_eq!(all_in(ws.path()), ["Notes.md"]);
        assert_eq!(fs::read(ws.path().join("Notes.md")).unwrap(), b"n\n");
    }

    #[test]
    fn a_temp_name_rename_leaves_no_temp_name_behind() {
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "Notes.md", b"n\n");
        put(ws.path(), "Notes/Sub.md", b"s\n");
        let through = |from: &str, to: &str| {
            let from = ws.path().join(from);
            let temp = free_temp_name(&from, &[]).unwrap();
            rename_through_temp(&from, &ws.path().join(to), &temp)
        };
        through("Notes.md", "notes.md").unwrap();
        through("Notes", "notes").unwrap();
        assert_eq!(all_in(ws.path()), ["notes", "notes.md", "notes/Sub.md"]);

        // When the second step fails, the entry goes back.
        put(ws.path(), "Taken.md", b"t\n");
        let err = through("notes.md", "Taken.md");
        assert!(matches!(err, Err(FsError::Io { .. })), "{err:?}");
        assert_eq!(all_in(ws.path()), ["Taken.md", "notes", "notes.md", "notes/Sub.md"]);
        assert_eq!(fs::read(ws.path().join("notes.md")).unwrap(), b"n\n");
    }

    #[test]
    fn a_restore_can_rewrite_a_page_it_brings_back_but_nothing_else_in_the_trash() {
        let ws = tempfile::tempdir().unwrap();
        let event = ".trash/2026-10-25 14.30.00 deleted";
        put(ws.path(), &format!("{event}/A.md"), b"[b](B.md)\n");
        put(ws.path(), &format!("{event}/A/Sub.md"), b"[top](../A.md)\n");
        put(ws.path(), &format!("{event}/Other.md"), b"o\n");
        let moves = [
            mv(&format!("{event}/A.md"), "Archive/A.md"),
            mv(&format!("{event}/A"), "Archive/A"),
        ];

        let refused = [write(&format!("{event}/Other.md"), "x\n", Some(b"o\n"))];
        let err = restore_pages(ws.path(), ws.path(), &moves, &refused).unwrap_err();
        assert!(matches!(err, FsError::InvalidPath { .. }), "{err:?}");

        let writes = [
            write(&format!("{event}/A.md"), "[b](../B.md)\n", Some(b"[b](B.md)\n")),
            write(&format!("{event}/A/Sub.md"), "[top](../A.md)\n", Some(b"[top](../A.md)\n")),
        ];
        let written = restore_pages(ws.path(), ws.path(), &moves, &writes).unwrap();
        assert_eq!(
            written,
            [
                WrittenPage {
                    path: "Archive/A.md".into(),
                    hash: fsops::hash_bytes(b"[b](../B.md)\n"),
                },
                WrittenPage {
                    path: "Archive/A/Sub.md".into(),
                    hash: fsops::hash_bytes(b"[top](../A.md)\n"),
                },
            ]
        );
        assert_eq!(fs::read(ws.path().join("Archive/A.md")).unwrap(), b"[b](../B.md)\n");
        // The event still holds Other.md, so its folder stays.
        assert_eq!(
            all_in(ws.path()),
            [
                ".trash",
                ".trash/2026-10-25 14.30.00 deleted",
                ".trash/2026-10-25 14.30.00 deleted/Other.md",
                "Archive",
                "Archive/A",
                "Archive/A.md",
                "Archive/A/Sub.md",
            ]
        );
    }

    #[test]
    fn nothing_comes_back_from_a_trash_that_is_missing_or_not_a_folder() {
        let ws = tempfile::tempdir().unwrap();
        let moves = [mv(".trash/E/A.md", "A.md")];
        assert_eq!(
            restore_pages(ws.path(), ws.path(), &moves, &[]),
            Err(not_found(".trash/E/A.md"))
        );
        put(ws.path(), ".trash", b"a file\n");
        let err = restore_pages(ws.path(), ws.path(), &moves, &[]).unwrap_err();
        assert!(matches!(err, FsError::InvalidPath { .. }), "{err:?}");
        assert_eq!(all_in(ws.path()), [".trash"]);
    }

    #[test]
    fn a_new_page_takes_a_name_only_files_hold_and_not_through_a_link_outside() {
        let ws = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        put(ws.path(), "Notes/.Brief.md", b"hidden\n");
        symlink(outside.path(), ws.path().join("Out")).unwrap();
        // A hidden entry doesn't take the name, a folder doesn't either.
        create_page(ws.path(), ws.path(), "Notes/Brief.md", "b\n", &[]).unwrap();
        fs::create_dir(ws.path().join("Notes/Plan")).unwrap();
        create_page(ws.path(), ws.path(), "Notes/plan.md", "", &[]).unwrap();
        // A link to a page takes it, as the page does.
        symlink("Brief.md", ws.path().join("Notes/Link.md")).unwrap();
        assert_eq!(
            create_page(ws.path(), ws.path(), "Notes/LINK.md", "", &[]),
            Err(already_exists("Notes/LINK.md"))
        );
        // Nothing is listed or made through a link that leads outside.
        let err = create_page(ws.path(), ws.path(), "Out/x.md", "x", &[]).unwrap_err();
        assert!(matches!(err, FsError::InvalidPath { .. }), "{err:?}");
        assert_eq!(all_in(outside.path()), Vec::<String>::new());
    }

    #[test]
    fn the_trash_lists_links_as_files_and_never_follows_them() {
        let ws = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        put(outside.path(), "secret.md", b"secret\n");
        let event = ".trash/2026-10-25 14.30.00 deleted";
        put(ws.path(), &format!("{event}/A.md"), b"a\n");
        symlink(outside.path(), ws.path().join(format!("{event}/Out"))).unwrap();
        // A link named like an event is no event.
        symlink("2026-10-25 14.30.00 deleted", ws.path().join(".trash/2026-10-25 14.30.01 deleted"))
            .unwrap();
        let file = |name: &str, shortcut| TreeEntry {
            name: name.into(),
            path: name.into(),
            kind: EntryKind::File,
            children: None,
            frontmatter: None,
            holds_hidden: false,
            shortcut,
        };
        assert_eq!(
            list_trash(ws.path()).unwrap(),
            [
                TrashEvent {
                    folder: ".trash".into(),
                    kind: TrashEventKind::Unknown,
                    entries: vec![file("2026-10-25 14.30.01 deleted", Some(None))],
                    deleted: None,
                },
                TrashEvent {
                    folder: event.into(),
                    kind: TrashEventKind::Deleted,
                    entries: vec![file("A.md", None), file("Out", Some(None))],
                    deleted: None,
                },
            ]
        );
    }

    #[test]
    fn the_root_order_is_read_through_a_link_inside_and_must_be_utf8() {
        let ws = tempfile::tempdir().unwrap();
        put(ws.path(), "Order/root.md", b"---\norder: [A]\n---\n");
        symlink("Order/root.md", ws.path().join(ROOT_ORDER_FILE)).unwrap();
        assert_eq!(
            read_root_order(ws.path()).unwrap(),
            Some(PageContent {
                text: "---\norder: [A]\n---\n".into(),
                hash: fsops::hash_bytes(b"---\norder: [A]\n---\n"),
            })
        );
        put(ws.path(), "Order/root.md", &[0x66, 0xff]);
        assert_eq!(read_root_order(ws.path()), Err(FsError::NotUtf8));
    }
}
