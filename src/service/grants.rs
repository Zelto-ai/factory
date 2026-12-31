//! Local-model permissions belong to the operator's host, never to project YAML.
//! A claim must match both the saved route and a still-live local SQLite lease.
use super::{Service, chat_provider::agents};
use crate::{
    model::{Agent, Config, Destination, Workspace},
    runtime::{Status, Task, durability},
};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

const PRIVATE: &str =
    "Cannot access the private Factory permission store. Check HOME and its permissions.";
const STALE: &str =
    "Agent permission is missing or stale. Review and authorize the saved agent on this host.";
const QUEUE: &str = "Only new tasks submitted after authorization can run. Submit a new request instead of retrying old work.";
const STORAGE: &str = "Cannot verify the queue for this local agent.";
type Result<T> = std::result::Result<T, String>;

pub fn is_local(provider: &str) -> bool {
    matches!(
        provider,
        "factory-codex" | "factory-ollama" | "factory-openrouter" | "factory-pi"
    ) || provider
        .strip_prefix("factory-")
        .and_then(agents::agent_cli)
        .is_some()
}

pub(super) fn needs_grant(a: &Agent) -> bool {
    is_local(&a.provider)
}

fn validate(ws: &Workspace, agent: &Agent) -> Result<()> {
    if !agent.enabled {
        return Err("Enable the agent before authorizing it.".into());
    }
    if !is_local(&agent.provider) {
        return Err("Select a supported host provider.".into());
    }
    if agent.outputs.is_empty()
        || !agent
            .outputs
            .iter()
            .all(|id| ws.board(id).is_ok_and(|board| board.review))
    {
        return Err("Connect at least one output channel and require review on every output channel before authorizing this agent.".into());
    }
    if agent.provider == "factory-codex" {
        // This path also runs in offline status checks. Grant creation and
        // execution verify membership in the installed CLI's actual catalog.
        if !super::chat_provider::valid_codex_id(&agent.model) {
            return Err("Choose a supported Codex model or default.".into());
        }
    } else if agent.provider == "factory-pi" {
        if !super::chat_provider::pi::valid(&agent.model) {
            return Err("Choose a listed Pi model.".into());
        }
    } else if agent.provider != "factory-ollama" {
        if !agents::valid_model(&agent.model) {
            return Err("Choose a listed model or Orca agent.".into());
        }
    } else {
        let model = &agent.model;
        if model.len() > 160
            || !model.starts_with(|c: char| c.is_ascii_alphanumeric())
            || model.contains("..")
            || model.to_ascii_lowercase().contains("cloud")
            || !model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._/-:".contains(&b))
        {
            return Err("Choose an installed local Ollama model.".into());
        }
    }
    Ok(())
}

fn hash(input: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(input))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    fingerprint: String,
    // SQLite task rows are append-only. The cutoff also excludes old retries.
    through: i64,
}

pub(super) struct Store {
    pub(super) directory: PathBuf,
    db: PathBuf,
    identity: String,
}

impl Store {
    pub(super) fn host(project: &Path) -> Result<Self> {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .ok_or(PRIVATE)?;
        Self::new(&home, project)
    }

