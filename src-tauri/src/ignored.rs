//! Folders the app stays out of (FORMAT "Workspace"): `.notebookignore` at
//! the workspace root names them, one path from the root per line, so a
//! notebook can hold a folder of code without the app walking it, showing it
//! or changing anything in it.
//!
//! - A line may also name a file: it isn't listed, read, written, moved or
//!   deleted, and nothing takes its name.
//! - A line that keeps the app out of nothing is told, with why (`unused`).
//! - The folder itself and its own page (`Code/Code.md` in `Code/`) are part
//!   of the notebook. Nothing else in it is: its other entries are never
//!   listed, read, written or made, also through a link that leads there.
//! - An entry a line names that is itself a link: nothing is read through it,
//!   its own page included, wherever it leads (`leads_through`).
//! - The folder is never moved, renamed or deleted, alone or with a folder
//!   that holds it, and nothing takes its name: its line would name another
//!   folder, or none.
//! - A `.notebookignore` that is there but can't be read stops what asked:
//!   going on without it would walk, and later rewrite, what it protects.
//!
//! Every path from the UI passes `ensure_visible` (fsops::resolve_entry_path),
//! every folder or link followed on disk `ensure_not_behind`
//! (fsops::ensure_inside, create_dir_inside), and every entry that moves, and
//! the place it goes to, `ensure_movable` (fsops::resolve_movable_path). A
//! crash's journal names its paths without them: pageops checks each
//! (`journal_place`). test/fs-commands.ts has a copy of these rules; the
//! contract table ("ignored folders: …") keeps the two in step.

use crate::fsops::{FsError, Stamp, TRASH_DIR};
use crate::pageops::same_entry;
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

pub const IGNORE_FILE: &str = ".notebookignore";

/// The folders (and files) `.notebookignore` names.
#[derive(Default)]
pub struct Ignored {
    folders: Vec<Folder>,
}

struct Folder {
    /// Its path as the line spells it, without what doesn't count (spaces
    /// around it, `./` or a slash in front, a slash at the end).
    line: String,
    /// The path's segments, each `fold`ed.
    key: Vec<String>,
}

/// A name as the Mac's disk compares it: canonically equal characters are one,
/// and so are letters that differ only in case, by full case folding (`Straße`
/// is `STRASSE`, `ΟΔΟΣ` is both `οδος` and `οδοσ`). `pageops::path_key` only
/// lowercases, which 225 single characters show isn't the same on APFS
/// (`the_disk_never_takes_two_names_for_one_that_fold_tells_apart`). Nor does
/// it take two names for one that the Mac's disk tells apart: a dotless `ı`
/// is `I` in capitals, but no `i`. A disk that tells letter case apart hides
/// one folder too many, never one too few.
fn fold(name: &str) -> String {
    let name = if name.is_ascii() {
        return name.to_ascii_lowercase();
    } else {
        DecomposingNormalizerBorrowed::new_nfd().normalize(name)
    };
    let mut folded = String::with_capacity(name.len());
    for c in name.chars() {
        if c == 'ı' {
            folded.push(c);
        } else {
            folded.extend(c.to_lowercase().flat_map(char::to_uppercase).flat_map(char::to_lowercase));
        }
    }
    ComposingNormalizerBorrowed::new_nfc().normalize(&folded).into_owned()
}

/// Whether name `part` is `name`, which is `fold`ed. Asked of every page on
/// every read, and nearly always no: two ASCII characters at the start of
/// `part` (`9 Clouds`) tell its first letter without folding it, since only a
/// combining mark, never ASCII, changes the letter before it.
fn is_name(part: &str, name: &str) -> bool {
    let start = part.as_bytes();
    if start.iter().take(2).all(u8::is_ascii) && start.first().map(u8::to_ascii_lowercase) != name.bytes().next() {
        return false;
    }
    fold(part) == name
}

/// Whether `path` starts with the segments of `folder`.
fn starts_with(path: &[&str], folder: &[String]) -> bool {
    path.len() >= folder.len() && folder.iter().zip(path).all(|(name, part)| is_name(part, name))
}

/// The rules last read, with the workspace and the file's stamp then.
struct Known {
    root: PathBuf,
    stamp: Stamp,
    ignored: Arc<Ignored>,
}

static KNOWN: Mutex<Option<Known>> = Mutex::new(None);
static NONE: LazyLock<Arc<Ignored>> = LazyLock::new(Arc::default);

/// How long before it is read the file must have last changed for what is
/// read to be kept.
const SETTLED: Duration = Duration::from_secs(2);

