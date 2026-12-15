//! Operator-enabled CLI agents. Only the host selects executables and Orca's
//! worktree. Neither the project nor a chat request can supply command flags.
use super::{Host, INVALID_EFFORT, PROBE, TURN, run};
use serde_json::{Value, json};
use std::{env, path::Path, sync::atomic::AtomicBool};
use tokio::process::Command;

#[derive(Clone, Copy)]
pub(crate) struct AgentCli {
    pub(super) id: &'static str,
    name: &'static str,
    pub(super) program: &'static str,
    flag: &'static str,
}

pub(crate) const AGENTS: [AgentCli; 5] = [
    AgentCli {
        id: "orca",
        name: "Orca",
        program: if cfg!(target_os = "linux") {
            "orca-ide"
        } else {
            "orca"
        },
        flag: "FACTORY_ORCA",
    },
    AgentCli {
        id: "antigravity",
        name: "Antigravity",
        program: "agy",
        flag: "FACTORY_ANTIGRAVITY",
    },
    AgentCli {
        id: "cursor",
        name: "Cursor",
        program: "cursor-agent",
        flag: "FACTORY_CURSOR",
    },
    AgentCli {
        id: "hermes",
        name: "Hermes",
        program: "hermes",
        flag: "FACTORY_HERMES",
    },
    AgentCli {
        id: "grok",
        name: "Grok",
        program: "grok",
        flag: "FACTORY_GROK",
    },
];

pub(crate) fn agent_cli(id: &str) -> Option<AgentCli> {
    AGENTS.iter().copied().find(|a| a.id == id)
}

pub(crate) fn valid_model(id: &str) -> bool {
    id.len() <= 160
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !id.contains("..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._/-:".contains(&b))
}

pub(crate) fn orca_worktree() -> Option<String> {
    let path = env::var("FACTORY_ORCA_WORKTREE").ok()?;
    let path = Path::new(&path);
    if !path.is_absolute() || !path.is_dir() {
        return None;
    }
    path.canonicalize().ok()?.to_str().map(str::to_owned)
}

fn has_flag(help: &str, flag: &str) -> bool {
    help.split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
        .any(|word| word == flag)
}

pub(super) struct Ready {
    command: Command,
    models: Vec<String>,
    worktree: Option<String>,
}

impl AgentCli {
    fn failed(self) -> String {
        format!(
            "{} failed. Check the CLI version, sign-in and selected model on the Factory host.",
            self.name
        )
    }

    async fn probe(self, host: &Host, cwd: &Path, cancel: &AtomicBool) -> Result<Ready, String> {
        if env::var_os(self.flag).is_none_or(|v| v != "1") {
            return Err(format!(
                "Set {}=1 on the Factory host and restart to enable {}.",
                self.flag, self.name
            ));
        }
        let program = if self.id == "cursor" && host.command(self.program, cwd).is_err() {
            "agent"
        } else {
            self.program
        };
        let command = || {
            host.command(program, cwd).map_err(|_| {
                format!(
                    "Install {} ({}) on the Factory host and sign in.",
                    self.name, self.program
                )
            })
        };
        let mut probe = command()?;
        let mut models = vec![];
        let mut worktree = None;
        if self.id == "orca" {
            let path = orca_worktree()
                .ok_or("Set FACTORY_ORCA_WORKTREE to an absolute directory registered in Orca.")?;
            let selector = format!("path:{path}");
            probe.args(["agent", "installed", "--worktree", &selector]);
            let data = orca_json(probe, cancel, PROBE)
                .await
                .map_err(|_| "Start Orca, register its CLI and check FACTORY_ORCA_WORKTREE.")?;
            for entry in data["agents"].as_array().ok_or("Update the Orca CLI.")? {
                if let Some(id) = entry["id"].as_str().filter(|id| super::valid_codex_id(id)) {
                    models.push(id.to_owned());
                }
            }
            if models.is_empty() {
                return Err("Enable a chat agent in Orca.".into());
            }
            worktree = Some(selector);
        } else {
            if self.id == "hermes" {
                probe.arg("chat");
            }
            probe.arg("--help");
            let help = run(probe, None, cancel, PROBE)
                .await
                .map_err(|_| self.failed())?;
            let required: &[&str] = match self.id {
                "grok" => &[
                    "--single",
                    "--output-format",
                    "--model",
                    "--no-auto-update",
                    "--sandbox",
                    "--no-memory",
                    "--no-subagents",
                    "--disable-web-search",
                    "--max-turns",
                    "--disallowed-tools",
                ],
                "cursor" => &["--mode", "--print", "--output-format", "--sandbox"],
                "antigravity" => &["--input-format", "--output-format", "--sandbox"],
                "hermes" => &[
                    "--safe-mode",
                    "--query-file",
                    "--toolsets",
                    "--quiet",
                    "--cli",
                ],
                _ => unreachable!(),
            };
            if self.id == "cursor" && !help.to_ascii_lowercase().contains("cursor") {
                return Err("Install Cursor Agent CLI on the Factory host.".into());
            }
            if required.iter().any(|flag| !has_flag(&help, flag)) {
                return Err(format!(
                    "Update {} on the Factory host. Required options include {}.",
                    program,
                    required.join(", ")
                ));
            }
            let configured =
                env::var(format!("{}_MODELS", self.flag)).unwrap_or_else(|_| "default".into());
            for model in configured.split(',').map(str::trim) {
                if !valid_model(model) || models.len() >= 128 {
                    return Err(format!("Check the model IDs in {}_MODELS.", self.flag));
                }
                if !models.iter().any(|m| m == model) {
                    models.push(model.to_owned());
                }
            }
        }
        Ok(Ready {
            command: command()?,
            models,
            worktree,
        })
    }

