//! The owner may install and operate a fixed Vercel Board adapter. Project
//! definitions cannot choose programs, packages, credential locations or URLs.
mod inspector;

use super::Service;
use crate::model::Config;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{Read, Seek},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Linear,
    Github,
    Jira,
    Slack,
    Raw,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, clap::Subcommand)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    /// Check the local installation without contacting Vercel.
    Status {},
    /// Install the pinned Board SDK with npm. Requires Node 22.18+.
    Setup {},
    /// Open the native Board inspector for 30 minutes on this machine.
    Inspector {
        /// Use this project's separate, private offline Vercel Board.
        #[arg(long, conflicts_with_all = ["scope","remote"])]
        #[serde(default)]
        local: bool,
        /// Vercel team ID or slug.
        #[arg(long, required_unless_present = "local")]
        scope: Option<String>,
        /// Existing Vercel Board name.
        #[arg(long, required_unless_present = "local")]
        remote: Option<String>,
    },
    /// Show the current project's inspector URL and expiry, if running.
    InspectorStatus {},
    /// Close this project's inspector without deleting any Board data.
    InspectorStop {},
    /// List the Vercel actor, existing channels and managed syncs.
    Inspect {
        #[arg(long)]
        scope: String,
        #[arg(long)]
        remote: String,
        #[arg(long)]
        channel: Option<String>,
    },
    /// Preview a new sync. Add --apply to activate it or request Slack approval.
    Create {
        #[arg(long)]
        scope: String,
        #[arg(long)]
        remote: String,
        #[arg(long)]
        channel: String,
        #[arg(long)]
        provider: Provider,
        /// Vercel Connect service/name, e.g. linear/acme.
        #[arg(long)]
        connector: Option<String>,
        /// A quoted '#channel' or Slack channel ID.
        #[arg(long)]
        slack_channel: Option<String>,
        #[arg(long)]
        slack_workspace: Option<String>,
        #[arg(long)]
        #[serde(default)]
        apply: bool,
    },
    /// Preview removal by sync ID. Add --apply to stop future events.
    Remove {
        #[arg(long)]
        scope: String,
        #[arg(long)]
        remote: String,
        #[arg(long)]
        channel: String,
        #[arg(long)]
        id: String,
        #[arg(long)]
        #[serde(default)]
        apply: bool,
    },
}

#[derive(Debug, clap::Args)]
pub struct BridgeArgs {
    /// Vercel team ID or slug.
    #[arg(long)]
    scope: String,
    /// Existing Vercel board name.
    #[arg(long)]
    remote: String,
    /// Exact input channel on the remote board.
    #[arg(long)]
    channel: String,
    /// Local Factory input board ID.
    #[arg(long)]
    board: String,
    /// Publish a terminal output using local-board=remote-channel. Repeatable.
    #[arg(long)]
    publish: Vec<String>,
    /// Promote future synced roots from this exact message.from key.
    #[arg(long, conflicts_with = "once")]
    sync_source: Option<String>,
    /// Process at most one ready task, including all reviews.
    #[arg(long)]
    once: bool,
}

const MANAGED: &[u8] = include_bytes!("../../integrations/vercel-board/managed.mjs");
const MANIFEST: &[u8] = include_bytes!("../../integrations/vercel-board/package.json");
const FILES: &[(&str, &[u8])] = &[
    ("managed.mjs", MANAGED),
    (
        "inspector.mjs",
        include_bytes!("../../integrations/vercel-board/inspector.mjs"),
    ),
    (
        "bridge.mjs",
        include_bytes!("../../integrations/vercel-board/bridge.mjs"),
    ),
    ("package.json", MANIFEST),
    (
        "package-lock.json",
        include_bytes!("../../integrations/vercel-board/package-lock.json"),
    ),
];
const NEED_SETUP: &str = "Run factory board setup to install the Vercel Board adapter.";
const NEED_NODE: &str = "Install Node.js 22.18 or 24.2+ and npm on the Factory host.";
const IO_ERROR: &str =
    "Cannot prepare the private Factory cache. Check disk space and permissions.";

fn adapter() -> Result<PathBuf, String> {
    if let Some(bundle) = super::mac_bundle() {
        let dir = bundle.join("Resources/Board");
        return installed(&dir)
            .then_some(dir)
            .ok_or_else(|| "The bundled Board adapter is incomplete. Reinstall Factory.".into());
    }
    cache()
}

