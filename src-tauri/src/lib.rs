mod agent_view;
mod appearance;
mod characters;
mod clipboard;
#[cfg(test)]
mod contract_tests;
#[cfg(debug_assertions)]
mod e2e;
/// `relievo --mcp-engine`: what an AI agent's connector reads (mcp/).
pub mod engine;
mod fsops;
mod glass;
mod history;
mod ignored;
mod look;
mod media;
mod names;
mod page_facts;
mod pageops;
mod panels;
mod plan_check;
#[cfg(test)]
mod perf_tests;
mod place;
mod print;
mod proposals;
mod quit;
mod recovery;
mod search;
mod search_text;
mod seen;
mod settings;
mod stay;
mod text_input;
mod trash;
mod used;
mod vault;
mod version;
#[cfg(test)]
mod volume_tests;
mod wallpaper;
mod watch;

use fsops::{FsError, PageContent, TreeEntry, WriteResult};
use pageops::{PageMove, PageRead, PageWrite, TrashEvent, WrittenPage};
use recovery::{RecoverySummary, Restored};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, TryLockError};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Emitter, Manager, State};
use version::WorkspaceFormat;

/// Menu item that replaces the stock Quit, which on macOS ends the process
/// at once and would drop edits still waiting for autosave.
const QUIT_MENU_ID: &str = "relievo-quit";
/// The File menu's Empty Trash… and Clean Up Unused Images…: the page asks
/// first, then does them (src/App.tsx).
const EMPTY_TRASH_MENU_ID: &str = "empty-trash";
const UNUSED_FILES_MENU_ID: &str = "unused-files";
/// File, Search… and Edit, Find on Page…: the page opens its panel or bar
/// (src/App.tsx). It takes their shortcuts itself too, before the menu does,
/// and opening either twice changes nothing.
const SEARCH_MENU_ID: &str = "search";
const FIND_MENU_ID: &str = "find-on-page";
const REPLACE_MENU_ID: &str = "find-and-replace";
/// File, New Page and View, Show or Hide Sidebar. The page takes their
/// shortcuts itself too; should both hear one press, it counts once
/// (src/ui/windowKeys.ts).
const NEW_PAGE_MENU_ID: &str = "new-page";
const SIDEBAR_MENU_ID: &str = "sidebar";
/// The app menu's Settings…: the page shows them (src/ui/SettingsDialog.tsx),
/// with or without a folder open.
const SETTINGS_MENU_ID: &str = "settings";
/// The File menu's Earlier Versions…: those of the open page (history.rs).
const VERSIONS_MENU_ID: &str = "page-versions";
/// The File menu's Print… (print.rs): the page asks for it, with its name (App.tsx).
const PRINT_MENU_ID: &str = "print";
/// The Edit menu's Copy as Markdown, the View menu's text sizes and the Help menu's
/// Keyboard Shortcuts: the page does them (src/App.tsx). Every key here is held to the
/// page's table of shortcuts (src/lib/shortcuts.ts, test/shortcutTable.test.ts).
const COPY_MARKDOWN_MENU_ID: &str = "copy-markdown";
const TEXT_LARGER_MENU_ID: &str = "text-larger";
const TEXT_SMALLER_MENU_ID: &str = "text-smaller";
const TEXT_NORMAL_MENU_ID: &str = "text-normal";
const SHORTCUTS_MENU_ID: &str = "shortcuts";
/// Sent to the page with the menu item's id as payload.
const MENU_EVENT: &str = "relievo://menu";
/// Sent to the page when Quit is chosen, or the system asks the app to quit
/// (quit.rs); the page saves, then calls `exit_app`.
const QUIT_EVENT: &str = "relievo://quit-requested";
/// Quit anyway if the page doesn't answer (for example, it hung). Every
/// unsaved edit is in its recovery copy already.
const QUIT_FALLBACK: Duration = Duration::from_secs(10);

/// Sent to the page when something happened to the open page's file (watch.rs):
/// its path in the notebook.
const PAGE_TOUCHED_EVENT: &str = "relievo://page-touched";

/// QUIT_EVENT's payload: `system` is the system's request (the Dock's Quit,
/// logout, shutdown), which quits keeping unsaved edits as recovery copies
/// where the app's own Quit would stay open.
#[derive(Clone, serde::Serialize)]
struct QuitAsk {
    system: bool,
}

/// The open workspace.
#[derive(Clone)]
struct Workspace {
    root: PathBuf,
    /// Its folder for recovery copies in the app's data folder, worked out
    /// when the workspace is opened (recovery::copies_dir).
    recovery: PathBuf,
    /// Which folder it is, whatever its path becomes (recovery::Folder).
    folder: Option<recovery::Folder>,
    /// Its page-operation journal in the app's data folder
    /// (recovery::journal_file, pageops::finish_journal).
    journal: PathBuf,
    /// Where the person left it, in the app's data folder (place.rs).
    place: PathBuf,
    /// Which of its pages the person opens, in the app's data folder (used.rs).
    used: PathBuf,
    /// What agents propose to change in it.
    proposals: proposals::Store,
    /// Which toggles and cards the person left open or closed (used.rs).
    folds: PathBuf,
}

struct AppState {
    workspace: Mutex<Option<Workspace>>,
    /// The still picture behind the sidebar made last, and what it was made of.
    still: Mutex<Option<(String, Arc<Vec<u8>>)>>,
    /// The watching of the open page, while the window can be seen (watch.rs).
    watch: Mutex<Option<watch::Watch>>,
    /// Frontmatter earlier listings read, so a refresh reads only pages that
    /// changed.
    heads: Mutex<fsops::HeadCache>,
    /// The pages' text as earlier searches read it (search.rs). A lock of its
    /// own: a search holds up no listing, save or page operation.
    search: Mutex<search::SearchCache>,
    settings_path: PathBuf,
    /// Held while the settings are loaded, changed and saved again, so two
    /// changes can't drop each other's.
    settings_lock: Mutex<()>,
    /// Held by each command that moves or writes pages or their files (a
    /// page operation, a save, an upload, a restored recovery copy): Tauri
    /// runs async commands at the same time, and one page operation's checks
    /// must still hold when it makes its changes.
    page_lock: Mutex<()>,
    /// The app's own data folder on this device (recovery copies).
    app_data: PathBuf,
    /// The Quit requests under way (quit.rs).
    quit: quit::Quit,
    /// What finishing an operation a crash stopped did, when the workspace
    /// was opened, until the page asks for it (take_journal_note).
    journal_note: Mutex<Option<pageops::Finished>>,
    /// Where a settings file that couldn't be read is kept (settings.rs), until the
    /// page asks for it (take_settings_note).
    settings_note: Mutex<Option<PathBuf>>,
    /// What pages held when the app last read or saved them, for their
    /// earlier versions (seen.rs).
    seen: seen::Seen,
}

impl AppState {
    fn open(&self, root: PathBuf) {
        // Nothing more is heard of the folder that was open.
        *self.watch.lock().unwrap_or_else(PoisonError::into_inner) = None;
        history::keep_none(&root, settings::load(&self.settings_path).format_declined(&root));
        let recovery = recovery::copies_dir(&self.app_data, &root);
        let journal = recovery::journal_file(&self.app_data, &root);
        let place = place::file(&self.app_data, &recovery::workspace_key(&root));
        let proposals = proposals::Store::of(&self.app_data, &root);
        // A rename or move a crash stopped half way is finished first, so
        // the folder is never shown with links it left broken.
        let finished = {
            let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
            pageops::find_moved_journal(&root, &journal);
            let takes = pageops::journal_takes(&journal);
            let finished = pageops::finish_journal_telling(&root, &journal, &mut |id, missed| proposals::finished(&proposals, id, missed));
            // The page the person left has its new name now, and so have the
            // branches that were open; also when the rest couldn't be done yet.
            // (What another copy of the app is at isn't settled: it may go back.)
            if !finished.as_ref().is_some_and(|f| f.in_use) {
                let _ = place::follow(&place, &root, takes);
            }
            // One that a proposal's accept left is told as accepted from now on.
            let _ = proposals::list(&root, &proposals);
            proposals::tidy_at_open(&self.app_data, &root, &proposals, &utc_now());
            finished
        };
        // Those of a notebook renamed or moved since come along first.
        recovery::follow_folder(&root, &recovery);
        // Copies of edits that were saved before the app ended go (a copy is
        // written on every unsaved edit); the others are offered.
        recovery::sweep_saved(&root, &recovery);
        *self.journal_note.lock().unwrap() = finished;
        let used = used::file(&self.app_data, &root);
        let folds = used::folds_file(&self.app_data, &root);
        // (Together: what `seen` knows is always of the folder that is open.)
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        self.seen.open(&root, &journal);
        *self.workspace.lock().unwrap() = Some(Workspace { folder: recovery::Folder::of(&root), root, recovery, journal, place, used, folds, proposals });
    }

    /// Lists the open workspace.
    fn list_tree(&self) -> Result<Vec<TreeEntry>, FsError> {
        let root = self.root()?;
        // A listing that panicked leaves at worst entries a page's size and time
        // still check: the cache stays usable.
        let mut heads = self.heads.lock().unwrap_or_else(PoisonError::into_inner);
        fsops::list_tree(&root, &mut heads)
    }

    /// What other programs did to pages since the last look, for the pages'
    /// earlier versions (seen.rs): the versions of a page renamed or moved
    /// outside go along, and the text the app knew of one changed or deleted is
    /// kept. Run after every listing, and as the app ends. It only looks: nothing
    /// of it shows, and no page is written.
    fn look_around(&self) {
        // (While something is being changed: at the next listing.)
        let _changing = match self.page_lock.try_lock() {
            Ok(changing) => changing,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        };
        let Ok(root) = self.root() else { return };
        let mut moves = self.heads.lock().unwrap_or_else(PoisonError::into_inner).take_renamed(&root);
        for (from, to) in self.seen.missing(&root) {
            if moves.iter().any(|(known, _)| *known == from) {
                continue;
            }
            match to {
                Some(to) => moves.push((from, to)),
                None => self.seen.deleted_outside(&root, &from),
            }
        }
        if !moves.is_empty() {
            history::follow_outside(&root, &moves, history::now());
            self.moved(&root, &moves);
        }
        self.seen.look_at_all(&root);
    }

    /// Entries moved, by the app or by what it followed.
    fn moved(&self, root: &Path, moves: &[(String, String)]) {
        self.seen.moved(root, moves);
        self.heads.lock().unwrap_or_else(PoisonError::into_inner).moved(root, moves);
    }

    /// Runs `work`, under the page lock: a page operation of the app's own, which
    /// may write any page and moves what `moves` says of its outcome. What other
    /// programs did before it is theirs, and what the pages hold after it the
    /// app's (seen.rs).
    fn operate<T>(&self, root: &Path, moves: impl FnOnce(&Result<T, FsError>) -> Vec<(String, String)>, work: impl FnOnce() -> Result<T, FsError>) -> Result<T, FsError> {
        self.seen.look_at_all(root);
        let outcome = work();
        let mut moves = moves(&outcome);
        // One that failed may have been left half done.
        if outcome.is_err() {
            let is_there = |rel: &str| std::fs::symlink_metadata(root.join(rel)).is_ok();
            moves.retain(|(from, to)| !is_there(from) && is_there(to));
        }
        self.moved(root, &moves);
        self.seen.own(root);
        outcome
    }

    /// Reads a page to show it (fsops::read_page).
    fn read_page(&self, path: &str) -> Result<PageContent, FsError> {
        let root = self.root()?;
        let page = fsops::read_page(&root, path)?;
        if self.seen.read(&root, path, &page.text) {
            // Read again under the lock: not what the app itself writes meanwhile.
            let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
            self.seen.look_again(&root, path);
        }
        Ok(page)
    }

    /// What another program wrote into the open page (look::look_at_page). What
    /// the page held before goes to its earlier versions (seen.rs).
    fn look_at_page(&self, path: &str, known_hash: &str, waited: Duration) -> Result<look::Look, FsError> {
        let root = self.root()?;
        let look = look::look_at_page(&root, path, known_hash, waited)?;
        if matches!(look, look::Look::Changed { .. }) {
            let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
            self.seen.look_again(&root, path);
        }
        Ok(look)
    }

    /// Saves a page (fsops::write_page_keeping). `first`: the first save of a
    /// sitting (history::Sitting).
    fn write_page(&self, path: &str, text: &str, expected_hash: &str, keep_mine: bool, first: bool) -> Result<WriteResult, FsError> {
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        let root = self.root()?;
        // What another program put in the place of the text the app knew stays in
        // the page for now, or goes: that text is only here.
        let look_outside = || {
            if std::fs::symlink_metadata(root.join(path)).is_ok() {
                self.seen.look_again(&root, path);
            } else {
                self.seen.deleted_outside(&root, path);
            }
        };
        if keep_mine {
            look_outside();
        }
        let sitting = history::Sitting { first, now: history::now() };
        let mut written = fsops::write_page_keeping(&root, path, text, expected_hash, keep_mine, &stamp(), Some(sitting)).inspect_err(|e| {
            if matches!(e, FsError::Conflict { .. }) {
                look_outside();
            }
        })?;
        self.seen.saved(&root, path, text, written.history_failed.take());
        written.history_failed = self.seen.take_trouble();
        Ok(written)
    }

    /// Keeps a page as it is now, among its earlier versions. Why it couldn't:
    /// before an older version is taken back each time, since the person is told
    /// it was kept; else when that wasn't told yet.
    fn keep_version(&self, path: &str, why: history::Why) -> Result<Option<String>, FsError> {
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        let failed = self.seen.keep(&self.root()?, path, why);
        let untold = self.seen.take_trouble();
        Ok(if why == history::Why::Older { failed } else { untold })
    }