    fn new(home: &Path, project: &Path) -> Result<Self> {
        let project = project.canonicalize().map_err(|_| STORAGE)?;
        let key = hash(project.as_os_str().as_encoded_bytes());
        let mut db = project.with_file_name(".factory");
        if project.file_name() != Some("factory.yaml".as_ref()) {
            db.push(project.file_name().ok_or(STORAGE)?);
        }
        db.push("tasks.sqlite3");
        let meta = fs::symlink_metadata(&db).map_err(|_| STORAGE)?;
        if !meta.is_file() {
            return Err(STORAGE.into());
        }
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            format!("{key}:{}:{}", meta.dev(), meta.ino())
        };
        #[cfg(not(unix))]
        let identity = format!("{key}:{:?}", meta.created().map_err(|_| STORAGE)?);
        Ok(Self {
            directory: home.join(".config/zelto-factory").join(key),
            db,
            identity,
        })
    }

    fn file(&self, workspace: &str, agent: &str) -> PathBuf {
        let key = hash(json!([workspace, agent]).to_string());
        self.directory.join(format!("{key}.json"))
    }

    fn read(&self, workspace: &str, agent: &str) -> Result<Option<Grant>> {
        let path = self.file(workspace, agent);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Ok(m) if m.is_file() && m.len() < 1024 => {}
            _ => return Err(PRIVATE.into()),
        }
        self.private_dir()?;
        serde_json::from_slice(&fs::read(path).map_err(|_| PRIVATE)?)
            .map(Some)
            .map_err(|_| PRIVATE.into())
    }

    pub(super) fn private_dir(&self) -> Result<()> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&self.directory).map_err(|_| PRIVATE)?;
        for dir in [self.directory.parent().ok_or(PRIVATE)?, &self.directory] {
            let m = fs::symlink_metadata(dir).map_err(|_| PRIVATE)?;
            if !m.is_dir() {
                return Err(PRIVATE.into());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if m.permissions().mode() & 0o077 != 0 {
                    return Err(PRIVATE.into());
                }
            }
        }
        Ok(())
    }

    // Include every upstream producer and trigger, even across factories.
    // Cosmetic canvas metadata and disconnected workflows don't affect consent.
    fn profile(&self, ws: &Workspace, agent: &Agent) -> (String, Vec<Value>) {
        let mut producers: HashMap<&str, Vec<&Agent>> = HashMap::new();
        for a in ws.agents() {
            for b in &a.outputs {
                producers.entry(b).or_default().push(a);
            }
        }
        let mut pending = vec![agent];
        let mut agents = HashSet::new();
        let mut boards = HashSet::new();
        while let Some(a) = pending.pop() {
            if agents.insert(&a.id) {
                for id in &a.watches {
                    if boards.insert(id)
                        && let Some(sources) = producers.get(id.as_str())
                    {
                        pending.extend(sources);
                    }
                }
            }
        }
        let inputs: Vec<_> = ws
            .boards
            .iter()
            .filter(|b| boards.contains(&b.id))
            .collect();
        let workers: Vec<_> = ws
            .factories
            .iter()
            .flat_map(|f| f.agents.iter().map(|a| (&f.id, a)))
            .filter(|(_, a)| agents.contains(&a.id))
            .collect();
        let triggers = ws
            .triggers()
            .filter_map(|(dest, t)| {
                let target = match dest {
                    Destination::Board(b) if boards.contains(&b.id) => format!("board:{}", b.id),
                    Destination::Agent(a) if agents.contains(&a.id) => format!("agent:{}", a.id),
                    _ => return None,
                };
                Some(json!({"id":t.id,"kind":t.kind,"enabled":t.enabled,"target":target}))
            })
            .collect();
        let output_reviews: Vec<_> = agent
            .outputs
            .iter()
            .map(|id| (id, ws.board(id).ok().map(|b| b.review)))
            .collect();
        let fingerprint = hash(
            json!([
                "local-agent-v2",
                self.identity,
                ws.id,
                agent.id,
                workers,
                inputs,
                output_reviews
            ])
            .to_string(),
        );
        // Disconnecting invalidates every grant for that workspace connection.
        let fingerprint = if let Some(provider) = agent
            .provider
            .strip_prefix("factory-")
            .and_then(super::agent_connection::Provider::from_id)
        {
            let generation = provider.generation(self, &ws.id).ok().flatten();
            hash(json!([fingerprint, generation]).to_string())
        } else {
            fingerprint
        };
        (fingerprint, triggers)
    }

    fn list(&self, ws: &Workspace) -> Result<Value> {
        let mut entries = vec![];
        for a in ws.agents().filter(|a| needs_grant(a)) {
            let (fingerprint, triggers) = self.profile(ws, a);
            let stored = self.read(&ws.id, &a.id)?;
            let valid = validate(ws, a);
            let granted = valid.is_ok()
                && stored
                    .as_ref()
                    .is_some_and(|r| r.fingerprint == fingerprint);
            let reason = valid
                .err()
                .unwrap_or_else(|| if granted { String::new() } else { STALE.into() });
            entries.push(json!({"agent":a.id,"provider":a.provider,"model":a.model,"reasoningEffort":a.reasoning_effort,"runtimeMode":a.runtime_mode,
                "granted":granted,"reason":reason,"fingerprint":fingerprint,"triggers":triggers}));
        }
        Ok(json!({"agents":entries}))
    }

    fn grant(&self, ws: &Workspace, id: &str, expected: &str, confirm: bool) -> Result<()> {
        if !confirm {
            return Err("Confirm that future tasks, schedules and webhooks can use this model and subscription.".into());
        }
        let a = ws.agent(id)?;
        validate(ws, a)?;
        let (fingerprint, _) = self.profile(ws, a);
        if expected != fingerprint {
            return Err(STALE.into());
        }
        if self
            .read(&ws.id, id)?
            .is_some_and(|g| g.fingerprint == fingerprint)
        {
            return Ok(());
        }
        self.private_dir()?;
        // Serialize the cutoff with concurrent task inserts. Publish the private
        // file while the lock is held. No active claim can cross this boundary.
        let mut db = Connection::open_with_flags(&self.db, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| STORAGE)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| STORAGE)?;
        // The cutoff file is confirmed at once. A power cut must not drop tasks
        // it counts, or new work would reuse their numbers and be refused.
        durability::flush(&self.db).map_err(|_| STORAGE)?;
        let through = tx
            .query_row(
                "SELECT coalesce(max(rowid),0) FROM factory_tasks",
                [],
                |r| r.get(0),
            )
            .map_err(|_| STORAGE)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.directory).map_err(|_| PRIVATE)?;
        let bytes = serde_json::to_vec(&Grant {
            fingerprint,
            through,
        })
        .map_err(|_| PRIVATE)?;
        file.write_all(&bytes)
            .and_then(|_| file.as_file().sync_all())
            .map_err(|_| PRIVATE)?;
        file.persist(self.file(&ws.id, id)).map_err(|_| PRIVATE)?;
        drop(tx);
        Ok(())
    }

    fn revoke(&self, workspace: &str, agent: &str) -> Result<()> {
        self.private_dir()?;
        match fs::remove_file(self.file(workspace, agent)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            _ => Err(PRIVATE.into()),
        }
    }

    fn check(&self, ws: &Workspace, task: &Task) -> Result<()> {
        let a = ws.agent(&task.agent)?;
        validate(ws, a)?;
        if ws.id != task.workspace
            || task.status != Status::Running
            || !ws
                .factories
                .iter()
                .any(|f| f.id == task.factory && f.agents.iter().any(|x| x.id == a.id))
            || json!(task.snapshot) != json!(a)
            // Tasks remember their routing policy at bind time. A later edit
            // enabling review cannot make an ungated queued task safe.
            || (is_local(&a.provider) && !a.outputs.iter().all(|id| task.review_outputs.contains(id)))
            || (!task.board.is_empty() && !a.watches.contains(&task.board))
        {
            return Err(STALE.into());
        }
        let grant = self.read(&ws.id, &a.id)?.ok_or(STALE)?;
        let (fingerprint, _) = self.profile(ws, a);
        if grant.fingerprint != fingerprint {
            return Err(STALE.into());
        }
        let db = Connection::open_with_flags(&self.db, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| STORAGE)?;
        // A fresh child of a pre-grant request is still old work. Require the
        // whole chain to reach a root in this workspace after the cutoff.
        let version = i64::try_from(task.version).map_err(|_| STALE)?;
        let encoded = serde_json::to_string(task).map_err(|_| STALE)?;
        let mut stmt=db.prepare(
            "WITH RECURSIVE lineage(n, parent) AS (
             SELECT rowid,json_extract(data,'$.parent') FROM factory_tasks
             WHERE workspace=?1 AND id=?2 AND version=?3 AND status='running' AND lease_until>unixepoch() AND data=?4
             UNION
             SELECT t.rowid,json_extract(t.data,'$.parent') FROM factory_tasks t
             JOIN lineage l ON l.parent=t.id WHERE t.workspace=?1
             ) SELECT n,t.data FROM lineage l JOIN factory_tasks t ON t.rowid=l.n"
        ).map_err(|_|STORAGE)?;
        let mut rows = stmt
            .query(params![ws.id, task.id, version, encoded])
            .map_err(|_| STORAGE)?;
        let mut root = false;
        while let Some(row) = rows.next().map_err(|_| STORAGE)? {
            if row.get::<_, i64>(0).map_err(|_| STORAGE)? <= grant.through {
                return Err(QUEUE.into());
            }
            let data: String = row.get(1).map_err(|_| STORAGE)?;
            let upstream: Task = serde_json::from_str(&data).map_err(|_| STORAGE)?;
            let current = ws.agent(&upstream.agent).map_err(|_| STALE)?;
            if json!(upstream.snapshot) != json!(current) {
                return Err(STALE.into());
            }
            if upstream.parent.is_empty() {
                root = true;
                let label = upstream.history.first().ok_or(STALE)?.text.as_str();
                if !matches!(label, "Board submission" | "Direct run") {
                    let (_, id) = label.split_once(" · ").ok_or(STALE)?;
                    let (dest, trigger) = ws
                        .triggers()
                        .find(|(d, t)| d.enabled() && t.enabled && t.id == id)
                        .ok_or(STALE)?;
                    let same_target = match dest {
                        Destination::Board(b) => b.id == upstream.board,
                        Destination::Agent(a) => {
                            upstream.board.is_empty() && a.id == upstream.agent
                        }
                    };
                    if !same_target
                        || upstream.trigger_revision
                            != Some(crate::runtime::trigger_revision(trigger))
                    {
                        return Err(STALE.into());
                    }
                }
            }
        }
        if !root {
            return Err(QUEUE.into());
        }
        Ok(())
    }
}

