//! Renaming a file in place. The tab, Files, the recent list, and the last-read copy follow it.

use std::path::{Path, PathBuf};

use tauri::State;

use crate::editing::Editing;
use crate::seen;

/// Why a name cannot be a file's name on Windows, or None when it can.
pub fn bad_name(name: &str) -> Option<String> {
    if name.is_empty() || name == "." || name == ".." {
        return Some("The name is empty".into());
    }
    if let Some(c) = name.chars().find(|c| "<>:\"/\\|?*".contains(*c) || (*c as u32) < 32) {
        let shown = if (c as u32) < 32 { "a control character".to_string() } else { c.to_string() };
        return Some(format!("A file name cannot hold {shown} (nor any of < > : \" / \\ | ? *)"));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Some("A file name cannot end with a dot or a space".into());
    }
    if name.len() > 255 {
        return Some("That name is too long".into());
    }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0');
    reserved.then(|| format!("{stem} is a name Windows keeps for itself"))
}

/// Renames a file in its own folder. Refuses an empty or invalid name, and a name another file has (a change of case
/// only is allowed). Returns the new path.
pub fn rename(path: &str, name: &str) -> Result<String, String> {
    let name = name.trim();
    if let Some(why) = bad_name(name) {
        return Err(why);
    }
    let from = PathBuf::from(path);
    let dir = from.parent().filter(|d| !d.as_os_str().is_empty()).ok_or_else(|| format!("{path} has no folder"))?;
    let to = dir.join(name);
    let to_s = to.to_string_lossy().into_owned();
    if !from.is_file() {
        return Err(format!(
            "{} is not there any more",
            from.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        ));
    }
    if to_s == path {
        return Ok(to_s);
    }
    let case_only = to_s.to_lowercase() == path.to_lowercase();
    if !case_only && (to.exists() || to.symlink_metadata().is_ok()) {
        return Err(format!("{name} is taken: another file in this folder has that name"));
    }
    move_no_replace(&from, &to).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!("{name} is taken: another file in this folder has that name")
        } else {
            format!("Could not rename it: {e}")
        }
    })?;
    Ok(to_s)
}

/// Moves a file, failing if the new name is taken by the time of the move (std::fs::rename would replace that file).
#[cfg(windows)]
fn move_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (f, t) = (wide(from), wide(to));
    // SAFETY: both paths are zero-terminated UTF-16 buffers that live across the call; flags 0 means no replacing.
    if unsafe { MoveFileExW(f.as_ptr(), t.as_ptr(), 0) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
#[cfg(not(windows))]
fn move_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)
}

/// Renames a file in its folder (a tab's or a Files row's Rename). Its last-read copy follows it, and so does an edit's
/// text if the file is being edited. Returns the new path.
#[tauri::command]
pub fn rename_file(editing: State<Editing>, path: String, name: String) -> Result<String, String> {
    let to = rename(&path, &name)?;
    if to != path {
        let _ = seen::rename(&seen::dir(), &path, &to);
        editing.renamed(&path, &to);
    }
    Ok(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether two paths name the same file (Windows paths: case does not matter).
    fn same(a: &Path, b: &Path) -> bool {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("visor-rename-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_windows_refuses_are_refused() {
        assert!(bad_name("").is_some());
        assert!(bad_name("a/b.md").is_some());
        assert!(bad_name("a?.md").is_some());
        assert!(bad_name("notes.").is_some());
        assert!(bad_name("notes ").is_some());
        assert!(bad_name("CON.md").is_some());
        assert!(bad_name("com1.md").is_some());
        assert!(bad_name("tab\there.md").is_some());
        assert!(bad_name("com0.md").is_none());
        assert!(bad_name("console.md").is_none());
        assert!(bad_name("Plan v1.2.md").is_none());
    }

    #[test]
    fn a_rename_moves_the_file_and_refuses_a_name_that_is_taken() {
        let d = scratch("move");
        let a = d.join("a.md");
        std::fs::write(&a, "# A\n").unwrap();
        std::fs::write(d.join("taken.md"), "x").unwrap();
        let p = a.to_string_lossy().into_owned();
        assert!(rename(&p, "taken.md").unwrap_err().contains("taken"));
        assert!(rename(&p, "").is_err());
        assert!(rename(&p, "bad|name.md").is_err());
        let to = rename(&p, "  b.md ").unwrap();
        assert!(same(Path::new(&to), &d.join("b.md")));
        assert!(!a.exists() && d.join("b.md").is_file());
        assert_eq!(std::fs::read_to_string(d.join("b.md")).unwrap(), "# A\n");
        // A change of case only is allowed.
        let up = rename(&to, "B.md").unwrap();
        assert!(up.ends_with("B.md"));
        assert!(std::fs::read_dir(&d).unwrap().filter_map(Result::ok).any(|e| e.file_name() == "B.md"));
        assert!(rename(&d.join("gone.md").to_string_lossy(), "x.md").unwrap_err().contains("not there"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_last_read_copy_follows_a_rename() {
        let d = scratch("seen");
        let seen = d.join("seen");
        crate::seen::put(&seen, r"C:\docs\a.md", "old text", 42).unwrap();
        crate::seen::rename(&seen, r"C:\docs\a.md", r"C:\docs\b.md").unwrap();
        assert!(crate::seen::get(&seen, r"C:\docs\a.md").is_none());
        let c = crate::seen::get(&seen, r"C:\docs\b.md").unwrap();
        assert_eq!((c.text.as_str(), c.read_at), ("old text", 42));
        // Case only: the same copy, now under the new spelling.
        crate::seen::rename(&seen, r"C:\docs\b.md", r"C:\docs\B.md").unwrap();
        assert_eq!(crate::seen::get(&seen, r"C:\docs\B.md").unwrap().path, r"C:\docs\B.md");
        // A file with no copy renamed onto a name that has an old one: the old copy goes, it was another file's.
        crate::seen::put(&seen, r"C:\docs\c.md", "stale", 7).unwrap();
        crate::seen::rename(&seen, r"C:\docs\never-read.md", r"C:\docs\c.md").unwrap();
        assert!(crate::seen::get(&seen, r"C:\docs\c.md").is_none());
        let _ = std::fs::remove_dir_all(&d);
    }
}
