use factory::{
    auth::User,
    service::{Action, Service, Template},
};
use serde_json::{Value, json};
use std::{fs, process::Command};

fn project() -> (tempfile::TempDir, Service) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    fs::write(&path, Template::Support.definition()).unwrap();
    let service = Service::open(&path).unwrap();
    (dir, service)
}

fn member(role: &str) -> User {
    User {
        id: "member".into(),
        name: "Member".into(),
        email: "member@example.org".into(),
        owner: false,
        roles: [("studio".into(), role.into())].into(),
    }
}

fn call(app: &Service, user: &User, body: Value) -> Result<Value, String> {
    app.execute_as(user, serde_json::from_value(body).unwrap())
}

fn denied(result: Result<Value, String>) {
    let error = result.unwrap_err();
    assert!(error.starts_with("Forbidden:"), "{error}");
}

#[test]
fn state_and_actions_are_scoped_to_current_membership() {
    let (_dir, mut app) = project();
    app.sessions
        .insert("private-alias".into(), vec!["unused".into()]);
    let config = app.config().unwrap();
    for id in ["sandbox", "studio"] {
        app.runtime
            .enqueue(config.workspace(id).unwrap(), "inbox", id, None)
            .unwrap();
        app.runtime.set_paused(id, true).unwrap();
    }
    let viewer = member("viewer");
    let state = app.execute_as(&viewer, Action::State).unwrap();
    assert_eq!(state["config"]["workspaces"].as_array().unwrap().len(), 1);
    assert_eq!(state["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(state["paused"], json!(["studio"]));
    assert_eq!(state["providers"], json!(["mock", "manual"]));
    assert!(!state.to_string().contains("sandbox"));
    let mut former = viewer.clone();
    former.roles.clear();
    let empty = app.execute_as(&former, Action::State).unwrap();
    assert_eq!(empty["config"]["workspaces"], json!([]));
    for key in ["tasks", "paused", "schedules"] {
        assert_eq!(empty[key], json!([]));
    }
    call(
        &app,
        &viewer,
        json!({"action":"doctor","workspace":"studio"}),
    )
    .unwrap();
    for body in [
        json!({"action":"doctor","workspace":"sandbox"}),
        json!({"action":"members","workspace":"studio"}),
        json!({"action":"resume","workspace":"studio"}),
        json!({"action":"run","workspace":"studio","agent":"writer","input":"x"}),
        json!({"action":"save","base":state["config"],"config":state["config"]}),
    ] {
        denied(call(&app, &viewer, body));
    }
    // A valid session can outlive the user's final workspace grant. Neither
    // the project defaults nor a caller-provided base can restore that grant.
    for body in [
        json!({"action":"save","base":empty["config"],"config":state["config"]}),
        json!({"action":"save","base":config,"config":config}),
        json!({"action":"simulate","workspace":"studio","agent":"writer","input":"x"}),
        json!({"action":"doctor","workspace":"studio"}),
        json!({"action":"members","workspace":"studio"}),
        json!({"action":"invite","workspace":"studio","email":"guest@example.org","role":"admin"}),
        json!({"action":"resume","workspace":"studio"}),
        json!({"action":"enqueue","workspace":"studio","board":"inbox","input":"x"}),
        json!({"action":"retry","workspace":"studio","task":"missing","version":1}),
    ] {
        denied(call(&app, &former, body));
    }
    assert_eq!(app.runtime.tasks().unwrap().len(), 2);
    assert_eq!(app.runtime.paused().unwrap().len(), 2);
    let mut owner = viewer;
    owner.owner = true;
    assert_eq!(
        app.execute_as(&owner, Action::State).unwrap()["config"],
        json!(config)
    );
}

#[test]
fn saves_merge_hidden_changes_without_permitting_workspace_or_hook_edits() {
    let (_dir, app) = project();
    let editor = member("editor");
    let base = app.execute_as(&editor, Action::State).unwrap()["config"].clone();
    let save = |who: &User, cfg: &Value| {
        call(&app, who, json!({"action":"save","base":base,"config":cfg}))
    };
    let mut change = base.clone();
    change["workspaces"][0]["logo"] = json!("gate");
    denied(save(&editor, &change));
    change["workspaces"][0]["id"] = json!("sandbox");
    denied(save(&member("admin"), &change));
    denied(save(&member("admin"), &json!(app.config().unwrap())));
    for (key, value) in [("secret_env", "FACTORY_HOOK_OTHER"), ("id", "different")] {
        let mut changed = base.clone();
        changed["workspaces"][0]["factories"][0]["agents"][0]["triggers"][1][key] = json!(value);
        denied(save(&member("admin"), &changed));
    }
    let mut current = app.config().unwrap();
    current.workspaces[1].name = "Independent project".into();
    app.execute(Action::Save {
        base: app.config().unwrap(),
        config: current,
    })
    .unwrap();
    let mut edited = base.clone();
    edited["workspaces"][0]["factories"][0]["agents"][0]["instructions"] = json!("New draft");
    let reply = save(&editor, &edited).unwrap();
    assert_eq!(reply["config"], edited);
    assert_eq!(
        app.config().unwrap().workspaces[1].name,
        "Independent project"
    );
    assert!(
        save(&editor, &edited)
            .unwrap_err()
            .contains("changed on disk")
    );
}

#[tokio::test]
async fn editors_can_run_and_review_but_only_the_owner_controls_host_commands() {
    let (_dir, app) = project();
    let admin = member("admin");
    let editor = member("editor");
    let run = json!({"action":"run","workspace":"studio","agent":"writer","input":"draft"});
    let task = call(&app, &editor, run.clone()).unwrap();
    let config = app.config().unwrap();
    app.runtime.tick(&config, &app.sessions).await.unwrap();
    let review = app
        .runtime
        .tasks()
        .unwrap()
        .into_iter()
        .find(|review| review.parent == task["id"] && review.board == "specs")
        .unwrap();
    assert!(review.agent.is_empty());
    let approve =
        json!({"action":"approve","workspace":"studio","task":review.id,"version":review.version});
    denied(call(&app, &member("viewer"), approve.clone()));
    call(&app, &editor, approve).unwrap();
    let base = app.execute_as(&admin, Action::State).unwrap()["config"].clone();
    let mut privileged = base.clone();
    privileged["workspaces"][0]["factories"][0]["agents"][0]["provider"] = json!("host");
    denied(call(
        &app,
        &admin,
        json!({"action":"save","base":base,"config":privileged}),
    ));

    let mut custom = config.clone();
    custom.workspaces[0].factories[0].agents[0].provider = "host".into();
    app.execute(Action::Save {
        base: config.clone(),
        config: custom.clone(),
    })
    .unwrap();
    denied(call(&app, &admin, run));
    denied(call(
        &app,
        &admin,
        json!({"action":"enqueue","workspace":"studio","board":"inbox","input":"job"}),
    ));
    let mut settings = privileged.clone();
    settings["workspaces"][0]["name"] = json!("Renamed");
    call(
        &app,
        &admin,
        json!({"action":"save","base":privileged,"config":settings}),
    )
    .unwrap();
    let mut changed = settings.clone();
    changed["workspaces"][0]["factories"][0]["agents"][0]["instructions"] = json!("Changed");
    denied(call(
        &app,
        &admin,
        json!({"action":"save","base":settings,"config":changed}),
    ));

    // A failed task still binds its original provider after a config change.
    let original = app
        .runtime
        .run(&custom.workspaces[0], "writer", "draft", None)
        .unwrap();
    while app
        .runtime
        .tick(&custom, &Default::default())
        .await
        .unwrap()
    {}
    app.execute(Action::Save {
        base: app.config().unwrap(),
        config,
    })
    .unwrap();
    let failed = app.runtime.task("studio", &original.id).unwrap();
    denied(call(
        &app,
        &editor,
        json!({"action":"retry","workspace":"studio","task":failed.id,"version":failed.version}),
    ));
}

#[test]
fn membership_actions_update_access_and_prevent_reusing_an_active_workspace_id() {
    let (dir, app) = project();
    let auth = app.auth().unwrap();
    let password = "test-only passphrase";
    auth.setup("Owner", "owner@example.org", password).unwrap();
    let admin = member("admin");
    let email = "reader@example.org";
    let invite = json!({"action":"invite","workspace":"studio","email":email,"role":"viewer"});
    denied(call(&app, &member("editor"), invite.clone()));
    denied(call(
        &app,
        &admin,
        json!({"action":"members","workspace":"sandbox"}),
    ));
    let token = call(&app, &admin, invite.clone()).unwrap()["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let roster = call(
        &app,
        &admin,
        json!({"action":"members","workspace":"studio"}),
    )
    .unwrap();
    assert!(!roster.to_string().contains(&token));
    let output = Command::new(env!("CARGO_BIN_EXE_factory"))
        .current_dir(dir.path())
        .env_clear()
        .args(["members", "-w", "studio"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(text.contains("Owner <owner@example.org>"));
    assert!(text.contains("Pending invitations (1)"));
    assert!(text.contains(roster["invites"][0]["id"].as_str().unwrap()));
    assert!(text.contains("expires") && text.contains("UTC") && !text.contains(&token));
    let remove = || {
        let base = app.config().unwrap();
        let mut config = base.clone();
        config.workspaces.remove(0);
        app.execute(Action::Save { base, config })
    };
    assert!(remove().is_err());
    call(
        &app,
        &admin,
        json!({"action":"revoke","workspace":"studio","id":roster["invites"][0]["id"]}),
    )
    .unwrap();
    let token = call(&app, &admin, invite).unwrap();
    let session = auth
        .accept(token["token"].as_str().unwrap(), "Reader", email, password)
        .unwrap();
    let reader = || auth.user(&session).unwrap().unwrap();
    assert!(remove().is_err());
    let id = reader().id;
    let output = Command::new(env!("CARGO_BIN_EXE_factory"))
        .current_dir(dir.path())
        .env_clear()
        .args([
            "-w", "studio", "set-role", &id, "--role", "editor", "--json",
        ])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(reader().roles["studio"], "editor");
    call(
        &app,
        &admin,
        json!({"action":"remove_member","workspace":"studio","id":id}),
    )
    .unwrap();
    assert!(reader().roles.is_empty());
    remove().unwrap();
}
