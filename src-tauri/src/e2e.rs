//! Debug builds only: lets an outside test driver run the real app window.
//! With `RELIEVO_E2E_WORKSPACE` set, that folder is opened instead of the
//! saved one (and not remembered); the page reports where things are on
//! screen to the file in `RELIEVO_E2E_REPORT`, so the driver can move the
//! real mouse there. With `RELIEVO_E2E_SETTINGS` set, the app's settings live
//! in that file, so a check leaves the person's settings alone.

use serde::Serialize;
use std::path::PathBuf;
use tauri::WebviewWindow;

pub fn workspace() -> Option<PathBuf> {
    std::env::var_os("RELIEVO_E2E_WORKSPACE")
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

pub fn settings_path() -> Option<PathBuf> {
    std::env::var_os("RELIEVO_E2E_SETTINGS").map(PathBuf::from)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct E2eConfig {
    /// Page to open on start.
    open: Option<String>,
}

#[tauri::command]
pub fn e2e_config() -> Option<E2eConfig> {
    workspace()?;
    Some(E2eConfig {
        open: std::env::var("RELIEVO_E2E_OPEN").ok(),
    })
}

/// Writes the page's report plus where the web content sits on screen
/// (logical points, the unit macOS mouse events use).
#[tauri::command]
pub fn e2e_report(window: WebviewWindow, report: serde_json::Value) -> Result<(), String> {
    let Some(path) = std::env::var_os("RELIEVO_E2E_REPORT") else {
        return Ok(());
    };
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let inner = window.inner_position().map_err(|e| e.to_string())?;
    let json = serde_json::json!({
        "contentX": inner.x as f64 / scale,
        "contentY": inner.y as f64 / scale,
        "page": report,
    });
    crate::fsops::atomic_write(PathBuf::from(path).as_path(), json.to_string().as_bytes())
        .map_err(|e| e.to_string())
}
