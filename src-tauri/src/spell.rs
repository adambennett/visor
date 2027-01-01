//! Spell check's commands (visor-core's `spell`): which words are misspelled, what they might have meant, and the
//! reader's own dictionary, `%LOCALAPPDATA%\Visor\dictionary.txt` (or `VISOR_DATA_DIR`), one word per line.
//!
//! The reader's dictionary is read again whenever the file changes (its size or time), so words added in an editor
//! count at the next check, without a restart.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::SystemTime;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use visor_core::spell;

use crate::disk::data_dir;

fn file() -> PathBuf {
    data_dir().join("dictionary.txt")
}

/// The reader's words as last read, and the file's size and time then.
struct Own {
    stamp: Option<(u64, SystemTime)>,
    words: Vec<String>,
    set: HashSet<String>,
}
static OWN: Mutex<Option<Own>> = Mutex::new(None);

/// The reader's words, read again when the file changed since the last read.
fn own<R>(f: impl FnOnce(&Own) -> R) -> R {
    let path = file();
    let stamp = std::fs::metadata(&path).ok().and_then(|m| Some((m.len(), m.modified().ok()?)));
    let mut guard = OWN.lock().unwrap();
    if guard.as_ref().is_none_or(|o| o.stamp != stamp) {
        let words = spell::read_words(&path);
        let set = words.iter().cloned().collect();
        *guard = Some(Own { stamp, words, set });
    }
    f(guard.as_ref().unwrap())
}

/// The words of `words` the dictionary does not know (each once). Async, so the first check's dictionary read does
/// not hold up the window.
#[tauri::command]
pub async fn spell_check(lang: String, words: Vec<String>) -> Vec<String> {
    own(|o| spell::misspelled(&lang, &words, &o.set))
}

/// Up to five words the reader might have meant.
#[tauri::command]
pub async fn spell_suggest(lang: String, word: String) -> Vec<String> {
    spell::suggest(&lang, &word)
}

#[derive(Serialize)]
pub struct OwnDictionary {
    path: String,
    words: usize,
}

/// Where the reader's dictionary is, and how many words it holds.
#[tauri::command]
pub fn spell_dictionary() -> OwnDictionary {
    OwnDictionary { path: file().to_string_lossy().into_owned(), words: own(|o| o.words.len()) }
}

/// Adds a word to the reader's dictionary (the right-click menu's "Add to your dictionary"); returns how many words
/// it holds now.
#[tauri::command]
pub fn spell_add(word: String) -> Result<usize, String> {
    let n = spell::add_word(&file(), &word)?.len();
    // Read again at the next check (the file's time may not have moved within its resolution).
    *OWN.lock().unwrap() = None;
    Ok(n)
}

/// Opens the reader's dictionary in the app Windows opens .txt files with (made first, with its header line).
#[tauri::command]
pub fn spell_open_dictionary(app: AppHandle) -> Result<(), String> {
    let path = file();
    spell::ensure_file(&path)?;
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}
