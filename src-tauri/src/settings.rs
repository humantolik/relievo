//! App settings, stored as JSON in the app's config folder: the chosen
//! workspace, the workspaces whose "Mark this folder as a Relievo
//! notebook?" got "No, don't ask again" (FORMAT "Version": a "no" is
//! remembered in the app's own settings, never in the workspace), those
//! whose warning about being inside an Obsidian vault was dismissed (FORMAT
//! "Workspace": it warns once), and, for every notebook on this Mac, the look
//! the person chose and light or dark. Notes never live here.

use crate::glass::Kind;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub workspace: Option<PathBuf>,
    /// Workspaces whose format question got "No, don't ask again", by
    /// canonical path. Missing in settings saved before it existed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub format_declined: Vec<PathBuf>,
    /// Workspaces whose warning about being inside an Obsidian vault was
    /// dismissed, by canonical path. Missing in settings saved before it
    /// existed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub vault_warning_dismissed: Vec<PathBuf>,
    /// The look chosen in Settings, by its name in src/lib/looks.ts, which says
    /// what each is and takes a name it doesn't know for the default. Kept as
    /// written, whatever it is: a value from a newer app, or one edited by hand,
    /// must not make the rest of the settings unreadable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<serde_json::Value>,
    /// Light or dark, chosen over what macOS says (Appearance); missing: as macOS
    /// says. Kept as written, whatever it is: a word this app doesn't know must not
    /// make the rest of the settings unreadable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<serde_json::Value>,
    /// The size of a page's text, in pixels (src/lib/textSize.ts); missing: the
    /// normal one. Kept as written, as the look is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_size: Option<serde_json::Value>,
    /// How wide a page is (src/lib/pageWidth.ts); missing: normal. Kept as written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_width: Option<serde_json::Value>,
    /// What stands behind the sidebar (glass.rs, `Kind`): `true` when the person chose
    /// macOS's glass, else the word for what they chose; missing: `UNCHOSEN`.
    /// Kept as written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glass: Option<serde_json::Value>,
    /// What this app doesn't know: a newer one's. Kept as it is by every change.
    #[serde(flatten)]
    pub other: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Appearance {
    Light,
    Dark,
}

/// What a workspace is remembered by: its canonical path, so each folder is
/// one entry whichever way its path is spelled (the path as given when it
/// can't be resolved), as for its recovery copies (recovery::copies_dir).
fn workspace_key(root: &Path) -> PathBuf {
    fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
}

/// What stands behind the sidebar until a person chooses: the still picture only once it
/// is measured to cost nothing (docs/look.md, "Glass").
const UNCHOSEN: Kind = Kind::Painted;

impl Settings {
    pub fn look(&self) -> Option<&str> {
        self.look.as_ref()?.as_str()
    }

    /// Only a plain yes is macOS's glass, which costs; a word this app doesn't know is
    /// the window's colour.
    pub fn behind(&self) -> Kind {
        match &self.glass {
            None => UNCHOSEN,
            Some(serde_json::Value::Bool(true)) => Kind::Glass,
            Some(value) if value.as_str() == Some("still") => Kind::Still,
            Some(_) => Kind::Painted,
        }
    }

    pub fn set_behind(&mut self, kind: Kind) {
        self.glass = Some(match kind {
            Kind::Glass => true.into(),
            Kind::Still => "still".into(),
            Kind::Painted => false.into(),
        });
    }

    pub fn appearance(&self) -> Option<Appearance> {
        serde_json::from_value(self.appearance.clone()?).ok()
    }

    /// Whether "No, don't ask again" was answered for workspace `root`: the
    /// app doesn't ask it again.
    pub fn format_declined(&self, root: &Path) -> bool {
        self.format_declined.contains(&workspace_key(root))
    }

    /// Remembers "No, don't ask again" for workspace `root`.
    pub fn decline_format(&mut self, root: &Path) {
        let key = workspace_key(root);
        if !self.format_declined.contains(&key) {
            self.format_declined.push(key);
        }
    }

    /// Takes that answer back.
    pub fn accept_format(&mut self, root: &Path) {
        let key = workspace_key(root);
        self.format_declined.retain(|declined| *declined != key);
    }

