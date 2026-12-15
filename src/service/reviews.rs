//! A subscription filters the existing task queue. It grants no decision
//! rights and stores neither a copy of the work nor credentials in YAML.
use super::{
    Action, Config, Service,
    access::{FORBIDDEN, HOST_ONLY, host_command},
    err,
};
use crate::{
    auth::{Auth, ChannelMember, User},
    runtime::Status,
};
use serde_json::{Value, json};
use std::collections::HashSet;

impl Service {
    // Resolve current roles after acquiring edit.lock, never from a role
    // captured before a concurrent removal or downgrade. No private contact
    // information is needed to assign a channel task.
    pub(super) fn channel_actor(
        &self,
        actor: Option<&User>,
        workspace: &str,
    ) -> Result<(ChannelMember, Vec<ChannelMember>), String> {
        let (user, mut members) = self.discussion_actor(actor, workspace)?;
        members.retain(|m| matches!(m.role.as_str(), "admin" | "editor" | "owner"));
        Ok((user, members))
    }

    pub(super) fn discussion_actor(
        &self,
        actor: Option<&User>,
        workspace: &str,
    ) -> Result<(ChannelMember, Vec<ChannelMember>), String> {
        let members = self.auth()?.channel_members(workspace)?;
        if actor.is_some_and(|u| u.owner && u.id == "local")
            || (actor.is_none() && members.is_empty())
        {
            let local = ChannelMember {
                id: "local".into(),
                name: "Local operator".into(),
                role: "owner".into(),
                picture: None,
            };
            return Ok((local.clone(), vec![local]));
        }
        let user = members
            .iter()
            .find(|m| match actor {
                Some(u) => m.id == u.id,
                None => m.role == "owner",
            })
            .ok_or(FORBIDDEN)?
            .clone();
        Ok((user, members))
    }

    pub(super) fn channels(&self, actor: Option<&User>, workspace: &str) -> Result<Value, String> {
        let _lock = self.edit_lock()?;
        let (user, members) = self.channel_actor(actor, workspace)?;
        let cfg = self.config()?;
        let ws = cfg.workspace(workspace)?;
        let mut subscriptions = if user.id == "local" {
            vec![]
        } else {
            self.auth()?
                .review_subscriptions(workspace, Some(&user.id), None)?
                .1
        };
        subscriptions.retain(|b| ws.board(b).is_ok());
        let mut available = vec![];
        let mut assigned = vec![];
        let mut others = vec![];
        for task in self.runtime.tasks()? {
            if task.workspace != workspace
                || task.board.is_empty()
                || !matches!(task.status, Status::Answer | Status::Review)
            {
                continue;
            }
            if task.assignee.is_empty() {
                available.push(task)
            } else if task.assignee == user.id {
                assigned.push(task)
            } else {
                others.push(task)
            }
        }
        Ok(
            json!({"workspace":workspace,"user":user.id,"subscriptions":subscriptions,"members":members,"available":available,"assigned":assigned,"others":others}),
        )
    }

    pub(super) fn assign_channel(
        &self,
        actor: Option<&User>,
        action: Action,
    ) -> Result<Value, String> {
        let (workspace, task, version) = match &action {
            Action::Pick {
                workspace,
                task,
                version,
            }
            | Action::Release {
                workspace,
                task,
                version,
            }
            | Action::Assign {
                workspace,
                task,
                version,
                ..
            } => (workspace, task, *version),
            _ => return Err(FORBIDDEN.into()),
        };
        let _lock = self.edit_lock()?;
        let (user, members) = self.channel_actor(actor, workspace)?;
        let admin = matches!(user.role.as_str(), "owner" | "admin");
        if !admin && user.role != "editor" {
            return Err(FORBIDDEN.into());
        }
        let cfg = self.config()?;
        let ws = cfg.workspace(workspace)?;
        let current = self.runtime.task(workspace, task)?;
        let target = match &action {
            Action::Pick { .. } => {
                if !current.assignee.is_empty() {
                    return Err("This task is already assigned. Refresh channels.".into());
                }
                user.id.as_str()
            }
            Action::Release { .. } if admin || current.assignee == user.id => "",
            Action::Assign { user: target, .. }
                if admin && members.iter().any(|m| m.id == *target) =>
            {
                target
            }
            _ => return Err(FORBIDDEN.into()),
        };
        // Never hand host-only work to a member who cannot decide it. Let
        // admins and assignees release stale claims after workflow changes.
        if !target.is_empty()
            && (ws.agents().any(host_command)
                || current.snapshot.as_ref().is_some_and(host_command))
            && (user.role != "owner" || target != user.id)
        {
            return Err(HOST_ONLY.into());
        }
        Ok(json!(
            self.runtime.assign(workspace, task, target, version)?
        ))
    }

