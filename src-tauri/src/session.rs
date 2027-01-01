//! The open tabs, kept in `%LOCALAPPDATA%\Visor\session.json` so they come back after a restart, each at the place
//! it was scrolled to. Written through a temp file and a rename, so a crash mid-write leaves the old copy.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::disk::{data_dir, write_json};

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct Session {
    pub tabs: Vec<SavedTab>,
    /// The index of the open tab.
    #[serde(default)]
    pub active: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SavedTab {
    pub path: String,
    /// How far down the tab was scrolled, in pixels.
    #[serde(default)]
    pub top: f64,
    /// Pinned at the left of the strip. Left out when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
}

fn file() -> PathBuf {
    data_dir().join("session.json")
}

/// The saved session, or an empty one when there is none or it cannot be read.
pub fn read(path: &Path) -> Session {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Session>(&s).ok())
        .map(|mut s| {
            s.active = s.active.min(s.tabs.len().saturating_sub(1));
            s
        })
        .unwrap_or_default()
}

pub fn write(path: &Path, session: &Session) -> Result<(), String> {
    write_json(path, session, true)
}

#[tauri::command]
pub fn load_session() -> Session {
    read(&file())
}

#[tauri::command]
pub fn save_session(session: Session) -> Result<(), String> {
    write(&file(), &session)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_round_trips_and_a_bad_one_reads_as_empty() {
        let dir = std::env::temp_dir().join(format!("visor-session-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let f = dir.join("session.json");
        assert_eq!(read(&f), Session::default(), "no file yet");
        let s = Session {
            tabs: vec![
                SavedTab { path: r"C:\a\one.md".into(), top: 120.0, pinned: true },
                SavedTab { path: r"C:\b\two.md".into(), top: 0.0, pinned: false },
            ],
            active: 1,
        };
        write(&f, &s).unwrap();
        assert_eq!(read(&f), s);
        let json = std::fs::read_to_string(&f).unwrap();
        assert_eq!(json.matches("pinned").count(), 1, "only a pinned tab writes the flag: {json}");
        assert!(!f.with_extension("json.tmp").exists());

        std::fs::write(&f, r#"{"tabs":[{"path":"C:\\a.md"}],"active":7}"#).unwrap();
        let r = read(&f);
        assert_eq!(r.active, 0, "an index past the end is pulled back");
        assert_eq!(r.tabs[0].top, 0.0);
        assert!(!r.tabs[0].pinned, "no pin unless it says so");
        std::fs::write(&f, "not json").unwrap();
        assert_eq!(read(&f), Session::default());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
