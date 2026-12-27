//! What pages held when the app last had to do with them, in this run: read
//! to be shown, or saved. When another program replaces such a text, this is
//! where it still is, whether the page is open or not, and it goes to the
//! page's earlier versions (history.rs). A page renamed outside is found again
//! by its file's number, and its versions go along.
//!
//! Nothing tells the app of such a change: it looks (lib.rs `look_around`) at
//! every listing of the notebook, so whenever the window gets the focus, when
//! a page is opened, when a save is refused, before its own page operations,
//! and when it ends. (With the branch `live` its watcher tells of each change:
//! `look_again` is what to call then.) So of several texts other programs wrote
//! between two looks only the last is known.
//!
//! In memory only, and the oldest go when there is much of it. Whatever writes
//! versions here runs under the app's page lock (lib.rs).

use crate::fsops::{self, FsError, Stamp};
use crate::history::{self, Why};
use crate::look::{self, file_number};
use crate::pageops;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// Together the texts take no more than this.
const MOST_BYTES: usize = 32 * 1024 * 1024;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Why versions can't be kept: told once, not at every save.
#[derive(Default)]
enum Trouble {
    #[default]
    None,
    Untold(String),
    Told,
}

#[derive(Default)]
pub struct Seen {
    texts: Mutex<Texts>,
    trouble: Mutex<Trouble>,
    /// The day the notebook's versions were last cleaned.
    cleaned: Mutex<Option<chrono::NaiveDate>>,
}

impl Seen {
    /// The folder `root` is open now, whose page operations have this journal.
    pub fn open(&self, root: &Path, journal: &Path) {
        *lock(&self.texts) = Texts { root: root.to_path_buf(), journal: journal.to_path_buf(), ..Texts::default() };
        *lock(&self.trouble) = Trouble::None;
        *lock(&self.cleaned) = None;
    }