    // Under the membership edit lock, release before revoking access. If a
    // write fails, the member still has access and the operation can be retried.
    pub(super) fn release_member_on_downgrade(
        &self,
        auth: &Auth,
        workspace: &str,
        id: &str,
        next: Option<&str>,
    ) -> Result<(), String> {
        let members = auth.channel_members(workspace)?;
        let current = members
            .iter()
            .find(|m| m.id == id && m.role != "owner")
            .ok_or("Workspace member not found.")?;
        if !matches!(
            (current.role.as_str(), next),
            (_, None) | ("admin", Some("editor" | "viewer")) | ("editor", Some("viewer"))
        ) {
            return Ok(());
        }
        for task in self.runtime.tasks()? {
            if task.workspace == workspace
                && task.assignee == id
                && matches!(task.status, Status::Answer | Status::Review)
            {
                self.runtime.assign(workspace, &task.id, "", task.version)?;
            }
        }
        Ok(())
    }

    /// Only trusted local calls pass None for the actor. HTTP supplies the
    /// authenticated account even for the installation owner.
    pub(super) fn reviews(
        &self,
        actor: Option<&User>,
        workspace: &str,
        target: Option<&str>,
    ) -> Result<Value, String> {
        let _lock = self.edit_lock()?;
        let (user, mut subscriptions) =
            self.auth()?
                .review_subscriptions(workspace, actor.map(|u| u.id.as_str()), target)?;
        let config = self.config()?;
        let ws = config.workspace(workspace)?;
        let boards: HashSet<_> = ws.boards.iter().map(|b| b.id.as_str()).collect();
        subscriptions.retain(|b| boards.contains(b.as_str()));
        let mut reviews = Vec::new();
        let mut answers = Vec::new();
        if !subscriptions.is_empty() {
            for task in self.runtime.tasks()? {
                if task.workspace != workspace || subscriptions.binary_search(&task.board).is_err()
                {
                    continue;
                }
                match task.status {
                    // Incoming channel approvals have no assigned agent yet.
                    Status::Review => reviews.push(task),
                    Status::Answer => answers.push(task),
                    _ => {}
                }
            }
        }
        Ok(
            json!({"workspace":workspace, "user":user, "subscriptions":subscriptions,
            "reviews":reviews, "answers":answers}),
        )
    }

    pub(super) fn subscription(
        &self,
        actor: Option<&User>,
        workspace: &str,
        board: &str,
        target: Option<&str>,
        subscribed: bool,
    ) -> Result<Value, String> {
        let _lock = self.edit_lock()?;
        // Resolve membership before reporting whether this channel exists.
        let config = self.config()?;
        let channel = config
            .workspace(workspace)
            .ok()
            .and_then(|ws| ws.boards.iter().find(|b| b.id == board));
        let user = self.auth()?.set_subscription(
            workspace,
            channel.map(|b| b.id.as_str()),
            actor.map(|u| u.id.as_str()),
            target,
            subscribed,
        )?;
        Ok(json!({"workspace":workspace, "board":board, "user":user, "subscribed":subscribed}))
    }

