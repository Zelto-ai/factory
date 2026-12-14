use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub type Sessions = std::collections::BTreeMap<String, Vec<String>>;
pub const LIMIT: usize = 64 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Workspace {
    pub pipelines: Vec<Pipeline>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Pipeline {
    pub id: String,
    pub name: String,
    pub steps: Vec<Step>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Step {
    pub name: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    Agent { session: String, prompt: String },
    Template { template: String },
    Review { prompt: String },
    Handoff { target: String },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stage {
    pub pipeline: String,
    pub step: Step,
}

impl Workspace {
    pub fn validate(&self) -> Result<(), String> {
        if self.pipelines.is_empty() {
            return Err("Keep at least one pipeline.".into());
        }
        let mut names = HashSet::new();
        let mut links = HashMap::new();
        for p in &self.pipelines {
            if p.id.trim().is_empty()
                || p.name.trim().is_empty()
                || !names.insert(p.name.trim().to_lowercase())
            {
                return Err("Give each pipeline a unique name.".into());
            }
            if p.steps.is_empty() {
                return Err(format!("{} needs at least one step.", p.name));
            }
            let mut next = None;
            for (i, step) in p.steps.iter().enumerate() {
                if step.name.trim().is_empty() {
                    return Err("Name each step.".into());
                }
                match &step.action {
                    Action::Handoff { target } => {
                        if i + 1 != p.steps.len() {
                            return Err("A handoff must be the last step.".into());
                        }
                        next = Some(target.as_str());
                    }
                    Action::Agent { session, prompt }
                        if session.trim().is_empty() || prompt.trim().is_empty() =>
                    {
                        return Err("Choose a session and enter instructions.".into());
                    }
                    Action::Template { template } if !template.contains("{{input}}") => {
                        return Err("Include {{input}} in the template.".into());
                    }
                    _ => {}
                }
            }
            if links.insert(p.id.as_str(), next).is_some() {
                return Err("Duplicate pipeline ID.".into());
            }
        }
        for id in links.keys() {
            let mut seen = HashSet::new();
            let mut cursor = Some(*id);
            while let Some(key) = cursor {
                if !seen.insert(key) {
                    return Err("Handoffs cannot form a loop.".into());
                }
                cursor = *links
                    .get(key)
                    .ok_or("Choose an existing destination pipeline.")?;
            }
        }
        Ok(())
    }

    pub fn plan(&self, id: &str) -> Result<Vec<Stage>, String> {
        self.validate()?;
        let mut next = Some(id);
        let mut stages = Vec::new();
        while let Some(key) = next {
            let p = self
                .pipelines
                .iter()
                .find(|p| p.id == key)
                .ok_or("Unknown pipeline.")?;
            next = None;
            for step in &p.steps {
                if let Action::Handoff { target } = &step.action {
                    next = Some(target);
                }
                stages.push(Stage {
                    pipeline: p.name.clone(),
                    step: step.clone(),
                });
            }
        }
        Ok(stages)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub started: u64,
    pub plan: Vec<Stage>,
    pub input: String,
    pub outputs: Vec<String>,
    pub rejected: bool,
    pub failure: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
    Reply,
}

pub fn check_text(value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > LIMIT {
        return Err("Provide nonempty text up to 64 KiB.".into());
    }
    Ok(())
}

impl Run {
    pub fn current(&self) -> Option<&Stage> {
        if self.rejected || self.failure.is_some() {
            None
        } else {
            self.plan.get(self.outputs.len())
        }
    }

    pub fn component(&self) -> &str {
        self.outputs.last().unwrap_or(&self.input)
    }

    pub fn decide(&mut self, index: usize, decision: Decision, text: String) -> Result<(), String> {
        if self.outputs.len() != index {
            return Err("The run has moved on. Reload to continue.".into());
        }
        let step = &self.current().ok_or("This run is closed.")?.step;
        match (&step.action, decision) {
            (Action::Review { .. }, Decision::Reject) => {
                self.rejected = true;
                return Ok(());
            }
            (Action::Review { .. }, Decision::Approve) => {}
            (Action::Agent { session, .. }, Decision::Reply) if session == "manual" => {}
            _ => return Err("That action does not match the pending step.".into()),
        }
        check_text(&text)?;
        self.outputs.push(text);
        Ok(())
    }

    pub async fn advance(&mut self, sessions: &Sessions) -> Result<(), String> {
        while let Some(stage) = self.current() {
            let input = self.component();
            let result = match &stage.step.action {
                Action::Review { .. } => break,
                Action::Agent { session, .. } if session == "manual" => break,
                Action::Agent { session, prompt } => {
                    let command = sessions
                        .get(session)
                        .ok_or_else(|| format!("Session '{session}' is unavailable."))?;
                    crate::session::invoke(command, prompt, input).await?
                }
                Action::Template { template } => {
                    let token = "{{input}}";
                    let count = template.matches(token).count();
                    let fixed = template.len() - count * token.len();
                    if fixed + count * input.len() > LIMIT {
                        return Err("Template output exceeds 64 KiB.".into());
                    }
                    template.replace(token, input)
                }
                Action::Handoff { .. } => input.to_owned(),
            };
            check_text(&result)?;
            self.outputs.push(result);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
