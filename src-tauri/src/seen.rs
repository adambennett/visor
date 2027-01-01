//! Last-read copies: the text of each file as you last read it, in `%LOCALAPPDATA%\Visor\seen`, one JSON file per
//! path (named by a hash of the lowercased path, which the file repeats). Never beside the document, so a repository
//! never sees them. Bounded: a file over 2 MB gets no copy (and no review marks), and past 2,000 copies or 200 MB in
//! all the ones read longest ago go first.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::disk::{data_dir, hash, write_json};

/// The largest file that gets a last-read copy.
pub const MAX_TEXT: usize = 2 << 20;
pub const MAX_FILES: usize = 2000;
pub const MAX_BYTES: u64 = 200 << 20;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    /// The file's path, as Visor opened it.
    pub path: String,
    /// When it was read (first opened, or marked as read), in milliseconds since 1970.
    pub read_at: u64,
    pub text: String,
    /// What you wrote yourself while unread changes waited: the keys of the blocks you typed, and of the blocks
    /// of this copy you took out. Saving from Edit keeps the copy (so the unread marks stay) and adds to these, which
    /// are never marked. Mark as read starts a new copy without them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub wrote: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub took_out: Vec<String>,
}

impl Copy {
    /// What changed in `text` since this copy, less your own writing.
    pub fn review(&self, text: &str) -> Option<visor_core::review::Review> {
        if self.text == text {
            return None;
        }
        let own = visor_core::review::Own {
            wrote: self.wrote.iter().cloned().collect(),
            took_out: self.took_out.iter().cloned().collect(),
        };
        visor_core::review::review_except(&self.text, text, &own)
    }

    /// Whether it holds a record of your own writing.
    pub fn has_own(&self) -> bool {
        !self.wrote.is_empty() || !self.took_out.is_empty()
    }
}

/// Where the copies live: `seen` in Visor's own folder (`VISOR_DATA_DIR` moves it, for test runs).
pub fn dir() -> PathBuf {
    data_dir().join("seen")
}

/// A copy's file name: a hash of the lowercased path.
fn name(path: &str) -> String {
    format!("{}.json", hash(&path.to_lowercase()))
}

/// The copy of `path` last read, if there is one (and it is that file's, not another path's with the same hash).
pub fn get(dir: &Path, path: &str) -> Option<Copy> {
    let raw = std::fs::read_to_string(dir.join(name(path))).ok()?;
    let copy: Copy = serde_json::from_str(&raw).ok()?;
    (copy.path.to_lowercase() == path.to_lowercase()).then_some(copy)
}

/// Whether a copy of `path` may exist (a cheap look at the copies' folder, without reading the copy).
pub fn has(dir: &Path, path: &str) -> bool {
    dir.join(name(path)).is_file()
}

/// Keeps `text` as the copy of `path` read at `read_at`. A file over [`MAX_TEXT`] is not kept (and any older copy of
/// it is dropped, so it shows no marks against a stale copy). Written through a temp file and a rename.
pub fn put(dir: &Path, path: &str, text: &str, read_at: u64) -> Result<(), String> {
    write(
        dir,
        &Copy { path: path.to_string(), read_at, text: text.to_string(), wrote: Vec::new(), took_out: Vec::new() },
    )
}

/// Keeps a copy as it is, your own writing and all (see [`put`]).
pub fn write(dir: &Path, copy: &Copy) -> Result<(), String> {
    let file = dir.join(name(&copy.path));
    if copy.text.len() > MAX_TEXT {
        let _ = std::fs::remove_file(&file);
        return Ok(());
    }
    write_json(&file, copy, false)
}

/// A file was renamed: its copy follows it (kept under the new path; the old one goes, unless only the case changed,
/// which names the same copy).
pub fn rename(dir: &Path, from: &str, to: &str) -> Result<(), String> {
    let Some(c) = get(dir, from) else {
        // No copy to carry over: a copy left at the new name (a file deleted from there once) is not this file's.
        if name(from) != name(to) {
            let _ = std::fs::remove_file(dir.join(name(to)));
        }
        return Ok(());
    };
    write(dir, &Copy { path: to.to_string(), ..c })?;
    if name(from) != name(to) {
        let _ = std::fs::remove_file(dir.join(name(from)));
    }
    Ok(())
}

/// A save from Edit wrote `new` over `old`. With no unread changes when editing began (the copy is the text that was
/// edited), the written text becomes the copy. Otherwise the copy stays, so the changes you have not
/// read stay marked, and what the save wrote is kept as your own (never marked). Once nothing is left to read, the
/// written text becomes the copy.
pub fn saved(dir: &Path, path: &str, old: &str, new: &str, now: u64) -> Result<(), String> {
    if let Some(mut c) = get(dir, path).filter(|c| c.text != old && new.len() <= MAX_TEXT) {
        let (wrote, mut took_out) = visor_core::review::own_changes(old, new);
        // A marked change you typed in loses its mark whole: the text it replaced is yours to drop too, or it would
        // show as removed once your words no longer look like it.
        if let Some(r) = c.review(old) {
            for (was, now) in r.pairs {
                if took_out.contains(&now) {
                    took_out.push(was);
                }
            }
        }
        c.wrote.extend(wrote);
        c.took_out.extend(took_out);
        // Only what can still matter: blocks of yours still in the file, and blocks of the copy you took out.
        let in_new = visor_core::review::keys(new);
        let in_copy = visor_core::review::keys(&c.text);
        c.wrote.retain(|k| in_new.contains(k));
        c.took_out.retain(|k| in_copy.contains(k));
        for list in [&mut c.wrote, &mut c.took_out] {
            list.sort();
            list.dedup();
        }
        if c.review(new).is_some() {
            return write(dir, &c);
        }
    }
    put(dir, path, new, now)
}