fn cache() -> Result<PathBuf, String> {
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("Set HOME to an absolute directory on the Factory host.")?;
    let mut digest = Sha256::new();
    for (name, contents) in FILES {
        digest.update(name);
        digest.update(contents);
    }
    Ok(home
        .join(".cache/zelto-factory")
        .join(format!("board-{:x}", digest.finalize())))
}

fn installed(dir: &Path) -> bool {
    !dir.is_symlink()
        && !dir.parent().is_some_and(Path::is_symlink)
        && dir
            .join("node_modules/@vercel/board/dist/index.node.mjs")
            .is_file()
        && FILES.iter().all(|(name, bytes)| {
            let file = dir.join(name);
            !file.is_symlink()
                && file.metadata().is_ok_and(|m| m.len() == bytes.len() as u64)
                && fs::read(file).is_ok_and(|data| data == *bytes)
        })
}

// Discard relative PATH entries and avoid NODE_OPTIONS, npm settings, hook
// signing secrets, Factory login details and unrelated provider credentials.
fn command(program: &str, cwd: &Path, remote: bool) -> Result<Command, String> {
    let paths = env::var_os("PATH").ok_or(NEED_NODE)?;
    let dirs: Vec<_> = env::split_paths(&paths)
        .filter(|dir| dir.is_absolute())
        .collect();
    let exe = if let Some(bundle) = super::mac_bundle() {
        bundle.join("Helpers").join(program)
    } else {
        dirs.iter()
            .map(|d| d.join(program))
            .find(|p| p.is_file())
            .ok_or(NEED_NODE)?
    };
    if !exe.is_file() {
        return Err(NEED_NODE.into());
    }
    let mut cmd = Command::new(exe);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .env_clear()
        .env("PATH", env::join_paths(dirs).map_err(|_| NEED_NODE)?);
    if remote {
        if env::var_os("BOARD_URL").is_some() {
            return Err("Unset BOARD_URL before selecting a Vercel board.".into());
        }
        for key in [
            "HOME",
            "XDG_CONFIG_HOME",
            "VERCEL_AUTH_TOKEN",
            "VERCEL_OIDC_TOKEN",
            "BOARD_TOKEN",
        ] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
    }
    Ok(cmd)
}

// Temporary output files avoid pipe deadlocks. Only bounded JSON from the
// adapter is ever returned to a client. npm's raw logs stay private.
fn run(cmd: &mut Command, seconds: u64) -> Result<(bool, Vec<u8>), String> {
    let mut out = tempfile::tempfile().map_err(|_| IO_ERROR)?;
    let mut err = tempfile::tempfile().map_err(|_| IO_ERROR)?;
    let mut child = cmd
        .stdout(out.try_clone().map_err(|_| IO_ERROR)?)
        .stderr(err.try_clone().map_err(|_| IO_ERROR)?)
        .spawn()
        .map_err(|_| NEED_NODE)?;
    let start = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if start.elapsed() < Duration::from_secs(seconds) => {
                thread::sleep(Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(
                    "Board command timed out. Check status or inspect syncs before retrying."
                        .into(),
                );
            }
        }
    };
    let stream = if success { &mut out } else { &mut err };
    let limit = if success { 2 * 1024 * 1024 } else { 4096 };
    let mut data = Vec::new();
    stream.rewind().map_err(|_| IO_ERROR)?;
    stream
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| IO_ERROR)?;
    if data.len() > limit as usize {
        return Err("Board command returned too much output.".into());
    }
    Ok((success, data))
}

fn node_ready() -> bool {
    let Ok(mut node) = command("node", &env::temp_dir(), false) else {
        return false;
    };
    // import.meta.main guards both embedded entry points.
    run(
        node.args([
            "--input-type=module",
            "-e",
            "process.exit(typeof import.meta.main === 'boolean' ? 0 : 1)",
        ]),
        5,
    )
    .is_ok_and(|(ok, _)| ok)
}

