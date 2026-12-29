//! Owner-only chat uses fixed provider operations, never commands from a factory definition.
//! The caller supplies the conversation and owns cancellation. No CLI thread is resumed.
pub(crate) mod agents;
mod claude;
mod openrouter;
pub(crate) mod pi;
use agents::{AGENTS, agent_cli};

use crate::{engine::LIMIT, model::LOCAL_EFFORTS as EFFORTS};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::{sleep, timeout},
};

const MODELS: &[&str] = &[
    "default",
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.4",
    "gpt-5.4-mini",
];
const PROBE: Duration = Duration::from_secs(4);
const TURN: Duration = Duration::from_secs(150);
const LOGIN: &str =
    "Sign in with ChatGPT on the Factory host using codex login, then refresh models.";
const LOCAL: &str = "Start local Ollama and install a chat model with ollama pull.";
const DISABLED: &str = "Set FACTORY_OLLAMA=1 on the Factory host to use local models.";
const CANCELLED: &str = "Chat cancelled.";
const FAILED: &str =
    "Chat provider failed. Check the selected model and the CLI on the Factory host.";
const TOO_LONG: &str = "Chat provider output exceeded its limit.";

const INVALID_MODEL: &str = "Choose a listed Codex model.";
pub(super) const INVALID_EFFORT: &str =
    "Choose a reasoning effort supported by this model or use its default.";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: String,
    name: String,
    efforts: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_effort: Option<&'static str>,
}

pub(super) fn valid_codex_id(id: &str) -> bool {
    id.len() <= 160
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !id.contains("..")
}

// The bundled JSON also contains system prompts, feature flags and model
// instructions. Return only the fields used by the picker, never raw rows.
fn catalog(raw: &str) -> Vec<Model> {
    let fallback = |id: &str| Model {
        id: id.to_owned(),
        name: if id == "default" {
            "Codex default".into()
        } else {
            id.to_owned()
        },
        efforts: vec![],
        default_effort: None,
    };
    let mut models = vec![fallback("default")];
    if let Ok(data) = serde_json::from_str::<Value>(raw)
        && let Some(rows) = data["models"].as_array()
    {
        for row in rows {
            let Some(id) = row["slug"].as_str() else {
                continue;
            };
            if row["visibility"] != "list"
                || !valid_codex_id(id)
                || models.iter().any(|m| m.id == id)
            {
                continue;
            }
            let name = row["display_name"]
                .as_str()
                .map(str::trim)
                .filter(|v| {
                    !v.is_empty()
                        && v.len() <= 96
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-_ ()+/".contains(&b))
                })
                .unwrap_or(id);
            let levels = row["supported_reasoning_levels"].as_array();
            let efforts: Vec<_> = EFFORTS
                .iter()
                .copied()
                .filter(|&e| levels.is_some_and(|options| options.iter().any(|o| o["effort"] == e)))
                .collect();
            let default_effort = efforts
                .iter()
                .copied()
                .find(|&e| row["default_reasoning_level"] == e);
            models.push(Model {
                id: id.to_owned(),
                name: name.to_owned(),
                efforts,
                default_effort,
            });
            if models.len() >= 128 {
                break;
            }
        }
    }
    // Older clients and saved agents can still refer to these IDs. Don't
    // guess their effort support when the installed CLI lacks metadata.
    for &id in MODELS {
        if !models.iter().any(|m| m.id == id) {
            models.push(fallback(id))
        }
    }
    models
}

struct Host {
    path: OsString,
    home: Option<PathBuf>,
    codex_home: Option<PathBuf>,
    ollama: bool,
    claude: bool,
}

impl Host {
    fn current() -> Self {
        let path = env::var_os("PATH").unwrap_or_default();
        let absolute = |name| {
            env::var_os(name)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
        };
        Self {
            path: env::join_paths(env::split_paths(&path).filter(|p| p.is_absolute()))
                .unwrap_or_default(),
            home: absolute("HOME"),
            codex_home: absolute("CODEX_HOME"),
            claude: env::var_os("FACTORY_CLAUDE").is_some_and(|v| v == "1"),
            ollama: env::var_os("FACTORY_OLLAMA").is_some_and(|v| v == "1"),
        }
    }

