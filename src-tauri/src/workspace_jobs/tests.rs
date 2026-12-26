use super::*;
use crate::dto::Document;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::Command,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

struct Fixture {
    _temp: tempfile::TempDir,
    host: Arc<Mutex<Host>>,
    root: PathBuf,
    real_git: PathBuf,
    marker: PathBuf,
    release: PathBuf,
    scope: String,
    entry: String,
}
impl Fixture {
    fn new(block: &str) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project space 🌍");
        fs::create_dir(&root).unwrap();
        let real_git = ["/usr/bin/git", "/usr/local/bin/git"]
            .into_iter()
            .map(PathBuf::from)
            .find(|p| p.is_file())
            .unwrap();
        let run = |args: &[&str]| {
            let output = Command::new(&real_git)
                .current_dir(&root)
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        run(&["init", "-b", "main"]);
        run(&["config", "user.name", "Fixture"]);
        run(&["config", "user.email", "fixture@example.invalid"]);
        run(&["config", "commit.gpgsign", "false"]);
        fs::write(root.join("file.txt"), "base\n").unwrap();
        run(&["add", "file.txt"]);
        run(&["commit", "-m", "base"]);
        let marker = temp.path().join("started");
        let release = temp.path().join("release");
        let wrapper = temp.path().join("git-wrapper");
        let quote = |path: &Path| format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"));
        fs::write(&wrapper, format!("#!/bin/sh\nfor arg in \"$@\"; do\n if [ \"$arg\" = '{block}' ]; then\n  : > {}\n  while [ ! -e {} ]; do /bin/sleep 0.01; done\n fi\ndone\nexec {} \"$@\"\n", quote(&marker), quote(&release), quote(&real_git))).unwrap();
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755)).unwrap();
        let mut host = Host::new(temp.path().join("data")).unwrap();
        host.settings.git = Some(wrapper.to_string_lossy().into_owned());
        let mut workspace = Workspace::open(&root, &[]).unwrap();
        workspace.project.trusted = true;
        let scope = workspace.project.id.clone();
        let entry = workspace.register("file.txt".into());
        *host.terminal_context.write().unwrap() =
            (Some(workspace.project.clone()), host.settings.clone());
        host.workspace = Some(workspace);
        Self {
            _temp: temp,
            host: Arc::new(Mutex::new(host)),
            root,
            real_git,
            marker,
            release,
            scope,
            entry,
        }
    }
    fn git(&self, args: &[&str]) -> String {
        let output = Command::new(&self.real_git)
            .current_dir(&self.root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }
    fn start(&self, request: Request) -> thread::JoinHandle<Result<Response>> {
        let host = self.host.clone();
        thread::spawn(move || tauri::async_runtime::block_on(git(host, request, EventBus::new())))
    }
    fn blocked(&self) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.marker.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        assert!(
            self.marker.exists(),
            "The real Git subprocess must reach the blocked command"
        );
    }
    fn resume(&self) {
        fs::write(&self.release, "release").unwrap();
    }
    fn command(host: &mut Host, request: Request) -> Result<Response> {
        host.handle(request, EventBus::new(), Arc::new(AtomicU32::new(0)))
    }
    fn open(&self, host: &mut Host) -> Document {
        let Response::Document { document } = Self::command(
            host,
            Request::OpenDocument {
                scope: self.scope.clone(),
                entry: self.entry.clone(),
            },
        )
        .unwrap() else {
            panic!("Expected an open document")
        };
        document
    }
    fn save_while_blocked(&self, text: &str) {
        let mut host = self
            .host
            .try_lock()
            .expect("A running Git command must not retain the host mutex");
        let document = self.open(&mut host);
        Self::command(
            &mut host,
            Request::Save {
                scope: self.scope.clone(),
                document: document.id,
                text: text.into(),
                revision: document.revision + 1,
                baseline: document.baseline,
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(self.root.join("file.txt")).unwrap(),
            text
        );
        assert!(
            self.marker.exists() && !self.release.exists(),
            "Save must finish before the blocked Git command is released"
        );
    }
    fn assert_released(&self) {
        let host = self.host.lock().unwrap();
        assert!(!host.workspace.as_ref().unwrap().operations_busy());
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.resume();
    }
}

