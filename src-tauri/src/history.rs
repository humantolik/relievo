//! Earlier versions of pages (docs/history.md; FORMAT "Sync & safety").
//!
//! - A version is a page's text as it was, an ordinary file. Its folder is at
//!   the page's own path under `.notebook-app/history/`, `.trash/` included, so
//!   what moves a page moves its versions the same way (`follow`).
//! - A version's name says when it was kept and what came then:
//!   `2026-12-22 14.05.12 +0200 before it was changed outside.md`. Nothing
//!   else says it, and no file here is written twice.
//! - A text a page has a version of isn't kept twice: that file takes the
//!   new moment.
//! - Moves are written down next to the pages' folders (`<moment> moves.json`),
//!   so links in older versions can follow them when one is looked at. A copy
//!   of a page starts with the versions of the original, and is written down
//!   there too.
//! - Cleaning removes only files named as `keep` and `follow` name them, and
//!   never a page's last five.
//!
//! Nothing here is in the way of anything else: a save, a rename or a delete
//! goes on when its versions can't be written or moved.

use crate::characters;
use crate::fsops::{self, FsError, PageContent, TRASH_DIR};
use crate::version::{self, SIDECAR_DIR};
use chrono::{DateTime, Datelike, FixedOffset, Local, TimeDelta};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// In `.notebook-app/`.
const HISTORY_DIR: &str = "history";
/// How a file with moves ends, after its moment.
const MOVES: &str = "moves.json";

/// While the person goes on writing, a version at most this often.
const EVERY: TimeDelta = TimeDelta::minutes(15);
/// A text another program wrote and replaced again within this time is a
/// draft, that nobody can have worked with: kept only that often too.
const DRAFT: Duration = Duration::from_secs(60);
/// While a page has this many versions from the last hour, another program's
/// own texts too are kept only that often: one that writes a page every
/// minute, all day.
const BUSY: usize = 10;

/// All versions stay this long...
const ALL: TimeDelta = TimeDelta::days(7);
/// ...the first and the last of each day this long...
const DAILY: TimeDelta = TimeDelta::days(14);
/// ...and the last of each week this long.
const WEEKLY: TimeDelta = TimeDelta::days(90);
/// The last ones of a page always stay.
const ALWAYS: usize = 5;
/// What a page's versions may take together.
const MOST_BYTES: u64 = 20 * 1024 * 1024;

pub type Moment = DateTime<FixedOffset>;

const STAMP: &str = "%Y-%m-%d %H.%M.%S %z";
/// The length of a moment as `STAMP` writes it.
const STAMP_LEN: usize = "2026-12-22 14.05.12 +0200".len();

/// Now, in the local time zone.
pub fn now() -> Moment {
    #[cfg(test)]
    if let Some(fixed) = clock::fixed() {
        return fixed;
    }
    Local::now().fixed_offset()
}

/// A clock the tests set, on their thread.
#[cfg(test)]
pub(crate) mod clock {
    use super::{Moment, STAMP};
    use std::cell::Cell;

    thread_local! {
        static NOW: Cell<Option<Moment>> = const { Cell::new(None) };
    }

    pub fn fixed() -> Option<Moment> {
        NOW.with(Cell::get)
    }

    pub fn at(stamp: &str) -> Moment {
        Moment::parse_from_str(stamp, STAMP).expect("a moment as versions are named")
    }

    pub fn set(now: Option<Moment>) {
        NOW.with(|n| n.set(now));
    }
}

/// What came when a version was kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why<'a> {
    /// The first save after the page was opened, or after another program
    /// changed it.
    First,
    /// The person went on writing.
    Writing,
    /// The person left the page.
    Left,
    /// Another program changed it; its name, when the app was told.
    Outside(Option<&'a str>),
    /// The person accepted a change an agent proposed; its app's name.
    Accepted(&'a str),
    /// Another program's text, over which the person kept their own ("Keep
    /// mine").
    Mine,
    /// Another program deleted it.
    Gone,
    /// The person took back an older version.
    Older,
}

impl Why<'_> {
    /// In words, as the file's name and the window say it.
    fn words(&self) -> String {
        match self {
            Why::First => "before editing".into(),
            Why::Writing => "while editing".into(),
            Why::Left => "after editing".into(),
            Why::Outside(by) => match by.map(program).filter(|by| !by.is_empty()) {
                Some(by) => format!("before {by} changed it"),
                None => "before it was changed outside".into(),
            },
            Why::Accepted(by) => match Some(program(by)).filter(|by| !by.is_empty()) {
                Some(by) => format!("before {by} changed it"),
                None => "before an agent changed it".into(),
            },
            Why::Mine => "before your version took its place".into(),
            Why::Gone => "before it was deleted outside".into(),
            Why::Older => "before an older version was taken back".into(),
        }
    }

    /// The person's own writing: a newest version with the same text says it
    /// already.
    fn is_writing(&self) -> bool {
        matches!(self, Why::First | Why::Writing | Why::Left)
    }
}