    /// Tries again to finish the operation whose journal finishing kept
    /// (pageops::finish_journal), for the person's "Try again"; None when
    /// there is none. `asked_for`: the folder the note was shown for.
    fn retry_journal(&self, asked_for: &Path) -> Result<Option<pageops::Finished>, FsError> {
        let ws = self.workspace()?;
        version::ensure_asked_for(&ws.root, asked_for)?;
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        self.settle(&ws, || Ok(pageops::finish_journal_telling(&ws.root, &ws.journal, &mut |id, missed| proposals::finished(&ws.proposals, id, missed))))
    }

    /// Leaves that operation unfinished, at the person's word: its journal
    /// is kept under another name (pageops::set_aside_journal), and page
    /// operations run again. What it did; None when there is none.
    fn set_aside_journal(&self, asked_for: &Path) -> Result<Option<pageops::LeftAside>, FsError> {
        let ws = self.workspace()?;
        version::ensure_asked_for(&ws.root, asked_for)?;
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        proposals::left_unfinished(&ws.proposals);
        self.settle(&ws, || pageops::set_aside_journal(&ws.root, &ws.journal))
    }

    /// `operate` for what ends a half-done operation: whatever of it is made by then.
    fn settle<T>(&self, ws: &Workspace, work: impl FnOnce() -> Result<T, FsError>) -> Result<T, FsError> {
        let moves = pageops::journal_pairs(&ws.journal);
        let is_there = |rel: &str| std::fs::symlink_metadata(ws.root.join(rel)).is_ok();
        self.operate(&ws.root, |_| moves.into_iter().filter(|(from, to)| !is_there(from) && is_there(to)).collect(), work)
    }

    /// Whether a journal is kept and what is in its way, changing nothing
    /// (pageops::journal_status), for a page operation refused as
    /// `Unfinished` when no note about it is up (the window reloaded, say).
    /// Under the page lock: every operation's own journal is there while it
    /// runs, and isn't one kept.
    fn journal_status(&self, asked_for: &Path) -> Result<Option<pageops::Finished>, FsError> {
        let ws = self.workspace()?;
        version::ensure_asked_for(&ws.root, asked_for)?;
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(pageops::journal_status(&ws.root, &ws.journal))
    }

    /// Deletes: moves the entries into one new event in `.trash/`
    /// (pageops::move_to_trash_journaled), refused while a kept journal still
    /// needs one of them where it is. `asked_for`: the folder it was planned on.
    fn move_to_trash(&self, asked_for: &Path, paths: &[&str], stamp: &str) -> Result<String, FsError> {
        let ws = self.workspace()?;
        let _changing = self.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
        let into = |event: &str| paths.iter().map(|path| ((*path).to_owned(), format!("{event}/{path}"))).collect();
        self.operate(&ws.root, |event| event.as_deref().map_or_else(|_| Vec::new(), into), || {
            pageops::move_to_trash_journaled(&ws.root, asked_for, paths, stamp, Some(&ws.journal))
        })
    }

    fn workspace(&self) -> Result<Workspace, FsError> {
        self.workspace
            .lock()
            .unwrap()
            .clone()
            .ok_or(FsError::NoWorkspace)
    }

    fn root(&self) -> Result<PathBuf, FsError> {
        Ok(self.workspace()?.root)
    }

    /// Changes the saved settings, keeping everything else in them.
    fn update_settings(&self, change: impl FnOnce(&mut settings::Settings)) -> Result<(), FsError> {
        let _guard = self.settings_lock.lock().unwrap();
        if let Some(aside) = settings::update(&self.settings_path, change)? {
            *self.settings_note.lock().unwrap() = Some(aside);
        }
        Ok(())
    }

    /// Opens `root` and remembers it for the next launch.
    fn choose(&self, root: PathBuf) -> Result<(), FsError> {
        self.update_settings(|s| s.workspace = Some(root.clone()))?;
        self.open(root);
        Ok(())
    }

    /// Whether the open workspace's format question got "No, don't ask
    /// again".
    fn format_declined(&self) -> Result<bool, FsError> {
        let root = self.root()?;
        Ok(settings::load(&self.settings_path).format_declined(&root))
    }

    /// Remembers "No, don't ask again" for `asked_for`, the folder the
    /// question was asked about, in the app's settings. Refused when another
    /// folder is open by now.
    fn decline_format(&self, asked_for: &Path) -> Result<(), FsError> {
        let root = self.root()?;
        version::ensure_asked_for(&root, asked_for)?;
        self.update_settings(|s| s.decline_format(&root))?;
        history::keep_none(&root, true);
        Ok(())
    }

    /// The question's yes for `asked_for`, also after a no: the folder is marked
    /// (version::write), and earlier versions are kept in it.
    fn accept_format(&self, asked_for: &Path) -> Result<WorkspaceFormat, FsError> {
        let root = self.root()?;
        let format = version::write(&root, asked_for)?;
        if settings::load(&self.settings_path).format_declined(&root) {
            self.update_settings(|s| s.accept_format(&root))?;
        }
        history::keep_none(&root, false);
        Ok(format)
    }

    /// The Obsidian vault the open workspace is inside, unless that warning
    /// was dismissed for it (FORMAT "Workspace": it warns once).
    fn vault_warning(&self) -> Result<Option<PathBuf>, FsError> {
        let root = self.root()?;
        if settings::load(&self.settings_path).vault_warning_dismissed(&root) {
            return Ok(None);
        }
        Ok(vault::enclosing(&root))
    }

    /// Remembers in the app's settings that the warning about `shown_for`
    /// was dismissed. Refused when another folder is open by now.
    fn dismiss_vault_warning(&self, shown_for: &Path) -> Result<(), FsError> {
        let root = self.root()?;
        version::ensure_asked_for(&root, shown_for)?;
        self.update_settings(|s| s.dismiss_vault_warning(&root))
    }

