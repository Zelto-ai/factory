use base64::{Engine, engine::general_purpose::STANDARD};
use factory::{
    model::{Config, Workspace, logo},
    service::{Action, Service, Template},
};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![];
    let encoder = png::Encoder::new(&mut bytes, width, height);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&vec![0; (width * height) as usize])
        .unwrap();
    writer.finish().unwrap();
    bytes
}

fn uri(data: &[u8]) -> String {
    format!("data:image/png;base64,{}", STANDARD.encode(data))
}

#[test]
fn logo_validation_checks_contents_size_and_dimensions() {
    let mut ws = Workspace::default();
    assert!(json!(ws).get("logo").is_none());
    let image = png(256, 256);
    for value in logo::PRESETS
        .into_iter()
        .map(str::to_owned)
        .chain([uri(&image)])
    {
        ws.logo = value;
        ws.validate().unwrap();
    }
    for value in [
        "https://example.org/image.png".into(),
        "file:///tmp/logo.png".into(),
        "data:image/svg+xml;base64,AAAA".into(),
        "data:image/png;base64,%%".into(),
        uri(b"not png"),
        uri(&image[..33]),
        uri(&image[..image.len() - 12]),
        uri(&png(256, 257)),
        uri(&png(257, 1)),
        uri(&vec![0; logo::MAX_PNG_BYTES + 1]),
    ] {
        ws.logo = value;
        assert!(ws.validate().is_err());
    }
}

fn cli(dir: &Path, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_factory"))
        .current_dir(dir)
        .env_clear()
        .arg("--json")
        .arg("workspace")
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn workspace_commands_preserve_defaults_settings_and_unrelated_workspaces() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    fs::write(&path, Template::Support.definition()).unwrap();
    let before = Config::load(&path).unwrap();
    let created = cli(
        dir.path(),
        &[
            "create",
            "video",
            "--name",
            "Shorts",
            "--template",
            "content",
            "--logo",
            "film",
        ],
    );
    assert_eq!(created["workspace"]["name"], "Shorts");
    assert_eq!(created["workspace"]["logo"], "film");
    assert_eq!(
        created["workspace"]["factories"],
        json!(Template::Content.workspace().unwrap().factories)
    );
    let image = png(24, 24);
    fs::write(dir.path().join("test.png"), &image).unwrap();
    let updated = cli(dir.path(), &["update", "video", "--logo", "test.png"]);
    assert_eq!(updated["workspace"]["logo"], uri(&image));
    let app = Service::open(&path).unwrap();
    assert_eq!(
        app.state().unwrap()["config"]["workspaces"][2],
        updated["workspace"]
    );
    let renamed = cli(dir.path(), &["update", "-w", "video", "--name", "Videos"]);
    assert_eq!(renamed["workspace"]["logo"], uri(&image));
    let clean = cli(dir.path(), &["update", "video", "--clear-logo"]);
    assert!(clean["workspace"].get("logo").is_none());
    assert_eq!(clean["workspace"]["name"], "Videos");
    assert_eq!(
        cli(dir.path(), &["list", "-w", "video"]),
        json!({"workspaces":[clean["workspace"]]})
    );
    assert_eq!(
        cli(dir.path(), &[])["workspaces"].as_array().unwrap().len(),
        3
    );
    let after = Config::load(&path).unwrap();
    assert_eq!(json!(&after.workspaces[..2]), json!(before.workspaces));
    assert!(
        app.execute(Action::Save {
            base: before,
            config: after
        })
        .unwrap_err()
        .contains("changed on disk")
    );
}
