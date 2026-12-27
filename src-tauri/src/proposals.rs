//! Changes an AI agent proposes to a notebook, and what the person decided
//! about them. The files and their fields are described in docs/proposals.md,
//! for the window and for any other program that shows them.
//!
//! They are kept outside the notebook, in the app's own data folder, one
//! folder per notebook (`Store`). One proposal is:
//! - `<id>.json`, what is proposed, without the texts: made by the connector's
//!   engine (`propose`) and never changed after that. A list reads only these;
//! - `<id>.before.md` and `<id>.text.md`, the page's text as the agent read it and
//!   as proposed, whose hashes are in `<id>.json`. They hold what the person wrote,
//!   so they go as soon as nobody needs them (`tidy`);
//! - `<id>.decision.json`, what the person decided: written by the window's
//!   commands (`accept`, `reject`) and never by the connector.
//!
//! `propose` and `mine` are all the connector's engine calls (engine.rs).
//! `list`, `show`, `accept` and `reject` are the window's (lib.rs). Only
//! `accept` changes the notebook, through the page operations every rename and
//! new page goes through (pageops.rs): the hash of every page it writes, temp
//! files, the journal.
//!
//! The planner is TypeScript (src/lib/proposals.ts): it works out which links
//! follow a rename and shows the person the whole of it, and `accept` gets that
//! very plan. Here it is held against the proposal again (`check_plan`).

use crate::{agent_view, characters};
use crate::fsops::{self, EntryKind, FsError, HeadCache, PageContent, TreeEntry};
use crate::pageops::{self, Accept, JournalOf, PageMove, PageRead, PageWrite, WrittenPage};
use crate::plan_check::{self, Asked, Moving};
use crate::{history, ignored, recovery, version};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// The version of the files' form (docs/proposals.md).
const FORMAT: u32 = 2;
/// The longest text of a page a proposal holds, in bytes: before and after.
pub const LONGEST_TEXT: usize = 1024 * 1024;
/// What the texts of all that isn't decided may weigh together, in one notebook.
const MOST_BYTES: u64 = 64 * 1024 * 1024;
/// How many proposals may wait for the person at once, in one notebook: more
/// than anyone looks through, and an agent in a loop stops here.
pub const MOST_WAITING: usize = 50;
/// How many decided proposals are told of, without their texts, and how many
/// that their agents have replaced.
const MOST_DECIDED: usize = 200;
const MOST_REPLACED: usize = 20;
/// How long one that can't be accepted any more is kept, and any at all, in days.
const DAYS_OUTDATED: i64 = 30;
const DAYS: i64 = 90;
const LONGEST_WHY: usize = 300;
/// The longest name of an agent's app, and of a page, in characters. (A file's
/// name holds 200 bytes; a title may be longer than its file's name.)
const LONGEST_BY: usize = 80;
const LONGEST_NAME: usize = 200;
/// The longest path, in bytes: the Mac opens none longer than 1,024 with the
/// notebook's own.
const LONGEST_PATH: usize = 900;

const DECISION: &str = ".decision.json";
const BEFORE: &str = ".before.md";
const TEXT: &str = ".text.md";

/// What a proposal would do. Paths are as everywhere in the app: from the
/// notebook's folder, `/` between the parts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    /// A page that is there: a new text, another place or name, or both.
    Page {
        page: String,
        /// The SHA-256 of the bytes the agent read: of `<id>.before.md`.
        version: String,
        /// The SHA-256 of the new text, `<id>.text.md`, when it changes.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        /// Where the page goes, when it is moved or renamed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// The new name as a person would type it, when it is renamed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    /// A page that isn't there yet.
    New {
        page: String,
        /// The SHA-256 of its text, `<id>.text.md`.
        text: String,
        /// Its name as a person would type it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
}

impl Change {
    fn page(&self) -> &str {
        match self {
            Change::Page { page, .. } | Change::New { page, .. } => page,
        }
    }

    /// Where the page is once this is accepted.
    fn page_after(&self) -> &str {
        match self {
            Change::Page { to: Some(to), .. } => to,
            _ => self.page(),
        }
    }
}

/// A proposal's texts.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Texts {
    /// The page's text as the agent read it; "" for a new page.
    before: String,
    /// The proposed one, when it changes.
    text: Option<String>,
}

/// `<id>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    format: u32,
    id: String,
    /// When it was made: UTC, `2026-12-22T14:30:05.120Z`.
    made: String,
    /// The agent's app, by the name it gives itself. Nothing proves it.
    by: String,
    /// Which client of the connector's made it (`Client::id`): what is "its own"
    /// goes by this, never by the name.
    client: String,
    /// The agent's reason, one sentence.
    why: String,
    /// The proposals of the same agent's that this one takes the place of: the one it
    /// named, and one that asked for the very same.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    replaces: Vec<String>,
    #[serde(flatten)]
    change: Change,
}

/// `<id>.decision.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Decision {
    format: u32,
    decision: Verdict,
    at: String,
    /// Accepted: where the page is after it, and the SHA-256 of its bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    /// Accepted, until it is done: all it makes, the page among it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    makes: Vec<Made>,
    /// Accepted: false while the change is being made. Found false later, the
    /// journal says that it isn't finished, or, without one, the notebook tells
    /// whether it was made (`state_of`).
    done: bool,
    /// Accepted and done, but for these pages: another program changed them after
    /// a stop half way, and finishing left them as they are.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    missed: Vec<String>,
    /// Accepted, stopped half way, and left so by the person.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    left: bool,
    /// Accepted: what of it the person didn't take.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refused: Option<Refused>,
}

/// What the person takes of a proposal, as the window sends it: the pieces it cut
/// the change of the text into, those that are taken, and whether the page gets its
/// new name and place. The pieces are held against both texts (`chosen`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Part {
    /// From and to in the lines before, from and to in the proposed ones, counted
    /// from 0; the `to`s aren't in it any more.
    pieces: Vec<[usize; 4]>,
    /// Their places in `pieces`.
    taken: Vec<usize>,
    place: bool,
}

/// What of a proposal wasn't taken, as `<id>.decision.json` and a list tell it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Refused {
    /// How many pieces of the change there were.
    of: usize,
    /// Those that weren't taken, as in `Part::pieces`.
    pieces: Vec<[usize; 4]>,
    /// The page kept its name and place.
    place: bool,
}

/// `before` with the pieces of `part` that are taken as in `text`; None when the
/// pieces aren't the difference between the two, or a line would run into the next.
/// (src/lib/pieces.ts `chosenText` is the same.)
fn chosen(before: &str, text: &str, part: &Part) -> Option<String> {
    let (a, b): (Vec<&str>, Vec<&str>) = (before.split_inclusive('\n').collect(), text.split_inclusive('\n').collect());
    let taken: HashSet<usize> = part.taken.iter().copied().collect();
    if taken.len() != part.taken.len() || taken.iter().any(|i| *i >= part.pieces.len()) {
        return None;
    }
    let mut out: Vec<&str> = Vec::with_capacity(a.len());
    let (mut x, mut y) = (0, 0);
    let ends = [[a.len(), a.len(), b.len(), b.len()]];
    for (i, [from_x, to_x, from_y, to_y]) in part.pieces.iter().chain(&ends).copied().enumerate() {
        let (same, theirs) = (a.get(x..from_x)?, b.get(y..from_y)?);
        // Outside of the pieces the two have to be the same.
        if same != theirs {
            return None;
        }
        out.extend(same);
        let (goes, comes) = (a.get(from_x..to_x)?, b.get(from_y..to_y)?);
        if i < part.pieces.len() && goes.is_empty() && comes.is_empty() {
            return None;
        }
        out.extend(if taken.contains(&i) { comes } else { goes });
        (x, y) = (to_x, to_y);
    }
    let last = out.len().saturating_sub(1);
    out[..last].iter().all(|line| line.ends_with('\n')).then(|| out.concat())
}

/// The change and its texts with only what is taken of them.
fn taken_of(change: Change, texts: Texts, part: &Part) -> Result<(Change, Texts), FsError> {
    let Change::Page { page, version, to, name, .. } = change else {
        // (A new page is taken whole, or not.)
        return Err(refused(Why::Plan));
    };
    let Texts { before, text } = texts;
    let text = match text {
        Some(text) => Some(chosen(&before, &text, part).ok_or_else(|| refused(Why::Plan))?).filter(|text| *text != before),
        None if part.pieces.is_empty() && part.taken.is_empty() => None,
        None => return Err(refused(Why::Plan)),
    };
    let (to, name) = if part.place { (to, name) } else { (None, None) };
    if text.is_none() && to.is_none() && name.is_none() {
        return Err(refused(Why::Nothing));
    }
    let hash = text.as_ref().map(|text| fsops::hash_bytes(text.as_bytes()));
    Ok((Change::Page { page, version, text: hash, to, name }, Texts { before, text }))
}

/// One thing an accept makes: where a page or folder is after it, and, for a page
/// it writes, the SHA-256 of its bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Made {
    path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Verdict {
    Accepted,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// For the person to decide.
    Waiting,
    /// Not decided, and can't be accepted any more: the page changed since,
    /// it isn't there, or a page is where the new one would go.
    Outdated,
    /// Not decided, and its agent has proposed another in its place.
    Replaced,
    /// Accepted, and stopped half way: the notebook's journal still holds the
    /// rest, and every page operation waits for it to be finished or left.
    Unfinished,
    /// Accepted, and not all of it was made: the person left it unfinished, or
    /// finishing met pages changed in between (`Summary::missed`).
    Partly,
    Accepted,
    Rejected,
}

/// A proposal in a list: everything but the texts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub state: State,
    made: String,
    by: String,
    /// The connection it came through: the name the person gave it, or `start:…`.
    client: String,
    why: String,
    /// "page" or "new".
    kind: &'static str,
    page: String,
    /// Whether the page's text changes.
    text: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decided: Option<String>,
    /// `Partly`: the pages finishing left as they are.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missed: Vec<String>,
    /// Accepted: what of it the person didn't take.
    #[serde(skip_serializing_if = "Option::is_none")]
    refused: Option<Refused>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    /// The oldest first.
    proposals: Vec<Summary>,
    /// Files in the folder that can't be read as proposals, by name.
    unreadable: Vec<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    /// The proposal with its texts in it (`whole`).
    proposal: Value,
    state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    decided: Option<String>,
    /// The SHA-256 of the proposal's file: `accept` takes it back, so what is
    /// accepted is what was shown.
    seen: String,
    /// The notebook as it was before anything of it was read for the plan
    /// (`look_over`): `accept` takes it back too. None once it is decided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notebook: Option<String>,
    /// The pages a plan for all of it has to answer for (`plan_check::Moving`): the
    /// view says how each ends (`Ends`). Left out when there are none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub follows: Vec<String>,
    /// Whether the page as it is would be kept before an accept writes over it
    /// (`keep_version_before_accept`), so that the person can go back to it. None once
    /// it is decided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub way_back: Option<bool>,
}

/// What the view says a page holds after the accept: one of `Shown::follows`, written
/// or not, by `plan_check::sum_of` its text.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ends {
    page: String,
    sum: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Accepted {
    /// Where the page is now, and the hash of its bytes.
    page: String,
    version: String,
    /// Every page that was written, the proposal's own among them.
    written: Vec<WrittenPage>,
}

/// Why a proposal isn't accepted or rejected, or why one isn't made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// The person decided about it already.
    Decided,
    /// Its agent has proposed another in its place.
    Replaced,
    /// Its file isn't the one that was shown.
    NotAsShown,
    /// The plan does something else than the proposal says.
    Plan,
    /// The notebook isn't as it was when the proposal was shown.
    Changed,
    /// Another copy of the app, or a connector, is at the proposals.
    Busy,
    /// `MOST_WAITING` are waiting.
    TooMany,
    /// The texts of what waits weigh `MOST_BYTES` with this one.
    Full,
    /// A text is longer than `LONGEST_TEXT`.
    TooLong,
    /// It changes nothing.
    Nothing,
    /// The reason is missing, longer than `LONGEST_WHY`, not one line, or
    /// holds characters that don't show.
    Reason,
    /// A new name holds characters that don't show, or turn the text around.
    Name,
    /// A new name or its path is longer than a person can take in, or the Mac.
    LongName,
}

fn refused(why: Why) -> FsError {
    FsError::Proposal { why }
}

/// Where a notebook's proposals are.
#[derive(Debug, Clone)]
pub struct Store {
    pub folder: PathBuf,
    /// The notebook's journal of an operation that stopped half way
    /// (recovery::journal_file): an accept may be the one.
    pub journal: PathBuf,
}

impl Store {
    /// `<app data>/proposals/<key>`, keyed as its recovery copies are
    /// (recovery::workspace_key).
    pub fn of(app_data: &Path, root: &Path) -> Self {
        Store {
            folder: app_data.join("proposals").join(recovery::workspace_key(root)),
            journal: recovery::journal_file(app_data, root),
        }
    }
}

/// How long to wait for another copy of the app, or another connector, that is
/// deciding or proposing: an accept takes moments.
const WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });

/// Holds the notebook's proposals for one that decides or proposes: two copies of
/// the app on one notebook, or a connector, wait for each other. (In one app the
/// page lock does that.) The system lets it go when the program ends, however it
/// ends. The folder itself is locked, so nothing is left in it.
fn alone(folder: &Path) -> Result<fs::File, FsError> {
    alone_within(folder, WAIT)
}

fn alone_within(folder: &Path, wait: Duration) -> Result<fs::File, FsError> {
    let held = fs::File::open(folder)?;
    let until = Instant::now() + wait;
    loop {
        match held.try_lock() {
            Ok(()) => return Ok(held),
            Err(TryLockError::Error(e)) => return Err(e.into()),
            Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            Err(TryLockError::WouldBlock) => return Err(refused(Why::Busy)),
        }
    }
}

/// `alone`, for a proposal that must be there.
fn alone_with(store: &Store, id: &str) -> Result<fs::File, FsError> {
    alone(&store.folder).map_err(|e| match e {
        FsError::Io { .. } if fs::symlink_metadata(&store.folder).is_err() => FsError::NotFound { path: id.to_owned() },
        e => e,
    })
}

/// Ids are what `propose` makes, `20261222-143005-7f3a9c`: a name made of
/// them never leaves the folder.
fn is_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The bytes of a file of this folder, or None when there is none. Only a
/// real file: nothing is read through a link.
fn read_file(file: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::symlink_metadata(file) {
        Ok(meta) if meta.is_file() => fs::read(file).map(Some),
        Ok(_) => Err(io::Error::other("not a file")),
        Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => Ok(None),
        Err(e) => Err(e),
    }
}

fn unreadable(id: &str, why: impl std::fmt::Display) -> FsError {
    FsError::Io {
        message: format!("the proposal {id} can't be read: {why}"),
    }
}

