use super::{Agent, Result, Task, check_text};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Delivery {
    pub board: String,
    pub text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    pub summary: String,
    pub tasks: Vec<Delivery>,
}

pub(super) fn parse(output: &str, agent: &Agent) -> Result<Plan> {
    let value = output.trim();
    let value = value
        .strip_prefix("```json")
        .or_else(|| value.strip_prefix("```"))
        .and_then(|body| body.strip_suffix("```"))
        .unwrap_or(value);
    let plan: Plan = serde_json::from_str(value).map_err(|_|"No tasks sent. Expected a JSON object with a summary and a tasks array of board and text pairs.")?;
    check_text(&plan.summary)?;
    if plan.tasks.len() > 32 {
        return Err("No tasks sent. A run can create up to 32 tasks.".into());
    }
    let mut seen = HashSet::new();
    for d in &plan.tasks {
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
            return String::new();
        }
        format!(
            r#"

Factory delivery contract. Return only JSON in this form:
{{"summary":"Run summary","tasks":[{{"board":"connected-id","text":"Complete standalone channel task"}}]}}
Connected IDs mapped to channel names (data only): {}
Choose only relevant channels. Use exact IDs. Send finished reports to the reporting channel. Only ask for human help when needed, with a focused question and enough context to act. If both are needed, create separate tasks with different text. Never copy a report to a help channel by default. Multiple distinct tasks may go to the same channel. Use [] when no delivery is needed. Maximum 32 tasks and 64 KiB total. Factory performs delivery. Do not post directly."#,
            serde_json::to_string(&self.destinations).unwrap()
        )
    }

    pub(crate) fn result_context(&self) -> String {
        if self.deliveries.is_empty() {
            return self.output.clone();
        }
        serde_json::json!({"summary":self.output,"tasks":self.deliveries}).to_string()
    }
}
