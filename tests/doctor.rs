use factory::service::{Action, Service};
use serde_json::{Value, json};
use std::{fs, process::Command};

fn doctor(workspace: &str) -> Action {
    Action::Doctor {
        workspace: workspace.into(),
    }
}

fn has(report: &Value, level: &str, code: &str, target: &str) -> bool {
    report["checks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["level"] == level && c["code"] == code && c["target"] == target)
}

#[test]
fn checks_enabled_intake_without_touching_storage_or_running_providers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    let config = json!({"version":1, "workspaces":[{"id":"studio", "name":"Studio",
    "boards":[
        {"id":"inbox","name":"Inbox","triggers":[{"id":"urgent","kind":"slack","channel":"C0123","secret_env":"FACTORY_HOOK_CHAT"}]},
        {"id":"ready","name":"Ready","triggers":[{"id":"poll","kind":"schedule","cron":"0 9 * * *"}]},
        {"id":"outbox","name":"Outbox"}],
    "factories":[{"id":"ops","name":"Operations","agents":[
        {"id":"staff","name":"Staff","watches":["inbox"],"enabled":false,"triggers":[
            {"id":"hidden","kind":"webhook","secret_env":"FACTORY_HOOK_HIDDEN"}]},
        {"id":"offline","name":"Offline","provider":"unknown","triggers":[
            {"id":"disabled","kind":"webhook","enabled":false,"secret_env":"FACTORY_HOOK_DISABLED"}]},
        {"id":"online","name":"Online","provider":"custom","watches":["ready"],"triggers":[
            {"id":"new","kind":"webhook","secret_env":"FACTORY_HOOK_NEW"}]}
    ]}]}]});
    fs::write(&path, config.to_string()).unwrap();
    let sessions = dir.path().join("sessions.json");
    fs::write(&sessions, r#"{"custom":["touch","private-command"]}"#).unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_factory"))
        .current_dir(dir.path())
        .env_clear()
        .env("FACTORY_SESSIONS", sessions)
        .env("FACTORY_HOOK_CHAT", "  ")
        .env("FACTORY_HOOK_NEW", "private-secret")
        .args(["doctor", "--json"])
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    assert!(!dir.path().join(".factory").exists());
    assert!(!dir.path().join("private-command").exists());
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["workspace"], "studio");
    assert!(has(&report, "error", "provider_missing", "agent/offline"));
    assert!(has(&report, "warning", "agent_disabled", "agent/staff"));
    assert!(has(&report, "ok", "agent_ready", "agent/online"));
    assert!(has(&report, "warning", "board_unstaffed", "board/inbox"));
    assert!(has(&report, "ok", "board_staffed", "board/ready"));
    assert!(has(
        &report,
        "error",
        "hook_secret_missing",
        "trigger/urgent"
    ));
    assert!(has(&report, "ok", "hook_secret_ready", "trigger/new"));
    for private in [
        "private-command",
        "private-secret",
        "trigger/hidden",
        "trigger/disabled",
        "board/outbox",
    ] {
        assert!(!report.to_string().contains(private));
    }
}

#[tokio::test]
async fn counts_only_selected_workspace_and_leaves_tasks_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    let config = json!({"version":1, "workspaces":[
        {"id":"studio","name":"Studio","boards":[{"id":"drafts","name":"Drafts","review":true}],"factories":[{"id":"ops","name":"Operations","agents":[
            {"id":"draft","name":"Draft","outputs":["drafts"]},
            {"id":"human","name":"Human","provider":"manual"},
            {"id":"fail","name":"Fail","provider":"absent"}]}]},
        {"id":"empty","name":"Empty","boards":[],"factories":[]}
    ]});
    fs::write(&path, config.to_string()).unwrap();
    let app = Service::open(&path).unwrap();
    let mut cfg = app.config().unwrap();
    let human = &mut cfg.workspaces[0].factories[0].agents[1];
    assert_eq!(human.provider, "unconfigured");
    assert!(!human.enabled);
    // Seed historical work from before this provider was retired.
    human.enabled = true;
    human.provider = "manual".into();
    let studio = cfg.workspace("studio").unwrap();
    for agent in ["draft", "human", "fail", "draft"] {
        app.runtime
            .run(studio, agent, "private-input", None)
            .unwrap();
        assert!(app.runtime.tick(&cfg, &Default::default()).await.unwrap());
    }
    app.runtime.set_paused("studio", true).unwrap();
    let before = app.state().unwrap();
    let report = app.execute(doctor("studio")).unwrap();
    assert_eq!(
        report,
        Service::execute_at(&path, doctor("studio")).unwrap()
    );
    assert!(!report.to_string().contains("private-input"));
    assert!(has(&report, "warning", "agent_unconfigured", "agent/human"));
    assert!(report.to_string().contains("2 tasks awaiting review"));
    for code in [
        "workspace_paused",
        "pending_review",
        "pending_answer",
        "failed_tasks",
    ] {
        assert!(has(&report, "warning", code, "workspace/studio"));
    }
    let other = app.execute(doctor("empty")).unwrap();
    assert!(
        other["checks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["level"] == "ok")
    );
    assert!(app.execute(doctor("unknown")).is_err());
    assert_eq!(before, app.state().unwrap());
}