/// The proposal `id` and the hash of its file.
fn load(folder: &Path, id: &str) -> Result<(Proposal, String), FsError> {
    let missing = || FsError::NotFound { path: id.to_owned() };
    if !is_id(id) {
        return Err(missing());
    }
    let bytes = read_file(&folder.join(format!("{id}.json"))).map_err(|e| unreadable(id, e))?.ok_or_else(missing)?;
    let proposal: Proposal = serde_json::from_slice(&bytes).map_err(|e| unreadable(id, e))?;
    if proposal.format != FORMAT || proposal.id != id {
        return Err(unreadable(id, "it isn't in the form this version of the app knows"));
    }
    let paths = [proposal.change.page(), proposal.change.page_after()];
    for path in paths {
        fsops::check_page_path(path)?;
    }
    Ok((proposal, fsops::hash_bytes(&bytes)))
}

/// A proposal's texts, as its file names them; None once they are gone.
fn texts(folder: &Path, proposal: &Proposal) -> Result<Option<Texts>, FsError> {
    let id = &proposal.id;
    let read = |end: &str, hash: &str| -> Result<Option<String>, FsError> {
        let Some(bytes) = read_file(&folder.join(format!("{id}{end}"))).map_err(|e| unreadable(id, e))? else {
            return Ok(None);
        };
        if fsops::hash_bytes(&bytes) != hash {
            return Err(unreadable(id, "its text isn't the one it was made with"));
        }
        String::from_utf8(bytes).map(Some).map_err(|e| unreadable(id, e))
    };
    let (before, text) = match &proposal.change {
        Change::Page { version, text, .. } => (Some(version), text.as_ref()),
        Change::New { text, .. } => (None, Some(text)),
    };
    let before = match before {
        Some(hash) => match read(BEFORE, hash)? {
            Some(before) => before,
            None => return Ok(None),
        },
        None => String::new(),
    };
    let text = match text {
        Some(hash) => match read(TEXT, hash)? {
            Some(text) => Some(text),
            None => return Ok(None),
        },
        None => None,
    };
    Ok(Some(Texts { before, text }))
}

/// Whether its texts are still there.
fn has_texts(folder: &Path, proposal: &Proposal) -> bool {
    let is_there = |end: &str| fs::symlink_metadata(folder.join(format!("{}{end}", proposal.id))).is_ok();
    match &proposal.change {
        Change::Page { text, .. } => is_there(BEFORE) && (text.is_none() || is_there(TEXT)),
        Change::New { .. } => is_there(TEXT),
    }
}

/// A proposal as it is told of one by one: `<id>.json` with the texts in place of
/// their hashes, and `before`; or, once they are gone, with `textsGone`.
fn whole(proposal: &Proposal, texts: Option<Texts>) -> Value {
    let mut out = serde_json::to_value(proposal).unwrap_or(Value::Null);
    let Some(fields) = out.as_object_mut() else { return out };
    fields.remove("text");
    match texts {
        Some(Texts { before, text }) => {
            if matches!(proposal.change, Change::Page { .. }) {
                fields.insert("before".into(), before.into());
            }
            if let Some(text) = text {
                fields.insert("text".into(), text.into());
            }
        }
        None => drop(fields.insert("textsGone".into(), true.into())),
    }
    out
}

fn load_decision(folder: &Path, id: &str) -> Result<Option<Decision>, FsError> {
    let Some(bytes) = read_file(&folder.join(format!("{id}{DECISION}"))).map_err(|e| unreadable(id, e))? else {
        return Ok(None);
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|e| unreadable(id, format!("what was decided: {e}")))
}

/// Whose eyes a proposal's state is told by: the window's, or an agent's,
/// which must not learn from it what isn't there for it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Eyes {
    Window,
    Agent,
}

impl Eyes {
    /// The hash of the page at `rel`; None when there is none that can be read.
    fn hash_at(self, root: &Path, rel: &str) -> Option<String> {
        // (A longer page is no version anything was proposed about: it isn't read.)
        let most = LONGEST_TEXT as u64;
        let page = match self {
            Eyes::Window if fs::metadata(root.join(rel)).is_ok_and(|meta| meta.len() > most) => return Some(String::new()),
            Eyes::Window => fsops::read_page(root, rel),
            Eyes::Agent => agent_view::read_up_to(root, rel, most, true),
        };
        match page {
            Ok(page) => Some(page.hash),
            Err(FsError::TooLarge { .. } | FsError::NotDownloaded) => Some(String::new()),
            Err(_) => None,
        }
    }

    /// Whether something is where a new page would go.
    fn is_taken(self, root: &Path, rel: &str) -> bool {
        match self {
            Eyes::Window => fs::symlink_metadata(root.join(rel)).is_ok(),
            Eyes::Agent => self.hash_at(root, rel).is_some(),
        }
    }
}

/// A proposal with what became of it.
struct Kept {
    proposal: Proposal,
    decision: Option<Decision>,
    replaced: bool,
}

/// Whether a proposal waits, and else since when it is decided. `journal`: whose
/// the notebook's journal is, when there is one.
fn state_of(root: &Path, one: &Kept, journal: &JournalOf, eyes: Eyes) -> (State, Option<String>) {
    let Kept { proposal, decision, replaced } = one;
    if let Some(decision) = decision {
        let begun = decision.decision == Verdict::Accepted && (!decision.done || decision.left);
        let state = match decision.decision {
            Verdict::Rejected => Some(State::Rejected),
            // Another program may be at this very accept: until it ends, it waits.
            Verdict::Accepted if begun && !decision.left && *journal == JournalOf::InUse && !was_made(root, decision) => return (State::Waiting, None),
            // (An unreadable journal may be its own: it isn't said to be done.)
            Verdict::Accepted if begun && (*journal == JournalOf::Proposal(proposal.id.clone()) || *journal == JournalOf::Unknown) => Some(State::Unfinished),
            Verdict::Accepted if decision.left || !decision.missed.is_empty() => Some(State::Partly),
            Verdict::Accepted if decision.done || was_made(root, decision) => Some(State::Accepted),
            // Begun, and stopped before anything was changed.
            Verdict::Accepted => None,
        };
        if let Some(state) = state {
            return (state, Some(decision.at.clone()));
        }
    }
    if *replaced {
        return (State::Replaced, None);
    }
    let stands = match &proposal.change {
        // (Under that very name: on the Mac's disk `plan.md` opens `Plan.md` after a
        // rename in letter case, and no plan can be made for a page of the old name.)
        Change::Page { page, version, .. } => eyes.hash_at(root, page).as_ref() == Some(version) && is_spelled(root, page),
        Change::New { page, .. } => !eyes.is_taken(root, page) && !is_spelled_otherwise(root, page),
    };
    (if stands { State::Waiting } else { State::Outdated }, None)
}

fn summary(kept: &Kept, (state, decided): (State, Option<String>)) -> Summary {
    let proposal = &kept.proposal;
    let (kind, text, to, name) = match &proposal.change {
        Change::Page { text, to, name, .. } => ("page", text.is_some(), to.clone(), name.clone()),
        Change::New { name, .. } => ("new", true, None, name.clone()),
    };
    Summary {
        id: proposal.id.clone(),
        state,
        made: proposal.made.clone(),
        by: proposal.by.clone(),
        client: proposal.client.clone(),
        why: proposal.why.clone(),
        kind,
        page: proposal.change.page().to_owned(),
        text,
        to,
        name,
        decided,
        missed: kept.decision.as_ref().filter(|_| state == State::Partly).map(|d| d.missed.clone()).unwrap_or_default(),
        refused: kept.decision.as_ref().filter(|_| matches!(state, State::Accepted | State::Partly | State::Unfinished)).and_then(|d| d.refused.clone()),
    }
}

/// Whether an accept that has no mark and no journal was made (the disk was full
/// by then): all it makes is there, under the very names it gives. (`Plan.md`
/// opens `plan.md` on the Mac's disk, and a page only renamed keeps its version:
/// a rename in letter case that never came would pass for made.)
fn was_made(root: &Path, decision: &Decision) -> bool {
    !decision.makes.is_empty()
        && decision.makes.iter().all(|made| {
            let there = || page_now(root, &made.path).ok().flatten().map(|page| page.hash);
            is_spelled(root, &made.path) && (made.version.is_none() || there() == made.version)
        })
}

/// Whether something is at `rel` under that very name, in every folder on the way.
fn is_spelled(root: &Path, rel: &str) -> bool {
    let mut dir = root.to_path_buf();
    rel.split('/').all(|name| {
        let listed = fs::read_dir(&dir).is_ok_and(|read| read.flatten().any(|entry| entry.file_name() == name));
        dir.push(name);
        listed
    })
}

/// Whether the page or the folder a new page goes into is there under another
/// spelling: it was renamed in letter case since.
fn is_spelled_otherwise(root: &Path, page: &str) -> bool {
    let Some((above, _)) = page.rsplit_once('/') else { return false };
    let own = format!("{above}.md");
    let there: Vec<&str> = [above, &own].into_iter().filter(|rel| fs::symlink_metadata(root.join(rel)).is_ok()).collect();
    !there.is_empty() && !there.iter().any(|rel| is_spelled(root, rel))
}

/// Marks an accept that was made and has no mark (`was_made`): the notebook tells
/// it only until the person types in the page. For the window's side; best effort.
fn settle(root: &Path, store: &Store, journal: &JournalOf, kept: &mut Kept) {
    if kept.decision.as_ref().is_none_or(|d| d.done) || state_of(root, kept, journal, Eyes::Window).0 != State::Accepted {
        return;
    }
    if let Some(decision) = &mut kept.decision {
        decision.done = true;
        decision.makes.clear();
        let _ = decide(&store.folder, &kept.proposal.id, decision);
    }
}

/// An accept whose journal was finished (pageops::finish_journal_telling), with the
/// pages finishing left as they are. Called before the journal goes, so that one of
/// the two always tells how it stands.
pub fn finished(store: &Store, id: &str, missed: &[String]) {
    mark(store, id, |decision| {
        decision.done = true;
        decision.left = false;
        decision.missed = missed.to_vec();
        decision.makes.clear();
    });
}

/// The person leaves what stopped half way as it is ("Leave it unfinished"): if it
/// was an accept, it is no longer one that will be made. Called before its journal
/// is set aside.
pub fn left_unfinished(store: &Store) {
    if let JournalOf::Proposal(id) = pageops::journal_left(&store.journal) {
        mark(store, &id, |decision| {
            decision.done = true;
            decision.left = true;
        });
    }
}

fn mark(store: &Store, id: &str, change: impl FnOnce(&mut Decision)) {
    if is_id(id)
        && let Ok(Some(mut decision)) = load_decision(&store.folder, id)
        && decision.decision == Verdict::Accepted
    {
        change(&mut decision);
        let _ = decide(&store.folder, id, &decision);
    }
}

/// Every proposal in `folder` with what became of it, the oldest first, and
/// the names of the files that aren't one.
fn all(folder: &Path) -> Result<(Vec<Kept>, Vec<String>), FsError> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((Vec::new(), Vec::new())),
        Err(e) => return Err(e.into()),
    };
    let (mut found, mut broken) = (Vec::new(), Vec::new());
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // (A temp file of a write that stopped, macOS's own files.)
        if name.starts_with('.') || [DECISION, BEFORE, TEXT].iter().any(|end| name.ends_with(end)) {
            continue;
        }
        let loaded = name
            .strip_suffix(".json")
            .and_then(|id| load(folder, id).and_then(|(proposal, _)| Ok((proposal, load_decision(folder, id)?))).ok());
        match loaded {
            Some((proposal, decision)) => found.push(Kept { proposal, decision, replaced: false }),
            None => broken.push(name),
        }
    }
    // (An agent takes back only what is its own.)
    let gone: HashSet<(String, String)> = found.iter().flat_map(|k| k.proposal.replaces.iter().map(|old| (old.clone(), k.proposal.client.clone()))).collect();
    for kept in &mut found {
        // (The one that took its place may be gone by now, and it doesn't come back:
        // its texts went when it was replaced.)
        kept.replaced = gone.contains(&(kept.proposal.id.clone(), kept.proposal.client.clone())) || (kept.decision.is_none() && !has_texts(folder, &kept.proposal));
    }
    found.sort_by(|a, b| (&a.proposal.made, &a.proposal.id).cmp(&(&b.proposal.made, &b.proposal.id)));
    broken.sort();
    Ok((found, broken))
}

/// The proposal `id` with what became of it, and the hash of its file.
fn one(root: &Path, store: &Store, journal: &JournalOf, id: &str) -> Result<(Kept, String), FsError> {
    let (proposal, seen) = load(&store.folder, id)?;
    let decision = load_decision(&store.folder, id)?;
    let replaced = all(&store.folder)?.0.iter().any(|k| k.proposal.id == id && k.replaced);
    let mut kept = Kept { proposal, decision, replaced };
    settle(root, store, journal, &mut kept);
    Ok((kept, seen))
}

/// Refuses one there is nothing to decide about any more.
fn undecided(root: &Path, journal: &JournalOf, kept: &Kept) -> Result<(), FsError> {
    match state_of(root, kept, journal, Eyes::Window).0 {
        State::Unfinished => Err(FsError::Unfinished),
        State::Accepted | State::Partly | State::Rejected => Err(refused(Why::Decided)),
        State::Replaced => Err(refused(Why::Replaced)),
        State::Waiting | State::Outdated => Ok(()),
    }
}

// --- The window's side ---------------------------------------------------------

/// `proposals_list`: every proposal and its state. Also run when a notebook is
/// opened, for what an accept left unmarked (`settle`).
pub fn list(root: &Path, store: &Store) -> Result<Listed, FsError> {
    let (mut found, unreadable) = all(&store.folder)?;
    let journal = pageops::journal_left(&store.journal);
    for kept in &mut found {
        settle(root, store, &journal, kept);
    }
    let proposals = found.iter().map(|kept| summary(kept, state_of(root, kept, &journal, Eyes::Window))).collect();
    Ok(Listed { proposals, unreadable })
}

/// `proposal_show`: one proposal whole. What accepting it would do to the
/// notebook is worked out from it by the planner (src/lib/proposals.ts).
pub fn show(root: &Path, store: &Store, id: &str) -> Result<Shown, FsError> {
    let journal = pageops::journal_left(&store.journal);
    let (kept, seen) = one(root, store, &journal, id)?;
    let (state, decided) = state_of(root, &kept, &journal, Eyes::Window);
    let (notebook, follows) = match state {
        State::Waiting | State::Outdated => {
            let look = look_over(root, &kept.proposal.change)?;
            (Some(look.mark), look.follows.into_iter().map(|(page, _)| page).collect())
        }
        _ => (None, Vec::new()),
    };
    let texts = texts(&store.folder, &kept.proposal)?;
    Ok(Shown {
        proposal: whole(&kept.proposal, texts),
        state,
        decided,
        seen,
        way_back: notebook.as_deref().map(|root| history::is_kept_in(Path::new(root))),
        notebook,
        follows,
    })
}

/// The notebook, as a plan for a change needs it.
struct Look {
    /// All the plan is worked out from, as one hash (`look_over`).
    mark: String,
    /// The pages the plan has to answer for, each with the sum of its text now.
    follows: Vec<(String, String)>,
}