/// Marks a copy as used now (its file's modified time), so pruning drops the copies of files not opened for longest,
/// not of files opened often that never change.
pub fn touch(dir: &Path, path: &str) {
    if let Ok(f) = std::fs::File::options().write(true).open(dir.join(name(path))) {
        let _ = f.set_modified(std::time::SystemTime::now());
    }
}

/// Drops the copies used longest ago until at most `max_files` and `max_bytes` remain, and temp files left by a
/// write that died (older than a minute, so a write going on now keeps its own). Returns how many went.
pub fn prune(dir: &Path, max_files: usize, max_bytes: u64) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|x| x == "json" || x == "tmp"))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((m.modified().ok()?, m.len(), e.path()))
        })
        .collect();
    // Newest first: keep from the front while under both limits.
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    let (mut kept, mut bytes, mut gone) = (0usize, 0u64, 0usize);
    for (modified, len, p) in files {
        let stray_tmp = p.extension().is_some_and(|x| x == "tmp")
            && modified.elapsed().is_ok_and(|age| age > std::time::Duration::from_secs(60));
        if p.extension().is_some_and(|x| x == "tmp") && !stray_tmp {
            continue;
        }
        if !stray_tmp && kept < max_files && bytes + len <= max_bytes {
            kept += 1;
            bytes += len;
        } else if std::fs::remove_file(&p).is_ok() {
            gone += 1;
        }
    }
    gone
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("visor-seen-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_copy_round_trips_by_path_whatever_the_case() {
        let dir = scratch("trip");
        assert!(get(&dir, r"C:\Docs\Plan.md").is_none());
        put(&dir, r"C:\Docs\Plan.md", "# Plan\n", 42).unwrap();
        let c = get(&dir, r"c:\docs\plan.md").unwrap();
        assert_eq!((c.text.as_str(), c.read_at), ("# Plan\n", 42));
        put(&dir, r"C:\Docs\Plan.md", "# Plan two\n", 43).unwrap();
        assert_eq!(get(&dir, r"C:\Docs\Plan.md").unwrap().text, "# Plan two\n");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "one file per path, no temp left");
        assert!(get(&dir, r"C:\Docs\Other.md").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_big_file_keeps_no_copy() {
        let dir = scratch("big");
        put(&dir, r"C:\a.md", "small", 1).unwrap();
        put(&dir, r"C:\a.md", &"x".repeat(MAX_TEXT + 1), 2).unwrap();
        assert!(get(&dir, r"C:\a.md").is_none(), "the old copy goes too");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_keeps_the_newest_within_the_limits() {
        let dir = scratch("prune");
        for i in 0..5 {
            put(&dir, &format!(r"C:\f{i}.md"), &"y".repeat(100), i).unwrap();
            // Distinct modified times, oldest first.
            let f = dir.join(name(&format!(r"C:\f{i}.md")));
            let t = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000 + i * 10);
            std::fs::File::options().write(true).open(&f).unwrap().set_modified(t).unwrap();
        }
        assert_eq!(prune(&dir, 3, u64::MAX), 2);
        assert!(get(&dir, r"C:\f0.md").is_none() && get(&dir, r"C:\f1.md").is_none());
        assert!(get(&dir, r"C:\f4.md").is_some());
        // A byte limit that fits one copy keeps the newest.
        assert_eq!(prune(&dir, 100, 200), 2);
        assert!(get(&dir, r"C:\f4.md").is_some() && get(&dir, r"C:\f3.md").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_from_edit_keeps_unread_changes_marked() {
        let dir = scratch("saved");
        let p = r"C:\Docs\Plan.md";
        let read = "# Plan\n\nOne was read.\n\nTwo was read.\n";
        let disk = "# Plan\n\nOne was read.\n\nTwo was changed by an agent.\n";
        put(&dir, p, read, 5).unwrap();
        // Editing began on the changed file: your new paragraph is yours, the agent's change still waits.
        let mine = "# Plan\n\nOne was read.\n\nTwo was changed by an agent.\n\nMy note.\n";
        saved(&dir, p, disk, mine, 9).unwrap();
        let c = get(&dir, p).unwrap();
        assert_eq!((c.text.as_str(), c.read_at), (read, 5), "the copy stays");
        let r = c.review(mine).unwrap();
        assert_eq!((r.counts.new, r.counts.changed), (0, 1));
        // The record survives a rename.
        rename(&dir, p, r"C:\Docs\Plan2.md").unwrap();
        let p = r"C:\Docs\Plan2.md";
        assert!(get(&dir, p).unwrap().has_own());
        // Typing in the marked paragraph: nothing left to read, so the written text becomes the copy.
        let last = mine.replace("by an agent.", "by an agent, seen.");
        saved(&dir, p, mine, &last, 11).unwrap();
        let c = get(&dir, p).unwrap();
        assert_eq!((c.text.as_str(), c.read_at, c.has_own()), (last.as_str(), 11, false));
        // With nothing unread when editing began, a save moves the copy, as before.
        let again = last.replace("My note.", "My note, longer.");
        saved(&dir, p, &last, &again, 12).unwrap();
        assert_eq!(get(&dir, p).unwrap().text, again);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_are_stable() {
        assert_eq!(name(r"C:\A.md"), name(r"c:\a.md"));
        assert_eq!(name(""), "cbf29ce484222325.json");
    }
}
