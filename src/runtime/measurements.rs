//! Capture reporting obligations with the same lifetime as the agent snapshot.
//! A report supplies numbers only. It cannot select an operation or a new ID.
use super::{Result, Task};
use crate::model::Factory;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct MetricLink {
    pub operation: String,
    pub guidance: String,
}

impl Factory {
    fn linked_widgets(&self) -> impl Iterator<Item = &Value> {
        self.layout
            .get("annotations")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|w| w["type"] == "metric" && !w["agentId"].is_null())
    }

    pub(crate) fn validate_metric_links(&self) -> Result<()> {
        let mut seen = std::collections::HashSet::new();
        for w in self.linked_widgets() {
            let agent = w["agentId"].as_str().unwrap_or_default();
            let id = w["metric"].as_str().unwrap_or_default();
            if !self.agents.iter().any(|a| a.id == agent) {
                return Err(format!(
                    "Choose an agent in '{}' for metric '{id}' or unlink it.",
                    self.name
                ));
            }
            if id.is_empty()
                || id.len() > 96
                || !id.bytes().all(|b| {
                    b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                })
            {
                return Err("Choose a valid metric ID for the agent.".into());
            }
            if !seen.insert((agent, id)) {
                return Err(format!("Agent '{agent}' is already linked to '{id}'."));
            }
            if !w["operation"].is_null()
                && !matches!(w["operation"].as_str(), Some("record" | "increment"))
            {
                return Err("Choose record or increment for the linked metric.".into());
            }
            if !w["guidance"].is_null()
                && !w["guidance"]
                    .as_str()
                    .is_some_and(|s| s.chars().count() <= 500)
            {
                return Err("Describe the measurement in up to 500 characters.".into());
            }
        }
        Ok(())
    }

    pub(crate) fn metric_links(&self, agent: &str) -> BTreeMap<String, MetricLink> {
        self.linked_widgets()
            .filter(|w| w["agentId"] == agent)
            .filter_map(|w| {
                Some((
                    w["metric"].as_str()?.to_owned(),
                    MetricLink {
                        operation: w["operation"].as_str().unwrap_or("record").into(),
                        guidance: w["guidance"].as_str().unwrap_or_default().into(),
                    },
                ))
            })
            .collect()
    }
}

impl Task {
    pub(super) fn split_measurements(
        &self,
        output: String,
    ) -> Result<(String, BTreeMap<String, f64>)> {
        if self.metric_links.is_empty() {
            return Ok((output, BTreeMap::new()));
        }
        let raw = output.trim();
        let raw = raw
            .strip_prefix("```json")
            .or_else(|| raw.strip_prefix("```"))
            .and_then(|s| s.strip_suffix("```"))
            .unwrap_or(raw);
        let Ok(Value::Object(mut report)) = serde_json::from_str(raw) else {
            return Ok((output, BTreeMap::new()));
        };
        let Some(metrics) = report.remove("metrics") else {
            return Ok((output, BTreeMap::new()));
        };
        let measurements: BTreeMap<String, f64> = serde_json::from_value(metrics)
            .map_err(|_| "Expected a metrics object with numeric values.")?;
        for id in measurements.keys() {
            if !self.metric_links.contains_key(id) {
                return Err(format!(
                    "Metric '{id}' is not linked to this agent. No values were recorded."
                ));
            }
        }
        if !self.worker()?.agent_routing {
            if report.keys().any(|k| k != "artifacts" && k != "summary") {
                return Err("Expected summary, metrics and optional artifacts.".into());
            }
            report
                .entry("artifacts")
                .or_insert_with(|| Value::Array(vec![]));
        }
        if !report.get("summary").is_some_and(Value::is_string) {
            return Err("Include a summary with metric values.".into());
        }
        Ok((Value::Object(report).to_string(), measurements))
    }
}
