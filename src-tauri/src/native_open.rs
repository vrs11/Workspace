//! OS/CLI file-open requests carry native-minted file offers, never folder
//! requests. Serialize batches so cold-start multi-file opens reuse one window.
use crate::{
    dto::{NativeFileOpen, Request, Response},
    error::{AppError, Result},
    windows,
};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
#[derive(Default)]
pub(crate) struct NativeOpens(Mutex<Queue>);
#[derive(Default)]
struct Queue {
    batches: VecDeque<Batch>,
    working: bool,
}
struct Batch {
    paths: Vec<PathBuf>,
    notice_window: Option<String>,
}
fn notice(app: &tauri::AppHandle, label: Option<&str>, message: String) {
    let label = label
        .map(str::to_owned)
        .or_else(|| app.webview_windows().keys().min().cloned());
    if let Some(label) = label {
        if let Ok(state) = windows::state(app, &label) {
            state.launches.push_file_notice(message);
            let _ = crate::window_events::emit(app, &label, "files-requested", ());
        } else {
            let _ = crate::window_events::emit(app, &label, "workspace-notice", message);
        }
    }
}
pub(crate) fn launch(app: &tauri::AppHandle, paths: Vec<PathBuf>) {
    let target = app
        .webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
        .map(|w| w.label().to_owned());
    if paths.len() > 100 {
        notice(
            app,
            target.as_deref(),
            "Open up to 100 files or folders at a time.".into(),
        );
        return;
    }
    let service = app.state::<NativeOpens>();
    let Ok(mut queue) = service.0.lock() else {
        return;
    };
    if !paths.is_empty() {
        if queue.batches.len() >= 32 {
            notice(app,target.as_deref(),"Too many file-open requests are pending. Let them finish before opening more files.".into());
            return;
        }
        queue.batches.push_back(Batch {
            paths,
            notice_window: target,
        });
    }
    if queue.working || app.try_state::<windows::Windows>().is_none() || queue.batches.is_empty() {
        return;
    }
    queue.working = true;
    drop(queue);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        loop {
            let batch = {
                let service = app.state::<NativeOpens>();
                let Ok(mut queue) = service.0.lock() else {
                    return;
                };
                match queue.batches.pop_front() {
                    Some(batch) => batch,
                    None => {
                        queue.working = false;
                        return;
                    }
                }
            };
            process(&app, batch);
        }
    });
}
fn ordinary_path(path: &Path) -> Result<(PathBuf, bool)> {
    if !path.is_absolute() || path.as_os_str().len() > 8192 {
        return Err(AppError::new(
            "unsafePath",
            "Open an ordinary local file or folder.",
        ));
    }
    let metadata = std::fs::metadata(path)?;
    if metadata.is_dir() {
        return Ok((path.canonicalize()?, true));
    }
    if !metadata.is_file() || std::fs::symlink_metadata(path)?.is_symlink() {
        return Err(AppError::new(
            "unsupported",
            "Open an ordinary local file. For a symbolic link, open its target file.",
        ));
    }
    let leaf = path.file_name().ok_or_else(AppError::limit)?;
    let parent = path.parent().ok_or_else(AppError::limit)?.canonicalize()?;
    Ok((parent.join(leaf), false))
}
fn process(app: &tauri::AppHandle, batch: Batch) {
    let registry = app.state::<windows::Windows>();
    let mut groups: Vec<(String, String, Vec<PathBuf>)> = Vec::new();
    let mut unowned = Vec::new();
    for input in batch.paths {
        let name = Path::new(input.file_name().unwrap_or(input.as_os_str()));
        match ordinary_path(&input) {
            Ok((path, true)) => windows::launch(app, Some(path.to_string_lossy().into())),
            Ok((path, false)) => match registry.file_owner(&path) {
                Ok(Some((label, scope))) => {
                    if let Some((_, _, paths)) =
                        groups.iter_mut().find(|(owner, _, _)| owner == &label)
                    {
                        if !paths.contains(&path) {
                            paths.push(path);
                        }
                    } else {
                        groups.push((label, scope, vec![path]));
                    }
                }
                Ok(None) => {
                    if !unowned.contains(&path) {
                        unowned.push(path);
                    }
                }
                Err(error) => notice(
                    app,
                    batch.notice_window.as_deref(),
                    error.file_context("open", name).message,
                ),
            },
            Err(error) => {
                let owner = registry
                    .file_owner(&input)
                    .ok()
                    .flatten()
                    .map(|(label, _)| label);
                notice(
                    app,
                    owner.as_deref().or(batch.notice_window.as_deref()),
                    error.file_context("open", name).message,
                );
            }
        }
    }
    if !unowned.is_empty() {
        let root = unowned[0].parent().unwrap().to_path_buf();
        let destination = registry.all().and_then(|states| {
            // An empty welcome window has no buffers or jobs to replace.
            let empty = states
                .into_iter()
                .filter(|(_, s)| s.terminal_context.read().is_ok_and(|c| c.0.is_none()))
                .min_by_key(|(label, _)| label.clone());
            let label = if let Some((label, state)) = empty {
                let mut host = state
                    .host
                    .lock()
                    .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
                if host.workspace.is_none() {
                    host.handle(
                        Request::OpenProject {
                            path: root.to_string_lossy().into(),
                        },
                        state.bus.clone(),
                        state.search.clone(),
                    )?;
                    if let Some(w) = app.get_webview_window(&label) {
                        if let Some(project) = &host.workspace {
                            let _ = w.set_title(&format!("{} — Workspace", project.project.name));
                        }
                    }
                    label
                } else {
                    create_file_window(app, &root)?
                }
            } else {
                create_file_window(app, &root)?
            };
            let state = registry.get(&label)?;
            let context = state
                .terminal_context
                .read()
                .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
            let scope = context
                .0
                .as_ref()
                .ok_or_else(|| AppError::new("scope", "File-open workspace is unavailable"))?
                .id
                .clone();
            Ok((label, scope))
        });
        match destination {
            Ok((label, scope)) => {
                windows::preferences_changed(app);
                if let Some((_, _, paths)) = groups.iter_mut().find(|(owner, _, _)| owner == &label)
                {
                    paths.extend(unowned);
                } else {
                    groups.push((label, scope, unowned));
                }
            }
            Err(error) => notice(
                app,
                batch.notice_window.as_deref(),
                format!(
                    "Could not open files in “{}”: {}",
                    crate::security::display(&root),
                    error.message
                ),
            ),
        }
    }
    for (label, scope, paths) in groups {
        let result = registry.get(&label).and_then(|state| {
            let offer = state.files.offer(paths).ok_or_else(AppError::limit)?;
            state.launches.push_files(NativeFileOpen { scope, offer });
            Ok(())
        });
        match result {
            Ok(()) => {
                let _ = crate::window_events::emit(app, &label, "files-requested", ());
                windows::focus(app, &label);
            }
            Err(error) => notice(
                app,
                Some(&label),
                format!("Could not open the requested files: {}", error.message),
            ),
        }
    }
}
fn create_file_window(app: &tauri::AppHandle, root: &Path) -> Result<String> {
    match windows::create(
        app,
        &format!("workspace-{}", uuid::Uuid::new_v4()),
        Some(root.to_string_lossy().into()),
        false,
    ) {
        Ok(Response::WindowOpened {
            window: Some(label),
            ..
        }) => Ok(label),
        Err(error) if error.code == "projectAlreadyOpen" => app
            .state::<windows::Windows>()
            .projects
            .owner(root)?
            .ok_or(error),
        Err(error) => Err(error),
        _ => Err(AppError::new(
            "window",
            "File-open window could not be created",
        )),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn os_file_paths_distinguish_files_and_folders_and_report_missing_inputs() {
        let t = tempfile::tempdir().unwrap();
        let file = t.path().join("video 🌍.mp4");
        std::fs::write(&file, b"fixture").unwrap();
        assert_eq!(
            ordinary_path(&file).unwrap(),
            (file.canonicalize().unwrap(), false)
        );
        assert_eq!(
            ordinary_path(t.path()).unwrap(),
            (t.path().canonicalize().unwrap(), true)
        );
        assert_eq!(
            ordinary_path(&t.path().join("missing.mp4"))
                .unwrap_err()
                .code,
            "notFound"
        );
        #[cfg(unix)]
        {
            let link = t.path().join("link.mp4");
            std::os::unix::fs::symlink(&file, &link).unwrap();
            assert_eq!(ordinary_path(&link).unwrap_err().code, "unsupported");
        }
    }
}
