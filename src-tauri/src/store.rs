//! What Visor remembers besides the session, as JSON files in `%LOCALAPPDATA%\Visor` (or `VISOR_DATA_DIR`):
//! `settings.json` (the Settings dialog), `recent.json` (recent files), `pins.json` (pinned folders), and
//! `places.json` (where you were in each file). The page holds them in memory and writes each one back when it
//! changes.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;

use crate::disk::{data_dir, write_json};

/// The files the page may read and write, by name (no other name reaches the disk).
pub const NAMES: [&str; 4] = ["settings", "recent", "pins", "places"];

fn file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !NAMES.contains(&name) {
        return Err(format!("Visor keeps no {name}"));
    }
    Ok(dir.join(format!("{name}.json")))
}

/// Every stored file that exists and reads as JSON, by name. A missing or broken file is left out, so the page falls
/// back to its defaults.
pub fn read_all(dir: &Path) -> BTreeMap<String, Value> {
    NAMES
        .iter()
        .filter_map(|n| {
            let text = std::fs::read_to_string(dir.join(format!("{n}.json"))).ok()?;
            let v: Value = serde_json::from_str(&text).ok()?;
            Some((n.to_string(), v))
        })
        .collect()
}

pub fn write(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
    write_json(&file(dir, name)?, value, true)
}

/// The few settings the app itself acts on (the page owns the rest).
#[derive(Deserialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// Closing the window hides it, and Visor waits in the notification area.
    pub keep_running: bool,
}

pub fn app_settings(dir: &Path) -> AppSettings {
    std::fs::read_to_string(dir.join("settings.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn load_store() -> BTreeMap<String, Value> {
    read_all(&data_dir())
}

#[tauri::command]
pub fn save_store(name: String, value: Value) -> Result<(), String> {
    write(&data_dir(), &name, &value)
}

/// settings.json, for Settings' "Show settings.json in Explorer" (Visor's folder until the first setting is saved).
#[tauri::command]
pub fn settings_file() -> String {
    let dir = data_dir();
    let f = dir.join("settings.json");
    if f.is_file() { f } else { dir }.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("visor-store-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn files_round_trip_and_only_known_names_are_written() {
        let dir = temp("rt");
        assert!(read_all(&dir).is_empty(), "nothing yet");
        write(&dir, "settings", &json!({ "theme": "system", "keepRunning": true })).unwrap();
        write(&dir, "pins", &json!([r"C:\a", r"C:\b"])).unwrap();
        let all = read_all(&dir);
        assert_eq!(all["settings"]["theme"], "system");
        assert_eq!(all["pins"][1], r"C:\b");
        assert!(!dir.join("settings.json.tmp").exists());
        assert!(write(&dir, "../evil", &json!(1)).is_err());
        assert!(write(&dir, "session", &json!(1)).is_err(), "the session has its own command");
        // A broken file reads as missing, so the page keeps its defaults.
        std::fs::write(dir.join("recent.json"), "{ not json").unwrap();
        assert!(!read_all(&dir).contains_key("recent"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_app_reads_its_own_settings() {
        let dir = temp("app");
        assert_eq!(app_settings(&dir), AppSettings::default());
        write(&dir, "settings", &json!({ "keepRunning": true, "theme": "paper" })).unwrap();
        assert!(app_settings(&dir).keep_running);
        std::fs::write(dir.join("settings.json"), r#"{ "keepRunning": "yes" }"#).unwrap();
        assert!(!app_settings(&dir).keep_running, "a wrong type falls back to the default");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
