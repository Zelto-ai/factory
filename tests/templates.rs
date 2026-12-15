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
