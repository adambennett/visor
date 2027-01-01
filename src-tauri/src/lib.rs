//! Visor's window: opens Markdown files in tabs, renders them with visor-core, watches every open file for changes,
//! keeps the open tabs across restarts, serves the files' local images, and sends links to the right program.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{Emitter, Manager};

mod clipboard;
mod default_app;
mod dialogs;
mod disk;
mod doc;
mod editing;
mod files;
mod inbox;
mod links;
mod rename;
mod save;
mod seen;
mod session;
mod spell;
mod store;
mod tray;
mod watch;

use doc::Shown;
use editing::Editing;
use inbox::Inbox;
use watch::Watches;

pub fn run() {
    use tauri_plugin_window_state::StateFlags;
    let mut context = tauri::generate_context!();
    // VISOR_INSTANCE=<name> makes a separate Visor (its own single-instance lock, page storage, and window state), so
    // a test run never hands its files to the installed Visor that is open.
    if let Some(name) = std::env::var("VISOR_INSTANCE").ok().filter(|n| !n.is_empty()) {
        let id = format!("{}.{name}", context.config().identifier);
        context.config_mut().identifier = id;
    }
    // A quiet test run (tray::quiet): the window is made unable to take the keyboard, and neither it nor its page
    // takes focus when created.
    if tray::quiet() {
        for w in context.config_mut().app.windows.iter_mut() {
            w.focus = false;
            w.focusable = false;
        }
    }
    tauri::Builder::default()
        // A second launch (double-clicking another .md) hands its files to the open window, as tabs, and quits.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            inbox::deliver(app, inbox::files_from_args(&args, Some(Path::new(&cwd))));
            tray::show_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(Inbox::default())
        .manage(Shown::default())
        .manage(Editing::default())
        .manage(Mutex::new(Watches::default()))
        .register_uri_scheme_protocol("vfile", |_ctx, request| links::serve_image(request.uri().path()))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let files: Vec<String> = paths
                    .iter()
                    .filter(|p| p.is_file() && files::is_markdown(p))
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                // A folder dropped is pinned to the start screen.
                let dirs: Vec<String> =
                    paths.iter().filter(|p| p.is_dir()).map(|p| p.to_string_lossy().into_owned()).collect();
                if !dirs.is_empty() {
                    let _ = window.emit("pin-folders", dirs.clone());
                }
                if !files.is_empty() {
                    inbox::deliver(window.app_handle(), files);
                } else if dirs.is_empty() {
                    let _ = window.emit("drop-ignored", paths.len());
                }
            }
        })
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            let cwd = std::env::current_dir().ok();
            inbox::deliver(app.handle(), inbox::files_from_args(&args, cwd.as_deref()));
            std::thread::spawn(visor_core::warm_up);
            if store::app_settings(&disk::data_dir()).keep_running {
                let _ = tray::set(app.handle(), true);
            }
            std::thread::spawn(|| seen::prune(&seen::dir(), seen::MAX_FILES, seen::MAX_BYTES));
            // The page shows the window after its first paint, so there is no white flash. If the page never gets
            // there, show it anyway.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                if let Some(w) = handle.get_webview_window("main")
                    && !w.is_visible().unwrap_or(true)
                {
                    let _ = w.show();
                    if tray::quiet() {
                        tray::sink(&w);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inbox::take_start_files,
            session::load_session,
            session::save_session,
            doc::load,
            doc::disk_matches,
            doc::source_text,
            doc::mark_read,
            doc::mark_read_file,
            doc::unread,
            editing::edit_begin,
            editing::edit_end,
            editing::save_edit,
            files::list_folder,
            files::pin_stats,
            files::index_folder,
            files::peek,
            watch::watch,
            rename::rename_file,
            clipboard::clipboard_text,
            links::resolve_link,
            links::open_url,
            links::open_path,
            links::reveal,
            dialogs::pick_file,
            dialogs::pick_folder,
            store::load_store,
            store::save_store,
            store::settings_file,
            tray::set_keep_running,
            tray::tray_ready,
            tray::bring_forward,
            tray::hold_quit,
            tray::quit_app,
            default_app::is_default,
            default_app::open_default_apps,
            spell::spell_check,
            spell::spell_suggest,
            spell::spell_dictionary,
            spell::spell_add,
            spell::spell_open_dictionary,
        ])
        .run(context)
        .expect("Visor could not start");
}