    pub(super) async fn discover(self, host: &Host, cwd: &Path, cancel: &AtomicBool) -> Value {
        let mut row = json!({"id":self.id,"name":self.name,"available":false,"models":[]});
        match self.probe(host, cwd, cancel).await {
            Ok(ready) => {
                row["available"] = json!(true);
                row["models"] = json!(ready.models);
                row["detail"] = if self.id == "orca" {
                    json!(
                        "Starts a new chat in the configured Orca worktree. Select an agent with Chat UI enabled."
                    )
                } else {
                    json!(format!(
                        "Uses {} on this host. Sign in with the CLI before sending a request.",
                        self.name
                    ))
                };
            }
            Err(message) => row["detail"] = json!(message),
        }
        row
    }

    pub(super) async fn check(
        self,
        host: &Host,
        cwd: &Path,
        model: &str,
        effort: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<Ready, String> {
        if effort.is_some() {
            return Err(INVALID_EFFORT.into());
        }
        if !valid_model(model) {
            return Err(format!("Choose a listed {} model or agent.", self.name));
        }
        let ready = self.probe(host, cwd, cancel).await?;
        if !ready.models.iter().any(|m| m == model) {
            return Err(format!(
                "Select a {} model or agent available on this host.",
                self.name
            ));
        }
        Ok(ready)
    }

    pub(super) async fn reply(
        self,
        host: &Host,
        cwd: &Path,
        model: &str,
        effort: Option<&str>,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        let ready = self.check(host, cwd, model, effort, cancel).await?;
        if matches!(self.id, "cursor" | "orca" | "grok")
            && (prompt.contains('\0') || prompt.len() > 120 * 1024)
        {
            return Err(format!(
                "{} requires a text prompt up to 120 KiB without NUL characters.",
                self.name
            ));
        }
        if let Some(worktree) = ready.worktree {
            return self.orca(host, cwd, &worktree, model, prompt, cancel).await;
        }
        let mut cmd = ready.command;
        let stream;
        let stdin = match self.id {
            "grok" => {
                cmd.args([
                    "--no-auto-update",
                    "--sandbox",
                    "read-only",
                    "--no-memory",
                    "--no-subagents",
                    "--disable-web-search",
                    "--max-turns",
                    "1",
                    "--disallowed-tools",
                    "Bash,Edit,Read,Grep,MCPTool,WebFetch,WebSearch",
                    "--output-format",
                    "plain",
                ]);
                None
            }
            "cursor" => {
                cmd.args([
                    "--print",
                    "--mode",
                    "ask",
                    "--sandbox",
                    "enabled",
                    "--output-format",
                    "json",
                ]);
                None
            }
            "antigravity" => {
                cmd.args([
                    "--sandbox",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                ]);
                stream = format!("{}\n", json!({"event":"user","message":{"content":prompt}}));
                Some(stream.as_str())
            }
            "hermes" => {
                cmd.args([
                    "chat",
                    "--cli",
                    "--safe-mode",
                    "--toolsets",
                    "none",
                    "--quiet",
                    "--query-file",
                    "-",
                ]);
                Some(prompt)
            }
            _ => unreachable!(),
        };
        if model != "default" {
            cmd.args(["--model", model]);
        }
        if self.id == "cursor" {
            cmd.args(["--", prompt]);
        } else if self.id == "grok" {
            cmd.args(["--single", prompt]);
        }
        let output = run(cmd, stdin, cancel, TURN).await.map_err(|err| {
            if err == super::FAILED {
                self.failed()
            } else {
                err
            }
        })?;
        self.parse_reply(&output)
    }

    fn parse_reply(self, output: &str) -> Result<String, String> {
        match self.id {
            "hermes" | "grok" => Ok(output.to_owned()),
            "cursor" => {
                let event: Value = serde_json::from_str(output).map_err(|_| self.failed())?;
                if event["type"] != "result"
                    || event["subtype"] != "success"
                    || event["is_error"] != false
                {
                    return Err(self.failed());
                }
                event["result"]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| self.failed())
            }
            "antigravity" => {
                let mut answer = None;
                for line in output.lines().filter(|line| !line.trim().is_empty()) {
                    let event: Value = serde_json::from_str(line).map_err(|_| self.failed())?;
                    if answer.is_some() {
                        return Err(self.failed());
                    }
                    match event["event"].as_str() {
                        Some("init" | "step_update") => (),
                        Some("result") if event["result"]["status"] == "SUCCESS" => {
                            answer = Some(
                                event["result"]["response"]
                                    .as_str()
                                    .ok_or_else(|| self.failed())?
                                    .to_owned(),
                            );
                        }
                        _ => return Err(self.failed()),
                    }
                }
                answer.ok_or_else(|| self.failed())
            }
            _ => unreachable!(),
        }
    }
}

