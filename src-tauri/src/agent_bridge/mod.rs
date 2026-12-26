//! Authenticated loopback bridge owned by exactly one project window. No global
//! editor commands, OS automation, or terminal-output escape sequences are used.
mod config;
mod mcp;
use crate::{
    AppState,
    error::{AppError, Result},
    security, windows,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Command {
    request: String,
    scope: String,
    action: String,
    entry: Option<String>,
    tab_id: Option<String>,
    line: Option<u32>,
}
struct Pending {
    command: Command,
    deadline: Instant,
    claimed: bool,
    sender: mpsc::SyncSender<Value>,
}
pub(crate) struct Session {
    scope: String,
    environment: Vec<(String, String)>,
    stop: Arc<AtomicBool>,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
    }
}

fn attached(state: &AppState, scope: &str) -> bool {
    !state.closing.load(Ordering::SeqCst)
        && state
            .terminal_context
            .read()
            .is_ok_and(|c| c.0.as_ref().is_some_and(|p| p.id == scope && p.trusted))
}

fn current(state: &AppState, scope: &str) -> Result<()> {
    if state.closing.load(Ordering::SeqCst) || state.maintenance.load(Ordering::SeqCst) {
        return Err(AppError::new(
            "scope",
            "Workspace window is closing or updating",
        ));
    }
    let context = state
        .terminal_context
        .read()
        .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
    let project = context
        .0
        .as_ref()
        .filter(|p| p.id == scope && p.trusted)
        .ok_or_else(|| AppError::new("scope", "This terminal no longer owns a trusted project"))?;
    if security::project_identity(project)? != scope {
        return Err(AppError::new("scope", "Workspace folder identity changed"));
    }
    Ok(())
}

