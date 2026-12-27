//! What an AI agent sees of a notebook through the connector (engine.rs,
//! docs/connector.md): the app's listing and pages, less what the person keeps
//! to themselves. It is decided here, once, and not by the tools: what isn't
//! let through here never reaches the connector's process.
//!
//! Not there for an agent, however it is asked for:
//! - what `.notebookignore` names, with everything in it, its own page
//!   (`Code/Code.md`) too, which the window does show;
//! - anything hidden (`.trash/`, `.notebook-app/`, `.obsidian/`, any name with a `.`
//!   in front);
//! - a shortcut (a symbolic link) that leads out of the notebook or to any of
//!   the above, and anything behind a folder that is a shortcut.
//!
//! Asking for one of them answers what asking for a page that never existed
//! does (`NotFound` with the path as asked), so the answer tells nothing.
//! Everything here reads; nothing writes.

use crate::fsops::{self, EntryKind, FsError, HeadCache, PageContent, TreeEntry};
use crate::ignored::Ignored;
use crate::pageops;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// A page's last modification time.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTime {
    path: String,
    /// Milliseconds since 1970.
    modified: u64,
}

/// The listing the window has (fsops::list_tree), less what isn't there for
/// an agent.
pub fn list(root: &Path, cache: &mut HeadCache) -> Result<Vec<TreeEntry>, FsError> {
    let entries = fsops::list_tree(root, cache)?;
    Ok(visible(&*Ignored::read(root)?, entries))
}

fn visible(ignored: &Ignored, entries: Vec<TreeEntry>) -> Vec<TreeEntry> {
    entries
        .into_iter()
        .filter(|entry| !ignored.names(&entry.path))
        .filter(|entry| match &entry.shortcut {
            None => true,
            Some(end) => end.as_deref().is_some_and(|end| is_open_by(ignored, end)),
        })
        .map(|mut entry| {
            entry.children = entry.children.map(|children| visible(ignored, children));
            entry
        })
        .collect()
}

/// The order of the top level (`.notebook-root.md`), for an agent: the file itself,
/// never what a link of that name leads to, which may be hidden from it.
pub fn root_order(root: &Path) -> Result<Option<PageContent>, FsError> {
    let own = fs::symlink_metadata(root.join(pageops::ROOT_ORDER_FILE)).is_ok_and(|meta| meta.is_file());
    if own { pageops::read_root_order(root) } else { Ok(None) }
}

/// Whether nothing on the way to `rel`, nor `rel` itself, is hidden or named
/// by `.notebookignore`.
fn is_open_by(ignored: &Ignored, rel: &str) -> bool {
    let ends = rel.match_indices('/').map(|(at, _)| at).chain([rel.len()]);
    ends.into_iter().all(|end| !ignored.names(&rel[..end])) && !rel.split('/').any(|part| part.starts_with('.'))
}

/// Whether a name isn't one an agent can't see: hidden, or kept to themselves by
/// the person. (It says nothing about what is on the disk.)
pub fn is_open(root: &Path, rel: &str) -> Result<bool, FsError> {
    Ok(is_open_by(&*Ignored::read(root)?, rel))
}

/// Whether `rel` is a folder that is there for an agent.
pub fn is_folder(root: &Path, rel: &str) -> Result<bool, FsError> {
    let ends = rel.match_indices('/').map(|(at, _)| at).chain([rel.len()]);
    let real = |end: usize| fs::symlink_metadata(root.join(&rel[..end])).is_ok_and(|meta| meta.is_dir());
    Ok(fsops::checked_segments(rel).is_ok() && is_open(root, rel)? && ends.into_iter().all(real))
}

/// Whether the page at `rel` is there for an agent: every folder on the way
/// is a real one, and it is a file, or a shortcut to one that is there itself.
fn is_there(root: &Path, rel: &str) -> Result<bool, FsError> {
    if fsops::check_page_path(rel).is_err() {
        return Ok(false);
    }
    let ignored = Ignored::read(root)?;
    if !is_open_by(&ignored, rel) {
        return Ok(false);
    }
    if let Some((dir, _)) = rel.rsplit_once('/')
        && !is_folder(root, dir)?
    {
        return Ok(false);
    }
    let page = root.join(rel);
    Ok(match fs::symlink_metadata(&page) {
        Ok(meta) if meta.is_file() => true,
        Ok(meta) if meta.file_type().is_symlink() => {
            let end = fs::canonicalize(root).ok().zip(fs::canonicalize(&page).ok());
            end.is_some_and(|(root, end)| {
                end.is_file() && end.strip_prefix(&root).ok().and_then(Path::to_str).is_some_and(|end| is_open_by(&ignored, end))
            })
        }
        _ => false,
    })
}

/// The longest page an agent is given, in bytes: some three thousand pages of a book.
/// A clipped article with its pictures pasted into it can be longer; each reading of
/// one would take the connector's time and memory (attack of 2026-12-22, 6).
pub const LONGEST_PAGE: u64 = 8 * 1024 * 1024;