    fn command(&self, program: &str, cwd: &Path) -> Result<Command, String> {
        let binary =
            super::cli_install::find(program, &self.path, self.home.as_deref()).ok_or(FAILED)?;
        let mut cmd = Command::new(binary);
        cmd.env_clear()
            .current_dir(cwd)
            .env("PATH", &self.path)
            .env("NO_COLOR", "1")
            .env("TMPDIR", cwd)
            .env("HOME", cwd);
        if program == "codex" {
            if let Some(home) = &self.home {
                cmd.env("HOME", home);
            }
            if let Some(home) = &self.codex_home {
                cmd.env("CODEX_HOME", home);
            }
        } else if matches!(program, "agent" | "claude")
            || AGENTS.iter().any(|a| a.program == program)
        {
            cmd.env("HOME", self.home.as_ref().ok_or(FAILED)?);
            if program == "claude" {
                cmd.env("ENABLE_CLAUDEAI_MCP_SERVERS", "false");
            }
            for key in ["USER", "LOGNAME", "SHELL", "LANG"] {
                if let Some(value) = env::var_os(key) {
                    cmd.env(key, value);
                }
            }
        } else {
            cmd.env("OLLAMA_HOST", "http://127.0.0.1:11434")
                .env("OLLAMA_NO_CLOUD", "1");
        }
        Ok(cmd)
    }

    async fn chatgpt(&self, cwd: &Path, cancel: &AtomicBool) -> Result<(), String> {
        let mut cmd = self.command("codex", cwd).map_err(|_| LOGIN)?;
        cmd.args(["login", "status"]);
        // The CLI writes status to stderr. Never include its diagnostics (which can
        // include a partial API key) in a response or a log.
        let status = run(cmd, None, cancel, PROBE).await.map_err(|_| LOGIN)?;
        let mut methods = status
            .lines()
            .map(str::trim)
            .filter(|s| s.starts_with("Logged in using "));
        if methods.next() == Some("Logged in using ChatGPT") && methods.next().is_none() {
            Ok(())
        } else {
            Err(LOGIN.into())
        }
    }