fn install(dir: &Path) -> Result<(), String> {
    if installed(dir) {
        return Ok(());
    }
    if dir.exists() || dir.is_symlink() {
        return Err(
            "The cached Board adapter is incomplete. Remove its cache directory and retry setup."
                .into(),
        );
    }
    let parent = dir.parent().ok_or(IO_ERROR)?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(parent).map_err(|_| IO_ERROR)?;
    if parent.is_symlink() {
        return Err(IO_ERROR.into());
    }
    let staging = tempfile::tempdir_in(parent).map_err(|_| IO_ERROR)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(staging.path(), fs::Permissions::from_mode(0o700))
            .map_err(|_| IO_ERROR)?;
    }
    for (name, contents) in FILES {
        fs::write(staging.path().join(name), contents).map_err(|_| IO_ERROR)?;
    }
    let home = tempfile::tempdir_in(parent).map_err(|_| IO_ERROR)?;
    let mut npm = command("npm", staging.path(), false)?;
    npm.env("HOME", home.path()).args([
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--fetch-retries=1",
    ]);
    if !run(&mut npm, 120)?.0 || !installed(staging.path()) {
        return Err(
            "Board installation failed. Check Node, npm and access to registry.npmjs.org.".into(),
        );
    }
    let mut probe = command("node", staging.path(), false)?;
    let (loaded, _) = run(
        probe.args([
            "--input-type=module",
            "-e",
            "await import('./bridge.mjs'); await import('./managed.mjs'); await import('./inspector.mjs')",
        ]),
        8,
    )?;
    if !loaded {
        return Err(
            "Installed Board SDK failed its local import check. Verify the Node version.".into(),
        );
    }
    // Another setup may have finished first. Never replace a working install.
    if fs::rename(staging.path(), dir).is_err() && !installed(dir) {
        return Err(IO_ERROR.into());
    }
    Ok(())
}

fn check(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 2048
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err("Board arguments must be nonempty and free of control characters or surrounding whitespace.".into());
    }
    Ok(())
}

// Request has only fixed fields. Pass each value as a single --flag=value
// argument, including values beginning with '-' or containing spaces.
fn arguments(request: &Request) -> Result<Vec<String>, String> {
    let fields = serde_json::to_value(request).map_err(|_| "Invalid Board request.")?;
    let mut args = vec![
        fields["operation"]
            .as_str()
            .ok_or("Invalid Board operation.")?
            .to_owned(),
    ];
    for (name, field) in fields.as_object().ok_or("Invalid Board request.")? {
        if name == "operation" {
            continue;
        }
        match field {
            Value::String(value) => {
                check(value)?;
                args.push(format!("--{}={value}", name.replace('_', "-")));
            }
            Value::Bool(true) => args.push(format!("--{name}")),
            _ => {}
        }
    }
    Ok(args)
}

fn execute(request: Request) -> Result<Value, String> {
    if matches!(request, Request::Setup {} | Request::Status {}) {
        let dir = adapter();
        let setup = matches!(request, Request::Setup {});
        let node = node_ready();
        let npm = command("npm", &env::temp_dir(), false).is_ok();
        if setup {
            let path = dir.as_ref().map_err(Clone::clone)?;
            if !node || (!installed(path) && !npm) {
                return Err(NEED_NODE.into());
            }
            install(path)?;
        }
        let package: Value = serde_json::from_slice(MANIFEST).expect("embedded package.json");
        return Ok(json!({
            "operation": if setup {"setup"} else {"status"},
            "version": package["dependencies"]["@vercel/board"],
            "installed": dir.is_ok_and(|dir| installed(&dir)), "node": node, "npm": npm
        }));
    }
    let remote = matches!(
        request,
        Request::Inspect { .. }
            | Request::Create { apply: true, .. }
            | Request::Remove { apply: true, .. }
    );
    let args = arguments(&request)?;
    let preview;
    let dir;
    let cwd = if remote {
        dir = adapter()?;
        if !installed(&dir) {
            return Err(NEED_SETUP.into());
        }
        dir.as_path()
    } else {
        preview = tempfile::tempdir().map_err(|_| IO_ERROR)?;
        fs::write(preview.path().join("managed.mjs"), MANAGED).map_err(|_| IO_ERROR)?;
        preview.path()
    };
    let mut node = command("node", cwd, remote)?;
    let (ok, bytes) = run(node.arg("managed.mjs").args(args), 30)?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "Board adapter failed. Check Node and run factory board status.")?;
    if !ok {
        return Err(value["error"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 1024)
            .unwrap_or("Board operation failed. Inspect syncs before retrying.")
            .to_owned());
    }
    Ok(value)
}

impl Service {
    pub fn board_sync(&self, request: Request) -> Result<Value, String> {
        self.board_request(request, Some(std::process::id()))
    }

    // A one-shot CLI/dispatch process exits as soon as it returns the URL.
    pub(super) fn board_sync_once(&self, request: Request) -> Result<Value, String> {
        self.board_request(request, None)
    }

