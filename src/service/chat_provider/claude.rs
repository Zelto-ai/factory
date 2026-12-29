//! Personal-machine Claude Code. Only the unmodified CLI authenticates.
//! Discovery sends one control frame, never a user message or project context.
use super::*;
use serde::Deserialize;

const DISABLED: &str =
    "Set FACTORY_CLAUDE=1 only on your personal machine to use Claude Code in owner chat.";
pub(super) const LOGIN: &str =
    "Sign in on the Factory host using claude auth login, then refresh models.";
const UNAVAILABLE: &str = "Could not read Claude Code models. Update Claude Code and try again.";
const MODEL: &str = "Choose a listed Claude Code model.";
const INIT: &str = "{\"type\":\"control_request\",\"request_id\":\"factory\",\"request\":{\"subtype\":\"initialize\"}}\n";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    logged_in: bool,
    auth_method: String,
    subscription_type: Option<String>,
}

#[derive(Deserialize)]
struct Answer {
    #[serde(rename = "type")]
    kind: String,
    subtype: String,
    is_error: bool,
    result: String,
}

fn valid_id(id: &str) -> bool {
    matches!(id, "default" | "opus" | "sonnet" | "haiku" | "fable")
        || (id.starts_with("claude-") && valid_codex_id(id))
}

fn catalog(raw: &str) -> Option<Vec<Model>> {
    for line in raw.lines() {
        let event: Value = serde_json::from_str(line).ok()?;
        let response = &event["response"];
        if event["type"] != "control_response" || response["request_id"] != "factory" {
            continue;
        }
        if response["subtype"] != "success" {
            return None;
        }
        let mut models: Vec<Model> = vec![];
        for row in response["response"]["models"].as_array()? {
            let Some(id) = row["value"].as_str() else {
                continue;
            };
            if !valid_id(id) || models.iter().any(|m| m.id == id) {
                continue;
            }
            let name = row["displayName"]
                .as_str()
                .map(str::trim)
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= 96
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-_ ()+/".contains(&b))
                })
                .unwrap_or(id);
            let levels = row["supportedEffortLevels"].as_array();
            let efforts = EFFORTS
                .iter()
                .copied()
                .filter(|&level| {
                    row["supportsEffort"] != false
                        && levels.is_some_and(|values| values.iter().any(|v| v == level))
                })
                .collect();
            models.push(Model {
                id: id.into(),
                name: name.into(),
                efforts,
                default_effort: None,
            });
            if models.len() == 128 {
                break;
            }
        }
        return (!models.is_empty()).then_some(models);
    }
    None
}

impl Host {
    fn claude_command(&self, cwd: &Path) -> Result<Command, String> {
        if !self.claude {
            return Err(DISABLED.into());
        }
        let mut cmd = self.command("claude", cwd).map_err(|_| LOGIN)?;
        cmd.args([
            "-p",
            "--no-session-persistence",
            "--safe-mode",
            "--restricted",
            "--tools",
            "",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--permission-mode",
            "dontAsk",
            "--no-chrome",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ]);
        Ok(cmd)
    }

    async fn claude_models(
        &self,
        cwd: &Path,
        cancel: &AtomicBool,
    ) -> Result<(Vec<Model>, Option<&'static str>), String> {
        let mut probe = self.claude_command(cwd)?;
        let mut auth = self.command("claude", cwd).map_err(|_| LOGIN)?;
        auth.env("CLAUDE_CODE_SAFE_MODE", "1")
            .args(["auth", "status", "--json"]);
        // Ignore all other fields, including account, organization and configuration paths.
        let status: Status =
            serde_json::from_str(&run(auth, None, cancel, PROBE).await.map_err(|_| LOGIN)?)
                .map_err(|_| LOGIN)?;
        if !status.logged_in || status.auth_method != "claude.ai" {
            return Err(LOGIN.into());
        }
        let label = match status.subscription_type.as_deref() {
            Some("max") => Some("Claude Max"),
            Some("pro") => Some("Claude Pro"),
            Some("team") => Some("Claude Team"),
            Some("enterprise") => Some("Claude Enterprise"),
            _ => None,
        };
        probe.args([
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
        ]);
        let raw = run(probe, Some(INIT), cancel, Duration::from_secs(12))
            .await
            .map_err(|_| UNAVAILABLE)?;
        Ok((catalog(&raw).ok_or(UNAVAILABLE)?, label))
    }

