//! A drag remains cancelable while file validation/main-thread launch is queued.
//! Gesture IDs prevent a late completion from clearing a newer native session.
use crate::{
    dto::Response,
    error::{AppError, Result},
};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;
#[derive(Default)]
pub(crate) struct Gestures(Mutex<DragState>);
#[derive(Default)]
struct DragState {
    current: Option<Gesture>,
    canceled: VecDeque<(String, String, Instant)>,
    external_canceled: bool,
}
struct Gesture {
    scope: String,
    id: String,
    started: bool,
    canceled: bool,
}
impl Gestures {
    fn begin(&self, scope: &str, id: &str) -> Result<bool> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| AppError::new("internal", "Drag unavailable"))?;
        state
            .canceled
            .retain(|(_, _, time)| time.elapsed() < Duration::from_secs(120));
        if state.canceled.iter().any(|(s, i, _)| s == scope && i == id) {
            return Ok(false);
        }
        if state.current.as_ref().is_some_and(|g| !g.canceled) {
            return Err(AppError::new("busy", "A file drag is already active"));
        }
        state.current = Some(Gesture {
            scope: scope.into(),
            id: id.into(),
            started: false,
            canceled: false,
        });
        state.external_canceled = false;
        Ok(true)
    }
    fn launch(&self, scope: &str, id: &str) -> bool {
        self.0.lock().is_ok_and(|mut s| {
            s.current.as_mut().is_some_and(|g| {
                if g.scope != scope || g.id != id || g.canceled {
                    return false;
                }
                g.started = true;
                true
            })
        })
    }
    fn cancel(&self, scope: &str, id: Option<&str>) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        if let Some(id) = id {
            while state.canceled.len() >= 64 {
                state.canceled.pop_front();
            }
            state
                .canceled
                .push_back((scope.into(), id.into(), Instant::now()));
        }
        let mut started = false;
        if let Some(g) = state
            .current
            .as_mut()
            .filter(|g| g.scope == scope && id.is_none_or(|id| g.id == id))
        {
            g.canceled = true;
            started = g.started;
        }
        // A stale cancel must not suppress a newer gesture's drop.
        if state
            .current
            .as_ref()
            .is_none_or(|g| g.scope == scope && id.is_none_or(|id| g.id == id))
        {
            state.external_canceled = true;
        }
        started
    }
    fn finish(&self, scope: &str, id: &str) {
        if let Ok(mut state) = self.0.lock() {
            if state
                .current
                .as_ref()
                .is_some_and(|g| g.scope == scope && g.id == id)
            {
                state.current = None;
            }
        }
    }
    pub(crate) fn enter(&self) {
        if let Ok(mut state) = self.0.lock() {
            if state.current.is_none() {
                state.external_canceled = false;
            }
        }
    }
    pub(crate) fn canceled(&self) -> bool {
        self.0.lock().map_or(true, |s| {
            s.external_canceled || s.current.as_ref().is_some_and(|g| g.canceled)
        })
    }
}
fn ended(window: &tauri::WebviewWindow, scope: &str, id: &str) {
    if let Ok(state) = crate::windows::state(window.app_handle(), window.label()) {
        state.files.drag.finish(scope, id);
    }
    let _ = crate::window_events::emit(
        window,
        window.label(),
        "workspace-native-file-end",
        serde_json::json!({"gesture":id}),
    );
}
pub(crate) async fn start(
    window: tauri::WebviewWindow,
    scope: String,
    entries: Vec<String>,
    gesture: Option<String>,
) -> Result<Response> {
    let state = crate::windows::state(window.app_handle(), window.label())?;
    let id = gesture.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    valid_id(&id)?;
    if !state.files.drag.begin(&scope, &id)? {
        ended(&window, &scope, &id);
        return Ok(Response::Ok);
    }
    let host = state.host.clone();
    let project = scope.clone();
    let result = async {
        let paths = tauri::async_runtime::spawn_blocking(move || {
            host.lock()
                .map_err(|_| AppError::new("internal", "Workspace unavailable"))?
                .project(&project, true, true)?
                .drag_paths(&entries)
        })
        .await
        .map_err(|_| AppError::new("internal", "File drag worker failed"))??;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let app = window.app_handle().clone();
        let source = window.clone();
        let scope = scope.clone();
        let id = id.clone();
        app.run_on_main_thread(move || {
            let current = state
                .terminal_context
                .read()
                .is_ok_and(|c| c.0.as_ref().is_some_and(|p| p.id == scope && p.trusted));
            if !current || !state.files.drag.launch(&scope, &id) {
                ended(&source, &scope, &id);
                let _ = tx.send(Ok(()));
                return;
            }
            #[cfg(target_os = "linux")]
            let raw = source.gtk_window();
            #[cfg(not(target_os = "linux"))]
            let raw = tauri::Result::Ok(source.clone());
            let emitter = source.clone();
            let callback_scope = scope.clone();
            let callback_id = id.clone();
            let result = raw
                .map_err(|_| AppError::new("window", "File drag window unavailable"))
                .and_then(|raw| {
                    drag::start_drag(
                        &raw,
                        drag::DragItem::Files(paths),
                        drag::Image::Raw(include_bytes!("../icons/32x32.png").to_vec()),
                        move |_, _| ended(&emitter, &callback_scope, &callback_id),
                        drag::Options {
                            mode: drag::DragMode::CopyOrMove,
                            skip_animatation_on_cancel_or_failure: true,
                            ..Default::default()
                        },
                    )
                    .map_err(|_| {
                        AppError::new(
                            "drag",
                            "Could not start dragging. Keep the mouse button held and try again.",
                        )
                    })
                });
            let _ = tx.send(result);
        })
        .map_err(|_| AppError::new("window", "File drag window unavailable"))?;
        rx.await
            .map_err(|_| AppError::new("internal", "File drag was interrupted"))?
    }
    .await;
    if result.is_err() {
        ended(&window, &scope, &id);
    }
    result?;
    Ok(Response::Ok)
}
fn valid_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
    {
        Err(AppError::new("protocol", "Invalid drag gesture"))
    } else {
        Ok(())
    }
}
pub(crate) async fn cancel(
    window: tauri::WebviewWindow,
    scope: String,
    gesture: Option<String>,
) -> Result<Response> {
    let state = crate::windows::state(window.app_handle(), window.label())?;
    let started = cancel_state(&state, &scope, gesture.as_deref())?;
    // AppKit normally handles the hardware Escape itself. If WebKit delivered
    // it to JavaScript instead, post Escape into this application's native drag
    // loop. No system-wide keyboard injection or Accessibility access is used.
    #[cfg(target_os = "macos")]
    if started {
        let app = window.app_handle().clone();
        app.run_on_main_thread(move || post_escape(&window))
            .map_err(|_| AppError::new("window", "Could not cancel native drag"))?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = started;
    Ok(Response::Ok)
}
pub(crate) fn cancel_state(
    state: &crate::AppState,
    scope: &str,
    gesture: Option<&str>,
) -> Result<bool> {
    if let Some(id) = gesture {
        valid_id(id)?;
    }
    // Path preparation holds Host's lock. Cancellation must use the independent
    // window context so it can invalidate that work immediately, before launch.
    let context = state
        .terminal_context
        .read()
        .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
    if context.0.as_ref().is_none_or(|project| project.id != scope) {
        return Err(AppError::new(
            "scope",
            "This drag belongs to another workspace",
        ));
    }
    let started = state.files.drag.cancel(scope, gesture);
    state.files.clear_offers();
    Ok(started)
}
#[cfg(target_os = "macos")]
fn post_escape(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
    use objc2_foundation::{NSPoint, NSString};
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri's live NSWindow is borrowed only on the main thread while
    // its owning WebviewWindow is retained by this closure.
    let native = unsafe { &*(pointer as *const NSWindow) };
    let escape = NSString::from_str("\u{1b}");
    if let Some(event)=NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
        NSEventType::KeyDown,NSPoint::new(0.,0.),NSEventModifierFlags::empty(),0.,native.windowNumber(),None,&escape,&escape,false,53
    ){NSApplication::sharedApplication(mtm).postEvent_atStart(&event,true);}
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escape_cancels_both_queued_and_started_gestures() {
        let g = Gestures::default();
        assert!(g.begin("A", "queued").unwrap());
        g.cancel("A", Some("queued"));
        assert!(!g.launch("A", "queued"));
        assert!(g.begin("A", "started").unwrap());
        assert!(g.launch("A", "started"));
        assert!(g.cancel("A", Some("started")));
        assert!(g.canceled());
        g.finish("A", "started");
        assert!(g.begin("A", "next").unwrap());
        assert!(g.launch("A", "next"));
        assert!(!g.canceled());
    }
    #[test]
    fn cancellation_before_start_and_late_callbacks_cannot_revive_or_end_a_new_drag() {
        let g = Gestures::default();
        g.cancel("A", Some("before-start"));
        assert!(!g.begin("A", "before-start").unwrap());
        assert!(g.begin("A", "old").unwrap());
        g.cancel("A", Some("old"));
        assert!(g.begin("A", "new").unwrap());
        g.finish("A", "old");
        g.cancel("A", Some("old"));
        assert!(g.launch("A", "new"));
        assert!(!g.canceled());
        assert!(!g.cancel("B", Some("new")));
        assert!(!g.canceled());
    }
    #[test]
    fn external_drop_is_suppressed_until_the_next_os_session() {
        let g = Gestures::default();
        g.enter();
        g.cancel("A", None);
        assert!(g.canceled());
        g.enter();
        assert!(!g.canceled());
    }
}