/// A page's text and version, or `NotFound` for one that isn't there for an agent.
pub fn read(root: &Path, rel: &str) -> Result<PageContent, FsError> {
    read_up_to(root, rel, LONGEST_PAGE, false)
}

/// `read`, of a page of at most `most` bytes: a longer one is `TooLarge`, and isn't
/// read. `only_here`: nor is one that is only in iCloud Drive, which reading would
/// download (`NotDownloaded`).
pub fn read_up_to(root: &Path, rel: &str, most: u64, only_here: bool) -> Result<PageContent, FsError> {
    let missing = || FsError::NotFound { path: rel.to_owned() };
    if !is_there(root, rel)? {
        return Err(missing());
    }
    if let Ok(meta) = fs::metadata(root.join(rel)) {
        if meta.len() > most {
            return Err(FsError::TooLarge { size: meta.len() });
        }
        if only_here && fsops::is_dataless(&meta) {
            return Err(FsError::NotDownloaded);
        }
    }
    fsops::read_page(root, rel).map_err(|e| match e {
        // Gone, or closed off, since it was looked at.
        FsError::InvalidPath { .. } | FsError::Ignored { .. } | FsError::NotFound { .. } => missing(),
        e => e,
    })
}

/// When each page last changed; one whose time can't be read is left out.
pub fn times(root: &Path, cache: &mut HeadCache) -> Result<Vec<PageTime>, FsError> {
    let mut out = Vec::new();
    collect_times(root, &list(root, cache)?, &mut out);
    Ok(out)
}

fn collect_times(root: &Path, entries: &[TreeEntry], out: &mut Vec<PageTime>) {
    for entry in entries {
        if entry.kind == EntryKind::Dir {
            collect_times(root, entry.children.as_deref().unwrap_or_default(), out);
        } else if fsops::is_markdown_name(&entry.name) {
            let modified = fs::metadata(root.join(&entry.path)).and_then(|meta| meta.modified()).ok();
            if let Some(since) = modified.and_then(|time| time.duration_since(UNIX_EPOCH).ok()) {
                out.push(PageTime {
                    path: entry.path.clone(),
                    modified: since.as_millis() as u64,
                });
            }
        }
    }
}

/// The pages iCloud Drive keeps only in the cloud as `.Name.md.icloud`
/// placeholders (the listing skips them: they are hidden files), by the path
/// each has once it is downloaded.
pub fn placeholders(root: &Path) -> Result<Vec<String>, FsError> {
    let mut found = Vec::new();
    collect_placeholders(root, "", &*Ignored::read(root)?, &mut found);
    found.sort();
    Ok(found)
}

