//! Test only, opt-in: the file operations on disk images of volumes the
//! temp folders of the other tests (the Mac's own disk, case-insensitive
//! APFS) can't stand in for. Needs macOS's hdiutil.
//! - exFAT, the usual format of USB drives shared with Windows: it has no
//!   hard links and refuses a rename that must not replace anything
//!   (ENOTSUP). Run with
//!   `RELIEVO_TEST_EXFAT=1 cargo test --manifest-path src-tauri/Cargo.toml exfat`.
//!   The same run checks the listing's frontmatter cache on FAT and exFAT,
//!   whose change time is only the modification time.
//! - Case-sensitive APFS, which (like Linux or a git checkout made there)
//!   can hold pages whose names differ only in letter case. Run with
//!   `RELIEVO_TEST_CASE_SENSITIVE=1 cargo test --manifest-path src-tauri/Cargo.toml case_sensitive`.
//! - A disk that is full half way through a move, or with no room left for what
//!   agents propose (proposals.rs). Run with
//!   `RELIEVO_TEST_FULL_DISK=1 cargo test --manifest-path src-tauri/Cargo.toml full_disk`.

use crate::fsops::{self, FsError, TrashKind, hash_bytes};
use crate::history::{self, Why};
use crate::pageops::{self, PageMove, PageWrite, TrashEventKind};
use crate::proposals;
use crate::recovery;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Whether the opt-in variable `name` is set to 1; says how to run the test
/// when it isn't.
fn opted_in(name: &str) -> bool {
    let on = std::env::var_os(name).is_some_and(|v| v == "1");
    if !on {
        eprintln!("skipped: {name}=1 runs this test on a disk image");
    }
    on
}

/// A disk image attached at a folder, detached again when dropped.
struct Volume {
    mount: PathBuf,
    _dir: tempfile::TempDir,
}

impl Volume {
    /// A new 32 MB disk image formatted as `format` (a name `hdiutil create
    /// -fs` knows), attached at a temp folder.
    fn new(format: &str) -> Volume {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("volume.dmg");
        let mount = dir.path().join("mnt");
        fs::create_dir(&mount).unwrap();
        let (image_path, mount_path) = (image.to_str().unwrap(), mount.to_str().unwrap());
        // An exFAT label holds at most 11 characters.
        hdiutil(&[
            "create", "-size", "32m", "-fs", format, "-volname", "Relievo", image_path,
        ]);
        hdiutil(&[
            "attach",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
            mount_path,
            image_path,
        ]);
        Volume { mount, _dir: dir }
    }
}

impl Drop for Volume {
    fn drop(&mut self) {
        // Before the temp folder that holds the image goes.
        let _ = Command::new("hdiutil")
            .args(["detach", "-force"])
            .arg(&self.mount)
            .output();
    }
}

