//! The Files tab, Quick open, and link previews: the Markdown files in a folder (with its subfolders), an index of a
//! folder's Markdown files a few levels down with their titles, and a short look at one file. Wherever Visor keeps a
//! last-read copy of a file, it says whether the file changed since, and how (the dot's color).

use std::path::{Component, Path};

use serde::Serialize;

use crate::disk::modified_ms;
use crate::seen;

/// The extensions Visor opens.
pub const MARKDOWN: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

pub fn is_markdown(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| MARKDOWN.contains(&e.to_ascii_lowercase().as_str()))
}

/// Folders never listed or searched: tools' and builds' own, and Windows' own (a Quick open from a file in the home
/// folder or at a drive's root would otherwise walk them).
const SKIP: [&str; 14] = [
    "node_modules",
    "target",
    "build",
    "dist",
    "out",
    "bin",
    "obj",
    "__pycache__",
    "venv",
    "AppData",
    "Windows",
    "Program Files",
    "Program Files (x86)",
    "ProgramData",
];
/// A Files list stops at this many files (and gives up the change dots past `MARKED`).
const MAX_LIST: usize = 1000;
const MARKED: usize = 400;
/// Quick open reads at most this many files, this many folders down.
pub const MAX_INDEX: usize = 3000;
const MAX_DEPTH: usize = 5;
/// ...and stops after this many folders, or this long, whichever comes first (a folder with a deep tree of other
/// files).
const MAX_DIRS: usize = 4000;
const MAX_INDEX_TIME: std::time::Duration = std::time::Duration::from_millis(1500);
/// The part of a file read for its title.
const HEAD_BYTES: usize = 8 << 10;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    /// The last few folder names, for a breadcrumb.
    pub folders: Vec<String>,
    pub title: Option<String>,
    /// Last saved, in milliseconds since 1970.
    pub modified: Option<u64>,
    /// Changed since it was last read: new, chg, or del (what kind of change, as the Outline's dots), else none.
    pub mark: Option<&'static str>,
    /// Not Markdown (Settings, "Files list shows other files too"): it opens in its own app.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub other: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Sub {
    pub path: String,
    pub name: String,
    /// Markdown files directly inside it.
    pub count: usize,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub dir: String,
    pub name: String,
    pub parent: Option<String>,
    pub parent_name: Option<String>,
    pub subs: Vec<Sub>,
    pub files: Vec<Entry>,
    /// More files than the list holds.
    pub more: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub files: Vec<Entry>,
    /// Stopped at `MAX_INDEX` files.
    pub more: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub path: String,
    pub name: String,
    pub folders: Vec<String>,
    pub modified: Option<u64>,
    pub mark: Option<&'static str>,
    /// Visor keeps a last-read copy: the file was opened in Visor before.
    pub read: bool,
    #[serde(flatten)]
    pub peek: visor_core::peek::Peek,
}

fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('$') || SKIP.iter().any(|s| s.eq_ignore_ascii_case(name))
}

