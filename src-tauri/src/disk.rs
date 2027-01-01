//! Where Visor keeps its own files, and how it writes them.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// Visor's own folder: `%LOCALAPPDATA%\Visor` (beside the per-user install, which leaves other files alone).
/// `VISOR_DATA_DIR` moves it, so a test run leaves the real one alone.
pub fn data_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("VISOR_DATA_DIR") {
        return PathBuf::from(d);
    }
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("Visor")
}

/// Writes a value as JSON through a temp file and a rename, so a crash mid-write leaves the old copy.
pub fn write_json(path: &Path, value: &impl Serialize, pretty: bool) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = if pretty { serde_json::to_string_pretty(value) } else { serde_json::to_string(value) };
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// FNV-1a as 16 hex digits: stable across Rust versions, unlike the standard hasher, and safe to hand to the page (a
/// JavaScript number cannot hold 64 bits).
pub fn hash(text: &str) -> String {
    let h = text.bytes().fold(0xcbf29ce484222325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100000001b3));
    format!("{h:016x}")
}

/// A time in milliseconds since 1970, as the page counts it.
pub fn millis(time: SystemTime) -> Option<u64> {
    time.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

pub fn now_ms() -> u64 {
    millis(SystemTime::now()).unwrap_or(0)
}

/// When a file was last saved.
pub fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    millis(meta.modified().ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hash_names_the_text() {
        assert_eq!(hash("a"), hash("a"));
        assert_ne!(hash("a"), hash("b"));
        assert_eq!(hash("").len(), 16);
    }
}