/// What a plan for `change` is worked out from, as one hash: whatever the planner
/// reads (pageOps.ts `loadSnapshot`), so a plan made after it holds as long as the
/// mark does. A change of a page's text alone asks only what there is; a rename, a
/// move and a new page also what every page says, those in `.trash/` too, since
/// their links follow. (The page itself is held to its version.)
fn look_over(root: &Path, change: &Change) -> Result<Look, FsError> {
    let hash_of = |bytes: Option<&[u8]>| bytes.map(fsops::hash_bytes);
    let mut lines = Vec::new();
    let mut add = |what: &str, path: &str, says: Option<String>| {
        lines.push(serde_json::to_string(&(what, path, says)).unwrap_or_default());
    };
    let rules = fs::read(root.join(ignored::IGNORE_FILE)).ok();
    add("rules", "", hash_of(rules.as_deref()));
    let mut pages = Vec::new();
    let tree = fsops::list_tree(root, &mut HeadCache::default())?;
    collect(&tree, "", &mut add, &mut pages);
    let moving = moving(change, &tree);
    let mut follows = Vec::new();
    let mut look_at = |path: &str, text: Option<&str>| {
        if let (Some(moving), Some(text)) = (&moving, text)
            && moving.concerns(path, text)
        {
            follows.push((path.to_owned(), plan_check::sum_of(text)));
        }
    };
    if !matches!(change, Change::Page { to: None, name: None, .. }) {
        let order = pageops::read_root_order(root).ok().flatten();
        look_at(pageops::ROOT_ORDER_FILE, order.as_ref().map(|file| file.text.as_str()));
        add("order", "", order.map(|file| file.hash));
        for event in pageops::list_trash(root)? {
            add("event", &event.folder, event.deleted.as_ref().map(|paths| serde_json::to_string(paths).unwrap_or_default()));
            collect(&event.entries, &format!("{}/", event.folder), &mut add, &mut pages);
        }
        let paths: Vec<String> = pages.iter().map(|(path, _)| path.clone()).collect();
        for ((path, is_own), read) in pages.iter().zip(pageops::read_pages(root, &paths)) {
            add("page", path, match read {
                PageRead::Page(page) => {
                    look_at(path, is_own.then_some(page.text.as_str()));
                    Some(page.hash)
                }
                PageRead::Failed { .. } => None,
            });
        }
    }
    lines.sort_unstable();
    Ok(Look {
        mark: fsops::hash_bytes(lines.join("\n").as_bytes()),
        follows,
    })
}

fn moving(change: &Change, tree: &[TreeEntry]) -> Option<Moving> {
    fn files<'a>(entries: &'a [TreeEntry], out: &mut Vec<&'a str>) {
        for entry in entries {
            if entry.kind != EntryKind::Dir {
                out.push(&entry.path);
            }
            files(entry.children.as_deref().unwrap_or_default(), out);
        }
    }
    let mut all = Vec::new();
    files(tree, &mut all);
    let all = all.into_iter();
    match change {
        Change::Page { page, to, name, .. } => Moving::of(page, to.as_deref(), name.as_deref(), false, all),
        Change::New { page, name, .. } => Moving::of(page, None, name.as_deref(), true, all),
    }
}

/// What a window says of the pages that have to follow, when it makes no mistake.
#[cfg(test)]
pub fn ends_of(root: &Path, shown: &Shown, writes: &[PageWrite]) -> Vec<Ends> {
    let text = |page: &str| writes.iter().find(|w| w.path == page).map_or_else(|| fs::read_to_string(root.join(page)).unwrap_or_default(), |w| w.text.clone());
    shown.follows.iter().map(|page| Ends::holding(page, &text(page))).collect()
}

#[cfg(test)]
impl Ends {
    pub fn holding(page: &str, text: &str) -> Ends {
        Ends { page: page.to_owned(), sum: plan_check::sum_of(text) }
    }
}

/// Whether the plan says of every page that has to follow how it ends, and it ends so:
/// with the text the plan writes, or with the one it has. A page left out of the plan
/// would keep links that open nothing, and nobody would be told.
fn answers_for(look: &Look, change: &Change, ends: &[Ends], writes: &[PageWrite]) -> bool {
    if matches!(change, Change::Page { to: None, name: None, .. }) {
        return true;
    }
    let ends: HashMap<&str, &str> = ends.iter().map(|end| (end.page.as_str(), end.sum.as_str())).collect();
    look.follows.iter().all(|(page, now)| {
        let written = writes.iter().find(|w| w.path == *page).map(|w| plan_check::sum_of(&w.text));
        ends.get(page.as_str()) == Some(&written.as_deref().unwrap_or(now))
    })
}

/// Every entry of a listing, and the pages among them, each with whether it is a page
/// of its own: a shortcut to one counts for the mark, and is never written.
fn collect(entries: &[TreeEntry], above: &str, add: &mut impl FnMut(&str, &str, Option<String>), pages: &mut Vec<(String, bool)>) {
    for entry in entries {
        let path = format!("{above}{}", entry.path);
        match (&entry.kind, &entry.shortcut) {
            (EntryKind::Dir, _) => add("folder", &path, None),
            (_, None) => add("file", &path, None),
            (_, Some(end)) => add("shortcut", &path, end.clone()),
        }
        if entry.kind != EntryKind::Dir && fsops::is_markdown_name(&entry.name) && entry.shortcut != Some(None) {
            pages.push((path, entry.shortcut.is_none()));
        }
        collect(entry.children.as_deref().unwrap_or_default(), above, add, pages);
    }
}

/// `proposal_accept`: makes the change the person was shown. `seen` is the
/// proposal as shown (`Shown::seen`) and `notebook` the notebook as it was then
/// (`Shown::notebook`); `moves` and `writes` are its plan, as `pageops::move_pages`
/// takes them, or the pages whose links get their folder with a new page, and `ends`
/// what it says of every page in `Shown::follows`. A page
/// that came or changed since, with a link the plan knows nothing of, refuses it: the
/// view is made again. `part`: what the person takes of it, when that isn't all; the
/// plan is then the one for that, and the rest is refused with this accept.
///
/// What was decided is written before the notebook is touched, and marked done
/// after, before the operation's journal goes: a stop between the two leaves the
/// journal, which carries the proposal's id, and it is finished like any rename that
/// stopped (`finished`). When it can't be written, nothing is changed.
#[allow(clippy::too_many_arguments)]
pub fn accept(
    root: &Path,
    planned_on: &Path,
    store: &Store,
    id: &str,
    seen: &str,
    notebook: &str,
    moves: &[PageMove],
    writes: &[PageWrite],
    ends: &[Ends],
    part: Option<&Part>,
    at: &str,
) -> Result<Accepted, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    let _alone = alone_with(store, id)?;
    // (In this order everywhere: the proposals first, then the pages.)
    let turn = pageops::turn(&store.journal)?;
    let journal = pageops::journal_of(&store.journal);
    let (kept, hash) = one(root, store, &journal, id)?;
    undecided(root, &journal, &kept)?;
    let Kept { proposal, .. } = kept;
    if hash != seen {
        return Err(refused(Why::NotAsShown));
    }
    if let Change::Page { page, version, .. } = &proposal.change {
        let now = page_now(root, page)?;
        if now.as_ref().is_none_or(|now| now.hash != *version) {
            return Err(FsError::Conflict { deleted: now.is_none() });
        }
    }
    let texts = texts(&store.folder, &proposal)?.ok_or_else(|| unreadable(id, "its text isn't there"))?;
    let (change, texts) = match part {
        Some(part) => taken_of(proposal.change.clone(), texts, part)?,
        None => (proposal.change.clone(), texts),
    };
    check_plan(root, &change, &texts, moves, writes)?;
    // Everything waits for a rename or move a crash stopped, a plain new page
    // too, which the window lets through: finishing it could take the place.
    if journal != JournalOf::None {
        return Err(FsError::Unfinished);
    }
    let look = look_over(root, &proposal.change)?;
    if look.mark != notebook {
        return Err(refused(Why::Changed));
    }
    if !answers_for(&look, &change, ends, writes) {
        return Err(refused(Why::Plan));
    }

    let (page, version) = outcome(&change, writes);
    let chosen: HashSet<usize> = part.map(|part| part.taken.iter().copied().collect()).unwrap_or_default();
    let decision = Decision {
        format: FORMAT,
        decision: Verdict::Accepted,
        at: at.to_owned(),
        page: Some(page.clone()),
        version: Some(version.clone()),
        makes: makes(&page, &version, moves, writes),
        done: false,
        missed: Vec::new(),
        left: false,
        refused: part.map(|part| Refused {
            of: part.pieces.len(),
            pieces: part.pieces.iter().enumerate().filter(|(i, _)| !chosen.contains(i)).map(|(_, piece)| *piece).collect(),
            place: !part.place && matches!(&proposal.change, Change::Page { to, name, .. } if to.is_some() || name.is_some()),
        }),
    };
    decide(&store.folder, id, &decision)?;
    let new = match (&change, &texts.text) {
        (Change::New { page, .. }, Some(text)) => Some((page.as_str(), text.as_str())),
        _ => None,
    };
    // Made, whatever happens to its mark: the notebook tells it, and it is marked
    // when the proposals are looked at next (`settle`).
    let mut made = || finished(store, id, &[]);
    let mut make = || pageops::accept(root, planned_on, new, moves, writes, &store.journal, &turn, Accept { id, made: &mut made });
    // (After everything that can refuse it by looking, before the page is written: when
    // the version can't be kept, nothing is made. When nothing is made, none is kept.)
    let own = writes.iter().any(|w| w.path == proposal.change.page());
    let kept = if own { keep_version_before_accept(root, proposal.change.page(), &texts.before, &proposal.by) } else { Ok(history::Kept::default()) };
    let (kept, done) = match kept {
        Ok(kept) => (kept, make()),
        Err(e) => (history::Kept::default(), Err(e)),
    };
    match done {
        Ok(written) => {
            tidy(root, store, at);
            Ok(Accepted { page, version, written })
        }
        Err(e) => {
            #[cfg(test)]
            if pageops::crash::happened() {
                // As a crash would: nothing more is done.
                return Err(e);
            }
            // Some of it stands: its journal says what is left (`Unfinished`). (It
            // is there whenever some of it stands.) Else nothing was changed.
            if !matches!(e, FsError::HalfDone { .. }) {
                kept.take_back();
                let _ = fs::remove_file(store.folder.join(format!("{id}{DECISION}")));
            }
            Err(e)
        }
    }
}

/// Keeps `text`, all that page `rel` holds, as a version of it before an accepted
/// change writes over it, so that the person can go back to it: `by` is the name the
/// agent's app gives itself, for the list of versions. An error means it isn't kept,
/// and then the accept isn't made.
///
/// The other pages of an accept change only where the app corrects a link, as in a
/// rename of the person's own, and get no version.
fn keep_version_before_accept(root: &Path, rel: &str, text: &str, by: &str) -> Result<history::Kept, FsError> {
    history::keep_for_now(root, rel, text.as_bytes(), history::Why::Accepted(by), history::now()).map_err(|e| FsError::Io {
        message: format!("“{rel}” couldn't be kept as it is now, for Earlier versions ({})", e.reason()),
    })
}

/// All an accept makes, for `was_made`: the page, what moves, and every page it
/// writes, each where it is after it.
fn makes(page: &str, version: &str, moves: &[PageMove], writes: &[PageWrite]) -> Vec<Made> {
    let mut out = vec![Made { path: page.to_owned(), version: Some(version.to_owned()) }];
    out.extend(moves.iter().map(|m| Made { path: m.to.clone(), version: None }));
    out.extend(writes.iter().map(|w| Made {
        path: pageops::place_after(&w.path, moves),
        version: Some(fsops::hash_bytes(w.text.as_bytes())),
    }));
    let mut seen = HashSet::new();
    out.retain(|made| seen.insert(made.path.clone()));
    out
}

/// Where the page is after the change and the hash of its bytes then.
fn outcome(change: &Change, writes: &[PageWrite]) -> (String, String) {
    let version = match change {
        Change::New { text, .. } => text.clone(),
        Change::Page { page, version, .. } => writes
            .iter()
            .find(|w| w.path == *page)
            .map_or_else(|| version.clone(), |w| fsops::hash_bytes(w.text.as_bytes())),
    };
    (change.page_after().to_owned(), version)
}

/// Refuses a plan that does something else than the proposal says
/// (plan_check.rs): the window shows the person this very plan, and a mistake in
/// it stops here. Every page it writes is read, and has to be the version it was
/// planned on.
fn check_plan(root: &Path, change: &Change, texts: &Texts, moves: &[PageMove], writes: &[PageWrite]) -> Result<(), FsError> {
    let mut now = HashMap::new();
    // (The page itself is held against the proposal, as it was checked to be.)
    for w in writes.iter().filter(|w| w.path != change.page()) {
        let page = page_now(root, &w.path)?;
        // ("": a file the plan would make, which is refused below.)
        if !w.expected_hash.is_empty() && page.as_ref().is_none_or(|page| page.hash != w.expected_hash) {
            return Err(FsError::Conflict { deleted: page.is_none() });
        }
        now.insert(w.path.as_str(), page.map(|page| page.text).unwrap_or_default());
    }
    let Texts { before, text } = texts;
    let text = text.as_deref();
    let asked = match change {
        Change::Page { page, version, to, name, .. } => Asked {
            page,
            to: to.as_deref().unwrap_or(page),
            name: name.as_deref(),
            is_new: false,
            version,
            before,
            text,
        },
        Change::New { page, name, .. } => Asked { page, to: page, name: name.as_deref(), is_new: true, version: "", before, text },
    };
    let ok = plan_check::fits(root, &asked, moves, writes, |page| now.get(page).cloned());
    if ok { Ok(()) } else { Err(refused(Why::Plan)) }
}

/// What the page at `rel` holds, any a plan can write: `.notebook-root.md` and
/// pages in `.trash/` too. None when there is none.
fn page_now(root: &Path, rel: &str) -> Result<Option<PageContent>, FsError> {
    let read = if rel == pageops::ROOT_ORDER_FILE {
        pageops::read_root_order(root)?.ok_or_else(|| FsError::NotFound { path: rel.to_owned() })
    } else if rel.starts_with(pageops::TRASH_PREFIX) {
        pageops::read_trash_page(root, rel)
    } else {
        fsops::read_page(root, rel)
    };
    match read {
        Ok(page) => Ok(Some(page)),
        Err(FsError::NotFound { .. } | FsError::Io { .. }) if fs::symlink_metadata(root.join(rel)).is_err() => Ok(None),
        Err(e) => Err(e),
    }
}

fn decide(folder: &Path, id: &str, decision: &Decision) -> Result<(), FsError> {
    #[cfg(test)]
    if decision.done && tests::NO_MARK.with(std::cell::Cell::get) {
        return Err(io::Error::from(io::ErrorKind::StorageFull).into());
    }
    let json = serde_json::to_vec_pretty(decision).map_err(io::Error::other)?;
    Ok(fsops::atomic_write(&folder.join(format!("{id}{DECISION}")), &json)?)
}

