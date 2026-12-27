//! The engine behind the connector for AI agents (mcp/, docs/connector.md):
//! the app's own file code over a pipe, without a window.
//!
//! Started as `relievo --mcp-engine --workspace <folder> --app-data <folder>
//! --client <id>` (the app's own binary). It reads one JSON request per line on stdin,
//! `{"id": 1, "cmd": "readPage", "path": "Welcome.md"}`, and answers each on
//! one line on stdout, `{"id": 1, "ok": …}` or `{"id": 1, "error": {"kind":
//! …}}` (an `FsError` as the window gets it, or `badRequest`). Lines end at
//! `\n` and nowhere else. One that isn't a request (not JSON, not text, longer
//! than `LONGEST_REQUEST`) is answered with an error, and the next one is read.
//! It ends at the end of its input.
//!
//! No command writes, makes, moves or deletes anything in the notebook, and
//! none decides about a proposal: those are the window's (lib.rs), and this
//! process has no name for them. What it reads is what an agent may see
//! (agent_view.rs).

use crate::fsops::{FsError, HeadCache};
use crate::proposals::{self, Client};
use crate::{agent_view, version};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};

/// The first argument that starts the engine instead of the window.
pub const FLAG: &str = "--mcp-engine";

/// Runs the engine when the process was started with `FLAG`, and says with
/// which exit code to end; None to start the app as usual.
pub fn run_if_asked() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some(FLAG) {
        return None;
    }
    match parse_args(&args[1..]) {
        Ok((root, app_data, client)) => {
            let stdin = io::stdin();
            let stdout = io::stdout();
            match serve(stdin.lock(), stdout.lock(), &root, &app_data, &client) {
                Ok(()) => Some(0),
                Err(e) => {
                    eprintln!("relievo engine: {e}");
                    Some(1)
                }
            }
        }
        Err(message) => {
            eprintln!("relievo engine: {message}");
            Some(2)
        }
    }
}

/// `--workspace <folder> --app-data <folder> --client <id>`, all required; the
/// workspace must be a folder. The client is who asks (proposals::Client::id), said
/// once here by the connector: no request can say another.
fn parse_args(args: &[String]) -> Result<(PathBuf, PathBuf, String), String> {
    let (mut root, mut app_data, mut client) = (None, None, None);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let slot = match arg.as_str() {
            "--workspace" => &mut root,
            "--app-data" => &mut app_data,
            "--client" => &mut client,
            other => return Err(format!("unknown argument {other:?}")),
        };
        let value = rest.next().ok_or_else(|| format!("{arg} needs a value"))?;
        *slot = Some(PathBuf::from(value));
    }
    let root = root.ok_or("--workspace <folder> is required")?;
    let app_data = app_data.ok_or("--app-data <folder> is required")?;
    let client = client.and_then(|c| c.into_os_string().into_string().ok()).filter(|c| !c.is_empty()).ok_or("--client <id> is required")?;
    if !root.is_dir() {
        return Err(format!("the workspace {} is not a folder", root.display()));
    }
    Ok((root, app_data, client))
}

/// The longest request that is read, in bytes. A proposal holds a page's text
/// (at most `proposals::LONGEST_TEXT`), which JSON can make six times as long.
const LONGEST_REQUEST: usize = 8 * 1024 * 1024;

/// One request's command and its arguments.
#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    ListTree,
    /// `onlyHere`: not one that iCloud Drive would have to download first.
    ReadPage {
        path: String,
        #[serde(default)]
        only_here: bool,
    },
    /// `.notebook-root.md`: how the top-level pages are ordered.
    ReadRootOrder,
    ReadFormat,
    /// Every page's last modification time, by its path.
    PageTimes,
    /// The pages that are only in iCloud Drive.
    Placeholders,
    /// Puts a proposal where the person finds it (proposals.rs). `by`: the
    /// name the agent's app gives itself.
    /// `replaces`: one of its own that this one takes the place of.
    Propose {
        by: String,
        why: String,
        change: proposals::Draft,
        #[serde(default)]
        replaces: Option<String>,
    },
    /// The proposals this client made, and what the person decided about them.
    MyProposals,
    /// One of those, whole.
    MyProposal { proposal: String },
}

