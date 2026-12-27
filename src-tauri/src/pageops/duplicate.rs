//! A copy of a page next to it, with its folder: subpages, pictures and other
//! files (the "Duplicate" of the window). The planner (`src/lib/pageOps.ts`,
//! `planDuplicate`) names the copy and gives the text of every page in it, its
//! links written for where it goes; every other file is copied byte for byte.
//!
//! The copy's folder is made under a temp name next to the page and gets its
//! own name once it is whole, then the page is made, so a stop half way leaves
//! no half copy that looks like a page's. Nothing is ever replaced, and nothing
//! of the original is written. What isn't part of the notebook stays behind (dot
//! entries). What can't be copied faithfully stops all of it, rather than being
//! left out in silence: a shortcut, a page only in iCloud Drive, a page the
//! planner didn't read.

use super::*;
use crate::names;
use std::collections::HashMap;

/// `from`: the page; `to`: its copy, in the same folder. `pages`: every page the
/// copy gets, by the original's path, with the copy's text and the hash of the
/// version it was made from. `writes`: pages elsewhere whose links get their
/// folder with it, as for `create_page`: written first, put back if the copy
/// can't be made. Refused while a journal is kept, as a rename is: its pages may
/// not be where their links say; and one at a time with another copy of the app
/// (`turn`). Returns the hash of the copy of the page itself.
pub fn duplicate_page(
    root: &Path,
    planned_on: &Path,
    from: &str,
    to: &str,
    pages: &[PageWrite],
    writes: &[PageWrite],
    journal: Option<&Path>,
) -> Result<String, FsError> {
    version::ensure_asked_for(root, planned_on)?;
    version::ensure_writable(root)?;
    let _turn = turn_for(journal)?;
    if journal.is_some_and(|journal| !matches!(fs::symlink_metadata(journal), Err(e) if is_missing(&e))) {
        return Err(FsError::Unfinished);
    }
    let page = fsops::resolve_page_path(root, from)?;
    let copy = fsops::resolve_page_path(root, to)?;
    let dir = page.parent().ok_or_else(|| invalid("page has no parent folder"))?;
    if copy.parent() != Some(dir) {
        return Err(invalid(format!("{to:?} isn't next to {from:?}")));
    }
    fsops::ensure_inside(root, dir).map_err(|e| if dir.exists() { e } else { not_found(from) })?;
    match fs::symlink_metadata(&page) {
        Ok(meta) if meta.is_file() => {}
        Ok(meta) if meta.is_symlink() => return Err(shortcut(from)),
        Ok(_) => return Err(invalid(format!("{from:?} isn't a page"))),
        Err(e) if is_missing(&e) => return Err(not_found(from)),
        Err(e) => return Err(e.into()),
    }
    let wanted = name_key(last_segment(to));
    if listing(root, dir)?.iter().any(|entry| entry_name_key(&entry.name, entry.is_dir) == wanted) {
        return Err(already_exists(to));
    }
    let (folders, names) = fsops::folders_and_pages(dir);
    let name = strip_md(last_segment(from));
    let folder = names::same_name(&folders, &names, name).map(|folder| dir.join(folder));
    if let Some(folder) = &folder {
        fsops::resolve_movable_path(root, &rel_to(root, folder))?;
    }

    for w in writes {
        if w.expected_hash.is_empty() || w.path == ROOT_ORDER_FILE || w.path.starts_with(TRASH_PREFIX) {
            return Err(invalid(format!("{:?} isn't a page in the workspace that a copy's links can change", w.path)));
        }
    }
    let (_, checked) = plan(root, &[], writes, Sources::Workspace)?;
    let texts: HashMap<PathBuf, &PageWrite> = pages.iter().map(|page| (root.join(&page.path), page)).collect();
    let copying = Copying { root, texts };
    let text = copying.text_for(&page)?;

    // All of the copy's folder first, out of sight: nothing else is changed yet.
    let made = match &folder {
        Some(folder) => {
            let temp = tempfile::Builder::new().prefix(".notebook-").suffix(".tmp").tempdir_in(dir)?;
            fs::set_permissions(temp.path(), fs::metadata(folder)?.permissions())?;
            let any = copying.folder(folder, temp.path())?;
            any.then_some(temp)
        }
        None => None,
    };

    let mut done = Done::default();
    if let Err(e) = apply(root, &[], &checked, &mut done) {
        return Err(done.undo(root).error(e, None, root));
    }
    let its_folder = dir.join(strip_md(last_segment(to)));
    let placed = (|| {
        if let Some(temp) = &made {
            fsops::rename_new(temp.path(), &its_folder)?;
        }
        fsops::write_new_shared_file(&copy, text.as_bytes()).inspect_err(|_| {
            // Out of sight again, where the temp folder is removed from.
            if let Some(temp) = &made {
                let _ = fsops::rename_new(&its_folder, temp.path());
            }
        })
    })();
    if let Err(e) = placed {
        let e = if fs::symlink_metadata(&copy).is_ok() { already_exists(to) } else { named(to, "made", e) };
        return Err(done.undo(root).error(e, None, root));
    }
    // (It has its own name now: there is nothing to remove.)
    if let Some(temp) = made {
        let _ = temp.keep();
    }
    fsops::sync_dir(dir);
    // The copy starts with the original's earlier versions.
    let folder = folder.map(|folder| (rel_to(root, &folder), rel_to(root, &its_folder)));
    let copies: Vec<(String, String)> = [(from.to_owned(), to.to_owned())].into_iter().chain(folder).collect();
    history::copy(root, &copies, history::now());
    Ok(fsops::hash_bytes(text.as_bytes()))
}