/// The last `n` folder names of a file's folder.
pub fn folders_of(path: &Path, n: usize) -> Vec<String> {
    let mut all: Vec<String> = path
        .parent()
        .map(|d| {
            d.components()
                .filter_map(|c| match c {
                    Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    all.split_off(all.len().saturating_sub(n))
}

/// The first part of a file, enough for its title.
fn head(path: &Path) -> String {
    use std::io::Read;
    let mut buf = vec![0; HEAD_BYTES];
    let n = std::fs::File::open(path).and_then(|mut f| f.read(&mut buf)).unwrap_or(0);
    buf.truncate(n);
    String::from_utf8_lossy(&buf).into_owned()
}

/// What changed in `text` since the copy of `path` last read: the dot's kind, or none.
pub fn mark_of(dir: &Path, path: &str, text: &str) -> Option<&'static str> {
    mark_against(&seen::get(dir, path)?, text)
}

/// The dot's kind for `text` against the copy last read.
fn mark_against(copy: &seen::Copy, text: &str) -> Option<&'static str> {
    if copy.text == text || text.len() > seen::MAX_TEXT {
        return None;
    }
    // Your own writing from Edit is never a change to read.
    let r = copy.review(text)?;
    let c = r.counts;
    Some(match (c.new > 0, c.changed > 0, c.removed > 0) {
        (true, false, false) => "new",
        (false, false, true) => "del",
        _ => "chg",
    })
}

/// The change dot of a file on disk.
fn mark_on_disk(dir: &Path, path: &Path) -> Option<&'static str> {
    // Cheap first: no copy means no dot, and the file need not be read.
    let copy = seen::get(dir, &path.to_string_lossy())?;
    let text = String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned();
    mark_against(&copy, &text)
}

/// The Markdown files and subfolders in `dir`, sorted by name, each file with its title, age, and change dot. Without
/// `details` (the Files pane is not shown and only its tab's count is wanted) the titles, dots, and subfolders' counts
/// are left out, so no file is read. `others` lists the folder's other files too, after the Markdown ones.
pub fn list(dir: &Path, details: bool, others: bool) -> Result<Folder, String> {
    let read = std::fs::read_dir(dir).map_err(|e| format!("Could not list {}: {e}", dir.display()))?;
    let seen_dir = seen::dir();
    let mut subs = Vec::new();
    let mut files = Vec::new();
    let mut other = Vec::new();
    let mut more = false;
    for e in read.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            if !skip_dir(&name) {
                let count = if !details {
                    0
                } else {
                    std::fs::read_dir(&path)
                        .map(|r| {
                            r.flatten()
                                .filter(|f| f.file_type().is_ok_and(|t| t.is_file()) && is_markdown(&f.path()))
                                .count()
                        })
                        .unwrap_or(0)
                };
                subs.push(Sub { path: path.to_string_lossy().into_owned(), name, count });
            }
        } else if is_markdown(&path) {
            if files.len() >= MAX_LIST {
                more = true;
                continue;
            }
            files.push((path, name, modified_ms(&meta)));
        } else if others && details && !name.starts_with('.') && !name.starts_with("~$") && other.len() < MAX_LIST {
            other.push((path, name, modified_ms(&meta)));
        }
    }
    subs.sort_by_key(|s| s.name.to_lowercase());
    files.sort_by_key(|f| f.1.to_lowercase());
    other.sort_by_key(|f| f.1.to_lowercase());
    let marked = details && files.len() <= MARKED;
    let mut files: Vec<Entry> = files
        .into_iter()
        .map(|(path, name, modified)| Entry {
            title: if details { visor_core::title(&head(&path)) } else { None },
            mark: if marked { mark_on_disk(&seen_dir, &path) } else { None },
            folders: folders_of(&path, 3),
            path: path.to_string_lossy().into_owned(),
            name,
            modified,
            other: false,
        })
        .collect();
    files.extend(other.into_iter().map(|(path, name, modified)| Entry {
        title: None,
        mark: None,
        folders: folders_of(&path, 3),
        path: path.to_string_lossy().into_owned(),
        name,
        modified,
        other: true,
    }));
    let parent = dir.parent();
    Ok(Folder {
        dir: dir.to_string_lossy().into_owned(),
        name: dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| dir.to_string_lossy().into_owned()),
        parent: parent.map(|p| p.to_string_lossy().into_owned()),
        parent_name: parent.map(|p| {
            p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.to_string_lossy().into_owned())
        }),
        subs,
        files,
        more,
    })
}

/// The Markdown files in `dir` and the folders below it (up to `MAX_DEPTH` down, at most `MAX_INDEX` files), with
/// their titles, for Quick open. Nearer files come first.
pub fn index(dir: &Path) -> Index {
    let mut files = Vec::new();
    let mut level = vec![dir.to_path_buf()];
    let mut more = false;
    let started = std::time::Instant::now();
    let mut dirs = 0;
    'walk: for _ in 0..=MAX_DEPTH {
        let mut next = Vec::new();
        for d in &level {
            dirs += 1;
            if dirs > MAX_DIRS || started.elapsed() > MAX_INDEX_TIME {
                more = true;
                break 'walk;
            }
            let Ok(read) = std::fs::read_dir(d) else { continue };
            let mut here: Vec<_> = read.flatten().collect();
            here.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
            for e in here {
                let path = e.path();
                let Ok(t) = e.file_type() else { continue };
                if t.is_dir() {
                    if !skip_dir(&e.file_name().to_string_lossy()) {
                        next.push(path);
                    }
                } else if t.is_file() && is_markdown(&path) {
                    if files.len() >= MAX_INDEX {
                        more = true;
                        break 'walk;
                    }
                    let modified = e.metadata().ok().as_ref().and_then(modified_ms);
                    files.push(Entry {
                        title: visor_core::title(&head(&path)),
                        folders: folders_of(&path, 3),
                        name: e.file_name().to_string_lossy().into_owned(),
                        path: path.to_string_lossy().into_owned(),
                        modified,
                        mark: None,
                        other: false,
                    });
                }
            }
        }
        if next.is_empty() {
            break;
        }
        level = next;
    }
    Index { files, more }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PinStat {
    pub dir: String,
    pub name: String,
    /// The last two folder names above it, for the tile's second line.
    pub folders: Vec<String>,
    pub exists: bool,
    /// Markdown files in it and below (as far down as Quick open looks).
    pub files: usize,
    /// Stopped counting (`MAX_INDEX` files, or the time or folder limit).
    pub more: bool,
    /// Files that changed since they were last read in Visor.
    pub changed: usize,
}

