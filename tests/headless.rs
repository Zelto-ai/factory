use factory::{model::Config, service::Service};
use serde_json::{Value, json};
use std::{fs, process::Command};

fn sandbox() -> (tempfile::TempDir, Service) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    fs::write(&path, include_str!("../examples/support/factory.yaml")).unwrap();
    let app = Service::open(&path).unwrap();
    (dir, app)
}
fn dispatch(app: &Service, body: Value) -> Result<Value, String> {
    app.execute(serde_json::from_value(body).unwrap())
}

#[test]
#[cfg(unix)]
fn identical_save_keeps_the_definition_file_in_place() {
    use std::os::unix::fs::MetadataExt;
    let (_dir, app) = sandbox();
    let base = app.state().unwrap()["config"].clone();
    let normalized = dispatch(&app, json!({"action":"save","base":base,"config":base})).unwrap();
    let config = &normalized["config"];
    let original = fs::File::open(app.config_path()).unwrap();
    let result = dispatch(&app, json!({"action":"save","base":config,"config":config})).unwrap();
    assert_eq!(result, normalized);
    assert_eq!(
        original.metadata().unwrap().ino(),
        fs::metadata(app.config_path()).unwrap().ino()
    );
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

#[test]
fn save_assigns_new_agents_distinct_avatars_once() {
    let (_dir, app) = sandbox();
    let base = app.state().unwrap()["config"].clone();
    let mut next = base.clone();
    let factory = &mut next["workspaces"][0]["factories"][0];
    let agents = factory["agents"].as_array_mut().unwrap();
    for n in 0..56 {
        agents.push(json!({"id":format!("new-{n}"), "name":"New agent"}));
    }
    agents.push(json!({"id":"custom", "name":"Custom"}));
    let custom = json!({"icon":"scout", "color":"#FFA6D8", "extra":true});
    factory["layout"]["agentAvatars"] = json!({"custom":custom,"new-0":{"future":123}});
    let saved =
        dispatch(&app, json!({"action":"save","base":base,"config":next})).unwrap()["config"]
            .clone();
    let map = &saved["workspaces"][0]["factories"][0]["layout"]["agentAvatars"];
    assert!(map.get("writer").is_none());
    assert_eq!(map["custom"], custom);
    assert_eq!(map["new-0"]["future"], 123);
    let mut faces = std::collections::HashSet::from(["gable", "scout"]);
    let mut designs = std::collections::HashSet::from([("gable", "#86f8cf"), ("scout", "#ffa6d8")]);
    for n in 0..56 {
        let item = &map[format!("new-{n}")];
        let icon = item["icon"].as_str().unwrap();
        if n < 6 {
            assert!(faces.insert(icon));
        }
        assert_eq!(
            designs.insert((icon, item["color"].as_str().unwrap())),
            n < 54
        );
    }
    assert_eq!(app.state().unwrap()["config"], saved);
    assert_eq!(
        dispatch(&app, json!({"action":"save","base":saved,"config":saved})).unwrap()["config"],
        saved
    );
}

#[test]
fn new_avatars_are_scoped_to_the_workspace_and_preserve_opaque_layouts() {
    let (_dir, app) = sandbox();
    let base = app.state().unwrap()["config"].clone();
    let mut next = base.clone();
    let mut workspace = base["workspaces"][0].clone();
    workspace["id"] = json!("new");
    workspace["factories"][0]["layout"] = Value::Null;
    let opaque = json!({"agentAvatars":["future"]});
    workspace["factories"][1]["layout"] = opaque.clone();
    next["workspaces"].as_array_mut().unwrap().push(workspace);
    let saved = dispatch(&app, json!({"action":"save","base":base,"config":next})).unwrap();
    let rows = &saved["config"]["workspaces"];
    assert_eq!(rows[0], base["workspaces"][0]);
    let created = rows.as_array().unwrap().last().unwrap();
    assert!(created["factories"][0]["layout"]["agentAvatars"]["writer"]["icon"].is_string());
    assert_eq!(created["factories"][1]["layout"], opaque);
}

#[tokio::test]
async fn approval_across_restarts_and_stale_decisions() {
    let (dir, app) = sandbox();
    let submit = json!({"action":"enqueue","workspace":"studio","board":"inbox","input":"CSV exports are blank","key":"one"});
    let task = dispatch(&app, submit.clone()).unwrap();
    let cfg = app.config().unwrap();
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let completed = dispatch(&app, submit).unwrap();
    assert_eq!(task["id"], completed["id"]);
    assert_eq!(completed["status"], "completed");
    let review = app.state().unwrap()["tasks"][0].clone();
    assert_eq!(review["status"], "review");
    assert_eq!(review["parent"], task["id"]);
    assert_eq!(review["board"], "specs");
    assert_eq!(review["agent"], "");
    assert_eq!(review["output"], completed["output"]);
    drop(app);
    let app = Service::open(&dir.path().join("factory.yaml")).unwrap();
    let decision = json!({"action":"approve","workspace":"studio","task":review["id"],"version":review["version"],"text":"Approved edit"});
    let mut feedback = decision.clone();
    feedback["action"] = json!("changes");
    assert!(dispatch(&app, feedback).is_err());
    assert!(!app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let released = dispatch(&app, decision.clone()).unwrap();
    assert_eq!(released["id"], review["id"]);
    assert_eq!(released["status"], "queued");
    assert!(dispatch(&app, decision).is_err());
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let tasks = app.state().unwrap()["tasks"].clone();
    assert_eq!(tasks.as_array().unwrap().len(), 3);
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
    assert_eq!(tasks[0].history[0].text, "Schedule · morning");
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

#[test]
fn scoped_work_and_human_task_guidance_preserve_the_json_contract() {
    let (dir, app) = sandbox();
    let mut cfg = app.config().unwrap();
    let writer = cfg.workspaces[0].factories[0].agents[0].clone();
    let mut sandbox_writer = writer;
    sandbox_writer.outputs.clear();
    sandbox_writer.triggers.clear();
    cfg.workspaces[1].factories[0].agents.push(sandbox_writer);
    let path = dir.path().join("factory.yaml");
    fs::write(&path, serde_yaml_ng::to_string(&cfg).unwrap()).unwrap();
    let cli = |args: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_factory"))
            .current_dir(dir.path())
            .env_remove("FACTORY_CONFIG")
            .env_remove("FACTORY_WORKSPACE")
            .env_remove("FACTORY_SESSIONS")
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout).unwrap()
    };
    cli(&["enqueue", "-w", "sandbox", "inbox", "Keep me queued"]);
    let input = "CSV\nexport blank\u{1b}[2J";
    let queued: Value =
        serde_json::from_str(&cli(&["--json", "enqueue", "-w", "studio", "inbox", input])).unwrap();
    let id = queued["id"].as_str().unwrap();
    assert_eq!(
        cli(&["work", "-w", "studio", "--json"]).trim(),
        r#"{"processed":1}"#
    );
    let sandbox: Value = serde_json::from_str(&cli(&["tasks", "-w", "sandbox", "--json"])).unwrap();
    assert_eq!(sandbox[0]["status"], "queued");
    let rows = cli(&["tasks", "-w", "studio"]);
    assert!(rows.contains("CSV export blank"));
    assert!(!rows.contains('\u{1b}'));
    let task: Value = serde_json::from_str(&cli(&["--json", "tasks", "-w", "studio", id])).unwrap();
    assert_eq!(task["input"], input);
    assert_eq!(task["status"], "completed");
    let tasks: Value = serde_json::from_str(&cli(&["--json", "tasks", "-w", "studio"])).unwrap();
    let review = &tasks[0];
    assert_eq!(review["board"], "specs");
    assert_eq!(review["parent"], id);
    let held = review["id"].as_str().unwrap();
    let version = review["version"].to_string();
    let detail = cli(&["tasks", "-w", "studio", held]);
    assert!(detail.contains("#specs"));
    assert!(!detail.contains(" changes "));
    assert!(!detail.contains('\u{1b}'));
    assert!(detail.contains(&format!(
        "factory --workspace=studio approve {held} --version {version}"
    )));
    cli(&["--workspace=studio", "approve", held, "--version", &version]);
    cli(&["work", "-w", "studio"]);
    let plan = cli(&["plan", "-w", "studio"]);
    assert!(plan.contains("#resolved · terminal board"));
    assert!(!plan.contains("#specs · terminal board"));
    assert!(cli(&["tasks", "-w", "studio"]).contains("#resolved · terminal board"));
    assert!(cli(&["tasks", "-w", "studio", id]).contains("Handoffs"));
}

#[tokio::test]
async fn board_schedule_waits_for_a_consumer_and_agent_triggers_are_still_directed() {
    let (_dir, app) = sandbox();
    let mut cfg = app.config().unwrap();
    let ws = &mut cfg.workspaces[0];
    let mut source = ws.factories[0].agents[0].triggers[0].clone();
    source.enabled = true;
    source.cron = "* * * * *".into();
    ws.boards[0].triggers.push(source);
    assert!(ws.validate().unwrap_err().contains("Duplicate trigger"));
    ws.boards[0].triggers[0].id = "dispatch".into();
    ws.factories[0].agents[0].enabled = false;
    cfg.validate().unwrap();
    app.schedule(&cfg, 1800000000).unwrap();
    app.schedule(&cfg, 1800000001).unwrap();
    let all = app.runtime.tasks().unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].board, "inbox");
    assert!(all[0].snapshot.is_none());
    assert_eq!(all[0].history[0].text, "Schedule · dispatch");
    assert!(!app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    cfg.workspaces[0].factories[0].agents[0].enabled = true;
    assert!(app.runtime.tick(&cfg, &app.sessions).await.unwrap());
    let task = app.runtime.task("studio", &all[0].id).unwrap();
    assert_eq!(task.agent, "writer");
    assert_eq!(task.attempt, 1);
}