fn strip_md(name: &str) -> &str {
    if fsops::is_markdown_name(name) { &name[..name.len() - 3] } else { name }
}

/// Why `rel` can't be copied, as the person is told it.
fn cant_copy(rel: &str, why: &str) -> FsError {
    FsError::Io {
        message: format!("“{rel}” {why}, so it can't be copied. Nothing was changed."),
    }
}

fn shortcut(rel: &str) -> FsError {
    cant_copy(rel, "is a shortcut to another file")
}

struct Copying<'a> {
    root: &'a Path,
    /// By the original's path on disk.
    texts: HashMap<PathBuf, &'a PageWrite>,
}

impl Copying<'_> {
    /// What the copy of `page` holds, when the original is the version it was
    /// made from.
    fn text_for(&self, page: &Path) -> Result<&str, FsError> {
        let given = self.texts.get(page).ok_or(FsError::Conflict { deleted: false })?;
        if fsops::page_content(page)?.hash != given.expected_hash {
            return Err(FsError::Conflict { deleted: false });
        }
        Ok(&given.text)
    }

    /// Copies what `from` holds into the folder `to`, which is there. Whether it
    /// held anything.
    fn folder(&self, from: &Path, to: &Path) -> Result<bool, FsError> {
        let mut any = false;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                return Err(cant_copy(&rel_to(self.root, &path), "has a name that isn't Unicode text"));
            };
            if name.starts_with('.') {
                if name.ends_with(".icloud") {
                    return Err(FsError::NotDownloaded);
                }
                continue;
            }
            any = true;
            let (kind, target) = (entry.file_type()?, to.join(name));
            if kind.is_symlink() {
                return Err(shortcut(&rel_to(self.root, &path)));
            } else if kind.is_dir() {
                fs::create_dir(&target)?;
                self.folder(&path, &target)?;
            } else if fsops::is_markdown_name(name) {
                fsops::write_new_shared_file(&target, self.text_for(&path)?.as_bytes())?;
            } else {
                fs::copy(&path, &target).map_err(|e| named(&rel_to(self.root, &path), "copied", e.into()))?;
            }
        }
        Ok(any)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // (The contract table has the rest; its cases have no journal.)
    #[test]
    fn it_waits_while_the_record_of_a_half_done_rename_is_kept() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, journal) = (tmp.path().join("ws"), tmp.path().join("journal.json"));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("A.md"), "a\n").unwrap();
        fs::write(&journal, "{}").unwrap();
        let pages = [PageWrite { path: "A.md".into(), text: "a\n".into(), expected_hash: fsops::hash_bytes(b"a\n") }];
        let copy = |journal: &Path| duplicate_page(&root, &root, "A.md", "A copy.md", &pages, &[], Some(journal));
        assert_eq!(copy(&journal), Err(FsError::Unfinished));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_file(&journal).unwrap();
        assert!(copy(&journal).is_ok());
        assert_eq!(fs::read_to_string(root.join("A copy.md")).unwrap(), "a\n");
    }

    #[test]
    fn it_and_another_copy_of_the_app_change_pages_one_at_a_time() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, journal) = (tmp.path().join("ws"), tmp.path().join("journal.json"));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("A.md"), "a\n").unwrap();
        fs::write(root.join("Links.md"), "[[A copy]]\n").unwrap();
        let write = |path: &str, text: &str, was: &str| PageWrite { path: path.into(), text: text.into(), expected_hash: fsops::hash_bytes(was.as_bytes()) };
        let (pages, writes) = ([write("A.md", "a\n", "a\n")], [write("Links.md", "[[B/A copy]]\n", "[[A copy]]\n")]);
        let copy = || duplicate_page(&root, &root, "A.md", "A copy.md", &pages, &writes, Some(&journal));
        let rename = |root: &Path, journal: &Path| {
            let moves = [PageMove { from: "A.md".into(), to: "Z.md".into(), join: false }];
            move_pages_journaled(root, root, &moves, &[], Some(journal))
        };
        // Another one's rename is under way: it isn't a half-done one to be finished.
        let theirs = turn(&journal).unwrap();
        assert_eq!(copy(), Err(FsError::InUse));
        assert!(!root.join("A copy.md").exists());
        drop(theirs);
        // And while this copy is made, theirs waits.
        let refused = std::rc::Rc::new(std::cell::RefCell::new(None));
        fsops::between::at("read", {
            let (root, journal, refused) = (root.clone(), journal.clone(), refused.clone());
            move || *refused.borrow_mut() = Some(rename(&root, &journal))
        });
        assert!(copy().is_ok());
        assert_eq!(refused.borrow_mut().take(), Some(Err(FsError::InUse)));
        assert!(rename(&root, &journal).is_ok());
    }

    #[test]
    fn a_line_another_program_writes_into_a_page_whose_link_gets_its_folder_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        fs::write(root.join("A.md"), "a\n").unwrap();
        fs::write(root.join("Links.md"), "[[A copy]]\n").unwrap();
        let write = |path: &str, text: &str, was: &str| PageWrite { path: path.into(), text: text.into(), expected_hash: fsops::hash_bytes(was.as_bytes()) };
        let (pages, writes) = ([write("A.md", "a\n", "a\n")], [write("Links.md", "[[B/A copy]]\n", "[[A copy]]\n")]);
        fsops::between::at("checked again", {
            let links = root.join("Links.md");
            move || fs::write(&links, "[[A copy]]\ntheirs\n").unwrap()
        });
        assert_eq!(duplicate_page(&root, &root, "A.md", "A copy.md", &pages, &writes, None), Err(FsError::Conflict { deleted: false }));
        assert_eq!(fs::read_to_string(root.join("Links.md")).unwrap(), "[[A copy]]\ntheirs\n");
        let names: Vec<_> = fs::read_dir(&root).unwrap().map(|entry| entry.unwrap().file_name()).filter(|name| name != "A.md" && name != "Links.md").collect();
        assert!(names.is_empty(), "{names:?}");
    }
}