/// A pinned folder's tile on the start screen: how many Markdown files it holds, and how many changed since they were
/// last read. Only files Visor keeps a copy of are read (a quick check of the copy's folder first), and the changed
/// count stops after `MARKED` such files.
pub fn pin_stat(dir: &Path) -> PinStat {
    pin_stat_in(&seen::dir(), dir)
}

fn pin_stat_in(seen_dir: &Path, dir: &Path) -> PinStat {
    let name =
        dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| dir.to_string_lossy().into_owned());
    let mut stat = PinStat {
        dir: dir.to_string_lossy().into_owned(),
        name,
        folders: folders_of(dir, 2),
        exists: dir.is_dir(),
        files: 0,
        more: false,
        changed: 0,
    };
    if !stat.exists {
        return stat;
    }
    let mut copies = 0;
    let mut level = vec![dir.to_path_buf()];
    let started = std::time::Instant::now();
    let mut dirs = 0;
    'walk: for _ in 0..=MAX_DEPTH {
        let mut next = Vec::new();
        for d in &level {
            dirs += 1;
            if dirs > MAX_DIRS || started.elapsed() > MAX_INDEX_TIME {
                stat.more = true;
                break 'walk;
            }
            let Ok(read) = std::fs::read_dir(d) else { continue };
            for e in read.flatten() {
                let path = e.path();
                let Ok(t) = e.file_type() else { continue };
                if t.is_dir() {
                    if !skip_dir(&e.file_name().to_string_lossy()) {
                        next.push(path);
                    }
                } else if t.is_file() && is_markdown(&path) {
                    if stat.files >= MAX_INDEX {
                        stat.more = true;
                        break 'walk;
                    }
                    stat.files += 1;
                    if copies < MARKED && seen::has(seen_dir, &path.to_string_lossy()) {
                        copies += 1;
                        if mark_on_disk(seen_dir, &path).is_some() {
                            stat.changed += 1;
                        }
                    }
                }
            }
        }
        if next.is_empty() {
            break;
        }
        level = next;
    }
    stat
}

/// A short look at a file for a link's hover card.
pub fn look(path: &Path) -> Result<Look, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let text = String::from_utf8_lossy(&bytes);
    let p = path.to_string_lossy().into_owned();
    let seen_dir = seen::dir();
    // Over the copy limit, only the first part is looked at: the card needs the top of the file.
    let peek = if text.len() > seen::MAX_TEXT {
        let mut end = seen::MAX_TEXT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        visor_core::peek::peek(&text[..end])
    } else {
        visor_core::peek::peek(&text)
    };
    Ok(Look {
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        folders: folders_of(path, 2),
        modified: modified_ms(&meta),
        mark: mark_of(&seen_dir, &p, &text),
        read: seen::get(&seen_dir, &p).is_some(),
        path: p,
        peek,
    })
}

/// The Files tab: the Markdown files and subfolders in a folder, each file with its title, age, and change dot.
#[tauri::command]
pub async fn list_folder(dir: String, details: Option<bool>, others: Option<bool>) -> Result<Folder, String> {
    off_thread(move || list(Path::new(&dir), details.unwrap_or(true), others.unwrap_or(false))).await?
}

/// The start screen's pinned folders: each one's Markdown files and how many changed since they were last read.
#[tauri::command]
pub async fn pin_stats(dirs: Vec<String>) -> Result<Vec<PinStat>, String> {
    off_thread(move || dirs.iter().map(|d| pin_stat(Path::new(d))).collect()).await
}

/// Quick open: the Markdown files in a folder and a few levels below it, with their titles.
#[tauri::command]
pub async fn index_folder(dir: String) -> Result<Index, String> {
    off_thread(move || index(Path::new(&dir))).await
}

/// A link's hover card: a short look at the file it points to.
#[tauri::command]
pub async fn peek(path: String) -> Result<Look, String> {
    off_thread(move || look(Path::new(&path))).await?
}

