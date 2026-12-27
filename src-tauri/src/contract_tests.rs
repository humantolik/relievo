//! Runs the contract table in test/contract/fs-contract.json against the
//! real file code. The WebKit tests use a TypeScript copy of this code
//! (test/fs-commands.ts); test/contract/fsContract.test.ts runs the same
//! table against that copy, so the two can't drift apart unnoticed. The
//! table's "about" field describes its format.

use crate::fsops::{self, FsError, TrashKind};
use crate::history::{self, Why};
use crate::ignored;
use crate::pageops::{self, PageMove, PageWrite};
use crate::proposals;
use crate::recovery;
use crate::search;
use crate::trash;
use crate::vault;
use crate::version;
use base64::Engine;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::process::Command;

const TABLE: &str = include_str!("../../test/contract/fs-contract.json");
/// More cases, in the same format: earlier versions of pages.
const HISTORY: &str = include_str!("../../test/contract/history.json");

const CASE_KEYS: [&str; 14] = [
    "name",
    "note",
    "batch3",
    "op",
    "args",
    "each",
    "before",
    "outside",
    "appData",
    "result",
    "error",
    "after",
    "outsideAfter",
    "appDataAfter",
];

/// The workspace's folder for recovery copies, inside the app data folder
/// of a case (the app uses a hash of the workspace's path instead).
const COPIES: &str = "recovery/this-workspace";
/// The workspace's journal of a rename or move a crash stopped, in the same
/// app data folder (the app uses `journal/<key>.json`, recovery::journal_file).
const JOURNAL: &str = "journal/this-workspace.json";

/// The workspace's proposals, there too (the app uses `proposals/<key>`,
/// proposals::folder).
const PROPOSALS: &str = "proposals/this-workspace";

/// What a path in a workspace snapshot holds. Folders with entries are
/// implied by them, so only empty ones are listed.
#[derive(Debug)]
enum Node {
    File { bytes: Vec<u8>, mode: u32, born: Option<i64> },
    EmptyDir,
    Symlink(String),
}

fn base64_bytes(text: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .expect("valid base64 in the table")
}

/// Replaces every {"$hash": text} with the SHA-256 hex of the text, and
/// every {"$text": parts} with the text its parts make.
fn resolve(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            if let (1, Some(Value::String(text))) = (map.len(), map.get("$hash")) {
                return Value::String(fsops::hash_bytes(text.as_bytes()));
            }
            if let (1, Some(Value::Array(parts))) = (map.len(), map.get("$text")) {
                return Value::String(parts.iter().map(text_part).collect());
            }
            Value::Object(map.iter().map(|(k, v)| (k.clone(), resolve(v))).collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(resolve).collect()),
        other => other.clone(),
    }
}

/// One part of a {"$text": parts}: a string, or [string, n] for the string
/// n times.
fn text_part(part: &Value) -> String {
    match part {
        Value::String(text) => text.clone(),
        Value::Array(pair) => match pair.as_slice() {
            [Value::String(text), Value::Number(n)] => {
                text.repeat(n.as_u64().expect("a count") as usize)
            }
            _ => panic!("bad $text part {part}"),
        },
        _ => panic!("bad $text part {part}"),
    }
}

/// Deep equality, except that {"$any": "number"} or {"$any": "string"}
/// matches any value of that type.
fn matches(expected: &Value, actual: &Value) -> bool {
    if let Some(Value::String(kind)) = expected
        .as_object()
        .filter(|map| map.len() == 1)
        .and_then(|map| map.get("$any"))
    {
        return match kind.as_str() {
            "number" => actual.is_number(),
            "string" => actual.is_string(),
            _ => panic!("unknown $any {kind:?}"),
        };
    }
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            e.len() == a.len()
                && e.iter()
                    .all(|(k, v)| a.get(k).is_some_and(|av| matches(v, av)))
        }
        (Value::Array(e), Value::Array(a)) => {
            e.len() == a.len() && e.iter().zip(a).all(|(x, y)| matches(x, y))
        }
        _ => expected == actual,
    }
}

