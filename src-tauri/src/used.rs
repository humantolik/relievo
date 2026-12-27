//! Which pages of a notebook the person opens, how often and when last, so the
//! search panel has the ones used most first. One small JSON file per workspace
//! in the app's own data folder on this device (keyed as its recovery copies
//! are, recovery::workspace_key): nothing about it is in the notebook, so
//! nothing of it is synced. What is in it is the window's (src/lib/usedPages.ts);
//! losing it loses an order, no more.

use crate::fsops::{self, FsError};
use crate::recovery;
use std::fs;
use std::path::{Path, PathBuf};

/// No notebook's is longer: the window keeps a few hundred pages at most.
const LONGEST: usize = 1 << 20;

pub fn file(app_data: &Path, root: &Path) -> PathBuf {
    app_data.join("used").join(format!("{}.json", recovery::workspace_key(root)))
}

/// Which toggles and cards of a notebook the person left open or closed, where that
/// isn't what the file's mark says (src/lib/keptFolds.ts): kept as the pages opened
/// are, apart from them. Losing it, a block is as its file has it.
pub fn folds_file(app_data: &Path, root: &Path) -> PathBuf {
    app_data.join("folds").join(format!("{}.json", recovery::workspace_key(root)))
}

/// What was kept, or None when nothing was or it can't be read.
pub fn read(file: &Path) -> Option<String> {
    fs::read_to_string(file).ok()
}

pub fn write(file: &Path, text: &str) -> Result<(), FsError> {
    if text.len() > LONGEST {
        return Err(FsError::Io {
            message: "too many pages to keep".into(),
        });
    }
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    Ok(fsops::atomic_write(file, text.as_bytes())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_kept_is_each_notebooks_own_and_outside_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, notes, other) = (tmp.path().join("data"), tmp.path().join("Notes"), tmp.path().join("Other"));
        fs::create_dir(&notes).unwrap();
        fs::create_dir(&other).unwrap();
        assert_eq!(read(&file(&data, &notes)), None);
        write(&file(&data, &notes), "{\"A.md\":[2,5]}").unwrap();
        assert_eq!(read(&file(&data, &notes)).as_deref(), Some("{\"A.md\":[2,5]}"));
        assert_eq!(read(&file(&data, &other)), None);
        // What is open and closed is kept beside it, not in it.
        assert_eq!(read(&folds_file(&data, &notes)), None);
        write(&folds_file(&data, &notes), "{}").unwrap();
        assert_eq!(read(&file(&data, &notes)).as_deref(), Some("{\"A.md\":[2,5]}"));
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);
        assert!(write(&file(&data, &notes), &"x".repeat(LONGEST + 1)).is_err());
        assert_eq!(read(&file(&data, &notes)).as_deref(), Some("{\"A.md\":[2,5]}"));
    }
}
