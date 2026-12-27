//! The app's open panels: the folder panel ("Choose folder…", "Change
//! folder…") and the one a file input on the page shows (the image block's
//! "Upload file", `src/editor/filePanels.ts`). Each is meant to be a sheet on
//! the window that asked for it, macOS's usual way, so it opens on that
//! window, never centred on the main display. Not yet seen in a real window
//! (`pnpm e2e:pages`' Change folder… and the black-box suite's `checkSheet`
//! judge it, test/panelSheet.ts).

use crate::fsops::FsError;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::UNIX_EPOCH;
use tauri::{Runtime, Window};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// Every panel the app shows starts here. With `window` as its parent, rfd
/// shows the panel as a sheet on it (`beginSheetModalForWindow`); without
/// one it would pick a window itself (`NSApp.mainWindow`, else the first in
/// the list), which isn't always the app's.
pub fn panel<R: Runtime>(window: &Window<R>) -> FileDialogBuilder<R> {
    window.dialog().file().set_parent(window)
}

/// Which files the panel lets the person pick (`acceptFilter` in
/// filePanels.ts): extensions, lower case, without the dot.
#[derive(Deserialize, Debug)]
pub struct PanelFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

/// A file picked in the panel, read, for the page's file input.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub name: String,
    pub data_base64: String,
    /// Milliseconds since 1970, when the disk says.
    pub last_modified: Option<u64>,
}

