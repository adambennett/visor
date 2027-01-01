//! Writing a file Visor edited: only when the file on disk is still the text Visor last read (an agent may have saved
//! it meanwhile), and through a temp file in the same folder that then replaces the original, so a crash never leaves
//! half a file and the original's attributes (hidden, creation time, its permissions) stay.

use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq)]
pub enum SaveError {
    /// The file on disk is not the text the edits were made against.
    Conflict,
    /// The file is not there any more (moved or deleted while it was being edited).
    Gone,
    Other(String),
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SaveError::Conflict => f.write_str("conflict: the file changed on disk while you were editing it"),
            SaveError::Gone => f.write_str("gone: the file was moved or deleted while you were editing it"),
            SaveError::Other(e) => f.write_str(e),
        }
    }
}

/// Writes `new_text` to `path` if the file still holds exactly `base` (or anyway, with `force`: "Keep mine", which
/// also writes a file that was deleted meanwhile). Returns whether it wrote: no change and no conflict means no write.
pub fn write_guarded(path: &Path, base: &str, new_text: &str, force: bool) -> Result<bool, SaveError> {
    let still = |path: &Path| -> Result<(), SaveError> {
        match std::fs::read(path) {
            Ok(disk) if disk == base.as_bytes() => Ok(()),
            Ok(_) => Err(SaveError::Conflict),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(SaveError::Gone),
            Err(e) => Err(SaveError::Other(format!("Could not read {}: {e}", path.display()))),
        }
    };
    if !force {
        still(path)?;
        if new_text == base {
            return Ok(false);
        }
    }
    // Compared again once the new text is written beside it, just before it takes the file's place, so an agent's save
    // in between is not overwritten unseen.
    let guard: Option<Guard> = if force { None } else { Some(&still) };
    replace(path, new_text.as_bytes(), guard)?;
    Ok(true)
}

/// A last look at the file, just before the new text takes its place.
type Guard<'a> = &'a dyn Fn(&Path) -> Result<(), SaveError>;

static TMP_COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// A temp file's name beside `path`: hidden by its leading dot from most listings, and never a Markdown name.
fn temp_beside(path: &Path) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let n = TMP_COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    path.with_file_name(format!(".{name}.visor-{}-{n}.tmp", std::process::id()))
}

/// Writes `bytes` to a temp file in the same folder, then puts it in the original's place (Windows' ReplaceFileW,
/// which keeps the original's attributes, creation time, and security). A file that is not there yet is renamed into
/// place. A read-only file is refused rather than overwritten. `guard` runs after the temp file is written and before
/// it takes the original's place.
pub fn replace(path: &Path, bytes: &[u8], guard: Option<Guard>) -> Result<(), SaveError> {
    let other = SaveError::Other;
    if std::fs::metadata(path).is_ok_and(|m| m.permissions().readonly()) {
        return Err(other(format!("{} is read-only: Visor did not change it", path.display())));
    }
    let tmp = temp_beside(path);
    let written = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::options().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(other(format!("Could not write beside {}: {e}", path.display())));
    }
    if let Some(guard) = guard
        && let Err(e) = guard(path)
    {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    // A scanner, the search indexer, or a sync client may hold the file for a moment: a few short tries.
    let mut placed = Err(Swap::Failed(std::io::Error::other("not tried")));
    for wait in [0, 40, 120, 250, 500] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        placed = if path.exists() { swap(path, &tmp) } else { std::fs::rename(&tmp, path).map_err(Swap::Failed) };
        if !matches!(placed, Err(Swap::Failed(_))) {
            break;
        }
    }
    match placed {
        Ok(()) => Ok(()),
        Err(Swap::Failed(e)) => {
            let _ = std::fs::remove_file(&tmp);
            Err(other(format!("Could not save {}: {e}", path.display())))
        }
        // Windows took the original away but could not move the new text in: the temp file is now the only copy, so
        // it is renamed into place, and kept (and named) if even that fails.
        Err(Swap::OriginalGone(e)) => std::fs::rename(&tmp, path).map_err(|e2| {
            other(format!("Could not save {} ({e}; then {e2}). Your text is in {}", path.display(), tmp.display()))
        }),
    }
}

enum Swap {
    Failed(std::io::Error),
    OriginalGone(std::io::Error),
}

#[cfg(windows)]
fn swap(path: &Path, tmp: &Path) -> Result<(), Swap> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{REPLACEFILE_IGNORE_MERGE_ERRORS, ReplaceFileW};
    /// ERROR_UNABLE_TO_MOVE_REPLACEMENT: the original is gone and the replacement kept its temp name.
    const UNABLE_TO_MOVE_REPLACEMENT: i32 = 1176;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (target, source) = (wide(path), wide(tmp));
    // SAFETY: both strings are NUL-terminated and outlive the call; no backup file, no reserved pointers.
    let ok = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            source.as_ptr(),
            std::ptr::null(),
            REPLACEFILE_IGNORE_MERGE_ERRORS,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ok != 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    if e.raw_os_error() == Some(UNABLE_TO_MOVE_REPLACEMENT) && !path.exists() {
        Err(Swap::OriginalGone(e))
    } else {
        Err(Swap::Failed(e))
    }
}