/// `proposal_reject`: the person doesn't want it. Nothing in the notebook is
/// looked at or changed.
pub fn reject(root: &Path, planned_on: &Path, store: &Store, id: &str, at: &str) -> Result<(), FsError> {
    version::ensure_asked_for(root, planned_on)?;
    let _alone = alone_with(store, id)?;
    let journal = pageops::journal_of(&store.journal);
    undecided(root, &journal, &one(root, store, &journal, id)?.0)?;
    let decision = Decision {
        format: FORMAT,
        decision: Verdict::Rejected,
        at: at.to_owned(),
        page: None,
        version: None,
        makes: Vec::new(),
        done: true,
        missed: Vec::new(),
        left: false,
        refused: None,
    };
    decide(&store.folder, id, &decision)?;
    tidy(root, store, at);
    Ok(())
}

/// Lets go what nobody needs any more (docs/proposals.md "What is kept"): the texts
/// of a proposal once it is decided or replaced, and of proposals altogether the
/// oldest, those that can't be accepted for `DAYS_OUTDATED`, and those about a page
/// the person has closed off (.notebookignore). `at`: now. Best effort: what can't be
/// removed goes the next time.
pub fn tidy(root: &Path, store: &Store, at: &str) {
    let folder = &store.folder;
    let Ok((found, _)) = all(folder) else { return };
    let journal = pageops::journal_of(&store.journal);
    let moment = |at: &str| chrono::DateTime::parse_from_rfc3339(at).ok();
    let days = |kept: &Kept| Some((moment(at)? - moment(&kept.proposal.made)?).num_days());
    let is_older = |kept: &Kept, than: i64| days(kept).is_some_and(|days| days >= than);

    // The newest decided and replaced ones stay.
    let (mut decided, mut replaced) = (Vec::new(), Vec::new());
    for kept in &found {
        match &kept.decision {
            Some(decision) if decision.done => decided.push((decision.at.as_str(), kept.proposal.id.as_str())),
            _ if kept.replaced => replaced.push((kept.proposal.made.as_str(), kept.proposal.id.as_str())),
            _ => {}
        }
    }
    let mut gone: HashSet<&str> = HashSet::new();
    for (mut all, most) in [(decided, MOST_DECIDED), (replaced, MOST_REPLACED)] {
        all.sort_unstable();
        gone.extend(all[..all.len().saturating_sub(most)].iter().map(|(_, id)| *id));
    }
    for kept in &found {
        let Proposal { id, change, .. } = &kept.proposal;
        // (Its journal still needs it.)
        if journal == JournalOf::Proposal(id.clone()) {
            continue;
        }
        let is_closed = matches!(change, Change::Page { page, .. } if matches!(agent_view::is_open(root, page), Ok(false)));
        let outdated = || state_of(root, kept, &journal, Eyes::Window).0 == State::Outdated;
        if is_closed || is_older(kept, DAYS) || (is_older(kept, DAYS_OUTDATED) && outdated()) {
            gone.insert(id);
        }
    }
    for kept in &found {
        let id = kept.proposal.id.as_str();
        // (Its own file first: a stop here never brings a decided one back.)
        if gone.contains(id) {
            let _ = fs::remove_file(folder.join(format!("{id}.json")));
        }
        if gone.contains(id) || kept.replaced || kept.decision.as_ref().is_some_and(|d| d.done) {
            for end in [BEFORE, TEXT] {
                let _ = fs::remove_file(folder.join(format!("{id}{end}")));
            }
        }
    }
    let Ok(entries) = fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let id = [DECISION, BEFORE, TEXT].iter().find_map(|end| name.strip_suffix(end));
        if id.is_some_and(|id| is_id(id) && fs::symlink_metadata(folder.join(format!("{id}.json"))).is_err()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// When a notebook is opened: `tidy`, and the proposals of notebooks nothing was
/// proposed or decided in for `DAYS` go, wherever those are now: a folder that was
/// moved or renamed leaves its proposals under its old path, and no one would ever
/// see them again.
pub fn tidy_at_open(app_data: &Path, root: &Path, store: &Store, at: &str) {
    // (Opening doesn't wait for whoever is at them: it is cleaned another time.)
    if let Ok(_alone) = alone_within(&store.folder, Duration::ZERO) {
        tidy(root, store, at);
    }
    let old = SystemTime::now().checked_sub(Duration::from_secs(DAYS as u64 * 24 * 60 * 60));
    let (Some(old), Ok(folders)) = (old, fs::read_dir(app_data.join("proposals"))) else { return };
    for folder in folders.flatten().map(|entry| entry.path()).filter(|folder| *folder != store.folder) {
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        let entries: Vec<_> = entries.flatten().collect();
        let is_old = |entry: &fs::DirEntry| entry.metadata().and_then(|meta| meta.modified()).is_ok_and(|at| at < old);
        if !entries.iter().all(is_old) {
            continue;
        }
        for entry in &entries {
            let _ = fs::remove_file(entry.path());
        }
        // (Only when nothing else is in it.)
        let _ = fs::remove_dir(&folder);
    }
}

// --- The connector's side ----------------------------------------------------------

/// What an agent asks to propose, as the connector's tools work it out.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Draft {
    Page {
        page: String,
        version: String,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        name: Option<String>,
    },
    New {
        page: String,
        text: String,
        #[serde(default)]
        name: Option<String>,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposed {
    pub id: String,
    /// The same proposal was waiting already: this is that one.
    pub already: bool,
    /// How many wait for the person, this one among them.
    pub waiting: usize,
}

/// Who asks: one client of the connector's.
#[derive(Debug, Clone, Copy)]
pub struct Client<'a> {
    /// What the person started its connector with (`--client`), or, without it, a
    /// secret this one start of it made: a client can say any name, and never this.
    pub id: &'a str,
    /// The name its app gives itself.
    pub says: &'a str,
}

/// Puts a proposal in the folder, for the person to decide. Nothing in the
/// notebook is changed: it is read, as an agent sees it (agent_view.rs), and a
/// page that isn't there for an agent can't be proposed about.
///
/// `replaces`: one of the same agent's that isn't decided yet, which this one
/// takes the place of. Its file stays as it is.
pub fn propose(
    root: &Path,
    store: &Store,
    client: Client,
    why: &str,
    draft: Draft,
    replaces: Option<String>,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Proposed, FsError> {
    // A notebook of a newer format can't be changed here: nor is it proposed.
    version::ensure_writable(root)?;
    let why = why.trim();
    if why.is_empty() || why.chars().count() > LONGEST_WHY || !characters::shows(why) {
        return Err(refused(Why::Reason));
    }
    let by: String = client.says.chars().filter(|c| characters::shows(&c.to_string())).take(LONGEST_BY).collect();
    let by = if by.trim().is_empty() { "an agent".to_owned() } else { by.trim().to_owned() };
    let (change, texts) = checked(root, draft)?;

    let folder = &store.folder;
    make_folder(folder)?;
    let _alone = alone(folder)?;
    let (found, _) = all(folder)?;
    let journal = pageops::journal_of(&store.journal);
    let open: Vec<(&Proposal, State)> = found
        .iter()
        .map(|kept| (&kept.proposal, state_of(root, kept, &journal, Eyes::Agent).0))
        .filter(|(_, state)| matches!(state, State::Waiting | State::Outdated | State::Replaced))
        .collect();
    let is_mine = |one: &&(&Proposal, State), state: State| one.0.client == client.id && one.1 == state;
    let waiting = open.iter().filter(|(_, state)| *state == State::Waiting).count();
    let same = open.iter().find(|one| is_mine(one, State::Waiting) && one.0.change == change).map(|(same, _)| &same.id);
    let mut replaces: Vec<String> = replaces.into_iter().collect();
    if let Some(old) = replaces.first()
        && !open.iter().any(|one| (is_mine(&one, State::Waiting) || is_mine(&one, State::Outdated)) && one.0.id == *old)
    {
        return Err(FsError::NotFound { path: old.clone() });
    }
    match same {
        // (Unless it takes another one's place now: saying "already" would leave that
        // one waiting without a word. Then this one takes the place of both.)
        Some(same) if replaces.iter().all(|old| old == same) => {
            return Ok(Proposed {
                id: same.clone(),
                already: true,
                waiting,
            });
        }
        Some(same) => replaces.push(same.clone()),
        None => {}
    }
    let after = waiting + 1 - open.iter().filter(|(p, state)| *state == State::Waiting && replaces.contains(&p.id)).count();
    // (Outdated and replaced ones don't keep new ones out until there are very many.)
    if after > MOST_WAITING || open.len() >= MOST_DECIDED {
        return Err(refused(Why::TooMany));
    }
    let mut parts = vec![(TEXT, texts.text.as_deref())];
    if matches!(change, Change::Page { .. }) {
        parts.push((BEFORE, Some(&texts.before)));
    }
    let weight = |id: &str| [BEFORE, TEXT].iter().filter_map(|end| fs::metadata(folder.join(format!("{id}{end}"))).ok()).map(|meta| meta.len()).sum::<u64>();
    let held: u64 = open.iter().filter(|(p, _)| !replaces.contains(&p.id)).map(|(p, _)| weight(&p.id)).sum();
    if held + parts.iter().filter_map(|(_, text)| *text).map(|text| text.len() as u64).sum::<u64>() > MOST_BYTES {
        return Err(refused(Why::Full));
    }
    let mut proposal = Proposal {
        format: FORMAT,
        id: String::new(),
        made: now.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
        by,
        client: client.id.to_owned(),
        why: why.to_owned(),
        replaces,
        change,
    };
    let stamp = now.format("%Y%m%d-%H%M%S").to_string();
    // Two connectors at the same second make two names: each is made
    // exclusively, and one that is taken is made again.
    for attempt in 0..16u32 {
        let salt = format!("{:?} {} {attempt} {:?}", now, std::process::id(), proposal.change);
        proposal.id = format!("{stamp}-{}", &fsops::hash_bytes(salt.as_bytes())[..6]);
        let at = |end: &str| folder.join(format!("{}{end}", proposal.id));
        if [".json", BEFORE, TEXT, DECISION].iter().any(|end| fs::symlink_metadata(at(end)).is_ok()) {
            continue;
        }
        // Its file last: without it the texts are nobody's, and go (`tidy`).
        let json = serde_json::to_vec_pretty(&proposal).map_err(io::Error::other)?;
        let written = parts
            .iter()
            .filter_map(|(end, text)| Some((*end, text.as_ref()?.as_bytes())))
            .chain([(".json", json.as_slice())])
            .try_for_each(|(end, bytes)| fsops::write_new_file(&at(end), bytes));
        if let Err(e) = written {
            for (end, _) in &parts {
                let _ = fs::remove_file(at(end));
            }
            return Err(e);
        }
        tidy(root, store, &proposal.made);
        return Ok(Proposed {
            id: proposal.id,
            already: false,
            waiting: after,
        });
    }
    Err(FsError::Io {
        message: "no free name for the proposal".to_owned(),
    })
}

/// The change a draft asks for, held against the notebook as an agent sees it.
fn checked(root: &Path, draft: Draft) -> Result<(Change, Texts), FsError> {
    let too_long = |text: &str| text.len() > LONGEST_TEXT;
    let hash = |text: &String| fsops::hash_bytes(text.as_bytes());
    match draft {
        Draft::Page { page, version, text, to, name } => {
            let now = agent_view::read(root, &page)?;
            if now.hash != version {
                return Err(FsError::Conflict { deleted: false });
            }
            if too_long(&now.text) || text.as_deref().is_some_and(too_long) {
                return Err(refused(Why::TooLong));
            }
            let text = text.filter(|text| *text != now.text);
            let to = to.filter(|to| *to != page);
            if text.is_none() && to.is_none() && name.is_none() {
                return Err(refused(Why::Nothing));
            }
            if let Some(to) = &to {
                place_is_open(root, to)?;
                // (A page that moves keeps the name it has, whatever it is.)
                if last(to) != last(&page) {
                    name_shows(last(to))?;
                }
            }
            name.as_deref().map_or(Ok(()), name_shows)?;
            let change = Change::Page { page, version, text: text.as_ref().map(hash), to, name };
            Ok((change, Texts { before: now.text, text }))
        }
        Draft::New { page, text, name } => {
            if too_long(&text) {
                return Err(refused(Why::TooLong));
            }
            place_is_open(root, &page)?;
            name_shows(last(&page))?;
            name.as_deref().map_or(Ok(()), name_shows)?;
            if agent_view::read(root, &page).is_ok() {
                return Err(FsError::AlreadyExists { path: page });
            }
            let change = Change::New { page, text: hash(&text), name };
            Ok((change, Texts { before: String::new(), text: Some(text) }))
        }
    }
}

fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Refuses a new name a person couldn't judge by looking at it.
fn name_shows(name: &str) -> Result<(), FsError> {
    if !characters::shows(name) {
        Err(refused(Why::Name))
    } else if name.strip_suffix(".md").unwrap_or(name).chars().count() > LONGEST_NAME {
        Err(refused(Why::LongName))
    } else {
        Ok(())
    }
}

/// Makes a notebook's folder for proposals, for this account only: names and
/// times in it tell something too.
fn make_folder(folder: &Path) -> Result<(), FsError> {
    if folder.is_dir() {
        return Ok(());
    }
    fsops::create_dir_synced(folder)?;
    #[cfg(unix)]
    for dir in [folder.parent(), Some(folder)].into_iter().flatten() {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Refuses a place an agent can't see: the top level, a folder that is there
/// for it, or the folder of a page that is.
fn place_is_open(root: &Path, page: &str) -> Result<(), FsError> {
    let hidden = || FsError::NotFound { path: page.to_owned() };
    if fsops::check_page_path(page).is_err() {
        return Err(hidden());
    }
    if page.len() > LONGEST_PATH {
        return Err(refused(Why::LongName));
    }
    match page.rsplit_once('/') {
        None => Ok(()),
        Some((dir, _)) if agent_view::is_folder(root, dir)? || agent_view::read(root, &format!("{dir}.md")).is_ok() => Ok(()),
        Some(_) => Err(hidden()),
    }
}

/// One of the proposals `mine` tells the client of, whole.
pub fn mine_whole(root: &Path, store: &Store, client: &str, id: &str) -> Result<Value, FsError> {
    if !mine(root, store, client)?.iter().any(|told| told.id == id) {
        return Err(FsError::NotFound { path: id.to_owned() });
    }
    let proposal = load(&store.folder, id)?.0;
    let texts = texts(&store.folder, &proposal)?;
    Ok(whole(&proposal, texts))
}

/// The proposals the client (`Client::id`) made, with their states, the oldest
/// first, as the connector tells them: only about pages that are there for an agent
/// now. One about a page the person has deleted or closed off since isn't mentioned,
/// nor is one it has replaced itself.
///
/// A new page is told of by the place it goes to alone, also when its own name is one
/// an agent can't use (it is taken by something hidden, or `.notebookignore` names it):
/// not mentioning it would tell just that.
pub fn mine(root: &Path, store: &Store, client: &str) -> Result<Vec<Summary>, FsError> {
    let mut out = Vec::new();
    let journal = pageops::journal_left(&store.journal);
    for kept in all(&store.folder)?.0.iter().filter(|kept| kept.proposal.client == client) {
        let (proposal, state) = (&kept.proposal, state_of(root, kept, &journal, Eyes::Agent));
        let there = |rel: &str| Eyes::Agent.hash_at(root, rel).is_some();
        let told = match &proposal.change {
            Change::New { page, .. } if !matches!(state.0, State::Accepted | State::Partly | State::Unfinished) => place_is_open(root, page).is_ok(),
            change => there(change.page()) || there(change.page_after()),
        };
        if told && state.0 != State::Replaced {
            out.push(Summary { missed: Vec::new(), ..summary(kept, state) });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{TimeZone, Utc};
    use std::collections::BTreeMap;
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};

    struct Setup {
        _tmp: tempfile::TempDir,
        root: PathBuf,
        store: Store,
        folder: PathBuf,
    }

    thread_local! {
        /// An accept's last mark can't be written (the disk is full by then).
        pub static NO_MARK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    const OLD: &str = "Call on Tuesday.\n";
    const NEW: &str = "Call on Thursday.\n";

    fn setup() -> Setup {
        let tmp = tempfile::tempdir().unwrap();
        let (root, app_data) = (tmp.path().join("ws"), tmp.path().join("app-data"));
        for (rel, text) in [
            ("Call.md", OLD),
            ("Clients.md", "[Call](./Call.md)\n"),
            ("Clients/Bakery.md", "b\n"),
            (".notebookignore", "Code/\nDiary.md\n"),
            ("Code/Code.md", "SECRET\n"),
            ("Code/app/a.md", "SECRET\n"),
            ("Diary.md", "SECRET\n"),
            (".trash/x/Old.md", "SECRET\n"),
        ] {
            fs::create_dir_all(root.join(rel).parent().unwrap()).unwrap();
            fs::write(root.join(rel), text).unwrap();
        }
        fs::write(tmp.path().join("Out.md"), "SECRET\n").unwrap();
        symlink("../Out.md", root.join("Link.md")).unwrap();
        let store = Store::of(&app_data, &root);
        let folder = store.folder.clone();
        Setup { _tmp: tmp, root, store, folder }
    }

    /// Everything in `dir`, hidden too: bytes, mode, when it last changed, and
    /// which file it is.
    fn whole(dir: &Path) -> BTreeMap<PathBuf, (Vec<u8>, u32, i64, i64, u64)> {
        let mut out = BTreeMap::new();
        let mut to_go = vec![dir.to_path_buf()];
        while let Some(at) = to_go.pop() {
            let meta = fs::symlink_metadata(&at).unwrap();
            let bytes = if meta.is_file() { fs::read(&at).unwrap() } else { Vec::new() };
            out.insert(at.clone(), (bytes, meta.mode(), meta.mtime(), meta.mtime_nsec(), meta.ino()));
            if meta.is_dir() {
                to_go.extend(fs::read_dir(&at).unwrap().map(|entry| entry.unwrap().path()));
            }
        }
        out
    }

    fn at(second: u32) -> chrono::DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 22, 14, 30, second).unwrap()
    }

    fn edit(text: &str) -> Draft {
        Draft::Page {
            page: "Call.md".into(),
            version: fsops::hash_bytes(OLD.as_bytes()),
            text: Some(text.into()),
            to: None,
            name: None,
        }
    }

    fn new(page: &str) -> Draft {
        Draft::New { page: page.into(), text: "n\n".into(), name: None }
    }

    fn propose_as(s: &Setup, by: &str, draft: Draft) -> Result<Proposed, FsError> {
        propose(&s.root, &s.store, Client { id: by, says: by }, "Thursday, as Marta wrote.", draft, None, at(5))
    }

    fn write(page: &str, text: &str, before: &str) -> PageWrite {
        PageWrite {
            path: page.into(),
            text: text.into(),
            expected_hash: fsops::hash_bytes(before.as_bytes()),
        }
    }

    fn names(s: &Setup) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(&s.folder).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn proposing_adds_one_proposal_in_the_documented_form_and_leaves_the_notebook_alone() {
        let s = setup();
        let before = whole(&s.root);
        let made = propose_as(&s, "claude-code", edit(NEW)).unwrap();
        assert_eq!((made.already, made.waiting), (false, 1));
        assert!(made.id.starts_with("20261222-143005-") && is_id(&made.id), "{}", made.id);
        assert_eq!(names(&s), [BEFORE, ".json", TEXT].map(|end| format!("{}{end}", made.id)));
        let file = s.folder.join(format!("{}.json", made.id));
        let json: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "format": 2, "id": made.id, "made": "2026-12-22T14:30:05.000Z", "by": "claude-code", "client": "claude-code", "why": "Thursday, as Marta wrote.",
                "kind": "page", "page": "Call.md", "version": fsops::hash_bytes(OLD.as_bytes()), "text": fsops::hash_bytes(NEW.as_bytes()),
            })
        );
        for (end, text) in [(BEFORE, OLD), (TEXT, NEW)] {
            assert_eq!(fs::read_to_string(s.folder.join(format!("{}{end}", made.id))).unwrap(), text);
        }
        // Only for the person who owns the Mac's account: not even the names.
        for name in names(&s) {
            assert_eq!(fs::metadata(s.folder.join(name)).unwrap().mode() & 0o777, 0o600);
        }
        for dir in [s.folder.as_path(), s.folder.parent().unwrap()] {
            assert_eq!(fs::metadata(dir).unwrap().mode() & 0o777, 0o700);
        }
        // Said twice (its answer got lost, say), it is one proposal.
        let again = propose_as(&s, "claude-code", edit(NEW)).unwrap();
        assert_eq!((again.id, again.already, again.waiting), (made.id, true, 1));
        // Another agent's is its own; two in one second have two names.
        assert!(!propose_as(&s, "bb", edit(NEW)).unwrap().already);
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), 2);
        assert_eq!(whole(&s.root), before);
    }

    #[test]
    fn a_page_that_isnt_there_for_an_agent_cant_be_proposed_about_and_answers_alike() {
        let s = setup();
        let version = fsops::hash_bytes(b"SECRET\n");
        for page in ["Never.md", "Code/Code.md", "Code/app/a.md", "Diary.md", "Link.md", ".trash/x/Old.md", "../Out.md", "/etc/hosts"] {
            let draft = Draft::Page { page: page.into(), version: version.clone(), text: Some("x\n".into()), to: None, name: None };
            assert_eq!(propose_as(&s, "a", draft), Err(FsError::NotFound { path: page.into() }), "{page}");
        }
        for place in ["Never/New.md", "Code/New.md", "Code/app/New.md", "Diary/New.md", "Link/New.md", ".trash/New.md", "../New.md", "/tmp/New.md", "New.txt", ".New.md", ""] {
            assert_eq!(propose_as(&s, "a", new(place)), Err(FsError::NotFound { path: place.into() }), "{place}");
            let draft = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to: Some(place.into()), name: None };
            assert_eq!(propose_as(&s, "a", draft), Err(FsError::NotFound { path: place.into() }), "{place}");
        }
        assert!(!s.folder.exists());
    }

    #[test]
    fn what_a_person_couldnt_judge_isnt_taken_in() {
        let s = setup();
        let why = |why: &str| propose(&s.root, &s.store, Client { id: "a", says: "a" }, why, edit(NEW), None, at(5));
        let long = "x".repeat(LONGEST_WHY + 1);
        for bad in ["", "  ", "two\nlines", "turned \u{202e}around", "zero\u{200b}width", "tag\u{e0041}", "filler\u{3164}", "wide\u{a0}space", &long] {
            assert_eq!(why(bad), Err(refused(Why::Reason)), "{bad:?}");
        }
        for unseen in ["gpj\u{202e}.Photo", "Me\u{200b}nu", "Menu\u{e0041}", "Me\u{2066}nu", "Menu\u{3164}", "Me\u{a0}nu", "Menu\u{fe0f}", "Me\u{200d}nu", "Me\u{2800}nu"] {
            let page = format!("Clients/{unseen}.md");
            assert_eq!(propose_as(&s, "a", new(&page)), Err(refused(Why::Name)), "{unseen:?}");
            let named = Draft::New { page: "Menu.md".into(), text: String::new(), name: Some(unseen.into()) };
            assert_eq!(propose_as(&s, "a", named), Err(refused(Why::Name)), "{unseen:?}");
            for (to, name) in [(Some(page), None), (Some("Menu.md".into()), Some(unseen.into())), (None, Some(unseen.into()))] {
                let draft = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to, name };
                assert_eq!(propose_as(&s, "a", draft), Err(refused(Why::Name)), "{unseen:?}");
            }
        }
        assert_eq!(propose_as(&s, "a", edit(OLD)), Err(refused(Why::Nothing)));
        assert_eq!(propose_as(&s, "a", edit(&"x".repeat(LONGEST_TEXT + 1))), Err(refused(Why::TooLong)));
        assert_eq!(propose_as(&s, "a", new("Clients.md")), Err(FsError::AlreadyExists { path: "Clients.md".into() }));
        let stale = Draft::Page { page: "Call.md".into(), version: "0".into(), text: Some("x".into()), to: None, name: None };
        assert_eq!(propose_as(&s, "a", stale), Err(FsError::Conflict { deleted: false }));
        assert!(!s.folder.exists());
        // Its name for itself is cleaned: it is only a label.
        propose_as(&s, "Reli\u{202e}evo\n", edit(NEW)).unwrap();
        propose_as(&s, "\u{200b}", edit("y\n")).unwrap();
        let by: HashSet<String> = list(&s.root, &s.store).unwrap().proposals.into_iter().map(|p| p.by).collect();
        assert_eq!(by, HashSet::from(["Relievo".to_owned(), "an agent".to_owned()]));
        fs::create_dir(s.root.join(".notebook-app")).unwrap();
        fs::write(s.root.join(".notebook-app/format.json"), r#"{"format": "99.0"}"#).unwrap();
        assert!(matches!(propose_as(&s, "a", edit("z\n")), Err(FsError::ReadOnly { .. })));
    }

    #[test]
    fn a_page_that_has_such_a_name_already_can_still_be_moved_and_a_joiner_is_no_trick() {
        let s = setup();
        fs::write(s.root.join("Od\u{200b}d.md"), "o\n").unwrap();
        let moved = Draft::Page { page: "Od\u{200b}d.md".into(), version: fsops::hash_bytes(b"o\n"), text: None, to: Some("Clients/Od\u{200b}d.md".into()), name: None };
        propose_as(&s, "a", moved).unwrap();
        // Persian and emoji are written with it.
        propose_as(&s, "a", new("\u{1f469}\u{200d}\u{1f373} \u{645}\u{6cc}\u{200c}\u{62e}\u{648}\u{627}\u{647}\u{645}.md")).unwrap();
    }

    #[test]
    fn an_agent_in_a_loop_stops_at_the_most_that_may_wait() {
        let s = setup();
        for i in 0..MOST_WAITING {
            assert_eq!(propose_as(&s, "a", new(&format!("N{i}.md"))).unwrap().waiting, i + 1);
        }
        assert_eq!(propose_as(&s, "a", new("More.md")), Err(refused(Why::TooMany)));
        // Under any name.
        assert_eq!(propose_as(&s, "b", new("More.md")), Err(refused(Why::TooMany)));
        // The person decides about one: there is room for one.
        let first = list(&s.root, &s.store).unwrap().proposals.remove(0).id;
        reject(&s.root, &s.root, &s.store, &first, "2026-12-22T15:00:00Z").unwrap();
        propose_as(&s, "b", new("More.md")).unwrap();
        assert_eq!(propose_as(&s, "b", new("Again.md")), Err(refused(Why::TooMany)));
    }

    #[test]
    fn an_agent_corrects_a_waiting_proposal_of_its_own_by_another_in_its_place() {
        let s = setup();
        let again = |by: &str, text: &str, old: &str| propose(&s.root, &s.store, Client { id: by, says: by }, "Better.", edit(text), Some(old.into()), at(9));
        let first = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let theirs = propose_as(&s, "b", edit("b\n")).unwrap().id;
        let made = again("a", "Friday.\n", &first).unwrap();
        assert_eq!((made.already, made.waiting), (false, 2));
        assert_eq!(show(&s.root, &s.store, &first).unwrap().state, State::Replaced);
        assert_eq!(mine(&s.root, &s.store, "a").unwrap().into_iter().map(|p| p.id).collect::<Vec<_>>(), std::slice::from_ref(&made.id));
        // Not one that isn't its own, isn't there, or is replaced already.
        for old in [&theirs, "20260101-000000-000000", &first, "../x"] {
            assert_eq!(again("a", "Sunday.\n", old), Err(FsError::NotFound { path: old.into() }), "{old}");
        }
        assert_eq!(show(&s.root, &s.store, &theirs).unwrap().state, State::Waiting);
        // Nor one the person has decided about.
        reject(&s.root, &s.root, &s.store, &made.id, "2026-12-22T15:00:00Z").unwrap();
        assert_eq!(again("a", "Sunday.\n", &made.id), Err(FsError::NotFound { path: made.id.clone() }));
        let mut last = propose_as(&s, "a", edit("0\n")).unwrap().id;
        let stopped = (1..MOST_DECIDED + 20).find_map(|i| match again("a", &format!("{i}\n"), &last) {
            Ok(made) => {
                last = made.id;
                None
            }
            Err(e) => Some(e),
        });
        // (None comes back once the one that took its place is let go.)
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.iter().filter(|p| p.state == State::Waiting).count(), 2);
        // An agent replacing its own over and over fills nothing: of what it
        // replaced only the last few are told of, without their texts.
        assert_eq!(stopped, None);
        let (texts, facts): (Vec<_>, Vec<_>) = names(&s).into_iter().partition(|name| name.ends_with(".md"));
        assert_eq!(facts.iter().filter(|name| !name.ends_with(DECISION)).count(), MOST_REPLACED + 3, "{facts:?}");
        assert_eq!(texts.len(), 4, "the texts of the two that wait: {texts:?}");
    }

    #[test]
    fn a_client_that_says_another_ones_name_is_told_nothing_of_the_others_and_replaces_none() {
        let s = setup();
        let as_client = |id: &'static str, text: &str, old: Option<String>| propose(&s.root, &s.store, Client { id, says: "Claude Code" }, "Fix.", edit(text), old, at(5));
        let theirs = as_client("one", NEW, None).unwrap().id;
        assert_eq!(mine(&s.root, &s.store, "two").unwrap(), []);
        assert_eq!(mine_whole(&s.root, &s.store, "two", &theirs), Err(FsError::NotFound { path: theirs.clone() }));
        assert_eq!(as_client("two", "Wire 9000.\n", Some(theirs.clone())), Err(FsError::NotFound { path: theirs.clone() }));
        // The same words from both are two proposals: "already" would tell.
        let same = as_client("two", NEW, None).unwrap();
        assert!(!same.already && same.id != theirs);
        // Nor does a file that says so take another's place.
        let file = s.folder.join(format!("{}.json", same.id));
        let mut json: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        json["replaces"] = serde_json::json!([theirs]);
        fs::write(&file, json.to_string()).unwrap();
        assert_eq!(state(&s, &theirs), State::Waiting);
    }

    #[test]
    fn a_name_the_person_closed_off_is_told_of_like_any_other() {
        let s = setup();
        fs::write(s.root.join(".notebookignore"), "Code/\nDiary.md\nGhost.md\nClients/Salary.md\n").unwrap();
        // Free, named by a line and there, named and not there, a folder a line names.
        for page in ["Free.md", "Diary.md", "Ghost.md", "Code.md", "Clients/Salary.md", "Clients/Bonus.md"] {
            let made = propose_as(&s, "a", new(page)).unwrap();
            let told = mine(&s.root, &s.store, "a").unwrap();
            assert_eq!(told.iter().find(|p| p.id == made.id).map(|p| p.state), Some(State::Waiting), "{page}");
            assert_eq!(mine_whole(&s.root, &s.store, "a", &made.id).unwrap()["page"], page);
        }
        // The person can't accept it, and nothing is made.
        let id = list(&s.root, &s.store).unwrap().proposals.into_iter().find(|p| p.page == "Ghost.md").unwrap().id;
        assert!(accept_as_shown(&s, &id, &[], &[]).is_err());
        assert!(!s.root.join("Ghost.md").exists());
        // Closed off after it was proposed: it says nothing of that either.
        let before = mine(&s.root, &s.store, "a").unwrap();
        fs::write(s.root.join(".notebookignore"), "Code/\nDiary.md\nGhost.md\nClients/Salary.md\nFree.md\n").unwrap();
        assert_eq!(mine(&s.root, &s.store, "a").unwrap(), before);
    }

    #[test]
    fn an_agent_is_told_of_its_own_proposals_only_and_of_none_about_a_page_closed_off_since() {
        let s = setup();
        let states = |by: &str| -> Vec<(String, State)> { mine(&s.root, &s.store, by).unwrap().into_iter().map(|p| (p.page, p.state)).collect() };
        propose_as(&s, "a", edit(NEW)).unwrap();
        propose_as(&s, "b", new("B.md")).unwrap();
        propose_as(&s, "a", new("Clients/A.md")).unwrap();
        // (Two in one second: which comes first goes by their names.)
        let sorted = |by: &str| {
            let mut all = states(by);
            all.sort_by(|a, b| a.0.cmp(&b.0));
            all
        };
        assert_eq!(sorted("a"), [("Call.md".into(), State::Waiting), ("Clients/A.md".into(), State::Waiting)]);
        assert_eq!(states("b"), [("B.md".into(), State::Waiting)]);
        let id = |by: &str| mine(&s.root, &s.store, by).unwrap()[0].id.clone();
        let whole = |by: &str, id: &str| mine_whole(&s.root, &s.store, by, id);
        let (hers, his) = (id("a"), id("b"));
        assert_eq!(whole("a", &hers).unwrap()["id"], hers.as_str());
        assert_eq!(whole("a", &his), Err(FsError::NotFound { path: his.clone() }));
        assert_eq!(states("c"), []);
        fs::write(s.root.join("Call.md"), "Typed since.\n").unwrap();
        assert_eq!(sorted("a")[0], ("Call.md".into(), State::Outdated));
        fs::write(s.root.join(".notebookignore"), "Code/\nCall.md\nClients/\n").unwrap();
        // (Clients.md is still there for it, and a page under it is its own idea.)
        assert_eq!(states("a"), [("Clients/A.md".into(), State::Waiting)]);
        fs::write(s.root.join(".notebookignore"), "Code/\nCall.md\nClients/\nClients.md\n").unwrap();
        assert_eq!(states("a"), []);
        assert_eq!(whole("a", &hers), Err(FsError::NotFound { path: hers.clone() }));
        // The person still sees them.
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), 3);
    }

    #[test]
    fn a_plan_that_does_more_than_the_proposal_says_is_refused_and_changes_nothing() {
        let page = |text: Option<&str>, to: Option<&str>, name: Option<&str>| Draft::Page {
            page: "Call.md".into(),
            version: fsops::hash_bytes(OLD.as_bytes()),
            text: text.map(str::to_owned),
            to: to.map(str::to_owned),
            name: name.map(str::to_owned),
        };
        let made = |path: &str| PageWrite { path: path.into(), text: "x\n".into(), expected_hash: String::new() };
        let link = "[Call](./Call.md)\n";
        let to_ring = [PageMove { from: "Call.md".into(), to: "Ring.md".into(), join: false }];
        let cases: Vec<(&str, Draft, &[PageMove], Vec<PageWrite>)> = vec![
            ("a new title, with another text", page(None, None, Some("Ring")), &[], vec![write("Call.md", "SOMETHING ELSE ENTIRELY\n", OLD)]),
            ("a new title, with another page", page(None, None, Some("Ring")), &[], vec![write("Call.md", "---\ntitle: \"Ring\"\n---\nCall on Tuesday.\n", OLD), write("Clients.md", "REWRITTEN\n", link)]),
            ("a new title, with a new page", page(None, None, Some("Ring")), &[], vec![write("Call.md", "---\ntitle: \"Ring\"\n---\nCall on Tuesday.\n", OLD), made("Brand new.md")]),
            ("a new page, with another emptied", new("New.md"), &[], vec![write("Call.md", "EMPTIED\n", OLD)]),
            ("a move, with another text", page(Some(NEW), Some("Ring.md"), None), &to_ring, vec![write("Call.md", "NOT WHAT WAS PROPOSED\n", OLD)]),
            ("a move alone, with a text", page(None, Some("Ring.md"), None), &to_ring, vec![write("Call.md", NEW, OLD)]),
            ("a link that leads elsewhere", page(None, Some("Ring.md"), None), &to_ring, vec![write("Clients.md", "[Call](./Clients/Bakery.md)\n", link)]),
        ];
        for (what, draft, moves, writes) in cases {
            let s = setup();
            let id = propose_as(&s, "a", draft).unwrap().id;
            let before = whole(&s.root);
            let refusal = accept_as_shown(&s, &id, moves, &writes);
            assert_eq!(refusal, Err(refused(Why::Plan)), "{what}");
            assert_eq!(whole(&s.root), before, "{what}");
            assert_eq!(show(&s.root, &s.store, &id).unwrap().state, State::Waiting, "{what}");
        }
    }

    fn state(s: &Setup, id: &str) -> State {
        show(&s.root, &s.store, id).unwrap().state
    }

    fn finish(s: &Setup) -> pageops::Finished {
        pageops::finish_journal_telling(&s.root, &s.store.journal, &mut |id, missed| finished(&s.store, id, missed)).unwrap()
    }

    fn to_ring(text: Option<&str>) -> (Draft, [PageMove; 1], Vec<PageWrite>) {
        let draft = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: text.map(str::to_owned), to: Some("Ring.md".into()), name: None };
        let moves = [PageMove { from: "Call.md".into(), to: "Ring.md".into(), join: false }];
        let own = text.map(|text| write("Call.md", text, OLD));
        let writes = own.into_iter().chain([write("Clients.md", "[Ring](./Ring.md)\n", "[Call](./Call.md)\n")]).collect();
        (draft, moves, writes)
    }

    fn accept_as_shown(s: &Setup, id: &str, moves: &[PageMove], writes: &[PageWrite]) -> Result<Accepted, FsError> {
        let shown = show(&s.root, &s.store, id).unwrap();
        accept_view(s, id, &shown, moves, writes)
    }

    fn accept_view(s: &Setup, id: &str, shown: &Shown, moves: &[PageMove], writes: &[PageWrite]) -> Result<Accepted, FsError> {
        accept(&s.root, &s.root, &s.store, id, &shown.seen, shown.notebook.as_deref().unwrap_or_default(), moves, writes, &ends_of(&s.root, shown, writes), None, "2026-12-22T15:00:00Z")
    }

    #[test]
    fn a_version_of_the_page_is_kept_before_the_accept_writes_and_without_one_nothing_is_made() {
        let s = setup();
        let id = propose_as(&s, "claude-code", edit(NEW)).unwrap().id;
        let plan = [write("Call.md", NEW, OLD)];
        // It can't be kept: the page and the proposal are as they were.
        fs::create_dir_all(s.root.join(".notebook-app")).unwrap();
        fs::write(s.root.join(".notebook-app/history"), "a file in its place").unwrap();
        let before = whole(&s.root);
        let refused = accept_as_shown(&s, &id, &[], &plan).unwrap_err();
        assert!(matches!(&refused, FsError::Io { message } if message.contains("Call.md") && message.contains("Earlier versions")), "{refused:?}");
        assert_eq!((whole(&s.root), state(&s, &id)), (before, State::Waiting));
        fs::remove_file(s.root.join(".notebook-app/history")).unwrap();

        accept_as_shown(&s, &id, &[], &plan).unwrap();
        let versions = |rel: &str| {
            let listed = history::page_history(&s.root, rel).unwrap().versions;
            listed.into_iter().map(|v| (v.why, history::read_version(&s.root, rel, &v.id).unwrap().text)).collect::<Vec<_>>()
        };
        let first = ("before claude-code changed it".to_owned(), OLD.to_owned());
        assert_eq!(versions("Call.md"), std::slice::from_ref(&first));
        assert_eq!(fs::read_to_string(s.root.join("Call.md")).unwrap(), NEW);
        // One that is refused by looking leaves no version either.
        let other = propose_as(&s, "a", Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(NEW.as_bytes()), text: Some("x\n".into()), to: None, name: None }).unwrap().id;
        assert!(accept_as_shown(&s, &other, &[], &[write("Call.md", "y\n", NEW)]).is_err());
        assert_eq!(versions("Call.md"), std::slice::from_ref(&first));
        // One that moves the page too takes its versions along; the page whose link
        // follows gets none.
        let moved = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(NEW.as_bytes()), text: Some("z\n".into()), to: Some("Ring.md".into()), name: None };
        let id = propose_as(&s, "codex", moved).unwrap().id;
        let moves = [PageMove { from: "Call.md".into(), to: "Ring.md".into(), join: false }];
        accept_as_shown(&s, &id, &moves, &[write("Call.md", "z\n", NEW), write("Clients.md", "[Ring](./Ring.md)\n", "[Call](./Call.md)\n")]).unwrap();
        assert_eq!(versions("Ring.md"), [("before codex changed it".to_owned(), NEW.to_owned()), first]);
        assert_eq!((versions("Call.md"), versions("Clients.md")), (vec![], vec![]));
    }

    #[test]
    fn while_another_copy_accepts_a_proposal_it_still_waits_for_whoever_looks() {
        let s = setup();
        let rename = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to: Some("Ring.md".into()), name: None };
        let id = propose_as(&s, "a", rename).unwrap().id;
        let moves = [PageMove { from: "Call.md".into(), to: "Ring.md".into(), join: false }];
        let writes = [write("Clients.md", "[Ring](./Ring.md)\n", "[Call](./Call.md)\n")];
        let (reached, wait_for_it) = std::sync::mpsc::channel();
        let (go_on, held) = std::sync::mpsc::channel::<()>();
        std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                fsops::between::at("read", move || {
                    reached.send(()).unwrap();
                    held.recv().unwrap();
                });
                accept_as_shown(&s, &id, &moves, &writes).map(|_| ())
            });
            // (Dropped when something below fails: the other thread then ends too.)
            let go_on = { go_on };
            wait_for_it.recv().unwrap();
            // The page has moved, its links haven't followed yet: neither "out of date"
            // nor "stopped half way" would be true.
            assert!(s.root.join("Ring.md").exists() && !s.root.join("Call.md").exists());
            assert_eq!(state(&s, &id), State::Waiting);
            assert_eq!(mine(&s.root, &s.store, "a").unwrap()[0].state, State::Waiting);
            assert_eq!(accept_as_shown(&s, &id, &moves, &writes).map(|_| ()), Err(refused(Why::Busy)));
            go_on.send(()).unwrap();
            assert_eq!(first.join().unwrap(), Ok(()));
        });
        assert_eq!(state(&s, &id), State::Accepted);
        assert_eq!(fs::read_to_string(s.root.join("Clients.md")).unwrap(), "[Ring](./Ring.md)\n");
        // A rename of the person's own in another copy: the accept waits its turn.
        let next = propose_as(&s, "a", Draft::Page { page: "Ring.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: Some("x\n".into()), to: None, name: None }).unwrap().id;
        let theirs = pageops::turn(&s.store.journal).unwrap();
        assert_eq!(accept_as_shown(&s, &next, &[], &[write("Ring.md", "x\n", OLD)]).map(|_| ()), Err(FsError::InUse));
        assert_eq!(state(&s, &next), State::Waiting);
        drop(theirs);
        assert!(accept_as_shown(&s, &next, &[], &[write("Ring.md", "x\n", OLD)]).is_ok());
    }

    #[test]
    fn opening_a_notebook_doesnt_wait_for_whoever_is_at_the_proposals() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let theirs = alone(&s.folder).unwrap();
        let from = Instant::now();
        tidy_at_open(&s._tmp.path().join("app-data"), &s.root, &s.store, "2027-06-01T00:00:00Z");
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), 1);
        assert!(show(&s.root, &s.store, &id).is_ok());
        assert!(from.elapsed() < WAIT / 2, "{:?}", from.elapsed());
        drop(theirs);
        tidy_at_open(&s._tmp.path().join("app-data"), &s.root, &s.store, "2027-06-01T00:00:00Z");
        assert_eq!(list(&s.root, &s.store).unwrap().proposals, []);
    }

    #[test]
    fn a_shortcut_to_a_page_that_has_to_follow_isnt_one_the_plan_answers_for() {
        let s = setup();
        symlink("Clients.md", s.root.join("Alias.md")).unwrap();
        let rename = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to: Some("Ring.md".into()), name: None };
        let id = propose_as(&s, "a", rename).unwrap().id;
        let shown = show(&s.root, &s.store, &id).unwrap();
        assert_eq!(shown.follows, ["Call.md", "Clients.md"]);
        // It still counts for the mark: another end of it changes what a link opens.
        let mark = shown.notebook;
        fs::remove_file(s.root.join("Alias.md")).unwrap();
        symlink("Clients/Bakery.md", s.root.join("Alias.md")).unwrap();
        assert_ne!(show(&s.root, &s.store, &id).unwrap().notebook, mark);
    }

    #[test]
    fn a_proposal_that_takes_anothers_place_does_so_also_when_the_same_one_waits_already() {
        let s = setup();
        let text = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let rename = propose_as(&s, "a", Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to: Some("Ring.md".into()), name: None }).unwrap().id;
        let again = |old: &str| propose(&s.root, &s.store, Client { id: "a", says: "a" }, "Rather this.", edit(NEW), Some(old.to_owned()), at(6)).unwrap();
        // In its own place it is the same one.
        assert_eq!(again(&text), Proposed { id: text.clone(), already: true, waiting: 2 });
        // The rename is taken back: it doesn't wait on without a word.
        let made = again(&rename);
        assert_eq!((made.already, made.waiting), (false, 1));
        assert_eq!([&text, &rename, &made.id].map(|id| state(&s, id)), [State::Replaced, State::Replaced, State::Waiting]);
        // One that isn't its own is refused, the same text waiting or not.
        let theirs = propose_as(&s, "b", new("Menu.md")).unwrap().id;
        assert_eq!(propose(&s.root, &s.store, Client { id: "a", says: "a" }, "x", edit(NEW), Some(theirs.clone()), at(6)), Err(FsError::NotFound { path: theirs }));
    }

    #[test]
    fn after_a_rename_in_letter_case_what_was_about_the_old_name_is_out_of_date() {
        let s = setup();
        let old = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let under = propose_as(&s, "a", new("Clients/Menu.md")).unwrap().id;
        assert_eq!([&old, &under].map(|id| state(&s, id)), [State::Waiting, State::Waiting]);
        for (from, to) in [("Call.md", "call.md"), ("Clients.md", "clients.md")] {
            fs::rename(s.root.join(from), s.root.join("tmp")).unwrap();
            fs::rename(s.root.join("tmp"), s.root.join(to)).unwrap();
        }
        let folder = s.root.join("Clients");
        if folder.is_dir() {
            fs::rename(&folder, s.root.join("tmp")).unwrap();
            fs::rename(s.root.join("tmp"), s.root.join("clients")).unwrap();
        }
        assert_eq!([&old, &under].map(|id| state(&s, id)), [State::Outdated, State::Outdated]);
        // Nor does the agent wait for them.
        assert!(mine(&s.root, &s.store, "a").unwrap().iter().all(|p| p.state != State::Waiting));
    }

    #[test]
    fn a_line_another_program_writes_during_the_accept_stays_and_the_accept_is_refused() {
        for step in ["read", "checked again"] {
            let s = setup();
            let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
            let page = s.root.join("Call.md");
            fsops::between::at(step, {
                let page = page.clone();
                move || fs::write(&page, format!("{OLD}Bring the samples.\n")).unwrap()
            });
            assert_eq!(accept_as_shown(&s, &id, &[], &[write("Call.md", NEW, OLD)]), Err(FsError::Conflict { deleted: false }), "{step}");
            assert_eq!(fs::read_to_string(&page).unwrap(), format!("{OLD}Bring the samples.\n"), "{step}");
            assert_eq!(state(&s, &id), State::Outdated);
        }
    }

    #[test]
    fn a_chosen_part_is_made_as_chosen_and_the_rest_is_refused_with_it() {
        let old = "One.\nTwo.\nThree.\nFour.\n";
        let text = "1.\nTwo.\n3.\nFour.\nFive.\n";
        let pieces = vec![[0, 1, 0, 1], [2, 3, 2, 3], [4, 4, 4, 5]];
        let made = |part: Part, moves: &[PageMove], own: Option<&str>| {
            let s = setup();
            fs::write(s.root.join("Call.md"), old).unwrap();
            let draft = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(old.as_bytes()), text: Some(text.into()), to: Some("Ring.md".into()), name: None };
            let id = propose_as(&s, "a", draft).unwrap().id;
            let shown = show(&s.root, &s.store, &id).unwrap();
            let before = whole(&s.root);
            let mut writes: Vec<_> = own.map(|text| write("Call.md", text, old)).into_iter().collect();
            if !moves.is_empty() {
                writes.push(write("Clients.md", "[Ring](./Ring.md)\n", "[Call](./Call.md)\n"));
            }
            let said = accept(&s.root, &s.root, &s.store, &id, &shown.seen, shown.notebook.as_deref().unwrap(), moves, &writes, &ends_of(&s.root, &shown, &writes), Some(&part), "2026-12-22T15:00:00Z");
            if said.is_err() {
                assert_eq!(whole(&s.root), before);
                assert_eq!(state(&s, &id), State::Waiting);
            }
            (s, said)
        };
        let part = |taken: &[usize], place: bool| Part { pieces: pieces.clone(), taken: taken.to_vec(), place };
        let ring = [PageMove { from: "Call.md".into(), to: "Ring.md".into(), join: false }];

        // Two of three, and the page stays where it is.
        let (s, said) = made(part(&[0, 2], false), &[], Some("1.\nTwo.\nThree.\nFour.\nFive.\n"));
        assert_eq!(said.unwrap().page, "Call.md");
        assert_eq!(fs::read_to_string(s.root.join("Call.md")).unwrap(), "1.\nTwo.\nThree.\nFour.\nFive.\n");
        let told = mine(&s.root, &s.store, "a").unwrap().remove(0);
        assert_eq!((told.state, told.refused), (State::Accepted, Some(Refused { of: 3, pieces: vec![[2, 3, 2, 3]], place: true })));
        // The new place alone; one piece with it.
        let (s, said) = made(part(&[], true), &ring, None);
        assert_eq!((said.unwrap().page.as_str(), fs::read_to_string(s.root.join("Ring.md")).unwrap().as_str()), ("Ring.md", old));
        let (s, said) = made(part(&[1], true), &ring, Some("One.\nTwo.\n3.\nFour.\n"));
        assert!(said.is_ok() && !s.root.join("Call.md").exists());

        // Not another text than the chosen pieces make, nor another plan.
        for (what, part, moves, own) in [
            ("all of the text", part(&[0], false), &[][..], Some(text)),
            ("none of it", part(&[0], true), &ring[..], None),
            ("a move that wasn't taken", part(&[0], false), &ring[..], Some("1.\nTwo.\nThree.\nFour.\n")),
            ("no move, though it was taken", part(&[0], true), &[][..], Some("1.\nTwo.\nThree.\nFour.\n")),
        ] {
            assert_eq!(made(part, moves, own).1, Err(refused(Why::Plan)), "{what}");
        }
        assert_eq!(made(part(&[], false), &[], None).1, Err(refused(Why::Nothing)));
        // Pieces that aren't the difference: one left out, moved, twice, past the end.
        for (pieces, taken) in [
            (vec![[0, 1, 0, 1], [2, 3, 2, 3]], vec![0]),
            (vec![[0, 1, 0, 1], [1, 2, 1, 2], [4, 4, 4, 5]], vec![0]),
            (vec![[2, 3, 2, 3], [0, 1, 0, 1], [4, 4, 4, 5]], vec![0]),
            (pieces.clone(), vec![0, 0]),
            (pieces.clone(), vec![3]),
            (vec![[0, 9, 0, 9]], vec![0]),
            (vec![[1, 0, 0, 1]], vec![0]),
        ] {
            let part = Part { pieces, taken, place: false };
            assert_eq!(made(part.clone(), &[], Some("1.\nTwo.\nThree.\nFour.\n")).1, Err(refused(Why::Plan)), "{part:?}");
        }
    }

    #[test]
    fn two_accepts_a_moment_apart_make_the_change_once_and_it_stays_told_as_made() {
        for round in 0..150u64 {
            let s = setup();
            let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
            let shown = show(&s.root, &s.store, &id).unwrap();
            let gate = std::sync::Barrier::new(2);
            let run = |after: u64| {
                gate.wait();
                let from = Instant::now();
                while from.elapsed() < Duration::from_micros(after) {}
                accept_view(&s, &id, &shown, &[], &[write("Call.md", NEW, OLD)])
            };
            let (one, two) = std::thread::scope(|scope| {
                let one = scope.spawn(|| run(0));
                let two = scope.spawn(|| run(20 + (round * 7) % 900));
                (one.join().unwrap(), two.join().unwrap())
            });
            let refusals = [&one, &two].map(|said| said.as_ref().err());
            assert_eq!(refusals.iter().flatten().collect::<Vec<_>>(), [&&refused(Why::Decided)], "round {round}");
            assert_eq!(fs::read_to_string(s.root.join("Call.md")).unwrap(), NEW);
            assert_eq!(state(&s, &id), State::Accepted, "round {round}");
        }
    }

    #[test]
    fn while_another_program_is_at_the_proposals_nothing_is_decided_or_proposed() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let shown = show(&s.root, &s.store, &id).unwrap();
        let held = alone(&s.folder).unwrap();
        let busy = Err(refused(Why::Busy));
        assert_eq!(accept_view(&s, &id, &shown, &[], &[write("Call.md", NEW, OLD)]).map(|_| ()), busy);
        assert_eq!(reject(&s.root, &s.root, &s.store, &id, "t"), busy);
        assert_eq!(propose_as(&s, "a", new("New.md")).map(|_| ()), busy);
        // Looking goes on.
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), 1);
        drop(held);
        accept_view(&s, &id, &shown, &[], &[write("Call.md", NEW, OLD)]).unwrap();
    }

    #[test]
    fn a_link_that_came_after_the_person_looked_refuses_the_view() {
        let s = setup();
        let (draft, moves, writes) = to_ring(None);
        let id = propose_as(&s, "a", draft).unwrap().id;
        let shown = show(&s.root, &s.store, &id).unwrap();
        let sooner = |change: &dyn Fn()| {
            change();
            let before = whole(&s.root);
            assert_eq!(accept_view(&s, &id, &shown, &moves, &writes), Err(refused(Why::Changed)));
            assert_eq!(whole(&s.root), before);
            assert_eq!(state(&s, &id), State::Waiting);
        };
        let put = |rel: &str, text: &str| fs::write(s.root.join(rel), text).unwrap();
        // A page the plan doesn't know, a link on one it doesn't write, a page in
        // .trash/, a file whose name a link could mean, the rules, the order.
        sooner(&|| put("Late.md", "[Call](./Call.md)\n"));
        fs::remove_file(s.root.join("Late.md")).unwrap();
        sooner(&|| put("Clients/Bakery.md", "b\n[Call](../Call.md)\n"));
        put("Clients/Bakery.md", "b\n");
        sooner(&|| put(".trash/x/Old.md", "[Call](../../Call.md)\n"));
        put(".trash/x/Old.md", "SECRET\n");
        sooner(&|| put("Ring.png", "png"));
        fs::remove_file(s.root.join("Ring.png")).unwrap();
        sooner(&|| put(".notebookignore", "Code/\nDiary.md\nClients/Bakery.md\n"));
        put(".notebookignore", "Code/\nDiary.md\n");
        sooner(&|| put(".notebook-root.md", "---\norder:\n  - Call\n---\n"));
        fs::remove_file(s.root.join(".notebook-root.md")).unwrap();
        // All as it was: the same view is accepted.
        accept_view(&s, &id, &shown, &moves, &writes).unwrap();
        assert_eq!(fs::read_to_string(s.root.join("Clients.md")).unwrap(), "[Ring](./Ring.md)\n");
    }

    #[test]
    fn a_change_of_text_alone_goes_by_the_page_and_what_there_is() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let shown = show(&s.root, &s.store, &id).unwrap();
        // Typed on another page: no matter to this one.
        fs::write(s.root.join("Clients.md"), "Typed.\n").unwrap();
        assert_eq!(show(&s.root, &s.store, &id).unwrap().notebook, shown.notebook);
        // A page its links could have meant is gone.
        fs::remove_file(s.root.join("Clients/Bakery.md")).unwrap();
        assert_eq!(accept_view(&s, &id, &shown, &[], &[write("Call.md", NEW, OLD)]), Err(refused(Why::Changed)));
        accept_as_shown(&s, &id, &[], &[write("Call.md", NEW, OLD)]).unwrap();
    }

    #[test]
    fn a_rename_in_letter_case_that_never_came_isnt_told_as_made() {
        let s = setup();
        fs::write(s.root.join("plan.md"), "p\n").unwrap();
        let version = fsops::hash_bytes(b"p\n");
        let draft = Draft::Page { page: "plan.md".into(), version: version.clone(), text: None, to: Some("Plan.md".into()), name: Some("Plan".into()) };
        let id = propose_as(&s, "a", draft).unwrap().id;
        // What a stop right after the decision was written leaves.
        let made = Made { path: "Plan.md".into(), version: Some(version.clone()) };
        let begun = Decision {
            format: FORMAT,
            decision: Verdict::Accepted,
            at: "t".into(),
            page: Some("Plan.md".into()),
            version: Some(version),
            makes: vec![made],
            done: false,
            missed: Vec::new(),
            left: false,
            refused: None,
        };
        decide(&s.folder, &id, &begun).unwrap();
        let told = || (list(&s.root, &s.store).unwrap().proposals[0].state, mine(&s.root, &s.store, "a").unwrap()[0].state);
        assert_eq!(told(), (State::Waiting, State::Waiting));
        // It can be accepted again, and is then what the folder lists.
        accept_as_shown(&s, &id, &[PageMove { from: "plan.md".into(), to: "Plan.md".into(), join: false }], &[]).unwrap();
        assert!(is_spelled(&s.root, "Plan.md") && !is_spelled(&s.root, "plan.md"));
        assert_eq!(told(), (State::Accepted, State::Accepted));
    }

    #[test]
    fn an_accept_that_cant_be_put_back_waits_to_be_finished_and_is_told_so() {
        let s = setup();
        let chmod = |args: &[&str], dir: &str| assert!(std::process::Command::new("/bin/chmod").args(args).arg(s.root.join(dir)).status().unwrap().success());
        if !cfg!(target_os = "macos") {
            return;
        }
        // Zed takes no new file, so its page's link can't be changed; Locked lets
        // the page out and not back in.
        for (rel, text) in [("Locked/A.md", "a\n"), ("Zed/Other.md", "[A](../Locked/A.md)\n")] {
            fs::create_dir_all(s.root.join(rel).parent().unwrap()).unwrap();
            fs::write(s.root.join(rel), text).unwrap();
        }
        let draft = Draft::Page { page: "Locked/A.md".into(), version: fsops::hash_bytes(b"a\n"), text: None, to: Some("A.md".into()), name: None };
        let id = propose_as(&s, "a", draft).unwrap().id;
        for dir in ["Zed", "Locked"] {
            chmod(&["+a", "everyone deny add_file"], dir);
        }
        let moves = [PageMove { from: "Locked/A.md".into(), to: "A.md".into(), join: false }];
        let failed = accept_as_shown(&s, &id, &moves, &[write("Zed/Other.md", "[A](../A.md)\n", "[A](../Locked/A.md)\n")]);
        for dir in ["Zed", "Locked"] {
            chmod(&["-N"], dir);
        }
        assert!(matches!(failed, Err(FsError::HalfDone { kept: true, .. })), "{failed:?}");
        let agents = || mine(&s.root, &s.store, "a").unwrap()[0].state;
        assert_eq!((state(&s, &id), agents()), (State::Unfinished, State::Unfinished));
        assert_eq!(accept_as_shown(&s, &id, &moves, &[]), Err(FsError::Unfinished));
        // The person tries again.
        assert!(!finish(&s).kept);
        assert_eq!(fs::read_to_string(s.root.join("Zed/Other.md")).unwrap(), "[A](../A.md)\n");
        assert_eq!((state(&s, &id), agents()), (State::Accepted, State::Accepted));
    }

    #[test]
    fn a_new_page_that_stopped_after_its_first_link_is_finished_too() {
        for step in 1..=2 {
            let s = setup();
            fs::write(s.root.join("Clients/Call.md"), "c\n").unwrap();
            fs::write(s.root.join("Home.md"), "[[Bakery]]\n").unwrap();
            let draft = Draft::New { page: "Never/Bakery.md".into(), text: "new\n".into(), name: None };
            fs::write(s.root.join("Never.md"), "n\n").unwrap();
            let id = propose_as(&s, "a", draft).unwrap().id;
            pageops::crash::after(Some(step));
            let stopped = accept_as_shown(&s, &id, &[], &[write("Home.md", "[[Clients/Bakery]]\n", "[[Bakery]]\n")]);
            assert!(stopped.is_err() && pageops::crash::happened(), "step {step}: {stopped:?}");
            pageops::crash::after(None);
            assert_eq!(s.root.join("Never/Bakery.md").exists(), step == 2);
            assert_eq!(state(&s, &id), State::Unfinished, "step {step}");
            assert!(!finish(&s).kept);
            assert_eq!(fs::read_to_string(s.root.join("Never/Bakery.md")).unwrap(), "new\n");
            assert_eq!(state(&s, &id), State::Accepted, "step {step}");
        }
    }

    #[test]
    fn an_accept_finished_over_a_page_changed_since_or_left_unfinished_isnt_told_as_done() {
        for left in [false, true] {
            let s = setup();
            let (draft, moves, writes) = to_ring(Some(NEW));
            let id = propose_as(&s, "a", draft).unwrap().id;
            pageops::crash::after(Some(1));
            assert!(accept_as_shown(&s, &id, &moves, &writes).is_err());
            pageops::crash::after(None);
            assert_eq!(state(&s, &id), State::Unfinished);
            if left {
                left_unfinished(&s.store);
                assert_eq!(state(&s, &id), State::Unfinished, "its journal is still there");
                pageops::set_aside_journal(&s.root, &s.store.journal).unwrap().unwrap();
            } else {
                fs::write(s.root.join("Clients.md"), "Written by another program.\n").unwrap();
                assert_eq!(finish(&s).skipped, ["Clients.md"]);
            }
            let told = list(&s.root, &s.store).unwrap().proposals.remove(0);
            assert_eq!((told.state, told.missed), (State::Partly, if left { vec![] } else { vec!["Clients.md".to_owned()] }));
            let agent = mine(&s.root, &s.store, "a").unwrap().remove(0);
            assert_eq!((agent.state, agent.missed), (State::Partly, vec![]), "which pages isn't told");
            assert_eq!(reject(&s.root, &s.root, &s.store, &id, "t"), Err(refused(Why::Decided)));
        }
    }

    #[test]
    fn an_accept_a_crash_stopped_is_told_by_the_page_once_the_journal_is_finished() {
        let moves = [PageMove { from: "Call.md".into(), to: "Clients/Call.md".into(), join: false }];
        let writes = [write("Call.md", NEW, OLD), write("Clients.md", "[Call](./Clients/Call.md)\n", "[Call](./Call.md)\n")];
        for step in 1..=3 {
            let s = setup();
            let draft = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: Some(NEW.into()), to: Some("Clients/Call.md".into()), name: None };
            let id = propose_as(&s, "a", draft).unwrap().id;
            pageops::crash::after(Some(step));
            let stopped = accept_as_shown(&s, &id, &moves, &writes);
            assert!(stopped.is_err() && pageops::crash::happened(), "step {step}");
            pageops::crash::after(None);
            // Nothing else is accepted until that is settled.
            let other = propose_as(&s, "a", new("Other.md")).unwrap().id;
            assert_eq!(accept_as_shown(&s, &other, &[], &[]), Err(FsError::Unfinished));
            // As opening the notebook does.
            pageops::finish_journal_telling(&s.root, &s.store.journal, &mut |id, missed| finished(&s.store, id, missed));
            assert_eq!(fs::read_to_string(s.root.join("Clients/Call.md")).unwrap(), NEW);
            assert_eq!(fs::read_to_string(s.root.join("Clients.md")).unwrap(), "[Call](./Clients/Call.md)\n");
            assert_eq!(show(&s.root, &s.store, &id).unwrap().state, State::Accepted, "step {step}");
            assert_eq!(reject(&s.root, &s.root, &s.store, &id, "t"), Err(refused(Why::Decided)));
            // Typed in since: accepted all the same.
            fs::write(s.root.join("Clients/Call.md"), "Typed since.\n").unwrap();
            assert_eq!(show(&s.root, &s.store, &id).unwrap().state, State::Accepted, "step {step}");
            // (Two made in one instant: which is listed first goes by their names.)
            let told = mine(&s.root, &s.store, "a").unwrap();
            assert_eq!(told.iter().find(|p| p.id == id).unwrap().state, State::Accepted, "step {step}");
        }
    }

    #[test]
    fn an_accept_that_was_made_is_told_as_made_though_its_mark_couldnt_be_written() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        NO_MARK.with(|no| no.set(true));
        let accepted = accept_as_shown(&s, &id, &[], &[write("Call.md", NEW, OLD)]);
        NO_MARK.with(|no| no.set(false));
        assert_eq!(accepted.unwrap().version, fsops::hash_bytes(NEW.as_bytes()));
        assert_eq!(fs::read_to_string(s.root.join("Call.md")).unwrap(), NEW);
        // To the agent, which writes nothing; then to the person, and for good.
        assert_eq!(mine(&s.root, &s.store, "a").unwrap()[0].state, State::Accepted);
        list(&s.root, &s.store).unwrap();
        fs::write(s.root.join("Call.md"), "Typed since.\n").unwrap();
        assert_eq!(mine(&s.root, &s.store, "a").unwrap()[0].state, State::Accepted);
    }

    /// A folder that takes no new file: what a full disk does to the store.
    fn closed<T>(folder: &Path, work: impl FnOnce() -> T) -> T {
        fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
        let out = work();
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
        out
    }

    #[test]
    fn when_the_store_takes_nothing_nothing_is_proposed_or_accepted() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let (notebook, store) = (whole(&s.root), fs::read_dir(&s.folder).unwrap().count());
        let refused = closed(&s.folder, || {
            [
                propose_as(&s, "a", new("New.md")).map(|_| ()),
                accept_as_shown(&s, &id, &[], &[write("Call.md", NEW, OLD)]).map(|_| ()),
                reject(&s.root, &s.root, &s.store, &id, "t"),
            ]
        });
        assert!(refused.iter().all(|r| matches!(r, Err(FsError::Io { .. }))), "{refused:?}");
        assert_eq!(whole(&s.root), notebook);
        assert_eq!(fs::read_dir(&s.folder).unwrap().count(), store);
        assert_eq!(show(&s.root, &s.store, &id).unwrap().state, State::Waiting);
    }

    #[test]
    fn a_proposals_texts_go_once_nobody_needs_them() {
        let s = setup();
        let texts = |s: &Setup| names(s).into_iter().filter(|name| name.ends_with(".md")).count();
        let one = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let two = propose_as(&s, "a", edit("Friday.\n")).unwrap().id;
        let three = propose(&s.root, &s.store, Client { id: "a", says: "a" }, "Better.", edit("Sunday.\n"), Some(two.clone()), at(9)).unwrap().id;
        assert_eq!(texts(&s), 4, "of the replaced one, none");
        assert_eq!(show(&s.root, &s.store, &two).unwrap().proposal["textsGone"], true);
        reject(&s.root, &s.root, &s.store, &three, "2026-12-22T15:00:00Z").unwrap();
        accept_as_shown(&s, &one, &[], &[write("Call.md", NEW, OLD)]).unwrap();
        assert_eq!(texts(&s), 0);
        // What was decided is still told, to the agent too, without the page's text.
        let told = mine_whole(&s.root, &s.store, "a", &one).unwrap();
        assert_eq!((told["textsGone"].as_bool(), told["why"].as_str()), (Some(true), Some("Thursday, as Marta wrote.")));
        assert!(!told.to_string().contains("Tuesday"));

        // About a page the person closes off, or that stays out of date: all of it.
        let (closed, old) = (propose_as(&s, "a", Draft::Page { page: "Clients.md".into(), version: fsops::hash_bytes(b"[Call](./Call.md)\n"), text: Some("x\n".into()), to: None, name: None }).unwrap().id, propose_as(&s, "a", new("Taken.md")).unwrap().id);
        let waiting = propose_as(&s, "a", new("Fresh.md")).unwrap().id;
        fs::write(s.root.join("Taken.md"), "t\n").unwrap();
        fs::write(s.root.join(".notebookignore"), "Code/\nDiary.md\nClients.md\n").unwrap();
        let left = |at: &str| {
            tidy(&s.root, &s.store, at);
            let left = list(&s.root, &s.store).unwrap().proposals.into_iter().map(|p| p.id).collect::<HashSet<_>>();
            [&closed, &old, &waiting].map(|id| left.contains(id))
        };
        assert_eq!(left("2027-01-10T15:00:00Z"), [false, true, true]);
        assert_eq!(left("2027-01-21T15:00:00Z"), [false, false, true], "outdated for a month");
        assert_eq!(left("2027-03-23T15:00:00Z"), [false, false, false], "nothing is kept longer than three months");
        assert_eq!(names(&s), Vec::<String>::new());
    }

    #[test]
    fn the_proposals_of_a_notebook_that_went_go_after_three_months() {
        let s = setup();
        let app_data = s.folder.parent().unwrap().parent().unwrap().to_path_buf();
        let others = app_data.join("proposals");
        let old = SystemTime::now() - Duration::from_secs(91 * 24 * 60 * 60);
        propose_as(&s, "a", edit(NEW)).unwrap();
        for (folder, files, is_old) in [("gone", vec!["x.json", "x.text.md"], true), ("used", vec!["x.json"], false)] {
            fs::create_dir_all(others.join(folder)).unwrap();
            for file in files {
                let file = fs::File::create(others.join(folder).join(file)).unwrap();
                if is_old {
                    file.set_modified(old).unwrap();
                }
            }
        }
        tidy_at_open(&app_data, &s.root, &s.store, "2026-12-22T15:00:00Z");
        assert!(!others.join("gone").exists() && others.join("used/x.json").exists());
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), 1);
    }

    #[test]
    fn what_waits_has_a_most_it_can_weigh_and_is_listed_without_reading_its_texts() {
        let s = setup();
        // Written as JSON, such a text is six times as long.
        let heavy = "\u{1}".repeat(LONGEST_TEXT);
        let most = MOST_BYTES as usize / LONGEST_TEXT;
        for i in 0..MOST_WAITING.min(most) {
            propose_as(&s, "a", Draft::New { page: format!("N{i}.md"), text: heavy.clone(), name: None }).unwrap();
        }
        let bytes: u64 = names(&s).iter().map(|name| fs::metadata(s.folder.join(name)).unwrap().len()).sum();
        assert!(bytes < MOST_BYTES + 100_000, "{bytes}");
        let from = Instant::now();
        assert_eq!(mine(&s.root, &s.store, "a").unwrap().len(), MOST_WAITING.min(most));
        assert_eq!(list(&s.root, &s.store).unwrap().proposals.len(), MOST_WAITING.min(most));
        assert!(from.elapsed() < Duration::from_secs(1), "{:?}", from.elapsed());

        // With both texts of large pages the weight stops it first.
        let s = setup();
        let mut taken = 0;
        let refusal = (0..MOST_WAITING).find_map(|i| {
            let page = format!("L{i}.md");
            fs::write(s.root.join(&page), "x".repeat(LONGEST_TEXT)).unwrap();
            let version = fsops::hash_bytes("x".repeat(LONGEST_TEXT).as_bytes());
            let draft = Draft::Page { page, version, text: Some("y".repeat(LONGEST_TEXT)), to: None, name: None };
            propose_as(&s, "a", draft).map(|_| taken += 1).err()
        });
        assert_eq!((refusal, taken), (Some(refused(Why::Full)), most / 2));
        let s = setup();
        // Names and places have a longest too.
        let long = "n".repeat(LONGEST_NAME + 1);
        let named = Draft::Page { page: "Call.md".into(), version: fsops::hash_bytes(OLD.as_bytes()), text: None, to: None, name: Some(long.clone()) };
        assert_eq!(propose_as(&s, "a", named), Err(refused(Why::LongName)));
        assert_eq!(propose_as(&s, "a", Draft::New { page: "N.md".into(), text: "n\n".into(), name: Some(long) }), Err(refused(Why::LongName)));
        assert_eq!(propose_as(&s, "a", new(&format!("{}x.md", "Clients/".repeat(120)))), Err(refused(Why::LongName)));
    }

    #[test]
    fn a_text_that_isnt_the_one_proposed_is_neither_shown_nor_accepted() {
        let s = setup();
        let id = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let shown = show(&s.root, &s.store, &id).unwrap();
        for end in [TEXT, BEFORE] {
            let file = s.folder.join(format!("{id}{end}"));
            let was = fs::read(&file).unwrap();
            for other in [Some("Put here since.\n"), None] {
                match other {
                    Some(text) => fs::write(&file, text).unwrap(),
                    None => fs::remove_file(&file).unwrap(),
                }
                assert!(show(&s.root, &s.store, &id).map_or(true, |shown| shown.state == State::Replaced), "{end}");
                assert!(accept_view(&s, &id, &shown, &[], &[write("Call.md", NEW, OLD)]).is_err(), "{end}");
            }
            fs::write(&file, was).unwrap();
        }
        assert_eq!(fs::read_to_string(s.root.join("Call.md")).unwrap(), OLD);
        accept_as_shown(&s, &id, &[], &[write("Call.md", NEW, OLD)]).unwrap();
    }

    #[test]
    fn the_oldest_decided_proposals_go_and_no_waiting_one_does() {
        let s = setup();
        let waiting = propose_as(&s, "a", edit(NEW)).unwrap().id;
        let id = |n: usize| format!("old-{n:04}");
        for n in 0..=MOST_DECIDED {
            let mut json: serde_json::Value = serde_json::from_slice(&fs::read(s.folder.join(format!("{waiting}.json"))).unwrap()).unwrap();
            json["id"] = id(n).into();
            fs::write(s.folder.join(format!("{}.json", id(n))), json.to_string()).unwrap();
            let decision = serde_json::json!({"format": 1, "decision": "rejected", "at": format!("2026-01-01T{:02}:{:02}:00Z", n / 60, n % 60), "done": true});
            fs::write(s.folder.join(format!("{}{DECISION}", id(n))), decision.to_string()).unwrap();
        }
        let another = propose_as(&s, "a", new("New.md")).unwrap().id;
        reject(&s.root, &s.root, &s.store, &another, "2026-12-22T15:00:00Z").unwrap();
        let left: Vec<String> = list(&s.root, &s.store).unwrap().proposals.into_iter().map(|p| p.id).collect();
        assert_eq!(left.len(), MOST_DECIDED + 1);
        assert!(left.contains(&waiting) && left.contains(&another));
        for gone in [id(0), id(1)] {
            assert!(!left.contains(&gone));
            assert!(!s.folder.join(format!("{gone}{DECISION}")).exists());
        }
    }
}