/// Exact text, except that each `{{digits}}` matches a run of digits.
fn matches_pattern(pattern: &str, text: &str) -> bool {
    let mut parts = pattern.split("{{digits}}");
    let Some(mut rest) = text.strip_prefix(parts.next().unwrap_or("")) else {
        return false;
    };
    for part in parts {
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        if digits == 0 {
            return false;
        }
        let Some(next) = rest[digits..].strip_prefix(part) else {
            return false;
        };
        rest = next;
    }
    rest.is_empty()
}

fn mode_of(entry: &Value) -> Option<u32> {
    let mode = entry.get("mode")?.as_str().expect("mode is a string");
    Some(u32::from_str_radix(mode, 8).expect("mode is octal"))
}

fn born_of(entry: &Value) -> Option<i64> {
    Some(entry.get("born")?.as_i64().expect("born is a number of seconds"))
}

/// Gives a file the date it was created, as the Mac's disk keeps it.
fn set_born(path: &Path, born: i64) {
    #[cfg(target_os = "macos")]
    {
        use std::os::darwin::fs::FileTimesExt;
        let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(born as u64);
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_times(fs::FileTimes::new().set_created(at)).unwrap();
    }
    #[cfg(not(target_os = "macos"))]
    panic!("{path:?}: a creation date ({born}) can only be set on the Mac");
}

fn is_dir_entry(entry: &Value) -> bool {
    entry.get("dir") == Some(&Value::Bool(true))
}

/// Sets up `tree` in `dir`. Returns whether it locked a file (see `unlock`).
fn write_tree(dir: &Path, tree: &Map<String, Value>) -> bool {
    fs::create_dir_all(dir).unwrap();
    let mut modes = Vec::new();
    let mut locked = Vec::new();
    let mut denied = Vec::new();
    for (rel, entry) in tree {
        let path = dir.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        match entry {
            Value::String(text) => fs::write(&path, text).unwrap(),
            Value::Object(map) => {
                if let Some(Value::String(text)) = map.get("text") {
                    fs::write(&path, text).unwrap();
                } else if let Some(Value::String(data)) = map.get("base64") {
                    fs::write(&path, base64_bytes(data)).unwrap();
                } else if let Some(json) = map.get("json") {
                    fs::write(&path, serde_json::to_string_pretty(&resolve(json)).unwrap())
                        .unwrap();
                } else if is_dir_entry(entry) {
                    fs::create_dir_all(&path).unwrap();
                } else if let Some(Value::String(target)) = map.get("symlink") {
                    std::os::unix::fs::symlink(target, &path).unwrap();
                } else {
                    panic!("{rel}: can't set up {entry}");
                }
                if let Some(born) = born_of(entry) {
                    set_born(&path, born);
                }
                if let Some(mode) = mode_of(entry) {
                    modes.push((rel, mode));
                }
                if let Some(Value::String(right)) = map.get("deny") {
                    denied.push((path.clone(), right));
                }
                if map.get("locked") == Some(&Value::Bool(true)) {
                    locked.push(path);
                }
            }
            _ => panic!("{rel}: can't set up {entry}"),
        }
    }
    // Deepest first, so a folder made unreadable is changed last.
    modes.sort_by_key(|(rel, _)| std::cmp::Reverse(rel.matches('/').count()));
    for (rel, mode) in modes {
        fs::set_permissions(dir.join(rel), fs::Permissions::from_mode(mode)).unwrap();
    }
    for (path, right) in denied {
        let status = Command::new("/bin/chmod")
            .args(["+a", &format!("everyone deny {right}")])
            .arg(&path)
            .status()
            .unwrap();
        assert!(status.success(), "chmod +a {path:?}");
    }
    // After the modes: a locked file's mode can't be changed either.
    if !locked.is_empty() {
        let status = Command::new("chflags")
            .arg("uchg")
            .args(&locked)
            .status()
            .unwrap();
        assert!(status.success(), "chflags uchg {locked:?}");
    }
    !locked.is_empty()
}

