//! Owner-only chat uses pinned CLI operations, never commands from a factory definition.
//! The caller supplies the conversation and owns cancellation. No CLI thread is resumed.
use crate::engine::LIMIT;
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

pub(super) const MODELS: &[&str] = &[
    "default",
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-5.4",
    "gpt-5.4-mini",
];
const PROBE: Duration = Duration::from_secs(4);
const TURN: Duration = Duration::from_secs(150);
const LOGIN: &str = "Install Codex CLI and sign in with ChatGPT using codex login.";
const LOCAL: &str = "Start local Ollama and install a chat model with ollama pull.";
const DISABLED: &str = "Set FACTORY_OLLAMA=1 on the Factory host to use local models.";
const CANCELLED: &str = "Chat cancelled.";
const FAILED: &str =
    "Chat provider failed. Check the selected model and the CLI on the Factory host.";
const TOO_LONG: &str = "Chat provider output exceeded its limit.";

struct Host {
    path: OsString,
    home: Option<PathBuf>,
    codex_home: Option<PathBuf>,
    ollama: bool,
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
            ollama: env::var_os("FACTORY_OLLAMA").is_some_and(|v| v == "1"),
        }
    }

    fn command(&self, program: &str, cwd: &Path) -> Result<Command, String> {
        let binary = env::split_paths(&self.path)
            .filter(|p| p.is_absolute())
            .map(|p| p.join(format!("{program}{}", env::consts::EXE_SUFFIX)))
            .find(|p| p.is_file())
            .ok_or(FAILED)?;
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

    async fn discover(&self, cwd: &Path) -> Result<Value, String> {
        let cancel = AtomicBool::new(false);
        let (codex, ollama) =
            tokio::join!(self.chatgpt(cwd, &cancel), self.local_models(cwd, &cancel));
        Ok(json!([
            {"id":"codex","name":"Codex","models":MODELS,"available":codex.is_ok(),
             "detail":codex.err().unwrap_or_else(||"Signed in with ChatGPT. Model access depends on your plan.".into())},
            {"id":"ollama","name":"Ollama","available":ollama.is_ok(),
             "detail":ollama.as_ref().err().map(String::as_str).unwrap_or("Installed models on this host."),
             "models":ollama.unwrap_or_default()}
        ]))
    }

    async fn reply(
        &self,
        cwd: &Path,
        provider: &str,
        model: &str,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        if prompt.trim().is_empty() || prompt.len() > 256 * 1024 {
            return Err("Enter a prompt up to 256 KiB.".into());
        }
        let answer = match provider {
            "codex" => {
                if !MODELS.contains(&model) {
                    return Err("Choose a listed Codex model.".into());
                }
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
            "ollama" => {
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
            _ => return Err("Unknown chat provider.".into()),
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
        let (_, mut out, err) = tokio::try_join!(send, read(stdout, 8 * LIMIT), diagnostic)?;
        if !child.wait().await.map_err(|_| FAILED)?.success() {
            return Err(FAILED.to_string());
        }
        if !err.is_empty() {
            out.push(b'\n');
            out.extend(err)
        }
        String::from_utf8(out).map_err(|_| FAILED.to_string())
    };
    let stopped = async {
        while !cancel.load(Ordering::Relaxed) {
            sleep(Duration::from_millis(30)).await;
        }
    };
    let result = tokio::select! {
        value = timeout(deadline, exchange) => value.unwrap_or_else(|_| Err("Chat provider timed out.".into())),
        _ = stopped => Err(CANCELLED.into()),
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

pub fn providers() -> Result<Value, String> {
    blocking(|rt, cwd| rt.block_on(Host::current().discover(cwd)))
}

pub fn answer(
    provider: &str,
    model: &str,
    prompt: &str,
    cancel: &AtomicBool,
) -> Result<String, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let result = blocking(|rt, cwd| {
        rt.block_on(Host::current().reply(cwd, provider, model, prompt, cancel))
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

    fn fake(dir: &Path, name: &str, script: &str) -> Host {
        let exe = dir.join(name);
        fs::write(&exe, format!("#!/bin/sh\nset -eu\n{script}\n")).unwrap();
        fs::set_permissions(exe, fs::Permissions::from_mode(0o700)).unwrap();
        Host {
            path: dir.as_os_str().to_owned(),
            home: Some(dir.to_owned()),
            codex_home: None,
            ollama: true,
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
        assert_eq!(host.discover(cwd).await.unwrap()[0]["available"], true);
        assert_eq!(
            host.reply(cwd, "codex", "default", "private prompt", &cancel)
                .await
                .unwrap(),
            "Final answer"
        );
        assert!(
            host.reply(cwd, "codex", "--help", "no", &cancel)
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
        let list = host.discover(cwd).await.unwrap();
        assert_eq!(list[0]["available"], false);
        assert!(!list.to_string().contains("private"));
        let denied = host
            .reply(cwd, "codex", "default", "test", &AtomicBool::new(false))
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
            host.discover(cwd).await.unwrap()[1]["models"],
            json!(["example:latest"])
        );
        assert_eq!(
            host.reply(cwd, "ollama", "example:latest", "test", &cancel)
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
                host.reply(cwd, "ollama", model, prompt, &cancel)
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
