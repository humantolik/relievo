//! The search in the pages' text (docs/search.md). Each page's folded text is
//! kept in memory with the stamp its file had when it was read. Every search
//! first looks at every file and reads again what changed since, so nothing is
//! found in a page as it no longer is, and the lines it answers with are read
//! from the disk there and then. Nothing is written anywhere, and dropping what
//! is kept loses nothing.
//!
//! Which pages: `fsops::pages_to_search`, the sidebar's own walk. What counts
//! as a word and which line answers best: search_text.rs.

use crate::fsops::{self, FsError, SeenPage, SeenPages, Stamp};
use crate::page_facts::{self, OpenTask, Thing};
use crate::search_text::{Best, Folder, Loose, Searchable, ShownLine, Word};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

/// The page open in the window, when it has edits that aren't saved: its text
/// is searched as the person sees it.
#[derive(Debug, Clone, Deserialize)]
pub struct OpenPage {
    path: String,
    text: String,
}

/// From the first moment up to but not with the second, in milliseconds since
/// 1970; open where there is none.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Span {
    from: Option<i64>,
    to: Option<i64>,
}

impl Span {
    fn has(self, moment: i64) -> bool {
        self.from.is_none_or(|from| moment >= from) && self.to.is_none_or(|to| moment < to)
    }
}

/// What is asked for (src/lib/searchQuery.ts reads it from what is typed): the
/// pages that answer all of it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Query {
    /// Words in the text; blank: any page.
    text: String,
    /// They are words without their endings: any form of each will do.
    forms: bool,
    /// When it was changed last, and made: in one of the spans.
    changed: Vec<Span>,
    created: Vec<Span>,
    has: Vec<Thing>,
    /// In one of each list's places: `Projects/`, all that is in the folder, or
    /// a page's own path.
    inside: Vec<Vec<String>>,
    /// One of these pages.
    among: Option<Vec<String>>,
}

/// A query, or its words alone.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Asked {
    Words(String),
    Query(Query),
}

impl From<Asked> for Query {
    fn from(asked: Asked) -> Self {
        match asked {
            Asked::Words(text) => Query { text, ..Query::default() },
            Asked::Query(query) => query,
        }
    }
}

/// One search, as the window asks for it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Ask {
    /// The first that any page answers is the one used.
    pub queries: Vec<Asked>,
    /// At most how many hits (of each kind) come back.
    pub limit: usize,
    pub open: Option<OpenPage>,
    /// Answered too, whatever the queries find, by the pages they don't.
    pub also: Option<Query>,
    /// Asked when no page answers any of the queries: the first that has words
    /// and is answered, by the pages that aren't in `also`; then one with words
    /// that are found loosely; then one without words.
    pub instead: Vec<Query>,
    /// Pages found by their name: those that answer the first query's
    /// conditions come back.
    pub named: Option<Vec<String>>,
    /// A word that is in no page may be looked for with a slip of a letter.
    pub near: bool,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// Which of the queries found these (the first that finds anything).
    used: usize,
    /// How many pages answer it; `hits` are the best of them.
    total: usize,
    hits: Vec<Hit>,
    /// The words of the first query were found loosely, as no page has one of
    /// them at a word's beginning.
    #[serde(skip_serializing_if = "Option::is_none")]
    loose: Option<Loose>,
    /// What answers `Ask::also`.
    #[serde(skip_serializing_if = "Option::is_none")]
    also: Option<More>,
    /// What answers `Ask::instead`.
    #[serde(skip_serializing_if = "Option::is_none")]
    instead: Option<Instead>,
    /// Those of `Ask::named` that answer the conditions, in the same order.
    #[serde(skip_serializing_if = "Option::is_none")]
    named: Option<Vec<String>>,
    /// How many pages were looked in.
    searched: usize,
    /// Pages that couldn't be read, or aren't text.
    unread: usize,
    /// Folders that couldn't be listed.
    unread_folders: usize,
    /// Pages only in iCloud, which aren't downloaded to search them.
    in_cloud: usize,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
struct More {
    total: usize,
    hits: Vec<Hit>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
struct Instead {
    used: usize,
    total: usize,
    hits: Vec<Hit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loose: Option<Loose>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Hit {
    path: String,
    /// The line that answers best, as the file has it (but for where links
    /// inside the notebook lead), cut when it is long; without words, the line
    /// that shows what was asked for (a task, a table); "" for neither.
    line: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    cut_start: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    cut_end: bool,
    /// The line is one of the page's settings (its frontmatter).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    settings: bool,
    /// The heading, or the title of a block, it stands under.
    #[serde(skip_serializing_if = "Option::is_none")]
    heading: Option<String>,
    /// The words on it to mark, when they were found loosely.
    #[serde(skip_serializing_if = "Option::is_none")]
    found: Option<String>,
    /// When the page was changed, or made, when that was asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    changed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    created: Option<i64>,
}

/// What is kept between searches, for the workspace searched last.
pub struct SearchCache {
    folder: Folder,
    root: PathBuf,
    pages: HashMap<String, Kept>,
}

struct Kept {
    file: PathBuf,
    modified: Option<SystemTime>,
    born: Option<SystemTime>,
    /// None: read again by the next search (it changed a moment ago, or can't
    /// be read now).
    stamp: Option<Stamp>,
    /// None: it couldn't be read, or isn't UTF-8.
    text: Option<Searchable>,
}

impl Kept {
    /// When the page was changed last. All there is to go by is the time its
    /// file was written, by whoever wrote it: copying, unpacking or syncing a
    /// notebook, an agent, and the app itself when it renames a page this one
    /// links to, all count, and of several changes only the last is known. The
    /// panel says so beside the condition.
    ///
    /// The page's history (docs/history.md, branch `history`) knows when the
    /// person wrote, and every time: once it is here, this is the place to ask
    /// it first, with every moment it has instead of one.
    fn changed_at(&self) -> Option<i64> {
        self.modified.and_then(millis)
    }

