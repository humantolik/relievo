//! Whether another program has a page open for writing: a save or a page
//! operation asks before it puts a new file in the page's place
//! (fsops::put_over). And which file a page is, to find it again under another
//! name (seen.rs). And what another program wrote into the open page
//! (`look_at_page`), told only once it is written to its end.
//!
//! All of it comes from the branch `live`, whose `look_at_page` knows more (a page
//! renamed outside, what the watcher heard last): when it joins, its file is the one
//! to keep, with `writers` and `asking_for_many` from here, and `file_number` and
//! `placeholder` seen by the crate.

use crate::fsops::{self, FsError, Stamp};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// The page's file must have been left alone this long. A program that writes
/// ten times in a second has then ended.
const QUIET: Duration = Duration::from_millis(250);
/// An empty page, or one that isn't text, settles this long: a page rarely is
/// one, and a file being written often is.
const ODD: Duration = Duration::from_secs(1);
/// How long the page asks at most, however busy the file is: a program that
/// writes without pause is shown every so often.
const PATIENCE: Duration = Duration::from_secs(2);

/// What the open page's file is, for a page with nothing unsaved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Look {
    /// It holds what the window shows.
    Same,
    /// Another program wrote it, to its end.
    Changed { text: String, hash: String },
    /// Being written: to be asked again. `open`: a program has it open for
    /// writing, and closing it is an event of its own (watch.rs).
    NotYet {
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        open: bool,
    },
    /// Nothing the page could show: it is deleted, renamed, no text, or only in
    /// iCloud Drive. The window leaves the page as it is.
    Away,
}

/// Looks at page `rel`, of which the window shows the version `known_hash`.
/// `waited`: how long the window has been asking about this change. A
/// half-written page is never answered as changed. Changes nothing.
pub fn look_at_page(root: &Path, rel: &str, known_hash: &str, waited: Duration) -> Result<Look, FsError> {
    let file = match fsops::resolve_page_path(root, rel).and_then(|path| fsops::page_file(root, &path)) {
        Ok(file) => file,
        Err(FsError::NoWorkspace) => return Err(FsError::NoWorkspace),
        Err(_) => return Ok(Look::Away),
    };
    let Some(meta) = fs::metadata(&file).ok().filter(|meta| meta.is_file() && !fsops::is_dataless(meta)) else {
        return Ok(Look::Away);
    };
    let Ok(bytes) = fs::read(&file) else { return Ok(Look::Away) };
    let hash = fsops::hash_bytes(&bytes);
    if hash == known_hash {
        return Ok(Look::Same);
    }
    let (patient, still) = (waited < PATIENCE, age(&meta));
    if patient && still < QUIET {
        return Ok(Look::NotYet { open: false });
    }
    if open_for_writing(&meta) {
        return Ok(Look::NotYet { open: true });
    }
    // Written while it was read.
    if !fs::metadata(&file).is_ok_and(|after| Stamp::of(&after) == Stamp::of(&meta)) {
        return Ok(Look::NotYet { open: false });
    }
    let text = String::from_utf8(bytes);
    if patient && still < ODD && text.as_ref().map_or(true, String::is_empty) {
        return Ok(Look::NotYet { open: false });
    }
    Ok(text.map_or(Look::Away, |text| Look::Changed { text, hash }))
}

/// How long ago the file last changed; unlike its modification time, no program
/// can set that. A time ahead of the clock (the clock was set back, a network
/// disk has one of its own) counts as long ago.
fn age(meta: &fs::Metadata) -> Duration {
    #[cfg(unix)]
    let changed = {
        use std::os::unix::fs::MetadataExt;
        SystemTime::UNIX_EPOCH + Duration::new(u64::try_from(meta.ctime()).unwrap_or(0), meta.ctime_nsec().clamp(0, 999_999_999) as u32)
    };
    #[cfg(not(unix))]
    let changed = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    match SystemTime::now().duration_since(changed) {
        Ok(age) => age,
        Err(ahead) if ahead.duration() < Duration::from_secs(1) => Duration::ZERO,
        Err(_) => Duration::MAX,
    }
}