#[test]
fn status_and_queued_git_jobs_leave_open_and_save_available() {
    let f = Fixture::new("status");
    let first = f.start(Request::GitStatus {
        scope: f.scope.clone(),
        repository: None,
    });
    f.blocked();
    {
        let host = f.host.lock().unwrap();
        let workspace = host.workspace.as_ref().unwrap();
        assert!(workspace.operations_busy());
        assert!(!workspace.close_blocked_by_operation());
    }
    let queued = f.start(Request::GitList {
        scope: f.scope.clone(),
        kind: "history".into(),
        offset: 0,
    });
    f.save_while_blocked("saved while Git status waits\n");
    assert!(!queued.is_finished());
    f.resume();
    assert!(matches!(
        first.join().unwrap().unwrap(),
        Response::GitStatus { .. }
    ));
    assert!(matches!(
        queued.join().unwrap().unwrap(),
        Response::Items { .. }
    ));
    assert_eq!(
        f.host.lock().unwrap().workspace.as_ref().unwrap().documents[&f.entry]
            .dto
            .text,
        "saved while Git status waits\n"
    );
    f.assert_released();
}

#[test]
fn slow_fetch_leaves_open_save_and_checkpoint_available() {
    let f = Fixture::new("fetch");
    let remote = f._temp.path().join("remote.git");
    assert!(
        Command::new(&f.real_git)
            .args(["init", "--bare"])
            .arg(&remote)
            .output()
            .unwrap()
            .status
            .success()
    );
    f.git(&["remote", "add", "origin", remote.to_str().unwrap()]);
    f.git(&["push", "-u", "origin", "main"]);
    let worker = f.start(Request::GitNetwork {
        scope: f.scope.clone(),
        operation: "fetch".into(),
    });
    f.blocked();
    assert!(
        f.host
            .lock()
            .unwrap()
            .workspace
            .as_ref()
            .unwrap()
            .close_blocked_by_operation()
    );
    f.save_while_blocked("saved during fetch\n");
    {
        let mut host = f.host.try_lock().unwrap();
        let document = f.open(&mut host);
        Fixture::command(
            &mut host,
            Request::Checkpoint {
                scope: f.scope.clone(),
                document: document.id,
                text: "new typing is recoverable\n".into(),
                revision: document.revision + 1,
                baseline: document.baseline,
            },
        )
        .unwrap();
        let error = Fixture::command(
            &mut host,
            Request::OpenProject {
                path: f.root.to_string_lossy().into(),
            },
        )
        .unwrap_err();
        assert!(["conflict", "workspaceBusy"].contains(&error.code.as_str()));
    }
    f.resume();
    assert!(matches!(
        worker.join().unwrap().unwrap(),
        Response::Text { .. }
    ));
    let host = f.host.lock().unwrap();
    let document = &host.workspace.as_ref().unwrap().documents[&f.entry];
    assert!(document.dirty);
    assert_eq!(document.dto.text, "saved during fetch\n");
    let recovery = host
        .storage
        .read::<crate::documents::Recovery>(&format!("recovery-{}.json", f.entry))
        .unwrap()
        .unwrap();
    assert_eq!(recovery.text, "new typing is recoverable\n");
    assert_eq!(recovery.revision, document.checkpoint);
    drop(host);
    f.assert_released();
}

#[test]
fn commit_keeps_the_reviewed_index_while_another_buffer_save_completes() {
    let f = Fixture::new("commit");
    fs::write(f.root.join("file.txt"), "reviewed staged text\n").unwrap();
    f.git(&["add", "file.txt"]);
    let Response::GitStatus { status } = Fixture::command(
        &mut f.host.lock().unwrap(),
        Request::GitStatus {
            scope: f.scope.clone(),
            repository: None,
        },
    )
    .unwrap() else {
        panic!()
    };
    let worker = f.start(Request::GitCommit {
        scope: f.scope.clone(),
        message: "reviewed commit".into(),
        reviewed: status.staged_revision,
    });
    f.blocked();
    f.save_while_blocked("new working text during commit\n");
    f.resume();
    assert!(matches!(
        worker.join().unwrap().unwrap(),
        Response::Text { .. }
    ));
    assert_eq!(f.git(&["show", "HEAD:file.txt"]), "reviewed staged text\n");
    assert_eq!(
        fs::read_to_string(f.root.join("file.txt")).unwrap(),
        "new working text during commit\n"
    );
    f.assert_released();
}