    /// When the page was made: when its file was, or was written if that is
    /// earlier (a copy keeps the one and not always the other).
    fn created_at(&self) -> Option<i64> {
        self.born.into_iter().chain(self.modified).min().and_then(millis)
    }
}

fn millis(time: SystemTime) -> Option<i64> {
    i64::try_from(time.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
}

impl Default for SearchCache {
    fn default() -> Self {
        Self {
            folder: Folder::new(),
            root: PathBuf::new(),
            pages: HashMap::new(),
        }
    }
}

/// Reading more pages than this at once is shared between threads.
const FEW: usize = 32;
const READERS: usize = 4;
const LOOKERS: usize = 8;

/// The pages that answer the first of the queries that any page answers, best
/// first: how well its best line answers the words (`Best::rank`), then the
/// page changed last. A query without words is answered by the pages its
/// conditions allow, the ones changed (or made, if that is asked) last first.
/// With no query, only what changed is read, so the next search is quick.
///
/// When none is answered, a word of the first one that no page has at a word's
/// beginning is looked for in the middle of words, and if it isn't there
/// either, with a slip of a letter (`Ask::near`). When that finds nothing
/// either, `Ask::instead` is asked.
pub fn search_text(root: &Path, cache: &mut SearchCache, ask: Ask) -> Result<Found, FsError> {
    let seen = cache.refresh(root)?;
    let unread = cache.pages.values().filter(|page| page.text.is_none()).count();
    let mut found = Found {
        searched: cache.pages.len() - unread,
        unread: seen.unread + unread,
        unread_folders: seen.unread_folders,
        in_cloud: seen.in_cloud,
        ..Found::default()
    };
    let folder = &cache.folder;
    // Only over a page that is there: one deleted outside isn't found.
    let open = ask.open.filter(|open| cache.pages.contains_key(&open.path));
    let edited = open.as_ref().map(|open| (open, cache.edited(open)));
    let pages = cache.pages_now(edited.as_ref());
    let queries: Vec<Query> = ask.queries.into_iter().map(Query::from).collect();

    let mut answered: Option<Answer> = None;
    if let Some((used, answer)) = first_answered(folder, &queries, |_| true, &pages) {
        (found.used, answered) = (used, Some(answer));
    } else if let Some((answer, loose)) = queries.first().and_then(|query| answered_loosely(folder, query, &pages, ask.near)) {
        (found.loose, answered) = (Some(loose), Some(answer));
    }
    if let Some(answer) = &answered {
        (found.total, found.hits) = answer.hits(folder, open.as_ref(), ask.limit);
    }
    let also = ask.also.as_ref().map(|query| {
        let mut answer = Answer::to(query, folder.words(&query.text), &pages);
        if let Some(first) = &answered {
            answer.leave_out(first);
        }
        answer
    });
    if let Some(answer) = &also {
        let (total, hits) = answer.hits(folder, open.as_ref(), ask.limit);
        found.also = Some(More { total, hits });
    }
    if answered.is_none()
        && let Some((used, mut answer, loose)) = answered_instead(folder, &ask.instead, &pages, ask.near)
    {
        if let Some(also) = &also {
            answer.leave_out(also);
        }
        let (total, hits) = answer.hits(folder, open.as_ref(), ask.limit);
        found.instead = (total > 0).then_some(Instead { used, total, hits, loose });
    }
    if let (Some(named), Some(query)) = (ask.named, queries.first()) {
        let asked = Conditions::of(query);
        let by_path: HashMap<&str, &Kept> = pages.iter().copied().collect();
        found.named = Some(named.into_iter().filter(|path| by_path.get(path.as_str()).is_some_and(|page| asked.allow(path, page))).collect());
    }
    Ok(found)
}

type Pages<'a> = [(&'a str, &'a Kept)];

/// The first of the `queries` that are `asked` for and that any page answers.
fn first_answered<'a>(folder: &Folder, queries: &'a [Query], asked: impl Fn(&Query) -> bool, pages: &Pages<'a>) -> Option<(usize, Answer<'a>)> {
    queries.iter().enumerate().filter(|(_, query)| asked(query)).find_map(|(used, query)| {
        let mut words = folder.words(&query.text);
        if query.forms {
            words = words.into_iter().map(|word| word.loosened(Loose::Form).unwrap_or(word)).collect();
        }
        let answer = Answer::to(query, words, pages);
        (!answer.matches.is_empty()).then_some((used, answer))
    })
}

/// What answers a query with the words no page has looked for more loosely.
fn answered_loosely<'a>(folder: &Folder, query: &'a Query, pages: &Pages<'a>, near: bool) -> Option<(Answer<'a>, Loose)> {
    let (words, loose) = loosened(query, folder.words(&query.text), pages, near)?;
    let answer = Answer::to(query, words, pages);
    (!answer.matches.is_empty()).then_some((answer, loose))
}

/// What answers `Ask::instead`: which of them, and how loosely.
fn answered_instead<'a>(folder: &Folder, instead: &'a [Query], pages: &Pages<'a>, near: bool) -> Option<(usize, Answer<'a>, Option<Loose>)> {
    let worded = |query: &Query| !folder.words(&query.text).is_empty();
    let exact = |(used, answer)| (used, answer, None);
    let loosely = |(used, query)| answered_loosely(folder, query, pages, near).map(|(answer, loose)| (used, answer, Some(loose)));
    first_answered(folder, instead, worded, pages)
        .map(exact)
        .or_else(|| instead.iter().enumerate().filter(|(_, query)| worded(query) && !query.forms).find_map(loosely))
        .or_else(|| first_answered(folder, instead, |query| !worded(query), pages).map(exact))
}

/// The pages that may link to one of the pages named `names` (their files'
/// names, without `.md`), by path: never one too few. Which do is for the
/// window's link resolver to say.
pub fn pages_linking(root: &Path, cache: &mut SearchCache, names: &[String], open: Option<&OpenPage>) -> Result<Vec<String>, FsError> {
    cache.refresh(root)?;
    let names: Vec<String> = names.iter().map(|name| cache.folder.fold(name)).filter(|name| !name.is_empty()).collect();
    let open = open.filter(|open| cache.pages.contains_key(&open.path));
    let edited = open.map(|open| (open, cache.edited(open)));
    let mut found: Vec<String> = cache
        .pages_now(edited.as_ref())
        .into_iter()
        .filter(|(_, page)| page.text.as_ref().is_some_and(|text| names.iter().any(|name| page_facts::may_link_to(&text.links, name))))
        .map(|(path, _)| path.to_owned())
        .collect();
    found.sort();
    Ok(found)
}

/// A page's tasks that are still to be done, in the order of its file.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct PageTasks {
    path: String,
    /// Of the text they were read from, as `read_page` has it.
    hash: String,
    tasks: Vec<OpenTask>,
}

/// The open tasks of the notebook, and how many pages couldn't be looked in.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct AllTasks {
    pages: Vec<PageTasks>,
    unread: usize,
}

/// Every open task of the notebook, by its page: those of the page `first` (the one
/// that is open) before the others, then the pages changed last.
pub fn open_tasks(root: &Path, cache: &mut SearchCache, first: Option<&str>, open: Option<&OpenPage>) -> Result<AllTasks, FsError> {
    let seen = cache.refresh(root)?;
    let open = open.filter(|open| cache.pages.contains_key(&open.path));
    let edited = open.map(|open| (open, cache.edited(open)));
    let mut pages = cache.pages_now(edited.as_ref());
    pages.sort_by_cached_key(|&(path, page)| (first != Some(path), Reverse(page.changed_at()), path.to_owned()));
    let unread = seen.unread + pages.iter().filter(|(_, page)| page.text.is_none()).count();
    let tasks_of = |(path, page): (&str, &Kept)| {
        let text = page.text.as_ref()?;
        Some(PageTasks { path: path.to_owned(), hash: text.hash.as_deref()?.to_owned(), tasks: text.tasks.to_vec() })
    };
    Ok(AllTasks { pages: pages.into_iter().filter_map(tasks_of).collect(), unread })
}

/// The pages that may link to one, with their text, and what couldn't be looked in.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamingPages {
    /// To be given back as `since`. None while a page changed so short a time ago
    /// that its file's times can't tell the next change.
    version: Option<String>,
    unread: usize,
    unread_folders: usize,
    in_cloud: usize,
    /// None: no page has changed, come or gone since `since`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pages: Option<Vec<NamingPage>>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct NamingPage {
    path: String,
    text: String,
}

