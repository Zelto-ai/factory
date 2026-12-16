//! A mock chat worker and the CLI must preview the same canvas before either can apply.
#![cfg(unix)]
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, process::Command};

#[test]
fn canvas_chat_and_cli_produce_the_same_reviewed_layout() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("factory.yaml");
    let original = include_str!("../factory.yaml");
    fs::write(&config, original).unwrap();
    let cli = |args: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_factory"))
            .args(["--json", "-w", "studio"])
            .args(args)
            .env_clear()
            .env("HOME", home.path())
            .env("PATH", home.path())
            .current_dir(home.path())
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{} {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    let changes = json!([
        {"op":"add_metric","factory":"support","id":"pages","label":"Pages","agent":"writer","widgetId":"a"},
        {"op":"add_metric","factory":"support","id":"posts","label":"Posts","widgetId":"b"},
        {"op":"add_metric","factory":"support","id":"leads","label":"Leads","widgetId":"c"},
        {"op":"add_metric","factory":"support","id":"clicks","label":"Clicks","widgetId":"d"},
        {"op":"set_metric_group","factory":"support","groupId":"scorecard","widgets":["d","a","b","c"]},
        {"op":"move_node","factory":"support","target":"board:resolved","x":50,"y":-50},
        {"op":"set_annotation","kind":"note","factory":"support","id":"start","text":"Review priority"},
        {"op":"add_comment","factory":"support","id":"asked","created":1760000000,"target":"annotation:start","text":"Any blockers?"}
    ]);
    let expected = cli(&["design", &changes.to_string()]);
    let message = json!({"answer":"Please review the updated canvas.","changes":changes});
    let event =
        json!({"type":"item.completed","item":{"type":"agent_message","text":message.to_string()}});
    let exe = home.path().join("codex");
    fs::write(
        &exe,
        format!(
            r#"#!/bin/sh
case "$1" in
  login) echo 'Logged in using ChatGPT' >&2; exit 0 ;;
  debug) echo '{{"models":[]}}'; exit 0 ;;
esac
payload=$(/bin/cat)
case "$payload" in
  *'set_metric_group'*'set_annotation'*'add_comment'*'Review priority'*'Any blockers?'*'one card'*) ;;
  *) exit 1 ;;
esac
printf '%s\n' '{event}' '{{"type":"turn.completed"}}'
"#
        ),
    )
    .unwrap();
    fs::set_permissions(exe, fs::Permissions::from_mode(0o700)).unwrap();
    let reply = cli(&[
        "chat",
        "send",
        "In Support move Resolved to (50, -50), change the note to Review priority and pin Any blockers? to it. Put Clicks, Pages, Posts and Leads in one card, with Spec writer reporting Pages.",
    ]);
    let thread = reply["thread"]["id"].as_str().unwrap();
    let turn = reply["turns"][0]["id"].as_str().unwrap();
    assert_eq!(reply["turns"][0]["status"], "proposed", "{reply}");
    let review = cli(&["chat", "preview", thread, turn]);
    assert_eq!(review["preview"], expected["preview"]);
    let widgets = review["preview"]["factories"][0]["layout"]["annotations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["groupId"] == "scorecard")
        .map(|i| i["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(widgets, ["d", "a", "b", "c"]);
    assert_eq!(fs::read_to_string(&config).unwrap(), original);
    cli(&[
        "chat",
        "apply",
        thread,
        turn,
        "--revision",
        review["revision"].as_str().unwrap(),
    ]);
    let saved = factory::model::Config::load(&config).unwrap();
    assert_eq!(json!(saved.workspaces[0]), expected["preview"]);
}

#[test]
fn moving_a_metric_accepts_browser_numbers_and_still_rejects_stale_saves() {
    use factory::service::{Action, Service};
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("factory.yaml");
    let mut definition: Value = serde_yaml_ng::from_str(include_str!("../factory.yaml")).unwrap();
    let layout = &mut definition["workspaces"][0]["factories"][0]["layout"];
    *layout = json!({"annotations":[{"type":"metric","id":"clicks","metric":"clicks","label":"Clicks","display":"counter","x":-340.0,"y":270.0}],"opaque":[0.125,9007199254740993_u64]});
    fs::write(&config, serde_yaml_ng::to_string(&definition).unwrap()).unwrap();
    let widget = &mut definition["workspaces"][0]["factories"][0]["layout"]["annotations"][0];
    widget["x"] = json!(-340);
    widget["y"] = json!(270);
    let mut moved = definition.clone();
    moved["workspaces"][0]["factories"][0]["layout"]["annotations"][0]["x"] = json!(133.5);
    let save = || -> Action {
        serde_json::from_value(json!({"action":"save","base":definition,"config":moved})).unwrap()
    };
    let service = Service::open(&config).unwrap();
    service.execute(save()).unwrap();
    assert!(
        service
            .execute(save())
            .unwrap_err()
            .contains("changed on disk")
    );
    let state = service.execute(Action::State).unwrap();
    assert_eq!(
        state["config"]["workspaces"][0]["factories"][0]["layout"],
        moved["workspaces"][0]["factories"][0]["layout"]
    );
}