    /// What is known of the folder `root`: nothing, once another one is open.
    fn texts(&self, root: &Path) -> Option<MutexGuard<'_, Texts>> {
        Some(lock(&self.texts)).filter(|texts| texts.root == root)
    }

    /// The app read `text` from page `rel`, which is on screen now: its text
    /// stays, whatever else is read. True when another program changed the page
    /// since the app last knew it: `look_again`.
    pub fn read(&self, root: &Path, rel: &str, text: &str) -> bool {
        let Some(mut texts) = self.texts(root) else { return false };
        texts.open = Some(rel.to_owned());
        texts.turn += 1;
        let turn = texts.turn;
        match texts.pages.get_mut(rel) {
            Some(known) if known.text != text => return true,
            Some(known) => known.turn = turn,
            None => drop(texts.put(rel, text, None)),
        }
        texts.numbered(rel, None);
        false
    }

    /// Reads page `rel`, which another program may have changed, and keeps
    /// the text it had before.
    pub fn look_again(&self, root: &Path, rel: &str) {
        if !self.texts(root).is_some_and(|texts| texts.pages.contains_key(rel)) {
            return;
        }
        // Before it is read: a change right after that is one to be seen.
        let stamp = stamp_of(root, rel);
        let page = fsops::read_page(root, rel);
        let Some(mut texts) = self.texts(root) else { return };
        let replaced = match page {
            Ok(page) => {
                let replaced = texts.found(rel, &page.text, Instant::now());
                texts.numbered(rel, stamp);
                replaced
            }
            // (Its text went all the same.)
            Err(FsError::NotUtf8) => texts.gone(rel).map(|text| Replaced { text, stood: None }),
            Err(_) => None,
        };
        drop(texts);
        if let Some(Replaced { text, stood }) = replaced {
            self.kept(root, history::before_outside(root, rel, text.as_bytes(), None, stood, history::now()));
        }
    }

    /// `look_again` at every page the app knows whose file has changed.
    pub fn look_at_all(&self, root: &Path) {
        for rel in self.changed(root) {
            self.look_again(root, &rel);
        }
    }

    /// The app itself has just written pages: what they hold now is its own.
    pub fn own(&self, root: &Path) {
        for rel in self.changed(root) {
            let stamp = stamp_of(root, &rel);
            if let (Ok(page), Some(mut texts)) = (fsops::read_page(root, &rel), self.texts(root)) {
                texts.put(&rel, &page.text, None);
                texts.numbered(&rel, stamp);
            }
        }
    }

    /// The pages whose files aren't known to be what they were.
    fn changed(&self, root: &Path) -> Vec<String> {
        let Some(texts) = self.texts(root) else { return Vec::new() };
        let known: Vec<(String, Option<Stamp>)> = texts.pages.iter().filter(|(rel, _)| !rel.starts_with('.')).map(|(rel, page)| (rel.clone(), page.stamp)).collect();
        drop(texts);
        // (One iCloud Drive took off this Mac isn't downloaded for it.)
        let now = |rel: &str| fs::metadata(root.join(rel)).ok().filter(|meta| meta.is_file() && !fsops::is_dataless(meta));
        known.into_iter().filter(|(rel, stamp)| now(rel).is_some_and(|meta| stamp.is_none() || Stamp::of(&meta) != *stamp)).map(|(rel, _)| rel).collect()
    }

    /// Another program deleted page `rel`.
    pub fn deleted_outside(&self, root: &Path, rel: &str) {
        let was = self.texts(root).and_then(|mut texts| texts.gone(rel));
        if let Some(text) = was {
            self.kept(root, history::keep(root, rel, text.as_bytes(), Why::Gone, history::now()));
        }
    }

    /// The app itself wrote `text` into page `rel`. `failed`: why the version
    /// it replaced couldn't be kept.
    pub fn saved(&self, root: &Path, rel: &str, text: &str, failed: Option<String>) {
        if let Some(mut texts) = self.texts(root) {
            texts.put(rel, text, None);
            texts.numbered(rel, None);
        }
        self.kept(root, failed.map_or(Ok(()), |message| Err(FsError::Io { message })));
    }

    /// The app itself moved these entries, or followed them.
    pub fn moved(&self, root: &Path, moves: &[(String, String)]) {
        if let Some(mut texts) = self.texts(root) {
            texts.moved(moves);
        }
    }

    /// Keeps page `rel` as it is now; why it couldn't. (One that is gone has
    /// nothing to keep.)
    pub fn keep(&self, root: &Path, rel: &str, why: Why) -> Option<String> {
        self.look_again(root, rel);
        if !root.join(rel).is_file() {
            return None;
        }
        let outcome = history::keep_page(root, rel, why, history::now());
        let failed = outcome.as_ref().err().map(FsError::reason);
        self.kept(root, outcome);
        failed
    }

    /// The pages the app knows that aren't where they were, each with where
    /// it is now, if its file is anywhere in the notebook.
    pub fn missing(&self, root: &Path) -> Vec<(String, Option<String>)> {
        self.texts(root).map_or_else(Vec::new, |mut texts| texts.missing())
    }

    /// Why earlier versions can't be kept, once.
    pub fn take_trouble(&self) -> Option<String> {
        let mut trouble = lock(&self.trouble);
        if !matches!(*trouble, Trouble::Untold(_)) {
            return None;
        }
        match std::mem::replace(&mut *trouble, Trouble::Told) {
            Trouble::Untold(why) => Some(why),
            _ => None,
        }
    }

    /// A version was to be kept. The first one of a day has the notebook's
    /// versions cleaned, on the side and in the app's turn: nothing moves
    /// meanwhile, here or in another copy of the app.
    fn kept(&self, root: &Path, outcome: Result<(), FsError>) {
        match outcome {
            Ok(()) => {
                let now = history::now();
                let today = Some(now.date_naive());
                if std::mem::replace(&mut *lock(&self.cleaned), today) != today
                    && let Some(journal) = self.texts(root).map(|texts| texts.journal.clone())
                {
                    let root = root.to_path_buf();
                    std::thread::spawn(move || {
                        if let Ok(_turn) = pageops::turn(&journal) {
                            let _ = history::clean_all(&root, now);
                        }
                    });
                }
            }
            // (Nothing is saved there either, which is said elsewhere.)
            Err(FsError::ReadOnly { .. } | FsError::Ignored { .. }) => {}
            Err(e) => {
                let mut trouble = lock(&self.trouble);
                if matches!(*trouble, Trouble::None) {
                    *trouble = Trouble::Untold(e.reason());
                }
            }
        }
    }
}

/// None while the file could be changed again without its stamp telling.
fn stamp_of(root: &Path, rel: &str) -> Option<Stamp> {
    Stamp::settled(&fs::metadata(root.join(rel)).ok()?)
}

struct Page {
    text: String,
    /// Since when it is another program's text, untouched by the person.
    outside: Option<Instant>,
    /// When it was last used, in turns.
    turn: u64,
    /// Its file's number, which a rename keeps.
    file: Option<String>,
    /// Its file's stamp when the text was read; None: it is read again at the
    /// next look.
    stamp: Option<Stamp>,
}