fn hdiutil(args: &[&str]) {
    let out = Command::new("hdiutil")
        .args(args)
        .output()
        .expect("hdiutil runs");
    assert!(
        out.status.success(),
        "hdiutil {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn put(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// Every file (with its text) and empty folder (with a trailing '/') under
/// `dir`, without the `._` files macOS keeps extended attributes in on
/// volumes that have none of their own.
fn tree(dir: &Path) -> BTreeMap<String, String> {
    fn walk(dir: &Path, rel: &str, out: &mut BTreeMap<String, String>) {
        let mut empty = true;
        for entry in fs::read_dir(dir).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            if name.starts_with("._") {
                continue;
            }
            empty = false;
            let child = format!("{rel}{name}");
            let path = dir.join(&name);
            if path.is_dir() {
                walk(&path, &format!("{child}/"), out);
            } else {
                out.insert(child, fs::read_to_string(&path).unwrap());
            }
        }
        if empty && !rel.is_empty() {
            out.insert(rel.to_owned(), String::new());
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, "", &mut out);
    out
}

#[test]
fn file_operations_work_on_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();
    // What makes the volume worth testing: tempfile's fallback, a hard
    // link, can't work there.
    put(&root, "probe", "x");
    assert!(fs::hard_link(root.join("probe"), root.join("probe 2")).is_err());
    fs::remove_file(root.join("probe")).unwrap();
    // The app's data folder is on the Mac's own disk.
    let app_data = tempfile::tempdir().unwrap();
    let copies = recovery::copies_dir(app_data.path(), &root);
    let page = "Projects/Brief.md";

    // Keep mine over a page changed outside.
    put(&root, page, "outside\n");
    let kept = fsops::write_page(&root, page, "mine\n", &hash_bytes(b"loaded\n"), true, "S1")
        .expect("Keep mine");
    assert_eq!(
        kept.trashed.as_deref(),
        Some(".trash/S1 outside version/Projects/Brief.md")
    );

    // Edits the person discarded, as a copy.
    let discarded = fsops::save_to_trash(&root, page, TrashKind::UnsavedEdits, "S2", b"edits\n")
        .expect("save_to_trash");
    assert_eq!(discarded, ".trash/S2 unsaved edits/Projects/Brief.md");

    // A recovery copy moved to .trash ("Move to .trash" at launch).
    recovery::write(&copies, "s1", page, "my edits\n", "h", None).unwrap();
    let trashed = recovery::trash(&root, &copies, "s1", "S3").expect("recovery::trash");
    assert_eq!(
        trashed.as_deref(),
        Some(".trash/S3 unsaved edits/Projects/Brief.md")
    );

    // A recovery copy restored over a page that changed since.
    let base = hash_bytes(b"loaded\n");
    recovery::write(&copies, "s2", page, "restored\n", &base, None).unwrap();
    let restored = recovery::restore(&root, &copies, "s2", "S4").expect("recovery::restore");
    assert_eq!(
        restored.write.trashed.as_deref(),
        Some(".trash/S4 outside version/Projects/Brief.md")
    );
    assert!(recovery::list(&root, &copies).unwrap().is_empty());

    // Images added to the page; a taken name gets " (2)".
    let first = fsops::save_attachment(&root, page, "photo.png", b"one").expect("upload");
    let second = fsops::save_attachment(&root, page, "photo.png", b"two").expect("upload");
    assert_eq!(first, "Projects/Brief/_assets/photo.png");
    assert_eq!(second, "Projects/Brief/_assets/photo (2).png");

    // The page and its folder deleted.
    let deleted =
        fsops::move_to_trash(&root, &root, &[page, "Projects/Brief"], "S5").expect("move_to_trash");
    assert_eq!(deleted, ".trash/S5 deleted");

    let expected: BTreeMap<String, String> = [
        (".trash/S1 outside version/Projects/Brief.md", "outside\n"),
        (".trash/S2 unsaved edits/Projects/Brief.md", "edits\n"),
        (".trash/S3 unsaved edits/Projects/Brief.md", "my edits\n"),
        (".trash/S4 outside version/Projects/Brief.md", "mine\n"),
        (
            ".trash/S5 deleted/.notebook-deleted.json",
            "{\"deleted\":[\"Projects/Brief.md\",\"Projects/Brief\"]}\n",
        ),
        (".trash/S5 deleted/Projects/Brief.md", "restored\n"),
        (".trash/S5 deleted/Projects/Brief/_assets/photo.png", "one"),
        (
            ".trash/S5 deleted/Projects/Brief/_assets/photo (2).png",
            "two",
        ),
        ("Projects/", ""),
    ]
    .into_iter()
    .map(|(path, text)| (path.to_owned(), text.to_owned()))
    .collect();
    // No temp file is left behind either.
    assert_eq!(tree(&root), expected);
}

/// Earlier versions of pages (history.rs) where no rename refuses to replace
/// and no hard link can be made.
#[test]
fn versions_are_kept_and_follow_their_page_on_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("Notes");
    put(&root, "Work/Brief.md", "now\n");
    let at = |minute: u32| history::clock::at(&format!("2026-12-22 14.{minute:02}.00 +0200"));
    history::keep(&root, "Work/Brief.md", b"one\n", Why::First, at(0)).unwrap();
    history::keep(&root, "Work/Brief.md", b"two\n", Why::Left, at(1)).unwrap();
    // The first one's text again: its file takes the new moment.
    history::keep(&root, "Work/Brief.md", b"one\n", Why::Outside(None), at(2)).unwrap();
    let mv = PageMove { from: "Work/Brief.md".into(), to: "Plans/Brief.md".into(), join: false };
    pageops::move_pages(&root, &root, &[mv], &[]).unwrap();
    let deleted = fsops::move_to_trash(&root, &root, &["Plans/Brief.md"], "S1").unwrap();
    let kept: Vec<(String, String)> = tree(&root).into_iter().filter(|(path, _)| path.contains("history/") && path.ends_with(".md")).collect();
    let version = |name: &str, text: &str| (format!(".notebook-app/history/{deleted}/Plans/Brief.md/2026-12-22 14.{name}.md"), text.to_owned());
    assert_eq!(kept, [version("01.00 +0200 after editing", "two\n"), version("02.00 +0200 before it was changed outside", "one\n")]);
}

/// How another program makes a file of a trash copy's name in `race`.
#[derive(Clone, Copy, Debug)]
enum Writer {
    /// Creates it only while the name is free (O_EXCL), as this app does.
    Exclusive,
    /// Creates it, or empties what is there, and writes into it.
    Plain,
    /// Writes a temp file of its own and renames that over the name.
    RenameOver,
}

/// What the rounds of `race` came to.
#[derive(Default)]
struct Race {
    /// Rounds where the other program made its file, the copy went in all
    /// the same and the name holds the copy: the other file was replaced.
    replaced: Vec<u64>,
    /// Rounds where the copy failed though the name doesn't hold the other
    /// file (nothing was in the way).
    failed: Vec<String>,
    /// Rounds that left something other than one whole file there, the
    /// copy or the other program's.
    left: Vec<String>,
}

