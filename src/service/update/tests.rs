use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::{
    io::{BufRead, BufReader},
    net::TcpListener,
    os::unix::fs::PermissionsExt,
};

const NEXT: &str = "9.0.0";

/// A release host, an installed executable and a project, all disposable.
/// Shell scripts stand in for Factory executables.
struct Fixture {
    _root: tempfile::TempDir,
    keys: Ed25519KeyPair,
    app: Arc<Service>,
    bin: PathBuf,
    closing: AtomicBool,
}

fn script(version: &str, preflight: &str) -> String {
    format!(
        "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'factory {version}'; exit; fi\n{preflight}\n"
    )
}

fn archive(binary: &str) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
        vec![],
        flate2::Compression::fast(),
    ));
    for (name, body) in [("LICENSE", "text"), ("factory", binary)] {
        let mut header = tar::Header::new_gnu();
        header.set_size(body.len() as u64);
        header.set_mode(0o644);
        tar.append_data(&mut header, format!("factory-v9/{name}"), body.as_bytes())
            .unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

/// Answer every request with the same bytes.
fn host(body: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/file", listener.local_addr().unwrap());
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 2 {
                line.clear();
            }
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(&body);
        }
    });
    url
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        let bin = root.path().join("bin");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&bin).unwrap();
        let config = project.join("factory.yaml");
        fs::write(
            &config,
            include_bytes!("../../../examples/support/factory.yaml"),
        )
        .unwrap();
        let exe = bin.join("factory");
        fs::write(&exe, script(VERSION, "exit 1")).unwrap();
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        let random = ring::rand::SystemRandom::new();
        let keys = Ed25519KeyPair::generate_pkcs8(&random).unwrap();
        Self {
            keys: Ed25519KeyPair::from_pkcs8(keys.as_ref()).unwrap(),
            app: Arc::new(Service::open(&config).unwrap()),
            bin,
            closing: AtomicBool::new(false),
            _root: root,
        }
    }

    fn sign(&self, manifest: &Value) -> Vec<u8> {
        let manifest = manifest.to_string();
        let signature = STANDARD.encode(self.keys.sign(manifest.as_bytes()));
        serde_json::to_vec(&json!({"manifest":manifest,"signature":signature})).unwrap()
    }

    fn manifest(&self, binary: &str) -> Value {
        let archive = archive(binary);
        json!({"version":NEXT,"future":true,"artifacts":{TARGET:{
            "sha256": hex::encode(Sha256::digest(&archive)),
            "size": archive.len(),
            "url": host(archive),
        }}})
    }

    fn source(&self, manifest: &Value) -> Source {
        Source {
            url: host(self.sign(manifest)),
            key: self.keys.public_key().as_ref().to_vec(),
            exe: self.bin.join("factory"),
        }
    }

    fn stage(&self, manifest: &Value) -> Result<Staged, Failure> {
        let source = self.source(manifest);
        let release = source.release().map_err(Failure::Retry)?;
        stage(&source, &release, Some(self.app.project()), &self.closing)
    }

    fn saved(&self) -> Saved {
        read_saved(&self.app.directory).unwrap()
    }

    /// Only the installed files and the shared lock may remain.
    fn files(&self) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(&self.bin)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

fn skip(result: Result<Staged, Failure>) -> String {
    match result {
        Err(Failure::Skip(error)) => error,
        Err(Failure::Retry(error)) => panic!("expected a permanent failure, got: {error}"),
        Ok(_) => panic!("expected a failure"),
    }
}

fn retry(result: Result<Staged, Failure>) -> String {
    match result {
        Err(Failure::Retry(error)) => error,
        Err(Failure::Skip(error)) => panic!("expected a transient failure, got: {error}"),
        Ok(_) => panic!("expected a failure"),
    }
}

#[test]
fn update_preserves_installed_executable_access() {
    for mode in [0o700, 0o755] {
        let f = Fixture::new();
        let path = f.bin.join("factory");
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        let staged = f
            .stage(&f.manifest(&script(NEXT, "exit 0")))
            .map_err(Failure::message)
            .unwrap();
        drop(commit(staged, None).unwrap());
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            mode
        );
    }
}

