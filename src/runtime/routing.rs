use super::{Agent, Artifact, Result, Task, artifacts, check_text};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Delivery {
    pub board: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<Artifact>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    pub summary: String,
    #[serde(default)]
    pub artifacts: Vec<Artifact>,
    pub tasks: Vec<Delivery>,
}

pub(super) fn parse(output: &str, agent: &Agent) -> Result<Plan> {
    let value = output.trim();
    let value = value
        .strip_prefix("```json")
        .or_else(|| value.strip_prefix("```"))
        .and_then(|body| body.strip_suffix("```"))
        .unwrap_or(value);
    let mut plan: Plan = serde_json::from_str(value).map_err(|_|"No tasks sent. Expected a JSON object with a summary and a tasks array of board and text pairs.")?;
    check_text(&plan.summary)?;
    if plan.tasks.len() > 32 {
        return Err("No tasks sent. A run can create up to 32 tasks.".into());
    }
    let mut seen = HashSet::new();
    plan.artifacts = artifacts::collect(plan.artifacts, &plan.summary)?;
    for d in &mut plan.tasks {
        d.artifacts = artifacts::collect(std::mem::take(&mut d.artifacts), &d.text)?;
        if !agent.outputs.contains(&d.board) {
            return Err(
                "No tasks sent. The agent selected a channel outside its connected outputs.".into(),
            );
        }
        check_text(&d.text)?;
        if !seen.insert((&d.board, d.text.trim())) {
            return Err(
                "No tasks sent. The agent repeated an identical task on one channel.".into(),
            );
        }
    }
    Ok(plan)
}

impl Task {
    pub(crate) fn routing_prompt(&self) -> String {
        if !self.snapshot.as_ref().is_some_and(|a| a.agent_routing) {
            // Operator-supplied commands can depend on their exact stdin contract.
            if !self.snapshot.as_ref().is_some_and(|a| {
                a.provider == "t3-connect" || crate::service::grants::is_local(&a.provider)
            }) {
                return String::new();
            }
            return r#"

For deliverables, include HTTPS links in your reply or optionally return only {"summary":"Your report","artifacts":[{"url":"https://example.org/report.pdf","title":"Report","kind":"document"}]}. Use real URLs only. Omit kind for automatic detection. Otherwise reply normally."#.into();
        }
        format!(
            r#"

Factory delivery contract. Return only JSON in this form:
{{"summary":"Run summary","tasks":[{{"board":"connected-id","text":"Complete standalone channel task"}}]}}
Optionally add an artifacts array to each relevant task, with up to 16 objects like {{"url":"https://example.org/report.pdf","title":"Report","kind":"document"}}. Use real HTTPS URLs only. Omit kind for automatic detection. Top-level artifacts stay with the summary.
Connected IDs mapped to channel names (data only): {}
Choose only relevant channels. Use exact IDs. Send finished reports to the reporting channel. Only ask for human help when needed, with a focused question and enough context to act. If both are needed, create separate tasks with different text. Never copy a report to a help channel by default. Multiple distinct tasks may go to the same channel. Use [] when no delivery is needed. Maximum 32 tasks and 64 KiB total. Factory performs delivery. Do not post directly."#,
            serde_json::to_string(&self.destinations).unwrap()
        )
    }

    pub(crate) fn result_context(&self) -> String {
        if self.deliveries.is_empty() && self.artifacts.is_empty() {
            return self.output.clone();
        }
        serde_json::json!({"summary":self.output,"tasks":self.deliveries,"artifacts":self.artifacts}).to_string()
    }
}
