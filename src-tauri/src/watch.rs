//! Live reload for every open tab: one debounced watcher on the folders of the open files, reporting each open file
//! whose size or modified time changed. Folders, not files, because an editor that saves through a temp file and a
//! rename replaces the file, and a watch on the old one goes quiet. The size-and-time check drops the events
//! OneDrive's Files On-Demand fires when it only syncs a file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};
use tauri::{AppHandle, Emitter, State};

use crate::disk::modified_ms;

/// A file's size and last write (milliseconds since 1970, as the page's `Doc` has them), the two things a save
/// changes.
pub type Signature = Option<(u64, u64)>;

pub fn signature(p: &Path) -> Signature {
    let m = std::fs::metadata(p).ok()?;
    Some((m.len(), modified_ms(&m)?))
}

/// A file to watch, with the size and time of the copy the page has, when it has one: a save between the page's read
/// and this call is then still reported.
#[derive(serde::Deserialize, Clone, Debug)]
pub struct Want {
    pub path: String,
    pub bytes: Option<u64>,
    pub modified: Option<u64>,
}

/// Case-insensitive key for a Windows path.
pub fn key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// An open file: the path as the page knows it, and its signature when last reported.
pub struct Tracked {
    pub path: String,
    pub seen: Signature,
}

pub type Files = HashMap<String, Tracked>;

/// The open files among `paths` (or all of them, when `all`) whose signature changed since last reported. Records the
/// new signature, so one save is reported once. A file that is gone is not reported: the save that brings it back is.
pub fn changed<'a>(files: &mut Files, paths: impl IntoIterator<Item = &'a Path>, all: bool) -> Vec<String> {
    let keys: Vec<String> = if all { files.keys().cloned().collect() } else { paths.into_iter().map(key).collect() };
    let mut out = Vec::new();
    let mut done = HashSet::new();
    for k in keys {
        if !done.insert(k.clone()) {
            continue;
        }
        if let Some(t) = files.get_mut(&k) {
            let now = signature(Path::new(&t.path));
            if now.is_some() && now != t.seen {
                t.seen = now;
                out.push(t.path.clone());
            }
        }
    }
    out
}

/// The watcher and what it watches. Lives in the app's shared state.
#[derive(Default)]
pub struct Watches {
    debouncer: Option<Debouncer<RecommendedWatcher>>,
    dirs: HashSet<PathBuf>,
    files: Arc<Mutex<Files>>,
}

impl Watches {
    /// Watches exactly `paths` (every open tab's file), keeping what it knew about files already watched. The first
    /// call makes the watcher, and its `notify` is called with each changed file's path from then on; later calls'
    /// `notify` is not used.
    pub fn set(&mut self, wants: &[Want], notify: impl Fn(String) + Send + 'static) -> Result<(), String> {
        if self.debouncer.is_none() {
            let files = Arc::clone(&self.files);
            let debouncer = new_debouncer(Duration::from_millis(120), move |res: DebounceEventResult| {
                let mut files = files.lock().unwrap();
                let hits = match res {
                    Ok(DebouncedEventBatch::Events(events)) => {
                        changed(&mut files, events.iter().map(|e| e.path.as_path()), false)
                    }
                    // The watcher lost track (a burst of changes): look at every open file.
                    Ok(DebouncedEventBatch::Rescan) => changed(&mut files, std::iter::empty(), true),
                    Ok(_) | Err(_) => Vec::new(),
                };
                drop(files);
                for p in hits {
                    notify(p);
                }
            })
            .map_err(|e| e.to_string())?;
            self.debouncer = Some(debouncer);
        }
        let mut next = Files::new();
        {
            let mut files = self.files.lock().unwrap();
            for w in wants {
                let k = key(Path::new(&w.path));
                let t = files.remove(&k).unwrap_or_else(|| Tracked {
                    path: w.path.clone(),
                    seen: match (w.bytes, w.modified) {
                        (Some(b), Some(m)) => Some((b, m)),
                        _ => signature(Path::new(&w.path)),
                    },
                });
                next.insert(k, t);
            }
            *files = next;
        }
        let want: HashSet<PathBuf> =
            wants.iter().filter_map(|w| Path::new(&w.path).parent().map(Path::to_path_buf)).collect();
        let watcher = self.debouncer.as_mut().unwrap().watcher();
        for gone in self.dirs.difference(&want) {
            let _ = watcher.unwatch(gone);
        }
        let mut failed = Vec::new();
        let mut watched: HashSet<PathBuf> = self.dirs.intersection(&want).cloned().collect();
        for dir in want.difference(&self.dirs) {
            match watcher.watch(dir, RecursiveMode::NonRecursive) {
                Ok(()) => {
                    watched.insert(dir.clone());
                }
                Err(e) => failed.push(format!("{}: {e}", dir.display())),
            }
        }
        self.dirs = watched;
        if failed.is_empty() { Ok(()) } else { Err(format!("Could not watch {}", failed.join("; "))) }
    }