pub(crate) async fn environment(
    window: &tauri::WebviewWindow,
    state: &Arc<AppState>,
    scope: &str,
) -> Result<Vec<(String, String)>> {
    let window = window.clone();
    let state = state.clone();
    let scope = scope.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        current(&state, &scope)?;
        let mut session = state
            .agent_bridge
            .lock()
            .map_err(|_| AppError::new("internal", "Editor bridge unavailable"))?;
        if session.as_ref().is_some_and(|s| {
            s.scope != scope || s.stop.load(Ordering::SeqCst) || state.terminals.is_empty()
        }) {
            *session = None;
        }
        if session.is_none() {
            let directory = codex_directory(&window, &state)?;
            // Failure to register editor tools must not disable the terminal.
            if let Err(error) = config::register(&directory, &std::env::current_exe()?) {
                let _ = crate::window_events::emit(
                    window.app_handle(),
                    window.label(),
                    "workspace-notice",
                    format!("Codex editor integration: {}", error.message),
                );
            }
            *session = Some(start(
                window.app_handle().clone(),
                window.label().into(),
                Arc::downgrade(&state),
                scope.clone(),
            )?);
        }
        Ok(session.as_ref().unwrap().environment.clone())
    })
    .await
    .map_err(|_| AppError::new("internal", "Editor bridge startup failed"))?
}
fn codex_directory(window: &tauri::WebviewWindow, _state: &AppState) -> Result<PathBuf> {
    #[cfg(feature = "desktop-test")]
    {
        let _ = window;
        Ok(_state
            .host
            .lock()
            .map_err(|_| AppError::new("internal", "Workspace unavailable"))?
            .storage
            .root
            .join("codex"))
    }
    #[cfg(not(feature = "desktop-test"))]
    {
        Ok(std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or(
            window
                .app_handle()
                .path()
                .home_dir()
                .map_err(|_| AppError::new("config", "User home unavailable"))?
                .join(".codex"),
        ))
    }
}
fn start(
    app: tauri::AppHandle,
    label: String,
    state: Weak<AppState>,
    scope: String,
) -> Result<Session> {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let address = listener.local_addr()?.to_string();
    let token = uuid::Uuid::new_v4().to_string();
    let secret = token.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let pending = Arc::new(Mutex::new(HashMap::new()));
    let done = stop.clone();
    let callbacks = pending.clone();
    let project = scope.clone();
    let inflight = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        while !done.load(Ordering::SeqCst)
            && state.upgrade().is_some_and(|s| attached(&s, &project))
        {
            match listener.accept() {
                Ok((mut socket, peer)) if peer.ip().is_loopback() => {
                    if inflight.fetch_add(1, Ordering::SeqCst) >= 8 {
                        inflight.fetch_sub(1, Ordering::SeqCst);
                        continue;
                    }
                    let (app, label, state, scope, token, pending, inflight, stop) = (
                        app.clone(),
                        label.clone(),
                        state.clone(),
                        project.clone(),
                        secret.clone(),
                        callbacks.clone(),
                        inflight.clone(),
                        done.clone(),
                    );
                    std::thread::spawn(move || {
                        let _ = socket.set_nonblocking(false);
                        let _ = socket.set_read_timeout(Some(Duration::from_secs(3)));
                        let _ = socket.set_write_timeout(Some(Duration::from_secs(5)));
                        let result = handle(&mut socket, &token, &scope, &stop, |command| {
                            let state = state
                                .upgrade()
                                .ok_or_else(|| AppError::new("scope", "Workspace window closed"))?;
                            current(&state, &scope)?;
                            let command = resolve(&state, &scope, command)?;
                            let id = command.request.clone();
                            let (tx, rx) = mpsc::sync_channel(1);
                            pending
                                .lock()
                                .map_err(|_| {
                                    AppError::new("internal", "Editor bridge unavailable")
                                })?
                                .insert(
                                    id.clone(),
                                    Pending {
                                        command: command.clone(),
                                        deadline: Instant::now() + Duration::from_secs(120),
                                        claimed: false,
                                        sender: tx,
                                    },
                                );
                            if crate::window_events::emit(
                                &app,
                                &label,
                                "workspace-agent-command",
                                command,
                            )
                            .is_err()
                            {
                                pending.lock().ok().map(|mut p| p.remove(&id));
                                return Err(AppError::new(
                                    "window",
                                    "Workspace renderer unavailable",
                                ));
                            }
                            let reply = rx.recv_timeout(Duration::from_secs(120));
                            pending.lock().ok().map(|mut p| p.remove(&id));
                            current(&state, &scope)?;
                            let mut value = reply.map_err(|_| {
                                AppError::new(
                                    "timeout",
                                    "Workspace did not finish the action; check its window",
                                )
                            })?;
                            if let Some(tabs) = value.get_mut("tabs").and_then(Value::as_array_mut)
                            {
                                let host = state.host.lock().map_err(|_| {
                                    AppError::new("internal", "Workspace unavailable")
                                })?;
                                let workspace = host
                                    .workspace
                                    .as_ref()
                                    .ok_or_else(|| AppError::new("scope", "Workspace changed"))?;
                                for tab in tabs {
                                    if let Some(entry) = tab["entry"]
                                        .as_str()
                                        .and_then(|id| workspace.entries.get(id))
                                    {
                                        tab["path"] = json!(security::display(entry));
                                    }
                                }
                            }
                            Ok(value)
                        });
                        if let Err(error) = result {
                            let _ = writeln!(socket, "{}", json!({"error":error.message}));
                        }
                        inflight.fetch_sub(1, Ordering::SeqCst);
                    });
                }
                Ok(_) => (),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(_) => break,
            }
        }
        done.store(true, Ordering::SeqCst);
        // Unblock requests when their project/window goes away.
        if let Ok(mut p) = callbacks.lock() {
            p.clear();
        }
    });
    Ok(Session {
        scope,
        environment: vec![
            ("WORKSPACE_AGENT_ADDRESS".into(), address),
            ("WORKSPACE_AGENT_TOKEN".into(), token),
        ],
        stop,
        pending,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireRequest {
    token: String,
    name: String,
    arguments: Value,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    path: Option<String>,
    tab_id: Option<String>,
    line: Option<u32>,
}
fn parse(name: &str, args: Value, scope: &str) -> Result<Command> {
    let args: Arguments = serde_json::from_value(args)
        .map_err(|_| AppError::new("arguments", "Invalid tool arguments"))?;
    let action = match name {
        "open_file" => "open",
        "activate_tab" => "activate",
        "close_tab" => "close",
        "reveal_file" => "reveal",
        "list_open_tabs" => "list",
        _ => return Err(AppError::new("tool", "Unknown Workspace tool")),
    };
    let path = args
        .path
        .as_deref()
        .is_some_and(|p| !p.is_empty() && p.len() <= 8192);
    let tab = args
        .tab_id
        .as_deref()
        .is_some_and(|p| !p.is_empty() && p.len() <= 256);
    let valid = match action {
        "open" => {
            path && args.tab_id.is_none() && args.line.is_none_or(|n| n > 0 && n <= i32::MAX as u32)
        }
        "reveal" => path && args.tab_id.is_none() && args.line.is_none(),
        "activate" | "close" => {
            (path ^ tab) && args.line.is_none() && !(args.path.is_some() && args.tab_id.is_some())
        }
        "list" => args.path.is_none() && args.tab_id.is_none() && args.line.is_none(),
        _ => false,
    };
    if !valid {
        return Err(AppError::new(
            "arguments",
            "Provide a file path, or exactly one of path/tab_id for an open tab",
        ));
    }
    Ok(Command {
        request: uuid::Uuid::new_v4().to_string(),
        scope: scope.into(),
        action: action.into(),
        entry: args.path,
        tab_id: args.tab_id,
        line: args.line,
    })
}
fn resolve(state: &AppState, scope: &str, mut command: Command) -> Result<Command> {
    if let Some(path) = command.entry.take() {
        let mut host = state
            .host
            .lock()
            .map_err(|_| AppError::new("internal", "Workspace unavailable"))?;
        let workspace = host.project(scope, true, false)?;
        command.entry = Some(resolve_entry(workspace, &path, &command.action)?);
    }
    Ok(command)
}
fn resolve_entry(
    workspace: &mut crate::workspace::Workspace,
    path: &str,
    action: &str,
) -> Result<String> {
    let path = Path::new(&path);
    let relative = if path.is_absolute() {
        path.strip_prefix(&workspace.project.root)
            .map_err(|_| AppError::new("scope", "File is outside this workspace"))?
    } else {
        path
    };
    security::relative(relative)?;
    if relative.as_os_str().is_empty() {
        return Err(AppError::new(
            "arguments",
            "Provide a file or subdirectory path",
        ));
    }
    let (parent, leaf) = security::parent(&workspace.dir, relative)?;
    let metadata = parent.symlink_metadata(&leaf)?;
    if metadata.is_symlink() || !(metadata.is_file() || metadata.is_dir()) {
        return Err(AppError::new(
            "unsafePath",
            "Choose an ordinary file or directory inside this project",
        ));
    }
    if action != "reveal" && !metadata.is_file() {
        return Err(AppError::new("arguments", "This action requires a file"));
    }
    Ok(workspace.register(relative.to_path_buf()))
}
fn handle(
    socket: &mut TcpStream,
    token: &str,
    scope: &str,
    stop: &AtomicBool,
    mut dispatch: impl FnMut(Command) -> Result<Value>,
) -> Result<()> {
    let mut line = String::new();
    BufReader::new(&mut *socket)
        .take(mcp::LIMIT + 1)
        .read_line(&mut line)?;
    if line.len() as u64 > mcp::LIMIT || !line.ends_with('\n') {
        return Err(AppError::limit());
    }
    let request: WireRequest = serde_json::from_str(&line)?;
    if request.token != token || stop.load(Ordering::SeqCst) {
        return Err(AppError::new(
            "unauthorized",
            "Invalid Workspace connection",
        ));
    }
    let command = parse(&request.name, request.arguments, scope)?;
    let result = dispatch(command)?;
    let value = json!({"result":result}).to_string();
    if value.len() as u64 >= mcp::LIMIT {
        return Err(AppError::limit());
    }
    writeln!(socket, "{value}")?;
    Ok(())
}

#[tauri::command]
pub(crate) fn agent_claim(
    window: tauri::WebviewWindow,
    request: String,
    scope: String,
) -> Result<Command> {
    let state = windows::state(window.app_handle(), window.label())?;
    current(&state, &scope)?;
    let sessions = state
        .agent_bridge
        .lock()
        .map_err(|_| AppError::new("internal", "Editor bridge unavailable"))?;
    let session = sessions
        .as_ref()
        .filter(|s| s.scope == scope)
        .ok_or_else(|| AppError::new("scope", "Editor bridge changed"))?;
    let mut pending = session
        .pending
        .lock()
        .map_err(|_| AppError::new("internal", "Editor bridge unavailable"))?;
    let pending = pending
        .get_mut(&request)
        .filter(|p| !p.claimed && p.command.scope == scope && p.deadline > Instant::now())
        .ok_or_else(|| {
            AppError::new(
                "scope",
                "Editor request is unknown, expired or already claimed",
            )
        })?;
    pending.claimed = true;
    Ok(pending.command.clone())
}

#[tauri::command]
pub(crate) fn agent_reply(
    window: tauri::WebviewWindow,
    request: String,
    scope: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<()> {
    let state = windows::state(window.app_handle(), window.label())?;
    current(&state, &scope)?;
    let sessions = state
        .agent_bridge
        .lock()
        .map_err(|_| AppError::new("internal", "Editor bridge unavailable"))?;
    let session = sessions
        .as_ref()
        .filter(|s| s.scope == scope)
        .ok_or_else(|| AppError::new("scope", "Editor bridge changed"))?;
    let pending = session
        .pending
        .lock()
        .map_err(|_| AppError::new("internal", "Editor bridge unavailable"))?;
    let Some(pending) = pending
        .get(&request)
        .filter(|p| p.claimed && p.command.scope == scope && p.deadline > Instant::now())
    else {
        return Err(AppError::new("scope", "Editor request expired"));
    };
    let value = if let Some(error) = error {
        json!({"error":error.chars().take(2048).collect::<String>()})
    } else {
        result
            .filter(Value::is_object)
            .ok_or_else(|| AppError::new("protocol", "Invalid editor response"))?
    };
    if value.to_string().len() > 512 * 1024 {
        return Err(AppError::limit());
    }
    pending
        .sender
        .try_send(value)
        .map_err(|_| AppError::new("scope", "Editor request already finished"))?;
    Ok(())
}

pub fn helper_mode() -> Option<i32> {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new("--workspace-mcp")) {
        return None;
    }
    let address = std::env::var("WORKSPACE_AGENT_ADDRESS").unwrap_or_default();
    let token = std::env::var("WORKSPACE_AGENT_TOKEN").unwrap_or_default();
    let available = !address.is_empty() && !token.is_empty();
    let result = mcp::serve(
        std::io::stdin().lock(),
        std::io::stdout().lock(),
        available,
        |name, args| {
            mcp::forward(&address, &token, name, args).and_then(|value| {
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    Err(error.into())
                } else {
                    Ok(value)
                }
            })
        },
    );
    if result.is_err() {
        eprintln!("Workspace MCP transport closed");
    }
    Some(if result.is_ok() { 0 } else { 1 })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_exact_tool_arguments_without_accepting_arbitrary_commands() {
        for (name, args) in [
            ("open_file", json!({"path":"src/one.ts","line":8})),
            ("activate_tab", json!({"tab_id":"tab"})),
            ("close_tab", json!({"path":"src/one.ts"})),
            ("reveal_file", json!({"path":"folder"})),
            ("list_open_tabs", json!({})),
        ] {
            assert_eq!(parse(name, args, "window-A").unwrap().scope, "window-A");
        }
        for (name, args) in [
            ("shell", json!({"command":"anything"})),
            ("open_file", json!({"path":""})),
            ("open_file", json!({"path":"file","line":0})),
            ("open_file", json!({"path":"file","line":-1})),
            ("activate_tab", json!({"tab_id":"tab","path":"file"})),
            ("close_tab", json!({})),
            ("reveal_file", json!({"path":"file","line":2})),
            ("list_open_tabs", json!({"scope":"B"})),
        ] {
            assert!(parse(name, args, "A").is_err(), "{name}");
        }
    }
    #[test]
    fn resolves_only_normal_files_under_the_owned_capability_root() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("nested folder")).unwrap();
        std::fs::write(root.path().join("nested folder/file 🌍.ts"), "hello").unwrap();
        std::fs::write(outside.path().join("other.ts"), "other").unwrap();
        let mut workspace = crate::workspace::Workspace::open(root.path(), &[]).unwrap();
        let relative = "nested folder/file 🌍.ts";
        let entry = resolve_entry(&mut workspace, relative, "open").unwrap();
        let absolute = root.path().join(relative).canonicalize().unwrap();
        assert_eq!(
            resolve_entry(&mut workspace, absolute.to_str().unwrap(), "open").unwrap(),
            entry
        );
        assert!(resolve_entry(&mut workspace, "nested folder", "open").is_err());
        assert!(resolve_entry(&mut workspace, "nested folder", "reveal").is_ok());
        for path in [
            "../escape",
            ".git/config",
            "nested folder/../../escape",
            "missing",
            "",
        ] {
            assert!(resolve_entry(&mut workspace, path, "open").is_err());
        }
        assert!(
            resolve_entry(
                &mut workspace,
                outside.path().join("other.ts").to_str().unwrap(),
                "open"
            )
            .is_err()
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path(), root.path().join("escape")).unwrap();
            std::os::unix::fs::symlink(&absolute, root.path().join("link.ts")).unwrap();
            assert!(resolve_entry(&mut workspace, "escape/other.ts", "open").is_err());
            assert!(resolve_entry(&mut workspace, "link.ts", "reveal").is_err());
        }
    }
    #[test]
    fn authentication_precedes_dispatch_and_window_scope_is_not_client_selectable() {
        for token in ["correct", "wrong"] {
            let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
            let address = listener.local_addr().unwrap();
            let worker = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                handle(
                    &mut socket,
                    "correct",
                    "window-A",
                    &AtomicBool::new(false),
                    |command| {
                        assert_eq!(command.scope, "window-A");
                        Ok(json!({"owned":"A"}))
                    },
                )
                .is_ok()
            });
            let mut socket = TcpStream::connect(address).unwrap();
            writeln!(
                socket,
                "{}",
                json!({"token":token,"name":"list_open_tabs","arguments":{}})
            )
            .unwrap();
            assert_eq!(worker.join().unwrap(), token == "correct");
        }
    }
}