    /// Remembers where the person left `folder` (place.rs). Refused when
    /// another folder is open by now.
    fn write_place(&self, folder: &Path, place: &place::Place) -> Result<(), FsError> {
        let ws = self.workspace()?;
        version::ensure_asked_for(&ws.root, folder)?;
        Ok(place::write(&ws.place, place)?)
    }
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[tauri::command]
fn get_workspace(state: State<'_, AppState>) -> Option<String> {
    state
        .workspace
        .lock()
        .unwrap()
        .as_ref()
        .map(|w| path_string(&w.root))
}

/// "Choose folder…" and "Change folder…": the folder panel, a sheet on the
/// window (panels.rs).
#[tauri::command]
async fn choose_workspace(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Option<String>, FsError> {
    let picked = panels::panel(&window)
        .set_title("Choose a folder for your notebook")
        .set_can_create_directories(true)
        .blocking_pick_folder();
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| FsError::Io {
        message: e.to_string(),
    })?;
    if !path.is_dir() {
        return Err(FsError::NoWorkspace);
    }
    state.choose(path.clone())?;
    Ok(Some(path_string(&path)))
}

/// The open panel of a file input on the page (src/editor/filePanels.ts), a
/// sheet on the window, offering what `filter` names (all files without
/// one). Returns the files picked, read, or `None` when it is cancelled.
/// Writes nothing, so it holds no lock while the panel is up.
#[tauri::command]
async fn pick_files(
    window: tauri::Window,
    multiple: bool,
    filter: Option<panels::PanelFilter>,
) -> Result<Option<Vec<panels::PickedFile>>, FsError> {
    let mut panel = panels::panel(&window);
    if let Some(filter) = &filter {
        let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
        panel = panel.add_filter(&filter.name, &extensions);
    }
    let picked = if multiple {
        panel.blocking_pick_files()
    } else {
        panel.blocking_pick_file().map(|one| vec![one])
    };
    let Some(picked) = picked else {
        return Ok(None);
    };
    picked
        .into_iter()
        .map(|file| {
            let path = file.into_path().map_err(|e| FsError::Io {
                message: e.to_string(),
            })?;
            panels::read_picked(&path)
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// What the open workspace's `.notebook-app/format.json` says (FORMAT "Version").
/// Reads only.
#[tauri::command]
async fn read_format(state: State<'_, AppState>) -> Result<WorkspaceFormat, FsError> {
    version::read(&state.root()?)
}

/// Writes `.notebook-app/format.json` after the person's "Yes", into
/// `workspace`, the folder the question was asked about. Refused when
/// another folder is open by now.
#[tauri::command]
async fn write_format(
    state: State<'_, AppState>,
    workspace: String,
) -> Result<WorkspaceFormat, FsError> {
    state.accept_format(Path::new(&workspace))
}

/// Whether the person answered "No, don't ask again" for the open workspace.
#[tauri::command]
async fn format_declined(state: State<'_, AppState>) -> Result<bool, FsError> {
    state.format_declined()
}

/// Remembers "No, don't ask again" for `workspace`, the folder the question
/// was asked about, outside it. Refused when another folder is open by now.
#[tauri::command]
async fn decline_format(state: State<'_, AppState>, workspace: String) -> Result<(), FsError> {
    state.decline_format(Path::new(&workspace))
}

/// The Obsidian vault the open workspace is inside, when the person is still
/// to be told. Reads only.
#[tauri::command]
async fn vault_warning(state: State<'_, AppState>) -> Result<Option<PathBuf>, FsError> {
    state.vault_warning()
}

/// Remembers that the warning about `workspace`, the folder it was shown for,
/// was dismissed, outside it. Refused when another folder is open by now.
#[tauri::command]
async fn dismiss_vault_warning(state: State<'_, AppState>, workspace: String) -> Result<(), FsError> {
    state.dismiss_vault_warning(Path::new(&workspace))
}

/// The look the person chose in Settings, or null before they chose one.
#[tauri::command]
async fn read_look(state: State<'_, AppState>) -> Result<Option<String>, FsError> {
    Ok(settings::load(&state.settings_path).look().map(str::to_string))
}

/// Keeps the look for every notebook on this Mac, in the app's own settings.
#[tauri::command]
async fn write_look(state: State<'_, AppState>, look: String) -> Result<(), FsError> {
    state.update_settings(|s| s.look = Some(look.into()))
}

/// What can stand behind the sidebar here (glass.rs): macOS's own glass from macOS 26 on.
#[tauri::command]
fn glass_there() -> Vec<glass::Kind> {
    let mut kinds = vec![glass::Kind::Painted];
    if cfg!(target_os = "macos") {
        kinds.push(glass::Kind::Still);
    }
    if glass::there() {
        kinds.push(glass::Kind::Glass);
    }
    kinds
}

/// What the person chose to stand there.
#[tauri::command]
async fn read_glass(state: State<'_, AppState>) -> Result<glass::Kind, FsError> {
    Ok(settings::load(&state.settings_path).behind())
}

/// Keeps that, for every notebook on this Mac.
#[tauri::command]
async fn write_glass(state: State<'_, AppState>, kind: glass::Kind) -> Result<(), FsError> {
    state.update_settings(|s| s.set_behind(kind))
}

/// The page says what is wanted and how wide the sidebar stands at the window's left
/// edge (0: hidden, or over the page). Answers what shows now (glass::seen).
#[tauri::command]
async fn show_glass(window: tauri::WebviewWindow, kind: glass::Kind, sidebar: f64) -> glass::Kind {
    glass::ask(&window, glass::Asked { kind, sidebar: if sidebar.is_finite() { sidebar.max(0.0) } else { 0.0 } })
}

/// The still picture for the sidebar (wallpaper.rs), and where on the display the page is.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StillPicture {
    key: String,
    /// None when it is the one the page has (`known`).
    url: Option<String>,
    width: f64,
    height: f64,
    x: f64,
    y: f64,
}

/// The wallpaper softened for a window that is dark or not; None when it has no still
/// picture. Made only when it isn't the one made last; `known`: the page's.
#[tauri::command]
async fn still_picture(window: tauri::WebviewWindow, state: State<'_, AppState>, dark: bool, known: Option<String>) -> Result<Option<StillPicture>, FsError> {
    let Some((path, place)) = glass::desk(&window) else { return Ok(None) };
    let Ok(meta) = std::fs::metadata(&path) else { return Ok(None) };
    let changed = meta.modified().ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |at| at.as_millis());
    let key = fsops::hash_bytes(format!("{path}|{changed}|{}|{}x{}|{dark}", meta.len(), place.width, place.height).as_bytes());
    let mut kept = state.still.lock().unwrap_or_else(PoisonError::into_inner);
    if kept.as_ref().is_none_or(|(of, _)| *of != key) {
        let source = wallpaper::Source { path, width: place.width as u32, height: place.height as u32, dark };
        let Some(made) = wallpaper::still(&source) else { return Ok(None) };
        *kept = Some((key.clone(), Arc::new(made)));
    }
    let Some((_, picture)) = kept.as_ref() else { return Ok(None) };
    let url = (known.as_deref() != Some(key.as_str())).then(|| {
        glass::lay(&window, picture.clone());
        format!("data:image/bmp;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, picture.as_slice()))
    });
    Ok(Some(StillPicture { key, url, width: place.width, height: place.height, x: place.x, y: place.y }))
}

/// The window's own colour, which the title bar lets through: the top of the desk.
#[tauri::command]
async fn window_colour(window: tauri::WebviewWindow, red: u8, green: u8, blue: u8) {
    glass::colour(&window, [red, green, blue]);
}

/// Whether macOS is asked for less transparency (appearance.rs).
#[tauri::command]
async fn reduces_transparency() -> bool {
    appearance::reduces_transparency()
}

/// Where the person left the open workspace, if that is known (place.rs).
#[tauri::command]
async fn read_place(state: State<'_, AppState>) -> Result<Option<place::Place>, FsError> {
    Ok(place::read(&state.workspace()?.place))
}

/// Remembers it for `workspace`, outside it. Refused when another folder is
/// open by now. The page sends one at a time, the newest last.
#[tauri::command]
async fn write_place(state: State<'_, AppState>, workspace: String, place: place::Place) -> Result<(), FsError> {
    state.write_place(Path::new(&workspace), &place)
}

#[tauri::command]
async fn list_tree(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<TreeEntry>, FsError> {
    let tree = state.list_tree()?;
    // On the side: the sidebar doesn't wait for it.
    std::thread::spawn(move || app.state::<AppState>().look_around());
    Ok(tree)
}

/// The folders `.notebookignore` names (ignored.rs), for the window's links:
/// what is in one is never listed. Reads only that file.
#[tauri::command]
async fn ignored_folders(state: State<'_, AppState>) -> Result<Vec<String>, FsError> {
    ignored::folders(&state.root()?)
}

/// The lines of `.notebookignore` that keep the app out of nothing, for a note in
/// the sidebar (ignored.rs `unused`).
#[tauri::command]
async fn unused_ignore_lines(state: State<'_, AppState>) -> Result<Vec<ignored::UnusedLine>, FsError> {
    ignored::unused(&state.root()?)
}

/// The pages that answer the first of `queries` that finds any (search.rs): at
/// most `limit`, and how many there are. `open`: the open page's text while it
/// has edits that aren't saved; the others: search::Ask. Without
/// queries, only reads what changed, so the next search is quick. Writes nothing.
#[tauri::command]
async fn search_text(
    state: State<'_, AppState>,
    queries: Vec<search::Asked>,
    limit: usize,
    open: Option<search::OpenPage>,
    also: Option<search::Query>,
    instead: Option<Vec<search::Query>>,
    named: Option<Vec<String>>,
    near: Option<bool>,
) -> Result<search::Found, FsError> {
    let root = state.root()?;
    let (instead, near) = (instead.unwrap_or_default(), near.unwrap_or(false));
    // A search that panicked leaves pages out at worst: the next one reads them.
    let mut cache = state.search.lock().unwrap_or_else(PoisonError::into_inner);
    search::search_text(&root, &mut cache, search::Ask { queries, limit, open, also, instead, named, near })
}

/// Every open task of the notebook by its page (search.rs): those of the page
/// `first`, then of the pages changed last. `open`: as for `search_text`. Writes
/// nothing.
#[tauri::command]
async fn open_tasks(state: State<'_, AppState>, first: Option<String>, open: Option<search::OpenPage>) -> Result<search::AllTasks, FsError> {
    let root = state.root()?;
    let mut cache = state.search.lock().unwrap_or_else(PoisonError::into_inner);
    search::open_tasks(&root, &mut cache, first.as_deref(), open.as_ref())
}

/// The pages that may link to a page named one of `names` (search.rs), for the
/// window to read and resolve. Writes nothing.
#[tauri::command]
async fn pages_linking(state: State<'_, AppState>, names: Vec<String>, open: Option<search::OpenPage>) -> Result<Vec<String>, FsError> {
    let root = state.root()?;
    let mut cache = state.search.lock().unwrap_or_else(PoisonError::into_inner);
    search::pages_linking(&root, &mut cache, &names, open.as_ref())
}

/// Which pages the person opens (used.rs), as `keep_used_pages` was given it.
#[tauri::command]
async fn used_pages(state: State<'_, AppState>) -> Result<Option<String>, FsError> {
    Ok(used::read(&state.workspace()?.used))
}

/// Keeps it for `workspace`, the folder whose pages they are, outside it.
/// Refused when another folder is open by now.
#[tauri::command]
async fn keep_used_pages(state: State<'_, AppState>, workspace: String, text: String) -> Result<(), FsError> {
    let open = state.workspace()?;
    version::ensure_asked_for(&open.root, Path::new(&workspace))?;
    used::write(&open.used, &text)
}

/// Which toggles and cards the person left open or closed (used.rs), as `keep_folds`
/// was given it.
#[tauri::command]
async fn kept_folds(state: State<'_, AppState>) -> Result<Option<String>, FsError> {
    Ok(used::read(&state.workspace()?.folds))
}

/// Keeps it for `workspace`, the folder whose pages they are in, outside it. Refused
/// when another folder is open by now.
#[tauri::command]
async fn keep_folds(state: State<'_, AppState>, workspace: String, text: String) -> Result<(), FsError> {
    let open = state.workspace()?;
    version::ensure_asked_for(&open.root, Path::new(&workspace))?;
    used::write(&open.folds, &text)
}

/// The size of a page's text the person chose, in pixels (src/lib/textSize.ts knows
/// which there are, and takes any other for the normal one).
#[tauri::command]
fn read_text_size(state: State<'_, AppState>) -> Option<serde_json::Value> {
    settings::load(&state.settings_path).text_size
}

/// Remembers it in the app's settings, for every notebook on this Mac; none: the
/// normal size.
#[tauri::command]
async fn write_text_size(state: State<'_, AppState>, size: Option<u32>) -> Result<(), FsError> {
    state.update_settings(|s| s.text_size = size.map(Into::into))
}

/// How wide a page is (src/lib/pageWidth.ts), as the app's settings have it; None:
/// none chosen.
#[tauri::command]
fn read_page_width(state: State<'_, AppState>) -> Option<serde_json::Value> {
    settings::load(&state.settings_path).page_width
}

/// Remembers it in the app's settings, for every notebook on this Mac; none: normal.
#[tauri::command]
async fn write_page_width(state: State<'_, AppState>, width: Option<String>) -> Result<(), FsError> {
    state.update_settings(|s| s.page_width = width.map(Into::into))
}

/// Puts text on the clipboard, for a menu's Copy as Markdown: the page may write
/// there itself only while a key or button of its own is pressed (clipboard.rs).
#[tauri::command]
fn copy_text(text: String) -> bool {
    clipboard::copy(&text)
}

/// Opens the print panel for the page that is open; `title` names the job, and a PDF
/// (print.rs). False: not done here, the page prints itself.
#[tauri::command]
async fn print_page(window: tauri::WebviewWindow, title: String) -> Result<bool, FsError> {
    print::page(&window, title).map_err(|e| FsError::Io { message: e.to_string() })
}

/// Light or dark, if the person chose one over what macOS says.
#[tauri::command]
fn chosen_appearance(state: State<'_, AppState>) -> Option<settings::Appearance> {
    settings::load(&state.settings_path).appearance()
}

/// Light or dark whatever macOS says, or as macOS says again (None): at once,
/// and remembered in the app's settings.
#[tauri::command]
async fn choose_appearance(app: AppHandle, state: State<'_, AppState>, appearance: Option<settings::Appearance>) -> Result<(), FsError> {
    show_appearance(&app, appearance);
    state.update_settings(|s| s.appearance = appearance.and_then(|appearance| serde_json::to_value(appearance).ok()))
}

/// The window takes it, and with it what the page is told macOS has
/// (`prefers-color-scheme`): nothing in the page knows who chose it.
fn show_appearance(app: &AppHandle, appearance: Option<settings::Appearance>) {
    app.set_theme(appearance.map(|appearance| match appearance {
        settings::Appearance::Light => tauri::Theme::Light,
        settings::Appearance::Dark => tauri::Theme::Dark,
    }));
}

/// The pages whose text may name `name`, a page's file name without `.md`, with
/// their text, for "what links here" (search.rs). Reads only.
#[tauri::command]
async fn pages_naming(state: State<'_, AppState>, name: String, since: Option<String>) -> Result<search::NamingPages, FsError> {
    let root = state.root()?;
    let mut cache = state.search.lock().unwrap_or_else(PoisonError::into_inner);
    search::pages_naming(&root, &mut cache, &name, since.as_deref())
}

#[tauri::command]
async fn read_page(state: State<'_, AppState>, path: String) -> Result<PageContent, FsError> {
    state.read_page(&path)
}

/// What another program wrote into the open page, of which the window shows the
/// version `known_hash` (look.rs). `waited_ms`: how long it has asked about this
/// change already.
#[tauri::command]
async fn look_at_page(state: State<'_, AppState>, path: String, known_hash: String, waited_ms: u64) -> Result<look::Look, FsError> {
    state.look_at_page(&path, &known_hash, Duration::from_millis(waited_ms))
}

/// From now on the window is told when something happens to the file of `page`,
/// the open one (watch.rs), and of no other; None: of none.
#[tauri::command]
async fn watch_page(app: AppHandle, state: State<'_, AppState>, page: Option<String>) -> Result<(), FsError> {
    let mut watch = state.watch.lock().unwrap_or_else(PoisonError::into_inner);
    // The old one ends before the new one starts.
    *watch = None;
    if let Some(page) = page {
        let root = state.root()?;
        let file = fsops::page_file(&root, &fsops::resolve_page_path(&root, &page)?)?;
        *watch = watch::Watch::start(&file, move || drop(app.emit(PAGE_TOUCHED_EVENT, &page)));
    }
    Ok(())
}

fn stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d %H.%M.%S").to_string()
}

#[tauri::command]
async fn write_page(
    state: State<'_, AppState>,
    path: String,
    text: String,
    expected_hash: String,
    keep_mine: bool,
    first: bool,
) -> Result<WriteResult, FsError> {
    state.write_page(&path, &text, &expected_hash, keep_mine, first)
}

/// The earlier versions of a page (history.rs). Changes nothing.
#[tauri::command]
async fn page_history(state: State<'_, AppState>, path: String) -> Result<history::PageHistory, FsError> {
    history::page_history(&state.root()?, &path)
}

/// The text of one of them. Changes nothing.
#[tauri::command]
async fn read_version(state: State<'_, AppState>, path: String, id: String) -> Result<PageContent, FsError> {
    history::read_version(&state.root()?, &path, &id)
}

/// Keeps a page as its file has it now: the person leaves it (`left`), or
/// takes back an older version (`older`). Why it couldn't: for `left` once a run.
#[tauri::command]
async fn keep_version(state: State<'_, AppState>, path: String, why: String) -> Result<Option<String>, FsError> {
    let why = match why.as_str() {
        "left" => history::Why::Left,
        "older" => history::Why::Older,
        other => return Err(FsError::InvalidPath { message: format!("no reason to keep a version: {other:?}") }),
    };
    state.keep_version(&path, why)
}

/// Stores an image added to a page in the page's `_assets` folder. The
/// bytes come as base64, which keeps the command plain JSON.
#[tauri::command]
async fn save_attachment(
    state: State<'_, AppState>,
    page: String,
    name: String,
    data_base64: String,
) -> Result<String, FsError> {
    let bytes = fsops::decode_attachment(&data_base64)?;
    // It picks a free name and makes the page's folders, which a page
    // operation running meanwhile could move or take.
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    fsops::save_attachment(&state.root()?, &page, &name, &bytes)
}

// Each page operation below names `workspace`, the folder it was planned on,
// and is refused when another is open by now ("Change folder…" meanwhile).

/// Makes a new page with `text`, never over one that is there; returns the
/// hash of its bytes. `writes`: pages whose links get their folder with it,
/// in the same checked operation (pageops.rs).
#[tauri::command]
async fn create_page(
    state: State<'_, AppState>,
    workspace: String,
    path: String,
    text: String,
    writes: Vec<PageWrite>,
) -> Result<String, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    state.operate(&ws.root, |_| Vec::new(), || pageops::create_page_journaled(&ws.root, Path::new(&workspace), &path, &text, &writes, Some(&ws.journal)))
}

/// Makes a copy of the page `from`, with its folder, as the page `to` next to it
/// (pageops/duplicate.rs); returns the hash of its bytes.
#[tauri::command]
async fn duplicate_page(
    state: State<'_, AppState>,
    workspace: String,
    from: String,
    to: String,
    pages: Vec<PageWrite>,
    writes: Vec<PageWrite>,
) -> Result<String, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    state.operate(&ws.root, |_| Vec::new(), || pageops::duplicate_page(&ws.root, Path::new(&workspace), &from, &to, &pages, &writes, Some(&ws.journal)))
}

fn from_and_to(moves: &[PageMove]) -> Vec<(String, String)> {
    moves.iter().map(|mv| (mv.from.clone(), mv.to.clone())).collect()
}

/// Moves pages and their folders and writes the pages whose links change,
/// as one checked operation (pageops.rs). With no moves, it writes pages:
/// a reorder's `order:`, `.notebook-root.md` at the top level.
#[tauri::command]
async fn move_pages(
    state: State<'_, AppState>,
    workspace: String,
    moves: Vec<PageMove>,
    writes: Vec<PageWrite>,
) -> Result<Vec<WrittenPage>, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    state.operate(&ws.root, |_| from_and_to(&moves), || pageops::move_pages_journaled(&ws.root, Path::new(&workspace), &moves, &writes, Some(&ws.journal)))
}

/// `move_pages` for entries in `.trash/` going back into the workspace.
#[tauri::command]
async fn restore_pages(
    state: State<'_, AppState>,
    workspace: String,
    moves: Vec<PageMove>,
    writes: Vec<PageWrite>,
) -> Result<Vec<WrittenPage>, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    state.operate(&ws.root, |_| from_and_to(&moves), || pageops::restore_pages_journaled(&ws.root, Path::new(&workspace), &moves, &writes, Some(&ws.journal)))
}

/// What finishing an operation a crash stopped did when the open workspace
/// was opened, once (pageops::finish_journal); None when there was nothing
/// to finish.
#[tauri::command]
fn take_journal_note(state: State<'_, AppState>) -> Option<pageops::Finished> {
    state.journal_note.lock().unwrap().take()
}

/// The name of a settings file that couldn't be read and was set aside, once.
#[tauri::command]
fn take_settings_note(state: State<'_, AppState>) -> Option<String> {
    let aside = state.settings_note.lock().unwrap().take()?;
    Some(aside.file_name()?.to_string_lossy().into_owned())
}

