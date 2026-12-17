//! For local project work, hand the claim to a separate copy of Factory.
//! It owns lease renewal and commits directly to SQLite, even if the UI server
//! restarts. No prompt, session handle or credential is put in process arguments.
use super::{Result, Runtime, Sessions, Status, Task};
use crate::service::{Service, chat_provider::subscription, grants::Store};
use sha2::{Digest, Sha256};
use std::{env, fs, path::Path, process::Stdio, sync::OnceLock};

const FLAG: &str = "__factory-project-worker";
const FAILED: &str = "Project worker stopped. Check for side effects before retrying.";
static BINARY: OnceLock<std::path::PathBuf> = OnceLock::new();

/// Called only by the Factory binary. Library embedders execute inline.
pub async fn initialize() -> Result<bool> {
    let mut args = env::args_os().skip(1);
    if args.next().is_none_or(|s| s != FLAG) {
        if let Ok(path) = env::current_exe() {
            let _ = BINARY.set(path);
        }
        return Ok(false);
    }
    let project = std::path::PathBuf::from(args.next().ok_or(FAILED)?);
    let workspace = args
        .next()
        .and_then(|s| s.into_string().ok())
        .ok_or(FAILED)?;
    let id = args
        .next()
        .and_then(|s| s.into_string().ok())
        .ok_or(FAILED)?;
    let version = args
        .next()
        .and_then(|s| s.into_string().ok())
        .ok_or(FAILED)?
        .parse::<u64>()
        .map_err(|_| FAILED)?;
    let service = Service::open(&project)?;
    let runtime = &service.runtime;
    let task = runtime.task(&workspace, &id)?;
    if task.version != version
        || task.status != Status::Running
        || !subscription::project_agent(task.worker()?)
    {
        return Err(FAILED.into());
    }
    // A second process cannot start the same attempt, even after an abrupt exit.
    let store = Store::host(&project)?;
    store.private_dir()?;
    let claim = hex::encode(Sha256::digest(format!("{workspace}/{id}/{version}")));
    let file = store.directory.join(format!("claim-{claim}"));
    let _claim = fs::File::create_new(&file).map_err(|_| FAILED)?;
    runtime.finish_claim(task, &Sessions::new()).await?;
    let _ = fs::remove_file(file);
    Ok(true)
}

pub(super) async fn handoff(runtime: &Runtime, project: &Path, task: &Task) -> Result<bool> {
    let Some(exe) = BINARY.get() else {
        return Ok(false);
    };
    let mut cmd = tokio::process::Command::new(exe);
    cmd.arg(FLAG)
        .arg(project)
        .arg(&task.workspace)
        .arg(&task.id)
        .arg(task.version.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    cmd.process_group(0);
    // Dropping the parent wait must not terminate a live worker.
    if !cmd.status().await.is_ok_and(|s| s.success()) {
        let mut active = runtime.task(&task.workspace, &task.id)?;
        if active.status == Status::Running && active.version == task.version {
            active.fail(FAILED.into());
            runtime.boards.settle(active)?;
        }
    }
    Ok(true)
}