/// Whether another program has the file open for writing: what it writes next
/// goes into this file, wherever a save has moved it meanwhile.
pub(crate) fn open_for_writing(file: &fs::Metadata) -> bool {
    writers::has_open(file)
}

/// Runs `work`, which writes many pages one after another: who has files open is
/// asked for all of them at once, and again after `FRESH`, not for each page
/// (asking takes as long as writing one). Only a program that opens a page in
/// that quarter of a second isn't seen; what it has written by the exchange is.
pub(crate) fn asking_for_many<T>(work: impl FnOnce() -> T) -> T {
    /// (Also when `work` panics: the next save asks for itself.)
    struct Until;
    impl Drop for Until {
        fn drop(&mut self) {
            writers::MANY.with(|many| *many.borrow_mut() = None);
        }
    }
    writers::MANY.with(|many| *many.borrow_mut() = Some(None));
    let _until = Until;
    work()
}

/// Who has a file open. Asking takes as long as listing every open file on
/// the Mac (some hundredths of a second), so a look asks only what the
/// watcher can't tell.
#[cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]
mod writers {
    use std::cell::RefCell;
    use std::collections::HashSet;
    use std::time::{Duration, Instant};

    /// A file by its disk and its number.
    type File = (u32, u64);
    /// How long one answer serves while many pages are written.
    const FRESH: Duration = Duration::from_millis(250);

    /// What was open for writing, and when that was.
    type Answer = (Instant, HashSet<File>);
    thread_local! {
        /// While many pages are written: the last answer, once there is one.
        pub static MANY: RefCell<Option<Option<Answer>>> = const { RefCell::new(None) };
    }

    #[cfg(not(target_os = "macos"))]
    pub fn has_open(_file: &std::fs::Metadata) -> bool {
        false
    }

    /// Whether another program has the file open for writing.
    #[cfg(target_os = "macos")]
    pub fn has_open(file: &std::fs::Metadata) -> bool {
        use std::os::macos::fs::MetadataExt;
        let file = (file.st_dev() as u32, file.st_ino());
        MANY.with(|many| {
            let mut many = many.borrow_mut();
            let Some(last) = many.as_mut() else {
                return any_open(|open| open == file);
            };
            if last.as_ref().is_none_or(|(at, _)| at.elapsed() > FRESH) {
                let mut all = HashSet::new();
                any_open(|open| {
                    all.insert(open);
                    false
                });
                *last = Some((Instant::now(), all));
            }
            last.as_ref().is_some_and(|(_, all)| all.contains(&file))
        })
    }

    /// Whether `is` one of the files other programs have open for writing.
    #[cfg(target_os = "macos")]
    fn any_open(mut is: impl FnMut(File) -> bool) -> bool {
        use std::os::raw::c_int;

        // <sys/proc_info.h>: struct vnode_fdinfo, and where in it the flags
        // the file was opened with, its disk and its number are.
        const VNODE: c_int = 1;
        const SIZE: usize = 176;
        const FLAGS: usize = 0;
        const DISK: usize = 24;
        const NUMBER: usize = 32;
        const FWRITE: u32 = 2;

        /// Calls `fill` with a buffer until what it writes fits in it.
        fn list<T: Clone>(empty: T, mut fill: impl FnMut(*mut T, c_int) -> c_int) -> Vec<T> {
            let mut out = vec![empty.clone(); 256];
            loop {
                let bytes = std::mem::size_of_val(out.as_slice());
                let got = usize::try_from(fill(out.as_mut_ptr(), bytes as c_int)).unwrap_or(0);
                if got < bytes {
                    out.truncate(got / std::mem::size_of::<T>());
                    return out;
                }
                out.resize(out.len() * 4, empty.clone());
            }
        }

        let me = std::process::id() as c_int;
        // SAFETY (all three calls): each gets a buffer and its size in bytes,
        // and says how much of it was filled in.
        let programs = list(0 as c_int, |buf, size| {
            // (This one answers with a count.)
            unsafe { libc::proc_listallpids(buf.cast(), size) }.saturating_mul(4)
        });
        programs.into_iter().filter(|&pid| pid != 0 && pid != me).any(|pid| {
            let none = libc::proc_fdinfo { proc_fd: 0, proc_fdtype: 0 };
            let files = list(none, |buf, size| unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, buf.cast(), size) });
            files.iter().filter(|fd| fd.proc_fdtype == libc::PROX_FDTYPE_VNODE as u32).any(|fd| {
                let mut info = [0u8; SIZE];
                let got = unsafe { libc::proc_pidfdinfo(pid, fd.proc_fd, VNODE, info.as_mut_ptr().cast(), SIZE as c_int) };
                let word = |at: usize| u32::from_ne_bytes(info[at..at + 4].try_into().unwrap());
                got as usize == SIZE && word(FLAGS) & FWRITE != 0 && is((word(DISK), u64::from_ne_bytes(info[NUMBER..NUMBER + 8].try_into().unwrap())))
            })
        })
    }
}

