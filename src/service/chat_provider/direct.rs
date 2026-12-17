//! Direct project execution. The caller checks the host grant and selects a
//! canonical directory and scoped session. Never launch a shell command from YAML.
use super::{CANCELLED, Host, LIMIT, TOO_LONG, cancelled};
use crate::model::{Agent, RuntimeMode};
use serde_json::Value;
use std::{
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

const FAILED: &str =
    "The coding agent did not finish. Check the CLI login, model and access mode on this host.";
const SESSION: &str =
    "Could not verify the coding agent session. Check the saved session before retrying.";
type Reply = (String, Option<String>, Vec<String>);

fn session_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn codex(cmd: &mut Command, a: &Agent, resume: Option<&str>) {
    cmd.args(["exec", "--json", "--skip-git-repo-check", "--ignore-rules"]);
    // Never pick a configured alternative API provider or retry with a key.
    for setting in [
        r#"forced_login_method="chatgpt""#,
        r#"model_provider="openai""#,
    ] {
        cmd.args(["-c", setting]);
    }
    for feature in ["hooks", "plugins", "apps", "skill_mcp_dependency_install"] {
        cmd.args(["--disable", feature]);
    }
    if !a.use_mcp {
        cmd.args(["--ignore-user-config", "-c", "mcp_servers={}"]);
    }
    if a.runtime_mode == RuntimeMode::Auto {
        cmd.arg("--approve-for-me");
    } else {
        let sandbox = match a.runtime_mode {
            RuntimeMode::ApprovalRequired => "read-only",
            RuntimeMode::AutoAcceptEdits => "workspace-write",
            RuntimeMode::FullAccess => "danger-full-access",
            RuntimeMode::Auto => unreachable!(),
        };
        cmd.args(["--sandbox", sandbox, "-c", r#"approval_policy="never""#]);
    }
    if !a.persistent_session {
        cmd.arg("--ephemeral");
    }
    if a.model != "default" {
        cmd.args(["--model", &a.model]);
    }
    if !a.effort.is_empty() {
        cmd.arg("-c")
            .arg(format!(r#"model_reasoning_effort="{}""#, a.effort));
    }
    if let Some(id) = resume {
        cmd.args(["resume", id]);
    }
    cmd.arg("-");
}

fn claude(cmd: &mut Command, a: &Agent, resume: Option<&str>) {
    cmd.args([
        "-p",
        "--verbose",
        "--output-format",
        "stream-json",
        "--permission-prompts",
        "none",
        "--no-chrome",
        "--disable-slash-commands",
        // Ignore project and user settings that can define API keys or gateways.
        "--setting-sources",
        "",
        "--settings",
        r#"{"disableAllHooks":true}"#,
    ]);
    if a.use_mcp {
        cmd.env_remove("ENABLE_CLAUDEAI_MCP_SERVERS");
    } else {
        cmd.args([
            "--safe-mode",
            "--strict-mcp-config",
            "--disallowedTools",
            "mcp__*",
        ]);
    }
    if !a.persistent_session {
        cmd.arg("--no-session-persistence");
    }
    let mode = match a.runtime_mode {
        RuntimeMode::ApprovalRequired => {
            cmd.args(["--restricted", "--tools", "Read,Glob,Grep"]);
            "dontAsk"
        }
        RuntimeMode::AutoAcceptEdits => {
            cmd.args([
                "--restricted",
                "--tools",
                "Read,Glob,Grep,Edit,Write,NotebookEdit",
            ]);
            "acceptEdits"
        }
        RuntimeMode::Auto => "auto",
        RuntimeMode::FullAccess => "bypassPermissions",
    };
    cmd.args(["--permission-mode", mode]);
    if a.model != "default" {
        cmd.args(["--model", &a.model]);
    }
    if !a.effort.is_empty() {
        cmd.args(["--effort", &a.effort]);
    }
    if let Some(id) = resume {
        cmd.args(["--resume", id]);
    }
}

pub(super) async fn execute(
    host: &Host,
    cwd: &Path,
    agent: &Agent,
    prompt: &str,
    resume: Option<&str>,
    cancel: &AtomicBool,
) -> Result<Reply, String> {
    if resume.is_some_and(|id| !agent.persistent_session || !session_id(id)) {
        return Err(SESSION.into());
    }
    if agent.repo.is_empty() || (agent.use_mcp && agent.runtime_mode != RuntimeMode::FullAccess) {
        return Err("Choose an authorized project. MCP access requires Full access.".into());
    }
    let scratch = tempfile::tempdir().map_err(|_| FAILED)?;
    let probe = scratch.path();
    let effort = (!agent.effort.is_empty()).then_some(agent.effort.as_str());
    let mut cmd = match agent.provider.as_str() {
        "factory-codex" => {
            host.chatgpt(probe, cancel).await?;
            host.check_model(probe, &agent.model, effort, cancel)
                .await?;
            let mut command = host.command("codex", cwd)?;
            codex(&mut command, agent, resume);
            command
        }
        "factory-claude" => {
            host.check_claude(probe, &agent.model, effort, cancel)
                .await?;
            let mut command = host.command("claude", cwd)?;
            claude(&mut command, agent, resume);
            command
        }
        _ => return Err("Select Codex or Claude Code for project execution.".into()),
    };
    cmd.env("TMPDIR", probe);
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    let deadline = Duration::from_secs(crate::session::timeout_seconds()?);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    let mut stdin = child.stdin.take().ok_or(FAILED)?;
    let stdout = child.stdout.take().ok_or(FAILED)?;
    let exchange = async {
        let send = async move {
            stdin
                .write_all(prompt.as_bytes())
                .await
                .map_err(|_| FAILED.to_string())?;
            drop(stdin);
            Ok::<(), String>(())
        };
        let (_, reply) = tokio::try_join!(
            send,
            events(
                stdout,
                agent.provider == "factory-codex",
                agent.persistent_session,
                resume
            )
        )?;
        if !child.wait().await.map_err(|_| FAILED)?.success() {
            return Err(FAILED.into());
        }
        Ok(reply)
    };
    let result = tokio::select! {
        value = timeout(deadline,exchange) => value.unwrap_or_else(|_| Err("Coding agent timed out. Check the project before retrying.".into())),
        _ = cancelled(cancel) => Err(CANCELLED.into()),
    };
    if result.is_err() && child.id().is_some() {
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

// Drain JSONL incrementally. Tool output may exceed the size of an entire
// ordinary chat turn. Keep only bounded, static activity labels and the answer.
async fn events(
    stdout: impl AsyncRead + Unpin,
    codex: bool,
    persist: bool,
    resume: Option<&str>,
) -> Result<Reply, String> {
    const MAX_EVENT: u64 = 4 * 1024 * 1024;
    let mut reader = BufReader::new(stdout);
    let mut bytes = Vec::new();
    let mut activity = Vec::new();
    let mut session = None;
    let mut answer = None;
    let mut complete = false;
    loop {
        bytes.clear();
        let n = (&mut reader)
            .take(MAX_EVENT + 1)
            .read_until(b'\n', &mut bytes)
            .await
            .map_err(|_| FAILED)?;
        if n == 0 {
            break;
        }
        if n as u64 > MAX_EVENT {
            return Err(TOO_LONG.into());
        }
        if bytes.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let event: Value = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
        let mut label = |name: &str| {
            if activity.len() >= 64 {
                return;
            }
            activity.push(
                match name {
                    "command_execution" | "Bash" | "PowerShell" => "Command",
                    "file_change" | "Edit" | "Write" | "NotebookEdit" => "File edit",
                    "Read" | "Grep" | "Glob" => "Read project",
                    "web_search" | "WebSearch" | "WebFetch" => "Web",
                    "mcp_tool_call" => "MCP tool",
                    n if n.starts_with("mcp__") => "MCP tool",
                    _ => "Tool",
                }
                .to_owned(),
            );
        };
        match (codex, event["type"].as_str()) {
            (true, Some("thread.started")) => {
                session = event["thread_id"].as_str().map(str::to_owned)
            }
            (true, Some("item.completed")) => {
                let item = &event["item"];
                match item["type"].as_str() {
                    Some("agent_message") => answer = item["text"].as_str().map(str::to_owned),
                    Some("reasoning" | "todo_list") | None => (),
                    Some(name) => label(name),
                }
            }
            (true, Some("turn.completed")) => complete = true,
            (true, Some("turn.failed")) => return Err(FAILED.into()),
            (false, Some("assistant")) => {
                if let Some(blocks) = event["message"]["content"].as_array() {
                    for block in blocks.iter().filter(|v| v["type"] == "tool_use") {
                        label(block["name"].as_str().unwrap_or_default());
                    }
                }
            }
            (false, Some("result")) => {
                if event["subtype"] != "success" || event["is_error"] != false {
                    return Err(FAILED.into());
                }
                answer = event["result"].as_str().map(str::to_owned);
                session = event["session_id"].as_str().map(str::to_owned);
                complete = true;
            }
            _ => (),
        }
    }
    let text = answer.filter(|_| complete).ok_or(FAILED)?;
    if text.len() > LIMIT {
        return Err(TOO_LONG.into());
    }
    let clean: String = text
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    if clean.trim().is_empty() {
        return Err(FAILED.into());
    }
    if persist {
        if !session.as_deref().is_some_and(session_id)
            || resume.is_some_and(|id| session.as_deref() != Some(id))
        {
            return Err(SESSION.into());
        }
    } else {
        session = None;
    }
    Ok((clean.trim().to_owned(), session, activity))
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::fake;
    use super::*;
    use serde_json::json;
    const ID: &str = "11111111-0000-0000-0000-000000000000";

    fn agent(provider: &str, dir: &Path) -> Agent {
        Agent {
            provider: provider.into(),
            model: "default".into(),
            repo: dir.display().to_string(),
            ..Agent::default()
        }
    }

    #[tokio::test]
    async fn codex_uses_scoped_project_subscription_and_explicit_resume() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let host = fake(
            dir,
            "codex",
            r#"
test -z "${OPENAI_API_KEY:-}${CODEX_API_KEY:-}${OPENAI_BASE_URL:-}"
case "$*" in
  'login status') test ! "$PWD" -ef "$HOME"; echo 'Logged in using ChatGPT' >&2; exit 0 ;;
  'exec --json '*'forced_login_method="chatgpt"'*'model_provider="openai"'*'--ignore-user-config'*'mcp_servers={}'*'--sandbox read-only'*'resume 11111111-0000-0000-0000-000000000000 -') ;;
  *) exit 1 ;;
esac
test "$PWD" -ef "$HOME"
test ! "$TMPDIR" -ef "$PWD"
test "$(/bin/cat)" = "Review"
echo '{"type":"thread.started","thread_id":"11111111-0000-0000-0000-000000000000"}'
echo '{"type":"item.completed","item":{"type":"command_execution","command":"PRIVATE"}}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Done"}}'
echo '{"type":"turn.completed"}'
"#,
        );
        let mut a = agent("factory-codex", dir);
        a.persistent_session = true;
        let cancel = AtomicBool::new(false);
        assert_eq!(
            execute(&host, dir, &a, "Review", Some(ID), &cancel)
                .await
                .unwrap(),
            ("Done".into(), Some(ID.into()), vec!["Command".into()])
        );
        assert!(
            execute(&host, dir, &a, "Review", Some("--last"), &cancel)
                .await
                .is_err()
        );
        a.use_mcp = true;
        assert!(
            execute(&host, dir, &a, "Review", None, &cancel)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn claude_uses_restricted_edits_and_discards_tool_inputs() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut host = fake(
            dir,
            "claude",
            r#"
test -z "${ANTHROPIC_API_KEY:-}${ANTHROPIC_AUTH_TOKEN:-}${ANTHROPIC_BASE_URL:-}"
case "$*" in
    'auth status --json') echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}'; exit 0 ;;
    *'--input-format stream-json'*) /bin/cat >/dev/null; echo '{"type":"control_response","response":{"subtype":"success","request_id":"factory","response":{"models":[{"value":"opus","supportedEffortLevels":["high"]}]}}}'; exit 0 ;;
    '-p --verbose --output-format stream-json --permission-prompts none '*'--safe-mode --strict-mcp-config '*'--no-session-persistence --restricted --tools Read,Glob,Grep,Edit,Write,NotebookEdit --permission-mode acceptEdits --model opus --effort high') ;;
    *) exit 1 ;;
esac
test "$(/bin/cat)" = "Draft"
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":"PRIVATE"},{"type":"text","text":"PRIVATE"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Saved","session_id":"11111111-0000-0000-0000-000000000000"}'
"#,
        );
        host.claude = true;
        let mut a = agent("factory-claude", dir);
        a.runtime_mode = RuntimeMode::AutoAcceptEdits;
        a.model = "opus".into();
        a.effort = "high".into();
        assert_eq!(
            execute(&host, dir, &a, "Draft", None, &AtomicBool::new(false))
                .await
                .unwrap(),
            ("Saved".into(), None, vec!["File edit".into()])
        );
    }

    #[tokio::test]
    async fn rejects_api_logins_before_sending_any_task() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        for (provider, bin) in [("factory-codex", "codex"), ("factory-claude", "claude")] {
            let mut host = fake(
                dir,
                bin,
                r#"
case "$1" in
    auth) echo '{"loggedIn":true,"authMethod":"api_key"}' ;;
    login) echo 'Logged in using API key: PRIVATE' >&2 ;;
    *) echo 'unauthorized' > "$HOME/started" ;;