/// Runs work that reads the disk (a folder, or many files) off the async runtime's threads.
async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tree of its own per test: they run at the same time.
    fn tree(tag: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("visor-files-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for d in ["notes", "notes/deep", ".git", "node_modules", "drafts"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("plan.md"), "# Visor plan\n\nText.\n").unwrap();
        std::fs::write(root.join("a.markdown"), "no title\n").unwrap();
        std::fs::write(root.join("image.png"), "x").unwrap();
        std::fs::write(root.join("notes/one.md"), "---\nk: v\n---\n# One\n").unwrap();
        std::fs::write(root.join("notes/two.md"), "# Two\n").unwrap();
        std::fs::write(root.join("notes/deep/three.md"), "# Three\n").unwrap();
        std::fs::write(root.join("node_modules/skip.md"), "# Skip\n").unwrap();
        std::fs::write(root.join(".git/skip.md"), "# Skip\n").unwrap();
        root
    }

    #[test]
    fn lists_markdown_and_subfolders() {
        let root = tree("t1");
        let f = list(&root, true, false).unwrap();
        let names: Vec<&str> = f.files.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["a.markdown", "plan.md"]);
        assert_eq!(f.files[1].title.as_deref(), Some("Visor plan"));
        assert_eq!(f.files[0].title, None);
        let subs: Vec<(&str, usize)> = f.subs.iter().map(|s| (s.name.as_str(), s.count)).collect();
        assert_eq!(subs, [("drafts", 0), ("notes", 2)]);
        assert!(f.parent.is_some());
        // Only the count wanted: no file read.
        let bare = list(&root, false, false).unwrap();
        assert_eq!(bare.files.len(), 2);
        assert!(bare.files.iter().all(|e| e.title.is_none() && e.mark.is_none()));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn windows_own_folders_are_skipped() {
        for name in
            ["AppData", "windows", "Program Files", "Program Files (x86)", "ProgramData", ".git", "$Recycle.Bin"]
        {
            assert!(skip_dir(name), "{name}");
        }
        assert!(!skip_dir("docs"));
    }

    #[test]
    fn index_walks_down_and_skips_tool_folders() {
        let root = tree("t2");
        let ix = index(&root);
        let names: Vec<&str> = ix.files.iter().map(|e| e.name.as_str()).collect();
        // Nearer files first.
        assert_eq!(names, ["a.markdown", "plan.md", "one.md", "two.md", "three.md"]);
        assert_eq!(ix.files[2].title.as_deref(), Some("One"));
        assert_eq!(ix.files[4].folders.last().map(String::as_str), Some("deep"));
        assert!(!ix.more);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn marks_say_what_kind_of_change() {
        let dir = std::env::temp_dir().join(format!("visor-marks-{}", std::process::id()));
        let path = r"C:\x\plan.md";
        seen::put(&dir, path, "# T\n\nOne.\n\nTwo.\n", 1).unwrap();
        assert_eq!(mark_of(&dir, path, "# T\n\nOne.\n\nTwo.\n"), None);
        assert_eq!(mark_of(&dir, path, "# T\n\nOne.\n\nTwo.\n\nThree.\n"), Some("new"));
        assert_eq!(mark_of(&dir, path, "# T\n\nOne.\n"), Some("del"));
        assert_eq!(mark_of(&dir, path, "# T\n\nOne changed here.\n\nTwo.\n\nThree.\n"), Some("chg"));
        assert_eq!(mark_of(&dir, r"C:\x\never-read.md", "# T\n"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_look_at_a_file() {
        let root = tree("t3");
        let l = look(&root.join("notes").join("one.md")).unwrap();
        assert_eq!(l.peek.title.as_deref(), Some("One"));
        assert_eq!(l.folders.last().map(String::as_str), Some("notes"));
        assert!(look(&root.join("missing.md")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn other_files_list_after_the_markdown_ones() {
        let root = tree("t4");
        std::fs::write(root.join(".hidden"), "x").unwrap();
        std::fs::write(root.join("~$lock.docx"), "x").unwrap();
        let f = list(&root, true, true).unwrap();
        let names: Vec<(&str, bool)> = f.files.iter().map(|e| (e.name.as_str(), e.other)).collect();
        assert_eq!(names, [("a.markdown", false), ("plan.md", false), ("image.png", true)]);
        assert!(
            list(&root, false, true).unwrap().files.iter().all(|e| !e.other),
            "a count-only listing counts Markdown only"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_pinned_folder_counts_its_files_and_the_changed_ones() {
        let root = tree("t5");
        let seen_dir = root.join("copies");
        let plan = root.join("plan.md");
        seen::put(
            &seen_dir,
            &plan.to_string_lossy(),
            "# Visor plan

Text.
",
            1,
        )
        .unwrap();
        let two = root.join("notes").join("two.md");
        seen::put(
            &seen_dir,
            &two.to_string_lossy(),
            "# Two

Older text here.
",
            1,
        )
        .unwrap();
        let st = pin_stat_in(&seen_dir, &root);
        assert!(st.exists && !st.more);
        assert_eq!(st.files, 5, "Markdown in it and below, not in tool folders");
        assert_eq!(st.changed, 1, "only two.md changed since it was read");
        assert_eq!(st.name, root.file_name().unwrap().to_string_lossy());
        let gone = pin_stat_in(&seen_dir, &root.join("no-such-folder"));
        assert!(!gone.exists && gone.files == 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