/// Another program makes a file of a trash copy's name with `writer` while
/// the copy is put in place, at delays that cover the whole write, 600
/// rounds on `root` (which holds `P.md`).
fn race(root: &Path, writer: Writer) -> Race {
    let ours = vec![b'o'; 4096];
    let mut race = Race::default();
    for round in 0..600_u64 {
        let stamp = format!("{writer:?} {round}");
        let event = root.join(format!(".trash/{stamp} unsaved edits"));
        let dest = event.join("P.md");
        let done = Arc::new(AtomicBool::new(false));
        let other = {
            let (done, event, dest) = (Arc::clone(&done), event.clone(), dest.clone());
            let delay = Duration::from_micros(round % 120 * 150);
            thread::spawn(move || {
                // Waits until the copy's temp file holds all its bytes...
                loop {
                    if done.load(Ordering::SeqCst) {
                        return false;
                    }
                    let full = fs::read_dir(&event).is_ok_and(|entries| {
                        entries.flatten().any(|e| {
                            e.file_name().to_string_lossy().ends_with(".tmp")
                                && e.metadata().is_ok_and(|m| m.len() == 4096)
                        })
                    });
                    if full {
                        break;
                    }
                }
                // ...then a little longer, and makes its own file there.
                let start = Instant::now();
                while start.elapsed() < delay {}
                let made = match writer {
                    Writer::Exclusive => fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&dest)
                        .and_then(|mut file| file.write_all(b"theirs")),
                    Writer::Plain => fs::write(&dest, b"theirs"),
                    Writer::RenameOver => {
                        let tmp = event.join("theirs~");
                        fs::write(&tmp, b"theirs").and_then(|()| fs::rename(&tmp, &dest))
                    }
                };
                made.is_ok()
            })
        };
        let saved = fsops::save_to_trash(root, "P.md", TrashKind::UnsavedEdits, &stamp, &ours);
        done.store(true, Ordering::SeqCst);
        let theirs_made = other.join().unwrap();
        let there = fs::read(&dest).ok();
        let holds_ours = there.as_deref() == Some(&ours[..]);
        let holds_theirs = there.as_deref() == Some(&b"theirs"[..]);
        match &saved {
            Ok(_) if theirs_made && holds_ours => race.replaced.push(round),
            Err(e) if !holds_theirs => race.failed.push(format!("round {round}: {e}")),
            _ => {}
        }
        let entries: Vec<String> = fs::read_dir(&event)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|name| !name.starts_with("._"))
                    .collect()
            })
            .unwrap_or_default();
        if !(holds_ours || holds_theirs) || entries != ["P.md"] {
            race.left.push(format!("round {round}: {entries:?}, {there:?}"));
        }
    }
    race
}

/// A trash copy never replaces a file that another program makes with its
/// name at the same moment, when that program creates it exclusively, as
/// this app does. exFAT has no rename that refuses to replace, so the copy
/// first claims its name with an exclusive create: such a file either gets
/// the name first (then the copy fails) or is refused. With a check and
/// then a plain rename instead, the other file was replaced in 10 to 23 of
/// these 600 rounds on a MacBook (review, 2026-10-26).
///
/// What the claim can't do, pinned so the docs that say so stay true: a
/// program that writes the name without that check (a plain create, or a
/// temp file of its own renamed over it) can still lose its file to the
/// copy: in about one round in seven and one in three so far. Nothing
/// writes in a trash event folder made a moment before, so the docs call
/// this practically out of reach. Every round still ends with one whole
/// file there, the copy or the other program's.
#[test]
fn trash_copies_racing_other_programs_on_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();

    // A file that is there already stays, and no temp file is left behind.
    put(&root, "event/Brief.md", "theirs\n");
    assert!(fsops::write_new_file(&root.join("event/Brief.md"), b"ours\n").is_err());
    let only_theirs = BTreeMap::from([("event/Brief.md".to_owned(), "theirs\n".to_owned())]);
    assert_eq!(tree(&root), only_theirs);

    put(&root, "P.md", "page\n");
    for writer in [Writer::Exclusive, Writer::Plain, Writer::RenameOver] {
        let race = race(&root, writer);
        eprintln!(
            "{writer:?}: the other program's file was replaced in {} of 600 rounds",
            race.replaced.len()
        );
        assert!(
            race.failed.is_empty(),
            "{writer:?}: copies failed with nothing in the way:\n{}",
            race.failed.join("\n")
        );
        assert!(
            race.left.is_empty(),
            "{writer:?}: rounds that left something else:\n{}",
            race.left.join("\n")
        );
        match writer {
            Writer::Exclusive => assert!(
                race.replaced.is_empty(),
                "another program's file was replaced in rounds {:?}",
                race.replaced
            ),
            // If this ever fails, the copy protects such writers too: the
            // doc of fsops::rename_over_claim and docs/format-gaps.md can
            // say so.
            Writer::Plain | Writer::RenameOver => assert!(
                !race.replaced.is_empty(),
                "{writer:?}: no round replaced the other program's file"
            ),
        }
    }
}

/// `time` to the whole even second before it, which FAT can hold exactly.
fn even_second(time: SystemTime) -> SystemTime {
    let secs = time.duration_since(UNIX_EPOCH).unwrap().as_secs();
    UNIX_EPOCH + Duration::from_secs(secs - secs % 2)
}

fn set_modified(path: &Path, time: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

/// The listing's frontmatter cache where the change time is only the
/// modification time (FAT keeps it to 2 s, exFAT to 10 ms), so a program
/// that sets the time back after a rewrite leaves it as it was. What still
/// tells: the file number of a temp file renamed over the page, and for a
/// page modified less than 2 s before a listing (here a time ahead of the
/// clock, so the test doesn't depend on when it runs), that the next
/// listing reads it again (fsops::SETTLED). On FAT a page written again in
/// place keeps its file number, so only that rule tells there.
#[test]
fn the_listing_cache_on_fat_and_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    for format in ["MS-DOS", "ExFAT"] {
        let volume = Volume::new(format);
        let root = volume.mount.join("Notes");
        fs::create_dir(&root).unwrap();
        let (page, temp) = (root.join("Plan.md"), root.join("Plan.tmp"));
        let block = |title: &str| Some(format!("---\ntitle: {title}\n---\n"));
        let mut cache = fsops::HeadCache::default();
        let mut listed = || {
            let tree = fsops::list_tree(&root, &mut cache).unwrap();
            let page = tree.into_iter().find(|e| e.name == "Plan.md").unwrap();
            page.frontmatter
        };

        // A page modified an hour ago, written again through a temp file
        // renamed over it, its time set back (rsync -t, a backup restore).
        let old = even_second(SystemTime::now() - Duration::from_secs(3600));
        put(&root, "Plan.md", "---\ntitle: One\n---\n");
        set_modified(&page, old);
        assert_eq!(listed(), block("One"), "{format}");
        put(&root, "Plan.tmp", "---\ntitle: Two\n---\n");
        set_modified(&temp, old);
        fs::rename(&temp, &page).unwrap();
        assert_eq!(listed(), block("Two"), "{format}");

        // A page modified just before a listing, written again in place
        // within the volume's time resolution (here: its time set again).
        let ahead = even_second(SystemTime::now() + Duration::from_secs(60));
        put(&root, "Plan.md", "---\ntitle: Six\n---\n");
        set_modified(&page, ahead);
        assert_eq!(listed(), block("Six"), "{format}");
        put(&root, "Plan.md", "---\ntitle: Ten\n---\n");
        set_modified(&page, ahead);
        assert_eq!(listed(), block("Ten"), "{format}");
    }
}

