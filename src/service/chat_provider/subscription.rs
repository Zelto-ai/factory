//! Native subscriptions stay under the CLI's control. Only host configuration
//! can supply a profile directory; portable definitions select it by name.
use super::{Host, blocking, direct};
use crate::{model::Agent, runtime::Task, service::grants};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

const PROFILE: &str = "Select a subscription profile configured on this host for this workspace.";
const DIRECTORY: &str = "Choose an existing absolute project folder on the Factory host.";
const STORE: &str = "Could not access this agent's private session on the Factory host.";

pub(crate) fn supports(a: &Agent) -> bool {
    matches!(a.provider.as_str(), "factory-codex" | "factory-claude")
}

pub(crate) fn project_agent(a: &Agent) -> bool {
    supports(a) && !a.repo.is_empty()
}

fn profiles(workspace: &str, provider: &str) -> BTreeMap<String, PathBuf> {
    let Some(path) = env::var_os("FACTORY_SUBSCRIPTION_PROFILES")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    else {
        return Default::default();
    };
    let Ok(bytes) = fs::read(path) else {
        return Default::default();
    };
    let Ok(map) = serde_json::from_slice::<Value>(&bytes) else {
        return Default::default();
    };
    map[workspace][provider]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| {
            let path = Path::new(value.as_str()?);
            if !path.is_absolute() || !path.is_dir() {
                return None;
            }
            Some((name.clone(), path.canonicalize().ok()?))
        })
        .collect()
}

// Query the CLI in its own home. Do not expose the private directory or
// use a model from the default account as evidence for a different login.
fn catalog(cli: Host, id: &str) -> Value {
    blocking(|rt, cwd| {
        rt.block_on(async {
            let cancel = AtomicBool::new(false);
            if id == "claude" {
                return Ok(cli.claude_provider(cwd, &cancel).await);
            }
            cli.chatgpt(cwd, &cancel).await?;
            let models = cli.models(cwd, &cancel).await;
            let ids: Vec<_> = models.iter().map(|m| &m.id).collect();
            Ok(json!({
                "id": "codex", "available": true, "detail": "Signed in with ChatGPT.",
                "models": ids, "catalog": models
            }))
        })
    })
    .unwrap_or_else(|detail| {
        json!({
            "id": id, "available": false, "models": [], "catalog": [], "detail": detail
        })
    })
}

pub(crate) fn add_profiles(workspace: &str, rows: &mut Value) {
    for row in rows.as_array_mut().into_iter().flatten() {
        if let Some(id @ ("codex" | "claude")) = row["id"].as_str() {
            let mut catalogs = serde_json::Map::new();
            for (name, path) in profiles(workspace, id) {
                let mut cli = Host::current();
                if id == "claude" {
                    cli.claude_home = Some(path)
                } else {
                    cli.codex_home = Some(path)
                }
                catalogs.insert(name, catalog(cli, id));
            }
            row["profiles"] = json!(catalogs.keys().collect::<Vec<_>>());
            row["profileCatalogs"] = Value::Object(catalogs);
        }
    }
}

pub(crate) fn chat_catalog(workspace: &str, text: &str) -> Value {
    let query = text.to_lowercase();
    let mut rows = Value::Array(
        ["codex", "claude"]
            .into_iter()
            .filter(|id| query.contains(id) || query.contains("subscription"))
            .map(|id| catalog(Host::current(), id))
            .collect(),
    );
    add_profiles(workspace, &mut rows);
    rows
}

fn host(ws: &str, a: &Agent) -> Result<Host, String> {
    let mut host = Host::current();
    if !a.environment.is_empty() {
        let path = profiles(ws, a.provider.trim_start_matches("factory-"))
            .remove(&a.environment)
            .ok_or(PROFILE)?;
        if a.provider == "factory-codex" {
            host.codex_home = Some(path)
        } else {
            host.claude_home = Some(path)
        }
    }
    Ok(host)
}

fn directory(a: &Agent) -> Result<PathBuf, String> {
    let path = Path::new(&a.repo);
    if !path.is_absolute() || !path.is_dir() {
        return Err(DIRECTORY.into());
    }
    path.canonicalize().map_err(|_| DIRECTORY.into())
}