/// Whether a file last changed at `changed` (Stamp::changed), looked at after
/// `now`, can't change again without its stamp changing: its volume keeps change times finer than
/// 10 ms (APFS; not FAT or exFAT, where a program can also set them), which
/// no program can set, and the last one is well in the past. Any other file
/// is read every time.
fn tells_every_change((seconds, nanos): (i64, i64), now: SystemTime) -> bool {
    let Ok(seconds) = u64::try_from(seconds) else {
        return false;
    };
    nanos % 10_000_000 != 0
        && now
            .duration_since(SystemTime::UNIX_EPOCH + Duration::new(seconds, nanos.unsigned_abs() as u32))
            .is_ok_and(|age| age >= SETTLED)
}

fn unreadable(why: impl std::fmt::Display) -> FsError {
    FsError::Io {
        message: format!(
            "{IGNORE_FILE}, the list of folders the app stays out of, can't be read ({why}), so nothing in this notebook is opened or changed until it can."
        ),
    }
}

impl Ignored {
    /// The rules of the workspace's `.notebookignore`; none is the same as an
    /// empty one. The file is looked at on every call, since another program
    /// can change it at any time, and read again unless its stamp shows it is
    /// the one read last (`tells_every_change`): a page operation asks
    /// thousands of times, and reading costs ten times a look.
    pub fn read(root: &Path) -> Result<Arc<Self>, FsError> {
        let file = root.join(IGNORE_FILE);
        let meta = match fs::symlink_metadata(&file) {
            Ok(meta) => meta,
            // Not there, or `root` itself is no folder (a `.trash` that is a file).
            Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return Ok(NONE.clone()),
            Err(e) => return Err(unreadable(e)),
        };
        // A link's own stamp says nothing about the file it leads to.
        let stamp = if meta.is_file() { Stamp::of(&meta) } else { None };
        if let Some(stamp) = stamp
            && let Some(known) = KNOWN.lock().unwrap_or_else(PoisonError::into_inner).as_ref()
            && known.stamp == stamp
            && known.root.as_os_str() == root.as_os_str()
        {
            return Ok(known.ignored.clone());
        }
        let now = SystemTime::now();
        let ignored = Arc::new(Self::parse(&read_text(root, &file, &meta)?));
        let still = || fs::symlink_metadata(&file).ok().and_then(|meta| Stamp::of(&meta));
        if let Some(stamp) = stamp.filter(|stamp| tells_every_change(stamp.changed, now))
            && still() == Some(stamp)
        {
            *KNOWN.lock().unwrap_or_else(PoisonError::into_inner) = Some(Known {
                root: root.to_path_buf(),
                stamp,
                ignored: ignored.clone(),
            });
        }
        Ok(ignored)
    }

    fn parse(text: &str) -> Self {
        Self {
            folders: lines(text).filter_map(folder_of).collect(),
        }
    }

    /// Whether `rel` is a folder or a file `.notebookignore` names.
    pub fn names(&self, rel: &str) -> bool {
        let depth = rel.split('/').count();
        self.folders.iter().any(|folder| folder.key.len() == depth && starts_with(&segments(rel), &folder.key))
    }

    /// Whether `path` (below `root`) is inside an ignored folder, other than
    /// its own page.
    fn hides(&self, root: &Path, path: &[&str]) -> bool {
        self.folders.iter().any(|folder| {
            path.len() > folder.key.len()
                && starts_with(path, &folder.key)
                && !(is_own_page(path, &folder.key) && is_listed_own_page(root, path))
        })
    }

    /// Whether `path` is an ignored folder or holds one.
    fn held_by(&self, path: &[&str]) -> bool {
        self.folders
            .iter()
            .any(|folder| path.len() <= folder.key.len() && folder.key.iter().zip(path).all(|(name, part)| is_name(part, name)))
    }

    /// Whether following `path` (from `real_root`, the workspace with its
    /// links resolved) goes through an ignored entry that is itself a link,
    /// or into an ignored folder and out again: one step at a time, since
    /// resolving the whole path shows only where it ends.
    fn leads_through(&self, real_root: &Path, path: &Path) -> bool {
        let mut at = real_root.to_path_buf();
        let mut to_go: Vec<PathBuf> = steps(path);
        let mut links = 0;
        while let Some(step) = to_go.pop() {
            if step == Path::new("..") {
                at.pop();
                continue;
            }
            let next = at.join(step);
            let here = next.strip_prefix(real_root).map(parts).unwrap_or_default();
            if self.hides(real_root, &here) {
                return true;
            }
            let Ok(target) = fs::read_link(&next) else {
                at = next;
                // Back in the notebook by another spelling of its folder
                // (`../WS/x` in `ws`), which the disk takes for the same.
                if !at.starts_with(real_root) && is_same_entry(&at, real_root) {
                    at = real_root.to_path_buf();
                }
                continue;
            };
            links += 1;
            // As many as macOS follows itself.
            if self.names(&here.join("/")) || links > 32 {
                return true;
            }
            if target.is_absolute() {
                at = PathBuf::from("/");
            }
            to_go.extend(steps(&target));
        }
        false
    }
}