/// A program's name as part of a file name: on one line, short (a file's name
/// holds 255 bytes), with nothing a name can't hold and nothing that doesn't
/// show or turns the direction of text.
fn program(name: &str) -> String {
    let odd: Vec<char> = characters::odd_in(name).into_iter().map(|(c, _)| c).collect();
    let fit: String = name.chars().map(|c| if c.is_control() || odd.contains(&c) || r#"/\:*?"<>|"#.contains(c) { ' ' } else { c }).collect();
    let mut words = fit.split_whitespace().collect::<Vec<_>>().join(" ");
    while words.chars().count() > 60 || words.len() > 120 {
        words.pop();
    }
    words.trim_end().to_owned()
}

/// A version in a page's folder.
#[derive(Debug, Clone)]
struct Version {
    name: String,
    at: Moment,
}

impl Version {
    /// None for a name `keep` doesn't give.
    fn named(name: &str) -> Option<Version> {
        let at = moment_in(name)?;
        let why = name[STAMP_LEN..].strip_prefix(' ')?.strip_suffix(".md")?;
        (!why.is_empty()).then(|| Version { name: name.to_owned(), at })
    }

    /// What its name says came then, without the number a taken name got
    /// (`… (2)`; iCloud Drive's own copies are `… 2`).
    fn why(&self) -> &str {
        let why = &self.name[STAMP_LEN + 1..self.name.len() - 3];
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        match why.rsplit_once(' ') {
            Some((words, n)) if digits(n) || n.strip_prefix('(').and_then(|n| n.strip_suffix(')')).is_some_and(digits) => words,
            _ => why,
        }
    }

    /// Whether the file in `dir` holds `text`. One iCloud Drive took off this
    /// Mac isn't downloaded for it.
    fn holds(&self, dir: &Path, text: &[u8]) -> bool {
        let file = dir.join(&self.name);
        fs::symlink_metadata(&file).is_ok_and(|meta| meta.len() == text.len() as u64 && !fsops::is_dataless(&meta))
            && fs::read(&file).is_ok_and(|bytes| bytes == text)
    }
}

/// The moment a file's name starts with.
fn moment_in(name: &str) -> Option<Moment> {
    Moment::parse_from_str(name.get(..STAMP_LEN)?, STAMP).ok()
}

/// `.notebook-app/history/`, when it is there and inside the notebook.
fn history(root: &Path) -> Option<PathBuf> {
    let dir = root.join(SIDECAR_DIR).join(HISTORY_DIR);
    (dir.is_dir() && fsops::is_inside(root, &dir).unwrap_or(false)).then_some(dir)
}

/// Whether `dir`, and every folder between it and `history`, is there and is a
/// folder itself, not a link to one.
fn real_folders(history: &Path, dir: &Path) -> bool {
    dir.starts_with(history)
        && dir
            .ancestors()
            .take_while(|at| *at != history)
            .chain([history])
            .all(|at| fs::symlink_metadata(at).is_ok_and(|meta| meta.is_dir()))
}

/// The folder of page `rel`'s versions, made or not. Refused for what has
/// none: a path that is no page of the notebook, or leads out of it.
fn folder_of(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let page = fsops::resolve_page_path(root, rel)?;
    // (Its own folder may be gone, deleted outside with it.)
    if page.parent().is_some_and(Path::exists) {
        fsops::page_file(root, &page)?;
    }
    Ok(root.join(SIDECAR_DIR).join(HISTORY_DIR).join(rel))
}

/// The versions of page `rel`, the oldest first.
fn versions_of(root: &Path, rel: &str) -> Result<Vec<Version>, FsError> {
    let dir = folder_of(root, rel)?;
    Ok(if history(root).is_some() { versions_in(&dir) } else { Vec::new() })
}

/// The versions in `dir`, the oldest first.
fn versions_in(dir: &Path) -> Vec<Version> {
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<Version> = read
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| Version::named(entry.file_name().to_str()?))
        .collect();
    found.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.name.cmp(&b.name)));
    found
}

// --- Keeping --------------------------------------------------------------------