    /// Called under the definition edit lock. A later board reusing a deleted
    /// ID must not inherit subscribers from the former channel.
    pub(super) fn prune_subscriptions(&self, base: &Config, config: &Config) -> Result<(), String> {
        if !self
            .directory
            .join("auth.sqlite3")
            .try_exists()
            .map_err(err)?
        {
            return Ok(());
        }
        fn channels(config: &Config) -> HashSet<(&str, &str)> {
            config
                .workspaces
                .iter()
                .flat_map(|ws| ws.boards.iter().map(|b| (ws.id.as_str(), b.id.as_str())))
                .collect()
        }
        let removed: Vec<_> = channels(base)
            .difference(&channels(config))
            .copied()
            .collect();
        if !removed.is_empty() {
            self.auth()?.remove_subscriptions(&removed)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{auth::Auth, runtime::Task, service::Template};
    use tempfile::{TempDir, tempdir};

    const PASSWORD: &str = "synthetic private test account";

    fn fixture() -> (TempDir, Service) {
        let dir = tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        std::fs::write(&path, Template::Support.definition()).unwrap();
        let service = Service::open(&path).unwrap();
        (dir, service)
    }

    fn owner(auth: &Auth) -> User {
        let token = auth.setup("Owner", "owner@example.org", PASSWORD).unwrap();
        auth.user(&token).unwrap().unwrap()
    }

    fn grant(auth: &Auth, workspace: &str, role: &str) -> User {
        let email = "member@example.org";
        let invite = auth.invite(workspace, email, role).unwrap();
        let token = auth.accept(&invite, "Member", email, PASSWORD).unwrap();
        auth.user(&token).unwrap().unwrap()
    }

    fn incoming(app: &Service) -> Task {
        let cfg = app.config().unwrap();
        app.runtime
            .enqueue(cfg.workspace("studio").unwrap(), "specs", "Draft", None)
            .unwrap()
    }

    fn command(app: &Service, actor: Option<&User>, body: Value) -> Result<Value, String> {
        let action = serde_json::from_value(body).unwrap();
        match actor {
            Some(user) => app.execute_as(user, action),
            None => app.execute(action),
        }
    }

    #[test]
    fn channels_allow_local_use_and_versioned_release_before_owner_decisions() {
        let (_dir, app) = fixture();
        let task = incoming(&app);
        let view = || json!({"action":"channels","workspace":"studio"});
        let act = |action: &str, v: u64| json!({"action":action,"workspace":"studio","task":task.id,"version":v});
        let local = User {
            id: "local".into(),
            name: "Local operator".into(),
            email: String::new(),
            owner: true,
            picture: None,
            roles: Default::default(),
        };
        assert_eq!(command(&app, None, view()).unwrap()["user"], "local");
        let picked = command(&app, Some(&local), act("pick", task.version)).unwrap();
        assert_eq!(picked["assignee"], "local");
        let v = task.version + 1;
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        assert_eq!(command(&app, None, view()).unwrap()["user"], owner.id);
        assert!(
            command(&app, Some(&owner), act("approve", v))
                .unwrap_err()
                .starts_with("Forbidden:")
        );
        assert!(command(&app, None, act("reject", v)).is_err());
        assert!(command(&app, Some(&owner), act("release", task.version)).is_err());
        let released = command(&app, Some(&owner), act("release", v)).unwrap();
        assert!(released.get("assignee").is_none());
        assert!(command(&app, Some(&owner), act("approve", v)).is_err());
        assert_eq!(
            command(&app, None, act("approve", v + 1)).unwrap()["status"],
            "queued"
        );
        assert_eq!(command(&app, None, view()).unwrap()["available"], json!([]));
    }

    #[test]
    fn only_current_editors_can_claim_and_only_admins_can_delegate() {
        let (_dir, app) = fixture();
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        let editor = grant(&auth, "studio", "editor");
        let add = |name: &str, role: &str| {
            let email = format!("{name}@example.org");
            let invite = auth.invite("studio", &email, role).unwrap();
            let token = auth.accept(&invite, name, &email, PASSWORD).unwrap();
            auth.user(&token).unwrap().unwrap()
        };
        let admin = add("Admin", "admin");
        let viewer = add("Viewer", "viewer");
        let task = incoming(&app);
        let call = |actor: &User, action: &str, v: u64, target: Option<&str>| {
            let mut body = json!({"action":action,"workspace":"studio","task":task.id,"version":v});
            if let Some(target) = target {
                body["user"] = json!(target);
            }
            command(&app, Some(actor), body)
        };
        let v = task.version;
        app.subscription(Some(&editor), "studio", "inbox", None, true)
            .unwrap();
        let feed = || app.channels(Some(&editor), "studio").unwrap();
        assert_eq!(feed()["subscriptions"], json!(["inbox"]));
        assert_eq!(feed()["available"][0]["board"], "specs");
        let members = feed()["members"].clone();
        assert_eq!(members.as_array().unwrap().len(), 3);
        assert!(
            members
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m.as_object().unwrap().len() == 2 && m["id"] != viewer.id)
        );
        assert!(app.channels(Some(&editor), "sandbox").is_err());
        assert!(call(&viewer, "pick", v, None).is_err());
        assert!(call(&editor, "assign", v, Some(&owner.id)).is_err());
        assert!(call(&admin, "assign", v, Some(&viewer.id)).is_err());
        assert!(call(&owner, "assign", v, Some("unknown")).is_err());
        assert_eq!(
            call(&editor, "pick", v, None).unwrap()["assignee"],
            editor.id
        );
        assert_eq!(feed()["assigned"][0]["id"], task.id);
        assert_eq!(
            app.channels(Some(&viewer), "studio").unwrap()["others"][0]["id"],
            task.id
        );
        assert!(call(&admin, "pick", v + 1, None).is_err());
        assert!(call(&admin, "approve", v + 1, None).is_err());
        assert!(call(&owner, "reject", v + 1, None).is_err());
        call(&editor, "release", v + 1, None).unwrap();
        call(&admin, "assign", v + 2, Some(&owner.id)).unwrap();
        assert!(call(&editor, "release", v + 3, None).is_err());
        call(&admin, "release", v + 3, None).unwrap();
        call(&owner, "assign", v + 4, Some(&editor.id)).unwrap();
        assert_eq!(
            call(&editor, "approve", v + 5, None).unwrap()["status"],
            "queued"
        );
    }

    #[tokio::test]
    async fn channel_answers_follow_assignments_and_host_protections() {
        let (_dir, app) = fixture();
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        let admin = grant(&auth, "studio", "admin");
        let base = app.config().unwrap();
        let mut config = base.clone();
        config.workspaces[0].factories[0].agents[0].provider = "manual".into();
        // Create already-bound work as it existed before the upgrade.
        assert!(app.save(base.clone(), config.clone()).is_err());
        let ws = config.workspace("studio").unwrap();
        let board = app.runtime.enqueue(ws, "inbox", "Draft", None).unwrap();
        app.runtime.run(ws, "writer", "No channel", None).unwrap();
        for _ in 0..2 {
            app.runtime.tick(&config, &app.sessions).await.unwrap();
        }
        let available = app.channels(Some(&admin), "studio").unwrap()["available"].clone();
        assert_eq!(available.as_array().unwrap().len(), 1);
        assert_eq!(available[0]["id"], board.id);
        assert_eq!(available[0]["status"], "answer");
        let v = available[0]["version"].as_u64().unwrap();
        let pick = |actor: &User, version: u64| {
            command(
                &app,
                Some(actor),
                json!({"action":"pick","workspace":"studio","task":board.id,"version":version}),
            )
        };
        pick(&admin, v).unwrap();
        let answer = |actor: &User, version: u64| {
            command(
                &app,
                Some(actor),
                json!({"action":"answer","workspace":"studio","task":board.id,"version":version,"text":"Updated"}),
            )
        };
        assert!(answer(&owner, v + 1).is_err());
        command(
            &app,
            None,
            json!({"action":"set_role","workspace":"studio","id":admin.id,"role":"editor"}),
        )
        .unwrap();
        let mut host = config.clone();
        host.workspaces[0].factories[0].agents[0].provider = "host".into();
        app.save(base, host).unwrap();
        assert_eq!(pick(&admin, v + 2).unwrap_err(), HOST_ONLY);
        assert_eq!(answer(&admin, v + 2).unwrap_err(), HOST_ONLY);
        pick(&owner, v + 2).unwrap();
        let done = answer(&owner, v + 3).unwrap();
        assert_eq!(done["status"], "completed");
        assert!(done.get("assignee").is_none());
    }

    #[test]
    fn losing_editor_access_releases_assignments_even_for_stale_sessions() {
        let (_dir, app) = fixture();
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        let editor = grant(&auth, "studio", "editor");
        let task = incoming(&app);
        let op = |action: &str, v: u64| json!({"action":action,"workspace":"studio","task":task.id,"version":v});
        let role = |role: &str| {
            command(
                &app,
                Some(&owner),
                json!({"action":"set_role","workspace":"studio","id":editor.id,"role":role}),
            )
            .unwrap()
        };
        let v = task.version;
        command(&app, Some(&editor), op("pick", v)).unwrap();
        role("viewer");
        assert!(command(&app, Some(&editor), op("pick", v + 2)).is_err());
        assert!(command(&app, Some(&editor), op("approve", v + 2)).is_err());
        assert!(
            app.runtime
                .task("studio", &task.id)
                .unwrap()
                .assignee
                .is_empty()
        );
        role("editor");
        command(&app, Some(&editor), op("pick", v + 2)).unwrap();
        command(
            &app,
            None,
            json!({"action":"remove_member","workspace":"studio","id":editor.id}),
        )
        .unwrap();
        assert!(app.channels(Some(&editor), "studio").is_err());
        assert!(command(&app, Some(&editor), op("pick", v + 4)).is_err());
        assert_eq!(
            command(&app, None, op("pick", v + 4)).unwrap()["assignee"],
            owner.id
        );
    }

    #[test]
    fn private_inbox_uses_current_roles_and_removal_cannot_be_undone_by_reinviting() {
        let (_dir, app) = fixture();
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        let member = grant(&auth, "studio", "admin");
        let other = grant(&auth, "sandbox", "viewer");
        let manage = |actor: &User, user: &str, on| {
            app.subscription(Some(actor), "studio", "inbox", Some(user), on)
        };
        manage(&member, &owner.id, true).unwrap();
        manage(&owner, &member.id, true).unwrap();
        manage(&owner, &member.id, true).unwrap();
        assert_eq!(
            auth.members("studio").unwrap()["subscriptions"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(
            app.reviews(Some(&member), "studio", Some(&owner.id))
                .is_err()
        );
        assert!(
            app.reviews(Some(&owner), "studio", Some(&member.id))
                .is_err()
        );
        app.subscription(Some(&other), "sandbox", "inbox", None, true)
            .unwrap();
        for role in ["editor", "viewer"] {
            auth.set_role("studio", &member.id, role).unwrap();
            assert!(manage(&member, &owner.id, false).is_err());
            manage(&member, &member.id, false).unwrap();
            manage(&member, &member.id, true).unwrap();
        }
        auth.remove("studio", &member.id).unwrap();
        assert!(app.reviews(Some(&member), "studio", None).is_err());
        assert!(manage(&member, &member.id, true).is_err());
        assert!(manage(&owner, &member.id, true).is_err());
        assert!(app.reviews(None, "studio", Some(&member.id)).is_err());
        assert_eq!(
            app.reviews(Some(&other), "sandbox", None).unwrap()["subscriptions"],
            json!(["inbox"])
        );
        let restored = grant(&auth, "studio", "viewer");
        assert_eq!(restored.id, member.id);
        assert_eq!(
            app.reviews(Some(&restored), "studio", None).unwrap()["subscriptions"],
            json!([])
        );
        assert_eq!(
            app.reviews(None, "studio", None).unwrap()["subscriptions"],
            json!(["inbox"])
        );
    }

    #[test]
    fn scoped_review_answer_and_incoming_work_survive_restart() {
        let (dir, app) = fixture();
        let auth = app.auth().unwrap();
        let owner = owner(&auth);
        let member = grant(&auth, "studio", "viewer");
        assert!(
            app.subscription(Some(&member), "sandbox", "inbox", None, true)
                .is_err()
        );
        assert!(
            app.subscription(Some(&owner), "sandbox", "inbox", Some(&member.id), true)
                .is_err()
        );
        assert!(
            app.subscription(None, "studio", "missing", None, true)
                .is_err()
        );
        app.subscription(None, "studio", "inbox", Some(&member.id), true)
            .unwrap();
        let db = rusqlite::Connection::open(app.directory.join("tasks.sqlite3")).unwrap();
        for (id, workspace, board, agent, status) in [
            ("draft", "studio", "inbox", "writer", Status::Review),
            ("incoming", "studio", "inbox", "", Status::Review),
            ("manual", "studio", "inbox", "agent", Status::Answer),
            ("complete", "studio", "inbox", "writer", Status::Completed),
            ("other", "sandbox", "inbox", "", Status::Review),
            ("hidden", "studio", "specs", "agent", Status::Answer),
        ] {
            let task = Task {
                id: id.into(),
                workspace: workspace.into(),
                board: board.into(),
                agent: agent.into(),
                status,
                ..Task::default()
            };
            db.execute(
                "INSERT INTO factory_tasks(data) VALUES(?1)",
                [json!(task).to_string()],
            )
            .unwrap();
        }
        drop(db);
        drop(app);
        let app = Service::open(&dir.path().join("factory.yaml")).unwrap();
        let view = app.reviews(Some(&member), "studio", None).unwrap();
        assert_eq!(view, app.reviews(None, "studio", Some(&member.id)).unwrap());
        assert_eq!(view["reviews"].as_array().unwrap().len(), 2);
        assert_eq!(view["reviews"][0]["id"], "incoming");
        assert_eq!(view["reviews"][1]["id"], "draft");
        assert_eq!(view["answers"].as_array().unwrap().len(), 1);
        assert_eq!(view["answers"][0]["id"], "manual");
        let private = app.reviews(None, "studio", None).unwrap();
        assert_eq!(private["user"], owner.id);
        assert_eq!(private["reviews"], json!([]));
        assert_eq!(private["answers"], json!([]));
    }

    #[test]
    fn setup_required_and_reusing_a_board_id_does_not_restore_subscriptions() {
        let (_dir, app) = fixture();
        assert!(app.reviews(None, "studio", None).is_err());
        let owner = owner(&app.auth().unwrap());
        let local = User {
            id: "local".into(),
            ..owner
        };
        assert!(app.reviews(Some(&local), "studio", None).is_err());
        assert!(
            app.subscription(Some(&local), "studio", "inbox", None, true)
                .is_err()
        );
        for ws in ["studio", "sandbox"] {
            app.subscription(None, ws, "inbox", None, true).unwrap();
        }
        let base = app.config().unwrap();
        let mut changed = base.clone();
        changed
            .workspaces
            .iter_mut()
            .find(|ws| ws.id == "sandbox")
            .unwrap()
            .boards
            .clear();
        app.save(base.clone(), changed.clone()).unwrap();
        app.save(changed, base).unwrap();
        assert_eq!(
            app.reviews(None, "sandbox", None).unwrap()["subscriptions"],
            json!([])
        );
        assert_eq!(
            app.reviews(None, "studio", None).unwrap()["subscriptions"],
            json!(["inbox"])
        );
    }
}