    async fn local_models(&self, cwd: &Path, cancel: &AtomicBool) -> Result<Vec<String>, String> {
        if !self.ollama {
            return Err(DISABLED.into());
        }
        let mut cmd = self.command("ollama", cwd).map_err(|_| LOCAL)?;
        cmd.arg("list");
        let listing = run(cmd, None, cancel, PROBE).await.map_err(|_| LOCAL)?;
        let mut models = Vec::new();
        for line in listing.lines().skip(1) {
            let mut fields = line.split_whitespace();
            let (Some(name), Some(_), Some(size)) = (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            // Ollama lists a dash for the size of a remote model, including aliases.
            if !size.starts_with(|c: char| c.is_ascii_digit())
                || name.len() > 160
                || !name.starts_with(|c: char| c.is_ascii_alphanumeric())
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._/-:".contains(&b))
                || name.contains("..")
                || name.to_ascii_lowercase().contains("cloud")
            {
                continue;
            }
            models.push(name.to_string());
        }
        if models.is_empty() {
            Err(LOCAL.into())
        } else {
            Ok(models)
        }
    }

    async fn models(&self, cwd: &Path, cancel: &AtomicBool) -> Vec<Model> {
        let Ok(mut cmd) = self.command("codex", cwd) else {
            return catalog("");
        };
        // Ask the installed CLI for its current catalog. Release-day models can
        // precede the bundled list. No project context or prompts are supplied.
        cmd.args(["debug", "models"]);
        if let Ok(raw) = run(cmd, None, cancel, PROBE).await
            && let Ok(data) = serde_json::from_str::<Value>(&raw)
            && data["models"]
                .as_array()
                .is_some_and(|rows| rows.iter().any(|m| m["visibility"] == "list"))
        {
            return catalog(&raw);
        }
        let Ok(mut cmd) = self.command("codex", cwd) else {
            return catalog("");
        };
        // Offline fallback requires neither an account nor a user profile.
        cmd.env("HOME", cwd)
            .env("CODEX_HOME", cwd.join("catalog-home"))
            .args(["debug", "models", "--bundled"]);
        let raw = run(cmd, None, cancel, PROBE).await.unwrap_or_default();
        catalog(&raw)
    }

    async fn check_model(
        &self,
        cwd: &Path,
        model: &str,
        effort: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        if !valid_codex_id(model) {
            return Err(INVALID_MODEL.into());
        }
        if effort.is_none() && MODELS.contains(&model) {
            return Ok(());
        }
        if effort.is_some_and(|v| model == "default" || !EFFORTS.contains(&v)) {
            return Err(INVALID_EFFORT.into());
        }
        let entry = self
            .models(cwd, cancel)
            .await
            .into_iter()
            .find(|m| m.id == model)
            .ok_or(INVALID_MODEL)?;
        if effort.is_some_and(|v| !entry.efforts.contains(&v)) {
            return Err(INVALID_EFFORT.into());
        }
        Ok(())
    }

    async fn discover(&self, cwd: &Path, connected: &[&str]) -> Result<Value, String> {
        let cancel = AtomicBool::new(false);
        let [orca, antigravity, cursor, hermes, grok] = AGENTS;
        let connection = async |agent: agents::AgentCli| {
            if connected.contains(&agent.id) {
                let mut row = agent.discover(self, cwd, &cancel).await;
                row["connected"] = json!(true);
                row
            } else {
                Value::Null
            }
        };
        let (codex, ollama, claude, orca, antigravity, cursor, hermes, grok, router) = tokio::join!(
            self.chatgpt(cwd, &cancel),
            self.local_models(cwd, &cancel),
            self.claude_provider(cwd, &cancel),
            connection(orca),
            antigravity.discover(self, cwd, &cancel),
            connection(cursor),
            connection(hermes),
            grok.discover(self, cwd, &cancel),
            openrouter::discover(),
        );
        let catalog = if codex.is_ok() {
            self.models(cwd, &cancel).await
        } else {
            catalog("")
        };
        let ids: Vec<_> = catalog.iter().map(|entry| &entry.id).collect();
        let mut providers = vec![
            json!({"id":"codex","name":"Codex","models":ids,"catalog":catalog,"available":codex.is_ok(),
             "detail":codex.err().unwrap_or_else(||"Signed in with ChatGPT. Model access depends on your plan.".into())}),
            json!({"id":"ollama","name":"Ollama","available":ollama.is_ok(),
             "detail":ollama.as_ref().err().map(String::as_str).unwrap_or("Installed models on this host."),
             "models":ollama.unwrap_or_default()}),
            claude,
            orca,
            antigravity,
            cursor,
            hermes,
            grok,
            router,
        ];
        for row in &mut providers {
            let Some(id @ ("codex" | "claude")) = row["id"].as_str() else {
                continue;
            };
            let on_path = super::cli_install::find(id, &self.path, None);
            let in_path = on_path.is_some();
            let binary = on_path.or_else(|| {
                super::cli_install::find(id, std::ffi::OsStr::new(""), self.home.as_deref())
            });
            if id == "codex"
                && let Some(path) = binary.as_deref().and_then(Path::to_str)
            {
                row["cliPath"] = json!(path);
            }
            if row["available"] == true || in_path {
                continue;
            }
            if binary.is_none() {
                row["installCli"] = row["id"].clone();
                row["detail"] = json!(if row["id"] == "claude" && !self.claude {
                    "Claude Code is missing on this host. After installation, start Factory with FACTORY_CLAUDE=1 on your personal machine to enable chat."
                } else {
                    "Factory can install this CLI in ~/.local/bin for the user running the server."
                });
            } else if row["detail"] == LOGIN {
                row["detail"] = json!(
                    "Sign in with ChatGPT on the Factory host using ~/.local/bin/codex login, then refresh models."
                );
            } else if row["detail"] == claude::LOGIN {
                row["detail"] = json!(
                    "Sign in on the Factory host using ~/.local/bin/claude auth login, then refresh models."
                );
            }
        }
        providers.retain(|p| !p.is_null());
        Ok(Value::Array(providers))
    }

    async fn reply(
        &self,
        cwd: &Path,
        provider: &str,
        model: &str,
        effort: Option<&str>,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        if prompt.trim().is_empty() || prompt.len() > 256 * 1024 {
            return Err("Enter a prompt up to 256 KiB.".into());
        }
        let answer = match provider {
            "openrouter" => openrouter::reply(model, effort, prompt, cancel).await?,
            "codex" => {
                self.check_model(cwd, model, effort, cancel).await?;
                self.chatgpt(cwd, cancel).await?;
                let mut cmd = self.command("codex", cwd)?;
                cmd.args([
                    "exec",
                    "--ephemeral",
                    "--ignore-user-config",
                    "--sandbox",
                    "read-only",
                    "--skip-git-repo-check",
                    "--json",
                ]);
                for option in [
                    r#"forced_login_method="chatgpt""#,
                    r#"model_provider="openai""#,
                    r#"approval_policy="never""#,
                    r#"web_search="disabled""#,
                    "project_doc_max_bytes=0",
                    "mcp_servers={}",
                ] {
                    cmd.args(["-c", option]);
                }
                for feature in [
                    "shell_tool",
                    "unified_exec",
                    "apps",
                    "plugins",
                    "hooks",
                    "browser_use",
                    "computer_use",
                    "image_generation",
                    "view_image",
                    "multi_agent",
                    "multi_agent_v2",
                    "memories",
                    "skill_mcp_dependency_install",
                    "code_mode",
                ] {
                    cmd.args(["--disable", feature]);
                }
                if model != "default" {
                    cmd.args(["--model", model]);
                }
                if let Some(value) = effort {
                    cmd.arg("-c")
                        .arg(format!(r#"model_reasoning_effort="{value}""#));
                }
                cmd.arg("-");
                let events = run(cmd, Some(prompt), cancel, TURN).await?;
                let mut last = None;
                let mut completed = false;
                for line in events.lines() {
                    let event: Value = serde_json::from_str(line).map_err(|_| FAILED)?;
                    match event["type"].as_str() {
                        Some("item.completed") if event["item"]["type"] == "agent_message" => {
                            last = event["item"]["text"].as_str().map(str::to_owned);
                        }
                        Some("turn.completed") => completed = true,
                        Some("turn.failed") => return Err(FAILED.into()),
                        _ => {}
                    }
                }
                last.filter(|_| completed).ok_or(FAILED)?
            }
            "claude" => {
                self.claude_reply(cwd, model, effort, prompt, cancel)
                    .await?
            }
            "ollama" => {
                if effort.is_some() {
                    return Err(INVALID_EFFORT.into());
                }
                let installed = self.local_models(cwd, cancel).await?;
                if !installed.iter().any(|id| id == model) {
                    return Err("Choose an installed local Ollama model.".into());
                }
                // Multimodal versions of 'ollama run' interpret paths in stdin as
                // file attachments, even when the caller only intended text.
                let lower = prompt.to_ascii_lowercase();
                if lower.contains(['/', '\\'])
                    && [".png", ".jpg", ".jpeg", ".webp", ".wav"]
                        .iter()
                        .any(|ext| lower.contains(ext))
                {
                    return Err(
                        "Remove image and audio paths before sending text to Ollama.".into(),
                    );
                }
                let mut cmd = self.command("ollama", cwd)?;
                cmd.args(["run", model, "--nowordwrap", "--hidethinking"]);
                run(cmd, Some(prompt), cancel, TURN).await?
            }
            id => {
                agent_cli(id)
                    .ok_or("Unknown chat provider.")?
                    .reply(self, cwd, model, effort, prompt, cancel)
                    .await?
            }
        };
        if answer.len() > LIMIT {
            return Err(TOO_LONG.into());
        }
        let clean: String = answer
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .collect();
        if clean.trim().is_empty() {
            return Err(FAILED.into());
        }
        Ok(clean.trim().to_string())
    }
}

async fn read(mut stream: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    (&mut stream)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| FAILED)?;
    if bytes.len() > limit {
        return Err(TOO_LONG.into());
    }
    Ok(bytes)
}

async fn cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::Relaxed) {
        sleep(Duration::from_millis(30)).await;
    }
}