pub(super) fn invalidate_changed(path: &Path, base: &Config, config: &Config) -> Result<()> {
    for ws in &base.workspaces {
        let mut locals = ws.agents().filter(|a| needs_grant(a)).peekable();
        if locals.peek().is_none() {
            continue;
        }
        let store = Store::host(path)?;
        for agent in locals {
            let Some(previous) = store.read(&ws.id, &agent.id)? else {
                continue;
            };
            let next = config.workspace(&ws.id).ok().and_then(|new| {
                new.agent(&agent.id)
                    .ok()
                    .filter(|a| needs_grant(a))
                    .map(|a| store.profile(new, a).0)
            });
            if next.as_ref() != Some(&previous.fingerprint)
                || store.profile(ws, agent).0 != previous.fingerprint
            {
                store.revoke(&ws.id, &agent.id)?;
            }
        }
    }
    Ok(())
}

impl Service {
    pub fn agent_grants(&self, workspace: &str) -> Result<Value> {
        self.review_agent_grants(workspace, None)
    }

    pub(super) fn review_agent_grants(
        &self,
        workspace: &str,
        base: Option<&Workspace>,
    ) -> Result<Value> {
        let cfg = self.config()?;
        let ws = cfg.workspace(workspace)?;
        if base.is_some_and(|old| json!(old) != json!(ws)) {
            return Err("The workspace changed. Reopen agent settings to review it.".into());
        }
        Store::host(&self.path)?.list(ws)
    }