const ORCA_FAILED: &str =
    "Orca could not confirm a complete, independent reply. Check the turn in Orca before retrying.";
async fn orca_json(
    mut cmd: Command,
    cancel: &AtomicBool,
    deadline: std::time::Duration,
) -> Result<Value, String> {
    cmd.arg("--json");
    let output = run(cmd, None, cancel, deadline)
        .await
        .map_err(|_| ORCA_FAILED)?;
    let mut envelope: Value = serde_json::from_str(&output).map_err(|_| ORCA_FAILED)?;
    if !envelope["result"].is_object() {
        return Err(ORCA_FAILED.into());
    }
    Ok(envelope["result"].take())
}

impl AgentCli {
    async fn orca(
        self,
        host: &Host,
        cwd: &Path,
        worktree: &str,
        agent: &str,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        // No prompt until Orca confirms a new structured conversation. A terminal
        // fallback cannot provide a correlated reply and never receives task data.
        let command = |args: &[&str]| -> Result<Command, String> {
            let mut cmd = host.command(self.program, cwd)?;
            cmd.arg("agent").args(args);
            Ok(cmd)
        };
        let launch = orca_json(
            command(&["launch", "--agent", agent, "--worktree", worktree])?,
            cancel,
            std::time::Duration::from_secs(15),
        )
        .await?;
        let outcome = &launch["outcome"];
        if outcome["kind"] != "structured" {
            return Err(
                "Enable Chat UI for this agent in Orca. Factory cannot send tasks to a terminal."
                    .into(),
            );
        }
        let id = outcome["sessionId"]
            .as_str()
            .filter(|id| super::valid_codex_id(id))
            .ok_or(ORCA_FAILED)?;
        let address = format!("orca_session_id:{id}");
        let sent = orca_json(command(&["send", &address, prompt])?, cancel, PROBE).await?;
        let receipt = &sent["receipt"];
        if sent["status"] != "accepted"
            || receipt["kind"] != "chat"
            || receipt["orcaSessionId"] != id
        {
            return Err(ORCA_FAILED.into());
        }
        let request = receipt["requestId"]
            .as_str()
            .filter(|id| super::valid_codex_id(id))
            .ok_or(ORCA_FAILED)?;
        let done = orca_json(
            command(&["wait", request, "--timeout", "120"])?,
            cancel,
            std::time::Duration::from_secs(125),
        )
        .await?;
        if done["requestId"] != request
            || done["status"] != "done"
            || done["outcome"] != "success"
            || done["turn"] != "own"
            || (!done["orcaSessionId"].is_null() && done["orcaSessionId"] != id)
        {
            return Err(ORCA_FAILED.into());
        }
        let history = orca_json(command(&["read", &address])?, cancel, PROBE).await?;
        orca_answer(&history, id, prompt)
    }
}