#[test]
fn only_the_compiled_key_can_authorize_a_release() {
    let f = Fixture::new();
    let manifest = json!({"version":NEXT,"artifacts":{}});
    let body = f.sign(&manifest);
    let key = f.keys.public_key().as_ref();
    assert_eq!(verify(&body, key).unwrap().version.to_string(), NEXT);

    let mut changed: Value = serde_json::from_slice(&body).unwrap();
    changed["manifest"] = json!(manifest.to_string().replace("9.0.0", "9.0.1"));
    assert!(verify(changed.to_string().as_bytes(), key).is_err());
    let other = Fixture::new();
    assert!(verify(&other.sign(&manifest), key).is_err());
    for body in ["", "{}", "null", r#"{"manifest":"{}","signature":"?"}"#] {
        assert!(verify(body.as_bytes(), key).is_err());
    }
    assert!(verify(&vec![b' '; ENVELOPE_BYTES as usize + 1], key).is_err());
    // A signed format this version cannot read must ask for a manual install.
    let future = f.sign(&json!({"version":2}));
    assert!(verify(&future, key).unwrap_err().contains("manually"));
}

#[test]
fn replayed_and_equal_releases_never_downgrade() {
    let release = |version: &str| Release {
        version: Version::parse(version).unwrap(),
        notes: String::new(),
        artifacts: BTreeMap::new(),
    };
    assert!(!newer(&release("0.0.1")));
    assert!(!newer(&release(VERSION)));
    assert!(newer(&release(NEXT)));
}

#[test]
fn remote_downloads_require_https() {
    for url in [
        "http://example.org/a",
        "http://127.0.0.1.example.org/a",
        "file:///etc/passwd",
    ] {
        assert!(
            fetch(url, Duration::from_secs(1))
                .err()
                .unwrap()
                .contains("HTTPS")
        );
    }
}