    /// Whether the warning about being inside a vault was dismissed for
    /// workspace `root`.
    pub fn vault_warning_dismissed(&self, root: &Path) -> bool {
        self.vault_warning_dismissed.contains(&workspace_key(root))
    }

    /// Remembers that workspace `root`'s warning was dismissed.
    pub fn dismiss_vault_warning(&mut self, root: &Path) {
        let key = workspace_key(root);
        if !self.vault_warning_dismissed.contains(&key) {
            self.vault_warning_dismissed.push(key);
        }
    }
}

pub fn load(path: &Path) -> Settings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn save(path: &Path, settings: &Settings) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_vec_pretty(settings).map_err(io::Error::other)?;
    crate::fsops::atomic_write(path, &json)
}

/// A settings file that is there and isn't settings (cut short, edited by hand, of an
/// app that writes them otherwise) goes to a name of its own next to it, so nothing is
/// written over it: where it is then. An error when the file can't be read at all.
pub fn set_aside_unreadable(path: &Path) -> io::Result<Option<PathBuf>> {
    match fs::read(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
        Ok(bytes) if serde_json::from_slice::<Settings>(&bytes).is_ok() => return Ok(None),
        Ok(_) => {}
    }
    for n in 1.. {
        let aside = path.with_extension(if n == 1 { "unreadable.json".to_owned() } else { format!("unreadable-{n}.json") });
        match crate::fsops::rename_where_nothing_is(path, &aside) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            done => return done.map(|()| Some(aside)),
        }
    }
    unreachable!()
}

