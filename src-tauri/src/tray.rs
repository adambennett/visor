//! "Keep running after the window closes" (Settings): closing the window hides it (the page does that), and Visor
//! waits in the notification area with an icon of its own, so the next file opens at once. The icon's click shows the
//! window; its menu has Open Visor and Quit Visor. Off (the default), there is no icon and closing quits.

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const ID: &str = "visor-tray";

/// Set by the page when an edit could not be saved before quitting: Visor then stays, so the edit is not lost.
static QUIT_HELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        show_focused(&w);
    }
}

/// Shows the window and brings it to the front, or, in a quiet test run, shows it behind everything else.
pub fn show_focused(w: &tauri::WebviewWindow) {
    let _ = w.show();
    if quiet() {
        sink(w);
    } else {
        let _ = w.set_focus();
    }
}

/// The page's first paint, and an edit that could not be saved on Quit: the window shows, in front.
#[tauri::command]
pub fn bring_forward(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        show_focused(&w);
    }
}

/// A quiet test run: VISOR_INSTANCE names a separate Visor and VISOR_TEST_QUIET=1 (tests/window sets both). Its window
/// never takes the keyboard and never comes in front, so the person can keep working while the checks drive the page. Never on for the installed Visor, which has no VISOR_INSTANCE.
pub fn quiet() -> bool {
    static QUIET: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *QUIET.get_or_init(|| {
        std::env::var("VISOR_INSTANCE").is_ok_and(|n| !n.is_empty())
            && std::env::var("VISOR_TEST_QUIET").is_ok_and(|v| v == "1")
    })
}

/// Puts the window at the bottom of the others without activating it (quiet test runs only).
pub fn sink(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos,
        };
        // SAFETY: the window's own handle, from Tauri; SetWindowPos with no size or move only changes its z-order.
        unsafe {
            SetWindowPos(h.0 as _, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
        }
    }
}

/// Puts the icon in the notification area, or takes it away.
pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
    let have = app.tray_by_id(ID).is_some();
    if !on {
        if have {
            app.remove_tray_by_id(ID);
        }
        return Ok(());
    }
    if have {
        return Ok(());
    }
    let open = MenuItem::with_id(app, "open", "Open Visor", true, None::<&str>).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(app, "quit", "Quit Visor", true, None::<&str>).map_err(|e| e.to_string())?;
    let menu = Menu::with_items(app, &[&open, &quit]).map_err(|e| e.to_string())?;
    let mut builder = TrayIconBuilder::with_id(ID)
        .tooltip("Visor: files open at once")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_window(app),
            "quit" => quit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).map(|_| ()).map_err(|e| e.to_string())
}

/// Quit Visor (the icon's menu): the page saves the session and places first, then calls [`quit_app`]; if it does not
/// answer within three seconds, Visor quits anyway.
fn quit_from_tray(app: &AppHandle) {
    QUIT_HELD.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("tray-quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        if !QUIT_HELD.load(std::sync::atomic::Ordering::SeqCst) {
            app.exit(0);
        }
    });
}

/// The page could not save an edit: Quit Visor waits for the person instead of quitting after three seconds.
#[tauri::command]
pub fn hold_quit() {
    QUIT_HELD.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Whether the icon is there, so the page hides the window on Close only when there is a way back.
#[tauri::command]
pub fn tray_ready(app: AppHandle) -> bool {
    app.tray_by_id(ID).is_some()
}

/// Settings turned "Keep running" on or off.
#[tauri::command]
pub fn set_keep_running(app: AppHandle, on: bool) -> Result<(), String> {
    set(&app, on)
}