#[cfg(not(windows))]
fn swap(path: &Path, tmp: &Path) -> Result<(), Swap> {
    std::fs::rename(tmp, path).map_err(Swap::Failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("visor-save-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn writes_only_over_the_text_it_was_edited_against() {
        let dir = scratch("guard");
        let f = dir.join("plan.md");
        std::fs::write(&f, "# Plan\r\n\r\nOld.\r\n").unwrap();
        let base = "# Plan\r\n\r\nOld.\r\n";
        assert_eq!(write_guarded(&f, base, "# Plan\r\n\r\nNew.\r\n", false), Ok(true));
        assert_eq!(std::fs::read(&f).unwrap(), b"# Plan\r\n\r\nNew.\r\n", "exact bytes, CRLF kept");
        // An agent saved meanwhile: not overwritten.
        std::fs::write(&f, "# Plan\r\n\r\nAgent's.\r\n").unwrap();
        assert_eq!(
            write_guarded(&f, "# Plan\r\n\r\nNew.\r\n", "# Plan\r\n\r\nMine.\r\n", false),
            Err(SaveError::Conflict)
        );
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "# Plan\r\n\r\nAgent's.\r\n");
        // Keep mine: written anyway.
        assert_eq!(write_guarded(&f, "# Plan\r\n\r\nNew.\r\n", "# Plan\r\n\r\nMine.\r\n", true), Ok(true));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "# Plan\r\n\r\nMine.\r\n");
        // No change: no write (the file's time stays).
        let before = std::fs::metadata(&f).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        assert_eq!(write_guarded(&f, "# Plan\r\n\r\nMine.\r\n", "# Plan\r\n\r\nMine.\r\n", false), Ok(false));
        assert_eq!(std::fs::metadata(&f).unwrap().modified().unwrap(), before);
        assert!(leftovers(&dir).is_empty(), "no temp file left: {:?}", leftovers(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_gone_and_keep_mine_writes_it_again() {
        let dir = scratch("missing");
        let f = dir.join("gone.md");
        assert_eq!(write_guarded(&f, "x", "y", false), Err(SaveError::Gone));
        assert!(!f.exists());
        assert_eq!(write_guarded(&f, "x", "y", true), Ok(true));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "y");
        assert!(leftovers(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_that_lands_while_the_new_text_is_written_is_not_overwritten() {
        let dir = scratch("late");
        let f = dir.join("late.md");
        std::fs::write(&f, "base").unwrap();
        // The guard sees the agent's save made after the first look (here: made by the guard's caller just before).
        let agent = |p: &Path| -> Result<(), SaveError> {
            std::fs::write(p, "agent").unwrap();
            if std::fs::read(p).unwrap() == b"base" { Ok(()) } else { Err(SaveError::Conflict) }
        };
        assert_eq!(replace(&f, b"mine", Some(&agent)), Err(SaveError::Conflict));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "agent");
        assert!(leftovers(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_only_files_are_refused() {
        let dir = scratch("ro");
        let f = dir.join("ro.md");
        std::fs::write(&f, "x").unwrap();
        let mut p = std::fs::metadata(&f).unwrap().permissions();
        p.set_readonly(true);
        std::fs::set_permissions(&f, p).unwrap();
        let r = write_guarded(&f, "x", "y", false);
        assert!(matches!(&r, Err(SaveError::Other(e)) if e.contains("read-only")), "{r:?}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "x");
        let mut p = std::fs::metadata(&f).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        p.set_readonly(false);
        std::fs::set_permissions(&f, p).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn the_original_s_attributes_and_creation_time_stay() {
        use std::os::windows::fs::{FileTimesExt, MetadataExt};
        const HIDDEN: u32 = 0x2;
        let dir = scratch("attrs");
        let f = dir.join("notes.md");
        std::fs::write(&f, "old").unwrap();
        let born = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        std::fs::File::options()
            .write(true)
            .open(&f)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_created(born))
            .unwrap();
        let status = std::process::Command::new("attrib").arg("+h").arg(&f).status().unwrap();
        assert!(status.success());
        assert!(std::fs::metadata(&f).unwrap().file_attributes() & HIDDEN != 0);
        assert_eq!(write_guarded(&f, "old", "new text", false), Ok(true));
        let m = std::fs::metadata(&f).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "new text");
        assert!(m.file_attributes() & HIDDEN != 0, "still hidden");
        assert_eq!(m.created().unwrap(), born, "the creation time stays");
        assert!(leftovers(&dir).is_empty());
        let _ = std::process::Command::new("attrib").arg("-h").arg(&f).status();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