/// Whether two paths are one entry of the disk, a link not followed.
fn is_same_entry(a: &Path, b: &Path) -> bool {
    let entry = |path| fs::symlink_metadata(path).ok();
    entry(a).zip(entry(b)).is_some_and(|(a, b)| same_entry(&a, &b))
}

/// A path's steps, the last one first.
fn steps(path: &Path) -> Vec<PathBuf> {
    path.components()
        .rev()
        .filter(|part| matches!(part, Component::Normal(_) | Component::ParentDir))
        .map(|part| PathBuf::from(part.as_os_str()))
        .collect()
}

/// The file's text. One that is a link is read while it leads to a file in
/// the workspace: a link to nothing isn't the same as no file, and nothing
/// outside is read.
fn read_text(root: &Path, file: &Path, meta: &fs::Metadata) -> Result<String, FsError> {
    if meta.file_type().is_symlink() {
        let real = fs::canonicalize(file).map_err(unreadable)?;
        if !real.starts_with(fs::canonicalize(root).map_err(unreadable)?) {
            return Err(unreadable("it is a shortcut to a file outside this notebook"));
        }
    }
    String::from_utf8(fs::read(file).map_err(unreadable)?).map_err(|_| unreadable("it isn't UTF-8 text"))
}

fn segments(rel: &str) -> Vec<&str> {
    rel.split('/').collect()
}

/// The file's lines, whichever way another program ends them (`\n`, `\r\n`,
/// or `\r` alone, which would make one line of them all).
fn lines(text: &str) -> impl Iterator<Item = &str> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    text.split('\n').flat_map(|line| line.strip_suffix('\r').unwrap_or(line).split('\r'))
}

/// The segments of the path a line gives, as written: without the spaces
/// around it, slashes and `.` that don't count, a note after it (`Code/ # mine`:
/// only after a slash, since a folder may be named `Code # mine`), and a star
/// for all that is in the folder (`Code/*`, `Code/**`).
fn path_of(line: &str) -> Vec<&str> {
    let mut path = line.trim();
    let note = path.match_indices('/').find(|(at, _)| {
        let rest = &path[at + 1..];
        rest.starts_with(char::is_whitespace) && rest.trim_start().starts_with('#')
    });
    if let Some((at, _)) = note {
        path = &path[..at];
    }
    while let Some(folder) = path.strip_suffix("/*").or_else(|| path.strip_suffix("/**")) {
        path = folder;
    }
    path.split('/').filter(|part| !part.is_empty() && *part != ".").collect()
}

/// The folder (or file) a line names, or None for a comment, an empty line and
/// a line that can't name one in the notebook (`..`), or names the app's own.
/// Something hidden can be named: it isn't listed, but a link may lead there.
fn folder_of(line: &str) -> Option<Folder> {
    if line.trim_start().starts_with('#') {
        return None;
    }
    let path = path_of(line);
    if path.contains(&"..") || path.first().is_none_or(|first| is_apps_own(first)) {
        return None;
    }
    Some(Folder {
        line: path.join("/"),
        key: path.into_iter().map(fold).collect(),
    })
}

/// Whether an entry `first` right in the notebook is the app's own (`.trash/`,
/// `.notebook-app/`, `.notebook-root.md`…), which it can't stay out of.
fn is_apps_own(first: &str) -> bool {
    let first = fold(first);
    first == TRASH_DIR || first.starts_with(".notebook")
}

/// A line of `.notebookignore` that doesn't do what it seems to say.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UnusedLine {
    /// Its number in the file, from 1, and its text without spaces around it.
    pub line: usize,
    pub text: String,
    pub why: Why,
    /// For `Why::Shortcut`: where in the workspace it leads.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

/// Why a line keeps the app out of nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// Nothing is at its path.
    Missing,
    /// Nor is it read as a pattern (`*`, `?`, `!`).
    Pattern,
    /// Nor is the note after its path one (no slash before it).
    Note,
    /// It starts with `#`, so it is a comment, and yet something has that name.
    Comment,
    /// It goes up (`..`).
    Parent,
    /// The app's own folder or file (`.trash/`, `.notebook-app/`).
    Own,
    /// It names the notebook itself.
    Whole,
    /// It is, or goes through, a link to something in the workspace that no
    /// line names: only the way there is closed.
    Shortcut,
}

/// The lines of `.notebookignore` that keep the app out of nothing, for the
/// sidebar: such a line looks like protection. Looks at the disk for each line,
/// so it is asked when the notebook is listed, never on a check. Left out: a
/// line that names something hidden (the app shows nothing there anyway) or
/// something in a folder another line names.
pub fn unused(root: &Path) -> Result<Vec<UnusedLine>, FsError> {
    let file = root.join(IGNORE_FILE);
    let ignored = Ignored::read(root)?;
    let meta = match fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => return Ok(Vec::new()),
        Err(e) => return Err(unreadable(e)),
    };
    let text = read_text(root, &file, &meta)?;
    let real_root = fs::canonicalize(root)?;
    let out = lines(&text).enumerate().filter_map(|(at, line)| {
        let text = line.trim();
        let (why, to) = why_unused(root, &real_root, &ignored, text)?;
        Some(UnusedLine { line: at + 1, text: text.to_owned(), why, to })
    });
    Ok(out.collect())
}