/// The notebooks whose person wants nothing of the app's in the folder: a no to the
/// question that says what goes there (FormatBanner.tsx). None is kept in them, and those
/// that are there stay as they are.
static NONE_IN: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// From now on none is kept in `root`, or they are again.
pub fn keep_none(root: &Path, none: bool) {
    let mut all = NONE_IN.lock().unwrap_or_else(PoisonError::into_inner);
    all.retain(|other| other != root);
    if none {
        all.push(root.to_owned());
    }
}

/// Whether earlier versions are kept in `root`.
pub fn is_kept_in(root: &Path) -> bool {
    !NONE_IN.lock().unwrap_or_else(PoisonError::into_inner).iter().any(|other| other == root)
}

/// Keeps `text`, which page `rel` held until now, or is about to lose.
pub fn keep(root: &Path, rel: &str, text: &[u8], why: Why, now: Moment) -> Result<(), FsError> {
    keep_for_now(root, rel, text, why, now).map(drop)
}

/// A version kept before something that may still fail.
#[derive(Debug, Default)]
pub struct Kept {
    /// Its file; none when nothing was kept, or it was there already.
    file: Option<PathBuf>,
    /// Where that was before, when an older version took the new moment.
    was: Option<PathBuf>,
    /// The folders made for it, the innermost first.
    made: Vec<PathBuf>,
}

impl Kept {
    /// What it was kept before didn't happen: the page still holds that text.
    pub fn take_back(self) {
        let Some(file) = self.file else { return };
        let _ = match self.was {
            Some(was) => fsops::rename_new(&file, &was),
            None => fs::remove_file(&file).map_err(FsError::from),
        };
        for dir in self.made {
            let _ = fs::remove_dir(dir);
        }
    }
}

/// `keep`, which can be taken back.
pub fn keep_for_now(root: &Path, rel: &str, text: &[u8], why: Why, now: Moment) -> Result<Kept, FsError> {
    version::ensure_writable(root)?;
    let dir = folder_of(root, rel)?;
    // (A page just made: there is nothing in it to come back to.)
    if text.is_empty() || !is_kept_in(root) {
        return Ok(Kept::default());
    }
    let versions = versions_of(root, rel)?;
    let now = after(&versions, now);
    if let Some(i) = versions.iter().rposition(|v| v.holds(&dir, text)) {
        if i + 1 == versions.len() && why.is_writing() {
            return Ok(Kept::default());
        }
        let was = dir.join(&versions[i].name);
        // (It may have been cleaned away this moment: then it is written.)
        if let Ok(file) = place(&dir, why, now, |to| fsops::rename_new(&was, to)) {
            return Ok(Kept { file: Some(file), was: Some(was), made: Vec::new() });
        }
    }
    let made = dir.ancestors().take_while(|dir| fs::symlink_metadata(dir).is_err()).map(Path::to_path_buf).collect();
    fsops::create_dir_inside(root, &dir)?;
    let file = place(&dir, why, now, |to| fsops::write_new_shared_file(to, text))?;
    clean(&dir, now);
    Ok(Kept { file: Some(file), was: None, made })
}

/// `now`, or right after the newest version when that is from this second
/// too: names tell the order.
fn after(versions: &[Version], now: Moment) -> Moment {
    let newest = versions.last().map(|v| v.at).filter(|at| (TimeDelta::seconds(-1)..TimeDelta::minutes(1)).contains(&(*at - now)));
    newest.map_or(now, |at| at.with_timezone(now.offset()) + TimeDelta::seconds(1))
}

/// Has `put` put a file in `dir` under the moment's first free name; gives it.
fn place(dir: &Path, why: Why, now: Moment, put: impl Fn(&Path) -> Result<(), FsError>) -> Result<PathBuf, FsError> {
    let base = format!("{} {}", now.format(STAMP), why.words());
    for n in 1.. {
        let to = dir.join(if n == 1 { format!("{base}.md") } else { format!("{base} ({n}).md") });
        if fs::symlink_metadata(&to).is_err() {
            return put(&to).map(|()| to);
        }
    }
    unreachable!()
}

/// A save of the person's writing.
#[derive(Debug, Clone, Copy)]
pub struct Sitting {
    /// The first one since the page was opened, or since another program
    /// changed it: what it replaces is kept however little time has passed.
    /// Once the page is left, nothing in the window brings that back.
    pub first: bool,
    pub now: Moment,
}

/// Before a save replaces `text`: keeps it when it is time.
pub fn before_save(root: &Path, rel: &str, text: &[u8], sitting: Sitting) -> Result<(), FsError> {
    if !sitting.first {
        let versions = versions_of(root, rel)?;
        // A page without versions counts from when it was made: the first words
        // of a new one are none.
        let made = || fs::metadata(root.join(rel)).and_then(|meta| meta.created()).ok().map(|at| DateTime::<Local>::from(at).fixed_offset());
        if !is_due(versions.last().map(|v| v.at).or_else(made), sitting.now) {
            return Ok(());
        }
    }
    keep(root, rel, text, if sitting.first { Why::First } else { Why::Writing }, sitting.now)
}