/// The pages that may link to the page named `name` (its file's name, without `.md`),
/// for "what links here", which the window asks at every listing: at each return to
/// it. So only pages whose file changed are read for it, as for a search, and the few
/// that may link are given with their text; not even those when nothing changed since
/// the answer whose version is `since`. Which do link is for the window's link
/// resolver to say.
pub fn pages_naming(root: &Path, cache: &mut SearchCache, name: &str, since: Option<&str>) -> Result<NamingPages, FsError> {
    let seen = cache.refresh(root)?;
    let version = cache.version();
    let wanted = cache.folder.fold(name);
    let may = |page: &&Kept| page.text.as_ref().is_some_and(|text| page_facts::may_link_to(&text.links, &wanted));
    let pages = (since.is_none() || version.as_deref() != since).then(|| {
        let mut found: Vec<NamingPage> = cache
            .pages
            .iter()
            .filter(|(_, page)| may(page))
            // (One that is gone by now, or no text any more, links nowhere.)
            .filter_map(|(path, page)| Some(NamingPage { path: path.clone(), text: String::from_utf8(fs::read(&page.file).ok()?).ok()? }))
            .collect();
        found.sort_by(|a, b| a.path.cmp(&b.path));
        found
    });
    let unread = cache.pages.values().filter(|page| page.text.is_none()).count();
    Ok(NamingPages { version, unread: seen.unread + unread, unread_folders: seen.unread_folders, in_cloud: seen.in_cloud, pages })
}

/// A query's conditions, ready to be asked of many pages.
struct Conditions<'a> {
    query: &'a Query,
    among: Option<HashSet<&'a str>>,
}

impl<'a> Conditions<'a> {
    fn of(query: &'a Query) -> Self {
        let among = query.among.as_ref().map(|pages| pages.iter().map(String::as_str).collect());
        Self { query, among }
    }

    fn allow(&self, path: &str, page: &Kept) -> bool {
        let Query { changed, created, has, inside, .. } = self.query;
        let when = |spans: &[Span], moment: Option<i64>| spans.is_empty() || moment.is_some_and(|moment| spans.iter().any(|span| span.has(moment)));
        let is_in = |place: &String| if place.ends_with('/') { path.starts_with(place.as_str()) } else { path == place };
        page.text.as_ref().is_some_and(|text| has.iter().all(|&thing| text.holds.line(thing).is_some()))
            && when(changed, page.changed_at())
            && when(created, page.created_at())
            && inside.iter().all(|places| places.iter().any(is_in))
            && self.among.as_ref().is_none_or(|among| among.contains(path))
    }
}

/// `words`, each that no page the conditions allow has at a word's beginning
/// looked for more loosely, and how loosely; None when there is none, or one
/// that isn't found that way either.
fn loosened(query: &Query, words: Vec<Word>, pages: &[(&str, &Kept)], near: bool) -> Option<(Vec<Word>, Loose)> {
    let asked = Conditions::of(query);
    let allowed: Vec<&Searchable> = pages.iter().filter(|(path, page)| asked.allow(path, page)).filter_map(|(_, page)| page.text.as_ref()).collect();
    let any = |word: &Word| {
        let found = AtomicBool::new(false);
        in_parts(&allowed, LOOKERS, |part| {
            if part.iter().any(|page| found.load(Ordering::Relaxed) || word.is_in(page)) {
                found.store(true, Ordering::Relaxed);
            }
        });
        found.into_inner()
    };
    let mut loosest = None;
    let words = words
        .into_iter()
        .map(|word| {
            if any(&word) {
                return Some(word);
            }
            let middle = word.loosened(Loose::Middle).filter(&any).map(|word| (word, Loose::Middle));
            let (word, loose) = middle.or_else(|| Some((word.loosened(Loose::Slip).filter(|word| near && any(word))?, Loose::Slip)))?;
            if loosest != Some(Loose::Slip) {
                loosest = Some(loose);
            }
            Some(word)
        })
        .collect::<Option<Vec<Word>>>()?;
    Some((words, loosest?))
}

struct Match<'a> {
    path: &'a str,
    kept: &'a Kept,
    /// None without words.
    best: Option<Best>,
}

/// The pages that answer a query, the best first.
struct Answer<'a> {
    query: &'a Query,
    words: Vec<Word>,
    matches: Vec<Match<'a>>,
}

impl<'a> Answer<'a> {
    fn to(query: &'a Query, words: Vec<Word>, pages: &[(&'a str, &'a Kept)]) -> Self {
        let asked = Conditions::of(query);
        let of = |&(path, kept): &(&'a str, &'a Kept)| {
            if !asked.allow(path, kept) {
                return None;
            }
            let best = if words.is_empty() { None } else { Some(kept.text.as_ref()?.best_line(&words)?) };
            Some(Match { path, kept, best })
        };
        let mut matches: Vec<Match> = in_parts(pages, LOOKERS, |part| part.iter().filter_map(of).collect::<Vec<_>>()).into_iter().flatten().collect();
        let made = words.is_empty() && !query.created.is_empty();
        let when = |page: &Match| if made { page.kept.created_at() } else { page.kept.changed_at() };
        let exactly = |page: &Match| if made { page.kept.born } else { page.kept.modified };
        matches.sort_unstable_by_key(|page| (Reverse(page.best.map_or(0, |best| best.rank)), Reverse(when(page)), Reverse(exactly(page)), page.path));
        Self { query, words, matches }
    }

    /// Without the pages of `other`.
    fn leave_out(&mut self, other: &Answer) {
        let there: HashSet<&str> = other.matches.iter().map(|page| page.path).collect();
        self.matches.retain(|page| !there.contains(page.path));
    }

    /// How many pages there are, and the first `limit` as the panel shows them.
    fn hits(&self, folder: &Folder, open: Option<&OpenPage>, limit: usize) -> (usize, Vec<Hit>) {
        let mut total = self.matches.len();
        let mut hits = Vec::new();
        for page in &self.matches {
            if hits.len() >= limit {
                break;
            }
            match self.hit(folder, page, open) {
                Some(hit) => hits.push(hit),
                // Changed since it was looked at.
                None => total -= 1,
            }
        }
        (total, hits)
    }

    /// What the panel shows of a page, from its file as it is now; None when it
    /// doesn't hold there any more what was asked for.
    fn hit(&self, folder: &Folder, page: &Match, open: Option<&OpenPage>) -> Option<Hit> {
        let path = page.path.to_owned();
        let changed = page.kept.changed_at().filter(|_| !self.query.changed.is_empty());
        let created = page.kept.created_at().filter(|_| !self.query.created.is_empty());
        let thing = self.query.has.first();
        if page.best.is_none() && thing.is_none() {
            return Some(Hit { path, changed, created, ..Hit::default() });
        }
        let edited = open.filter(|open| open.path == path).map(|open| open.text.clone());
        let text = edited.or_else(|| fs::read_to_string(&page.kept.file).ok())?;
        let (at, shown): (usize, ShownLine) = match (page.best, thing) {
            (Some(best), _) => (best.line, folder.shown_line(name_of(&path), &text, best.line, &self.words)?),
            (None, thing) => {
                let line = page_facts::holds(&text).line(*thing?)?;
                (line, folder.whole_line(name_of(&path), &text, line)?)
            }
        };
        Some(Hit {
            path,
            line: shown.text,
            cut_start: shown.cut_start,
            cut_end: shown.cut_end,
            settings: shown.settings,
            heading: page_facts::heading_over(&text, at),
            found: shown.found,
            changed,
            created,
        })
    }
}

