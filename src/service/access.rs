//! HTTP authorization. Local commands and MCP are trusted like direct file
//! access. Never return the unfiltered result of a merge to a workspace member.
use super::{Action, Config, Decision, Service, Workspace, err};
use crate::{
    auth::{Auth, User},
    model::{Agent, Destination},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
};

pub(super) const FORBIDDEN: &str = "Forbidden: insufficient workspace permissions.";
pub(super) const HOST_ONLY: &str =
    "Forbidden: only the owner can change or run workflows with host commands.";

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Access {
    Viewer,
    Editor,
    Admin,
}

fn role(user: &User, workspace: &str) -> Option<Access> {
    match user.roles.get(workspace)?.as_str() {
        "admin" => Some(Access::Admin),
        "editor" => Some(Access::Editor),
        "viewer" => Some(Access::Viewer),
        _ => None,
    }
}

fn require(user: &User, workspace: &str, minimum: Access) -> Result<(), String> {
    if role(user, workspace) < Some(minimum) {
        return Err(FORBIDDEN.into());
    }
    Ok(())
}

pub(super) fn host_command(agent: &Agent) -> bool {
    // Pre-upgrade task snapshots can still be answered by editors.
    !matches!(agent.provider.as_str(), "mock" | "unconfigured" | "manual")
}

// A hook signature binds the workspace and trigger ID. Also pin the
// destination, enablement and secret variable so edits cannot repurpose it.
fn hooks(ws: &Workspace) -> BTreeMap<&str, Value> {
    ws.triggers()
        .filter(|(_, t)| t.kind != "schedule")
        .map(|(dest, t)| {
            let target = match dest {
                Destination::Agent(a) => json!(["agent", a.id, a.enabled && t.enabled]),
                Destination::Board(b) => json!(["board", b.id]),
            };
            (t.id.as_str(), json!([target, t]))
        })
        .collect()
}

pub(super) fn check_edit(user: &User, old: &Workspace, new: &Workspace) -> Result<(), String> {
    if old.id != new.id {
        return Err(FORBIDDEN.into());
    }
    let mut prior = old.clone();
    if old.name != new.name || old.logo != new.logo {
        require(user, &old.id, Access::Admin)?;
        prior.name.clone_from(&new.name);
        prior.logo.clone_from(&new.logo);
    }
    if super::same_snapshot(json!(prior), json!(new)) {
        return Ok(());
    }
    require(user, &old.id, Access::Editor)?;
    if old.agents().chain(new.agents()).any(host_command) {
        return Err(HOST_ONLY.into());
    }
    if hooks(old) != hooks(new) {
        return Err("Forbidden: only the owner can change signed triggers.".into());
    }
    Ok(())
}

impl Service {
    pub fn auth(&self) -> Result<Auth, String> {
        let mut auth = Auth::open(&self.directory.join("auth.sqlite3"))?;
        auth.mcp_activity = self.mcp_activity.clone();
        Ok(auth)
    }

    pub fn flush_mcp_activity(&self) -> Result<(), String> {
        self.mcp_activity.flush(|| self.auth())
    }

    pub(super) fn edit_lock(&self) -> Result<File, String> {
        let lock = File::options()
            .create(true)
            .write(true)
            .truncate(false)
            .open(self.directory.join("edit.lock"))
            .map_err(err)?;
        lock.lock().map_err(err)?;
        Ok(lock)
    }

    pub(super) fn membership(
        &self,
        workspace: &str,
        f: impl FnOnce(&Auth) -> Result<Value, String>,
    ) -> Result<Value, String> {
        // An invitation must not be created as its workspace is removed.
        let _lock = self.edit_lock()?;
        self.config()?.workspace(workspace)?;
        f(&self.auth()?)
    }