/// Whether the last version is `EVERY` old. One from the future says the
/// clock was set back: waiting for it could take forever.
fn is_due(last: Option<Moment>, now: Moment) -> bool {
    last.is_none_or(|last| {
        let age = now - last;
        age >= EVERY || age < TimeDelta::minutes(-1)
    })
}

/// Another program replaced `text`. `stood`: how long that text was there,
/// when it was another program's too and the person did nothing with it. While
/// such changes come thick and fast, they are kept only now and then.
pub fn before_outside(root: &Path, rel: &str, text: &[u8], by: Option<&str>, stood: Option<Duration>, now: Moment) -> Result<(), FsError> {
    if let Some(stood) = stood {
        let versions = versions_of(root, rel)?;
        let lately = versions.iter().filter(|v| now - v.at < TimeDelta::hours(1)).count();
        if (stood < DRAFT || lately >= BUSY) && !is_due(versions.last().map(|v| v.at), now) {
            return Ok(());
        }
    }
    keep(root, rel, text, Why::Outside(by), now)
}

/// Keeps page `rel` as its file has it now.
pub fn keep_page(root: &Path, rel: &str, why: Why, now: Moment) -> Result<(), FsError> {
    version::ensure_writable(root)?;
    let page = fsops::page_file(root, &fsops::resolve_page_path(root, rel)?)?;
    keep(root, rel, &fs::read(page)?, why, now)
}

// --- Looking --------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listed {
    /// Its file's name.
    pub id: String,
    /// In ms since 1970.
    pub at: i64,
    /// In words: "before editing".
    pub why: String,
    /// It is what the page holds now.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub same: bool,
}

/// Moves made at one moment, each from and to; for an entry in `.trash/`, the
/// place it comes back to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Moved {
    pub at: i64,
    pub moves: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PageHistory {
    /// The newest first.
    pub versions: Vec<Listed>,
    /// What moved in the notebook since the oldest of them, in order.
    pub moves: Vec<Moved>,
}

#[derive(Default, Serialize, Deserialize)]
struct MovesFile {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    moves: Vec<(String, String)>,
    /// A page and its folder, each with its copy.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    copies: Vec<(String, String)>,
}

/// The versions of page `rel`. Reads names, and one text at most (the page's
/// own, where a version is as long). Changes nothing.
pub fn page_history(root: &Path, rel: &str) -> Result<PageHistory, FsError> {
    let dir = folder_of(root, rel)?;
    let Some(all) = history(root) else {
        return Ok(PageHistory { versions: Vec::new(), moves: Vec::new() });
    };
    let page = fsops::resolve_page_path(root, rel).ok().and_then(|page| fs::read(page).ok());
    let versions = versions_in(&dir);
    let moves = versions.first().map_or_else(Vec::new, |oldest| moves_since(&all, rel, oldest.at));
    let versions = versions
        .into_iter()
        .rev()
        .map(|v| Listed {
            at: v.at.timestamp_millis(),
            why: v.why().to_owned(),
            same: page.as_ref().is_some_and(|text| v.holds(&dir, text)),
            id: v.name,
        })
        .collect();
    Ok(PageHistory { versions, moves })
}

/// The moves written down since `since`, for the versions of page `rel`; in
/// the same second counts, since a page is left right before it moves. That
/// the page was made as a copy, or is in the folder of one, is a move from the
/// original's place, for this page alone.
fn moves_since(history: &Path, rel: &str, since: Moment) -> Vec<Moved> {
    let read = |file: &Path| serde_json::from_slice::<MovesFile>(&fs::read(file).ok()?).ok();
    let written = moves_files(history).into_iter().filter(|(at, _)| *at >= since);
    let mut found: Vec<(i64, MovesFile)> = written.filter_map(|(at, file)| Some((at.timestamp_millis(), read(&file)?))).collect();
    found.sort_by_key(|(at, _)| *at);
    // Where the page was then, from the last one back.
    let mut place = rel.to_owned();
    let mut out: Vec<Moved> = Vec::new();
    for (at, MovesFile { moves, copies }) in found.into_iter().rev() {
        for (list, always) in [(copies, false), (moves, true)] {
            let before = list.iter().find_map(|(from, to)| moved(&place, to, from));
            if always && !list.is_empty() || before.is_some() {
                out.push(Moved { at, moves: list });
            }
            place = before.unwrap_or(place);
        }
    }
    out.reverse();
    out
}