/// A text another program replaced.
#[derive(Debug, PartialEq, Eq)]
struct Replaced {
    text: String,
    /// How long it stood, when it was another program's too.
    stood: Option<Duration>,
}

#[derive(Default)]
struct Texts {
    /// The open folder, and its page operations' journal.
    root: PathBuf,
    journal: PathBuf,
    pages: HashMap<String, Page>,
    bytes: usize,
    turn: u64,
    /// The page on screen.
    open: Option<String>,
}

impl Texts {
    /// The page holds `text`, by the disk. What another program replaced with
    /// it.
    fn found(&mut self, rel: &str, text: &str, now: Instant) -> Option<Replaced> {
        let Some(known) = self.pages.get(rel) else {
            self.put(rel, text, None);
            return None;
        };
        if known.text == text {
            return None;
        }
        let since = known.outside;
        let was = self.put(rel, text, Some(now))?;
        Some(Replaced { text: was, stood: since.map(|since| now.duration_since(since)) })
    }

    /// The page is gone, or its text is unknown now.
    fn gone(&mut self, rel: &str) -> Option<String> {
        let page = self.pages.remove(rel)?;
        self.bytes -= page.text.len();
        Some(page.text)
    }

    /// Notes which file the page is now, and its stamp when its text was read.
    fn numbered(&mut self, rel: &str, stamp: Option<Stamp>) {
        let file = fs::symlink_metadata(self.root.join(rel)).ok().filter(|meta| meta.is_file()).and_then(|meta| file_number::of(&self.root, &meta));
        if let Some(page) = self.pages.get_mut(rel) {
            (page.file, page.stamp) = (file, stamp);
        }
    }

