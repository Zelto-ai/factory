use factory::{
    model::Config,
    service::{Action, Service, Template},
};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn cli(dir: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_factory"));
    command.current_dir(dir).env_clear();
    command
}

#[test]
fn templates_are_standalone_and_do_not_need_a_project() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    for (name, expected) in [("support", "studio"), ("content", "content")] {
        let action = serde_json::from_value(json!({"action":"template","template":name})).unwrap();
        let report = Service::execute_at(&path, action).unwrap();
        assert_eq!(report["workspace"]["id"], expected);
        let agent = &report["workspace"]["factories"][0]["agents"][0];
        assert_eq!(agent["enabled"], true);
        assert!(agent.get("approval").is_none());
        let reviewed: Vec<_> = report["workspace"]["boards"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|b| b["review"] == true)
            .map(|b| b["id"].as_str().unwrap())
            .collect();
        assert_eq!(
            reviewed,
            if name == "support" {
                vec!["specs"]
            } else {
                vec!["briefs", "recording"]
            }
        );
        assert_eq!(agent["model"], "");
        let config: Config = serde_json::from_value(json!({
            "version":1, "workspaces":[report["workspace"]]
        }))
        .unwrap();
        config.validate().unwrap();

        let machine = cli(dir.path())
            .args(["template", name, "--json"])
            .output()
            .unwrap();
        assert!(machine.status.success(), "{machine:?}");
        assert_eq!(
            serde_json::from_slice::<Value>(&machine.stdout).unwrap(),
            report
        );
        let plain = cli(dir.path()).args(["template", name]).output().unwrap();
        assert!(plain.status.success(), "{plain:?}");
        assert_eq!(
            serde_yaml_ng::from_slice::<Value>(&plain.stdout).unwrap(),
            report["workspace"]
        );
    }
    assert!(
        serde_json::from_value::<Action>(json!({"action":"template","template":"missing"}))
            .is_err()
    );
    assert!(
        !cli(dir.path())
            .args(["init", "--template", "missing"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn init_keeps_the_full_example_and_never_replaces_existing_work() {
    for (args, expected) in [
        (
            &["init"][..],
            include_bytes!("../examples/support/factory.yaml").as_slice(),
        ),
        (
            &["init", "--template", "support"][..],
            include_bytes!("../examples/support/factory.yaml").as_slice(),
        ),
        (
            &["init", "--template", "content"][..],
            include_bytes!("../examples/content/factory.yaml").as_slice(),
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("factory.yaml");
        let result = cli(dir.path()).args(args).output().unwrap();
        assert!(result.status.success(), "{result:?}");
        assert_eq!(fs::read(&path).unwrap(), expected);
        fs::write(&path, "existing project").unwrap();
        assert!(
            !cli(dir.path())
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "existing project");
    }
}

#[test]
fn template_action_is_independent_of_the_open_project() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    fs::write(&path, Template::Support.definition()).unwrap();
    let app = Service::open(&path).unwrap();
    let before = app.state().unwrap();
    let support = app
        .execute(Action::Template {
            template: Template::Support,
        })
        .unwrap();
    assert_eq!(
        support,
        json!({"workspace":before["config"]["workspaces"][0]})
    );
    let content = app
        .execute(Action::Template {
            template: Template::Content,
        })
        .unwrap();
    let config = Config::parse(Template::Content.definition()).unwrap();
    assert_eq!(content, json!({"workspace":config.workspaces[0]}));
    assert_eq!(app.state().unwrap()["config"], before["config"]);
    assert!(app.runtime.tasks().unwrap().is_empty());
}

#[test]
fn legacy_yaml_reviews_all_outputs_and_reserves_a_private_result_board() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    let legacy = r#"
version: 1
workspaces:
- id: studio
  name: Studio
  boards:
    - { id: docs, name: Documents }
    - { id: notes, name: Notes, review: false }
    - { id: solo-results, name: Existing }
  factories:
    - id: editorial
      name: Editorial
      layout: { future: [preserve] }
      agents:
        - { id: writer, name: Writer, approval: true, outputs: [docs, notes] }
        - { id: solo, name: Solo, approval: true }
        - { id: reader, name: Reader, approval: false, watches: [solo-results] }
- id: other
  name: Other
  boards: [{ id: docs, name: Documents }]
"#;
    fs::write(&path, legacy).unwrap();
    let app = Service::open(&path).unwrap();
    let cfg = app.config().unwrap();
    let ws = cfg.workspace("studio").unwrap();
    assert!(ws.board("docs").unwrap().review);
    assert!(ws.board("notes").unwrap().review);
    assert!(
        !cfg.workspace("other")
            .unwrap()
            .board("docs")
            .unwrap()
            .review
    );
    assert!(!ws.board("solo-results").unwrap().review);
    let solo = ws.agent("solo").unwrap();
    assert_eq!(solo.outputs.len(), 1);
    assert!(ws.board(&solo.outputs[0]).unwrap().review);
    assert!(ws.idle_boards().contains_key(solo.outputs[0].as_str()));
    assert!(ws.agents().all(|agent| !agent.approval));
    assert_eq!(ws.factories[0].layout, json!({"future":["preserve"]}));
    assert_eq!(fs::read_to_string(&path).unwrap(), legacy);

    let mut invalid = cfg.clone();
    invalid.workspaces[0].factories[0].agents[0].approval = true;
    assert!(invalid.validate().unwrap_err().contains("review: true"));
    assert!(
        app.execute(Action::Save {
            base: cfg.clone(),
            config: invalid
        })
        .is_err()
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), legacy);
    app.execute(Action::Save {
        base: cfg.clone(),
        config: cfg.clone(),
    })
    .unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("approval:"));
    assert_eq!(json!(Config::parse(saved.as_bytes()).unwrap()), json!(cfg));
    let schema = json!(schemars::schema_for!(Config));
    let defs = &schema["$defs"];
    assert_eq!(defs["Board"]["properties"]["review"]["type"], "boolean");
    assert!(defs["Agent"]["properties"].get("approval").is_none());
}

