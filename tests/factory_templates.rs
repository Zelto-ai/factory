#![cfg(unix)]
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
};

#[test]
fn templates_match_across_cli_chat_and_stdio_mcp() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("factory.yaml");
    let original = include_str!("../factory.yaml");
    fs::write(&config, original).unwrap();
    let command = || {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_factory"));
        cmd.env_clear()
            .env("HOME", home.path())
            .env("PATH", home.path())
            .current_dir(home.path());
        cmd
    };
    let cli = |args: &[&str]| {
        let result = command()
            .args(["--json", "-w", "studio"])
            .args(args)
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
    let edits = json!([
        {"op":"save_factory_template","factory":"support","id":"triage","name":"Triage"},
        {"op":"create_from_template","template":"triage","id":"west","name":"West"},
        {"op":"create_from_template","template":"maintenance","id":"web","name":"Web","repository":"org/web","sentry":"org/web"}
    ]);
    let preview = cli(&["design", &edits.to_string()]);
    let expected = &preview["preview"];
    let west = &expected["factories"][2];
    assert_eq!(west["agents"][0]["id"], "west-writer");
    assert_eq!(west["agents"][0]["outputs"], json!(["west-specs"]));
    assert_eq!(west["agents"][0]["enabled"], false);
    assert_eq!(west["layout"]["positions"]["agent:west-writer"]["x"], 360);
    assert_eq!(west["agents"][0]["triggers"].as_array().unwrap().len(), 1);
    assert_eq!(west["agents"][0]["triggers"][0]["id"], "west-morning");
    let message = json!({"answer":"Review Triage, West and Web.","changes":edits});
    let event =
        json!({"type":"item.completed","item":{"type":"agent_message","text":message.to_string()}});
    let exe = home.path().join("codex");
    fs::write(&exe,format!(r#"#!/bin/sh
case "$1" in
  login) echo 'Logged in using ChatGPT' >&2; exit 0 ;;
  debug) echo '{{"models":[]}}'; exit 0 ;;
esac
payload=$(/bin/cat)
case "$payload" in
  *'save_factory_template'*'create_from_template'*'update_factory_template'*'Save Support as Triage'*) ;;
  *) exit 1 ;;
esac
printf '%s\n' '{event}' '{{"type":"turn.completed"}}'
"#)).unwrap();
    fs::set_permissions(exe, fs::Permissions::from_mode(0o700)).unwrap();
    let reply = cli(&[
        "chat",
        "send",
        "Save Support as Triage and use it to create West. Also create Web from project maintenance for org/web with Sentry org/web.",
    ]);
    let thread = reply["thread"]["id"].as_str().unwrap();
    let turn = reply["turns"][0]["id"].as_str().unwrap();
    assert_eq!(reply["turns"][0]["status"], "proposed", "{reply}");
    let review = cli(&["chat", "preview", thread, turn]);
    assert_eq!(&review["preview"], expected);
    assert_eq!(fs::read_to_string(&config).unwrap(), original);
    cli(&[
        "chat",
        "apply",
        thread,
        turn,
        "--revision",
        review["revision"].as_str().unwrap(),
    ]);
    let saved = || json!(factory::model::Config::load(&config).unwrap().workspaces[0]);
    assert_eq!(&saved(), expected);

    fs::write(&config, original).unwrap();
    let mut child = command()
        .arg("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut rpc = |msg: Value| {
        writeln!(stdin, "{msg}").unwrap();
        if msg.get("id").is_none() {
            return Value::Null;
        }
        let mut line = String::new();
        out.read_line(&mut line).unwrap();
        serde_json::from_str::<Value>(&line).unwrap()["result"].clone()
    };
    rpc(
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"fixture","version":"1"}}}),
    );
    rpc(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    let mut args = json!({"workspace":"studio","edits":edits});
    for id in 2..=3 {
        let result = rpc(
            json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"factory_design","arguments":args}}),
        );
        let value = &result["structuredContent"];
        if id == 2 {
            assert_eq!(value["revision"], preview["revision"], "{result}");
            assert_eq!(&value["preview"], expected);
            args["revision"] = preview["revision"].clone();
        } else {
            assert_eq!(value["applied"], true);
        }
    }
    drop(stdin);
    assert!(child.wait().unwrap().success());
    assert_eq!(&saved(), expected);
}
