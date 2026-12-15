use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

#[test]
fn image_edits_preserve_notes_and_keep_bytes_out_of_listings() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("factory.yaml");
    let cli = |args: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_factory"))
            .env_clear()
            .current_dir(dir.path())
            .args(args)
            .arg("--json")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    cli(&["init"]);
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("ui/public/assets/app-blue-32.png");
    cli(&[
        "image",
        "add",
        "support",
        file.to_str().unwrap(),
        "-w",
        "studio",
        "--id",
        "icon",
        "--alt",
        "Gate",
        "--x",
        "-20",
    ]);
    cli(&[
        "image", "update", "support", "icon", "-w", "studio", "--width", "200", "--alt", "New alt",
    ]);
    let listed = cli(&["image", "list", "support", "-w", "studio"]);
    assert_eq!(
        listed["images"][0],
        json!({"id":"icon","type":"image","x":-20,"y":0,"width":200,"height":200,"alt":"New alt"})
    );
    let cfg = fs::read_to_string(&path).unwrap();
    assert!(cfg.contains("data:image/png;base64,"));
    let mut plan = cli(&["plan"]);
    plan["workspaces"][0]["factories"][0]["layout"]["annotations"][1]["src"] =
        json!("https://example.org/a.png");
    assert!(factory::model::Config::parse(&serde_json::to_vec(&plan).unwrap()).is_err());
    cli(&["image", "remove", "support", "icon", "-w", "studio"]);
    let final_yaml = fs::read_to_string(path).unwrap();
    assert!(!final_yaml.contains("data:image"));
    assert!(final_yaml.contains("Add a task to Support inbox"));
}