    pub(super) fn check_workspace_ids(&self, base: &Config, config: &Config) -> Result<(), String> {
        if !self
            .directory
            .join("auth.sqlite3")
            .try_exists()
            .map_err(err)?
        {
            return Ok(());
        }
        let before: HashSet<_> = base.workspaces.iter().map(|w| w.id.as_str()).collect();
        let after: HashSet<_> = config.workspaces.iter().map(|w| w.id.as_str()).collect();
        if before != after {
            let auth = self.auth()?;
            for id in before.symmetric_difference(&after) {
                if auth.has_access(id)? {
                    return Err(format!(
                        "Remove members and revoke invitations and MCP keys before changing workspace ID '{id}'."
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn filter_state(user: &User, body: &mut Value) {
        if user.owner {
            return;
        }
        // Host commands and connection catalogs are owner-only even for a
        // workspace admin. Strip the entire hint, including aliases.
        if let Some(state) = body.as_object_mut() {
            state.remove("workspaceProviders");
        }
        let visible = |id: &Value| id.as_str().is_some_and(|s| role(user, s).is_some());
        if let Some(rows) = body["config"]["workspaces"].as_array_mut() {
            rows.retain(|ws| visible(&ws["id"]));
        }
        for key in ["tasks", "schedules"] {
            if let Some(rows) = body[key].as_array_mut() {
                rows.retain(|row| visible(&row["workspace"]));
            }
        }
        if let Some(rows) = body["paused"].as_array_mut() {
            rows.retain(visible);
        }
        if let Some(rows) = body["providers"].as_array_mut() {
            rows.retain(|p| p.as_str() == Some("mock"));
        }
    }

    fn save_visible(&self, user: &User, base: Config, config: Config) -> Result<Value, String> {
        let current = self.config()?;
        let mut merged = current.clone();
        let visible: Vec<_> = merged
            .workspaces
            .iter_mut()
            .filter(|ws| role(user, &ws.id).is_some())
            .collect();
        if !visible
            .iter()
            .any(|ws| role(user, &ws.id) >= Some(Access::Editor))
            || base
                .workspaces
                .iter()
                .any(|ws| role(user, &ws.id).is_none())
            || config.workspaces.len() != visible.len()
            || config.version != current.version
        {
            return Err(FORBIDDEN.into());
        }
        if base.version != current.version
            || !super::same_snapshot(json!(base.workspaces), json!(visible))
        {
            return Err("Factory changed on disk. Reload before saving.".into());
        }
        for (ws, new) in visible.into_iter().zip(&config.workspaces) {
            check_edit(user, ws, new)?;
            ws.clone_from(new);
        }
        // save compares the complete snapshot again inside the file lock,
        // including hidden workspaces that may have changed since this read.
        let mut saved = self.save(current, merged)?;
        Self::filter_state(user, &mut saved);
        Ok(saved)
    }

    pub(super) fn decide(
        &self,
        actor: Option<&User>,
        action: &str,
        d: Decision,
    ) -> Result<Value, String> {
        let _lock = self.edit_lock()?;
        let member = actor.filter(|u| !u.owner);
        if let Some(user) = member {
            require(user, &d.workspace, Access::Editor)?;
        }
        let cfg = self.config()?;
        let ws = cfg.workspace(&d.workspace)?;
        let task = self.runtime.task(&d.workspace, &d.task)?;
        if member.is_some()
            && (ws.agents().any(host_command) || task.snapshot.as_ref().is_some_and(host_command))
        {
            return Err(HOST_ONLY.into());
        }
        // Sessions can outlive an editor role. Recheck it under the same lock
        // as assignment and membership changes, even for unassigned work.
        if !task.assignee.is_empty() || (member.is_some() && self.auth()?.initialized()?) {
            let (user, _) = self.channel_actor(actor, &d.workspace)?;
            if user.role == "viewer" || (!task.assignee.is_empty() && task.assignee != user.id) {
                return Err(
                    "Forbidden: only the assigned editor can decide this task. Release it first."
                        .into(),
                );
            }
        }
        Ok(json!(self.runtime.decide(
            &d.workspace,
            &d.task,
            action,
            &d.text,
            d.version
        )?))
    }

    pub fn execute_as(&self, user: &User, action: Action) -> Result<Value, String> {
        use Action::*;
        match action {
            Profile {
                picture,
                expected_account,
            } => {
                return self.auth()?.profile(
                    &user.id,
                    picture.as_deref(),
                    expected_account.as_deref(),
                );
            }
            Security {
                request,
                password,
                expected_account,
            } => {
                return self.auth()?.security(
                    &user.id,
                    request,
                    password.as_ref(),
                    false,
                    expected_account.as_deref(),
                );
            }
            Messages { .. } | Discussion { .. } => return self.discussion(Some(user), action),
            Channels { workspace } => return self.channels(Some(user), &workspace),
            Pick { .. } | Release { .. } | Assign { .. } => {
                return self.assign_channel(Some(user), action);
            }
            Approve(d) => return self.decide(Some(user), "approve", d),
            Reject(d) => return self.decide(Some(user), "reject", d),
            Changes(d) => return self.decide(Some(user), "changes", d),
            Answer(d) => return self.decide(Some(user), "answer", d),
            Acknowledge(d) => return self.decide(Some(user), "acknowledge", d),
            Retry(d) => return self.decide(Some(user), "retry", d),
            Reviews {
                workspace,
                user: target,
            } => return self.reviews(Some(user), &workspace, target.as_deref()),
            Subscribe {
                workspace,
                board,
                user: target,
            } => return self.subscription(Some(user), &workspace, &board, target.as_deref(), true),
            Unsubscribe {
                workspace,
                board,
                user: target,
            } => {
                return self.subscription(Some(user), &workspace, &board, target.as_deref(), false);
            }
            _ => {}
        }
        if user.owner {
            // HTTP operates on this host. Only local CLI and MCP clients
            // forward over the owner socket.
            if let Listener { request } = action {
                return self.listener(*request);
            }
            if let Update { request } = action {
                return self.update(request);
            }
            if let Chat { workspace, request } = action {
                return self.chat(&workspace, *request, true);
            }
            return self.execute(action);
        }
        match action {
            State => {
                let mut body = self.state()?;
                Self::filter_state(user, &mut body);
                return Ok(body);
            }
            Connection
            | McpAccess { .. }
            | T3 { .. }
            | AgentConnection { .. }
            | AgentGrants { .. }
            | GrantAgent { .. }
            | RevokeAgent { .. }
            | Chat { .. }
            | BoardSync { .. }
            | Update { .. }
            | Storage { .. }
            | Listener { .. }
            | InstallCli { .. }
            | InstallAgent { .. } => {
                return Err(FORBIDDEN.into());
            }
            Design {
                workspace,
                edits,
                revision,
            } => {
                require(user, &workspace, Access::Editor)?;
                return self.design(Some(user), &workspace, edits, revision);
            }
            RemoveAgent {
                workspace,
                factory,
                agent,
                detach_boards,
            } => {
                require(user, &workspace, Access::Editor)?;
                return self.remove_agent(Some(user), &workspace, &factory, &agent, detach_boards);
            }
            Save { base, config } => return self.save_visible(user, base, config),
            Schema | Template { .. } | Validate { .. } | Preview { .. } => {}
            Metrics {
                ref workspace,
                ref request,
            } => {
                let access = if matches!(request, super::metrics::MetricRequest::List) {
                    Access::Viewer
                } else {
                    Access::Editor
                };
                require(user, workspace, access)?
            }
            Doctor { ref workspace } | Simulate { ref workspace, .. } => {
                require(user, workspace, Access::Viewer)?
            }
            Members { ref workspace }
            | Invite { ref workspace, .. }
            | SetRole { ref workspace, .. }
            | RemoveMember { ref workspace, .. }
            | Revoke { ref workspace, .. } => require(user, workspace, Access::Admin)?,
            _ => {
                // Keep the checked workflow stable until the operation has
                // bound its task or committed its decision.
                let (workspace, minimum) = match &action {
                    Pause { workspace } | Resume { workspace } => (workspace, Access::Admin),
                    SendBack(d) => (&d.workspace, Access::Editor),
                    Run { workspace, .. } | Enqueue { workspace, .. } => {
                        (workspace, Access::Editor)
                    }
                    _ => return Err(FORBIDDEN.into()),
                };
                require(user, workspace, minimum)?;
                let _lock = self.edit_lock()?;
                if self
                    .config()?
                    .workspace(workspace)?
                    .agents()
                    .any(host_command)
                {
                    return Err(HOST_ONLY.into());
                }
                return self.execute(action);
            }
        }
        self.execute(action)
    }
}