struct Engine<'a> {
    root: &'a Path,
    /// Where this notebook's proposals are, in the app's data folder.
    proposals: proposals::Store,
    /// Who asks.
    client: &'a str,
    heads: HeadCache,
}

impl Engine<'_> {
    fn run(&mut self, command: Command) -> Result<Value, FsError> {
        let root = self.root;
        Ok(match command {
            Command::ListTree => to_value(agent_view::list(root, &mut self.heads)?),
            Command::ReadPage { path, only_here } => to_value(agent_view::read_up_to(root, &path, agent_view::LONGEST_PAGE, only_here)?),
            Command::ReadRootOrder => to_value(agent_view::root_order(root)?),
            Command::ReadFormat => to_value(version::read(root)?),
            Command::PageTimes => to_value(agent_view::times(root, &mut self.heads)?),
            Command::Placeholders => to_value(agent_view::placeholders(root)?),
            Command::Propose { by, why, change, replaces } => {
                let client = Client { id: self.client, says: &by };
                to_value(proposals::propose(root, &self.proposals, client, &why, change, replaces, chrono::Utc::now())?)
            }
            Command::MyProposals => to_value(proposals::mine(root, &self.proposals, self.client)?),
            Command::MyProposal { proposal } => to_value(proposals::mine_whole(root, &self.proposals, self.client, &proposal)?),
        })
    }
}