async fn run(
    mut cmd: Command,
    input: Option<&str>,
    cancel: &AtomicBool,
    deadline: Duration,
) -> Result<String, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    #[cfg(unix)]
    cmd.process_group(0);
    // Catalogs include per-model prompts and already exceed the ordinary
    // session stream limit. Keep this exception specific to catalog probes.
    let output_limit = if cmd.as_std().get_args().take(2).eq(["debug", "models"]) {
        4 * 1024 * 1024
    } else {
        8 * LIMIT
    };
    let capture_status = cmd
        .as_std()
        .get_args()
        .next()
        .is_some_and(|arg| arg == "login");
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if capture_status {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(|_| FAILED)?;
    let mut stdin = child.stdin.take().ok_or(FAILED)?;
    let stdout = child.stdout.take().ok_or(FAILED)?;
    let stderr = child.stderr.take();
    let exchange = async {
        let send = async move {
            if let Some(text) = input {
                stdin
                    .write_all(text.as_bytes())
                    .await
                    .map_err(|_| FAILED.to_string())?
            }
            drop(stdin);
            Ok::<(), String>(())
        };
        let diagnostic = async {
            match stderr {
                Some(pipe) => read(pipe, 4096).await,
                None => Ok(Vec::new()),
            }
        };
        let (_, mut out, err) = tokio::try_join!(send, read(stdout, output_limit), diagnostic)?;
        if !child.wait().await.map_err(|_| FAILED)?.success() {
            return Err(FAILED.to_string());
        }
        if !err.is_empty() {
            out.push(b'\n');
            out.extend(err)
        }
        String::from_utf8(out).map_err(|_| FAILED.to_string())
    };
    let result = tokio::select! {
        value = timeout(deadline, exchange) => value.unwrap_or_else(|_| Err("Chat provider timed out.".into())),
        _ = cancelled(cancel) => Err(CANCELLED.into()),
    };
    if result.is_err() && child.id().is_some() {
        // npm launchers may have started a native CLI subprocess.
        #[cfg(unix)]
        if let Some(id) = child.id() {
            let _ = Command::new("/bin/kill")
                .env_clear()
                .args(["-KILL", &format!("-{id}")])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
        let _ = child.kill().await;
    }
    result
}

// Also usable by callers already inside a Tokio runtime.
fn blocking<T: Send>(
    work: impl FnOnce(&tokio::runtime::Runtime, &Path) -> Result<T, String> + Send,
) -> Result<T, String> {
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let cwd = tempfile::tempdir().map_err(|_| FAILED)?;
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| FAILED)?;
                work(&rt, cwd.path())
            })
            .join()
            .map_err(|_| FAILED)?
    })
}