/// Why `line` keeps the app out of nothing, and where it leads if that is
/// why; None when it does, or is no line that names anything.
fn why_unused(root: &Path, real_root: &Path, ignored: &Ignored, line: &str) -> Option<(Why, Option<String>)> {
    if line.is_empty() {
        return None;
    }
    let path = path_of(line);
    let hidden = path.iter().any(|part| part.starts_with('.'));
    if line.starts_with('#') {
        return (!hidden && !path.is_empty() && on_disk(root, &path).is_some()).then_some((Why::Comment, None));
    }
    let Some(first) = path.first() else {
        return Some((Why::Whole, None));
    };
    if path.contains(&"..") {
        return Some((Why::Parent, None));
    }
    if is_apps_own(first) {
        return Some((Why::Own, None));
    }
    if hidden || ignored.hides(root, &path) {
        return None;
    }
    let Some(place) = on_disk(root, &path) else {
        let why = if line.contains(['*', '?']) || line.starts_with('!') {
            Why::Pattern
        } else if line.contains(" #") || line.contains("\t#") {
            Why::Note
        } else {
            Why::Missing
        };
        return Some((why, None));
    };
    // What is there is what the line names, unless a link leads elsewhere. (One
    // that leads nowhere, or outside, is all there is to keep out of.)
    let real = fs::canonicalize(place).ok()?;
    let real = parts(real.strip_prefix(real_root).ok()?);
    let to = real.join("/");
    let open = !real.is_empty() && !real.iter().any(|part| part.starts_with('.')) && !ignored.names(&to) && !ignored.hides(real_root, &real);
    open.then_some((Why::Shortcut, Some(to)))
}

/// Where the entry `path` names is, or None when nothing is there: by its own
/// spelling, else by one `fold` takes for the same (on a disk that tells them
/// apart, the line keeps the app out of that one too).
fn on_disk(root: &Path, path: &[&str]) -> Option<PathBuf> {
    let as_written = root.join(path.iter().collect::<PathBuf>());
    if fs::symlink_metadata(&as_written).is_ok() {
        return Some(as_written);
    }
    let mut at = root.to_path_buf();
    for part in path {
        // Never into a link: it may lead outside.
        if at != root && !fs::symlink_metadata(&at).is_ok_and(|meta| meta.is_dir()) {
            return None;
        }
        let name = fold(part);
        let entry = fs::read_dir(&at).ok()?.flatten().find(|entry| entry.file_name().to_str().is_some_and(|entry| is_name(entry, &name)))?;
        at = entry.path();
    }
    Some(at)
}

/// Whether `path`, which has the name of its folder's own page by `fold`, is
/// the file the listing shows as that page: `Name.md` in `Name`, or what the
/// disk takes for it. On a disk that tells letter case apart, `code.md` and
/// `Code.MD` beside `Code.md` are other files, and nothing there to see.
fn is_listed_own_page(root: &Path, path: &[&str]) -> bool {
    let [above @ .., folder, page] = path else {
        return false;
    };
    let named = page.strip_suffix(".md");
    if named == Some(*folder) {
        return true;
    }
    let above = root.join(above.iter().collect::<PathBuf>());
    let dir = above.join(folder);
    let (page, own) = (dir.join(page), dir.join(format!("{folder}.md")));
    if fs::symlink_metadata(&page).is_ok() || fs::symlink_metadata(&own).is_ok() {
        return is_same_entry(&page, &own);
    }
    // Neither is there: whether the disk would take one name for the other
    // shows in the folder, which has the page's name.
    named.is_some_and(|named| is_same_entry(&above.join(named), &dir))
}

/// Whether `path`, inside `folder`, has the name of the folder's own page.
fn is_own_page(path: &[&str], folder: &[String]) -> bool {
    match (path.last(), folder.last()) {
        // (Nothing in a hidden folder is part of the notebook.)
        (Some(page), Some(name)) => {
            path.len() == folder.len() + 1 && !name.starts_with('.') && fold(page).strip_suffix(".md") == Some(name)
        }
        _ => false,
    }
}

fn inside(path: impl Into<String>) -> FsError {
    FsError::Ignored {
        path: path.into(),
        folder: false,
    }
}

/// The folders and files `.notebookignore` names, each as its line spells it:
/// the window tells a link into one from a link to nothing by them
/// (linkResolver.ts).
pub fn folders(root: &Path) -> Result<Vec<String>, FsError> {
    Ok(Ignored::read(root)?.folders.iter().map(|folder| folder.line.clone()).collect())
}