impl SearchCache {
    /// The same for as long as the same pages are there with the same files.
    fn version(&self) -> Option<String> {
        let mut pages: Vec<_> = self.pages.iter().collect();
        pages.sort_unstable_by_key(|(path, _)| *path);
        let mut hash = DefaultHasher::new();
        self.root.hash(&mut hash);
        for (path, page) in pages {
            if page.text.is_some() && page.stamp.is_none() {
                return None;
            }
            (path, page.stamp, page.modified).hash(&mut hash);
        }
        Some(format!("{:016x}", hash.finish()))
    }

    /// Looks at every page and reads those that changed since the last search.
    fn refresh(&mut self, root: &Path) -> Result<SeenPages, FsError> {
        if self.root != root {
            self.pages = HashMap::new();
            self.root = root.to_path_buf();
        }
        // Before any page is looked at (SeenPage::settled).
        let now = SystemTime::now();
        let mut seen = fsops::pages_to_search(root)?;
        let mut before = std::mem::take(&mut self.pages);
        self.pages.reserve(seen.pages.len());
        let mut changed = Vec::new();
        for page in seen.pages.drain(..) {
            match before.remove(&page.path) {
                Some(kept) if kept.stamp.is_some() && kept.stamp == page.stamp => {
                    self.pages.insert(page.path, kept);
                }
                _ => changed.push(page),
            }
        }
        drop(before);
        let folder = &self.folder;
        let read = in_parts(&changed, READERS, |part| part.iter().map(|page| read(folder, page, now)).collect::<Vec<_>>());
        for (page, kept) in changed.into_iter().zip(read.into_iter().flatten()) {
            if let Some(kept) = kept {
                self.pages.insert(page.path, kept);
            }
        }
        Ok(seen)
    }

    /// The open page as the person sees it: changed now.
    fn edited(&self, open: &OpenPage) -> Kept {
        let on_disk = self.pages.get(&open.path);
        Kept {
            file: on_disk.map(|page| page.file.clone()).unwrap_or_default(),
            modified: Some(SystemTime::now()),
            born: on_disk.and_then(|page| page.born.into_iter().chain(page.modified).min()),
            stamp: None,
            text: Some(self.folder.searchable(name_of(&open.path), &open.text)),
        }
    }

    fn pages_now<'a>(&'a self, edited: Option<&'a (&OpenPage, Kept)>) -> Vec<(&'a str, &'a Kept)> {
        let now = |path: &str, kept: &'a Kept| edited.filter(|(open, _)| open.path == path).map_or(kept, |(_, edited)| edited);
        self.pages.iter().map(|(path, kept)| (path.as_str(), now(path, kept))).collect()
    }

    /// The bytes of text kept.
    #[cfg(test)]
    fn size(&self) -> usize {
        self.pages.values().filter_map(|page| page.text.as_ref()).map(Searchable::len).sum()
    }
}

/// A page's file name without `.md`.
fn name_of(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    &name[..name.len().saturating_sub(3)]
}

/// Reads a page; None when it isn't there any more.
fn read(folder: &Folder, page: &SeenPage, now: SystemTime) -> Option<Kept> {
    let bytes = match fs::read(&page.file) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
        Err(_) => None,
    };
    let was_read = bytes.is_some();
    let text = bytes.and_then(|bytes| String::from_utf8(bytes).ok());
    Some(Kept {
        file: page.file.clone(),
        modified: page.modified,
        born: page.born,
        stamp: page.stamp.filter(|_| was_read && page.settled(now)),
        text: text.map(|text| folder.searchable(name_of(&page.path), &text)),
    })
}