    /// Visor itself just wrote `path` (an edit saved): its new size and time are not an outside save, so the event the
    /// write fires reports nothing.
    pub fn note_written(&self, path: &str) {
        if let Some(t) = self.files.lock().unwrap().get_mut(&key(Path::new(path))) {
            t.seen = signature(Path::new(path));
        }
    }

    /// The folders being watched, for tests.
    #[cfg(test)]
    pub fn dirs(&self) -> usize {
        self.dirs.len()
    }
}

/// Watches exactly these files (every open tab's) and tells the page, with `file-changed`, when one is saved. Editors
/// that save through a temp file and a rename fire several events; the debouncer folds them into one.
#[tauri::command]
pub fn watch(app: AppHandle, watches: State<Mutex<Watches>>, files: Vec<Want>) -> Result<(), String> {
    watches.lock().unwrap().set(&files, move |p| {
        let _ = app.emit("file-changed", p);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("visor-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_save_is_reported_once_and_only_for_open_files() {
        let dir = scratch("once");
        let open = dir.join("Open.md");
        let other = dir.join("other.md");
        std::fs::write(&open, "one").unwrap();
        std::fs::write(&other, "one").unwrap();
        let mut files = Files::new();
        let p = open.to_string_lossy().into_owned();
        files.insert(key(&open), Tracked { path: p.clone(), seen: signature(&open) });

        // Nothing saved yet: nothing to report, whatever the events say.
        assert!(changed(&mut files, [open.as_path()], false).is_empty());
        std::fs::write(&open, "one two").unwrap();
        std::fs::write(&other, "one two").unwrap();
        // The event's path differs in case from the open one (Windows paths do).
        let upper = PathBuf::from(p.to_uppercase());
        assert_eq!(changed(&mut files, [upper.as_path(), other.as_path(), upper.as_path()], false), vec![p.clone()]);
        assert!(changed(&mut files, [open.as_path()], false).is_empty(), "the same save twice");
        std::fs::write(&open, "three words here").unwrap();
        assert_eq!(changed(&mut files, std::iter::empty(), true), vec![p.clone()], "a rescan looks at every file");

        // Deleted (the first half of a save through a rename): quiet until it is back.
        std::fs::remove_file(&open).unwrap();
        assert!(changed(&mut files, [open.as_path()], false).is_empty());
        std::fs::write(&open, "back again, longer").unwrap();
        assert_eq!(changed(&mut files, [open.as_path()], false), vec![p]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_watch_set_follows_the_open_tabs() {
        let a = scratch("set-a");
        let b = scratch("set-b");
        let fa = a.join("a.md");
        let fb = b.join("b.md");
        let fa2 = a.join("a2.md");
        for f in [&fa, &fb, &fa2] {
            std::fs::write(f, "x").unwrap();
        }
        let s = |p: &PathBuf| p.to_string_lossy().into_owned();
        let w = |p: &PathBuf| Want { path: s(p), bytes: None, modified: None };
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let tx = Mutex::new(tx);
        let mut watches = Watches::default();
        watches
            .set(&[w(&fb), w(&fa2)], move |p| {
                let _ = tx.lock().unwrap().send(p);
            })
            .unwrap();
        assert_eq!(watches.dirs(), 2, "one watch per folder");
        // a.md joins, and the page's copy of it is older than the file: the next event reports it with no new save.
        let stale = Want { path: s(&fa), bytes: Some(1), modified: Some(1) };
        watches.set(&[stale], |_| {}).unwrap();
        assert_eq!(watches.dirs(), 1);
        assert_eq!(watches.files.lock().unwrap().len(), 1);
        assert_eq!(changed(&mut watches.files.lock().unwrap(), [fa.as_path()], false), vec![s(&fa)]);

        // A real save reaches the callback the watcher was made with.
        std::fs::write(&fa, "saved again").unwrap();
        let got = rx.recv_timeout(Duration::from_secs(5)).expect("the save was reported");
        assert_eq!(got, s(&fa));
        // Visor's own write (an edit saved) is noted at once, and its event reports nothing.
        std::fs::write(&fa, "saved by Visor itself, longer").unwrap();
        watches.note_written(&s(&fa));
        assert!(rx.recv_timeout(Duration::from_millis(800)).is_err(), "Visor's own save is not reported");
        std::fs::write(&fa, "and then an agent's save").unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).expect("the next outside save is reported"), s(&fa));
        watches.set(&[], |_| {}).unwrap();
        assert_eq!(watches.dirs(), 0);
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }
}