/// Refuses a workspace-relative path inside an ignored folder, other than
/// the folder's own page, and one a line names, unless it is a folder there
/// (which the listing shows): a line may name a file, or something not there
/// yet, and what is made under that name would be gone from the notebook.
pub fn ensure_visible(root: &Path, rel: &str) -> Result<(), FsError> {
    let ignored = Ignored::read(root)?;
    if ignored.folders.is_empty() {
        return Ok(());
    }
    let is_folder = || fs::symlink_metadata(root.join(rel)).is_ok_and(|meta| meta.is_dir());
    if ignored.hides(root, &segments(rel)) || (ignored.names(rel) && !is_folder()) {
        return Err(inside(rel));
    }
    Ok(())
}

/// Refuses to move, rename or delete an ignored folder or one that holds it,
/// and to put anything under an ignored folder's name. `path` is `rel` on
/// disk: it counts by where it is once the folders above it are resolved, too.
pub fn ensure_movable(root: &Path, rel: &str, path: &Path) -> Result<(), FsError> {
    let ignored = Ignored::read(root)?;
    if ignored.folders.is_empty() {
        return Ok(());
    }
    if ignored.held_by(&segments(rel)) || place(root, path)?.is_some_and(|place| ignored.held_by(&parts(&place))) {
        return Err(FsError::Ignored {
            path: rel.to_owned(),
            folder: true,
        });
    }
    Ok(())
}

/// Refuses entry `rel`, which moves, is deleted or is put there, when it has
/// the name of an ignored folder's own page and `is_dir`: only a file is that
/// page, and a folder of its name is something in the ignored folder.
pub fn ensure_own_page_is_a_file(root: &Path, rel: &str, is_dir: bool) -> Result<(), FsError> {
    if !is_dir {
        return Ok(());
    }
    let (ignored, path) = (Ignored::read(root)?, segments(rel));
    if ignored.folders.iter().any(|folder| starts_with(&path, &folder.key) && is_own_page(&path, &folder.key)) {
        return Err(inside(rel));
    }
    Ok(())
}

/// Refuses folder or file `given` (below `root`) that, once links are
/// resolved, is inside an ignored folder; a link to an ignored folder itself
/// (what is in it would be reached under another name); and a path that goes
/// through an ignored entry that is a link. `real` is where `given` is, or
/// would be, once links are resolved, and `real_root` where `root` is.
pub fn ensure_not_behind(root: &Path, given: &Path, real_root: &Path, real: &Path) -> Result<(), FsError> {
    let ignored = Ignored::read(root)?;
    let Ok(real) = real.strip_prefix(real_root) else {
        return Ok(());
    };
    if ignored.folders.is_empty() {
        return Ok(());
    }
    let real = parts(real);
    let refused = || Err(inside(real.join("/")));
    if ignored.hides(real_root, &real) {
        return refused();
    }
    // No link on the way: `real` is what was asked for, and `ensure_visible`
    // (or the caller) knows it by that name.
    let below = given.strip_prefix(root).ok();
    let as_given = below.map(parts);
    if as_given.as_ref() == Some(&real) {
        return Ok(());
    }
    let same_spelling_aside = as_given.is_some_and(|given| {
        given.len() == real.len() && given.iter().zip(&real).all(|(given, real)| fold(given) == fold(real))
    });
    if (!same_spelling_aside && ignored.names(&real.join("/"))) || below.is_none_or(|below| ignored.leads_through(real_root, below)) {
        return refused();
    }
    Ok(())
}

