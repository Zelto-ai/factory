use factory::{model::Config, service::Service};
use serde_json::{Value, json};
use std::{fs, process::Command};

fn sandbox() -> (tempfile::TempDir, Service) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    fs::write(&path, include_str!("../factory.yaml")).unwrap();
    let app = Service::open(&path).unwrap();
    (dir, app)
}
fn dispatch(app: &Service, body: Value) -> Result<Value, String> {
    app.execute(serde_json::from_value(body).unwrap())
}

#[test]
fn save_rejects_lost_updates_and_preserves_layout() {
    let (_dir, app) = sandbox();
    let base = app.state().unwrap()["config"].clone();
    let mut next = base.clone();
    next["workspaces"][0]["factories"][0]["layout"]["zoom"] = json!(0.75);
    let body = json!({"action":"save","base":base,"config":next});
    assert_eq!(dispatch(&app, body.clone()).unwrap()["config"], next);
    assert!(
        dispatch(&app, body)
            .unwrap_err()
            .contains("changed on disk")
    );
    assert_eq!(app.state().unwrap()["config"], next);
}

#[tokio::test]
async fn approval_across_restarts_and_stale_decisions() {
    let (dir, app) = sandbox();
    let submit = json!({"action":"enqueue","workspace":"studio","board":"inbox","input":"CSV exports are blank","key":"one"});
    let task = dispatch(&app, submit.clone()).unwrap();
    let cfg = app.config().unwrap();
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let review = dispatch(&app, submit).unwrap();
    assert_eq!(task["id"], review["id"]);
    assert_eq!(review["status"], "review");
    drop(app);
    let app = Service::open(&dir.path().join("factory.yaml")).unwrap();
    let decision = json!({"action":"approve","workspace":"studio","task":task["id"],"version":review["version"],"text":"Approved edit"});
    let mut feedback = decision.clone();
    feedback["action"] = json!("changes");
    feedback["text"] = json!("Add a test");
    dispatch(&app, feedback).unwrap();
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    assert!(dispatch(&app, decision.clone()).is_err());
    let tasks = app.state().unwrap()["tasks"].clone();
    assert_eq!(tasks.as_array().unwrap().len(), 1);
    assert!(tasks[0]["output"].as_str().unwrap().contains("Add a test"));
    let mut fresh = decision;
    fresh["version"] = tasks[0]["version"].clone();
    dispatch(&app, fresh).unwrap();
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let tasks = app.state().unwrap()["tasks"].clone();
    assert_eq!(tasks[0]["board"], "resolved");
    assert_eq!(tasks[1]["input"], "Approved edit");
    assert_eq!(tasks[1]["parent"], task["id"]);
    assert_eq!(tasks[0]["parent"], tasks[1]["id"]);
}

#[test]
fn schedule_is_deduplicated_on_restart_and_pause_skips_ticks() {
    let (dir, app) = sandbox();
    let mut cfg: Config = app.config().unwrap();
    let a = &mut cfg.workspaces[0].factories[0].agents[0];
    a.watches.clear();
    a.triggers[0].enabled = true;
    a.triggers[0].cron = "* * * * *".into();
    app.schedule(&cfg, 1800000000).unwrap();
    drop(app);
    let app = Service::open(&dir.path().join("factory.yaml")).unwrap();
    app.schedule(&cfg, 1800000059).unwrap();
    dispatch(&app, json!({"action":"pause","workspace":"studio"})).unwrap();
    app.schedule(&cfg, 1800000060).unwrap();
    assert_eq!(app.runtime.tasks().unwrap().len(), 1);
    dispatch(&app, json!({"action":"resume","workspace":"studio"})).unwrap();
    app.schedule(&cfg, 1800000120).unwrap();
    let tasks = app.runtime.tasks().unwrap();
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0].agent, "writer");
    assert_eq!(tasks[0].input, "Review overnight support requests");
}

#[test]
fn cli_json_is_scriptable_and_init_does_not_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        let out = Command::new(env!("CARGO_BIN_EXE_factory"))
            .current_dir(dir.path())
            .env_remove("FACTORY_CONFIG")
            .env_remove("FACTORY_WORKSPACE")
            .arg("--json")
            .args(args)
            .output()
            .unwrap();
        let key = out.status.success();
        let value: Value =
            serde_json::from_slice(if key { &out.stdout } else { &out.stderr }).unwrap();
        (key, value)
    };
    assert!(run(&["init"]).0);
    assert!(!run(&["init"]).0);
    assert!(run(&["validate"]).0);
    assert!(!run(&["run", "writer", "test"]).0);
    assert!(run(&["run", "-w", "studio", "writer", "test"]).0);
    assert_eq!(run(&["work"]).1["processed"], 1);
    assert_eq!(run(&["tasks", "-w", "studio"]).1[0]["status"], "review");
    assert_eq!(run(&["tasks", "-w", "sandbox"]).1, json!([]));
}
