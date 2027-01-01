//! Where links lead: what a link in a document points to, the programs other links open in, and the document's local
//! images.

use std::path::{Component, Path, PathBuf};

use percent_encoding::percent_decode_str;
use serde::Serialize;
use tauri::AppHandle;
use tauri::http::Response;
use tauri_plugin_opener::OpenerExt;

use crate::files::is_markdown;

#[derive(Serialize)]
pub struct LinkTarget {
    /// doc (Markdown, opens here), file (another kind, opens in its own app), folder, or missing.
    kind: &'static str,
    path: String,
    fragment: Option<String>,
}

/// Removes `.` and `..` without touching the disk (canonicalize would add a `\\?\` prefix).
pub fn tidy(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

#[tauri::command]
pub fn resolve_link(from: String, href: String) -> LinkTarget {
    let (path_part, fragment) = match href.split_once('#') {
        Some((p, f)) => (p, Some(percent_decode_str(f).decode_utf8_lossy().into_owned())),
        None => (href.as_str(), None),
    };
    let path_part = path_part.split('?').next().unwrap_or(path_part);
    let decoded = percent_decode_str(path_part).decode_utf8_lossy().replace('/', "\\");
    let decoded = decoded.strip_prefix("file:\\\\\\").unwrap_or(&decoded).to_string();
    let base = Path::new(&from).parent().unwrap_or(Path::new(""));
    let candidate = PathBuf::from(&decoded);
    let p = tidy(&if candidate.is_absolute() { candidate } else { base.join(decoded.trim_start_matches('\\')) });
    let kind = if !p.exists() {
        "missing"
    } else if p.is_dir() {
        "folder"
    } else if is_markdown(&p) {
        "doc"
    } else {
        "file"
    };
    LinkTarget { kind, path: p.to_string_lossy().into_owned(), fragment }
}

#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")) {
        return Err(format!("Visor opens only web and mail links: {url}"));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Serves a document's local images at http://vfile.localhost/<encoded absolute path>. Images only.
pub fn serve_image(uri_path: &str) -> Response<Vec<u8>> {
    let path = PathBuf::from(percent_decode_str(uri_path.trim_start_matches('/')).decode_utf8_lossy().into_owned());
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return Response::builder().status(403).body(Vec::new()).unwrap(),
    };
    match std::fs::read(&path) {
        Ok(bytes) => {
            Response::builder().header("Content-Type", mime).header("Cache-Control", "no-cache").body(bytes).unwrap()
        }
        Err(_) => Response::builder().status(404).body(Vec::new()).unwrap(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_resolve_against_the_file() {
        let here = std::env::current_dir().unwrap();
        let from = here.join("src").join("lib.rs").to_string_lossy().into_owned();
        let t = resolve_link(from.clone(), "../Cargo.toml#deps".into());
        assert_eq!(t.kind, "file");
        assert!(t.path.ends_with("Cargo.toml"));
        assert_eq!(t.fragment.as_deref(), Some("deps"));
        assert_eq!(resolve_link(from, "missing%20file.md".into()).kind, "missing");
    }

    #[test]
    fn tidy_drops_dots() {
        assert_eq!(tidy(Path::new(r"C:\a\b\..\c\.\d.md")), PathBuf::from(r"C:\a\c\d.md"));
    }
}