    pub fn grant_agent(
        &self,
        workspace: &str,
        agent: &str,
        fingerprint: &str,
        confirm: bool,
    ) -> Result<Value> {
        if !confirm {
            return Err("Confirm model use before granting access.".into());
        }
        // Probe outside the edit lock. Revalidate the exact saved profile inside it.
        let local = is_local(&self.config()?.workspace(workspace)?.agent(agent)?.provider);
        let providers = if local {
            self.model_providers(workspace)?
        } else {
            Value::Null
        };
        let _guard = self.edit_lock()?;
        let cfg = self.config()?;
        let ws = cfg.workspace(workspace)?;
        let store = Store::host(&self.path)?;
        let worker = ws.agent(agent)?;
        validate(ws, worker)?;
        let id = worker.provider.trim_start_matches("factory-");
        super::agent_connection::require(&self.path, workspace, id)?;
        let provider = providers
            .as_array()
            .and_then(|rows| rows.iter().find(|p| p["id"] == id))
            .ok_or("Provider unavailable.")?;
        if provider["available"] != true {
            return Err(provider["detail"]
                .as_str()
                .unwrap_or("Provider unavailable.")
                .into());
        }
        if !provider["models"]
            .as_array()
            .is_some_and(|models| models.iter().any(|m| m == &worker.model))
        {
            return Err("Select a model available on this host.".into());
        }
        if let Some(level) = &worker.reasoning_effort
            && !provider["catalog"].as_array().is_some_and(|models| {
                models.iter().any(|m| {
                    m["id"] == worker.model
                        && m["efforts"]
                            .as_array()
                            .is_some_and(|levels| levels.iter().any(|v| v == level))
                })
            })
        {
            return Err(super::chat_provider::INVALID_EFFORT.into());
        }
        store.grant(ws, agent, fingerprint, confirm)?;
        store.list(ws)
    }

