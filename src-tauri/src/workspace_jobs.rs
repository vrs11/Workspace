//! Long-running workspace work owns scoped task state, never the window mutex.
use crate::{
    EventBus, Host, credentials,
    dto::{Request, Response, StreamEvent},
    error::{AppError, Result},
    search as project_search,
    workspace::Workspace,
};
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, AtomicU32, Ordering},
    },
};

#[derive(Default)]
pub(crate) struct Jobs {
    git: Arc<tokio::sync::Mutex<()>>,
    search: Arc<tokio::sync::Mutex<()>>,
    git_activity: AtomicU8,
}

const GIT_IDLE: u8 = 0;
const GIT_READ: u8 = 1;
const GIT_MUTATION: u8 = 2;

impl Jobs {
    pub(crate) fn git_active(&self) -> bool {
        self.git_activity.load(Ordering::SeqCst) != GIT_IDLE
    }

    pub(crate) fn git_mutating(&self) -> bool {
        self.git_activity.load(Ordering::SeqCst) == GIT_MUTATION
    }
}

fn with_host<T>(host: &Arc<Mutex<Host>>, work: impl FnOnce(&mut Host) -> Result<T>) -> Result<T> {
    host.lock()
        .map_err(|_| AppError::new("internal", "Host unavailable"))?
        .with_preferences(false, |host| {
            if host.maintenance.load(Ordering::SeqCst) {
                return Err(AppError::new(
                    "workspaceBusy",
                    "A verified application update is in progress",
                ));
            }
            if host.startup_issue.is_some() {
                return Err(AppError::new(
                    "repairRequired",
                    "Repair preferences before opening a workspace",
                ));
            }
            work(host)
        })
}

fn validate_task(live: &Workspace, task: &Workspace, version: u32) -> Result<()> {
    if !Arc::ptr_eq(&live.jobs, &task.jobs)
        || live.project.root != task.project.root
        || live.search_generation.load(Ordering::SeqCst) != version
    {
        return Err(AppError::new(
            "scope",
            "The workspace changed while the operation was running",
        ));
    }
    Ok(())
}

async fn jobs_for(host: Arc<Mutex<Host>>, scope: String, trusted: bool) -> Result<Arc<Jobs>> {
    // File I/O can briefly own the host mutex. Never wait for it on an async
    // executor thread that also serves terminal and cancellation requests.
    tauri::async_runtime::spawn_blocking(move || {
        with_host(&host, |host| {
            Ok(host.project(&scope, trusted, false)?.jobs.clone())
        })
    })
    .await
    .map_err(|_| AppError::new("internal", "Workspace worker failed"))?
}

pub(crate) fn git_scope(request: &Request) -> Option<&str> {
    match request {
        Request::GitStatus { scope, .. }
        | Request::GitDiff { scope, .. }
        | Request::GitStage { scope, .. }
        | Request::GitHunk { scope, .. }
        | Request::GitCommit { scope, .. }
        | Request::GitNetwork { scope, .. }
        | Request::GitPublish { scope, .. }
        | Request::GitShow { scope, .. }
        | Request::GitList { scope, .. }
        | Request::GitBranch { scope, .. }
        | Request::GitStash { scope, .. }
        | Request::GitResolve { scope, .. }
        | Request::GitRevisionFiles { scope, .. }
        | Request::GitRevisionDiff { scope, .. }
        | Request::GitConflict { scope, .. } => Some(scope),
        _ => None,
    }
}

pub(crate) fn git_mutation(request: &Request) -> bool {
    matches!(
        request,
        Request::GitStage { .. }
            | Request::GitHunk { .. }
            | Request::GitCommit { .. }
            | Request::GitNetwork { .. }
            | Request::GitPublish { .. }
            | Request::GitBranch { .. }
            | Request::GitStash { .. }
            | Request::GitResolve { .. }
    )
}

fn changes_files(request: &Request) -> bool {
    matches!(request, Request::GitBranch { .. })
        || matches!(request, Request::GitNetwork { operation, .. } if operation == "pull")
        || matches!(request, Request::GitStash { operation, .. } if operation == "save" || operation == "apply")
}

fn validate_git(workspace: &Workspace, request: &Request) -> Result<()> {
    let clean = match request {
        Request::GitBranch { .. } => Some("Save or discard buffers before switching branches"),
        Request::GitStash { .. } => Some("Save/discard buffers before stash operations"),
        Request::GitNetwork { operation, .. } if operation == "pull" => {
            Some("Save or discard buffers before pull")
        }
        _ => None,
    };
    if let Some(message) = clean {
        if workspace.dirty() {
            return Err(AppError::conflict(message));
        }
    }
    if let Request::GitResolve { entry, .. } = request {
        if workspace
            .documents
            .get(entry)
            .is_some_and(|document| document.dirty)
        {
            return Err(AppError::conflict(
                "Save the reviewed resolution before staging",
            ));
        }
    }
    Ok(())
}

