//! All operator actions enter here, including those issued over stdio.
mod access;
pub mod agent_connection;
pub mod agent_install;
mod avatars;
pub mod board_sync;
pub mod chat;
mod chat_actions;
mod chat_context;
mod chat_control;
mod chat_plan;
pub(crate) mod chat_provider;
pub mod cli_install;
mod design;
pub mod discussion;
mod doctor;
pub mod grants;
pub mod listener;
pub mod listener_ipc;
pub mod metric_prompt;
pub mod metrics;
mod removal;
mod reviews;
pub mod storage;
pub mod t3;
pub mod update;
pub use crate::runtime::TaskSource;
use crate::{
    engine::Sessions,
    model::{Config, MAX_BYTES, Workspace},
    runtime::Runtime,
    session, triggers,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

/// Locate the signed app's resources from the running executable, never from
/// a workspace definition or the current directory.
fn mac_bundle() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let exe = update::executable().ok()?;
    let contents = exe.parent()?.parent()?;
    (exe.ends_with("Contents/Helpers/factory") && contents.parent()?.extension()? == "app")
        .then(|| contents.to_owned())
}

#[derive(
    Debug, Clone, Copy, clap::ValueEnum, serde::Deserialize, serde::Serialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionOperation {
    Status,
    Connect,
    Refresh,
    Disconnect,
}

/// Built-in starter projects. Only the first workspace is imported into an
/// existing project. Initialization keeps the entire original YAML file.
#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Template {
    Support,
    Content,
}

impl Template {
    pub fn definition(self) -> &'static [u8] {
        match self {
            Self::Support => include_bytes!("../examples/support/factory.yaml"),
            Self::Content => include_bytes!("../examples/content/factory.yaml"),
        }
    }

    pub fn workspace(self) -> Result<Workspace, String> {
        // Config::validate requires at least one workspace.
        Ok(Config::parse(self.definition())?.workspaces.remove(0))
    }

    fn report(self) -> Result<Value, String> {
        Ok(json!({"workspace": self.workspace()?}))
    }
}