pub(super) fn probe_agent(id: &str) -> Result<Value, String> {
    let agent = agent_cli(id).ok_or("Unknown agent.")?;
    blocking(|rt, cwd| {
        Ok(rt.block_on(agent.discover(&Host::current(), cwd, &AtomicBool::new(false))))
    })
}

pub(super) fn codex_efforts() -> Value {
    blocking(|rt, cwd| {
        let catalog = rt.block_on(Host::current().models(cwd, &AtomicBool::new(false)));
        Ok(Value::Object(
            catalog
                .into_iter()
                .filter(|m| !m.efforts.is_empty())
                .map(|m| (m.id, json!(m.efforts)))
                .collect(),
        ))
    })
    .unwrap_or(Value::Null)
}

pub fn providers(connected: &[&str]) -> Result<Value, String> {
    blocking(|rt, cwd| rt.block_on(Host::current().discover(cwd, connected)))
}

// Validate explicit selections before persisting a pending turn. Check again
// at execution so a changed CLI cannot run a stale or unsupported selection.
pub(super) fn validate_selection(
    provider: &str,
    model: &str,
    effort: Option<&str>,
) -> Result<(), String> {
    match provider {
        "openrouter" => blocking(|rt, _| rt.block_on(openrouter::check(model, effort))),
        "codex" if effort.is_none() && MODELS.contains(&model) => Ok(()),
        "codex" => blocking(|rt, cwd| {
            rt.block_on(Host::current().check_model(cwd, model, effort, &AtomicBool::new(false)))
        }),
        "claude" => blocking(|rt, cwd| {
            rt.block_on(Host::current().check_claude(cwd, model, effort, &AtomicBool::new(false)))
        }),
        "ollama" if effort.is_some() => Err(INVALID_EFFORT.into()),
        "ollama" if !model.is_empty() && model.len() <= 160 => Ok(()),
        id => {
            let agent = agent_cli(id).ok_or("Choose a valid chat provider and model.")?;
            blocking(|rt, cwd| {
                rt.block_on(agent.check(
                    &Host::current(),
                    cwd,
                    model,
                    effort,
                    &AtomicBool::new(false),
                ))
                .map(|_| ())
            })
        }
    }
}