/// "Try again" on the note about an operation finishing couldn't complete
/// (AppState::retry_journal).
#[tauri::command]
async fn retry_journal(state: State<'_, AppState>, workspace: String) -> Result<Option<pageops::Finished>, FsError> {
    state.retry_journal(Path::new(&workspace))
}

/// "Leave it unfinished" on that note (AppState::set_aside_journal).
#[tauri::command]
async fn set_aside_journal(state: State<'_, AppState>, workspace: String) -> Result<Option<pageops::LeftAside>, FsError> {
    state.set_aside_journal(Path::new(&workspace))
}

/// A kept journal and what is in its way, changing nothing
/// (AppState::journal_status).
#[tauri::command]
async fn journal_status(state: State<'_, AppState>, workspace: String) -> Result<Option<pageops::Finished>, FsError> {
    state.journal_status(Path::new(&workspace))
}

/// Deletes: moves the entries (a page and its folder) into one new event
/// in `.trash/`; returns that event's folder.
#[tauri::command]
async fn move_to_trash(
    state: State<'_, AppState>,
    workspace: String,
    paths: Vec<String>,
) -> Result<String, FsError> {
    let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
    state.move_to_trash(Path::new(&workspace), &paths, &stamp())
}

#[tauri::command]
async fn list_trash(state: State<'_, AppState>) -> Result<Vec<TrashEvent>, FsError> {
    pageops::list_trash(&state.root()?)
}

/// What `.trash/` holds, for Empty Trash's confirmation (trash.rs). Reads only.
#[tauri::command]
async fn trash_contents(state: State<'_, AppState>) -> Result<trash::TrashContents, FsError> {
    trash::contents(&state.root()?)
}

/// Empty Trash: removes the entries the confirmation counted, for good
/// (trash.rs), under the page lock like every page operation, and refused
/// while a rename or move a crash stopped is kept unfinished. Not offered
/// anywhere but the window: the person confirms it there.
#[tauri::command]
async fn empty_trash(
    state: State<'_, AppState>,
    workspace: String,
    entries: Vec<String>,
) -> Result<trash::Emptied, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    trash::empty(&ws.root, Path::new(&workspace), &entries, Some(&ws.journal))
}

/// The pages at `paths`, those in `.trash/` too, each read now, with why for one
/// that can't be: what a page operation plans on, in one call.
#[tauri::command]
async fn read_pages(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<PageRead>, FsError> {
    Ok(pageops::read_pages(&state.root()?, &paths))
}

/// `.notebook-root.md`, the order of the top-level pages, or None.
#[tauri::command]
async fn read_root_order(state: State<'_, AppState>) -> Result<Option<PageContent>, FsError> {
    pageops::read_root_order(&state.root()?)
}

// What agents propose (proposals.rs, docs/proposals.md). These four are the
// person's side: the connector's engine (engine.rs) has no command for them.

fn utc_now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Every proposal about this notebook, with its state.
#[tauri::command]
async fn proposals_list(state: State<'_, AppState>) -> Result<proposals::Listed, FsError> {
    let ws = state.workspace()?;
    proposals::list(&ws.root, &ws.proposals)
}

/// One proposal whole; src/lib/proposals.ts makes the plan and the
/// differences of it.
#[tauri::command]
async fn proposal_show(state: State<'_, AppState>, id: String) -> Result<proposals::Shown, FsError> {
    let ws = state.workspace()?;
    proposals::show(&ws.root, &ws.proposals, &id)
}

/// The person accepts what they were shown: `seen`, `notebook` and the plan come
/// from it, and `part` when they take only some of its pieces.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn proposal_accept(
    state: State<'_, AppState>,
    workspace: String,
    id: String,
    seen: String,
    notebook: String,
    moves: Vec<PageMove>,
    writes: Vec<PageWrite>,
    ends: Vec<proposals::Ends>,
    part: Option<proposals::Part>,
) -> Result<proposals::Accepted, FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    state.operate(&ws.root, |_| from_and_to(&moves), || {
        proposals::accept(&ws.root, Path::new(&workspace), &ws.proposals, &id, &seen, &notebook, &moves, &writes, &ends, part.as_ref(), &utc_now())
    })
}

/// The person doesn't want it.
#[tauri::command]
async fn proposal_reject(state: State<'_, AppState>, workspace: String, id: String) -> Result<(), FsError> {
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let ws = state.workspace()?;
    proposals::reject(&ws.root, Path::new(&workspace), &ws.proposals, &id, &utc_now())
}

#[tauri::command]
async fn write_recovery(
    state: State<'_, AppState>,
    id: String,
    path: String,
    text: String,
    base_hash: String,
) -> Result<(), FsError> {
    let ws = state.workspace()?;
    recovery::write(&ws.recovery, &id, &path, &text, &base_hash, ws.folder.as_ref())
}

#[tauri::command]
async fn list_recoveries(state: State<'_, AppState>) -> Result<Vec<RecoverySummary>, FsError> {
    let ws = state.workspace()?;
    recovery::list(&ws.root, &ws.recovery)
}

#[tauri::command]
async fn remove_recovery(state: State<'_, AppState>, id: String) -> Result<(), FsError> {
    recovery::remove(&state.workspace()?.recovery, &id)
}

#[tauri::command]
async fn trash_recovery(state: State<'_, AppState>, id: String) -> Result<Option<String>, FsError> {
    let ws = state.workspace()?;
    recovery::trash(&ws.root, &ws.recovery, &id, &stamp())
}

/// Discarded edits that their recovery copy doesn't hold: the page's own
/// text goes to `.trash/` instead.
#[tauri::command]
async fn trash_edits(
    state: State<'_, AppState>,
    id: String,
    path: String,
    text: String,
) -> Result<String, FsError> {
    let ws = state.workspace()?;
    recovery::trash_edits(&ws.root, &ws.recovery, &id, &path, &text, &stamp())
}

#[tauri::command]
async fn restore_recovery(state: State<'_, AppState>, id: String) -> Result<Restored, FsError> {
    let ws = state.workspace()?;
    // It writes the copy's page, as a save does.
    let _changing = state.page_lock.lock().unwrap_or_else(PoisonError::into_inner);
    let sitting = history::Sitting { first: true, now: history::now() };
    state.operate(&ws.root, |_| Vec::new(), || recovery::restore_keeping(&ws.root, &ws.recovery, &id, &stamp(), Some(sitting)))
}

/// The page saved everything (or, for the system's request, kept what it
/// couldn't save in recovery copies): the app ends.
#[tauri::command]
fn exit_app(app: AppHandle) {
    app.state::<AppState>().quit.page_done(&AppQuit(app.clone()));
}

/// The page is handling the app's own Quit: its time limit is lifted, so a
/// slow save isn't cut off. If the page can't save (an outside change needs
/// a decision), it stays open and says so.
#[tauri::command]
fn cancel_quit(state: State<'_, AppState>) {
    state.quit.page_handling();
}

/// The page couldn't keep its edits anywhere (not saved, no recovery copy),
/// so the system's quit request is turned down and the app stays open.
#[tauri::command]
fn refuse_quit(app: AppHandle) {
    app.state::<AppState>().quit.page_refused(&AppQuit(app.clone()));
}

/// What quitting does in the app (quit::Host).
struct AppQuit(AppHandle);

impl quit::Host for AppQuit {
    fn ask_page(&self, system: bool) -> bool {
        if !system {
            return self.0.emit(QUIT_EVENT, QuitAsk { system }).is_ok();
        }
        // AppKit is asking (applicationShouldTerminate:): the event goes
        // through the event loop rather than from inside AppKit's call.
        let app = self.0.clone();
        std::thread::spawn(move || {
            if app.emit(QUIT_EVENT, QuitAsk { system }).is_err() {
                app.state::<AppState>().quit.page_done(&AppQuit(app.clone()));
            }
        });
        true
    }

    fn reply(&self, quit: bool) {
        #[cfg(target_os = "macos")]
        if self.0.run_on_main_thread(move || quit::native::reply(quit)).is_err() {
            self.0.exit(0);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = quit;
    }

    fn exit(&self) {
        self.0.exit(0);
    }
}

/// Ends the app when the page hasn't answered request `generation` in time.
fn quit_time_limit(app: &AppHandle, generation: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_FALLBACK);
        app.state::<AppState>().quit.timed_out(&AppQuit(app.clone()), generation);
    });
}

fn settings_item(handle: &AppHandle) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::with_id(handle, SETTINGS_MENU_ID, "Settings…", true, Some("CmdOrCtrl+,"))
}