/// Where `rel` is once `from` is at `to`: itself, or something in it.
fn moved(rel: &str, from: &str, to: &str) -> Option<String> {
    let rest = rel.strip_prefix(from)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

fn moves_files(history: &Path) -> Vec<(Moment, PathBuf)> {
    let Ok(read) = fs::read_dir(history) else {
        return Vec::new();
    };
    let mut found: Vec<(Moment, PathBuf)> = read
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let rest = name.get(STAMP_LEN..)?.strip_prefix(' ')?;
            // (` (2)` when two came in one second.)
            let ours = rest.strip_prefix("moves").is_some_and(|rest| rest.ends_with(".json"));
            Some((moment_in(&name).filter(|_| ours)?, entry.path()))
        })
        .collect();
    found.sort();
    found
}

/// The text of version `id` of page `rel`.
pub fn read_version(root: &Path, rel: &str, id: &str) -> Result<PageContent, FsError> {
    let no_version = || FsError::InvalidPath { message: format!("not a version: {id:?}") };
    if id.contains('/') || Version::named(id).is_none() {
        return Err(no_version());
    }
    let file = folder_of(root, rel)?.join(id);
    let gone = || FsError::NotFound { path: id.to_owned() };
    let meta = match fs::symlink_metadata(&file) {
        Ok(meta) if history(root).is_some() => meta,
        Ok(_) => return Err(no_version()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(gone()),
        Err(e) => return Err(e.into()),
    };
    if !meta.is_file() {
        return Err(no_version());
    }
    let bytes = fs::read(&file)?;
    let hash = fsops::hash_bytes(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| FsError::NotUtf8)?;
    Ok(PageContent { text, hash })
}

// --- Following ------------------------------------------------------------------

/// Entries of the notebook moved (pages, folders; into, out of and inside
/// `.trash/` too): their versions go along, and the moves are written down.
/// What can't be moved stays where it is; doing it again does no harm.
pub fn follow<'a>(root: &Path, moves: impl IntoIterator<Item = (&'a str, &'a str)>, now: Moment) {
    let Some(history) = history(root).filter(|_| version::ensure_writable(root).is_ok()) else {
        return;
    };
    let mut noted = Vec::new();
    let mut at = now;
    for (from, to) in moves {
        if !bring_page(root, &history, from, to) {
            continue;
        }
        // (A version kept as the page was left for the move can be a second
        // ahead, `after`, and the move still came after it.)
        at = versions_in(&history.join(to)).last().map_or(at, |last| at.max(last.at));
        let (from, to) = (out_of_trash(from), out_of_trash(to));
        // (A deleted page that follows moves as its folder does.)
        let whole = (from.to_owned(), to.to_owned());
        if from != to && !noted.contains(&whole) {
            noted.push(whole);
        }
    }
    note(&history, MovesFile { moves: noted, ..MovesFile::default() }, at.with_timezone(now.offset()));
}

/// A page was copied, and its folder: `copies`, each from and to. The copies
/// start with the versions of the originals (no more room on the Mac's own
/// disk, which keeps one file's bytes once however often it is copied).
pub fn copy(root: &Path, copies: &[(String, String)], now: Moment) {
    let Some(history) = history(root).filter(|_| version::ensure_writable(root).is_ok()) else {
        return;
    };
    let mut any = false;
    for (from, to) in copies.iter().filter(|(from, to)| is_plain(from) && is_plain(to)) {
        any |= copy_versions(root, &history.join(from), &history.join(to));
    }
    if any {
        note(&history, MovesFile { copies: copies.to_vec(), ..MovesFile::default() }, now);
    }
}

/// Copies the versions in `from`, and in what is in it, to `to`; whether there
/// were any.
fn copy_versions(root: &Path, from: &Path, to: &Path) -> bool {
    let mut any = false;
    for entry in fs::read_dir(from).into_iter().flatten().flatten() {
        let (name, Ok(kind)) = (entry.file_name(), entry.file_type()) else { continue };
        if kind.is_dir() {
            any |= copy_versions(root, &entry.path(), &to.join(name));
        } else if kind.is_file() && name.to_str().is_some_and(|name| Version::named(name).is_some()) {
            let copy = to.join(name);
            if fs::symlink_metadata(&copy).is_err() && fsops::create_dir_inside(root, to).is_ok() {
                any |= fs::copy(entry.path(), copy).is_ok();
            }
        }
    }
    any
}