pub fn answer(
    provider: &str,
    model: &str,
    effort: Option<&str>,
    prompt: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    // Canvas workers must never launch a personal Claude Code session.
    if provider == "claude" {
        return Err("Claude Code is available only in owner chat.".into());
    }
    answer_with_effort(provider, model, effort, prompt, cancel)
}

pub(super) fn answer_with_effort(
    provider: &str,
    model: &str,
    effort: Option<&str>,
    prompt: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let result = blocking(|rt, cwd| {
        rt.block_on(Host::current().reply(cwd, provider, model, effort, prompt, cancel))
    });
    if cancel.load(Ordering::Relaxed) {
        Err(CANCELLED.into())
    } else {
        result
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    pub(super) fn fake(dir: &Path, name: &str, script: &str) -> Host {
        let exe = dir.join(name);
        fs::write(&exe, format!("#!/bin/sh\nset -eu\n{script}\n")).unwrap();
        fs::set_permissions(exe, fs::Permissions::from_mode(0o700)).unwrap();
        Host {
            path: dir.as_os_str().to_owned(),
            home: Some(dir.to_owned()),
            codex_home: None,
            ollama: true,
            claude: false,
        }
    }

    #[tokio::test]
    async fn refreshed_models_precede_the_bundled_catalog() {
        let dir = tempfile::tempdir().unwrap();
        let host = fake(
            dir.path(),
            "codex",
            r#"
case "$*" in
'debug models') echo '{"models":[{"slug":"gpt-6.3-astra","visibility":"list","display_name":"GPT-6.3-Astra","supported_reasoning_levels":[{"effort":"high"}]}]}';;
'debug models --bundled') echo '{"models":[{"slug":"older","visibility":"list"}]}';;
*) exit 1;;
esac"#,
        );
        let rows = host.models(dir.path(), &AtomicBool::new(false)).await;
        assert_eq!(rows[1].name, "GPT-6.3-Astra");
        assert_eq!(rows[1].efforts, ["high"]);
        assert!(!rows.iter().any(|r| r.id == "older"));
    }

    #[tokio::test]
    async fn bundled_models_are_filtered_and_effort_is_pinned() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let cancel = AtomicBool::new(false);
        let raw = json!({"models":[
            {"slug":"gpt-demo","display_name":"GPT Demo","visibility":"list",
             "instructions":"private".repeat(145000),
             "supported_reasoning_levels":[{"effort":"max","description":"internal"},{"effort":"medium"},{"effort":"ultra"},{"effort":"medium"},{"effort":"delegation"}],
             "default_reasoning_level":"medium"},
            {"slug":"gpt-demo","visibility":"list"},
            {"slug":"private-model","visibility":"hide"},
            {"slug":"--unsafe","visibility":"list"},
            {"slug":"future","visibility":"list","display_name":"unsafe\ntext","default_reasoning_level":"high"}
        ]});
        fs::write(cwd.join("catalog.json"), raw.to_string()).unwrap();
        let host = fake(
            cwd,
            "codex",
            r#"
case "$*" in
  'login status') echo 'Logged in using ChatGPT' >&2; exit 0;;
  'debug models --bundled') /bin/cat catalog.json; exit 0;;
  exec*) ;;
  *) exit 1;;