    pub(super) async fn claude_provider(&self, cwd: &Path, cancel: &AtomicBool) -> Value {
        let mut row = json!({"id":"claude", "name":"Claude Code","models":[], "catalog":[], "available":false});
        match self.claude_models(cwd, cancel).await {
            Ok((models, label)) => {
                row["available"] = json!(true);
                row["detail"] = json!("Uses your local Claude Code login for owner chat only.");
                row["models"] = json!(models.iter().map(|m| &m.id).collect::<Vec<_>>());
                row["catalog"] = json!(models);
                if let Some(label) = label {
                    row["accountLabel"] = json!(label);
                }
            }
            Err(error) => row["detail"] = json!(error),
        }
        row
    }

    pub(super) async fn check_claude(
        &self,
        cwd: &Path,
        model: &str,
        effort: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        if !valid_id(model) {
            return Err(MODEL.into());
        }
        if effort.is_some_and(|e| !EFFORTS.contains(&e)) {
            return Err(INVALID_EFFORT.into());
        }
        let (models, _) = self.claude_models(cwd, cancel).await?;
        let selected = models.iter().find(|m| m.id == model).ok_or(MODEL)?;
        if effort.is_some_and(|e| !selected.efforts.contains(&e)) {
            return Err(INVALID_EFFORT.into());
        }
        Ok(())
    }

    pub(super) async fn claude_reply(
        &self,
        cwd: &Path,
        model: &str,
        effort: Option<&str>,
        prompt: &str,
        cancel: &AtomicBool,
    ) -> Result<String, String> {
        self.check_claude(cwd, model, effort, cancel).await?;
        let mut cmd = self.claude_command(cwd)?;
        cmd.args([
            "--output-format",
            "json",
            "--disallowedTools",
            "mcp__*",
            "--permission-prompts",
            "none",
        ]);
        if model != "default" {
            cmd.args(["--model", model]);
        }
        if let Some(e) = effort {
            cmd.args(["--effort", e]);
        }
        let answer: Answer = serde_json::from_str(&run(cmd, Some(prompt), cancel, TURN).await?)
            .map_err(|_| FAILED)?;
        if answer.kind != "result" || answer.subtype != "success" || answer.is_error {
            return Err(FAILED.into());
        }
        Ok(answer.result)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::tests::fake;
    use super::*;

    const SCRIPT: &str = r#"
[ "$HOME" -ef "$PWD" ]
[ "$TMPDIR" -ef "$PWD" ]
[ "$ENABLE_CLAUDEAI_MCP_SERVERS" = false ]
[ -z "${ANTHROPIC_API_KEY-}${ANTHROPIC_AUTH_TOKEN-}${CLAUDE_CODE_OAUTH_TOKEN-}${ANTHROPIC_BASE_URL-}${CLAUDE_CONFIG_DIR-}${CODEX_HOME-}" ]
case "$*" in
  'auth status --json')
    [ -z "$(/bin/cat)" ]
    echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"private@example.invalid"}'
    exit 0;;
  '-p --no-session-persistence --safe-mode --restricted --tools  --strict-mcp-config --disable-slash-commands --permission-mode dontAsk --no-chrome --settings {"disableAllHooks":true} '*) ;;
  *) exit 2;;
