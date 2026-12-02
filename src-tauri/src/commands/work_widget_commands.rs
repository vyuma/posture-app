use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Default)]
pub struct WorkWidgetState(pub Mutex<WidgetPresence>);

#[derive(Default, Clone, serde::Serialize)]
pub struct WidgetPresence {
    pub(crate) value: Option<Value>,
    generation: u64,
    #[serde(skip)]
    exiting: bool,
}

impl WidgetPresence {
    fn publish(&mut self, value: Option<Value>) {
        self.exiting = value.is_none();
        self.value = value;
        self.generation += 1;
    }

    fn pending_exit(&self, generation: u64) -> bool {
        self.exiting && self.generation == generation
    }
}

fn is_active_bad(value: Option<&Value>) -> bool {
    value.is_some_and(|v| v.get("bad").and_then(Value::as_bool) == Some(true)
        && v.get("paused").and_then(Value::as_bool) != Some(true)
        && v.get("phase").and_then(Value::as_str) == Some("focus"))
}

fn speech_window_width(value: Option<&Value>) -> f64 {
    value.and_then(|v| v.get("speechWindowWidth")).and_then(Value::as_f64)
        .filter(|width| width.is_finite()).unwrap_or(420.0).clamp(420.0, 2000.0)
}


#[tauri::command]
pub fn work_preview_window(window: WebviewWindow, width: u32, height: u32) -> Result<(), String> {
    if !cfg!(debug_assertions) || window.label() != "main" || !matches!(window.url().map_err(|e| e.to_string())?.path(), "/dev/work" | "/dev/timelapse") {
        return Err("only the development preview can resize this window".into());
    }
    if !(720..=1920).contains(&width) || !(540..=1200).contains(&height) { return Err("preview size out of range".into()); }
    window.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn work_widget_get(state: State<'_, WorkWidgetState>) -> Result<WidgetPresence, String> {
    Ok(state.0.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn work_widget_update(app: AppHandle, window: WebviewWindow, state: State<'_, WorkWidgetState>, value: Option<Value>) -> Result<(), String> {
    if window.label() != "main" { return Err("only main owns the measurement".into()); }
    let mut stored = state.0.lock().map_err(|e| e.to_string())?;
    let was_visible = stored.value.is_some();
    if !was_visible && value.is_none() { return Ok(()); }
    let was_bad = is_active_bad(stored.value.as_ref());
    let bad = is_active_bad(value.as_ref());
    let width = speech_window_width(value.as_ref());
    let width_changed = width != speech_window_width(stored.value.as_ref());
    stored.publish(value);
    let snapshot = stored.clone();
    drop(stored); // AppKit layout can synchronously issue a native callback.

    if snapshot.value.is_some() && (!was_visible || (bad && (!was_bad || width_changed))) {
        crate::overlay::window::set_work_widget(&app, true, bad, width)?;
    }
    if snapshot.exiting {
        // A webview may close or fail to load the asset before it can acknowledge.
        let fallback = app.clone();
        let generation = snapshot.generation;
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(4));
            if let Err(error) = finish_exit(&fallback, generation) { eprintln!("widget close failed: {error}"); }
        });
    }
    #[cfg(all(target_os = "macos", feature = "mac-app-store"))]
    {
        if snapshot.value.is_some() { crate::overlay::window::restore_position(&app, 0, 0)?; }
        crate::overlay::store_pet::update(&app, snapshot.value, snapshot.generation)
    }
    #[cfg(not(all(target_os = "macos", feature = "mac-app-store")))]
    app.emit_to("cat_overlay", "work:widget", snapshot).map_err(|e| e.to_string())
}

pub(crate) fn finish_exit(app: &AppHandle, generation: u64) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let state = handle.state::<WorkWidgetState>();
        let Ok(mut stored) = state.0.lock() else { return };
        if stored.pending_exit(generation) {
            // Hiding never resizes the panel or calls the renderer.
            match crate::overlay::window::hide_work_widget(&handle) {
                Ok(()) => stored.exiting = false,
                Err(error) => eprintln!("widget close failed: {error}"),
            }
        }
    }).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn work_widget_exit_complete(app: AppHandle, window: WebviewWindow, generation: u64) -> Result<(), String> {
    if window.label() != "cat_overlay" { return Err("only widget completes its departure".into()); }
    finish_exit(&app, generation)
}

#[tauri::command]
pub fn work_widget_action(app: AppHandle, window: WebviewWindow, state: State<'_, WorkWidgetState>, session_id: String, action: String) -> Result<(), String> {
    if window.label() != "cat_overlay" { return Err("only widget sends widget actions".into()); }
    let stored = state.0.lock().map_err(|e| e.to_string())?;
    if stored.value.as_ref().and_then(|v| v.get("sessionId")).and_then(Value::as_str) != Some(session_id.as_str()) { return Err("stale measurement".into()); }
    if !["open", "pause", "resume", "finish"].contains(&action.as_str()) { return Err("unknown action".into()); }
    if action == "open" || action == "finish" { crate::overlay::window::open_main_window(&app)?; }
    app.emit_to("main", "work:action", json!({ "sessionId": session_id, "action": action })).map_err(|e| e.to_string())
}

// The overlay requests compaction after its recovery morph, never during growth.
#[tauri::command]
pub fn work_widget_compact(app: AppHandle, window: WebviewWindow, state: State<'_, WorkWidgetState>, session_id: String) -> Result<(), String> {
    if window.label() != "cat_overlay" { return Err("only widget can compact itself".into()); }
    let stored = state.0.lock().map_err(|e| e.to_string())?;
    if stored.value.as_ref().and_then(|v| v.get("sessionId")).and_then(Value::as_str) == Some(session_id.as_str())
        && !is_active_bad(stored.value.as_ref()) {
        crate::overlay::window::set_work_widget(&app, true, false, 300.0)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_previous_departure_cannot_hide_a_reopened_widget() {
        let mut state = WidgetPresence::default();
        assert!(!state.pending_exit(0));
        state.publish(Some(json!({"sessionId":"A"})));
        state.publish(None);
        let first = state.generation;
        assert!(state.pending_exit(first));
        state.publish(Some(json!({"sessionId":"A"})));
        assert!(!state.pending_exit(first));
        state.publish(None);
        assert!(!state.pending_exit(first));
        assert!(state.pending_exit(state.generation));
    }

    #[test]
    fn speech_width_is_bounded_and_legacy_messages_keep_their_size() {
        assert_eq!(speech_window_width(None), 420.0);
        for (input, expected) in [(500.0, 500.0), (-1.0, 420.0), (1e20, 2000.0)] {
            assert_eq!(speech_window_width(Some(&json!({"speechWindowWidth": input}))), expected);
        }
        assert_eq!(speech_window_width(Some(&json!({"speechWindowWidth": "500"}))), 420.0);
    }
    #[test]
    fn only_active_focus_can_enlarge() {
        for (phase, paused, expected) in [("focus", false, true), ("focus", true, false), ("rest", false, false), ("rest", true, false)] {
            assert_eq!(is_active_bad(Some(&json!({"bad":true,"phase":phase,"paused":paused}))), expected);
        }
        assert!(!is_active_bad(None));
        assert!(!is_active_bad(Some(&json!({"bad":false,"phase":"focus","paused":false}))));
    }
}
