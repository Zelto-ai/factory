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
        picture: None,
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
    assert_eq!(state["providers"], json!(["mock"]));
    assert!(state.get("workspaceProviders").is_none());
    for role in ["editor", "admin"] {
        let scoped = app.execute_as(&member(role), Action::State).unwrap();
        assert!(scoped.get("workspaceProviders").is_none());
        assert!(!scoped.to_string().contains("private-alias"));
    }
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
fn provider_presence_changes_invalidate_owner_state() {
    use factory::service::StateRead;
    let (_dir, mut app) = project();
    let StateRead::Fresh {
        revision: Some(tag),
        ..
    } = app.conditional_state(0, |_| false).unwrap()
    else {
        panic!("expected a state validator")
    };
    app.sessions.insert("custom".into(), vec!["unused".into()]);
    let StateRead::Fresh { body, .. } = app.conditional_state(0, |next| next == tag).unwrap()
    else {
        panic!("new provider returned a stale state")
    };
    assert!(
        body["workspaceProviders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["provider"] == "custom")
    );
}

#[test]
fn owner_discovers_saved_workspace_providers_without_probing_or_exposing_secrets() {
    use sha2::{Digest, Sha256};
    use std::{io::Write, process::Stdio};
    let (dir, app) = project();
    let home = dir.path();
    let key = |workspace: &str| {
        hex::encode(Sha256::digest(
            json!([app.config_path(), workspace]).to_string(),
        ))
    };
    let t3 = home.join(".config/zelto-factory/t3");
    let named = t3.join(format!("{}.connections", key("studio")));
    fs::create_dir_all(&named).unwrap();
    fs::write(t3.join(format!("{}.json", key("studio"))), "invalid").unwrap();
    let record = named.join(format!("{}.json", hex::encode("private-name")));
    fs::write(&record, json!({"token":"private-token","expires":i64::MAX,"url":"private-url","environments":[{"id":"private-environment"}]}).to_string()).unwrap();
    fs::write(
        t3.join(format!("{}.json", key("sandbox"))),
        r#"{"token":"private-token","expires":1}"#,
    )
    .unwrap();
    let sessions = home.join("sessions.json");
    fs::write(
        &sessions,
        r#"{"custom":["private-command"],"t3":["legacy"]}"#,
    )
    .unwrap();
    let state = || {
        let mut child = Command::new(env!("CARGO_BIN_EXE_factory"))
            .current_dir(home)
            .env_clear()
            .env("HOME", home)
            .env("FACTORY_SESSIONS", &sessions)
            .args(["--json", "command"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(br#"{"action":"state"}"#)
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{output:?}");
        let body: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert!(!body.to_string().contains("private-"));
        body
    };
    let current = state();
    assert_eq!(current["providers"], json!(["mock", "custom", "t3"]));
    assert_eq!(
        current["workspaceProviders"],
        json!([
            {"workspace":"studio","provider":"t3-connect","connected":true},
            {"workspace":"studio","provider":"custom","connected":true},
            {"workspace":"sandbox","provider":"t3-connect","connected":false},
            {"workspace":"sandbox","provider":"custom","connected":true}
        ])
    );
    fs::remove_file(record).unwrap();
    assert_eq!(state()["workspaceProviders"][0]["connected"], false);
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

#[test]
fn editor_receives_saved_avatars_without_hidden_workspaces() {
    let (_dir, app) = project();
    let editor = member("editor");
    let base = app.execute_as(&editor, Action::State).unwrap()["config"].clone();
    let mut changed = base.clone();
    changed["workspaces"][0]["factories"][0]["agents"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new-agent","name":"New agent"}));
    let saved = call(
        &app,
        &editor,
        json!({"action":"save","base":base,"config":changed}),
    )
    .unwrap();
    assert_eq!(
        saved["config"],
        app.execute_as(&editor, Action::State).unwrap()["config"]
    );
    assert_eq!(saved["config"]["workspaces"].as_array().unwrap().len(), 1);
    assert!(saved["config"]["workspaces"][0]["factories"][0]["layout"]["agentAvatars"]["new-agent"]["icon"].is_string());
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
fn imported_t3_modes_need_owner_authorization() {
    let (_dir, app) = project();
    let admin = member("admin");
    let base = app.execute_as(&admin, Action::State).unwrap()["config"].clone();
    let mut config = base.clone();
    let worker = &mut config["workspaces"][0]["factories"][0]["agents"][0];
    assert!(worker.get("runtimeMode").is_none());
    worker["provider"] = json!("t3-connect");
    worker["runtimeMode"] = json!("full-access");
    denied(call(
        &app,
        &admin,
        json!({"action":"save","base":base,"config":config}),
    ));
    denied(call(
        &app,
        &admin,
        json!({"action":"grant_agent","workspace":"studio","agent":"writer","fingerprint":"abc","confirm":true}),
    ));
    denied(call(
        &app,
        &admin,
        json!({"action":"agent_grants","workspace":"studio"}),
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

#[test]
fn personal_pictures_follow_live_memberships_and_leave_no_message_copy() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (dir, app) = project();
    let auth = app.auth().unwrap();
    let password = "A test passphrase for profiles";
    let owner = auth
        .user(&auth.setup("Owner", "owner@example.org", password).unwrap())
        .unwrap()
        .unwrap();
    let joined = |workspace: &str, email: &str, role: &str| {
        let invite = auth.invite(workspace, email, role).unwrap();
        let token = auth.accept(&invite, "Member", email, password).unwrap();
        auth.user(&token).unwrap().unwrap()
    };
    let editor = joined("studio", "editor@example.org", "editor");
    let reader = joined("studio", "reader@example.org", "viewer");
    let stranger = joined("other", "stranger@example.org", "viewer");
    let png = include_bytes!("../ui/public/assets/app-blue-32.png");
    let inline = |data: &[u8]| format!("data:image/png;base64,{}", STANDARD.encode(data));
    let mut original = png.to_vec();
    original.extend_from_slice(b"not for other members");
    let upload = |user: &User, picture: &str| {
        call(&app, user, json!({"action":"profile","picture":picture}))
    };
    let get = |user: &User| call(&app, user, json!({"action":"profile"})).unwrap();
    assert!(
        serde_json::from_value::<Action>(json!({"action":"profile","id":editor.id,"picture":""}))
            .is_err()
    );
    assert!(
        call(
            &app,
            &reader,
            json!({"action":"profile","picture":inline(png),"expected_account":editor.id})
        )
        .is_err()
    );
    assert!(get(&reader)["picture"].is_null());
    assert!(get(&editor)["picture"].is_null());
    assert!(upload(&reader, &inline(png)).is_ok());
    assert!(get(&owner)["picture"].is_null());
    assert!(upload(&editor, &inline(&original)).is_ok());
    let profile = get(&editor);
    let revision = profile["picture"].as_str().unwrap();
    let bytes = auth
        .picture(&reader.id, "studio", &editor.id, revision)
        .unwrap()
        .unwrap();
    assert!(bytes.starts_with(b"\x89PNG"));
    assert!(!bytes.windows(21).any(|s| s == b"not for other members"));
    assert_eq!(profile["image"], inline(&bytes));
    assert!(
        auth.picture(&stranger.id, "studio", &editor.id, revision)
            .unwrap()
            .is_none()
    );
    assert!(
        auth.picture(&owner.id, "other", &editor.id, revision)
            .unwrap()
            .is_none()
    );
    assert!(
        auth.picture(&editor.id, "-", &editor.id, revision)
            .unwrap()
            .is_some()
    );
    for invalid in [
        "gate".into(),
        "/private/path".into(),
        "https://example.org/me.png".into(),
        "data:image/svg+xml;base64,PHN2Zy8+".into(),
        inline(&png[..36]),
        inline(&vec![0; 96 * 1024 + 1]),
        inline(include_bytes!("../ui/public/assets/app-blue.png")),
    ] {
        assert!(upload(&editor, &invalid).is_err());
    }
    assert_eq!(get(&editor)["picture"], revision);
    let message=call(&app,&editor,json!({"action":"discussion","workspace":"studio","request":{"operation":"post","board":"inbox","text":"Hello"}})).unwrap();
    assert_eq!(message["message"]["picture"], revision);
    let messages = || {
        call(
            &app,
            &reader,
            json!({"action":"messages","workspace":"studio","board":"inbox"}),
        )
        .unwrap()["messages"]
            .clone()
    };
    assert_eq!(messages()[0]["picture"], revision);
    let next = upload(&editor, &inline(png)).unwrap();
    let replacement = next["picture"].as_str().unwrap();
    assert_ne!(revision, replacement);
    assert!(
        auth.picture(&reader.id, "studio", &editor.id, revision)
            .unwrap()
            .is_none()
    );
    assert_eq!(messages()[0]["picture"], replacement);
    assert_eq!(
        Service::open(&dir.path().join("factory.yaml"))
            .unwrap()
            .execute_as(
                &editor,
                Action::Profile {
                    picture: None,
                    expected_account: None
                }
            )
            .unwrap()["picture"],
        replacement
    );
    assert!(!app.state().unwrap().to_string().contains(replacement));
    auth.remove("studio", &editor.id).unwrap();
    assert!(messages()[0].get("picture").is_none());
    assert!(
        auth.picture(&reader.id, "studio", &editor.id, replacement)
            .unwrap()
            .is_none()
    );
    assert!(
        auth.picture(
            &editor.id,
            "studio",
            &reader.id,
            get(&reader)["picture"].as_str().unwrap()
        )
        .unwrap()
        .is_none()
    );
    assert_eq!(get(&editor)["picture"], replacement);
    assert!(upload(&editor, "").unwrap()["picture"].is_null());
    assert!(get(&editor).get("image").is_none());
    assert!(
        auth.picture(&editor.id, "-", &editor.id, replacement)
            .unwrap()
            .is_none()
    );
}

#[test]
fn only_project_owners_can_issue_remote_mcp_keys() {
    let (_dir, app) = project();
    for role in ["admin", "editor", "viewer"] {
        denied(call(
            &app,
            &member(role),
            json!({"action":"mcp_access","workspace":"studio","request":{"operation":"create","write":true}}),
        ));
        denied(call(
            &app,
            &member(role),
            json!({"action":"mcp_access","workspace":"studio","request":{"operation":"create_full_control"}}),
        ));
        denied(call(
            &app,
            &member(role),
            json!({"action":"mcp_access","workspace":"studio","request":{"operation":"create_grok_bot","origin":"https://example.org","permission":"full"}}),
        ));
    }
}

#[test]
fn host_cli_installation_is_owner_only_and_never_accepts_an_install_command() {
    let (_dir, app) = project();
    for client in ["codex", "claude"] {
        denied(call(
            &app,
            &member("admin"),
            json!({"action":"install_cli","client":client}),
        ));
    }
    for invalid in [
        json!({"action":"install_cli","client":"t3"}),
        json!({"action":"install_cli","client":"codex","command":"something"}),
        json!({"action":"install_cli","client":"claude","url":"https://example.org"}),
    ] {
        assert!(serde_json::from_value::<Action>(invalid).is_err());
    }
}

#[test]
fn storage_mode_is_owner_only_and_validated() {
    let (_dir, app) = project();
    let set = json!({"action":"storage","request":{"operation":"mode","mode":"raspberry"}});
    for role in ["admin", "editor", "viewer"] {
        denied(call(&app, &member(role), set.clone()));
        denied(call(
            &app,
            &member(role),
            json!({"action":"storage","request":{"operation":"status"}}),
        ));
    }
    for invalid in [
        json!({"action":"storage","request":{"operation":"mode","mode":"off"}}),
        json!({"action":"storage","request":{"operation":"mode"}}),
        json!({"action":"storage","workspace":"studio","request":{"operation":"status"}}),
    ] {
        assert!(serde_json::from_value::<Action>(invalid).is_err());
    }
}

#[tokio::test]
async fn metric_permissions_and_live_expansion_follow_the_workspace() {
    let (_dir, app) = project();
    let editor = member("editor");
    let viewer = member("viewer");
    let read = json!({"action":"metrics","workspace":"studio","request":{"operation":"list"}});
    let write = json!({"action":"metrics","workspace":"studio","request":{"operation":"record","id":"new-pages","key":"initial","value":7}});
    denied(call(&app, &viewer, write.clone()));
    let mut other = read.clone();
    other["workspace"] = json!("other");
    denied(call(&app, &editor, other));
    call(&app, &editor, write).unwrap();
    assert_eq!(
        call(&app, &viewer, read).unwrap()["metrics"][0]["value"],
        7.0
    );
    let mut config = app.config().unwrap();
    let ws = &mut config.workspaces[0];
    ws.factories[0].agents[0].instructions = "Pages: {{ metrics.new-pages }}. {{input}}".into();
    let input = "Check {{metrics.new-pages}} URLs";
    let task = app.runtime.run(ws, "writer", input, None).unwrap();
    call(&app,&editor,json!({"action":"metrics","workspace":"studio","request":{"operation":"increment","id":"new-pages","value":2,"key":"two-more"}})).unwrap();
    let ws = &config.workspaces[0];
    let preview = factory::service::metric_prompt::simulate(
        app.config_path(),
        "studio",
        &ws.factories[0].agents[0],
        input,
    )
    .unwrap();
    assert_eq!(preview, "Pages: 9. Check 9 URLs");
    app.runtime.tick(&config, &app.sessions).await.unwrap();
    let done = app.runtime.task("studio", &task.id).unwrap();
    assert_eq!(done.output, preview);
    assert_eq!(done.input, input);
    assert!(call(&app,&viewer,json!({"action":"simulate","workspace":"studio","agent":"writer","input":"{{metrics.not-recorded}}"})).unwrap_err().contains("not-recorded"));
}