#[test]
fn migration_handles_long_ids_without_masking_a_missing_route() {
    let first = "a".repeat(96);
    let second = "a".repeat(95) + "b";
    let mut legacy = json!({"version":1,"workspaces":[{"id":"demo","name":"Demo",
    "factories":[{"id":"jobs","name":"Jobs","agents":[
        {"id":first,"name":"First","approval":true},
        {"id":second,"name":"Second","approval":true}
    ]}]}]});
    let cfg = Config::parse(legacy.to_string().as_bytes()).unwrap();
    let ws = cfg.workspace("demo").unwrap();
    assert_eq!(ws.boards.len(), 2);
    assert_ne!(ws.boards[0].id, ws.boards[1].id);
    assert!(ws.boards.iter().all(|b| b.review && b.id.len() <= 96));
    // A dangling reference must remain invalid, even if it matches the
    // default ID of a result board generated by the migration.
    legacy["workspaces"][0]["factories"][0]["agents"][1]["watches"] = json!([ws.boards[0].id]);
    assert!(
        Config::parse(legacy.to_string().as_bytes())
            .unwrap_err()
            .contains("missing board")
    );
}

#[tokio::test]
async fn retired_workers_load_disabled_without_claiming_work_or_editing_yaml() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    let legacy = r#"
version: 1
workspaces:
- id: studio
  name: Studio
  boards:
    - { id: inbox, name: Inbox }
    - { id: out, name: Out }
  factories:
    - id: content
      name: Content
      layout: { future: [keep] }
      agents:
        - { id: writer, name: Writer, provider: manual, instructions: Write, watches: [inbox], outputs: [out], approval: true }
"#;
    fs::write(&path, legacy).unwrap();
    let service = Service::open(&path).unwrap();
    let config = service.config().unwrap();
    let ws = config.workspace("studio").unwrap();
    let worker = ws.agent("writer").unwrap();
    assert_eq!(worker.provider, "unconfigured");
    assert!(!worker.enabled);
    assert_eq!(worker.instructions, "Write");
    assert!(ws.board("out").unwrap().review);
    assert_eq!(ws.factories[0].layout, json!({"future":["keep"]}));
    assert!(service.runtime.run(ws, "writer", "direct", None).is_err());
    let queued = service
        .runtime
        .enqueue(ws, "inbox", "pending", None)
        .unwrap();
    assert!(
        !service
            .runtime
            .tick(&config, &Default::default())
            .await
            .unwrap()
    );
    assert_eq!(
        service.runtime.task("studio", &queued.id).unwrap().version,
        queued.version
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), legacy);
    let mut invalid = config.clone();
    invalid.workspaces[0].factories[0].agents[0].enabled = true;
    assert!(invalid.validate().unwrap_err().contains("before enabling"));
    invalid.workspaces[0].factories[0].agents[0].provider = "manual".into();
    assert!(invalid.validate().unwrap_err().contains("retired"));
    service
        .execute(Action::Save {
            base: config.clone(),
            config: config.clone(),
        })
        .unwrap();
    assert_eq!(json!(service.config().unwrap()), json!(config));
    assert!(
        !fs::read_to_string(path)
            .unwrap()
            .contains("provider: manual")
    );
    let schema = json!(schemars::schema_for!(Config));
    let agent = &schema["$defs"]["Agent"];
    assert_eq!(agent["properties"]["provider"]["not"]["const"], "manual");
    assert_eq!(agent["then"]["properties"]["enabled"]["const"], false);
}
