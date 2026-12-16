//! Expand numeric references once, before the provider handles its own input token.
//! Keep the stored task and agent intact for authorization, retries and auditing.
use crate::{
    engine::LIMIT,
    model::{Agent, render},
};
use std::{collections::BTreeMap, path::Path};

fn expand(text: &str, values: &BTreeMap<String, f64>) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((before, after)) = rest.split_once("{{") {
        out.push_str(before);
        let Some(reference) = after.trim_start().strip_prefix("metrics.") else {
            out.push_str("{{");
            rest = after;
            continue;
        };
        let (id, tail) = reference
            .split_once("}}")
            .ok_or("Close the metric reference with }}.")?;
        let id = id.trim_end();
        if id.is_empty()
            || id.len() > 96
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
        {
            return Err("Use a metric ID such as {{metrics.organic-clicks}}.".into());
        }
        let value = values.get(id).ok_or_else(|| {
            format!(
                "Metric '{id}' has no value in this workspace. Record it before running the agent."
            )
        })?;
        out.push_str(&value.to_string());
        if out.len() > LIMIT {
            return Err("Expanded text exceeds 64 KiB.".into());
        }
        rest = tail;
    }
    out.push_str(rest);
    if out.len() > LIMIT {
        return Err("Expanded text exceeds 64 KiB.".into());
    }
    Ok(out)
}

pub(crate) fn resolve(
    project: Option<&Path>,
    workspace: &str,
    agent: &Agent,
    input: &str,
) -> Result<(Agent, String), String> {
    let mut agent = agent.clone();
    if ![agent.instructions.as_str(), input].iter().any(|s| {
        s.split("{{")
            .skip(1)
            .any(|tail| tail.trim_start().starts_with("metrics."))
    }) {
        return Ok((agent, input.to_owned()));
    }
    let values = super::metrics::values(
        project.ok_or("Open a Factory project to read metrics.")?,
        workspace,
    )?;
    agent.instructions = expand(&agent.instructions, &values)?;
    Ok((agent, expand(input, &values)?))
}

pub fn simulate(
    project: &Path,
    workspace: &str,
    agent: &Agent,
    input: &str,
) -> Result<String, String> {
    let (resolved, input) = resolve(Some(project), workspace, agent, input)?;
    render(&resolved, &input)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_numeric_metric_references_are_interpolated() {
        let values = BTreeMap::from([("organic-clicks".into(), 12.5)]);
        assert_eq!(
            expand(
                "{{ metrics.organic-clicks }} / {{metrics.organic-clicks}} {{input}} {{other}}",
                &values
            )
            .unwrap(),
            "12.5 / 12.5 {{input}} {{other}}"
        );
        for invalid in [
            "{{metrics.unknown}}",
            "{{metrics.}}",
            "{{metrics.organic-clicks",
            "{{metrics.foo/bar}}",
        ] {
            assert!(expand(invalid, &values).is_err());
        }
    }
}