#[test]
fn installs_a_checked_release_and_keeps_the_old_version_and_data() {
    let f = Fixture::new();
    let task = f
        .app
        .execute(
            serde_json::from_value(json!({
                "action":"enqueue","workspace":"studio","board":"inbox","input":"Keep me"
            }))
            .unwrap(),
        )
        .unwrap();
    f.app.auth().unwrap();
    // The candidate sees a copy of the project, never the live one.
    let check = "[ \"$1 $3\" = '--config preflight' ] && [ -f \"$2\" ] \
        && [ -f \"${2%/*}/.factory/tasks.sqlite3\" ] && [ -f \"${2%/*}/.factory/auth.sqlite3\" ] \
        && echo broken > \"${2%/*}/.factory/tasks.sqlite3\"";
    let staged = f.stage(&f.manifest(&script(NEXT, check)));
    let staged = staged.map_err(Failure::message).unwrap();
    assert_eq!(
        version_of(&f.bin.join("factory")).as_deref(),
        Some(VERSION),
        "staging must not change the installation"
    );
    drop(commit(staged, Some(f.app.project())).unwrap());

    assert_eq!(version_of(&f.bin.join("factory")).as_deref(), Some(NEXT));
    assert_eq!(
        version_of(&previous(&f.bin.join("factory"))).as_deref(),
        Some(VERSION)
    );
    assert_eq!(
        f.files(),
        ["factory", ".factory-previous", ".factory-update.lock"]
            .iter()
            .map(|s| s.to_string())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>()
    );
    let trial = f.saved().trial.unwrap();
    assert_eq!((trial.from.as_str(), trial.to.as_str()), (VERSION, NEXT));
    assert!(!trial.started);
    let backup = fs::read_dir(f.app.directory.join("backups"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let copy = Service::open(&backup.join("factory.yaml")).unwrap();
    assert_eq!(copy.state().unwrap()["tasks"][0]["id"], task["id"]);
    assert_eq!(f.app.state().unwrap()["tasks"][0]["id"], task["id"]);
    assert!(!fs::read_dir(&f.app.directory).unwrap().any(|e| {
        e.unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("update-check")
    }));
}

#[test]
fn a_bad_release_leaves_the_installation_alone() {
    let f = Fixture::new();
    let good = script(NEXT, "exit 0");
    let mut wrong = f.manifest(&good);
    wrong["artifacts"][TARGET]["sha256"] = json!("0".repeat(64));
    assert!(skip(f.stage(&wrong)).contains("checksum"));

    let mut large = f.manifest(&good);
    large["artifacts"][TARGET]["size"] = json!(ARCHIVE_BYTES + 1);
    assert!(skip(f.stage(&large)).contains("too large"));

    let other = json!({"version":NEXT,"artifacts":{}});
    assert!(skip(f.stage(&other)).contains(TARGET));
    assert!(skip(f.stage(&f.manifest(&script("8.0.0", "exit 0")))).contains("cannot run"));
    assert!(skip(f.stage(&f.manifest(&script(NEXT, "exit 3")))).contains("open this project"));

    // A short body looks like a dropped connection. Try that one again.
    let mut short = f.manifest(&good);
    let size = short["artifacts"][TARGET]["size"].as_u64().unwrap();
    short["artifacts"][TARGET]["size"] = json!(size + 1);
    assert!(retry(f.stage(&short)).contains("interrupted"));
    f.closing.store(true, Ordering::Relaxed);
    assert!(retry(f.stage(&f.manifest(&good))).contains("shutting down"));

    assert_eq!(f.files(), [".factory-update.lock", "factory"]);
    assert_eq!(version_of(&f.bin.join("factory")).as_deref(), Some(VERSION));
    assert!(f.saved().trial.is_none());
}

#[test]
fn servers_sharing_an_executable_take_turns_then_reuse_the_install() {
    let f = Fixture::new();
    let mut manifest = f.manifest(&script(NEXT, "exit 0"));
    let first = f.stage(&manifest).map_err(Failure::message).unwrap();
    assert!(retry(f.stage(&manifest)).contains("Another Factory process"));
    drop(commit(first, Some(f.app.project())).unwrap());
    // Another project's server still runs the old version in memory. It must
    // check its own project and skip the download.
    manifest["artifacts"] = json!({});
    let second = f.stage(&manifest).map_err(Failure::message).unwrap();
    assert!(second.file.is_none());
    drop(commit(second, Some(f.app.project())).unwrap());
    assert_eq!(
        version_of(&previous(&f.bin.join("factory"))).as_deref(),
        Some(VERSION)
    );
}

/// Update a project that already holds these backup folders. Return the new
/// backup and the other names left.
fn backups_after_update(folders: &[&str], files: &[&str]) -> (String, Vec<String>) {
    let f = Fixture::new();
    let backups = f.app.directory.join("backups");
    for name in folders {
        fs::create_dir_all(backups.join(name)).unwrap();
    }
    for name in files {
        fs::write(backups.join(name), "mine").unwrap();
    }
    let staged = f
        .stage(&f.manifest(&script(NEXT, "exit 0")))
        .map_err(Failure::message)
        .unwrap();
    commit(staged, Some(f.app.project())).unwrap();
    let (mut new, mut left): (Vec<_>, Vec<_>) = fs::read_dir(&backups)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .partition(|name| backups.join(name).join("factory.yaml").is_file());
    assert_eq!(new.len(), 1, "the update must keep its own backup");
    left.sort();
    (new.remove(0), left)
}

#[test]
fn keeps_three_backups() {
    let (new, left) = backups_after_update(
        &[
            "1000000000001-0.1.0",
            "1000000000002-0.2.0",
            "1000000000003-0.3.0",
            "1000000000004-0.4.0-beta.1",
            "1000000000005-0.5.0",
        ],
        &[],
    );
    assert_eq!(left, ["1000000000004-0.4.0-beta.1", "1000000000005-0.5.0"]);
    assert!(new.ends_with(VERSION));
}

#[test]
fn pruning_backups_leaves_other_files_alone() {
    let folders = [
        "1000000000001-0.1.0",
        "1000000000002-0.2.0",
        "1000000000003-0.3.0",
        "1000000000004-notes",
        "20260101-1.0.0",
        "before-migration",
        "manual-20260101-120000",
    ];
    let files = ["1000000000000-0.0.1", "a.yaml", "b.yaml", "c.yaml"];
    let (_, left) = backups_after_update(&folders, &files);
    let mut expected: Vec<_> = folders[1..].iter().chain(&files).copied().collect();
    expected.sort();
    assert_eq!(left, expected);
}

#[test]
fn keeps_the_new_backup_when_the_clock_went_back() {
    let (_, left) = backups_after_update(
        &[
            "9000000000001-0.1.0",
            "9000000000002-0.2.0",
            "9000000000003-0.3.0",
        ],
        &[],
    );
    assert_eq!(left, ["9000000000002-0.2.0", "9000000000003-0.3.0"]);
}

#[tokio::test]
async fn an_explicit_update_drains_running_work_and_holds_new_claims() {
    let f = Fixture::new();
    let task = f.app.updates.working().await;
    let app = f.app.clone();
    let mut waiting = tokio::spawn(async move { quiet(&app, true).await });
    assert!(
        timeout(Duration::from_millis(100), &mut waiting)
            .await
            .is_err()
    );
    assert_eq!(f.app.updates.hold().unwrap_err(), BUSY);
    assert!(
        timeout(Duration::from_millis(50), f.app.updates.working())
            .await
            .is_err(),
        "a worker must not claim during the drain"
    );
    let status = f.app.update(Request::Status {}).unwrap();
    assert_eq!(status["state"], "waiting");
    drop(task);
    let gate = waiting.await.unwrap().unwrap();
    assert!(f.app.updates.hold().is_err());
    drop(gate);
    f.app.updates.hold().unwrap();
}

#[tokio::test]
async fn an_automatic_update_keeps_claiming_until_it_finds_a_gap() {
    let f = Fixture::new();
    let task = f.app.updates.working().await;
    let app = f.app.clone();
    let mut waiting = tokio::spawn(async move { quiet(&app, false).await });
    assert!(
        timeout(Duration::from_millis(100), &mut waiting)
            .await
            .is_err()
    );
    // The queue keeps moving while a long task blocks the update.
    drop(f.app.updates.working().await);
    drop(f.app.updates.hold().unwrap());
    f.app.update(Request::Mode { mode: Mode::Off }).unwrap();
    let error = waiting.await.unwrap().unwrap_err();
    assert!(error.contains("turned off"));
    drop(task);
    f.app.update(Request::Mode { mode: Mode::Auto }).unwrap();
    drop(quiet(&f.app, false).await.unwrap());
}

#[test]
fn a_trial_is_confirmed_once_and_a_crash_is_detected() {
    let f = Fixture::new();
    let config = f.app.config_path();
    let trial = |to: &str| {
        edit_saved(&f.app.directory, |saved| {
            saved.mode = Mode::Notify;
            saved.trial = Some(Trial {
                from: "0.0.1".into(),
                to: to.into(),
                started: false,
            });
        })
        .unwrap();
    };
    begin(config).unwrap();
    // The old version runs after an interrupted rename. Nothing was installed.
    trial(NEXT);
    begin(config).unwrap();
    assert!(f.saved().trial.is_none());

    trial(VERSION);
    begin(config).unwrap();
    assert!(f.saved().trial.unwrap().started);
    f.app.confirm_update().unwrap();
    let saved = f.saved();
    assert!(saved.trial.is_none() && saved.last.unwrap().ok);
    assert_eq!(saved.mode, Mode::Notify);
    begin(config).unwrap();

    trial(VERSION);
    begin(config).unwrap();
    assert!(begin(config).unwrap_err().contains("before it was ready"));
}

#[test]
fn source_builds_explain_themselves_without_using_the_network() {
    if KEY.is_some_and(|key| !key.is_empty()) {
        return;
    }
    let f = Fixture::new();
    let status = f.app.update(Request::Status {}).unwrap();
    assert_eq!(status["supported"], false);
    assert_eq!(status["version"], VERSION);
    assert_eq!(status["message"], SOURCE_BUILD);
    for request in [Request::Check {}, Request::Install {}] {
        assert_eq!(f.app.update(request).unwrap_err(), SOURCE_BUILD);
    }
    f.app.preflight().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clients_reach_the_running_server_and_fall_back_without_one() {
    let f = Fixture::new();
    let config = f.app.config_path().to_owned();
    let offline = request(&config, Request::Mode { mode: Mode::Notify }).unwrap();
    assert_eq!(offline["mode"], "notify");
    let guard = listener_ipc::serve(f.app.clone()).unwrap();
    f.app.updates.report(Phase::Waiting, "From the server");
    let path = config.clone();
    let online = tokio::task::spawn_blocking(move || request(&path, Request::Status {}))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(online["state"], "waiting");
    assert_eq!(online["mode"], "notify");
    drop(guard);
    assert_eq!(
        request(&config, Request::Status {}).unwrap()["state"],
        "idle"
    );
    let outside = config.with_file_name("missing.yaml");
    assert_eq!(
        request(&outside, Request::Status {}).unwrap()["version"],
        VERSION
    );
    assert!(request(&outside, Request::Mode { mode: Mode::Off }).is_err());
}

#[test]
fn updates_belong_to_the_installation_owner() {
    let f = Fixture::new();
    let user = |owner| crate::auth::User {
        id: "user".into(),
        name: "User".into(),
        email: String::new(),
        owner,
        picture: None,
        roles: [("studio".to_owned(), "admin".to_owned())].into(),
    };
    for operation in ["status", "check", "install"] {
        let action =
            serde_json::from_value(json!({"action":"update","request":{"operation":operation}}))
                .unwrap();
        let error = f.app.execute_as(&user(false), action).unwrap_err();
        assert!(error.starts_with("Forbidden"));
    }
    let action: Action =
        serde_json::from_value(json!({"action":"update","request":{"operation":"status"}}))
            .unwrap();
    assert_eq!(
        f.app.execute_as(&user(true), action).unwrap()["version"],
        VERSION
    );
}
