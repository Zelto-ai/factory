//! Local readiness checks. No provider invocation, signing material, command
//! arguments or task text should ever be included in a diagnostic report.
use super::Service;
use crate::{model::Workspace, triggers};
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    Ok,
    Warning,
    Error,
}

fn check(level: Level, code: &str, target: &str, message: &str) -> Value {
    json!({ "level":level, "code":code, "target":target, "message":message })
}

impl Service {
    pub(super) fn doctor(&self, ws: &Workspace) -> Result<Value, String> {
        let workspace = format!("workspace/{}", ws.id);
        let paused = self.runtime.paused()?.contains(&ws.id);
        let mut checks = vec![if paused {
            check(
                Level::Warning,
                "workspace_paused",
                &workspace,
                "Workspace is paused. Resume to process queued tasks and schedules.",
            )
        } else {
            check(
                Level::Ok,
                "workspace_active",
                &workspace,
                "Workspace is active.",
            )
        }];

        let providers = self.providers();
        let grants = ws
            .agents()
            .any(|a| super::grants::is_local(&a.provider))
            .then(|| self.agent_grants(&ws.id).ok())
            .flatten();
        for agent in ws.agents() {
            let target = format!("agent/{}", agent.id);
            checks.push(if agent.provider == "unconfigured" {
                check(
                    Level::Warning,
                    "agent_unconfigured",
                    &target,
                    "Choose a provider in agent settings before enabling this agent.",
                )
            } else if !agent.enabled {
                check(
                    Level::Warning,
                    "agent_disabled",
                    &target,
                    "Agent is disabled. Enable it to process tasks and triggers.",
                )
            } else if super::grants::is_local(&agent.provider) {
                let granted=grants.as_ref().and_then(|v|v["agents"].as_array()).is_some_and(|entries|entries.iter().any(|a|a["agent"]==agent.id&&a["granted"]==true));
                if granted {check(Level::Ok,"agent_authorized",&target,"Model authorization matches. Sign-in and usage limits are checked at run time.")}
                else {check(Level::Error,"agent_unauthorized",&target,"Open agent settings to authorize this model on the worker host.")}
            } else if agent.provider == "t3-connect" {
                if super::t3::configured(&self.path,&ws.id,agent) {
                    check(Level::Ok,"t3_ready",&target,"T3 selection matches the workspace catalog.")
                } else {
                    check(Level::Error,"t3_missing",&target,"Connect T3 in workspace settings and choose an environment, repository and model.")
                }
            } else if !providers.contains(&agent.provider.as_str()) {
                check(
                    Level::Error,
                    "provider_missing",
                    &target,
                    &format!(
                        "Configure provider {:?} in FACTORY_SESSIONS or select another provider.",
                        agent.provider
                    ),
                )
            } else {
                check(
                    Level::Ok,
                    "agent_ready",
                    &target,
                    &format!(
                        "Agent is enabled and provider {:?} is configured.",
                        agent.provider
                    ),
                )
            });
        }

        let idle = ws.idle_boards();
        for board in ws
            .boards
            .iter()
            .filter(|b| b.triggers.iter().any(|t| t.enabled))
        {
            let target = format!("board/{}", board.id);
            checks.push(if idle.contains_key(board.id.as_str()) {
                check(
                    Level::Warning,
                    "board_unstaffed",
                    &target,
                    "Triggered tasks will wait here. Connect or enable an agent to process them.",
                )
            } else {
                check(
                    Level::Ok,
                    "board_staffed",
                    &target,
                    "An enabled agent watches this board.",
                )
            });
        }

        for (destination, trigger) in ws.triggers() {
            if !destination.enabled() || !trigger.enabled || trigger.kind == "schedule" {
                continue;
            }
            let target = format!("trigger/{}", trigger.id);
            checks.push(if triggers::has_secret(trigger) {
                check(
                    Level::Ok,
                    "hook_secret_ready",
                    &target,
                    "A signing secret is configured.",
                )
            } else {
                check(
                    Level::Error,
                    "hook_secret_missing",
                    &target,
                    &format!(
                        "Set {} in the Factory environment and restart the server.",
                        trigger.secret_env
                    ),
                )
            });
        }

        let counts = self.runtime.summary(&ws.id)?;
        for (count, code, message) in [
            (counts.review, "pending_review", "awaiting review"),
            (counts.answer, "pending_answer", "awaiting a manual answer"),
            (
                counts.failed,
                "failed_tasks",
                "failed. Inspect before retrying",
            ),
        ] {
            if count > 0 {
                let noun = if count == 1 { "task" } else { "tasks" };
                checks.push(check(
                    Level::Warning,
                    code,
                    &workspace,
                    &format!("{count} {noun} {message}."),
                ));
            }
        }
        Ok(json!({"workspace":ws.id, "checks":checks}))
    }
}