/// Another program for each file of `tree` marked `heldOpen`: it has the file
/// open for writing until it is ended.
fn hold_open(dir: &Path, tree: &Map<String, Value>) -> Vec<std::process::Child> {
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    let held = tree.iter().filter(|(_, entry)| entry.get("heldOpen") == Some(&Value::Bool(true)));
    held.map(|(rel, _)| {
        let mut holder = Command::new("/bin/sh")
            .args(["-c", "exec 3>>\"$1\"; echo up; read line", "sh"])
            .arg(dir.join(rel))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        BufReader::new(holder.stdout.take().unwrap()).read_line(&mut String::new()).unwrap();
        holder
    })
    .collect()
}

/// Clears the locks `write_tree` set under `dir`, so it can be removed.
fn unlock(dir: &Path) {
    let _ = Command::new("chflags")
        .args(["-R", "nouchg"])
        .arg(dir)
        .status();
}

fn read_tree(dir: &Path) -> BTreeMap<String, Node> {
    let mut out = BTreeMap::new();
    walk(dir, "", &mut out);
    out
}

fn walk(dir: &Path, rel: &str, out: &mut BTreeMap<String, Node>) {
    // Folder modes are only set up, never compared: make it readable first.
    let mode = fs::symlink_metadata(dir).unwrap().permissions().mode();
    if mode & 0o700 != 0o700 {
        fs::set_permissions(dir, fs::Permissions::from_mode(mode | 0o700)).unwrap();
    }
    let entries: Vec<_> = fs::read_dir(dir).unwrap().map(Result::unwrap).collect();
    if entries.is_empty() && !rel.is_empty() {
        out.insert(rel.to_owned(), Node::EmptyDir);
    }
    for entry in entries {
        let name = entry.file_name().into_string().unwrap();
        let child = if rel.is_empty() {
            name
        } else {
            format!("{rel}/{name}")
        };
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).unwrap();
        if meta.file_type().is_symlink() {
            let target = fs::read_link(&path).unwrap();
            out.insert(child, Node::Symlink(target.to_string_lossy().into_owned()));
        } else if meta.is_dir() {
            walk(&path, &child, out);
        } else {
            // A page the owner can't read is a real case (write_page must
            // refuse it): read it anyway, keeping the mode it had.
            let mode = meta.permissions().mode() & 0o7777;
            let unreadable = mode & 0o400 == 0;
            if unreadable {
                fs::set_permissions(&path, fs::Permissions::from_mode(mode | 0o400)).unwrap();
            }
            let bytes = fs::read(&path).unwrap();
            if unreadable {
                fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
            }
            let born = meta
                .created()
                .ok()
                .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|at| at.as_secs() as i64);
            out.insert(child, Node::File { bytes, mode, born });
        }
    }
}