/// Another program renamed or moved these pages. Written down is the highest
/// folder that went with them, so links to its pictures follow too.
pub fn follow_outside(root: &Path, pages: &[(String, String)], now: Moment) {
    let Some(history) = history(root).filter(|_| version::ensure_writable(root).is_ok()) else {
        return;
    };
    let mut noted: Vec<(String, String)> = Vec::new();
    for (from, to) in pages {
        if bring_page(root, &history, from, to) {
            let whole = highest_moved(root, from, to);
            if !noted.contains(&whole) {
                noted.push(whole);
            }
        }
    }
    note(&history, MovesFile { moves: noted, ..MovesFile::default() }, now);
}

/// The folder that moved with page `from`, now at `to`: one that is gone from
/// its place, while the page has the same path inside another. Else the page.
fn highest_moved(root: &Path, from: &str, to: &str) -> (String, String) {
    let (mut from, mut to) = (from, to);
    while let (Some((old, a)), Some((new, b))) = (from.rsplit_once('/'), to.rsplit_once('/')) {
        let same_place = fs::symlink_metadata(root.join(old)).ok().zip(fs::symlink_metadata(root.join(new)).ok());
        // (Gone, or itself under a name in other letter case.)
        if a != b || old == new || same_place.is_some_and(|(old, new)| !fsops::same_file(&old, &new)) {
            break;
        }
        (from, to) = (old, new);
    }
    (from.to_owned(), to.to_owned())
}

/// Moves the versions of one entry. False for paths that are none.
fn bring_page(root: &Path, history: &Path, from: &str, to: &str) -> bool {
    if !is_plain(from) || !is_plain(to) {
        return false;
    }
    bring(root, &history.join(from), &history.join(to));
    remove_emptied(history, history.join(from).parent());
    true
}

fn is_plain(rel: &str) -> bool {
    !rel.is_empty() && rel.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// `rel`, or for an entry in `.trash/` the place a restore puts it back to.
fn out_of_trash(rel: &str) -> &str {
    let inside = rel.strip_prefix(TRASH_DIR).and_then(|rest| rest.strip_prefix('/'));
    inside.and_then(|rest| rest.split_once('/')).map_or(rel, |(_event, place)| place)
}

/// Moves `from` to `to`, into what is there already, and over nothing.
fn bring(root: &Path, from: &Path, to: &Path) {
    // What a link among the versions leads to is no version.
    if !history(root).zip(from.parent()).is_some_and(|(history, dir)| real_folders(&history, dir)) {
        return;
    }
    let Ok(own) = fs::symlink_metadata(from) else {
        return;
    };
    // (A rename in letter case only finds the entry itself there.)
    let taken = fs::symlink_metadata(to).is_ok_and(|there| !fsops::same_file(&own, &there));
    if !taken {
        if to.parent().is_some_and(|dir| fsops::create_dir_inside(root, dir).is_ok()) {
            let _ = fs::rename(from, to);
        }
        return;
    }
    if own.is_dir() && to.is_dir() {
        for entry in fs::read_dir(from).into_iter().flatten().flatten() {
            bring(root, &entry.path(), &to.join(entry.file_name()));
        }
        let _ = fs::remove_dir(from);
        return;
    }
    let (Some(dir), Some(name)) = (to.parent(), to.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let stem = name.strip_suffix(".md").unwrap_or(name);
    for n in 2..100 {
        if fsops::rename_new(from, &dir.join(format!("{stem} ({n}).md"))).is_ok() {
            return;
        }
    }
}

/// Removes `dir` and the folders above it, up to `history`, while they are
/// empty.
fn remove_emptied(history: &Path, dir: Option<&Path>) {
    let mut dir = dir;
    while let Some(at) = dir.filter(|at| at.starts_with(history) && *at != history) {
        if fs::remove_dir(at).is_err() && at.exists() {
            return;
        }
        dir = at.parent();
    }
}

fn note(history: &Path, moved: MovesFile, now: Moment) {
    if moved.moves.is_empty() && moved.copies.is_empty() {
        return;
    }
    let Ok(mut bytes) = serde_json::to_vec(&moved) else {
        return;
    };
    bytes.push(b'\n');
    let (stem, extension) = MOVES.split_once('.').expect("a name with a dot");
    for n in 1..100 {
        let number = if n == 1 { String::new() } else { format!(" ({n})") };
        let file = history.join(format!("{} {stem}{number}.{extension}", now.format(STAMP)));
        if fs::symlink_metadata(&file).is_err() {
            let _ = fsops::write_new_shared_file(&file, &bytes);
            return;
        }
    }
}

/// Entry `name` of `.trash/` was removed for good: so are its versions.
pub fn forget_trashed(root: &Path, name: &str) {
    if let Some(history) = history(root) {
        let trash = history.join(TRASH_DIR);
        // (Links in it are removed, never followed; and it is no link itself.)
        if real_folders(&history, &trash) {
            let _ = fs::remove_dir_all(trash.join(name));
            remove_emptied(&history, Some(&trash));
        }
    }
}

// --- Cleaning -------------------------------------------------------------------

/// Cleans every page's versions, and the moves no version needs any more.
/// Nothing may move meanwhile, or a version not seen here needs one of those
/// (seen.rs runs it in the app's turn, `pageops::turn`).
pub fn clean_all(root: &Path, now: Moment) -> Result<(), FsError> {
    version::ensure_writable(root)?;
    let Some(history) = history(root) else {
        return Ok(());
    };
    let mut oldest = None;
    let mut folders = vec![history.clone()];
    while let Some(dir) = folders.pop() {
        let inside = fs::read_dir(&dir).into_iter().flatten().flatten();
        folders.extend(inside.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())).map(|entry| entry.path()));
        if dir != history {
            let first = clean(&dir, now);
            oldest = [oldest, first].into_iter().flatten().min();
        }
    }
    for (at, file) in moves_files(&history) {
        if oldest.is_none_or(|oldest| at < oldest) {
            let _ = fs::remove_file(file);
        }
    }
    Ok(())
}

