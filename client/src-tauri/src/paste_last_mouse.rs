//! SayIt-Plus: mouse button for "Paste last transcript" (branch own/paste-last-transcript).
//!
//! Key combinations for this action go through the global-shortcut table in commands/shortcuts.rs.
//! A mouse button (XButton1/XButton2/MButton) cannot: upstream's low-level hook only knows the PTT,
//! hands-free and AI-toggle keys. Instead of threading a fourth setting through that hook, this file
//! runs its own small WH_MOUSE_LL hook. It is installed only once a mouse button is set, reacts only to
//! that button, and leaves everything else (and every button while a shortcut is being recorded) alone.

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{mpsc, Mutex, OnceLock};
    use tauri::{AppHandle, Emitter};
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, SetWindowsHookExW, MSG, MSLLHOOKSTRUCT, WH_MOUSE_LL,
        WM_MBUTTONDOWN, WM_MBUTTONUP, WM_XBUTTONDOWN, WM_XBUTTONUP,
    };

    /// Configured button as a virtual-key code (4 = middle, 5 = XButton1/back, 6 = XButton2/forward); 0 = off.
    static TARGET_VK: AtomicU32 = AtomicU32::new(0);
    /// After a swallowed press, also swallow its release (otherwise a browser may still navigate back).
    static SWALLOW_UP_VK: AtomicU32 = AtomicU32::new(0);
    static TX: OnceLock<Mutex<mpsc::Sender<()>>> = OnceLock::new();
    static STARTED: OnceLock<()> = OnceLock::new();

    pub fn setting_to_vk(setting: &str) -> u32 {
        match setting {
            "MButton" => 0x04,
            "XButton1" => 0x05,
            "XButton2" => 0x06,
            _ => 0,
        }
    }

    pub fn configure(app: &AppHandle, setting: &str) {
        let vk = setting_to_vk(setting);
        TARGET_VK.store(vk, Ordering::SeqCst);
        if vk != 0 {
            STARTED.get_or_init(|| start(app.clone()));
        }
    }

    fn start(app: AppHandle) {
        let (tx, rx) = mpsc::channel::<()>();
        let _ = TX.set(Mutex::new(tx));
        // The hook callback must return fast; emitting happens on this thread.
        std::thread::spawn(move || {
            for () in rx {
                let _ = app.emit("paste-last-transcript", serde_json::json!({ "source": "mouseHook" }));
            }
        });
        std::thread::spawn(|| unsafe {
            match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0) {
                Ok(_) => crate::commands::system::write_log_line("[paste-last] mouse hook installed"),
                Err(e) => {
                    crate::commands::system::write_log_line(&format!("[paste-last] mouse hook FAILED: {}", e));
                    return;
                }
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
        });
    }

    unsafe extern "system" fn mouse_proc(n_code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT {
        let msg = w_param.0 as u32;
        // Hot path (every mouse move): anything that is not a middle/side button passes at once.
        if n_code < 0
            || (msg != WM_XBUTTONDOWN && msg != WM_XBUTTONUP && msg != WM_MBUTTONDOWN && msg != WM_MBUTTONUP)
        {
            return CallNextHookEx(None, n_code, w_param, l_param);
        }
        let target = TARGET_VK.load(Ordering::SeqCst);
        let swallow_up = SWALLOW_UP_VK.load(Ordering::SeqCst);
        if target == 0 && swallow_up == 0 {
            return CallNextHookEx(None, n_code, w_param, l_param);
        }
        let ms = &*(l_param.0 as *const MSLLHOOKSTRUCT);
        const LLMHF_INJECTED: u32 = 0x0000_0001;
        if (ms.flags & LLMHF_INJECTED) != 0 {
            return CallNextHookEx(None, n_code, w_param, l_param);
        }
        let vk = if msg == WM_MBUTTONDOWN || msg == WM_MBUTTONUP {
            0x04
        } else {
            match (ms.mouseData >> 16) & 0xFFFF {
                1 => 0x05,
                2 => 0x06,
                _ => return CallNextHookEx(None, n_code, w_param, l_param),
            }
        };
        let is_down = msg == WM_XBUTTONDOWN || msg == WM_MBUTTONDOWN;
        if is_down {
            // While a shortcut is being recorded, upstream's hook captures the button for the settings page.
            if vk != target || crate::keyboard::shortcut_capture_active() {
                return CallNextHookEx(None, n_code, w_param, l_param);
            }
            SWALLOW_UP_VK.store(vk, Ordering::SeqCst);
            if let Some(tx) = TX.get() {
                if let Ok(tx) = tx.lock() {
                    let _ = tx.send(());
                }
            }
            return LRESULT(1);
        }
        if swallow_up == vk {
            SWALLOW_UP_VK.store(0, Ordering::SeqCst);
            return LRESULT(1);
        }
        CallNextHookEx(None, n_code, w_param, l_param)
    }
}

#[cfg(windows)]
pub use imp::configure;

#[cfg(not(windows))]
pub fn configure(_app: &tauri::AppHandle, _setting: &str) {}

#[cfg(all(test, windows))]
mod tests {
    use super::imp::setting_to_vk;

    #[test]
    fn maps_only_mouse_buttons() {
        assert_eq!(setting_to_vk("XButton1"), 0x05);
        assert_eq!(setting_to_vk("XButton2"), 0x06);
        assert_eq!(setting_to_vk("MButton"), 0x04);
        assert_eq!(setting_to_vk("Control+Alt+V"), 0);
        assert_eq!(setting_to_vk(""), 0);
    }
}
