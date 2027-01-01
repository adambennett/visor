//! A document on its way to the page: read, rendered, and compared with the copy last read.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::State;
use visor_core::review::Review;

use crate::disk::{hash, modified_ms, now_ms};
use crate::files::folders_of;
use crate::seen;

/// The texts sent to the page lately, by lowercased path and version, so "Mark as read" keeps exactly the version on
/// the page: the file on disk, or a reload not drawn yet, may have moved on since.
#[derive(Default)]
pub struct Shown(Mutex<HashMap<(String, String), String>>);

/// How many texts are kept before the oldest pages' are let go.
const MAX_SHOWN: usize = 64;

impl Shown {
    pub fn remember(&self, doc: &Doc, text: &str) {
        let mut shown = self.0.lock().unwrap();
        if shown.len() >= MAX_SHOWN {
            shown.clear();
        }
        shown.insert((doc.path.to_lowercase(), doc.version.clone()), text.to_string());
    }

    /// That version of a file: as it was sent to the page, or from the disk when it is still that version there.
    fn text(&self, path: &str, version: &str) -> Result<String, String> {
        if let Some(text) = self.0.lock().unwrap().get(&(path.to_lowercase(), version.to_string())) {
            return Ok(text.clone());
        }
        let disk = read_text(path)?;
        if hash(&disk) != version {
            return Err("The file changed since it was drawn: reload it first".into());
        }
        Ok(disk)
    }
}

/// A file as text. Bytes that are not UTF-8 show as replacement characters.
fn read_text(path: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read {path}: {e}"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub path: String,
    pub name: String,
    pub dir: String,
    /// The last few folder names, for the status bar.
    pub folders: Vec<String>,
    pub html: String,
    pub title: Option<String>,
    pub words: usize,
    pub front_matter: Vec<(String, String)>,
    /// Last saved, in milliseconds since 1970.
    pub modified: Option<u64>,
    pub bytes: u64,
    pub crlf: bool,
    /// What changed since the copy last read, when something did.
    pub review: Option<Review>,
    /// When that copy was read (first opened, or marked as read), in milliseconds since 1970.
    pub read_at: Option<u64>,
    /// Names this text (a hash), for "Mark as read".
    pub version: String,
}

impl Doc {
    /// Renders a file's text into what the page draws.
    pub fn new(path: &str, text: &str, (review, read_at): (Option<Review>, Option<u64>)) -> Self {
        let p = Path::new(path);
        let dir = p.parent().unwrap_or(Path::new(""));
        let rendered = visor_core::render(text, Some(dir));
        Doc {
            path: path.to_string(),
            name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            dir: dir.to_string_lossy().into_owned(),
            folders: folders_of(p, 4),
            html: rendered.html,
            title: rendered.title,
            words: rendered.words,
            front_matter: rendered.front_matter,
            modified: std::fs::metadata(p).ok().as_ref().and_then(modified_ms),
            bytes: text.len() as u64,
            crlf: text.contains("\r\n"),
            review,
            read_at,
            version: hash(text),
        }
    }
}

/// Compares a file's text with the copy last read. The first time a file is seen, the text shown becomes that copy.
fn review_of(path: &str, text: &str) -> (Option<Review>, Option<u64>) {
    if text.len() > seen::MAX_TEXT {
        return (None, None);
    }
    let dir = seen::dir();
    match seen::get(&dir, path) {
        Some(c) if c.text == text => {
            seen::touch(&dir, path);
            (None, Some(c.read_at))
        }
        Some(c) => {
            let r = c.review(text);
            // Only your own writing differs from the copy: nothing to read, so the text becomes the copy.
            if r.is_none() && c.has_own() {
                let _ = seen::put(&dir, path, text, c.read_at);
            }
            (r, Some(c.read_at))
        }
        None => {
            let now = now_ms();
            match seen::put(&dir, path, text, now) {
                Ok(()) => (None, Some(now)),
                Err(_) => (None, None),
            }
        }
    }
}

/// What in `text` you have not read yet, against the copy last read (never writing a copy, unlike `review_of`).
pub fn unread_in(path: &str, text: &str) -> (Option<Review>, Option<u64>) {
    match seen::get(&seen::dir(), path) {
        Some(c) if text.len() <= seen::MAX_TEXT => (c.review(text), Some(c.read_at)),
        Some(c) => (None, Some(c.read_at)),
        None => (None, None),
    }
}

/// Reads and renders a file. Async, so a big file or a big review diff runs off the window's thread.
#[tauri::command]
pub async fn load(shown: State<'_, Shown>, path: String) -> Result<Doc, String> {
    let text = read_text(&path)?;
    let doc = Doc::new(&path, &text, review_of(&path, &text));
    shown.remember(&doc, &text);
    Ok(doc)
}

/// Whether the file on disk is still the version the page has (`version`, from `load` or a save).
#[tauri::command]
pub async fn disk_matches(path: String, version: String) -> bool {
    read_text(&path).is_ok_and(|text| hash(&text) == version)
}

/// The Markdown body of a version sent to the page, without its front matter (so its lines match the page's
/// `data-sourcepos`). Copy's plain text comes from it.
#[tauri::command]
pub fn source_text(shown: State<Shown>, path: String, version: String) -> Result<String, String> {
    shown.text(&path, &version).map(|text| visor_core::body_of(&text).to_string())
}

/// "Mark as read": the version on the page becomes the copy last read. Returns when, in milliseconds since 1970.
#[tauri::command]
pub fn mark_read(shown: State<Shown>, path: String, version: String) -> Result<u64, String> {
    keep_as_read(&path, &shown.text(&path, &version)?)
}

/// Files' "Mark as read" on a file that is not open: the file as it is on disk now becomes the copy last read.
#[tauri::command]
pub async fn mark_read_file(path: String) -> Result<u64, String> {
    keep_as_read(&path, &read_text(&path)?)
}

fn keep_as_read(path: &str, text: &str) -> Result<u64, String> {
    let now = now_ms();
    seen::put(&seen::dir(), path, text, now)?;
    Ok(now)
}

/// For each file, whether it changed since it was last read, for the dots on tabs whose file is not read yet.
#[tauri::command]
pub async fn unread(paths: Vec<String>) -> Vec<bool> {
    let dir = seen::dir();
    paths.iter().map(|p| read_text(p).is_ok_and(|text| crate::files::mark_of(&dir, p, &text).is_some())).collect()
}
