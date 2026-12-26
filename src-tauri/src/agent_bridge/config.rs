//! Register a single inert-outside-Workspace MCP entry, retaining all other
//! Codex settings verbatim. Credentials are forwarded from the PTY environment.
use crate::error::{AppError, Result};
use std::{io::Write, path::Path, sync::Mutex};
static CONFIG_LOCK: Mutex<()> = Mutex::new(());
const START: &str = "# BEGIN Workspace editor integration";
const END: &str = "# END Workspace editor integration";

pub(super) fn register(directory: &Path, executable: &Path) -> Result<()> {
    let _guard = CONFIG_LOCK
        .lock()
        .map_err(|_| AppError::new("internal", "Codex settings unavailable"))?;
    std::fs::create_dir_all(directory)?;
    let requested = directory.join("config.toml");
    let path = if requested.exists() {
        requested.canonicalize()?
    } else {
        requested
    };
    let previous = match std::fs::read_to_string(&path) {
        Ok(text) if text.len() <= 1024 * 1024 => text,
        Ok(_) => return Err(AppError::limit()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.into()),
    };
    let parsed: toml::Value = toml::from_str(&previous).map_err(|_| {
        AppError::new(
            "config",
            "Codex config.toml is invalid; Workspace left it unchanged",
        )
    })?;
    let managed = match (previous.find(START), previous.find(END)) {
        (Some(start), Some(end)) if end > start => Some(start..end + END.len()),
        (None, None) => None,
        _ => {
            return Err(AppError::new(
                "config",
                "Workspace's Codex configuration markers are incomplete; settings were left unchanged",
            ));
        }
    };
    if managed.is_none()
        && parsed
            .get("mcp_servers")
            .and_then(|v| v.get("workspace_editor"))
            .is_some()
    {
        return Err(AppError::new(
            "config",
            "Codex already has a workspace_editor MCP entry; settings were left unchanged",
        ));
    }
    let exe = executable
        .to_str()
        .ok_or_else(|| AppError::new("unsupported", "Workspace executable path is not UTF-8"))?;
    let block = format!(
        "{START}\n[mcp_servers.workspace_editor]\ncommand = {}\nargs = [\"--workspace-mcp\"]\nenv_vars = [\"WORKSPACE_AGENT_ADDRESS\", \"WORKSPACE_AGENT_TOKEN\"]\ntool_timeout_sec = 120\n{END}",
        serde_json::to_string(exe)?
    );
    let next = if let Some(range) = managed {
        format!(
            "{}{}{}",
            &previous[..range.start],
            block,
            &previous[range.end..]
        )
    } else {
        format!("{previous}\n{block}\n")
    };
    if next == previous {
        return Ok(());
    }
    // Validate before touching the original, including collisions with quoted
    // table names/inline tables that a textual table search would miss.
    toml::from_str::<toml::Value>(&next).map_err(|_| {
        AppError::new(
            "config",
            "Codex settings could not be extended safely; original retained",
        )
    })?;
    if !previous.is_empty() {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(directory.join("config.toml.before-workspace"))
        {
            Ok(mut backup) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    backup.set_permissions(std::fs::Permissions::from_mode(0o600))?;
                }
                backup.write_all(previous.as_bytes())?;
                backup.sync_all()?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.into()),
        }
    }
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    if current != previous {
        return Err(AppError::new(
            "conflict",
            "Codex settings changed during registration; retry by opening another terminal",
        ));
    }
    crate::storage::atomic(&path, next.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_retains_user_settings_is_idempotent_and_updates_its_own_path() {
        let dir = tempfile::tempdir().unwrap();
        let original = "# My Codex settings\nmodel = \"some-model\"\n[mcp_servers.other]\ncommand = \"other\"\n";
        let file = dir.path().join("config.toml");
        std::fs::write(&file, original).unwrap();
        register(
            dir.path(),
            Path::new("/Applications/Workspace.app/Contents/MacOS/agent-workspace"),
        )
        .unwrap();
        let first = std::fs::read_to_string(&file).unwrap();
        assert!(first.starts_with(original));
        assert!(!first.contains("token ="));
        register(
            dir.path(),
            Path::new("/Applications/Workspace.app/Contents/MacOS/agent-workspace"),
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), first);
        register(
            dir.path(),
            Path::new("/Other Folder/Workspace.app/Contents/MacOS/agent-workspace"),
        )
        .unwrap();
        let updated = std::fs::read_to_string(&file).unwrap();
        assert_eq!(updated.matches("[mcp_servers.workspace_editor]").count(), 1);
        assert!(updated.contains("/Other Folder/"));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("config.toml.before-workspace")).unwrap(),
            original
        );
    }
    #[test]
    fn invalid_or_user_owned_settings_are_never_overwritten() {
        for original in [
            "bad = [",
            "[mcp_servers.workspace_editor]\ncommand='mine'\n",
            "# BEGIN Workspace editor integration\n",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("config.toml");
            std::fs::write(&file, original).unwrap();
            assert!(register(dir.path(), Path::new("/Workspace")).is_err());
            assert_eq!(std::fs::read_to_string(file).unwrap(), original);
        }
    }
}