/// Loads the settings, lets `change` change them and saves them, keeping
/// everything else they hold, and a file that can't be read beside the new one
/// (`set_aside_unreadable`: where, when it did). The caller makes sure two
/// updates don't run at once.
pub fn update(path: &Path, change: impl FnOnce(&mut Settings)) -> io::Result<Option<PathBuf>> {
    let aside = set_aside_unreadable(path)?;
    let mut settings = load(path);
    change(&mut settings);
    save(path, &settings)?;
    Ok(aside)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_tolerates_missing_or_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/settings.json");
        assert_eq!(load(&path), Settings::default());

        let settings = Settings {
            workspace: Some(PathBuf::from("/Users/me/Notes")),
            format_declined: vec![PathBuf::from("/Users/me/Other")],
            vault_warning_dismissed: vec![PathBuf::from("/Users/me/Vault/Notes")],
            look: Some("colour".into()),
            appearance: Some("dark".into()),
            text_size: Some(18.into()),
            page_width: Some("wide".into()),
            glass: Some(true.into()),
            other: Default::default(),
        };
        save(&path, &settings).unwrap();
        assert_eq!(load(&path), settings);

        fs::write(&path, b"{not json").unwrap();
        assert_eq!(load(&path), Settings::default());
    }

    #[test]
    fn settings_saved_before_the_format_question_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, b"{\n  \"workspace\": \"/Users/me/Notes\"\n}").unwrap();
        assert_eq!(
            load(&path),
            Settings {
                workspace: Some(PathBuf::from("/Users/me/Notes")),
                format_declined: Vec::new(),
                vault_warning_dismissed: Vec::new(),
                look: None,
                appearance: None,
                text_size: None,
                page_width: None,
                glass: None,
                other: Default::default(),
            }
        );
    }

    #[test]
    fn a_look_the_app_doesnt_know_takes_nothing_else_away() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for (written, look) in [("\"a newer one\"", Some("a newer one")), ("7", None), ("{\"name\":\"colour\"}", None), ("null", None)] {
            fs::write(&path, format!("{{\"workspace\": \"/Users/me/Notes\", \"look\": {written}}}")).unwrap();
            let settings = load(&path);
            assert_eq!(settings.workspace, Some(PathBuf::from("/Users/me/Notes")), "{written}");
            assert_eq!(settings.look(), look, "{written}");
        }
    }

    #[test]
    fn a_text_size_is_kept_as_written_and_takes_nothing_else_away() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for written in ["18", "\"big\"", "-3.5"] {
            fs::write(&path, format!(r#"{{"workspace": "/Users/me/Notes", "look": "colour", "textSize": {written}}}"#)).unwrap();
            let kept = load(&path);
            assert_eq!(kept.look(), Some("colour"));
            assert_eq!(kept.text_size.map(|size| size.to_string()), Some(written.to_owned()));
        }
        update(&path, |s| s.text_size = None).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("textSize"));
    }

    #[test]
    fn what_is_behind_the_sidebar_is_kept_as_older_versions_read_it() {
        for (written, kind) in [(None, UNCHOSEN), (Some("true"), Kind::Glass), (Some("false"), Kind::Painted), (Some("\"still\""), Kind::Still), (Some("\"a newer one\""), Kind::Painted)] {
            let settings: Settings = serde_json::from_str(&written.map_or("{}".to_owned(), |glass| format!("{{\"glass\": {glass}}}"))).unwrap();
            assert_eq!(settings.behind(), kind, "{written:?}");
        }
        for kind in [Kind::Glass, Kind::Still, Kind::Painted] {
            let mut settings = Settings::default();
            settings.set_behind(kind);
            assert_eq!(settings.behind(), kind);
            // (Only macOS's glass was on for them.)
            assert_eq!(settings.glass.unwrap().as_bool().unwrap_or(false), kind == Kind::Glass);
        }
    }

    #[test]
    fn an_appearance_the_app_doesnt_know_takes_nothing_else_away() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, br#"{"workspace": "/Users/me/Notes", "look": "colour", "appearance": "sepia"}"#).unwrap();
        assert_eq!(load(&path).workspace, Some(PathBuf::from("/Users/me/Notes")));
        assert_eq!(load(&path).appearance(), None);
        assert_eq!(load(&path).look(), Some("colour"));
        update(&path, |s| s.appearance = serde_json::to_value(Appearance::Dark).ok()).unwrap();
        assert_eq!(load(&path).appearance(), Some(Appearance::Dark));
        assert_eq!(load(&path).look(), Some("colour"));
        assert_eq!(load(&path).workspace, Some(PathBuf::from("/Users/me/Notes")));
    }

    /// The review of the joined app, 2026-12-23, 3: one click on a look, and the
    /// folder to open and every answer given were gone.
    #[test]
    fn a_file_that_cant_be_read_is_kept_beside_the_new_one_and_never_written_over() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let broken = [r#"{"workspace": "/Users/me/Notes",}"#, r#"{"workspace": {"path": "/Users/me/Notes"}}"#, ""];
        for (i, text) in broken.iter().enumerate() {
            fs::write(&path, text).unwrap();
            let aside = update(&path, |s| s.look = Some("colour".into())).unwrap().unwrap();
            assert_eq!(aside.file_name().unwrap().to_str().unwrap(), ["settings.unreadable.json", "settings.unreadable-2.json", "settings.unreadable-3.json"][i]);
            assert_eq!(fs::read_to_string(aside).unwrap(), *text);
            assert_eq!(load(&path).look(), Some("colour"));
        }
        // Once: the new file can be read. With none there is nothing to keep.
        assert_eq!(update(&path, |s| s.look = Some("plain".into())).unwrap(), None);
        fs::remove_file(&path).unwrap();
        assert_eq!(set_aside_unreadable(&path).unwrap(), None);
        // One the disk won't give is no broken one: nothing is changed.
        fs::create_dir(&path).unwrap();
        assert!(update(&path, |s| s.look = Some("plain".into())).is_err());
        assert!(path.is_dir());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
    }

    #[test]
    fn what_a_newer_app_wrote_stays_through_every_change() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, br#"{"workspace": "/Users/me/Notes", "fontSize": 15, "windows": {"main": [1, null]}}"#).unwrap();
        update(&path, |s| s.look = Some("colour".into())).unwrap();
        update(&path, |s| s.workspace = Some("/Users/me/Other".into())).unwrap();
        let now: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(now, serde_json::json!({ "workspace": "/Users/me/Other", "look": "colour", "fontSize": 15, "windows": { "main": [1, null] } }));
    }

    /// The look and light or dark were built apart, and for a day both were `look`:
    /// each reads a file any of those builds wrote, and neither takes the other's.
    #[test]
    fn a_file_each_side_wrote_alone_is_read_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let dark = Some(Appearance::Dark);
        for (written, look, appearance) in [
            (r#""look": "colour""#, Some("colour"), None),
            (r#""appearance": "dark""#, None, dark),
            (r#""look": "plain", "appearance": "light""#, Some("plain"), Some(Appearance::Light)),
            // (src/lib/looks.ts takes this look for the default.)
            (r#""look": "dark""#, Some("dark"), None),
        ] {
            fs::write(&path, format!("{{\"workspace\": \"/Users/me/Notes\", {written}}}")).unwrap();
            let settings = load(&path);
            assert_eq!(settings.workspace, Some(PathBuf::from("/Users/me/Notes")), "{written}");
            assert_eq!((settings.look(), settings.appearance()), (look, appearance), "{written}");
            // Choosing one leaves the other.
            update(&path, |s| s.look = Some("colour".into())).unwrap();
            assert_eq!(load(&path).appearance(), appearance, "{written}");
            update(&path, |s| s.appearance = serde_json::to_value(Appearance::Dark).ok()).unwrap();
            assert_eq!((load(&path).look(), load(&path).appearance()), (Some("colour"), dark), "{written}");
        }
    }

    #[test]
    fn not_now_is_remembered_per_workspace_whichever_way_its_path_is_spelled() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("A"), tmp.path().join("B"));
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        std::os::unix::fs::symlink(&a, tmp.path().join("link to A")).unwrap();
        let path = tmp.path().join("config/settings.json");

        assert!(!load(&path).format_declined(&a));
        update(&path, |s| s.decline_format(&a)).unwrap();
        // Answered twice, it is one entry.
        update(&path, |s| s.decline_format(&tmp.path().join("link to A"))).unwrap();

        // As after a restart: read back from the file.
        let settings = load(&path);
        assert!(settings.format_declined(&a));
        assert!(settings.format_declined(&tmp.path().join("link to A")));
        assert!(!settings.format_declined(&b));
        assert_eq!(
            settings.format_declined,
            vec![fs::canonicalize(&a).unwrap()]
        );
        // Nothing is written in the workspace.
        assert_eq!(fs::read_dir(&a).unwrap().count(), 0);
    }

    #[test]
    fn a_dismissed_vault_warning_is_remembered_per_workspace_whichever_way_its_path_is_spelled() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("A"), tmp.path().join("B"));
        fs::create_dir(&a).unwrap();
        fs::create_dir(&b).unwrap();
        std::os::unix::fs::symlink(&a, tmp.path().join("link to A")).unwrap();
        let path = tmp.path().join("config/settings.json");

        assert!(!load(&path).vault_warning_dismissed(&a));
        update(&path, |s| s.dismiss_vault_warning(&a)).unwrap();
        // Dismissed twice, it is one entry.
        update(&path, |s| s.dismiss_vault_warning(&tmp.path().join("link to A"))).unwrap();

        let settings = load(&path);
        assert!(settings.vault_warning_dismissed(&a));
        assert!(settings.vault_warning_dismissed(&tmp.path().join("link to A")));
        assert!(!settings.vault_warning_dismissed(&b));
        assert_eq!(settings.vault_warning_dismissed, vec![fs::canonicalize(&a).unwrap()]);
        // The other answer is another list.
        assert!(!settings.format_declined(&a));
        // Nothing is written in the workspace.
        assert_eq!(fs::read_dir(&a).unwrap().count(), 0);
    }

    #[test]
    fn an_update_keeps_what_it_doesnt_change() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        let notes = tmp.path().join("Notes");
        fs::create_dir(&notes).unwrap();
        update(&path, |s| s.decline_format(&notes)).unwrap();
        // Choosing a workspace keeps the "no" answers.
        update(&path, |s| s.workspace = Some(notes.clone())).unwrap();
        let settings = load(&path);
        assert_eq!(settings.workspace, Some(notes.clone()));
        assert!(settings.format_declined(&notes));
    }
}
