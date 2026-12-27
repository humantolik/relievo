//! Where the person left each notebook: the open page and how far it was
//! scrolled, the open branches, the sidebar. A file per notebook in the app's
//! own data folder on this device (`place/<key>.json`, keyed as its recovery
//! copies are), never in the notebook, and apart from the settings: it is
//! written often, and a settings file that can't be read forgets the notebook
//! itself. A place that can't be read is no place: the app opens as the first
//! time.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// `src/lib/place.ts` says what each means and checks what comes back.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Place {
    pub page: Option<String>,
    /// The page's block at the top of the window, and how far below the top
    /// edge it starts (negative: it is cut).
    pub block: Option<u32>,
    pub offset: i64,
    /// The rows that show what is under them.
    pub open: Vec<String>,
    pub sidebar_width: Option<u32>,
    pub sidebar_hidden: bool,
}

/// Where the place of the notebook with `key` (recovery::workspace_key) is kept.
pub fn file(app_data: &Path, key: &str) -> PathBuf {
    app_data.join("place").join(format!("{key}.json"))
}

pub fn read(file: &Path) -> Option<Place> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

pub fn write(file: &Path, place: &Place) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    crate::fsops::atomic_write(file, &serde_json::to_vec(place).map_err(io::Error::other)?)
}

/// The same place after an operation that may have moved what it names: `takes`
/// says where it moves each page and folder of the workspace at `root`; the ones
/// that are there, and not where they were, are followed.
pub fn follow(file: &Path, root: &Path, takes: impl Fn(&str) -> String) -> io::Result<()> {
    let Some(place) = read(file) else {
        return Ok(());
    };
    let now_at = |was: &str| {
        let now = takes(was);
        if is_there(root, &now) && !is_there(root, was) { now } else { was.to_owned() }
    };
    let now = Place {
        page: place.page.as_deref().map(now_at),
        open: place.open.iter().map(|id| now_at(id)).collect(),
        ..place.clone()
    };
    if now == place { Ok(()) } else { write(file, &now) }
}

/// Whether an entry is at `rel` under that very name: on most Macs `a.md` is found
/// where `A.md` is, and a rename may change nothing else.
fn is_there(root: &Path, rel: &str) -> bool {
    let path = root.join(rel);
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return false;
    };
    fs::read_dir(dir).is_ok_and(|mut entries| entries.any(|entry| entry.is_ok_and(|entry| entry.file_name() == name)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_comes_back_as_it_was_and_one_that_cant_be_read_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let at = file(dir.path(), "abc");
        assert_eq!(read(&at), None);
        let place = Place {
            page: Some("Клієнти/Brief.md".into()),
            block: Some(12),
            offset: -40,
            open: vec!["Клієнти.md".into()],
            sidebar_width: Some(300),
            sidebar_hidden: true,
        };
        write(&at, &place).unwrap();
        assert_eq!(read(&at), Some(place));
        assert_eq!(at, dir.path().join("place/abc.json"));

        // What another version didn't write is as the first time.
        fs::write(&at, br#"{"page":"A.md","somethingNewer":1}"#).unwrap();
        assert_eq!(read(&at), Some(Place { page: Some("A.md".into()), ..Place::default() }));
        for broken in ["", "{", r#"{"open":"A.md"}"#] {
            fs::write(&at, broken).unwrap();
            assert_eq!(read(&at), None, "{broken}");
        }
    }
}