    fn missing(&mut self) -> Vec<(String, Option<String>)> {
        let is_missing = |path: &Path| fs::symlink_metadata(path).is_err_and(|e| matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory));
        // (What was deleted here went to `.trash/`, and may be gone for good.)
        let emptied: Vec<String> = self.pages.keys().filter(|rel| rel.starts_with('.') && is_missing(&self.root.join(rel))).cloned().collect();
        emptied.iter().for_each(|rel| drop(self.gone(rel)));
        let gone = self.pages.iter().filter(|(rel, _)| {
            let page = self.root.join(rel);
            // (iCloud Drive took it off this Mac: older versions of macOS say it so.)
            is_missing(&page) && is_missing(&look::placeholder(&page))
        });
        gone.map(|(rel, page)| (rel.clone(), page.file.as_deref().and_then(|file| file_number::find(&self.root, file)))).collect()
    }

    /// Entries moved: a page, or a folder with all in it.
    fn moved(&mut self, moves: &[(String, String)]) {
        for (from, to) in moves {
            let place = |rel: &str| match rel.strip_prefix(from.as_str()) {
                Some("") => Some(to.clone()),
                Some(rest) if rest.starts_with('/') => Some(format!("{to}{rest}")),
                _ => None,
            };
            let along: Vec<(String, String)> = self.pages.keys().filter_map(|rel| Some((rel.clone(), place(rel)?))).collect();
            for (from, to) in along {
                if let Some(page) = self.pages.remove(&from) {
                    self.gone(&to);
                    self.pages.insert(to, page);
                }
            }
            if let Some(open) = self.open.as_deref().and_then(place) {
                self.open = Some(open);
            }
        }
    }

    /// Remembers `text`; what was there before.
    fn put(&mut self, rel: &str, text: &str, outside: Option<Instant>) -> Option<String> {
        self.turn += 1;
        self.bytes += text.len();
        let page = Page { text: text.to_owned(), outside, turn: self.turn, file: None, stamp: None };
        let was = self.pages.insert(rel.to_owned(), page).map(|page| page.text);
        self.bytes -= was.as_ref().map_or(0, String::len);
        while self.bytes > MOST_BYTES {
            let others = self.pages.iter().filter(|(other, _)| other.as_str() != rel && Some(other.as_str()) != self.open.as_deref());
            let Some(oldest) = others.min_by_key(|(_, page)| page.turn).map(|(other, _)| other.clone()) else {
                break;
            };
            self.gone(&oldest);
        }
        was
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `stood`: for how many seconds, when it was another program's.
    fn replaced(text: &str, stood: Option<u64>) -> Option<Replaced> {
        Some(Replaced { text: text.into(), stood: stood.map(Duration::from_secs) })
    }

    #[test]
    fn an_agent_that_writes_every_forty_seconds_leaves_a_version_every_fifteen_minutes() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("A.md"), "now").unwrap();
        let (mut seen, start) = (Texts::default(), Instant::now());
        let clock = history::clock::at("2026-12-22 14.00.00 +0200");
        seen.put("A.md", "the person's", None);
        for second in (0..60 * 60).step_by(40) {
            let Some(Replaced { text, stood }) = seen.found("A.md", &format!("draft {second}"), start + Duration::from_secs(second)) else {
                panic!("each one replaces another");
            };
            let now = clock + chrono::TimeDelta::seconds(second as i64);
            history::before_outside(root, "A.md", text.as_bytes(), None, stood, now).unwrap();
        }
        let listed = history::page_history(root, "A.md").unwrap().versions;
        let times: Vec<&str> = listed.iter().rev().map(|v| &v.id[11..16]).collect();
        // (The first write 15 minutes or more after the last one kept.)
        assert_eq!(times, ["14.00", "14.15", "14.30", "14.46"]);
    }

    #[test]
    fn a_text_another_program_replaced_is_given_back_once() {
        let (mut seen, now) = (Texts::default(), Instant::now());
        assert_eq!(seen.found("A.md", "read", now), None, "the first time a page is read");
        assert_eq!(seen.found("A.md", "read", now), None, "nothing changed");
        assert_eq!(seen.found("A.md", "theirs", now), replaced("read", None));
        assert_eq!(seen.found("A.md", "theirs", now), None, "told twice, by the page and by the watcher");
    }

    #[test]
    fn what_the_app_saved_is_no_change_by_another_program() {
        let (mut seen, now) = (Texts::default(), Instant::now());
        seen.found("A.md", "read", now);
        seen.put("A.md", "typed", None);
        assert_eq!(seen.found("A.md", "typed", now), None);
        assert_eq!(seen.found("A.md", "theirs", now), replaced("typed", None));
    }

    #[test]
    fn how_long_another_program_s_text_stood_is_told_and_a_person_s_is_no_draft() {
        let (mut seen, now) = (Texts::default(), Instant::now());
        seen.put("A.md", "mine", None);
        assert_eq!(seen.found("A.md", "draft 1", now), replaced("mine", None));
        assert_eq!(seen.found("A.md", "draft 2", now + Duration::from_secs(30)), replaced("draft 1", Some(30)));
        let later = now + Duration::from_secs(100);
        assert_eq!(seen.found("A.md", "final", later), replaced("draft 2", Some(70)));
        // The person saved in between: that is no draft.
        seen.put("A.md", "final, corrected", None);
        assert_eq!(seen.found("A.md", "worse", later), replaced("final, corrected", None));
    }

    #[test]
    fn it_follows_moves_of_pages_and_folders() {
        let (mut seen, now) = (Texts::default(), Instant::now());
        for rel in ["Work.md", "Work/A.md", "Workshop.md"] {
            seen.put(rel, rel, None);
        }
        seen.open = Some("Work/A.md".into());
        seen.moved(&[("Work.md".into(), "Plans.md".into()), ("Work".into(), "Plans".into())]);
        assert_eq!(seen.found("Plans/A.md", "x", now), replaced("Work/A.md", None));
        assert_eq!(seen.found("Plans.md", "x", now), replaced("Work.md", None));
        assert_eq!(seen.found("Workshop.md", "x", now), replaced("Workshop.md", None));
        assert_eq!(seen.open.as_deref(), Some("Plans/A.md"));
        assert_eq!(seen.found("Work/A.md", "another page", now), None);
    }

    #[test]
    fn the_oldest_go_when_there_is_much_of_it_but_never_the_open_page() {
        let mut seen = Texts::default();
        let big = "x".repeat(MOST_BYTES / 4);
        seen.put("Open.md", &big, None);
        seen.open = Some("Open.md".into());
        for i in 0..6 {
            seen.put(&format!("{i}.md"), &big, None);
        }
        assert!(seen.bytes <= MOST_BYTES);
        assert_eq!(seen.bytes, seen.pages.values().map(|page| page.text.len()).sum::<usize>());
        assert!(seen.pages.contains_key("Open.md") && seen.pages.contains_key("5.md") && !seen.pages.contains_key("0.md"));
    }
}