    pub fn revoke_agent(&self, workspace: &str, agent: &str) -> Result<Value> {
        let _guard = self.edit_lock()?;
        let store = Store::host(&self.path)?;
        store.revoke(workspace, agent)?;
        store.list(self.config()?.workspace(workspace)?)
    }
}

// Reject a revision before queueing if it would immediately fail. The worker
// still rechecks the full grant and task lineage when it claims the request.
pub(crate) fn revision_scope(project: &Path, ws: &Workspace, agent: &Agent) -> Result<String> {
    if !needs_grant(agent) {
        return Ok(String::new());
    }
    validate(ws, agent)?;
    let store = Store::host(project)?;
    let grant = store.read(&ws.id, &agent.id)?.ok_or(STALE)?;
    if grant.fingerprint != store.profile(ws, agent).0 {
        return Err(STALE.into());
    }
    Ok(format!("{}:{}:", grant.fingerprint, grant.through))
}

pub fn authorize(project: &Path, task: &Task) -> Result<()> {
    let config = Config::load(project)?;
    Store::host(project)?.check(config.workspace(&task.workspace)?, task)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{BoardProvider, Runtime, SqliteBoard};

    fn fixture() -> (tempfile::TempDir, Store, Config, Runtime, SqliteBoard) {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("factory.yaml");
        let mut cfg = Config::parse(include_bytes!("../../examples/content/factory.yaml")).unwrap();
        let writer = &mut cfg.workspaces[0].factories[1].agents[0];
        writer.provider = "factory-codex".into();
        writer.model = "default".into();
        cfg.validate().unwrap();
        fs::write(&project, serde_yaml_ng::to_string(&cfg).unwrap()).unwrap();
        fs::create_dir(root.path().join(".factory")).unwrap();
        let db = root.path().join(".factory/tasks.sqlite3");
        let board = SqliteBoard::open(&db).unwrap();
        let runtime = Runtime::open(&db).unwrap();
        let store = Store::new(&root.path().join("host"), &project).unwrap();
        (root, store, cfg, runtime, board)
    }

    fn approve_brief(rt: &Runtime) {
        let review = rt
            .tasks()
            .unwrap()
            .into_iter()
            .find(|t| t.status == Status::Review && t.board == "briefs")
            .unwrap();
        assert!(review.agent.is_empty());
        rt.decide(&review.workspace, &review.id, "approve", "", review.version)
            .unwrap();
    }

    #[test]
    fn the_cutoff_only_counts_tasks_already_confirmed_on_disk() {
        use crate::runtime::StorageMode;
        let (_root, store, cfg, rt, _board) = fixture();
        durability::set_mode(
            &mut Connection::open(&store.db).unwrap(),
            StorageMode::Raspberry,
        )
        .unwrap();
        let ws = &cfg.workspaces[0];
        rt.enqueue(ws, &ws.boards[0].id, "UNCONFIRMED", None)
            .unwrap();
        // A checkpoint syncs the log before it copies a change to the main file.
        let confirmed = || {
            fs::read(&store.db)
                .unwrap()
                .windows(11)
                .any(|bytes| bytes == b"UNCONFIRMED")
        };
        assert!(!confirmed());
        let fingerprint = store.profile(ws, ws.agent("writer").unwrap()).0;
        store.grant(ws, "writer", &fingerprint, true).unwrap();
        assert!(confirmed());
    }

    #[test]
    fn t3_modes_use_workspace_connection_without_local_grants() {
        use crate::model::RuntimeMode;
        let (_root, store, mut cfg, _rt, _board) = fixture();
        let ws = &mut cfg.workspaces[0];
        let writer = &mut ws.factories[1].agents[0];
        writer.runtime_mode = RuntimeMode::Auto;
        assert!(ws.validate().is_err());
        let writer = &mut ws.factories[1].agents[0];
        writer.provider = "t3-connect".into();
        writer.outputs.clear();
        ws.validate().unwrap();
        assert_eq!(store.list(ws).unwrap()["agents"], json!([]));
        ws.factories[1].agents[0].runtime_mode = RuntimeMode::FullAccess;
        assert_eq!(store.list(ws).unwrap()["agents"], json!([]));
        ws.factories[1].agents[0].runtime_mode = RuntimeMode::ApprovalRequired;
        assert_eq!(store.list(ws).unwrap()["agents"], json!([]));
        let mut encoded = json!(ws.agent("writer").unwrap());
        assert!(encoded.get("runtimeMode").is_none());
        encoded["runtimeMode"] = json!("not-a-mode");
        assert!(serde_json::from_value::<Agent>(encoded).is_err());
    }

    #[test]
    fn workspace_connections_are_independent_and_reconnect_requires_new_consent() {
        use super::super::agent_connection::Provider;
        let (_root, store, mut cfg, _rt, _board) = fixture();
        let ws = &mut cfg.workspaces[0];
        ws.factories[1].agents[0].provider = "factory-cursor".into();
        let cursor = Provider::Cursor;
        cursor.connect(&store, &ws.id, None).unwrap();
        assert!(cursor.generation(&store, "other").unwrap().is_none());
        assert!(
            Provider::Hermes
                .generation(&store, &ws.id)
                .unwrap()
                .is_none()
        );
        let writer = ws.agent("writer").unwrap();
        let fp = store.profile(ws, writer).0;
        store.grant(ws, "writer", &fp, true).unwrap();
        cursor.connect(&store, &ws.id, None).unwrap();
        cursor.connect(&store, "other", None).unwrap();
        assert_eq!(store.list(ws).unwrap()["agents"][0]["granted"], true);
        cursor.disconnect(&store, &ws.id).unwrap();
        cursor.disconnect(&store, &ws.id).unwrap();
        assert_eq!(store.list(ws).unwrap()["agents"][0]["granted"], false);
        assert!(cursor.generation(&store, "other").unwrap().is_some());
        cursor.connect(&store, &ws.id, None).unwrap();
        assert_eq!(store.list(ws).unwrap()["agents"][0]["granted"], false);
        assert!(store.grant(ws, "writer", &fp, true).is_err());
        store
            .grant(ws, "writer", &store.profile(ws, writer).0, true)
            .unwrap();
        assert_eq!(store.list(ws).unwrap()["agents"][0]["granted"], true);
    }

    #[test]
    fn every_output_needs_review_on_the_saved_route_and_the_bound_task() {
        let (_root, store, cfg, rt, board) = fixture();
        let ws = &cfg.workspaces[0];
        let writer = ws.agent("writer").unwrap();
        let fp = store.profile(ws, writer).0;
        store.grant(ws, "writer", &fp, true).unwrap();
        let mut detached = writer.clone();
        detached.outputs.clear();
        assert!(validate(ws, &detached).is_err());
        detached.outputs = vec!["unknown".into()];
        assert!(validate(ws, &detached).is_err());
        let mut multiple = ws.clone();
        multiple.boards.push(crate::model::Board {
            id: "second".into(),
            name: "Second".into(),
            ..Default::default()
        });
        multiple.factories[1].agents[0]
            .outputs
            .push("second".into());
        let mixed = store
            .profile(&multiple, multiple.agent("writer").unwrap())
            .0;
        assert!(store.grant(&multiple, "writer", &mixed, true).is_err());
        multiple.boards.last_mut().unwrap().review = true;
        validate(&multiple, multiple.agent("writer").unwrap()).unwrap();
        assert_ne!(
            store
                .profile(&multiple, multiple.agent("writer").unwrap())
                .0,
            mixed
        );

        let mut changed = cfg.clone();
        let ungated = &mut changed.workspaces[0];
        ungated
            .boards
            .iter_mut()
            .find(|b| b.id == "recording")
            .unwrap()
            .review = false;
        let listed = store.list(ungated).unwrap();
        assert_ne!(listed["agents"][0]["fingerprint"], fp);
        assert_eq!(listed["agents"][0]["granted"], false);
        rt.run(ungated, "writer", "bound without review", None)
            .unwrap();
        let task = board.claim(&cfg).unwrap().unwrap();
        assert!(task.review_outputs.is_empty());
        assert_eq!(store.check(ws, &task).unwrap_err(), STALE);
    }

    #[test]
    fn permission_requires_saved_profile_and_new_claim() {
        let (root, store, cfg, rt, board) = fixture();
        let ws = &cfg.workspaces[0];
        let fp = store.profile(ws, ws.agent("writer").unwrap()).0;
        rt.run(ws, "writer", "old", None).unwrap();
        assert!(store.grant(ws, "writer", &fp, false).is_err());
        assert!(store.grant(ws, "writer", "stale", true).is_err());
        store.grant(ws, "writer", &fp, true).unwrap();
        let mut old = board.claim(&cfg).unwrap().unwrap();
        assert_eq!(store.check(ws, &old).unwrap_err(), QUEUE);
        old.status = Status::Failed;
        old.version += 1;
        board.settle(old).unwrap();
        rt.enqueue(ws, "briefs", "new", None).unwrap();
        approve_brief(&rt);
        store.grant(ws, "writer", &fp, true).unwrap();
        let task = board.claim(&cfg).unwrap().unwrap();
        store.check(ws, &task).unwrap();
        let restarted =
            Store::new(&root.path().join("host"), &root.path().join("factory.yaml")).unwrap();
        restarted.check(ws, &task).unwrap();
        let mut forged = task.clone();
        forged.input = "unexpected".into();
        assert!(store.check(ws, &forged).is_err());
        let mut altered = task.clone();
        altered.snapshot.as_mut().unwrap().instructions.push('!');
        assert!(store.check(ws, &altered).is_err());
        let mut changed = ws.clone();
        changed.factories[0].agents[0].triggers[0].enabled = true;
        assert!(store.check(&changed, &task).is_err());
        changed = ws.clone();
        let mut trigger = changed.factories[0].agents[0].triggers.remove(0);
        trigger.enabled = true;
        changed.boards[1].triggers.push(trigger);
        changed.validate().unwrap();
        assert!(store.check(&changed, &task).is_err());
        assert_eq!(store.list(&changed).unwrap()["agents"][0]["granted"], false);
        let mut other = ws.clone();
        other.id = "other".into();
        assert_eq!(store.list(&other).unwrap()["agents"][0]["granted"], false);
        store.revoke(&ws.id, "writer").unwrap();
        assert!(store.check(ws, &task).is_err());
        store.grant(ws, "writer", &fp, true).unwrap();
        assert_eq!(store.check(ws, &task).unwrap_err(), QUEUE);
    }

    #[test]
    fn restored_route_does_not_accept_different_upstream_work() {
        let (_root, store, cfg, rt, board) = fixture();
        let ws = &cfg.workspaces[0];
        let fp = store.profile(ws, ws.agent("writer").unwrap()).0;
        store.grant(ws, "writer", &fp, true).unwrap();
        let mut other = cfg.clone();
        other.workspaces[0].factories[0].agents[0]
            .instructions
            .push('!');
        rt.run(&other.workspaces[0], "researcher", "temporary route", None)
            .unwrap();
        let mut parent = board.claim(&other).unwrap().unwrap();
        parent.output = "brief".into();
        parent.status = Status::Completed;
        parent.version += 1;
        board.settle(parent).unwrap();
        approve_brief(&rt);
        let child = board.claim(&cfg).unwrap().unwrap();
        assert_eq!(store.check(ws, &child).unwrap_err(), STALE);
    }

    #[test]
    fn board_event_must_match_the_reviewed_source() {
        let (_root, store, mut cfg, rt, board) = fixture();
        let ws = &mut cfg.workspaces[0];
        let mut t = ws.factories[0].agents[0].triggers.remove(0);
        t.enabled = true;
        ws.boards[1].triggers.push(t);
        let fp = store.profile(ws, ws.agent("writer").unwrap()).0;
        store.grant(ws, "writer", &fp, true).unwrap();
        let mut other = ws.clone();
        other.boards[1].triggers[0].cron = "0 12 * * *".into();
        rt.run_triggered(&other, "weekday", "different schedule", "slot")
            .unwrap();
        approve_brief(&rt);
        let mut task = board.claim(&cfg).unwrap().unwrap();
        assert_eq!(store.check(&cfg.workspaces[0], &task).unwrap_err(), STALE);
        task.status = Status::Failed;
        task.version += 1;
        board.settle(task).unwrap();
        rt.run_triggered(&cfg.workspaces[0], "weekday", "normal schedule", "slot2")
            .unwrap();
        approve_brief(&rt);
        store
            .check(&cfg.workspaces[0], &board.claim(&cfg).unwrap().unwrap())
            .unwrap();
    }

    #[test]
    fn descendants_of_old_requests_cannot_cross_authorization_boundary() {
        let (_root, store, cfg, rt, board) = fixture();
        let ws = &cfg.workspaces[0];
        let fp = store.profile(ws, ws.agent("writer").unwrap()).0;
        rt.run(ws, "researcher", "old", None).unwrap();
        let mut parent = board.claim(&cfg).unwrap().unwrap();
        store.grant(ws, "writer", &fp, true).unwrap();
        parent.output = "brief".into();
        parent.status = Status::Completed;
        parent.version += 1;
        board.settle(parent).unwrap();
        approve_brief(&rt);
        let child = board.claim(&cfg).unwrap().unwrap();
        assert_eq!(store.check(ws, &child).unwrap_err(), QUEUE);
    }

    #[test]
    fn policy_is_private_and_bound_to_project() {
        let (root, store, cfg, _, _) = fixture();
        let ws = &cfg.workspaces[0];
        let fp = store.profile(ws, ws.agent("writer").unwrap()).0;
        store.grant(ws, "writer", &fp, true).unwrap();
        let path = store.file(&ws.id, "writer");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let moved = root.path().join("moved");
        fs::create_dir_all(moved.join(".factory")).unwrap();
        fs::copy(root.path().join("factory.yaml"), moved.join("factory.yaml")).unwrap();
        fs::copy(&store.db, moved.join(".factory/tasks.sqlite3")).unwrap();
        let other = Store::new(&root.path().join("host"), &moved.join("factory.yaml")).unwrap();
        assert_eq!(other.list(ws).unwrap()["agents"][0]["granted"], false);
        fs::write(path, "{}").unwrap();
        assert!(store.list(ws).is_err());
        let mut agent = ws.agent("writer").unwrap().clone();
        agent.enabled = false;
        assert!(validate(ws, &agent).is_err());
        agent.enabled = true;
        agent.model = "".into();
        assert!(validate(ws, &agent).is_err());
        agent.provider = "factory-ollama".into();
        agent.model = "untrusted:cloud".into();
        assert!(validate(ws, &agent).is_err());
        agent.model = "qwen3:8b".into();
        validate(ws, &agent).unwrap();
    }
}