// Resolve symlinks before granting and before running. A changed destination
// invalidates approval even when the workspace file is unchanged.
pub(crate) fn binding(ws: &str, a: &Agent) -> Result<String, String> {
    let host = host(ws, a)?;
    let path = project_agent(a).then(|| directory(a)).transpose()?;
    resolved_binding(a, &host, path.as_deref())
}

fn resolved_binding(a: &Agent, host: &Host, path: Option<&Path>) -> Result<String, String> {
    let profile = if a.provider == "factory-codex" {
        &host.codex_home
    } else {
        &host.claude_home
    };
    #[cfg(unix)]
    let identity = path
        .map(|p| {
            use std::os::unix::fs::MetadataExt;
            p.metadata().map(|m| (m.dev(), m.ino()))
        })
        .transpose()
        .map_err(|_| DIRECTORY)?;
    #[cfg(not(unix))]
    let identity = ();
    Ok(json!([profile, path, identity]).to_string())
}

pub(crate) fn verify(ws: &str, a: &Agent) -> Result<(), String> {
    let cli = host(ws, a)?;
    let effort = (!a.effort.is_empty()).then_some(a.effort.as_str());
    blocking(|rt, cwd| {
        rt.block_on(async {
            let cancel = AtomicBool::new(false);
            if a.provider == "factory-codex" {
                cli.chatgpt(cwd, &cancel).await?;
                cli.check_model(cwd, &a.model, effort, &cancel).await
            } else {
                cli.check_claude(cwd, &a.model, effort, &cancel).await
            }
        })
    })
}

pub(crate) fn run(
    project: &Path,
    task: &Task,
    a: &Agent,
    prompt: &str,
    cancel: &AtomicBool,
) -> Result<(String, Vec<String>), String> {
    let cli = host(&task.workspace, a)?;
    let root = project_agent(a).then(|| directory(a)).transpose()?;
    let expected = resolved_binding(a, &cli, root.as_deref())?;
    let scope = grants::authorized_scope(project, task)?;
    if binding(&task.workspace, a)? != expected {
        return Err(
            "Project or profile changed during authorization. Review the agent again.".into(),
        );
    }
    // The agent snapshot in task includes the original templated instructions.
    // The resolved instructions in a are for this turn alone.
    if let Some(root) = root {
        let store = grants::Store::host(project)?;
        let mut guard = None;
        let mut session = None;
        if a.persistent_session {
            store.private_dir()?;
            let key = hex::encode(Sha256::digest(scope.as_bytes()));
            let file = store.directory.join(format!("session-{key}"));
            let lock = fs::File::options()
                .create(true)
                .truncate(false)
                .write(true)
                .open(file.with_extension("lock"))
                .map_err(|_| STORE)?;
            lock.try_lock().map_err(
                |_| "This agent's session is busy. Retry when its current task finishes.",
            )?;
            guard = Some(lock);
            let id = match fs::read_to_string(&file) {
                Ok(id) => Some(id),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => return Err(STORE.into()),
            };
            session = Some((file, id));
        }
        let resume = session.as_ref().and_then(|(_, id)| id.as_deref());
        let (answer, id, activity) =
            blocking(|rt, _| rt.block_on(direct::execute(&cli, &root, a, prompt, resume, cancel)))?;
        if let Some((file, _)) = session {
            let mut tmp = tempfile::NamedTempFile::new_in(&store.directory).map_err(|_| STORE)?;
            tmp.write_all(id.ok_or(STORE)?.as_bytes())
                .map_err(|_| STORE)?;
            tmp.persist(file).map_err(|_| STORE)?;
        }
        drop(guard);
        Ok((answer, activity))
    } else {
        let provider = a.provider.trim_start_matches("factory-");
        let effort = (!a.effort.is_empty()).then_some(a.effort.as_str());
        blocking(|rt, cwd| rt.block_on(cli.reply(cwd, provider, &a.model, effort, prompt, cancel)))
            .map(|text| (text, vec![]))
    }
}
