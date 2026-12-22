//! Local, owner-initiated agent setup. Only Factory chooses the MCP executable,
//! arguments, skill contents and registry keys.
use super::{Action, Service};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Value, json};

use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Client {
    Codex,
    Claude,
    T3,
}

impl Service {
    pub fn install_agent(&self, client: Client, write: bool) -> Result<Value, String> {
        // Prevent simultaneous clicks from racing the user-level registry
        // check and add. Regular edits and running workers remain independent.
        let lock = fs::File::create(self.directory.join("agent-install.lock"))
            .map_err(|_| "Cannot open the agent setup lock.")?;
        lock.try_lock()
            .map_err(|_| "Agent setup is already in progress. Retry shortly.")?;
        let profile = self.execute(Action::Connection)?;
        install(profile, client, write)
    }
}

const SKILL: &str = include_str!("../../skills/build-factory/SKILL.md");
const HANDSHAKE: &[u8] = br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"factory-setup","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
"#;

#[derive(Deserialize)]
struct Server {
    command: String,
    args: Vec<String>,
}

fn install(profile: Value, client: Client, write: bool) -> Result<Value, String> {
    let (name, entry) = profile["mcpServers"]
        .as_object()
        .and_then(|s| s.iter().next())
        .ok_or("Factory could not generate a local server profile.")?;
    let mut server: Server =
        serde_json::from_value(entry.clone()).map_err(|_| "Invalid local server profile.")?;
    if write && server.args.last().is_some_and(|arg| arg == "--read-only") {
        server.args.pop();
    }
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("Set HOME to an absolute path to install the skill.")?;
    let dir = home
        .join(if matches!(client, Client::Claude) {
            ".claude"
        } else {
            ".agents"
        })
        .join("skills/build-factory");
    let skill = dir.join("SKILL.md");
    check_skill(&skill)?;
    // Use a clean directory to avoid loading a project's .mcp.json or local
    // settings when inspecting the user's registry. Never forward CLI output.
    let cwd = tempfile::tempdir().map_err(|_| "Cannot create a temporary setup directory.")?;
    let setup = Setup {
        name,
        server: &server,
        cwd: cwd.path(),
    };
    // Service is synchronous and can be called inside a Tokio runtime.
    std::thread::scope(|s| {
        s.spawn(|| {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| "Cannot start agent setup.")?;
            rt.block_on(async {
                timeout(Duration::from_secs(12), async {
                    setup.verify(write).await?;
                    match client {
                        Client::Codex => setup.codex().await?,
                        Client::Claude => setup.claude(&home).await?,
                        Client::T3 => {}
                    }
                    Ok::<(), String>(())
                })
                .await
                .map_err(|_| "Agent setup timed out. Check the client before retrying.")?
            })
        })
        .join()
        .map_err(|_| "Agent setup stopped unexpectedly.")?
    })?;
    install_skill(&skill)?;
    Ok(json!({
        "name":name, "skill":skill, "verified":true, "registered":!matches!(client,Client::T3),
        "server":{"command":server.command, "args":server.args}
    }))
}

fn check_skill(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Ok(meta) if meta.is_file() && meta.len() == SKILL.len() as u64
            && fs::read(path).is_ok_and(|bytes| bytes == SKILL.as_bytes()) => Ok(true),
        _ => Err("The build-factory skill already exists and differs or cannot be read. Move it aside before installing.".into()),
    }
}

fn install_skill(path: &Path) -> Result<(), String> {
    if check_skill(path)? {
        return Ok(());
    }
    let dir = path
        .parent()
        .ok_or("The skill path needs a parent directory.")?;
    let fail = "Could not install the build-factory skill. Check permissions and retry.";
    fs::create_dir_all(dir).map_err(|_| fail)?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| fail)?;
    file.write_all(SKILL.as_bytes()).map_err(|_| fail)?;
    // Concurrent installs may publish identical contents. Never follow or
    // replace an existing SKILL.md, even if it appeared during registration.
    if file.persist_noclobber(path).is_err() && !check_skill(path)? {
        return Err(fail.into());
    }
    Ok(())
}

struct Setup<'a> {
    name: &'a str,
    server: &'a Server,
    cwd: &'a Path,
}