fn describe(node: &Node) -> String {
    match node {
        Node::File { bytes, mode, born } => match std::str::from_utf8(bytes) {
            Ok(text) => format!("file {text:?} mode {mode:04o} born {born:?}"),
            Err(_) => format!(
                "file base64 {} mode {mode:04o}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ),
        },
        Node::EmptyDir => "empty folder".into(),
        Node::Symlink(target) => format!("symlink to {target:?}"),
    }
}

fn entry_matches(entry: &Value, node: &Node) -> bool {
    let mode_ok = |actual: u32| mode_of(entry).is_none_or(|m| m == actual);
    let born_ok = |actual: Option<i64>| born_of(entry).is_none_or(|born| Some(born) == actual);
    match (entry, node) {
        (Value::String(text), Node::File { bytes, .. }) => bytes == text.as_bytes(),
        (Value::Object(map), Node::File { bytes, mode, born }) => {
            let content_ok = if let Some(Value::String(text)) = map.get("text") {
                bytes == text.as_bytes()
            } else if let Some(Value::String(data)) = map.get("base64") {
                *bytes == base64_bytes(data)
            } else if let Some(json) = map.get("json") {
                serde_json::from_slice::<Value>(bytes).is_ok_and(|v| matches(&resolve(json), &v))
            } else if let Some(Value::String(pattern)) = map.get("pattern") {
                std::str::from_utf8(bytes).is_ok_and(|text| matches_pattern(pattern, text))
            } else {
                false
            };
            content_ok && mode_ok(*mode) && born_ok(*born)
        }
        (entry, Node::EmptyDir) => is_dir_entry(entry),
        (Value::Object(map), Node::Symlink(target)) => {
            map.get("symlink").and_then(Value::as_str) == Some(target)
        }
        _ => false,
    }
}

fn compare_tree(
    label: &str,
    expected: &Map<String, Value>,
    actual: &BTreeMap<String, Node>,
    problems: &mut Vec<String>,
) {
    // A folder entry with entries under it only carried a mode: it's implied.
    let implied = |rel: &str| {
        expected
            .keys()
            .any(|k| k.starts_with(rel) && k[rel.len()..].starts_with('/'))
    };
    for (rel, entry) in expected {
        if is_dir_entry(entry) && implied(rel) {
            continue;
        }
        match actual.get(rel) {
            None => problems.push(format!("{label}: missing {rel:?} ({entry})")),
            Some(node) if !entry_matches(entry, node) => problems.push(format!(
                "{label}: {rel:?} is {}, expected {entry}",
                describe(node)
            )),
            Some(_) => {}
        }
    }
    for (rel, node) in actual {
        if !expected.contains_key(rel) {
            problems.push(format!("{label}: unexpected {rel:?} ({})", describe(node)));
        }
    }
}

fn json(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap()
}

fn trash_kind(what: &str) -> TrashKind {
    match what {
        "outside version" => TrashKind::OutsideVersion,
        "unsaved edits" => TrashKind::UnsavedEdits,
        "deleted" => TrashKind::Deleted,
        other => panic!("unknown trash event {other:?}"),
    }
}

/// Calls the real function behind each command, the way lib.rs does (the
/// commands only add the workspace root, its folder for recovery copies and
/// the local-time stamp).
fn run_op(
    root: &Path,
    copies: &Path,
    op: &str,
    args: &Map<String, Value>,
) -> Result<Value, FsError> {
    let text = |key: &str| -> &str {
        args.get(key)
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("{op} needs a string {key:?}"))
    };
    let flag = |key: &str| -> bool {
        args.get(key)
            .and_then(Value::as_bool)
            .unwrap_or_else(|| panic!("{op} needs a boolean {key:?}"))
    };
    let texts = |key: &str| -> Vec<&str> {
        args.get(key)
            .and_then(Value::as_array)
            .and_then(|items| items.iter().map(Value::as_str).collect())
            .unwrap_or_else(|| panic!("{op} needs a list of strings {key:?}"))
    };
    let moves = || -> Vec<PageMove> {
        let list = args.get("moves").cloned();
        serde_json::from_value(list.unwrap_or_else(|| panic!("{op} needs \"moves\"")))
            .unwrap_or_else(|e| panic!("{op}: bad \"moves\": {e}"))
    };
    let writes = || -> Vec<PageWrite> {
        let list = args.get("writes").cloned();
        serde_json::from_value(list.unwrap_or_else(|| panic!("{op} needs \"writes\"")))
            .unwrap_or_else(|e| panic!("{op}: bad \"writes\": {e}"))
    };
    // What came when a version was kept, in the table's words.
    let why = || match text("why") {
        "first" => Why::First,
        "writing" => Why::Writing,
        "left" => Why::Left,
        "outside" => Why::Outside(args.get("by").and_then(Value::as_str)),
        "gone" => Why::Gone,
        "accepted" => Why::Accepted(text("by")),
        "mine" => Why::Mine,
        "older" => Why::Older,
        other => panic!("unknown why {other:?}"),
    };
    // The folder a page operation was planned on; left out, the workspace.
    let planned_on = || {
        let workspace = args.get("workspace").and_then(Value::as_str);
        root.join(workspace.unwrap_or("."))
    };
    // The case's app data folder holds `recovery/this-workspace`.
    let app_data = copies.parent().and_then(Path::parent).expect("the app data folder");
    let proposals = proposals::Store { folder: app_data.join(PROPOSALS), journal: app_data.join(JOURNAL) };
    Ok(match op {
        "proposals_list" => json(proposals::list(root, &proposals)?),
        "proposal_show" => json(proposals::show(root, &proposals, text("id"))?),
        "proposal_accept" => json(proposals::accept(
            root,
            &planned_on(),
            &proposals,
            text("id"),
            text("seen"),
            &match args.get("notebook").and_then(Value::as_str) {
                Some(mark) => mark.to_owned(),
                // Shown this very moment.
                None => proposals::show(root, &proposals, text("id")).ok().and_then(|shown| shown.notebook).unwrap_or_default(),
            },
            &moves(),
            &writes(),
            &match args.get("ends").and_then(Value::as_array) {
                Some(ends) => ends.iter().map(|end| proposals::Ends::holding(end["page"].as_str().expect("page"), end["holds"].as_str().expect("holds"))).collect(),
                // As a window says that makes no mistake.
                None => proposals::show(root, &proposals, text("id")).map(|shown| proposals::ends_of(root, &shown, &writes())).unwrap_or_default(),
            },
            args.get("part").map(|part| serde_json::from_value(part.clone()).expect("a part")).as_ref(),
            text("at"),
        )?),
        "proposal_reject" => json(proposals::reject(root, &planned_on(), &proposals, text("id"), text("at"))?),
        "read_page" => json(fsops::read_page(root, text("path"))?),
        "write_page" => json(fsops::write_page(
            root,
            text("path"),
            text("text"),
            text("expectedHash"),
            flag("keepMine"),
            text("stamp"),
        )?),
        "save_keeping" => json(fsops::write_page_keeping(
            root,
            text("path"),
            text("text"),
            text("expectedHash"),
            flag("keepMine"),
            text("stamp"),
            Some(history::Sitting { first: flag("first"), now: history::now() }),
        )?),
        "keep_text" => json(history::keep(root, text("path"), text("text").as_bytes(), why(), history::now())?),
        "keep_version" => json(history::keep_page(root, text("path"), why(), history::now())?),
        "page_history" => json(history::page_history(root, text("path"))?),
        "read_version" => json(history::read_version(root, text("path"), text("id"))?),
        "follow_page" => {
            history::follow_outside(root, &[(text("from").to_owned(), text("to").to_owned())], history::now());
            Value::Null
        }
        "clean_history" => json(history::clean_all(root, history::now())?),
        "save_attachment" => {
            let bytes = fsops::decode_attachment(text("dataBase64"))?;
            json(fsops::save_attachment(
                root,
                text("page"),
                text("name"),
                &bytes,
            )?)
        }
        "save_to_trash" => json(fsops::save_to_trash(
            root,
            text("path"),
            trash_kind(text("what")),
            text("stamp"),
            text("text").as_bytes(),
        )?),
        "move_to_trash" => json(fsops::move_to_trash(
            root,
            &planned_on(),
            &texts("paths"),
            text("stamp"),
        )?),
        "create_page" => json(pageops::create_page(
            root,
            &planned_on(),
            text("path"),
            text("text"),
            &args.get("writes").map(|_| writes()).unwrap_or_default(),
        )?),
        "pages_naming" => {
            let mut said = serde_json::to_value(search::pages_naming(root, &mut search::SearchCache::default(), text("name"), None)?).unwrap();
            // (Each copy says in its own way whether something changed.)
            said.as_object_mut().unwrap().remove("version");
            said
        }
        "duplicate_page" => {
            let pages: Vec<pageops::PageWrite> = serde_json::from_value(args["pages"].clone()).unwrap();
            json(pageops::duplicate_page(root, &planned_on(), text("from"), text("to"), &pages, &writes(), None)?)
        }
        "move_pages" => json(pageops::move_pages(root, &planned_on(), &moves(), &writes())?),
        "restore_pages" => json(pageops::restore_pages(
            root,
            &planned_on(),
            &moves(),
            &writes(),
        )?),
        "list_trash" => json(pageops::list_trash(root)?),
        "trash_contents" => json(trash::contents(root)?),
        "empty_trash" => {
            json(trash::empty(
                root,
                &planned_on(),
                &texts("entries"),
                Some(&app_data.join(JOURNAL)),
            )?)
        }
        "read_root_order" => json(pageops::read_root_order(root)?),
        "read_pages" => {
            let paths: Vec<String> = texts("paths").into_iter().map(str::to_owned).collect();
            json(pageops::read_pages(root, &paths))
        }
        "read_trash_page" => json(pageops::read_trash_page(root, text("path"))?),
        "enclosing_vault" => {
            // Relative to the folder the workspace and `../outside` are in.
            let base = fs::canonicalize(root.parent().expect("a folder above")).expect("it is there");
            let vault = vault::enclosing(&root.join(text("workspace")));
            json(vault.map(|path| path.strip_prefix(&base).expect("inside it").to_path_buf()))
        }
        "list_tree" => json(fsops::list_tree(root, &mut fsops::HeadCache::default())?),
        "ignored_folders" => json(ignored::folders(root)?),
        "unused_ignore_lines" => json(ignored::unused(root)?),
        "search_text" => {
            let ask: search::Ask = serde_json::from_value(Value::Object(args.clone())).expect("a search");
            json(search::search_text(root, &mut search::SearchCache::default(), ask)?)
        }
        "open_tasks" => {
            let open: Option<search::OpenPage> = args.get("open").map(|open| serde_json::from_value(open.clone()).expect("an open page"));
            let first = args.get("first").and_then(Value::as_str);
            json(search::open_tasks(root, &mut search::SearchCache::default(), first, open.as_ref())?)
        }
        "pages_linking" => {
            let open: Option<search::OpenPage> = args.get("open").map(|open| serde_json::from_value(open.clone()).expect("an open page"));
            let names: Vec<String> = texts("names").into_iter().map(str::to_owned).collect();
            json(search::pages_linking(root, &mut search::SearchCache::default(), &names, open.as_ref())?)
        }
        "read_format" => json(version::read(root)?),
        "write_format" => json(version::write(root, &root.join(text("workspace")))?),
        "write_recovery" => json(recovery::write(
            copies,
            text("id"),
            text("path"),
            text("text"),
            text("baseHash"),
            None,
        )?),
        "list_recoveries" => json(recovery::list(root, copies)?),
        "remove_recovery" => json(recovery::remove(copies, text("id"))?),
        "trash_recovery" => json(recovery::trash(root, copies, text("id"), text("stamp"))?),
        "trash_edits" => json(recovery::trash_edits(
            root,
            copies,
            text("id"),
            text("path"),
            text("text"),
            text("stamp"),
        )?),
        "restore_recovery" => json(recovery::restore(
            root,
            copies,
            text("id"),
            text("stamp"),
        )?),
        other => panic!("unknown op {other:?}"),
    })
}

