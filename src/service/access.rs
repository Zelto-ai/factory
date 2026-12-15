//! HTTP authorization. Local commands and MCP are trusted like direct file
//! access. Never return the unfiltered result of a merge to a workspace member.
use super::{Action, Config, Service, Workspace, err};
use crate::{
    auth::{Auth, User},
    model::{Agent, Destination},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
};

const FORBIDDEN: &str = "Forbidden: insufficient workspace permissions.";
const HOST_ONLY: &str = "Forbidden: only the owner can change or run workflows with host commands.";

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

fn host_command(agent: &Agent) -> bool {
    !matches!(agent.provider.as_str(), "mock" | "manual")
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

fn check_edit(user: &User, old: &Workspace, new: &Workspace) -> Result<(), String> {
    if old.id != new.id {
        return Err(FORBIDDEN.into());
    }
    let mut prior = old.clone();
    if old.name != new.name || old.logo != new.logo {
        require(user, &old.id, Access::Admin)?;
        prior.name.clone_from(&new.name);
        prior.logo.clone_from(&new.logo);
    }
    if json!(prior) == json!(new) {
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
        Auth::open(&self.directory.join("auth.sqlite3"))
    }

    pub(super) fn edit_lock(&self) -> Result<File, String> {
        let lock = File::create(self.directory.join("edit.lock")).map_err(err)?;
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
                        "Remove members and revoke invitations before changing workspace ID '{id}'."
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
            rows.retain(|p| matches!(p.as_str(), Some("mock" | "manual")));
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
        if base.version != current.version || json!(base.workspaces) != json!(visible) {
            return Err("Factory changed on disk. Reload before saving.".into());
        }
        for (ws, new) in visible.into_iter().zip(&config.workspaces) {
            check_edit(user, ws, new)?;
            ws.clone_from(new);
        }
        // save compares the complete snapshot again inside the file lock,
        // including hidden workspaces that may have changed since this read.
        self.save(current, merged)?;
        Ok(json!({"config":config}))
    }

    pub fn execute_as(&self, user: &User, action: Action) -> Result<Value, String> {
        use Action::*;
        if user.owner {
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
            | AgentGrants { .. }
            | GrantAgent { .. }
            | RevokeAgent { .. }
            | Chat { .. }
            | BoardSync { .. }
            | InstallAgent { .. } => {
                return Err(FORBIDDEN.into());
            }
            Save { base, config } => return self.save_visible(user, base, config),
            Schema | Template { .. } | Validate { .. } | Preview { .. } => {}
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
                let (workspace, minimum, decision) = match &action {
                    Pause { workspace } | Resume { workspace } => (workspace, Access::Admin, None),
                    Run { workspace, .. } | Enqueue { workspace, .. } => {
                        (workspace, Access::Editor, None)
                    }
                    Approve(d) | Reject(d) | Retry(d) | Changes(d) | Answer(d) => {
                        (&d.workspace, Access::Editor, Some(d))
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
                // A retry can still reference a removed host provider.
                if let Some(d) = decision
                    && self
                        .runtime
                        .task(workspace, &d.task)?
                        .snapshot
                        .as_ref()
                        .is_some_and(host_command)
                {
                    return Err(HOST_ONLY.into());
                }
                return self.execute(action);
            }
        }
        self.execute(action)
    }
}