/// Reads a file the person picked in the panel. Only what the panel gave is
/// read; nothing is written.
pub fn read_picked(path: &Path) -> Result<PickedFile, FsError> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let failed = |e: std::io::Error| FsError::Io {
        message: format!("{name}: {e}"),
    };
    let meta = std::fs::metadata(path).map_err(failed)?;
    if !meta.is_file() {
        return Err(FsError::Io {
            message: format!("{name}: not a file"),
        });
    }
    let bytes = std::fs::read(path).map_err(failed)?;
    let last_modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    Ok(PickedFile {
        name,
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        last_modified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_picked_file_comes_with_its_name_bytes_and_date() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("my photo.png");
        fs::write(&path, [0x89, b'P', b'N', b'G', 0, 255]).unwrap();
        let picked = read_picked(&path).unwrap();
        assert_eq!(picked.name, "my photo.png");
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(&picked.data_base64).unwrap(),
            vec![0x89, b'P', b'N', b'G', 0, 255]
        );
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let ms = modified.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        assert_eq!(picked.last_modified, Some(ms));
    }

    #[test]
    fn a_folder_or_a_missing_file_is_refused_with_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Photos");
        fs::create_dir(&folder).unwrap();
        for path in [folder, dir.path().join("gone.png")] {
            match read_picked(&path) {
                Err(FsError::Io { message }) => {
                    let name = path.file_name().unwrap().to_string_lossy().into_owned();
                    assert!(message.starts_with(&format!("{name}: ")), "{message}");
                }
                other => panic!("{path:?}: {other:?}"),
            }
        }
    }

    /// A named pipe can be picked too; reading one would wait for a writer
    /// for good.
    #[test]
    fn a_named_pipe_is_refused_without_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let pipe = dir.path().join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status().unwrap();
        assert!(made.success());
        let (tx, rx) = std::sync::mpsc::channel();
        let path = pipe.clone();
        std::thread::spawn(move || tx.send(read_picked(&path)).unwrap());
        match rx.recv_timeout(std::time::Duration::from_secs(3)) {
            Ok(Err(FsError::Io { message })) => assert_eq!(message, "pipe: not a file"),
            other => panic!("{other:?}"),
        }
    }

    /// The bridge's shapes (test/contract/pick-files.json): what pick_files
    /// answers, as the page reads it (`PickedFile` in src/lib/api.ts), and
    /// the filter it is asked with. filePanels.browser.test.ts gives the same
    /// answer to a file input.
    #[test]
    fn pick_files_speaks_the_contract_s_shapes() {
        let table: serde_json::Value = serde_json::from_str(include_str!("../../test/contract/pick-files.json")).unwrap();
        let answer = table["answer"].as_array().unwrap();
        assert_eq!(answer.len(), 2);
        for item in answer {
            let picked = PickedFile {
                name: item["name"].as_str().unwrap().to_owned(),
                data_base64: item["dataBase64"].as_str().unwrap().to_owned(),
                last_modified: item["lastModified"].as_u64(),
            };
            assert_eq!(&serde_json::to_value(&picked).unwrap(), item);
        }
        let asked = &table["arguments"]["filter"];
        let filter: PanelFilter = serde_json::from_value(asked.clone()).unwrap();
        assert_eq!(filter.name, asked["name"].as_str().unwrap());
        let extensions: Vec<&str> = asked["extensions"].as_array().unwrap().iter().map(|e| e.as_str().unwrap()).collect();
        assert_eq!(filter.extensions, extensions);
    }

    /// What the guard below refuses in the source files under `src`, its
    /// subfolders too, each as "<file>:<line> uses <what>": the dialog
    /// plugin named in any way (its crate's name, `.dialog(`, its types),
    /// except its registration, `.plugin(tauri_plugin_dialog::init())`.
    /// src/panels.rs itself is left out. A text guard: it catches a slip,
    /// not every spelling (a macro or a re-export could still hide one).
    fn panel_guard_findings(src: &Path) -> Vec<String> {
        let own = src.join("panels.rs");
        let mut found = Vec::new();
        let mut folders = vec![src.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                if path.extension().is_none_or(|e| e != "rs") || path == own {
                    continue;
                }
                let text = fs::read_to_string(&path).unwrap();
                for (n, line) in text.lines().enumerate() {
                    let line = line.replace(".plugin(tauri_plugin_dialog::init())", "");
                    for call in [".dialog(", "DialogExt", "rfd::", "FileDialogBuilder", "tauri_plugin_dialog"] {
                        if line.contains(call) {
                            found.push(format!("{}:{} uses {call}", path.display(), n + 1));
                        }
                    }
                }
            }
        }
        found
    }

    /// The guard's own test: the review's bypass (the plugin's state reached
    /// by its full name, none of the old guarded words), a renamed import,
    /// and files in subfolders are seen; the plugin's registration and
    /// panels.rs itself aren't.
    #[test]
    fn the_guard_sees_the_plugin_by_any_spelling_in_any_folder() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path();
        fs::create_dir_all(src.join("ui/deep")).unwrap();
        fs::write(
            src.join("lib.rs"),
            "fn run() {\n    builder\n        .plugin(tauri_plugin_dialog::init())\n        .run();\n}\n\
             fn pick(window: tauri::Window) {\n    window.app_handle().state::<tauri_plugin_dialog::Dialog<tauri::Wry>>().file().blocking_pick_folder();\n}\n",
        )
        .unwrap();
        fs::write(src.join("other.rs"), "use tauri_plugin_dialog as d;\n").unwrap();
        fs::write(src.join("ui/deep/menu.rs"), "fn f(app: &AppHandle) { app.dialog(); }\n").unwrap();
        fs::write(src.join("ui/panels.rs"), "fn f(app: &AppHandle) { app.dialog(); }\n").unwrap();
        fs::write(src.join("panels.rs"), "use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};\n").unwrap();
        fs::write(src.join("clean.rs"), "fn nothing() {}\n").unwrap();
        let mut found = panel_guard_findings(src);
        found.sort();
        let at = |name: &str| src.join(name).display().to_string();
        assert_eq!(
            found,
            vec![
                format!("{}:7 uses tauri_plugin_dialog", at("lib.rs")),
                format!("{}:1 uses tauri_plugin_dialog", at("other.rs")),
                format!("{}:1 uses .dialog(", at("ui/deep/menu.rs")),
                format!("{}:1 uses .dialog(", at("ui/panels.rs")),
            ]
        );
    }

    /// A guard on the code, not a test of the panel (no window here): every
    /// panel goes through `panel`, and `panel` makes it a sheet of the window.
    /// The real-window checks (`pnpm e2e:pages`, the black-box suite) see the
    /// sheet itself.
    #[test]
    fn every_panel_is_a_sheet_of_the_window_that_asked() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let found = panel_guard_findings(&src);
        assert!(found.is_empty(), "open panels go through panels::panel: {found:#?}");
        let own = fs::read_to_string(src.join("panels.rs")).unwrap();
        let body = own.split("pub fn panel<").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body.contains(".set_parent(window)"), "panels::panel must make the panel a sheet of `window`: {body}");
    }
}