/// Pages whose names differ only in letter case each keep their own folder
/// (owner, 2026-10-26): `notes/` is named exactly like `notes.md`, so it is
/// never `Notes.md`'s, whose first upload makes `Notes/`. A folder that only
/// a letter-case twin could own still counts as its folder.
#[test]
fn case_twins_keep_their_own_folders_on_case_sensitive_apfs() {
    if !opted_in("RELIEVO_TEST_CASE_SENSITIVE") {
        return;
    }
    let volume = Volume::new("Case-sensitive APFS");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();
    put(&root, "Notes.md", "upper\n");
    put(&root, "notes.md", "lower\n");
    put(&root, "notes/Child.md", "child\n");
    put(&root, "Projects.md", "");
    put(&root, "projects/Child.md", "");
    // What makes the volume worth testing: both pages are there.
    assert_eq!(
        fs::read_to_string(root.join("Notes.md")).unwrap(),
        "upper\n"
    );

    let upper = fsops::save_attachment(&root, "Notes.md", "a.png", b"one").expect("upload");
    let lower = fsops::save_attachment(&root, "notes.md", "b.png", b"two").expect("upload");
    let twin = fsops::save_attachment(&root, "Projects.md", "c.png", b"three").expect("upload");
    assert_eq!(upper, "Notes/_assets/a.png");
    assert_eq!(lower, "notes/_assets/b.png");
    assert_eq!(twin, "projects/_assets/c.png");

    let expected: BTreeMap<String, String> = [
        ("Notes.md", "upper\n"),
        ("Notes/_assets/a.png", "one"),
        ("notes.md", "lower\n"),
        ("notes/Child.md", "child\n"),
        ("notes/_assets/b.png", "two"),
        ("Projects.md", ""),
        ("projects/Child.md", ""),
        ("projects/_assets/c.png", "three"),
    ]
    .into_iter()
    .map(|(path, text)| (path.to_owned(), text.to_owned()))
    .collect();
    assert_eq!(tree(&root), expected);
}

fn page_move(from: &str, to: &str) -> PageMove {
    PageMove {
        join: false,
        from: from.to_owned(),
        to: to.to_owned(),
    }
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| !name.starts_with("._"))
        .collect();
    names.sort();
    names
}