/// Removes what `too_old` says from one page's folder; the moment of the
/// oldest version left.
fn clean(dir: &Path, now: Moment) -> Option<Moment> {
    let versions = versions_in(dir);
    let sized: Vec<(Moment, u64)> = versions
        .iter()
        .map(|v| (v.at, fs::symlink_metadata(dir.join(&v.name)).map_or(0, |meta| meta.len())))
        .collect();
    let gone = too_old(&sized, now);
    for i in &gone {
        let _ = fs::remove_file(dir.join(&versions[*i].name));
    }
    versions.iter().enumerate().find(|(i, _)| !gone.contains(i)).map(|(_, v)| v.at)
}

/// Which of a page's versions, the oldest first, go: by age, then by size.
fn too_old(versions: &[(Moment, u64)], now: Moment) -> HashSet<usize> {
    let mut gone = HashSet::new();
    let may_go = versions.len().saturating_sub(ALWAYS);
    let day = |i: usize| versions.get(i).map(|(at, _)| at.date_naive());
    let week = |i: usize| versions.get(i).map(|(at, _)| at.date_naive().iso_week());
    for (i, (at, _)) in versions.iter().enumerate().take(may_go) {
        let age = now - *at;
        let last_of_day = day(i + 1) != day(i);
        let first_of_day = i == 0 || day(i - 1) != day(i);
        let stays = age < ALL || (age < DAILY && (first_of_day || last_of_day)) || (age < WEEKLY && week(i + 1) != week(i));
        if !stays {
            gone.insert(i);
        }
    }
    let mut bytes: u64 = (0..versions.len()).filter(|i| !gone.contains(i)).map(|i| versions[i].1).sum();
    for (i, (_, size)) in versions.iter().enumerate().take(may_go) {
        if bytes > MOST_BYTES && gone.insert(i) {
            bytes -= size;
        }
    }
    gone
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pageops::{self, PageMove};

    fn at(stamp: &str) -> Moment {
        clock::at(stamp)
    }

    fn put(root: &Path, rel: &str, text: &str) {
        let page = root.join(rel);
        fs::create_dir_all(page.parent().unwrap()).unwrap();
        fs::write(page, text).unwrap();
    }

    fn names(root: &Path, rel: &str) -> Vec<String> {
        page_history(root, rel).unwrap().versions.into_iter().map(|v| v.id).collect()
    }

    #[test]
    fn versions_a_crash_left_behind_follow_when_the_rename_is_finished() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, journal) = (tmp.path().join("ws"), tmp.path().join("journal.json"));
        for rel in ["A.md", "A/Sub.md"] {
            put(&root, rel, "now\n");
            keep(&root, rel, b"then\n", Why::Left, at("2026-12-20 09.00.00 +0200")).unwrap();
        }
        let mv = |from: &str, to: &str| PageMove { from: from.into(), to: to.into(), join: false };
        pageops::journal_only(&root, &journal, &[mv("A.md", "B.md"), mv("A", "B")], &[]);
        // The page moved, its versions not yet, its folder neither.
        fs::rename(root.join("A.md"), root.join("B.md")).unwrap();
        let written = fs::read(&journal).unwrap();
        pageops::finish_journal(&root, &journal).unwrap();
        assert_eq!(names(&root, "B.md").len(), 1);
        assert_eq!(names(&root, "B/Sub.md").len(), 1);
        assert!(!journal.exists());
        // Finished a second time (a crash right before the journal went).
        fs::write(&journal, written).unwrap();
        pageops::finish_journal(&root, &journal).unwrap();
        assert_eq!((names(&root, "B.md").len(), names(&root, "B/Sub.md").len()), (1, 1));
    }

    #[test]
    fn a_move_in_the_second_its_page_was_left_is_noted_after_what_was_kept_then() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        put(root, "B.md", "now\n");
        let now = at("2026-12-22 14.05.12 +0200");
        keep(root, "A.md", b"one\n", Why::First, now).unwrap();
        keep(root, "A.md", b"two\n", Why::Left, now).unwrap();
        follow(root, [("A.md", "B.md")], now);
        let PageHistory { versions, moves } = page_history(root, "B.md").unwrap();
        assert!(versions[0].at <= moves[0].at, "{versions:?} {moves:?}");
    }

    #[test]
    fn a_program_that_writes_all_day_is_kept_now_and_then() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        put(root, "Log.md", "now\n");
        let start = at("2026-12-22 08.00.00 +0200");
        // The first is the person's; what follows is the program's own.
        for minute in 0..8 * 60 {
            let now = start + TimeDelta::minutes(minute);
            let stood = (minute > 0).then_some(DRAFT);
            before_outside(root, "Log.md", format!("line {minute}\n").as_bytes(), None, stood, now).unwrap();
        }
        let kept = names(root, "Log.md");
        // Of 480, no more than ten or so in any hour.
        assert!((60..=90).contains(&kept.len()), "{} versions", kept.len());
        assert!(kept.last().unwrap().starts_with("2026-12-22 08.00.00"));
        // What the person wrote in between is kept, however busy it is.
        let now = start + TimeDelta::minutes(8 * 60);
        before_outside(root, "Log.md", b"the person's\n", None, None, now).unwrap();
        assert_eq!(names(root, "Log.md").len(), kept.len() + 1);
    }

    #[test]
    fn nothing_is_removed_twice_over_and_cleaning_again_changes_nothing() {
        // Every hour for 200 days, cleaned each day, as the app does.
        let start = at("2026-01-01 00.30.00 +0200");
        let mut versions: Vec<(Moment, u64)> = Vec::new();
        for day in 0..200 {
            for hour in 0..24 {
                versions.push((start + TimeDelta::days(day) + TimeDelta::hours(hour), 1));
            }
            let now = start + TimeDelta::days(day) + TimeDelta::hours(23);
            let gone = too_old(&versions, now);
            versions = versions.into_iter().enumerate().filter(|(i, _)| !gone.contains(i)).map(|(_, v)| v).collect();
            assert!(too_old(&versions, now).is_empty(), "day {day}");
        }
        let now = start + TimeDelta::days(199) + TimeDelta::hours(23);
        let younger = |days: i64| versions.iter().filter(|(at, _)| now - *at < TimeDelta::days(days)).count();
        assert_eq!(younger(7), 7 * 24);
        assert_eq!(younger(14) - younger(7), 7 * 2, "two of a day");
        let weeks = versions.len() - younger(14);
        assert!((10..=12).contains(&weeks), "{weeks} of a week each");
        // The text at the end of every week since is there.
        assert!(versions.iter().filter(|(at, _)| now - *at >= TimeDelta::days(14)).all(|(at, _)| at.to_rfc3339().contains("T23:30")));
    }

    // --- A link among the versions (an outside reviewer, 2026-12-24) ---

    #[test]
    fn emptying_the_trash_goes_through_no_link_among_the_versions() {
        let ws = tempfile::tempdir().unwrap();
        let root = ws.path();
        put(root, "Projects/Brief.md", "live\n");
        put(root, ".notebook-app/history/Other/2026-12-01 10.00.00 before editing.md", "x\n");
        std::os::unix::fs::symlink("../..", root.join(".notebook-app/history/.trash")).unwrap();
        forget_trashed(root, "Projects");
        assert_eq!(fs::read_to_string(root.join("Projects/Brief.md")).unwrap(), "live\n");
    }

    #[test]
    fn versions_follow_a_page_through_no_link_out_of_the_notebook() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, out) = (tmp.path().join("ws"), tmp.path().join("out"));
        put(&root, "X.md", "moved already\n");
        put(&out, "X.md", "not the notebook's\n");
        fs::create_dir_all(root.join(".notebook-app/history")).unwrap();
        std::os::unix::fs::symlink(&out, root.join(".notebook-app/history/F")).unwrap();
        follow(&root, [("F/X.md", "X.md")], at("2026-12-24 10.00.00 +0000"));
        assert_eq!(fs::read_to_string(out.join("X.md")).unwrap(), "not the notebook's\n");
    }
}