// This is shared with the synchronous core API; review checks, hooks, signing,
// credentials and the existing no-retry outcome handling stay in one place.
pub(crate) fn execute_git(
    w: &mut Workspace,
    exe: &Path,
    request: Request,
    bus: Arc<EventBus>,
) -> Result<Response> {
    validate_git(w, &request)?;
    match request {
        Request::GitStatus { repository, .. } => w.git_status(exe, repository.as_deref()),
        Request::GitDiff { entry, staged, .. } => w.git_diff(exe, &entry, staged),
        Request::GitStage { entry, unstage, .. } => w.git_stage(exe, &entry, unstage),
        Request::GitHunk {
            diff,
            hunk,
            unstage,
            ..
        } => w.git_hunk(exe, &diff, hunk, unstage),
        Request::GitCommit {
            message, reviewed, ..
        } => w.git_commit(exe, &message, &reviewed),
        Request::GitNetwork { scope, operation } => {
            let auth =
                credentials::CredentialSession::new(scope, bus.clone(), bus.credentials.clone())?;
            w.git_network_auth(exe, &operation, &auth.environment)
        }
        Request::GitPublish { scope, remote } => {
            let auth =
                credentials::CredentialSession::new(scope, bus.clone(), bus.credentials.clone())?;
            w.git_publish(exe, &remote, &auth.environment)
        }
        Request::GitShow { commit, .. } => w.git_show(exe, &commit),
        Request::GitList { kind, offset, .. } => w.git_list(exe, &kind, offset),
        Request::GitBranch { name, create, .. } => w.git_branch(exe, &name, create),
        Request::GitStash {
            operation,
            id,
            message,
            ..
        } => w.git_stash(exe, &operation, id.as_deref(), message.as_deref()),
        Request::GitResolve {
            entry, reviewed, ..
        } => w.git_resolve(exe, &entry, &reviewed),
        Request::GitRevisionFiles { commit, .. } => w.git_revision_files(exe, &commit),
        Request::GitRevisionDiff { commit, entry, .. } => w.git_revision_diff(exe, &commit, &entry),
        Request::GitConflict { entry, .. } => w.git_conflict(exe, &entry),
        _ => Err(AppError::new("internal", "Expected a Git operation")),
    }
}

struct ActiveGit {
    jobs: Arc<Jobs>,
    files: Option<Arc<AtomicU8>>,
}
impl Drop for ActiveGit {
    fn drop(&mut self) {
        if let Some(files) = &self.files {
            files.store(0, Ordering::SeqCst);
        }
        self.jobs.git_activity.store(GIT_IDLE, Ordering::SeqCst);
    }
}

pub(crate) async fn git(
    host: Arc<Mutex<Host>>,
    request: Request,
    bus: Arc<EventBus>,
) -> Result<Response> {
    let scope = git_scope(&request)
        .ok_or_else(|| AppError::new("internal", "Expected a Git operation"))?
        .to_owned();
    let jobs = jobs_for(host.clone(), scope, true).await?;
    // Waiting for another Git command never occupies a host lock or OS worker.
    let serial = jobs.git.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || {
        // The permit belongs to the actual worker, even if its caller goes away.
        let _serial = serial;
        run_git(&host, &jobs, request, bus)
    })
    .await
    .map_err(|_| AppError::new("internal", "Git worker failed"))?
}

pub(crate) async fn repositories(host: Arc<Mutex<Host>>, scope: String) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let (mut task, exe, version) = with_host(&host, |host| {
            let exe = host.tool("git")?;
            let workspace = host.project(&scope, true, false)?;
            Ok((
                workspace.task()?,
                exe,
                workspace.search_generation.load(Ordering::SeqCst),
            ))
        })?;
        let response = task.git_repositories(&exe)?;
        with_host(&host, |host| {
            let workspace = host.project(&scope, true, false)?;
            validate_task(workspace, &task, version)?;
            workspace.entries.extend(task.entries.drain());
            Ok(response)
        })
    })
    .await
    .map_err(|_| AppError::new("internal", "Repository discovery worker failed"))?
}

