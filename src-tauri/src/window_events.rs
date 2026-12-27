//! Project actions must never use Emitter::emit: even Window::emit broadcasts
//! application-wide. Match the renderer's explicit WebviewWindow listener.
use serde::Serialize;
use tauri::{Emitter, EventTarget, Runtime};

pub(crate) fn emit<R: Runtime, P: Serialize + Clone>(
    emitter: &impl Emitter<R>,
    label: &str,
    event: &str,
    payload: P,
) -> tauri::Result<()> {
    emitter.emit_to(EventTarget::webview_window(label), event, payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    #[test]
    fn project_events_reach_only_the_owning_window_in_both_directions() {
        let app = tauri::test::mock_app();
        let a = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let b = tauri::WebviewWindowBuilder::new(&app, "workspace-other", Default::default())
            .build()
            .unwrap();
        let received_a = Arc::new(Mutex::new(Vec::new()));
        let received_b = Arc::new(Mutex::new(Vec::new()));
        for event in [
            "workspace-native-file",
            "workspace-native-file-end",
            "workspace-notice",
            "folder-requested",
            "files-requested",
            "editor-view-command",
            "workspace-edit-command",
            "workspace-agent-command",
        ] {
            let received = received_a.clone();
            a.listen(event, move |event| {
                received.lock().unwrap().push(event.payload().to_owned())
            });
            let received = received_b.clone();
            b.listen(event, move |event| {
                received.lock().unwrap().push(event.payload().to_owned())
            });
            emit(&app, a.label(), event, "A").unwrap();
            assert_eq!(received_a.lock().unwrap().last().unwrap(), "\"A\"");
            assert!(received_b.lock().unwrap().is_empty());
            received_a.lock().unwrap().clear();
            emit(&app, b.label(), event, "B").unwrap();
            assert!(received_a.lock().unwrap().is_empty());
            assert_eq!(received_b.lock().unwrap().last().unwrap(), "\"B\"");
            received_b.lock().unwrap().clear();
        }
    }
}