/// The page operations on exFAT, the usual format of USB drives shared with
/// Windows: no hard links, no rename that refuses to replace, and a disk that
/// ignores letter case, so a rename in letter case only takes the temp-name
/// path. Create, rename with a link rewrite, move to another depth, delete,
/// restore, and a restore onto a taken name.
#[test]
fn page_operations_work_on_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();

    let notes = "[A](Projects/Client%20A.md)\n";
    pageops::create_page(&root, &root, "Notes.md", notes, &[]).expect("create");
    pageops::create_page(&root, &root, "Projects.md", "", &[]).expect("create");
    pageops::create_page(&root, &root, "Projects/Client A.md", "brief\n", &[]).expect("create in a new folder");
    assert_eq!(
        fsops::save_attachment(&root, "Projects/Client A.md", "p.png", b"image").expect("upload"),
        "Projects/Client A/_assets/p.png"
    );

    // A rename, with the page that links to it rewritten as one operation.
    let renamed = "[A](Projects/Client%20B.md)\n";
    let written = pageops::move_pages(
        &root,
        &root,
        &[
            page_move("Projects/Client A.md", "Projects/Client B.md"),
            page_move("Projects/Client A", "Projects/Client B"),
        ],
        &[PageWrite {
            path: "Notes.md".to_owned(),
            text: renamed.to_owned(),
            expected_hash: hash_bytes(notes.as_bytes()),
        }],
    )
    .expect("rename");
    assert_eq!(written[0].path, "Notes.md");

    // A rename in letter case only: the disk sees one name.
    pageops::move_pages(&root, &root, &[page_move("Notes.md", "NOTES.md")], &[]).expect("letter case");
    assert!(names_in(&root).contains(&"NOTES.md".to_owned()));
    assert!(!names_in(&root).contains(&"Notes.md".to_owned()));

    // To the top level, with its folder.
    pageops::move_pages(
        &root,
        &root,
        &[
            page_move("Projects/Client B.md", "Client B.md"),
            page_move("Projects/Client B", "Client B"),
        ],
        &[],
    )
    .expect("move");

    // Delete and restore.
    let event = fsops::move_to_trash(&root, &root, &["Client B.md", "Client B"], "2026-11-03 18.00.00").expect("delete");
    assert_eq!(event, ".trash/2026-11-03 18.00.00 deleted");
    let listed = pageops::list_trash(&root).expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].kind, TrashEventKind::Deleted);
    assert_eq!(
        listed[0].deleted.as_deref(),
        Some(&["Client B.md".to_owned(), "Client B".to_owned()][..])
    );

    // A restore never replaces: the name is taken now, and nothing moves.
    pageops::create_page(&root, &root, "client b.md", "new\n", &[]).expect("create");
    let before = tree(&root);
    let refused = pageops::restore_pages(
        &root,
        &root,
        &[page_move(".trash/2026-11-03 18.00.00 deleted/Client B.md", "Client B.md")],
        &[],
    );
    assert!(matches!(refused, Err(FsError::AlreadyExists { .. })), "{refused:?}");
    assert_eq!(tree(&root), before);
    fsops::move_to_trash(&root, &root, &["client b.md"], "2026-11-03 18.00.01").expect("delete");

    pageops::restore_pages(
        &root,
        &root,
        &[
            page_move(".trash/2026-11-03 18.00.00 deleted/Client B.md", "Client B.md"),
            page_move(".trash/2026-11-03 18.00.00 deleted/Client B", "Client B"),
        ],
        &[],
    )
    .expect("restore");

    // No temp file is left behind, and the emptied event is gone.
    let expected: BTreeMap<String, String> = [
        (
            ".trash/2026-11-03 18.00.01 deleted/.notebook-deleted.json",
            "{\"deleted\":[\"client b.md\"]}\n",
        ),
        (".trash/2026-11-03 18.00.01 deleted/client b.md", "new\n"),
        ("Client B.md", "brief\n"),
        ("Client B/_assets/p.png", "image"),
        ("NOTES.md", renamed),
        ("Projects.md", ""),
    ]
    .into_iter()
    .map(|(path, text)| (path.to_owned(), text.to_owned()))
    .collect();
    assert_eq!(tree(&root), expected);

    // A subpage restored before its parent, whose folder went empty in its
    // delete: the parent takes the live folder. The empty folder its delete
    // took along stays in its event with the marker (core rule 3), and the
    // AppleDouble files macOS keeps next to folders here stay with what they
    // belong to; the subpage's own event goes whole.
    pageops::create_page(&root, &root, "Archive.md", "a\n", &[]).expect("create");
    pageops::create_page(&root, &root, "Archive/Note.md", "n\n", &[]).expect("create");
    let child = fsops::move_to_trash(&root, &root, &["Archive/Note.md"], "2026-11-03 18.00.02").expect("delete the subpage");
    let parent = fsops::move_to_trash(&root, &root, &["Archive.md", "Archive"], "2026-11-03 18.00.03").expect("delete the parent");
    assert!(names_in(&root.join(&parent)).contains(&"Archive".to_owned()), "the parent's delete took its empty folder");
    pageops::restore_pages(&root, &root, &[page_move(&format!("{child}/Archive/Note.md"), "Archive/Note.md")], &[])
        .expect("restore the subpage");
    pageops::restore_pages(&root, &root, &[page_move(&format!("{parent}/Archive.md"), "Archive.md")], &[])
        .expect("restore the parent");
    let mut seen = tree(&root);
    assert_eq!(seen.remove("Archive.md").as_deref(), Some("a\n"));
    assert_eq!(seen.remove("Archive/Note.md").as_deref(), Some("n\n"));
    // The parent's event keeps its empty folder and marker (and on exFAT
    // the `._` files macOS keeps next to them); nothing else is left.
    let parent_rel = format!("{parent}/");
    let left: Vec<String> = seen.keys().filter(|rel| rel.starts_with(&parent_rel)).cloned().collect();
    for rel in &left {
        seen.remove(rel);
    }
    assert_eq!(seen, expected, "something besides the parent's event is left in .trash/");
    let kept: Vec<&str> = left.iter().map(|rel| &rel[parent_rel.len()..]).filter(|name| !name.starts_with("._")).collect();
    assert_eq!(kept, vec![fsops::DELETED_MARKER, "Archive/"], "the parent's event, as its delete left it");
    assert!(!root.join(&child).exists(), "the subpage's event is left");
}

/// The page operations where letter-case twins can exist: a name counts as
/// taken ignoring letter case (FORMAT "File names"), and an operation on one
/// twin never touches the other or its folder.
#[test]
fn page_operations_leave_case_twins_alone_on_case_sensitive_apfs() {
    if !opted_in("RELIEVO_TEST_CASE_SENSITIVE") {
        return;
    }
    let volume = Volume::new("Case-sensitive APFS");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();
    put(&root, "Notes.md", "upper\n");
    put(&root, "Notes/Child.md", "upper child\n");
    put(&root, "notes.md", "lower\n");
    put(&root, "notes/Child.md", "lower child\n");
    put(&root, "Other.md", "other\n");
    put(&root, "Solo.md", "solo\n");

    // A name a twin holds is taken, for a new page and for a move.
    assert!(matches!(
        pageops::create_page(&root, &root, "NOTES.md", "", &[]),
        Err(FsError::AlreadyExists { .. })
    ));
    assert!(matches!(
        pageops::move_pages(&root, &root, &[page_move("Other.md", "NOTES.md")], &[]),
        Err(FsError::AlreadyExists { .. })
    ));

    // A rename in letter case only, on a disk that tells the two apart.
    pageops::move_pages(&root, &root, &[page_move("Solo.md", "SOLO.md")], &[]).expect("letter case");

    // One twin renamed: the other stays, with its own folder.
    pageops::move_pages(
        &root,
        &root,
        &[
            page_move("Notes.md", "Renamed.md"),
            page_move("Notes", "Renamed"),
        ],
        &[],
    )
    .expect("rename a twin");

    // The other deleted and restored: it comes back as it was spelled.
    let event = fsops::move_to_trash(&root, &root, &["notes.md", "notes"], "S1").expect("delete");
    assert_eq!(event, ".trash/S1 deleted");
    pageops::restore_pages(
        &root,
        &root,
        &[
            page_move(".trash/S1 deleted/notes.md", "notes.md"),
            page_move(".trash/S1 deleted/notes", "notes"),
        ],
        &[],
    )
    .expect("restore");

    let expected: BTreeMap<String, String> = [
        ("Other.md", "other\n"),
        ("Renamed.md", "upper\n"),
        ("Renamed/Child.md", "upper child\n"),
        ("SOLO.md", "solo\n"),
        ("notes.md", "lower\n"),
        ("notes/Child.md", "lower child\n"),
    ]
    .into_iter()
    .map(|(path, text)| (path.to_owned(), text.to_owned()))
    .collect();
    let mut seen = tree(&root);
    // `.trash/` itself stays once it has been made.
    assert_eq!(seen.remove(".trash/").as_deref(), Some(""));
    assert_eq!(seen, expected);
}