esac"#,
            );
            host.claude = true;
            let msg = execute(
                &host,
                dir,
                &agent(provider, dir),
                "task",
                None,
                &AtomicBool::new(false),
            )
            .await
            .unwrap_err();
            assert!(!msg.contains("PRIVATE"));
            assert!(!dir.join("started").exists());
        }
    }

    #[test]
    fn project_modes_and_mcp_are_explicit_per_provider() {
        let args = |cmd: Command| {
            cmd.as_std()
                .get_args()
                .map(|s| s.to_str().unwrap())
                .collect::<Vec<_>>()
                .join(" ")
        };
        for (mode, codex_expected, claude_expected) in [
            (
                RuntimeMode::ApprovalRequired,
                "--sandbox read-only",
                "dontAsk",
            ),
            (
                RuntimeMode::AutoAcceptEdits,
                "--sandbox workspace-write",
                "acceptEdits",
            ),
            (RuntimeMode::Auto, "--approve-for-me", "auto"),
            (
                RuntimeMode::FullAccess,
                "--sandbox danger-full-access",
                "bypassPermissions",
            ),
        ] {
            for use_mcp in [false, true] {
                if use_mcp && mode != RuntimeMode::FullAccess {
                    continue;
                }
                let a = Agent {
                    runtime_mode: mode,
                    use_mcp,
                    persistent_session: true,
                    model: "default".into(),
                    ..Agent::default()
                };
                let mut c = Command::new("codex");
                codex(&mut c, &a, None);
                let s = args(c);
                assert!(s.contains(codex_expected));
                assert_eq!(s.contains("mcp_servers={}"), !use_mcp);
                assert_eq!(s.contains("--ignore-user-config"), !use_mcp);
                assert!(s.contains(r#"forced_login_method="chatgpt""#));
                assert!(!s.contains("--ephemeral"));
                let mut c = Command::new("claude");
                claude(&mut c, &a, Some(ID));
                let s = args(c);
                assert!(s.contains(&format!("--permission-mode {claude_expected}")));
                assert!(s.ends_with(&format!("--resume {ID}")));
                assert_eq!(s.contains("--strict-mcp-config"), !use_mcp);
                assert!(!s.contains("--no-session-persistence"));
            }
        }
    }

    #[tokio::test]
    async fn failed_or_mismatched_turns_cannot_be_published() {
        for (codex, data) in [
            (
                true,
                json!({"type":"item.completed","item":{"type":"agent_message","text":"partial"}}),
            ),
            (
                false,
                json!({"type":"result","subtype":"error","is_error":true,"result":"partial"}),
            ),
            (
                false,
                json!({"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"00000000-0000-0000-0000-000000000000"}),
            ),
        ] {
            assert!(
                events(data.to_string().as_bytes(), codex, true, Some(ID))
                    .await
                    .is_err()
            );
        }
    }
}