fn panic_text(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| payload.downcast_ref::<&str>().map(|s| (*s).to_owned()))
        .unwrap_or_default()
}

fn run_case(case: &Value, args: &Map<String, Value>) -> Vec<String> {
    // Trees and results may hold `$hash` and `$text` too.
    let case = &resolve(case);
    let tmp = tempfile::tempdir().unwrap();
    // "out" is a prefix of "outside": a check that compares path text
    // instead of whole folder names lets the escape cases through.
    let root = tmp.path().join("out");
    let outside = tmp.path().join("outside");
    let before = case["before"].as_object();
    let mut locked = false;
    if let Some(tree) = before {
        locked |= write_tree(&root, tree);
    }
    let outside_before = case
        .get("outside")
        .map(|t| t.as_object().expect("outside is a tree").clone())
        .unwrap_or_default();
    locked |= write_tree(&outside, &outside_before);
    // The app's data folder exists only when the case gives one.
    let app_data = tmp.path().join("app-data");
    let app_data_before = case
        .get("appData")
        .map(|t| t.as_object().expect("appData is a tree").clone());
    if let Some(tree) = &app_data_before {
        locked |= write_tree(&app_data, tree);
    }

    let holders = before.map(|tree| hold_open(&root, tree)).unwrap_or_default();
    let op = case["op"].as_str().expect("op");
    let copies = app_data.join(COPIES);
    history::clock::set(args.get("now").map(|now| history::clock::at(now.as_str().expect("now is a string"))));
    let outcome = catch_unwind(AssertUnwindSafe(|| run_op(&root, &copies, op, args)));
    history::clock::set(None);
    // An operation's journal is gone after it; its folder stays, which the
    // copy, having no journal of its own, never makes. (Only an empty one goes.)
    if op == "proposal_accept" {
        let _ = fs::remove_dir(app_data.join("journal"));
    }
    for mut holder in holders {
        let _ = holder.kill();
        let _ = holder.wait();
    }
    let mut problems = Vec::new();
    match (outcome, case.get("result"), case.get("error")) {
        (Err(payload), _, _) => problems.push(format!("panicked: {}", panic_text(&*payload))),
        (Ok(Ok(value)), Some(expected), None) => {
            if !matches(&resolve(expected), &value) {
                problems.push(format!("returned {value}, expected {}", resolve(expected)));
            }
        }
        (Ok(Err(err)), None, Some(expected)) => {
            let actual = json(&err);
            let fits = expected
                .as_object()
                .expect("error is an object")
                .iter()
                .all(|(k, v)| actual.get(k) == Some(v));
            if !fits {
                problems.push(format!("failed with {actual}, expected {expected}"));
            }
        }
        (Ok(Ok(value)), None, Some(expected)) => {
            problems.push(format!("returned {value}, expected the error {expected}"))
        }
        (Ok(Err(err)), Some(expected), None) => problems.push(format!(
            "failed with {}, expected {}",
            json(&err),
            resolve(expected)
        )),
        _ => panic!("a case has exactly one of result and error"),
    }

    let after = match &case["after"] {
        Value::String(s) if s == "unchanged" => before.cloned(),
        Value::Null => None,
        Value::Object(tree) => Some(tree.clone()),
        other => panic!("bad after: {other}"),
    };
    match after {
        Some(tree) if root.is_dir() => {
            compare_tree("after", &tree, &read_tree(&root), &mut problems)
        }
        Some(_) => problems.push("after: the workspace folder is gone".into()),
        None if root.exists() => problems.push("after: a workspace folder was created".into()),
        None => {}
    }
    let outside_after = match case.get("outsideAfter") {
        None => outside_before,
        Some(Value::String(s)) if s == "unchanged" => outside_before,
        Some(tree) => tree.as_object().expect("outsideAfter is a tree").clone(),
    };
    compare_tree(
        "outside",
        &outside_after,
        &read_tree(&outside),
        &mut problems,
    );
    // The file a program holds while it is at an operation (pageops::turn) stays, and
    // says nothing: the copy has none. The folders made for it alone go with it.
    let journals = app_data.join("journal");
    let _ = fs::remove_file(journals.join("this-workspace.lock"));
    let had_journals = app_data_before.as_ref().is_some_and(|tree| tree.keys().any(|rel| rel == "journal" || rel.starts_with("journal/")));
    if !had_journals {
        let _ = fs::remove_dir(&journals);
    }
    if app_data_before.is_none() {
        let _ = fs::remove_dir(&app_data);
    }
    let app_data_after = match case.get("appDataAfter") {
        None => app_data_before,
        Some(Value::String(s)) if s == "unchanged" => app_data_before,
        Some(tree) => Some(tree.as_object().expect("appDataAfter is a tree").clone()),
    };
    match app_data_after {
        Some(tree) if app_data.is_dir() => {
            compare_tree("appData", &tree, &read_tree(&app_data), &mut problems)
        }
        Some(_) => problems.push("appData: the app's data folder is gone".into()),
        None if app_data.exists() => problems.push(format!(
            "appData: the app's data folder was made: {:?}",
            read_tree(&app_data).keys().collect::<Vec<_>>()
        )),
        None => {}
    }
    if locked {
        unlock(tmp.path());
    }
    problems
}