impl Setup<'_> {
    fn command(&self, program: &str) -> Command {
        let binary = super::cli_install::find(
            program,
            &env::var_os("PATH").unwrap_or_default(),
            env::var_os("HOME").as_deref().map(Path::new),
        );
        let mut cmd = Command::new(binary.unwrap_or_else(|| program.into()));
        cmd.current_dir(self.cwd)
            .env_remove("OPENROUTER_API_KEY")
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .env("DISABLE_AUTOUPDATER", "1");
        cmd
    }

    async fn verify(&self, write: bool) -> Result<(), String> {
        let fail = "Factory MCP verification failed. Check the project and executable.";
        let mut child = self
            .command(&self.server.command)
            .args(&self.server.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| fail)?;
        child
            .stdin
            .take()
            .ok_or(fail)?
            .write_all(HANDSHAKE)
            .await
            .map_err(|_| fail)?;
        let out = child.wait_with_output().await.map_err(|_| fail)?;
        let mut replies = serde_json::Deserializer::from_slice(&out.stdout).into_iter::<Value>();
        let init = replies.next().and_then(Result::ok).ok_or(fail)?;
        let list = replies.next().and_then(Result::ok).ok_or(fail)?;
        let tools = list["result"]["tools"].as_array().ok_or(fail)?;
        let has = |name: &str| tools.iter().any(|t| t["name"] == name);
        if !out.status.success()
            || init["id"] != 1
            || !init["result"]["capabilities"]["tools"].is_object()
            || list["id"] != 2
            || !has("factory_state")
            || !has("factory_design")
            || !has("factory_preview")
            || has("factory_save") != write
        {
            return Err(fail.into());
        }
        Ok(())
    }

    fn conflict(&self, removal: &str) -> String {
        format!(
            "An existing MCP profile conflicts with this setup. Review it first. To replace it, run {removal} {} and reconnect.",
            self.name
        )
    }

    async fn codex_get(&self) -> Result<Option<Value>, String> {
        let out = self
            .command("codex")
            .args(["mcp", "get", self.name, "--json"])
            .output()
            .await
            .map_err(
                |_| "Check Settings → Codex or run factory install-cli codex on the Factory host.",
            )?;
        if out.status.success() {
            return serde_json::from_slice(&out.stdout)
                .map(Some)
                .map_err(|_| "Could not verify the Codex profile.".into());
        }
        let absent = format!("Error: No MCP server named '{}' found.", self.name);
        if out.status.code() == Some(1) && String::from_utf8_lossy(&out.stderr).trim() == absent {
            return Ok(None);
        }
        Err("Could not inspect Codex settings. Check codex mcp get and retry.".into())
    }

    async fn codex(&self) -> Result<(), String> {
        let found = if let Some(found) = self.codex_get().await? {
            found
        } else {
            self.add("codex", &[]).await?;
            self.codex_get()
                .await?
                .ok_or("Codex did not save the server.")?
        };
        let t = &found["transport"];
        if found["name"] != self.name
            || found["enabled"] != true
            || !self.matches(t)
            || !t["cwd"].is_null()
            || !(t["env_vars"].is_null() || t["env_vars"] == json!([]))
            || !found["enabled_tools"].is_null()
            || !found["disabled_tools"].is_null()
        {
            return Err(self.conflict("codex mcp remove"));
        }
        Ok(())
    }

    fn matches(&self, entry: &Value) -> bool {
        entry["type"] == "stdio"
            && entry["command"] == self.server.command
            && entry["args"] == json!(self.server.args)
            && (entry["env"].is_null() || entry["env"] == json!({}))
    }

    async fn claude(&self, home: &Path) -> Result<(), String> {
        // Claude's get can launch a server. Check the stored command before
        // calling it, and never parse its space-joined Args as an argv array.
        let path = env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.to_owned())
            .join(".claude.json");
        let read = || -> Result<Option<Value>, String> {
            let fail = "Could not inspect Claude user settings.";
            let bytes = match fs::read(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                other => other.map_err(|_| fail)?,
            };
            let cfg: Value = serde_json::from_slice(&bytes).map_err(|_| fail)?;
            Ok(cfg["mcpServers"].get(self.name).cloned())
        };
        let entry = if let Some(current) = read()? {
            current
        } else {
            self.add("claude", &["--scope", "user"]).await?;
            read()?.ok_or("Claude Code did not save the user profile.")?
        };
        if !self.matches(&entry) {
            return Err(self.conflict("claude mcp remove --scope user"));
        }
        let out = self
            .command("claude")
            .args(["mcp", "get", self.name])
            .output()
            .await
            .map_err(|_| "Install Claude Code and make sure claude is on PATH.")?;
        let status = String::from_utf8_lossy(&out.stdout);
        if !out.status.success()
            || !status.contains("Scope: User config")
            || status.contains("Failed to connect")
            || !status
                .lines()
                .any(|line| line.trim() == format!("Command: {}", self.server.command))
            || !status
                .lines()
                .any(|line| line.trim() == format!("Args: {}", self.server.args.join(" ")))
        {
            return Err("Could not verify Claude Code's user profile.".into());
        }
        Ok(())
    }

    async fn add(&self, program: &str, scope: &[&str]) -> Result<(), String> {
        let out = self
            .command(program)
            .args(["mcp", "add"])
            .args(scope)
            .args([self.name, "--", &self.server.command])
            .args(&self.server.args)
            .output()
            .await
            .map_err(|_| format!("Install {program} and make sure it is on PATH."))?;
        if !out.status.success() {
            return Err(format!(
                "Could not add the {program} MCP server. Check for an existing profile and retry."
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_installation_preserves_local_changes() {
        let home = tempfile::tempdir().unwrap();
        let skill = home.path().join(".agents/skills/build-factory/SKILL.md");
        install_skill(&skill).unwrap();
        install_skill(&skill).unwrap();
        assert_eq!(fs::read_to_string(&skill).unwrap(), SKILL);
        fs::write(&skill, "My custom instructions").unwrap();
        assert!(install_skill(&skill).is_err());
        assert_eq!(
            fs::read_to_string(&skill).unwrap(),
            "My custom instructions"
        );
    }

    #[test]
    fn unexpected_transport_or_credentials_are_never_accepted() {
        let server = Server {
            command: "/tmp/factory".into(),
            args: vec!["mcp".into(), "--read-only".into()],
        };
        let setup = Setup {
            name: "factory-test",
            server: &server,
            cwd: Path::new("/"),
        };
        let mut spec = json!({"type":"stdio","command":server.command,"args":server.args,"env":{}});
        assert!(setup.matches(&spec));
        spec["env"] = json!({"SECRET":"private"});
        assert!(!setup.matches(&spec));
        spec["env"] = json!({});
        spec["args"] = json!(["mcp"]);
        assert!(!setup.matches(&spec));
        spec["args"] = json!(server.args);
        spec["command"] = json!("/another/executable");
        assert!(!setup.matches(&spec));
    }

    #[test]
    #[ignore = "requires cargo build and both Codex and Claude Code on PATH"]
    fn isolated_client_registration_and_handshake() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let binary = PathBuf::from(
            env::var_os("FACTORY_BIN").unwrap_or_else(|| "target/debug/factory".into()),
        )
        .canonicalize()
        .unwrap();
        let config = home.join("team's project.yaml");
        fs::write(&config, super::super::Template::Support.definition()).unwrap();
        for sub in ["codex", "claude"] {
            fs::create_dir(home.join(sub)).unwrap();
        }
        for client in ["t3", "codex", "claude"] {
            let mut cmd = std::process::Command::new(&binary);
            cmd.current_dir(home)
                .env_clear()
                .env("PATH", env::var_os("PATH").unwrap())
                .env("HOME", home)
                .env("CODEX_HOME", home.join("codex"))
                .env("CLAUDE_CONFIG_DIR", home.join("claude"))
                .arg("--config")
                .arg(&config)
                .args(["--json", "connect", client]);
            for _ in 0..2 {
                let out = cmd.output().unwrap();
                assert!(out.status.success(), "{client} setup failed");
                let report: Value = serde_json::from_slice(&out.stdout).unwrap();
                assert_eq!(report["registered"], client != "t3");
                assert_eq!(report["verified"], true);
                assert_eq!(report["server"]["args"][3], "--read-only");
                let skill = Path::new(report["skill"].as_str().unwrap());
                assert!(skill.starts_with(home));
                assert_eq!(fs::read_to_string(skill).unwrap(), SKILL);
            }
            let result = cmd.arg("--write").output().unwrap();
            assert_eq!(result.status.success(), client == "t3");
        }
    }
}