#[derive(Deserialize, JsonSchema, Debug)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    State,
    Connection,
    McpAccess {
        workspace: String,
        request: crate::auth::McpAccess,
    },
    /// Read your picture, set an inline PNG, or send an empty string to remove it.
    Profile {
        picture: Option<String>,
        /// Fail if the authenticated account changed since opening the editor.
        expected_account: Option<String>,
    },
    /// Manage your own passkeys and authenticator app.
    Security {
        #[serde(default)]
        request: crate::auth::SecurityRequest,
        /// Your current password, needed to add or remove a way to sign in.
        #[schemars(skip)]
        password: Option<crate::auth::Password>,
        /// Fail if the authenticated account changed since opening the editor.
        expected_account: Option<String>,
    },
    Metrics {
        workspace: String,
        request: metrics::MetricRequest,
    },
    Channels {
        workspace: String,
    },
    Messages {
        workspace: String,
        board: String,
        thread: Option<i64>,
        before: Option<i64>,
        limit: Option<u16>,
        search: Option<String>,
        pinned: Option<bool>,
        following: Option<bool>,
        label: Option<String>,
    },
    Discussion {
        workspace: String,
        request: Box<discussion::Request>,
    },
    Pick {
        workspace: String,
        task: String,
        version: u64,
    },
    Release {
        workspace: String,
        task: String,
        version: u64,
    },
    Assign {
        workspace: String,
        task: String,
        version: u64,
        user: String,
    },
    Reviews {
        workspace: String,
        user: Option<String>,
    },
    Subscribe {
        workspace: String,
        board: String,
        user: Option<String>,
    },
    Unsubscribe {
        workspace: String,
        board: String,
        user: Option<String>,
    },
    AgentConnection {
        workspace: String,
        provider: agent_connection::Provider,
        #[schemars(skip)]
        api_key: Option<agent_connection::PiKey>,
        operation: ConnectionOperation,
    },
    T3 {
        workspace: String,
        operation: t3::Operation,
        connection: Option<String>,
        url: Option<String>,
    },
    AgentGrants {
        workspace: String,
        base: Option<Box<Workspace>>,
    },
    GrantAgent {
        workspace: String,
        agent: String,
        fingerprint: String,
        confirm: bool,
    },
    RevokeAgent {
        workspace: String,
        agent: String,
    },
    Chat {
        workspace: String,
        request: Box<chat::Request>,
    },
    Listener {
        request: Box<listener::Request>,
    },
    BoardSync {
        request: Box<board_sync::Request>,
    },
    /// Check for a signed Factory release or install it on the running server.
    Update {
        request: update::Request,
    },
    /// Read or choose how soon task changes are confirmed on this host's disk.
    Storage {
        request: storage::Request,
    },
    InstallCli {
        client: cli_install::Cli,
    },
    InstallAgent {
        client: agent_install::Client,
        #[serde(default)]
        write: bool,
    },
    Template {
        template: Template,
    },
    Members {
        workspace: String,
    },
    Invite {
        workspace: String,
        email: String,
        role: String,
    },
    Revoke {
        workspace: String,
        id: String,
    },
    SetRole {
        workspace: String,
        id: String,
        role: String,
    },
    RemoveMember {
        workspace: String,
        id: String,
    },
    Doctor {
        workspace: String,
    },
    Schema,
    Validate {
        config: Config,
    },
    Design {
        workspace: String,
        /// Omit edits to discover the operation schema. Supply an ordered array to preview.
        #[serde(default)]
        edits: Vec<Value>,
        /// Supply the exact revision returned by preview to commit the same edits.
        revision: Option<String>,
    },
    RemoveAgent {
        workspace: String,
        factory: String,
        agent: String,
        #[serde(default)]
        detach_boards: bool,
    },
    Save {
        base: Config,
        config: Config,
    },
    Enqueue {
        workspace: String,
        board: String,
        input: String,
        key: Option<String>,
        source: Option<TaskSource>,
    },
    Run {
        workspace: String,
        agent: String,
        input: String,
        key: Option<String>,
        source: Option<TaskSource>,
    },
    Simulate {
        workspace: String,
        agent: String,
        input: String,
    },
    Preview {
        cron: String,
        timezone: String,
    },
    Pause {
        workspace: String,
    },
    Resume {
        workspace: String,
    },
    Approve(Decision),
    Reject(Decision),
    Retry(Decision),
    Acknowledge(Decision),
    SendBack(Decision),
    Changes(Decision),
    Answer(Decision),
}

#[derive(Deserialize, JsonSchema, Debug)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    pub workspace: String,
    pub task: String,
    pub version: u64,
    #[serde(default)]
    pub text: String,
}

pub enum StateRead {
    Unchanged(String),
    Fresh {
        body: Value,
        revision: Option<String>,
    },
}

pub struct Service {
    pub updates: update::Updater,
    pub listeners: std::sync::Arc<listener::Registry>,
    pub runtime: Runtime,
    pub sessions: Sessions,
    path: PathBuf,
    directory: PathBuf,
    // Polling needs the workspace IDs even if no tasks or YAML changed.
    poll_config: std::sync::Mutex<Option<PollConfig>>,
    mcp_activity: std::sync::Arc<crate::auth::McpActivity>,
}

struct PollConfig {
    digest: [u8; 32],
    config: std::sync::Arc<Config>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Private state lives beside the definition, outside Git.
fn data_directory(config: &Path) -> Result<PathBuf, String> {
    let mut directory = config.with_file_name(".factory");
    if config.file_name() != Some("factory.yaml".as_ref()) {
        directory.push(config.file_name().ok_or("Invalid project path.")?);
    }
    Ok(directory)
}

// JavaScript serializes -340.0 as -340. Keep the optimistic save snapshot
// stable across YAML and browser round trips without rounding coordinates.
fn same_snapshot(mut left: Value, mut right: Value) -> bool {
    fn normalize(value: &mut Value) {
        match value {
            Value::Object(map) => map.values_mut().for_each(normalize),
            Value::Array(items) => items.iter_mut().for_each(normalize),
            Value::Number(number) if number.is_f64() => {
                if let Some(n) = number.as_f64()
                    && n.fract() == 0.0
                    && n.abs() < 9_007_199_254_740_992.0
                {
                    *number = (n as i64).into();
                }
            }
            _ => {}
        }
    }
    if left == right {
        return true;
    }
    normalize(&mut left);
    normalize(&mut right);
    left == right
}

impl Service {
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::open_mode(path, false)
    }

