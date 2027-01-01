//! Whether Windows opens .md files with Visor, and the way to Windows' Default apps page. The `...` menu asks each time
//! it opens (its "Make Visor the default" shows only while Visor is not), and so do Settings and the start screen.

use std::process::Command;

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// No console window for the programs Visor starts.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The ProgId of the app Windows opens .md files with, from the user's choice.
pub fn default_md_app() -> Option<String> {
    let mut cmd = Command::new("reg");
    cmd.args([
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice",
        "/v",
        "ProgId",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    prog_id(&String::from_utf8_lossy(&out.stdout))
}

/// The ProgId in `reg query`'s answer.
fn prog_id(reg_output: &str) -> Option<String> {
    reg_output
        .lines()
        .find(|l| l.trim_start().starts_with("ProgId"))
        .and_then(|l| l.split("REG_SZ").nth(1))
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Whether a ProgId is one of Visor's.
fn is_visor(prog_id: &str) -> bool {
    prog_id.to_ascii_lowercase().contains("visor")
}

/// Whether Windows opens .md files with Visor (the user's choice in Default apps).
#[tauri::command]
pub async fn is_default() -> bool {
    // `reg` runs as a child process: off the async workers, as the folder lists are.
    tauri::async_runtime::spawn_blocking(|| default_md_app().is_some_and(|p| is_visor(&p))).await.unwrap_or(false)
}

/// Opens Settings at Default apps, the one step Windows lets an app take toward becoming the default.
#[tauri::command]
pub fn open_default_apps(app: AppHandle) -> Result<(), String> {
    app.opener().open_url("ms-settings:defaultapps?registeredAppUser=Visor", None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_prog_id_from_reg_query() {
        let out = "\r\nHKEY_CURRENT_USER\\Software\\...\\.md\\UserChoice\r\n    ProgId    REG_SZ    Visor.md\r\n\r\n";
        assert_eq!(prog_id(out).as_deref(), Some("Visor.md"));
        assert!(prog_id("ERROR: The system was unable to find the specified registry key or value.").is_none());
        assert!(is_visor("Visor.md") && is_visor("Applications\\visor.exe") && !is_visor("VSCode.md"));
    }
}