esac
case "$*" in *'--model gpt-demo -c model_reasoning_effort="max" -') ;; *) exit 2;; esac
[ "$(/bin/cat)" = 'prompt' ]
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Draft"}}'
echo '{"type":"turn.completed"}'
"#,
        );
        let provider = &host.discover(cwd, &[]).await.unwrap()[0];
        let models = provider["models"].as_array().unwrap();
        assert_eq!(models[0], "default");
        assert_eq!(models.len(), MODELS.len() + 2);
        assert!(MODELS.iter().all(|&id| models.iter().any(|m| m == id)));
        assert_eq!(
            provider["catalog"][1],
            json!({"id":"gpt-demo","name":"GPT Demo","efforts":["medium","max"],"defaultEffort":"medium"})
        );
        assert_eq!(
            provider["catalog"][2],
            json!({"id":"future","name":"future","efforts":[]})
        );
        assert!(!provider.to_string().contains("private"));
        assert_eq!(
            host.reply(cwd, "codex", "gpt-demo", Some("max"), "prompt", &cancel)
                .await
                .unwrap(),
            "Draft"
        );
        for effort in ["ultra", "delegation", "high", "max\"", ""] {
            assert_eq!(
                host.check_model(cwd, "gpt-demo", Some(effort), &cancel)
                    .await
                    .unwrap_err(),
                INVALID_EFFORT
            );
        }
        assert_eq!(
            host.check_model(cwd, "private-model", None, &cancel)
                .await
                .unwrap_err(),
            INVALID_MODEL
        );
        assert_eq!(
            validate_selection("ollama", "example:latest", Some("low")).unwrap_err(),
            INVALID_EFFORT
        );
    }

    #[tokio::test]
    async fn old_cli_and_oversized_catalog_fall_back_without_guessing_efforts() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let cancel = AtomicBool::new(false);
        for script in [
            "exit 1",
            "echo 'not a catalog'",
            "/usr/bin/head -c 4300000 /dev/zero",
        ] {
            let host = fake(cwd, "codex", script);
            let result = host.models(cwd, &cancel).await;
            assert_eq!(
                result.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
                MODELS
            );
            assert!(
                result
                    .iter()
                    .all(|m| m.efforts.is_empty() && m.default_effort.is_none())
            );
            host.check_model(cwd, "gpt-5.4", None, &cancel)
                .await
                .unwrap();
            assert!(
                host.check_model(cwd, "gpt-5.4", Some("low"), &cancel)
                    .await
                    .is_err()
            );
        }
    }

    #[tokio::test]
    async fn uses_chatgpt_only_and_extracts_the_last_assistant_message() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path();
        let cancel = AtomicBool::new(false);
        let host = fake(
            cwd,
            "codex",
            r#"
[ -z "${OPENAI_API_KEY:-}${CODEX_API_KEY:-}${FACTORY_PASSWORD:-}" ]
[ "$TMPDIR" = "$HOME" ]
if [ "$*" = 'login status' ]; then echo 'Logged in using ChatGPT' >&2; exit 0; fi
[ "$1" = exec ]
for flag in '--ephemeral' '--ignore-user-config' '--sandbox read-only' '--skip-git-repo-check' '--disable shell_tool' '--disable apps' '--disable plugins' 'web_search="disabled"' 'forced_login_method="chatgpt"' '--json'; do
  case "$*" in *"$flag"*) ;; *) exit 1;; esac