/// Whether the disk the cases run on ignores letter case, as the Mac's does.
fn disk_ignores_case() -> bool {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("Probe"), "").unwrap();
    dir.path().join("probe").exists()
}

/// Why a case can only run on the Mac, or None. The table is made for the
/// Mac's disk; elsewhere (the Linux machine of Claude Code on the web) these
/// cases are skipped, by name, and HANDOFF.md lists them for the Mac run.
/// fsContract.test.ts skips the same ones.
fn needs_the_mac(case: &Value, args: &Map<String, Value>, ignores_case: bool) -> Option<&'static str> {
    let sets_up = |wanted: &dyn Fn(&Value) -> bool| {
        ["before", "outside", "appData"].iter().any(|key| {
            case.get(*key)
                .and_then(Value::as_object)
                .is_some_and(|tree| tree.values().any(wanted))
        })
    };
    if !cfg!(target_os = "macos") {
        if sets_up(&|entry| entry.get("locked") == Some(&Value::Bool(true))) {
            return Some("a locked file (chflags uchg)");
        }
        if sets_up(&|entry| entry.get("deny").is_some()) {
            return Some("an access list (chmod +a)");
        }
        if sets_up(&|entry| entry.get("born").is_some()) {
            return Some("a file's creation date");
        }
        if sets_up(&|entry| entry.get("heldOpen").is_some()) {
            return Some("who has a file open");
        }
    }
    // A page path that names a file in `before` only when letter case is
    // ignored, in a case that expects that file to be found (a refusal reads
    // the same on either disk).
    if case.get("result").is_none() {
        return None;
    }
    let names: Vec<&String> = case
        .get("before")
        .and_then(Value::as_object)
        .map(|tree| tree.keys().collect())
        .unwrap_or_default();
    for key in ["path", "page"] {
        let Some(value) = args.get(key).and_then(Value::as_str) else {
            continue;
        };
        if names.iter().any(|name| name.as_str() == value) {
            continue;
        }
        if !ignores_case && names.iter().any(|name| name.to_lowercase() == value.to_lowercase()) {
            return Some("a disk that ignores letter case");
        }
    }
    None
}