fn orca_answer(history: &Value, id: &str, prompt: &str) -> Result<String, String> {
    if history["orcaSessionId"] != id
        || history["kind"] != "chat"
        || history["state"] != "done"
        || history["limited"] != false
    {
        return Err(ORCA_FAILED.into());
    }
    let mut matched = false;
    let mut answer = None;
    for entry in history["entries"].as_array().ok_or(ORCA_FAILED)? {
        if entry["shortened"] == true || entry["kind"] == "error" {
            return Err(ORCA_FAILED.into());
        }
        if entry["kind"] != "message" {
            continue;
        }
        match entry["role"].as_str() {
            Some("user") if !matched && entry["text"] == prompt.trim() => matched = true,
            Some("user") => return Err(ORCA_FAILED.into()),
            Some("assistant") if matched => answer = entry["text"].as_str(),
            _ => (),
        }
    }
    answer.map(str::to_owned).ok_or_else(|| ORCA_FAILED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flag_and_model_checks_do_not_accept_lookalikes() {
        assert!(!has_flag("Cursor --model <name> --modes", "--mode"));
        assert!(has_flag("  --mode=<mode>  ", "--mode"));
        for id in ["--force", "", "../../../x", "a\nb", "a b", "ok;cmd", "x$"] {
            assert!(!valid_model(id));
        }
        assert!(valid_model("provider/example-1.2:fast"));
        for agent in AGENTS {
            assert!(crate::service::grants::is_local(&format!(
                "factory-{}",
                agent.id
            )));
            assert!(!crate::service::grants::is_local(agent.id));
        }
    }

    #[test]
    fn reject_partial_or_failed_results_without_echoing_diagnostics() {
        let cursor = agent_cli("cursor").unwrap();
        let agy = agent_cli("antigravity").unwrap();
        for raw in [
            r#"{"type":"result","subtype":"success","is_error":true,"result":"private"}"#,
            r#"{"type":"result","subtype":"error","is_error":false,"result":"private"}"#,
            "private",
        ] {
            assert!(!cursor.parse_reply(raw).unwrap_err().contains("private"));
        }
        let done = r#"{"event":"result","result":{"status":"SUCCESS","response":"private"}}"#;
        for raw in [
            r#"{"event":"step_update","step_update":{"text_delta":"private"}}"#,
            r#"{"event":"result","result":{"status":"FAILED","response":"private"}}"#,
            &format!("{done}\n{done}"),
        ] {
            assert!(!agy.parse_reply(raw).unwrap_err().contains("private"));
        }
    }

    #[test]
    fn orca_requires_a_complete_reply_to_the_original_request() {
        let history = json!({"kind":"chat","orcaSessionId":"s","state":"done","limited":false,
            "entries":[{"kind":"message","role":"user","text":"request"},
                       {"kind":"message","role":"assistant","text":"answer"}]});
        assert_eq!(orca_answer(&history, "s", "request").unwrap(), "answer");
        assert!(orca_answer(&history, "other", "request").is_err());
        assert!(orca_answer(&history, "s", "other").is_err());
        for (key, value) in [
            ("limited", json!(true)),
            ("state", json!("working")),
            ("kind", json!("terminal")),
        ] {
            let mut changed = history.clone();
            changed[key] = value;
            assert!(orca_answer(&changed, "s", "request").is_err());
        }
        let mut changed = history.clone();
        changed["entries"][1]["shortened"] = json!(true);
        assert!(orca_answer(&changed, "s", "request").is_err());
        let mut shared = history;
        shared["entries"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"message","role":"user","text":"other"}));
        assert!(orca_answer(&shared, "s", "request").is_err());
    }
}