/// The stock menu, except that on macOS the application submenu is rebuilt
/// so its Quit is our own item (the stock one can't be intercepted) and it has
/// Settings…, and the
/// File menu starts with New Page, Search…, Earlier Versions…, Print…, Empty Trash…
/// and Clean Up Unused Images…, the Edit menu ends with Copy as Markdown and Find on
/// Page…, the View menu starts with Show or Hide Sidebar and the text's size, and Help
/// has Keyboard Shortcuts.
fn install_menu(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();
    let menu = Menu::default(handle)?;
    {
        use tauri::menu::{MenuItemKind, PredefinedMenuItem};
        let submenu = |name: &str| -> tauri::Result<_> {
            Ok(menu.items()?.into_iter().find_map(|item| match item {
                MenuItemKind::Submenu(sub) if sub.text().is_ok_and(|text| text == name) => Some(sub),
                _ => None,
            }))
        };
        if let Some(edit) = submenu("Edit")? {
            let find = MenuItem::with_id(handle, FIND_MENU_ID, "Find on Page…", true, Some("CmdOrCtrl+F"))?;
            let keys = if cfg!(target_os = "macos") { "Alt+Cmd+F" } else { "Ctrl+H" };
            let replace = MenuItem::with_id(handle, REPLACE_MENU_ID, "Find and Replace…", true, Some(keys))?;
            let markdown = MenuItem::with_id(handle, COPY_MARKDOWN_MENU_ID, "Copy as Markdown", true, Some("Shift+CmdOrCtrl+C"))?;
            edit.append_items(&[&PredefinedMenuItem::separator(handle)?, &markdown, &PredefinedMenuItem::separator(handle)?, &find, &replace])?;
            // (On a Mac it is in the app's own menu, below.)
            #[cfg(not(target_os = "macos"))]
            edit.append_items(&[&PredefinedMenuItem::separator(handle)?, &settings_item(handle)?])?;
        }
        if let Some(view) = submenu("View")? {
            let keys = if cfg!(target_os = "macos") { "Ctrl+Cmd+S" } else { "Ctrl+Alt+S" };
            let sidebar = MenuItem::with_id(handle, SIDEBAR_MENU_ID, "Show or Hide Sidebar", true, Some(keys))?;
            let larger = MenuItem::with_id(handle, TEXT_LARGER_MENU_ID, "Larger Text", true, Some("CmdOrCtrl+="))?;
            let smaller = MenuItem::with_id(handle, TEXT_SMALLER_MENU_ID, "Smaller Text", true, Some("CmdOrCtrl+-"))?;
            let normal = MenuItem::with_id(handle, TEXT_NORMAL_MENU_ID, "Normal Text Size", true, Some("CmdOrCtrl+0"))?;
            let separator = || PredefinedMenuItem::separator(handle);
            view.insert_items(&[&sidebar, &separator()?, &larger, &smaller, &normal, &separator()?], 0)?;
        }
        if let Some(file) = submenu("File")? {
            let new_page = MenuItem::with_id(handle, NEW_PAGE_MENU_ID, "New Page", true, Some("CmdOrCtrl+N"))?;
            let search = MenuItem::with_id(handle, SEARCH_MENU_ID, "Search…", true, Some("CmdOrCtrl+K"))?;
            let empty = MenuItem::with_id(handle, EMPTY_TRASH_MENU_ID, "Empty Trash…", true, None::<&str>)?;
            let unused = MenuItem::with_id(handle, UNUSED_FILES_MENU_ID, "Clean Up Unused Images…", true, None::<&str>)?;
            let versions = MenuItem::with_id(handle, VERSIONS_MENU_ID, "Earlier Versions…", true, None::<&str>)?;
            let print = MenuItem::with_id(handle, PRINT_MENU_ID, "Print…", true, Some("CmdOrCtrl+P"))?;
            let separator = || PredefinedMenuItem::separator(handle);
            file.insert_items(&[&new_page, &search, &separator()?, &versions, &print, &separator()?, &empty, &unused, &separator()?], 0)?;
        }
        if let Some(help) = submenu("Help")? {
            let shortcuts = MenuItem::with_id(handle, SHORTCUTS_MENU_ID, "Keyboard Shortcuts", true, Some("Shift+CmdOrCtrl+/"))?;
            help.append(&shortcuts)?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{AboutMetadata, PredefinedMenuItem, Submenu};
        let name = handle.package_info().name.clone();
        let about = AboutMetadata {
            name: Some(name.clone()),
            version: Some(handle.package_info().version.to_string()),
            ..Default::default()
        };
        let quit = MenuItem::with_id(
            handle,
            QUIT_MENU_ID,
            format!("Quit {name}"),
            true,
            Some("CmdOrCtrl+Q"),
        )?;
        let app_menu = Submenu::with_items(
            handle,
            &name,
            true,
            &[
                &PredefinedMenuItem::about(handle, Some(&format!("About {name}")), Some(about))?,
                &PredefinedMenuItem::separator(handle)?,
                &settings_item(handle)?,
                &PredefinedMenuItem::separator(handle)?,
                &PredefinedMenuItem::services(handle, None)?,
                &PredefinedMenuItem::separator(handle)?,
                &PredefinedMenuItem::hide(handle, Some(&format!("Hide {name}")))?,
                &PredefinedMenuItem::hide_others(handle, None)?,
                &PredefinedMenuItem::show_all(handle, None)?,
                &PredefinedMenuItem::separator(handle)?,
                &quit,
            ],
        )?;
        menu.remove_at(0)?;
        menu.prepend(&app_menu)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

fn request_quit(app: &AppHandle) {
    if let Some(generation) = app.state::<AppState>().quit.menu(&AppQuit(app.clone())) {
        quit_time_limit(app, generation);
    }
}

/// The system's quit request (the Dock's Quit, logout, restart, shutdown)
/// waits for the page to save (quit.rs). Without it, edits typed in the last
/// moment are still in their recovery copy.
#[cfg(target_os = "macos")]
fn wait_for_the_page_on_system_quit(app: &AppHandle) {
    let app = app.clone();
    let installed = quit::native::install(move || {
        let (answer, generation) = app.state::<AppState>().quit.should_terminate(&AppQuit(app.clone()));
        if let Some(generation) = generation {
            quit_time_limit(&app, generation);
        }
        answer
    });
    if let Err(why) = installed {
        eprintln!("Relievo: the system's quit request won't wait for the page to save ({why})");
    }
}

/// The folder the app keeps its own files in (settings, recovery copies),
/// given the one its identifier names. A debug build (`pnpm tauri dev`, the
/// e2e checks) uses one of its own next to it, `<identifier>.dev`, so a
/// development build never opens the folder the installed app remembers nor
/// mixes its recovery copies with the installed app's (gap check 2026-11-17,
/// item 5). A release build keeps the identifier's folder exactly.
fn own_dir(release_dir: PathBuf, debug: bool) -> PathBuf {
    if !debug {
        return release_dir;
    }
    let mut name = release_dir.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".dev");
    release_dir.with_file_name(name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the window: macOS mustn't rewrite typed quotes and dashes (BB-02).
    text_input::turn_off_text_substitutions();
    let stay = stay::Stay::default();
    let builder = tauri::Builder::default().plugin(stay.plugin());
    // In place of Tauri's own answer, which is this reload alone.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(move |webview| {
        stay.went_down();
        if let Err(why) = webview.reload() {
            eprintln!("Relievo: the window couldn't be loaded again ({why})");
        }
    });
    builder
        .plugin(tauri_plugin_dialog::init())
        // Website and mail links clicked in a page open in the default app
        // (the page calls `open_url`, scoped in capabilities/default.json).
        // The plugin's own click handler is off: the editor decides what a
        // click on a link does, and never lets the webview follow it.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_owned();
            std::thread::spawn(move || {
                let root = app.state::<AppState>().root();
                let response = match root.and_then(|root| media::workspace_file(&root, &path)) {
                    Ok((bytes, mime)) => tauri::http::Response::builder()
                        .header("Content-Type", mime)
                        .body(bytes),
                    Err(_) => tauri::http::Response::builder()
                        .status(404)
                        .body(Vec::new()),
                };
                responder.respond(response.unwrap());
            });
        })
        .setup(|app| {
            let debug = cfg!(debug_assertions);
            let settings_path = own_dir(app.path().app_config_dir()?, debug).join("settings.json");
            #[cfg(debug_assertions)]
            let settings_path = e2e::settings_path().unwrap_or(settings_path);
            // Before anything is written into them: the page says it, once.
            let unreadable = settings::set_aside_unreadable(&settings_path).ok().flatten();
            let settings = settings::load(&settings_path);
            if let Some(appearance) = settings.appearance() {
                show_appearance(app.handle(), Some(appearance));
            }
            let saved = settings.workspace.filter(|path| path.is_dir());
            #[cfg(debug_assertions)]
            let saved = e2e::workspace().or(saved);
            let state = AppState {
                workspace: Mutex::new(None),
                watch: Mutex::new(None),
                still: Mutex::new(None),
                heads: Mutex::default(),
                search: Mutex::default(),
                settings_path,
                settings_lock: Mutex::new(()),
                page_lock: Mutex::new(()),
                app_data: own_dir(app.path().app_data_dir()?, debug),
                quit: quit::Quit::default(),
                journal_note: Mutex::new(None),
                settings_note: Mutex::new(unreadable),
                seen: seen::Seen::default(),
            };
            // Before any workspace is open: the empty folders recovery
            // copies left go (a copy is written on every unsaved edit).
            recovery::sweep_empty_folders(&state.app_data);
            if let Some(root) = saved {
                state.open(root);
            }
            app.manage(state);
            install_menu(app)?;
            #[cfg(target_os = "macos")]
            wait_for_the_page_on_system_quit(app.handle());
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == QUIT_MENU_ID {
                request_quit(app);
            } else if [EMPTY_TRASH_MENU_ID, UNUSED_FILES_MENU_ID, SEARCH_MENU_ID, FIND_MENU_ID, REPLACE_MENU_ID, NEW_PAGE_MENU_ID, SIDEBAR_MENU_ID, SETTINGS_MENU_ID, VERSIONS_MENU_ID, PRINT_MENU_ID, COPY_MARKDOWN_MENU_ID, TEXT_LARGER_MENU_ID, TEXT_SMALLER_MENU_ID, TEXT_NORMAL_MENU_ID, SHORTCUTS_MENU_ID]
                .contains(&id) {
                let _ = app.emit(MENU_EVENT, id);
            }
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(debug_assertions)]
            e2e::e2e_config,
            #[cfg(debug_assertions)]
            e2e::e2e_report,
            get_workspace,
            choose_workspace,
            pick_files,
            list_tree,
            ignored_folders,
            unused_ignore_lines,
            search_text,
            open_tasks,
            pages_naming,
            pages_linking,
            used_pages,
            keep_used_pages,
            kept_folds,
            keep_folds,
            chosen_appearance,
            choose_appearance,
            read_text_size,
            write_text_size,
            read_page_width,
            write_page_width,
            copy_text,
            print_page,
            read_page,
            look_at_page,
            watch_page,
            page_history,
            read_version,
            keep_version,
            read_format,
            write_format,
            format_declined,
            decline_format,
            vault_warning,
            dismiss_vault_warning,
            read_look,
            write_look,
            glass_there,
            read_glass,
            write_glass,
            show_glass,
            still_picture,
            window_colour,
            reduces_transparency,
            read_place,
            write_place,
            write_page,
            save_attachment,
            create_page,
            duplicate_page,
            move_pages,
            restore_pages,
            take_journal_note,
            take_settings_note,
            retry_journal,
            set_aside_journal,
            journal_status,
            move_to_trash,
            list_trash,
            trash_contents,
            empty_trash,
            read_pages,
            read_root_order,
            proposals_list,
            proposal_show,
            proposal_accept,
            proposal_reject,
            write_recovery,
            list_recoveries,
            remove_recovery,
            trash_recovery,
            trash_edits,
            restore_recovery,
            exit_app,
            cancel_quit,
            refuse_quit
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // What an agent wrote since the window last had the focus.
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<AppState>().look_around();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's state as it starts, with its config and data folders in `dir`.
    fn app_in(dir: &Path) -> AppState {
        AppState {
            workspace: Mutex::new(None),
            watch: Mutex::new(None),
            still: Mutex::new(None),
            heads: Mutex::default(),
            search: Mutex::default(),
            settings_path: dir.join("config/settings.json"),
            settings_lock: Mutex::new(()),
            page_lock: Mutex::new(()),
            app_data: dir.join("app-data"),
            quit: quit::Quit::default(),
            journal_note: Mutex::new(None),
            settings_note: Mutex::new(None),
            seen: seen::Seen::default(),
        }
    }

    /// A notebook that is open and listed, and its folder.
    fn notebook(tmp: &Path, files: &[(&str, &str)]) -> (AppState, PathBuf) {
        let root = tmp.join("Notes");
        std::fs::create_dir(&root).unwrap();
        for (rel, text) in files {
            put(&root, rel, text);
        }
        // Long enough ago for a listing to remember which file each page is.
        std::thread::sleep(Duration::from_millis(2100));
        let app = app_in(tmp);
        app.choose(root.clone()).unwrap();
        list(&app);
        (app, root)
    }

    fn put(root: &Path, rel: &str, text: &str) {
        let page = root.join(rel);
        std::fs::create_dir_all(page.parent().unwrap()).unwrap();
        std::fs::write(page, text).unwrap();
    }

    /// A listing, with what the app does after each.
    fn list(app: &AppState) {
        app.list_tree().unwrap();
        app.look_around();
    }

    /// Why and what each earlier version of a page is, the newest first.
    fn versions(root: &Path, rel: &str) -> Vec<(String, String)> {
        let listed = history::page_history(root, rel).unwrap().versions;
        listed.into_iter().map(|v| (v.why, history::read_version(root, rel, &v.id).unwrap().text)).collect()
    }

    fn told_as(all: &[(&str, &str)]) -> Vec<(String, String)> {
        all.iter().map(|(why, text)| ((*why).to_owned(), (*text).to_owned())).collect()
    }

    const OUTSIDE: &str = "before it was changed outside";

    #[test]
    fn the_open_page_takes_what_an_agent_wrote_and_keeps_what_it_held() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("Brief.md", "the brief\n")]);
        let known = app.read_page("Brief.md").unwrap().hash;
        let long = Duration::from_secs(5);
        assert_eq!(app.look_at_page("Brief.md", &known, long), Ok(look::Look::Same));
        std::fs::write(root.join("Brief.md"), "the agent's\n").unwrap();
        let told = look::Look::Changed { text: "the agent's\n".into(), hash: fsops::hash_bytes(b"the agent's\n") };
        assert_eq!(app.look_at_page("Brief.md", &known, long), Ok(told));
        assert_eq!(versions(&root, "Brief.md"), told_as(&[(OUTSIDE, "the brief\n")]));
        assert_eq!(std::fs::read(root.join("Brief.md")).unwrap(), b"the agent's\n");
    }

    /// The question "Keep earlier versions … in this folder?" got a no: nothing of the app's
    /// is in the folder then, whoever changes a page (an outside reviewer's finding, 2026-12-26: the
    /// no hid the question, and the versions were kept all the same).
    #[test]
    fn a_no_to_the_folder_of_earlier_versions_leaves_none_there() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("Brief.md", "the brief\n"), ("Gone.md", "g\n")]);
        let none = |root: &Path| assert!(!root.join(".notebook-app").exists());
        app.decline_format(&root).unwrap();
        let page = app.read_page("Brief.md").unwrap();
        app.read_page("Gone.md").unwrap();
        let WriteResult { hash, .. } = app.write_page("Brief.md", "mine\n", &page.hash, false, true).unwrap();
        none(&root);
        // Another program's change, and a page it deletes.
        put(&root, "Brief.md", "an agent's\n");
        std::fs::remove_file(root.join("Gone.md")).unwrap();
        list(&app);
        none(&root);
        // "Keep mine" over the other's: that is in the Trash, as ever.
        app.write_page("Brief.md", "mine again\n", &hash, true, false).unwrap();
        none(&root);
        assert!(root.join(".trash").exists());
        // Started again, the no holds; and it can be taken back.
        let again = app_in(tmp.path());
        again.open(root.clone());
        let page = again.read_page("Brief.md").unwrap();
        again.write_page("Brief.md", "and again\n", &page.hash, false, true).unwrap();
        none(&root);
        again.accept_format(&root).unwrap();
        assert_eq!(again.format_declined(), Ok(false));
        assert!(root.join(".notebook-app/format.json").exists());
        let page = again.read_page("Brief.md").unwrap();
        again.write_page("Brief.md", "kept now\n", &page.hash, false, true).unwrap();
        assert_eq!(versions(&root, "Brief.md").len(), 1);
    }

    #[test]
    fn a_page_that_was_only_looked_at_and_left_keeps_what_an_agent_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("Brief.md", "the brief\n"), ("Never opened.md", "n\n")]);
        app.read_page("Brief.md").unwrap();
        list(&app);
        assert!(!root.join(".notebook-app").exists(), "looking makes nothing");
        // Another page is open by now, or none.
        put(&root, "Brief.md", "an agent's\n");
        put(&root, "Never opened.md", "an agent's too\n");
        // (A page it doesn't know isn't read either.)
        list(&app);
        assert_eq!(versions(&root, "Brief.md"), told_as(&[(OUTSIDE, "the brief\n")]));
        assert_eq!(versions(&root, "Never opened.md"), [], "the app never knew it");
        // Nothing changed since: nothing is kept again.
        list(&app);
        assert_eq!(versions(&root, "Brief.md").len(), 1);
    }

    #[test]
    fn the_text_an_agent_replaced_while_nobody_told_the_app_is_kept_when_the_page_is_read_again() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Brief.md", "the brief\n");
        let app = app_in(tmp.path());
        app.choose(root.clone()).unwrap();
        app.read_page("Brief.md").unwrap();
        put(&root, "Brief.md", "an agent's\n");
        assert_eq!(app.read_page("Brief.md").unwrap().text, "an agent's\n");
        assert_eq!(versions(&root, "Brief.md"), told_as(&[(OUTSIDE, "the brief\n")]));
        // What the app saves itself is nobody's change.
        app.write_page("Brief.md", "mine\n", &fsops::hash_bytes(b"an agent's\n"), false, false).unwrap();
        app.read_page("Brief.md").unwrap();
        assert_eq!(versions(&root, "Brief.md").len(), 1);
    }

    #[test]
    fn a_save_that_is_refused_keeps_the_text_that_was_replaced_and_keep_mine_the_one_it_replaces() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Brief.md", "one\n");
        let app = app_in(tmp.path());
        app.choose(root.clone()).unwrap();
        let one = app.read_page("Brief.md").unwrap().hash;
        put(&root, "Brief.md", "two\n");
        assert_eq!(app.write_page("Brief.md", "mine\n", &one, false, true), Err(FsError::Conflict { deleted: false }));
        assert_eq!(versions(&root, "Brief.md"), told_as(&[(OUTSIDE, "one\n")]));
        // It wrote once more while the person was asked. Theirs stays now.
        put(&root, "Brief.md", "three\n");
        let kept = app.write_page("Brief.md", "mine\n", &one, true, true).unwrap();
        assert!(kept.trashed.is_some() && kept.history_failed.is_none());
        // (That program's own text of a moment before was a draft: history.rs.)
        let all = [("before your version took its place", "three\n"), (OUTSIDE, "one\n")];
        assert_eq!(versions(&root, "Brief.md"), told_as(&all));
        // Deleted outside: the same, and kept mine it is there again.
        std::fs::remove_file(root.join("Brief.md")).unwrap();
        assert_eq!(app.write_page("Brief.md", "more\n", &kept.hash, false, false), Err(FsError::Conflict { deleted: true }));
        app.write_page("Brief.md", "more\n", &kept.hash, true, false).unwrap();
        assert_eq!(versions(&root, "Brief.md")[0], ("before it was deleted outside".to_owned(), "mine\n".to_owned()));
        assert_eq!(versions(&root, "Brief.md").len(), 3);
        // Gone while the question was up: what stood there is kept all the same.
        put(&root, "Brief.md", "again\n");
        assert!(app.write_page("Brief.md", "last\n", &fsops::hash_bytes(b"more\n"), false, false).is_err());
        std::fs::remove_file(root.join("Brief.md")).unwrap();
        app.write_page("Brief.md", "last\n", &fsops::hash_bytes(b"more\n"), true, false).unwrap();
        assert_eq!(versions(&root, "Brief.md")[0], ("before it was deleted outside".to_owned(), "again\n".to_owned()));
        // One that can't be made keeps nothing either.
        put(&root, "Brief.md", "theirs\n");
        let count = versions(&root, "Brief.md").len();
        fsops::between::at("checked", {
            let root = root.clone();
            move || put(&root, "Brief.md", "theirs, once more\n")
        });
        assert!(app.write_page("Brief.md", "mine, at last\n", &fsops::hash_bytes(b"last\n"), true, false).is_err());
        assert!(versions(&root, "Brief.md").iter().all(|(why, text)| why != "before your version took its place" || text == "three\n"), "{:?}", versions(&root, "Brief.md"));
        assert_eq!(versions(&root, "Brief.md").len(), count + 1, "the person's last text, which the program replaced");
    }

    #[test]
    fn nothing_of_one_notebook_is_kept_in_another() {
        let tmp = tempfile::tempdir().unwrap();
        let (one, two) = (tmp.path().join("One"), tmp.path().join("Two"));
        put(&one, "Page.md", "one's\n");
        put(&two, "Page.md", "two's\n");
        let app = app_in(tmp.path());
        app.choose(one.clone()).unwrap();
        app.read_page("Page.md").unwrap();
        app.choose(two.clone()).unwrap();
        // What a command for the first one still had under way.
        app.seen.saved(&one, "Page.md", "late\n", None);
        app.read_page("Page.md").unwrap();
        app.seen.deleted_outside(&one, "Page.md");
        list(&app);
        assert!(!one.join(".notebook-app").exists() && !two.join(".notebook-app").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn versions_follow_a_page_and_a_folder_renamed_outside() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("Work.md", "w\n"), ("Work/A.md", "a\n"), ("Work/B.md", "b\n"), ("Other.md", "o\n")]);
        // A was written in an earlier run, B just now, Other never.
        history::keep(&root, "Work/A.md", b"old a\n", history::Why::Left, history::now()).unwrap();
        app.write_page("Work/B.md", "new b\n", &fsops::hash_bytes(b"b\n"), false, true).unwrap();
        std::fs::rename(root.join("Work"), root.join("Plans")).unwrap();
        std::fs::rename(root.join("Other.md"), root.join("Another.md")).unwrap();
        list(&app);
        assert_eq!(versions(&root, "Plans/A.md"), told_as(&[("after editing", "old a\n")]));
        assert_eq!(versions(&root, "Plans/B.md"), told_as(&[("before editing", "b\n")]));
        assert!(!root.join(".notebook-app/history/Work").exists());
        // Told once: what moved is the folder, and the page next to it.
        let mut moves = history::page_history(&root, "Plans/B.md").unwrap().moves;
        moves.iter_mut().for_each(|at| at.moves.sort());
        let moved = |from: &str, to: &str| (from.to_owned(), to.to_owned());
        assert_eq!(moves.iter().map(|at| &at.moves).collect::<Vec<_>>(), [&vec![moved("Other.md", "Another.md"), moved("Work", "Plans")]]);
        list(&app);
        assert_eq!(history::page_history(&root, "Plans/B.md").unwrap().moves.len(), 1);
        // The app goes on from there: its next save there is its own.
        app.read_page("Plans/B.md").unwrap();
        assert_eq!(versions(&root, "Plans/B.md").len(), 1);
    }

    #[test]
    fn a_page_renamed_and_then_written_by_another_program_takes_its_versions_along() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("A.md", "a\n"), ("B.md", "b\n")]);
        history::keep(&root, "A.md", b"old a\n", history::Why::Left, history::now()).unwrap();
        // Before the window has the focus again, as Obsidian would.
        std::fs::rename(root.join("A.md"), root.join("C.md")).unwrap();
        put(&root, "C.md", "a, and more\n");
        // One deleted and another one made isn't a rename.
        std::fs::remove_file(root.join("B.md")).unwrap();
        put(&root, "D.md", "b\n");
        std::thread::sleep(Duration::from_millis(2100));
        list(&app);
        assert_eq!(versions(&root, "C.md"), told_as(&[("after editing", "old a\n")]));
        let moves = history::page_history(&root, "C.md").unwrap().moves;
        assert_eq!(moves.iter().map(|at| at.moves.len()).collect::<Vec<_>>(), [1]);
    }

    #[test]
    fn a_page_the_app_showed_and_another_program_deleted_is_kept_though_it_isn_t_open() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("Work/A.md", "a\n"), ("Never opened.md", "n\n"), ("B.md", "b\n")]);
        app.read_page("Work/A.md").unwrap();
        app.read_page("B.md").unwrap();
        // One the app itself deleted, and then for good.
        let event = app.move_to_trash(&root, &["B.md"], "2026-12-22 14.05.12").unwrap();
        std::fs::remove_dir_all(root.join(&event)).unwrap();
        std::fs::remove_dir_all(root.join("Work")).unwrap();
        std::fs::remove_file(root.join("Never opened.md")).unwrap();
        list(&app);
        assert_eq!(versions(&root, "Work/A.md"), told_as(&[("before it was deleted outside", "a\n")]));
        assert_eq!(std::fs::read_dir(root.join(".notebook-app/history")).unwrap().count(), 1);
        assert_eq!(app.seen.take_trouble(), None);
        list(&app);
        assert_eq!(versions(&root, "Work/A.md").len(), 1);
    }

    #[test]
    fn the_app_s_own_rename_and_delete_are_no_rename_outside() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("A.md", "a\n"), ("B.md", "b\n"), ("Quiet.md", "q\n")]);
        app.write_page("A.md", "aa\n", &fsops::hash_bytes(b"a\n"), false, true).unwrap();
        let mv = |from: &str, to: &str| PageMove { from: from.into(), to: to.into(), join: false };
        // (Quiet is still the file the last listing saw; A was saved since.)
        let moves = [mv("A.md", "C.md"), mv("Quiet.md", "Still.md")];
        app.operate(&root, |_| from_and_to(&moves), || pageops::move_pages(&root, &root, &moves, &[])).unwrap();
        app.move_to_trash(&root, &["B.md"], "2026-12-22 14.05.12").unwrap();
        list(&app);
        let history = history::page_history(&root, "C.md").unwrap();
        assert_eq!(history.moves.len(), 1, "written down once: {:?}", history.moves);
        assert_eq!(versions(&root, "C.md"), told_as(&[("before editing", "a\n")]));
        // The page is the same one for the app: another program's change to it.
        put(&root, "C.md", "theirs\n");
        app.read_page("C.md").unwrap();
        assert_eq!(versions(&root, "C.md"), told_as(&[(OUTSIDE, "aa\n"), ("before editing", "a\n")]));
    }

    #[test]
    fn that_versions_can_t_be_kept_is_told_once_and_the_page_is_saved() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Page.md", "one\n");
        put(&root, ".notebook-app", "a file in its place\n");
        let app = app_in(tmp.path());
        app.choose(root.clone()).unwrap();
        let save = |text: &str, was: &str| app.write_page("Page.md", text, &fsops::hash_bytes(was.as_bytes()), false, true).unwrap();
        assert!(save("two\n", "one\n").history_failed.is_some());
        assert_eq!(save("three\n", "two\n").history_failed, None);
        assert_eq!(app.keep_version("Page.md", history::Why::Left).unwrap(), None);
        // But for taking a version back, where it is said what was kept.
        assert!(app.keep_version("Page.md", history::Why::Older).unwrap().is_some());
        assert!(app.keep_version("Page.md", history::Why::Older).unwrap().is_some());
        assert_eq!(std::fs::read(root.join("Page.md")).unwrap(), b"three\n");
        // Another folder: told again.
        app.choose(root.clone()).unwrap();
        assert!(app.keep_version("Page.md", history::Why::Left).unwrap().is_some());
    }

    #[test]
    fn the_first_version_of_a_day_has_all_others_cleaned() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Notes");
        put(&root, "Page.md", "p\n");
        put(&root, "Quiet.md", "q\n");
        for day in 1..=7 {
            put(&root, &format!(".notebook-app/history/Quiet.md/2020-01-0{day} 09.00.00 +0200 after editing.md"), &format!("{day}\n"));
        }
        let app = app_in(tmp.path());
        app.choose(root.clone()).unwrap();
        let count = || history::page_history(&root, "Quiet.md").unwrap().versions.len();
        app.write_page("Page.md", "pp\n", &fsops::hash_bytes(b"p\n"), false, true).unwrap();
        for _ in 0..50 {
            if count() == 5 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(count(), 5);
        // Once a day.
        put(&root, ".notebook-app/history/Quiet.md/2019-01-01 09.00.00 +0200 after editing.md", "0\n");
        app.write_page("Page.md", "ppp\n", &fsops::hash_bytes(b"pp\n"), false, true).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(count(), 6);
    }

    #[test]
    fn what_the_app_s_own_operations_write_is_no_change_outside_and_what_came_before_them_is() {
        let tmp = tempfile::tempdir().unwrap();
        let (app, root) = notebook(tmp.path(), &[("A.md", "a\n"), ("Links.md", "[[A]]\n"), ("Other.md", "o\n")]);
        for page in ["A.md", "Links.md", "Other.md"] {
            app.read_page(page).unwrap();
        }
        // An agent was at one of them; the app hasn't looked since.
        put(&root, "Other.md", "theirs, [[A]]\n");
        let moves = [PageMove { from: "A.md".into(), to: "B.md".into(), join: false }];
        let write = |path: &str, text: &str, was: &str| PageWrite { path: path.into(), text: text.into(), expected_hash: fsops::hash_bytes(was.as_bytes()) };
        let writes = [write("Links.md", "[[B]]\n", "[[A]]\n"), write("Other.md", "theirs, [[B]]\n", "theirs, [[A]]\n")];
        let rename = || pageops::move_pages(&root, &root, &moves, &writes);
        app.operate(&root, |_| from_and_to(&moves), rename).unwrap();
        // One that is refused moves nothing, for `seen` neither.
        let onto = [PageMove { from: "Links.md".into(), to: "Other.md".into(), join: false }];
        assert!(app.operate(&root, |_| from_and_to(&onto), || pageops::move_pages(&root, &root, &onto, &[])).is_err());
        list(&app);
        for page in ["B.md", "Other.md"] {
            app.read_page(page).unwrap();
        }
        assert_eq!((versions(&root, "B.md"), versions(&root, "Links.md")), (vec![], vec![]));
        assert_eq!(versions(&root, "Other.md"), told_as(&[(OUTSIDE, "o\n")]));
        put(&root, "Links.md", "an agent's\n");
        list(&app);
        assert_eq!(versions(&root, "Links.md"), told_as(&[(OUTSIDE, "[[B]]\n")]));
    }

    #[test]
    fn a_half_done_rename_finished_or_left_takes_the_versions_of_what_moved_along() {
        for finish in [true, false] {
            let tmp = tempfile::tempdir().unwrap();
            let (app, root) = notebook(tmp.path(), &[("A.md", "a\n"), ("A/Sub.md", "s\n")]);
            app.write_page("A.md", "aa\n", &fsops::hash_bytes(b"a\n"), false, true).unwrap();
            app.write_page("A/Sub.md", "ss\n", &fsops::hash_bytes(b"s\n"), false, true).unwrap();
            // The page moved, then the app was gone; its folder can't follow yet.
            let mv = |from: &str, to: &str| PageMove { from: from.into(), to: to.into(), join: false };
            pageops::journal_only(&root, &app.workspace().unwrap().journal, &[mv("A.md", "B.md"), mv("A", "B")], &[]);
            std::fs::rename(root.join("A.md"), root.join("B.md")).unwrap();
            if finish {
                app.retry_journal(&root).unwrap();
                assert_eq!(versions(&root, "B/Sub.md"), told_as(&[("before editing", "s\n")]));
            } else {
                app.set_aside_journal(&root).unwrap();
                assert_eq!(versions(&root, "A/Sub.md"), told_as(&[("before editing", "s\n")]));
            }
            list(&app);
            assert_eq!(versions(&root, "B.md"), told_as(&[("before editing", "a\n")]), "finished: {finish}");
        }
    }

    #[test]
    fn an_opened_workspace_keeps_its_recovery_copies_in_the_app_data_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let state = app_in(tmp.path());
        let root = tmp.path().join("Notes");
        std::fs::create_dir(&root).unwrap();

        state.open(root.clone());
        let ws = state.workspace().unwrap();
        assert_eq!(ws.root, root);
        assert_eq!(ws.recovery, recovery::copies_dir(&state.app_data, &root));
        // FORMAT "Workspace": never in the workspace itself.
        assert!(!ws.recovery.starts_with(&root));
    }

    #[test]
    fn edits_a_crash_left_are_offered_in_a_notebook_renamed_since() {
        let tmp = tempfile::tempdir().unwrap();
        let state = app_in(tmp.path());
        let root = tmp.path().join("Notes");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("A.md"), "a\n").unwrap();
        state.open(root.clone());
        let ws = state.workspace().unwrap();
        recovery::write(&ws.recovery, "s1", "A.md", "typed\n", "h", ws.folder.as_ref()).unwrap();
        drop(state);

        let moved = tmp.path().join("My notes");
        std::fs::rename(&root, &moved).unwrap();
        let state = app_in(tmp.path());
        state.open(moved.clone());
        let ws = state.workspace().unwrap();
        assert_eq!(recovery::list(&ws.root, &ws.recovery).unwrap().len(), 1);
    }

    #[test]
    fn opening_a_notebook_marks_the_accept_a_crash_stopped_after_the_change() {
        let tmp = tempfile::tempdir().unwrap();
        let state = app_in(tmp.path());
        let root = tmp.path().join("Notes");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("A.md"), "new\n").unwrap();
        let store = proposals::Store::of(&state.app_data, &root);
        let folder = store.folder.clone();
        std::fs::create_dir_all(&folder).unwrap();
        let version = fsops::hash_bytes(b"new\n");
        std::fs::write(folder.join("a-1.json"), format!(r#"{{"format":2,"id":"a-1","made":"m","by":"a","client":"a","why":"w","kind":"page","page":"A.md","version":"v","text":"{version}"}}"#)).unwrap();
        std::fs::write(folder.join("a-1.decision.json"), format!(r#"{{"format":2,"decision":"accepted","at":"t","page":"A.md","version":"{version}","makes":[{{"path":"A.md","version":"{version}"}}],"done":false}}"#)).unwrap();
        state.open(root.clone());
        std::fs::write(root.join("A.md"), "typed since\n").unwrap();
        let listed = serde_json::to_value(proposals::list(&root, &store).unwrap()).unwrap();
        assert_eq!(listed["proposals"][0]["state"], "accepted");
    }

    #[test]
    fn opening_a_workspace_clears_the_copies_its_pages_hold_already_and_keeps_the_rest() {
        // A copy is written on every unsaved edit (BB-13): the edits of one
        // the page holds were saved before the app ended.
        let tmp = tempfile::tempdir().unwrap();
        let state = app_in(tmp.path());
        let root = tmp.path().join("Notes");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("Saved.md"), "typed\n").unwrap();
        std::fs::write(root.join("Unsaved.md"), "loaded\n").unwrap();
        let copies = recovery::copies_dir(&state.app_data, &root);
        recovery::write(&copies, "saved", "Saved.md", "typed\n", "h", None).unwrap();
        recovery::write(&copies, "unsaved", "Unsaved.md", "typed\n", "h", None).unwrap();

        state.open(root.clone());
        assert!(!copies.join("saved.json").exists());
        let listed: Vec<_> = recovery::list(&root, &copies).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(listed, ["unsaved"]);
        assert_eq!(std::fs::read(root.join("Unsaved.md")).unwrap(), b"loaded\n", "pages untouched");
    }

    #[test]
    fn a_no_is_remembered_for_its_workspace_across_a_restart_and_outside_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (notes, other) = (tmp.path().join("Notes"), tmp.path().join("Other"));
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&other).unwrap();

        let app = app_in(tmp.path());
        assert_eq!(app.format_declined(), Err(FsError::NoWorkspace));
        app.choose(notes.clone()).unwrap();
        assert_eq!(app.format_declined(), Ok(false));
        app.decline_format(&notes).unwrap();
        assert_eq!(app.format_declined(), Ok(true));

        // Restarted, the remembered workspace opens (as `run` does), and the
        // answer holds.
        let restarted = app_in(tmp.path());
        restarted.open(settings::load(&restarted.settings_path).workspace.unwrap());
        assert_eq!(restarted.workspace().unwrap().root, notes);
        assert_eq!(restarted.format_declined(), Ok(true));
        // Another workspace is asked. Choosing it keeps the first one's answer.
        restarted.choose(other.clone()).unwrap();
        assert_eq!(restarted.format_declined(), Ok(false));
        restarted.choose(notes.clone()).unwrap();
        assert_eq!(restarted.format_declined(), Ok(true));
        // Nothing went into either workspace.
        assert_eq!(std::fs::read_dir(&notes).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(&other).unwrap().count(), 0);
    }

    #[test]
    fn an_answer_to_the_question_about_another_folder_changes_nothing() {
        // "Change folder…" opened Other while the question about Notes was
        // still on screen, and its answer comes in now.
        let tmp = tempfile::tempdir().unwrap();
        let (notes, other) = (tmp.path().join("Notes"), tmp.path().join("Other"));
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&other).unwrap();
        let app = app_in(tmp.path());
        app.choose(notes.clone()).unwrap();
        app.choose(other.clone()).unwrap();

        // "No, don't ask again", and "Yes" as write_format runs it.
        assert_eq!(app.decline_format(&notes), Err(FsError::WorkspaceChanged));
        let yes = version::write(&app.root().unwrap(), &notes);
        assert_eq!(yes, Err(FsError::WorkspaceChanged));

        assert_eq!(app.format_declined(), Ok(false));
        app.choose(notes.clone()).unwrap();
        assert_eq!(app.format_declined(), Ok(false));
        assert_eq!(std::fs::read_dir(&notes).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(&other).unwrap().count(), 0);
    }

    #[test]
    fn a_vault_warning_comes_until_it_is_dismissed_and_only_for_its_workspace() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = tmp.path().join("Vault");
        let (notes, loose) = (vault.join("Notes"), tmp.path().join("Loose"));
        std::fs::create_dir_all(vault.join(".obsidian")).unwrap();
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&loose).unwrap();
        let canonical = std::fs::canonicalize(&vault).unwrap();

        let app = app_in(tmp.path());
        assert_eq!(app.vault_warning(), Err(FsError::NoWorkspace));
        app.choose(notes.clone()).unwrap();
        assert_eq!(app.vault_warning(), Ok(Some(canonical.clone())));
        // Asked again, not dismissed: it stays, across a restart too.
        let restarted = app_in(tmp.path());
        restarted.open(notes.clone());
        assert_eq!(restarted.vault_warning(), Ok(Some(canonical.clone())));

        app.dismiss_vault_warning(&notes).unwrap();
        assert_eq!(app.vault_warning(), Ok(None));
        let restarted = app_in(tmp.path());
        restarted.open(notes.clone());
        assert_eq!(restarted.vault_warning(), Ok(None));

        // Another folder in the vault is told on its own.
        let other = vault.join("Other");
        std::fs::create_dir(&other).unwrap();
        app.choose(other.clone()).unwrap();
        assert_eq!(app.vault_warning(), Ok(Some(canonical)));
        // A folder in no vault isn't.
        app.choose(loose.clone()).unwrap();
        assert_eq!(app.vault_warning(), Ok(None));
        // A dismissal for the folder before it changes nothing.
        assert_eq!(app.dismiss_vault_warning(&other), Err(FsError::WorkspaceChanged));
        app.choose(other.clone()).unwrap();
        assert!(app.vault_warning().unwrap().is_some());

        // Nothing went into the workspaces or the vault.
        for folder in [&notes, &other, &loose] {
            assert_eq!(std::fs::read_dir(folder).unwrap().count(), 0);
        }
        assert_eq!(std::fs::read_dir(vault.join(".obsidian")).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(&vault).unwrap().count(), 3);
    }

    #[test]
    fn where_the_person_left_a_workspace_is_remembered_across_a_restart_and_outside_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (notes, other) = (tmp.path().join("Notes"), tmp.path().join("Other"));
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&other).unwrap();
        let left = place::Place { page: Some("A.md".into()), sidebar_width: Some(300), ..Default::default() };

        let app = app_in(tmp.path());
        app.open(notes.clone());
        app.write_place(&notes, &left).unwrap();
        // One that comes late, with another folder open, isn't that folder's.
        app.open(other.clone());
        assert!(matches!(app.write_place(&notes, &left), Err(FsError::WorkspaceChanged)));
        assert_eq!(place::read(&app.workspace().unwrap().place), None);

        let app = app_in(tmp.path());
        app.open(notes.clone());
        assert_eq!(place::read(&app.workspace().unwrap().place), Some(left));
        for folder in [&notes, &other] {
            assert_eq!(std::fs::read_dir(folder).unwrap().count(), 0, "nothing in the notebook");
        }
    }

    // The place and the record came from two branches (docs/joining.md).
    #[test]
    fn a_rename_a_crash_stopped_takes_the_place_along_where_it_moved_something() {
        let place = |page: &str, open: &[&str]| place::Place { page: Some(page.into()), open: open.iter().map(|o| (*o).into()).collect(), block: Some(3), ..Default::default() };
        // Finished; and kept, since a page it writes is out of reach: B is there either way.
        for ignored in ["", "Zed.md\n"] {
            let tmp = tempfile::tempdir().unwrap();
            let app = app_in(tmp.path());
            let notes = tmp.path().join("Notes");
            half_done_at(&app, &notes);
            make(&notes, &[(".notebookignore", ignored)]);
            let file = place::file(&app.app_data, &recovery::workspace_key(&notes));
            place::write(&file, &place("A.md", &["A.md", "A/Sub.md", "AB.md", "Home.md"])).unwrap();
            assert!(opened(&app, &notes).0.is_some_and(|n| n.kept != ignored.is_empty()));
            // (Its folder isn't there: only the page's own row moved.)
            assert_eq!(place::read(&file), Some(place("B.md", &["B.md", "A/Sub.md", "AB.md", "Home.md"])), "{ignored:?}");
        }
        // The move couldn't be made: the page is where it was.
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        let notes = tmp.path().join("Notes");
        half_done_at(&app, &notes);
        make(&notes, &[("A.md", "a\n"), ("B.md", "taken\n"), ("Home.md", "[A](./A.md)\n")]);
        let file = place::file(&app.app_data, &recovery::workspace_key(&notes));
        place::write(&file, &place("A.md", &["A.md"])).unwrap();
        assert!(opened(&app, &notes).0.is_some_and(|n| n.kept));
        assert_eq!(place::read(&file), Some(place("A.md", &["A.md"])));
        // Another copy of the app is at it right now, its move made: it may still
        // go back, so nothing is followed until it is settled.
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        let notes = tmp.path().join("Notes");
        half_done_at(&app, &notes);
        assert!(notes.join("B.md").exists() && !notes.join("A.md").exists());
        let file = place::file(&app.app_data, &recovery::workspace_key(&notes));
        place::write(&file, &place("A.md", &["A.md"])).unwrap();
        let theirs = pageops::turn(&recovery::journal_file(&app.app_data, &notes)).unwrap();
        assert!(opened(&app, &notes).0.is_some_and(|n| n.in_use && n.kept));
        assert_eq!(place::read(&file), Some(place("A.md", &["A.md"])));
        drop(theirs);
        assert!(opened(&app, &notes).0.is_some_and(|n| !n.kept));
        assert_eq!(place::read(&file), Some(place("B.md", &["B.md"])));
    }

    #[test]
    fn a_journal_finishing_kept_waits_for_try_again_or_leave_it_unfinished() {
        let tmp = tempfile::tempdir().unwrap();
        let (notes, other) = (tmp.path().join("Notes"), tmp.path().join("Other"));
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::fs::write(notes.join("A.md"), "a\n").unwrap();
        let app = app_in(tmp.path());
        let journal = recovery::journal_file(&app.app_data, &notes);
        std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
        std::fs::write(&journal, b"{ not a journal").unwrap();

        // Opened: it can't be read, so it is kept and said once.
        app.choose(notes.clone()).unwrap();
        assert!(app.journal_note.lock().unwrap().take().is_some_and(|n| n.unreadable.is_some()));
        let rename = pageops::move_pages_journaled(
            &notes,
            &notes,
            &[PageMove { from: "A.md".into(), to: "B.md".into(), join: false }],
            &[],
            Some(&app.workspace().unwrap().journal),
        );
        assert_eq!(rename, Err(FsError::Unfinished));
        // The note is gone (taken once; the window reloaded, say): asked
        // again, it is said again, changing nothing.
        let status = app.journal_status(&notes).unwrap().expect("kept");
        assert!(status.unreadable.is_some() && status.kept && status.only_looked, "{status:?}");
        assert_eq!(std::fs::read(&journal).unwrap(), b"{ not a journal");
        // Try again: still unreadable, still kept.
        assert!(app.retry_journal(&notes).unwrap().is_some_and(|n| n.unreadable.is_some() && n.kept));
        assert!(journal.exists());
        // Asked about another folder than the open one: nothing happens.
        assert_eq!(app.set_aside_journal(&other), Err(FsError::WorkspaceChanged));
        assert_eq!(app.retry_journal(&other), Err(FsError::WorkspaceChanged));
        assert_eq!(app.journal_status(&other), Err(FsError::WorkspaceChanged));
        // Left unfinished: kept under another name, never in the workspace.
        let aside = app.set_aside_journal(&notes).unwrap().unwrap().kept_at;
        assert_eq!(std::fs::read(&aside).unwrap(), b"{ not a journal");
        assert!(!aside.starts_with(&notes));
        assert!(!journal.exists());
        assert_eq!(app.retry_journal(&notes), Ok(None));
        assert_eq!(app.journal_status(&notes), Ok(None));
        let rename = pageops::move_pages_journaled(
            &notes,
            &notes,
            &[PageMove { from: "A.md".into(), to: "B.md".into(), join: false }],
            &[],
            Some(&app.workspace().unwrap().journal),
        );
        assert!(rename.is_ok(), "{rename:?}");
    }

    // The review of night2-nits: the command passes the workspace's journal,
    // so a delete that takes what a kept one still needs is refused.
    #[test]
    fn a_delete_waits_for_a_kept_journal_only_when_it_takes_what_the_journal_needs() {
        let tmp = tempfile::tempdir().unwrap();
        let notes = tmp.path().join("Notes");
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("A.md"), "a\n").unwrap();
        std::fs::write(notes.join("Other.md"), "o\n").unwrap();
        let app = app_in(tmp.path());
        app.choose(notes.clone()).unwrap();
        // A rename the journal records, none of it made yet, kept.
        pageops::journal_only(&notes, &app.workspace().unwrap().journal, &[PageMove { from: "A.md".into(), to: "B.md".into(), join: false }], &[]);
        assert_eq!(app.move_to_trash(&notes, &["A.md"], "2026-12-01 10.00.00"), Err(FsError::Unfinished));
        assert!(notes.join("A.md").exists());
        assert!(app.move_to_trash(&notes, &["Other.md"], "2026-12-01 10.00.00").is_ok());
        assert!(!notes.join("Other.md").exists());
    }

    #[test]
    fn a_workspace_with_a_newer_format_is_never_changed_by_finishing_at_open_or_on_try_again() {
        // The review of journal-fixes: Try again (and opening) finished a
        // journal in a workspace that opens read-only.
        let tmp = tempfile::tempdir().unwrap();
        let notes = tmp.path().join("Notes");
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("A.md"), "a\n").unwrap();
        std::fs::write(notes.join("Home.md"), "[A](./A.md)\n").unwrap();
        let app = app_in(tmp.path());
        let journal = recovery::journal_file(&app.app_data, &notes);
        // A rename the journal records, none of it made yet (a crash right
        // after the journal was written).
        let writes = [PageWrite {
            path: "Home.md".into(),
            text: "[A](./B.md)\n".into(),
            expected_hash: fsops::hash_bytes(b"[A](./A.md)\n"),
        }];
        pageops::journal_only(&notes, &journal, &[PageMove { from: "A.md".into(), to: "B.md".into(), join: false }], &writes);
        std::fs::create_dir(notes.join(".notebook-app")).unwrap();
        std::fs::write(notes.join(".notebook-app/format.json"), "{\"format\": \"99.0\"}\n").unwrap();
        let kept = std::fs::read(&journal).unwrap();
        let before: Vec<_> = ["A.md", "Home.md"].iter().map(|p| std::fs::read(notes.join(p)).ok()).collect();

        app.choose(notes.clone()).unwrap();
        let note = app.journal_note.lock().unwrap().take().expect("a note");
        assert!(matches!(note.not_writable, Some(FsError::ReadOnly { .. })) && note.kept, "{note:?}");
        let again = app.retry_journal(&notes).unwrap().expect("a note");
        assert!(matches!(again.not_writable, Some(FsError::ReadOnly { .. })) && again.kept, "{again:?}");
        let now: Vec<_> = ["A.md", "Home.md"].iter().map(|p| std::fs::read(notes.join(p)).ok()).collect();
        assert_eq!(now, before, "nothing moved or written");
        assert!(!notes.join("B.md").exists());
        assert_eq!(std::fs::read(&journal).unwrap(), kept, "kept as it was");
    }

    // Review of 2026-12-22, finding 2: a record is kept under the folder's path,
    // so a drive that came back under another name, or a copy of the notebook,
    // opened half done with no word of it.

    const HALF_DONE: [(&str, &str); 3] = [("B.md", "a\n"), ("Home.md", "[A](./B.md)\n"), ("Zed.md", "[A](./A.md)\n")];

    /// The rename of A.md to B.md, kept half done at `notes`: Zed.md still
    /// links to A.md.
    fn half_done_at(app: &AppState, notes: &Path) -> PathBuf {
        make(notes, &[("A.md", "a\n"), ("Home.md", "[A](./A.md)\n"), ("Zed.md", "[A](./A.md)\n")]);
        let journal = recovery::journal_file(&app.app_data, notes);
        let write = |page: &str| PageWrite {
            path: page.into(),
            text: "[A](./B.md)\n".into(),
            expected_hash: fsops::hash_bytes(b"[A](./A.md)\n"),
        };
        let moves = [PageMove { from: "A.md".into(), to: "B.md".into(), join: false }];
        pageops::journal_only(notes, &journal, &moves, &[write("Home.md"), write("Zed.md")]);
        std::fs::remove_file(notes.join("A.md")).unwrap();
        make(notes, &HALF_DONE);
        journal
    }

    fn make(dir: &Path, files: &[(&str, &str)]) {
        std::fs::create_dir_all(dir).unwrap();
        for (page, text) in files {
            std::fs::write(dir.join(page), text).unwrap();
        }
    }

    /// Opens `folder`: what the window is told, and Zed.md's text.
    fn opened(app: &AppState, folder: &Path) -> (Option<pageops::Finished>, String) {
        app.choose(folder.to_path_buf()).unwrap();
        let note = app.journal_note.lock().unwrap().take();
        (note, std::fs::read_to_string(folder.join("Zed.md")).unwrap())
    }

    #[test]
    fn a_kept_record_is_found_again_when_the_folder_is_at_another_path() {
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        half_done_at(&app, &tmp.path().join("USB/Notes"));
        // The drive comes back under another name.
        std::fs::rename(tmp.path().join("USB"), tmp.path().join("USB 1")).unwrap();
        let moved = tmp.path().join("USB 1/Notes");
        let (note, zed) = opened(&app, &moved);
        assert!(note.is_some_and(|n| n.written == 1 && !n.kept));
        assert_eq!(zed, "[A](./B.md)\n");
        // Finished: nothing is said at the next open.
        assert!(opened(&app, &moved).0.is_none());
        // A copy made before that is still half done, and found too.
        let copy = tmp.path().join("Copy");
        make(&copy, &HALF_DONE);
        assert!(opened(&app, &copy).0.is_some_and(|n| n.written == 1 && !n.kept));
    }

    // Both came from other branches (docs/joining.md): what the app stays out of
    // proves nothing, so the moved notebook's record waits where it is.
    #[test]
    fn a_moved_notebook_s_record_waits_while_the_app_stays_out_of_a_page_it_writes() {
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        let journal = half_done_at(&app, &tmp.path().join("USB/Notes"));
        std::fs::rename(tmp.path().join("USB"), tmp.path().join("USB 1")).unwrap();
        let moved = tmp.path().join("USB 1/Notes");
        make(&moved, &[(".notebookignore", "Zed.md\n")]);
        let (note, zed) = opened(&app, &moved);
        assert!(note.is_none(), "{note:?}");
        assert_eq!(zed, "[A](./A.md)\n");
        assert!(journal.exists());
        std::fs::remove_file(moved.join(".notebookignore")).unwrap();
        let (note, zed) = opened(&app, &moved);
        assert!(note.is_some_and(|n| n.written == 1 && !n.kept));
        assert_eq!(zed, "[A](./B.md)\n");
    }

    // The record stayed under the old path, and opening a folder finishes the one
    // under its own path without a look at whether it still holds that operation.
    #[test]
    fn a_record_finished_elsewhere_isn_t_done_again_when_the_folder_is_back_at_its_path() {
        let before: [(&str, &str); 3] = [("A.md", "a\n"), ("Home.md", "[A](./A.md)\n"), ("Zed.md", "[A](./A.md)\n")];
        let renamed_on: [(&str, &str); 3] = [("C.md", "a\n"), ("Home.md", "[A](./C.md)\n"), ("Zed.md", "[A](./C.md)\n")];
        for since in [before, renamed_on] {
            let tmp = tempfile::tempdir().unwrap();
            let app = app_in(tmp.path());
            let (usb, usb_1) = (tmp.path().join("USB"), tmp.path().join("USB 1"));
            half_done_at(&app, &usb);
            std::fs::rename(&usb, &usb_1).unwrap();
            assert!(opened(&app, &usb_1).0.is_some_and(|n| !n.kept));
            // The person renames the page back, or on to C; the drive is USB again.
            std::fs::remove_file(usb_1.join("B.md")).unwrap();
            make(&usb_1, &since);
            std::fs::rename(&usb_1, &usb).unwrap();
            let (note, zed) = opened(&app, &usb);
            assert!(note.is_none(), "{since:?}: {note:?}");
            assert_eq!(zed, since[2].1);
            assert!(usb.join(since[0].0).exists() && !usb.join("B.md").exists());
        }
    }

    #[test]
    fn a_copy_opened_while_the_notebook_is_still_there_leaves_the_notebook_its_record() {
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        let notes = tmp.path().join("Notes");
        half_done_at(&app, &notes);
        let copy = tmp.path().join("Copy of Notes");
        make(&copy, &HALF_DONE);
        let (note, zed) = opened(&app, &copy);
        assert!(note.is_some_and(|n| n.written == 1 && !n.kept));
        assert_eq!(zed, "[A](./B.md)\n");
        // Its own, so it is finished though a page of it was edited since.
        std::fs::write(notes.join("Home.md"), "edited [A](./A.md)\n").unwrap();
        let (note, zed) = opened(&app, &notes);
        assert!(note.is_some_and(|n| n.written == 1 && n.skipped == ["Home.md"] && !n.kept));
        assert_eq!(zed, "[A](./B.md)\n");
    }

    #[test]
    fn a_record_is_taken_for_no_folder_but_one_that_holds_that_half_done_operation() {
        let others: [(&str, &[(&str, &str)]); 6] = [
            (
                "the app stays out of a page of it",
                &[(".notebookignore", "Zed.md\n"), ("B.md", "a\n"), ("Home.md", "[A](./B.md)\n"), ("Zed.md", "[A](./A.md)\n")],
            ),
            ("from before the rename", &[("A.md", "a\n"), ("Home.md", "[A](./A.md)\n"), ("Zed.md", "[A](./A.md)\n")]),
            ("after the whole rename", &[("B.md", "a\n"), ("Home.md", "[A](./B.md)\n"), ("Zed.md", "[A](./B.md)\n")]),
            ("a page of it changed since", &[("B.md", "a\n"), ("Home.md", "[A](./B.md) more\n"), ("Zed.md", "[A](./A.md)\n")]),
            ("a page of it missing", &[("B.md", "a\n"), ("Zed.md", "[A](./A.md)\n")]),
            ("both names there", &[("A.md", "a\n"), ("B.md", "a\n"), ("Home.md", "[A](./B.md)\n"), ("Zed.md", "[A](./A.md)\n")]),
        ];
        for (what, files) in others {
            let tmp = tempfile::tempdir().unwrap();
            let app = app_in(tmp.path());
            half_done_at(&app, &tmp.path().join("Notes"));
            let other = tmp.path().join("Other");
            make(&other, files);
            let (note, zed) = opened(&app, &other);
            assert!(note.is_none(), "{what}: {note:?}");
            assert_eq!(zed, files.last().unwrap().1, "{what}");
        }
    }

    #[test]
    fn a_record_left_unfinished_in_a_moved_folder_stays_left() {
        let tmp = tempfile::tempdir().unwrap();
        let app = app_in(tmp.path());
        let notes = tmp.path().join("Notes");
        half_done_at(&app, &notes);
        let moved = tmp.path().join("Moved");
        std::fs::rename(&notes, &moved).unwrap();
        // The disk refuses Zed.md for now, so the record waits.
        let locked = |on: &str| {
            let done = std::process::Command::new("/usr/bin/chflags").arg(on).arg(moved.join("Zed.md")).status();
            assert!(done.unwrap().success());
        };
        if cfg!(target_os = "macos") {
            locked("uchg");
            assert!(opened(&app, &moved).0.is_some_and(|n| n.kept));
            assert!(app.set_aside_journal(&moved).unwrap().is_some());
            locked("nouchg");
            let (note, zed) = opened(&app, &moved);
            assert!(note.is_none(), "{note:?}");
            assert_eq!(zed, "[A](./A.md)\n", "left as the person said");
        }
    }

    #[test]
    fn a_release_build_keeps_the_installed_apps_folders_as_they_are() {
        let dir = PathBuf::from("/Users/me/Library/Application Support/io.github.humantolik.relievo");
        assert_eq!(own_dir(dir.clone(), false), dir);
    }

    #[test]
    fn a_debug_build_keeps_its_settings_and_recovery_copies_in_folders_of_its_own() {
        // Gap check 2026-11-17, item 5: `pnpm tauri dev` must never open the
        // folder the installed app remembers, nor mix recovery copies with it.
        let dir = PathBuf::from("/Users/me/Library/Application Support/io.github.humantolik.relievo");
        assert_eq!(
            own_dir(dir, true),
            PathBuf::from("/Users/me/Library/Application Support/io.github.humantolik.relievo.dev")
        );
        // This test binary is a debug build too.
        assert!(cfg!(debug_assertions));
    }

    #[test]
    fn trash_folders_are_stamped_with_the_date_and_time_as_format_shows_them() {
        // FORMAT "Trash": `2026-10-25 14.30.00 deleted/`.
        let shape: String = stamp()
            .chars()
            .map(|c| if c.is_ascii_digit() { '9' } else { c })
            .collect();
        assert_eq!(shape, "9999-99-99 99.99.99");
    }
}