/// Runs `work` over `items` in up to `threads` parts at once; what each part
/// gave, in order.
pub(crate) fn in_parts<T: Sync, R: Send>(items: &[T], threads: usize, work: impl Fn(&[T]) -> R + Sync) -> Vec<R> {
    let threads = threads.min(thread::available_parallelism().map_or(1, usize::from));
    if items.len() <= FEW || threads < 2 {
        return vec![work(items)];
    }
    thread::scope(|scope| {
        let parts: Vec<_> = items
            .chunks(items.len().div_ceil(threads))
            .map(|part| scope.spawn(|| work(part)))
            .collect();
        parts.into_iter().map(|part| part.join().expect("a search thread ends")).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn words(text: &str) -> Ask {
        Ask { queries: vec![Asked::Words(text.into())], limit: 50, ..Ask::default() }
    }

    struct Notebook {
        dir: tempfile::TempDir,
        cache: SearchCache,
    }

    impl Notebook {
        fn new(pages: &[(&str, &str)]) -> Self {
            let notebook = Self {
                dir: tempfile::tempdir().unwrap(),
                cache: SearchCache::default(),
            };
            for (path, text) in pages {
                notebook.put(path, text);
            }
            notebook
        }

        fn put(&self, path: &str, text: &str) {
            let file = self.dir.path().join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }

        /// Sets a page's modification time to `seconds` ago.
        fn age(&self, path: &str, seconds: u64) {
            let then = SystemTime::now() - Duration::from_secs(seconds);
            fs::File::options().append(true).open(self.dir.path().join(path)).unwrap().set_modified(then).unwrap();
        }

        fn ask(&mut self, ask: Ask) -> Found {
            search_text(self.dir.path(), &mut self.cache, ask).unwrap()
        }

        fn search(&mut self, query: &str) -> Found {
            self.ask(words(query))
        }

        /// The pages in memory that have the words, whatever the disk says.
        fn kept_with(&self, text: &str) -> usize {
            Answer::to(&Query::default(), self.cache.folder.words(text), &self.cache.pages_now(None)).matches.len()
        }

        fn found(&mut self, query: &str) -> Vec<String> {
            self.search(query).hits.into_iter().map(|hit| hit.path).collect()
        }
    }

    #[test]
    fn the_open_page_has_its_tasks_first_then_the_pages_changed_last() {
        let mut notes = Notebook::new(&[("A.md", "- [ ] a\n"), ("B.md", "- [ ] b\n"), ("C.md", "- [ ] c\n"), ("D.md", "- [x] d\n"), ("E.md", "- [ ] e\n")]);
        for (path, seconds) in [("A.md", 300), ("B.md", 100), ("C.md", 200), ("D.md", 10), ("E.md", 150)] {
            notes.age(path, seconds);
        }
        let mut listed = |first: Option<&str>, open: Option<(&str, &str)>| -> Vec<String> {
            let open = open.map(|(path, text)| OpenPage { path: path.into(), text: text.into() });
            let pages = open_tasks(notes.dir.path(), &mut notes.cache, first, open.as_ref()).unwrap().pages;
            pages.iter().map(|page| format!("{} {}", page.path, page.tasks.iter().map(|task| task.text.as_str()).collect::<String>())).collect()
        };
        assert_eq!(listed(Some("A.md"), None), ["A.md a", "B.md b", "E.md e", "C.md c"]);
        assert_eq!(listed(None, None).last().unwrap(), "A.md a");
        // A page with nothing to do isn't there, first or not.
        assert_eq!(listed(Some("D.md"), None).len(), 4);
        assert_eq!(listed(Some("D.md"), Some(("D.md", "- [ ] again\n")))[0], "D.md again");
        // Ticked outside since: the page is read again.
        notes.put("B.md", "- [x] b, done now\n");
        assert_eq!(open_tasks(notes.dir.path(), &mut notes.cache, None, None).unwrap().pages.len(), 3);
    }

    #[test]
    fn of_equal_answers_the_page_changed_last_comes_first() {
        let mut notes = Notebook::new(&[("A.md", "кава\n"), ("B.md", "кава\n"), ("C.md", "кава\n"), ("D.md", "кавалер\n")]);
        for (path, seconds) in [("A.md", 300), ("B.md", 100), ("C.md", 200), ("D.md", 10)] {
            notes.age(path, seconds);
        }
        assert_eq!(notes.found("кава"), ["B.md", "C.md", "A.md", "D.md"]);
        // With nothing typed, the pages changed last.
        assert_eq!(notes.found(""), ["D.md", "B.md", "C.md", "A.md"]);
    }

    /// The page keeps what the search kept, whatever happens to it meanwhile.
    #[test]
    fn a_page_is_never_found_as_it_no_longer_is() {
        let mut notes = Notebook::new(&[("A.md", "кава\n"), ("B.md", "чай\n"), ("Sub/C.md", "кава\n")]);
        for path in ["A.md", "B.md", "Sub/C.md"] {
            notes.age(path, 60);
        }
        assert_eq!(notes.found("кава").len(), 2);
        // Every page is kept now.
        assert!(notes.cache.pages.values().all(|page| page.stamp.is_some()));

        notes.put("A.md", "сік\n");
        notes.put("New.md", "нова кава\n");
        fs::remove_file(notes.dir.path().join("Sub/C.md")).unwrap();
        fs::rename(notes.dir.path().join("B.md"), notes.dir.path().join("Renamed.md")).unwrap();
        assert_eq!(notes.found("кава"), ["New.md"]);
        assert_eq!(notes.found("чай"), ["Renamed.md"]);
        assert_eq!(notes.found("сік"), ["A.md"]);
    }

    /// Another program that puts the page's old time back (`cp -p`, a backup's
    /// restore), with a text just as long.
    #[test]
    fn a_page_changed_under_its_old_time_and_size_is_read_again() {
        let mut notes = Notebook::new(&[("A.md", "кава\n")]);
        notes.age("A.md", 60);
        let file = notes.dir.path().join("A.md");
        let time = fs::metadata(&file).unwrap().modified().unwrap();
        assert_eq!(notes.found("кава"), ["A.md"]);
        notes.put("A.md", "чаєк\n");
        fs::File::options().append(true).open(&file).unwrap().set_modified(time).unwrap();
        assert_eq!(notes.found("кава"), [""; 0]);
        assert_eq!(notes.found("чаєк"), ["A.md"]);
    }

    /// On a disk that keeps times to 2 s, a second write can leave the stamp as
    /// the first left it.
    #[test]
    fn a_page_changed_a_moment_ago_is_read_by_the_next_search_too() {
        let mut notes = Notebook::new(&[("Now.md", "кава\n"), ("Then.md", "кава\n")]);
        notes.age("Then.md", 60);
        notes.search("кава");
        assert!(notes.cache.pages["Now.md"].stamp.is_none());
        assert!(notes.cache.pages["Then.md"].stamp.is_some());
    }

    #[test]
    fn only_what_changed_is_read_again() {
        let mut notes = Notebook::new(&[("A.md", "кава\n"), ("B.md", "чай\n")]);
        notes.age("A.md", 60);
        notes.age("B.md", 60);
        notes.search("");
        // A text the file doesn't have shows whether it is read.
        let folder = Folder::new();
        notes.cache.pages.get_mut("B.md").unwrap().text = Some(folder.searchable("B", "лише в пам'яті\n"));
        assert_eq!(notes.search("пам'яті").total, 0, "its line is read from the disk, which hasn't it");
        assert_eq!(notes.kept_with("пам'яті"), 1);
        notes.put("B.md", "чай і м'ята\n");
        assert_eq!(notes.found("м'ята"), ["B.md"]);
        assert_eq!(notes.kept_with("пам'яті"), 0);
    }

    #[test]
    fn a_page_that_can_be_read_again_is() {
        use std::os::unix::fs::PermissionsExt;
        let mut notes = Notebook::new(&[("A.md", "кава\n")]);
        notes.age("A.md", 60);
        let file = notes.dir.path().join("A.md");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        assert_eq!((notes.search("кава").total, notes.search("кава").unread), (0, 1));
        // Tried again each time: a network drive may be back without the file's
        // times telling.
        assert!(notes.cache.pages["A.md"].stamp.is_none());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        let found = notes.search("кава");
        assert_eq!((found.total, found.unread), (1, 0));
    }

    /// A line gone between the look and the answer isn't shown.
    #[test]
    fn an_answer_is_read_from_the_disk() {
        let mut notes = Notebook::new(&[("A.md", "перше\nкава\n")]);
        notes.search("");
        let hits = |notes: &Notebook, asked: Query| {
            let cache = &notes.cache;
            let answer = Answer::to(&asked, cache.folder.words(&asked.text), &cache.pages_now(None));
            assert_eq!(answer.matches.len(), 1);
            answer.hits(&cache.folder, None, 10)
        };
        let coffee = || Query::from(Asked::Words("кава".into()));
        notes.put("A.md", "перше\nчай\n");
        assert_eq!(hits(&notes, coffee()), (0, vec![]));
        notes.put("A.md", "перше\nта кава\n");
        assert_eq!(hits(&notes, coffee()).1[0].line, "та кава");
        // What a condition shows, too.
        notes.put("A.md", "- [ ] одне\n");
        notes.search("");
        let tasks = || Query { has: vec![Thing::OpenTasks], ..Query::default() };
        notes.put("A.md", "- [x] одне\n");
        assert_eq!(hits(&notes, tasks()), (0, vec![]));
        notes.put("A.md", "далі\n- [ ] два\n");
        assert_eq!(hits(&notes, tasks()).1[0].line, "- [ ] два");
    }

    #[test]
    fn another_workspace_starts_afresh() {
        let mut notes = Notebook::new(&[("A.md", "кава\n")]);
        assert_eq!(notes.found("кава"), ["A.md"]);
        // A page of the same name that is the same file on the disk, so its stamp
        // is too, and one of its own.
        notes.age("A.md", 60);
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("B.md"), "кава\n").unwrap();
        fs::hard_link(notes.dir.path().join("A.md"), other.path().join("A.md")).unwrap();
        assert_eq!(notes.found("кава"), ["A.md"]);
        let found = search_text(other.path(), &mut notes.cache, words("кава")).unwrap();
        assert_eq!(found.hits.iter().map(|hit| hit.path.as_str()).collect::<Vec<_>>(), ["B.md", "A.md"]);
        assert!(notes.cache.pages.values().all(|page| page.file.starts_with(other.path())));
    }

    fn asked(query: Query) -> Ask {
        Ask { queries: vec![Asked::Query(query)], limit: 50, ..Ask::default() }
    }

    fn paths(hits: &[Hit]) -> Vec<&str> {
        hits.iter().map(|hit| hit.path.as_str()).collect()
    }

    /// `seconds` ago, as a span's end.
    fn ago(seconds: i64) -> Option<i64> {
        millis(SystemTime::now()).map(|now| now - seconds * 1000)
    }

    #[test]
    fn a_page_is_asked_when_it_was_changed_last() {
        let mut notes = Notebook::new(&[("Now.md", "кава\n"), ("Hour.md", "чай\n"), ("Day.md", "кава\n")]);
        notes.age("Now.md", 5);
        notes.age("Hour.md", 3_600);
        notes.age("Day.md", 86_400);
        let changed = |from, to| asked(Query { changed: vec![Span { from, to }], ..Query::default() });
        assert_eq!(paths(&notes.ask(changed(ago(7_200), None)).hits), ["Now.md", "Hour.md"]);
        assert_eq!(paths(&notes.ask(changed(ago(7_200), ago(60))).hits), ["Hour.md"]);
        assert_eq!(paths(&notes.ask(changed(None, ago(7_200))).hits), ["Day.md"]);
        // Either of two days.
        let two = Query { changed: vec![Span { from: ago(60), to: None }, Span { from: None, to: ago(7_200) }], ..Query::default() };
        assert_eq!(paths(&notes.ask(asked(two)).hits), ["Now.md", "Day.md"]);
        // From its first moment, up to but not with its last.
        let at = millis(fs::metadata(notes.dir.path().join("Hour.md")).unwrap().modified().unwrap());
        assert_eq!(notes.ask(changed(at, at.map(|at| at + 1))).total, 1);
        assert_eq!(notes.ask(changed(at.map(|at| at + 1), ago(60))).total, 0);
        assert_eq!(notes.ask(changed(ago(7_200), at)).total, 0);
        // It is said of each, and with words the best line still comes first.
        let hits = notes.ask(asked(Query { text: "кава".into(), changed: vec![Span::default()], ..Query::default() })).hits;
        assert_eq!(paths(&hits), ["Now.md", "Day.md"]);
        assert!(hits.iter().all(|hit| hit.changed.is_some() && hit.created.is_none()));
    }

    /// Edits that aren't saved are a change of now, not of when the file was.
    #[test]
    fn the_page_being_written_in_was_changed_now() {
        let mut notes = Notebook::new(&[("A.md", "текст\n")]);
        notes.age("A.md", 86_400);
        let today = Query { changed: vec![Span { from: ago(3_600), to: None }], has: vec![Thing::OpenTasks], ..Query::default() };
        assert_eq!(notes.ask(asked(today.clone())).total, 0);
        let open = Some(OpenPage { path: "A.md".into(), text: "- [ ] нове\n".into() });
        let found = notes.ask(Ask { open, ..asked(today) });
        assert_eq!((found.total, found.hits[0].line.as_str()), (1, "- [ ] нове"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_page_was_made_when_its_file_was_or_was_written_if_that_is_earlier() {
        let mut notes = Notebook::new(&[("Old.md", "x\n"), ("Copied.md", "x\n"), ("New.md", "x\n")]);
        // (An earlier write takes the time a file was made with it, a later one
        // leaves it: Old was made an hour ago and written now.)
        notes.age("Old.md", 3_600);
        notes.age("Old.md", 0);
        notes.age("New.md", 5);
        let mut made = |from, to| {
            let found = notes.ask(asked(Query { created: vec![Span { from, to }], ..Query::default() }));
            found.hits.into_iter().map(|hit| hit.path).collect::<Vec<_>>()
        };
        assert_eq!(made(None, ago(1_800)), ["Old.md"]);
        assert_eq!(made(ago(1_800), None), ["Copied.md", "New.md"]);
        // A copy: made now, written yesterday.
        let page = |born: u64, modified: u64| Kept {
            file: PathBuf::new(),
            modified: Some(UNIX_EPOCH + std::time::Duration::from_secs(modified)),
            born: Some(UNIX_EPOCH + std::time::Duration::from_secs(born)),
            stamp: None,
            text: None,
        };
        assert_eq!(page(500, 100).created_at(), Some(100_000));
        assert_eq!(page(100, 500).created_at(), Some(100_000));
    }

    /// Every condition is asked of every page, before any is counted.
    #[test]
    fn all_of_a_querys_conditions_hold_for_what_is_found() {
        let mut notes = Notebook::new(&[
            ("Клієнти.md", "- [ ] кава\n"),
            ("Клієнти/A.md", "# Справи\n- [ ] кава\n![x](./a.png)\n"),
            ("Клієнти/B.md", "- [x] кава\n![x](./a.png)\n"),
            ("Клієнти/Deep/C.md", "- [ ] чай\n![x](./a.png)\n"),
            ("Клієнтиця/D.md", "- [ ] кава\n![x](./a.png)\n"),
            ("E.md", "- [ ] кава\n![x](./a.png)\n"),
        ]);
        for (i, path) in ["Клієнти.md", "Клієнти/A.md", "Клієнти/B.md", "Клієнти/Deep/C.md", "Клієнтиця/D.md", "E.md"].iter().enumerate() {
            notes.age(path, 100 * (i as u64 + 1));
        }
        let inside = |places: &[&str]| vec![places.iter().map(|&place| place.to_owned()).collect::<Vec<_>>()];
        let query = Query { inside: inside(&["Клієнти/"]), has: vec![Thing::OpenTasks, Thing::Pictures], ..Query::default() };
        let found = notes.ask(Ask { limit: 1, ..asked(query.clone()) });
        assert_eq!((found.total, paths(&found.hits)), (2, vec!["Клієнти/A.md"]));
        // The line shows the first thing asked for, under its heading.
        assert_eq!((found.hits[0].line.as_str(), found.hits[0].heading.as_deref()), ("- [ ] кава", Some("Справи")));
        assert_eq!(paths(&notes.ask(asked(Query { text: "чай".into(), ..query.clone() })).hits), ["Клієнти/Deep/C.md"]);
        let own = Query { inside: inside(&["Клієнти/", "Клієнти.md"]), text: "кава".into(), ..Query::default() };
        assert_eq!(notes.ask(asked(own)).total, 3);
        let both = Query { inside: [inside(&["Клієнти/"]), inside(&["Клієнти/Deep/", "Нема/"])].concat(), ..Query::default() };
        assert_eq!(paths(&notes.ask(asked(both)).hits), ["Клієнти/Deep/C.md"]);
        let among = Query { among: Some(vec!["E.md".into(), "Клієнти/B.md".into()]), text: "кава".into(), ..Query::default() };
        assert_eq!(notes.ask(asked(among)).total, 2);
        // Pages found by name answer the same conditions, in their own order.
        let named = ["E.md", "Клієнти/Deep/C.md", "Нема.md", "Клієнти/B.md", "Клієнти/A.md"].map(str::to_owned);
        let found = notes.ask(Ask { named: Some(named.into()), ..asked(query) });
        assert_eq!(found.named.unwrap(), ["Клієнти/Deep/C.md", "Клієнти/A.md"]);
    }

    /// What the words say as words is found beside what they ask for, once.
    #[test]
    fn what_is_asked_for_also_is_what_the_query_left() {
        let mut notes = Notebook::new(&[("Asked.md", "змінене вчора\n- [ ] x\n"), ("Says.md", "усе змінене вчора ввечері\n"), ("None.md", "вчора змінене\n")]);
        let query = Query { has: vec![Thing::OpenTasks], ..Query::default() };
        let also = Some(Query { text: "\"змінене вчора\"".into(), ..Query::default() });
        let found = notes.ask(Ask { also: also.clone(), ..asked(query) });
        assert_eq!(paths(&found.hits), ["Asked.md"]);
        let also_found = found.also.unwrap();
        assert_eq!((also_found.total, paths(&also_found.hits)), (1, vec!["Says.md"]));
        // Also when the query finds nothing.
        let none = notes.ask(Ask { also, ..asked(Query { has: vec![Thing::Table], ..Query::default() }) });
        assert_eq!((none.total, none.also.unwrap().total), (0, 2));
    }

    #[test]
    fn a_word_no_page_begins_with_is_looked_for_more_loosely_and_never_before() {
        let mut notes = Notebook::new(&[("A.md", "стара порибалка\n"), ("B.md", "рибалка\n"), ("C.md", "сирники і чай\n")]);
        let near = |text: &str| Ask { near: true, ..words(text) };
        // A page has it: the others aren't offered.
        assert_eq!(notes.found("рибалка"), ["B.md"]);
        fs::remove_file(notes.dir.path().join("B.md")).unwrap();
        let found = notes.search("рибалка");
        assert_eq!((paths(&found.hits), found.loose), (vec!["A.md"], Some(Loose::Middle)));
        assert_eq!(found.hits[0].found.as_deref(), Some("порибалка"));
        // A slip only when it is asked for, and only of the word that is nowhere.
        assert_eq!(notes.search("сриники чай").total, 0);
        let found = notes.ask(near("сриники чай"));
        assert_eq!((paths(&found.hits), found.loose), (vec!["C.md"], Some(Loose::Slip)));
        assert_eq!(found.hits[0].found.as_deref(), Some("сирники чаи"));
        // The other word is looked for as it always is, where a page has it.
        notes.put("D.md", "сирники незвичайні\n");
        assert_eq!(paths(&notes.ask(near("сриники чай")).hits), ["C.md"]);
        // Each word is somewhere, but not together: that is no slip.
        assert_eq!(notes.ask(near("порибалка сирники")).total, 0);
        // Another query that finds it as it is comes first.
        let queries = ["сриники", "порибалка"].map(|text| Asked::Words(text.into())).into();
        let found = notes.ask(Ask { queries, ..near("") });
        assert_eq!((found.used, found.loose, paths(&found.hits)), (1, None, vec!["A.md"]));
        // In the pages the conditions allow.
        let here = Query { text: "рибалка".into(), among: Some(vec!["C.md".into()]), ..Query::default() };
        assert_eq!(notes.ask(Ask { near: true, ..asked(here) }).total, 0);
    }

    /// An unbroken run of letters (a pasted key, a picture in the text), and a
    /// page where every line has the slip: four times the text is about four
    /// times the work.
    #[test]
    fn a_slip_costs_no_more_than_reading_the_text() {
        let cost = |text: String, query: &str| {
            // (A word of the query that is there, but on no line with the slip:
            // every line is looked at.)
            let mut notes = Notebook::new(&[("A.md", &format!("щось\n{text}"))]);
            crate::search_text::work::take();
            notes.ask(Ask { near: true, ..words(query) });
            crate::search_text::work::take()
        };
        for (piece, query) in [("acbf09de", "acorn"), ("кошторес\n", "кошторис щось"), ("сиик", "сриники")] {
            let (once, four) = (cost(piece.repeat(2_000), query), cost(piece.repeat(8_000), query));
            assert!(once > 2_000 && four < 5 * once, "{query}: {once}, and {four} for four times the text");
        }
    }

    #[test]
    fn the_pages_that_may_link_to_one_are_named() {
        let mut notes = Notebook::new(&[
            ("Link.md", "[x](./Клієнти/%D0%91%D1%80%D0%B8%D1%84.md)\n"),
            ("Wiki.md", "[[бриф]]\n"),
            ("Word.md", "Бриф\n"),
            ("Open.md", "\n"),
        ]);
        let open = OpenPage { path: "Open.md".into(), text: "[[Бриф]]\n".into() };
        let names = ["Бриф".to_owned()];
        assert_eq!(pages_linking(notes.dir.path(), &mut notes.cache, &names, None).unwrap(), ["Link.md", "Wiki.md"]);
        assert_eq!(pages_linking(notes.dir.path(), &mut notes.cache, &names, Some(&open)).unwrap(), ["Link.md", "Open.md", "Wiki.md"]);
        assert_eq!(pages_linking(notes.dir.path(), &mut notes.cache, &["".to_owned()], None).unwrap(), [""; 0]);
    }

    /// The review of the joined app, 2026-12-23: every page was read from the disk at
    /// each return to the window.
    #[test]
    fn what_links_here_reads_again_only_what_changed_and_says_what_it_couldnt_read() {
        let mut notes = Notebook::new(&[("Link.md", "[x](./Brief.md)\n"), ("Other.md", "Brief\n"), ("Brief.md", "b\n")]);
        let root = notes.dir.path().to_path_buf();
        let old = SystemTime::now() - Duration::from_secs(60);
        for file in ["Link.md", "Other.md", "Brief.md"] {
            fs::File::options().append(true).open(root.join(file)).unwrap().set_modified(old).unwrap();
        }
        let mut ask = |since: Option<&str>| pages_naming(&root, &mut notes.cache, "Brief", since).unwrap();
        let paths = |said: &NamingPages| said.pages.as_ref().map(|pages| pages.iter().map(|page| page.path.clone()).collect::<Vec<_>>());
        let first = ask(None);
        assert_eq!((paths(&first), first.unread), (Some(vec!["Link.md".to_owned()]), 0));
        let version = first.version.clone().unwrap();
        // Nothing changed: no page is given again. (Nor read: its file may even be closed to the app.)
        fs::set_permissions(root.join("Link.md"), std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        let again = ask(Some(&version));
        assert!(again.pages.is_none() || again.version.as_deref() != Some(&version));
        // One that changed a moment ago can change again in the same instant: no version yet.
        fs::write(root.join("Other.md"), "[[Brief]]\n").unwrap();
        let changed = ask(Some(&version));
        assert_eq!((paths(&changed), changed.version), (Some(vec!["Link.md".to_owned(), "Other.md".to_owned()]), None));
        fs::File::options().append(true).open(root.join("Other.md")).unwrap().set_modified(old).unwrap();
        let settled = ask(None).version.unwrap();
        assert!(settled != version && ask(Some(&settled)).pages.is_none());
        // Gone, and one that isn't text: said, and never taken for "nothing links".
        fs::remove_file(root.join("Link.md")).unwrap();
        fs::write(root.join("Other.md"), b"\xff").unwrap();
        let gone = ask(Some(&settled));
        assert_eq!((paths(&gone), gone.unread), (Some(Vec::new()), 1));
    }

    /// Many pages are read and looked at by several threads: none is lost.
    #[test]
    fn every_page_of_many_is_searched() {
        let mut notes = Notebook::new(&[]);
        for i in 0..500 {
            notes.put(&format!("Folder {}/Page {i}.md", i % 7), &format!("слово{i} спільне\n"));
        }
        let all = notes.search("спільне");
        assert_eq!((all.total, all.hits.len()), (500, 50));
        for i in [0, 1, 249, 498, 499] {
            assert!(notes.found(&format!("слово{i} спільне"))[0].ends_with(&format!("Page {i}.md")), "{i}");
        }
    }
}

/// How long a search takes on a big notebook, and what it keeps in memory. Not
/// a check: run it in an optimised build and read what it prints.
///
/// `CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 cargo
/// test --offline --release --lib search_speed -- --ignored --nocapture`, with
/// `RELIEVO_SEARCH_PAGES` for another number of pages than 5,000.
#[cfg(test)]
mod speed {
    use super::*;
    use std::time::{Duration, Instant};

    /// mulberry32: a seeded LCG's low bits repeat (.claude/rules/process.md).
    struct Random(u32);

    impl Random {
        fn below(&mut self, n: usize) -> usize {
            self.0 = self.0.wrapping_add(0x6D2B_79F5);
            let mut t = self.0;
            t = (t ^ (t >> 15)).wrapping_mul(t | 1);
            t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
            (t ^ (t >> 14)) as usize % n
        }
    }

    const UKRAINIAN: &str = "при ві та ку мо ло зе ґа пе ре є на сон це річ ка дім го ро жит тя ов ськ ий ні п'я й ї щас";
    const ENGLISH: &str = "pro ject no te work ing de sign in re view time ly con tent ba se mar ket er";

    /// A notebook of `count` pages like a person's: two thirds Ukrainian, a few
    /// kilobytes each and some long ones, a few words common and most rare.
    fn make(root: &Path, count: usize) {
        let mut random = Random(7);
        let parts: Vec<Vec<&str>> = [UKRAINIAN, UKRAINIAN, ENGLISH].iter().map(|parts| parts.split(' ').collect()).collect();
        let words: Vec<String> = (0..20_000)
            .map(|i| {
                let parts = &parts[i % 3];
                (0..2 + random.below(3)).map(|_| parts[random.below(parts.len())]).collect()
            })
            .collect();
        for i in 0..count {
            let dir = root.join(format!("Тека {}/Notes {}", i % 60, i % 7));
            fs::create_dir_all(&dir).unwrap();
            let long = if i % 50 == 0 { 40_000 } else { 1_500 + random.below(6_000) };
            let mut text = String::from("---\ntags: [нотатки]\n---\n");
            while text.len() < long {
                text.push_str(["", "## ", "- ", "- [ ] ", "> "][random.below(5)]);
                for _ in 0..5 + random.below(60) {
                    let common = random.below(words.len()) + 1;
                    let rank = random.below(common) + 1;
                    text.push_str(&words[random.below(rank)]);
                    text.push_str([" ", " ", " ", " ", ", ", " **x** ", " [a](./b.md) "][random.below(7)]);
                }
                text.push_str("\n\n");
            }
            if i % 1000 == 500 {
                text.push_str("Тут рідкісна згадка про Сирники.\n");
            }
            let file = dir.join(format!("Нотатка {i}.md"));
            fs::write(&file, text).unwrap();
            let then = SystemTime::now() - Duration::from_secs(60 + i as u64);
            fs::File::options().append(true).open(file).unwrap().set_modified(then).unwrap();
        }
    }

    /// What the process has in memory, in MB (`ps`: resident).
    fn memory() -> f64 {
        let ps = std::process::Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output().unwrap();
        String::from_utf8(ps.stdout).unwrap().trim().parse::<f64>().unwrap() / 1024.0
    }

    fn median(mut times: Vec<f64>) -> f64 {
        times.sort_by(f64::total_cmp);
        times[times.len() / 2]
    }

    fn times(rounds: usize, mut run: impl FnMut()) -> String {
        let all: Vec<f64> = (0..rounds)
            .map(|_| {
                let start = Instant::now();
                run();
                start.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        let worst = all.iter().copied().fold(0.0, f64::max);
        format!("{:.1} ms (worst of {rounds}: {worst:.1})", median(all))
    }

    #[test]
    #[ignore = "measures; prints how long a search takes"]
    fn search_speed() {
        let count = std::env::var("RELIEVO_SEARCH_PAGES").ok().and_then(|n| n.parse().ok()).unwrap_or(5_000);
        let dir = tempfile::tempdir().unwrap();
        make(dir.path(), count);
        let before = memory();
        let mut cache = SearchCache::default();
        let start = Instant::now();
        search_text(dir.path(), &mut cache, Ask::default()).unwrap();
        println!("{count} pages, {:.1} MB of folded text", cache.size() as f64 / 1e6);
        println!("reading every page: {:.0} ms", start.elapsed().as_secs_f64() * 1000.0);
        println!("memory: {before:.0} MB before, {:.0} MB after", memory());
        println!("looking at every file: {}", times(21, || drop(cache.refresh(dir.path()).unwrap())));
        let mut heads = fsops::HeadCache::default();
        println!("the sidebar's listing: {}", times(21, || drop(fsops::list_tree(dir.path(), &mut heads).unwrap())));
        for name in ["Привіт", "Рідкісна згадка", "Немає такого"] {
            let found = pages_naming(dir.path(), &mut cache, name, None).unwrap().pages.unwrap().len();
            println!("pages that may name {name:?} (what links here): {found}, {}", times(9, || drop(pages_naming(dir.path(), &mut cache, name, None).unwrap())));
        }
        let mut measure = |label: &str, ask: Ask| {
            let found = search_text(dir.path(), &mut cache, ask.clone()).unwrap();
            let took = times(21, || drop(search_text(dir.path(), &mut cache, ask.clone()).unwrap()));
            let also = found.also.map_or(String::new(), |also| format!(" and {}", also.total));
            println!("{label}: {}{also} pages, {took}", found.total);
        };
        let near = |text: &str| Ask { queries: vec![Asked::Words(text.into())], limit: 30, near: true, ..Ask::default() };
        for query in ["п", "пр", "привіт", "сирники", "рідкісна згадка", "note work", "life", "щасріч дім на", "немаєтакого", ""] {
            measure(&format!("{query:?}"), near(query));
        }
        // What came with the conditions (branch `find`).
        let now = millis(SystemTime::now()).unwrap();
        let lately = Span { from: Some(now - 24 * 3_600_000), to: Some(now) };
        let asked = |text: &str| Query { text: text.into(), changed: vec![lately], has: vec![Thing::OpenTasks], inside: vec![vec!["Тека 7/".into(), "Тека 8/".into()]], ..Query::default() };
        let with = |query: Query, also: &str| Ask {
            queries: vec![Asked::Query(query)],
            also: Some(Query { text: also.into(), ..Query::default() }),
            limit: 30,
            near: true,
            ..Ask::default()
        };
        measure("changed lately, and its words", with(Query { changed: vec![lately], ..Query::default() }, "\"змінене вчора\""));
        measure("changed lately, with tasks, in a folder, and its words", with(asked(""), "\"змінене вчора\" \"з задачами\""));
        measure("the same with a word", with(asked("при"), "при \"змінене вчора\""));
        let plain = |text: &str| Query { text: text.into(), ..Query::default() };
        let without = |text: &str| vec![plain(text), Query { forms: true, ..plain(text) }, Query { text: String::new(), ..asked("") }];
        measure("nothing with the conditions, something without", Ask { instead: without("рідкісна"), ..with(asked("рідкісна"), "\"змінене вчора\"") });
        measure("nothing with the conditions, nor without, nor with a slip", Ask { instead: without("немжжаєтакого"), ..with(asked("немжжаєтакого"), "\"змінене вчора\"") });
        measure("a phrase", near("\"рідкісна згадка\""));
        measure("the middle of a word", near("дкісна"));
        measure("a slip of a letter", near("рідкісан"));
        measure("two words, one with a slip", near("рідкісан згадка"));
        measure("nothing, not even with a slip", near("немжжаєтакого"));
        measure("nothing, for three queries", Ask { queries: ["немжжаєтакого", "ytvffdfgfgrf", "немжжа"].map(|text| Asked::Words(text.into())).into(), ..near("") });
        let links = times(21, || drop(pages_linking(dir.path(), &mut cache, &["Сирники".into()], None).unwrap()));
        println!("which pages may link to one: {links}");
        println!("memory at the end: {:.0} MB", memory());
    }
}