/// A folder the app stays out of (ignored.rs) on a disk where `Code.md` and
/// `code.md` are two files: only the one the listing shows is its own page.
#[test]
fn only_the_listed_file_is_an_ignored_folders_own_page_on_case_sensitive_apfs() {
    if !opted_in("RELIEVO_TEST_CASE_SENSITIVE") {
        return;
    }
    let volume = Volume::new("Case-sensitive APFS");
    let root = &volume.mount;
    put(root, ".notebookignore", "Code/\nbig/\nKEYS.md\nWork/plan/\nGone/\n");
    let twins = ["Code/code.md", "Code/CODE.MD", "Code/Code.MD", "Code/cOdE.md", "Big/big.md", "Work/Plan/plan.md"];
    put(root, "Code/Code.md", "own\n");
    for twin in &twins[..3] {
        put(root, twin, "another\n");
    }
    put(root, "Big/big.md", "another\n");
    put(root, "Keys.md", "KEY=1\n");
    put(root, "Work/Plan/a.md", "a\n");
    put(root, "Page.md", "p\n");

    let mut listed = Vec::new();
    fn flat(entries: &[fsops::TreeEntry], out: &mut Vec<String>) {
        for entry in entries {
            out.push(entry.path.clone());
            flat(entry.children.as_deref().unwrap_or_default(), out);
        }
    }
    flat(&fsops::list_tree(root, &mut fsops::HeadCache::default()).unwrap(), &mut listed);
    listed.retain(|path| !path.starts_with('.'));
    assert_eq!(listed, ["Big", "Code", "Code/Code.md", "Page.md", "Work", "Work/Plan"]);
    assert_eq!(fsops::read_page(root, "Code/Code.md").unwrap().text, "own\n");

    let before = tree(root);
    let refused = |what: &str, result: Result<(), FsError>| assert!(matches!(result, Err(FsError::Ignored { .. })), "{what}: {result:?}");
    let moved = |from: &str, to: &str| pageops::move_pages(root, root, &[page_move(from, to)], &[]).map(drop);
    for twin in twins {
        let hash = hash_bytes(b"another\n");
        refused(twin, fsops::read_page(root, twin).map(drop));
        refused(twin, fsops::write_page(root, twin, "new\n", &hash, true, "S").map(drop));
        refused(twin, pageops::create_page(root, root, twin, "new\n", &[]).map(drop));
        refused(twin, crate::media::workspace_file(root, &format!("/{twin}")).map(drop));
        refused(twin, fsops::move_to_trash(root, root, &[twin], "S").map(drop));
        refused(twin, moved(twin, "Out.md"));
        refused(twin, moved("Page.md", twin));
    }
    // Every spelling of a file a line names, as of a folder.
    refused("Keys.md", fsops::read_page(root, "Keys.md").map(drop));
    assert_eq!(tree(root), before);
    // Lines that hide something under another spelling do something.
    let unused = crate::ignored::unused(root).unwrap();
    assert_eq!(unused.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["Gone/"]);
}

/// Fills the volume at `mount`, to the last byte a file can take.
fn fill(mount: &Path) {
    let mut file = fs::File::create(mount.join("filler")).unwrap();
    for size in [1024 * 1024, 4096, 1] {
        let piece = vec![0u8; size];
        while file.write_all(&piece).and_then(|()| file.sync_all()).is_ok() {}
    }
}