#[test]
fn rust_file_code_passes_the_contract_table() {
    let ignores_case = disk_ignores_case();
    let mut skipped = Vec::new();
    let table: Value = serde_json::from_str(TABLE).expect("the table is valid JSON");
    let tags = table["batch3"]["tags"].as_object().expect("batch3.tags");
    let mut names = HashSet::new();
    let mut failures = Vec::new();
    let mut runs = 0;
    let more: Value = serde_json::from_str(HISTORY).expect("the table is valid JSON");
    for case in [&table, &more].into_iter().flat_map(|table| table["cases"].as_array().expect("cases")) {
        let name = case["name"].as_str().expect("every case has a name");
        assert!(names.insert(name), "two cases are named {name:?}");
        for key in case.as_object().unwrap().keys() {
            assert!(
                CASE_KEYS.contains(&key.as_str()),
                "{name}: unknown key {key:?}"
            );
        }
        for tag in case
            .get("batch3")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let tag = tag.as_str().unwrap();
            assert!(tags.contains_key(tag), "{name}: unknown batch3 tag {tag:?}");
        }
        let base = resolve(&case["args"]).as_object().expect("args").clone();
        let variants = match case.get("each") {
            Some(Value::Array(variants)) => variants.clone(),
            _ => vec![Value::Object(Map::new())],
        };
        for variant in &variants {
            let mut args = base.clone();
            args.extend(resolve(variant).as_object().expect("each entry").clone());
            if let Some(reason) = needs_the_mac(case, &args, ignores_case) {
                skipped.push(format!("{name} {variant} (needs the Mac: {reason})"));
                continue;
            }
            runs += 1;
            for problem in run_case(case, &args) {
                failures.push(format!("{name} {variant}: {problem}"));
            }
        }
    }
    if !skipped.is_empty() {
        eprintln!(
            "skipped {} contract runs that need the Mac:\n{}",
            skipped.len(),
            skipped.join("\n")
        );
    }
    assert!(
        failures.is_empty(),
        "{} problems in {runs} contract runs:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