#[test]
fn branch_switch_protects_conflicting_writes_without_locking_browsing_or_recovery() {
    let f = Fixture::new("switch");
    f.git(&["switch", "-c", "other"]);
    fs::write(f.root.join("file.txt"), "other branch\n").unwrap();
    f.git(&["commit", "-am", "other"]);
    f.git(&["switch", "main"]);
    let worker = f.start(Request::GitBranch {
        scope: f.scope.clone(),
        name: "other".into(),
        create: false,
    });
    f.blocked();
    {
        let mut host = f
            .host
            .try_lock()
            .expect("Checking out a branch must not lock the UI host");
        let document = f.open(&mut host);
        Fixture::command(
            &mut host,
            Request::Checkpoint {
                scope: f.scope.clone(),
                document: document.id.clone(),
                text: "typing during checkout\n".into(),
                revision: document.revision + 1,
                baseline: document.baseline.clone(),
            },
        )
        .unwrap();
        let error = Fixture::command(
            &mut host,
            Request::Save {
                scope: f.scope.clone(),
                document: document.id,
                text: "typing during checkout\n".into(),
                revision: document.revision + 1,
                baseline: document.baseline,
            },
        )
        .unwrap_err();
        assert_eq!(error.code, "workspaceBusy");
    }
    f.resume();
    worker.join().unwrap().unwrap();
    assert_eq!(
        fs::read_to_string(f.root.join("file.txt")).unwrap(),
        "other branch\n"
    );
    assert!(f.host.lock().unwrap().workspace.as_ref().unwrap().documents[&f.entry].dirty);
    f.assert_released();
}

#[test]
fn revoked_trust_discards_pending_git_results_and_releases_the_job() {
    let f = Fixture::new("status");
    fs::write(f.root.join("new.txt"), "not registered yet").unwrap();
    let worker = f.start(Request::GitStatus {
        scope: f.scope.clone(),
        repository: None,
    });
    f.blocked();
    {
        let mut host = f.host.try_lock().unwrap();
        Fixture::command(
            &mut host,
            Request::Trust {
                scope: f.scope.clone(),
                trusted: false,
            },
        )
        .unwrap();
    }
    f.resume();
    assert_eq!(worker.join().unwrap().unwrap_err().code, "untrusted");
    assert_eq!(
        f.host
            .lock()
            .unwrap()
            .workspace
            .as_ref()
            .unwrap()
            .entries
            .len(),
        1
    );
    f.assert_released();
}

#[test]
fn failed_git_mutation_releases_the_file_and_git_guards() {
    let f = Fixture::new("never-block");
    let error = f
        .start(Request::GitBranch {
            scope: f.scope.clone(),
            name: "--invalid".into(),
            create: true,
        })
        .join()
        .unwrap()
        .unwrap_err();
    assert_eq!(error.code, "input");
    f.assert_released();
    let mut host = f.host.try_lock().unwrap();
    let document = f.open(&mut host);
    Fixture::command(
        &mut host,
        Request::Save {
            scope: f.scope.clone(),
            document: document.id,
            text: "save after error\n".into(),
            revision: document.revision + 1,
            baseline: document.baseline,
        },
    )
    .unwrap();
}

fn paused_search(
    f: &Fixture,
    cancel: Arc<AtomicU32>,
) -> (
    thread::JoinHandle<Result<Response>>,
    mpsc::Receiver<()>,
    mpsc::Sender<()>,
) {
    for i in 0..75 {
        fs::write(f.root.join(format!("needle-{i}.txt")), "search fixture\n").unwrap();
    }
    let host = f.host.clone();
    let jobs = host
        .lock()
        .unwrap()
        .workspace
        .as_ref()
        .unwrap()
        .jobs
        .clone();
    let request = Request::Search {
        scope: f.scope.clone(),
        query: "needle".into(),
        names: true,
        ignored: false,
        regex: false,
        generation: 7,
    };
    let (ready, reached) = mpsc::channel();
    let (resume, release) = mpsc::channel();
    let worker = thread::spawn(move || {
        let mut paused = false;
        run_search(&host, &jobs, request, EventBus::new(), cancel, || {
            if !paused {
                paused = true;
                ready.send(()).unwrap();
                release.recv_timeout(Duration::from_secs(5)).unwrap();
            }
        })
    });
    (worker, reached, resume)
}

