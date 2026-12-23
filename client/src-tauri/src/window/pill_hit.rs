//! SayIt-Plus: clicks for the overlay pill with buttons (Overlay → ButtonPill.tsx).
//!
//! The overlay window stays click-through; only while the pointer is over the pill it takes clicks. That way the
//! transparent rest of the window never covers the app below, whatever size the window has.
//!
//! The styles are set directly and not through `set_ignore_cursor_events`: on every flag change of a visible
//! window tao calls `ShowWindow(SW_SHOW)`, which may activate the overlay and take the focus from the text field.
//! `WS_EX_NOACTIVATE` keeps a click on the pill from doing the same.

use super::{WindowState, OVERLAY_ROOT_PADDING_BOTTOM};
use serde_json::Value;

/// Pill size in CSS px, if this payload shows the pill with buttons.
fn pill_size(data: &Value) -> Option<(f64, f64)> {
    let pill = data.get("pill")?;
    if pill.get("style").and_then(Value::as_str) != Some("buttons") {
        return None;
    }
    if !matches!(
        data.get("state").and_then(Value::as_str),
        Some("waiting") | Some("listening") | Some("thinking")
    ) {
        return None;
    }
    let width = pill.get("width").and_then(Value::as_f64)?;
    let height = pill.get("height").and_then(Value::as_f64)?;
    (width > 0.0 && height > 0.0).then_some((width, height))
}

/// This pill shows warnings in a line above itself, so the window needs the height of the hint layout.
pub(super) fn needs_note_row(data: &Value) -> bool {
    let warning = data.get("warning").and_then(Value::as_str).is_some_and(|text| !text.trim().is_empty());
    let late = data.get("thinkingNote").and_then(Value::as_str) == Some("late");
    pill_size(data).is_some() && (warning || late)
}

/// Pill rectangle (left, top, right, bottom) in physical px. The pill sits at the bottom center of the window.
fn pill_rect(window: (i32, i32, i32, i32), size: (f64, f64), px_per_css: f64) -> (f64, f64, f64, f64) {
    let center = (window.0 + window.2) as f64 / 2.0;
    let bottom = window.3 as f64 - OVERLAY_ROOT_PADDING_BOTTOM * px_per_css;
    let half = size.0 * px_per_css / 2.0;
    (center - half, bottom - size.1 * px_per_css, center + half, bottom)
}

fn contains(rect: (f64, f64, f64, f64), x: i32, y: i32) -> bool {
    let (x, y) = (x as f64, y as f64);
    x >= rect.0 && x < rect.2 && y >= rect.1 && y < rect.3
}

#[cfg(windows)]
pub(super) fn spawn(app: tauri::AppHandle, show_id: u64) {
    use std::{thread, time::Duration};
    use tauri::Manager;

    let _ = thread::Builder::new()
        .name(format!("overlay-pill-{}", show_id))
        .spawn(move || {
            let state = app.state::<WindowState>();
            while state.is_showing(show_id) {
                state.update_pill_clickable(&app);
                thread::sleep(Duration::from_millis(30));
            }
        });
}

#[cfg(not(windows))]
pub(super) fn spawn(_app: tauri::AppHandle, _show_id: u64) {}

#[cfg(windows)]
impl WindowState {
    fn update_pill_clickable(&self, app: &tauri::AppHandle) {
        use tauri::Manager;
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
            WS_EX_TRANSPARENT,
        };

        // Cards (result, failure, answer) take clicks everywhere; that is the original's business.
        if self.overlay_layout.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_interactive() {
            return;
        }
        let Some(overlay) = app.get_webview_window("overlay") else { return };
        let Ok(raw) = overlay.hwnd() else { return };
        let hwnd = HWND(raw.0 as isize as *mut _);
        let size = self
            .latest_overlay_payload
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .and_then(pill_size);
        let px_per_css = overlay.scale_factor().unwrap_or(1.0) * self.css_zoom();

        unsafe {
            let over_pill = size.is_some_and(|size| {
                let (mut rect, mut cursor) = (RECT::default(), POINT::default());
                GetWindowRect(hwnd, &mut rect).is_ok()
                    && GetCursorPos(&mut cursor).is_ok()
                    && contains(
                        pill_rect((rect.left, rect.top, rect.right, rect.bottom), size, px_per_css),
                        cursor.x,
                        cursor.y,
                    )
            });
            let (transparent, no_activate) = (WS_EX_TRANSPARENT.0 as isize, WS_EX_NOACTIVATE.0 as isize);
            let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let wanted = if over_pill {
                (current & !transparent) | no_activate
            } else {
                (current | transparent) & !no_activate
            };
            if wanted != current {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, wanted);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{contains, needs_note_row, pill_rect, pill_size};
    use serde_json::json;

    #[test]
    fn only_the_pill_with_buttons_takes_clicks() {
        let pill = json!({ "style": "buttons", "width": 96, "height": 30 });
        assert_eq!(pill_size(&json!({ "state": "listening", "pill": pill })), Some((96.0, 30.0)));
        assert_eq!(pill_size(&json!({ "state": "thinking", "pill": pill })), Some((96.0, 30.0)));
        assert_eq!(pill_size(&json!({ "state": "toast", "pill": pill })), None);
        assert_eq!(pill_size(&json!({ "state": "listening" })), None);
        let classic = json!({ "style": "classic", "width": 96, "height": 30 });
        assert_eq!(pill_size(&json!({ "state": "listening", "pill": classic })), None);
    }

    /// 360 x 64 CSS px window at 125 %, bottom center of a 3840 x 2100 work area.
    #[test]
    fn clicks_next_to_the_pill_go_to_the_app_below() {
        let rect = pill_rect((1695, 2010, 2145, 2090), (96.0, 30.0), 1.25);
        assert_eq!(rect, (1860.0, 2032.5, 1980.0, 2070.0));
        assert!(contains(rect, 1865, 2050));
        assert!(contains(rect, 1975, 2050));
        assert!(!contains(rect, 1850, 2050));
        assert!(!contains(rect, 1920, 2080));
        assert!(!contains(rect, 1920, 2020));
    }

    #[test]
    fn warnings_get_their_own_line_above_the_pill() {
        let pill = json!({ "style": "buttons", "width": 96, "height": 30 });
        assert!(needs_note_row(&json!({ "state": "listening", "warning": "Mic is muted", "pill": pill })));
        assert!(needs_note_row(&json!({ "state": "thinking", "thinkingNote": "late", "pill": pill })));
        assert!(!needs_note_row(&json!({ "state": "listening", "warning": "", "pill": pill })));
        assert!(!needs_note_row(&json!({ "state": "listening", "warning": "Mic is muted" })));
    }
}