#[test]
fn on_a_full_disk_nothing_is_half_proposed_or_half_accepted() {
    if !opted_in("RELIEVO_TEST_FULL_DISK") {
        return;
    }
    let volume = Volume::new("APFS");
    let (root, app_data) = (volume.mount.join("ws"), volume.mount.join("app-data"));
    let text = "x".repeat(300_000);
    put(&root, "Page.md", "old\n");
    let store = proposals::Store::of(&app_data, &root);
    let draft = |page: &str| proposals::Draft::New { page: page.into(), text: text.clone(), name: None };
    let now = chrono::Utc::now();
    let made = proposals::propose(&root, &store, proposals::Client { id: "a", says: "a" }, "A new page.", draft("Big.md"), None, now).unwrap();
    let edit = proposals::Draft::Page { page: "Page.md".into(), version: hash_bytes(b"old\n"), text: Some(text.clone()), to: None, name: None };
    let longer = proposals::propose(&root, &store, proposals::Client { id: "a", says: "a" }, "A longer text.", edit, None, now).unwrap();
    let listed = || serde_json::to_value(proposals::list(&root, &store).unwrap()).unwrap();
    let shown = |id: &str, what: &str| serde_json::to_value(proposals::show(&root, &store, id).unwrap()).unwrap()[what].as_str().unwrap().to_owned();
    let (notebook, before) = (tree(&root), listed());
    fill(&volume.mount);

    let refused = proposals::propose(&root, &store, proposals::Client { id: "a", says: "a" }, "One more page.", draft("More.md"), None, now);
    assert!(matches!(refused, Err(FsError::Io { .. })), "{refused:?}");
    let accept = |id: &str, writes: &[PageWrite]| proposals::accept(&root, &root, &store, id, &shown(id, "seen"), &shown(id, "notebook"), &[], writes, &[], None, "t");
    let new_page = accept(&made.id, &[]);
    assert!(new_page.is_err(), "{new_page:?}");
    let edited = accept(&longer.id, &[PageWrite { path: "Page.md".into(), text: text.clone(), expected_hash: hash_bytes(b"old\n") }]);
    assert!(edited.is_err(), "{edited:?}");
    assert_eq!(tree(&root), notebook);
    assert_eq!(listed(), before);

    // Room again: the same proposals go through.
    fs::remove_file(volume.mount.join("filler")).unwrap();
    accept(&made.id, &[]).unwrap();
    assert_eq!(fs::read_to_string(root.join("Big.md")).unwrap(), text);
}

// Review of 2026-12-22, finding 1: the move is made and the page gets its new
// text, the next page's doesn't fit, and neither does the page's old text: the
// page goes back with links written for the place it didn't reach.
#[test]
fn a_full_disk_while_another_program_has_the_page_open_is_not_said_to_have_changed_nothing() {
    if !opted_in("RELIEVO_TEST_FULL_DISK") {
        return;
    }
    let volume = Volume::new("HFS+");
    let root = volume.mount.join("Notes");
    put(&root, "Sub/Other.md", "o\n");
    let app_data = tempfile::tempdir().unwrap();
    let journal = app_data.path().join("journal/ws.json");
    let big = |link: &str, c: char| format!("{link}\n{}", c.to_string().repeat(300_000));
    let (a_old, a_new) = (big("[home](./Home.md)", 'a'), big("[home](../Home.md)", 'a'));
    let (home_old, home_new) = (big("[A](./A.md)", 'h'), big("[A](./Sub/A.md)", 'h'));
    put(&root, "A.md", &a_old);
    put(&root, "Home.md", &home_old);
    let before = tree(&root);
    // The version a save replaces keeps its space until the program that has
    // it open lets go.
    let held = fs::File::open(root.join("A.md")).unwrap();
    // About 450 KB stay free: room for one page's new text, not two.
    let ballast = volume.mount.join("ballast.bin");
    fs::write(&ballast, vec![b'b'; 450_000]).unwrap();
    let mut filler = fs::File::create(volume.mount.join("filler.bin")).unwrap();
    for chunk in [1 << 20, 1 << 16, 1 << 12, 1 << 9] {
        let block = vec![b'f'; chunk];
        while filler.write_all(&block).is_ok() && filler.sync_all().is_ok() {}
    }
    drop(filler);
    fs::remove_file(&ballast).unwrap();

    let moves = [page_move("A.md", "Sub/A.md")];
    let page_write = |path: &str, text: &str, old: &str| PageWrite {
        path: path.into(),
        text: text.into(),
        expected_hash: hash_bytes(old.as_bytes()),
    };
    let writes = [page_write("A.md", &a_new, &a_old), page_write("Home.md", &home_new, &home_old)];
    let failed = pageops::move_pages_journaled(&root, &root, &moves, &writes, Some(&journal));
    let Err(FsError::HalfDone { moved, written, kept, .. }) = failed else {
        panic!("the disk let it through, or all of it back: {failed:?}");
    };
    assert_eq!((moved.len(), written, kept), (0, vec!["A.md".to_owned()], true));
    assert_ne!(tree(&root), before);
    let status = pageops::journal_status(&root, &journal).unwrap();
    assert!(!status.none_done && status.written_before == 1, "{status:?}");

    // Once there is room, Try again finishes it.
    drop(held);
    fs::remove_file(volume.mount.join("filler.bin")).unwrap();
    let finished = pageops::finish_journal(&root, &journal).unwrap();
    assert!(!finished.kept && !journal.exists(), "{finished:?}");
    assert_eq!(fs::read_to_string(root.join("Sub/A.md")).unwrap(), a_new);
    assert_eq!(fs::read_to_string(root.join("Home.md")).unwrap(), home_new);
}