    /// A one-shot check must also work in a freshly cloned, read-only project.
    pub fn execute_at(path: &Path, action: Action) -> Result<Value, String> {
        if let Action::Template { template } = action {
            return template.report();
        }
        if let Action::Listener { request } = action {
            return listener_ipc::forward(path, &request);
        }
        if let Action::Update { request } = action {
            return update::request(path, request);
        }
        if let Action::BoardSync { request } = action {
            return Self::open(path)?.board_sync_once(*request);
        }
        Self::open_mode(path, matches!(action, Action::Doctor { .. }))?.execute(action)
    }

    fn open_mode(path: &Path, inspect: bool) -> Result<Self, String> {
        Config::load(path)?;
        let path = path.canonicalize().map_err(err)?;
        let directory = data_directory(&path)?;
        let db = directory.join("tasks.sqlite3");
        let runtime = if inspect {
            Runtime::inspect(&db)?
        } else {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(&directory).map_err(err)?;
            Runtime::open(db)?
        };
        let sessions = session::load().map_err(err)?;
        if sessions.keys().any(|s| grants::is_local(s)) {
            return Err("A session name conflicts with a reserved Factory model provider.".into());
        }
        if sessions.contains_key("mock") {
            return Err("The session name 'mock' is reserved.".into());
        }
        Ok(Self {
            updates: Default::default(),
            listeners: Default::default(),
            runtime: runtime.for_project(path.clone()),
            sessions,
            path,
            directory,
            poll_config: Default::default(),
            mcp_activity: Default::default(),
        })
    }
    pub fn config_path(&self) -> &Path {
        &self.path
    }
    pub fn config(&self) -> Result<Config, String> {
        Config::load(&self.path)
    }

    fn save(&self, base: Config, config: Config) -> Result<Value, String> {
        self.save_checked(base, config, None)
    }

    fn save_checked(
        &self,
        base: Config,
        mut config: Config,
        proposal: Option<&str>,
    ) -> Result<Value, String> {
        config.validate()?;
        avatars::assign_new(&base, &mut config);
        let data = serde_yaml_ng::to_string(&config).map_err(err)?;
        if data.len() > MAX_BYTES {
            return Err("Factory definition exceeds 4 MiB.".into());
        }
        // Serialize read / compare / rename across server and CLI processes.
        let _lock = self.edit_lock()?;
        let current = fs::read(&self.path).map_err(err)?;
        if !same_snapshot(json!(Config::parse(&current)?), json!(base)) {
            return Err("Factory changed on disk. Reload before saving.".into());
        }
        self.check_workspace_ids(&base, &config)?;
        // Keep a single task writer lock through the rename, even for a multi-workspace save.
        let mut queue = None;
        for old in &base.workspaces {
            let Ok(next) = config.workspace(&old.id) else {
                continue;
            };
            let remaining: std::collections::HashSet<_> =
                next.agents().map(|a| a.id.as_str()).collect();
            if proposal != Some(old.id.as_str())
                && old.agents().all(|a| remaining.contains(a.id.as_str()))
            {
                continue;
            }
            let db = match &queue {
                Some(db) => db,
                None => queue.insert(self.lock_task_queue()?),
            };
            Self::check_queued_work(db, old, next)?;
        }
        // Preserve stale-base and queued-work checks even for repeated saves.
        if current == data.as_bytes() {
            return Ok(json!({"config":config}));
        }
        let mut file = tempfile::NamedTempFile::new_in(self.path.parent().unwrap()).map_err(err)?;
        file.write_all(data.as_bytes()).map_err(err)?;
        file.as_file()
            .set_permissions(fs::metadata(&self.path).map_err(err)?.permissions())
            .map_err(err)?;
        file.as_file().sync_all().map_err(err)?;
        // Never let undo or restoring an earlier route resurrect access to a host model.
        grants::invalidate_changed(&self.path, &base, &config)?;
        self.prune_subscriptions(&base, &config)?;
        self.archive_reused_channels(&base, &config)?;
        file.persist(&self.path).map_err(err)?;
        Ok(json!({"config":config}))
    }