fn collect_placeholders(root: &Path, rel: &str, ignored: &Ignored, found: &mut Vec<String>) {
    let dir = root.join(rel);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else {
            continue;
        };
        let at = |name: &str| if rel.is_empty() { name.to_owned() } else { format!("{rel}/{name}") };
        if kind.is_dir() {
            if is_open_by(ignored, &at(&name)) {
                collect_placeholders(root, &at(&name), ignored, found);
            }
        } else if let Some(page) = name.strip_prefix('.').and_then(|name| name.strip_suffix(".icloud"))
            && kind.is_file()
            && fsops::is_markdown_name(page)
            && is_open_by(ignored, &at(page))
            && fs::symlink_metadata(dir.join(page)).is_err()
        {
            found.push(at(page));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    struct Setup {
        tmp: tempfile::TempDir,
        root: PathBuf,
    }

    /// A notebook with every kind of thing an agent isn't to see, each holding
    /// the word SECRET, beside four pages it may.
    fn setup() -> Setup {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("ws");
        let put = |rel: &str, text: &str| {
            let file = root.join(rel);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        };
        put("Welcome.md", "Hi\n");
        put("Work.md", "Work\n");
        put("Work/Plan.md", "Plan\n");
        put(".notebookignore", "Code/\nWork/Keys/\nDiary.md\n");
        put("Code/Code.md", "SECRET own page\n");
        put("Code/app/CLAUDE.md", "SECRET\n");
        put("Code/.Later.md.icloud", "stub");
        put("Work/Keys/bank.md", "SECRET\n");
        put("Diary.md", "SECRET\n");
        put(".trash/2026-11-01 10.00.00 deleted/Old.md", "SECRET\n");
        put(".trash/2026-11-01 10.00.00 deleted/.Gone.md.icloud", "stub");
        put(".obsidian/notes.md", "SECRET\n");
        put(".notebook-app/history/Welcome.md", "SECRET\n");
        fs::create_dir(tmp.path().join("outside")).unwrap();
        fs::write(tmp.path().join("outside/Out.md"), "SECRET\n").unwrap();
        symlink("../outside/Out.md", root.join("Link out.md")).unwrap();
        symlink("../outside", root.join("Folder out")).unwrap();
        symlink("Code/app/CLAUDE.md", root.join("Link to code.md")).unwrap();
        symlink("Code/Code.md", root.join("Link to own page.md")).unwrap();
        symlink("Diary.md", root.join("Link to diary.md")).unwrap();
        symlink(".obsidian/notes.md", root.join("Link to hidden.md")).unwrap();
        symlink("Work", root.join("Folder in")).unwrap();
        symlink("Welcome.md", root.join("Alias.md")).unwrap();
        Setup { tmp, root }
    }

    fn paths(entries: &[TreeEntry]) -> Vec<String> {
        entries
            .iter()
            .flat_map(|e| [vec![e.path.clone()], paths(e.children.as_deref().unwrap_or_default())].concat())
            .collect()
    }

    #[test]
    fn the_listing_holds_only_what_is_there_for_an_agent() {
        let s = setup();
        let listed = paths(&list(&s.root, &mut HeadCache::default()).unwrap());
        assert_eq!(listed, ["Alias.md", "Welcome.md", "Work", "Work/Plan.md", "Work.md"]);
        let timed: Vec<String> = times(&s.root, &mut HeadCache::default()).unwrap().into_iter().map(|t| t.path).collect();
        assert_eq!(timed, ["Alias.md", "Welcome.md", "Work/Plan.md", "Work.md"]);
    }

    #[test]
    fn what_isnt_there_reads_as_a_page_that_never_existed() {
        let s = setup();
        assert_eq!(read(&s.root, "Work/Plan.md").unwrap().text, "Plan\n");
        assert_eq!(read(&s.root, "Alias.md").unwrap().text, "Hi\n");
        let not_there = [
            "Never was.md",
            "Code/Code.md",
            "code/CODE.md",
            "Code/app/CLAUDE.md",
            "Work/Keys/bank.md",
            "Diary.md",
            "DIARY.md",
            ".trash/2026-11-01 10.00.00 deleted/Old.md",
            ".obsidian/notes.md",
            ".notebook-app/history/Welcome.md",
            ".notebook-root.md",
            "Link out.md",
            "Folder out/Out.md",
            "../outside/Out.md",
            "Work/../../outside/Out.md",
            "Link to code.md",
            "Link to own page.md",
            "Link to diary.md",
            "Link to hidden.md",
            // A page that is there, by a way that isn't.
            "Folder in/Plan.md",
            "Work",
            "",
            "/etc/hosts",
            "a\0b.md",
        ];
        for path in not_there {
            assert_eq!(read(&s.root, path), Err(FsError::NotFound { path: path.to_owned() }), "{path:?}");
        }
        let absolute = s.tmp.path().join("outside/Out.md").to_str().unwrap().to_owned();
        assert_eq!(read(&s.root, &absolute), Err(FsError::NotFound { path: absolute.clone() }));
    }

    #[test]
    fn pages_only_in_icloud_are_named_unless_they_arent_there_for_an_agent() {
        let s = setup();
        fs::write(s.root.join(".Cloud.md.icloud"), "stub").unwrap();
        fs::write(s.root.join("Work/.Deep.md.icloud"), "stub").unwrap();
        fs::write(s.root.join("Work/Keys/.Deep.md.icloud"), "stub").unwrap();
        fs::write(s.root.join(".Diary.md.icloud"), "stub").unwrap();
        fs::remove_file(s.root.join("Diary.md")).unwrap();
        // Downloaded meanwhile (both there), not a page, hidden itself.
        fs::write(s.root.join(".Welcome.md.icloud"), "stub").unwrap();
        fs::write(s.root.join(".photo.png.icloud"), "stub").unwrap();
        fs::write(s.root.join("..hidden.md.icloud"), "stub").unwrap();
        assert_eq!(placeholders(&s.root).unwrap(), ["Cloud.md", "Work/Deep.md"]);
    }

    #[test]
    fn a_list_of_ignored_folders_that_cant_be_read_closes_everything() {
        let s = setup();
        fs::write(s.root.join(".notebookignore"), [0xff, 0xfe]).unwrap();
        assert!(list(&s.root, &mut HeadCache::default()).is_err());
        assert!(matches!(read(&s.root, "Welcome.md"), Err(FsError::Io { .. })));
        assert!(placeholders(&s.root).is_err());
    }

    #[test]
    fn the_top_levels_order_shows_nothing_through_a_link() {
        let s = setup();
        symlink(".obsidian/notes.md", s.root.join(".notebook-root.md")).unwrap();
        assert!(!format!("{:?}", root_order(&s.root)).contains("SECRET"));
        fs::remove_file(s.root.join(".notebook-root.md")).unwrap();
        fs::write(s.root.join(".notebook-root.md"), "---\norder:\n  - Work\n---\n").unwrap();
        assert!(root_order(&s.root).unwrap().unwrap().text.contains("Work"));
    }
}
