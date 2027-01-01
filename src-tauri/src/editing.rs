//! Editing a file in the page: the page sends edits against the text Visor last gave it, and Visor splices them into
//! the file, so every other byte stays as it was.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::State;

use crate::disk::{hash, now_ms};
use crate::doc::{Doc, Shown, unread_in};
use crate::watch::Watches;
use crate::{save, seen};

/// The largest file edited in the page.
const MAX_EDIT: usize = 8 << 20;

/// Files being edited in the page, by lowercased path: the text the page's edits are made against (what Visor read when
/// editing began, then what it last wrote).
#[derive(Default)]
pub struct Editing(Mutex<HashMap<String, String>>);

impl Editing {
    /// A file was renamed: an edit going on in it goes on under the new path.
    pub fn renamed(&self, from: &str, to: &str) {
        let mut editing = self.0.lock().unwrap();
        if let Some(text) = editing.remove(&from.to_lowercase()) {
            editing.insert(to.to_lowercase(), text);
        }
    }
}

/// What the page needs to edit a file: the file drawn as it is on disk now, with the changes you have not read (the
/// page shows them as bars only), and its Markdown body (without front matter: its lines are the page's
/// `data-sourcepos` lines).
#[derive(Serialize)]
pub struct EditStart {
    doc: Doc,
    body: String,
}

/// Starts editing a file in the page. Only UTF-8 text: anything else could not be written back byte for byte.
#[tauri::command]
pub async fn edit_begin(
    shown: State<'_, Shown>,
    editing: State<'_, Editing>,
    path: String,
) -> Result<EditStart, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Could not read {path}: {e}"))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| "Visor edits UTF-8 files only, and this file has other bytes in it".to_string())?;
    if text.len() > MAX_EDIT {
        return Err("This file is too large to edit in Visor (over 8 MB)".into());
    }
    // A carriage return on its own ends a line for the renderer but not for the page's line count: the places of the
    // blocks would drift, so such a file is not edited here.
    if text.match_indices('\r').any(|(i, _)| text.as_bytes().get(i + 1) != Some(&b'\n')) {
        return Err(
            "This file has line breaks Visor cannot edit (a carriage return on its own): edit it in another editor"
                .into(),
        );
    }
    let doc = Doc::new(&path, &text, unread_in(&path, &text));
    shown.remember(&doc, &text);
    let body = visor_core::body_of(&text).to_string();
    editing.0.lock().unwrap().insert(path.to_lowercase(), text);
    Ok(EditStart { doc, body })
}

/// The page left edit mode (or dropped its edits): forget the text it was editing.
#[tauri::command]
pub fn edit_end(editing: State<Editing>, path: String) {
    editing.0.lock().unwrap().remove(&path.to_lowercase());
}

/// After a save: the file drawn as written (or as it was, when nothing changed), its new body, and whether it wrote.
#[derive(Serialize)]
pub struct Saved {
    doc: Doc,
    body: String,
    wrote: bool,
}

/// Saves the page's edits: splices them into the text being edited (`base` names its version) and writes the file,
/// only if it is still that text on disk (an error starting with "conflict" otherwise), unless `force` ("Keep mine").
/// Visor's own save is not an outside change: the watcher is told the file's new size and time, and what it wrote is
/// yours, so it is never marked; changes you had not read when editing began stay marked (`seen::saved`).
#[tauri::command]
pub async fn save_edit(
    shown: State<'_, Shown>,
    editing: State<'_, Editing>,
    watches: State<'_, Mutex<Watches>>,
    path: String,
    base: String,
    edits: Vec<visor_core::edit::Edit>,
    force: bool,
) -> Result<Saved, String> {
    let key = path.to_lowercase();
    let Some(old) = editing.0.lock().unwrap().get(&key).cloned() else {
        return Err("This file is not being edited".into());
    };
    if hash(&old) != base {
        return Err("The page and Visor disagree about the text being edited: stop editing and start again".into());
    }
    let new = visor_core::edit::splice(&old, &edits)?;
    let wrote = save::write_guarded(Path::new(&path), &old, &new, force).map_err(|e| e.to_string())?;
    if wrote {
        watches.lock().unwrap().note_written(&path);
        editing.0.lock().unwrap().insert(key, new.clone());
        if new.len() <= seen::MAX_TEXT {
            let _ = seen::saved(&seen::dir(), &path, &old, &new, now_ms());
        }
    }
    let doc = Doc::new(&path, &new, unread_in(&path, &new));
    shown.remember(&doc, &new);
    let body = visor_core::body_of(&new).to_string();
    Ok(Saved { doc, body, wrote })
}