    pub fn state(&self) -> Result<Value, String> {
        let config = self.config()?;
        self.snapshot(&config, now(), self.workspace_providers(&config))
    }

    /// A repeat poll can skip YAML parsing and task history entirely. Use the
    /// exact same file bytes and clock tick for the validator and the body.
    pub fn conditional_state(
        &self,
        current: i64,
        matches: impl FnOnce(&str) -> bool,
    ) -> Result<StateRead, String> {
        let definition = fs::read(&self.path).map_err(err)?;
        let digest: [u8; 32] = Sha256::digest(&definition).into();
        let config = {
            let mut cache = self.poll_config.lock().map_err(err)?;
            if let Some(last) = cache.as_ref().filter(|last| last.digest == digest) {
                last.config.clone()
            } else {
                let config = std::sync::Arc::new(Config::parse(&definition)?);
                *cache = Some(PollConfig {
                    digest,
                    config: config.clone(),
                });
                config
            }
        };
        let workspace_providers = self.workspace_providers(&config);
        let before = self.runtime.revision()?;
        let mut revision = before.as_ref().map(|version| {
            let mut hash = Sha256::new();
            hash.update(version.as_bytes());
            hash.update([0]);
            // Five-field schedules can advance even when nobody writes.
            hash.update(current.div_euclid(60).to_be_bytes());
            hash.update(digest);
            hash.update(workspace_providers.to_string());
            hex::encode(hash.finalize())
        });
        if let Some(tag) = revision.as_ref()
            && matches(tag)
        {
            return Ok(StateRead::Unchanged(tag.clone()));
        }
        let body = self.snapshot(&config, current, workspace_providers)?;
        // An update during the read may span multiple SQLite queries. The
        // client can display that snapshot but must revalidate from scratch.
        if before.is_some() && self.runtime.revision()? != before {
            revision = None;
        }
        Ok(StateRead::Fresh { body, revision })
    }

    fn providers(&self) -> Vec<&str> {
        let mut providers = vec!["mock"];
        providers.extend(self.sessions.keys().map(String::as_str));
        providers
    }

    // Read only saved connections. Never run host commands or contact a
    // provider during polling. Live model discovery is a separate request.
    fn workspace_providers(&self, config: &Config) -> Value {
        let mut rows = vec![];
        for ws in &config.workspaces {
            let mut add = |provider: &str, connected: bool| {
                rows.push(json!({"workspace":ws.id,"provider":provider,"connected":connected}));
            };
            add("t3-connect", t3::connected(&self.path, &ws.id));
            for id in self.connected_agents(&ws.id) {
                add(&format!("factory-{id}"), true);
            }
            for id in self.sessions.keys() {
                if !matches!(
                    id.as_str(),
                    "mock" | "manual" | "unconfigured" | "t3" | "t3-connect"
                ) {
                    add(id, true);
                }
            }
        }
        Value::Array(rows)
    }

    fn snapshot(
        &self,
        cfg: &Config,
        current: i64,
        workspace_providers: Value,
    ) -> Result<Value, String> {
        let mut schedules = vec![];
        let providers = self.providers();
        for ws in &cfg.workspaces {
            for (_, t) in ws.triggers().filter(|(_, t)| t.kind == "schedule") {
                let times = triggers::preview(&t.cron, &t.timezone, current, 1)?;
                schedules.push(json!({"workspace":ws.id,"trigger":t.id,"next":times[0]}));
            }
        }
        let mut tasks = self.runtime.tasks()?;
        tasks.retain(|task| cfg.workspace(&task.workspace).is_ok());
        let mut paused = self.runtime.paused()?;
        paused.retain(|id| cfg.workspace(id).is_ok());
        let mut body = json!({"config":cfg,"providers":providers,"schedules":schedules,"tasks":tasks,"paused":paused,"version":update::VERSION});
        body["workspaceProviders"] = workspace_providers;
        for (row, task) in body["tasks"].as_array_mut().unwrap().iter_mut().zip(&tasks) {
            if let Some(target) = t3::thread_target(&self.path, task) {
                row["t3Thread"] = target;
            }
        }
        Ok(body)
    }