/// Where the entry `path` is, relative to the workspace: the folders above it
/// with their links resolved (those that aren't there as they are written),
/// the entry itself never followed. None when that is outside.
fn place(root: &Path, path: &Path) -> Result<Option<PathBuf>, FsError> {
    let mut above = path.parent().unwrap_or(root);
    while fs::symlink_metadata(above).is_err() {
        let Some(parent) = above.parent() else { break };
        above = parent;
    }
    let Ok(rest) = path.strip_prefix(above) else {
        return Ok(None);
    };
    let real = match fs::canonicalize(above) {
        Ok(real) => real.join(rest),
        // A link that leads nowhere: whoever follows it finds nothing.
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    Ok(real.strip_prefix(fs::canonicalize(root)?).ok().map(Path::to_path_buf))
}

/// A relative path's segments. One that isn't UTF-8 can't be named by a line.
fn parts(path: &Path) -> Vec<&str> {
    path.iter().map(|part| part.to_str().unwrap_or("\u{fffd}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsops::{HeadCache, list_tree, read_page};
    use crate::pageops::{PageMove, PageWrite, move_pages};
    use std::time::Instant;

    fn put(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// What `with` costs next to `without`, as the ratio of the quickest run
    /// of each, their runs alternating so a busy moment hits both. Only noise
    /// makes a run slower, never quicker, so more runs only bring both nearer
    /// to what the work itself costs: it stops once the ratio is under
    /// `limit`, and gives up after `runs`.
    fn ratio(limit: f64, runs: usize, mut without: impl FnMut() -> Duration, mut with: impl FnMut() -> Duration) -> f64 {
        let (mut a, mut b) = (Duration::MAX, Duration::MAX);
        for run in 0..runs {
            a = a.min(without());
            b = b.min(with());
            if run >= 5 && b.as_secs_f64() <= a.as_secs_f64() * limit {
                break;
            }
        }
        eprintln!("without {a:?}, with {b:?}");
        b.as_secs_f64() / a.as_secs_f64()
    }

    fn timed(work: impl FnOnce()) -> Duration {
        let start = Instant::now();
        work();
        start.elapsed()
    }

    /// A notebook of `pages` pages in layers, ten to a folder; the
    /// pages' paths.
    fn notebook(root: &Path, pages: usize) -> Vec<String> {
        let page = |n: usize| format!("{} Шар/Тема {}/Нотатка {n}.md", n % 8 + 1, n / 10 % (pages / 80).max(1));
        let text = format!("---\ntitle: \"x\"\n---\n{}\n", "Текст нотатки. ".repeat(40));
        (0..pages).map(page).inspect(|rel| put(root, rel, &text)).collect()
    }

    /// The same notebook on the same disk, its folder of code moved in and out
    /// between runs. The baseline is well over 10 times the noise of a run.
    #[test]
    fn an_ignored_code_folder_costs_the_listing_at_most_a_tenth() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, aside) = (tmp.path().join("ws"), tmp.path().join("Розробка"));
        notebook(&root, 6000);
        put(&aside, "Розробка.md", "Увесь код.\n");
        put(&aside, "проєкт/.git/HEAD", "ref\n");
        for dir in 0..200 {
            let dir = aside.join(format!("проєкт/node_modules/пакет {dir}"));
            fs::create_dir_all(&dir).unwrap();
            for file in 0..100 {
                fs::write(dir.join(format!("{file}.md")), "code\n").unwrap();
            }
        }
        let code = root.join("Розробка");
        let listing = || timed(|| drop(list_tree(&root, &mut HeadCache::default()).unwrap()));
        put(&root, IGNORE_FILE, "Розробка/\n");
        let without = || listing();
        let with = || {
            fs::rename(&aside, &code).unwrap();
            let time = listing();
            fs::rename(&code, &aside).unwrap();
            time
        };
        let ignored = ratio(1.1, 40, without, with);
        assert!(ignored <= 1.1, "{ignored:.3} times as long");
        // The measure can tell: the same folder, not ignored, is far slower.
        fs::remove_file(root.join(IGNORE_FILE)).unwrap();
        let walked = ratio(0.0, 2, without, with);
        assert!(walked > 2.0, "{walked:.3} times as long");
    }

    /// A rename as the app does it on 1,000 pages: the listing, every page
    /// read (pageOps.ts), then the move and the pages whose links change. Few
    /// change here, so the reads, where the rule is asked most, weigh most.
    /// Two notebooks made alike, one with an ignore file of three lines: its file is
    /// settled, as it is but for the 2 s after someone changes it.
    #[test]
    fn the_ignore_file_costs_a_rename_on_a_thousand_pages_at_most_a_tenth() {
        let tmp = tempfile::tempdir().unwrap();
        let (plain, ruled) = (tmp.path().join("plain"), tmp.path().join("ruled"));
        let mut pages = Vec::new();
        for root in [&plain, &ruled] {
            pages = notebook(root, 1000);
            put(root, "Стара.md", "x\n");
            put(root, "Розробка/проєкт/README.md", "code\n");
        }
        put(&ruled, IGNORE_FILE, "Розробка/\n9 Clouds/Дощ/\n9 Clouds/Листи для друзів/\n");
        std::thread::sleep(SETTLED + Duration::from_millis(100));
        let rename = |root: &Path| {
            let (from, to) = if root.join("Стара.md").exists() { ("Стара.md", "Нова.md") } else { ("Нова.md", "Стара.md") };
            timed(|| {
                list_tree(root, &mut HeadCache::default()).unwrap();
                let read: Vec<_> = pages.iter().map(|page| read_page(root, page).unwrap()).collect();
                let write = |i: usize| PageWrite {
                    path: pages[i].clone(),
                    text: format!("{}+\n", read[i].text),
                    expected_hash: read[i].hash.clone(),
                };
                let moves = [PageMove { from: from.into(), to: to.into(), join: false }];
                move_pages(root, root, &moves, &[write(0), write(1)]).unwrap();
            })
        };
        let cost = ratio(1.1, 40, || rename(&plain), || rename(&ruled));
        assert!(cost <= 1.1, "{cost:.3} times as long");
    }

    /// The rules are kept between checks, so every way a file can change must
    /// be seen by the next check, also one that keeps its size and sets its
    /// modification time back.
    #[test]
    fn a_change_of_the_file_is_seen_by_the_next_check() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let file = root.join(IGNORE_FILE);
        let old = SystemTime::now() - Duration::from_secs(3600);
        let set_back = |path: &Path| fs::File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
        let hidden = |rel: &str| ensure_visible(root, rel).is_err();
        put(root, IGNORE_FILE, "Aaa/\n");
        set_back(&file);
        std::thread::sleep(SETTLED + Duration::from_millis(100));
        assert!(hidden("Aaa/x.md") && !hidden("Bbb/x.md"));
        let kept = Ignored::read(root).unwrap();
        // (Another test's workspace may take the one place in between.)
        let kept_again = (0..50).any(|_| Arc::ptr_eq(&Ignored::read(root).unwrap(), &Ignored::read(root).unwrap()));
        assert!(kept_again, "it is kept while nothing changes");
        drop(kept);

        // Rewritten in place, the same size, its time set back.
        fs::write(&file, "Bbb/\n").unwrap();
        set_back(&file);
        assert!(!hidden("Aaa/x.md") && hidden("Bbb/x.md"), "in place");
        // At once again, before it is settled.
        fs::write(&file, "Ccc/\n").unwrap();
        set_back(&file);
        assert!(!hidden("Bbb/x.md") && hidden("Ccc/x.md"), "right after");
        // Another file renamed over it.
        put(root, "new", "Ddd/\n");
        set_back(&root.join("new"));
        fs::rename(root.join("new"), &file).unwrap();
        assert!(!hidden("Ccc/x.md") && hidden("Ddd/x.md"), "replaced");
        // Gone, unreadable, back.
        fs::remove_file(&file).unwrap();
        assert!(!hidden("Ddd/x.md"), "removed");
        fs::write(&file, b"\xff").unwrap();
        assert!(matches!(ensure_visible(root, "x.md"), Err(FsError::Io { .. })), "not text");
        fs::write(&file, "Aaa/\n").unwrap();
        assert!(hidden("Aaa/x.md"), "back");
    }

    #[test]
    fn only_a_stamp_that_must_change_with_the_file_is_trusted() {
        let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1000);
        assert!(tells_every_change((990, 123_456_789), now));
        // Changed a moment ago: a second change could get the same time.
        assert!(!tells_every_change((999, 123_456_789), now));
        // Ahead of the clock.
        assert!(!tells_every_change((2000, 123_456_789), now));
        // Whole seconds or 10 ms: FAT and exFAT, whose time any program can set.
        assert!(!tells_every_change((990, 0), now));
        assert!(!tells_every_change((990, 120_000_000), now));
    }

    /// Asks the disk itself: for every character with another letter case or
    /// Unicode form, whether both names open one file. Names `fold` takes for
    /// two must be two there, or an ignored folder could be reached by the
    /// other one.
    #[test]
    fn the_disk_never_takes_two_names_for_one_that_fold_tells_apart() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut one, mut wrong) = (0, Vec::new());
        for c in ('\u{80}'..='\u{1ffff}').filter(|c| c.is_alphanumeric() || !c.is_control()) {
            let own = c.to_string();
            let nfd = DecomposingNormalizerBorrowed::new_nfd().normalize(&own).into_owned();
            let (lower, upper) = (own.to_lowercase(), own.to_uppercase());
            let both = lower.to_uppercase();
            let mut others = vec![nfd, both.to_lowercase(), lower, upper, both];
            others.retain(|other| *other != own);
            if others.is_empty() {
                continue;
            }
            let name = |of: &str| format!("a{of}b");
            let path = tmp.path().join(name(&own));
            if fs::write(&path, "").is_err() {
                continue;
            }
            for other in others.iter().filter(|other| tmp.path().join(name(other)).exists()) {
                one += 1;
                if fold(&name(&own)) != fold(&name(other)) {
                    wrong.push(format!("{own} (U+{:04X}) and {other}", c as u32));
                }
            }
            fs::remove_file(&path).unwrap();
        }
        assert!(wrong.is_empty(), "{} pairs: {wrong:?}", wrong.len());
        if cfg!(target_os = "macos") {
            assert!(one > 1000, "the disk ignores letter case: {one}");
        }
    }

    /// And the other way round: two names `fold` takes for one are one there,
    /// or another file would pass for a folder's own page.
    #[test]
    #[cfg(target_os = "macos")]
    fn fold_never_takes_two_names_for_one_that_the_disk_tells_apart() {
        let tmp = tempfile::tempdir().unwrap();
        let (mut one, mut wrong) = (0, Vec::new());
        for c in ('\u{80}'..='\u{1ffff}').filter(|c| !c.is_control()) {
            let own = format!("a{c}b");
            let folded = fold(&own);
            let path = tmp.path().join(&own);
            if folded == own || fs::write(&path, "").is_err() {
                continue;
            }
            one += 1;
            if !tmp.path().join(&folded).exists() {
                wrong.push(format!("U+{:04X} {own} and {folded}", c as u32));
            }
            fs::remove_file(&path).unwrap();
        }
        assert!(wrong.is_empty(), "{} pairs: {wrong:?}", wrong.len());
        assert!(one > 1000, "{one}");
        assert_ne!(fold("Wıkı"), fold("Wiki"));
    }

    #[test]
    fn a_name_is_told_apart_by_its_start_only_when_that_is_sure() {
        for (part, line) in [("Code", "code"), ("e\u{301}t", "ÉT"), ("K", "\u{212a}"), ("s", "ſ"), ("a", "A"), ("9 Clouds", "9 clouds"), ("", "")] {
            assert!(is_name(part, &fold(line)) && is_name(line, &fold(part)), "{part:?} is {line:?}");
        }
        for (part, line) in [("Code", "Core"), ("Code", "node"), ("e", "é"), ("5 Шар", "9 Clouds"), ("a", ""), ("", "a")] {
            assert!(!is_name(part, &fold(line)), "{part:?} isn't {line:?}");
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn the_own_page_is_listed_as_the_disk_spells_it() {
        let tmp = tempfile::tempdir().unwrap();
        put(tmp.path(), "Code/code.md", "c\n");
        put(tmp.path(), IGNORE_FILE, "Code/\n");
        let tree = list_tree(tmp.path(), &mut HeadCache::default()).unwrap();
        let children = tree[0].children.as_ref().unwrap();
        assert_eq!((children[0].name.as_str(), children[0].path.as_str()), ("code.md", "Code/code.md"));
        // Under any spelling the disk takes for it, there or to be made.
        for spelled in ["Code/code.md", "Code/Code.md", "Code/CODE.MD", "code/Code.md"] {
            assert_eq!(read_page(tmp.path(), spelled).unwrap().text, "c\n", "{spelled}");
        }
        for (folder, spelled) in [("Straße", "Straße/STRASSE.md"), ("Café", "Café/cafe\u{301}.md"), ("Plain", "PLAIN/plain.md")] {
            fs::create_dir(tmp.path().join(folder)).unwrap();
            put(tmp.path(), IGNORE_FILE, &format!("{folder}/\n"));
            crate::pageops::create_page(tmp.path(), tmp.path(), spelled, "made\n", &[]).unwrap();
            assert_eq!(read_page(tmp.path(), &format!("{folder}/{folder}.md")).unwrap().text, "made\n");
        }
    }

    /// A second link can lead to the first by a path that spells the
    /// notebook's own folder, or one above it, as the disk doesn't list it.
    #[test]
    #[cfg(target_os = "macos")]
    fn nothing_is_read_through_an_ignored_link_by_another_spelling_of_the_notebooks_folder() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let above = fs::canonicalize(tmp.path()).unwrap().join("Above");
        let root = above.join("ws");
        put(&root, "Pictures/c.md", "pic\n");
        put(&root, "Layer/Pictures/c.md", "pic\n");
        put(&root, "Code/x.md", "code\n");
        symlink("Pictures", root.join("Shortcut")).unwrap();
        symlink("Pictures", root.join("Layer/Shortcut")).unwrap();
        let ways = [
            ("Plain", PathBuf::from("Shortcut")),
            ("Whole", above.join("WS/Shortcut")),
            ("Up", PathBuf::from("../WS/Shortcut")),
            ("Twice up", PathBuf::from("../../ABOVE/Ws/shortcut")),
            ("Deeper", PathBuf::from("../WS/Layer/Shortcut")),
            ("In and out", PathBuf::from("../WS/Code/../Pictures")),
        ];
        for (name, to) in &ways {
            symlink(to, root.join(name)).unwrap();
            assert_eq!(read_page(&root, &format!("{name}/c.md")).unwrap().text, "pic\n", "{name} before");
        }
        put(&root, IGNORE_FILE, "Shortcut/\nLayer/Shortcut/\n");
        for (name, _) in &ways[..5] {
            let read = read_page(&root, &format!("{name}/c.md"));
            assert!(matches!(read, Err(FsError::Ignored { .. })), "{name}: {read:?}");
        }
        // By the same spellings, what no line names is read.
        symlink("../WS/Pictures/c.md", root.join("Open.md")).unwrap();
        for open in ["In and out/c.md", "Open.md", "Pictures/c.md"] {
            assert_eq!(read_page(&root, open).unwrap().text, "pic\n", "{open}");
        }
    }

    #[test]
    fn the_apps_own_files_or_a_folder_outside_can_t_be_named() {
        let ignored = Ignored::parse(".trash/\n.Trash/x\n.notebook-root.md\n../x\na/../b\n/\n\n# c\n./#d\n/*\n.git/\n");
        assert_eq!(ignored.folders.iter().map(|f| f.line.as_str()).collect::<Vec<_>>(), ["#d", ".git"]);
    }
}
