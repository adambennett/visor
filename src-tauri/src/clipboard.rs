//! The clipboard's text, for the editing menu's Paste: the page cannot read it without WebView2 asking first.

/// The clipboard's text (Unicode), if it holds any.
#[cfg(windows)]
fn read() -> Option<String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    const CF_UNICODETEXT: u32 = 13;
    // SAFETY: the clipboard is opened (retried while another program holds it), read through a locked global handle
    // up to its terminating zero or the handle's size, whichever comes first, and closed on every path.
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return None;
        }
        let mut open = false;
        for _ in 0..10 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                open = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        if !open {
            return None;
        }
        let handle = GetClipboardData(CF_UNICODETEXT);
        let mut out = None;
        if !handle.is_null() {
            let p = GlobalLock(handle) as *const u16;
            if !p.is_null() {
                let cap = GlobalSize(handle) / 2;
                let mut n = 0usize;
                while n < cap && *p.add(n) != 0 {
                    n += 1;
                }
                out = Some(String::from_utf16_lossy(std::slice::from_raw_parts(p, n)));
                GlobalUnlock(handle);
            }
        }
        CloseClipboard();
        out
    }
}
#[cfg(not(windows))]
fn read() -> Option<String> {
    None
}

#[tauri::command]
pub async fn clipboard_text() -> String {
    read().unwrap_or_default()
}