fn to_value(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

/// Answers each request line of `input` on `output` until the input ends.
pub fn serve(mut input: impl BufRead, mut output: impl Write, root: &Path, app_data: &Path, client: &str) -> io::Result<()> {
    let mut engine = Engine {
        root,
        proposals: proposals::Store::of(app_data, root),
        client,
        heads: HeadCache::default(),
    };
    while let Some(line) = next_line(&mut input, LONGEST_REQUEST)? {
        let answer = match line {
            Ok(line) if line.trim_ascii().is_empty() => continue,
            Ok(line) => answer(&mut engine, &line),
            Err(TooLong) => json!({ "id": Value::Null, "error": bad_request(format!("longer than {LONGEST_REQUEST} bytes")) }),
        };
        serde_json::to_writer(&mut output, &answer)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(())
}

struct TooLong;

/// The next line's bytes, without its `\n`; None at the end of the input. Of
/// a line longer than `longest`, nothing is kept: it is read to its end, so
/// the line after it is found.
fn next_line(input: &mut impl BufRead, longest: usize) -> io::Result<Option<Result<Vec<u8>, TooLong>>> {
    let mut line = Vec::new();
    let (mut read_any, mut too_long) = (false, false);
    loop {
        let chunk = input.fill_buf()?;
        if chunk.is_empty() {
            let line = if too_long { Err(TooLong) } else { Ok(line) };
            return Ok(read_any.then_some(line));
        }
        read_any = true;
        let end = chunk.iter().position(|&byte| byte == b'\n');
        let part = &chunk[..end.unwrap_or(chunk.len())];
        if line.len() + part.len() > longest {
            too_long = true;
            line = Vec::new();
        }
        if !too_long {
            line.extend_from_slice(part);
        }
        let used = part.len() + usize::from(end.is_some());
        input.consume(used);
        if end.is_some() {
            return Ok(Some(if too_long { Err(TooLong) } else { Ok(line) }));
        }
    }
}

fn answer(engine: &mut Engine, line: &[u8]) -> Value {
    let request: Value = match serde_json::from_slice(line) {
        Ok(request) => request,
        Err(e) => return json!({ "id": Value::Null, "error": bad_request(format!("not JSON: {e}")) }),
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let command = match serde_json::from_value::<Command>(request) {
        Ok(command) => command,
        Err(e) => return json!({ "id": id, "error": bad_request(e.to_string()) }),
    };
    match engine.run(command) {
        Ok(value) => json!({ "id": id, "ok": value }),
        Err(e) => json!({ "id": id, "error": e }),
    }
}

fn bad_request(message: String) -> Value {
    json!({ "kind": "badRequest", "message": message })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsops;
    use std::fs;

    struct Setup {
        _tmp: tempfile::TempDir,
        root: PathBuf,
        app_data: PathBuf,
    }

    fn setup() -> Setup {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        let app_data = tmp.path().join("app-data");
        fs::create_dir_all(root.join("Projects")).unwrap();
        fs::write(root.join("Projects.md"), "[A](./Projects/A.md)\n").unwrap();
        fs::write(root.join("Projects/A.md"), "A\n").unwrap();
        fs::write(root.join("Welcome.md"), "Hi\n").unwrap();
        Setup { _tmp: tmp, root, app_data }
    }

    /// Sends `requests` (one per line) and returns the answers.
    fn send(s: &Setup, requests: &[Value]) -> Vec<Value> {
        let input: String = requests.iter().map(|r| format!("{r}\n")).collect();
        let mut output = Vec::new();
        serve(input.as_bytes(), &mut output, &s.root, &s.app_data, "c").unwrap();
        String::from_utf8(output)
            .unwrap()
            .split_terminator('\n')
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn one(s: &Setup, request: Value) -> Value {
        send(s, &[request]).remove(0)
    }

    fn hash(s: &Setup, rel: &str) -> String {
        fsops::hash_bytes(&fs::read(s.root.join(rel)).unwrap())
    }

    #[test]
    fn reads_answer_with_the_request_id_and_each_answer_is_one_line() {
        let s = setup();
        let answers = send(
            &s,
            &[
                json!({"id": 1, "cmd": "readPage", "path": "Welcome.md"}),
                json!({"id": "two", "cmd": "listTree"}),
                json!({"id": 3, "cmd": "readRootOrder"}),
                json!({"id": 4, "cmd": "readFormat"}),
            ],
        );
        assert_eq!(answers.len(), 4);
        assert_eq!(answers[0], json!({"id": 1, "ok": {"text": "Hi\n", "hash": hash(&s, "Welcome.md")}}));
        assert_eq!(answers[1]["id"], "two");
        let names: Vec<&str> = answers[1]["ok"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"Projects.md") && names.contains(&"Welcome.md"), "{names:?}");
        assert_eq!(answers[2], json!({"id": 3, "ok": null}));
        assert_eq!(answers[3]["ok"]["readOnly"], false);
    }

    #[test]
    fn every_reading_command_leaves_out_what_an_agent_isnt_to_see() {
        let s = setup();
        fs::create_dir_all(s.root.join("Code")).unwrap();
        fs::write(s.root.join("Code/Code.md"), "SECRET").unwrap();
        fs::write(s.root.join("Code/.Later.md.icloud"), "stub").unwrap();
        fs::write(s.root.join(".notebookignore"), "Code/\n").unwrap();
        let answers = send(
            &s,
            &[
                json!({"id": 1, "cmd": "listTree"}),
                json!({"id": 2, "cmd": "pageTimes"}),
                json!({"id": 3, "cmd": "placeholders"}),
            ],
        );
        for answer in &answers {
            assert!(answer.get("ok").is_some() && !answer.to_string().contains("Code"), "{answer}");
        }
        let closed = one(&s, json!({"id": 1, "cmd": "readPage", "path": "Code/Code.md"}));
        assert_eq!(closed, json!({"id": 1, "error": {"kind": "notFound", "path": "Code/Code.md"}}));
        let never = one(&s, json!({"id": 1, "cmd": "readPage", "path": "Never/Was.md"}));
        assert_eq!(never, json!({"id": 1, "error": {"kind": "notFound", "path": "Never/Was.md"}}));
    }

    /// The answers to raw bytes on the pipe.
    fn send_raw(s: &Setup, input: &[u8]) -> Vec<Value> {
        let mut output = Vec::new();
        serve(input, &mut output, &s.root, &s.app_data, "c").unwrap();
        output.split(|&byte| byte == b'\n').filter(|line| !line.is_empty()).map(|line| serde_json::from_slice(line).unwrap()).collect()
    }

    #[test]
    fn a_broken_line_is_answered_and_the_next_one_is_read() {
        let s = setup();
        let good = b"{\"id\": 9, \"cmd\": \"readPage\", \"path\": \"Welcome.md\"}";
        let huge = [b"{\"id\": 1, \"cmd\": \"".as_slice(), &vec![b'x'; LONGEST_REQUEST], b"\"}"].concat();
        for bad in [b"not json".as_slice(), b"null", b"[1, 2]", b"\xff\xfe", b"{\"id\": 1, \"cmd\": \"\xff\"}", b"{\"id\": 1", &huge] {
            let answers = send_raw(&s, &[bad, b"\n", good].concat());
            let shown = String::from_utf8_lossy(&bad[..bad.len().min(40)]).into_owned();
            assert_eq!(answers.len(), 2, "{shown}: {answers:?}");
            assert_eq!(answers[0]["error"]["kind"], "badRequest", "{shown}");
            let unread = answers[0]["error"]["message"].as_str().unwrap().starts_with("longer than");
            assert_eq!(unread, bad.len() > LONGEST_REQUEST, "{shown}");
            assert_eq!(answers[1]["id"], 9, "{shown}");
            assert_eq!(answers[1]["ok"]["text"], "Hi\n", "{shown}");
        }
    }

    #[test]
    fn a_line_ends_only_at_a_line_feed() {
        let s = setup();
        // LINE SEPARATOR, PARAGRAPH SEPARATOR, NEXT LINE, a tab and quotes, as
        // a page pasted from the web can hold them, and a `null` between two.
        let text = format!("a{0}null{1}b{2}\r\n\x0b\x0c\"end\"", '\u{2028}', '\u{2029}', '\u{85}');
        fs::write(s.root.join("Clip.md"), &text).unwrap();
        let answers = send(&s, &[json!({"id": 1, "cmd": "readPage", "path": "Clip.md"}), json!({"id": 2, "cmd": "readPage", "path": "Welcome.md"})]);
        assert_eq!(answers[0]["ok"]["text"], Value::String(text));
        assert_eq!(answers[1]["ok"]["text"], "Hi\n");
    }

    #[test]
    fn a_workspace_of_a_newer_format_is_read() {
        let s = setup();
        fs::create_dir_all(s.root.join(".notebook-app")).unwrap();
        fs::write(s.root.join(".notebook-app/format.json"), br#"{"format": "99.0"}"#).unwrap();
        assert!(one(&s, json!({"id": 1, "cmd": "readPage", "path": "Welcome.md"})).get("ok").is_some());
        assert_eq!(one(&s, json!({"id": 2, "cmd": "readFormat"}))["ok"]["readOnly"], true);
    }

    /// Everything in the notebook and among the proposals, by path.
    fn whole(s: &Setup) -> std::collections::BTreeMap<PathBuf, Vec<u8>> {
        let mut out = std::collections::BTreeMap::new();
        let mut to_go = vec![s.root.clone(), s.app_data.clone()];
        while let Some(at) = to_go.pop() {
            if at.is_dir() {
                to_go.extend(fs::read_dir(&at).unwrap().map(|entry| entry.unwrap().path()));
            } else if let Ok(bytes) = fs::read(&at) {
                out.insert(at, bytes);
            }
        }
        out
    }

    /// The names of the window's commands, as lib.rs hands them to Tauri.
    fn window_commands() -> Vec<String> {
        let source = include_str!("lib.rs");
        let list = source.split("generate_handler![").nth(1).unwrap().split("])").next().unwrap();
        list.lines()
            .map(|line| line.trim().trim_end_matches(',').rsplit("::").next().unwrap().to_owned())
            .filter(|name| !name.is_empty() && !name.starts_with('#'))
            .collect()
    }

    #[test]
    fn no_request_reaches_a_command_of_the_windows_or_decides_about_a_proposal() {
        let s = setup();
        let version = hash(&s, "Welcome.md");
        let change = json!({"kind": "page", "page": "Welcome.md", "version": version, "text": "New\n"});
        let made = one(&s, json!({"id": 1, "cmd": "propose", "by": "a", "why": "w", "change": change}));
        let id = made["ok"]["id"].as_str().unwrap().to_owned();
        let file = proposals::Store::of(&s.app_data, &s.root).folder.join(format!("{id}.json"));
        let seen = fsops::hash_bytes(&fs::read(file).unwrap());
        let before = whole(&s);

        let window = window_commands();
        for name in ["proposal_accept", "proposal_reject", "write_page", "move_pages", "move_to_trash"] {
            assert!(window.iter().any(|command| command == name), "{name} isn't in lib.rs's list any more: {window:?}");
        }
        let earlier = ["undoCreate", "movePages", "writePage", "accept", "acceptProposal", "decide", "reject", "delete"];
        let camel = |name: &str| {
            let mut parts = name.split('_');
            let first = parts.next().unwrap_or_default().to_owned();
            parts.fold(first, |all, part| all + &part[..1].to_uppercase() + &part[1..])
        };
        let names = window.iter().flat_map(|name| [name.clone(), camel(name), camel(name).to_uppercase()]).chain(earlier.map(str::to_owned));
        let reads = ["listTree", "readPage", "readRootOrder", "readFormat"];
        let writes = json!([{"path": "Welcome.md", "text": "New\n", "expectedHash": version}]);
        for name in names.filter(|name| !reads.contains(&name.as_str())) {
            // With everything any of them could want. (The request's own id is
            // the proposal's: a command that takes an `id` would get it.)
            let request = json!({
                "id": id, "cmd": name, "proposal": id, "seen": seen, "workspace": s.root, "moves": [], "writes": writes, "at": "2026-12-22T15:00:00Z",
                "path": "Welcome.md", "text": "New\n", "expectedHash": version, "expected_hash": version, "keepMine": true, "paths": ["Welcome.md"],
                "by": "a", "why": "w", "change": {"kind": "accept", "id": id}, "entries": [], "name": "x", "dataBase64": "", "page": "Welcome.md", "baseHash": version,
            });
            let answer = one(&s, request);
            assert_eq!(answer["error"]["kind"], "badRequest", "{name}: {answer}");
            let why = answer["error"]["message"].as_str().unwrap();
            assert!(why.contains("unknown variant"), "{name} is a command here: {why}");
        }
        // Nor inside the two commands there are: a proposal says what to
        // change, never what was decided.
        for change in [
            json!({"kind": "accept", "id": id}),
            json!({"kind": "page", "page": "Welcome.md", "version": version, "text": "x\n", "decision": "accepted"}),
            json!({"kind": "page", "page": "Welcome.md", "version": version, "text": "x\n", "id": id}),
            json!([]),
            json!(null),
        ] {
            let answer = one(&s, json!({"id": 1, "cmd": "propose", "by": "a", "why": "w", "change": change}));
            assert_eq!(answer["error"]["kind"], "badRequest", "{change}: {answer}");
        }
        assert_eq!(whole(&s), before);
        assert_eq!(one(&s, json!({"id": 1, "cmd": "myProposals"}))["ok"][0]["state"], "waiting");
    }

    #[test]
    fn arguments() {
        let s = setup();
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        let (ws, data) = (s.root.to_str().unwrap(), s.app_data.to_str().unwrap());
        assert_eq!(parse_args(&args(&["--workspace", ws, "--app-data", data, "--client", "c"])), Ok((s.root.clone(), s.app_data.clone(), "c".to_owned())));
        assert!(parse_args(&args(&["--workspace", ws, "--app-data", data])).is_err());
        assert!(parse_args(&args(&["--workspace", ws, "--app-data", data, "--client", ""])).is_err());
        assert!(parse_args(&args(&["--workspace", ws])).is_err());
        assert!(parse_args(&args(&["--app-data", data])).is_err());
        assert!(parse_args(&args(&["--workspace", data, "--app-data", data, "--client", "c"])).is_err(), "not a folder yet");
        assert!(parse_args(&args(&["--workspace", ws, "--app-data", data, "--client", "c", "--delete"])).is_err());
        assert!(parse_args(&args(&["--workspace"])).is_err());
    }
}
