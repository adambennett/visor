//! Windows' own pickers: a file to open, and a folder to pin.

use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::files::MARKDOWN;

#[tauri::command]
pub async fn pick_file(app: AppHandle, near: Option<String>) -> Option<String> {
    let mut dialog = app.dialog().file().set_title("Open a Markdown file").add_filter("Markdown", &MARKDOWN);
    if let Some(dir) = near.as_deref().map(Path::new).and_then(Path::parent) {
        dialog = dialog.set_directory(dir);
    }
    dialog.blocking_pick_file().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("Pin a folder to the start screen")
        .blocking_pick_folder()
        .and_then(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}
