//! The files Visor is asked to open: on its command line, by a second launch, or dropped on the window. Until the page
//! says it is listening they wait here; from then on each arrives there as an `open-files` event.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::links::tidy;

#[derive(Default)]
pub struct Inbox(Mutex<Waiting>);

#[derive(Default)]
struct Waiting {
    /// Set once the page has taken the start files and listens for `open-files` itself.
    ready: bool,
    files: Vec<String>,
}

/// Opens files in the page: at once when it is listening, or when it starts and asks.
pub fn deliver(app: &AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    let inbox = app.state::<Inbox>();
    let mut waiting = inbox.0.lock().unwrap();
    if waiting.ready {
        let _ = app.emit("open-files", files);
    } else {
        waiting.files.extend(files);
    }
}

/// The arguments that name existing files, made absolute against `cwd`.
pub fn files_from_args(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(a);
            match cwd {
                Some(c) if p.is_relative() => c.join(p),
                _ => p,
            }
        })
        .filter(|p| p.is_file())
        .map(|p| tidy(&p).to_string_lossy().into_owned())
        .collect()
}

/// The files Visor was started with (and any a second launch sent meanwhile).
#[tauri::command]
pub fn take_start_files(inbox: State<Inbox>) -> Vec<String> {
    let mut waiting = inbox.0.lock().unwrap();
    waiting.ready = true;
    std::mem::take(&mut waiting.files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_pick_the_existing_files() {
        let here = std::env::current_dir().unwrap();
        let args = vec!["visor.exe".into(), "--flag".into(), "Cargo.toml".into(), "nope.md".into(), "build.rs".into()];
        let found = files_from_args(&args, Some(&here));
        assert_eq!(found.len(), 2);
        assert!(found[0].ends_with("Cargo.toml") && found[1].ends_with("build.rs"));
        assert!(files_from_args(&["visor.exe".into(), "nope.md".into()], Some(&here)).is_empty());
    }
}