fn run_git(
    host: &Arc<Mutex<Host>>,
    jobs: &Arc<Jobs>,
    request: Request,
    bus: Arc<EventBus>,
) -> Result<Response> {
    let scope = git_scope(&request)
        .expect("validated Git request")
        .to_owned();
    let mutation = git_mutation(&request);
    let (mut task, exe, version, previous_repository, expected_entries, _active) =
        with_host(host, |host| {
            let exe = host.tool("git")?;
            let w = host.project(&scope, true, mutation)?;
            if !Arc::ptr_eq(&w.jobs, jobs) {
                return Err(AppError::new(
                    "scope",
                    "The workspace changed before Git started",
                ));
            }
            validate_git(w, &request)?;
            let mut task = w.task()?;
            let entry = match &request {
                Request::GitDiff { entry, .. }
                | Request::GitStage { entry, .. }
                | Request::GitResolve { entry, .. }
                | Request::GitRevisionDiff { entry, .. }
                | Request::GitConflict { entry, .. } => Some(entry.as_str()),
                Request::GitStatus { repository, .. } => repository.as_deref(),
                Request::GitHunk { diff, .. } => {
                    let snapshot = w
                        .diffs
                        .get(diff)
                        .ok_or_else(|| AppError::conflict("Diff expired; select the hunk again"))?;
                    task.diffs.insert(diff.clone(), snapshot.clone());
                    Some(snapshot.entry.as_str())
                }
                _ => None,
            };
            if let Some(entry) = entry {
                task.entries.insert(entry.to_owned(), w.entry(entry)?);
            }
            let expected_entries = task.entries.clone();
            let files = if changes_files(&request) {
                w.activity
                    .compare_exchange(0, 2, Ordering::SeqCst, Ordering::SeqCst)
                    .map_err(|_| {
                        AppError::new("workspaceBusy", "Another file operation is in progress")
                    })?;
                Some(w.activity.clone())
            } else {
                None
            };
            jobs.git_activity.store(
                if mutation { GIT_MUTATION } else { GIT_READ },
                Ordering::SeqCst,
            );
            let active = ActiveGit {
                jobs: jobs.clone(),
                files,
            };
            Ok((
                task,
                exe,
                w.search_generation.load(Ordering::SeqCst),
                w.repository.clone(),
                expected_entries,
                active,
            ))
        })?;
    let result = execute_git(&mut task, &exe, request, bus);
    let published = with_host(host, |host| {
        let w = host.project(&scope, true, false)?;
        validate_task(w, &task, version)?;
        if w.repository != previous_repository
            || expected_entries
                .iter()
                .any(|(id, path)| w.entries.get(id) != Some(path))
        {
            return Err(AppError::new(
                "scope",
                "The repository or file changed while Git was running",
            ));
        }
        if let Ok(response) = &result {
            // Merge only job-owned registrations/reviews. Never replace live
            // buffers, checkpoints, selections or reviews released by the UI.
            w.repository = task.repository.clone();
            w.entries.extend(task.entries.drain());
            if let Response::Diff { diff } = response {
                if let Some(snapshot) = task.diffs.remove(&diff.id) {
                    if w.diffs.len() >= 32 {
                        w.diffs.clear();
                    }
                    w.diffs.insert(diff.id.clone(), snapshot);
                }
            }
        }
        Ok(())
    });
    if let Err(error) = published {
        if mutation {
            return Err(AppError::new(
                "unknownOutcome",
                "Git may have completed after the workspace changed. Inspect repository state before retrying; the operation was not repeated.",
            ));
        }
        return Err(error);
    }
    result
}

pub(crate) async fn search(
    host: Arc<Mutex<Host>>,
    request: Request,
    bus: Arc<EventBus>,
    cancel: Arc<AtomicU32>,
) -> Result<Response> {
    let Request::Search { scope, .. } = &request else {
        return Err(AppError::new("internal", "Expected a search"));
    };
    // Dispatch validates window scope and updates cancellation before any wait.
    let jobs = jobs_for(host.clone(), scope.clone(), false).await?;
    let serial = jobs.search.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || {
        let _serial = serial;
        run_search(&host, &jobs, request, bus, cancel, || {})
    })
    .await
    .map_err(|_| AppError::new("internal", "Search worker failed"))?
}

fn run_search(
    host: &Arc<Mutex<Host>>,
    jobs: &Arc<Jobs>,
    request: Request,
    bus: Arc<EventBus>,
    cancel: Arc<AtomicU32>,
    mut published_batch: impl FnMut(),
) -> Result<Response> {
    let Request::Search {
        scope,
        query,
        names,
        ignored,
        regex,
        generation,
    } = request
    else {
        return Err(AppError::new("internal", "Expected a search"));
    };
    let current = || {
        if cancel.load(Ordering::SeqCst) != generation {
            return Err(AppError::new("cancelled", "Search cancelled"));
        }
        Ok(())
    };
    current()?;
    let (mut task, version) = with_host(host, |host| {
        let w = host.project(&scope, false, false)?;
        if !Arc::ptr_eq(&w.jobs, jobs) {
            return Err(AppError::new("scope", "Search workspace changed"));
        }
        Ok((w.task()?, w.search_generation.load(Ordering::SeqCst)))
    })?;
    let result = project_search::search_with_progress(
        &mut task,
        &query,
        names,
        ignored,
        regex,
        generation,
        cancel.clone(),
        |task, matches| {
            current()?;
            with_host(host, |host| {
                current()?;
                let w = host.project(&scope, false, false)?;
                validate_task(w, task, version)?;
                for found in matches {
                    if let Some(path) = task.entries.get(&found.entry) {
                        w.entries.insert(found.entry.clone(), path.clone());
                    }
                }
                Ok(())
            })?;
            // Entries are available to Open immediately, before the search finishes.
            bus.emit(StreamEvent::SearchBatch {
                scope: scope.clone(),
                generation,
                matches: matches.to_vec(),
            });
            published_batch();
            Ok(())
        },
    )?;
    current()?;
    with_host(host, |host| {
        validate_task(host.project(&scope, false, false)?, &task, version)
    })?;
    Ok(result)
}

#[cfg(all(test, unix))]
mod tests;