    /// Unlike workspace operations, account changes have no default local
    /// identity. The process already has filesystem authority, so its password
    /// names the account and no authenticator code is needed.
    fn local_account(&self) -> Result<(crate::auth::Auth, String), String> {
        let missing = "Set FACTORY_EMAIL and FACTORY_PASSWORD for the signed-in account.";
        let email = std::env::var("FACTORY_EMAIL").map_err(|_| missing)?;
        let password = std::env::var("FACTORY_PASSWORD").map_err(|_| missing)?;
        let auth = self.auth()?;
        let id = auth.authenticate(&email, &password)?;
        Ok((auth, id))
    }

    pub fn execute(&self, action: Action) -> Result<Value, String> {
        use Action::*;
        match action {
            Profile {
                picture,
                expected_account,
            } => {
                let (auth, id) = self.local_account()?;
                auth.profile(&id, picture.as_deref(), expected_account.as_deref())
            }
            Security {
                request,
                password: _,
                expected_account,
            } => {
                let (auth, id) = self.local_account()?;
                auth.security(&id, request, None, true, expected_account.as_deref())
            }
            Messages { .. } | Discussion { .. } => self.discussion(None, action),
            Metrics { workspace, request } => {
                self.config()?.workspace(&workspace)?;
                metrics::execute(&self.path, &workspace, request)
            }
            Channels { workspace } => self.channels(None, &workspace),
            Pick { .. } | Release { .. } | Assign { .. } => self.assign_channel(None, action),
            Reviews {
                workspace,
                user: target,
            } => self.reviews(None, &workspace, target.as_deref()),
            Subscribe {
                workspace,
                board,
                user: target,
            } => self.subscription(None, &workspace, &board, target.as_deref(), true),
            Unsubscribe {
                workspace,
                board,
                user: target,
            } => self.subscription(None, &workspace, &board, target.as_deref(), false),
            State => self.state(),
            InstallCli { client } => client.install(),
            InstallAgent { client, write } => self.install_agent(client, write),
            Listener { request } => self.forward_listener(&request),
            BoardSync { request } => self.board_sync(*request),
            Update { request } => update::request(&self.path, request),
            Storage { request } => self.storage(request),
            Chat { workspace, request } => self.chat(&workspace, *request, false),
            AgentConnection {
                workspace,
                provider,
                operation,
                api_key,
            } => self.agent_connection(&workspace, provider, operation, api_key),
            T3 {
                workspace,
                operation,
                connection,
                url,
            } => {
                self.config()?.workspace(&workspace)?;
                t3::manage(&self.path, &workspace, operation, url, connection)
            }
            AgentGrants { workspace, base } => {
                self.review_agent_grants(&workspace, base.as_deref())
            }
            GrantAgent {
                workspace,
                agent,
                fingerprint,
                confirm,
            } => self.grant_agent(&workspace, &agent, &fingerprint, confirm),
            RevokeAgent { workspace, agent } => self.revoke_agent(&workspace, &agent),
            McpAccess { workspace, request } => {
                self.membership(&workspace, |auth| auth.mcp_access(&workspace, request))
            }
            Connection => {
                // Keep a symlink, which can outlive the version behind it.
                let executable = std::env::current_exe()
                    .ok()
                    .filter(|path| path.is_file())
                    .map_or_else(update::executable, Ok)?;
                let safe_path = |p: &Path| {
                    p.to_str()
                        .filter(|s| !s.chars().any(char::is_control))
                        .map(str::to_owned)
                        .ok_or("Agent setup requires UTF-8 paths without control characters.")
                };
                let config = safe_path(&self.path)?;
                let digest = format!("{:x}", Sha256::digest(config.as_bytes()));
                let name = format!("factory-{}", &digest[..10]);
                Ok(json!({"mcpServers": { (name): {
                    "command": safe_path(&executable)?,
                    "args": ["mcp", "--config", config, "--read-only"]
                }}}))
            }
            Template { template } => template.report(),
            Members { workspace } => self.membership(&workspace, |auth| auth.members(&workspace)),
            Invite {
                workspace,
                email,
                role,
            } => self.membership(&workspace, |auth| {
                let token = auth.invite(&workspace, &email, &role)?;
                Ok(json!({"token":token}))
            }),
            Revoke { workspace, id } => self.membership(&workspace, |auth| {
                auth.revoke(&workspace, &id)?;
                Ok(json!({"ok":true}))
            }),
            SetRole {
                workspace,
                id,
                role,
            } => self.membership(&workspace, |auth| {
                self.release_member_on_downgrade(auth, &workspace, &id, Some(&role))?;
                auth.set_role(&workspace, &id, &role)?;
                Ok(json!({"ok":true}))
            }),
            RemoveMember { workspace, id } => self.membership(&workspace, |auth| {
                self.release_member_on_downgrade(auth, &workspace, &id, None)?;
                auth.remove(&workspace, &id)?;
                Ok(json!({"ok":true}))
            }),
            Doctor { workspace } => self.doctor(self.config()?.workspace(&workspace)?),
            Schema => Ok(json!(schemars::schema_for!(Config))),
            Validate { config } => {
                config.validate()?;
                Ok(json!({"valid":true}))
            }
            Design {
                workspace,
                edits,
                revision,
            } => self.design(None, &workspace, edits, revision),
            RemoveAgent {
                workspace,
                factory,
                agent,
                detach_boards,
            } => self.remove_agent(None, &workspace, &factory, &agent, detach_boards),
            Save { base, config } => self.save(base, config),
            Preview { cron, timezone } => {
                Ok(json!({"times":triggers::preview(&cron,&timezone,now(),5)?}))
            }
            Simulate {
                workspace,
                agent,
                input,
            } => Ok(
                json!({"output":metric_prompt::simulate(&self.path, &workspace, self.config()?.workspace(&workspace)?.agent(&agent)?,&input)?}),
            ),
            Enqueue {
                workspace,
                board,
                input,
                key,
                source,
            } => {
                let cfg = self.config()?;
                let key = request_key("board", &board, key)?;
                Ok(json!(self.runtime.enqueue_from(
                    cfg.workspace(&workspace)?,
                    &board,
                    &input,
                    key.as_deref(),
                    source.as_ref()
                )?))
            }
            Run {
                workspace,
                agent,
                input,
                key,
                source,
            } => {
                let cfg = self.config()?;
                let key = request_key("agent", &agent, key)?;
                Ok(json!(self.runtime.run_from(
                    cfg.workspace(&workspace)?,
                    &agent,
                    &input,
                    key.as_deref(),
                    source.as_ref()
                )?))
            }
            Pause { workspace } => self.pause(&workspace, true),
            Resume { workspace } => self.pause(&workspace, false),
            Approve(d) => self.decide(None, "approve", d),
            Reject(d) => self.decide(None, "reject", d),
            Changes(d) => self.decide(None, "changes", d),
            Answer(d) => self.decide(None, "answer", d),
            SendBack(d) => Ok(json!(self.runtime.send_back(
                self.config()?.workspace(&d.workspace)?,
                &d.task,
                d.version,
                &d.text
            )?)),
            Acknowledge(d) => self.decide(None, "acknowledge", d),
            Retry(d) => self.decide(None, "retry", d),
        }
    }
    fn pause(&self, id: &str, paused: bool) -> Result<Value, String> {
        self.config()?.workspace(id)?;
        self.runtime.set_paused(id, paused)?;
        Ok(json!({"paused":paused}))
    }
    pub fn schedule(&self, cfg: &Config, at: i64) -> Result<(), String> {
        let paused = self.runtime.paused()?;
        for ws in &cfg.workspaces {
            if paused.contains(&ws.id) {
                continue;
            }
            for (_, t) in ws.triggers().filter(|(dest, _)| dest.enabled()) {
                if let Some(slot) = triggers::due(t, at) {
                    let input = if t.task.is_empty() {
                        "Scheduled run"
                    } else {
                        &t.task
                    };
                    self.runtime
                        .run_triggered(ws, &t.id, input, &slot.to_string())?;
                }
            }
        }
        Ok(())
    }
}

fn request_key(kind: &str, id: &str, key: Option<String>) -> Result<Option<String>, String> {
    match key {
        Some(k) if k.trim().is_empty() || k.len() > 512 => {
            Err("Request keys must contain 1 to 512 bytes.".into())
        }
        Some(k) => Ok(Some(format!("request:{kind}:{id}:{k}"))),
        None => Ok(None),
    }
}