esac
case "$*" in
  *'--input-format stream-json --output-format stream-json --verbose')
    [ "$(/bin/cat)" = '{"type":"control_request","request_id":"factory","request":{"subtype":"initialize"}}' ]
    echo '{"type":"system","private":"ignored"}'
    echo '{"type":"control_response","response":{"subtype":"success","request_id":"factory","response":{"account":"private","models":[{"value":"default","displayName":"Default (recommended)"},{"value":"opus","displayName":"Opus 5.5","supportedEffortLevels":["max","low","low","xhigh","ultracode","delegation"]},{"value":"opus"},{"value":"--unsafe"},{"value":"claude-opus-5","displayName":"unsafe@name","supportsEffort":false,"supportedEffortLevels":["high"]}]}}}';;
  *'--output-format json --disallowedTools mcp__* --permission-prompts none --model opus --effort max'|*'--output-format json --disallowedTools mcp__* --permission-prompts none')
    [ "$(/bin/cat)" = 'fixture prompt' ]
    echo '{"type":"result","subtype":"success","is_error":false,"result":"Fixture answer","usage":"private"}';;
  *) exit 3;;
esac
"#;

    #[tokio::test]
    async fn opt_in_discovery_and_personal_chat_are_separate() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let mut host = fake(cwd, "claude", SCRIPT);
        let cancel = AtomicBool::new(false);
        let disabled = host.claude_provider(cwd, &cancel).await;
        assert_eq!(disabled["available"], false);
        assert_eq!(disabled["detail"], DISABLED);
        assert_eq!(
            host.reply(cwd, "claude", "default", None, "fixture prompt", &cancel)
                .await
                .unwrap_err(),
            DISABLED
        );
        host.claude = true;
        let row = &host.discover(cwd, &[]).await.unwrap()[2];
        assert_eq!(row["id"], "claude");
        assert_eq!(row["accountLabel"], "Claude Max");
        assert_eq!(row["available"], true);
        assert_eq!(row["models"], json!(["default", "opus", "claude-opus-5"]));
        assert_eq!(
            row["catalog"][1],
            json!({"id":"opus","name":"Opus 5.5","efforts":["low","xhigh","max"]})
        );
        assert_eq!(
            row["catalog"][2],
            json!({"id":"claude-opus-5","name":"claude-opus-5","efforts":[]})
        );
        assert!(!row.to_string().contains("private"));
        for (model, effort) in [("default", None), ("opus", Some("max"))] {
            assert_eq!(
                host.reply(cwd, "claude", model, effort, "fixture prompt", &cancel)
                    .await
                    .unwrap(),
                "Fixture answer"
            );
        }
        for (model, effort, expected) in [
            ("opus", Some("high"), INVALID_EFFORT),
            ("default", Some("ultracode"), INVALID_EFFORT),
            ("sonnet", None, MODEL),
            ("--unsafe", None, MODEL),
        ] {
            assert_eq!(
                host.reply(cwd, "claude", model, effort, "fixture prompt", &cancel)
                    .await
                    .unwrap_err(),
                expected
            );
        }
        assert!(answer("claude", "default", None, "fixture prompt", &cancel).is_err());
    }

    #[tokio::test]
    async fn auth_catalog_and_turn_failures_do_not_expose_diagnostics() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let cancel = AtomicBool::new(false);
        for (script, expected) in [
            (SCRIPT.replace("claude.ai", "api_key"), LOGIN),
            (
                SCRIPT.replace("\"loggedIn\":true", "\"loggedIn\":false"),
                LOGIN,
            ),
            (
                SCRIPT.replace(
                    "\"request_id\":\"factory\",\"response\"",
                    "\"request_id\":\"other\",\"response\"",
                ),
                UNAVAILABLE,
            ),
            (
                SCRIPT.replace("\"is_error\":false", "\"is_error\":true"),
                FAILED,
            ),
            (SCRIPT.replace("\"type\":\"result\"", "not json"), FAILED),
        ] {
            let mut host = fake(cwd, "claude", &script);
            host.claude = true;
            assert_eq!(
                host.reply(cwd, "claude", "default", None, "fixture prompt", &cancel)
                    .await
                    .unwrap_err(),
                expected
            );
        }
        let mut host = fake(
            cwd,
            "claude",
            &SCRIPT.replace(
                "\"subscriptionType\":\"max\"",
                "\"subscriptionType\":\"private\"",
            ),
        );
        host.claude = true;
        let row = host.claude_provider(cwd, &cancel).await;
        assert_eq!(row["available"], true);
        assert!(row.get("accountLabel").is_none());
    }
}