done
case "$*" in *private*|*--model*) exit 2;; esac
[ "$(/bin/cat)" = 'private prompt' ]
echo 'private diagnostic' >&2
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Interim answer"}}'
echo '{"type":"item.completed","item":{"type":"reasoning","text":"private"}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Final answer"}}'
echo '{"type":"turn.completed"}'
"#,
        );
        assert_eq!(host.discover(cwd, &[]).await.unwrap()[0]["available"], true);
        assert_eq!(
            host.reply(cwd, "codex", "default", None, "private prompt", &cancel)
                .await
                .unwrap(),
            "Final answer"
        );
        assert!(
            host.reply(cwd, "codex", "--help", None, "no", &cancel)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn rejects_key_login_without_executing_or_disclosing_status() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let host = fake(
            cwd,
            "codex",
            r#"
[ "$1" = login ] || echo called > unexpected
echo "Logged in using an API key - private" >&2
"#,
        );
        let list = host.discover(cwd, &[]).await.unwrap();
        assert_eq!(list[0]["available"], false);
        assert_eq!(list[0]["cliPath"], json!(cwd.join("codex")));
        assert!(list[0].get("installCli").is_none());
        assert!(!list.to_string().contains("private"));
        let denied = host
            .reply(
                cwd,
                "codex",
                "default",
                None,
                "test",
                &AtomicBool::new(false),
            )
            .await;
        assert_eq!(denied.unwrap_err(), LOGIN);
        assert!(!cwd.join("unexpected").exists());
    }

    #[tokio::test]
    async fn rejects_uninstalled_cloud_and_attachment_requests() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let mut host = fake(
            cwd,
            "ollama",
            r#"
[ "$OLLAMA_HOST" = "http://127.0.0.1:11434" ] && [ "$OLLAMA_NO_CLOUD" = 1 ] || exit 1
if [ "$1" = list ]; then
  echo 'NAME ID SIZE MODIFIED'
  echo 'example:latest abcd 4.2 GB yesterday'
  echo 'hidden-remote aaaa - yesterday'
  echo 'model:cloud bbbb 9 GB yesterday'
  echo 'private-diagnostic sample 3 GB yesterday' >&2
  exit 0
fi
[ "$*" = 'run example:latest --nowordwrap --hidethinking' ]
/bin/cat
"#,
        );
        let cancel = AtomicBool::new(false);
        assert_eq!(
            host.discover(cwd, &[]).await.unwrap()[1]["models"],
            json!(["example:latest"])
        );
        assert_eq!(
            host.reply(cwd, "ollama", "example:latest", None, "test", &cancel)
                .await
                .unwrap(),
            "test"
        );
        for (model, prompt) in [
            ("unknown", "hello"),
            ("model:cloud", "hello"),
            ("example:latest", "See /tmp/foo.png"),
        ] {
            assert!(
                host.reply(cwd, "ollama", model, None, prompt, &cancel)
                    .await
                    .is_err()
            );
        }
        host.ollama = false;
        assert_eq!(host.local_models(cwd, &cancel).await.unwrap_err(), DISABLED);
    }

    #[tokio::test]
    async fn cancellation_timeout_and_output_limit_stop_processes() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let host = fake(
            cwd,
            "ollama",
            r#"
if [ "$1" = flood ]; then /usr/bin/head -c 600000 /dev/zero; exit 0; fi
/bin/sleep 60 &
echo "$!" > child
wait
"#,
        );
        let cancel = AtomicBool::new(false);
        let cmd = |arg: &str| {
            let mut cmd = host.command("ollama", cwd).unwrap();
            cmd.arg(arg);
            cmd
        };
        assert_eq!(
            run(cmd("flood"), None, &cancel, PROBE).await.unwrap_err(),
            TOO_LONG
        );
        let timeout = run(cmd("timeout"), None, &cancel, Duration::from_millis(100))
            .await
            .unwrap_err();
        assert!(timeout.contains("timed out"));
        let (response, ()) = tokio::join!(run(cmd("wait"), None, &cancel, PROBE), async {
            sleep(Duration::from_millis(50)).await;
            cancel.store(true, Ordering::Relaxed);
        });
        assert_eq!(response.unwrap_err(), CANCELLED);
        let pid = fs::read_to_string(cwd.join("child")).unwrap();
        for _ in 0..20 {
            if !Command::new("/bin/kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .await
                .unwrap()
                .success()
            {
                return;
            }
            sleep(Duration::from_millis(20)).await;
        }
        panic!("cancelled child still running")
    }
}