#[test]
fn streamed_search_results_open_before_completion_and_do_not_block_saves() {
    let f = Fixture::new("never-block");
    let (worker, reached, resume) = paused_search(&f, Arc::new(AtomicU32::new(7)));
    reached.recv_timeout(Duration::from_secs(5)).unwrap();
    {
        let mut host = f
            .host
            .try_lock()
            .expect("A running search must not retain the host mutex");
        let w = host.workspace.as_ref().unwrap();
        let entry = w
            .entries
            .iter()
            .find(|(_, p)| p.to_string_lossy().starts_with("needle-"))
            .unwrap()
            .0
            .clone();
        assert!(matches!(
            Fixture::command(
                &mut host,
                Request::OpenDocument {
                    scope: f.scope.clone(),
                    entry
                }
            )
            .unwrap(),
            Response::Document { .. }
        ));
        let document = f.open(&mut host);
        Fixture::command(
            &mut host,
            Request::Save {
                scope: f.scope.clone(),
                document: document.id,
                text: "saved during search\n".into(),
                revision: document.revision + 1,
                baseline: document.baseline,
            },
        )
        .unwrap();
    }
    assert!(!worker.is_finished());
    resume.send(()).unwrap();
    let Response::Search { matches, .. } = worker.join().unwrap().unwrap() else {
        panic!()
    };
    assert_eq!(matches.len(), 75);
    let host = f.host.lock().unwrap();
    for found in matches {
        assert!(
            host.workspace
                .as_ref()
                .unwrap()
                .entries
                .contains_key(&found.entry)
        );
    }
    assert_eq!(
        fs::read_to_string(f.root.join("file.txt")).unwrap(),
        "saved during search\n"
    );
}

#[test]
fn cancelled_search_does_not_publish_the_remaining_batches() {
    let f = Fixture::new("never-block");
    let cancel = Arc::new(AtomicU32::new(7));
    let (worker, reached, resume) = paused_search(&f, cancel.clone());
    reached.recv_timeout(Duration::from_secs(5)).unwrap();
    let registered = f
        .host
        .try_lock()
        .unwrap()
        .workspace
        .as_ref()
        .unwrap()
        .entries
        .len();
    cancel.store(8, Ordering::SeqCst);
    resume.send(()).unwrap();
    assert_eq!(worker.join().unwrap().unwrap_err().code, "cancelled");
    assert_eq!(
        f.host
            .lock()
            .unwrap()
            .workspace
            .as_ref()
            .unwrap()
            .entries
            .len(),
        registered
    );
}

#[test]
fn reopening_the_same_folder_discards_the_old_search_session() {
    let f = Fixture::new("never-block");
    let (worker, reached, resume) = paused_search(&f, Arc::new(AtomicU32::new(7)));
    reached.recv_timeout(Duration::from_secs(5)).unwrap();
    {
        let mut host = f.host.try_lock().unwrap();
        Fixture::command(
            &mut host,
            Request::OpenProject {
                path: f.root.to_string_lossy().into(),
            },
        )
        .unwrap();
        assert_eq!(host.workspace.as_ref().unwrap().project.id, f.scope);
        assert!(host.workspace.as_ref().unwrap().entries.is_empty());
    }
    resume.send(()).unwrap();
    assert_eq!(worker.join().unwrap().unwrap_err().code, "scope");
    assert!(
        f.host
            .lock()
            .unwrap()
            .workspace
            .as_ref()
            .unwrap()
            .entries
            .is_empty()
    );
}

#[test]
fn trust_revoked_during_a_commit_reports_uncertainty_without_repeating_it() {
    let f = Fixture::new("commit");
    fs::write(f.root.join("file.txt"), "reviewed staged text\n").unwrap();
    f.git(&["add", "file.txt"]);
    let Response::GitStatus { status } = Fixture::command(
        &mut f.host.lock().unwrap(),
        Request::GitStatus {
            scope: f.scope.clone(),
            repository: None,
        },
    )
    .unwrap() else {
        panic!()
    };
    let worker = f.start(Request::GitCommit {
        scope: f.scope.clone(),
        message: "one reviewed commit".into(),
        reviewed: status.staged_revision,
    });
    f.blocked();
    Fixture::command(
        &mut f.host.try_lock().unwrap(),
        Request::Trust {
            scope: f.scope.clone(),
            trusted: false,
        },
    )
    .unwrap();
    f.resume();
    assert_eq!(worker.join().unwrap().unwrap_err().code, "unknownOutcome");
    assert_eq!(f.git(&["show", "HEAD:file.txt"]), "reviewed staged text\n");
    assert_eq!(f.git(&["rev-list", "--count", "HEAD"]).trim(), "2");
    f.assert_released();
}