/// The name older versions of iCloud Drive leave for a page it took off
/// this Mac.
pub(crate) fn placeholder(page: &Path) -> PathBuf {
    let name = page.file_name().unwrap_or_default().to_string_lossy();
    page.with_file_name(format!(".{name}.icloud"))
}

/// A file's number on its disk, which a rename keeps: `disk:file:made`. APFS
/// never gives a number out twice; when the file was made is in there for
/// disks that do.
pub(crate) mod file_number {
    #[cfg(target_os = "macos")]
    pub use mac::{find, of};

    // (A file has a number on Linux too, but nothing there finds it by that.)
    #[cfg(not(target_os = "macos"))]
    pub fn of(_root: &std::path::Path, meta: &std::fs::Metadata) -> Option<String> {
        #[cfg(unix)]
        return {
            use std::os::unix::fs::MetadataExt;
            Some(format!("{}:{}", meta.dev(), meta.ino()))
        };
        #[cfg(not(unix))]
        return {
            let _ = meta;
            None
        };
    }

    #[cfg(not(target_os = "macos"))]
    pub fn find(_root: &std::path::Path, _number: &str) -> Option<String> {
        None
    }

    #[cfg(target_os = "macos")]
    mod mac {
        use crate::fsops;
        use std::ffi::{CStr, CString, OsStr, c_char};
        use std::fs;
        use std::os::macos::fs::MetadataExt;
        use std::os::unix::ffi::OsStrExt;
        use std::path::{Path, PathBuf};

        unsafe extern "C" {
            /// <sys/fsgetpath.h>: where the file with this number is now.
            fn fsgetpath(buf: *mut c_char, size: libc::size_t, fsid: *mut libc::fsid_t, id: u64) -> libc::ssize_t;
        }

        pub fn of(_root: &Path, meta: &fs::Metadata) -> Option<String> {
            Some(format!("{}:{}:{}:{}", meta.st_dev(), meta.st_ino(), meta.st_birthtime(), meta.st_birthtime_nsec()))
        }

        /// Where in the notebook the page with this number is, as its path
        /// from the root; None when that isn't known for certain: no longer
        /// there, outside the notebook, hidden, not a page, one of several
        /// links to a file, or on a disk that can't say.
        pub fn find(root: &Path, number: &str) -> Option<String> {
            let id = number.split(':').nth(1)?.parse().ok()?;
            let real_root = fs::canonicalize(root).ok()?;
            let there = place(&real_root, id)?;
            let rel = there.strip_prefix(&real_root).ok()?.to_str()?.to_owned();
            let page = fsops::resolve_page_path(root, &rel).ok()?;
            let meta = fs::symlink_metadata(&page).ok()?;
            let certain = meta.is_file() && meta.st_nlink() == 1 && of(root, &meta).as_deref() == Some(number);
            certain.then_some(rel)
        }