/// A copy of a page with its folder (pageops/duplicate.rs) on a disk whose renames
/// can't be told not to replace anything.
#[test]
fn a_page_is_copied_with_its_folder_on_exfat() {
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("ws");
    put(&root, "Plan.md", "[s](./Plan/Sub.md)\n");
    put(&root, "Plan/Sub.md", "sub\n");
    put(&root, "Plan/_assets/a.png", "png");
    let page = |path: &str, text: &str, was: &str| crate::pageops::PageWrite { path: path.into(), text: text.into(), expected_hash: fsops::hash_bytes(was.as_bytes()) };
    let pages = [page("Plan.md", "[s](./Plan copy/Sub.md)\n", "[s](./Plan/Sub.md)\n"), page("Plan/Sub.md", "sub\n", "sub\n")];
    let before = tree(&root);
    crate::pageops::duplicate_page(&root, &root, "Plan.md", "Plan copy.md", &pages, &[], None).unwrap();
    let mut wanted = before.clone();
    wanted.insert("Plan copy.md".into(), "[s](./Plan copy/Sub.md)\n".into());
    wanted.insert("Plan copy/Sub.md".into(), "sub\n".into());
    wanted.insert("Plan copy/_assets/a.png".into(), "png".into());
    assert_eq!(tree(&root), wanted);
    // Its name taken meanwhile: nothing is replaced, and nothing is left.
    assert!(crate::pageops::duplicate_page(&root, &root, "Plan.md", "Plan copy.md", &pages, &[], None).is_err());
    assert_eq!(tree(&root), wanted);
}

/// Writing pages over and renaming them on a drive that can neither exchange two
/// files nor rename in a step that refuses (fsops::put_over, rename_where_nothing_is):
/// it is looked at right before, and nothing found then is replaced.
#[test]
fn writes_and_renames_keep_what_another_program_wrote_on_exfat() {
    use crate::fsops::between;
    if !opted_in("RELIEVO_TEST_EXFAT") {
        return;
    }
    let volume = Volume::new("ExFAT");
    let root = volume.mount.join("Notes");
    fs::create_dir(&root).unwrap();
    let page = root.join("Page.md");
    let theirs = |file: &Path| {
        let file = file.to_path_buf();
        move || fs::write(&file, "theirs\n").unwrap()
    };
    let refused = Err(FsError::Conflict { deleted: false });
    // Up to the last look: a page operation's write, a save, a new page.
    for step in ["asked", "checked again"] {
        put(&root, "Page.md", "one\n");
        between::at(step, theirs(&page));
        assert_eq!(fsops::replace_unchanged(&root, &page, b"one\n", b"mine\n"), refused, "{step}");
        assert_eq!(fs::read(&page).unwrap(), b"theirs\n", "{step}");
    }
    put(&root, "Page.md", "one\n");
    between::at("checked", theirs(&page));
    assert_eq!(fsops::write_page(&root, "Page.md", "mine\n", &hash_bytes(b"one\n"), false, "S").map(|_| ()), refused);
    // With nobody there it is written.
    put(&root, "Page.md", "one\n");
    assert_eq!(fsops::replace_unchanged(&root, &page, b"one\n", b"mine\n"), Ok(()));
    assert_eq!(fs::read(&page).unwrap(), b"mine\n");
    // A name taken right before the rename.
    let to = root.join("New.md");
    between::at("free", theirs(&to));
    assert!(fsops::rename_new(&page, &to).is_err());
    assert_eq!((fs::read(&page).unwrap(), fs::read(&to).unwrap()), (b"mine\n".to_vec(), b"theirs\n".to_vec()));
    fs::remove_file(&to).unwrap();
    assert_eq!(fsops::rename_new(&page, &to), Ok(()));
    assert_eq!(tree(&root).keys().collect::<Vec<_>>(), ["New.md"], "no temp file left");
}

/// On a disk that tells letter case apart a page of the same name in another letter
/// case is another page: a proposal about one says nothing of the other.
#[test]
fn proposals_tell_case_twins_apart_on_case_sensitive_apfs() {
    if !opted_in("RELIEVO_TEST_CASE_SENSITIVE") {
        return;
    }
    let volume = Volume::new("Case-sensitive APFS");
    let (root, app_data) = (volume.mount.join("Notes"), volume.mount.join("app-data"));
    put(&root, "Plan.md", "big\n");
    put(&root, "plan.md", "small\n");
    let store = proposals::Store::of(&app_data, &root);
    let client = proposals::Client { id: "a", says: "a" };
    let now = "2026-12-23T10:00:00Z".parse().unwrap();
    let draft = |page: &str, old: &str| proposals::Draft::Page { page: page.into(), version: hash_bytes(old.as_bytes()), text: Some(format!("{old}more\n")), to: None, name: None };
    let made = proposals::propose(&root, &store, client, "Test.", draft("plan.md", "small\n"), None, now).unwrap();
    let state = || serde_json::to_value(proposals::list(&root, &store).unwrap()).unwrap()["proposals"][0]["state"].clone();
    assert_eq!(state(), "waiting");
    let shown = serde_json::to_value(proposals::show(&root, &store, &made.id).unwrap()).unwrap();
    let writes = [PageWrite { path: "plan.md".into(), text: "small\nmore\n".into(), expected_hash: hash_bytes(b"small\n") }];
    let text = |key: &str| shown[key].as_str().unwrap();
    proposals::accept(&root, &root, &store, &made.id, text("seen"), text("notebook"), &[], &writes, &[], None, "t").unwrap();
    assert_eq!((fs::read(root.join("Plan.md")).unwrap(), fs::read(root.join("plan.md")).unwrap()), (b"big\n".to_vec(), b"small\nmore\n".to_vec()));
    // Gone, though its twin is there: out of date.
    proposals::propose(&root, &store, client, "Test.", draft("Plan.md", "big\n"), None, now).unwrap();
    fs::remove_file(root.join("Plan.md")).unwrap();
    let states: Vec<_> = serde_json::to_value(proposals::list(&root, &store).unwrap()).unwrap()["proposals"].as_array().unwrap().iter().map(|p| p["state"].clone()).collect();
    assert!(states.contains(&"outdated".into()) && states.contains(&"accepted".into()), "{states:?}");
}
