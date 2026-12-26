//! Binary terminal IPC shares the ordinary terminal authorization and backpressure path.
use crate::{
    AppState,
    dto::*,
    error::{AppError, Result},
    security, windows,
};
use std::{
    path::Path,
    sync::{Arc, atomic::Ordering},
};
use tauri::Manager;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct InputHeader {
    scope: String,
    id: String,
    token: String,
    sequence: u32,
}

#[tauri::command]
pub(super) async fn terminal_write(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let state = windows::state(window.app_handle(), window.label())?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err(AppError::new(
            "protocol",
            "Terminal input requires binary data",
        ));
    };
    if data.is_empty() || data.len() > 8192 {
        return Err(AppError::limit());
    }
    let header = request
        .headers()
        .get("x-workspace-terminal")
        .filter(|value| value.as_bytes().len() <= 4096)
        .ok_or_else(|| AppError::new("protocol", "Invalid terminal input header"))?;
    let header: InputHeader = serde_json::from_slice(header.as_bytes())?;
    operation(
        state,
        Request::TerminalWrite {
            scope: header.scope,
            id: header.id,
            token: header.token,
            sequence: header.sequence,
            data: data.clone(),
        },
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub(super) async fn terminal_read(
    window: tauri::WebviewWindow,
    scope: String,
    id: String,
    token: String,
) -> Result<tauri::ipc::Response> {
    let state = windows::state(window.app_handle(), window.label())?;
    let Response::TerminalData { chunk } =
        operation(state, Request::TerminalRead { scope, id, token }).await?
    else {
        return Err(AppError::new("protocol", "Invalid terminal output"));
    };
    Ok(tauri::ipc::Response::new(encode_output(chunk)?))
}

fn encode_output(chunk: TerminalChunk) -> Result<Vec<u8>> {
    #[derive(serde::Serialize)]
    struct Header<'a> {
        done: bool,
        info: &'a TerminalInfo,
    }
    let header = serde_json::to_vec(&Header {
        done: chunk.done,
        info: &chunk.info,
    })?;
    if header.len() > 64 * 1024 {
        return Err(AppError::limit());
    }
    let mut frame = Vec::with_capacity(4 + header.len() + chunk.data.len());
    frame.extend_from_slice(&(header.len() as u32).to_le_bytes());
    frame.extend_from_slice(&header);
    frame.extend_from_slice(&chunk.data);
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_output_retains_every_byte_unicode_and_final_status() {
        let info = TerminalInfo {
            id: "pty".into(),
            scope: "project".into(),
            shell: "/bin/sh".into(),
            cwd: "/project 🌍".into(),
            cols: 80,
            rows: 24,
            exited: true,
            exit_code: Some(0),
            signal: None,
            error: None,
        };
        for data in [Vec::new(), (0..=255).collect::<Vec<u8>>()] {
            let frame = encode_output(TerminalChunk {
                data: data.clone(),
                done: true,
                info: info.clone(),
            })
            .unwrap();
            let len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
            let header: serde_json::Value = serde_json::from_slice(&frame[4..4 + len]).unwrap();
            assert_eq!(header["done"], true);
            assert_eq!(header["info"]["cwd"], "/project 🌍");
            assert_eq!(header["info"]["exitCode"], 0);
            assert_eq!(&frame[4 + len..], data);
            assert!(len < 1024, "Byte payloads must not appear in JSON metadata");
        }
    }
}

pub(super) async fn operation(state: Arc<AppState>, request: Request) -> Result<Response> {
    operation_with_environment(state, request, Vec::new()).await
}
pub(super) async fn operation_with_environment(
    state: Arc<AppState>,
    request: Request,
    environment: Vec<(String, String)>,
) -> Result<Response> {
    let context = state.terminal_context.clone();
    let preferences = state.preferences.clone();
    let closing = state.closing.clone();
    let terminals = state.terminals.clone();
    let maintenance = state.maintenance.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let context = context
            .read()
            .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
        let scope = match &request {
            Request::TerminalOpen { scope, .. }
            | Request::TerminalList { scope }
            | Request::TerminalAttach { scope, .. }
            | Request::TerminalRead { scope, .. }
            | Request::TerminalWrite { scope, .. }
            | Request::TerminalResize { scope, .. }
            | Request::TerminalClose { scope, .. } => scope,
            _ => unreachable!(),
        };
        if closing.load(Ordering::SeqCst) {
            return Err(AppError::new(
                "unauthorized",
                "This workspace window is closed",
            ));
        }
        let project = context
            .0
            .as_ref()
            .filter(|p| p.id == *scope)
            .ok_or_else(|| AppError::new("scope", "Terminal workspace changed"))?;
        if matches!(
            request,
            Request::TerminalOpen { .. } | Request::TerminalWrite { .. }
        ) && maintenance.load(Ordering::SeqCst)
        {
            return Err(AppError::new(
                "workspaceBusy",
                "An application update is in progress",
            ));
        }
        if matches!(
            request,
            Request::TerminalOpen { .. } | Request::TerminalWrite { .. }
        ) {
            if !project.trusted {
                return Err(AppError::new(
                    "untrusted",
                    "Trust this folder before using terminal input",
                ));
            }
            if security::project_identity(project)? != *scope {
                return Err(AppError::new("scope", "Workspace identity changed"));
            }
        }
        match request {
            Request::TerminalOpen { scope, cols, rows } => {
                let (info, token) = terminals.open_with_environment(
                    &scope,
                    Path::new(&project.root),
                    cols,
                    rows,
                    &preferences.snapshot()?.settings,
                    &environment,
                )?;
                Ok(Response::Terminal { info, token })
            }
            Request::TerminalList { scope } => Ok(Response::Terminals {
                terminals: terminals.list(&scope)?,
            }),
            Request::TerminalAttach { scope, id } => {
                let (info, token) = terminals.attach(&scope, &id)?;
                Ok(Response::Terminal { info, token })
            }
            Request::TerminalRead { scope, id, token } => {
                // A long-poll must never delay project/trust changes.
                drop(context);
                Ok(Response::TerminalData {
                    chunk: terminals.read(&scope, &id, &token)?,
                })
            }
            Request::TerminalWrite {
                scope,
                id,
                token,
                sequence,
                data,
            } => {
                terminals.write(&scope, &id, &token, sequence, data)?;
                Ok(Response::Ok)
            }
            Request::TerminalResize {
                scope,
                id,
                token,
                cols,
                rows,
            } => {
                terminals.resize(&scope, &id, &token, cols, rows)?;
                Ok(Response::Ok)
            }
            Request::TerminalClose { scope, id } => {
                terminals.close(&scope, &id)?;
                Ok(Response::Ok)
            }
            _ => unreachable!(),
        }
    })
    .await
    .map_err(|_| AppError::new("internal", "Terminal worker failed"))?
}