    fn board_request(&self, request: Request, parent: Option<u32>) -> Result<Value, String> {
        match request {
            Request::Inspector { .. } | Request::InspectorStatus {} | Request::InspectorStop {} => {
                inspector::operate(&self.path, request, parent)
            }
            _ => execute(request),
        }
    }
}

/// Trusted local operator only. The foreground listener forwards task commands
/// to this executable and project through the same CLI used by the operator.
pub fn run_bridge(config: &Path, workspace: Option<&str>, args: &BridgeArgs) -> Result<(), String> {
    let dir = adapter()?;
    if !installed(&dir) {
        return Err(NEED_SETUP.into());
    }
    let path = config
        .canonicalize()
        .map_err(|_| "Cannot read the Factory project.")?;
    let cfg = Config::load(&path)?;
    let workspace = match workspace {
        Some(id) => cfg.workspace(id)?,
        None if cfg.workspaces.len() == 1 => &cfg.workspaces[0],
        _ => return Err("Choose a workspace with --workspace ID.".into()),
    };
    let mut node = command("node", &dir, true)?;
    node.arg("bridge.mjs")
        .arg("--factory-bin")
        .arg(env::current_exe().map_err(|_| "Cannot locate Factory executable.")?)
        .arg("--config")
        .arg(path);
    for (key, value) in [
        ("scope", &args.scope),
        ("remote", &args.remote),
        ("channel", &args.channel),
        ("workspace", &workspace.id),
        ("board", &args.board),
    ] {
        check(value)?;
        node.arg(format!("--{key}={value}"));
    }
    for pair in &args.publish {
        check(pair)?;
        node.arg(format!("--publish={pair}"));
    }
    if let Some(source) = &args.sync_source {
        check(source)?;
        node.arg(format!("--sync-source={source}"));
    }
    if args.once {
        node.arg("--once");
    }
    if let Some(file) = env::var_os("FACTORY_SESSIONS") {
        node.env(
            "FACTORY_SESSIONS",
            Path::new(&file)
                .canonicalize()
                .map_err(|_| "Check FACTORY_SESSIONS.")?,
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(format!("Cannot launch Board listener: {}", node.exec()))
    }
    #[cfg(not(unix))]
    {
        if node.status().is_ok_and(|s| s.success()) {
            Ok(())
        } else {
            Err("Board listener stopped with an error.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_arguments_keep_data_separate_from_flags() {
        let mut request = json!({
            "operation":"create", "scope":"team_demo", "remote":"Test Board",
            "channel":"issues", "provider":"linear", "connector":"--apply"
        });
        let parsed: Request = serde_json::from_value(request.clone()).unwrap();
        let args = arguments(&parsed).unwrap();
        assert!(args.contains(&"--remote=Test Board".into()));
        assert!(args.contains(&"--connector=--apply".into()));
        assert!(!args.contains(&"--apply".into()));
        request["apply"] = json!(true);
        let parsed = serde_json::from_value(request.clone()).unwrap();
        assert!(arguments(&parsed).unwrap().contains(&"--apply".into()));
        request["token"] = json!("test");
        assert!(serde_json::from_value::<Request>(request).is_err());
        assert!(check("line\nbreak").is_err());
        for operation in ["setup", "status"] {
            assert!(
                serde_json::from_value::<Request>(json!({
                    "operation":operation, "unexpected": true
                }))
                .is_err()
            );
        }
    }

    #[test]
    fn cache_requires_all_embedded_sources_to_match() {
        let staging = tempfile::tempdir().unwrap();
        let path = staging.path();
        let sdk = path.join("node_modules/@vercel/board/dist");
        fs::create_dir_all(&sdk).unwrap();
        fs::write(sdk.join("index.node.mjs"), "").unwrap();
        for (name, bytes) in FILES {
            fs::write(path.join(name), bytes).unwrap();
        }
        assert!(installed(path));
        fs::write(path.join("managed.mjs"), "changed").unwrap();
        assert!(!installed(path));
    }

    #[test]
    fn offline_preview_uses_the_embedded_adapter() {
        // The Rust-only distribution can build and test without Node.
        if !node_ready() {
            return;
        }
        let request: Request = serde_json::from_value(json!({
            "operation":"create", "scope":"team_demo", "remote":"Test Board",
            "channel":"issues", "provider":"slack", "slack_channel":"#alerts"
        }))
        .unwrap();
        let preview = execute(request).unwrap();
        assert_eq!(preview["result"], "preview");
        assert_eq!(preview["plan"]["slack"]["app"], "slack/vercel");
        assert_eq!(preview["plan"]["slack"]["channel"], "#alerts");
    }
}