        fn place(root: &Path, id: u64) -> Option<PathBuf> {
            let path = CString::new(root.as_os_str().as_bytes()).ok()?;
            let mut disk = std::mem::MaybeUninit::<libc::statfs>::uninit();
            // SAFETY: a NUL-terminated path, and room for what statfs fills in.
            if unsafe { libc::statfs(path.as_ptr(), disk.as_mut_ptr()) } != 0 {
                return None;
            }
            // SAFETY: filled in, as it said.
            let mut disk = unsafe { disk.assume_init() };
            let mut buf = vec![0 as c_char; libc::PATH_MAX as usize * 4];
            // SAFETY: the buffer and its size; the call ends it with a NUL.
            let n = unsafe { fsgetpath(buf.as_mut_ptr(), buf.len(), &mut disk.f_fsid, id) };
            if n <= 0 {
                return None;
            }
            // SAFETY: as above.
            let found = unsafe { CStr::from_ptr(buf.as_ptr()) };
            Some(PathBuf::from(OsStr::from_bytes(found.to_bytes())))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Instant;

    const NOW: Duration = Duration::ZERO;
    const NOT_YET: Look = Look::NotYet { open: false };

    fn look(root: &Path, known: &str, waited: Duration) -> Look {
        look_at_page(root, "Page.md", &fsops::hash_bytes(known.as_bytes()), waited).unwrap()
    }

    fn changed(text: &str) -> Look {
        Look::Changed { text: text.into(), hash: fsops::hash_bytes(text.as_bytes()) }
    }

    #[test]
    fn a_change_is_told_once_the_file_was_left_alone_for_a_moment() {
        let ws = tempfile::tempdir().unwrap();
        fs::write(ws.path().join("Page.md"), "new\n").unwrap();
        assert_eq!(look(ws.path(), "new\n", NOW), Look::Same, "what the window shows is no news, however fresh");
        assert_eq!(look(ws.path(), "old\n", NOW), NOT_YET);
        assert_eq!(look(ws.path(), "old\n", PATIENCE), changed("new\n"), "one that is written without pause");
        sleep(QUIET + Duration::from_millis(30));
        assert_eq!(look(ws.path(), "old\n", NOW), changed("new\n"));
    }

    #[test]
    fn an_empty_page_waits_longer_and_one_that_is_no_text_or_gone_changes_nothing() {
        let ws = tempfile::tempdir().unwrap();
        let page = ws.path().join("Page.md");
        fs::write(&page, "").unwrap();
        sleep(QUIET + Duration::from_millis(30));
        assert_eq!(look(ws.path(), "old\n", NOW), NOT_YET);
        sleep(ODD - QUIET);
        assert_eq!(look(ws.path(), "old\n", NOW), changed(""));
        fs::write(&page, b"\xd0").unwrap();
        assert_eq!(look(ws.path(), "old\n", PATIENCE), Look::Away);
        fs::remove_file(&page).unwrap();
        assert_eq!(look(ws.path(), "old\n", PATIENCE), Look::Away);
        fs::create_dir(&page).unwrap();
        assert_eq!(look(ws.path(), "old\n", PATIENCE), Look::Away);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_page_another_program_has_open_for_writing_isnt_told_however_long_that_takes() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        let ws = tempfile::tempdir().unwrap();
        fs::write(ws.path().join("Page.md"), "half\n").unwrap();
        // A program that opens the page and then waits to be told to end.
        let mut writer = Command::new("/bin/sh").args(["-c", "exec 3>> Page.md; echo up; read line"]).current_dir(ws.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        BufReader::new(writer.stdout.take().unwrap()).read_line(&mut String::new()).unwrap();
        assert_eq!(look(ws.path(), "old\n", Duration::from_secs(3600)), Look::NotYet { open: true });
        writer.stdin.take().unwrap().write_all(b"\n").unwrap();
        writer.wait().unwrap();
        assert_eq!(look(ws.path(), "old\n", PATIENCE), changed("half\n"));
    }

    #[test]
    #[ignore = "a measurement: cargo test asking_costs -- --ignored --nocapture"]
    fn asking_costs() {
        let ws = tempfile::tempdir().unwrap();
        let file = ws.path().join("a.md");
        fs::write(&file, "a").unwrap();
        let meta = fs::metadata(&file).unwrap();
        let from = Instant::now();
        for _ in 0..50 {
            assert!(!open_for_writing(&meta));
        }
        eprintln!("one by one: {:?} each", from.elapsed() / 50);
        let from = Instant::now();
        asking_for_many(|| (0..50).for_each(|_| assert!(!open_for_writing(&meta))));
        eprintln!("for many: {:?} for fifty", from.elapsed());
    }
}
